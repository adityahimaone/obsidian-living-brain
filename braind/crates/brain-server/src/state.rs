use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use chrono::Utc;
use serde::{Deserialize, Serialize};
use tokio::sync::{broadcast, mpsc};
use url::Url;
use webauthn_rs::prelude::{PasskeyAuthentication, PasskeyRegistration, Webauthn, WebauthnBuilder};

use brain_core::{
    Actor, BrainConfig, BrainDb, BrainResult, DeviceSyncStatus, DomainEvent, GitHistorian,
    JevClient, SecurityZone, SyncStore, TaxonomyManifest, db::AccessScope, db::NoteRecord,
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
    SyncNow {
        #[serde(skip_serializing_if = "Option::is_none")]
        target_device_id: Option<String>,
        requested_at: String,
    },
}

pub struct PendingPasskeyRegistration {
    pub state: PasskeyRegistration,
    pub label: Option<String>,
    pub created_at: Instant,
}

pub struct PendingPasskeyAuthentication {
    pub state: PasskeyAuthentication,
    pub created_at: Instant,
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
    pub webauthn: Arc<Webauthn>,
    pub passkey_registrations: Mutex<HashMap<String, PendingPasskeyRegistration>>,
    pub passkey_authentications: Mutex<HashMap<String, PendingPasskeyAuthentication>>,
    pub oauth_states: Mutex<HashMap<String, (String, Instant)>>,
    pub agent_rate_limits: Mutex<HashMap<String, VecDeque<Instant>>>,
    pub login_rate_limits: Mutex<HashMap<String, VecDeque<Instant>>>,
    pub connected_ws_devices: Mutex<HashSet<String>>,
    pub pending_sync_devices: Mutex<HashSet<String>>,
}

fn build_webauthn(config: &BrainConfig) -> Webauthn {
    let rp_id = config.effective_webauthn_rp_id();
    let rp_origin_str = config.effective_webauthn_rp_origin();

    if let Ok(rp_origin) = Url::parse(&rp_origin_str)
        && let Ok(mut builder) = WebauthnBuilder::new(&rp_id, &rp_origin)
    {
        builder = builder.rp_name("Living Brain");
        if rp_id == "localhost" {
            builder = builder.allow_any_port(true);
        }
        if let Ok(wa) = builder.build() {
            return wa;
        }
    }

    tracing::debug!(
        rp_id = %rp_id,
        rp_origin = %rp_origin_str,
        "Falling back to localhost WebAuthn RP config (IP or non-domain origin)"
    );
    let fallback_origin = Url::parse("http://localhost:8080").expect("valid fallback URL");
    WebauthnBuilder::new("localhost", &fallback_origin)
        .expect("valid localhost WebAuthn builder")
        .rp_name("Living Brain")
        .allow_any_port(true)
        .build()
        .expect("valid localhost WebAuthn")
}

impl AppState {
    pub fn new(
        config: BrainConfig,
        db: Arc<BrainDb>,
        git_tx: mpsc::UnboundedSender<(Actor, String)>,
        jev_tx: mpsc::UnboundedSender<String>,
        tree_tx: mpsc::UnboundedSender<String>,
    ) -> BrainResult<Arc<Self>> {
        let taxonomy_path = config.effective_taxonomy_path();
        let store = SyncStore::new(config.vault_dir.clone(), Arc::clone(&db))
            .with_taxonomy_path(taxonomy_path.clone());
        let taxonomy = TaxonomyManifest::load_or_default(&taxonomy_path);
        let jev = JevClient::new(
            config.jev_api_key.clone(),
            config.jev_api_url.clone(),
            config.jev_dry_run,
        );
        let git = GitHistorian::new(config.vault_dir.clone());
        let webauthn = Arc::new(build_webauthn(&config));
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
            webauthn,
            passkey_registrations: Mutex::new(HashMap::new()),
            passkey_authentications: Mutex::new(HashMap::new()),
            oauth_states: Mutex::new(HashMap::new()),
            agent_rate_limits: Mutex::new(HashMap::new()),
            login_rate_limits: Mutex::new(HashMap::new()),
            connected_ws_devices: Mutex::new(HashSet::new()),
            pending_sync_devices: Mutex::new(HashSet::new()),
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

    /// Per-IP sliding 60-second login rate limiter (`max_per_min` attempts/min).
    pub fn check_login_rate_limit(&self, client_ip: &str, max_per_min: usize) -> Result<(), u64> {
        let now = Instant::now();
        let window = Duration::from_secs(60);
        let mut guard = self
            .login_rate_limits
            .lock()
            .expect("login rate limit lock poisoned");
        let queue = guard.entry(client_ip.to_string()).or_default();
        while let Some(&front) = queue.front() {
            if now.duration_since(front) >= window {
                queue.pop_front();
            } else {
                break;
            }
        }
        if queue.len() >= max_per_min {
            let retry_after = queue
                .front()
                .map(|oldest| window.saturating_sub(now.duration_since(*oldest)).as_secs().max(1))
                .unwrap_or(60);
            return Err(retry_after);
        }
        queue.push_back(now);
        Ok(())
    }

    pub fn register_ws_device(&self, device_id: &str) {
        if let Ok(mut guard) = self.connected_ws_devices.lock() {
            guard.insert(device_id.to_string());
        }
    }

    pub fn unregister_ws_device(&self, device_id: &str) {
        if let Ok(mut guard) = self.connected_ws_devices.lock() {
            guard.remove(device_id);
        }
    }

    pub fn connected_ws_device_ids(&self) -> HashSet<String> {
        self.connected_ws_devices
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    pub fn queue_offline_device_sync(&self, device_id: &str) {
        if let Ok(mut guard) = self.pending_sync_devices.lock() {
            guard.insert(device_id.to_string());
        }
    }

    pub fn take_pending_device_sync(&self, device_id: &str) -> bool {
        self.pending_sync_devices
            .lock()
            .map(|mut guard| guard.remove(device_id))
            .unwrap_or(false)
    }

    pub fn broadcast_sync_now(&self, target_device_id: Option<String>) -> String {
        let requested_at = Utc::now().to_rfc3339();
        let _ = self.ws_tx.send(WsBroadcastFrame::SyncNow {
            target_device_id,
            requested_at: requested_at.clone(),
        });
        requested_at
    }

    pub fn emit_device_sync_updated(&self, device: &DeviceSyncStatus) {
        let dev_val = serde_json::to_value(device).unwrap_or_else(|_| serde_json::json!({}));
        let env = SseEventEnvelope {
            id: uuid::Uuid::now_v7().to_string(),
            event_type: "device_sync_updated".to_string(),
            timestamp: Utc::now().to_rfc3339(),
            public_safe: false,
            payload: serde_json::json!({ "device": dev_val }),
        };
        let _ = self.events_tx.send(env);
    }

    pub fn emit_note_changed(
        &self,
        rel_path: &str,
        old_rel_path: Option<&str>,
        slug: Option<&str>,
        sync_seq: i64,
        actor: &str,
    ) {
        let env = SseEventEnvelope {
            id: uuid::Uuid::now_v7().to_string(),
            event_type: "note_changed".to_string(),
            timestamp: Utc::now().to_rfc3339(),
            public_safe: false,
            payload: serde_json::json!({
                "rel_path": rel_path,
                "old_rel_path": old_rel_path,
                "slug": slug,
                "sync_seq": sync_seq,
                "actor": actor,
            }),
        };
        let _ = self.events_tx.send(env);
    }

    pub fn emit_note_deleted(
        &self,
        rel_path: &str,
        sync_seq: i64,
        actor: &str,
        trashed_id: Option<&str>,
    ) {
        let env = SseEventEnvelope {
            id: uuid::Uuid::now_v7().to_string(),
            event_type: "note_deleted".to_string(),
            timestamp: Utc::now().to_rfc3339(),
            public_safe: false,
            payload: serde_json::json!({
                "rel_path": rel_path,
                "sync_seq": sync_seq,
                "actor": actor,
                "trashed_id": trashed_id,
            }),
        };
        let _ = self.events_tx.send(env);
    }

    pub fn emit_vault_batch_deleted(
        &self,
        paths: Vec<String>,
        folder_path: Option<String>,
        trashed_count: usize,
        trash_count: usize,
    ) {
        let env = SseEventEnvelope {
            id: uuid::Uuid::now_v7().to_string(),
            event_type: "vault_batch_deleted".to_string(),
            timestamp: Utc::now().to_rfc3339(),
            public_safe: false,
            payload: serde_json::json!({
                "paths": paths,
                "folder_path": folder_path,
                "trashed_count": trashed_count,
                "trash_count": trash_count,
            }),
        };
        let _ = self.events_tx.send(env);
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
        self.emit_note_deleted(rel_path, sync_seq, &actor.as_tag(), None);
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
        self.emit_note_changed(new_path, Some(old_path), None, sync_seq, &actor.as_tag());
        self.emit_domain_event(DomainEvent::KnowledgeTreeMutated {
            reason: format!("rename:{old_path}->{new_path}"),
        });
        let _ = self
            .git_tx
            .send((actor.clone(), format!("rename {old_path} -> {new_path}")));
        let _ = self.tree_tx.send(format!("rename:{new_path}"));
    }
}
