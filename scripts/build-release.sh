#!/usr/bin/env bash
# ==============================================================================
# scripts/build-release.sh — Unified Release Builder for Obsidian Living Brain
# ==============================================================================
# Builds all three components in exact dependency order:
#   1. brain-web/dist/       (Vite + React 19 SPA — embedded into braind via rust-embed)
#   2. brain-companion/      (Mobile-compatible TypeScript Obsidian plugin, <100 KB)
#   3. braind (release)      (Single static Rust binary with embedded brain-web assets)
#
# Outputs packaged release artifacts + SHA256SUMS into dist-release/.
#
# Usage:
#   ./scripts/build-release.sh
#   ./scripts/build-release.sh --target x86_64-unknown-linux-gnu
#   ./scripts/build-release.sh --skip-tests
# ==============================================================================
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_DIR="${ROOT_DIR}/dist-release"
RUST_TARGET=""
RUN_TESTS=true

usage() {
  cat <<'EOF'
Usage: build-release.sh [OPTIONS]

Options:
  --target TRIPLE   Optional Rust cross-compile target (e.g. x86_64-unknown-linux-gnu)
  --out-dir PATH    Output artifact directory (default: ./dist-release)
  --skip-tests      Skip unit tests during release build
  -h, --help        Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --target)
      RUST_TARGET="${2:?Missing value for --target}"
      shift 2
      ;;
    --out-dir)
      OUT_DIR="${2:?Missing value for --out-dir}"
      shift 2
      ;;
    --skip-tests)
      RUN_TESTS=false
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

log()  { printf '[build-release] %s\n' "$*"; }
die()  { printf '[build-release] ERROR: %s\n' "$*" >&2; exit 1; }

sha256_file() {
  local f="$1"
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$f"
  elif command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$f"
  else
    die "Neither shasum nor sha256sum found."
  fi
}

file_size_bytes() {
  local f="$1"
  if stat -f%z "$f" >/dev/null 2>&1; then
    stat -f%z "$f"
  else
    stat -c%s "$f"
  fi
}

command -v npm   >/dev/null 2>&1 || die "npm is required."
command -v cargo >/dev/null 2>&1 || die "cargo (Rust toolchain) is required."

# ------------------------------------------------------------------------------
# 1. Build brain-web (MUST happen before braind so rust-embed picks up dist/)
# ------------------------------------------------------------------------------
log "Step 1/4: Building brain-web (Vite + React)..."
(
  cd "${ROOT_DIR}/brain-web"
  if [[ ! -d node_modules ]]; then
    npm ci
  fi
  npm run typecheck
  npm run build
)
[[ -f "${ROOT_DIR}/brain-web/dist/index.html" ]] || die "brain-web/dist/index.html missing after build!"

# ------------------------------------------------------------------------------
# 2. Build brain-companion (Obsidian Plugin — Desktop + iOS/Android)
# ------------------------------------------------------------------------------
log "Step 2/4: Building brain-companion (Obsidian plugin)..."
(
  cd "${ROOT_DIR}/brain-companion"
  if [[ ! -d node_modules ]]; then
    npm ci
  fi
  npm run build
  if [[ "$RUN_TESTS" == "true" ]]; then
    npm test
  fi
)
PLUGIN_JS="${ROOT_DIR}/brain-companion/main.js"
[[ -f "$PLUGIN_JS" ]] || die "brain-companion/main.js missing after build!"
PLUGIN_BYTES="$(file_size_bytes "$PLUGIN_JS")"
log "brain-companion/main.js size: ${PLUGIN_BYTES} bytes"
if (( PLUGIN_BYTES > 102400 )); then
  die "brain-companion/main.js exceeded 100 KB budget (${PLUGIN_BYTES} bytes)!"
fi

# ------------------------------------------------------------------------------
# 3. Test & Compile Single Release Rust Binary (braind)
# ------------------------------------------------------------------------------
log "Step 3/4: Building single release Rust binary (braind)..."
(
  cd "${ROOT_DIR}/braind"
  if [[ "$RUN_TESTS" == "true" ]]; then
    cargo test --workspace
  fi
  if [[ -n "$RUST_TARGET" ]]; then
    cargo build --release --target "$RUST_TARGET"
  else
    cargo build --release
  fi
)

if [[ -n "$RUST_TARGET" ]]; then
  BRAIND_BIN="${ROOT_DIR}/braind/target/${RUST_TARGET}/release/braind"
else
  BRAIND_BIN="${ROOT_DIR}/braind/target/release/braind"
fi
[[ -x "$BRAIND_BIN" ]] || die "Compiled braind binary not found at: $BRAIND_BIN"

# ------------------------------------------------------------------------------
# 4. Package Release Artifacts & Checksums
# ------------------------------------------------------------------------------
log "Step 4/4: Packaging release artifacts into ${OUT_DIR}..."
rm -rf "$OUT_DIR"
mkdir -p "${OUT_DIR}/brain-companion" "${OUT_DIR}/ops"

cp "$BRAIND_BIN" "${OUT_DIR}/braind"
chmod 0755 "${OUT_DIR}/braind"

cp "${ROOT_DIR}/brain-companion/main.js" \
   "${ROOT_DIR}/brain-companion/manifest.json" \
   "${ROOT_DIR}/brain-companion/styles.css" \
   "${OUT_DIR}/brain-companion/"

cp "${ROOT_DIR}/ops/taxonomy.yaml" \
   "${ROOT_DIR}/ops/braind.toml.example" \
   "${ROOT_DIR}/ops/braind.service" \
   "${ROOT_DIR}/ops/brain-backup.service" \
   "${ROOT_DIR}/ops/brain-backup.timer" \
   "${ROOT_DIR}/ops/ufw-hardening.sh" \
   "${ROOT_DIR}/ops/backup-offsite.sh" \
   "${ROOT_DIR}/ops/migrate-vault.sh" \
   "${ROOT_DIR}/ops/DEPLOYMENT.md" \
   "${OUT_DIR}/ops/"

(
  cd "$OUT_DIR"
  sha256_file braind > SHA256SUMS
  sha256_file brain-companion/main.js >> SHA256SUMS
  sha256_file brain-companion/manifest.json >> SHA256SUMS
  sha256_file brain-companion/styles.css >> SHA256SUMS
)

BRAIND_SIZE="$(du -h "${OUT_DIR}/braind" | awk '{print $1}')"
log "======================================================================"
log "Release build succeeded!"
log "  braind binary:    ${OUT_DIR}/braind (${BRAIND_SIZE}, embedded brain-web/dist)"
log "  Obsidian plugin:  ${OUT_DIR}/brain-companion/ (main.js: ${PLUGIN_BYTES} bytes)"
log "  Checksums:        ${OUT_DIR}/SHA256SUMS"
log "======================================================================"
