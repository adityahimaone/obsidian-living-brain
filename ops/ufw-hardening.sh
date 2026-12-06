#!/usr/bin/env bash
# ==============================================================================
# ops/ufw-hardening.sh — Idempotent UFW Firewall Hardening for braind VPS
# ==============================================================================
# Enforces Dual-Plane Network Isolation (ADR-0011 & ADR-0012):
#   - Default policy: DENY incoming, ALLOW outgoing
#   - Port 443/tcp  (Public Web Plane): ALLOWED ONLY from Cloudflare IPv4/IPv6 + tailscale0
#   - Port 8787/tcp (Tailnet Sync/MCP): ALLOWED ONLY on tailscale0
#   - Port 22/tcp   (SSH Admin):        ALLOWED ONLY on tailscale0
#
# Safety:
#   - DRY-RUN BY DEFAULT! Pass --apply to modify UFW rules.
#   - Verifies tailscale0 interface is active before restricting SSH to tailscale0.
#   - Strictly validates fetched Cloudflare CIDR lists before modifying rules.
#
# Usage:
#   sudo ./ops/ufw-hardening.sh                  # Dry-run (default)
#   sudo ./ops/ufw-hardening.sh --apply          # Apply rules idempotently
#   sudo ./ops/ufw-hardening.sh --apply --ssh-port 2222
# ==============================================================================
set -euo pipefail

DRY_RUN=true
TAILSCALE_IFACE="tailscale0"
TAILNET_PORT="8787"
HTTPS_PORT="443"
SSH_PORT="22"
CF_IPV4_URL="https://www.cloudflare.com/ips-v4"
CF_IPV6_URL="https://www.cloudflare.com/ips-v6"
RULE_COMMENT_CF="braind-cf-https"
RULE_COMMENT_TS_HTTPS="braind-ts-https"
RULE_COMMENT_TS_API="braind-ts-plane"
RULE_COMMENT_TS_SSH="braind-ts-ssh"

usage() {
  cat <<'EOF'
Usage: ufw-hardening.sh [OPTIONS]

Options:
  --dry-run               Print planned UFW changes without applying (default)
  --apply                 Apply UFW firewall rules on this host (requires root)
  --tailscale-iface NAME  Tailscale network interface (default: tailscale0)
  --tailnet-port PORT     Private Tailnet plane port (default: 8787)
  --ssh-port PORT         SSH port allowed on tailscale0 (default: 22)
  -h, --help              Show this help message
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
    --tailscale-iface)
      TAILSCALE_IFACE="${2:?Missing value for --tailscale-iface}"
      shift 2
      ;;
    --tailnet-port)
      TAILNET_PORT="${2:?Missing value for --tailnet-port}"
      shift 2
      ;;
    --ssh-port)
      SSH_PORT="${2:?Missing value for --ssh-port}"
      shift 2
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

log()  { printf '[ufw-hardening] %s\n' "$*"; }
warn() { printf '[ufw-hardening] WARN: %s\n' "$*" >&2; }
die()  { printf '[ufw-hardening] ERROR: %s\n' "$*" >&2; exit 1; }

run_cmd() {
  if [[ "$DRY_RUN" == "true" ]]; then
    printf '[DRY-RUN] %s\n' "$*"
  else
    log "Running: $*"
    "$@"
  fi
}

# Validate port numbers
for p in "$HTTPS_PORT" "$TAILNET_PORT" "$SSH_PORT"; do
  [[ "$p" =~ ^[0-9]+$ ]] && (( p >= 1 && p <= 65535 )) || die "Invalid port number: $p"
done

if [[ "$DRY_RUN" == "false" ]]; then
  [[ "${EUID:-$(id -u)}" -eq 0 ]] || die "--apply must be run as root (use sudo)."
  command -v ufw >/dev/null 2>&1 || die "ufw is not installed. Install with: apt-get install -y ufw"

  # Lockout prevention: verify Tailscale interface is up before locking SSH to it
  if command -v ip >/dev/null 2>&1; then
    if ! ip link show "$TAILSCALE_IFACE" >/dev/null 2>&1; then
      die "Interface '$TAILSCALE_IFACE' not found! Refusing to restrict SSH to prevent lockout."
    fi
  else
    warn "'ip' command not found; skipping interface presence check."
  fi
fi

command -v curl >/dev/null 2>&1 || die "curl is required to fetch Cloudflare IP ranges."

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

CF_V4_FILE="$TMP_DIR/ips-v4"
CF_V6_FILE="$TMP_DIR/ips-v6"

log "Fetching official Cloudflare IPv4 and IPv6 CIDR lists..."
curl -fsSL --max-time 15 "$CF_IPV4_URL" -o "$CF_V4_FILE"
curl -fsSL --max-time 15 "$CF_IPV6_URL" -o "$CF_V6_FILE"

# Strict CIDR validation so a malformed/HTML response never corrupts firewall state
IPV4_CIDRS=()
while IFS= read -r line; do
  line="${line//$'\r'/}"
  [[ -z "$line" ]] && continue
  if [[ "$line" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}/[0-9]{1,2}$ ]]; then
    IPV4_CIDRS+=("$line")
  else
    die "Unexpected non-IPv4-CIDR entry from Cloudflare feed: '$line'"
  fi
done < "$CF_V4_FILE"

IPV6_CIDRS=()
while IFS= read -r line; do
  line="${line//$'\r'/}"
  [[ -z "$line" ]] && continue
  if [[ "$line" =~ ^[0-9a-fA-F:]+/[0-9]{1,3}$ ]]; then
    IPV6_CIDRS+=("$line")
  else
    die "Unexpected non-IPv6-CIDR entry from Cloudflare feed: '$line'"
  fi
done < "$CF_V6_FILE"

(( ${#IPV4_CIDRS[@]} >= 5 )) || die "Too few Cloudflare IPv4 ranges fetched (${#IPV4_CIDRS[@]}). Aborting."
(( ${#IPV6_CIDRS[@]} >= 3 )) || die "Too few Cloudflare IPv6 ranges fetched (${#IPV6_CIDRS[@]}). Aborting."

log "Validated ${#IPV4_CIDRS[@]} Cloudflare IPv4 CIDRs and ${#IPV6_CIDRS[@]} IPv6 CIDRs."

if [[ "$DRY_RUN" == "true" ]]; then
  log "Mode: DRY-RUN (no firewall rules will be modified; pass --apply to enforce)"
else
  log "Mode: APPLY (enforcing hardened UFW rules)"
fi

# 1. Remove stale Cloudflare rules (tagged with $RULE_COMMENT_CF) in reverse order for idempotency
if [[ "$DRY_RUN" == "false" ]]; then
  STALE_NUMS=()
  while IFS= read -r num; do
    [[ -n "$num" ]] && STALE_NUMS+=("$num")
  done < <(
    ufw status numbered 2>/dev/null \
      | grep -F "# ${RULE_COMMENT_CF}" \
      | sed -E 's/^\[[[:space:]]*([0-9]+)\].*/\1/' \
      | sort -rn || true
  )

  if (( ${#STALE_NUMS[@]} > 0 )); then
    log "Removing ${#STALE_NUMS[@]} existing '${RULE_COMMENT_CF}' rules before refreshing..."
    for num in "${STALE_NUMS[@]}"; do
      ufw --force delete "$num" >/dev/null
    done
  fi
else
  log "[DRY-RUN] Would prune any existing UFW rules tagged '# ${RULE_COMMENT_CF}' before adding fresh Cloudflare CIDRs."
fi

# 2. Enforce default-deny incoming, allow outgoing
run_cmd ufw default deny incoming
run_cmd ufw default allow outgoing

# 3. Allow Tailscale WireGuard UDP (optional if host runs NAT traversal directly; safe to omit for outbound)
#    Tailscale interface rules: SSH, Private Tailnet Plane (:8787), and direct HTTPS (:443)
run_cmd ufw allow in on "$TAILSCALE_IFACE" to any port "$SSH_PORT" proto tcp comment "$RULE_COMMENT_TS_SSH"
run_cmd ufw allow in on "$TAILSCALE_IFACE" to any port "$TAILNET_PORT" proto tcp comment "$RULE_COMMENT_TS_API"
run_cmd ufw allow in on "$TAILSCALE_IFACE" to any port "$HTTPS_PORT" proto tcp comment "$RULE_COMMENT_TS_HTTPS"

# 4. Allow :443/tcp ONLY from verified Cloudflare IPv4 & IPv6 ranges
for cidr in "${IPV4_CIDRS[@]}"; do
  run_cmd ufw allow proto tcp from "$cidr" to any port "$HTTPS_PORT" comment "$RULE_COMMENT_CF"
done

for cidr in "${IPV6_CIDRS[@]}"; do
  run_cmd ufw allow proto tcp from "$cidr" to any port "$HTTPS_PORT" comment "$RULE_COMMENT_CF"
done

# 5. Enable UFW & display active rules
if [[ "$DRY_RUN" == "false" ]]; then
  ufw --force enable
  log "Hardened UFW firewall active. Current status:"
  ufw status verbose
  warn "Verify you can open a NEW SSH session over Tailscale before closing this terminal!"
  warn "If any legacy public '22/tcp' or '443/tcp Anywhere' rules remain, remove them with 'ufw status numbered' + 'ufw delete <N>'."
else
  log "Dry-run complete. Re-run with --apply as root on the VPS to enforce."
fi
