# ADR-0011: Subdomain Edge Architecture, Zero-Leak Routing, and Passkey/OAuth Auth

- **Status:** Accepted — Amended by [ADR-0013](0013-full-vault-lock-and-password-passkey-auth.md) (Full Vault Lock Gate replaces unauthenticated Public Garden serving; Argon2id password login replaces OAuth fallback alongside real `webauthn-rs` Passkeys)
- **Date:** 2026-12-06
- **Deciders:** Aditya Himawan

## Context
The same subdomain (e.g., `brain.yourdomain.com`) must serve:
1. Unauthenticated **Public Garden** visitors (`publish: true` notes, filtered Graph View, filtered Knowledge Tree).
2. Authenticated **Owner Mode** from any device/browser (Private Zone read/edit, live CodeMirror editor, Jev Triage Console, Agent Memory Inspector, Staged Proposals) without requiring Tailscale to be installed on a borrowed/work browser.
3. **Private Infrastructure Plane** (Native WebSocket Sync, Streamable HTTP MCP, raw admin metrics) which must NEVER be reachable from the public internet.

## Decision
Implement a **Dual-Plane Network & Auth Architecture**:

1. **Public Web Plane (`https://brain.yourdomain.com`):**
   - **Cloudflare Proxy (Orange Cloud)** → **`braind` (`rustls` TLS 1.3 on `:443` with 15-year Cloudflare Origin Cert)** (origin firewall allows only Cloudflare IPs + Tailscale interface on port 443; zero separate Caddy/Nginx proxy needed).
   - **Single-Owner Authentication built into `braind`:**
     - Primary: **Passkey / WebAuthn** (Touch ID / Face ID / Windows Hello — phishing-resistant, zero external dependency).
     - Secondary fallback: **GitHub or Google OAuth** pinned strictly to the owner's single verified email/user ID.
     - Issues `HttpOnly`, `Secure`, `SameSite=Lax` signed session cookies with short sliding TTL and instant revoke.
   - **Strict Zero-Leak Server Filtering:**
     - Every HTTP handler resolves `SessionContext{IsOwner: bool}` before querying SQLite.
     - When `IsOwner == false`, all SQL queries append `AND security_zone = 'public'`, all Graph/Tree JSON responses are built purely from the public subgraph, and unauthenticated requests to private slugs return `404 Not Found` (never `403 Forbidden`, preventing slug enumeration).
     - Cache-Control headers explicitly set `Cache-Control: private, no-store` on all authenticated responses so Cloudflare **never** caches private notes at the edge.
2. **Private Tailnet Plane (`brain-vps.tailnet.ts.net` — Tailscale Interface Only):**
   - **Native Sync & Companion API (`:8787/sync/ws`, `:8787/sync/*`, `:8787/api/plugin/*`)**: Bound strictly to Tailscale IP for `brain-companion` across Mac, Windows, iOS, Android.
   - **Remote MCP Server (`:8787/mcp`)**: Streamable HTTP MCP endpoint bound strictly to Tailscale IP + per-agent Bearer Token (for Antigravity, Claude Code, Codex, Cursor).
   - **VPS Local Agents (Hermes, Stockpick)**: Connect over Unix domain socket `/run/braind/brain.sock` with per-agent scoped tokens.

## Consequences
### Positive
- You can read and edit your full brain from any browser on Earth with Touch ID/Passkey, while Public Garden visitors see a blazing-fast, leak-proof digital garden on the exact same domain.
- Native Sync and MCP have **zero** public internet attack surface—completely invisible outside your Tailnet.

### Trade-offs
- Cloudflare caching rules must be carefully configured (`Bypass Cache` when session cookie is present + `Vary: Cookie` / `Cache-Control: private, no-store` on authenticated responses) and verified with automated tests before going live.
