# ADR-0019: Batched Transactional Backend Delete & 0 ms Optimistic UI Delete Pipeline

- **Status:** Accepted (Refines [ADR-0012](0012-single-process-rust-core-and-native-sync.md), [ADR-0016](0016-master-detail-miller-explorer-and-note-crud.md), and [ADR-0017](0017-automated-vault-trash-and-hygiene-scanner.md))
- **Date:** 2026-12-07
- **Deciders:** Aditya Himawan

## Context
During real-world testing of bulk note cleanup (`/studio/hygiene`, Pane 2 multi-select) and recursive folder soft-deletions across the live 1,778-note vault, deleting a batch of files or a populated folder exhibited severe multi-second latency and UI stalls.

### Root Cause Recorded
Profiling the initial v3.0–v3.1 per-file deletion loop uncovered **four compounding bottlenecks** spanning `braind` and `brain-web`:
1. **N Separate SQLite WAL Commits & Disk `fsync`s:** Iterating over `N` paths invoked single-file delete logic in a loop, opening and committing `N` separate SQLite write transactions (`trashed_items` insert + active index/FTS5/edges/facets/chunks purge + `sync_log` append) — incurring `N` WAL commit barriers and serializing other readers/writers.
2. **N Redundant Disk Re-Reads & SHA-256 Hashes on Tokio's Async Runtime:** For every file in a batch, the handler synchronously read the file back from disk and recomputed its SHA-256 hash, word count, and byte size directly on Tokio worker threads—even though `braind`'s `notes` table already maintained authoritative indexed metadata (`content_sha256`, `word_count`, `size_bytes`, `title`)—starving concurrent HTTP/WSS/SSE tasks.
3. **N Individual SSE Broadcasts Triggering Frontend Refetch Storms:** Emitting one SSE mutation event per deleted file caused connected `brain-web` tabs to fire `N` cascading `GET /api/tree`, `GET /api/folders`, and `GET /api/notes` refetches while the delete batch was still mid-flight.
4. **Blocking Confirmation Modal UX:** The frontend awaited the full HTTP response before dismissing the confirmation dialog and updating `BrainContext`, making even a 30-file folder trash feel frozen for seconds.

## Decision

Re-architect the end-to-end bulk and folder soft-delete path across `braind` and `brain-web` into a **Batched Transactional Backend Pipeline** paired with a **0 ms Optimistic UI Mutation Pipeline**, preserving 100% of the **Soft-Delete Sync Law** ([ADR-0016](0016-master-detail-miller-explorer-and-note-crud.md)) and zero-data-loss guarantees:

### 1. Backend: Batched Transactional Soft-Delete (`braind`)
Refactor both **`soft_delete_paths_batch`** (backing `POST /api/notes/bulk-trash`) and **`soft_delete_folder`** (backing recursive folder trash) to execute as a single atomic unit off Tokio's async executor:

1. **Offloaded Blocking Execution (`tokio::task::spawn_blocking`):** All filesystem quarantine renames (`_system/_trash/<ts>__<encoded-path>`) and SQLite batch writes run strictly inside `tokio::task::spawn_blocking`, keeping Tokio's async worker pool completely unblocked for live WebSocket sync, SSE streams, and reader queries.
2. **Single SQLite WAL Transaction (`BEGIN IMMEDIATE ... COMMIT`):** Acquire one write transaction for the entire batch of `N` files:
   - Query existing indexed metadata (`id`, `title`, `content_sha256`, `word_count`, `size_bytes`, incoming backlink counts) directly from SQLite `notes` / `edges` in bulk, **skipping redundant disk re-reads and SHA-256 re-hashing** whenever indexed metadata is present (falling back to disk stat/hash only for unindexed non-Markdown attachments).
   - Perform the filesystem quarantine moves into `_system/_trash/` (rolling back/skipping missing files safely without aborting valid moves).
   - Bulk-insert all `N` rows into `trashed_items` (`expires_at = deleted_at + 30 days`), bulk-delete active rows from `notes`, `notes_fts`, `note_chunks`, `note_chunks_vec`, `edges`, and `note_facets`, and append the corresponding `sync_log` `delete` entries inside that **one single WAL commit**.
3. **Single Batched SSE Event (`vault_batch_deleted`):** After the transaction commits, broadcast **one single SSE event** (`event: vault_batch_deleted`) carrying `{ deleted_paths, folder_prefix?, trashed_ids, count, new_trash_count, sync_seq }` instead of `N` per-file events—completely eliminating SSE refetch storms while still propagating compact WebSocket `delete` deltas to connected `brain-companion` devices.
4. **Single Debounced Git Commit:** Schedule **one** debounced Git Historian commit (`web: bulk-trash <N> notes` or `web: trash folder <prefix> (<N> notes)`) rather than queuing per-file commit work.

```mermaid
sequenceDiagram
    autonumber
    participant UI as brain-web (BrainContext)
    participant API as braind HTTP Handler
    participant BLK as tokio::task::spawn_blocking
    participant DB as SQLite WAL (Single Tx)
    participant SSE as SSE + WSS Sync + Git

    UI->>UI: 0 ms: Dismiss UiAlertDialog + snapshot state
    UI->>UI: Optimistically prune tree, folders, recentNotes & increment trashCount
    UI->>UI: Suppress intermediate SSE refetches + show instant Undo toast
    UI->>API: POST /api/notes/bulk-trash or DELETE folder
    API->>BLK: Dispatch soft_delete_paths_batch / soft_delete_folder
    BLK->>DB: BEGIN IMMEDIATE
    BLK->>DB: Reuse indexed notes metadata (word_count, size_bytes, content_sha256, title)
    BLK->>BLK: Move N files -> _system/_trash/
    BLK->>DB: Insert N trashed_items + purge active index + append sync_log
    BLK->>DB: COMMIT (1 single WAL fsync)
    BLK->>SSE: Emit 1x SSE vault_batch_deleted + WS delete deltas + 1 debounced Git commit
    API-->>UI: 200 OK { trashed_ids, count }
    alt API Error
        UI->>UI: Roll back BrainContext from snapshot + show error toast
    else API Success
        UI->>UI: Settle optimistic window + reconcile trashCount
    end
```

### 2. Frontend: 0 ms Optimistic UI Mutation Pipeline (`brain-web`)
Move deletion UX from blocking request-wait to immediate **Optimistic Vault Mutation** inside `BrainContext`:

1. **Instant Modal Dismiss (0 ms):** Confirming delete inside `UiAlertDialog` closes the dialog immediately without waiting on network round-trips or spinners.
2. **Optimistic `BrainContext` Pruning:** Snapshot the pre-mutation state (`tree`, `folders`, `recentNotes`, `trashCount`, active selection) and immediately prune the deleted paths/folder prefix from `tree` (recomputing branch counts), `folders`, and `recentNotes` while incrementing `trashCount` by `N`. If the currently open note was inside the deleted set, cleanly transition selection/route out of the removed note.
3. **SSE Refetch Storm Suppression During Optimistic Settle:** Mark the in-flight batch with a short optimistic settle guard in `BrainContext` so the incoming `vault_batch_deleted` SSE echo (and any concurrent debounced refresh triggers) are deduplicated instead of causing redundant full-tree refetches or UI flicker.
4. **Instant Undo Toast:** Display an immediate editorial toast confirming *"Moved N item(s) to Trash"* with a 1-click **Undo** action backed by `POST /api/studio/trash/:id/restore` (or batch restore) once `trashed_ids` resolve.
5. **Automatic Snapshot Rollback on Failure:** If the backend request fails (network drop, `401`, validation or I/O error), `BrainContext` automatically restores the captured pre-mutation snapshot (`tree`, `folders`, `recentNotes`, `trashCount`), clears the settle guard, and presents a clear error toast so UI state never diverges from the Canonical Vault.

## Consequences

### Positive
- **Orders-of-Magnitude Faster Bulk & Folder Deletes:** Collapsing `N` SQLite WAL commits and `N` redundant disk SHA-256 reads into **1 `BEGIN IMMEDIATE ... COMMIT` transaction** inside `spawn_blocking` cuts multi-dozen and multi-hundred file trash latency from seconds to low tens of milliseconds while keeping `braind` responsive for concurrent readers and sync clients.
- **Perceived 0 ms Responsiveness:** Immediate `UiAlertDialog` dismissal, optimistic `BrainContext` pruning, and instant Undo toast make deleting a note, hygiene batch, or entire folder feel instantaneous.
- **Zero SSE Refetch Storms:** Emitting one `vault_batch_deleted` SSE payload and suppressing redundant client refreshes during the optimistic settle window eliminates thundering-herd `GET /api/tree` / `GET /api/folders` traffic.
- **Full Safety Preserved:** Every deleted file still follows the 30-day Soft-Delete Sync Law (`_system/_trash/` + `trashed_items` + WS `delete` delta + Git commit), and any API failure triggers automatic client snapshot rollback.

### Trade-offs
- **Metadata Fallback Edge Case:** Files present on disk inside a deleted folder that are not indexed in `notes` (e.g., raw binary attachments or freshly written unindexed files) still require a lightweight disk stat/hash inside `spawn_blocking`; the batch pipeline gracefully handles mixed indexed and unindexed paths within the same transaction.
- **Optimistic Settle Window Discipline:** `BrainContext`'s SSE suppression window must be narrowly scoped (by path set / settle timeout) so genuine concurrent edits or deletes from another device (Mac/Windows/Android or Hermes Agent) are never dropped.
