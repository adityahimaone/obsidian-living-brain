# ADR-0001: VPS 24/7 Canonical Hub over Tailscale with Real-Time Sync and Git History

- **Status:** Accepted (Sync transport refined by [ADR-0012](0012-single-process-rust-core-and-native-sync.md) — native Rust WebSocket sync replaces CouchDB LiveSync)
- **Date:** 2026-12-06
- **Deciders:** Aditya Himawan

## Context
The current Obsidian setup on macOS (`/Users/adityahimawan/Documents/Obsidian`) suffers from three structural issues discovered during initial audit:
1. **Split-brain vault layout:** `.obsidian/` exists at both the vault root and inside `Notes/`, while Syncthing (`.stfolder`) only syncs `Notes/`—leaving `CPNS-2026/`, `Excalidraw/`, `Templates/`, and `*.canvas` unsynced.
2. **Unreliable / manual-feeling sync:** Peer-to-peer Syncthing relies on peers being online simultaneously, struggles with iOS/Android background execution, and lacks atomic version history.
3. **Database corruption risk:** A 227 MB `.evomem.db` binary sits directly inside the vault root; replicating live SQLite/vector databases over file-level sync risks corruption and bandwidth thrashing.

The system must serve four fleets simultaneously: macOS + Windows + Linux VPS, iOS/Android mobile, local coding agents (Antigravity, Claude Code, Codex, Cursor via MCP), and 24/7 autonomous VPS agents (Hermes Agent, Stockpick/Trading bots, cron jobs), while staying **fast, reliable, and lightweight**.

## Decision
1. **VPS as 24/7 Canonical Hub:** The Linux VPS is the always-on authority for the unified vault, derived search/graph indexes, Git history, Web Portal, and Agent APIs.
2. **Tailscale as Transport Layer:** All device-to-VPS sync, remote MCP calls, and private admin traffic route over Tailscale (WireGuard mesh)—eliminating public sync relays, NAT traversal flakiness, and unencrypted LAN/WAN hops.
3. **Real-Time Multi-Device Sync + Immutable Git History:**
   - Devices (macOS, Windows, iOS, Android) sync continuously with the VPS over Tailscale via `braind`'s native WebSocket revision-cursor sync (ADR-0012) for sub-second propagation, offline catch-up, and mobile reliability without CouchDB RAM overhead.
   - The VPS maintains a canonical Git repository with automated commit snapshots (e.g., debounced / periodic commits + tagged milestones) and off-VPS encrypted backup push, guaranteeing zero silent data loss and full rollback.
4. **Derived State Strictly Outside Sync:** `.evomem.db`, vector embeddings, search indexes, and build caches MUST live outside the synced vault directory (e.g., `/var/lib/brain/indexes/`) and be regenerated/updated from the Canonical Vault.
5. **Single Unified Vault Cleanup:** Merge/normalize the split `Obsidian/` vs `Obsidian/Notes/` layout so one clean root vault exists with explicit `.obsidian` config sync rules.

## Consequences
### Positive
- Mobile (iOS/Android) gets reliable near-real-time sync without fighting Syncthing mobile background kills.
- 24/7 VPS agents (Hermes, Stockpick) and the Web Portal always read/write against an always-on local hub with sub-millisecond disk/IPC latency.
- Git gives full diff history, blame (human vs agent commits), and instant disaster recovery.

### Trade-offs & Open Questions (To Resolve in Round 2)
- **LiveSync <-> Filesystem Bridge:** LiveSync stores chunked documents in CouchDB, while Git, agents, and the Web App need a canonical filesystem or unified document API. We must decide the exact bridge architecture and conflict-resolution law between CouchDB and disk (and whether E2EE is handled by Tailscale + VPS disk encryption vs LiveSync client-side E2EE).
- **Resource Footprint:** CouchDB + Web App + Search/Graph Index must be tuned tightly so VPS RAM/CPU stays lightweight.
