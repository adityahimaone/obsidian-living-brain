use std::sync::Arc;
use std::time::Duration;

use axum::{
    Json,
    extract::{
        Path, Query, State,
        ws::{Message, WebSocket, WebSocketUpgrade},
    },
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};

use brain_core::{
    Actor, DeviceSyncUpsert, SecurityZone, WriteRequest,
    domain::{frontmatter::slugify, zone::ZoneGatekeeper},
    sync_store::sha256_hex,
    tree::project_canvases_to_vault,
};

use crate::auth::{authenticate_bearer, authenticate_raw_token, require_device};
use crate::state::{AppState, WsBroadcastFrame};
use crate::web::api::{
    TriggerDeviceSyncRequest, build_devices_response, execute_conflict_resolution,
    execute_jev_classify, execute_proposal_decision, execute_triage_decision,
    execute_trigger_device_sync, format_conflicts, format_proposals, format_triage_items,
};

// --- WebSocket Wire Frames ---

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum ClientWsFrame {
    Auth {
        token: String,
        #[serde(default)]
        device: Option<String>,
        #[serde(default)]
        device_id: Option<String>,
        #[serde(default)]
        platform: Option<String>,
        #[serde(default)]
        since: Option<i64>,
        /// The client catches up over HTTP, so send only what happens from now on.
        #[serde(default)]
        live_only: bool,
    },
    Status {
        #[serde(default)]
        device_id: Option<String>,
        device_name: String,
        #[serde(default)]
        platform: Option<String>,
        #[serde(default)]
        last_sync_seq: i64,
        #[serde(default)]
        synced_files: usize,
        #[serde(default)]
        total_files: usize,
        #[serde(default)]
        pending_ops: usize,
        #[serde(default)]
        state: Option<String>,
        #[serde(default)]
        app_version: Option<String>,
        #[serde(default)]
        last_error: Option<String>,
    },
    Push {
        #[serde(default)]
        request_id: Option<String>,
        rel_path: String,
        #[serde(default)]
        base_sha256: Option<String>,
        #[serde(default)]
        #[allow(dead_code)]
        content_sha256: Option<String>,
        content: String,
        #[serde(default)]
        device: Option<String>,
    },
    Delete {
        #[serde(default)]
        request_id: Option<String>,
        rel_path: String,
        #[serde(default)]
        #[allow(dead_code)]
        base_sha256: Option<String>,
        #[serde(default)]
        device: Option<String>,
    },
    Rename {
        #[serde(default)]
        request_id: Option<String>,
        old_path: String,
        rel_path: String,
        #[serde(default)]
        #[allow(dead_code)]
        base_sha256: Option<String>,
        #[serde(default)]
        device: Option<String>,
    },
    Ping,
}

#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum ServerWsFrame {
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
    },
    Ack {
        #[serde(skip_serializing_if = "Option::is_none")]
        request_id: Option<String>,
        seq: i64,
        rel_path: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        content_sha256: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        conflict_fork_path: Option<String>,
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
    Pong,
    Error {
        #[serde(skip_serializing_if = "Option::is_none")]
        request_id: Option<String>,
        message: String,
    },
}

#[derive(Deserialize)]
pub struct WsSyncQuery {
    pub device: Option<String>,
    pub device_id: Option<String>,
    pub platform: Option<String>,
    pub since: Option<i64>,
    pub token: Option<String>,
}

/// Tailnet Native WebSocket Sync endpoint: `GET /sync/ws?device=<name>&since=<seq>[&token=<token>]`.
/// Accepts Bearer auth via `Authorization` header, `?token=` query param, OR initial `{type:"auth"}` WS frame.
pub async fn get_sync_ws(
    ws: WebSocketUpgrade,
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<WsSyncQuery>,
) -> Response {
    let has_header_or_query_token = headers.contains_key(axum::http::header::AUTHORIZATION)
        || q.token.as_deref().map(|t| !t.trim().is_empty()).unwrap_or(false);

    let pre_authed = if has_header_or_query_token {
        match require_device(authenticate_bearer(&state, &headers, q.token.as_deref())) {
            Ok(_) => true,
            Err(err_resp) => return err_resp.into_response(),
        }
    } else {
        false
    };

    let device = q
        .device
        .filter(|d| !d.trim().is_empty())
        .unwrap_or_else(|| "obsidian-device".to_string());
    let device_id = q
        .device_id
        .filter(|d| !d.trim().is_empty())
        .unwrap_or_else(|| format!("ws-{}", slugify(&device)));
    let platform = q
        .platform
        .filter(|p| !p.trim().is_empty())
        .unwrap_or_else(|| "unknown".to_string());
    let since = q.since.unwrap_or(0);

    ws.on_upgrade(move |socket| {
        handle_ws_connection(socket, state, device, device_id, platform, since, pre_authed)
    })
    .into_response()
}

async fn send_frame(
    sender: &mut futures_util::stream::SplitSink<WebSocket, Message>,
    frame: &ServerWsFrame,
) -> Result<(), ()> {
    let Ok(txt) = serde_json::to_string(frame) else {
        return Err(());
    };
    sender.send(Message::Text(txt.into())).await.map_err(|_| ())
}

const CATCHUP_PAGE: usize = 2000;

async fn send_catchup_deltas(
    sender: &mut futures_util::stream::SplitSink<WebSocket, Message>,
    state: &AppState,
    since: i64,
) -> Result<i64, ()> {
    let mut highest = since;
    loop {
        let changes = state
            .db
            .get_sync_changes_since(highest, CATCHUP_PAGE)
            .unwrap_or_default();
        let full = changes.len() == CATCHUP_PAGE;
        for ch in changes {
            highest = highest.max(ch.seq);
            if ZoneGatekeeper::is_vault_only_path(&ch.rel_path) {
                continue;
            }
            let (content, content_sha256) =
                current_content(state, &ch.op, &ch.rel_path, ch.content_sha256);
            let frame = ServerWsFrame::Delta {
                seq: ch.seq,
                op: ch.op,
                rel_path: ch.rel_path,
                old_path: ch.old_path,
                content_sha256,
                content,
                actor: ch.actor,
            };
            send_frame(sender, &frame).await?;
        }
        if !full {
            return Ok(highest);
        }
    }
}

/// A log entry is sent with the file as it is now, so the hash must be of that text.
fn current_content(
    state: &AppState,
    op: &str,
    rel_path: &str,
    logged_sha: Option<String>,
) -> (Option<String>, Option<String>) {
    let content = if op == "upsert" || op == "rename" {
        state.store.read_raw_file(rel_path).ok()
    } else {
        None
    };
    let sha = content
        .as_ref()
        .map(|c| sha256_hex(c.as_bytes()))
        .or(logged_sha);
    (content, sha)
}

async fn send_initial_status_alert(
    sender: &mut futures_util::stream::SplitSink<WebSocket, Message>,
    state: &AppState,
) -> Result<(), ()> {
    if let Ok(stats) = state.db.get_dashboard_stats() {
        let frame = ServerWsFrame::Alert {
            kind: "status".to_string(),
            message: None,
            triage_count: Some(stats.pending_triage),
            proposal_count: Some(stats.open_proposals),
            conflict_count: Some(stats.unresolved_conflicts),
            fork_path: None,
        };
        send_frame(sender, &frame).await?;
    }
    Ok(())
}

async fn handle_ws_connection(
    socket: WebSocket,
    state: Arc<AppState>,
    mut device: String,
    mut device_id: String,
    mut platform: String,
    initial_since: i64,
    pre_authed: bool,
) {
    let (mut ws_tx_sink, mut ws_rx) = socket.split();
    let mut bcast_rx = state.ws_tx.subscribe();
    let mut authed = pre_authed;
    let mut last_sent_seq: i64;
    let mut last_app_version: Option<String> = None;

    if authed {
        match send_catchup_deltas(&mut ws_tx_sink, &state, initial_since).await {
            Ok(h) => last_sent_seq = h,
            Err(_) => return,
        }
        if send_initial_status_alert(&mut ws_tx_sink, &state)
            .await
            .is_err()
        {
            return;
        }
    } else {
        // Mobile clients without custom WS headers authenticate via the first `{type:"auth"}` frame.
        let auth_wait = tokio::time::timeout(Duration::from_secs(10), ws_rx.next()).await;
        let Ok(Some(Ok(Message::Text(txt)))) = auth_wait else {
            let _ = send_frame(
                &mut ws_tx_sink,
                &ServerWsFrame::Error {
                    request_id: None,
                    message: "authentication required".to_string(),
                },
            )
            .await;
            return;
        };
        match serde_json::from_str::<ClientWsFrame>(&txt) {
            Ok(ClientWsFrame::Auth {
                token,
                device: auth_dev,
                device_id: auth_dev_id,
                platform: auth_platform,
                since: auth_since,
                live_only,
            }) => {
                if require_device(authenticate_raw_token(&state, &token)).is_err() {
                    let _ = send_frame(
                        &mut ws_tx_sink,
                        &ServerWsFrame::Error {
                            request_id: None,
                            message: "invalid bearer token".to_string(),
                        },
                    )
                    .await;
                    return;
                }
                authed = true;
                if let Some(d) = auth_dev.filter(|s| !s.trim().is_empty()) {
                    device = d;
                }
                if let Some(id) = auth_dev_id.filter(|s| !s.trim().is_empty()) {
                    device_id = id;
                } else if device_id == "ws-obsidian-device" {
                    device_id = format!("ws-{}", slugify(&device));
                }
                if let Some(p) = auth_platform.filter(|s| !s.trim().is_empty()) {
                    platform = p;
                }
                let start_since = auth_since.unwrap_or(initial_since);
                if live_only {
                    last_sent_seq = state.db.latest_sync_seq().unwrap_or(0);
                } else {
                    match send_catchup_deltas(&mut ws_tx_sink, &state, start_since).await {
                        Ok(h) => last_sent_seq = h,
                        Err(_) => return,
                    }
                }
                if send_initial_status_alert(&mut ws_tx_sink, &state)
                    .await
                    .is_err()
                {
                    return;
                }
            }
            _ => {
                let _ = send_frame(
                    &mut ws_tx_sink,
                    &ServerWsFrame::Error {
                        request_id: None,
                        message: "expected auth frame".to_string(),
                    },
                )
                .await;
                return;
            }
        }
    }

    if !authed {
        return;
    }

    state.register_ws_device(&device_id);
    if state.take_pending_device_sync(&device_id) {
        let frame = ServerWsFrame::SyncNow {
            target_device_id: Some(device_id.clone()),
            requested_at: chrono::Utc::now().to_rfc3339(),
        };
        if send_frame(&mut ws_tx_sink, &frame).await.is_err() {
            state.unregister_ws_device(&device_id);
            return;
        }
    }
    if let Ok(dev_status) = state.db.upsert_device_status(
        &DeviceSyncUpsert {
            device_id: device_id.clone(),
            device_name: device.clone(),
            platform: platform.clone(),
            tailnet_ip: None,
            last_sync_seq: last_sent_seq,
            synced_files: 0,
            total_files: 0,
            pending_ops: 0,
            state: "synced".to_string(),
            app_version: None,
            is_tailscale_online: None,
            last_error: None,
        },
        true,
    ) {
        state.emit_device_sync_updated(&dev_status);
    }

    loop {
        tokio::select! {
            incoming = ws_rx.next() => {
                match incoming {
                    Some(Ok(Message::Text(txt))) => {
                        let parsed = serde_json::from_str::<ClientWsFrame>(&txt);
                        match parsed {
                            Ok(ClientWsFrame::Auth {
                                device: auth_dev,
                                device_id: auth_dev_id,
                                platform: auth_platform,
                                since: auth_since,
                                ..
                            }) => {
                                if let Some(d) = auth_dev.filter(|s| !s.trim().is_empty()) {
                                    device = d;
                                }
                                if let Some(id) = auth_dev_id.filter(|s| !s.trim().is_empty())
                                    && id != device_id
                                {
                                    state.unregister_ws_device(&device_id);
                                    device_id = id;
                                    state.register_ws_device(&device_id);
                                    if state.take_pending_device_sync(&device_id) {
                                        let frame = ServerWsFrame::SyncNow {
                                            target_device_id: Some(device_id.clone()),
                                            requested_at: chrono::Utc::now().to_rfc3339(),
                                        };
                                        if send_frame(&mut ws_tx_sink, &frame).await.is_err() {
                                            break;
                                        }
                                    }
                                }
                                if let Some(p) = auth_platform.filter(|s| !s.trim().is_empty()) {
                                    platform = p;
                                }
                                if let Some(s) = auth_since
                                    && s < last_sent_seq
                                {
                                    // Already caught up past `s`
                                } else if let Some(s) = auth_since
                                    && let Ok(h) = send_catchup_deltas(&mut ws_tx_sink, &state, s).await
                                {
                                    last_sent_seq = last_sent_seq.max(h);
                                }
                            }
                            Ok(ClientWsFrame::Status {
                                device_id: status_dev_id,
                                device_name,
                                platform: status_platform,
                                last_sync_seq,
                                synced_files,
                                total_files,
                                pending_ops,
                                state: status_state,
                                app_version,
                                last_error,
                            }) => {
                                if !device_name.trim().is_empty() {
                                    device = device_name.trim().to_string();
                                }
                                if let Some(id) = status_dev_id.filter(|s| !s.trim().is_empty())
                                    && id != device_id
                                {
                                    state.unregister_ws_device(&device_id);
                                    device_id = id;
                                    state.register_ws_device(&device_id);
                                    if state.take_pending_device_sync(&device_id) {
                                        let frame = ServerWsFrame::SyncNow {
                                            target_device_id: Some(device_id.clone()),
                                            requested_at: chrono::Utc::now().to_rfc3339(),
                                        };
                                        if send_frame(&mut ws_tx_sink, &frame).await.is_err() {
                                            break;
                                        }
                                    }
                                }
                                if let Some(p) = status_platform.filter(|s| !s.trim().is_empty()) {
                                    platform = p;
                                }
                                if app_version.is_some() {
                                    last_app_version = app_version.clone();
                                }
                                let eff_seq = last_sync_seq.max(0);
                                last_sent_seq = last_sent_seq.max(eff_seq);
                                if let Ok(dev_status) = state.db.upsert_device_status(
                                    &DeviceSyncUpsert {
                                        device_id: device_id.clone(),
                                        device_name: device.clone(),
                                        platform: platform.clone(),
                                        tailnet_ip: None,
                                        last_sync_seq: eff_seq,
                                        synced_files,
                                        total_files,
                                        pending_ops,
                                        state: status_state.unwrap_or_else(|| "synced".to_string()),
                                        app_version: last_app_version.clone(),
                                        is_tailscale_online: None,
                                        last_error,
                                    },
                                    true,
                                ) {
                                    state.emit_device_sync_updated(&dev_status);
                                }
                            }
                            Ok(ClientWsFrame::Ping) => {
                                if send_frame(&mut ws_tx_sink, &ServerWsFrame::Pong).await.is_err() {
                                    break;
                                }
                            }
                            Ok(ClientWsFrame::Push {
                                request_id,
                                rel_path,
                                base_sha256,
                                content,
                                device: frame_dev,
                                ..
                            }) => {
                                let eff_dev = frame_dev
                                    .filter(|d| !d.trim().is_empty())
                                    .unwrap_or_else(|| device.clone());
                                if ZoneGatekeeper::is_vault_only_path(&rel_path) {
                                    let _ = send_frame(&mut ws_tx_sink, &ServerWsFrame::Error {
                                        request_id,
                                        message: format!("vault-only path blocked: {rel_path}"),
                                    }).await;
                                    continue;
                                }
                                let actor = Actor::Human(eff_dev.clone());
                                match state.store.write_note_atomic(WriteRequest {
                                    rel_path: rel_path.clone(),
                                    content: content.clone(),
                                    base_sha256,
                                    actor: actor.clone(),
                                    ensure_id: true,
                                }) {
                                    Ok(out) => {
                                        let ack = ServerWsFrame::Ack {
                                            request_id,
                                            seq: out.sync_seq,
                                            rel_path: out.rel_path.clone(),
                                            content_sha256: Some(out.content_sha256.clone()),
                                            conflict_fork_path: out.conflict_fork_path.clone(),
                                        };
                                        if send_frame(&mut ws_tx_sink, &ack).await.is_err() {
                                            break;
                                        }
                                        last_sent_seq = last_sent_seq.max(out.sync_seq);
                                        if let Ok(dev_status) = state.db.upsert_device_status(
                                            &DeviceSyncUpsert {
                                                device_id: device_id.clone(),
                                                device_name: device.clone(),
                                                platform: platform.clone(),
                                                tailnet_ip: None,
                                                last_sync_seq: last_sent_seq,
                                                synced_files: 0,
                                                total_files: 0,
                                                pending_ops: 0,
                                                state: if out.conflict_fork_path.is_some() {
                                                    "conflict".to_string()
                                                } else {
                                                    "synced".to_string()
                                                },
                                                app_version: last_app_version.clone(),
                                                is_tailscale_online: None,
                                                last_error: None,
                                            },
                                            true,
                                        ) {
                                            state.emit_device_sync_updated(&dev_status);
                                        }
                                        if !out.was_noop {
                                            let saved = state.store.read_raw_file(&out.rel_path).ok();
                                            let zone = out
                                                .zone_eval
                                                .as_ref()
                                                .map(|z| z.zone)
                                                .unwrap_or(SecurityZone::Private);
                                            state.notify_note_upsert(
                                                &out.rel_path,
                                                &out.content_sha256,
                                                saved,
                                                out.sync_seq,
                                                &actor,
                                                out.note_id.as_deref(),
                                                zone,
                                                Some(eff_dev),
                                                out.conflict_fork_path.as_deref(),
                                            );
                                        }
                                    }
                                    Err(err) => {
                                        let _ = send_frame(&mut ws_tx_sink, &ServerWsFrame::Error {
                                            request_id,
                                            message: err.to_string(),
                                        }).await;
                                    }
                                }
                            }
                            Ok(ClientWsFrame::Delete {
                                request_id,
                                rel_path,
                                device: frame_dev,
                                ..
                            }) => {
                                let eff_dev = frame_dev
                                    .filter(|d| !d.trim().is_empty())
                                    .unwrap_or_else(|| device.clone());
                                let actor = Actor::Human(eff_dev.clone());
                                match state.store.delete_note(&rel_path, &actor) {
                                    Ok(Some(seq)) => {
                                        let ack = ServerWsFrame::Ack {
                                            request_id,
                                            seq,
                                            rel_path: rel_path.clone(),
                                            content_sha256: None,
                                            conflict_fork_path: None,
                                        };
                                        if send_frame(&mut ws_tx_sink, &ack).await.is_err() {
                                            break;
                                        }
                                        last_sent_seq = last_sent_seq.max(seq);
                                        state.notify_note_delete(&rel_path, seq, &actor, Some(eff_dev));
                                    }
                                    Ok(None) => {
                                        let seq = state.db.latest_sync_seq().unwrap_or(0);
                                        let _ = send_frame(&mut ws_tx_sink, &ServerWsFrame::Ack {
                                            request_id,
                                            seq,
                                            rel_path,
                                            content_sha256: None,
                                            conflict_fork_path: None,
                                        }).await;
                                    }
                                    Err(err) => {
                                        let _ = send_frame(&mut ws_tx_sink, &ServerWsFrame::Error {
                                            request_id,
                                            message: err.to_string(),
                                        }).await;
                                    }
                                }
                            }
                            Ok(ClientWsFrame::Rename {
                                request_id,
                                old_path,
                                rel_path,
                                device: frame_dev,
                                ..
                            }) => {
                                let eff_dev = frame_dev
                                    .filter(|d| !d.trim().is_empty())
                                    .unwrap_or_else(|| device.clone());
                                let actor = Actor::Human(eff_dev.clone());
                                match state.store.rename_note(&old_path, &rel_path, &actor) {
                                    Ok(seq) => {
                                        let sha = state
                                            .store
                                            .read_raw_file(&rel_path)
                                            .ok()
                                            .map(|c| sha256_hex(c.as_bytes()));
                                        let ack = ServerWsFrame::Ack {
                                            request_id,
                                            seq,
                                            rel_path: rel_path.clone(),
                                            content_sha256: sha,
                                            conflict_fork_path: None,
                                        };
                                        if send_frame(&mut ws_tx_sink, &ack).await.is_err() {
                                            break;
                                        }
                                        last_sent_seq = last_sent_seq.max(seq);
                                        state.notify_note_rename(&old_path, &rel_path, seq, &actor, Some(eff_dev));
                                    }
                                    Err(err) => {
                                        let _ = send_frame(&mut ws_tx_sink, &ServerWsFrame::Error {
                                            request_id,
                                            message: err.to_string(),
                                        }).await;
                                    }
                                }
                            }
                            Err(err) => {
                                let _ = send_frame(&mut ws_tx_sink, &ServerWsFrame::Error {
                                    request_id: None,
                                    message: format!("malformed WS frame: {err}"),
                                }).await;
                            }
                        }
                    }
                    Some(Ok(Message::Ping(payload))) => {
                        if ws_tx_sink.send(Message::Pong(payload)).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    Some(Err(_)) => break,
                    _ => {}
                }
            }
            bcast = bcast_rx.recv() => {
                match bcast {
                    Ok(WsBroadcastFrame::Delta {
                        seq,
                        op,
                        rel_path,
                        old_path,
                        content_sha256,
                        content,
                        actor,
                        origin_device,
                    }) => {
                        if origin_device.as_deref() == Some(device.as_str()) {
                            continue;
                        }
                        if ZoneGatekeeper::is_vault_only_path(&rel_path) {
                            continue;
                        }
                        let frame = ServerWsFrame::Delta {
                            seq,
                            op,
                            rel_path,
                            old_path,
                            content_sha256,
                            content,
                            actor,
                        };
                        if send_frame(&mut ws_tx_sink, &frame).await.is_err() {
                            break;
                        }
                        last_sent_seq = last_sent_seq.max(seq);
                    }
                    Ok(WsBroadcastFrame::Alert {
                        kind,
                        message,
                        triage_count,
                        proposal_count,
                        conflict_count,
                        fork_path,
                    }) => {
                        let frame = ServerWsFrame::Alert {
                            kind,
                            message,
                            triage_count,
                            proposal_count,
                            conflict_count,
                            fork_path,
                        };
                        if send_frame(&mut ws_tx_sink, &frame).await.is_err() {
                            break;
                        }
                    }
                    Ok(WsBroadcastFrame::SyncNow {
                        target_device_id,
                        requested_at,
                    }) => {
                        let matches_device = match target_device_id.as_deref() {
                            None => true,
                            Some(tid) => tid == device_id,
                        };
                        if matches_device {
                            let frame = ServerWsFrame::SyncNow {
                                target_device_id,
                                requested_at,
                            };
                            if send_frame(&mut ws_tx_sink, &frame).await.is_err() {
                                break;
                            }
                        }
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                        if let Ok(h) = send_catchup_deltas(&mut ws_tx_sink, &state, last_sent_seq).await {
                            last_sent_seq = last_sent_seq.max(h);
                        }
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                }
            }
        }
    }

    state.unregister_ws_device(&device_id);
    if let Ok(Some(dev_status)) = state.db.mark_device_offline(&device_id) {
        state.emit_device_sync_updated(&dev_status);
    }
}

// --- Tailnet HTTP Sync Catch-Up & File Fetch ---

#[derive(Deserialize)]
pub struct ChangesQuery {
    pub since: Option<i64>,
    pub limit: Option<usize>,
}

pub async fn get_sync_changes(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<ChangesQuery>,
) -> Response {
    if let Err(err) = require_device(authenticate_bearer(&state, &headers, None)) {
        return err.into_response();
    }
    let since = q.since.unwrap_or(0);
    let limit = q.limit.unwrap_or(1000).clamp(1, 5000);
    let latest_seq = state.db.latest_sync_seq().unwrap_or(0);

    match state.db.get_sync_changes_since(since, limit) {
        Ok(entries) => {
            // `next_since` also covers entries that are filtered out below.
            let has_more = entries.len() == limit;
            let next_since = entries.last().map(|e| e.seq).unwrap_or_else(|| since.max(latest_seq));
            let changes: Vec<serde_json::Value> = entries
                .into_iter()
                .filter(|e| !ZoneGatekeeper::is_vault_only_path(&e.rel_path))
                .map(|e| {
                    let (content, content_sha256) =
                        current_content(&state, &e.op, &e.rel_path, e.content_sha256);
                    serde_json::json!({
                        "seq": e.seq,
                        "op": e.op,
                        "rel_path": e.rel_path,
                        "old_path": e.old_path,
                        "content_sha256": content_sha256,
                        "content": content,
                        "actor": e.actor,
                        "created_at": e.created_at,
                    })
                })
                .collect();
            Json(serde_json::json!({
                "latest_seq": latest_seq,
                "next_since": next_since,
                "has_more": has_more,
                "changes": changes,
            }))
            .into_response()
        }
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({"error": err.to_string()})),
        )
            .into_response(),
    }
}

/// Every file a device should hold, with its hash, to find what earlier syncs missed.
pub async fn get_sync_manifest(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> Response {
    if let Err(err) = require_device(authenticate_bearer(&state, &headers, None)) {
        return err.into_response();
    }
    let seq = state.db.latest_sync_seq().unwrap_or(0);
    let root = state.config.vault_dir.clone();
    let files = tokio::task::spawn_blocking(move || manifest_files(&root))
        .await
        .unwrap_or_default();
    Json(serde_json::json!({ "seq": seq, "files": files })).into_response()
}

fn manifest_files(root: &std::path::Path) -> Vec<serde_json::Value> {
    let mut out = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            // `file_type` does not follow links, so nothing outside the vault is listed.
            let Ok(kind) = entry.file_type() else { continue };
            let path = entry.path();
            let Ok(rel) = path.strip_prefix(root) else { continue };
            let rel = rel.to_string_lossy().replace('\\', "/");
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with('.') || rel == "_system/_trash" || ZoneGatekeeper::is_vault_only_path(&rel) {
                continue;
            }
            if kind.is_dir() {
                stack.push(path);
            } else if kind.is_file()
                && ["md", "canvas", "yaml", "yml", "json"]
                    .iter()
                    .any(|ext| name.to_ascii_lowercase().ends_with(&format!(".{ext}")))
                && let Ok(content) = std::fs::read_to_string(&path)
            {
                out.push(serde_json::json!({ "rel_path": rel, "sha256": sha256_hex(content.as_bytes()) }));
            }
        }
    }
    out.sort_by(|a, b| a["rel_path"].as_str().cmp(&b["rel_path"].as_str()));
    out
}

#[derive(Deserialize)]
pub struct SyncFileQuery {
    pub path: String,
}

pub async fn get_sync_file(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<SyncFileQuery>,
) -> Response {
    if let Err(err) = require_device(authenticate_bearer(&state, &headers, None)) {
        return err.into_response();
    }
    if ZoneGatekeeper::is_vault_only_path(&q.path) {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({"error": "Not found"})),
        )
            .into_response();
    }
    match state.store.read_raw_file(&q.path) {
        Ok(content) => {
            let content_sha256 = sha256_hex(content.as_bytes());
            let sync_seq = state.db.latest_sync_seq().unwrap_or(0);
            Json(serde_json::json!({
                "rel_path": q.path,
                "content": content,
                "content_sha256": content_sha256,
                "sync_seq": sync_seq,
            }))
            .into_response()
        }
        Err(_) => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({"error": "Not found"})),
        )
            .into_response(),
    }
}

// --- Tailnet Companion Control Plane (`/api/plugin/*` + `/api/health`) ---

pub async fn tailnet_get_health(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> Response {
    if let Err(err) = authenticate_bearer(&state, &headers, None) {
        return err.into_response();
    }
    let stats = state.db.get_dashboard_stats().ok();
    Json(serde_json::json!({
        "status": "ok",
        "version": env!("CARGO_PKG_VERSION"),
        "sync_seq": stats.as_ref().map(|s| s.latest_sync_seq).unwrap_or(0),
        "triage_count": stats.as_ref().map(|s| s.pending_triage).unwrap_or(0),
        "proposal_count": stats.as_ref().map(|s| s.open_proposals).unwrap_or(0),
        "conflict_count": stats.as_ref().map(|s| s.unresolved_conflicts).unwrap_or(0),
    }))
    .into_response()
}

#[derive(Deserialize, Default)]
pub struct PluginClassifyBody {
    #[serde(default)]
    pub rel_path: Option<String>,
}

pub async fn plugin_post_jev_classify(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Option<Json<PluginClassifyBody>>,
) -> Response {
    if let Err(err) = require_device(authenticate_bearer(&state, &headers, None)) {
        return err.into_response();
    }
    let fallback_rel = body.and_then(|Json(b)| b.rel_path);
    execute_jev_classify(&state, &id, fallback_rel.as_deref()).await
}

pub async fn plugin_get_triage(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> Response {
    if let Err(err) = require_device(authenticate_bearer(&state, &headers, None)) {
        return err.into_response();
    }
    match state.db.list_triage_items(Some("PENDING")) {
        Ok(items) => Json(serde_json::json!({
            "items": format_triage_items(&state, items)
        }))
        .into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({"error": err.to_string()})),
        )
            .into_response(),
    }
}

#[derive(Deserialize)]
pub struct PluginTriageDecideBody {
    pub action: String,
    #[serde(default)]
    pub tree_path: Option<String>,
    #[serde(default)]
    pub lock: Option<bool>,
}

pub async fn plugin_post_triage_decide(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(id): Path<i64>,
    Json(body): Json<PluginTriageDecideBody>,
) -> Response {
    if let Err(err) = require_device(authenticate_bearer(&state, &headers, None)) {
        return err.into_response();
    }
    execute_triage_decision(
        &state,
        id,
        &body.action,
        body.tree_path.as_deref(),
        body.lock.unwrap_or(false),
    )
}

pub async fn plugin_get_proposals(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> Response {
    if let Err(err) = require_device(authenticate_bearer(&state, &headers, None)) {
        return err.into_response();
    }
    match state.db.list_staged_proposals(Some("OPEN")) {
        Ok(items) => Json(serde_json::json!({
            "proposals": format_proposals(items)
        }))
        .into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({"error": err.to_string()})),
        )
            .into_response(),
    }
}

#[derive(Deserialize)]
pub struct PluginProposalDecideBody {
    #[serde(default)]
    pub action: Option<String>,
    #[serde(default)]
    pub decision: Option<String>,
}

pub async fn plugin_post_proposal_decide(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(body): Json<PluginProposalDecideBody>,
) -> Response {
    if let Err(err) = require_device(authenticate_bearer(&state, &headers, None)) {
        return err.into_response();
    }
    let decision = body
        .action
        .as_deref()
        .or(body.decision.as_deref())
        .unwrap_or("");
    execute_proposal_decision(&state, &id, decision)
}

pub async fn plugin_get_conflicts(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> Response {
    if let Err(err) = require_device(authenticate_bearer(&state, &headers, None)) {
        return err.into_response();
    }
    match state.db.list_conflict_forks(true) {
        Ok(items) => Json(serde_json::json!({
            "conflicts": format_conflicts(&state, items)
        }))
        .into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({"error": err.to_string()})),
        )
            .into_response(),
    }
}

#[derive(Deserialize)]
pub struct PluginConflictResolveBody {
    pub resolution: String,
    #[serde(default)]
    pub merged_content: Option<String>,
}

pub async fn plugin_post_conflict_resolve(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Path(id): Path<i64>,
    Json(body): Json<PluginConflictResolveBody>,
) -> Response {
    if let Err(err) = require_device(authenticate_bearer(&state, &headers, None)) {
        return err.into_response();
    }
    execute_conflict_resolution(&state, id, &body.resolution, body.merged_content.as_deref())
}

pub async fn plugin_get_devices(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> Response {
    if let Err(err) = require_device(authenticate_bearer(&state, &headers, None)) {
        return err.into_response();
    }
    build_devices_response(&state)
}

pub async fn plugin_post_devices_sync(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    body: Option<Json<TriggerDeviceSyncRequest>>,
) -> Response {
    if let Err(err) = require_device(authenticate_bearer(&state, &headers, None)) {
        return err.into_response();
    }
    let target_device_id = body.and_then(|Json(b)| b.device_id);
    execute_trigger_device_sync(&state, target_device_id)
}

pub async fn plugin_post_tree_rebuild(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> Response {
    if let Err(err) = require_device(authenticate_bearer(&state, &headers, None)) {
        return err.into_response();
    }
    let taxonomy = state.taxonomy_snapshot();
    match project_canvases_to_vault(&state.store, &taxonomy) {
        Ok(written) => {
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
            if !written.is_empty() {
                let _ = state
                    .git_tx
                    .send((Actor::Jev, format!("rebuild {} tree canvases", written.len())));
            }
            state.broadcast_alert(
                "tree_updated",
                Some(format!("Rebuilt {} knowledge tree canvases", written.len())),
                None,
            );
            Json(serde_json::json!({
                "ok": true,
                "canvases_written": written,
            }))
            .into_response()
        }
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({"error": err.to_string()})),
        )
            .into_response(),
    }
}
