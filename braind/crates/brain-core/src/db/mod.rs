use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::path::Path;
use std::sync::Mutex;

use chrono::Utc;
use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params, params_from_iter};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::domain::taxonomy::TaxonomyManifest;
use crate::domain::zone::SecurityZone;
use crate::error::{BrainError, BrainResult};
use crate::parser::ofm::{LinkTargetInfo, NoteChunkInput};
use crate::tree::{TreeResponse, build_tree};

/// SQL-enforced access scope for every read/search/tree/graph query.
#[derive(Debug, Clone)]
pub enum AccessScope {
    /// Unauthenticated public visitor: strictly `WHERE security_zone = 'public'` in SQL.
    Public,
    /// Authenticated vault owner: all non-vault-only notes (`private` + `public`).
    Owner,
    /// Scoped AI agent: non-vault-only notes matching `read_prefixes`.
    Agent { read_prefixes: Vec<String> },
}

impl AccessScope {
    pub fn allows_path(&self, rel_path: &str, zone: SecurityZone) -> bool {
        if zone == SecurityZone::VaultOnly {
            return false;
        }
        match self {
            AccessScope::Public => zone == SecurityZone::Public,
            AccessScope::Owner => true,
            AccessScope::Agent { read_prefixes } => {
                if read_prefixes.is_empty() || read_prefixes.iter().any(|p| p == "*" || p == "/") {
                    return true;
                }
                let norm = rel_path.replace('\\', "/").trim_start_matches('/').to_string();
                read_prefixes.iter().any(|p| {
                    let np = p.replace('\\', "/").trim_start_matches('/').to_string();
                    if np.ends_with('/') {
                        norm.starts_with(&np)
                    } else {
                        norm == np || norm.starts_with(&format!("{np}/"))
                    }
                })
            }
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NoteRecord {
    pub id: String,
    pub rel_path: String,
    pub slug: String,
    pub title: String,
    pub security_zone: SecurityZone,
    pub tree_path: Option<String>,
    pub tree_facets: Vec<String>,
    pub note_type: Option<String>,
    pub maturity: Option<f64>,
    pub author_type: String,
    pub author_id: String,
    pub content_sha256: String,
    pub sync_seq: i64,
    pub word_count: usize,
    pub size_bytes: usize,
    pub excerpt: String,
    pub backlink_count: usize,
    pub frontmatter_json: String,
    pub rendered_html: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NoteSummary {
    pub id: String,
    pub rel_path: String,
    pub slug: String,
    pub title: String,
    pub security_zone: SecurityZone,
    pub tree_path: Option<String>,
    pub note_type: Option<String>,
    pub maturity: Option<f64>,
    pub author_type: String,
    pub author_id: String,
    pub word_count: usize,
    pub size_bytes: usize,
    pub excerpt: String,
    pub backlink_count: usize,
    pub updated_at: String,
}

#[derive(Debug, Clone)]
pub struct NoteUpsert {
    pub id: String,
    pub rel_path: String,
    pub slug: String,
    pub title: String,
    pub security_zone: SecurityZone,
    pub tree_path: Option<String>,
    pub tree_facets: Vec<String>,
    pub note_type: Option<String>,
    pub maturity: Option<f64>,
    pub author_type: String,
    pub author_id: String,
    pub content_sha256: String,
    pub sync_seq: i64,
    pub word_count: usize,
    pub size_bytes: usize,
    pub excerpt: String,
    pub frontmatter_json: String,
    pub rendered_html: String,
    pub tags_text: String,
    pub headings_text: String,
    pub body_text: String,
    pub chunks: Vec<(NoteChunkInput, Option<Vec<f32>>)>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[derive(Default)]
pub enum SearchMode {
    #[default]
    Hybrid,
    Lexical,
    Semantic,
}


#[derive(Debug, Clone)]
pub struct SearchQuery {
    pub query: String,
    pub mode: SearchMode,
    pub tree_path: Option<String>,
    pub limit: usize,
    pub query_embedding: Option<Vec<f32>>,
}

impl Default for SearchQuery {
    fn default() -> Self {
        Self {
            query: String::new(),
            mode: SearchMode::Hybrid,
            tree_path: None,
            limit: 20,
            query_embedding: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SearchHit {
    pub note_id: String,
    pub rel_path: String,
    pub slug: String,
    pub title: String,
    pub security_zone: SecurityZone,
    pub tree_path: Option<String>,
    pub note_type: Option<String>,
    pub maturity: Option<f64>,
    pub snippet: String,
    pub score: f64,
    pub lexical_rank: Option<usize>,
    pub semantic_rank: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GraphNode {
    pub id: String,
    pub slug: String,
    pub title: String,
    pub rel_path: String,
    pub tree_path: Option<String>,
    pub note_type: Option<String>,
    pub maturity: Option<f64>,
    pub author_type: String,
    pub security_zone: SecurityZone,
    pub degree: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GraphEdge {
    pub source: String,
    pub target: String,
    pub edge_type: String,
    pub weight: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GraphPayload {
    pub nodes: Vec<GraphNode>,
    pub edges: Vec<GraphEdge>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncLogEntry {
    pub seq: i64,
    pub rel_path: String,
    pub op: String,
    pub old_path: Option<String>,
    pub content_sha256: Option<String>,
    pub actor: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TriageItem {
    pub id: i64,
    pub note_id: String,
    pub note_slug: String,
    pub note_title: String,
    pub rel_path: String,
    pub suggested_path: String,
    pub confidence: f64,
    pub top_candidates_json: String,
    pub sensitive_prob: f64,
    pub public_prob: f64,
    pub maturity_score: Option<f64>,
    pub status: String,
    pub created_at: String,
    pub resolved_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StagedProposal {
    pub id: String,
    pub agent_id: String,
    pub target_note_id: String,
    pub target_slug: String,
    pub target_rel_path: String,
    pub target_title: String,
    pub base_sha256: String,
    pub unified_diff: String,
    pub rationale: String,
    pub status: String,
    pub created_at: String,
    pub resolved_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConflictForkRecord {
    pub id: i64,
    pub note_id: Option<String>,
    pub original_path: String,
    pub fork_path: String,
    pub losing_actor: String,
    pub created_at: String,
    pub resolved_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuditLogEntry {
    pub id: i64,
    pub agent_id: String,
    pub action: String,
    pub target_path: Option<String>,
    pub metadata_json: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WebAuthnCredentialRecord {
    pub id: i64,
    pub user_email: String,
    pub credential_id: String,
    pub passkey_json: String,
    pub label: Option<String>,
    pub created_at: String,
    pub last_used_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionRecord {
    pub session_id: String,
    pub user_email: String,
    pub auth_method: String,
    pub created_at: String,
    pub expires_at: String,
    pub revoked_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeviceSyncStatus {
    pub device_id: String,
    pub device_name: String,
    pub platform: String,
    pub role: String,
    pub tailnet_ip: Option<String>,
    pub last_sync_seq: i64,
    pub head_seq: i64,
    pub synced_files: usize,
    pub total_files: usize,
    pub progress_pct: u8,
    pub state: String,
    pub pending_ops: usize,
    pub app_version: Option<String>,
    pub is_tailscale_online: bool,
    pub is_ws_connected: bool,
    pub last_seen_at: String,
    pub updated_at: String,
    /// When the device last reported it had everything the hub had. Being online is not syncing.
    pub last_synced_at: Option<String>,
    /// What the plugin last said went wrong.
    pub last_error: Option<String>,
}

#[derive(Debug, Clone)]
pub struct DeviceSyncUpsert {
    pub device_id: String,
    pub device_name: String,
    pub platform: String,
    pub tailnet_ip: Option<String>,
    pub last_sync_seq: i64,
    pub synced_files: usize,
    pub total_files: usize,
    pub pending_ops: usize,
    pub state: String,
    pub app_version: Option<String>,
    pub is_tailscale_online: Option<bool>,
    /// `None` keeps the stored error, an empty text clears it.
    pub last_error: Option<String>,
}

#[derive(Debug, Clone)]
pub struct TailscalePeerUpsert {
    pub device_id: String,
    pub device_name: String,
    pub platform: String,
    pub is_hub: bool,
    pub tailnet_ip: Option<String>,
    pub is_online: bool,
    pub last_seen_at: Option<String>,
}

/// How many notes a top-level folder holds, and how many of them a caller may list.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FolderCount {
    pub folder: String,
    pub total: usize,
    pub visible: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DashboardStats {
    pub total_notes: usize,
    pub public_notes: usize,
    pub private_notes: usize,
    pub inbox_count: usize,
    pub pending_triage: usize,
    pub open_proposals: usize,
    pub unresolved_conflicts: usize,
    pub trash_count: usize,
    pub latest_sync_seq: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TrashedItemRecord {
    pub id: String,
    pub original_rel_path: String,
    pub trash_rel_path: String,
    pub title: String,
    pub reason: String,
    pub size_bytes: usize,
    pub word_count: usize,
    pub content_sha256: Option<String>,
    pub deleted_at: String,
    pub expires_at: String,
    pub days_remaining: i64,
}

#[derive(Debug, Clone)]
pub struct IndexedNoteMeta {
    pub id: String,
    pub rel_path: String,
    pub title: String,
    pub word_count: usize,
    pub size_bytes: usize,
    pub content_sha256: String,
}

#[derive(Debug, Clone)]
pub struct SoftDeleteBatchDbEntry {
    pub note_id: Option<String>,
    pub trashed_item: TrashedItemRecord,
}

pub type ResolvedEdge = (String, String, i64);
pub type NoteEdgesBatchEntry = (String, Vec<ResolvedEdge>);

#[derive(Debug, Clone)]
pub struct RestoreBatchDbEntry {
    pub trash_id: String,
    pub restored_rel_path: String,
    pub content_sha256: String,
    pub note_upsert: Option<NoteUpsert>,
}

#[derive(Debug, Clone)]
pub struct NoteHygieneRow {
    pub id: String,
    pub rel_path: String,
    pub title: String,
    pub content_sha256: String,
    pub word_count: usize,
    pub size_bytes: usize,
    pub backlink_count: usize,
    pub outlink_count: usize,
    pub updated_at: String,
}

#[derive(Debug, Clone)]
pub struct FacetNoteRow {
    pub note_id: String,
    pub slug: String,
    pub title: String,
    pub rel_path: String,
    pub tree_path: String,
    pub is_primary: bool,
    pub maturity: Option<f64>,
    pub note_type: Option<String>,
    pub security_zone: SecurityZone,
    pub excerpt: String,
    pub word_count: usize,
    pub backlink_count: usize,
    pub size_bytes: usize,
    pub updated_at: String,
}

#[derive(Debug, Clone)]
pub struct AccessibleNoteRow {
    pub note_id: String,
    pub slug: String,
    pub title: String,
    pub rel_path: String,
    pub tree_path: Option<String>,
    pub maturity: Option<f64>,
    pub note_type: Option<String>,
    pub security_zone: SecurityZone,
    pub excerpt: String,
    pub word_count: usize,
    pub backlink_count: usize,
    pub size_bytes: usize,
    pub updated_at: String,
}

pub struct BrainDb {
    conn: Mutex<Connection>,
}

impl BrainDb {
    /// Open or create the Hybrid Brain Index SQLite WAL database.
    pub fn open(path: &Path) -> BrainResult<Self> {
        if let Some(parent) = path.parent()
            && !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent)?;
            }
        let conn = Connection::open(path)?;
        let db = Self {
            conn: Mutex::new(conn),
        };
        db.init_schema()?;
        Ok(db)
    }

    /// Open an in-memory SQLite database (ideal for tests).
    pub fn open_in_memory() -> BrainResult<Self> {
        let conn = Connection::open_in_memory()?;
        let db = Self {
            conn: Mutex::new(conn),
        };
        db.init_schema()?;
        Ok(db)
    }

    fn init_schema(&self) -> BrainResult<()> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.execute_batch(
            r#"
            PRAGMA journal_mode = WAL;
            PRAGMA synchronous = NORMAL;
            PRAGMA foreign_keys = ON;
            PRAGMA busy_timeout = 5000;

            -- 1. Canonical Note Registry (vault-only NEVER inserted)
            CREATE TABLE IF NOT EXISTS notes (
                id               TEXT PRIMARY KEY,
                rel_path         TEXT NOT NULL UNIQUE,
                slug             TEXT NOT NULL UNIQUE,
                title            TEXT NOT NULL,
                security_zone    TEXT NOT NULL CHECK (security_zone IN ('private', 'public')),
                tree_path        TEXT,
                note_type        TEXT,
                maturity         REAL,
                author_type      TEXT NOT NULL DEFAULT 'human',
                author_id        TEXT NOT NULL DEFAULT 'aditya',
                content_sha256   TEXT NOT NULL,
                sync_seq         INTEGER NOT NULL DEFAULT 0,
                word_count       INTEGER NOT NULL DEFAULT 0,
                size_bytes       INTEGER NOT NULL DEFAULT 0,
                excerpt          TEXT NOT NULL DEFAULT '',
                frontmatter_json TEXT NOT NULL,
                rendered_html    TEXT,
                created_at       TEXT NOT NULL,
                updated_at       TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_notes_zone_tree ON notes(security_zone, tree_path);
            CREATE INDEX IF NOT EXISTS idx_notes_sync_seq ON notes(sync_seq);

            -- 2. Multi-Axis Knowledge Tree Facets
            CREATE TABLE IF NOT EXISTS note_facets (
                note_id          TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
                tree_path        TEXT NOT NULL,
                is_primary       INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (note_id, tree_path)
            );
            CREATE INDEX IF NOT EXISTS idx_facets_path ON note_facets(tree_path);

            -- 3. Wikilink, Embed & Reference Graph
            CREATE TABLE IF NOT EXISTS edges (
                source_id        TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
                target_id        TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
                edge_type        TEXT NOT NULL CHECK (edge_type IN ('wikilink', 'embed', 'agent_ref')),
                weight           INTEGER NOT NULL DEFAULT 1,
                PRIMARY KEY (source_id, target_id, edge_type)
            );
            CREATE INDEX IF NOT EXISTS idx_edges_target ON edges(target_id);

            -- 4. Lexical Search (FTS5 with Porter stemmer + BM25)
            CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(
                note_id UNINDEXED,
                title,
                tags,
                headings,
                body,
                tokenize = 'porter unicode61'
            );

            -- 5. Semantic Vector Search (chunked notes + compact IEEE-754 float vector blob)
            CREATE TABLE IF NOT EXISTS note_chunks (
                chunk_id         INTEGER PRIMARY KEY AUTOINCREMENT,
                note_id          TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
                heading_path     TEXT NOT NULL,
                chunk_text       TEXT NOT NULL,
                chunk_sha256     TEXT NOT NULL,
                embedding        BLOB
            );
            CREATE INDEX IF NOT EXISTS idx_chunks_note_id ON note_chunks(note_id);

            -- 6. Jev Triage Queue
            CREATE TABLE IF NOT EXISTS triage_queue (
                id                  INTEGER PRIMARY KEY AUTOINCREMENT,
                note_id             TEXT NOT NULL UNIQUE REFERENCES notes(id) ON DELETE CASCADE,
                suggested_path      TEXT NOT NULL,
                confidence          REAL NOT NULL,
                top_candidates_json TEXT NOT NULL,
                sensitive_prob      REAL NOT NULL,
                public_prob         REAL NOT NULL,
                maturity_score      REAL,
                status              TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','OVERRIDDEN','DISMISSED')),
                created_at          TEXT NOT NULL,
                resolved_at         TEXT
            );

            -- 7. Staged Agent Proposals
            CREATE TABLE IF NOT EXISTS staged_proposals (
                id               TEXT PRIMARY KEY,
                agent_id         TEXT NOT NULL,
                target_note_id   TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
                base_sha256      TEXT NOT NULL,
                unified_diff     TEXT NOT NULL,
                rationale        TEXT NOT NULL,
                status           TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','APPROVED','REJECTED','STALE')),
                created_at       TEXT NOT NULL,
                resolved_at      TEXT
            );
            CREATE INDEX IF NOT EXISTS idx_proposals_target ON staged_proposals(target_note_id, status);

            -- 8. Conflict Forks & Agent Audit Log
            CREATE TABLE IF NOT EXISTS conflict_forks (
                id               INTEGER PRIMARY KEY AUTOINCREMENT,
                note_id          TEXT REFERENCES notes(id) ON DELETE SET NULL,
                original_path    TEXT NOT NULL,
                fork_path        TEXT NOT NULL UNIQUE,
                losing_actor     TEXT NOT NULL,
                created_at       TEXT NOT NULL,
                resolved_at      TEXT
            );

            CREATE TABLE IF NOT EXISTS agent_audit_log (
                id               INTEGER PRIMARY KEY AUTOINCREMENT,
                agent_id         TEXT NOT NULL,
                action           TEXT NOT NULL,
                target_path      TEXT,
                metadata_json    TEXT,
                created_at       TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_audit_created ON agent_audit_log(created_at DESC);

            -- 9. Monotonic Sync Revision Log
            CREATE TABLE IF NOT EXISTS sync_log (
                seq              INTEGER PRIMARY KEY AUTOINCREMENT,
                rel_path         TEXT NOT NULL,
                op               TEXT NOT NULL CHECK (op IN ('upsert', 'delete', 'rename')),
                old_path         TEXT,
                content_sha256   TEXT,
                actor            TEXT NOT NULL,
                created_at       TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_sync_log_path ON sync_log(rel_path);

            -- 10. Owner WebAuthn Passkey Credentials & Sessions
            CREATE TABLE IF NOT EXISTS webauthn_credentials (
                id               INTEGER PRIMARY KEY AUTOINCREMENT,
                user_email       TEXT NOT NULL,
                credential_id    TEXT NOT NULL UNIQUE,
                passkey_json     TEXT NOT NULL,
                label            TEXT,
                created_at       TEXT NOT NULL,
                last_used_at     TEXT
            );

            CREATE TABLE IF NOT EXISTS sessions (
                session_id       TEXT PRIMARY KEY,
                user_email       TEXT NOT NULL,
                auth_method      TEXT NOT NULL,
                created_at       TEXT NOT NULL,
                expires_at       TEXT NOT NULL,
                revoked_at       TEXT
            );

            -- 11. Per-Device Sync Telemetry & Tailscale Peer Status (ADR-0014)
            CREATE TABLE IF NOT EXISTS sync_devices (
                device_id           TEXT PRIMARY KEY,
                device_name         TEXT NOT NULL,
                platform            TEXT NOT NULL,
                tailnet_ip          TEXT,
                last_sync_seq       INTEGER NOT NULL DEFAULT 0,
                synced_files        INTEGER NOT NULL DEFAULT 0,
                total_files         INTEGER NOT NULL DEFAULT 0,
                progress_pct        INTEGER NOT NULL DEFAULT 0,
                state               TEXT NOT NULL DEFAULT 'offline',
                pending_ops         INTEGER NOT NULL DEFAULT 0,
                app_version         TEXT,
                is_tailscale_online INTEGER NOT NULL DEFAULT 0,
                last_seen_at        TEXT NOT NULL,
                updated_at          TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_sync_devices_ip ON sync_devices(tailnet_ip);

            -- 12. Soft-Delete Trash Registry (ADR-0016 / ADR-0017)
            CREATE TABLE IF NOT EXISTS trashed_items (
                id                TEXT PRIMARY KEY,
                original_rel_path TEXT NOT NULL,
                trash_rel_path    TEXT NOT NULL UNIQUE,
                title             TEXT NOT NULL,
                reason            TEXT NOT NULL,
                size_bytes        INTEGER NOT NULL DEFAULT 0,
                word_count        INTEGER NOT NULL DEFAULT 0,
                content_sha256    TEXT,
                deleted_at        TEXT NOT NULL,
                expires_at        TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_trashed_deleted_at ON trashed_items(deleted_at DESC);
            CREATE INDEX IF NOT EXISTS idx_trashed_expires_at ON trashed_items(expires_at ASC);
            "#,
        )?;

        // Idempotent schema migration for pre-v3 SQLite databases
        let mut existing_cols = HashSet::new();
        {
            let mut stmt = conn.prepare("PRAGMA table_info(notes)")?;
            let rows = stmt.query_map([], |r| r.get::<_, String>(1))?;
            for col in rows.flatten() {
                existing_cols.insert(col);
            }
        }
        if !existing_cols.contains("size_bytes") {
            conn.execute(
                "ALTER TABLE notes ADD COLUMN size_bytes INTEGER NOT NULL DEFAULT 0",
                [],
            )?;
        }
        if !existing_cols.contains("excerpt") {
            conn.execute(
                "ALTER TABLE notes ADD COLUMN excerpt TEXT NOT NULL DEFAULT ''",
                [],
            )?;
        }

        let mut device_cols = HashSet::new();
        {
            let mut stmt = conn.prepare("PRAGMA table_info(sync_devices)")?;
            let rows = stmt.query_map([], |r| r.get::<_, String>(1))?;
            for col in rows.flatten() {
                device_cols.insert(col);
            }
        }
        for col in ["last_synced_at", "last_error"] {
            if !device_cols.contains(col) {
                conn.execute(&format!("ALTER TABLE sync_devices ADD COLUMN {col} TEXT"), [])?;
            }
        }

        Ok(())
    }

    /// Upsert a note, its facets, FTS5 row, and chunk embeddings atomically.
    /// Hard-rejects `SecurityZone::VaultOnly`.
    pub fn upsert_note(&self, input: &NoteUpsert) -> BrainResult<()> {
        if input.security_zone == SecurityZone::VaultOnly {
            return Err(BrainError::VaultOnlyBlocked(input.rel_path.clone()));
        }

        let now = Utc::now().to_rfc3339();
        let mut conn = self.conn.lock().expect("db mutex poisoned");
        let tx = conn.transaction()?;
        upsert_note_in_tx(&tx, input, None, &now)?;
        tx.commit()?;
        Ok(())
    }

    pub fn update_note_sync_seq(&self, rel_path: &str, sync_seq: i64) -> BrainResult<()> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.execute(
            "UPDATE notes SET sync_seq = ?1 WHERE rel_path = ?2",
            params![sync_seq, rel_path],
        )?;
        Ok(())
    }

    pub fn delete_note_by_path(&self, rel_path: &str) -> BrainResult<Option<String>> {
        let mut conn = self.conn.lock().expect("db mutex poisoned");
        let tx = conn.transaction()?;
        let id: Option<String> = tx
            .query_row(
                "SELECT id FROM notes WHERE rel_path = ?1",
                params![rel_path],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(ref note_id) = id {
            tx.execute("DELETE FROM notes_fts WHERE note_id = ?1", params![note_id])?;
            tx.execute("DELETE FROM note_facets WHERE note_id = ?1", params![note_id])?;
            tx.execute(
                "DELETE FROM edges WHERE source_id = ?1 OR target_id = ?1",
                params![note_id],
            )?;
            tx.execute("DELETE FROM note_chunks WHERE note_id = ?1", params![note_id])?;
            tx.execute("DELETE FROM triage_queue WHERE note_id = ?1", params![note_id])?;
            tx.execute(
                "DELETE FROM staged_proposals WHERE target_note_id = ?1",
                params![note_id],
            )?;
            tx.execute("DELETE FROM notes WHERE id = ?1", params![note_id])?;
        }
        tx.commit()?;
        Ok(id)
    }

    pub fn list_all_rel_paths(&self) -> BrainResult<Vec<String>> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let mut stmt = conn.prepare("SELECT rel_path FROM notes")?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r?);
        }
        Ok(out)
    }

    pub fn replace_edges_for_note(
        &self,
        source_id: &str,
        edges: &[(String, String, i64)],
    ) -> BrainResult<()> {
        let mut conn = self.conn.lock().expect("db mutex poisoned");
        let tx = conn.transaction()?;
        tx.execute("DELETE FROM edges WHERE source_id = ?1", params![source_id])?;
        for (target_id, edge_type, weight) in edges {
            if target_id == source_id {
                continue;
            }
            let _ = tx.execute(
                "INSERT OR REPLACE INTO edges (source_id, target_id, edge_type, weight) VALUES (?1, ?2, ?3, ?4)",
                params![source_id, target_id, edge_type, weight],
            );
        }
        tx.commit()?;
        Ok(())
    }

    /// Resolve a wikilink target string (by slug, rel_path, filename stem, or title) to its target info.
    pub fn resolve_wikilink_target(&self, target: &str) -> BrainResult<Option<LinkTargetInfo>> {
        let trimmed = target.trim().replace('\\', "/");
        if trimmed.is_empty() {
            return Ok(None);
        }
        let with_md = if trimmed.ends_with(".md") {
            trimmed.clone()
        } else {
            format!("{trimmed}.md")
        };
        let basename = trimmed
            .rsplit('/')
            .next()
            .unwrap_or(&trimmed)
            .strip_suffix(".md")
            .unwrap_or(trimmed.rsplit('/').next().unwrap_or(&trimmed));
        let slug_guess = crate::domain::frontmatter::slugify(basename);

        let conn = self.conn.lock().expect("db mutex poisoned");
        let row = conn
            .query_row(
                r#"
                SELECT id, slug, title, security_zone
                FROM notes
                WHERE lower(rel_path) = lower(?1)
                   OR lower(rel_path) = lower(?2)
                   OR lower(slug) = lower(?3)
                   OR lower(title) = lower(?4)
                   OR lower(rel_path) LIKE lower(?5)
                LIMIT 1
                "#,
                params![
                    &trimmed,
                    &with_md,
                    &slug_guess,
                    basename,
                    format!("%/{basename}.md")
                ],
                |r| {
                    let zone_str: String = r.get(3)?;
                    let zone = zone_str.parse().unwrap_or(SecurityZone::Private);
                    Ok(LinkTargetInfo {
                        id: r.get(0)?,
                        slug: r.get(1)?,
                        title: r.get(2)?,
                        zone,
                    })
                },
            )
            .optional()?;
        Ok(row)
    }

    pub fn get_note_by_slug(
        &self,
        slug: &str,
        access: &AccessScope,
    ) -> BrainResult<Option<NoteRecord>> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let sql = match access {
            AccessScope::Public => {
                "SELECT n.id, n.rel_path, n.slug, n.title, n.security_zone, n.tree_path, n.note_type, n.maturity,
                        n.author_type, n.author_id, n.content_sha256, n.sync_seq, n.word_count,
                        n.size_bytes, n.excerpt,
                        (SELECT COUNT(DISTINCT e.source_id) FROM edges e WHERE e.target_id = n.id) AS backlink_count,
                        n.frontmatter_json, n.rendered_html, n.created_at, n.updated_at
                 FROM notes n WHERE n.slug = ?1 AND n.security_zone = 'public'"
            }
            AccessScope::Owner | AccessScope::Agent { .. } => {
                "SELECT n.id, n.rel_path, n.slug, n.title, n.security_zone, n.tree_path, n.note_type, n.maturity,
                        n.author_type, n.author_id, n.content_sha256, n.sync_seq, n.word_count,
                        n.size_bytes, n.excerpt,
                        (SELECT COUNT(DISTINCT e.source_id) FROM edges e WHERE e.target_id = n.id) AS backlink_count,
                        n.frontmatter_json, n.rendered_html, n.created_at, n.updated_at
                 FROM notes n WHERE n.slug = ?1"
            }
        };
        let mut rec = conn
            .query_row(sql, params![slug], row_to_note_record)
            .optional()?;
        if let Some(ref mut note) = rec {
            if !access.allows_path(&note.rel_path, note.security_zone) {
                return Ok(None);
            }
            note.tree_facets = load_facets_for_note(&conn, &note.id)?;
        }
        Ok(rec)
    }

    pub fn get_note_by_id(
        &self,
        id: &str,
        access: &AccessScope,
    ) -> BrainResult<Option<NoteRecord>> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let sql = match access {
            AccessScope::Public => {
                "SELECT n.id, n.rel_path, n.slug, n.title, n.security_zone, n.tree_path, n.note_type, n.maturity,
                        n.author_type, n.author_id, n.content_sha256, n.sync_seq, n.word_count,
                        n.size_bytes, n.excerpt,
                        (SELECT COUNT(DISTINCT e.source_id) FROM edges e WHERE e.target_id = n.id) AS backlink_count,
                        n.frontmatter_json, n.rendered_html, n.created_at, n.updated_at
                 FROM notes n WHERE n.id = ?1 AND n.security_zone = 'public'"
            }
            AccessScope::Owner | AccessScope::Agent { .. } => {
                "SELECT n.id, n.rel_path, n.slug, n.title, n.security_zone, n.tree_path, n.note_type, n.maturity,
                        n.author_type, n.author_id, n.content_sha256, n.sync_seq, n.word_count,
                        n.size_bytes, n.excerpt,
                        (SELECT COUNT(DISTINCT e.source_id) FROM edges e WHERE e.target_id = n.id) AS backlink_count,
                        n.frontmatter_json, n.rendered_html, n.created_at, n.updated_at
                 FROM notes n WHERE n.id = ?1"
            }
        };
        let mut rec = conn
            .query_row(sql, params![id], row_to_note_record)
            .optional()?;
        if let Some(ref mut note) = rec {
            if !access.allows_path(&note.rel_path, note.security_zone) {
                return Ok(None);
            }
            note.tree_facets = load_facets_for_note(&conn, &note.id)?;
        }
        Ok(rec)
    }

    pub fn get_note_by_path(
        &self,
        rel_path: &str,
        access: &AccessScope,
    ) -> BrainResult<Option<NoteRecord>> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let sql = match access {
            AccessScope::Public => {
                "SELECT n.id, n.rel_path, n.slug, n.title, n.security_zone, n.tree_path, n.note_type, n.maturity,
                        n.author_type, n.author_id, n.content_sha256, n.sync_seq, n.word_count,
                        n.size_bytes, n.excerpt,
                        (SELECT COUNT(DISTINCT e.source_id) FROM edges e WHERE e.target_id = n.id) AS backlink_count,
                        n.frontmatter_json, n.rendered_html, n.created_at, n.updated_at
                 FROM notes n WHERE n.rel_path = ?1 AND n.security_zone = 'public'"
            }
            AccessScope::Owner | AccessScope::Agent { .. } => {
                "SELECT n.id, n.rel_path, n.slug, n.title, n.security_zone, n.tree_path, n.note_type, n.maturity,
                        n.author_type, n.author_id, n.content_sha256, n.sync_seq, n.word_count,
                        n.size_bytes, n.excerpt,
                        (SELECT COUNT(DISTINCT e.source_id) FROM edges e WHERE e.target_id = n.id) AS backlink_count,
                        n.frontmatter_json, n.rendered_html, n.created_at, n.updated_at
                 FROM notes n WHERE n.rel_path = ?1"
            }
        };
        let mut rec = conn
            .query_row(sql, params![rel_path], row_to_note_record)
            .optional()?;
        if let Some(ref mut note) = rec {
            if !access.allows_path(&note.rel_path, note.security_zone) {
                return Ok(None);
            }
            note.tree_facets = load_facets_for_note(&conn, &note.id)?;
        }
        Ok(rec)
    }

    pub fn list_notes(
        &self,
        access: &AccessScope,
        tree_path: Option<&str>,
        limit: usize,
        offset: usize,
    ) -> BrainResult<Vec<NoteSummary>> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let mut notes = Vec::new();

        let (sql, pattern) = match (access, tree_path) {
            (AccessScope::Public, Some(tp)) => (
                "SELECT DISTINCT n.id, n.rel_path, n.slug, n.title, n.security_zone, n.tree_path,
                        n.note_type, n.maturity, n.author_type, n.author_id, n.word_count,
                        n.size_bytes, n.excerpt, COALESCE(bl.cnt, 0) AS backlink_count, n.updated_at
                 FROM notes n
                 LEFT JOIN note_facets f ON f.note_id = n.id
                 LEFT JOIN (SELECT target_id, COUNT(DISTINCT source_id) AS cnt FROM edges GROUP BY target_id) bl ON bl.target_id = n.id
                 WHERE n.security_zone = 'public'
                   AND (n.tree_path = ?1 OR n.tree_path LIKE ?2 OR f.tree_path = ?1 OR f.tree_path LIKE ?2)
                 ORDER BY n.updated_at DESC",
                Some((tp.to_string(), format!("{tp}/%"))),
            ),
            (AccessScope::Public, None) => (
                "SELECT n.id, n.rel_path, n.slug, n.title, n.security_zone, n.tree_path,
                        n.note_type, n.maturity, n.author_type, n.author_id, n.word_count,
                        n.size_bytes, n.excerpt, COALESCE(bl.cnt, 0) AS backlink_count, n.updated_at
                 FROM notes n
                 LEFT JOIN (SELECT target_id, COUNT(DISTINCT source_id) AS cnt FROM edges GROUP BY target_id) bl ON bl.target_id = n.id
                 WHERE n.security_zone = 'public'
                 ORDER BY n.updated_at DESC",
                None,
            ),
            (AccessScope::Owner | AccessScope::Agent { .. }, Some(tp)) => (
                "SELECT DISTINCT n.id, n.rel_path, n.slug, n.title, n.security_zone, n.tree_path,
                        n.note_type, n.maturity, n.author_type, n.author_id, n.word_count,
                        n.size_bytes, n.excerpt, COALESCE(bl.cnt, 0) AS backlink_count, n.updated_at
                 FROM notes n
                 LEFT JOIN note_facets f ON f.note_id = n.id
                 LEFT JOIN (SELECT target_id, COUNT(DISTINCT source_id) AS cnt FROM edges GROUP BY target_id) bl ON bl.target_id = n.id
                 WHERE (n.tree_path = ?1 OR n.tree_path LIKE ?2 OR f.tree_path = ?1 OR f.tree_path LIKE ?2)
                 ORDER BY n.updated_at DESC",
                Some((tp.to_string(), format!("{tp}/%"))),
            ),
            (AccessScope::Owner | AccessScope::Agent { .. }, None) => (
                "SELECT n.id, n.rel_path, n.slug, n.title, n.security_zone, n.tree_path,
                        n.note_type, n.maturity, n.author_type, n.author_id, n.word_count,
                        n.size_bytes, n.excerpt, COALESCE(bl.cnt, 0) AS backlink_count, n.updated_at
                 FROM notes n
                 LEFT JOIN (SELECT target_id, COUNT(DISTINCT source_id) AS cnt FROM edges GROUP BY target_id) bl ON bl.target_id = n.id
                 ORDER BY n.updated_at DESC",
                None,
            ),
        };

        let mut stmt = conn.prepare(sql)?;
        let rows: Vec<NoteSummary> = if let Some((exact, like)) = pattern {
            stmt.query_map(params![exact, like], row_to_note_summary)?
                .collect::<Result<Vec<_>, _>>()?
        } else {
            stmt.query_map([], row_to_note_summary)?
                .collect::<Result<Vec<_>, _>>()?
        };

        for item in rows {
            if access.allows_path(&item.rel_path, item.security_zone) {
                notes.push(item);
            }
        }

        let end = offset.saturating_add(limit).min(notes.len());
        if offset >= notes.len() {
            Ok(Vec::new())
        } else {
            Ok(notes[offset..end].to_vec())
        }
    }

    /// Batch-list note metadata records (with `tree_facets`, `size_bytes`, `excerpt`, `backlink_count`,
    /// omitting `rendered_html` for speed) without N+1 queries. Used by `GET /api/notes` and `GET /api/notes/recent`.
    pub fn list_note_records(
        &self,
        access: &AccessScope,
        tree_path: Option<&str>,
        zone_filter: Option<&str>,
        sort: Option<&str>,
        limit: usize,
        offset: usize,
    ) -> BrainResult<Vec<NoteRecord>> {
        let conn = self.conn.lock().expect("db mutex poisoned");

        let order_clause = match sort.unwrap_or("updated").trim().to_ascii_lowercase().as_str() {
            "name" | "title" | "name_asc" => "ORDER BY lower(n.title) ASC, n.title ASC",
            "name_desc" | "title_desc" => "ORDER BY lower(n.title) DESC, n.title DESC",
            "words" | "words_desc" => "ORDER BY n.word_count DESC, lower(n.title) ASC",
            "backlinks" | "backlinks_desc" => "ORDER BY backlink_count DESC, lower(n.title) ASC",
            _ => "ORDER BY n.updated_at DESC, lower(n.title) ASC",
        };

        let (sql, pattern) = match (access, tree_path) {
            (AccessScope::Public, Some(tp)) => (
                format!(
                    "SELECT DISTINCT n.id, n.rel_path, n.slug, n.title, n.security_zone, n.tree_path,
                            n.note_type, n.maturity, n.author_type, n.author_id, n.content_sha256,
                            n.sync_seq, n.word_count, n.size_bytes, n.excerpt,
                            COALESCE(bl.cnt, 0) AS backlink_count,
                            n.frontmatter_json, NULL AS rendered_html,
                            n.created_at, n.updated_at
                     FROM notes n
                     LEFT JOIN note_facets f ON f.note_id = n.id
                     LEFT JOIN (SELECT target_id, COUNT(DISTINCT source_id) AS cnt FROM edges GROUP BY target_id) bl ON bl.target_id = n.id
                     WHERE n.security_zone = 'public'
                       AND (n.tree_path = ?1 OR n.tree_path LIKE ?2 OR f.tree_path = ?1 OR f.tree_path LIKE ?2)
                     {order_clause}"
                ),
                Some((tp.to_string(), format!("{tp}/%"))),
            ),
            (AccessScope::Public, None) => (
                format!(
                    "SELECT n.id, n.rel_path, n.slug, n.title, n.security_zone, n.tree_path,
                            n.note_type, n.maturity, n.author_type, n.author_id, n.content_sha256,
                            n.sync_seq, n.word_count, n.size_bytes, n.excerpt,
                            COALESCE(bl.cnt, 0) AS backlink_count,
                            n.frontmatter_json, NULL AS rendered_html,
                            n.created_at, n.updated_at
                     FROM notes n
                     LEFT JOIN (SELECT target_id, COUNT(DISTINCT source_id) AS cnt FROM edges GROUP BY target_id) bl ON bl.target_id = n.id
                     WHERE n.security_zone = 'public'
                     {order_clause}"
                ),
                None,
            ),
            (AccessScope::Owner | AccessScope::Agent { .. }, Some(tp)) => (
                format!(
                    "SELECT DISTINCT n.id, n.rel_path, n.slug, n.title, n.security_zone, n.tree_path,
                            n.note_type, n.maturity, n.author_type, n.author_id, n.content_sha256,
                            n.sync_seq, n.word_count, n.size_bytes, n.excerpt,
                            COALESCE(bl.cnt, 0) AS backlink_count,
                            n.frontmatter_json, NULL AS rendered_html,
                            n.created_at, n.updated_at
                     FROM notes n
                     LEFT JOIN note_facets f ON f.note_id = n.id
                     LEFT JOIN (SELECT target_id, COUNT(DISTINCT source_id) AS cnt FROM edges GROUP BY target_id) bl ON bl.target_id = n.id
                     WHERE (n.tree_path = ?1 OR n.tree_path LIKE ?2 OR f.tree_path = ?1 OR f.tree_path LIKE ?2)
                     {order_clause}"
                ),
                Some((tp.to_string(), format!("{tp}/%"))),
            ),
            (AccessScope::Owner | AccessScope::Agent { .. }, None) => (
                format!(
                    "SELECT n.id, n.rel_path, n.slug, n.title, n.security_zone, n.tree_path,
                            n.note_type, n.maturity, n.author_type, n.author_id, n.content_sha256,
                            n.sync_seq, n.word_count, n.size_bytes, n.excerpt,
                            COALESCE(bl.cnt, 0) AS backlink_count,
                            n.frontmatter_json, NULL AS rendered_html,
                            n.created_at, n.updated_at
                     FROM notes n
                     LEFT JOIN (SELECT target_id, COUNT(DISTINCT source_id) AS cnt FROM edges GROUP BY target_id) bl ON bl.target_id = n.id
                     {order_clause}"
                ),
                None,
            ),
        };

        let mut stmt = conn.prepare(&sql)?;
        let rows: Vec<NoteRecord> = if let Some((exact, like)) = pattern {
            stmt.query_map(params![exact, like], row_to_note_record)?
                .collect::<Result<Vec<_>, _>>()?
        } else {
            stmt.query_map([], row_to_note_record)?
                .collect::<Result<Vec<_>, _>>()?
        };

        let mut filtered: Vec<NoteRecord> = rows
            .into_iter()
            .filter(|rec| access.allows_path(&rec.rel_path, rec.security_zone))
            .filter(|rec| {
                zone_filter
                    .map(|zf| rec.security_zone.as_str() == zf)
                    .unwrap_or(true)
            })
            .collect();

        if offset >= filtered.len() {
            return Ok(Vec::new());
        }
        let end = offset.saturating_add(limit).min(filtered.len());
        let mut page = filtered.drain(offset..end).collect::<Vec<_>>();

        // Batch-load secondary tree_facets in one query
        let mut fstmt = conn.prepare(
            "SELECT note_id, tree_path FROM note_facets WHERE is_primary = 0 ORDER BY tree_path ASC",
        )?;
        let mut facets_map: HashMap<String, Vec<String>> = HashMap::new();
        for row in fstmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
            .flatten()
        {
            facets_map.entry(row.0).or_default().push(row.1);
        }
        for rec in &mut page {
            if let Some(facets) = facets_map.remove(&rec.id) {
                rec.tree_facets = facets;
            }
        }

        Ok(page)
    }

    pub fn get_backlinks(&self, note_id: &str, access: &AccessScope) -> BrainResult<Vec<NoteSummary>> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let sql = match access {
            AccessScope::Public => {
                "SELECT DISTINCT n.id, n.rel_path, n.slug, n.title, n.security_zone, n.tree_path,
                        n.note_type, n.maturity, n.author_type, n.author_id, n.word_count,
                        n.size_bytes, n.excerpt, COALESCE(bl.cnt, 0) AS backlink_count, n.updated_at
                 FROM edges e
                 JOIN notes n ON n.id = e.source_id
                 LEFT JOIN (SELECT target_id, COUNT(DISTINCT source_id) AS cnt FROM edges GROUP BY target_id) bl ON bl.target_id = n.id
                 WHERE e.target_id = ?1 AND n.security_zone = 'public'
                 ORDER BY n.title ASC"
            }
            _ => {
                "SELECT DISTINCT n.id, n.rel_path, n.slug, n.title, n.security_zone, n.tree_path,
                        n.note_type, n.maturity, n.author_type, n.author_id, n.word_count,
                        n.size_bytes, n.excerpt, COALESCE(bl.cnt, 0) AS backlink_count, n.updated_at
                 FROM edges e
                 JOIN notes n ON n.id = e.source_id
                 LEFT JOIN (SELECT target_id, COUNT(DISTINCT source_id) AS cnt FROM edges GROUP BY target_id) bl ON bl.target_id = n.id
                 WHERE e.target_id = ?1
                 ORDER BY n.title ASC"
            }
        };
        let mut stmt = conn.prepare(sql)?;
        let rows = stmt
            .query_map(params![note_id], row_to_note_summary)?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows
            .into_iter()
            .filter(|n| access.allows_path(&n.rel_path, n.security_zone))
            .collect())
    }

    pub fn get_outgoing_links(
        &self,
        note_id: &str,
        access: &AccessScope,
    ) -> BrainResult<Vec<NoteSummary>> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let sql = match access {
            AccessScope::Public => {
                "SELECT DISTINCT n.id, n.rel_path, n.slug, n.title, n.security_zone, n.tree_path,
                        n.note_type, n.maturity, n.author_type, n.author_id, n.word_count,
                        n.size_bytes, n.excerpt, COALESCE(bl.cnt, 0) AS backlink_count, n.updated_at
                 FROM edges e
                 JOIN notes n ON n.id = e.target_id
                 LEFT JOIN (SELECT target_id, COUNT(DISTINCT source_id) AS cnt FROM edges GROUP BY target_id) bl ON bl.target_id = n.id
                 WHERE e.source_id = ?1 AND n.security_zone = 'public'
                 ORDER BY n.title ASC"
            }
            _ => {
                "SELECT DISTINCT n.id, n.rel_path, n.slug, n.title, n.security_zone, n.tree_path,
                        n.note_type, n.maturity, n.author_type, n.author_id, n.word_count,
                        n.size_bytes, n.excerpt, COALESCE(bl.cnt, 0) AS backlink_count, n.updated_at
                 FROM edges e
                 JOIN notes n ON n.id = e.target_id
                 LEFT JOIN (SELECT target_id, COUNT(DISTINCT source_id) AS cnt FROM edges GROUP BY target_id) bl ON bl.target_id = n.id
                 WHERE e.source_id = ?1
                 ORDER BY n.title ASC"
            }
        };
        let mut stmt = conn.prepare(sql)?;
        let rows = stmt
            .query_map(params![note_id], row_to_note_summary)?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows
            .into_iter()
            .filter(|n| access.allows_path(&n.rel_path, n.security_zone))
            .collect())
    }

    /// Hybrid Search fusing SQLite FTS5 BM25 + float vector cosine similarity via Reciprocal Rank Fusion (RRF).
    /// Strictly filters `WHERE n.security_zone = 'public'` in SQL for Public scope.
    pub fn hybrid_search(
        &self,
        query: &SearchQuery,
        access: &AccessScope,
    ) -> BrainResult<Vec<SearchHit>> {
        let trimmed = query.query.trim();
        let limit = query.limit.clamp(1, 100);
        if trimmed.is_empty() {
            return Ok(Vec::new());
        }

        let conn = self.conn.lock().expect("db mutex poisoned");
        let zone_clause = match access {
            AccessScope::Public => "AND n.security_zone = 'public'",
            _ => "",
        };

        // 1. Lexical FTS5 BM25 pass
        let mut lexical_order: Vec<(String, String)> = Vec::new();
        if matches!(query.mode, SearchMode::Hybrid | SearchMode::Lexical) {
            let fts_expr = build_safe_fts_query(trimmed);
            if !fts_expr.is_empty() {
                let sql = format!(
                    r#"
                    SELECT n.id, n.rel_path, n.security_zone, n.tree_path,
                           snippet(notes_fts, 4, '<mark>', '</mark>', '...', 24) AS snip,
                           bm25(notes_fts, 10.0, 5.0, 3.0, 1.0) AS rank_score
                    FROM notes_fts
                    JOIN notes n ON n.id = notes_fts.note_id
                    WHERE notes_fts MATCH ?1 {zone_clause}
                    ORDER BY rank_score ASC
                    LIMIT 100
                    "#
                );
                if let Ok(mut stmt) = conn.prepare(&sql)
                    && let Ok(rows) = stmt.query_map(params![&fts_expr], |r| {
                        let id: String = r.get(0)?;
                        let rel_path: String = r.get(1)?;
                        let z_str: String = r.get(2)?;
                        let tp: Option<String> = r.get(3)?;
                        let snip: String = r.get::<_, Option<String>>(4)?.unwrap_or_default();
                        Ok((id, rel_path, z_str, tp, snip))
                    }) {
                        for row in rows.flatten() {
                            let zone = row.2.parse().unwrap_or(SecurityZone::Private);
                            if !access.allows_path(&row.1, zone) {
                                continue;
                            }
                            if let Some(ref filter_tp) = query.tree_path
                                && !matches_tree_prefix(row.3.as_deref(), filter_tp) {
                                    continue;
                                }
                            lexical_order.push((row.0, row.4));
                        }
                    }
            }
        }

        // 2. Semantic float vector cosine similarity pass over note_chunks
        let mut semantic_best: HashMap<String, (f64, String)> = HashMap::new();
        if matches!(query.mode, SearchMode::Hybrid | SearchMode::Semantic) {
            let q_vec = match &query.query_embedding {
                Some(v) if !v.is_empty() => v.clone(),
                _ => compute_local_embedding(trimmed),
            };
            let sql = format!(
                r#"
                SELECT c.note_id, n.rel_path, n.security_zone, n.tree_path, c.chunk_text, c.embedding
                FROM note_chunks c
                JOIN notes n ON n.id = c.note_id
                WHERE c.embedding IS NOT NULL {zone_clause}
                "#
            );
            let mut stmt = conn.prepare(&sql)?;
            let rows = stmt.query_map([], |r| {
                let note_id: String = r.get(0)?;
                let rel_path: String = r.get(1)?;
                let z_str: String = r.get(2)?;
                let tp: Option<String> = r.get(3)?;
                let chunk_text: String = r.get(4)?;
                let blob: Vec<u8> = r.get(5)?;
                Ok((note_id, rel_path, z_str, tp, chunk_text, blob))
            })?;
            for row in rows.flatten() {
                let zone = row.2.parse().unwrap_or(SecurityZone::Private);
                if !access.allows_path(&row.1, zone) {
                    continue;
                }
                if let Some(ref filter_tp) = query.tree_path
                    && !matches_tree_prefix(row.3.as_deref(), filter_tp) {
                        continue;
                    }
                let emb = decode_f32_vec(&row.5);
                let sim = cosine_similarity(&q_vec, &emb);
                if sim >= 0.25 {
                    let snippet = truncate_snippet(&row.4, 180);
                    semantic_best
                        .entry(row.0)
                        .and_modify(|e| {
                            if sim > e.0 {
                                *e = (sim, snippet.clone());
                            }
                        })
                        .or_insert((sim, snippet));
                }
            }
        }

        let mut semantic_order: Vec<(String, f64, String)> = semantic_best
            .into_iter()
            .map(|(id, (sim, snip))| (id, sim, snip))
            .collect();
        semantic_order.sort_by(|a, b| b.1.total_cmp(&a.1));

        // 3. Reciprocal Rank Fusion (k = 60.0)
        const RRF_K: f64 = 60.0;
        let mut rrf_scores: HashMap<String, (f64, Option<usize>, Option<usize>, String)> =
            HashMap::new();

        for (idx, (id, snip)) in lexical_order.iter().enumerate() {
            let rank = idx + 1;
            let contrib = 1.0 / (RRF_K + rank as f64);
            rrf_scores
                .entry(id.clone())
                .and_modify(|e| {
                    e.0 += contrib;
                    e.1 = Some(rank);
                    if e.3.is_empty() {
                        e.3 = snip.clone();
                    }
                })
                .or_insert((contrib, Some(rank), None, snip.clone()));
        }

        for (idx, (id, _sim, snip)) in semantic_order.iter().take(100).enumerate() {
            let rank = idx + 1;
            let contrib = 1.0 / (RRF_K + rank as f64);
            rrf_scores
                .entry(id.clone())
                .and_modify(|e| {
                    e.0 += contrib;
                    e.2 = Some(rank);
                    if e.3.is_empty() {
                        e.3 = snip.clone();
                    }
                })
                .or_insert((contrib, None, Some(rank), snip.clone()));
        }

        type RrfRanked = (String, f64, Option<usize>, Option<usize>, String);
        let mut ranked: Vec<RrfRanked> = rrf_scores
            .into_iter()
            .map(|(id, (score, l, s, snip))| (id, score, l, s, snip))
            .collect();
        ranked.sort_by(|a, b| b.1.total_cmp(&a.1));
        ranked.truncate(limit);

        let mut hits = Vec::with_capacity(ranked.len());
        for (note_id, score, lexical_rank, semantic_rank, snippet) in ranked {
            let sql = match access {
                AccessScope::Public => {
                    "SELECT id, rel_path, slug, title, security_zone, tree_path, note_type, maturity
                     FROM notes WHERE id = ?1 AND security_zone = 'public'"
                }
                _ => {
                    "SELECT id, rel_path, slug, title, security_zone, tree_path, note_type, maturity
                     FROM notes WHERE id = ?1"
                }
            };
            if let Some(row) = conn
                .query_row(sql, params![&note_id], |r| {
                    let z_str: String = r.get(4)?;
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        z_str.parse().unwrap_or(SecurityZone::Private),
                        r.get::<_, Option<String>>(5)?,
                        r.get::<_, Option<String>>(6)?,
                        r.get::<_, Option<f64>>(7)?,
                    ))
                })
                .optional()?
            {
                hits.push(SearchHit {
                    note_id: row.0,
                    rel_path: row.1,
                    slug: row.2,
                    title: row.3,
                    security_zone: row.4,
                    tree_path: row.5,
                    note_type: row.6,
                    maturity: row.7,
                    snippet,
                    score,
                    lexical_rank,
                    semantic_rank,
                });
            }
        }

        Ok(hits)
    }

    /// Global zone-filtered knowledge graph (zero private nodes or edges in Public scope).
    /// Note id to the day it last changed (`YYYY-MM-DD`).
    pub fn note_updated_days(&self) -> BrainResult<HashMap<String, String>> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let mut stmt = conn.prepare("SELECT id, substr(updated_at, 1, 10) FROM notes")?;
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
            .collect::<Result<HashMap<_, _>, _>>()?;
        Ok(rows)
    }

    pub fn get_graph(
        &self,
        access: &AccessScope,
        domain: Option<&str>,
    ) -> BrainResult<GraphPayload> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let sql = match access {
            AccessScope::Public => {
                "SELECT id, slug, title, rel_path, tree_path, note_type, maturity, author_type, security_zone
                 FROM notes WHERE security_zone = 'public'"
            }
            _ => {
                "SELECT id, slug, title, rel_path, tree_path, note_type, maturity, author_type, security_zone
                 FROM notes"
            }
        };
        let mut stmt = conn.prepare(sql)?;
        let raw_nodes = stmt
            .query_map([], |r| {
                let z_str: String = r.get(8)?;
                Ok(GraphNode {
                    id: r.get(0)?,
                    slug: r.get(1)?,
                    title: r.get(2)?,
                    rel_path: r.get(3)?,
                    tree_path: r.get(4)?,
                    note_type: r.get(5)?,
                    maturity: r.get(6)?,
                    author_type: r.get(7)?,
                    security_zone: z_str.parse().unwrap_or(SecurityZone::Private),
                    degree: 0,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;

        let mut nodes_map: HashMap<String, GraphNode> = HashMap::new();
        for node in raw_nodes {
            if !access.allows_path(&node.rel_path, node.security_zone) {
                continue;
            }
            if let Some(d) = domain
                && !matches_tree_prefix(node.tree_path.as_deref(), d) {
                    continue;
                }
            nodes_map.insert(node.id.clone(), node);
        }

        let mut estmt = conn.prepare("SELECT source_id, target_id, edge_type, weight FROM edges")?;
        let raw_edges = estmt
            .query_map([], |r| {
                Ok(GraphEdge {
                    source: r.get(0)?,
                    target: r.get(1)?,
                    edge_type: r.get(2)?,
                    weight: r.get(3)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;

        let mut edges = Vec::new();
        for edge in raw_edges {
            if nodes_map.contains_key(&edge.source) && nodes_map.contains_key(&edge.target) {
                if let Some(s) = nodes_map.get_mut(&edge.source) {
                    s.degree += 1;
                }
                if let Some(t) = nodes_map.get_mut(&edge.target) {
                    t.degree += 1;
                }
                edges.push(edge);
            }
        }

        let mut nodes: Vec<GraphNode> = nodes_map.into_values().collect();
        nodes.sort_by(|a, b| a.title.cmp(&b.title));
        Ok(GraphPayload { nodes, edges })
    }

    /// Return the 1-2 hop neighborhood subgraph around `note_id`, strictly filtered by `access`.
    pub fn traverse_graph(
        &self,
        note_id: &str,
        hops: u8,
        edge_types: Option<&[String]>,
        access: &AccessScope,
    ) -> BrainResult<GraphPayload> {
        let max_hops = hops.clamp(1, 2);
        let full = self.get_graph(access, None)?;

        let node_lookup: HashMap<String, GraphNode> = full
            .nodes
            .into_iter()
            .map(|n| (n.id.clone(), n))
            .collect();
        if !node_lookup.contains_key(note_id) {
            return Ok(GraphPayload {
                nodes: Vec::new(),
                edges: Vec::new(),
            });
        }

        let filtered_edges: Vec<GraphEdge> = full
            .edges
            .into_iter()
            .filter(|e| match edge_types {
                Some(types) if !types.is_empty() => types.iter().any(|t| t == &e.edge_type),
                _ => true,
            })
            .collect();

        let mut adj: HashMap<String, Vec<String>> = HashMap::new();
        for e in &filtered_edges {
            adj.entry(e.source.clone())
                .or_default()
                .push(e.target.clone());
            adj.entry(e.target.clone())
                .or_default()
                .push(e.source.clone());
        }

        let mut visited: HashSet<String> = HashSet::new();
        let mut queue: VecDeque<(String, u8)> = VecDeque::new();
        visited.insert(note_id.to_string());
        queue.push_back((note_id.to_string(), 0));

        while let Some((curr, dist)) = queue.pop_front() {
            if dist >= max_hops {
                continue;
            }
            if let Some(neighbors) = adj.get(&curr) {
                for nb in neighbors {
                    if visited.insert(nb.clone()) {
                        queue.push_back((nb.clone(), dist + 1));
                    }
                }
            }
        }

        let edges: Vec<GraphEdge> = filtered_edges
            .into_iter()
            .filter(|e| visited.contains(&e.source) && visited.contains(&e.target))
            .collect();
        let mut nodes: Vec<GraphNode> = visited
            .into_iter()
            .filter_map(|id| node_lookup.get(&id).cloned())
            .collect();
        nodes.sort_by(|a, b| a.title.cmp(&b.title));

        Ok(GraphPayload { nodes, edges })
    }

    /// Build the zone-filtered Multi-Axis Living Knowledge Tree.
    pub fn get_tree(
        &self,
        taxonomy: &TaxonomyManifest,
        access: &AccessScope,
        root_path: Option<&str>,
        depth: Option<usize>,
    ) -> BrainResult<TreeResponse> {
        build_tree(self, taxonomy, access, root_path, depth)
    }

    /// Internal helper used by `tree::build_tree` to load zone-filtered facet placements
    /// and all accessible notes directly from SQL.
    pub(crate) fn load_facet_placements(
        &self,
        access: &AccessScope,
    ) -> BrainResult<(Vec<FacetNoteRow>, Vec<AccessibleNoteRow>)> {
        let conn = self.conn.lock().expect("db mutex poisoned");

        // All accessible notes (for total count + unclassified placement) with single-query backlink aggregation
        let notes_sql = match access {
            AccessScope::Public => {
                "SELECT n.id, n.slug, n.title, n.rel_path, n.tree_path, n.maturity, n.note_type, n.security_zone,
                        n.excerpt, n.word_count, COALESCE(bl.cnt, 0) AS backlink_count, n.size_bytes, n.updated_at
                 FROM notes n
                 LEFT JOIN (SELECT target_id, COUNT(DISTINCT source_id) AS cnt FROM edges GROUP BY target_id) bl ON bl.target_id = n.id
                 WHERE n.security_zone = 'public'"
            }
            _ => {
                "SELECT n.id, n.slug, n.title, n.rel_path, n.tree_path, n.maturity, n.note_type, n.security_zone,
                        n.excerpt, n.word_count, COALESCE(bl.cnt, 0) AS backlink_count, n.size_bytes, n.updated_at
                 FROM notes n
                 LEFT JOIN (SELECT target_id, COUNT(DISTINCT source_id) AS cnt FROM edges GROUP BY target_id) bl ON bl.target_id = n.id"
            }
        };
        let mut stmt = conn.prepare(notes_sql)?;
        let raw_notes = stmt
            .query_map([], |r| {
                let z_str: String = r.get(7)?;
                Ok(AccessibleNoteRow {
                    note_id: r.get(0)?,
                    slug: r.get(1)?,
                    title: r.get(2)?,
                    rel_path: r.get(3)?,
                    tree_path: r.get(4)?,
                    maturity: r.get(5)?,
                    note_type: r.get(6)?,
                    security_zone: z_str.parse().unwrap_or(SecurityZone::Private),
                    excerpt: r.get(8)?,
                    word_count: r.get::<_, i64>(9)?.max(0) as usize,
                    backlink_count: r.get::<_, i64>(10)?.max(0) as usize,
                    size_bytes: r.get::<_, i64>(11)?.max(0) as usize,
                    updated_at: r.get(12)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;

        let accessible_notes: Vec<AccessibleNoteRow> = raw_notes
            .into_iter()
            .filter(|n| access.allows_path(&n.rel_path, n.security_zone))
            .collect();

        let facets_sql = match access {
            AccessScope::Public => {
                "SELECT n.id, n.slug, n.title, n.rel_path, f.tree_path, f.is_primary,
                        n.maturity, n.note_type, n.security_zone,
                        n.excerpt, n.word_count, COALESCE(bl.cnt, 0) AS backlink_count, n.size_bytes, n.updated_at
                 FROM note_facets f
                 JOIN notes n ON n.id = f.note_id
                 LEFT JOIN (SELECT target_id, COUNT(DISTINCT source_id) AS cnt FROM edges GROUP BY target_id) bl ON bl.target_id = n.id
                 WHERE n.security_zone = 'public'"
            }
            _ => {
                "SELECT n.id, n.slug, n.title, n.rel_path, f.tree_path, f.is_primary,
                        n.maturity, n.note_type, n.security_zone,
                        n.excerpt, n.word_count, COALESCE(bl.cnt, 0) AS backlink_count, n.size_bytes, n.updated_at
                 FROM note_facets f
                 JOIN notes n ON n.id = f.note_id
                 LEFT JOIN (SELECT target_id, COUNT(DISTINCT source_id) AS cnt FROM edges GROUP BY target_id) bl ON bl.target_id = n.id"
            }
        };
        let mut fstmt = conn.prepare(facets_sql)?;
        let raw_facets = fstmt
            .query_map([], |r| {
                let z_str: String = r.get(8)?;
                Ok(FacetNoteRow {
                    note_id: r.get(0)?,
                    slug: r.get(1)?,
                    title: r.get(2)?,
                    rel_path: r.get(3)?,
                    tree_path: r.get(4)?,
                    is_primary: r.get::<_, i64>(5)? != 0,
                    maturity: r.get(6)?,
                    note_type: r.get(7)?,
                    security_zone: z_str.parse().unwrap_or(SecurityZone::Private),
                    excerpt: r.get(9)?,
                    word_count: r.get::<_, i64>(10)?.max(0) as usize,
                    backlink_count: r.get::<_, i64>(11)?.max(0) as usize,
                    size_bytes: r.get::<_, i64>(12)?.max(0) as usize,
                    updated_at: r.get(13)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;

        let filtered = raw_facets
            .into_iter()
            .filter(|row| access.allows_path(&row.rel_path, row.security_zone))
            .collect();

        Ok((filtered, accessible_notes))
    }

    // --- Sync Log ---

    pub fn append_sync_log(
        &self,
        rel_path: &str,
        op: &str,
        old_path: Option<&str>,
        content_sha256: Option<&str>,
        actor: &str,
    ) -> BrainResult<i64> {
        if crate::domain::zone::ZoneGatekeeper::is_trash_path(rel_path) {
            return Err(BrainError::InvalidPath(format!(
                "refusing to log trash path in sync_log: {rel_path}"
            )));
        }
        let now = Utc::now().to_rfc3339();
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.execute(
            "INSERT INTO sync_log (rel_path, op, old_path, content_sha256, actor, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![rel_path, op, old_path, content_sha256, actor, &now],
        )?;
        Ok(conn.last_insert_rowid())
    }

    pub fn get_sync_changes_since(
        &self,
        since_seq: i64,
        limit: usize,
    ) -> BrainResult<Vec<SyncLogEntry>> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let mut stmt = conn.prepare(
            "SELECT seq, rel_path, op, old_path, content_sha256, actor, created_at
             FROM sync_log
             WHERE seq > ?1
             ORDER BY seq ASC
             LIMIT ?2",
        )?;
        let rows = stmt
            .query_map(params![since_seq, limit.clamp(1, 5000) as i64], |r| {
                Ok(SyncLogEntry {
                    seq: r.get(0)?,
                    rel_path: r.get(1)?,
                    op: r.get(2)?,
                    old_path: r.get(3)?,
                    content_sha256: r.get(4)?,
                    actor: r.get(5)?,
                    created_at: r.get(6)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn latest_sync_seq(&self) -> BrainResult<i64> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let seq: Option<i64> = conn
            .query_row("SELECT MAX(seq) FROM sync_log", [], |r| r.get(0))
            .optional()?
            .flatten();
        Ok(seq.unwrap_or(0))
    }

    pub fn last_actor_for_path(&self, rel_path: &str) -> BrainResult<Option<String>> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let actor: Option<String> = conn
            .query_row(
                "SELECT actor FROM sync_log WHERE rel_path = ?1 ORDER BY seq DESC LIMIT 1",
                params![rel_path],
                |r| r.get(0),
            )
            .optional()?;
        Ok(actor)
    }

    // --- Triage Queue ---

    #[allow(clippy::too_many_arguments)]
    pub fn upsert_triage_item(
        &self,
        note_id: &str,
        suggested_path: &str,
        confidence: f64,
        top_candidates_json: &str,
        sensitive_prob: f64,
        public_prob: f64,
        maturity_score: Option<f64>,
    ) -> BrainResult<i64> {
        let now = Utc::now().to_rfc3339();
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.execute(
            r#"
            INSERT INTO triage_queue (
                note_id, suggested_path, confidence, top_candidates_json,
                sensitive_prob, public_prob, maturity_score, status, created_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'PENDING', ?8)
            ON CONFLICT(note_id) DO UPDATE SET
                suggested_path      = excluded.suggested_path,
                confidence          = excluded.confidence,
                top_candidates_json = excluded.top_candidates_json,
                sensitive_prob      = excluded.sensitive_prob,
                public_prob         = excluded.public_prob,
                maturity_score      = excluded.maturity_score,
                status              = 'PENDING',
                resolved_at         = NULL
            "#,
            params![
                note_id,
                suggested_path,
                confidence,
                top_candidates_json,
                sensitive_prob,
                public_prob,
                maturity_score,
                &now
            ],
        )?;
        let id: i64 = conn.query_row(
            "SELECT id FROM triage_queue WHERE note_id = ?1",
            params![note_id],
            |r| r.get(0),
        )?;
        Ok(id)
    }

    pub fn list_triage_items(&self, status_filter: Option<&str>) -> BrainResult<Vec<TriageItem>> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let sql = if status_filter.is_some() {
            "SELECT t.id, t.note_id, n.slug, n.title, n.rel_path, t.suggested_path,
                    t.confidence, t.top_candidates_json, t.sensitive_prob, t.public_prob,
                    t.maturity_score, t.status, t.created_at, t.resolved_at
             FROM triage_queue t
             JOIN notes n ON n.id = t.note_id
             WHERE t.status = ?1
             ORDER BY t.created_at DESC"
        } else {
            "SELECT t.id, t.note_id, n.slug, n.title, n.rel_path, t.suggested_path,
                    t.confidence, t.top_candidates_json, t.sensitive_prob, t.public_prob,
                    t.maturity_score, t.status, t.created_at, t.resolved_at
             FROM triage_queue t
             JOIN notes n ON n.id = t.note_id
             ORDER BY t.created_at DESC"
        };
        let mut stmt = conn.prepare(sql)?;
        let mapper = |r: &rusqlite::Row<'_>| {
            Ok(TriageItem {
                id: r.get(0)?,
                note_id: r.get(1)?,
                note_slug: r.get(2)?,
                note_title: r.get(3)?,
                rel_path: r.get(4)?,
                suggested_path: r.get(5)?,
                confidence: r.get(6)?,
                top_candidates_json: r.get(7)?,
                sensitive_prob: r.get(8)?,
                public_prob: r.get(9)?,
                maturity_score: r.get(10)?,
                status: r.get(11)?,
                created_at: r.get(12)?,
                resolved_at: r.get(13)?,
            })
        };
        let rows = if let Some(st) = status_filter {
            stmt.query_map(params![st], mapper)?
                .collect::<Result<Vec<_>, _>>()?
        } else {
            stmt.query_map([], mapper)?
                .collect::<Result<Vec<_>, _>>()?
        };
        Ok(rows)
    }

    pub fn get_triage_item(&self, id: i64) -> BrainResult<Option<TriageItem>> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let item = conn
            .query_row(
                "SELECT t.id, t.note_id, n.slug, n.title, n.rel_path, t.suggested_path,
                        t.confidence, t.top_candidates_json, t.sensitive_prob, t.public_prob,
                        t.maturity_score, t.status, t.created_at, t.resolved_at
                 FROM triage_queue t
                 JOIN notes n ON n.id = t.note_id
                 WHERE t.id = ?1",
                params![id],
                |r| {
                    Ok(TriageItem {
                        id: r.get(0)?,
                        note_id: r.get(1)?,
                        note_slug: r.get(2)?,
                        note_title: r.get(3)?,
                        rel_path: r.get(4)?,
                        suggested_path: r.get(5)?,
                        confidence: r.get(6)?,
                        top_candidates_json: r.get(7)?,
                        sensitive_prob: r.get(8)?,
                        public_prob: r.get(9)?,
                        maturity_score: r.get(10)?,
                        status: r.get(11)?,
                        created_at: r.get(12)?,
                        resolved_at: r.get(13)?,
                    })
                },
            )
            .optional()?;
        Ok(item)
    }

    pub fn resolve_triage_item(&self, id: i64, status: &str) -> BrainResult<()> {
        let now = Utc::now().to_rfc3339();
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.execute(
            "UPDATE triage_queue SET status = ?1, resolved_at = ?2 WHERE id = ?3",
            params![status, &now, id],
        )?;
        Ok(())
    }

    // --- Staged Proposals ---

    pub fn create_staged_proposal(
        &self,
        agent_id: &str,
        target_note_id: &str,
        base_sha256: &str,
        unified_diff: &str,
        rationale: &str,
    ) -> BrainResult<String> {
        let id = Uuid::now_v7().to_string();
        let now = Utc::now().to_rfc3339();
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.execute(
            "INSERT INTO staged_proposals (id, agent_id, target_note_id, base_sha256, unified_diff, rationale, status, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'OPEN', ?7)",
            params![&id, agent_id, target_note_id, base_sha256, unified_diff, rationale, &now],
        )?;
        Ok(id)
    }

    pub fn list_staged_proposals(
        &self,
        status_filter: Option<&str>,
    ) -> BrainResult<Vec<StagedProposal>> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let sql = if status_filter.is_some() {
            "SELECT p.id, p.agent_id, p.target_note_id, n.slug, n.rel_path, n.title,
                    p.base_sha256, p.unified_diff, p.rationale, p.status, p.created_at, p.resolved_at
             FROM staged_proposals p
             JOIN notes n ON n.id = p.target_note_id
             WHERE p.status = ?1
             ORDER BY p.created_at DESC"
        } else {
            "SELECT p.id, p.agent_id, p.target_note_id, n.slug, n.rel_path, n.title,
                    p.base_sha256, p.unified_diff, p.rationale, p.status, p.created_at, p.resolved_at
             FROM staged_proposals p
             JOIN notes n ON n.id = p.target_note_id
             ORDER BY p.created_at DESC"
        };
        let mut stmt = conn.prepare(sql)?;
        let mapper = |r: &rusqlite::Row<'_>| {
            Ok(StagedProposal {
                id: r.get(0)?,
                agent_id: r.get(1)?,
                target_note_id: r.get(2)?,
                target_slug: r.get(3)?,
                target_rel_path: r.get(4)?,
                target_title: r.get(5)?,
                base_sha256: r.get(6)?,
                unified_diff: r.get(7)?,
                rationale: r.get(8)?,
                status: r.get(9)?,
                created_at: r.get(10)?,
                resolved_at: r.get(11)?,
            })
        };
        let rows = if let Some(st) = status_filter {
            stmt.query_map(params![st], mapper)?
                .collect::<Result<Vec<_>, _>>()?
        } else {
            stmt.query_map([], mapper)?
                .collect::<Result<Vec<_>, _>>()?
        };
        Ok(rows)
    }

    pub fn get_staged_proposal(&self, id: &str) -> BrainResult<Option<StagedProposal>> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let item = conn
            .query_row(
                "SELECT p.id, p.agent_id, p.target_note_id, n.slug, n.rel_path, n.title,
                        p.base_sha256, p.unified_diff, p.rationale, p.status, p.created_at, p.resolved_at
                 FROM staged_proposals p
                 JOIN notes n ON n.id = p.target_note_id
                 WHERE p.id = ?1",
                params![id],
                |r| {
                    Ok(StagedProposal {
                        id: r.get(0)?,
                        agent_id: r.get(1)?,
                        target_note_id: r.get(2)?,
                        target_slug: r.get(3)?,
                        target_rel_path: r.get(4)?,
                        target_title: r.get(5)?,
                        base_sha256: r.get(6)?,
                        unified_diff: r.get(7)?,
                        rationale: r.get(8)?,
                        status: r.get(9)?,
                        created_at: r.get(10)?,
                        resolved_at: r.get(11)?,
                    })
                },
            )
            .optional()?;
        Ok(item)
    }

    pub fn update_proposal_status(&self, id: &str, status: &str) -> BrainResult<()> {
        let now = Utc::now().to_rfc3339();
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.execute(
            "UPDATE staged_proposals SET status = ?1, resolved_at = ?2 WHERE id = ?3",
            params![status, &now, id],
        )?;
        Ok(())
    }

    pub fn mark_stale_proposals_for_note(
        &self,
        note_id: &str,
        current_sha256: &str,
    ) -> BrainResult<usize> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let count = conn.execute(
            "UPDATE staged_proposals SET status = 'STALE'
             WHERE target_note_id = ?1 AND status = 'OPEN' AND base_sha256 != ?2",
            params![note_id, current_sha256],
        )?;
        Ok(count)
    }

    // --- Conflict Forks ---

    pub fn record_conflict_fork(
        &self,
        note_id: Option<&str>,
        original_path: &str,
        fork_path: &str,
        losing_actor: &str,
    ) -> BrainResult<i64> {
        let now = Utc::now().to_rfc3339();
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.execute(
            "INSERT OR IGNORE INTO conflict_forks (note_id, original_path, fork_path, losing_actor, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![note_id, original_path, fork_path, losing_actor, &now],
        )?;
        Ok(conn.last_insert_rowid())
    }

    pub fn list_conflict_forks(&self, unresolved_only: bool) -> BrainResult<Vec<ConflictForkRecord>> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let sql = if unresolved_only {
            "SELECT id, note_id, original_path, fork_path, losing_actor, created_at, resolved_at
             FROM conflict_forks WHERE resolved_at IS NULL ORDER BY created_at DESC"
        } else {
            "SELECT id, note_id, original_path, fork_path, losing_actor, created_at, resolved_at
             FROM conflict_forks ORDER BY created_at DESC"
        };
        let mut stmt = conn.prepare(sql)?;
        let rows = stmt
            .query_map([], |r| {
                Ok(ConflictForkRecord {
                    id: r.get(0)?,
                    note_id: r.get(1)?,
                    original_path: r.get(2)?,
                    fork_path: r.get(3)?,
                    losing_actor: r.get(4)?,
                    created_at: r.get(5)?,
                    resolved_at: r.get(6)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn get_conflict_fork(&self, id: i64) -> BrainResult<Option<ConflictForkRecord>> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let rec = conn
            .query_row(
                "SELECT id, note_id, original_path, fork_path, losing_actor, created_at, resolved_at
                 FROM conflict_forks WHERE id = ?1",
                params![id],
                |r| {
                    Ok(ConflictForkRecord {
                        id: r.get(0)?,
                        note_id: r.get(1)?,
                        original_path: r.get(2)?,
                        fork_path: r.get(3)?,
                        losing_actor: r.get(4)?,
                        created_at: r.get(5)?,
                        resolved_at: r.get(6)?,
                    })
                },
            )
            .optional()?;
        Ok(rec)
    }

    pub fn resolve_conflict_fork(&self, id: i64) -> BrainResult<()> {
        let now = Utc::now().to_rfc3339();
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.execute(
            "UPDATE conflict_forks SET resolved_at = ?1 WHERE id = ?2",
            params![&now, id],
        )?;
        Ok(())
    }

    // --- Agent Audit Log ---

    pub fn record_audit_log(
        &self,
        agent_id: &str,
        action: &str,
        target_path: Option<&str>,
        metadata_json: Option<&str>,
    ) -> BrainResult<i64> {
        let now = Utc::now().to_rfc3339();
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.execute(
            "INSERT INTO agent_audit_log (agent_id, action, target_path, metadata_json, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![agent_id, action, target_path, metadata_json, &now],
        )?;
        Ok(conn.last_insert_rowid())
    }

    pub fn list_recent_activity(
        &self,
        hours: Option<u32>,
        actor: Option<&str>,
        limit: usize,
    ) -> BrainResult<Vec<AuditLogEntry>> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let cutoff = hours.map(|h| (Utc::now() - chrono::Duration::hours(h as i64)).to_rfc3339());
        let mut stmt = conn.prepare(
            "SELECT id, agent_id, action, target_path, metadata_json, created_at
             FROM agent_audit_log
             WHERE (?1 IS NULL OR created_at >= ?1)
               AND (?2 IS NULL OR agent_id = ?2)
             ORDER BY id DESC
             LIMIT ?3",
        )?;
        let rows = stmt
            .query_map(
                params![cutoff, actor, limit.clamp(1, 500) as i64],
                |r| {
                    Ok(AuditLogEntry {
                        id: r.get(0)?,
                        agent_id: r.get(1)?,
                        action: r.get(2)?,
                        target_path: r.get(3)?,
                        metadata_json: r.get(4)?,
                        created_at: r.get(5)?,
                    })
                },
            )?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    // --- Auth: WebAuthn Credentials & Sessions ---

    pub fn save_webauthn_credential(
        &self,
        user_email: &str,
        credential_id: &str,
        passkey_json: &str,
        label: Option<&str>,
    ) -> BrainResult<WebAuthnCredentialRecord> {
        let now = Utc::now().to_rfc3339();
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.execute(
            "INSERT INTO webauthn_credentials (user_email, credential_id, passkey_json, label, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(credential_id) DO UPDATE SET
                user_email = excluded.user_email,
                passkey_json = excluded.passkey_json,
                label = COALESCE(excluded.label, webauthn_credentials.label)",
            params![user_email, credential_id, passkey_json, label, &now],
        )?;
        let rec = conn.query_row(
            "SELECT id, user_email, credential_id, passkey_json, label, created_at, last_used_at
             FROM webauthn_credentials WHERE credential_id = ?1",
            params![credential_id],
            |r| {
                Ok(WebAuthnCredentialRecord {
                    id: r.get(0)?,
                    user_email: r.get(1)?,
                    credential_id: r.get(2)?,
                    passkey_json: r.get(3)?,
                    label: r.get(4)?,
                    created_at: r.get(5)?,
                    last_used_at: r.get(6)?,
                })
            },
        )?;
        Ok(rec)
    }

    pub fn update_webauthn_credential_usage(
        &self,
        credential_id: &str,
        passkey_json: &str,
    ) -> BrainResult<()> {
        let now = Utc::now().to_rfc3339();
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.execute(
            "UPDATE webauthn_credentials
             SET passkey_json = ?1, last_used_at = ?2
             WHERE credential_id = ?3",
            params![passkey_json, &now, credential_id],
        )?;
        Ok(())
    }

    pub fn delete_webauthn_credential(&self, id: i64) -> BrainResult<bool> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let changed = conn.execute("DELETE FROM webauthn_credentials WHERE id = ?1", params![id])?;
        Ok(changed > 0)
    }

    pub fn count_webauthn_credentials(&self) -> BrainResult<usize> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let count: i64 =
            conn.query_row("SELECT COUNT(*) FROM webauthn_credentials", [], |r| r.get(0))?;
        Ok(count.max(0) as usize)
    }

    pub fn list_webauthn_credentials(
        &self,
        user_email: Option<&str>,
    ) -> BrainResult<Vec<WebAuthnCredentialRecord>> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let mut stmt = conn.prepare(
            "SELECT id, user_email, credential_id, passkey_json, label, created_at, last_used_at
             FROM webauthn_credentials
             WHERE (?1 IS NULL OR user_email = ?1)
             ORDER BY created_at DESC",
        )?;
        let rows = stmt
            .query_map(params![user_email], |r| {
                Ok(WebAuthnCredentialRecord {
                    id: r.get(0)?,
                    user_email: r.get(1)?,
                    credential_id: r.get(2)?,
                    passkey_json: r.get(3)?,
                    label: r.get(4)?,
                    created_at: r.get(5)?,
                    last_used_at: r.get(6)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn create_session(
        &self,
        session_id: &str,
        user_email: &str,
        auth_method: &str,
        ttl_hours: i64,
    ) -> BrainResult<SessionRecord> {
        let now = Utc::now();
        let created_at = now.to_rfc3339();
        let expires_at = (now + chrono::Duration::hours(ttl_hours.max(1))).to_rfc3339();
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.execute(
            "INSERT INTO sessions (session_id, user_email, auth_method, created_at, expires_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![session_id, user_email, auth_method, &created_at, &expires_at],
        )?;
        Ok(SessionRecord {
            session_id: session_id.to_string(),
            user_email: user_email.to_string(),
            auth_method: auth_method.to_string(),
            created_at,
            expires_at,
            revoked_at: None,
        })
    }

    pub fn get_valid_session(&self, session_id: &str) -> BrainResult<Option<SessionRecord>> {
        let now = Utc::now().to_rfc3339();
        let conn = self.conn.lock().expect("db mutex poisoned");
        let rec = conn
            .query_row(
                "SELECT session_id, user_email, auth_method, created_at, expires_at, revoked_at
                 FROM sessions
                 WHERE session_id = ?1 AND revoked_at IS NULL AND expires_at > ?2",
                params![session_id, &now],
                |r| {
                    Ok(SessionRecord {
                        session_id: r.get(0)?,
                        user_email: r.get(1)?,
                        auth_method: r.get(2)?,
                        created_at: r.get(3)?,
                        expires_at: r.get(4)?,
                        revoked_at: r.get(5)?,
                    })
                },
            )
            .optional()?;
        Ok(rec)
    }

    pub fn revoke_session(&self, session_id: &str) -> BrainResult<()> {
        let now = Utc::now().to_rfc3339();
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.execute(
            "UPDATE sessions SET revoked_at = ?1 WHERE session_id = ?2",
            params![&now, session_id],
        )?;
        Ok(())
    }

    // --- Per-Device Sync Telemetry & Tailscale Peers (ADR-0014) ---

    pub fn upsert_device_status(
        &self,
        input: &DeviceSyncUpsert,
        is_ws_connected: bool,
    ) -> BrainResult<DeviceSyncStatus> {
        let now = Utc::now().to_rfc3339();
        let conn = self.conn.lock().expect("db mutex poisoned");
        let head_seq: i64 = conn
            .query_row("SELECT COALESCE(MAX(seq), 0) FROM sync_log", [], |r| r.get(0))?;
        let vault_files: i64 = conn.query_row("SELECT COUNT(*) FROM notes", [], |r| r.get(0))?;
        let vault_total = vault_files.max(0) as usize;

        let norm_platform = normalize_platform(&input.platform);
        let eff_total = if input.total_files > 0 {
            input.total_files
        } else {
            vault_total
        };
        let eff_synced = if input.synced_files > 0 {
            input.synced_files.min(eff_total.max(input.synced_files))
        } else if input.last_sync_seq >= head_seq && input.pending_ops == 0 {
            eff_total
        } else {
            0
        };
        let eff_state = normalize_device_state(
            &input.state,
            input.last_sync_seq,
            head_seq,
            input.pending_ops,
            is_ws_connected,
        );
        let progress_pct = compute_sync_progress_pct(
            input.last_sync_seq,
            head_seq,
            eff_synced,
            eff_total,
            input.pending_ops,
            &eff_state,
        );

        let existing_ts: Option<(Option<String>, i64)> = conn
            .query_row(
                "SELECT tailnet_ip, is_tailscale_online FROM sync_devices WHERE device_id = ?1",
                params![&input.device_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let merged_ip = input
            .tailnet_ip
            .clone()
            .or_else(|| existing_ts.as_ref().and_then(|(ip, _)| ip.clone()));
        let merged_ts_online = input
            .is_tailscale_online
            .map(i64::from)
            .unwrap_or_else(|| existing_ts.map(|(_, o)| o).unwrap_or(0));

        let synced_now =
            (input.last_sync_seq >= head_seq && input.pending_ops == 0).then(|| now.clone());
        let error: Option<String> =
            input.last_error.as_ref().map(|e| e.chars().take(200).collect());

        conn.execute(
            r#"
            INSERT INTO sync_devices (
                device_id, device_name, platform, tailnet_ip, last_sync_seq,
                synced_files, total_files, progress_pct, state, pending_ops,
                app_version, is_tailscale_online, last_seen_at, updated_at,
                last_synced_at, last_error
            ) VALUES (
                ?1, ?2, ?3, ?4, ?5,
                ?6, ?7, ?8, ?9, ?10,
                ?11, ?12, ?13, ?13,
                ?14, ?15
            )
            ON CONFLICT(device_id) DO UPDATE SET
                device_name         = excluded.device_name,
                platform            = CASE WHEN excluded.platform != 'unknown' THEN excluded.platform ELSE sync_devices.platform END,
                tailnet_ip          = COALESCE(excluded.tailnet_ip, sync_devices.tailnet_ip),
                last_sync_seq       = excluded.last_sync_seq,
                synced_files        = excluded.synced_files,
                total_files         = excluded.total_files,
                progress_pct        = excluded.progress_pct,
                state               = excluded.state,
                pending_ops         = excluded.pending_ops,
                app_version         = COALESCE(excluded.app_version, sync_devices.app_version),
                is_tailscale_online = excluded.is_tailscale_online,
                last_seen_at        = excluded.last_seen_at,
                updated_at          = excluded.updated_at,
                last_synced_at      = COALESCE(excluded.last_synced_at, sync_devices.last_synced_at),
                last_error          = COALESCE(excluded.last_error, sync_devices.last_error)
            "#,
            params![
                &input.device_id,
                &input.device_name,
                &norm_platform,
                &merged_ip,
                input.last_sync_seq,
                eff_synced as i64,
                eff_total as i64,
                progress_pct as i64,
                &eff_state,
                input.pending_ops as i64,
                &input.app_version,
                merged_ts_online,
                &now,
                synced_now,
                &error
            ],
        )?;
        let (last_synced_at, last_error): (Option<String>, Option<String>) = conn.query_row(
            "SELECT last_synced_at, last_error FROM sync_devices WHERE device_id = ?1",
            params![&input.device_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;

        Ok(DeviceSyncStatus {
            device_id: input.device_id.clone(),
            device_name: input.device_name.clone(),
            platform: norm_platform,
            role: if input.device_id == "vps-hub" {
                "hub".to_string()
            } else {
                "client".to_string()
            },
            tailnet_ip: merged_ip,
            last_sync_seq: input.last_sync_seq,
            head_seq,
            synced_files: eff_synced,
            total_files: eff_total,
            progress_pct,
            state: eff_state,
            pending_ops: input.pending_ops,
            app_version: input.app_version.clone(),
            is_tailscale_online: merged_ts_online != 0,
            is_ws_connected,
            last_seen_at: now.clone(),
            updated_at: now,
            last_synced_at,
            last_error: last_error.filter(|e| !e.is_empty()),
        })
    }

    /// Merge a Tailscale peer or VPS Hub into `sync_devices` without overwriting higher-precision
    /// live plugin sync telemetry (`last_sync_seq`, `synced_files`, `progress_pct`, `state`).
    pub fn upsert_tailscale_peer(
        &self,
        peer: &TailscalePeerUpsert,
        connected_ws_ids: &HashSet<String>,
    ) -> BrainResult<DeviceSyncStatus> {
        let now = Utc::now().to_rfc3339();
        let conn = self.conn.lock().expect("db mutex poisoned");
        let head_seq: i64 = conn
            .query_row("SELECT COALESCE(MAX(seq), 0) FROM sync_log", [], |r| r.get(0))?;
        let vault_files: i64 = conn.query_row("SELECT COUNT(*) FROM notes", [], |r| r.get(0))?;
        let vault_total = vault_files.max(0) as usize;
        let norm_platform = normalize_platform(&peer.platform);

        if peer.is_hub {
            conn.execute(
                r#"
                INSERT INTO sync_devices (
                    device_id, device_name, platform, tailnet_ip, last_sync_seq,
                    synced_files, total_files, progress_pct, state, pending_ops,
                    app_version, is_tailscale_online, last_seen_at, updated_at
                ) VALUES (
                    'vps-hub', ?1, ?2, ?3, ?4,
                    ?5, ?5, 100, 'synced', 0,
                    ?6, 1, ?7, ?7
                )
                ON CONFLICT(device_id) DO UPDATE SET
                    device_name         = excluded.device_name,
                    platform            = excluded.platform,
                    tailnet_ip          = COALESCE(excluded.tailnet_ip, sync_devices.tailnet_ip),
                    last_sync_seq       = excluded.last_sync_seq,
                    synced_files        = excluded.synced_files,
                    total_files         = excluded.total_files,
                    progress_pct        = 100,
                    state               = 'synced',
                    pending_ops         = 0,
                    is_tailscale_online = 1,
                    last_seen_at        = excluded.last_seen_at,
                    updated_at          = excluded.updated_at
                "#,
                params![
                    &peer.device_name,
                    &norm_platform,
                    &peer.tailnet_ip,
                    head_seq,
                    vault_total as i64,
                    env!("CARGO_PKG_VERSION"),
                    &now
                ],
            )?;
            return Ok(DeviceSyncStatus {
                device_id: "vps-hub".to_string(),
                device_name: peer.device_name.clone(),
                platform: norm_platform,
                role: "hub".to_string(),
                tailnet_ip: peer.tailnet_ip.clone(),
                last_sync_seq: head_seq,
                head_seq,
                synced_files: vault_total,
                total_files: vault_total,
                progress_pct: 100,
                state: "synced".to_string(),
                pending_ops: 0,
                app_version: Some(env!("CARGO_PKG_VERSION").to_string()),
                is_tailscale_online: true,
                is_ws_connected: false,
                last_seen_at: now.clone(),
                updated_at: now,
                last_synced_at: None,
                last_error: None,
            });
        }

        // Try to match an existing plugin-tracked device by device_id, tailnet_ip, or case-insensitive device_name
        let matched_id: Option<String> = conn
            .query_row(
                r#"
                SELECT device_id FROM sync_devices
                WHERE device_id = ?1
                   OR (?2 IS NOT NULL AND tailnet_ip = ?2)
                   OR lower(device_name) = lower(?3)
                LIMIT 1
                "#,
                params![&peer.device_id, &peer.tailnet_ip, &peer.device_name],
                |r| r.get(0),
            )
            .optional()?;

        let ts_online_int = i64::from(peer.is_online);
        let eff_last_seen = if peer.is_online {
            now.clone()
        } else {
            peer.last_seen_at
                .as_deref()
                .filter(|s| !s.trim().is_empty() && !s.starts_with("0001-01-01"))
                .unwrap_or(&now)
                .to_string()
        };

        let target_id = if let Some(existing_id) = matched_id {
            let is_ws = connected_ws_ids.contains(&existing_id);
            conn.execute(
                r#"
                UPDATE sync_devices SET
                    tailnet_ip          = COALESCE(?1, tailnet_ip),
                    platform            = CASE WHEN platform = 'unknown' THEN ?2 ELSE platform END,
                    is_tailscale_online = ?3,
                    last_seen_at        = CASE WHEN ?3 = 1 THEN ?4 ELSE last_seen_at END,
                    state               = CASE
                        WHEN ?5 = 1 THEN state
                        WHEN ?3 = 0 THEN 'offline'
                        WHEN state = 'offline' AND last_sync_seq >= ?6 AND pending_ops = 0 THEN 'synced'
                        WHEN state = 'offline' THEN 'behind'
                        ELSE state
                    END,
                    updated_at          = ?4
                WHERE device_id = ?7
                "#,
                params![
                    &peer.tailnet_ip,
                    &norm_platform,
                    ts_online_int,
                    &now,
                    i64::from(is_ws),
                    head_seq,
                    &existing_id
                ],
            )?;
            existing_id
        } else {
            let init_state = if !peer.is_online {
                "offline"
            } else if head_seq == 0 {
                "synced"
            } else {
                "behind"
            };
            let init_pct = if init_state == "synced" { 100 } else { 0 };
            conn.execute(
                r#"
                INSERT INTO sync_devices (
                    device_id, device_name, platform, tailnet_ip, last_sync_seq,
                    synced_files, total_files, progress_pct, state, pending_ops,
                    app_version, is_tailscale_online, last_seen_at, updated_at
                ) VALUES (
                    ?1, ?2, ?3, ?4, 0,
                    0, ?5, ?6, ?7, 0,
                    NULL, ?8, ?9, ?10
                )
                "#,
                params![
                    &peer.device_id,
                    &peer.device_name,
                    &norm_platform,
                    &peer.tailnet_ip,
                    vault_total as i64,
                    init_pct as i64,
                    init_state,
                    ts_online_int,
                    &eff_last_seen,
                    &now
                ],
            )?;
            peer.device_id.clone()
        };

        let is_ws = connected_ws_ids.contains(&target_id);
        let row = conn.query_row(
            "SELECT device_id, device_name, platform, tailnet_ip, last_sync_seq,
                    synced_files, total_files, progress_pct, state, pending_ops,
                    app_version, is_tailscale_online, last_seen_at, updated_at,
                    last_synced_at, last_error
             FROM sync_devices WHERE device_id = ?1",
            params![&target_id],
            |r| row_to_device_status(r, head_seq, vault_total, is_ws),
        )?;
        Ok(row)
    }

    pub fn mark_device_offline(&self, device_id: &str) -> BrainResult<Option<DeviceSyncStatus>> {
        let now = Utc::now().to_rfc3339();
        let conn = self.conn.lock().expect("db mutex poisoned");
        let head_seq: i64 = conn
            .query_row("SELECT COALESCE(MAX(seq), 0) FROM sync_log", [], |r| r.get(0))?;
        let vault_files: i64 = conn.query_row("SELECT COUNT(*) FROM notes", [], |r| r.get(0))?;
        let vault_total = vault_files.max(0) as usize;

        let changed = conn.execute(
            "UPDATE sync_devices
             SET state = CASE WHEN is_tailscale_online = 1 AND last_sync_seq >= ?1 AND pending_ops = 0 THEN 'synced'
                              WHEN is_tailscale_online = 1 THEN 'behind'
                              ELSE 'offline' END,
                 updated_at = ?2
             WHERE device_id = ?3 AND device_id != 'vps-hub'",
            params![head_seq, &now, device_id],
        )?;
        if changed == 0 {
            return Ok(None);
        }
        let rec = conn
            .query_row(
                "SELECT device_id, device_name, platform, tailnet_ip, last_sync_seq,
                        synced_files, total_files, progress_pct, state, pending_ops,
                        app_version, is_tailscale_online, last_seen_at, updated_at,
                        last_synced_at, last_error
                 FROM sync_devices WHERE device_id = ?1",
                params![device_id],
                |r| row_to_device_status(r, head_seq, vault_total, false),
            )
            .optional()?;
        Ok(rec)
    }

    pub fn list_devices_with_progress(
        &self,
        connected_ws_ids: &HashSet<String>,
    ) -> BrainResult<(i64, usize, Vec<DeviceSyncStatus>)> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let head_seq: i64 = conn
            .query_row("SELECT COALESCE(MAX(seq), 0) FROM sync_log", [], |r| r.get(0))?;
        let vault_files: i64 = conn.query_row("SELECT COUNT(*) FROM notes", [], |r| r.get(0))?;
        let vault_total = vault_files.max(0) as usize;

        let mut stmt = conn.prepare(
            "SELECT device_id, device_name, platform, tailnet_ip, last_sync_seq,
                    synced_files, total_files, progress_pct, state, pending_ops,
                    app_version, is_tailscale_online, last_seen_at, updated_at,
                    last_synced_at, last_error
             FROM sync_devices",
        )?;
        let mut devices = stmt
            .query_map([], |r| {
                let dev_id: String = r.get(0)?;
                let is_ws = connected_ws_ids.contains(&dev_id);
                row_to_device_status(r, head_seq, vault_total, is_ws)
            })?
            .collect::<Result<Vec<_>, _>>()?;

        // Sort: Hub first, then WS-connected, then Tailscale-online, then highest progress, then name
        devices.sort_by(|a, b| {
            let a_hub = a.role == "hub";
            let b_hub = b.role == "hub";
            b_hub
                .cmp(&a_hub)
                .then_with(|| b.is_ws_connected.cmp(&a.is_ws_connected))
                .then_with(|| b.is_tailscale_online.cmp(&a.is_tailscale_online))
                .then_with(|| b.progress_pct.cmp(&a.progress_pct))
                .then_with(|| a.device_name.to_lowercase().cmp(&b.device_name.to_lowercase()))
        });

        Ok((head_seq, vault_total, devices))
    }

    // --- Dashboard Summary Stats ---

    /// Note counts by top-level folder ("" is the root), so a caller can see what it is not shown.
    pub fn folder_counts(&self, access: &AccessScope) -> BrainResult<Vec<FolderCount>> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let mut stmt = conn.prepare("SELECT rel_path, security_zone FROM notes")?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
        let mut folders = std::collections::BTreeMap::<String, (usize, usize)>::new();
        for row in rows {
            let (path, zone) = row?;
            let folder = path.split_once('/').map_or("", |(top, _)| top).to_string();
            let count = folders.entry(folder).or_default();
            count.0 += 1;
            if access.allows_path(&path, zone.parse().unwrap_or(SecurityZone::Private)) {
                count.1 += 1;
            }
        }
        Ok(folders
            .into_iter()
            .map(|(folder, (total, visible))| FolderCount { folder, total, visible })
            .collect())
    }

    pub fn get_dashboard_stats(&self) -> BrainResult<DashboardStats> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let total_notes: i64 = conn.query_row("SELECT COUNT(*) FROM notes", [], |r| r.get(0))?;
        let public_notes: i64 = conn.query_row(
            "SELECT COUNT(*) FROM notes WHERE security_zone = 'public'",
            [],
            |r| r.get(0),
        )?;
        let private_notes: i64 = conn.query_row(
            "SELECT COUNT(*) FROM notes WHERE security_zone = 'private'",
            [],
            |r| r.get(0),
        )?;
        let inbox_count: i64 = conn.query_row(
            "SELECT COUNT(*) FROM notes WHERE rel_path LIKE '00-Inbox/%'",
            [],
            |r| r.get(0),
        )?;
        let pending_triage: i64 = conn.query_row(
            "SELECT COUNT(*) FROM triage_queue WHERE status = 'PENDING'",
            [],
            |r| r.get(0),
        )?;
        let open_proposals: i64 = conn.query_row(
            "SELECT COUNT(*) FROM staged_proposals WHERE status = 'OPEN'",
            [],
            |r| r.get(0),
        )?;
        let unresolved_conflicts: i64 = conn.query_row(
            "SELECT COUNT(*) FROM conflict_forks WHERE resolved_at IS NULL",
            [],
            |r| r.get(0),
        )?;
        let trash_count: i64 =
            conn.query_row("SELECT COUNT(*) FROM trashed_items", [], |r| r.get(0))?;
        let latest_sync_seq: i64 = conn
            .query_row("SELECT COALESCE(MAX(seq), 0) FROM sync_log", [], |r| r.get(0))?;

        Ok(DashboardStats {
            total_notes: total_notes as usize,
            public_notes: public_notes as usize,
            private_notes: private_notes as usize,
            inbox_count: inbox_count as usize,
            pending_triage: pending_triage as usize,
            open_proposals: open_proposals as usize,
            unresolved_conflicts: unresolved_conflicts as usize,
            trash_count: trash_count.max(0) as usize,
            latest_sync_seq,
        })
    }

    // --- Soft-Delete Trash Registry (ADR-0016 / ADR-0017) ---

    pub fn insert_trashed_item(&self, item: &TrashedItemRecord) -> BrainResult<()> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        conn.execute(
            r#"
            INSERT INTO trashed_items (
                id, original_rel_path, trash_rel_path, title, reason,
                size_bytes, word_count, content_sha256, deleted_at, expires_at
            ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
            "#,
            params![
                &item.id,
                &item.original_rel_path,
                &item.trash_rel_path,
                &item.title,
                &item.reason,
                item.size_bytes as i64,
                item.word_count as i64,
                &item.content_sha256,
                &item.deleted_at,
                &item.expires_at,
            ],
        )?;
        Ok(())
    }

    pub fn list_trashed_items(&self) -> BrainResult<Vec<TrashedItemRecord>> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let mut stmt = conn.prepare(
            "SELECT id, original_rel_path, trash_rel_path, title, reason,
                    size_bytes, word_count, content_sha256, deleted_at, expires_at
             FROM trashed_items
             ORDER BY deleted_at DESC",
        )?;
        let rows = stmt
            .query_map([], row_to_trashed_item)?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn get_trashed_item(&self, id: &str) -> BrainResult<Option<TrashedItemRecord>> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let rec = conn
            .query_row(
                "SELECT id, original_rel_path, trash_rel_path, title, reason,
                        size_bytes, word_count, content_sha256, deleted_at, expires_at
                 FROM trashed_items
                 WHERE id = ?1",
                params![id],
                row_to_trashed_item,
            )
            .optional()?;
        Ok(rec)
    }

    pub fn delete_trashed_item(&self, id: &str) -> BrainResult<Option<TrashedItemRecord>> {
        let mut conn = self.conn.lock().expect("db mutex poisoned");
        let tx = conn.transaction()?;
        let rec = tx
            .query_row(
                "SELECT id, original_rel_path, trash_rel_path, title, reason,
                        size_bytes, word_count, content_sha256, deleted_at, expires_at
                 FROM trashed_items
                 WHERE id = ?1",
                params![id],
                row_to_trashed_item,
            )
            .optional()?;
        if rec.is_some() {
            tx.execute("DELETE FROM trashed_items WHERE id = ?1", params![id])?;
        }
        tx.commit()?;
        Ok(rec)
    }

    pub fn list_expired_trashed_items(&self) -> BrainResult<Vec<TrashedItemRecord>> {
        let now = Utc::now().to_rfc3339();
        let conn = self.conn.lock().expect("db mutex poisoned");
        let mut stmt = conn.prepare(
            "SELECT id, original_rel_path, trash_rel_path, title, reason,
                    size_bytes, word_count, content_sha256, deleted_at, expires_at
             FROM trashed_items
             WHERE expires_at <= ?1
             ORDER BY expires_at ASC",
        )?;
        let rows = stmt
            .query_map(params![&now], row_to_trashed_item)?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn count_trashed_items(&self) -> BrainResult<usize> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let cnt: i64 = conn.query_row("SELECT COUNT(*) FROM trashed_items", [], |r| r.get(0))?;
        Ok(cnt.max(0) as usize)
    }

    /// Bulk-lookup indexed note metadata (`rel_path -> IndexedNoteMeta`) in chunked SQL queries
    /// (single query for <=500 paths, avoiding N+1 lookups and redundant disk hashing on soft-delete).
    pub fn lookup_indexed_notes_meta(
        &self,
        rel_paths: &[String],
    ) -> BrainResult<HashMap<String, IndexedNoteMeta>> {
        if rel_paths.is_empty() {
            return Ok(HashMap::new());
        }
        let conn = self.conn.lock().expect("db mutex poisoned");
        let mut out = HashMap::with_capacity(rel_paths.len());
        for chunk in rel_paths.chunks(500) {
            let placeholders = std::iter::repeat_n("?", chunk.len())
                .collect::<Vec<_>>()
                .join(", ");
            let sql = format!(
                "SELECT id, rel_path, title, word_count, size_bytes, content_sha256
                 FROM notes
                 WHERE rel_path IN ({placeholders})"
            );
            let mut stmt = conn.prepare(&sql)?;
            let rows = stmt.query_map(params_from_iter(chunk.iter()), |r| {
                Ok(IndexedNoteMeta {
                    id: r.get(0)?,
                    rel_path: r.get(1)?,
                    title: r.get(2)?,
                    word_count: r.get::<_, i64>(3)?.max(0) as usize,
                    size_bytes: r.get::<_, i64>(4)?.max(0) as usize,
                    content_sha256: r.get(5)?,
                })
            })?;
            for row in rows {
                let meta = row?;
                out.insert(meta.rel_path.clone(), meta);
            }
        }
        Ok(out)
    }

    /// Execute an entire batch of soft-deletes in ONE SQLite `BEGIN IMMEDIATE ... COMMIT` transaction:
    /// purges `notes_fts`, `note_facets`, `edges`, `note_chunks`, `triage_queue`, `staged_proposals`,
    /// and `notes`, inserts all `trashed_items` rows, and appends all `sync_log` `'delete'` entries.
    pub fn apply_soft_delete_batch(
        &self,
        entries: &[SoftDeleteBatchDbEntry],
        actor: &str,
    ) -> BrainResult<Vec<i64>> {
        if entries.is_empty() {
            return Ok(Vec::new());
        }
        for entry in entries {
            if crate::domain::zone::ZoneGatekeeper::is_trash_path(
                &entry.trashed_item.original_rel_path,
            ) {
                return Err(BrainError::InvalidPath(format!(
                    "refusing to log trash path in sync_log: {}",
                    entry.trashed_item.original_rel_path
                )));
            }
        }

        let now = Utc::now().to_rfc3339();
        let mut conn = self.conn.lock().expect("db mutex poisoned");
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut sync_seqs = Vec::with_capacity(entries.len());

        {
            let mut stmt_find_note =
                tx.prepare_cached("SELECT id FROM notes WHERE rel_path = ?1")?;
            let mut stmt_del_fts =
                tx.prepare_cached("DELETE FROM notes_fts WHERE note_id = ?1")?;
            let mut stmt_del_facets =
                tx.prepare_cached("DELETE FROM note_facets WHERE note_id = ?1")?;
            let mut stmt_del_edges =
                tx.prepare_cached("DELETE FROM edges WHERE source_id = ?1 OR target_id = ?1")?;
            let mut stmt_del_chunks =
                tx.prepare_cached("DELETE FROM note_chunks WHERE note_id = ?1")?;
            let mut stmt_del_triage =
                tx.prepare_cached("DELETE FROM triage_queue WHERE note_id = ?1")?;
            let mut stmt_del_proposals =
                tx.prepare_cached("DELETE FROM staged_proposals WHERE target_note_id = ?1")?;
            let mut stmt_del_note = tx.prepare_cached("DELETE FROM notes WHERE id = ?1")?;
            let mut stmt_ins_trash = tx.prepare_cached(
                r#"
                INSERT INTO trashed_items (
                    id, original_rel_path, trash_rel_path, title, reason,
                    size_bytes, word_count, content_sha256, deleted_at, expires_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
                "#,
            )?;
            let mut stmt_ins_sync = tx.prepare_cached(
                "INSERT INTO sync_log (rel_path, op, old_path, content_sha256, actor, created_at)
                 VALUES (?1, 'delete', NULL, NULL, ?2, ?3)",
            )?;

            for entry in entries {
                let item = &entry.trashed_item;
                let resolved_note_id = match &entry.note_id {
                    Some(id) => Some(id.clone()),
                    None if item.original_rel_path.ends_with(".md") => stmt_find_note
                        .query_row(params![&item.original_rel_path], |r| r.get::<_, String>(0))
                        .optional()?,
                    None => None,
                };

                if let Some(ref note_id) = resolved_note_id {
                    stmt_del_fts.execute(params![note_id])?;
                    stmt_del_facets.execute(params![note_id])?;
                    stmt_del_edges.execute(params![note_id])?;
                    stmt_del_chunks.execute(params![note_id])?;
                    stmt_del_triage.execute(params![note_id])?;
                    stmt_del_proposals.execute(params![note_id])?;
                    stmt_del_note.execute(params![note_id])?;
                }

                stmt_ins_trash.execute(params![
                    &item.id,
                    &item.original_rel_path,
                    &item.trash_rel_path,
                    &item.title,
                    &item.reason,
                    item.size_bytes as i64,
                    item.word_count as i64,
                    &item.content_sha256,
                    &item.deleted_at,
                    &item.expires_at,
                ])?;

                stmt_ins_sync.execute(params![&item.original_rel_path, actor, &now])?;
                sync_seqs.push(tx.last_insert_rowid());
            }
        }

        tx.commit()?;
        Ok(sync_seqs)
    }

    /// Bulk-lookup trashed items by their IDs in chunked SQL queries.
    pub fn get_trashed_items_by_ids(
        &self,
        ids: &[String],
    ) -> BrainResult<HashMap<String, TrashedItemRecord>> {
        if ids.is_empty() {
            return Ok(HashMap::new());
        }
        let conn = self.conn.lock().expect("db mutex poisoned");
        let mut out = HashMap::with_capacity(ids.len());
        for chunk in ids.chunks(500) {
            let placeholders = std::iter::repeat_n("?", chunk.len())
                .collect::<Vec<_>>()
                .join(", ");
            let sql = format!(
                "SELECT id, original_rel_path, trash_rel_path, title, reason,
                        size_bytes, word_count, content_sha256, deleted_at, expires_at
                 FROM trashed_items
                 WHERE id IN ({placeholders})"
            );
            let mut stmt = conn.prepare(&sql)?;
            let rows = stmt.query_map(params_from_iter(chunk.iter()), row_to_trashed_item)?;
            for row in rows {
                let rec = row?;
                out.insert(rec.id.clone(), rec);
            }
        }
        Ok(out)
    }

    /// Execute a batch of trash restores in ONE SQLite `BEGIN IMMEDIATE ... COMMIT` transaction:
    /// removes rows from `trashed_items`, appends `sync_log` `'upsert'` entries, and re-upserts
    /// all restored Markdown notes (including FTS5, facets, and chunks) atomically.
    pub fn apply_restore_batch(
        &self,
        entries: &[RestoreBatchDbEntry],
        actor: &str,
    ) -> BrainResult<Vec<i64>> {
        if entries.is_empty() {
            return Ok(Vec::new());
        }
        for entry in entries {
            if crate::domain::zone::ZoneGatekeeper::is_trash_path(&entry.restored_rel_path) {
                return Err(BrainError::InvalidPath(format!(
                    "refusing to log trash path in sync_log: {}",
                    entry.restored_rel_path
                )));
            }
        }

        let now = Utc::now().to_rfc3339();
        let mut conn = self.conn.lock().expect("db mutex poisoned");
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut sync_seqs = Vec::with_capacity(entries.len());

        for entry in entries {
            tx.execute(
                "DELETE FROM trashed_items WHERE id = ?1",
                params![&entry.trash_id],
            )?;
            tx.execute(
                "INSERT INTO sync_log (rel_path, op, old_path, content_sha256, actor, created_at)
                 VALUES (?1, 'upsert', NULL, ?2, ?3, ?4)",
                params![
                    &entry.restored_rel_path,
                    &entry.content_sha256,
                    actor,
                    &now
                ],
            )?;
            let seq = tx.last_insert_rowid();
            if let Some(ref upsert) = entry.note_upsert {
                upsert_note_in_tx(&tx, upsert, Some(seq), &now)?;
            }
            sync_seqs.push(seq);
        }

        tx.commit()?;
        Ok(sync_seqs)
    }

    /// Replace outgoing edges for a batch of notes in ONE single SQLite transaction.
    pub fn replace_edges_batch(&self, batch: &[NoteEdgesBatchEntry]) -> BrainResult<()> {
        if batch.is_empty() {
            return Ok(());
        }
        let mut conn = self.conn.lock().expect("db mutex poisoned");
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        {
            let mut stmt_del = tx.prepare_cached("DELETE FROM edges WHERE source_id = ?1")?;
            let mut stmt_ins = tx.prepare_cached(
                "INSERT OR REPLACE INTO edges (source_id, target_id, edge_type, weight) VALUES (?1, ?2, ?3, ?4)",
            )?;
            for (source_id, edges) in batch {
                stmt_del.execute(params![source_id])?;
                for (target_id, edge_type, weight) in edges {
                    if target_id == source_id {
                        continue;
                    }
                    let _ = stmt_ins.execute(params![source_id, target_id, edge_type, weight]);
                }
            }
        }
        tx.commit()?;
        Ok(())
    }

    /// Single-query load of all indexed notes with aggregated backlink and outlink counts
    /// for the Automated Vault Hygiene Scanner (zero N+1 queries!).
    pub fn load_hygiene_note_stats(&self) -> BrainResult<HashMap<String, NoteHygieneRow>> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let mut stmt = conn.prepare(
            "SELECT n.id, n.rel_path, n.title, n.content_sha256, n.word_count, n.size_bytes,
                    COALESCE(bl.cnt, 0) AS backlink_count,
                    COALESCE(ol.cnt, 0) AS outlink_count,
                    n.updated_at
             FROM notes n
             LEFT JOIN (SELECT target_id, COUNT(DISTINCT source_id) AS cnt FROM edges GROUP BY target_id) bl ON bl.target_id = n.id
             LEFT JOIN (SELECT source_id, COUNT(DISTINCT target_id) AS cnt FROM edges GROUP BY source_id) ol ON ol.source_id = n.id",
        )?;
        let rows = stmt
            .query_map([], |r| {
                Ok(NoteHygieneRow {
                    id: r.get(0)?,
                    rel_path: r.get(1)?,
                    title: r.get(2)?,
                    content_sha256: r.get(3)?,
                    word_count: r.get::<_, i64>(4)?.max(0) as usize,
                    size_bytes: r.get::<_, i64>(5)?.max(0) as usize,
                    backlink_count: r.get::<_, i64>(6)?.max(0) as usize,
                    outlink_count: r.get::<_, i64>(7)?.max(0) as usize,
                    updated_at: r.get(8)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        let mut map = HashMap::with_capacity(rows.len());
        for row in rows {
            map.insert(row.rel_path.clone(), row);
        }
        Ok(map)
    }

    /// Fast single-note backlink count lookup by `rel_path`.
    pub fn get_backlink_count_for_path(&self, rel_path: &str) -> BrainResult<usize> {
        let conn = self.conn.lock().expect("db mutex poisoned");
        let cnt: Option<i64> = conn
            .query_row(
                "SELECT (SELECT COUNT(DISTINCT e.source_id) FROM edges e WHERE e.target_id = n.id)
                 FROM notes n WHERE n.rel_path = ?1",
                params![rel_path],
                |r| r.get(0),
            )
            .optional()?;
        Ok(cnt.unwrap_or(0).max(0) as usize)
    }
}

fn upsert_note_in_tx(
    tx: &Transaction<'_>,
    input: &NoteUpsert,
    sync_seq_override: Option<i64>,
    now: &str,
) -> BrainResult<()> {
    if input.security_zone == SecurityZone::VaultOnly {
        return Err(BrainError::VaultOnlyBlocked(input.rel_path.clone()));
    }

    let eff_sync_seq = sync_seq_override.unwrap_or(input.sync_seq);

    // Remove any stale row occupying the same rel_path with a different id FIRST
    // (e.g. reindexing a file without frontmatter `id:`), so it doesn't collide with its own slug!
    if let Some(old_id) = tx
        .query_row(
            "SELECT id FROM notes WHERE rel_path = ?1 AND id != ?2",
            params![&input.rel_path, &input.id],
            |r| r.get::<_, String>(0),
        )
        .optional()?
    {
        tx.execute("DELETE FROM notes_fts WHERE note_id = ?1", params![&old_id])?;
        tx.execute("DELETE FROM notes WHERE id = ?1", params![&old_id])?;
    }

    // Disambiguate slug if another note (at a different rel_path) already owns this slug
    let mut slug = input.slug.clone();
    let existing_slug_owner: Option<String> = tx
        .query_row(
            "SELECT id FROM notes WHERE slug = ?1",
            params![&slug],
            |r| r.get(0),
        )
        .optional()?;
    if let Some(owner_id) = existing_slug_owner
        && owner_id != input.id
    {
        slug = crate::domain::frontmatter::derive_full_path_slug(&input.rel_path);
        let still_taken: Option<String> = tx
            .query_row(
                "SELECT id FROM notes WHERE slug = ?1 AND id != ?2",
                params![&slug, &input.id],
                |r| r.get(0),
            )
            .optional()?;
        if still_taken.is_some() {
            let short_id = &input.id[..input.id.len().min(8)];
            slug = format!("{slug}-{short_id}");
        }
    }

    tx.execute(
        r#"
        INSERT INTO notes (
            id, rel_path, slug, title, security_zone, tree_path, note_type, maturity,
            author_type, author_id, content_sha256, sync_seq, word_count,
            size_bytes, excerpt, frontmatter_json, rendered_html, created_at, updated_at
        ) VALUES (
            ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8,
            ?9, ?10, ?11, ?12, ?13,
            ?14, ?15, ?16, ?17, ?18, ?18
        )
        ON CONFLICT(id) DO UPDATE SET
            rel_path         = excluded.rel_path,
            slug             = excluded.slug,
            title            = excluded.title,
            security_zone    = excluded.security_zone,
            tree_path        = excluded.tree_path,
            note_type        = excluded.note_type,
            maturity         = excluded.maturity,
            author_type      = excluded.author_type,
            author_id        = excluded.author_id,
            content_sha256   = excluded.content_sha256,
            sync_seq         = CASE WHEN excluded.sync_seq > 0 THEN excluded.sync_seq ELSE notes.sync_seq END,
            word_count       = excluded.word_count,
            size_bytes       = excluded.size_bytes,
            excerpt          = excluded.excerpt,
            frontmatter_json = excluded.frontmatter_json,
            rendered_html    = excluded.rendered_html,
            updated_at       = excluded.updated_at
        "#,
        params![
            &input.id,
            &input.rel_path,
            &slug,
            &input.title,
            input.security_zone.as_str(),
            &input.tree_path,
            &input.note_type,
            input.maturity,
            &input.author_type,
            &input.author_id,
            &input.content_sha256,
            eff_sync_seq,
            input.word_count as i64,
            input.size_bytes as i64,
            &input.excerpt,
            &input.frontmatter_json,
            &input.rendered_html,
            now
        ],
    )?;

    // Sync multi-axis tree facets
    tx.execute("DELETE FROM note_facets WHERE note_id = ?1", params![&input.id])?;
    if let Some(ref primary) = input.tree_path
        && !primary.trim().is_empty()
    {
        tx.execute(
            "INSERT OR REPLACE INTO note_facets (note_id, tree_path, is_primary) VALUES (?1, ?2, 1)",
            params![&input.id, primary.trim()],
        )?;
    }
    for facet in &input.tree_facets {
        let trimmed = facet.trim();
        if !trimmed.is_empty() && input.tree_path.as_deref() != Some(trimmed) {
            tx.execute(
                "INSERT OR IGNORE INTO note_facets (note_id, tree_path, is_primary) VALUES (?1, ?2, 0)",
                params![&input.id, trimmed],
            )?;
        }
    }

    // Sync FTS5 row
    tx.execute("DELETE FROM notes_fts WHERE note_id = ?1", params![&input.id])?;
    tx.execute(
        "INSERT INTO notes_fts (note_id, title, tags, headings, body) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![
            &input.id,
            &input.title,
            &input.tags_text,
            &input.headings_text,
            &input.body_text
        ],
    )?;

    // Sync chunks + float vectors (falls back to compact deterministic local embedding when none provided)
    tx.execute("DELETE FROM note_chunks WHERE note_id = ?1", params![&input.id])?;
    for (chunk, maybe_emb) in &input.chunks {
        let vec = match maybe_emb {
            Some(v) if !v.is_empty() => v.clone(),
            _ => compute_local_embedding(&format!("{} {}", chunk.heading_path, chunk.chunk_text)),
        };
        let blob = encode_f32_vec(&vec);
        tx.execute(
            "INSERT INTO note_chunks (note_id, heading_path, chunk_text, chunk_sha256, embedding) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                &input.id,
                &chunk.heading_path,
                &chunk.chunk_text,
                &chunk.chunk_sha256,
                &blob
            ],
        )?;
    }

    Ok(())
}

fn compute_days_remaining(expires_at: &str) -> i64 {
    let Ok(exp) = chrono::DateTime::parse_from_rfc3339(expires_at) else {
        return 0;
    };
    let diff = exp.with_timezone(&Utc) - Utc::now();
    if diff.num_seconds() <= 0 {
        0
    } else {
        // Ceil to remaining whole days (minimum 1 if still > 0s left)
        ((diff.num_seconds() + 86_399) / 86_400).max(0)
    }
}

fn row_to_trashed_item(r: &rusqlite::Row<'_>) -> rusqlite::Result<TrashedItemRecord> {
    let expires_at: String = r.get(9)?;
    let days_remaining = compute_days_remaining(&expires_at);
    Ok(TrashedItemRecord {
        id: r.get(0)?,
        original_rel_path: r.get(1)?,
        trash_rel_path: r.get(2)?,
        title: r.get(3)?,
        reason: r.get(4)?,
        size_bytes: r.get::<_, i64>(5)?.max(0) as usize,
        word_count: r.get::<_, i64>(6)?.max(0) as usize,
        content_sha256: r.get(7)?,
        deleted_at: r.get(8)?,
        expires_at,
        days_remaining,
    })
}

fn row_to_note_record(r: &rusqlite::Row<'_>) -> rusqlite::Result<NoteRecord> {
    let z_str: String = r.get(4)?;
    Ok(NoteRecord {
        id: r.get(0)?,
        rel_path: r.get(1)?,
        slug: r.get(2)?,
        title: r.get(3)?,
        security_zone: z_str.parse().unwrap_or(SecurityZone::Private),
        tree_path: r.get(5)?,
        tree_facets: Vec::new(),
        note_type: r.get(6)?,
        maturity: r.get(7)?,
        author_type: r.get(8)?,
        author_id: r.get(9)?,
        content_sha256: r.get(10)?,
        sync_seq: r.get(11)?,
        word_count: r.get::<_, i64>(12)?.max(0) as usize,
        size_bytes: r.get::<_, i64>(13)?.max(0) as usize,
        excerpt: r.get(14)?,
        backlink_count: r.get::<_, i64>(15)?.max(0) as usize,
        frontmatter_json: r.get(16)?,
        rendered_html: r.get(17)?,
        created_at: r.get(18)?,
        updated_at: r.get(19)?,
    })
}

fn row_to_note_summary(r: &rusqlite::Row<'_>) -> rusqlite::Result<NoteSummary> {
    let z_str: String = r.get(4)?;
    Ok(NoteSummary {
        id: r.get(0)?,
        rel_path: r.get(1)?,
        slug: r.get(2)?,
        title: r.get(3)?,
        security_zone: z_str.parse().unwrap_or(SecurityZone::Private),
        tree_path: r.get(5)?,
        note_type: r.get(6)?,
        maturity: r.get(7)?,
        author_type: r.get(8)?,
        author_id: r.get(9)?,
        word_count: r.get::<_, i64>(10)?.max(0) as usize,
        size_bytes: r.get::<_, i64>(11)?.max(0) as usize,
        excerpt: r.get(12)?,
        backlink_count: r.get::<_, i64>(13)?.max(0) as usize,
        updated_at: r.get(14)?,
    })
}

fn load_facets_for_note(conn: &Connection, note_id: &str) -> BrainResult<Vec<String>> {
    let mut stmt = conn.prepare(
        "SELECT tree_path FROM note_facets WHERE note_id = ?1 AND is_primary = 0 ORDER BY tree_path ASC",
    )?;
    let rows = stmt
        .query_map(params![note_id], |r| r.get::<_, String>(0))?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn normalize_platform(raw: &str) -> String {
    let lower = raw.trim().to_ascii_lowercase();
    match lower.as_str() {
        "macos" | "darwin" | "mac" | "osx" | "mac os" => "macos".to_string(),
        "windows" | "win" | "win32" | "win64" => "windows".to_string(),
        "android" => "android".to_string(),
        "ios" | "iphone" | "ipad" | "ipados" => "ios".to_string(),
        "linux" | "ubuntu" | "debian" | "fedora" | "arch" => "linux".to_string(),
        s if s.contains("mac") || s.contains("darwin") => "macos".to_string(),
        s if s.contains("win") => "windows".to_string(),
        s if s.contains("android") => "android".to_string(),
        s if s.contains("ios") || s.contains("iphone") || s.contains("ipad") => "ios".to_string(),
        s if s.contains("linux") || s.contains("ubuntu") => "linux".to_string(),
        _ => "unknown".to_string(),
    }
}

pub fn normalize_device_state(
    raw_state: &str,
    last_sync_seq: i64,
    head_seq: i64,
    pending_ops: usize,
    is_ws_connected: bool,
) -> String {
    match raw_state.trim().to_ascii_lowercase().as_str() {
        "conflict" => "conflict".to_string(),
        "syncing" => "syncing".to_string(),
        "offline" if !is_ws_connected => "offline".to_string(),
        "synced" if last_sync_seq >= head_seq && pending_ops == 0 => "synced".to_string(),
        "behind" => "behind".to_string(),
        _ => {
            if last_sync_seq >= head_seq && pending_ops == 0 {
                "synced".to_string()
            } else if is_ws_connected {
                "syncing".to_string()
            } else {
                "behind".to_string()
            }
        }
    }
}

pub fn compute_sync_progress_pct(
    last_sync_seq: i64,
    head_seq: i64,
    synced_files: usize,
    total_files: usize,
    pending_ops: usize,
    state: &str,
) -> u8 {
    if state == "synced"
        || (last_sync_seq >= head_seq
            && pending_ops == 0
            && (total_files == 0 || synced_files >= total_files))
    {
        return 100;
    }

    let cap: u8 = if last_sync_seq < head_seq || pending_ops > 0 || state == "syncing" {
        99
    } else {
        100
    };

    if total_files > 0 && synced_files > 0 {
        let pct = ((synced_files.min(total_files) * 100) / total_files) as u8;
        return pct.min(cap);
    }

    if head_seq > 0 && last_sync_seq > 0 {
        let pct = (((last_sync_seq.min(head_seq) * 100) / head_seq) as u8).min(cap);
        return pct;
    }

    0
}

fn row_to_device_status(
    r: &rusqlite::Row<'_>,
    head_seq: i64,
    vault_total: usize,
    is_ws_connected: bool,
) -> rusqlite::Result<DeviceSyncStatus> {
    let device_id: String = r.get(0)?;
    let device_name: String = r.get(1)?;
    let platform: String = r.get(2)?;
    let tailnet_ip: Option<String> = r.get(3)?;
    let stored_seq: i64 = r.get(4)?;
    let stored_synced: usize = r.get::<_, i64>(5)?.max(0) as usize;
    let stored_total: usize = r.get::<_, i64>(6)?.max(0) as usize;
    let stored_state: String = r.get(8)?;
    let pending_ops: usize = r.get::<_, i64>(9)?.max(0) as usize;
    let app_version: Option<String> = r.get(10)?;
    let is_tailscale_online = r.get::<_, i64>(11)? != 0;
    let last_seen_at: String = r.get(12)?;
    let updated_at: String = r.get(13)?;
    let last_synced_at: Option<String> = r.get(14)?;
    let last_error: Option<String> = r.get::<_, Option<String>>(15)?.filter(|e| !e.is_empty());

    let is_hub = device_id == "vps-hub";
    if is_hub {
        return Ok(DeviceSyncStatus {
            device_id,
            device_name,
            platform,
            role: "hub".to_string(),
            tailnet_ip,
            last_sync_seq: head_seq,
            head_seq,
            synced_files: vault_total,
            total_files: vault_total,
            progress_pct: 100,
            state: "synced".to_string(),
            pending_ops: 0,
            app_version,
            is_tailscale_online: true,
            is_ws_connected: false,
            last_seen_at,
            updated_at,
            last_synced_at: None,
            last_error: None,
        });
    }

    let eff_total = if stored_total > 0 {
        stored_total.max(vault_total)
    } else {
        vault_total
    };
    // Being reachable in Tailscale says nothing about Obsidian, so it gets its own words.
    let never = stored_seq == 0 && app_version.is_none() && !is_ws_connected;
    let up_to_date = stored_seq >= head_seq && pending_ops == 0;
    let eff_state = if stored_state == "conflict" {
        "conflict"
    } else if never {
        "never"
    } else if is_ws_connected && stored_state == "syncing" {
        "syncing"
    } else if is_ws_connected {
        if up_to_date { "synced" } else { "behind" }
    } else if is_tailscale_online {
        "idle"
    } else {
        "offline"
    }
    .to_string();

    // The plugin's own file total is not the hub's, so only a running sync uses file counts.
    let progress_pct = match eff_state.as_str() {
        "never" => 0,
        "synced" => 100,
        "syncing" => compute_sync_progress_pct(
            stored_seq, head_seq, stored_synced, eff_total, pending_ops, "syncing",
        ),
        _ => compute_sync_progress_pct(stored_seq, head_seq, 0, 0, pending_ops, &eff_state),
    };
    Ok(DeviceSyncStatus {
        device_id,
        device_name,
        platform,
        role: "client".to_string(),
        tailnet_ip,
        last_sync_seq: stored_seq,
        head_seq,
        synced_files: stored_synced,
        total_files: eff_total,
        progress_pct,
        state: eff_state,
        pending_ops,
        app_version,
        is_tailscale_online,
        is_ws_connected,
        last_seen_at,
        updated_at,
        last_synced_at,
        last_error,
    })
}

fn matches_tree_prefix(note_tp: Option<&str>, filter_tp: &str) -> bool {
    match note_tp {
        Some(tp) => tp == filter_tp || tp.starts_with(&format!("{filter_tp}/")),
        None => false,
    }
}

fn build_safe_fts_query(raw: &str) -> String {
    let tokens: Vec<String> = raw
        .split(|c: char| !c.is_alphanumeric() && c != '_' && c != '-')
        .filter(|t| !t.is_empty())
        .map(|t| format!("\"{}\"*", t.replace('"', "")))
        .collect();
    tokens.join(" OR ")
}

fn truncate_snippet(text: &str, max_chars: usize) -> String {
    let clean: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if clean.chars().count() <= max_chars {
        clean
    } else {
        let mut s: String = clean.chars().take(max_chars).collect();
        s.push_str("...");
        s
    }
}

// --- Compact Float Vector Helpers (0 MB idle ML model footprint) ---

pub const LOCAL_EMBEDDING_DIM: usize = 128;

/// Deterministic lightweight feature-hashing embedding (64-dim L2-normalized) for offline/zero-key vector search.
pub fn compute_local_embedding(text: &str) -> Vec<f32> {
    let mut vec = vec![0.0f32; LOCAL_EMBEDDING_DIM];
    for word in text
        .to_ascii_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.len() >= 2)
    {
        let h = fnv1a_hash(word.as_bytes());
        let idx = (h as usize) % LOCAL_EMBEDDING_DIM;
        let sign = if (h >> 63) == 0 { 1.0 } else { -1.0 };
        vec[idx] += sign;

        // Character 3-grams for fuzzy semantic recall
        let bytes = word.as_bytes();
        if bytes.len() >= 3 {
            for win in bytes.windows(3) {
                let gh = fnv1a_hash(win);
                let gidx = (gh as usize) % LOCAL_EMBEDDING_DIM;
                let gsign = if (gh >> 63) == 0 { 0.35 } else { -0.35 };
                vec[gidx] += gsign;
            }
        }
    }

    let norm: f32 = vec.iter().map(|v| v * v).sum::<f32>().sqrt();
    if norm > 1e-6 {
        for v in &mut vec {
            *v /= norm;
        }
    }
    vec
}

pub fn encode_f32_vec(v: &[f32]) -> Vec<u8> {
    let mut out = Vec::with_capacity(v.len() * 4);
    for f in v {
        out.extend_from_slice(&f.to_le_bytes());
    }
    out
}

pub fn decode_f32_vec(bytes: &[u8]) -> Vec<f32> {
    let mut out = Vec::with_capacity(bytes.len() / 4);
    for chunk in bytes.chunks_exact(4) {
        out.push(f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
    }
    out
}

pub fn cosine_similarity(a: &[f32], b: &[f32]) -> f64 {
    if a.len() != b.len() || a.is_empty() {
        return 0.0;
    }
    let mut dot = 0.0f64;
    let mut na = 0.0f64;
    let mut nb = 0.0f64;
    for (&x, &y) in a.iter().zip(b.iter()) {
        let xf = x as f64;
        let yf = y as f64;
        dot += xf * yf;
        na += xf * xf;
        nb += yf * yf;
    }
    let denom = na.sqrt() * nb.sqrt();
    if denom <= 1e-12 {
        0.0
    } else {
        dot / denom
    }
}

fn fnv1a_hash(bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf29ce484222325;
    for &b in bytes {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}
