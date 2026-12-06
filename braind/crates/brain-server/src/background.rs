use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use notify::{Config, Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Deserialize;
use tokio::sync::mpsc;

use brain_core::{
    Actor, DomainEvent, TailscalePeerUpsert,
    domain::{frontmatter::slugify, zone::ZoneGatekeeper},
    jev::JevDecision,
    sync_store::sha256_hex,
    tree::project_canvases_to_vault,
};

use crate::state::AppState;

/// Background Jev Categorization worker: consumes queued note IDs (e.g. from `00-Inbox/`),
/// runs batched `Choice`/`Score`/`Noul`, and auto-files or enqueues into Triage Queue.
pub fn spawn_jev_worker(state: Arc<AppState>, mut rx: mpsc::UnboundedReceiver<String>) {
    tokio::spawn(async move {
        while let Some(note_id) = rx.recv().await {
            let taxonomy = state.taxonomy_snapshot();
            match state
                .jev
                .classify_and_route(&state.store, &taxonomy, &note_id)
                .await
            {
                Ok((judgment, decision)) => {
                    let auto_filed = matches!(decision, JevDecision::AutoFiled { .. });
                    state.emit_domain_event(DomainEvent::JevClassificationCompleted {
                        note_id: note_id.clone(),
                        suggested_path: judgment.primary_choice.label.clone(),
                        confidence: judgment.primary_choice.confidence,
                        auto_filed,
                    });

                    match decision {
                        JevDecision::AutoFiled {
                            new_rel_path,
                            tree_path,
                            confidence,
                        } => {
                            let _ = state.tree_tx.send(format!("jev:{new_rel_path}"));
                            let _ = state.git_tx.send((
                                Actor::Jev,
                                format!("file {new_rel_path} -> {tree_path} (conf={confidence:.2})"),
                            ));
                            if let Ok(content) = state.store.read_raw_file(&new_rel_path) {
                                let sha = sha256_hex(content.as_bytes());
                                let seq = state.db.latest_sync_seq().unwrap_or(0);
                                state.broadcast_delta(
                                    seq,
                                    "upsert",
                                    &new_rel_path,
                                    None,
                                    Some(sha),
                                    Some(content),
                                    &Actor::Jev.as_tag(),
                                    None,
                                );
                            }
                        }
                        JevDecision::QueuedForTriage { triage_id, .. } => {
                            state.broadcast_alert(
                                "triage",
                                Some(format!("Triage item #{triage_id} pending review")),
                                None,
                            );
                        }
                        JevDecision::Skipped { .. } => {}
                    }
                }
                Err(err) => {
                    tracing::debug!(note_id = %note_id, error = %err, "Jev background classification skipped");
                }
            }
        }
    });
}

/// Debounced Tree & JSON Canvas 1.0 projector (default 10s debounce).
pub fn spawn_tree_projector(
    state: Arc<AppState>,
    mut rx: mpsc::UnboundedReceiver<String>,
    debounce: Duration,
) {
    tokio::spawn(async move {
        let mut pending_reason: Option<String> = None;
        let sleep = tokio::time::sleep(Duration::from_secs(3600));
        tokio::pin!(sleep);
        let mut timer_armed = false;

        loop {
            tokio::select! {
                maybe_reason = rx.recv() => {
                    match maybe_reason {
                        Some(reason) => {
                            pending_reason = Some(reason);
                            sleep.as_mut().reset(tokio::time::Instant::now() + debounce);
                            timer_armed = true;
                        }
                        None => break,
                    }
                }
                _ = &mut sleep, if timer_armed => {
                    timer_armed = false;
                    if let Some(reason) = pending_reason.take() {
                        let taxonomy = state.taxonomy_snapshot();
                        match project_canvases_to_vault(&state.store, &taxonomy) {
                            Ok(written) => {
                                if !written.is_empty() {
                                    let seq = state.db.latest_sync_seq().unwrap_or(0);
                                    for path in &written {
                                        if let Ok(content) = state.store.read_raw_file(path) {
                                            let sha = sha256_hex(content.as_bytes());
                                            state.broadcast_delta(
                                                seq,
                                                "upsert",
                                                path,
                                                None,
                                                Some(sha),
                                                Some(content),
                                                &Actor::Jev.as_tag(),
                                                None,
                                            );
                                        }
                                    }
                                    let _ = state.git_tx.send((
                                        Actor::Jev,
                                        format!("project {} tree canvases", written.len()),
                                    ));
                                }
                                state.emit_domain_event(DomainEvent::KnowledgeTreeMutated { reason });
                            }
                            Err(err) => {
                                tracing::warn!(error = %err, "Tree/Canvas projection failed");
                            }
                        }
                    }
                }
            }
        }
    });
}

/// Debounced 250ms `notify` filesystem watcher on Canonical Vault FS (echo-loop safe via SHA-256).
pub fn spawn_fs_watcher(state: Arc<AppState>) -> Option<RecommendedWatcher> {
    let vault_dir = state.config.vault_dir.clone();
    if !vault_dir.exists() {
        let _ = std::fs::create_dir_all(&vault_dir);
    }

    let (ev_tx, mut ev_rx) = mpsc::unbounded_channel::<Event>();
    let watcher_res = RecommendedWatcher::new(
        move |res: notify::Result<Event>| {
            if let Ok(ev) = res {
                let _ = ev_tx.send(ev);
            }
        },
        Config::default(),
    );

    let mut watcher = match watcher_res {
        Ok(w) => w,
        Err(err) => {
            tracing::warn!(error = %err, "Failed to initialize FS watcher");
            return None;
        }
    };

    if let Err(err) = watcher.watch(&vault_dir, RecursiveMode::Recursive) {
        tracing::warn!(error = %err, path = %vault_dir.display(), "Failed to watch vault_dir");
        return None;
    }

    tokio::spawn(async move {
        let debounce = Duration::from_millis(250);
        let mut dirty_paths: HashSet<PathBuf> = HashSet::new();
        let sleep = tokio::time::sleep(Duration::from_secs(3600));
        tokio::pin!(sleep);
        let mut timer_armed = false;

        loop {
            tokio::select! {
                maybe_ev = ev_rx.recv() => {
                    match maybe_ev {
                        Some(ev) => {
                            if matches!(
                                ev.kind,
                                EventKind::Create(_) | EventKind::Modify(_) | EventKind::Remove(_)
                            ) {
                                for p in ev.paths {
                                    dirty_paths.insert(p);
                                }
                                if !dirty_paths.is_empty() {
                                    sleep.as_mut().reset(tokio::time::Instant::now() + debounce);
                                    timer_armed = true;
                                }
                            }
                        }
                        None => break,
                    }
                }
                _ = &mut sleep, if timer_armed => {
                    timer_armed = false;
                    let batch: Vec<PathBuf> = dirty_paths.drain().collect();
                    let taxonomy_abs = state.config.effective_taxonomy_path();
                    for abs_path in batch {
                        if abs_path == taxonomy_abs {
                            state.reload_taxonomy();
                            let _ = state.tree_tx.send("taxonomy_reloaded".to_string());
                            continue;
                        }
                        let Ok(rel) = abs_path.strip_prefix(&vault_dir) else {
                            continue;
                        };
                        let rel_str = rel.to_string_lossy().replace('\\', "/");
                        if ZoneGatekeeper::is_ignored_system_path(&rel_str)
                            || ZoneGatekeeper::is_trash_path(&rel_str)
                            || ZoneGatekeeper::is_vault_only_path(&rel_str)
                            || rel_str.starts_with("_system/_conflicts/")
                            || rel_str.contains(".tmp.")
                        {
                            continue;
                        }

                        let actor = Actor::Human("fs-watch".to_string());
                        if !abs_path.exists() {
                            if rel_str.ends_with(".md")
                                && let Ok(Some(seq)) = state.store.delete_note(&rel_str, &actor)
                            {
                                state.notify_note_delete(&rel_str, seq, &actor, None);
                            }
                            continue;
                        }

                        if abs_path.is_file() && rel_str.ends_with(".md") {
                            // Echo-loop safe: `index_file` returns Ok(None) if SHA-256 already matches DB!
                            match state.store.index_file(&rel_str, &actor) {
                                Ok(Some(info)) => {
                                    let content = state.store.read_raw_file(&rel_str).ok();
                                    let sha = content
                                        .as_deref()
                                        .map(|c| sha256_hex(c.as_bytes()))
                                        .unwrap_or_default();
                                    let seq = state.db.latest_sync_seq().unwrap_or(0);
                                    if let Some(ref alert) = info.zone_eval.alert_message {
                                        state.emit_domain_event(DomainEvent::SecurityAlert {
                                            rel_path: rel_str.clone(),
                                            message: alert.clone(),
                                            reasons: info.zone_eval.secret_reasons.clone(),
                                        });
                                    }
                                    state.notify_note_upsert(
                                        &rel_str,
                                        &sha,
                                        content,
                                        seq,
                                        &actor,
                                        Some(&info.note_id),
                                        info.zone_eval.zone,
                                        None,
                                        None,
                                    );
                                }
                                Ok(None) => {}
                                Err(err) => {
                                    tracing::debug!(path = %rel_str, error = %err, "FS watcher skipped file");
                                }
                            }
                        } else if abs_path.is_file()
                            && rel_str.ends_with(".canvas")
                            && let Ok(content) = std::fs::read_to_string(&abs_path)
                        {
                            let sha = sha256_hex(content.as_bytes());
                            // Avoid re-broadcasting if already logged with same SHA
                            let already_same = state
                                .db
                                .get_sync_changes_since(
                                    state.db.latest_sync_seq().unwrap_or(0).saturating_sub(5),
                                    10,
                                )
                                .ok()
                                .map(|rows| {
                                    rows.iter().any(|r| {
                                        r.rel_path == rel_str
                                            && r.content_sha256.as_deref() == Some(sha.as_str())
                                    })
                                })
                                .unwrap_or(false);
                            if !already_same
                                && let Ok(seq) = state.db.append_sync_log(
                                    &rel_str,
                                    "upsert",
                                    None,
                                    Some(&sha),
                                    &actor.as_tag(),
                                )
                            {
                                state.broadcast_delta(
                                    seq,
                                    "upsert",
                                    &rel_str,
                                    None,
                                    Some(sha),
                                    Some(content),
                                    &actor.as_tag(),
                                    None,
                                );
                                let _ = state.git_tx.send((actor, format!("update {rel_str}")));
                            }
                        }
                    }
                }
            }
        }
    });

    Some(watcher)
}

// --- Lightweight 30s Tailscale Peer Discovery (ADR-0014) ---

#[derive(Debug, Deserialize)]
struct TailscaleStatusJson {
    #[serde(rename = "Self")]
    self_node: Option<TailscalePeerJson>,
    #[serde(rename = "Peer", default)]
    peers: HashMap<String, TailscalePeerJson>,
}

#[derive(Debug, Deserialize)]
struct TailscalePeerJson {
    #[serde(rename = "HostName", default)]
    host_name: String,
    #[serde(rename = "DNSName", default)]
    dns_name: String,
    #[serde(rename = "OS", default)]
    os: String,
    #[serde(rename = "TailscaleIPs", default)]
    tailscale_ips: Vec<String>,
    #[serde(rename = "Online", default)]
    online: bool,
    #[serde(rename = "LastSeen", default)]
    last_seen: Option<String>,
}

/// Parse `tailscale status --json` output into VPS Hub (`Self`) and Tailnet `Peer` upserts.
pub fn parse_tailscale_status_json(raw: &str) -> Result<Vec<TailscalePeerUpsert>, serde_json::Error> {
    let parsed: TailscaleStatusJson = serde_json::from_str(raw)?;
    let mut out = Vec::new();

    if let Some(self_node) = parsed.self_node {
        let name = if !self_node.host_name.trim().is_empty() {
            self_node.host_name.trim().to_string()
        } else {
            self_node
                .dns_name
                .split('.')
                .next()
                .filter(|s| !s.is_empty())
                .unwrap_or("vps-hub")
                .to_string()
        };
        let platform = if self_node.os.trim().is_empty() {
            "linux".to_string()
        } else {
            self_node.os
        };
        out.push(TailscalePeerUpsert {
            device_id: "vps-hub".to_string(),
            device_name: name,
            platform,
            is_hub: true,
            tailnet_ip: self_node.tailscale_ips.into_iter().next(),
            is_online: true,
            last_seen_at: None,
        });
    }

    for peer in parsed.peers.into_values() {
        let name = if !peer.host_name.trim().is_empty() {
            peer.host_name.trim().to_string()
        } else {
            peer.dns_name
                .split('.')
                .next()
                .filter(|s| !s.is_empty())
                .unwrap_or("tailnet-peer")
                .to_string()
        };
        if name.is_empty() {
            continue;
        }
        let dev_id = format!("ts-{}", slugify(&name));
        out.push(TailscalePeerUpsert {
            device_id: dev_id,
            device_name: name,
            platform: peer.os,
            is_hub: false,
            tailnet_ip: peer.tailscale_ips.into_iter().next(),
            is_online: peer.online,
            last_seen_at: peer.last_seen,
        });
    }

    Ok(out)
}

/// Apply parsed Tailscale peers into `sync_devices` and emit SSE updates.
pub fn sync_tailscale_peers_into_db(state: &AppState, peers: &[TailscalePeerUpsert]) {
    let connected = state.connected_ws_device_ids();
    for peer in peers {
        if let Ok(dev) = state.db.upsert_tailscale_peer(peer, &connected) {
            state.emit_device_sync_updated(&dev);
        }
    }
}

/// Spawn 30-second background Tailscale Peer Discovery (`tailscale status --json`).
/// Gracefully skips when `tailscale` binary is absent or fails.
pub fn spawn_tailscale_discovery(state: Arc<AppState>) {
    tokio::spawn(async move {
        let mut logged_missing = false;
        let mut interval = tokio::time::interval(Duration::from_secs(30));
        loop {
            interval.tick().await;
            let cmd = tokio::time::timeout(
                Duration::from_secs(5),
                tokio::process::Command::new("tailscale")
                    .args(["status", "--json"])
                    .output(),
            )
            .await;

            match cmd {
                Ok(Ok(output)) if output.status.success() => {
                    if let Ok(raw) = String::from_utf8(output.stdout) {
                        match parse_tailscale_status_json(&raw) {
                            Ok(peers) => {
                                sync_tailscale_peers_into_db(&state, &peers);
                            }
                            Err(err) => {
                                tracing::debug!(error = %err, "Tailscale status JSON parse skipped");
                            }
                        }
                    }
                }
                Ok(Err(err)) if err.kind() == std::io::ErrorKind::NotFound => {
                    if !logged_missing {
                        tracing::debug!("tailscale CLI not found; skipping peer discovery");
                    }
                    break;
                }
                Ok(Ok(output)) => {
                    if !logged_missing {
                        tracing::debug!(
                            status = ?output.status.code(),
                            "tailscale status --json exited non-zero; will retry"
                        );
                        logged_missing = true;
                    }
                }
                Ok(Err(err)) => {
                    tracing::debug!(error = %err, "tailscale status command failed");
                }
                Err(_) => {
                    tracing::debug!("tailscale status --json timed out");
                }
            }
        }
    });
}

/// Periodic 24-hour background sweeper that permanently purges expired 30-day Trash items
/// from `_system/_trash/` and `trashed_items` (ADR-0016).
pub fn spawn_trash_sweeper(state: Arc<AppState>) {
    tokio::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(86_400));
        loop {
            interval.tick().await;
            match state.store.sweep_expired_trash() {
                Ok(purged) if purged > 0 => {
                    tracing::info!(purged, "Expired 30-day trash items permanently swept");
                    let _ = state.git_tx.send((
                        Actor::Human("trash-sweeper".to_string()),
                        format!("sweep {purged} expired trash item(s)"),
                    ));
                }
                Ok(_) => {}
                Err(err) => {
                    tracing::warn!(error = %err, "Failed to sweep expired trash items");
                }
            }
        }
    });
}
