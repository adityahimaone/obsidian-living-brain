# Obsidian Living Brain

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

> A single-process Rust knowledge hub (**`braind`**), embedded **Vite + React** web portal (**`brain-web`**), cross-platform **Obsidian sync & control plugin** (**`brain-companion`**), **Streamable HTTP MCP** agent memory server, and **TypeSafe AI Jev** categorization engine — running in **~12–40 MB RAM** on a Linux VPS over **Tailscale**.

---

## Highlights

- **Single-Binary Rust Core (`braind`):** Serves TLS/HTTP web portal (via `rust-embed`), SQLite WAL (`FTS5` + vector cosine + wikilink graph + `sync_log`), native WebSocket delta sync, Streamable HTTP MCP (`/mcp` + `/run/braind/brain.sock`), Jev System-1 daemon, and on-demand `git` CLI snapshots in one process.
- **Full Vault Lock + Password & Biometric Passkeys:** Unauthenticated visitors see only a dithered Lock Screen (`401`/`404` on all data/studio routes). Sign in with **Argon2id** password + multi-device **WebAuthn FIDO2 Passkeys** (Touch ID, Face ID, Windows Hello, Android Biometric).
- **3-Pane Master-Detail Explorer & Miller Columns (`/browse`):** Clean `Tree | Folders` primary sidebar, collapsible Child File Sidebar with instant filter/sort/multi-select, and horizontal Obsidian-style Miller Columns with full note & folder CRUD + 30-day Soft-Delete Trash Bin.
- **Automated Vault Hygiene Scanner (`/studio/hygiene`):** Scans for Syncthing/sync conflicts, empty/untitled stubs, exact SHA-256 & same-title duplicates, and stale orphans (with optional Jev AI scoring), previewable side-by-side before bulk trashing.
- **Visual Knowledge Surfaces:** Interactive D3 Knowledge Tree, 60 FPS Graph View, native **JSON Canvas 1.0** viewer, and live **CodeMirror 6** editor with trackpad pinch-zoom isolation.
- **Cross-Platform Obsidian Plugin (`brain-companion`):** Mobile-compatible (`isDesktopOnly: false` — macOS, Windows, iOS, Android) WebSocket delta sync over Tailscale, SHA-256 echo-loop protection, conflict auto-forking, per-device `%` sync progress telemetry, and inline Jev/Proposal/Trash modals.
- **AI Agent Memory Fabric (MCP):** 8 scoped MCP tools (`get_tree_branch`, `search_memory`, `get_note`, `traverse_graph`, `write_memory`, `propose_edit`, `jev_classify`, `list_recent_activity`) with default-deny `vault-only` airgapping (`Keys/`, `Finance/`, secret regex scanner) and Staged Proposals for human notes.

---

## Repository Layout

```text
obsidian-living-brain/
├── LICENSE                         # MIT License
├── Makefile                        # Unified build, test, release & smoke-test targets
├── braind/                         # Rust workspace (crates/brain-core + crates/brain-server)
├── brain-web/                      # Vite + React 19 + TypeScript + @ui-sdk/react + dithercn portal
├── brain-companion/                # Cross-platform Obsidian sync + Jev/Proposal plugin
├── ops/                            # systemd unit, UFW hardening, backups, taxonomy.yaml, MCP configs, migration
├── scripts/                        # Release build helpers
└── docs/
    ├── architecture.md             # System blueprint, diagrams, SQLite DDL, MCP, taxonomy, migration
    ├── domain-model.md             # DDD Bounded Contexts, Aggregates, Hard Invariants, Domain Events
    ├── glossary.md                 # 33-term Ubiquitous Language Glossary
    └── adr/                        # Architecture Decision Records (0001–0019)
```

---

## Quick Start

### 1. Build All Components
```bash
# Build frontend (brain-web/dist/), Obsidian plugin (brain-companion/main.js), and single release binary (braind)
make release
```

### 2. Run Tests
```bash
make test
```

### 3. Configure & Deploy
- Copy [ops/braind.toml.example](ops/braind.toml.example) to `/etc/braind/braind.toml` and generate your Argon2id password hash via `braind hash-password`.
- Copy [ops/taxonomy.yaml](ops/taxonomy.yaml) to `<vault>/_system/taxonomy.yaml`.
- Follow [ops/DEPLOYMENT.md](ops/DEPLOYMENT.md) for systemd (`ops/braind.service`), UFW Tailscale/Cloudflare firewall rules (`ops/ufw-hardening.sh`), offsite backups (`ops/backup-offsite.sh`), and [ops/mcp-configs/](ops/mcp-configs/README.md) for Antigravity, Claude Code, Codex, Cursor, and Hermes Agent.

---

## Architecture & Decisions

- **Start here:** [System Architecture Blueprint](docs/architecture.md)
- **Domain boundaries & invariants:** [Domain Model](docs/domain-model.md)
- **Ubiquitous language:** [Glossary](docs/glossary.md)
- **All 19 Architecture Decision Records:**
  - [0001](docs/adr/0001-canonical-hub-and-transport.md) · [0002](docs/adr/0002-three-zone-security-model.md) · [0003](docs/adr/0003-living-brain-web-portal-scope.md) · [0004](docs/adr/0004-livesync-bridge-and-conflict-law.md) *(superseded)* · [0005](docs/adr/0005-agent-memory-write-policy.md)
  - [0006](docs/adr/0006-hybrid-brain-index-and-mcp.md) · [0007](docs/adr/0007-hybrid-jev-categorization-engine.md) · [0008](docs/adr/0008-hybrid-dual-tree-architecture.md) · [0009](docs/adr/0009-go-brain-core-and-lean-web-stack.md) *(superseded)* · [0010](docs/adr/0010-obsidian-web-fidelity.md)
  - [0011](docs/adr/0011-subdomain-edge-and-auth.md) · [0012](docs/adr/0012-single-process-rust-core-and-native-sync.md) · [0013](docs/adr/0013-full-vault-lock-and-password-passkey-auth.md) · [0014](docs/adr/0014-per-device-sync-telemetry-and-tailscale-discovery.md) · [0015](docs/adr/0015-ui-sdk-dithercn-and-viewport-gesture-isolation.md)
  - [0016](docs/adr/0016-master-detail-miller-explorer-and-note-crud.md) · [0017](docs/adr/0017-automated-vault-trash-and-hygiene-scanner.md) · [0018](docs/adr/0018-grouped-header-uisdk-migration-and-editorial-skeletons.md) · [0019](docs/adr/0019-batched-transactional-and-optimistic-delete-pipeline.md)

## License

Licensed under the [MIT License](LICENSE).
