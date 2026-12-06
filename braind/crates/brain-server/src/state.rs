use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use chrono::Utc;
use serde::{Deserialize, Serialize};
use tokio::sync::{broadcast, mpsc};

use brain_core::{
    Actor, BrainConfig, BrainDb, BrainResult, DomainEvent, GitHistorian, JevClient, SecurityZone,
    SyncStore, TaxonomyManifest, db::AccessScope, db::NoteRecord,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SseEventEnvelope {
    pub id: String,
    pub event_type: String,
    pub timestamp: String,
    pub public_safe: bool,
    pub payload: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum WsBroadcastFrame {
    Delta {
        seq: i64,
        op: String,
        rel_path: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        old_path: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        content_sha256: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        content: Option<String>,
        actor: String,
        #[serde(skip)]
        origin_device: Option<String>,
    },
    Alert {
        kind: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        message: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        triage_count: Option<usize>,
        #[serde(skip_serializing_if = "Option::is_none")]
        proposal_count: Option<usize>,
        #[serde(skip_serializing_if = "Option::is_none")]
        conflict_count: Option<usize>,
        #[serde(skip_serializing_if = "Option::is_none")]
        fork_path: Option<String>,
    },
}

#[derive(Debug, Clone)]
pub struct PendingPasskeyChallenge {
    pub challenge_b64: String,
    pub kind: PasskeyChallengeKind,
    pub created_at: Instant,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PasskeyChallengeKind {
    Registration,
    Authentication,
}

pub struct AppState {
    pub config: BrainConfig,
    pub db: Arc<BrainDb>,
    pub store: SyncStore,
    pub taxonomy: Arc<RwLock<TaxonomyManifest>>,
    pub jev: JevClient,
    pub git: GitHistorian,
    pub git_tx: mpsc::UnboundedSender<(Actor, String)>,
    pub jev_tx: mpsc::UnboundedSender<String>,
    pub tree_tx: mpsc::UnboundedSender<String>,
    pub events_tx: broadcast::Sender<SseEventEnvelope>,
    pub ws_tx: broadcast::Sender<WsBroadcastFrame>,
    pub passkey_challenges: Mutex<HashMap<String, PendingPasskeyChallenge>>,
    pub oauth_states: Mutex<HashMap<String, (String, Instant)>>,
    pub agent_rate_limits: Mutex<HashMap<String, VecDeque<Instant>>>,
}

impl AppState {
    pub fn new(
        config: BrainConfig,
        db: Arc<BrainDb>,
        git_tx: mpsc::UnboundedSender<(Actor, String)>,
        jev_tx: mpsc::UnboundedSender<String>,
        tree_tx: mpsc::UnboundedSender<String>,
    ) -> BrainResult<Arc<Self>> {
        let store = SyncStore::new(config.vault_dir.clone(), Arc::clone(&db));
        let taxonomy_path = config.effective_taxonomy_path();
        let taxonomy = TaxonomyManifest::load_or_default(&taxonomy_path);
        let jev = JevClient::new(
            config.jev_api_key.clone(),
            config.jev_api_url.clone(),
            config.jev_dry_run,
        );
        let git = GitHistorian::new(config.vault_dir.clone());
        let (events_tx, _) = broadcast::channel(256);
        let (ws_tx, _) = broadcast::channel(512);

        Ok(Arc::new(Self {
            config,
            db,
            store,
            taxonomy: Arc::new(RwLock::new(taxonomy)),
            jev,
            git,
            git_tx,
            jev_tx,
            tree_tx,
            events_tx,
            ws_tx,
            passkey_challenges: Mutex::new(HashMap::new()),
            oauth_states: Mutex::new(HashMap::new()),
            agent_rate_limits: Mutex::new(HashMap::new()),
        }))
    }

    pub fn taxonomy_snapshot(&self) -> TaxonomyManifest {
        self.taxonomy
            .read()
            .expect("taxonomy lock poisoned")
            .clone()
    }

    pub fn reload_taxonomy(&self) {
        let path = self.config.effective_taxonomy_path();
        let fresh = TaxonomyManifest::load_or_default(&path);
        if let Ok(mut guard) = self.taxonomy.write() {
            *guard = fresh;
        }
    }

    /// Enforce per-agent sliding 60-second rate limit (`rate_limit_rpm`).
    pub fn check_agent_rate_limit(&self, agent_id: &str, rpm: u32) -> bool {
        if rpm == 0 {
            return true;
        }
        let now = Instant::now();
        let window = Duration::from_secs(60);
        let mut guard = self
            .agent_rate_limits
            .lock()
            .expect("rate limit lock poisoned");
        let queue = guard.entry(agent_id.to_string()).or_default();
        while let Some(&front) = queue.front() {
            if now.duration_since(front) >= window {
                queue.pop_front();
            } else {
                break;
            }
        }
        if queue.len() >= rpm as usize {
            return false;
        }
        queue.push_back(now);
        true
    }

    /// Resolve a note by UUIDv7 `id`, URL `slug`, OR vault `rel_path` strictly under `access`.
    pub fn resolve_note_flexible(
        &self,
        id_or_slug_or_path: &str,
        access: &AccessScope,
    ) -> BrainResult<Option<NoteRecord>> {
        let trimmed = id_or_slug_or_path.trim().trim_start_matches('/');
        if trimmed.is_empty() {
            return Ok(None);
        }
        if let Some(n) = self.db.get_note_by_id(trimmed, access)? {
            return Ok(Some(n));
        }
        if let Some(n) = self.db.get_note_by_slug(trimmed, access)? {
            return Ok(Some(n));
        }
        if let Some(n) = self.db.get_note_by_path(trimmed, access)? {
            return Ok(Some(n));
        }
        Ok(None)
    }

    pub fn emit_domain_event(&self, event: DomainEvent) {
        let (event_type, public_safe) = match &event {
            DomainEvent::VaultDocumentChanged { security_zone, .. } => {
                ("VaultDocumentChanged", security_zone == "public")
            }
            DomainEvent::ConflictForkCreated { .. } => ("ConflictForkCreated", false),
            DomainEvent::JevClassificationCompleted { .. } => ("JevClassificationCompleted", false),
            DomainEvent::TriageDecisionRecorded { .. } => ("TriageDecisionRecorded", false),
            DomainEvent::KnowledgeTreeMutated { .. } => ("KnowledgeTreeMutated", true),
            DomainEvent::AgentProposalSubmitted { .. } => ("AgentProposalSubmitted", false),
            DomainEvent::AgentProposalApproved { .. } => ("AgentProposalApproved", false),
            DomainEvent::SecurityAlert { .. } => ("SecurityAlert", false),
        };
        let payload = serde_json::to_value(&event).unwrap_or_else(|_| serde_json::json!({}));
        let env = SseEventEnvelope {
            id: uuid::Uuid::now_v7().to_string(),
            event_type: event_type.to_string(),
            timestamp: Utc::now().to_rfc3339(),
            public_safe,
            payload,
        };
        let _ = self.events_tx.send(env);
    }

    #[allow(clippy::too_many_arguments)]
    pub fn broadcast_delta(
        &self,
        seq: i64,
        op: &str,
        rel_path: &str,
        old_path: Option<String>,
        content_sha256: Option<String>,
        content: Option<String>,
        actor: &str,
        origin_device: Option<String>,
    ) {
        let _ = self.ws_tx.send(WsBroadcastFrame::Delta {
            seq,
            op: op.to_string(),
            rel_path: rel_path.to_string(),
            old_path,
            content_sha256,
            content,
            actor: actor.to_string(),
            origin_device,
        });
    }

    pub fn broadcast_alert(&self, kind: &str, message: Option<String>, fork_path: Option<String>) {
        let stats = self.db.get_dashboard_stats().ok();
        let _ = self.ws_tx.send(WsBroadcastFrame::Alert {
            kind: kind.to_string(),
            message,
            triage_count: stats.as_ref().map(|s| s.pending_triage),
            proposal_count: stats.as_ref().map(|s| s.open_proposals),
            conflict_count: stats.as_ref().map(|s| s.unresolved_conflicts),
            fork_path,
        });
    }

    /// Unified side-effect coordinator after a note mutation:
    /// broadcasts WS delta, emits SSE domain event, queues debounced Git commit, Tree rebuild, and Jev if eligible.
    #[allow(clippy::too_many_arguments)]
    pub fn notify_note_upsert(
        &self,
        rel_path: &str,
        content_sha256: &str,
        content: Option<String>,
        sync_seq: i64,
        actor: &Actor,
        note_id: Option<&str>,
        zone: SecurityZone,
        origin_device: Option<String>,
        conflict_fork_path: Option<&str>,
    ) {
        self.broadcast_delta(
            sync_seq,
            "upsert",
            rel_path,
            None,
            Some(content_sha256.to_string()),
            content,
            &actor.as_tag(),
            origin_device.clone(),
        );

        if let Some(fork_path) = conflict_fork_path {
            let fork_content = self.store.read_raw_file(fork_path).ok();
            let fork_sha = fork_content
                .as_deref()
                .map(|c| brain_core::sync_store::sha256_hex(c.as_bytes()));
            self.broadcast_delta(
                sync_seq,
                "upsert",
                fork_path,
                None,
                fork_sha,
                fork_content,
                &actor.as_tag(),
                None,
            );
            self.emit_domain_event(DomainEvent::ConflictForkCreated {
                original_path: rel_path.to_string(),
                fork_path: fork_path.to_string(),
                losing_actor: actor.as_tag(),
            });
            self.broadcast_alert(
                "conflict",
                Some(format!("Conflict fork created: {fork_path}")),
                Some(fork_path.to_string()),
            );
        }

        self.emit_domain_event(DomainEvent::VaultDocumentChanged {
            rel_path: rel_path.to_string(),
            note_id: note_id.map(str::to_string),
            sync_seq,
            actor: actor.as_tag(),
            security_zone: zone.as_str().to_string(),
        });

        let _ = self
            .git_tx
            .send((actor.clone(), format!("update {rel_path}")));

        if rel_path.ends_with(".md") && !rel_path.starts_with("_system/_conflicts/") {
            let _ = self.tree_tx.send(format!("upsert:{rel_path}"));
            if rel_path.starts_with("00-Inbox/")
                && zone != SecurityZone::VaultOnly
                && let Some(nid) = note_id
            {
                let _ = self.jev_tx.send(nid.to_string());
            }
        }
    }

    pub fn notify_note_delete(
        &self,
        rel_path: &str,
        sync_seq: i64,
        actor: &Actor,
        origin_device: Option<String>,
    ) {
        self.broadcast_delta(
            sync_seq,
            "delete",
            rel_path,
            None,
            None,
            None,
            &actor.as_tag(),
            origin_device,
        );
        self.emit_domain_event(DomainEvent::KnowledgeTreeMutated {
            reason: format!("delete:{rel_path}"),
        });
        let _ = self
            .git_tx
            .send((actor.clone(), format!("delete {rel_path}")));
        let _ = self.tree_tx.send(format!("delete:{rel_path}"));
    }

    pub fn notify_note_rename(
        &self,
        old_path: &str,
        new_path: &str,
        sync_seq: i64,
        actor: &Actor,
        origin_device: Option<String>,
    ) {
        let content = self.store.read_raw_file(new_path).ok();
        let sha = content
            .as_deref()
            .map(|c| brain_core::sync_store::sha256_hex(c.as_bytes()));
        self.broadcast_delta(
            sync_seq,
            "rename",
            new_path,
            Some(old_path.to_string()),
            sha,
            content,
            &actor.as_tag(),
            origin_device,
        );
        self.emit_domain_event(DomainEvent::KnowledgeTreeMutated {
            reason: format!("rename:{old_path}->{new_path}"),
        });
        let _ = self
            .git_tx
            .send((actor.clone(), format!("rename {old_path} -> {new_path}")));
        let _ = self.tree_tx.send(format!("rename:{new_path}"));
    }
}
