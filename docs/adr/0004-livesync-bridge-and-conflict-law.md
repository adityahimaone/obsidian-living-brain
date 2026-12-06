# ADR-0004: Bidirectional CouchDB <-> Canonical Vault Bridge and Conflict Law

- **Status:** Superseded by [ADR-0012](0012-single-process-rust-core-and-native-sync.md) *(CouchDB + Bridge Daemon replaced by native Rust WebSocket revision-cursor sync inside `braind` to cut ~150–250 MB RAM; the `_conflicts/` Auto-Fork Conflict Law and Tailnet-only sync invariant are preserved in ADR-0012)*
- **Date:** 2026-12-06
- **Deciders:** Aditya Himawan

## Context
Obsidian Self-Hosted LiveSync persists note chunks as JSON documents inside CouchDB, while Git, the Living Brain Web Portal, the SQLite/Vector Brain Index, the Jev Daemon, and autonomous VPS agents (Hermes, Stockpick) operate on canonical Markdown files on disk.

Without a disciplined bridge and conflict protocol, simultaneous writes (e.g., mobile offline edit + VPS agent write) risk silent overwrites or infinite sync echo loops.

## Decision
1. **Transport & At-Rest Security (No Client E2EE Inside Tailnet):**
   - CouchDB binds **exclusively** to the VPS Tailscale IP (`100.x.y.z:5984`)—never exposed to `0.0.0.0` or the public internet.
   - Transit encryption is guaranteed by Tailscale WireGuard; at-rest protection is provided by VPS full-disk encryption (LUKS / encrypted volume).
   - Disabling LiveSync client-side E2EE for non-`vault-only` databases allows the VPS Bridge Daemon to inspect, project, and index documents directly with minimal CPU/RAM overhead. (`vault-only` folders like `Keys/` and `Finance/` are excluded from the shared sync DB or placed in a separate local/E2EE-only vault.)
2. **Lightweight Bidirectional Bridge Daemon:**
   - **CouchDB -> Vault FS:** Subscribes to CouchDB `_changes` continuous feed, reassembles note payloads, checks SHA-256 content hash against disk to prevent echo loops, and atomically writes `.md` + assets into the Canonical Vault directory.
   - **Vault FS -> CouchDB:** Watches Canonical Vault via `inotify` (debounced 250ms) and accepts direct API writes from the Web Portal / Agents, computing SHA-256 hash and upserting into CouchDB using optimistic revision (`_rev`) locking.
3. **Zero-Data-Loss Conflict Law (Auto-Fork):**
   - On any `_rev` mismatch or CouchDB `_conflicts` branch, the bridge **never** silently overwrites either version.
   - The winning revision remains at `<path>.md` (deterministic tie-breaker: human edit > agent edit; otherwise latest UTC timestamp), while the competing revision is materialized into `_conflicts/<slug>.<UTC-timestamp>.<actor>.conflict.md` and flagged in both the Web Portal and Obsidian plugin for one-click diff/merge.

## Consequences
### Positive
- Sub-second convergence across macOS, Windows, iOS, Android, Web Portal, and VPS agents.
- Zero echo storms (via content-hash idempotency) and zero silent data loss (via `_conflicts/` auto-forking + Git snapshots).

### Trade-offs
- Requires maintaining the lightweight Bridge Daemon as a supervised systemd service with health/lag metrics and dead-letter alerting.
- `vault-only` secrets (`Keys/`, `Finance/`) must be migrated out of the shared CouchDB database so they never touch unencrypted CouchDB docs.
