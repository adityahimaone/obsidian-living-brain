# ADR-0012: Ultra-Lightweight Single-Process Rust Core (`braind`), Native WebSocket Sync & Direct Origin TLS

- **Status:** Accepted (Supersedes [ADR-0004](0004-livesync-bridge-and-conflict-law.md) and [ADR-0009](0009-go-brain-core-and-lean-web-stack.md))
- **Date:** 2026-12-06
- **Deciders:** Aditya Himawan

## Context
Even after replacing SvelteKit SSR with an embedded ViteJS + React SPA, the previous 3-process stack (`braind` + CouchDB + Caddy) still required **~210–330 MB RAM** on the VPS—with **~150–250 MB (80%) consumed solely by CouchDB's Erlang VM** and another **~20 MB** by Caddy.

The owner requires maximum minimalism—**fast, reliable, and ultra-lightweight**—leaving virtually all VPS memory free for autonomous agents (Hermes Agent, Stockpick/Trading bots) while still guaranteeing **instant sub-second sync across macOS, Windows, iOS, and Android**, zero silent data loss, and full React DX for the web UI and Obsidian plugin.

## Decision
Collapse the entire VPS footprint into **ONE single static Rust binary (`braind`)** running in **~12–25 MB idle RAM (<40 MB under burst)**—eliminating CouchDB, the Bridge Daemon, Caddy, and Node/Bun completely:

1. **Single-Process Rust Core (`braind` — ~12–25 MB RAM):**
   - **Async Runtime & Web/TLS:** `tokio` + `axum` + `rustls`
     - Public Plane (`:443`): Direct TLS 1.3 termination using a free **15-year Cloudflare Origin Certificate** (Full SSL Strict behind Cloudflare Proxy; zero separate reverse proxy process, zero ACME memory overhead).
     - Tailnet Plane (`<tailnet-ip>:8787`): Private WireGuard-encrypted listener for Native Obsidian Sync (`WSS /sync/ws`, `HTTP /sync/*`), Streamable HTTP MCP (`/mcp`), and Companion Control API (`/api/plugin/*`).
     - Local VPS Plane (`/run/braind/brain.sock`): Sub-millisecond Unix socket for Hermes Agent and Stockpick bots.
   - **Embedded ViteJS + React Portal (`rust-embed`):**
     - `brain-web` (Vite + React + TypeScript) compiles to static assets embedded directly inside `braind` (**0 MB extra server process**).
     - On initial Public Garden loads (`/n/:slug`), Rust injects `<title>`, OpenGraph `<meta>` tags, and SQLite-cached `<article>` HTML into `index.html` in **<0.5 ms** before React hydrates (`React.lazy` splits CodeMirror 6, WebGL Graph, D3 Knowledge Tree, JSON Canvas 1.0, Mermaid, and KaTeX).
   - **Parser & Hybrid Index (`rusqlite` + `pulldown-cmark`):**
     - Bundled SQLite WAL (`/var/lib/brain/index.db`) with `FTS5` + `sqlite-vec` + Wikilink/Tree graph + monotonic `sync_log`.
     - Zero local ONNX/ML models in RAM: embeddings for changed chunks are computed via lightweight external API calls on note delta (**0 MB idle RAM**).
   - **Git Historian (Zero Idle RAM):**
     - Shells out to the system `git` binary on debounced 5-minute dirty checkpoints and exits immediately—holding zero packfile cache in RAM.
   - **Auth, Jev & Tree:**
     - `webauthn-rs` (Passkey/WebAuthn + OAuth), `reqwest` (TypeSafe AI Jev `Choice`/`Score`/`Noul`), `notify` (local FS watcher), and deterministic JSON Canvas 1.0 generator.

2. **Native WebSocket Revision-Cursor Sync Engine (Replaces CouchDB + LiveSync + Bridge Daemon):**
   - **Single Source of Truth:** Canonical Vault FS + SQLite monotonic `sync_seq` revision log (eliminates CouchDB double storage and chunk translation).
   - **Unified Obsidian Plugin (`brain-companion`, TypeScript, ~60 KB):** Works identically on **macOS, Windows, iOS, and Android** over Tailscale:
     - **Real-Time Mode:** Persistent WebSocket (`wss://<tailnet-ip>:8787/sync/ws`) pushes local saves immediately with `(rel_path, base_sha256, content)` and receives live deltas from other devices, Web edits, agents, and Jev in `<50 ms`.
     - **Offline / Mobile Wake-Up Catch-Up:** On reconnect, sends `GET /sync/changes?since=<last_sync_seq>` to pull all missed creates/edits/renames/deletes atomically.
     - **Optimistic Concurrency & Auto-Fork Conflict Law (Preserved):** If `base_sha256 != server_current_sha256`, `braind` keeps the deterministic winner (`human > web > jev > agent`, else latest UTC) at `<rel_path>` and writes the competing revision to `_system/_conflicts/<slug>.<UTC>.<actor>.conflict.md`, immediately pushing the fork and notifying Web & Obsidian.
     - **Unified Control Plane:** Also provides Jev `Classify Now`, Triage Queue, Staged Agent Proposals, and Conflict Fork resolution—one plugin to install per device.

### Total VPS Footprint
| Component | Process | Target RAM |
| :--- | :--- | :--- |
| **`braind`** (Rust: Native Sync + SQLite FTS5/vec + Graph + Jev + Tree/Canvas + Git + MCP + Embedded Vite/React + Origin TLS) | **1 single `systemd` process** | **~12–25 MB idle (<40 MB peak)** |

## Consequences
### Positive
- **~10x lower VPS memory** (~12–25 MB vs ~210–330 MB); zero GC pauses; **1 single OS process** to monitor, update, and back up.
- Eliminates the entire CouchDB ↔ Filesystem bridge failure class and double-storage overhead.
- Unifies sync, Jev triage, and agent proposal review inside one lightweight TypeScript Obsidian plugin (`brain-companion`).

### Trade-offs
- We own and test the ~400-line WebSocket + `sync_seq` revision-cursor sync protocol and `brain-companion` plugin (mitigated by strict SHA-256 idempotency, atomic temp-file writes, `_conflicts/` auto-forking, and Git snapshots as an absolute safety net).
- Rust compile times are longer than Go during development (mitigated by clean workspace crate splitting and `cargo-watch` / release CI builds).
