# Obsidian Living Brain — Production VPS Deployment Runbook

Single-process Rust `braind` deployment (~12–25 MB idle RAM, zero CouchDB, zero Caddy, zero Node/Bun on VPS).

---

## 0. Prerequisites (Local Mac — Before Touching the VPS)

1. Run the safe Phase 0–1 migration in **dry-run** mode first against your Obsidian vault:
   ```bash
   ./ops/migrate-vault.sh
   ```
2. Stop Syncthing (`brew services stop syncthing`), then execute with `--apply`:
   ```bash
   ./ops/migrate-vault.sh --apply
   ```
   Confirm the verification report shows **Zero-Data-Loss Check: PASS** and that `Keys/` + `Finance/` were quarantined to `~/Vault-Private-Keys/`.
3. Initialize Git inside your migrated Canonical Vault and push to a **private** remote repository (GitHub/GitLab/self-hosted):
   ```bash
   cd /Users/adityahimawan/Documents/Obsidian
   git init -b main
   git add -A
   git commit -m "feat: initial canonical disk spine vault"
   git remote add origin git@github.com:<you>/obsidian-living-brain-vault.git
   git push -u origin main
   ```
4. Build the release artifacts (`brain-web/dist` embedded into `braind`, plus `brain-companion` plugin):
   ```bash
   make release
   # For Linux x86_64 VPS cross-compile (or run `make release` directly on the VPS):
   ./scripts/build-release.sh --target x86_64-unknown-linux-gnu
   ```

---

## 1. VPS User, Encrypted Storage & Directories

Run on the Ubuntu/Debian VPS (preferably on a LUKS-encrypted disk or encrypted provider volume):

```bash
# Install minimal runtime dependencies (git + sqlite3 for backups + ufw + optional restic)
sudo apt-get update && sudo apt-get install -y git sqlite3 ufw curl ca-certificates restic

# Create dedicated unprivileged service user
sudo useradd --system --home-dir /srv/brain --shell /usr/sbin/nologin brain

# Create directories with tight permissions
sudo install -d -o brain -g brain -m 0750 /srv/brain /var/lib/brain /var/backups/brain
sudo install -d -o root  -g brain -m 0750 /etc/braind /etc/braind/certs
```

Clone your private Canonical Vault into `/srv/brain/vault` (using a dedicated deploy key for user `brain`):

```bash
sudo -u brain git clone git@github.com:<you>/obsidian-living-brain-vault.git /srv/brain/vault
sudo -u brain git -C /srv/brain/vault config user.name "braind"
sudo -u brain git -C /srv/brain/vault config user.email "braind@yourdomain.com"
```

---

## 2. Cloudflare Origin Certificate & Edge Cache Rules

1. **DNS:** Add an `A` (and/or `AAAA`) record `brain.yourdomain.com` pointing to your VPS public IP with **Proxy status = Proxied (Orange Cloud)**.
2. **SSL/TLS Mode:** Set **SSL/TLS → Overview → Full (strict)**.
3. **Origin Certificate:** Go to **SSL/TLS → Origin Server → Create Certificate** (15 years, covering `brain.yourdomain.com`). Save on VPS:
   ```bash
   sudo install -o root -g brain -m 0640 /dev/stdin /etc/braind/certs/origin.pem <<'EOF'
   # paste Origin Certificate PEM here
   EOF
   sudo install -o root -g brain -m 0640 /dev/stdin /etc/braind/certs/origin.key <<'EOF'
   # paste Private Key PEM here
   EOF
   ```
4. **CRITICAL — Cloudflare Bypass Cache Rule (Zero-Leak Requirement):**
   In Cloudflare Dashboard → **Caching → Cache Rules → Create rule**:
   - **Rule name:** `Bypass cache when brain_session cookie present`
   - **When incoming requests match:** Custom filter expression:
     ```text
     (http.host eq "brain.yourdomain.com" and http.cookie contains "brain_session=")
     or (http.host eq "brain.yourdomain.com" and starts_with(http.request.uri.path, "/api/"))
     ```
   - **Cache eligibility:** `Bypass cache`

---

## 3. Tailscale & Hardened UFW Firewall

1. Ensure Tailscale is installed and connected on the VPS:
   ```bash
   tailscale status
   TAILNET_IP="$(tailscale ip -4)"
   echo "VPS Tailnet IP: ${TAILNET_IP}"
   ```
2. Preview the firewall rules first (dry-run by default):
   ```bash
   sudo ./ops/ufw-hardening.sh
   ```
3. Apply the rules (allows `:443` ONLY from Cloudflare IPs + `tailscale0`; `:8787` and `:22` ONLY on `tailscale0`):
   ```bash
   sudo ./ops/ufw-hardening.sh --apply
   ```
   > **Safety check:** Open a **second** SSH terminal over Tailscale (`ssh user@brain-vps.tailnet.ts.net`) and verify login BEFORE closing your current session.

---

## 4. Configure & Start `braind` (`systemd`)

1. Install the compiled single static `braind` binary:
   ```bash
   sudo install -o root -g root -m 0755 braind/target/release/braind /usr/local/bin/braind
   ```
2. Copy and populate `/etc/braind/braind.toml`:
   ```bash
   sudo install -o root -g brain -m 0640 ops/braind.toml.example /etc/braind/braind.toml
   sudo editor /etc/braind/braind.toml
   ```
   Update:
   - `public_origin = "https://brain.yourdomain.com"`
   - `tailnet_listen = "<TAILNET_IP>:8787"`
   - `owner_email`
   - Unique 64-hex tokens (`openssl rand -hex 32`) for `session_secret`, `owner_dev_token` (bootstrap only), and each `[[agents]]` entry.
   - Recommended for the first 48 hours: set `jev_dry_run = true` so Jev queues suggestions in Triage while you tune `_system/taxonomy.yaml`.
3. Store API keys in `/etc/braind/braind.env` (mode `0640`, `root:brain`):
   ```bash
   sudo tee /etc/braind/braind.env >/dev/null <<'EOF'
   JEV_API_KEY=REPLACE_WITH_TYPESAFE_JEV_KEY
   EMBEDDING_API_KEY=
   EOF
   sudo chown root:brain /etc/braind/braind.env
   sudo chmod 0640 /etc/braind/braind.env
   ```
4. Build the initial index and enable the hardened systemd unit:
   ```bash
   sudo -u brain /usr/local/bin/braind reindex --config /etc/braind/braind.toml
   sudo install -o root -g root -m 0644 ops/braind.service /etc/systemd/system/braind.service
   sudo systemctl daemon-reload
   sudo systemctl enable --now braind.service
   sudo systemctl status braind.service
   ```
5. Verify RAM footprint (target ~12–25 MB idle, `<40 MB` peak):
   ```bash
   ps -o pid,rss,vsz,comm -p "$(pidof braind)"
   ```

---

## 5. Enable Automated Hourly Offsite Backups

1. Install backup script and systemd timer:
   ```bash
   sudo install -o root -g root -m 0755 ops/backup-offsite.sh /usr/local/bin/brain-backup-offsite.sh
   sudo install -o root -g root -m 0644 ops/brain-backup.service /etc/systemd/system/brain-backup.service
   sudo install -o root -g root -m 0644 ops/brain-backup.timer /etc/systemd/system/brain-backup.timer
   ```
2. Optional: configure encrypted Restic snapshots to Cloudflare R2 / Backblaze B2 in `/etc/braind/backup.env`:
   ```bash
   sudo tee /etc/braind/backup.env >/dev/null <<'EOF'
   RESTIC_REPOSITORY=s3:https://<account-id>.r2.cloudflarestorage.com/brain-backup
   RESTIC_PASSWORD_FILE=/etc/braind/restic.pass
   AWS_ACCESS_KEY_ID=<r2-access-key>
   AWS_SECRET_ACCESS_KEY=<r2-secret-key>
   EOF
   sudo chown root:brain /etc/braind/backup.env
   sudo chmod 0640 /etc/braind/backup.env
   ```
3. Enable and test a dry-run + live run:
   ```bash
   sudo -u brain /usr/local/bin/brain-backup-offsite.sh --dry-run
   sudo systemctl daemon-reload
   sudo systemctl enable --now brain-backup.timer
   sudo systemctl list-timers brain-backup.timer
   ```

---

## 6. Post-Deploy Zero-Leak & Sync Verification

Run these checks before sharing `https://brain.yourdomain.com`:

```bash
# 1. Public health check
curl -fsS https://brain.yourdomain.com/api/health

# 2. Unauthenticated private note MUST return 404 (never 403)
curl -i https://brain.yourdomain.com/api/notes/<known-private-slug> | head -n 10

# 3. Unauthenticated Owner Studio endpoint MUST return 404
curl -i https://brain.yourdomain.com/api/studio/triage | head -n 10

# 4. Port 8787 MUST be unreachable from public internet (should time out)
# (run from a non-Tailscale network)
curl --max-time 3 http://<vps-public-ip>:8787/api/health || echo "PASS: blocked on public IP"

# 5. Tailnet MCP check (from a Tailscale-connected device)
curl -fsS -X POST "http://${TAILNET_IP}:8787/mcp" \
  -H "Authorization: Bearer ${BRAIN_CLAUDE_CODE_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

Once verified:
- Enroll your Passkey (Touch ID / Face ID) in `https://brain.yourdomain.com`, then remove `owner_dev_token` from `/etc/braind/braind.toml` and restart `braind`.
- Install `brain-companion` (`manifest.json`, `main.js`, `styles.css`) into `.obsidian/plugins/brain-companion/` on macOS, Windows, iOS, and Android pointed at `http://<TAILNET_IP>:8787`.
- Configure local coding agents and Hermes using the snippets in `ops/mcp-configs/`.

### Upgrading to per-device tokens

1. Back up the vault, then install the new `braind` and restart it. The old plugin and the old shared `brain-companion` token keep working.
2. Add one `[[devices]]` block per device to `braind.toml` (see the example), restart, and install the new plugin with that device's token.
3. On one device that is already in sync, run **Brain: Check vault against the hub** and read the preview before pressing Repair. It finds notes that an earlier catch-up skipped. Do the same on each other device.
4. Once the other devices match, remove the `brain-companion` `[[agents]]` block and restart.
