use std::collections::HashSet;
use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use chrono::Utc;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;
use walkdir::WalkDir;

use crate::db::{
    AccessScope, BrainDb, NoteEdgesBatchEntry, NoteRecord, NoteUpsert, RestoreBatchDbEntry,
    SoftDeleteBatchDbEntry, TrashedItemRecord,
};
use crate::domain::Actor;
use crate::domain::frontmatter::{
    derive_slug, ensure_uuidv7, parse_frontmatter, serialize_document,
};
use crate::domain::taxonomy::TaxonomyManifest;
use crate::domain::zone::{SecurityZone, ZoneEvaluation, ZoneGatekeeper};
use crate::error::{BrainError, BrainResult};
use crate::parser::ofm::{parse_ofm, rewrite_path_qualified_wikilinks};

#[derive(Debug, Clone)]
pub struct WriteRequest {
    pub rel_path: String,
    pub content: String,
    pub base_sha256: Option<String>,
    pub actor: Actor,
    pub ensure_id: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WriteOutcome {
    pub rel_path: String,
    pub content_sha256: String,
    pub sync_seq: i64,
    pub was_noop: bool,
    pub conflict_fork_path: Option<String>,
    pub winner_actor: Option<String>,
    pub zone_eval: Option<ZoneEvaluation>,
    pub note_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReindexStats {
    pub indexed_notes: usize,
    pub skipped_vault_only: usize,
    pub edges_resolved: usize,
    pub pruned_stale: usize,
    pub security_alerts: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SoftDeleteOutcome {
    pub trashed_item: TrashedItemRecord,
    pub sync_seq: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BulkTrashFailure {
    pub path: String,
    pub error: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BulkTrashOutcome {
    pub trashed_items: Vec<TrashedItemRecord>,
    pub failed: Vec<BulkTrashFailure>,
    #[serde(skip)]
    pub trashed_sync_seqs: Vec<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RestoreOutcome {
    pub id: String,
    pub restored_rel_path: String,
    pub sync_seq: i64,
    pub note: Option<NoteRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BulkRestoreFailure {
    pub id: String,
    pub error: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RestoredBatchItem {
    pub id: String,
    pub restored_rel_path: String,
    pub sync_seq: i64,
    pub slug: Option<String>,
    #[serde(skip)]
    pub content_sha256: String,
    #[serde(skip)]
    pub content: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BulkRestoreOutcome {
    pub restored_count: usize,
    pub restored_paths: Vec<String>,
    pub failed: Vec<BulkRestoreFailure>,
    #[serde(skip)]
    pub restored_items: Vec<RestoredBatchItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RenameOutcome {
    pub old_rel_path: String,
    pub new_rel_path: String,
    pub sync_seq: i64,
    pub rewritten_links_count: usize,
    pub note: Option<NoteRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FolderTrashOutcome {
    pub folder_path: String,
    pub trashed_count: usize,
    pub trashed_items: Vec<TrashedItemRecord>,
    pub removed_empty_dirs: usize,
    #[serde(skip)]
    pub trashed_sync_seqs: Vec<i64>,
}

#[derive(Debug, Clone)]
pub struct MovedFolderFile {
    pub old_rel_path: String,
    pub new_rel_path: String,
    pub sync_seq: i64,
    pub slug: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FolderRenameOutcome {
    pub old_path: String,
    pub new_path: String,
    pub moved_files: usize,
    pub rewritten_links_count: usize,
    #[serde(skip)]
    pub moved_entries: Vec<MovedFolderFile>,
}

#[derive(Clone)]
pub struct SyncStore {
    vault_dir: PathBuf,
    db: Arc<BrainDb>,
    taxonomy_path: Option<PathBuf>,
    /// Serializes note writes so a version check and the write that follows it are one step.
    write_lock: Arc<Mutex<()>>,
}

type RawLinks = Vec<(String, String)>;
type IndexedWithLinks = (IndexedFileInfo, RawLinks);

struct PendingRestoreMeta {
    id: String,
    rel_path: String,
    slug: Option<String>,
    sha: String,
    content: Option<String>,
}

impl SyncStore {
    pub fn new(vault_dir: PathBuf, db: Arc<BrainDb>) -> Self {
        Self {
            vault_dir,
            db,
            taxonomy_path: None,
            write_lock: Arc::default(),
        }
    }

    pub fn with_taxonomy_path(mut self, taxonomy_path: PathBuf) -> Self {
        self.taxonomy_path = Some(taxonomy_path);
        self
    }

    pub fn load_taxonomy(&self) -> TaxonomyManifest {
        let path = self
            .taxonomy_path
            .clone()
            .unwrap_or_else(|| self.vault_dir.join("_system/taxonomy.yaml"));
        TaxonomyManifest::load_or_default(&path)
    }

    pub fn vault_dir(&self) -> &Path {
        &self.vault_dir
    }

    pub fn db(&self) -> &Arc<BrainDb> {
        &self.db
    }

    /// Normalize and validate a relative vault path, rejecting traversal or absolute paths.
    pub fn sanitize_rel_path(rel_path: &str) -> BrainResult<String> {
        let replaced = rel_path.replace('\\', "/");
        let trimmed = replaced.trim().trim_start_matches('/');
        if trimmed.is_empty() || trimmed.contains('\0') {
            return Err(BrainError::InvalidPath(rel_path.to_string()));
        }
        let p = Path::new(trimmed);
        for comp in p.components() {
            match comp {
                Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                    return Err(BrainError::InvalidPath(rel_path.to_string()));
                }
                _ => {}
            }
        }
        Ok(trimmed.to_string())
    }

    /// Normalize and strictly validate a vault-relative folder path.
    /// Rejects empty/root, `.`, `..`, any traversal, `_system` (or anything beneath it),
    /// ignored VCS/tool folders (`.git`, `.obsidian`, `.stfolder`, `.trash`), and
    /// `vault-only` folders (`Keys`, `Finance`, `Notes/Keys`, `Notes/Finance`, etc.).
    pub fn sanitize_folder_path(folder_path: &str) -> BrainResult<String> {
        let replaced = folder_path.replace('\\', "/");
        let trimmed = replaced.trim().trim_matches('/');
        if trimmed.is_empty() || trimmed.contains('\0') {
            return Err(BrainError::InvalidPath(format!(
                "invalid folder path: {folder_path}"
            )));
        }

        let mut parts: Vec<&str> = Vec::new();
        for seg in trimmed.split('/') {
            if seg.is_empty() {
                continue;
            }
            if seg == "." || seg == ".." {
                return Err(BrainError::InvalidPath(format!(
                    "path traversal or relative segment is not allowed: {folder_path}"
                )));
            }
            parts.push(seg);
        }
        if parts.is_empty() {
            return Err(BrainError::InvalidPath(format!(
                "invalid folder path: {folder_path}"
            )));
        }

        let clean = parts.join("/");
        for comp in Path::new(&clean).components() {
            match comp {
                Component::Normal(_) => {}
                _ => {
                    return Err(BrainError::InvalidPath(format!(
                        "invalid folder path: {folder_path}"
                    )));
                }
            }
        }

        if ZoneGatekeeper::is_vault_only_path(&clean) {
            return Err(BrainError::VaultOnlyBlocked(clean));
        }
        if ZoneGatekeeper::is_protected_system_path(&clean, false) {
            return Err(BrainError::InvalidPath(format!(
                "cannot modify protected system folder: {clean}"
            )));
        }

        Ok(clean)
    }

    fn verify_dir_within_vault(&self, abs_dir: &Path, clean: &str) -> BrainResult<()> {
        if !abs_dir.exists() || !abs_dir.is_dir() {
            return Err(BrainError::NotFound(clean.to_string()));
        }
        let canon_vault = fs::canonicalize(&self.vault_dir)?;
        let canon_dir = fs::canonicalize(abs_dir)?;
        if canon_dir == canon_vault || !canon_dir.starts_with(&canon_vault) {
            return Err(BrainError::InvalidPath(format!(
                "folder resolves outside vault root: {clean}"
            )));
        }
        Ok(())
    }

    pub fn resolve_abs_path(&self, rel_path: &str) -> BrainResult<PathBuf> {
        let clean = Self::sanitize_rel_path(rel_path)?;
        Ok(self.vault_dir.join(clean))
    }

    pub fn read_raw_file(&self, rel_path: &str) -> BrainResult<String> {
        let clean = Self::sanitize_rel_path(rel_path)?;
        if ZoneGatekeeper::is_vault_only_path(&clean) {
            return Err(BrainError::VaultOnlyBlocked(clean));
        }
        let abs = self.vault_dir.join(&clean);
        if !abs.exists() {
            return Err(BrainError::NotFound(clean));
        }
        Ok(fs::read_to_string(abs)?)
    }

    /// Atomic canonical vault writer with:
    /// - Zone Gatekeeper hard-block for `vault-only`
    /// - SHA-256 echo-loop prevention (no-op if identical)
    /// - Optimistic `base_sha256` collision check + deterministic winner tie-breaker (`human > web > jev > agent`)
    /// - Auto-Fork to `_system/_conflicts/<slug>.<UTC>.<actor>.conflict.md`
    /// - Automatic indexing + `sync_log` append
    pub fn write_note_atomic(&self, req: WriteRequest) -> BrainResult<WriteOutcome> {
        let _guard = self.lock_writes();
        self.write_note_locked(req)
    }

    /// `write_note_atomic` that refuses with `BrainError::Conflict` unless the file on disk still
    /// hashes to `expected_sha256` (hex). An empty string requires that the file does not exist.
    pub fn write_note_if_unchanged(
        &self,
        req: WriteRequest,
        expected_sha256: &str,
    ) -> BrainResult<WriteOutcome> {
        let rel_path = Self::sanitize_rel_path(&req.rel_path)?;
        let _guard = self.lock_writes();
        let current = match fs::read(self.vault_dir.join(&rel_path)) {
            Ok(bytes) => sha256_hex(&bytes),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => String::new(),
            Err(err) => return Err(err.into()),
        };
        if !current.eq_ignore_ascii_case(expected_sha256) {
            return Err(BrainError::Conflict(format!(
                "sha256 mismatch: `{rel_path}` changed since it was read; nothing was written"
            )));
        }
        self.write_note_locked(req)
    }

    fn lock_writes(&self) -> MutexGuard<'_, ()> {
        // The lock guards no data, so a panic in another writer leaves nothing to repair.
        self.write_lock.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn write_note_locked(&self, req: WriteRequest) -> BrainResult<WriteOutcome> {
        let rel_path = Self::sanitize_rel_path(&req.rel_path)?;

        // 1. Hard block vault-only and trash paths before touching disk or SQLite
        if ZoneGatekeeper::is_vault_only_path(&rel_path) {
            return Err(BrainError::VaultOnlyBlocked(rel_path));
        }
        if ZoneGatekeeper::is_trash_path(&rel_path) {
            return Err(BrainError::InvalidPath(format!(
                "direct writes into _system/_trash/ are prohibited: {rel_path}"
            )));
        }

        let is_markdown = rel_path.ends_with(".md");
        let is_conflict_file = rel_path.starts_with("_system/_conflicts/");

        // 2. Prepare canonical content (ensure UUIDv7 id on managed Markdown notes)
        let mut content_to_write = req.content;
        let mut zone_eval: Option<ZoneEvaluation> = None;

        if is_markdown && !is_conflict_file {
            let mut parsed = parse_frontmatter(&content_to_write);
            let eval = ZoneGatekeeper::evaluate(&rel_path, &parsed.frontmatter, &content_to_write);
            if eval.zone == SecurityZone::VaultOnly {
                return Err(BrainError::VaultOnlyBlocked(rel_path));
            }
            if req.ensure_id && parsed.frontmatter.id.as_deref().map(str::trim).unwrap_or("").is_empty() {
                ensure_uuidv7(&mut parsed.frontmatter);
                content_to_write = serialize_document(&parsed.frontmatter, &parsed.body)?;
            }
            zone_eval = Some(eval);
        }

        let incoming_sha = sha256_hex(content_to_write.as_bytes());
        let abs_path = self.vault_dir.join(&rel_path);

        let existing_content = if abs_path.exists() {
            Some(fs::read_to_string(&abs_path)?)
        } else {
            None
        };
        let existing_sha = existing_content.as_deref().map(|c| sha256_hex(c.as_bytes()));

        // 3. Echo-Loop Prevention: identical SHA-256 is a strict no-op!
        if existing_sha.as_deref() == Some(incoming_sha.as_str()) {
            let current_seq = self.db.latest_sync_seq()?;
            let note_id = self
                .db
                .get_note_by_path(&rel_path, &AccessScope::Owner)?
                .map(|n| n.id);
            return Ok(WriteOutcome {
                rel_path,
                content_sha256: incoming_sha,
                sync_seq: current_seq,
                was_noop: true,
                conflict_fork_path: None,
                winner_actor: None,
                zone_eval,
                note_id,
            });
        }

        // 4. Optimistic `base_sha256` collision check + deterministic tie-breaker + Auto-Fork Law
        let mut conflict_fork_path: Option<String> = None;
        let mut winner_actor: Option<String> = None;
        let mut final_main_content = content_to_write.clone();
        let mut final_main_actor = req.actor.clone();

        if let (Some(base), Some(cur_sha), Some(cur_content)) = (
            req.base_sha256.as_deref(),
            existing_sha.as_deref(),
            existing_content.as_deref(),
        )
            && !base.is_empty() && base != cur_sha {
                let prev_actor_tag = self
                    .db
                    .last_actor_for_path(&rel_path)?
                    .unwrap_or_else(|| "human:local".to_string());
                let prev_actor = Actor::parse_tag(&prev_actor_tag);

                // Deterministic tie-breaker: human > web > jev > agent; ties favor incoming (latest UTC)
                let incoming_wins = req.actor.priority() >= prev_actor.priority();

                let (losing_actor, losing_content) = if incoming_wins {
                    winner_actor = Some(req.actor.as_tag());
                    (prev_actor, cur_content.to_string())
                } else {
                    winner_actor = Some(prev_actor.as_tag());
                    final_main_content = cur_content.to_string();
                    final_main_actor = prev_actor;
                    (req.actor.clone(), content_to_write.clone())
                };

                let slug = derive_slug(&rel_path);
                let ts = Utc::now().format("%Y%m%dT%H%M%SZ");
                let actor_tok = losing_actor.filename_token();
                let fork_rel = format!("_system/_conflicts/{slug}.{ts}.{actor_tok}.conflict.md");
                let fork_abs = self.vault_dir.join(&fork_rel);
                write_file_atomic_raw(&fork_abs, losing_content.as_bytes())?;

                let fork_sha = sha256_hex(losing_content.as_bytes());
                let existing_note_id = self
                    .db
                    .get_note_by_path(&rel_path, &AccessScope::Owner)?
                    .map(|n| n.id);
                self.db.record_conflict_fork(
                    existing_note_id.as_deref(),
                    &rel_path,
                    &fork_rel,
                    &losing_actor.as_tag(),
                )?;
                let _ = self.db.append_sync_log(
                    &fork_rel,
                    "upsert",
                    None,
                    Some(&fork_sha),
                    &losing_actor.as_tag(),
                )?;
                conflict_fork_path = Some(fork_rel);
            }

        // 5. Write winning revision atomically to Canonical Vault FS
        let final_sha = sha256_hex(final_main_content.as_bytes());
        if existing_sha.as_deref() != Some(final_sha.as_str()) {
            write_file_atomic_raw(&abs_path, final_main_content.as_bytes())?;
        }

        // 6. Append to monotonic sync_log
        let sync_seq = self.db.append_sync_log(
            &rel_path,
            "upsert",
            None,
            Some(&final_sha),
            &final_main_actor.as_tag(),
        )?;

        // 7. Index into Hybrid Brain Index if managed Markdown note
        let mut note_id = None;
        if is_markdown && !is_conflict_file
            && let Some(indexed) =
                self.index_markdown_content(&rel_path, &final_main_content, sync_seq, &final_main_actor)?
            {
                note_id = Some(indexed.note_id.clone());
                zone_eval = Some(indexed.zone_eval);
                // Mark any open staged proposals against older base_sha256 as STALE
                let _ = self
                    .db
                    .mark_stale_proposals_for_note(&indexed.note_id, &final_sha)?;
            }

        Ok(WriteOutcome {
            rel_path,
            content_sha256: final_sha,
            sync_seq,
            was_noop: false,
            conflict_fork_path,
            winner_actor,
            zone_eval,
            note_id,
        })
    }

    /// Delete a note from disk and SQLite, recording a monotonic `sync_log` deletion entry.
    pub fn delete_note(&self, rel_path: &str, actor: &Actor) -> BrainResult<Option<i64>> {
        let clean = Self::sanitize_rel_path(rel_path)?;
        if ZoneGatekeeper::is_vault_only_path(&clean) {
            return Err(BrainError::VaultOnlyBlocked(clean));
        }
        let abs = self.vault_dir.join(&clean);
        let existed = abs.exists();
        if existed {
            fs::remove_file(&abs)?;
        }
        let removed_db = self.db.delete_note_by_path(&clean)?.is_some();
        if existed || removed_db {
            let seq = self
                .db
                .append_sync_log(&clean, "delete", None, None, &actor.as_tag())?;
            Ok(Some(seq))
        } else {
            Ok(None)
        }
    }

    /// Soft-delete ANY non-vault-only, non-protected vault file into `_system/_trash/` (30-day retention).
    /// Reuses SQLite-indexed metadata (skipping redundant file read & SHA-256 hashing on indexed notes),
    /// moves the file atomically, and commits all DB updates in ONE SQLite `BEGIN IMMEDIATE` transaction.
    pub fn soft_delete_path(
        &self,
        rel_path: &str,
        actor: &Actor,
        reason: &str,
    ) -> BrainResult<SoftDeleteOutcome> {
        let clean = Self::sanitize_rel_path(rel_path)?;
        if ZoneGatekeeper::is_vault_only_path(&clean) {
            return Err(BrainError::VaultOnlyBlocked(clean));
        }
        if ZoneGatekeeper::is_protected_system_path(&clean, true) {
            return Err(BrainError::InvalidPath(format!(
                "cannot trash protected system path: {clean}"
            )));
        }

        let abs = self.vault_dir.join(&clean);
        if !abs.exists() || !abs.is_file() {
            return Err(BrainError::NotFound(clean));
        }

        let indexed_meta = self.db.lookup_indexed_notes_meta(std::slice::from_ref(&clean))?;
        let (note_id, title, word_count, size_bytes, content_sha256) =
            if let Some(meta) = indexed_meta.get(&clean) {
                (
                    Some(meta.id.clone()),
                    meta.title.clone(),
                    meta.word_count,
                    meta.size_bytes,
                    Some(meta.content_sha256.clone()),
                )
            } else {
                let size_bytes = fs::metadata(&abs)?.len() as usize;
                (None, fallback_title_from_rel_path(&clean), 0, size_bytes, None)
            };

        let now = Utc::now();
        let epoch_ms = now.timestamp_millis();
        let encoded_name = encode_trash_filename(&clean);
        let trash_dir = self.vault_dir.join("_system/_trash");
        fs::create_dir_all(&trash_dir)?;

        let mut trash_rel_path = format!("_system/_trash/{epoch_ms}__{encoded_name}");
        let mut trash_abs = self.vault_dir.join(&trash_rel_path);
        if trash_abs.exists() {
            let short = &Uuid::now_v7().to_string()[..8];
            trash_rel_path = format!("_system/_trash/{epoch_ms}_{short}__{encoded_name}");
            trash_abs = self.vault_dir.join(&trash_rel_path);
        }

        move_file_atomic_no_mkdir(&abs, &trash_abs)?;

        let id = Uuid::now_v7().to_string();
        let deleted_at = now.to_rfc3339();
        let expires_at = (now + chrono::Duration::days(30)).to_rfc3339();
        let clean_reason = {
            let r = reason.trim();
            if r.is_empty() { "manual" } else { r }.to_string()
        };

        let trashed_item = TrashedItemRecord {
            id,
            original_rel_path: clean,
            trash_rel_path,
            title,
            reason: clean_reason,
            size_bytes,
            word_count,
            content_sha256,
            deleted_at,
            expires_at,
            days_remaining: 30,
        };

        let entry = SoftDeleteBatchDbEntry {
            note_id,
            trashed_item: trashed_item.clone(),
        };
        let sync_seqs = match self.db.apply_soft_delete_batch(&[entry], &actor.as_tag()) {
            Ok(seqs) => seqs,
            Err(err) => {
                let _ = move_file_atomic(&trash_abs, &abs);
                return Err(err);
            }
        };
        let sync_seq = sync_seqs.into_iter().next().unwrap_or(0);

        Ok(SoftDeleteOutcome {
            trashed_item,
            sync_seq,
        })
    }

    /// Ultra-fast batched transactional soft-delete for multiple vault files (ADR-0019):
    /// - Performs ONE bulk SQLite metadata lookup (zero redundant disk reads or SHA-256 hashing on indexed `.md` files)
    /// - Only calls `fs::metadata` for unindexed `.canvas`/`.base`/`.sync-conflict-*` files
    /// - Moves all valid files atomically into `_system/_trash/`
    /// - Commits ALL DB purges (`notes`, `notes_fts`, `note_facets`, `edges`, `note_chunks`,
    ///   `triage_queue`, `staged_proposals`), `trashed_items` inserts, and `sync_log` entries
    ///   inside ONE single SQLite `BEGIN IMMEDIATE ... COMMIT` transaction.
    pub fn soft_delete_paths_batch(
        &self,
        rel_paths: &[String],
        actor: &Actor,
        reason: &str,
    ) -> BrainResult<BulkTrashOutcome> {
        let clean_reason = {
            let r = reason.trim();
            if r.is_empty() { "manual" } else { r }.to_string()
        };

        let mut failed: Vec<BulkTrashFailure> = Vec::new();
        let mut seen: HashSet<String> = HashSet::with_capacity(rel_paths.len());
        let mut valid_targets: Vec<(String, PathBuf)> = Vec::with_capacity(rel_paths.len());

        for raw in rel_paths {
            let clean = match Self::sanitize_rel_path(raw) {
                Ok(c) => c,
                Err(err) => {
                    failed.push(BulkTrashFailure {
                        path: raw.clone(),
                        error: err.to_string(),
                    });
                    continue;
                }
            };
            if !seen.insert(clean.clone()) {
                continue;
            }
            if ZoneGatekeeper::is_vault_only_path(&clean) {
                failed.push(BulkTrashFailure {
                    path: clean.clone(),
                    error: BrainError::VaultOnlyBlocked(clean).to_string(),
                });
                continue;
            }
            if ZoneGatekeeper::is_protected_system_path(&clean, true) {
                failed.push(BulkTrashFailure {
                    path: clean.clone(),
                    error: format!("cannot trash protected system path: {clean}"),
                });
                continue;
            }
            let abs = self.vault_dir.join(&clean);
            if !abs.exists() || !abs.is_file() {
                failed.push(BulkTrashFailure {
                    path: clean.clone(),
                    error: BrainError::NotFound(clean).to_string(),
                });
                continue;
            }
            valid_targets.push((clean, abs));
        }

        if valid_targets.is_empty() {
            return Ok(BulkTrashOutcome {
                trashed_items: Vec::new(),
                failed,
                trashed_sync_seqs: Vec::new(),
            });
        }

        let clean_paths: Vec<String> = valid_targets.iter().map(|(c, _)| c.clone()).collect();
        let indexed_meta = self.db.lookup_indexed_notes_meta(&clean_paths)?;

        let trash_dir = self.vault_dir.join("_system/_trash");
        fs::create_dir_all(&trash_dir)?;

        let now = Utc::now();
        let epoch_ms = now.timestamp_millis();
        let deleted_at = now.to_rfc3339();
        let expires_at = (now + chrono::Duration::days(30)).to_rfc3339();

        let mut used_trash_paths: HashSet<String> = HashSet::with_capacity(valid_targets.len());
        let mut moved_files: Vec<(PathBuf, PathBuf)> = Vec::with_capacity(valid_targets.len());
        let mut db_entries: Vec<SoftDeleteBatchDbEntry> = Vec::with_capacity(valid_targets.len());

        for (idx, (clean, abs)) in valid_targets.into_iter().enumerate() {
            let (note_id, title, word_count, size_bytes, content_sha256) =
                if let Some(meta) = indexed_meta.get(&clean) {
                    (
                        Some(meta.id.clone()),
                        meta.title.clone(),
                        meta.word_count,
                        meta.size_bytes,
                        Some(meta.content_sha256.clone()),
                    )
                } else {
                    let size_bytes = match fs::metadata(&abs) {
                        Ok(md) => md.len() as usize,
                        Err(err) => {
                            failed.push(BulkTrashFailure {
                                path: clean,
                                error: err.to_string(),
                            });
                            continue;
                        }
                    };
                    (None, fallback_title_from_rel_path(&clean), 0, size_bytes, None)
                };

            let encoded_name = encode_trash_filename(&clean);
            let mut trash_rel_path = format!("_system/_trash/{epoch_ms}__{encoded_name}");
            let mut trash_abs = self.vault_dir.join(&trash_rel_path);
            if used_trash_paths.contains(&trash_rel_path) || trash_abs.exists() {
                let short = &Uuid::now_v7().to_string()[..8];
                trash_rel_path = format!("_system/_trash/{epoch_ms}_{idx}_{short}__{encoded_name}");
                trash_abs = self.vault_dir.join(&trash_rel_path);
            }

            if let Err(err) = move_file_atomic_no_mkdir(&abs, &trash_abs) {
                failed.push(BulkTrashFailure {
                    path: clean,
                    error: err.to_string(),
                });
                continue;
            }

            used_trash_paths.insert(trash_rel_path.clone());
            moved_files.push((abs, trash_abs));

            let trashed_item = TrashedItemRecord {
                id: Uuid::now_v7().to_string(),
                original_rel_path: clean,
                trash_rel_path,
                title,
                reason: clean_reason.clone(),
                size_bytes,
                word_count,
                content_sha256,
                deleted_at: deleted_at.clone(),
                expires_at: expires_at.clone(),
                days_remaining: 30,
            };

            db_entries.push(SoftDeleteBatchDbEntry {
                note_id,
                trashed_item,
            });
        }

        if db_entries.is_empty() {
            return Ok(BulkTrashOutcome {
                trashed_items: Vec::new(),
                failed,
                trashed_sync_seqs: Vec::new(),
            });
        }

        let trashed_sync_seqs = match self.db.apply_soft_delete_batch(&db_entries, &actor.as_tag()) {
            Ok(seqs) => seqs,
            Err(err) => {
                for (orig_abs, trash_abs) in moved_files.into_iter().rev() {
                    let _ = move_file_atomic(&trash_abs, &orig_abs);
                }
                return Err(err);
            }
        };

        let trashed_items = db_entries.into_iter().map(|e| e.trashed_item).collect();
        Ok(BulkTrashOutcome {
            trashed_items,
            failed,
            trashed_sync_seqs,
        })
    }

    /// Restore a quarantined item from `_system/_trash/` back to `original_rel_path` (disambiguating
    /// safely if another file now occupies that path), reindex if `.md`, and append `op = 'upsert'` to `sync_log`.
    pub fn restore_trashed_item(&self, id: &str, actor: &Actor) -> BrainResult<RestoreOutcome> {
        let item = self
            .db
            .get_trashed_item(id)?
            .ok_or_else(|| BrainError::NotFound(format!("trashed item {id}")))?;

        if !ZoneGatekeeper::is_trash_path(&item.trash_rel_path) {
            return Err(BrainError::InvalidPath(item.trash_rel_path));
        }

        let trash_abs = self.vault_dir.join(&item.trash_rel_path);
        if !trash_abs.exists() || !trash_abs.is_file() {
            return Err(BrainError::NotFound(item.trash_rel_path));
        }

        let orig_clean = Self::sanitize_rel_path(&item.original_rel_path)?;
        if ZoneGatekeeper::is_vault_only_path(&orig_clean) {
            return Err(BrainError::VaultOnlyBlocked(orig_clean));
        }
        if ZoneGatekeeper::is_protected_system_path(&orig_clean, true) {
            return Err(BrainError::InvalidPath(format!(
                "cannot restore into protected path: {orig_clean}"
            )));
        }

        let target_rel = self.resolve_non_clobbering_restore_path(&orig_clean);
        let target_abs = self.vault_dir.join(&target_rel);
        if let Some(parent) = target_abs.parent() {
            fs::create_dir_all(parent)?;
        }

        move_file_atomic(&trash_abs, &target_abs)?;
        let _ = self.db.delete_trashed_item(id)?;

        let bytes = fs::read(&target_abs)?;
        let sha = sha256_hex(&bytes);
        let sync_seq = self.db.append_sync_log(
            &target_rel,
            "upsert",
            None,
            Some(&sha),
            &actor.as_tag(),
        )?;

        let mut restored_note = None;
        if target_rel.ends_with(".md")
            && !target_rel.starts_with("_system/_conflicts/")
            && let Ok(text) = String::from_utf8(bytes)
        {
            let _ = self.index_markdown_content(&target_rel, &text, sync_seq, actor)?;
            restored_note = self.db.get_note_by_path(&target_rel, &AccessScope::Owner)?;
        }

        Ok(RestoreOutcome {
            id: item.id,
            restored_rel_path: target_rel,
            sync_seq,
            note: restored_note,
        })
    }

    /// Bulk-restore quarantined items from `_system/_trash/` back to their original paths
    /// (with non-clobbering disambiguation) in ONE SQLite `BEGIN IMMEDIATE ... COMMIT` transaction.
    /// Enables instant 1-click Undo on deleted folders and bulk selections.
    pub fn restore_trashed_items_batch(
        &self,
        ids: &[String],
        actor: &Actor,
    ) -> BrainResult<BulkRestoreOutcome> {
        let mut seen: HashSet<String> = HashSet::with_capacity(ids.len());
        let mut unique_ids: Vec<String> = Vec::with_capacity(ids.len());
        for raw_id in ids {
            let trimmed = raw_id.trim();
            if !trimmed.is_empty() && seen.insert(trimmed.to_string()) {
                unique_ids.push(trimmed.to_string());
            }
        }

        if unique_ids.is_empty() {
            return Ok(BulkRestoreOutcome {
                restored_count: 0,
                restored_paths: Vec::new(),
                failed: Vec::new(),
                restored_items: Vec::new(),
            });
        }

        let items_map = self.db.get_trashed_items_by_ids(&unique_ids)?;
        let taxonomy = self.load_taxonomy();

        let mut failed: Vec<BulkRestoreFailure> = Vec::new();
        let mut created_dirs: HashSet<PathBuf> = HashSet::new();
        let mut moved_files: Vec<(PathBuf, PathBuf)> = Vec::with_capacity(unique_ids.len());
        let mut db_entries: Vec<RestoreBatchDbEntry> = Vec::with_capacity(unique_ids.len());
        let mut pending_meta: Vec<PendingRestoreMeta> = Vec::with_capacity(unique_ids.len());
        let mut pending_links: Vec<(String, RawLinks)> = Vec::new();
        let mut security_alerts: Vec<(String, ZoneEvaluation)> = Vec::new();

        for id in unique_ids {
            let Some(item) = items_map.get(&id) else {
                failed.push(BulkRestoreFailure {
                    id: id.clone(),
                    error: format!("trashed item {id} not found"),
                });
                continue;
            };

            if !ZoneGatekeeper::is_trash_path(&item.trash_rel_path) {
                failed.push(BulkRestoreFailure {
                    id: item.id.clone(),
                    error: format!("invalid trash path: {}", item.trash_rel_path),
                });
                continue;
            }

            let trash_abs = self.vault_dir.join(&item.trash_rel_path);
            if !trash_abs.exists() || !trash_abs.is_file() {
                failed.push(BulkRestoreFailure {
                    id: item.id.clone(),
                    error: format!("trashed file missing on disk: {}", item.trash_rel_path),
                });
                continue;
            }

            let orig_clean = match Self::sanitize_rel_path(&item.original_rel_path) {
                Ok(c) => c,
                Err(err) => {
                    failed.push(BulkRestoreFailure {
                        id: item.id.clone(),
                        error: err.to_string(),
                    });
                    continue;
                }
            };
            if ZoneGatekeeper::is_vault_only_path(&orig_clean) {
                failed.push(BulkRestoreFailure {
                    id: item.id.clone(),
                    error: BrainError::VaultOnlyBlocked(orig_clean).to_string(),
                });
                continue;
            }
            if ZoneGatekeeper::is_protected_system_path(&orig_clean, true) {
                failed.push(BulkRestoreFailure {
                    id: item.id.clone(),
                    error: format!("cannot restore into protected path: {orig_clean}"),
                });
                continue;
            }

            let target_rel = self.resolve_non_clobbering_restore_path(&orig_clean);
            let target_abs = self.vault_dir.join(&target_rel);
            if let Some(parent) = target_abs.parent()
                && created_dirs.insert(parent.to_path_buf())
                && let Err(err) = fs::create_dir_all(parent)
            {
                failed.push(BulkRestoreFailure {
                    id: item.id.clone(),
                    error: err.to_string(),
                });
                continue;
            }

            if let Err(err) = move_file_atomic_no_mkdir(&trash_abs, &target_abs) {
                failed.push(BulkRestoreFailure {
                    id: item.id.clone(),
                    error: err.to_string(),
                });
                continue;
            }

            let bytes = match fs::read(&target_abs) {
                Ok(b) => b,
                Err(err) => {
                    let _ = move_file_atomic(&target_abs, &trash_abs);
                    failed.push(BulkRestoreFailure {
                        id: item.id.clone(),
                        error: err.to_string(),
                    });
                    continue;
                }
            };
            let sha = sha256_hex(&bytes);
            let ws_content = if bytes.len() <= 256 * 1024 {
                String::from_utf8(bytes.clone()).ok()
            } else {
                None
            };

            let mut note_upsert = None;
            let mut slug = None;
            if target_rel.ends_with(".md")
                && !target_rel.starts_with("_system/_conflicts/")
                && let Ok(text) = String::from_utf8(bytes)
                && let Some((upsert, zone_eval, raw_links)) =
                    prepare_markdown_upsert(&target_rel, &text, 0, actor, &taxonomy)
            {
                slug = Some(upsert.slug.clone());
                if !raw_links.is_empty() {
                    pending_links.push((upsert.id.clone(), raw_links));
                }
                if zone_eval.alert_message.is_some() {
                    security_alerts.push((target_rel.clone(), zone_eval));
                }
                note_upsert = Some(upsert);
            }

            moved_files.push((trash_abs, target_abs));
            pending_meta.push(PendingRestoreMeta {
                id: item.id.clone(),
                rel_path: target_rel.clone(),
                slug,
                sha: sha.clone(),
                content: ws_content,
            });
            db_entries.push(RestoreBatchDbEntry {
                trash_id: item.id.clone(),
                restored_rel_path: target_rel,
                content_sha256: sha,
                note_upsert,
            });
        }

        if db_entries.is_empty() {
            return Ok(BulkRestoreOutcome {
                restored_count: 0,
                restored_paths: Vec::new(),
                failed,
                restored_items: Vec::new(),
            });
        }

        let sync_seqs = match self.db.apply_restore_batch(&db_entries, &actor.as_tag()) {
            Ok(seqs) => seqs,
            Err(err) => {
                for (trash_abs, target_abs) in moved_files.into_iter().rev() {
                    let _ = move_file_atomic(&target_abs, &trash_abs);
                }
                return Err(err);
            }
        };

        // Resolve outgoing wikilink/embed edges for restored Markdown notes in one batch transaction
        if !pending_links.is_empty() {
            let mut resolved_batch: Vec<NoteEdgesBatchEntry> =
                Vec::with_capacity(pending_links.len());
            for (source_id, links) in pending_links {
                let mut resolved = Vec::new();
                for (target, etype) in links {
                    if let Some(info) = self.db.resolve_wikilink_target(&target)? {
                        resolved.push((info.id, etype, 1));
                    }
                }
                resolved_batch.push((source_id, resolved));
            }
            let _ = self.db.replace_edges_batch(&resolved_batch);
        }

        for (rel_path, zone_eval) in security_alerts {
            if let Some(ref alert) = zone_eval.alert_message {
                let meta = serde_json::json!({
                    "alert": alert,
                    "reasons": zone_eval.secret_reasons,
                    "demoted_from_public": zone_eval.demoted_from_public
                });
                let _ = self.db.record_audit_log(
                    "zone-gatekeeper",
                    "security_demotion",
                    Some(&rel_path),
                    Some(&meta.to_string()),
                );
            }
        }

        let mut restored_paths = Vec::with_capacity(pending_meta.len());
        let mut restored_items = Vec::with_capacity(pending_meta.len());
        for (meta, seq) in pending_meta.into_iter().zip(sync_seqs) {
            restored_paths.push(meta.rel_path.clone());
            restored_items.push(RestoredBatchItem {
                id: meta.id,
                restored_rel_path: meta.rel_path,
                sync_seq: seq,
                slug: meta.slug,
                content_sha256: meta.sha,
                content: meta.content,
            });
        }

        Ok(BulkRestoreOutcome {
            restored_count: restored_items.len(),
            restored_paths,
            failed,
            restored_items,
        })
    }

    /// Permanently delete a single quarantined file under `_system/_trash/` and remove its DB row.
    pub fn purge_trashed_item(&self, id: &str) -> BrainResult<TrashedItemRecord> {
        let item = self
            .db
            .get_trashed_item(id)?
            .ok_or_else(|| BrainError::NotFound(format!("trashed item {id}")))?;
        if !ZoneGatekeeper::is_trash_path(&item.trash_rel_path) {
            return Err(BrainError::InvalidPath(item.trash_rel_path));
        }
        let trash_abs = self.vault_dir.join(&item.trash_rel_path);
        if trash_abs.exists() && trash_abs.is_file() {
            fs::remove_file(&trash_abs)?;
        }
        let _ = self.db.delete_trashed_item(id)?;
        Ok(item)
    }

    /// Permanently purge every item currently in `_system/_trash/` and clear `trashed_items`.
    pub fn empty_trash(&self) -> BrainResult<(usize, usize)> {
        let items = self.db.list_trashed_items()?;
        let mut purged_count = 0usize;
        let mut freed_bytes = 0usize;
        for item in items {
            if ZoneGatekeeper::is_trash_path(&item.trash_rel_path) {
                let trash_abs = self.vault_dir.join(&item.trash_rel_path);
                if trash_abs.exists() && trash_abs.is_file() {
                    let _ = fs::remove_file(&trash_abs);
                }
            }
            let _ = self.db.delete_trashed_item(&item.id)?;
            purged_count += 1;
            freed_bytes += item.size_bytes;
        }
        Ok((purged_count, freed_bytes))
    }

    /// Automatically purge all trashed items whose 30-day `expires_at` timestamp has elapsed.
    pub fn sweep_expired_trash(&self) -> BrainResult<usize> {
        let expired = self.db.list_expired_trashed_items()?;
        let mut purged = 0usize;
        for item in expired {
            if ZoneGatekeeper::is_trash_path(&item.trash_rel_path) {
                let trash_abs = self.vault_dir.join(&item.trash_rel_path);
                if trash_abs.exists() && trash_abs.is_file() {
                    let _ = fs::remove_file(&trash_abs);
                }
            }
            let _ = self.db.delete_trashed_item(&item.id)?;
            purged += 1;
        }
        Ok(purged)
    }

    fn resolve_non_clobbering_restore_path(&self, orig_clean: &str) -> String {
        if !self.vault_dir.join(orig_clean).exists() {
            return orig_clean.to_string();
        }
        let (dir_prefix, file_name) = match orig_clean.rsplit_once('/') {
            Some((d, f)) => (Some(d), f),
            None => (None, orig_clean),
        };
        let (stem, ext) = match file_name.rsplit_once('.') {
            Some((s, e)) if !s.is_empty() => (s, Some(e)),
            _ => (file_name, None),
        };
        for idx in 1..=9999 {
            let suffix = if idx == 1 {
                " (restored)".to_string()
            } else {
                format!(" (restored {idx})")
            };
            let candidate_name = match ext {
                Some(e) => format!("{stem}{suffix}.{e}"),
                None => format!("{stem}{suffix}"),
            };
            let candidate = match dir_prefix {
                Some(d) => format!("{d}/{candidate_name}"),
                None => candidate_name,
            };
            if !self.vault_dir.join(&candidate).exists() {
                return candidate;
            }
        }
        format!("{orig_clean}.{}", Uuid::now_v7())
    }

    /// Link-preserving atomic move/rename inside the Canonical Vault with full validation,
    /// collision rejection, wikilink rewriting, SQLite reindexing, and `sync_log` `rename` op.
    pub fn rename_or_move_note(
        &self,
        old_rel_path: &str,
        new_rel_path: &str,
        actor: &Actor,
    ) -> BrainResult<RenameOutcome> {
        let old_clean = Self::sanitize_rel_path(old_rel_path)?;
        let new_clean = Self::sanitize_rel_path(new_rel_path)?;
        if ZoneGatekeeper::is_vault_only_path(&old_clean)
            || ZoneGatekeeper::is_vault_only_path(&new_clean)
        {
            return Err(BrainError::VaultOnlyBlocked(new_clean));
        }
        if ZoneGatekeeper::is_protected_system_path(&old_clean, false)
            || ZoneGatekeeper::is_protected_system_path(&new_clean, false)
        {
            return Err(BrainError::InvalidPath(format!(
                "cannot rename/move protected system path: {new_clean}"
            )));
        }

        if old_clean == new_clean {
            let seq = self.db.latest_sync_seq()?;
            let note = self.db.get_note_by_path(&new_clean, &AccessScope::Owner)?;
            return Ok(RenameOutcome {
                old_rel_path: old_clean,
                new_rel_path: new_clean,
                sync_seq: seq,
                rewritten_links_count: 0,
                note,
            });
        }

        let old_abs = self.vault_dir.join(&old_clean);
        let new_abs = self.vault_dir.join(&new_clean);
        if !old_abs.exists() || !old_abs.is_file() {
            return Err(BrainError::NotFound(old_clean));
        }
        if new_abs.exists() {
            return Err(BrainError::Conflict(format!(
                "destination path already exists: {new_clean}"
            )));
        }
        if let Some(parent) = new_abs.parent() {
            fs::create_dir_all(parent)?;
        }

        let existing_old_note = self.db.get_note_by_path(&old_clean, &AccessScope::Owner)?;
        let raw_bytes = fs::read(&old_abs)?;
        move_file_atomic(&old_abs, &new_abs)?;

        // Update any path-qualified wikilinks across other Markdown notes in the vault
        let mut rewritten_links_count = 0usize;
        if old_clean.ends_with(".md") && new_clean.ends_with(".md") {
            let all_paths = self.db.list_all_rel_paths()?;
            for other_rel in all_paths {
                if other_rel == old_clean || other_rel == new_clean {
                    continue;
                }
                let other_abs = self.vault_dir.join(&other_rel);
                if let Ok(other_content) = fs::read_to_string(&other_abs) {
                    let rewritten =
                        rewrite_path_qualified_wikilinks(&other_content, &old_clean, &new_clean);
                    if rewritten != other_content {
                        rewritten_links_count += 1;
                        let _ = write_file_atomic_raw(&other_abs, rewritten.as_bytes());
                        let sha = sha256_hex(rewritten.as_bytes());
                        if let Ok(seq) = self.db.append_sync_log(
                            &other_rel,
                            "upsert",
                            None,
                            Some(&sha),
                            &actor.as_tag(),
                        ) {
                            let _ = self.index_markdown_content(&other_rel, &rewritten, seq, actor);
                        }
                    }
                }
            }
        }

        let sha = sha256_hex(&raw_bytes);
        let seq = self.db.append_sync_log(
            &new_clean,
            "rename",
            Some(&old_clean),
            Some(&sha),
            &actor.as_tag(),
        )?;

        let mut updated_note = None;
        if new_clean.ends_with(".md")
            && let Ok(content) = String::from_utf8(raw_bytes)
        {
            // Ensure no stale DB row stays behind at `old_clean` if frontmatter had no `id:`
            let parsed_check = parse_frontmatter(&content);
            let fm_has_id = parsed_check
                .frontmatter
                .id
                .as_deref()
                .map(str::trim)
                .is_some_and(|s| !s.is_empty());
            if !fm_has_id && existing_old_note.is_some() {
                let _ = self.db.delete_note_by_path(&old_clean)?;
            }
            let _ = self.index_markdown_content(&new_clean, &content, seq, actor)?;
            updated_note = self.db.get_note_by_path(&new_clean, &AccessScope::Owner)?;
        } else {
            let _ = self.db.delete_note_by_path(&old_clean)?;
        }

        Ok(RenameOutcome {
            old_rel_path: old_clean,
            new_rel_path: new_clean,
            sync_seq: seq,
            rewritten_links_count,
            note: updated_note,
        })
    }

    /// Link-preserving move/rename inside the Canonical Vault (returns `sync_seq`).
    pub fn rename_note(
        &self,
        old_rel_path: &str,
        new_rel_path: &str,
        actor: &Actor,
    ) -> BrainResult<i64> {
        let outcome = self.rename_or_move_note(old_rel_path, new_rel_path, actor)?;
        Ok(outcome.sync_seq)
    }

    /// Recursively soft-delete all non-protected files inside `folder_path` into `_system/_trash/`
    /// (deepest-first), then remove now-empty directories inside `folder_path` (including `folder_path`
    /// itself if empty). Never removes the vault root or any directory still containing protected files.
    pub fn soft_delete_folder(
        &self,
        folder_path: &str,
        actor: &Actor,
        reason: Option<&str>,
    ) -> BrainResult<FolderTrashOutcome> {
        let clean_folder = Self::sanitize_folder_path(folder_path)?;
        let abs_folder = self.vault_dir.join(&clean_folder);
        self.verify_dir_within_vault(&abs_folder, &clean_folder)?;

        let default_reason = format!("folder_delete:{clean_folder}");
        let eff_reason = reason
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&default_reason);

        let mut files: Vec<String> = Vec::new();
        let mut dirs: Vec<PathBuf> = Vec::new();

        for entry in WalkDir::new(&abs_folder)
            .follow_links(false)
            .into_iter()
            .filter_map(Result::ok)
        {
            let path = entry.path();
            let Ok(rel) = path.strip_prefix(&self.vault_dir) else {
                continue;
            };
            let rel_str = rel.to_string_lossy().replace('\\', "/");
            if rel_str.is_empty() {
                continue;
            }
            if ZoneGatekeeper::is_vault_only_path(&rel_str)
                || ZoneGatekeeper::is_protected_system_path(&rel_str, false)
            {
                continue;
            }
            if entry.file_type().is_file() {
                files.push(rel_str);
            } else if entry.file_type().is_dir() {
                dirs.push(path.to_path_buf());
            }
        }

        // Sort deepest-first (then deterministic lexicographical order)
        files.sort_by(|a, b| {
            let depth_a = a.matches('/').count();
            let depth_b = b.matches('/').count();
            depth_b.cmp(&depth_a).then_with(|| a.cmp(b))
        });

        let batch = self.soft_delete_paths_batch(&files, actor, eff_reason)?;
        let trashed_items = batch.trashed_items;
        let trashed_sync_seqs = batch.trashed_sync_seqs;

        // Remove now-empty directories deepest-first (never vault root, never non-empty dirs)
        dirs.sort_by(|a, b| {
            let depth_a = a.components().count();
            let depth_b = b.components().count();
            depth_b.cmp(&depth_a).then_with(|| b.cmp(a))
        });

        let canon_vault = fs::canonicalize(&self.vault_dir)?;
        let mut removed_empty_dirs = 0usize;
        for dir_abs in dirs {
            if !dir_abs.exists() || !dir_abs.is_dir() {
                continue;
            }
            let Ok(canon_dir) = fs::canonicalize(&dir_abs) else {
                continue;
            };
            if canon_dir == canon_vault || !canon_dir.starts_with(&canon_vault) {
                continue;
            }
            let is_empty = fs::read_dir(&dir_abs)
                .map(|mut it| it.next().is_none())
                .unwrap_or(false);
            if is_empty && fs::remove_dir(&dir_abs).is_ok() {
                removed_empty_dirs += 1;
            }
        }

        Ok(FolderTrashOutcome {
            folder_path: clean_folder,
            trashed_count: trashed_items.len(),
            trashed_items,
            removed_empty_dirs,
            trashed_sync_seqs,
        })
    }

    /// Safely rename/move a folder inside the Canonical Vault, updating SQLite `notes`/`edges`/`sync_log`
    /// and rewriting path-qualified wikilinks across the vault.
    pub fn rename_folder(
        &self,
        old_path: &str,
        new_path: &str,
        actor: &Actor,
    ) -> BrainResult<FolderRenameOutcome> {
        let old_clean = Self::sanitize_folder_path(old_path)?;
        let new_clean = Self::sanitize_folder_path(new_path)?;

        let old_abs = self.vault_dir.join(&old_clean);
        self.verify_dir_within_vault(&old_abs, &old_clean)?;

        if old_clean == new_clean {
            return Ok(FolderRenameOutcome {
                old_path: old_clean,
                new_path: new_clean,
                moved_files: 0,
                rewritten_links_count: 0,
                moved_entries: Vec::new(),
            });
        }

        if new_clean.starts_with(&format!("{old_clean}/")) {
            return Err(BrainError::InvalidPath(format!(
                "cannot move folder into itself: {old_clean} -> {new_clean}"
            )));
        }

        let new_abs = self.vault_dir.join(&new_clean);
        let case_only_same_dir = old_clean.eq_ignore_ascii_case(&new_clean)
            && new_abs.exists()
            && fs::canonicalize(&old_abs).ok() == fs::canonicalize(&new_abs).ok();
        if new_abs.exists() && !case_only_same_dir {
            return Err(BrainError::Conflict(format!(
                "destination folder already exists: {new_clean}"
            )));
        }

        // Pre-flight walk: reject if folder contains protected/vault-only entries, and collect all file moves
        let old_prefix = format!("{old_clean}/");
        let mut file_moves: Vec<(String, String)> = Vec::new();
        let mut affected_backlink_paths: HashSet<String> = HashSet::new();

        for entry in WalkDir::new(&old_abs)
            .follow_links(false)
            .into_iter()
            .filter_map(Result::ok)
        {
            let path = entry.path();
            let Ok(rel) = path.strip_prefix(&self.vault_dir) else {
                continue;
            };
            let rel_str = rel.to_string_lossy().replace('\\', "/");
            if rel_str.is_empty() {
                continue;
            }
            if ZoneGatekeeper::is_vault_only_path(&rel_str) {
                return Err(BrainError::VaultOnlyBlocked(rel_str));
            }
            if ZoneGatekeeper::is_protected_system_path(&rel_str, false) {
                return Err(BrainError::InvalidPath(format!(
                    "folder contains protected system entry: {rel_str}"
                )));
            }
            if entry.file_type().is_file() {
                let Some(suffix) = rel_str.strip_prefix(&old_prefix) else {
                    continue;
                };
                let new_rel = format!("{new_clean}/{suffix}");
                if ZoneGatekeeper::is_vault_only_path(&new_rel) {
                    return Err(BrainError::VaultOnlyBlocked(new_rel));
                }
                if ZoneGatekeeper::is_protected_system_path(&new_rel, false) {
                    return Err(BrainError::InvalidPath(format!(
                        "destination contains protected system path: {new_rel}"
                    )));
                }
                if rel_str.ends_with(".md")
                    && let Ok(Some(old_note)) =
                        self.db.get_note_by_path(&rel_str, &AccessScope::Owner)
                    && let Ok(backlinks) =
                        self.db.get_backlinks(&old_note.id, &AccessScope::Owner)
                {
                    for bl in backlinks {
                        affected_backlink_paths.insert(bl.rel_path);
                    }
                }
                file_moves.push((rel_str, new_rel));
            }
        }
        file_moves.sort_by(|a, b| a.0.cmp(&b.0));

        if let Some(parent) = new_abs.parent() {
            fs::create_dir_all(parent)?;
        }

        // Perform atomic directory rename (handling case-only rename on case-insensitive filesystems)
        if case_only_same_dir {
            let tmp_name = format!(
                ".rename_tmp_{}",
                Uuid::now_v7().to_string().replace('-', "")
            );
            let tmp_abs = old_abs
                .parent()
                .unwrap_or(&self.vault_dir)
                .join(tmp_name);
            fs::rename(&old_abs, &tmp_abs)?;
            fs::rename(&tmp_abs, &new_abs)?;
        } else {
            fs::rename(&old_abs, &new_abs)?;
        }

        let taxonomy = self.load_taxonomy();
        let mut moved_entries: Vec<MovedFolderFile> = Vec::with_capacity(file_moves.len());
        let mut moved_md_pairs: Vec<(String, String)> = Vec::new();
        let mut pending_edges: Vec<(String, RawLinks)> = Vec::new();

        for (old_rel, new_rel) in &file_moves {
            let new_file_abs = self.vault_dir.join(new_rel);
            let raw_bytes = fs::read(&new_file_abs)?;
            let sha = sha256_hex(&raw_bytes);
            let seq = self.db.append_sync_log(
                new_rel,
                "rename",
                Some(old_rel),
                Some(&sha),
                &actor.as_tag(),
            )?;

            let mut slug = None;
            if new_rel.ends_with(".md")
                && let Ok(content) = String::from_utf8(raw_bytes)
            {
                let parsed_check = parse_frontmatter(&content);
                let fm_has_id = parsed_check
                    .frontmatter
                    .id
                    .as_deref()
                    .map(str::trim)
                    .is_some_and(|s| !s.is_empty());
                if !fm_has_id {
                    let _ = self.db.delete_note_by_path(old_rel)?;
                }
                if let Some((info, raw_links)) = self.index_markdown_content_inner(
                    new_rel,
                    &content,
                    seq,
                    actor,
                    false,
                    &taxonomy,
                )? {
                    pending_edges.push((info.note_id, raw_links));
                }
                slug = self
                    .db
                    .get_note_by_path(new_rel, &AccessScope::Owner)?
                    .map(|n| n.slug);
                moved_md_pairs.push((old_rel.clone(), new_rel.clone()));
            } else {
                let _ = self.db.delete_note_by_path(old_rel)?;
            }

            moved_entries.push(MovedFolderFile {
                old_rel_path: old_rel.clone(),
                new_rel_path: new_rel.clone(),
                sync_seq: seq,
                slug,
            });
        }

        // Rewrite path-qualified wikilinks across ALL markdown notes in the vault (including moved notes)
        let mut rewritten_links_count = 0usize;
        let mut reindexed_paths: HashSet<String> = HashSet::new();
        if !moved_md_pairs.is_empty() {
            let all_paths = self.db.list_all_rel_paths()?;
            for other_rel in all_paths {
                let other_abs = self.vault_dir.join(&other_rel);
                let Ok(orig_content) = fs::read_to_string(&other_abs) else {
                    continue;
                };
                let mut current = orig_content.clone();
                let mut file_rewrites = 0usize;
                for (old_rel, new_rel) in &moved_md_pairs {
                    let next = rewrite_path_qualified_wikilinks(&current, old_rel, new_rel);
                    if next != current {
                        file_rewrites += 1;
                        current = next;
                    }
                }
                if file_rewrites > 0 {
                    rewritten_links_count += file_rewrites;
                    let _ = write_file_atomic_raw(&other_abs, current.as_bytes());
                    let sha = sha256_hex(current.as_bytes());
                    if let Ok(seq) = self.db.append_sync_log(
                        &other_rel,
                        "upsert",
                        None,
                        Some(&sha),
                        &actor.as_tag(),
                    ) {
                        let _ = self.index_markdown_content(&other_rel, &current, seq, actor);
                        reindexed_paths.insert(other_rel);
                    }
                }
            }
        }

        // Resolve edges for all moved markdown notes (skipping ones just fully reindexed above)
        for (source_id, links) in pending_edges {
            if let Ok(Some(note)) = self.db.get_note_by_id(&source_id, &AccessScope::Owner)
                && reindexed_paths.contains(&note.rel_path)
            {
                continue;
            }
            let mut resolved = Vec::new();
            for (target, etype) in links {
                if let Some(info) = self.db.resolve_wikilink_target(&target)? {
                    resolved.push((info.id, etype, 1));
                }
            }
            self.db.replace_edges_for_note(&source_id, &resolved)?;
        }

        // Refresh edges for any backlinking notes whose content didn't change (e.g. short `[[Note]]` links)
        let latest_seq = self.db.latest_sync_seq()?;
        for bl_old_path in affected_backlink_paths {
            let bl_current_path = if let Some(suffix) = bl_old_path.strip_prefix(&old_prefix) {
                format!("{new_clean}/{suffix}")
            } else {
                bl_old_path
            };
            if reindexed_paths.contains(&bl_current_path) {
                continue;
            }
            let bl_abs = self.vault_dir.join(&bl_current_path);
            if let Ok(content) = fs::read_to_string(&bl_abs) {
                let _ = self.index_markdown_content(&bl_current_path, &content, latest_seq, actor);
            }
        }

        Ok(FolderRenameOutcome {
            old_path: old_clean,
            new_path: new_clean,
            moved_files: moved_entries.len(),
            rewritten_links_count,
            moved_entries,
        })
    }

    /// Index a single file already present on disk (used by FS watcher and `reindex_vault`).
    pub fn index_file(&self, rel_path: &str, actor: &Actor) -> BrainResult<Option<IndexedFileInfo>> {
        let clean = Self::sanitize_rel_path(rel_path)?;
        if ZoneGatekeeper::is_ignored_system_path(&clean)
            || clean.starts_with("_system/_conflicts/")
            || !clean.ends_with(".md")
        {
            return Ok(None);
        }
        if ZoneGatekeeper::is_vault_only_path(&clean) {
            // Ensure it is purged if it somehow existed before
            let _ = self.db.delete_note_by_path(&clean)?;
            return Ok(None);
        }

        let abs = self.vault_dir.join(&clean);
        if !abs.exists() {
            let _ = self.db.delete_note_by_path(&clean)?;
            return Ok(None);
        }

        let raw = fs::read_to_string(&abs)?;
        let sha = sha256_hex(raw.as_bytes());

        // Check echo-loop: if already indexed with identical sha, skip redundant sync_log
        if let Some(existing) = self.db.get_note_by_path(&clean, &AccessScope::Owner)?
            && existing.content_sha256 == sha {
                return Ok(None);
            }

        let seq = self
            .db
            .append_sync_log(&clean, "upsert", None, Some(&sha), &actor.as_tag())?;
        self.index_markdown_content(&clean, &raw, seq, actor)
    }

    /// Full Canonical Vault reindex (two-pass: notes first, then wikilink/embed edges + stale pruning).
    /// 100% safe against `vault-only` paths (`Keys/`, `Finance/`, `.env`, `*.key`, `security: vault-only`).
    pub fn reindex_vault(&self) -> BrainResult<ReindexStats> {
        let mut stats = ReindexStats {
            indexed_notes: 0,
            skipped_vault_only: 0,
            edges_resolved: 0,
            pruned_stale: 0,
            security_alerts: Vec::new(),
        };

        if !self.vault_dir.exists() {
            fs::create_dir_all(&self.vault_dir)?;
            return Ok(stats);
        }

        let mut seen_paths: HashSet<String> = HashSet::new();
        let mut pending_links: Vec<(String, Vec<(String, String)>)> = Vec::new();
        let actor = Actor::Human("reindex".to_string());
        let taxonomy = self.load_taxonomy();

        for entry in WalkDir::new(&self.vault_dir).into_iter().filter_map(Result::ok) {
            if !entry.file_type().is_file() {
                continue;
            }
            let Ok(rel) = entry.path().strip_prefix(&self.vault_dir) else {
                continue;
            };
            let rel_str = rel.to_string_lossy().replace('\\', "/");

            if ZoneGatekeeper::is_ignored_system_path(&rel_str)
                || rel_str.starts_with("_system/_conflicts/")
            {
                continue;
            }

            if ZoneGatekeeper::is_vault_only_path(&rel_str) {
                stats.skipped_vault_only += 1;
                let _ = self.db.delete_note_by_path(&rel_str);
                continue;
            }

            if !rel_str.ends_with(".md") {
                continue;
            }

            let raw = match fs::read_to_string(entry.path()) {
                Ok(s) => s,
                Err(_) => continue,
            };

            match self.index_markdown_content_inner(&rel_str, &raw, 0, &actor, false, &taxonomy)? {
                Some((info, raw_links)) => {
                    seen_paths.insert(rel_str);
                    stats.indexed_notes += 1;
                    if let Some(alert) = info.zone_eval.alert_message {
                        stats.security_alerts.push(alert);
                    }
                    pending_links.push((info.note_id, raw_links));
                }
                None => {
                    stats.skipped_vault_only += 1;
                    let _ = self.db.delete_note_by_path(&rel_str);
                }
            }
        }

        // Pass 2: resolve wikilinks & embeds now that all notes exist in SQLite
        for (source_id, links) in pending_links {
            let mut resolved: Vec<(String, String, i64)> = Vec::new();
            for (target_str, edge_type) in links {
                if let Some(target_info) = self.db.resolve_wikilink_target(&target_str)? {
                    resolved.push((target_info.id, edge_type, 1));
                }
            }
            stats.edges_resolved += resolved.len();
            self.db.replace_edges_for_note(&source_id, &resolved)?;
        }

        // Prune stale DB rows whose files were removed on disk
        for db_path in self.db.list_all_rel_paths()? {
            if !seen_paths.contains(&db_path) {
                let _ = self.db.delete_note_by_path(&db_path)?;
                stats.pruned_stale += 1;
            }
        }

        Ok(stats)
    }

    fn index_markdown_content(
        &self,
        rel_path: &str,
        raw: &str,
        sync_seq: i64,
        actor: &Actor,
    ) -> BrainResult<Option<IndexedFileInfo>> {
        let taxonomy = self.load_taxonomy();
        let res = self.index_markdown_content_inner(rel_path, raw, sync_seq, actor, true, &taxonomy)?;
        Ok(res.map(|(info, _)| info))
    }

    fn index_markdown_content_inner(
        &self,
        rel_path: &str,
        raw: &str,
        sync_seq: i64,
        actor: &Actor,
        resolve_edges_now: bool,
        taxonomy: &TaxonomyManifest,
    ) -> BrainResult<Option<IndexedWithLinks>> {
        let Some((upsert, zone_eval, raw_links)) =
            prepare_markdown_upsert(rel_path, raw, sync_seq, actor, taxonomy)
        else {
            let _ = self.db.delete_note_by_path(rel_path)?;
            return Ok(None);
        };

        let note_id = upsert.id.clone();
        let title = upsert.title.clone();
        self.db.upsert_note(&upsert)?;

        if resolve_edges_now {
            let mut resolved = Vec::new();
            for (target, etype) in &raw_links {
                if let Some(info) = self.db.resolve_wikilink_target(target)? {
                    resolved.push((info.id, etype.clone(), 1));
                }
            }
            self.db.replace_edges_for_note(&note_id, &resolved)?;
        }

        if let Some(ref alert) = zone_eval.alert_message {
            let meta = serde_json::json!({
                "alert": alert,
                "reasons": zone_eval.secret_reasons,
                "demoted_from_public": zone_eval.demoted_from_public
            });
            let _ = self.db.record_audit_log(
                "zone-gatekeeper",
                "security_demotion",
                Some(rel_path),
                Some(&meta.to_string()),
            );
        }

        Ok(Some((
            IndexedFileInfo {
                note_id,
                zone_eval,
                title,
            },
            raw_links,
        )))
    }
}

fn prepare_markdown_upsert(
    rel_path: &str,
    raw: &str,
    sync_seq: i64,
    actor: &Actor,
    taxonomy: &TaxonomyManifest,
) -> Option<(NoteUpsert, ZoneEvaluation, RawLinks)> {
    let mut parsed_doc = parse_frontmatter(raw);
    let zone_eval = ZoneGatekeeper::evaluate(rel_path, &parsed_doc.frontmatter, raw);

    if zone_eval.zone == SecurityZone::VaultOnly {
        return None;
    }

    let note_id = ensure_uuidv7(&mut parsed_doc.frontmatter);
    let fallback_title = rel_path
        .rsplit('/')
        .next()
        .unwrap_or(rel_path)
        .strip_suffix(".md")
        .unwrap_or(rel_path);
    let ofm = parse_ofm(
        &parsed_doc.body,
        parsed_doc.frontmatter.title.as_deref(),
        fallback_title,
        &parsed_doc.frontmatter.tags,
    );

    let sha = sha256_hex(raw.as_bytes());
    let slug = derive_slug(rel_path);
    let frontmatter_json = serialize_frontmatter_json(&parsed_doc.frontmatter);

    let (default_author_type, default_author_id) = match actor {
        Actor::Agent(id) => ("agent".to_string(), id.clone()),
        Actor::Jev => ("agent".to_string(), "jev".to_string()),
        Actor::Web => ("human".to_string(), "owner".to_string()),
        Actor::Human(id) => ("human".to_string(), id.clone()),
    };

    let author_type = parsed_doc
        .frontmatter
        .author_type
        .clone()
        .unwrap_or(default_author_type);
    let author_id = parsed_doc
        .frontmatter
        .author_id
        .clone()
        .unwrap_or(default_author_id);

    let headings_text = ofm
        .headings
        .iter()
        .map(|h| h.text.as_str())
        .collect::<Vec<_>>()
        .join(" ");
    let tags_text = ofm.tags.join(" ");

    let effective_tree_path = taxonomy.resolve_effective_tree_path(
        parsed_doc.frontmatter.tree_path.as_deref(),
        rel_path,
    );
    let excerpt = build_clean_excerpt(&ofm.plain_text, &ofm.title, 140);
    let size_bytes = raw.len();

    let mut raw_links: RawLinks = Vec::new();
    for wl in &ofm.wikilinks {
        raw_links.push((wl.target.clone(), "wikilink".to_string()));
    }
    for emb in &ofm.embeds {
        raw_links.push((emb.target.clone(), "embed".to_string()));
    }

    let upsert = NoteUpsert {
        id: note_id,
        rel_path: rel_path.to_string(),
        slug,
        title: ofm.title,
        security_zone: zone_eval.zone,
        tree_path: effective_tree_path,
        tree_facets: parsed_doc.frontmatter.tree_facets.clone(),
        note_type: parsed_doc.frontmatter.note_type.clone(),
        maturity: parsed_doc.frontmatter.maturity,
        author_type,
        author_id,
        content_sha256: sha,
        sync_seq,
        word_count: ofm.word_count,
        size_bytes,
        excerpt,
        frontmatter_json,
        rendered_html: ofm.rendered_html,
        tags_text,
        headings_text,
        body_text: ofm.plain_text,
        chunks: ofm.chunks.into_iter().map(|c| (c, None)).collect(),
    };

    Some((upsert, zone_eval, raw_links))
}

fn fallback_title_from_rel_path(rel_path: &str) -> String {
    let fname = rel_path.rsplit('/').next().unwrap_or(rel_path);
    let stem = fname
        .rsplit_once('.')
        .map(|(s, _)| s)
        .filter(|s| !s.is_empty())
        .unwrap_or(fname);
    stem.to_string()
}

#[derive(Debug, Clone)]
pub struct IndexedFileInfo {
    pub note_id: String,
    pub zone_eval: ZoneEvaluation,
    pub title: String,
}

pub fn sha256_hex(data: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(data);
    hex::encode(hasher.finalize())
}

pub fn write_file_atomic_raw(abs_path: &Path, bytes: &[u8]) -> BrainResult<()> {
    let parent = abs_path
        .parent()
        .ok_or_else(|| BrainError::InvalidPath(abs_path.display().to_string()))?;
    fs::create_dir_all(parent)?;

    let file_name = abs_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("note.md");
    let tmp_name = format!(".{file_name}.tmp.{}", Uuid::now_v7());
    let tmp_path = parent.join(tmp_name);

    {
        let mut f = fs::File::create(&tmp_path)?;
        f.write_all(bytes)?;
        f.sync_all()?;
    }

    fs::rename(&tmp_path, abs_path)?;
    Ok(())
}

/// Apply a standard unified diff (`@@ -old_start,old_len +new_start,new_len @@`) to `original`.
/// Used when approving an agent `StagedProposal`.
pub fn apply_unified_diff(original: &str, unified_diff: &str) -> BrainResult<String> {
    let orig_lines: Vec<&str> = original.lines().collect();
    let had_trailing_newline = original.ends_with('\n');
    let diff_lines: Vec<&str> = unified_diff.lines().collect();

    let mut out: Vec<String> = Vec::new();
    let mut orig_idx: usize = 0;
    let mut i = 0;
    let mut applied_any_hunk = false;

    while i < diff_lines.len() {
        let line = diff_lines[i];
        if line.starts_with("--- ") || line.starts_with("+++ ") || line.starts_with("diff ") {
            i += 1;
            continue;
        }
        if line.starts_with("@@ ") {
            applied_any_hunk = true;
            let (old_start, _old_len) = parse_hunk_old_range(line)?;
            let target_idx = old_start.saturating_sub(1);
            if target_idx < orig_idx || target_idx > orig_lines.len() {
                return Err(BrainError::Conflict(format!(
                    "hunk start line {old_start} out of bounds for file with {} lines",
                    orig_lines.len()
                )));
            }
            while orig_idx < target_idx {
                out.push(orig_lines[orig_idx].to_string());
                orig_idx += 1;
            }
            i += 1;
            while i < diff_lines.len() && !diff_lines[i].starts_with("@@ ") {
                let hl = diff_lines[i];
                if let Some(ctx) = hl.strip_prefix(' ') {
                    if orig_idx >= orig_lines.len() || orig_lines[orig_idx] != ctx {
                        return Err(BrainError::Conflict(format!(
                            "context mismatch at line {}",
                            orig_idx + 1
                        )));
                    }
                    out.push(ctx.to_string());
                    orig_idx += 1;
                } else if let Some(del) = hl.strip_prefix('-') {
                    if orig_idx >= orig_lines.len() || orig_lines[orig_idx] != del {
                        return Err(BrainError::Conflict(format!(
                            "deletion mismatch at line {}",
                            orig_idx + 1
                        )));
                    }
                    orig_idx += 1;
                } else if let Some(add) = hl.strip_prefix('+') {
                    out.push(add.to_string());
                } else if hl.starts_with("\\ No newline") {
                    // ignore metadata marker
                } else {
                    return Err(BrainError::InvalidInput(format!(
                        "unexpected diff line: {hl}"
                    )));
                }
                i += 1;
            }
            continue;
        }
        i += 1;
    }

    if !applied_any_hunk {
        return Err(BrainError::InvalidInput(
            "unified diff contained no valid @@ hunks".to_string(),
        ));
    }

    while orig_idx < orig_lines.len() {
        out.push(orig_lines[orig_idx].to_string());
        orig_idx += 1;
    }

    let mut result = out.join("\n");
    if had_trailing_newline && !result.ends_with('\n') {
        result.push('\n');
    }
    Ok(result)
}

fn parse_hunk_old_range(header: &str) -> BrainResult<(usize, usize)> {
    // e.g. `@@ -12,4 +12,5 @@`
    let after_at = header
        .strip_prefix("@@ ")
        .ok_or_else(|| BrainError::InvalidInput(format!("invalid hunk header: {header}")))?;
    let old_part = after_at
        .split_whitespace()
        .next()
        .and_then(|s| s.strip_prefix('-'))
        .ok_or_else(|| BrainError::InvalidInput(format!("invalid hunk header: {header}")))?;
    if let Some((start, len)) = old_part.split_once(',') {
        let s = start
            .parse::<usize>()
            .map_err(|_| BrainError::InvalidInput(format!("invalid hunk start: {header}")))?;
        let l = len
            .parse::<usize>()
            .map_err(|_| BrainError::InvalidInput(format!("invalid hunk len: {header}")))?;
        Ok((s, l))
    } else {
        let s = old_part
            .parse::<usize>()
            .map_err(|_| BrainError::InvalidInput(format!("invalid hunk start: {header}")))?;
        Ok((s, 1))
    }
}

fn serialize_frontmatter_json(fm: &crate::NoteFrontmatter) -> String {
    if let Ok(json) = serde_json::to_string(fm) {
        return json;
    }
    match serde_yaml::to_value(fm) {
        Ok(yaml_val) => {
            let json_val = yaml_value_to_json(&yaml_val);
            serde_json::to_string(&json_val).unwrap_or_else(|_| "{}".to_string())
        }
        Err(_) => "{}".to_string(),
    }
}

fn yaml_key_to_string(key: &serde_yaml::Value) -> String {
    match key {
        serde_yaml::Value::String(s) => s.clone(),
        serde_yaml::Value::Bool(b) => b.to_string(),
        serde_yaml::Value::Number(n) => n.to_string(),
        serde_yaml::Value::Null => "null".to_string(),
        other => serde_yaml::to_string(other)
            .unwrap_or_else(|_| "key".to_string())
            .trim()
            .to_string(),
    }
}

fn yaml_value_to_json(val: &serde_yaml::Value) -> serde_json::Value {
    match val {
        serde_yaml::Value::Null => serde_json::Value::Null,
        serde_yaml::Value::Bool(b) => serde_json::Value::Bool(*b),
        serde_yaml::Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                serde_json::Value::Number(i.into())
            } else if let Some(u) = n.as_u64() {
                serde_json::Value::Number(u.into())
            } else if let Some(f) = n.as_f64() {
                serde_json::Number::from_f64(f)
                    .map(serde_json::Value::Number)
                    .unwrap_or(serde_json::Value::Null)
            } else {
                serde_json::Value::Null
            }
        }
        serde_yaml::Value::String(s) => serde_json::Value::String(s.clone()),
        serde_yaml::Value::Sequence(seq) => {
            serde_json::Value::Array(seq.iter().map(yaml_value_to_json).collect())
        }
        serde_yaml::Value::Mapping(map) => {
            let mut obj = serde_json::Map::new();
            for (k, v) in map {
                obj.insert(yaml_key_to_string(k), yaml_value_to_json(v));
            }
            serde_json::Value::Object(obj)
        }
        serde_yaml::Value::Tagged(tagged) => yaml_value_to_json(&tagged.value),
    }
}

/// Extract a clean ~140-character prose excerpt from non-frontmatter plain text,
/// collapsing whitespace and avoiding repeating the note title at the start.
pub fn build_clean_excerpt(plain_text: &str, title: &str, max_chars: usize) -> String {
    let collapsed: String = plain_text.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed_title = title.trim();
    let stripped = if !trimmed_title.is_empty()
        && collapsed.len() > trimmed_title.len()
        && collapsed[..trimmed_title.len()].eq_ignore_ascii_case(trimmed_title)
    {
        collapsed[trimmed_title.len()..]
            .trim_start_matches(|c: char| c.is_whitespace() || matches!(c, ':' | '-' | '—' | '–' | '|'))
            .trim()
    } else {
        collapsed.trim()
    };

    let source = if stripped.is_empty() {
        collapsed.trim()
    } else {
        stripped
    };

    let char_count = source.chars().count();
    if char_count <= max_chars {
        return source.to_string();
    }

    let truncated: String = source.chars().take(max_chars).collect();
    let clean = match truncated.rfind(char::is_whitespace) {
        Some(idx) if idx >= max_chars / 2 => truncated[..idx].trim_end(),
        _ => truncated.trim_end(),
    };
    format!("{clean}…")
}

/// Safely encode a relative vault path into a single flat filename inside `_system/_trash/`.
pub fn encode_trash_filename(rel_path: &str) -> String {
    let mut out = String::with_capacity(rel_path.len() + 16);
    for ch in rel_path.chars() {
        match ch {
            '/' => out.push_str("%2F"),
            '\\' => out.push_str("%5C"),
            '%' => out.push_str("%25"),
            ':' => out.push_str("%3A"),
            '*' | '?' | '"' | '<' | '>' | '|' => out.push('_'),
            c if c.is_control() => out.push('_'),
            c => out.push(c),
        }
    }
    // Guard against OS 255-byte filename limits for deeply nested paths
    if out.len() > 200 {
        let hash = &sha256_hex(rel_path.as_bytes())[..12];
        let tail: String = out.chars().rev().take(160).collect::<String>().chars().rev().collect();
        format!("{hash}__{tail}")
    } else {
        out
    }
}

/// Atomically move a file when parent directory is already guaranteed to exist.
fn move_file_atomic_no_mkdir(src: &Path, dst: &Path) -> BrainResult<()> {
    match fs::rename(src, dst) {
        Ok(()) => Ok(()),
        Err(_) => {
            let bytes = fs::read(src)?;
            write_file_atomic_raw(dst, &bytes)?;
            fs::remove_file(src)?;
            Ok(())
        }
    }
}

/// Atomically move a file (using `fs::rename` with cross-device copy+sync+remove fallback).
fn move_file_atomic(src: &Path, dst: &Path) -> BrainResult<()> {
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent)?;
    }
    move_file_atomic_no_mkdir(src, dst)
}
