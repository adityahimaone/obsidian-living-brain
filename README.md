# Obsidian Living Brain — Architecture & Decision Record

> Produced via `/grill-with-docs` — a relentless 3-round architectural interview grounded in the live vault at `/Users/adityahimawan/Documents/Obsidian`.

## Documentation Tree

```text
obsidian-memory-architecture/
├── README.md
└── docs/
    ├── architecture.md                                # Full system blueprint, diagrams, SQLite DDL, MCP, taxonomy, migration
    ├── domain-model.md                                # DDD Bounded Contexts, Aggregates, Hard Invariants, Domain Event Bus
    ├── glossary.md                                    # 33-term Ubiquitous Language Glossary
    └── adr/
        ├── 0001-canonical-hub-and-transport.md                      # VPS 24/7 hub + Tailscale + real-time sync/Git + derived DB separation
        ├── 0002-three-zone-security-model.md                        # vault-only / private / public strict zones (Amended by ADR-0013)
        ├── 0003-living-brain-web-portal-scope.md                    # Full Living Brain Web App (Reader, Editor, Graph, Tree, Triage, Inspector)
        ├── 0004-livesync-bridge-and-conflict-law.md                 # [Superseded by ADR-0012] Original CouchDB bridge (Conflict Law retained)
        ├── 0005-agent-memory-write-policy.md                        # Scoped Direct-Write Namespaces + Provenance + Staged Proposals
        ├── 0006-hybrid-brain-index-and-mcp.md                       # Single-file SQLite WAL (FTS5 + sqlite-vec + Graph + Jev Router) + MCP
        ├── 0007-hybrid-jev-categorization-engine.md                 # 24/7 VPS Jev Daemon (Choice/Score/Noul) + unified Obsidian plugin
        ├── 0008-hybrid-dual-tree-architecture.md                    # Clean Disk Spine + Multi-Axis Living Knowledge Tree + Auto .canvas
        ├── 0009-go-brain-core-and-lean-web-stack.md                 # [Superseded by ADR-0012] Original Go + CouchDB + Caddy stack
        ├── 0010-obsidian-web-fidelity.md                            # Full OFM (pulldown-cmark) + interactive JSON Canvas 1.0 viewer
        ├── 0011-subdomain-edge-and-auth.md                          # Dual-plane edge + Origin TLS + zero-leak routing (Amended by ADR-0013)
        ├── 0012-single-process-rust-core-and-native-sync.md         # 1-process Rust braind (~12-25 MB RAM), Native WSS Sync, embedded Vite/React
        ├── 0013-full-vault-lock-and-password-passkey-auth.md        # Full Vault Lock Gate + Argon2id Password + real webauthn-rs Passkeys
        ├── 0014-per-device-sync-telemetry-and-tailscale-discovery.md # sync_devices telemetry + WS status frames + 30s Tailscale peer discovery
        ├── 0015-ui-sdk-dithercn-and-viewport-gesture-isolation.md   # @ui-sdk/react + dithercn.dev ordered dither + Emil craft + pinch-zoom guard
        ├── 0016-master-detail-miller-explorer-and-note-crud.md      # 3-pane master-detail + /browse Miller columns + online CRUD & soft-delete trash
        ├── 0017-automated-vault-trash-and-hygiene-scanner.md        # /studio/hygiene 4-category scanner + Jev stale-orphan scoring + safety guardrails
        ├── 0018-grouped-header-uisdk-migration-and-editorial-skeletons.md # Grouped 4-item header IA + 100% @ui-sdk/react controls + zero-CLS editorial skeletons
        └── 0019-batched-transactional-and-optimistic-delete-pipeline.md   # Single-WAL-tx spawn_blocking batch trash + vault_batch_deleted SSE + 0ms optimistic UI
```

## Quick Links
- **Start here:** [System Architecture Blueprint](docs/architecture.md)
- **Domain boundaries & invariants:** [Domain Model](docs/domain-model.md)
- **Ubiquitous language:** [Glossary](docs/glossary.md)
- **All 19 Architecture Decision Records:** `docs/adr/0001-*.md` through `docs/adr/0019-*.md`
