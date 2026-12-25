# System Architecture Blueprint — Obsidian Living Brain

> **Status:** Locked via `/grill-with-docs` v3.2 (ADRs `0001`–`0019`, [glossary.md](glossary.md), [domain-model.md](domain-model.md))
> **Target Properties:** Fast (<10ms local queries, 0 ms optimistic UI deletes backed by single-transaction batched WAL trash, zero-leak dithered Lock Screen), Reliable (zero silent data loss, Git-backed, auto-forking conflicts, 30-day Soft-Delete Trash Bin, live Per-Device Sync Telemetry), Ultra-Lightweight (**1 single OS process**, **~12–25 MB idle RAM**, zero CouchDB, zero Node/Bun on VPS), Zero-Leak (Full Vault Lock Gate + `vault-only` airgap + Argon2id/WebAuthn Passkeys), Grouped 4-Item Header IA + 100% `@ui-sdk/react` Zero Native Controls + Zero-CLS Editorial Skeletons + Living Tree + 3-Pane Master-Detail + Miller Columns Explorer (`/browse`) + Vault Hygiene Scanner (`/studio/hygiene`) + Graph + Agent Memory + 24/7 Jev Intelligence + Editorial UI Craft.

---

## 1. System Topology & Dual-Plane Network Architecture

```mermaid
flowchart TB
    subgraph PublicNet["Public Internet"]
        VIS["Unauthenticated Visitors (Full Vault Lock Screen Only — 401/404 APIs)"]
        OWNWEB["Owner Browser Anywhere (WebAuthn Passkey + Argon2id Password)"]
        JEVAPI["TypeSafe AI — Jev API (Choice / Score / Noul)"]
        BACKUP["Off-VPS Encrypted Git Remote (Private Repo / Restic)"]
    end

    subgraph Edge["Edge Layer"]
        CF["Cloudflare Proxy (Orange Cloud + Bypass Cache on Session Cookie)"]
    end

    subgraph Tailnet["Private Tailscale WireGuard Mesh (100.x.y.z)"]
        MAC["macOS Obsidian + brain-companion"]
        WIN["Windows Obsidian + brain-companion"]
        MOB["iOS / Android Obsidian + brain-companion"]
        LOCAG["Local Coding Agents (Antigravity, Claude Code, Codex, Cursor)"]
        VAULTONLY["Separate Local/E2EE Vault-Only (Keys/, Finance/)"]
    end

    subgraph VPS["24/7 Linux VPS — Canonical Hub (LUKS Encrypted Disk, 1 OS Process Total)"]
        subgraph Core["braind — Single-Binary Rust Core (~12-25 MB RAM)"]
            TLS["Direct rustls TLS 1.3 (:443 Cloudflare Origin Cert) + Embedded brain-web (@ui-sdk + dithercn + rust-embed)"]
            SYNC["Native Sync Engine (WSS /sync/ws + /sync/changes?since=seq + Status Frames + Auto-Fork)"]
            TSDISC["Tailscale Peer Discovery (30s tailscale status --json -> sync_devices + SSE)"]
            GATE["Full Vault Lock Gate & Zone Gatekeeper (Argon2id + webauthn-rs Passkeys + Agent ACL)"]
            INDEX["Hybrid Indexer (pulldown-cmark OFM + SQLite FTS5 + sqlite-vec + Graph + sync_log + sync_devices)"]
            JEVD["Jev Categorizer Daemon (Batch Worker + Triage Queue)"]
            TREE["Tree & JSON Canvas 1.0 Projector"]
            GIT["Git Historian (On-Demand git CLI, 0 MB Idle RAM)"]
            MCP["Streamable HTTP MCP (:8787/mcp) + Unix Socket (/run/braind/brain.sock)"]
        end

        VAULT[("Canonical Vault FS (/srv/brain/vault — Git Repo)")]
        SQLITE[("Hybrid Brain Index (/var/lib/brain/index.db — SQLite WAL)")]
        VPSAG["24/7 VPS Agents (Hermes Agent, Stockpick / Trading Bots, Crons)"]
    end

    VIS --> CF
    OWNWEB --> CF
    CF -->|"TLS 1.3 Strict"| TLS
    TLS <--> GATE

    MAC <-->|"Native WSS Sync + Control (Tailnet :8787)"| SYNC
    WIN <-->|"Native WSS Sync + Control (Tailnet :8787)"| SYNC
    MOB <-->|"Native WSS Sync + Cursor Catch-Up (Tailnet :8787)"| SYNC
    LOCAG <-->|"Streamable HTTP MCP (Tailnet :8787)"| MCP

    VPSAG <-->|"Unix Socket (/run/braind/brain.sock)"| MCP

    SYNC <--> VAULT
    VAULT --> GATE
    GATE --> INDEX
    INDEX <--> SQLITE
    SYNC <--> SQLITE
    TSDISC --> SQLITE
    GATE --> JEVD
    JEVD <-->|"Non-vault-only payloads only"| JEVAPI
    JEVD --> VAULT
    SQLITE --> TREE
    TREE -->|"Auto-update 60-Canvases/*.canvas"| VAULT
    VAULT --> GIT
    GIT --> BACKUP
```

---

## 2. End-to-End Capture, Classification, Sync & Projection Flow

```mermaid
sequenceDiagram
    autonumber
    participant Actor as iOS Obsidian (brain-companion) / Web / Hermes
    participant Sync as braind Native Sync Engine (WSS / API)
    participant Vault as Canonical Vault FS + Git
    participant Gate as Zone Gatekeeper
    participant Idx as Hybrid Index (SQLite WAL + sync_log)
    participant Jev as Jev Daemon -> TypeSafe API
    participant Tree as Tree & Canvas Projector
    participant UI as brain-web (SSE) + Connected Devices

    Actor->>Sync: Push note delta 00-Inbox/new-idea.md (with base_sha256)
    Sync->>Sync: Verify SHA-256 (conflict? auto-fork to _conflicts/)
    Sync->>Vault: Atomic write + ensure stable UUIDv7 id + increment sync_seq
    Vault->>Gate: Emit VaultDocumentChanged
    Gate->>Gate: Compute SecurityZone (vault-only / private / public)
    alt Zone == vault-only
        Gate--xIdx: HARD BLOCK (never indexed, never sent to Jev/Web/Agents)
    else Zone == private or public
        Gate->>Idx: Parse OFM, update FTS5 + sqlite-vec + Graph + Tree + sync_log
        Gate->>Jev: Enqueue if in 00-Inbox/ or missing jev_classified_at
        Jev->>Jev: Single batched call: Choice(tree_path), Choice(type), Score(maturity), Noul(sensitive), Noul(public)
        alt confidence >= 0.85 AND sensitive < 0.20
            Jev->>Vault: Write tree_path/tags/maturity + link-safe move to Disk Spine
            Vault->>Sync: Append sync_seq -> broadcast delta over WSS to Mac/Win/iOS (<50ms)
            Vault->>Tree: Emit KnowledgeTreeMutated
            Tree->>Vault: Regenerate affected 60-Canvases/*.canvas
        else confidence < 0.85 OR sensitive >= 0.20
            Jev->>Idx: Insert into triage_queue (top-3 candidates + probabilities)
            Idx->>UI: Push SSE/WSS alert to Web Triage Console & brain-companion
        end
        Vault->>Vault: Git Historian debounced commit via git CLI (human: / agent(hermes): / jev:)
    end
```

---

## 3. The Hybrid Dual-Tree Blueprint (Disk Spine + Multi-Axis Living Tree)

### 3.1 Migration Mapping: Your Current Vault → Clean Disk Spine

Your existing `/Users/adityahimawan/Documents/Obsidian` layout maps cleanly without losing a single note:

```text
/srv/brain/vault/                     # Canonical Vault (single unified Git repo)
├── 00-Inbox/                         # ← Notes/Inbox/ + Web Quick Capture + Agent drops
├── 10-Projects/                      # Active bounded initiatives
│   ├── CPNS-2026/                    # ← CPNS-2026/ (active)
│   └── ...                           # ← Notes/Projects/
├── 20-Areas/                         # Ongoing life & professional domains
│   ├── Work/                         # ← Notes/Work/
│   ├── Trading/                      # ← Notes/Trading/ + Notes/Stockpick/
│   ├── Meetings/                     # ← Notes/Meeting/
│   ├── Tasks/                        # ← Notes/Tasks/
│   └── Personal/                     # ← Notes/Personal/
├── 30-Knowledge/                     # Evergreen knowledge & technical library
│   ├── Dev/                          # ← Notes/Dev/ + mac-apache-nginx-php-migration.md
│   ├── Skills/                       # ← Notes/Skills/ (263) + merged Notes/Skills Hermes/ (112)
│   └── Concepts/                     # Evergreen Zettels & MOCs
├── 40-Agents/                        # Scoped Direct-Write Agent Namespaces (ADR-0005)
│   ├── Memory/                       # Cross-agent shared episodic/semantic memory
│   ├── Hermes/                       # ← Notes/Hermes Agent/
│   └── Stockpick-Daily/              # ← Notes/Stockpick Daily/ (71+)
├── 50-Daily/                         # YYYY/YYYY-MM-DD.md daily logs + agent digests
├── 60-Canvases/                      # Living Knowledge Tree .canvas projections
│   ├── Knowledge Tree.canvas         # Auto-generated master domain tree
│   ├── Skills Knowledge Tree.canvas  # Auto-generated skills taxonomy canvas
│   └── CPNS Knowledge Tree.canvas    # Auto-generated CPNS study tree
├── 90-Archive/                       # ← Notes/Archive/, New-CPNS-2026/, Notes/Back-CPNS/
└── _system/
    ├── taxonomy.yaml                 # Single source of truth for Knowledge Tree & Jev Choices
    ├── Templates/                    # ← Templates/ + Notes/Templates/
    ├── Excalidraw/                   # ← Excalidraw/ (with auto-export SVG enabled)
    ├── assets/                       # Images & attachments
    ├── _conflicts/                   # Auto-forked Conflict Forks (ADR-0004)
    └── _trash/                       # 30-day Soft-Delete Trash Bin quarantine (<ts>__<encoded-path>, ADR-0016)

# STRICTLY ISOLATED — NEVER IN CANONICAL VAULT OR SYNC ENGINE:
~/Vault-Private-Keys/                 # ← Notes/Keys/ + Notes/Finance/ (Local / E2EE-only)
```

### 3.2 Canonical Note Frontmatter Contract

Every note managed by the Living Brain converges on this lightweight, Obsidian-native YAML schema:

```yaml
---
id: 019b8f2a-4c1d-7a2e-9b10-3f8a1c2d4e5f   # Immutable UUIDv7 (assigned on first ingest)
title: "Tailscale WireGuard Mesh Architecture"
zone: private                              # private (default) | public (requires publish: true)
publish: false                             # Explicit opt-in for Public Garden (Jev NEVER sets true)
tree_path: engineering/infra/networking    # Primary node in _system/taxonomy.yaml
tree_facets:                               # Secondary tree branches (multi-axis Knowledge Tree!)
  - agents/memory-infra
  - skills/devops
note_type: evergreen                       # evergreen | project | reference | log | skill | meeting | stockpick | study
maturity: 4                                # 1 (seedling) -> 5 (canonical) via Jev Score
tags:
  - tailscale
  - architecture
author_type: human                         # human | agent
author_id: aditya                          # aditya | hermes | claude-code | antigravity | stockpick-bot
jev_confidence: 0.94                       # Last Jev primary Choice confidence
jev_classified_at: 2026-12-06T12:30:00Z
jev_locked: false                          # true when owner manually overrides -> Jev won't move it
---
```

### 3.3 `_system/taxonomy.yaml` (The Living Tree Schema)

`_system/taxonomy.yaml` is both the **Knowledge Tree blueprint** AND the **Jev `Choice` definition file**:

```yaml
version: 1
confidence_auto_file: 0.85
sensitive_block_threshold: 0.20

roots:
  - id: engineering
    label: "Engineering & Dev"
    color: "#3b82f6"
    disk_dir: "30-Knowledge/Dev"
    children:
      - id: engineering/infra
        label: "Infrastructure & VPS"
        description: "Linux, Nginx/Caddy, Docker, Tailscale, DNS, networking, deployments."
      - id: engineering/backend
        label: "Backend & Systems"
        description: "Go, APIs, SQLite, CouchDB, distributed sync, databases."
      - id: engineering/frontend
        label: "Frontend & UI Craft"
        description: "SvelteKit, React, TypeScript, CSS, WebGL graphs, UX."

  - id: skills
    label: "Skills & Playbooks"
    color: "#8b5cf6"
    disk_dir: "30-Knowledge/Skills"
    children:
      - id: skills/ai-agents
        label: "Agent Skills & Prompts"
        description: "Reusable skills for Antigravity, Claude Code, Codex, and Hermes Agent."
      - id: skills/design
        label: "Design & Motion Skills"
        description: "Typography, UI systems, GSAP, brand craft."
      - id: skills/engineering
        label: "Engineering SOPs"
        description: "Debugging, DevOps, testing, reverse engineering playbooks."

  - id: markets
    label: "Trading & Stockpick"
    color: "#10b981"
    disk_dir: "20-Areas/Trading"
    children:
      - id: markets/stockpick-daily
        label: "Daily Stockpicks"
        disk_dir: "40-Agents/Stockpick-Daily"
        description: "Automated daily equity screening, watchlists, and market briefs."
      - id: markets/strategies
        label: "Trading Strategies & Risk"
        description: "Backtests, position sizing, macro thesis, post-mortems."

  - id: study
    label: "Study & Exams"
    color: "#f59e0b"
    disk_dir: "10-Projects/CPNS-2026"
    children:
      - id: study/cpns-twk
        label: "CPNS — TWK"
        description: "Wawasan Kebangsaan, Pancasila, UUD 1945, NKRI, sejarah."
      - id: study/cpns-tiu
        label: "CPNS — TIU"
        description: "Verbal, numerik, figural, silogisme, logika analitis."
      - id: study/cpns-tkp
        label: "CPNS — TKP"
        description: "Pelayanan publik, jejaring kerja, sosial budaya, TIK, profesionalisme."

  - id: agents
    label: "Agent Memory & Ops"
    color: "#ec4899"
    disk_dir: "40-Agents/Memory"
    children:
      - id: agents/hermes
        label: "Hermes Agent"
        disk_dir: "40-Agents/Hermes"
        description: "Hermes runtime notes, capabilities, lessons learned, session logs."
      - id: agents/episodic
        label: "Episodic Memory"
        description: "Decisions, bug fixes, user preferences, and cross-session learnings."

  - id: work-life
    label: "Work, Meetings & Personal"
    color: "#64748b"
    disk_dir: "20-Areas/Work"
    children:
      - id: work-life/work
        label: "Work & Career"
      - id: work-life/meetings
        label: "Meetings"
        disk_dir: "20-Areas/Meetings"
      - id: work-life/personal
        label: "Personal"
        disk_dir: "20-Areas/Personal"
```

### 3.4 Automatic Living Knowledge Tree Projections

Whenever `KnowledgeTreeMutated` fires (debounced every 10s), `braind`'s **Tree Projector** updates all three surfaces automatically:
1. **Web Interactive Tree (`/tree` & Sidebar):** Serves a compact pre-computed JSON hierarchy filtered by `SecurityZone`, rendered in `brain-web` as both an instant collapsible tree sidebar and a zoomable D3 radial/indented Knowledge Tree showing note density, maturity heat, and cross-facet bridges.
2. **Obsidian Auto-Generated `.canvas` (`60-Canvases/*.canvas`):** Replaces the manual `regenerate-canvases.sh` with a deterministic layered tree layout engine inside `braind`—emitting valid JSON Canvas 1.0 files (`Knowledge Tree.canvas`, `Skills Knowledge Tree.canvas`, `CPNS Knowledge Tree.canvas`) containing color-coded domain groups, top evergreen file cards, and parent→child edges, which the Native Sync Engine immediately broadcasts over WSS to Mac, Windows, and Mobile!
3. **Agent Tree Navigation (`get_tree_branch` MCP tool):** Returns compact branch summaries (node descriptions, counts, top titles) so agents inspect a 2 KB tree instead of grepping 500 raw files.

---

## 4. Jev Categorization Pipeline (TypeSafe AI System-1 Engine)

Instead of slow, hallucination-prone generative LLM prompts, `braind`'s **Jev Daemon** sends **one structured batch call** per candidate note (truncated to title + frontmatter + first 3,000 chars + headings) with all three Jev primitives:

| Jev Primitive | Question Key | Options / Scale | Output Used For |
| :--- | :--- | :--- | :--- |
| **`Choice`** | `primary_tree_node` | All leaf/branch IDs + descriptions from `taxonomy.yaml` (up to 255) | Canonical `tree_path` + Disk Spine destination |
| **`Choice`** | `note_type` | `evergreen`, `project`, `reference`, `log`, `skill`, `meeting`, `stockpick`, `study` | Frontmatter `note_type` & icon badge |
| **`Score`** | `maturity` | `1` (raw scratch) to `5` (canonical evergreen reference) | Maturity badge & Knowledge Tree visual weight |
| **`Noul`** | `is_sensitive_candidate` | *"Does this note contain secrets, API keys, passwords, bank/account numbers, or highly sensitive financial/private data?"* | Safety circuit breaker (`>= 0.20` blocks auto-move & flags warning) |
| **`Noul`** | `suggest_public` | *"Is this a clean, self-contained technical or educational note suitable for a public digital garden?"* | Optional "Publish?" suggestion pill in Triage UI (never auto-publishes) |
| **`Noul[]`** | `facet:<top_candidate>` | Optional secondary pass on top-3 non-primary domains when runner-up prob `>= 0.15` | Populates `tree_facets[]` for the Multi-Axis Knowledge Tree |

### Decision Routing Matrix
- **Auto-File (`confidence >= 0.85` AND `is_sensitive_candidate < 0.20` AND `!jev_locked`):** Updates YAML frontmatter, moves file from `00-Inbox/` to the target node's `disk_dir`, rewrites any path-qualified wikilinks, commits `jev: file <slug> -> <tree_path> (conf=0.94)`.
- **Queue for Triage (`confidence < 0.85` OR `is_sensitive_candidate >= 0.20`):** Keeps note safely in `00-Inbox/`, stores full probability distribution in SQLite `triage_queue`, and pushes an SSE/WSS alert to `brain-web` & `brain-companion`.
- **Feedback Loop:** Every manual override in Triage appends a compact example to `_system/jev-feedback.jsonl`, letting you periodically tighten `taxonomy.yaml` descriptions so auto-file accuracy climbs past 95%.

---

## 5. Hybrid Brain Index Schema (`/var/lib/brain/index.db` — SQLite WAL)

Stored **outside** the synced vault (`/var/lib/brain/index.db`) with `PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON;`:

```sql
-- 1. Canonical Note Registry
CREATE TABLE notes (
    id              TEXT PRIMARY KEY,          -- UUIDv7 from frontmatter
    rel_path        TEXT NOT NULL UNIQUE,      -- e.g. '30-Knowledge/Dev/tailscale.md'
    slug            TEXT NOT NULL UNIQUE,      -- URL slug for brain-web
    title           TEXT NOT NULL,
    security_zone   TEXT NOT NULL CHECK (security_zone IN ('private', 'public')), -- vault-only NEVER inserted
    tree_path       TEXT,                      -- Primary node in taxonomy.yaml
    note_type       TEXT,
    maturity        REAL,
    author_type     TEXT NOT NULL DEFAULT 'human',
    author_id       TEXT NOT NULL DEFAULT 'aditya',
    content_sha256  TEXT NOT NULL,
    sync_seq        INTEGER NOT NULL DEFAULT 0, -- Monotonic cursor for brain-companion WSS/HTTP sync
    word_count      INTEGER NOT NULL DEFAULT 0,
    frontmatter_json TEXT NOT NULL,
    rendered_html   TEXT,                      -- Pre-rendered OFM HTML cache (public-scrubbed on serve)
    created_at      TEXT NOT NULL,
    updated_at      TEXT NOT NULL
);
CREATE INDEX idx_notes_zone_tree ON notes(security_zone, tree_path);

-- 2. Multi-Axis Knowledge Tree Facets
CREATE TABLE note_facets (
    note_id         TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    tree_path       TEXT NOT NULL,
    is_primary      INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (note_id, tree_path)
);
CREATE INDEX idx_facets_path ON note_facets(tree_path);

-- 3. Wikilink, Embed & Reference Graph
CREATE TABLE edges (
    source_id       TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    target_id       TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    edge_type       TEXT NOT NULL CHECK (edge_type IN ('wikilink', 'embed', 'agent_ref')),
    weight          INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (source_id, target_id, edge_type)
);
CREATE INDEX idx_edges_target ON edges(target_id);

-- 4. Lexical Search (FTS5 with Porter stemmer + BM25)
CREATE VIRTUAL TABLE notes_fts USING fts5(
    note_id UNINDEXED,
    title,
    tags,
    headings,
    body,
    tokenize = 'porter unicode61'
);

-- 5. Semantic Vector Search (sqlite-vec over chunked notes)
CREATE TABLE note_chunks (
    chunk_id        INTEGER PRIMARY KEY AUTOINCREMENT,
    note_id         TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    heading_path    TEXT NOT NULL,
    chunk_text      TEXT NOT NULL,
    chunk_sha256    TEXT NOT NULL
);
CREATE VIRTUAL TABLE note_chunks_vec USING vec0(
    chunk_id INTEGER PRIMARY KEY,
    embedding FLOAT[384] distance_metric=cosine
);

-- 6. Jev Triage Queue
CREATE TABLE triage_queue (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    note_id         TEXT NOT NULL UNIQUE REFERENCES notes(id) ON DELETE CASCADE,
    suggested_path  TEXT NOT NULL,
    confidence      REAL NOT NULL,
    top_candidates_json TEXT NOT NULL,         -- Top-3 Jev Choice probabilities
    sensitive_prob  REAL NOT NULL,
    public_prob     REAL NOT NULL,
    maturity_score  REAL,
    status          TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','OVERRIDDEN','DISMISSED')),
    created_at      TEXT NOT NULL,
    resolved_at     TEXT
);

-- 7. Staged Agent Proposals (ADR-0005)
CREATE TABLE staged_proposals (
    id              TEXT PRIMARY KEY,          -- UUIDv7
    agent_id        TEXT NOT NULL,
    target_note_id  TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    base_sha256     TEXT NOT NULL,
    unified_diff    TEXT NOT NULL,
    rationale       TEXT NOT NULL,
    status          TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','APPROVED','REJECTED','STALE')),
    created_at      TEXT NOT NULL,
    resolved_at     TEXT
);

-- 8. Conflict Forks & Agent Audit Log
CREATE TABLE conflict_forks (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    note_id         TEXT REFERENCES notes(id) ON DELETE SET NULL,
    original_path   TEXT NOT NULL,
    fork_path       TEXT NOT NULL UNIQUE,
    losing_actor    TEXT NOT NULL,
    created_at      TEXT NOT NULL,
    resolved_at     TEXT
);

CREATE TABLE agent_audit_log (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    agent_id        TEXT NOT NULL,
    action          TEXT NOT NULL,             -- search | read | write | propose | jev_classify
    target_path     TEXT,
    metadata_json   TEXT,
    created_at      TEXT NOT NULL
);

-- 9. Monotonic Sync Revision Log (Replaces CouchDB _changes — 0 extra RAM)
CREATE TABLE sync_log (
    seq             INTEGER PRIMARY KEY AUTOINCREMENT,
    rel_path        TEXT NOT NULL,
    op              TEXT NOT NULL CHECK (op IN ('upsert', 'delete', 'rename')),
    old_path        TEXT,
    content_sha256  TEXT,
    actor           TEXT NOT NULL,             -- human:<device> | web | jev | agent:<id>
    created_at      TEXT NOT NULL
);
CREATE INDEX idx_sync_log_path ON sync_log(rel_path);

-- 10. Cryptographic WebAuthn Passkeys (ADR-0013 — webauthn-rs)
CREATE TABLE webauthn_credentials (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    credential_id   TEXT NOT NULL UNIQUE,
    label           TEXT,                      -- e.g. 'MacBook Pro Touch ID', 'Pixel / S24 Biometric'
    passkey_json    TEXT NOT NULL,             -- Serialized webauthn_rs::prelude::Passkey
    created_at      TEXT NOT NULL,
    last_used_at    TEXT
);

-- 11. Per-Device Sync Telemetry & Tailscale Peer Registry (ADR-0014)
CREATE TABLE sync_devices (
    device_id           TEXT PRIMARY KEY,      -- Stable plugin UUID (or tailscale:<node> / vps-hub)
    device_name         TEXT NOT NULL,         -- e.g. 'adityas-macbook-pro', 'aditya-s24', 'VPS Hub'
    platform            TEXT NOT NULL,         -- 'macos' | 'windows' | 'android' | 'ios' | 'linux'
    tailnet_ip          TEXT,                  -- 100.x.y.z from 30s tailscale status --json discovery
    last_sync_seq       INTEGER NOT NULL DEFAULT 0,
    synced_files        INTEGER NOT NULL DEFAULT 0,
    total_files         INTEGER NOT NULL DEFAULT 0,
    progress_pct        INTEGER NOT NULL DEFAULT 0,
    state               TEXT NOT NULL DEFAULT 'offline', -- 'synced' | 'syncing' | 'behind' | 'offline' | 'conflict'
    pending_ops         INTEGER NOT NULL DEFAULT 0,
    app_version         TEXT,
    is_tailscale_online INTEGER NOT NULL DEFAULT 0,
    last_seen_at        TEXT NOT NULL,
    updated_at          TEXT NOT NULL
);

-- 12. 30-Day Soft-Delete Trash Bin Registry (ADR-0016)
CREATE TABLE trashed_items (
    id                  TEXT PRIMARY KEY,          -- UUIDv7 trash record ID
    note_id             TEXT,                      -- Original frontmatter UUIDv7 (if Markdown note)
    original_rel_path   TEXT NOT NULL,             -- Canonical path prior to soft-delete
    trash_rel_path      TEXT NOT NULL UNIQUE,      -- '_system/_trash/<ts>__<encoded-path>'
    title               TEXT NOT NULL,
    content_sha256      TEXT NOT NULL,
    word_count          INTEGER NOT NULL DEFAULT 0,
    size_bytes          INTEGER NOT NULL DEFAULT 0,
    backlinks_count     INTEGER NOT NULL DEFAULT 0,
    deleted_by          TEXT NOT NULL DEFAULT 'web', -- 'web' | 'hygiene' | 'human:<device>'
    reason              TEXT,                      -- Optional tag (e.g. 'sync_conflicts', 'duplicates', 'manual')
    deleted_at          TEXT NOT NULL,
    expires_at          TEXT NOT NULL,             -- deleted_at + 30 days (auto-swept by braind)
    restored_at         TEXT,                      -- Set when restored via POST /api/studio/trash/:id/restore
    purged_at           TEXT                       -- Set on permanent delete, Empty Trash, or 30-day expiry sweep
);
CREATE INDEX idx_trashed_active ON trashed_items(restored_at, purged_at, expires_at);
```

---

## 6. Agent Memory Protocol (MCP + Local VPS API)

### 6.1 Streamable HTTP MCP Tools (`https://brain-vps.tailnet.ts.net:8787/mcp`)

Exposed **strictly on the Tailscale interface** (Bearer token per agent) for Antigravity, Claude Code, Codex, and Cursor — mirrored identically on `/run/braind/brain.sock` for Hermes Agent and Stockpick bots:

| Tool | Description | Safety / Zone Behavior |
| :--- | :--- | :--- |
| `get_tree_branch(path?, depth?)` | Browse the Living Knowledge Tree hierarchy with note counts, descriptions, and top note titles. | Filtered by agent `read_prefixes` (never `vault-only`) |
| `search_memory(query, mode?, tree_path?, limit?)` | Hybrid search combining FTS5 BM25 + `sqlite-vec` cosine similarity (Reciprocal Rank Fusion) + optional Jev rerank. | Filtered in SQL before returning snippets |
| `get_note(id_or_slug, include_backlinks?)` | Fetch full Markdown, frontmatter, and optional 1-hop backlinks/outgoing links. | Denies `vault-only`; logs read in `agent_audit_log` |
| `traverse_graph(note_id, hops?, edge_types?)` | Return structured N-hop neighborhood subgraph (`hops <= 2`) for deep contextual reasoning. | Strictly filtered by ACL |
| `write_memory(namespace, filename, content, frontmatter?, expected_sha256?)` | Create/update a note inside an allowed Scoped Write Namespace (`00-Inbox/`, `40-Agents/Memory/`, `40-Agents/Hermes/`, `40-Agents/Stockpick-Daily/`, `50-Daily/`). With `expected_sha256` (the `content_sha256` from `get_note`, or `""` for a new file) nothing is written if the file changed. | Auto-injects provenance frontmatter + triggers Git commit + Jev daemon |
| `propose_edit(note_id, unified_diff, rationale)` | Submit a **Staged Proposal** to edit a human-authored note outside write namespaces. | Stores in `staged_proposals` (`base_sha256` checked); notifies owner |
| `jev_classify(text_or_note_id)` | Run a fast Jev System-1 `Choice`/`Score`/`Noul` evaluation against live `taxonomy.yaml`. | Useful for Hermes/bots deciding where info belongs |
| `list_recent_activity(hours?, actor?)` | Inspect recent human/agent vault changes for session continuity. | Respects agent read ACL |

### 6.2 Agent ACL Matrix

| Agent Principal | Transport | Read Scope | Direct Write Scope | Human-Note Edits |
| :--- | :--- | :--- | :--- | :--- |
| **Antigravity / Claude Code / Codex / Cursor** | Tailnet MCP | All non-`vault-only` (configurable per profile) | `00-Inbox/`, `40-Agents/Memory/`, `50-Daily/` | Staged Proposal only |
| **Hermes Agent** | VPS Unix Socket | `30-Knowledge/`, `40-Agents/`, `10-Projects/`, `50-Daily/` | `40-Agents/Hermes/`, `40-Agents/Memory/`, `00-Inbox/` | Staged Proposal only |
| **Stockpick / Trading Bots** | VPS Unix Socket | `20-Areas/Trading/`, `40-Agents/Stockpick-Daily/` | `40-Agents/Stockpick-Daily/`, `00-Inbox/` | Denied |
| **`brain-companion` (Obsidian — Mac/Win/iOS/Android)** | Tailnet WSS + REST | Owner-scoped (non-`vault-only`) | Real-time vault sync, Triage approve, Proposal approve, Trigger Jev | Full owner control |

---

## 7. Living Brain Web Portal (`brain-web`) & Obsidian Companion

### 7.1 Route & Full Vault Lock Gate Map (`https://notes.adityahimaone.space` — ADR-0013)

| Route / Endpoint | Unauthenticated Visitor (`IsOwner=false`) | Authenticated Owner (`IsOwner=true`) |
| :--- | :--- | :--- |
| `/` (SPA shell) | **Dithered Lock Screen ONLY** (Biometric Passkey + Argon2id Password form + Theme toggle; zero sidebar/notes/counts) | Full Owner Dashboard (dithered hero, Per-Device Sync progress cards, Inbox/Triage/Proposal/Conflict alerts, recent notes) |
| `/n/:slug` (HTML SSR) | Bare `index.html` with **zero** injected note title, OG tags, or `<article id="ssr-note">` (renders Lock Screen cleanly) | Authenticated OFM reader (`Cache-Control: private, no-store, max-age=0`, `Vary: Cookie`) + Note Action Toolbar (`Edit`, `Rename`, `Move`, `Classify with Jev`, `Move to Trash`) + 1-click CodeMirror 6 editor |
| `/browse` | Lock Screen (`GET /api/folders`, `/api/notes*` → `401`) | Dedicated **Miller Columns Explorer** matching Obsidian's `column-explorer` (side-by-side folder/file columns, breadcrumb bar `← → Obsidian › CPNS-2026 › 04-Mock-Exams`, `Recents` & `Quick Access`, `←/→/↑/↓/Enter` keyboard navigation) |
| `/tree` | Lock Screen (`GET /api/tree` → `401`) | Full Multi-Axis D3 Knowledge Tree with `useViewportZoomGuard` pinch-to-zoom isolation + maturity heat |
| `/graph` | Lock Screen (`GET /api/graph` → `401`) | 60 FPS WebGL Global Graph View with subtle empty-canvas dither backdrop + `useViewportZoomGuard` |
| `/canvas/:slug` | Lock Screen (`GET /api/canvases*` → `401`) | Interactive JSON Canvas 1.0 pan/zoom viewer with `useViewportZoomGuard` + crisp zoom toolbar (`-`, `100%`, `+`, `Fit`) |
| `/api/notes*`, `/api/notes/:slug/rename`, `/api/notes/bulk-trash`, `/api/folders`, `/api/search`, `/api/events`, `/api/devices`, `/api/assets/*` | `401 Unauthorized` (`{"error":"authentication_required"}`) | Full owner JSON/SSE/asset responses + atomic note CRUD (`PATCH /api/notes/:slug/rename`, `DELETE /api/notes/:slug`, `POST /api/notes/bulk-trash` with `Cache-Control: private, no-store, max-age=0`) |
| `/api/studio/*` (`/studio/triage`, `/studio/agents`, `/studio/conflicts`, `/studio/hygiene`) | `404 Not Found` (stealth) | **Jev Triage Console**, **Agent Memory Inspector**, **Conflict Fork Resolver**, **Vault Hygiene Scanner** (`POST /api/studio/hygiene/scan?include_jev=bool`), and **30-Day Trash Bin** (`GET /api/studio/trash`, `POST /api/studio/trash/:id/restore`, `DELETE /api/studio/trash/:id`, `POST /api/studio/trash/empty`) |
| `/api/health` | `200 { status, version, locked: true }` (zero private stats) | Full operational health status |
| `/api/auth/login`, `/api/auth/passkey/login/*` | Rate-limited Argon2id password login (`POST /api/auth/login`) + cryptographic `webauthn-rs` Passkey assertion (`/start`, `/finish`) | Session cookie (`HttpOnly; Secure; SameSite=Lax`); Security & Passkeys panel (`/api/auth/passkeys`, `/register/start`, `/register/finish`) + first-login 1-click Passkey enrollment banner |

### 7.2 Per-Device Sync Telemetry & Tailscale Discovery (ADR-0014)
- **Dual-Source Engine:** Merges live `brain-companion` WebSocket `{ type: "status" }` catch-up frames (with persistent plugin `device_id` and normalized `platform`) with a 30-second VPS `tailscale status --json` discovery loop (pinning the VPS Hub at `100%` / `synced` and registering online/offline Tailnet peers without overwriting active plugin progress).
- **Surfaces:** Exposed via `GET /api/devices` (Web, owner-authenticated), `GET /api/plugin/devices` (Obsidian `Brain: View Devices Sync Status` modal, Tailnet Bearer-authenticated), and live SSE `event: device_sync_updated` streaming into the `brain-web` Sidebar compact widget and Owner Dashboard dithered progress cards (`100%`, `80%`, `last_sync_seq / head_seq`, tabular numerals).

### 7.3 Grouped Header IA, 100% `@ui-sdk/react` Controls, Editorial Skeletons, Dither & Gesture Isolation (ADR-0015, ADR-0018)
- **Grouped 4-Item Header IA (`AppShell` — ADR-0018):** Replaces the crowded 9-pill bar with four calm top-level navigation groups: **`[Dashboard]`** · **`[Browse]`** (kept 1-click for daily Miller Columns traversal) · **`[Visualize ▾]`** (`Tree`, `Graph`, `Canvas`) · **`[Studio ▾]`** (`Hygiene & Trash`, `Jev Triage`, `Agent Memory`, `Conflicts`, carrying a single live aggregate badge of pending items).
- **100% Zero Native Controls (`@ui-sdk/react` + `@ui-sdk/core` — ADR-0015, ADR-0018):** Complete migration of every interactive control under `src/components/ui/`—including Dialog, Tabs, Popover, Tooltip, Collapsible/Accordion, Button, Input, Field, **`UiSelect`** (all 5 remaining `<select>`), **`UiCheckbox`** (all 6 `<input type="checkbox">` including `indeterminate` group headers), **`UiSwitch`** (toggles), **`UiMenu`** (header & folder/note menus), and **`UiAlertDialog`** (destructive confirmations)—styled exclusively with Warm Paper (`#faf9f6` / `#161614` / `#1d4ed8`) and Obsidian Ink (`#0d0e11` / `#f1efe9` / `#60a5fa`) semantic tokens.
- **Layout-Matched Editorial Shimmer & Geometric Loaders (ADR-0018):** Exact-height zero-CLS content skeletons (`NoteReaderSkeleton`, `ChildListSkeleton`, `MillerColumnsSkeleton`, `DashboardSkeleton`, `StudioListSkeleton`) with soft directional shimmer (`prefers-reduced-motion` static fallback), minimalist geometric SVG node loader for Graph/Tree/Canvas hydration, and an animated multi-phase progress bar for Hygiene Scan & Trash batch operations.
- **Editorial Ordered Dither (`dithercn.dev` engine):** Theme-reactive Bayer 8x8 WebGL/SVG dither bound to `--dither-ink`, `--dither-paper`, and `--dither-accent` with `IntersectionObserver` offscreen pause and `prefers-reduced-motion` static fallback. Applied sparingly to Lock Screen, Dashboard hero, empty Graph/Canvas backdrops, Device Sync progress bars, and accents—never behind reading prose.
- **Emil Kowalski Interaction Craft:** Standardized `--ease-out: cubic-bezier(0.23, 1, 0.32, 1)`, `--ease-in-out`, and `--ease-drawer`; zero `transition: all`; zero `ease-in`; zero `scale(0)` (enters from `scale(0.95); opacity: 0`); `scale(0.97)` on `:active`; zero animation on `Cmd+K` Command Palette; hover transforms gated behind `@media (hover: hover) and (pointer: fine)`.
- **Trackpad Pinch-to-Zoom Isolation (`useViewportZoomGuard`):** Non-passive `{ passive: false }` `wheel` + Safari `gesturestart`/`gesturechange`/`gestureend` listeners paired with `touch-action: none` and `overscroll-behavior: contain` across `/graph`, `/canvas/:slug`, and `/tree`, guaranteeing trackpad pinch zooms the diagram canvas cleanly while `window.visualViewport.scale` remains `1`.
- **Bundle & Edge Safety:** Heavy views (CodeMirror 6, Mermaid, KaTeX, WebGL Graph, D3 Tree, Canvas) remain strictly `React.lazy` route-split; Cloudflare Cache Rule bypasses edge cache when the session cookie is present; all authenticated responses carry `Cache-Control: private, no-store, max-age=0` + `Vary: Cookie`.

### 7.4 3-Pane Master-Detail Explorer, Miller Columns (`/browse`) & Full Online Note CRUD (ADR-0016)
- **3-Pane Master-Detail Shell:**
  - **Pane 1 (Primary Sidebar, `~236px`):** Clean `Tree | Folders` hierarchy ONLY (never inline-dumping 1,051 leaf notes), plus `Recents`, `Quick New Note (+)`, `Miller Explorer (/browse)`, `Vault Hygiene / Trash` badge, and compact `Device Sync` widget.
  - **Pane 2 (Collapsible Child File Sidebar, `~296px`):** Displays notes in the active branch/folder with breadcrumb header, subfolder chips, `+` Quick New Note scoped to the current folder/branch, instant filter + sort (`Name`, `Updated`, `Words`, `Backlinks`), keyboard `↑/↓/Enter` navigation, 1-line preview snippet + backlink count + relative path badge, inline `Rename`/`Move`/`Edit`/`Delete` actions, and `Shift+Click` multi-select checkboxes with a floating Bulk `Move` / `Move to Trash` bar.
  - **Pane 3 (Main Workspace):** Clean OFM Reader or live CodeMirror 6 Editor paired with a top Note Toolbar (`Edit`, `Rename`, `Move`, `Classify with Jev`, `Move to Trash`).
- **Miller Columns Explorer (`/browse`):** Horizontal multi-column file explorer matching Obsidian's `column-explorer`—featuring breadcrumb history (`← → Obsidian › CPNS-2026 › 04-Mock-Exams`), `Recents` & `Quick Access`, and `←/→/↑/↓/Enter` keyboard traversal.
- **Full Online Note CRUD & Soft-Delete Sync Law:**
  - **`PATCH /api/notes/:slug/rename`** (`{ new_rel_path }`): Atomic disk move preserving frontmatter `id:`, path-qualified wikilink rewrite across active notes, SQLite reindex, WS `rename` delta broadcast, and attributed Git commit.
  - **`DELETE /api/notes/:slug`, `POST /api/notes/bulk-trash` & Folder Trash (Batched Transactional + 0 ms Optimistic — ADR-0016, ADR-0019):**
    - **Backend (`soft_delete_paths_batch`, `soft_delete_folder`):** Runs off Tokio's async runtime inside `tokio::task::spawn_blocking` within **one single SQLite WAL transaction (`BEGIN IMMEDIATE ... COMMIT`)**, reusing indexed `notes` metadata (`word_count`, `size_bytes`, `content_sha256`, `title`) to eliminate redundant disk re-reads/SHA-256 hashing, quarantining all `N` files into `_system/_trash/<ts>__<encoded-path>`, inserting `trashed_items` rows (`expires_at = deleted_at + 30d`), purging active SQLite index/graph/tree entries, emitting **one single batched SSE event (`event: vault_batch_deleted`)** (preventing `N`-event frontend refetch storms), broadcasting WebSocket `delete` deltas to Mac/Windows/Android, and scheduling **one** debounced attributed Git commit.
    - **Frontend (`BrainContext` 0 ms Optimistic UI):** Immediately dismisses `UiAlertDialog` on confirm, snapshots and optimistically prunes `tree`, `folders`, and `recentNotes` while incrementing `trashCount`, suppresses redundant SSE refetch storms during the optimistic settle window, surfaces an instant **Undo** toast, and automatically rolls back to the captured snapshot if the API returns an error.
  - **Trash Bin Lifecycle (`/api/studio/trash*`):** `GET /api/studio/trash`, `POST /api/studio/trash/:id/restore` (restores file + reindexes + broadcasts WS `upsert`), `DELETE /api/studio/trash/:id`, `POST /api/studio/trash/empty`, and a lightweight background 30-day expiry sweep inside `braind`.

### 7.5 Automated Vault Hygiene & Trash Scanner (`/studio/hygiene` — ADR-0017)
- **4-Category Scanner (`POST /api/studio/hygiene/scan?include_jev=bool`):** Scans all active non-`vault-only` vault files (excluding `_system/_trash/`) into four checkbox-grouped categories:
  1. `sync_conflicts`: Syncthing/sync conflict artifacts (`*.sync-conflict-*`, `*.conflict.md`, `_conflicts/*`).
  2. `empty_untitled`: `0`-byte files, `Untitled*.md/.canvas/.base`, and `< 15 words` stubs with `0` backlinks.
  3. `duplicates`: Exact `content_sha256` matches and same-normalized-title duplicate groups, highlighting a recommended `KEEP` copy (ranked by backlinks → Disk Spine path → recency) and listing redundant copies with path, byte size, word count, backlinks, and updated date.
  4. `stale_orphans`: Untouched notes (`> 90 days`, `0` incoming + `0` outgoing links, `< 80 words`), optionally enriched when `include_jev=true` with Jev `Noul("is_low_value_trash")` and `Score("keep_value")`.
- **Non-Negotiable Safety Guardrails:** Never auto-prechecks notes with `backlinks > 0` or `word_count >= 150`; displays `⚠ N backlinks` warning badges; provides a live side-by-side preview drawer before checking; executes 1-click **"Move Selected (N) to Trash"** (reversible 30-day Soft-Delete Trash Bin + Git commit) alongside an integrated **Trash Bin** tab for Restore / Empty Trash.

---

## 8. VPS Runtime Layout, Memory Budget & Hardening

### 8.1 Total VPS Memory Budget (~12–25 MB Idle — 1 OS Process Total!)

| Service | Runtime | Target RAM | Bind Address |
| :--- | :--- | :--- | :--- |
| **`braind`** | Single static Rust binary (`systemd`, `tokio` + `axum` + `rustls` + `rusqlite` + embedded ViteJS/React via `rust-embed`) | **~12–25 MB idle (<40 MB peak)** | `0.0.0.0:443` (Cloudflare Origin TLS), `<tailnet-ip>:8787` (WSS Sync + MCP + Companion), `/run/braind/brain.sock` (VPS agents) |
| **Git Historian** | On-demand system `git` subprocess (debounced 5 min, exits immediately) | **0 MB idle** | Local `/srv/brain/vault` |
| **Embeddings** | External API on changed chunks only (zero local ONNX model in RAM) | **0 MB idle** | Outbound HTTPS |
| **Total** | **1 OS Process Total (Zero CouchDB, Zero Caddy, Zero Node/Bun)** | **~12–25 MB** | Leaves >98% RAM free on a 1–2 GB VPS for Hermes & Stockpick bots |

### 8.2 Firewall & Disk Hardening Checklist
1. **UFW / nftables:** Allow `443/tcp` **only** from Cloudflare IP ranges + `tailscale0`; allow `:8787` and `:22` **only** on `tailscale0`.
2. **Disk Encryption:** Host `/srv/brain` and `/var/lib/brain` on a LUKS-encrypted volume (or encrypted VPS provider volume).
3. **Backup 3-2-1:**
   - **Live:** Git auto-commits inside `/srv/brain/vault` every 5 minutes (debounced) with actor attribution.
   - **Off-VPS Hourly:** `git push` to a private remote Git repo (or encrypted `restic` snapshot of `/srv/brain/vault` + SQLite `.backup` of `/var/lib/brain/index.db` to Backblaze B2 / Cloudflare R2).

---

## 9. Failure-Mode & Recovery Matrix

| Failure Scenario | Built-In Defense | Recovery Path |
| :--- | :--- | :--- |
| **iOS offline edit collides with Hermes/Mac edit** | Optimistic `base_sha256` check in Sync Engine + Auto-Fork Law | Winner stays at `<note>.md`; loser saved in `_system/_conflicts/`; Web & Obsidian badge prompts 1-click merge |
| **TypeSafe AI Jev API outage or rate limit** | Exponential backoff queue in SQLite `jev_jobs` | Notes remain safe in `00-Inbox/`; fully readable/searchable immediately via FTS5; classified automatically when Jev recovers |
| **Buggy agent floods or corrupts a write namespace** | Per-agent RPM rate limit + Scoped Write Namespace + Staged Proposals for human notes | Revoke agent token in `braind` + `git revert <commit-range>` (1 command) |
| **Accidental secret pasted in a `publish: true` note** | Zone Gatekeeper regex secret scanner (`sk-`, `ghp_`, private key headers) + Jev `is_sensitive_candidate` Noul | Gatekeeper immediately demotes note to `private` and raises a high-priority Web alert |
| **Accidental note deletion or bulk hygiene cleanup mistake** | 30-day Soft-Delete Trash Bin (`_system/_trash/` + `trashed_items`) + auto-precheck guards (`backlinks > 0`, `word_count >= 150`) + Git Historian | Open `/studio/hygiene` → **Trash Bin** tab and click **Restore** (restores file, reindexes, broadcasts WS `upsert` to all devices), or `git checkout` from Git history |
| **Corrupted SQLite index (`/var/lib/brain/index.db`)** | Index is 100% derived from Canonical Vault FS | Run `braind reindex` — rebuilds FTS5, Graph, Tree, and embeddings cleanly from Markdown in seconds |
| **Total VPS Loss** | Off-VPS Git repo + encrypted R2/B2 snapshot + local copies on Mac/Windows/Mobile | Provision new VPS, clone Canonical Vault, restore `taxonomy.yaml`, run `braind init` |

---

## 10. Surgical Zero-Data-Loss Migration Plan (From Your Current Mac Vault)

> **Never migrate live without a frozen backup first.**

### Phase 0: Snapshot & Quarantine Secrets (Day 1 — 30 min)
1. Stop local Syncthing (`brew services stop syncthing` or pause folder) so nothing shifts mid-migration.
2. Create an immutable archive backup of `/Users/adityahimawan/Documents/Obsidian` to an external/local backup directory (`tar -czf obsidian-pre-migration-2026-12-06.tar.gz`).
3. **Extract `vault-only` data first:** Move `Notes/Keys/` and `Notes/Finance/` into a dedicated separate Obsidian vault (e.g., `~/Vault-Private-Keys/`), completely outside the synced/VPS Canonical Vault.
4. **Decouple `.evomem.db`:** Move the 227 MB `.evomem.db` out of the vault into a temporary migration folder (for optional memory import into `index.db`, then retire).

### Phase 1: Unify Split Vault into the Disk Spine (Day 1 — 45 min)
1. Merge the nested `Obsidian/.obsidian` + `Obsidian/Notes/.obsidian` into one clean `.obsidian/` config at root, removing `.stfolder` and `Untitled*.canvas`.
2. Reorganize directories into the **Disk Spine** (`00-Inbox/`, `10-Projects/`, `20-Areas/`, `30-Knowledge/`, `40-Agents/`, `50-Daily/`, `60-Canvases/`, `90-Archive/`, `_system/`) using Obsidian (so internal `[[wikilinks]]` auto-update cleanly!) and verify link integrity.
3. Commit the clean unified vault as `Initial Canonical Vault` in Git and push to the VPS (`/srv/brain/vault`).

### Phase 2: Single-Process Rust `braind` & Native WebSocket Sync over Tailscale (Days 2–3)
1. Generate a free 15-year **Cloudflare Origin Certificate** and configure UFW (allow `:443` from Cloudflare IPs + `tailscale0`, `:8787` strictly on `tailscale0`).
2. Build & deploy `braind` Phase 1 (**Native WebSocket Sync + `sync_log` + Git Historian + Zone Gatekeeper + SQLite FTS5/Graph Index + `rustls` TLS**).
3. Install the unified `brain-companion` plugin on Mac, Windows, and iOS/Android pointed at `wss://<tailnet-ip>:8787/sync/ws` and verify sub-second bidirectional sync, offline `since=seq` catch-up, and `_conflicts/` auto-forking.

### Phase 3: Living Knowledge Tree + Jev Daemon + Agent MCP (Days 4–6)
1. Author `_system/taxonomy.yaml` covering your exact domains (`Engineering`, `Skills`, `Markets/Stockpick`, `CPNS-2026`, `Agents/Hermes`, `Work-Life`).
2. Enable `braind`'s **Jev Categorizer Daemon** (`Choice` / `Score` / `Noul`) in **dry-run / Triage-only mode** for 48 hours to tune descriptions before enabling `confidence >= 0.85` auto-filing.
3. Enable the **Auto-Canvas Tree Projector** (`60-Canvases/*.canvas`) and **Streamable HTTP MCP** (`/mcp`) + Unix Socket API; wire up Antigravity, Claude Code, Codex, Cursor, Hermes Agent, and Stockpick bots with scoped tokens.

### Phase 4: Embedded ViteJS/React Portal, Full Vault Lock & v2 Polish (Days 7–10)
1. Build `brain-web` (ViteJS + React + TypeScript + `@ui-sdk/react` + `dithercn.dev` ordered dither + `useViewportZoomGuard`), embed `dist/` directly inside `braind` via `rust-embed`, and configure `owner_password_hash` (`braind hash-password`), `webauthn_rp_id`, and `webauthn_rp_origin` for real `webauthn-rs` Passkeys + Argon2id password login (ADR-0013).
2. Ship the dithered Full Vault Lock Screen, Owner Dashboard with live Per-Device Sync Telemetry (ADR-0014), Interactive D3 Knowledge Tree, 60 FPS WebGL Graph View, JSON Canvas 1.0 viewer, CodeMirror 6 online editor, Jev Triage Console, and Agent Memory Inspector.
3. Enable live `{ type: "status" }` sync telemetry, the `Brain: View Devices Sync Status` modal, Triage Queue, Jev `Classify Now`, and Staged Proposal views inside `brain-companion` on Mac/Windows/Mobile.
4. Run automated **v2 Zero-Leak & Gesture Verification Tests** (confirming unauthenticated `/api/notes*`, `/api/tree`, `/api/graph`, `/api/canvases*`, `/api/search`, `/api/devices`, `/api/events` return `401`; `/api/studio/*` returns `404`; unauthenticated `/n/:slug` leaks zero title/OG/HTML; Argon2id login + WebAuthn challenge succeed; trackpad pinch on `/graph`, `/canvas/*`, `/tree` keeps `window.visualViewport.scale === 1`; and `vault-only` never appears anywhere).
