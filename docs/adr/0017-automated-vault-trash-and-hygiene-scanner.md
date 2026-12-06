# ADR-0017: Automated Vault Trash & Hygiene Scanner (`/studio/hygiene`)

- **Status:** Accepted (Extends [ADR-0007](0007-hybrid-jev-categorization-engine.md), [ADR-0013](0013-full-vault-lock-and-password-passkey-auth.md), and [ADR-0016](0016-master-detail-miller-explorer-and-note-crud.md))
- **Date:** 2026-12-06
- **Deciders:** Aditya Himawan

## Context
Over months of multi-device usage across Syncthing, Obsidian mobile/desktop, skill imports, and automated agent workflows, a live vault inevitably accumulates low-signal clutter:
- Leftover Syncthing and sync conflict artifacts (`*.sync-conflict-*`, `*.conflict.md`, orphaned `_conflicts/*` files).
- Accidental 0-byte files, abandoned `Untitled*.md` / `.canvas` / `.base` scratch pads, and `< 15 word` empty stubs with zero incoming links.
- Exact content duplicates (identical `content_sha256`) and duplicate-title copies created across folder migrations (e.g., overlapping `Notes/Skills/` and `Notes/Skills Hermes/` or archived vs. active CPNS copies).
- Stale orphan notes untouched for months with zero incoming or outgoing links that add noise to Search, Graph, and Knowledge Tree projections.

Cleaning these manually across 1,778+ files is tedious and error-prone, whereas blind auto-deletion risks destroying high-value reference notes or breaking active wikilinks.

## Decision

Introduce a dedicated, human-in-the-loop **`/studio/hygiene` Vault Hygiene & Trash Scanner** backed by `POST /api/studio/hygiene/scan?include_jev=bool` and paired directly with the 30-day **Trash Bin** ([ADR-0016](0016-master-detail-miller-explorer-and-note-crud.md)):

### 1. Four-Category Vault Hygiene Scanner (`POST /api/studio/hygiene/scan`)
Protected under the stealth owner-only `/api/studio/*` namespace (`404` when unauthenticated per [ADR-0013](0013-full-vault-lock-and-password-passkey-auth.md)), the scanner inspects all non-`vault-only` active vault files (excluding `_system/_trash/`) and returns a structured `HygieneScanReport` grouped into four checkbox-selectable categories:

1. **`sync_conflicts` — Sync & Conflict Artifacts:**
   - Detects Syncthing conflict copies (`*.sync-conflict-*`), unresolved conflict files (`*.conflict.md`), and stale artifacts under `_system/_conflicts/*` or legacy `_conflicts/*`.
   - High-confidence cleanup candidates (eligible for safe pre-selection when `backlinks == 0`).
2. **`empty_untitled` — Empty Files, Untitled Scratches & Micro-Stubs:**
   - Detects `0`-byte files, default unnamed artifacts matching `Untitled*.md`, `Untitled*.canvas`, or `Untitled*.base`, and tiny stubs with **`< 15 words`** and **`0` backlinks**.
3. **`duplicates` — Exact Hash & Normalized-Title Duplicate Groups:**
   - **Exact Duplicates:** Groups files sharing an identical `content_sha256`.
   - **Same-Normalized-Title Duplicates:** Groups notes resolving to the same normalized title across folders.
   - For every group, deterministically ranks and highlights a recommended **`KEEP`** canonical copy using a transparent priority heuristic: **(1) highest incoming backlink count → (2) canonical Disk Spine path preference (preferring active Spine folders over `90-Archive/` or legacy folders) → (3) most recent `updated_at`**.
   - Lists all redundant sibling copies alongside their **relative path, byte size, word count, backlink count, and updated date** for side-by-side comparison.
4. **`stale_orphans` — Stale Unlinked Notes (Optional Jev AI Scoring):**
   - Identifies untouched notes with **`updated_at > 90 days`**, **`0` incoming backlinks**, **`0` outgoing links**, and **`< 80 words`**.
   - When invoked with **`?include_jev=true`**, `braind` batches candidate summaries (never `vault-only`) through the TypeSafe AI Jev API using two structured primitives:
     - **`Noul("is_low_value_trash")`** (`0.0..1.0` probability that the orphan is disposable scratch/noise)
     - **`Score("keep_value")`** (`1.0..5.0` long-term knowledge retention score)
   - Displays Jev's probability/score badges next to each stale orphan to accelerate human review without ever auto-deleting.

### 2. Non-Negotiable Safety Guardrails
The Vault Hygiene Scanner is explicitly engineered so a single misclick can never destroy meaningful knowledge:
- **Zero Auto-Precheck on Linked or Substantive Notes:** The UI and scan recommendation engine **MUST NEVER auto-precheck** any note with **`backlinks > 0`** OR **`word_count >= 150`**, regardless of category or Jev score.
- **Explicit Backlink Warning Badge:** Any candidate referenced by another note prominently renders a **`⚠ N backlinks`** warning badge so the owner sees link impact before opting in.
- **Live Side-by-Side Preview Drawer:** Clicking any item (or any duplicate group) opens a live preview drawer rendering the note's Markdown/metadata—and for `duplicates`, displays the recommended **`KEEP`** copy side-by-side against the redundant candidate before checking its box.
- **Reversible 1-Click Soft-Delete Execution:** The primary action button **"Move Selected (N) to Trash"** submits the checked paths to `POST /api/notes/bulk-trash` ([ADR-0016](0016-master-detail-miller-explorer-and-note-crud.md)), moving them cleanly into `_system/_trash/` (30-day retention), removing them from the active index, broadcasting WebSocket `delete` deltas to Mac/Windows/Android, and recording an attributed Git commit.
- **Integrated Trash Bin Tab:** `/studio/hygiene` presents two top-level `@ui-sdk` Tabs:
  1. **`Scanner`** — Run deterministic scan or Jev-assisted scan, inspect the 4 checkbox groups, preview side-by-side, and batch-trash selected items.
  2. **`Trash Bin`** — Browse all 30-day `trashed_items`, inspect days remaining, **Restore** individual notes (re-indexing + WS `upsert` sync), permanently **Delete** individual items, or **Empty Trash**.

### 3. Security & Performance Guardrails
- **Vault-Only Airgap Preserved:** The hygiene scanner and optional Jev `is_low_value_trash` / `keep_value` pass strictly skip `vault-only` paths (`Keys/`, `Finance/`)—they are never scanned, returned in reports, or sent to TypeSafe AI.
- **Fast Deterministic Default:** `?include_jev=false` (the default scan mode) runs entirely in-process against SQLite + Canonical Vault metadata in milliseconds with **0 external API calls** and negligible RAM overhead.

## Consequences

### Positive
- **Safe, Rapid Vault Maintenance:** Turns an hour-long manual file hunt across 1,778+ notes into a 60-second reviewable checklist with deterministic duplicate ranking and optional Jev System-1 scoring.
- **Defense-in-Depth Against Data Loss:** Combining strict auto-precheck exclusions (`backlinks > 0`, `word_count >= 150`), side-by-side preview, 30-day Soft-Delete Trash Bin, and Git Historian commits makes accidental permanent loss virtually impossible.
- **Cleaner Search, Graph & Agent Context:** Clearing conflict artifacts, 0-byte stubs, and exact duplicates directly improves FTS5/vector search precision, Knowledge Tree signal-to-noise ratio, and MCP agent retrieval quality.

### Trade-offs
- **Extra Review Step for Stale Orphans:** Requiring manual confirmation (and refusing to auto-precheck notes with `>= 150` words or `> 0` backlinks) means deep archival cleanups still involve human judgment—an intentional trade-off favoring zero accidental data loss over blind automation.
- **Optional External Latency with `include_jev=true`:** Enabling Jev scoring incurs bounded network latency and API quota proportional to the number of stale orphan candidates; keeping `include_jev=false` as the instant default preserves sub-second responsiveness.
