#!/usr/bin/env bash
# ==============================================================================
# ops/migrate-vault.sh — Safe Phase 0–1 Obsidian Vault Migration to Disk Spine
# ==============================================================================
# Tailored to: /Users/adityahimawan/Documents/Obsidian
#
# HARD SAFETY GUARANTEES:
#   1. DRY-RUN BY DEFAULT! Zero filesystem changes occur unless --apply is passed.
#   2. NEVER deletes user notes! Every legacy/clutter/duplicate item is moved safely
#      to _system/_legacy-migration/ or _system/_conflicts/ instead of rm.
#   3. Checks if Syncthing is running and refuses to mutate unless stopped/paused.
#   4. Creates and verifies a timestamped .tar.gz + SHA-256 backup BEFORE moving
#      a single file.
#   5. Quarantines vault-only secrets (Notes/Keys/, Notes/Finance/) completely
#      outside the Canonical Vault into ~/Vault-Private-Keys/.
#   6. Decouples the 227 MB .evomem.db out to ~/Obsidian-Legacy-EvoMem/.
#   7. Collision-safe moves: never overwrites an existing file with different content.
#
# Usage:
#   ./ops/migrate-vault.sh                          # Dry-run on default Mac vault
#   ./ops/migrate-vault.sh --vault /tmp/test-vault  # Dry-run on a test vault
#   ./ops/migrate-vault.sh --apply                  # Execute verified migration
# ==============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

DRY_RUN=true
VAULT_DIR="/Users/adityahimawan/Documents/Obsidian"
PRIVATE_VAULT_DIR="${HOME}/Vault-Private-Keys"
EVOMEM_DIR="${HOME}/Obsidian-Legacy-EvoMem"
BACKUP_ROOT="${HOME}/Obsidian-Backups"
TAXONOMY_SRC="${SCRIPT_DIR}/taxonomy.yaml"
PAUSE_SYNCTHING=false
ALLOW_SYNCTHING=false

usage() {
  cat <<'EOF'
Usage: migrate-vault.sh [OPTIONS]

Options:
  --dry-run                Preview every planned operation without changing disk (default)
  --apply                  Execute Phase 0–1 migration after verified .tar.gz backup
  --vault PATH             Target Obsidian vault path (default: /Users/adityahimawan/Documents/Obsidian)
  --private-dir PATH       Isolated vault-only destination (default: ~/Vault-Private-Keys)
  --evomem-dir PATH        Legacy EvoMem destination (default: ~/Obsidian-Legacy-EvoMem)
  --backup-dir PATH        Pre-migration archive directory (default: ~/Obsidian-Backups)
  --taxonomy PATH          Source taxonomy.yaml path (default: ops/taxonomy.yaml)
  --pause-syncthing        Stop local Syncthing via `brew services stop syncthing` before migrating
  --allow-syncthing        Proceed even if Syncthing process is detected (NOT recommended)
  -h, --help               Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run)
      DRY_RUN=true
      shift
      ;;
    --apply)
      DRY_RUN=false
      shift
      ;;
    --vault)
      VAULT_DIR="${2:?Missing value for --vault}"
      shift 2
      ;;
    --private-dir)
      PRIVATE_VAULT_DIR="${2:?Missing value for --private-dir}"
      shift 2
      ;;
    --evomem-dir)
      EVOMEM_DIR="${2:?Missing value for --evomem-dir}"
      shift 2
      ;;
    --backup-dir)
      BACKUP_ROOT="${2:?Missing value for --backup-dir}"
      shift 2
      ;;
    --taxonomy)
      TAXONOMY_SRC="${2:?Missing value for --taxonomy}"
      shift 2
      ;;
    --pause-syncthing)
      PAUSE_SYNCTHING=true
      shift
      ;;
    --allow-syncthing)
      ALLOW_SYNCTHING=true
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "ERROR: Unknown argument: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

TIMESTAMP="$(date +%Y%m%d-%H%M%S)"
MOVED_FILES=0
PLANNED_OPS=0
COLLISIONS_HANDLED=0

log()  { printf '[migrate-vault] %s\n' "$*"; }
warn() { printf '[migrate-vault] WARN: %s\n' "$*" >&2; }
die()  { printf '[migrate-vault] ERROR: %s\n' "$*" >&2; exit 1; }

sha256_file() {
  local f="$1"
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$f" | awk '{print $1}'
  elif command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$f" | awk '{print $1}'
  else
    die "Neither shasum nor sha256sum found."
  fi
}

count_md_files() {
  local dir="$1"
  if [[ -d "$dir" ]]; then
    find "$dir" -type f -name '*.md' 2>/dev/null | wc -l | tr -d ' '
  else
    echo "0"
  fi
}

ensure_dir() {
  local d="$1"
  if [[ "$DRY_RUN" == "true" ]]; then
    if [[ ! -d "$d" ]]; then
      printf '  [DRY-RUN] mkdir -p "%s"\n' "$d"
      PLANNED_OPS=$((PLANNED_OPS + 1))
    fi
  else
    mkdir -p "$d"
  fi
}

# Collision-safe single file move (NEVER deletes or overwrites user content)
safe_move_file() {
  local src="$1"
  local dst_dir="$2"
  local base
  base="$(basename "$src")"
  local dst="${dst_dir}/${base}"

  [[ -e "$src" ]] || return 0

  if [[ "$DRY_RUN" == "true" ]]; then
    if [[ -e "$dst" ]]; then
      printf '  [DRY-RUN] COLLISION-SAFE MOVE "%s" -> "%s" (rename/quarantine if exists)\n' "$src" "$dst_dir"
    else
      printf '  [DRY-RUN] mv "%s" -> "%s"\n' "$src" "$dst"
    fi
    PLANNED_OPS=$((PLANNED_OPS + 1))
    return 0
  fi

  mkdir -p "$dst_dir"
  if [[ ! -e "$dst" ]]; then
    mv "$src" "$dst"
    MOVED_FILES=$((MOVED_FILES + 1))
    return 0
  fi

  # Destination exists: compare SHA-256
  local src_hash dst_hash
  src_hash="$(sha256_file "$src")"
  dst_hash="$(sha256_file "$dst")"
  COLLISIONS_HANDLED=$((COLLISIONS_HANDLED + 1))

  if [[ "$src_hash" == "$dst_hash" ]]; then
    # Byte-identical duplicate: quarantine safely instead of deleting
    local dup_dir="${VAULT_DIR}/_system/_legacy-migration/duplicates"
    mkdir -p "$dup_dir"
    local short_hash="${src_hash:0:8}"
    mv "$src" "${dup_dir}/${base%.*}-dup-${short_hash}.${base##*.}"
    warn "Identical duplicate preserved in _system/_legacy-migration/duplicates/: $base"
  else
    # Different content: rename incoming file with short hash suffix
    local short_hash="${src_hash:0:8}"
    local ext=""
    local stem="$base"
    if [[ "$base" == *.* ]]; then
      ext=".${base##*.}"
      stem="${base%.*}"
    fi
    local renamed="${dst_dir}/${stem}.migrated-${short_hash}${ext}"
    mv "$src" "$renamed"
    MOVED_FILES=$((MOVED_FILES + 1))
    warn "Filename collision preserved both files: $renamed"
  fi
}

# Collision-safe recursive merge of directory contents from src_dir -> dst_dir
# Optionally skips nested .obsidian and .stfolder (quarantined separately)
safe_merge_dir() {
  local src_dir="$1"
  local dst_dir="$2"
  local skip_meta="${3:-true}"

  [[ -d "$src_dir" ]] || return 0

  if [[ "$DRY_RUN" == "true" ]]; then
    local fcount
    fcount="$(find "$src_dir" -type f 2>/dev/null | wc -l | tr -d ' ')"
    printf '  [DRY-RUN] MERGE DIR "%s" (%s files) -> "%s"\n' "$src_dir" "$fcount" "$dst_dir"
    PLANNED_OPS=$((PLANNED_OPS + 1))
    return 0
  fi

  mkdir -p "$dst_dir"

  # Walk every file inside src_dir preserving relative subdirectory structure
  while IFS= read -r -d '' file; do
    local rel="${file#${src_dir}/}"

    if [[ "$skip_meta" == "true" ]]; then
      case "$rel" in
        .obsidian/*|.stfolder/*|.DS_Store|*/.DS_Store)
          continue
          ;;
      esac
    fi

    # Route any legacy Syncthing conflict files cleanly into _system/_conflicts/
    if [[ "$(basename "$file")" == *".sync-conflict-"* ]]; then
      safe_move_file "$file" "${VAULT_DIR}/_system/_conflicts"
      continue
    fi

    local sub_dir
    sub_dir="$(dirname "$rel")"
    if [[ "$sub_dir" == "." ]]; then
      safe_move_file "$file" "$dst_dir"
    else
      safe_move_file "$file" "${dst_dir}/${sub_dir}"
    fi
  done < <(find "$src_dir" -type f -print0 2>/dev/null)
}

# Move an entire directory cleanly into a quarantine destination
quarantine_path() {
  local src="$1"
  local dst_parent="$2"
  local label="${3:-$(basename "$src")}"

  [[ -e "$src" ]] || return 0

  if [[ "$DRY_RUN" == "true" ]]; then
    printf '  [DRY-RUN] QUARANTINE "%s" -> "%s/%s"\n' "$src" "$dst_parent" "$label"
    PLANNED_OPS=$((PLANNED_OPS + 1))
    return 0
  fi

  mkdir -p "$dst_parent"
  local target="${dst_parent}/${label}"
  if [[ -e "$target" ]]; then
    target="${dst_parent}/${label}-${TIMESTAMP}"
  fi
  mv "$src" "$target"
}

# ==============================================================================
# Preflight Checks
# ==============================================================================
[[ -d "$VAULT_DIR" ]] || die "Vault directory does not exist: $VAULT_DIR"
[[ -f "$TAXONOMY_SRC" ]] || warn "Taxonomy source not found at $TAXONOMY_SRC (will skip copying taxonomy.yaml)."

echo "=============================================================================="
echo " Obsidian Living Brain — Safe Phase 0–1 Migration"
echo "=============================================================================="
echo " Mode:             $(if [[ "$DRY_RUN" == "true" ]]; then echo 'DRY-RUN (NO CHANGES WILL BE MADE)'; else echo 'APPLY (LIVE MIGRATION WITH VERIFIED BACKUP)'; fi)"
echo " Source Vault:     $VAULT_DIR"
echo " Private Vault:    $PRIVATE_VAULT_DIR  (vault-only Keys/ + Finance/)"
echo " Legacy EvoMem:    $EVOMEM_DIR"
echo " Backup Directory: $BACKUP_ROOT"
echo " Taxonomy Source:  $TAXONOMY_SRC"
echo "=============================================================================="

MD_COUNT_BEFORE="$(count_md_files "$VAULT_DIR")"
PRIVATE_MD_BEFORE="$(count_md_files "$PRIVATE_VAULT_DIR")"
log "Pre-flight Markdown note count in source vault: ${MD_COUNT_BEFORE}"

# ------------------------------------------------------------------------------
# Phase 0.1: Check Syncthing Status
# ------------------------------------------------------------------------------
SYNCTHING_RUNNING=false
if pgrep -x syncthing >/dev/null 2>&1; then
  SYNCTHING_RUNNING=true
fi

if [[ "$SYNCTHING_RUNNING" == "true" ]]; then
  warn "Syncthing is currently RUNNING! Moving files while Syncthing syncs can cause duplicates/conflicts."
  if [[ "$PAUSE_SYNCTHING" == "true" ]]; then
    if [[ "$DRY_RUN" == "true" ]]; then
      log "[DRY-RUN] Would stop Syncthing via: brew services stop syncthing"
    else
      if command -v brew >/dev/null 2>&1; then
        log "Stopping Syncthing via Homebrew..."
        brew services stop syncthing || warn "brew services stop syncthing returned non-zero."
        sleep 2
        if pgrep -x syncthing >/dev/null 2>&1; then
          die "Syncthing is still running after brew services stop. Please pause/quit Syncthing manually and retry."
        fi
        log "Syncthing stopped safely."
      else
        die "brew not found; please stop Syncthing manually before running --apply."
      fi
    fi
  elif [[ "$DRY_RUN" == "false" && "$ALLOW_SYNCTHING" == "false" ]]; then
    die "Refusing --apply while Syncthing is running! Stop it first ('brew services stop syncthing'), or pass --pause-syncthing."
  else
    warn "Recommended before --apply: brew services stop syncthing"
  fi
else
  log "Syncthing check: not running (safe)."
fi

# ------------------------------------------------------------------------------
# Phase 0.2: Verified Pre-Migration .tar.gz Backup
# ------------------------------------------------------------------------------
ARCHIVE_NAME="obsidian-pre-migration-${TIMESTAMP}.tar.gz"
ARCHIVE_PATH="${BACKUP_ROOT}/${ARCHIVE_NAME}"
ARCHIVE_SHA="${ARCHIVE_PATH}.sha256"

log "Phase 0.2 — Verified Pre-Migration Archive Backup"
if [[ "$DRY_RUN" == "true" ]]; then
  printf '  [DRY-RUN] mkdir -p "%s"\n' "$BACKUP_ROOT"
  printf '  [DRY-RUN] tar -czf "%s" -C "%s" "%s"\n' "$ARCHIVE_PATH" "$(dirname "$VAULT_DIR")" "$(basename "$VAULT_DIR")"
  printf '  [DRY-RUN] Verify archive listing (`tar -tzf`) and write SHA-256 checksum -> "%s"\n' "$ARCHIVE_SHA"
  PLANNED_OPS=$((PLANNED_OPS + 2))
else
  mkdir -p "$BACKUP_ROOT"
  chmod 0700 "$BACKUP_ROOT"
  log "Creating compressed backup archive: $ARCHIVE_PATH ..."
  tar -czf "$ARCHIVE_PATH" -C "$(dirname "$VAULT_DIR")" "$(basename "$VAULT_DIR")"
  log "Verifying archive integrity (tar -tzf)..."
  tar -tzf "$ARCHIVE_PATH" >/dev/null
  sha256_file "$ARCHIVE_PATH" > "$ARCHIVE_SHA"
  chmod 0600 "$ARCHIVE_PATH" "$ARCHIVE_SHA"
  log "Backup verified OK ($(du -h "$ARCHIVE_PATH" | awk '{print $1}'), sha256=$(awk '{print $1}' "$ARCHIVE_SHA"))."
fi

# ------------------------------------------------------------------------------
# Phase 0.3: Quarantine vault-only Data (Keys/ and Finance/) Outside Vault
# ------------------------------------------------------------------------------
log "Phase 0.3 — Quarantining vault-only Secrets (Notes/Keys & Notes/Finance)"
ensure_dir "$PRIVATE_VAULT_DIR"
if [[ -d "${VAULT_DIR}/Notes/Keys" ]]; then
  safe_merge_dir "${VAULT_DIR}/Notes/Keys" "${PRIVATE_VAULT_DIR}/Keys" "true"
fi
if [[ -d "${VAULT_DIR}/Notes/Finance" ]]; then
  safe_merge_dir "${VAULT_DIR}/Notes/Finance" "${PRIVATE_VAULT_DIR}/Finance" "true"
fi
# Also catch top-level Keys/ or Finance/ if present
if [[ -d "${VAULT_DIR}/Keys" ]]; then
  safe_merge_dir "${VAULT_DIR}/Keys" "${PRIVATE_VAULT_DIR}/Keys" "true"
fi
if [[ -d "${VAULT_DIR}/Finance" ]]; then
  safe_merge_dir "${VAULT_DIR}/Finance" "${PRIVATE_VAULT_DIR}/Finance" "true"
fi

if [[ "$DRY_RUN" == "false" && ! -f "${PRIVATE_VAULT_DIR}/README.md" ]]; then
  cat > "${PRIVATE_VAULT_DIR}/README.md" <<'EOF'
# Private Vault-Only Store (Airgapped)

This local Obsidian vault holds strictly `vault-only` files quarantined from the
Canonical Living Brain vault (`Keys/` and `Finance/`).

**Security Policy (ADR-0002):**
- NEVER sync this directory to `braind`, Git remotes, or third-party AI APIs.
- Open directly in Obsidian as a separate local/E2EE-only vault.
EOF
  chmod 0700 "$PRIVATE_VAULT_DIR"
fi

# ------------------------------------------------------------------------------
# Phase 0.4: Decouple Legacy .evomem.db (227 MB) Out of Vault
# ------------------------------------------------------------------------------
log "Phase 0.4 — Decoupling Legacy .evomem.db"
if [[ -e "${VAULT_DIR}/.evomem.db" ]]; then
  quarantine_path "${VAULT_DIR}/.evomem.db" "$EVOMEM_DIR" ".evomem.db"
fi
for wal_file in "${VAULT_DIR}/.evomem.db-wal" "${VAULT_DIR}/.evomem.db-shm"; do
  if [[ -e "$wal_file" ]]; then
    quarantine_path "$wal_file" "$EVOMEM_DIR" "$(basename "$wal_file")"
  fi
done

# ------------------------------------------------------------------------------
# Phase 1.1: Create Numbered Disk Spine Directories (ADR-0008)
# ------------------------------------------------------------------------------
log "Phase 1.1 — Creating Numbered Disk Spine Structure"
SPINE_DIRS=(
  "00-Inbox"
  "10-Projects/CPNS-2026"
  "20-Areas/Work"
  "20-Areas/Trading"
  "20-Areas/Meetings"
  "20-Areas/Tasks"
  "20-Areas/Personal"
  "30-Knowledge/Dev"
  "30-Knowledge/Skills"
  "30-Knowledge/Concepts"
  "40-Agents/Memory"
  "40-Agents/Hermes"
  "40-Agents/Stockpick-Daily"
  "50-Daily"
  "60-Canvases"
  "90-Archive"
  "_system/Templates"
  "_system/Excalidraw"
  "_system/assets"
  "_system/_conflicts"
  "_system/_legacy-migration"
)

for d in "${SPINE_DIRS[@]}"; do
  ensure_dir "${VAULT_DIR}/${d}"
done

# ------------------------------------------------------------------------------
# Phase 1.2: Map Every Existing Folder & File Cleanly into the Disk Spine
# ------------------------------------------------------------------------------
log "Phase 1.2 — Mapping Existing Vault Folders -> Disk Spine"

# 00-Inbox
safe_merge_dir "${VAULT_DIR}/Notes/Inbox" "${VAULT_DIR}/00-Inbox" "true"

# 10-Projects
safe_merge_dir "${VAULT_DIR}/CPNS-2026" "${VAULT_DIR}/10-Projects/CPNS-2026" "true"
safe_merge_dir "${VAULT_DIR}/Notes/Projects" "${VAULT_DIR}/10-Projects" "true"

# 20-Areas
safe_merge_dir "${VAULT_DIR}/Notes/Work" "${VAULT_DIR}/20-Areas/Work" "true"
safe_merge_dir "${VAULT_DIR}/Notes/Trading" "${VAULT_DIR}/20-Areas/Trading" "true"
safe_merge_dir "${VAULT_DIR}/Notes/Stockpick" "${VAULT_DIR}/20-Areas/Trading" "true"
safe_merge_dir "${VAULT_DIR}/Notes/Meeting" "${VAULT_DIR}/20-Areas/Meetings" "true"
safe_merge_dir "${VAULT_DIR}/Notes/Tasks" "${VAULT_DIR}/20-Areas/Tasks" "true"
safe_merge_dir "${VAULT_DIR}/Notes/Personal" "${VAULT_DIR}/20-Areas/Personal" "true"

# 30-Knowledge
safe_merge_dir "${VAULT_DIR}/Notes/Dev" "${VAULT_DIR}/30-Knowledge/Dev" "true"
if [[ -f "${VAULT_DIR}/Notes/mac-apache-nginx-php-migration-2026-11-06.md" ]]; then
  safe_move_file "${VAULT_DIR}/Notes/mac-apache-nginx-php-migration-2026-11-06.md" "${VAULT_DIR}/30-Knowledge/Dev"
fi
safe_merge_dir "${VAULT_DIR}/Notes/Skills" "${VAULT_DIR}/30-Knowledge/Skills" "true"
safe_merge_dir "${VAULT_DIR}/Notes/Skills Hermes" "${VAULT_DIR}/30-Knowledge/Skills" "true"
for concept_file in "${VAULT_DIR}/Notes/index.md" "${VAULT_DIR}/Notes/MOC-Notes.md"; do
  if [[ -f "$concept_file" ]]; then
    safe_move_file "$concept_file" "${VAULT_DIR}/30-Knowledge/Concepts"
  fi
done

# 40-Agents
safe_merge_dir "${VAULT_DIR}/Notes/Hermes Agent" "${VAULT_DIR}/40-Agents/Hermes" "true"
safe_merge_dir "${VAULT_DIR}/Notes/Stockpick Daily" "${VAULT_DIR}/40-Agents/Stockpick-Daily" "true"

# 60-Canvases
for canvas_file in "${VAULT_DIR}/Knowledge Tree.canvas" "${VAULT_DIR}/Skills Knowledge Tree.canvas"; do
  if [[ -f "$canvas_file" ]]; then
    safe_move_file "$canvas_file" "${VAULT_DIR}/60-Canvases"
  fi
done

# 90-Archive
safe_merge_dir "${VAULT_DIR}/Notes/Archive" "${VAULT_DIR}/90-Archive" "true"
if [[ -d "${VAULT_DIR}/New-CPNS-2026" ]]; then
  safe_merge_dir "${VAULT_DIR}/New-CPNS-2026" "${VAULT_DIR}/90-Archive/New-CPNS-2026" "true"
fi
if [[ -d "${VAULT_DIR}/Notes/Back-CPNS" ]]; then
  safe_merge_dir "${VAULT_DIR}/Notes/Back-CPNS" "${VAULT_DIR}/90-Archive/Back-CPNS" "true"
fi

# _system (Templates & Excalidraw)
safe_merge_dir "${VAULT_DIR}/Templates" "${VAULT_DIR}/_system/Templates" "true"
safe_merge_dir "${VAULT_DIR}/Notes/Templates" "${VAULT_DIR}/_system/Templates" "true"
safe_merge_dir "${VAULT_DIR}/Excalidraw" "${VAULT_DIR}/_system/Excalidraw" "true"

# ------------------------------------------------------------------------------
# Phase 1.3: Safely Quarantine Legacy Nested Metadata & Untitled Scratch Files
# ------------------------------------------------------------------------------
log "Phase 1.3 — Quarantining Nested .obsidian, .stfolder, and Legacy Clutter (Zero Deletions)"
LEGACY_DIR="${VAULT_DIR}/_system/_legacy-migration"

quarantine_path "${VAULT_DIR}/Notes/.obsidian" "$LEGACY_DIR" "notes-nested.obsidian"
quarantine_path "${VAULT_DIR}/CPNS-2026/.obsidian" "$LEGACY_DIR" "cpns-nested.obsidian"
quarantine_path "${VAULT_DIR}/New-CPNS-2026/.obsidian" "$LEGACY_DIR" "new-cpns-nested.obsidian"
quarantine_path "${VAULT_DIR}/Notes/.stfolder" "$LEGACY_DIR" "notes.stfolder"
quarantine_path "${VAULT_DIR}/CPNS-2026/.stfolder" "$LEGACY_DIR" "cpns.stfolder"
quarantine_path "${VAULT_DIR}/.stfolder" "$LEGACY_DIR" "root.stfolder"
quarantine_path "${VAULT_DIR}/regenerate-canvases.sh" "$LEGACY_DIR" "regenerate-canvases.sh"

for scratch in "${VAULT_DIR}"/Untitled*.canvas "${VAULT_DIR}"/Untitled*.base; do
  if [[ -e "$scratch" ]]; then
    quarantine_path "$scratch" "$LEGACY_DIR" "$(basename "$scratch")"
  fi
done

# Prune ONLY completely empty legacy source directories (never deletes any non-empty dir!)
EMPTY_CANDIDATES=(
  "${VAULT_DIR}/Notes/Keys"
  "${VAULT_DIR}/Notes/Finance"
  "${VAULT_DIR}/Notes/Inbox"
  "${VAULT_DIR}/Notes/Projects"
  "${VAULT_DIR}/Notes/Work"
  "${VAULT_DIR}/Notes/Trading"
  "${VAULT_DIR}/Notes/Stockpick"
  "${VAULT_DIR}/Notes/Meeting"
  "${VAULT_DIR}/Notes/Tasks"
  "${VAULT_DIR}/Notes/Personal"
  "${VAULT_DIR}/Notes/Dev"
  "${VAULT_DIR}/Notes/Skills"
  "${VAULT_DIR}/Notes/Skills Hermes"
  "${VAULT_DIR}/Notes/Hermes Agent"
  "${VAULT_DIR}/Notes/Stockpick Daily"
  "${VAULT_DIR}/Notes/Archive"
  "${VAULT_DIR}/Notes/Back-CPNS"
  "${VAULT_DIR}/Notes/Templates"
  "${VAULT_DIR}/Notes"
  "${VAULT_DIR}/CPNS-2026"
  "${VAULT_DIR}/New-CPNS-2026"
  "${VAULT_DIR}/Templates"
  "${VAULT_DIR}/Excalidraw"
)

if [[ "$DRY_RUN" == "false" ]]; then
  for d in "${EMPTY_CANDIDATES[@]}"; do
    if [[ -d "$d" ]]; then
      # Remove empty subdirectories deepest-first, ignoring non-empty ones
      find "$d" -type d -empty -delete 2>/dev/null || true
    fi
  done
fi

# ------------------------------------------------------------------------------
# Phase 1.4: Install _system/taxonomy.yaml and Clean Vault .gitignore
# ------------------------------------------------------------------------------
log "Phase 1.4 — Installing _system/taxonomy.yaml & Canonical .gitignore"
TAXONOMY_DST="${VAULT_DIR}/_system/taxonomy.yaml"
if [[ -f "$TAXONOMY_SRC" ]]; then
  if [[ "$DRY_RUN" == "true" ]]; then
    printf '  [DRY-RUN] cp "%s" -> "%s"\n' "$TAXONOMY_SRC" "$TAXONOMY_DST"
    PLANNED_OPS=$((PLANNED_OPS + 1))
  else
    if [[ ! -f "$TAXONOMY_DST" ]]; then
      cp "$TAXONOMY_SRC" "$TAXONOMY_DST"
      log "Installed taxonomy manifest -> $TAXONOMY_DST"
    else
      warn "$TAXONOMY_DST already exists; leaving untouched (saved reference copy at _system/taxonomy.yaml.new)."
      cp "$TAXONOMY_SRC" "${TAXONOMY_DST}.new"
    fi
  fi
fi

GITIGNORE_PATH="${VAULT_DIR}/.gitignore"
if [[ "$DRY_RUN" == "true" ]]; then
  printf '  [DRY-RUN] Write Canonical Vault .gitignore -> "%s" (backing up existing if present)\n' "$GITIGNORE_PATH"
  PLANNED_OPS=$((PLANNED_OPS + 1))
else
  if [[ -f "$GITIGNORE_PATH" ]]; then
    cp "$GITIGNORE_PATH" "${LEGACY_DIR}/previous.gitignore"
  fi
  cat > "$GITIGNORE_PATH" <<'EOF'
# Obsidian Living Brain — Canonical Vault .gitignore
# OS & editor noise
.DS_Store
Thumbs.db
.trash/

# Obsidian ephemeral workspace & plugin local state
.obsidian/workspace.json
.obsidian/workspace-mobile.json
.obsidian/graph.json
.obsidian/cache

# Derived databases MUST NEVER enter the Canonical Vault
*.db
*.db-wal
*.db-shm
.evomem.db*

# Defense-in-depth: vault-only paths MUST NEVER be committed
Keys/
Finance/
**/Keys/
**/Finance/
.env
*.key
*.pem
EOF
fi

# ==============================================================================
# Verification Report
# ==============================================================================
echo ""
echo "=============================================================================="
echo " Verification Report"
echo "=============================================================================="
if [[ "$DRY_RUN" == "true" ]]; then
  echo " Status:                  DRY-RUN COMPLETE (0 files modified on disk)"
  echo " Planned operations:      ${PLANNED_OPS}"
  echo " Source .md count:        ${MD_COUNT_BEFORE}"
  echo ""
  echo " Next Step:"
  echo "   1. Stop Syncthing:      brew services stop syncthing"
  echo "   2. Run live migration:  $0 --apply --vault \"$VAULT_DIR\""
else
  MD_COUNT_AFTER_VAULT="$(count_md_files "$VAULT_DIR")"
  MD_COUNT_AFTER_PRIVATE="$(count_md_files "$PRIVATE_VAULT_DIR")"
  # Subtract the README.md we may have created in PRIVATE_VAULT_DIR if it wasn't there before
  PRIVATE_NEW_MD=$((MD_COUNT_AFTER_PRIVATE - PRIVATE_MD_BEFORE))
  if [[ -f "${PRIVATE_VAULT_DIR}/README.md" && "$PRIVATE_MD_BEFORE" -eq 0 ]]; then
    PRIVATE_MIGRATED_MD=$((PRIVATE_NEW_MD - 1))
  else
    PRIVATE_MIGRATED_MD="$PRIVATE_NEW_MD"
  fi
  TOTAL_MD_ACCOUNTED=$((MD_COUNT_AFTER_VAULT + PRIVATE_MIGRATED_MD))

  echo " Status:                  MIGRATION APPLIED"
  echo " Backup archive:          ${ARCHIVE_PATH}"
  echo " Backup SHA-256:          ${ARCHIVE_SHA}"
  echo " Files moved:             ${MOVED_FILES}"
  echo " Collisions safely kept:  ${COLLISIONS_HANDLED}"
  echo " Markdown BEFORE:         ${MD_COUNT_BEFORE}"
  echo " Markdown AFTER (Vault):  ${MD_COUNT_AFTER_VAULT}"
  echo " Markdown AFTER (Priv):   ${PRIVATE_MIGRATED_MD}"
  echo " Total Accounted:         ${TOTAL_MD_ACCOUNTED}"

  if (( TOTAL_MD_ACCOUNTED >= MD_COUNT_BEFORE )); then
    echo " Zero-Data-Loss Check:    PASS (${TOTAL_MD_ACCOUNTED} >= ${MD_COUNT_BEFORE})"
  else
    warn "Zero-Data-Loss Check: MISMATCH (${TOTAL_MD_ACCOUNTED} < ${MD_COUNT_BEFORE})! Inspect backup: ${ARCHIVE_PATH}"
  fi

  # Verify no vault-only dirs remain inside Canonical Vault
  if [[ -d "${VAULT_DIR}/Keys" || -d "${VAULT_DIR}/Finance" || -d "${VAULT_DIR}/Notes/Keys" || -d "${VAULT_DIR}/Notes/Finance" ]]; then
    warn "Vault-Only Quarantine Check: WARNING — Keys/ or Finance/ directory still exists inside $VAULT_DIR!"
  else
    echo " Vault-Only Quarantine:   PASS (Keys/ and Finance/ isolated in ${PRIVATE_VAULT_DIR})"
  fi

  # Report any remaining files in Notes/ (if unmapped)
  if [[ -d "${VAULT_DIR}/Notes" ]]; then
    REM_COUNT="$(find "${VAULT_DIR}/Notes" -type f ! -name '.DS_Store' 2>/dev/null | wc -l | tr -d ' ')"
    if (( REM_COUNT > 0 )); then
      warn "Unmapped files still in ${VAULT_DIR}/Notes (${REM_COUNT}):"
      find "${VAULT_DIR}/Notes" -type f ! -name '.DS_Store' | sed 's/^/   - /'
    fi
  fi

  echo ""
  echo " Disk Spine Summary:"
  for top in 00-Inbox 10-Projects 20-Areas 30-Knowledge 40-Agents 50-Daily 60-Canvases 90-Archive _system; do
    c="$(count_md_files "${VAULT_DIR}/${top}")"
    printf '   %-18s %5s .md files\n' "${top}/" "$c"
  done

  echo ""
  echo " Next Steps (Phase 1.5 — Canonical Git Commit):"
  echo "   cd \"$VAULT_DIR\""
  echo "   git init -b main && git add -A && git commit -m \"feat: initial canonical disk spine vault\""
  echo "   # Open \"$VAULT_DIR\" in Obsidian and verify links, then push to VPS /srv/brain/vault"
fi
echo "=============================================================================="
