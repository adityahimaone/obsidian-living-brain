# Domain Model — Obsidian Living Brain

> Formal Domain-Driven Design (DDD) model derived from `/grill-with-docs` v3.2 (ADRs `0001`–`0019`). All names strictly obey [glossary.md](glossary.md).

---

## 1. Bounded Context Map

```mermaid
flowchart LR
    subgraph Sync["1. Sync & Storage Context"]
        CV["Canonical Vault (FS + _system/_trash)"]
        SE["Native Sync Engine (WSS + sync_log)"]
        TR["Soft-Delete Trash Bin (trashed_items + 30d Sweep)"]
        DEV["Device Telemetry (sync_devices + Tailscale Discovery)"]
        GH["Git Historian (On-Demand CLI)"]
    end

    subgraph Security["2. Security & Policy Context"]
        ZG["Zone Gatekeeper"]
        ACL["Agent ACL Registry"]
        AUTH["Full Vault Lock Gate (Argon2id + webauthn-rs Passkeys)"]
    end

    subgraph Knowledge["3. Knowledge Graph & Tree Context"]
        IDX["Hybrid Brain Index (SQLite)"]
        TP["Tree & Canvas Projector"]
        TAX["Taxonomy Manifest"]
    end

    subgraph JevCtx["4. Jev Categorization Context"]
        JEV["Jev Daemon (Choice/Score/Noul)"]
        TRQ["Triage Queue"]
    end

    subgraph Agents["5. Agent Memory Context"]
        MCP["Streamable HTTP MCP"]
        LAPI["Local VPS Agent API"]
        PROP["Staged Proposal Queue"]
    end

    subgraph Portal["6. Living Brain Portal & Hygiene Context"]
        WEB["brain-web (3-Pane Master-Detail + /browse Miller Explorer)"]
        HYG["Vault Hygiene Scanner (/studio/hygiene)"]
        PLUG["brain-companion (Obsidian Sync + Control)"]
    end

    PLUG <-->|"WSS delta / ?since=seq / status frames"| SE
    SE -->|"upsert progress"| DEV
    SE <-->|"atomic write / notify"| CV
    TR <-->|"quarantine / restore / purge"| CV
    TR -->|"WS delete / upsert delta"| SE
    DEV -->|"GET /api/devices + SSE"| WEB
    DEV -->|"GET /api/plugin/devices"| PLUG
    CV -->|"debounced git CLI"| GH

    CV -->|"NoteUpserted"| ZG
    ZG -->|"zone-tagged event (never vault-only)"| IDX
    ZG -->|"non-vault-only Inbox event"| JEV

    TAX --> JEV
    TAX --> TP
    JEV -->|"confidence >= 0.85"| CV
    JEV -->|"confidence < 0.85 / sensitive"| TRQ

    IDX --> TP
    TP -->|"write .canvas"| CV

    AUTH --> WEB
    ACL --> MCP
    ACL --> LAPI
    IDX -->|"zone-filtered SQL"| WEB
    IDX -->|"acl-filtered SQL"| MCP
    IDX -->|"acl-filtered SQL"| LAPI

    MCP -->|"scoped write"| CV
    MCP -->|"human-note edit"| PROP
    LAPI -->|"scoped write"| CV
    LAPI -->|"human-note edit"| PROP

    WEB <-->|"edit / approve"| PROP
    WEB <-->|"triage decision"| TRQ
    WEB <-->|"bulk-trash / restore"| TR
    HYG -->|"scan metadata (non-vault-only)"| IDX
    HYG -.->|"optional Noul/Score"| JEV
    HYG -->|"bulk-trash selected"| TR
    PLUG <-->|"Tailnet control API"| TRQ
    PLUG <-->|"Tailnet control API"| PROP
```

---

## 2. Bounded Contexts & Aggregates

### Context 1: Sync & Storage
- **Aggregate Root: `VaultDocument`**
  - **Identity:** `note_id` (stable UUIDv7 stored in YAML frontmatter `id:`; survives file renames and Jev folder moves!)
  - **Attributes:** `rel_path`, `content_sha256`, `sync_seq`, `raw_markdown`, `frontmatter`, `updated_at`, `last_actor` (`human:<device>` | `agent:<id>` | `jev` | `web`)
  - **Child Entity: `ConflictFork`** (`fork_path`, `base_sha256`, `losing_actor`, `created_at`, `resolved_at`)
  - **Entity: `TrashedItem`** (`id`, `note_id`, `original_rel_path`, `trash_rel_path` (`_system/_trash/<ts>__<encoded-path>`), `title`, `content_sha256`, `word_count`, `size_bytes`, `backlinks_count`, `deleted_by`, `reason`, `deleted_at`, `expires_at` (`deleted_at + 30d`), `restored_at`, `purged_at`) — ADR-0016
  - **Entity: `SyncDevice`** (`device_id`, `device_name`, `platform`, `role` (`hub | client`), `tailnet_ip`, `last_sync_seq`, `head_seq`, `synced_files`, `total_files`, `progress_pct`, `state` (`synced | syncing | behind | offline | conflict`), `pending_ops`, `app_version`, `is_tailscale_online`, `is_ws_connected`, `last_seen_at`, `updated_at`) — ADR-0014
  - **Value Object: `RevisionSnapshot`** (Git commit SHA, actor signature, message, diff summary)
- **Hard Invariants:**
  1. **Echo-Loop Prevention:** Any incoming sync or FS write whose `content_sha256` equals the Canonical Vault file's SHA-256 MUST be a no-op and MUST NOT emit a duplicate `sync_log` sequence.
  2. **Zero Silent Overwrite:** On any `base_sha256` collision, the winning revision is preserved at `rel_path` (tie-breaker: `human > web > jev > agent`, else latest UTC) and the losing revision is **always** written to `_system/_conflicts/<slug>.<UTC>.<actor>.conflict.md`.
  3. **Derived State Purity:** Binary indexes (`/var/lib/brain/index.db`, vector stores, caches) MUST NEVER exist inside the Canonical Vault directory.
  4. **Non-Destructive Telemetry Merge (ADR-0014):** Periodic 30-second VPS `tailscale status --json` peer discovery enriches `tailnet_ip`, `is_tailscale_online`, and registers offline peers (with VPS Hub pinned at `100%` / `synced`), but MUST NEVER overwrite higher-precision live sync progress (`last_sync_seq`, `synced_files`, `progress_pct`, `state: syncing|conflict`) reported by an active `brain-companion` WebSocket session.
  5. **Soft-Delete Sync Law (ADR-0016):** Online single (`DELETE /api/notes/:slug`) and bulk (`POST /api/notes/bulk-trash`) deletions MUST NEVER immediately unlink a note permanently. Instead, `braind` MUST atomically move the file to `_system/_trash/<ts>__<encoded-path>`, persist a `TrashedItem` with `expires_at = deleted_at + 30 days`, purge active index/graph/tree rows, append a `sync_log` `delete` op and broadcast a WebSocket `delete` delta to Mac/Windows/Android, and schedule an attributed Git commit. Restoring reverses the move, reindexes, and broadcasts a WebSocket `upsert` delta; permanent unlink occurs only via explicit Trash purge/empty or the automatic 30-day expiry sweep.
  6. **Atomic Link-Preserving Rename (ADR-0016):** `PATCH /api/notes/:slug/rename` MUST validate against path traversal and `vault-only` prefixes, preserve frontmatter UUIDv7 `id:`, rewrite path-qualified wikilinks across active notes, broadcast a WebSocket `rename` delta, and commit to Git.
  7. **Batched Transactional Delete Invariant (ADR-0019):** Multi-file (`soft_delete_paths_batch`) and recursive folder (`soft_delete_folder`) soft-deletes MUST execute inside `tokio::task::spawn_blocking` using **one single SQLite WAL transaction (`BEGIN IMMEDIATE ... COMMIT`)**, reuse indexed `notes` metadata (`word_count`, `size_bytes`, `content_sha256`, `title`) to skip redundant disk hashing, emit **one single `VaultBatchDeleted` (`vault_batch_deleted`) SSE event** (never `N` per-file SSE broadcasts), and schedule one debounced Git commit.

### Context 2: Security & Policy
- **Aggregate Root: `ZonePolicy`**
  - **Value Object: `SecurityZone`** — Enum `{ vault-only, private, public }`
  - **Entity: `AgentPrincipal`** (`agent_id`, `token_hash`, `read_prefixes[]`, `write_prefixes[]`, `can_propose_edits`, `rate_limit_rpm`)
  - **Entity: `OwnerSession`** (`session_id`, `auth_method` (`passkey | password | dev_token`), `expires_at`, `revoked_at`)
  - **Entity: `WebAuthnCredential`** (`id`, `credential_id`, `label`, `passkey_json`, `created_at`, `last_used_at`) — bound to `webauthn_rp_id` (`notes.adityahimaone.space`, ADR-0013)
- **Hard Invariants:**
  1. **Default-Deny Zone Precedence:** `vault-only` ALWAYS overrides `private` and `public`. Even if a note inside a blocked path sets `publish: true`, its computed `SecurityZone` remains `vault-only`.
  2. **External-API Airgap:** No content from a `vault-only` note may ever be indexed into SQLite, embedded, sent to TypeSafe AI's Jev API, returned to an Agent Principal, or served over HTTP.
  3. **Full Vault Lock Gate (ADR-0013):** On the public web plane (`https://notes.adityahimaone.space`), unauthenticated requests to `/api/notes*`, `/api/tree`, `/api/graph`, `/api/canvases*`, `/api/search`, `/api/events`, `/api/devices`, and `/api/assets/*` MUST return `401 Unauthorized` (`{"error":"authentication_required"}`); `/api/studio/*` MUST return `404 Not Found`; `GET /n/:slug` MUST serve bare `index.html` with zero injected note title, OG tags, or HTML body.
  4. **Rate-Limited Password & Real Cryptographic Passkeys (ADR-0013):** `POST /api/auth/login` verifies `owner_password_hash` with Argon2id under per-IP rate limiting (`429 rate_limited`); WebAuthn registration and assertion verify real FIDO2 cryptographic challenges (5 min ephemeral TTL) via `webauthn-rs`.
  5. **No Edge Caching of Private Views:** Every authenticated response (`IsOwner == true`) MUST carry `Cache-Control: private, no-store, max-age=0` and `Vary: Cookie`.

### Context 3: Knowledge Graph & Tree
- **Aggregate Root: `KnowledgeTree`**
  - **Entity: `TreeNode`** (`node_path` e.g. `engineering/infrastructure/tailscale`, `label`, `disk_spine_dir`, `parent_path`, `description`, `color`, `note_count`, `avg_maturity`)
  - **Value Object: `NotePlacement`** (`note_id`, `primary_tree_path`, `tree_facets[]`, `maturity_score`, `note_type`)
  - **Value Object: `GraphEdge`** (`source_note_id`, `target_note_id`, `edge_type`: `wikilink | embed | tree_parent | facet | agent_ref`)
  - **Projection: `CanvasProjection`** (Deterministic JSON Canvas 1.0 layout emitted to `60-Canvases/*.canvas`)
- **Hard Invariants:**
  1. Every classified note has **exactly one** physical path on the Disk Spine and **exactly one** `primary_tree_path`, plus `0..N` secondary `tree_facets`.
  2. Every `primary_tree_path` MUST exist in `_system/taxonomy.yaml` (preventing uncontrolled taxonomy sprawl unless the owner approves a new branch).
  3. Public Graph & Tree projections MUST be computed strictly from `WHERE security_zone = 'public'`; private node counts MUST NOT inflate public parent counters.

### Context 4: Jev Categorization
- **Aggregate Root: `ClassificationRun`**
  - **Identity:** `run_id`
  - **Input:** `note_id`, `content_sha256`, `taxonomy_version`
  - **Value Object: `JevJudgment`**
    - `primary_choice`: `{ label, probability, confidence, top_k[] }`
    - `facet_nouls`: `map[facet_label]float64` (multi-label probabilities)
    - `note_type_choice`: `{ label, confidence }`
    - `maturity_score`: `{ mean: 1.0..5.0, confidence }`
    - `is_sensitive_candidate`: `float64` (`0.0..1.0` Noul)
    - `suggest_public`: `float64` (`0.0..1.0` Noul)
  - **State Machine:** `PENDING` → `AUTO_APPLIED` | `QUEUED_FOR_TRIAGE` → `APPROVED` | `OVERRIDDEN` | `DISMISSED`
- **Hard Invariants:**
  1. **Auto-File Gate:** A note is auto-moved out of `00-Inbox/` **if and only if** `primary_choice.confidence >= 0.85` AND `is_sensitive_candidate < 0.20` AND `note.jev_locked != true`.
  2. **Human Sovereignty:** If the owner manually overrides a note's `tree_path` (sets `jev_locked: true`), the Jev Daemon MUST NOT auto-move it again unless explicitly triggered via `jev_reclassify: true`.
  3. **Auto-Publish Prohibition:** Jev may set `suggest_public: true` in Triage metadata, but MUST NEVER set `publish: true` autonomously.
  4. **Link-Preserving Move:** When Jev moves a file from `00-Inbox/foo.md` to `30-Knowledge/Dev/foo.md`, `braind` updates any path-qualified incoming links and preserves `id:` so Graph/MCP references never break.

### Context 5: Agent Memory
- **Aggregate Root: `MemoryWriteRequest`**
  - **Direct Write:** Permitted iff `target_path` matches one of `AgentPrincipal.write_prefixes[]` AND target note is not owned solely by human outside scoped namespaces.
  - **Aggregate Root: `StagedProposal`** (`proposal_id`, `agent_id`, `target_note_id`, `base_sha256`, `unified_diff`, `rationale`, `status`: `OPEN | APPROVED | REJECTED | STALE`)
- **Hard Invariants:**
  1. Every agent-authored note MUST carry `author_type: agent`, `author_id`, `source_run`, `updated_at`, and `confidence` in YAML frontmatter.
  2. If the human edits `target_note_id` before a `StagedProposal` is approved (`current_sha256 != base_sha256`), the proposal transitions to `STALE` and requires conflict-aware rebase or re-generation—never blind patch application.

### Context 6: Living Brain Portal & Vault Hygiene
- **Value Object: `HygieneScanReport`** (ADR-0017)
  - **Attributes:** `scanned_at`, `total_files_scanned`, `include_jev`, `summary_counts`, plus 4 categorized candidate lists:
    - `sync_conflicts[]` (`*.sync-conflict-*`, `*.conflict.md`, `_conflicts/*`)
    - `empty_untitled[]` (0-byte files, `Untitled*.md/.canvas/.base`, `< 15 words` stubs with `0` backlinks)
    - `duplicates[]` (Exact `content_sha256` & same-normalized-title groups containing a recommended `keep_copy` ranked by backlinks → Disk Spine path → recency, plus `redundant_copies[]` with path, byte size, word count, backlink count, and `updated_at`)
    - `stale_orphans[]` (`> 90 days` untouched, `0` incoming + `0` outgoing links, `< 80 words`, optionally enriched with `jev_trash_prob: Noul("is_low_value_trash")` and `jev_keep_value: Score("keep_value")`)
  - **Per-Candidate Metadata:** `rel_path`, `category`, `size_bytes`, `word_count`, `backlinks_count`, `updated_at`, `recommended_precheck`, `warning_badge` (`⚠ N backlinks` when `backlinks_count > 0`)
- **Hard Invariants:**
  1. **Zero Auto-Precheck on Linked or Substantive Notes (ADR-0017):** `recommended_precheck` MUST ALWAYS be `false` for any note where `backlinks_count > 0` OR `word_count >= 150`.
  2. **Vault-Only & Trash Exclusion (ADR-0017):** Hygiene scans and optional Jev trash scoring MUST strictly exclude `vault-only` paths and `_system/_trash/` quarantine files.
  3. **Hierarchy-Only Primary Rail (ADR-0016):** Pane 1 of `brain-web` renders `Tree | Folders` hierarchy nodes only; leaf note lists live exclusively in the collapsible Pane 2 **Child File Sidebar** or the dedicated `/browse` **Miller Columns Explorer**.
  4. **Optimistic Snapshot Rollback & Zero-Native Controls (ADR-0018, ADR-0019):** `brain-web` executes 100% of interactive controls via `@ui-sdk/react` primitives (`UiSelect`, `UiCheckbox`, `UiSwitch`, `UiMenu`, `UiAlertDialog`) inside a Grouped 4-Item Header IA (`Dashboard`, `Browse`, `Visualize ▾`, `Studio ▾`), and any Optimistic Vault Mutation (`BrainContext` pruning during delete) MUST capture a pre-mutation snapshot and roll back automatically on API error while suppressing SSE refetch storms during settle.

---

## 3. Domain Events Backbone (Internal `braind` Event Bus)

All subsystems inside `braind` communicate asynchronously via typed in-process domain events (persisted to SQLite outbox for crash recovery):

| Event | Producer | Consumers | Effect |
| :--- | :--- | :--- | :--- |
| `VaultDocumentChanged` | Native Sync Engine / Web Editor / Agent API | Zone Gatekeeper → Indexer, Jev Daemon, Git Historian | Computes SHA-256 & Zone; appends `sync_log`; updates FTS5/vec/Graph; triggers Jev if eligible; schedules Git commit |
| `ConflictForkCreated` | Native Sync Engine | Indexer, Web Portal SSE, Obsidian Companion | Surfaces conflict badge in Web & Obsidian for 1-click diff/merge |
| `JevClassificationCompleted` | Jev Daemon | Auto-Filer OR Triage Queue, Web Portal SSE | Moves high-confidence note + updates frontmatter, OR enqueues for human review |
| `TriageDecisionRecorded` | Web Triage Console / Obsidian Companion | Canonical Vault, Taxonomy Feedback Log | Applies chosen `tree_path`, sets `jev_locked: true`, logs few-shot example candidate |
| `KnowledgeTreeMutated` | Indexer / Taxonomy Watcher | Tree & Canvas Projector, Web Portal SSE | Regenerates affected `60-Canvases/*.canvas` files and pushes live tree diff to open browsers |
| `AgentProposalSubmitted` | MCP Server / Local Agent API | Proposal Queue, Web Portal SSE, Obsidian Companion | Notifies owner of pending diff against human-authored note |
| `AgentProposalApproved` | Web Agent Inspector / Obsidian Companion | Canonical Vault, Native Sync Engine, Git Historian | Applies unified diff atomically, broadcasts delta to devices, commits with `agent(<id>)+approved-by(owner)` |
| `DeviceSyncUpdated` (`device_sync_updated`) | Native Sync Engine / Tailscale Peer Discovery | `sync_devices` SQLite Table, Web Portal SSE (`/api/events`) | Updates device sync progress (`%`, `last_sync_seq / head_seq`, `state`, online status) and streams live telemetry to Sidebar & Dashboard |
| `NoteRenamed` | Web CRUD API (`PATCH /api/notes/:slug/rename`) | Canonical Vault, Indexer, Native Sync Engine, Git Historian | Atomically moves file preserving `id:`, rewrites path-qualified wikilinks, broadcasts WS `rename` delta, commits to Git |
| `NoteTrashed` | Web CRUD API (`DELETE /api/notes/:slug`) | Soft-Delete Trash Bin, Indexer, Native Sync Engine, Git Historian, Web SSE | Quarantines single file in `_system/_trash/`, inserts 30-day `trashed_items` row, purges active index/graph/tree, broadcasts WS `delete` delta, commits to Git |
| `VaultBatchDeleted` (`vault_batch_deleted`) | Batched Trash Pipeline (`soft_delete_paths_batch`, `soft_delete_folder` — ADR-0019) | Soft-Delete Trash Bin, Indexer (single WAL tx), Native Sync Engine, Git Historian (single debounced commit), Web Portal SSE (`/api/events`) | Atomically quarantines `N` files/folder entries in one `BEGIN IMMEDIATE ... COMMIT` SQLite WAL transaction reusing indexed metadata, emits **one** batched SSE event (`deleted_paths`, `trashed_ids`, `count`, `new_trash_count`) preventing refetch storms, broadcasts WS `delete` deltas, and reconciles `BrainContext` optimistic state |
| `NoteRestored` | Trash Bin API (`POST /api/studio/trash/:id/restore`) | Canonical Vault, Indexer, Native Sync Engine, Git Historian, Web SSE | Moves file out of `_system/_trash/` to `original_rel_path`, reindexes OFM/FTS5/Graph/Tree, broadcasts WS `upsert` delta, commits to Git |
