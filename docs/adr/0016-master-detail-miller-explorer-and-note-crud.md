# ADR-0016: 3-Pane Master-Detail Explorer, Miller Columns (`/browse`) & Full Online Note CRUD with Soft-Delete Sync Law

- **Status:** Accepted (Extends [ADR-0003](0003-living-brain-web-portal-scope.md), [ADR-0008](0008-hybrid-dual-tree-architecture.md), [ADR-0012](0012-single-process-rust-core-and-native-sync.md), and [ADR-0015](0015-ui-sdk-dithercn-and-viewport-gesture-isolation.md))
- **Date:** 2026-12-06
- **Deciders:** Aditya Himawan

## Context
Once all 1,778 real vault notes were indexed and surfaced in `brain-web` (v2.2), two structural usability gaps emerged when navigating and managing a large multi-domain vault online:
1. **Inline Sidebar Dumping Breaks Navigation at Scale:** Expanding a dense branch such as `Skills & Playbooks -> Agent Skills & Prompts` (1,051 notes) or `Notes/Skills/` directly inside a narrow single-column sidebar creates an unwieldy scroll list, pushes `Recents`, `Studio`, and `Device Sync` telemetry offscreen, and makes scanning note metadata or performing multi-note maintenance impractical.
2. **Missing Full-Lifecycle Online CRUD & Safe Deletion Across Devices:** While `brain-web` supported reading and editing note content via CodeMirror 6, the owner still had to switch back to desktop Obsidian to rename/move notes cleanly, create notes in specific branches/folders, or safely delete clutter without risking accidental permanent loss or breaking multi-device sync across Mac, Windows, and Android.

Additionally, the owner's desktop Obsidian workflow relies heavily on the **Miller Columns** spatial file-browsing paradigm (`column-explorer` plugin—horizontal side-by-side folder/file columns with instant breadcrumb & arrow-key traversal).

## Decision

Upgrade `brain-web` and `braind` with a **3-Pane Master-Detail Layout**, a dedicated **`/browse` Miller Columns Explorer**, and **Full Online Note CRUD** governed by an atomic, reversible **Soft-Delete Sync Law**:

### 1. 3-Pane Master-Detail Workspace Architecture
Replace the overloaded single-column sidebar with a clean, responsive 3-pane layout styled with Warm Paper / Obsidian Ink tokens and Emil Kowalski interaction craft ([ADR-0015](0015-ui-sdk-dithercn-and-viewport-gesture-isolation.md)):

- **Pane 1 — Primary Navigation Sidebar (`~236px`):**
  - Renders the clean **`Tree | Folders` hierarchy ONLY** (taxonomy branches or Disk Spine directories with note counts—**never** inline-dumping 1,051 leaf notes into the hierarchy rail).
  - Houses persistent top-level controls: `Recents`, `Quick New Note (+)`, `Miller Explorer (/browse)`, `Vault Hygiene / Trash` badge (showing pending trash/hygiene count), and the compact `Device Sync` live telemetry widget ([ADR-0014](0014-per-device-sync-telemetry-and-tailscale-discovery.md)).
- **Pane 2 — Collapsible Child File Sidebar (`~296px`):**
  - Opens alongside Pane 1 whenever a Knowledge Tree branch or Obsidian folder is selected (collapsible on narrow/focus layouts).
  - **Header & Context:** Breadcrumb header for the selected branch/folder, clickable subfolder/sub-branch chips for one-click drilling, and a **`+` Quick New Note** action scoped directly to the active folder or tree branch.
  - **Filtering, Sorting & Keyboard Navigation:** Instant client-side filter input, sort switcher (`Name`, `Updated`, `Words`, `Backlinks`), and full keyboard **`↑` / `↓` / `Enter`** traversal.
  - **Rich Note Rows:** Displays note title, a 1-line preview snippet, tabular backlink count, and relative path badge.
  - **Inline & Bulk Management:** Supports per-row inline **`Rename`**, **`Move`**, **`Edit`**, and **`Delete` (Trash)** actions, plus **multi-select checkboxes** (with `Shift+Click` range selection) that reveal a floating **Bulk Action Bar** (`Move Selected`, `Move to Trash`).
- **Pane 3 — Main Workspace (Reader / Live CodeMirror 6 Editor):**
  - Renders clean, flat Warm Paper / Obsidian Ink OFM reading prose or the on-demand CodeMirror 6 live editor.
  - Adds a crisp **Note Action Toolbar** directly above the document: **`Edit`**, **`Rename`**, **`Move`**, **`Classify with Jev`**, and **`Move to Trash`**.

### 2. Dedicated `/browse` Miller Columns Explorer
Introduce a full-viewport `/browse` route faithfully matching Obsidian's `column-explorer` experience:
- **Horizontal Multi-Column Browser:** Side-by-side scrollable columns representing directory depth—selecting a folder opens its children in the next column to the right; selecting a note opens a live preview/action column or jumps straight to `/n/:slug`.
- **Navigation Chrome:** Top breadcrumb bar with history controls (e.g., `← → Obsidian › CPNS-2026 › 04-Mock-Exams`), pinned **`Recents`** and **`Quick Access`** strips, and inline folder/note counts.
- **Full Keyboard Navigation:** **`←` / `→`** move across column depths, **`↑` / `↓`** move within the active column, and **`Enter`** opens the focused folder or note.
- **Auth Gate:** Strictly protected by the Full Vault Lock Gate ([ADR-0013](0013-full-vault-lock-and-password-passkey-auth.md))—unauthenticated visitors see only the Lock Screen.

### 3. Full Online Note CRUD & Soft-Delete Sync Law
All online mutations execute atomically inside `braind` (strictly authenticated owner-only, returning `401` when unauthenticated; `/api/studio/*` returning `404` stealth when unauthenticated):

#### A. Atomic Rename & Move (`PATCH /api/notes/:slug/rename`)
- **Payload:** `{ "new_rel_path": "30-Knowledge/Dev/new-name.md" }` (validates path safety, denies traversal and `vault-only` target prefixes, and prevents silent overwrite of existing files).
- **Execution Pipeline:**
  1. Atomically moves/renames the file on the Canonical Vault FS (creating parent directories if needed) while preserving its immutable frontmatter UUIDv7 `id:`.
  2. Scans and rewrites any **path-qualified `[[wikilinks]]`** and embeds across active notes referencing the old path so internal links never break.
  3. Updates SQLite `notes`, `notes_fts`, `edges`, and `note_facets` in place and regenerates slug routing cleanly.
  4. Appends a `rename` operation (`old_path -> rel_path`) to `sync_log` and broadcasts a WebSocket `rename` delta over `WSS /sync/ws` to all connected `brain-companion` devices.
  5. Schedules an attributed Git Historian commit (`web: rename <old_rel_path> -> <new_rel_path>`).

#### B. Soft-Delete Single & Bulk Trash (`DELETE /api/notes/:slug` & `POST /api/notes/bulk-trash`)
Permanent `rm` is **prohibited** as a primary UI delete action. Both `DELETE /api/notes/:slug` and `POST /api/notes/bulk-trash` (payload `{ "paths": ["..."], "reason"?: "..." }`) obey the **Soft-Delete Sync Law**:
1. **Quarantine Move:** Atomically moves the file from its active vault path into **`_system/_trash/<unix-ms>__<url-or-path-encoded-rel-path>`** (outside active Knowledge Tree / Folder scans).
2. **Trash Registry Record:** Inserts a row into SQLite `trashed_items` capturing `id`, `note_id`, `original_rel_path`, `trash_rel_path`, `title`, `content_sha256`, `word_count`, `size_bytes`, `backlinks_count`, `deleted_by`, `reason`, `deleted_at`, and **`expires_at` (`deleted_at + 30 days`)**.
3. **Active Index Purge:** Removes the note from active SQLite `notes`, `notes_fts`, `note_chunks`, `note_chunks_vec`, `edges`, and `note_facets` so it disappears immediately from Search, Graph, Knowledge Tree, and Folder listings.
4. **Cross-Device Convergence:** Appends a `delete` op to `sync_log` and broadcasts a **WebSocket `delete` delta** to macOS, Windows, iOS, and Android `brain-companion` clients so the deleted path vanishes cleanly across every device (while remaining recoverable from the VPS Trash Bin).
5. **Audit Trail:** Schedules an attributed Git commit (`web: trash <rel_path>` or `web: bulk-trash <N> notes`).

#### C. Trash Bin Lifecycle & Automatic 30-Day Expiry Sweep
All Trash Bin management routes live under the stealth owner-only `/api/studio/trash*` namespace:
- `GET /api/studio/trash`: Lists active (unrestored, unpurged) `trashed_items` ordered by `deleted_at DESC` with remaining days until expiry, original path, word count, byte size, and backlink count.
- `POST /api/studio/trash/:id/restore`: Moves the file from `_system/_trash/...` back to `original_rel_path` (disambiguating safely if a new file now occupies that path), re-runs full OFM/FTS5/Graph/Tree indexing, marks `restored_at`, appends a **`sync_log` `upsert`** + broadcasts a **WebSocket `upsert` delta** so every device receives the restored note automatically, and commits to Git (`web: restore <original_rel_path>`).
- `DELETE /api/studio/trash/:id`: Permanently deletes the single quarantined file from `_system/_trash/` and marks `purged_at` in `trashed_items` (with Git commit).
- `POST /api/studio/trash/empty`: Permanently purges all currently trashed files from `_system/_trash/` and marks them purged.
- **Automatic 30-Day Expiry Sweep:** A lightweight periodic Tokio background task in `braind` checks `trashed_items WHERE restored_at IS NULL AND purged_at IS NULL AND expires_at <= now()`, permanently unlinking expired files from `_system/_trash/` and recording `purged_at` so disk usage stays bounded without manual maintenance.

## Consequences

### Positive
- **Effortless Scale to Thousands of Notes:** Pane 1 stays compact and scannable regardless of whether a branch holds 5 notes or 1,051 notes, while Pane 2 provides fast filtering, sorting, keyboard traversal, and bulk operations.
- **Desktop Obsidian Parity on the Web:** `/browse` brings the exact Miller Columns mental model (`column-explorer`) to any browser on desktop or tablet without requiring Electron.
- **Zero-Regret Online Deletions:** Every single or bulk delete is 100% reversible for 30 days with 1-click Restore AND backed by Git history, while still propagating clean `delete` / `upsert` WebSocket deltas across Mac, Windows, and Android.
- **Link-Safe Organization:** Atomic `PATCH /api/notes/:slug/rename` preserves UUIDv7 identity and rewrites path-qualified wikilinks so reorganizing online never rots the Knowledge Graph.

### Trade-offs
- **Multi-Pane Responsive Adaptation:** On smaller viewports (`< 1024px`), Pane 2 must cleanly collapse into an overlay drawer or stacked list view so Pane 3 reading prose retains comfortable measure.
- **Trash Directory Exclusion Discipline:** Both `braind`'s indexer and `brain-companion`'s sync watcher must strictly ignore `_system/_trash/` as an active note prefix so quarantined files never re-enter the Knowledge Tree or echo back to client vaults until explicitly restored.
