# Domain Model — Obsidian Living Brain

> Formal Domain-Driven Design (DDD) model derived from `/grill-with-docs` (ADRs `0001`–`0012`). All names strictly obey [glossary.md](glossary.md).

---

## 1. Bounded Context Map

```mermaid
flowchart LR
    subgraph Sync["1. Sync & Storage Context"]
        CV["Canonical Vault (FS)"]
        SE["Native Sync Engine (WSS + sync_log)"]
        GH["Git Historian (On-Demand CLI)"]
    end

    subgraph Security["2. Security & Policy Context"]
        ZG["Zone Gatekeeper"]
        ACL["Agent ACL Registry"]
        AUTH["Owner Passkey/OAuth"]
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

    subgraph Portal["6. Living Brain Portal Context"]
        WEB["brain-web (Embedded ViteJS + React)"]
        PLUG["brain-companion (Obsidian Sync + Control)"]
    end

    PLUG <-->|"WSS delta / ?since=seq"| SE
    SE <-->|"atomic write / notify"| CV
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
  - **Value Object: `RevisionSnapshot`** (Git commit SHA, actor signature, message, diff summary)
- **Hard Invariants:**
  1. **Echo-Loop Prevention:** Any incoming sync or FS write whose `content_sha256` equals the Canonical Vault file's SHA-256 MUST be a no-op and MUST NOT emit a duplicate `sync_log` sequence.
  2. **Zero Silent Overwrite:** On any `base_sha256` collision, the winning revision is preserved at `rel_path` (tie-breaker: `human > web > jev > agent`, else latest UTC) and the losing revision is **always** written to `_system/_conflicts/<slug>.<UTC>.<actor>.conflict.md`.
  3. **Derived State Purity:** Binary indexes (`/var/lib/brain/index.db`, vector stores, caches) MUST NEVER exist inside the Canonical Vault directory.

### Context 2: Security & Policy
- **Aggregate Root: `ZonePolicy`**
  - **Value Object: `SecurityZone`** — Enum `{ vault-only, private, public }`
  - **Entity: `AgentPrincipal`** (`agent_id`, `token_hash`, `read_prefixes[]`, `write_prefixes[]`, `can_propose_edits`, `rate_limit_rpm`)
  - **Entity: `OwnerSession`** (`session_id`, `webauthn_cred_id | oauth_sub`, `expires_at`, `revoked_at`)
- **Hard Invariants:**
  1. **Default-Deny Zone Precedence:** `vault-only` ALWAYS overrides `private` and `public`. Even if a note inside a blocked path sets `publish: true`, its computed `SecurityZone` remains `vault-only`.
  2. **External-API Airgap:** No content from a `vault-only` note may ever be indexed into SQLite, embedded, sent to TypeSafe AI's Jev API, returned to an Agent Principal, or served over HTTP.
  3. **Zero Enumeration:** Unauthenticated requests for any `private` or `vault-only` slug MUST return `404 Not Found` (identical body & timing to non-existent slugs), never `403`.
  4. **Zero Cross-Zone Link Leakage:** When rendering a `public` note, any `[[wikilink]]` pointing to a `private` or `vault-only` note MUST be rewritten to plain unlinked text before leaving `braind`.
  5. **No Edge Caching of Private Views:** Every response generated with `IsOwner == true` MUST carry `Cache-Control: private, no-store, max-age=0`.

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
