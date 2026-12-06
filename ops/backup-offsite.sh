#!/usr/bin/env bash
# ==============================================================================
# ops/backup-offsite.sh — Automated 3-2-1 Offsite Backup for Obsidian Living Brain
# ==============================================================================
# Performs:
#   1. Debounced Git safety commit (if working tree dirty) + push to private off-VPS remote
#   2. Online WAL-safe SQLite backup (`sqlite3 .backup`) of /var/lib/brain/index.db
#      with `PRAGMA integrity_check` verification and local snapshot retention
#   3. Optional encrypted `restic` snapshot (when RESTIC_REPOSITORY is configured)
#
# Configuration via environment variables (or /etc/braind/backup.env):
#   VAULT_DIR           Default: /srv/brain/vault
#   DB_PATH             Default: /var/lib/brain/index.db
#   BACKUP_DIR          Default: /var/backups/brain
#   GIT_REMOTE          Default: origin
#   GIT_BRANCH          Default: main (or current branch if empty)
#   LOCAL_SQLITE_KEEP   Default: 24 (keep last 24 hourly SQLite backups locally)
#   RESTIC_REPOSITORY   Optional: e.g. s3:https://<account>.r2.cloudflarestorage.com/brain-backup
#   RESTIC_PASSWORD_FILE Optional: e.g. /etc/braind/restic.pass (chmod 600)
#
# Usage:
#   ./ops/backup-offsite.sh            # Run backup
#   ./ops/backup-offsite.sh --dry-run  # Preview actions without writing/pushing
# ==============================================================================
set -euo pipefail

DRY_RUN=false
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run)
      DRY_RUN=true
      shift
      ;;
    -h|--help)
      sed -n '2,27p' "$0"
      exit 0
      ;;
    *)
      echo "ERROR: Unknown argument: $1" >&2
      exit 2
      ;;
  esac
done

# Source optional environment overrides if present
if [[ -f /etc/braind/backup.env ]]; then
  # shellcheck disable=SC1091
  source /etc/braind/backup.env
fi

VAULT_DIR="${VAULT_DIR:-/srv/brain/vault}"
DB_PATH="${DB_PATH:-/var/lib/brain/index.db}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/brain}"
GIT_REMOTE="${GIT_REMOTE:-origin}"
GIT_BRANCH="${GIT_BRANCH:-}"
LOCAL_SQLITE_KEEP="${LOCAL_SQLITE_KEEP:-24}"
LOCK_DIR="${LOCK_DIR:-/tmp/brain-backup.lock}"

TIMESTAMP="$(date -u +%Y%m%dT%H%M%SZ)"

log()  { printf '[brain-backup %s] %s\n' "$(date -u +%H:%M:%SZ)" "$*"; }
warn() { printf '[brain-backup %s] WARN: %s\n' "$(date -u +%H:%M:%SZ)" "$*" >&2; }
die()  { printf '[brain-backup %s] ERROR: %s\n' "$(date -u +%H:%M:%SZ)" "$*" >&2; exit 1; }

# Portable single-instance lock (works on both Linux and macOS)
if ! mkdir "$LOCK_DIR" 2>/dev/null; then
  die "Another backup instance appears to be running (lock exists: $LOCK_DIR)."
fi
trap 'rmdir "$LOCK_DIR" 2>/dev/null || true' EXIT

# ------------------------------------------------------------------------------
# Step 1: Canonical Vault Git Push to Off-VPS Private Remote
# ------------------------------------------------------------------------------
if [[ -d "$VAULT_DIR/.git" ]]; then
  log "Checking Canonical Vault Git repository at $VAULT_DIR..."
  if [[ "$DRY_RUN" == "true" ]]; then
    log "[DRY-RUN] Would check dirty status in $VAULT_DIR and push to remote '$GIT_REMOTE'."
  else
    # Never push if vault-only folders somehow slipped inside VAULT_DIR
    if [[ -d "$VAULT_DIR/Keys" || -d "$VAULT_DIR/Finance" ]]; then
      die "SECURITY ABORT: Detected vault-only directory (Keys/ or Finance/) inside $VAULT_DIR!"
    fi

    if [[ -n "$(git -C "$VAULT_DIR" status --porcelain)" ]]; then
      log "Uncommitted vault changes detected; creating backup checkpoint commit..."
      git -C "$VAULT_DIR" add -A
      git -C "$VAULT_DIR" commit -m "backup: hourly checkpoint (${TIMESTAMP})"
    fi

    if git -C "$VAULT_DIR" remote get-url "$GIT_REMOTE" >/dev/null 2>&1; then
      CURRENT_BRANCH="${GIT_BRANCH:-$(git -C "$VAULT_DIR" rev-parse --abbrev-ref HEAD)}"
      log "Pushing branch '${CURRENT_BRANCH}' to remote '${GIT_REMOTE}'..."
      git -C "$VAULT_DIR" push "$GIT_REMOTE" "$CURRENT_BRANCH"
      log "Git push succeeded."
    else
      warn "Git remote '${GIT_REMOTE}' is not configured in $VAULT_DIR; skipping git push."
    fi
  fi
else
  warn "No Git repo found at $VAULT_DIR; skipping Git backup step."
fi

# ------------------------------------------------------------------------------
# Step 2: Online WAL-Safe SQLite Backup (.backup) + Integrity Verification
# ------------------------------------------------------------------------------
SQLITE_OUT="${BACKUP_DIR}/index-${TIMESTAMP}.db"
SQLITE_LATEST="${BACKUP_DIR}/index-latest.db"

if [[ -f "$DB_PATH" ]]; then
  if [[ "$DRY_RUN" == "true" ]]; then
    log "[DRY-RUN] Would create SQLite online backup: $DB_PATH -> $SQLITE_OUT"
    log "[DRY-RUN] Would verify PRAGMA integrity_check and keep last ${LOCAL_SQLITE_KEEP} snapshots."
  else
    command -v sqlite3 >/dev/null 2>&1 || die "sqlite3 CLI is required for safe online WAL backups."
    mkdir -p "$BACKUP_DIR"
    chmod 0750 "$BACKUP_DIR"

    log "Creating online SQLite backup of $DB_PATH -> $SQLITE_OUT..."
    sqlite3 "$DB_PATH" ".timeout 10000" ".backup '${SQLITE_OUT}'"

    CHECK_RESULT="$(sqlite3 "$SQLITE_OUT" "PRAGMA integrity_check;" | tr -d '\r')"
    if [[ "$CHECK_RESULT" != "ok" ]]; then
      rm -f "$SQLITE_OUT"
      die "SQLite backup failed integrity check: $CHECK_RESULT"
    fi

    chmod 0640 "$SQLITE_OUT"
    ln -sfn "$SQLITE_OUT" "$SQLITE_LATEST"
    log "SQLite backup verified OK ($(du -h "$SQLITE_OUT" | awk '{print $1}'))."

    # Prune old local SQLite snapshots beyond LOCAL_SQLITE_KEEP
    if [[ "$LOCAL_SQLITE_KEEP" =~ ^[0-9]+$ ]] && (( LOCAL_SQLITE_KEEP > 0 )); then
      PRUNE_LIST=()
      while IFS= read -r old_file; do
        [[ -n "$old_file" ]] && PRUNE_LIST+=("$old_file")
      done < <(ls -1t "${BACKUP_DIR}"/index-*.db 2>/dev/null | grep -v 'index-latest.db$' | tail -n +"$((LOCAL_SQLITE_KEEP + 1))" || true)

      if (( ${#PRUNE_LIST[@]} > 0 )); then
        log "Pruning ${#PRUNE_LIST[@]} older local SQLite snapshots..."
        rm -f "${PRUNE_LIST[@]}"
      fi
    fi
  fi
else
  warn "SQLite database not found at $DB_PATH; skipping SQLite backup step."
fi

# ------------------------------------------------------------------------------
# Step 3: Optional Encrypted Restic Offsite Snapshot (B2 / Cloudflare R2 / S3)
# ------------------------------------------------------------------------------
if [[ -n "${RESTIC_REPOSITORY:-}" ]]; then
  if [[ "$DRY_RUN" == "true" ]]; then
    log "[DRY-RUN] Would run restic encrypted snapshot of '$VAULT_DIR' and '$SQLITE_LATEST' to '$RESTIC_REPOSITORY'."
    log "[DRY-RUN] Would prune restic snapshots (--keep-hourly 24 --keep-daily 14 --keep-weekly 8 --keep-monthly 6)."
  else
    command -v restic >/dev/null 2>&1 || die "RESTIC_REPOSITORY is set but 'restic' is not installed."

    BACKUP_TARGETS=()
    [[ -d "$VAULT_DIR" ]] && BACKUP_TARGETS+=("$VAULT_DIR")
    [[ -f "$SQLITE_OUT" ]] && BACKUP_TARGETS+=("$SQLITE_OUT")

    if (( ${#BACKUP_TARGETS[@]} == 0 )); then
      warn "No backup targets exist for restic; skipping."
    else
      log "Running encrypted restic snapshot -> $RESTIC_REPOSITORY..."
      restic backup \
        --tag braind \
        --exclude ".obsidian/workspace*.json" \
        --exclude ".DS_Store" \
        --exclude ".trash" \
        "${BACKUP_TARGETS[@]}"

      log "Applying restic retention policy..."
      restic forget \
        --tag braind \
        --keep-hourly 24 \
        --keep-daily 14 \
        --keep-weekly 8 \
        --keep-monthly 6 \
        --prune
      log "Restic encrypted offsite snapshot completed."
    fi
  fi
else
  log "RESTIC_REPOSITORY not set; skipping optional restic snapshot."
fi

log "Backup cycle completed cleanly."
