use std::collections::HashMap;
use std::convert::Infallible;
use std::fs;
use std::sync::Arc;
use std::time::Duration;

use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderValue, StatusCode, header},
    response::{
        IntoResponse, Response,
        sse::{Event, KeepAlive, Sse},
    },
};
use futures_util::stream::Stream;
use serde::Deserialize;
use serde_json::Value;
use tokio_stream::StreamExt;
use tokio_stream::wrappers::BroadcastStream;

use brain_core::{
    Actor, BrainError, DomainEvent, SecurityZone, WriteRequest,
    db::{AccessScope, NoteRecord, SearchMode, SearchQuery},
    domain::{
        frontmatter::{
            NoteFrontmatter, derive_slug, parse_frontmatter, serialize_document, slugify,
        },
        taxonomy::TaxonomyManifest,
        zone::ZoneGatekeeper,
    },
    hygiene::{preview_vault_file, scan_vault_hygiene},
    jev::{JevDecision, apply_triage_decision},
    parser::ofm::{parse_ofm, scrub_html_for_public},
    sync_store::{SyncStore, apply_unified_diff, sha256_hex},
    tree::{TreeNodeView, TreeNoteBrief, build_folder_tree, collect_vault_canvases},
};

use crate::auth::{SessionContext, auth_required_response, zero_leak_not_found};
use crate::state::AppState;

// --- Shared Helpers ---

fn scope_for(session: &SessionContext) -> AccessScope {
    if session.is_owner {
        AccessScope::Owner
    } else {
        AccessScope::Public
    }
}

fn note_summary_json(rec: &NoteRecord) -> Value {
    let fm: NoteFrontmatter = serde_json::from_str(&rec.frontmatter_json).unwrap_or_default();
    serde_json::json!({
        "id": rec.id,
        "slug": rec.slug,
        "rel_path": rec.rel_path,
        "title": rec.title,
        "security_zone": rec.security_zone.as_str(),
        "tree_path": rec.tree_path,
        "tree_facets": rec.tree_facets,
        "note_type": rec.note_type,
        "maturity": rec.maturity,
        "author_type": rec.author_type,
        "author_id": rec.author_id,
        "content_sha256": rec.content_sha256,
        "word_count": rec.word_count,
        "size_bytes": rec.size_bytes,
        "excerpt": rec.excerpt,
        "backlink_count": rec.backlink_count,
        "tags": fm.tags,
        "created_at": rec.created_at,
        "updated_at": rec.updated_at,
        "jev_confidence": fm.jev_confidence,
        "jev_locked": fm.jev_locked.unwrap_or(false),
    })
}

pub fn build_note_detail_json(state: &AppState, rec: &NoteRecord, is_owner: bool) -> Value {
    let scope = if is_owner {
        AccessScope::Owner
    } else {
        AccessScope::Public
    };
    let fm_val: Value =
        serde_json::from_str(&rec.frontmatter_json).unwrap_or_else(|_| serde_json::json!({}));
    let fm: NoteFrontmatter = serde_json::from_str(&rec.frontmatter_json).unwrap_or_default();

    let raw_md = state.store.read_raw_file(&rec.rel_path).ok();
    let parsed_ofm = raw_md.as_deref().map(|raw| {
        let p = parse_frontmatter(raw);
        parse_ofm(&p.body, p.frontmatter.title.as_deref(), &rec.title, &p.frontmatter.tags)
    });

    let headings: Vec<Value> = parsed_ofm
        .as_ref()
        .map(|o| {
            o.headings
                .iter()
                .map(|h| {
                    serde_json::json!({
                        "level": h.level,
                        "text": h.text,
                        "id": h.anchor
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    let raw_html = rec.rendered_html.clone().unwrap_or_default();
    let rendered_html = if is_owner {
        raw_html
    } else {
        scrub_html_for_public(&raw_html, |target| {
            state.db.resolve_wikilink_target(target).ok().flatten()
        })
    };

    let backlinks: Vec<Value> = state
        .db
        .get_backlinks(&rec.id, &scope)
        .unwrap_or_default()
        .into_iter()
        .map(|b| {
            serde_json::json!({
                "id": b.id,
                "slug": b.slug,
                "title": b.title,
                "rel_path": b.rel_path,
                "tree_path": b.tree_path,
                "edge_type": "wikilink"
            })
        })
        .collect();

    let outgoing_links: Vec<Value> = state
        .db
        .get_outgoing_links(&rec.id, &scope)
        .unwrap_or_default()
        .into_iter()
        .map(|o| {
            serde_json::json!({
                "id": o.id,
                "slug": o.slug,
                "title": o.title,
                "rel_path": o.rel_path,
                "tree_path": o.tree_path,
                "edge_type": "wikilink"
            })
        })
        .collect();

    let tags = parsed_ofm
        .as_ref()
        .map(|o| o.tags.clone())
        .unwrap_or_else(|| fm.tags.clone());

    let mut obj = serde_json::json!({
        "id": rec.id,
        "slug": rec.slug,
        "rel_path": rec.rel_path,
        "title": rec.title,
        "security_zone": rec.security_zone.as_str(),
        "tree_path": rec.tree_path,
        "tree_facets": rec.tree_facets,
        "note_type": rec.note_type,
        "maturity": rec.maturity,
        "author_type": rec.author_type,
        "author_id": rec.author_id,
        "content_sha256": rec.content_sha256,
        "word_count": rec.word_count,
        "size_bytes": rec.size_bytes,
        "excerpt": rec.excerpt,
        "backlink_count": rec.backlink_count,
        "tags": tags,
        "created_at": rec.created_at,
        "updated_at": rec.updated_at,
        "frontmatter": fm_val,
        "rendered_html": rendered_html,
        "headings": headings,
        "backlinks": backlinks,
        "outgoing_links": outgoing_links,
        "publish": rec.security_zone == SecurityZone::Public,
        "jev_confidence": fm.jev_confidence,
        "jev_locked": fm.jev_locked.unwrap_or(false),
        "jev_classified_at": fm.jev_classified_at,
    });

    if is_owner && let Some(md) = raw_md {
        obj["raw_markdown"] = Value::String(md);
    }

    obj
}

fn tree_note_brief_to_web_json(n: &TreeNoteBrief) -> Value {
    serde_json::json!({
        "id": n.id,
        "slug": n.slug,
        "title": n.title,
        "rel_path": n.rel_path,
        "maturity": n.maturity,
        "note_type": n.note_type,
        "security_zone": n.security_zone.as_str(),
        "is_primary": n.is_primary,
        "excerpt": n.excerpt,
        "word_count": n.word_count,
        "backlink_count": n.backlink_count,
        "size_bytes": n.size_bytes,
        "updated_at": n.updated_at,
    })
}

fn tree_node_to_web_json(node: &TreeNodeView) -> Value {
    let notes: Vec<Value> = node
        .top_notes
        .iter()
        .map(tree_note_brief_to_web_json)
        .collect();
    let children: Vec<Value> = node.children.iter().map(tree_node_to_web_json).collect();
    serde_json::json!({
        "id": node.id,
        "label": node.label,
        "color": node.color,
        "disk_dir": node.disk_dir,
        "description": node.description,
        "note_count": node.note_count,
        "direct_count": node.direct_count,
        "avg_maturity": node.avg_maturity,
        "top_notes": notes,
        "notes": notes,
        "children": children,
    })
}

fn domain_color_map(taxonomy: &TaxonomyManifest) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for node in taxonomy.all_nodes_flat() {
        map.insert(node.id, node.color);
    }
    map
}

// --- Public / Dual-Mode Endpoints ---

pub async fn get_health(
    State(state): State<Arc<AppState>>,
    session: Option<axum::Extension<SessionContext>>,
) -> impl IntoResponse {
    let is_owner = session.map(|s| s.is_owner).unwrap_or(false);
    if is_owner {
        let stats = state.db.get_dashboard_stats().ok();
        Json(serde_json::json!({
            "status": "ok",
            "version": env!("CARGO_PKG_VERSION"),
            "locked": false,
            "sync_seq": stats.as_ref().map(|s| s.latest_sync_seq).unwrap_or(0),
            "triage_count": stats.as_ref().map(|s| s.pending_triage).unwrap_or(0),
            "proposal_count": stats.as_ref().map(|s| s.open_proposals).unwrap_or(0),
            "conflict_count": stats.as_ref().map(|s| s.unresolved_conflicts).unwrap_or(0),
            "trash_count": stats.as_ref().map(|s| s.trash_count).unwrap_or(0),
        }))
    } else {
        Json(serde_json::json!({
            "status": "ok",
            "version": env!("CARGO_PKG_VERSION"),
            "locked": true,
        }))
    }
}

pub fn build_devices_response(state: &AppState) -> Response {
    let connected = state.connected_ws_device_ids();
    match state.db.list_devices_with_progress(&connected) {
        Ok((head_seq, total_files, devices)) => Json(serde_json::json!({
            "head_seq": head_seq,
            "total_files": total_files,
            "devices": devices,
        }))
        .into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({"error": err.to_string()})),
        )
            .into_response(),
    }
}

pub async fn get_devices(
    State(state): State<Arc<AppState>>,
    axum::Extension(session): axum::Extension<SessionContext>,
) -> Response {
    if !session.is_owner {
        return auth_required_response();
    }
    build_devices_response(&state)
}

#[derive(Deserialize, Default)]
pub struct TriggerDeviceSyncRequest {
    #[serde(default)]
    pub device_id: Option<String>,
}

pub fn execute_trigger_device_sync(
    state: &AppState,
    raw_device_id: Option<String>,
) -> Response {
    match trigger_device_sync(state, raw_device_id) {
        Ok(body) => Json(body).into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({"error": err})),
        )
            .into_response(),
    }
}

pub fn trigger_device_sync(
    state: &AppState,
    raw_device_id: Option<String>,
) -> Result<Value, String> {
    let target_device_id = raw_device_id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let connected = state.connected_ws_device_ids();
    let devices = match state.db.list_devices_with_progress(&connected) {
        Ok((_, _, devices)) => devices,
        Err(err) => return Err(err.to_string()),
    };

    let requested_at = state.broadcast_sync_now(target_device_id.clone());

    let mut triggered = Vec::new();
    let mut triggered_names = Vec::new();
    let mut offline_queued = Vec::new();
    let mut offline_names = Vec::new();

    let client_devices: Vec<_> = devices
        .into_iter()
        .filter(|d| d.role != "hub" && d.device_id != "vps-hub")
        .filter(|d| match target_device_id.as_deref() {
            Some(tid) => d.device_id == tid,
            None => true,
        })
        .collect();

    if client_devices.is_empty()
        && let Some(ref tid) = target_device_id
    {
        if connected.contains(tid) {
            triggered.push(tid.clone());
            triggered_names.push(tid.clone());
        } else {
            state.queue_offline_device_sync(tid);
            offline_queued.push(tid.clone());
            offline_names.push(tid.clone());
        }
    } else {
        for dev in client_devices {
            if dev.is_ws_connected {
                triggered.push(dev.device_id);
                triggered_names.push(dev.device_name);
            } else {
                state.queue_offline_device_sync(&dev.device_id);
                offline_queued.push(dev.device_id);
                offline_names.push(dev.device_name);
            }
        }
    }

    let message = match (triggered_names.is_empty(), offline_names.is_empty()) {
        (false, false) => format!(
            "Triggered sync on {} · Queued for {} (offline)",
            triggered_names.join(", "),
            offline_names.join(", ")
        ),
        (false, true) => format!("Triggered sync on {}", triggered_names.join(", ")),
        (true, false) => format!("Queued sync for {} (offline)", offline_names.join(", ")),
        (true, true) => "No client devices connected yet; sync broadcast sent".to_string(),
    };

    Ok(serde_json::json!({
        "triggered": triggered,
        "offline_queued": offline_queued,
        "requested_at": requested_at,
        "message": message,
    }))
}

pub async fn post_devices_sync(
    State(state): State<Arc<AppState>>,
    axum::Extension(session): axum::Extension<SessionContext>,
    body: Option<Json<TriggerDeviceSyncRequest>>,
) -> Response {
    if !session.is_owner {
        return auth_required_response();
    }
    let target_device_id = body.and_then(|Json(b)| b.device_id);
    execute_trigger_device_sync(&state, target_device_id)
}

#[derive(Deserialize)]
pub struct ListNotesQuery {
    pub tree_path: Option<String>,
    pub zone: Option<String>,
    pub sort: Option<String>,
    pub limit: Option<usize>,
    pub offset: Option<usize>,
}

pub async fn get_notes(
    State(state): State<Arc<AppState>>,
    axum::Extension(session): axum::Extension<SessionContext>,
    Query(q): Query<ListNotesQuery>,
) -> Response {
    if !session.is_owner {
        return auth_required_response();
    }
    let scope = scope_for(&session);
    let limit = q.limit.unwrap_or(200).clamp(1, 5000);
    let offset = q.offset.unwrap_or(0);

    let Ok(records) = state.db.list_note_records(
        &scope,
        q.tree_path.as_deref(),
        q.zone.as_deref(),
        q.sort.as_deref(),
        limit,
        offset,
    ) else {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({"error": "failed to list notes"})),
        )
            .into_response();
    };

    let out: Vec<Value> = records.iter().map(note_summary_json).collect();

    Json(serde_json::json!({ "notes": out })).into_response()
}

#[derive(Deserialize)]
pub struct RecentNotesQuery {
    pub limit: Option<usize>,
}

pub async fn get_recent_notes(
    State(state): State<Arc<AppState>>,
    axum::Extension(session): axum::Extension<SessionContext>,
    Query(q): Query<RecentNotesQuery>,
) -> Response {
    if !session.is_owner {
        return auth_required_response();
    }
    let scope = scope_for(&session);
    let limit = q.limit.unwrap_or(30).clamp(1, 200);
    match state
        .db
        .list_note_records(&scope, None, None, Some("updated"), limit, 0)
    {
        Ok(records) => {
            let out: Vec<Value> = records.iter().map(note_summary_json).collect();
            Json(serde_json::json!({ "notes": out })).into_response()
        }
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({"error": err.to_string()})),
        )
            .into_response(),
    }
}

pub async fn get_note_by_slug(
    State(state): State<Arc<AppState>>,
    axum::Extension(session): axum::Extension<SessionContext>,
    Path(slug): Path<String>,
) -> Response {
    if !session.is_owner {
        return auth_required_response();
    }
    let scope = scope_for(&session);
    match state.db.get_note_by_slug(&slug, &scope) {
        Ok(Some(rec)) => Json(build_note_detail_json(&state, &rec, session.is_owner)).into_response(),
        _ => zero_leak_not_found(),
    }
}

#[derive(Deserialize)]
pub struct UpdateNoteRequest {
    pub content: String,
    #[serde(default)]
    pub base_sha256: Option<String>,
    #[serde(default)]
    pub zone: Option<String>,
    #[serde(default)]
    pub publish: Option<bool>,
}

pub async fn put_note_by_slug(
    State(state): State<Arc<AppState>>,
    axum::Extension(session): axum::Extension<SessionContext>,
    Path(slug): Path<String>,
    Json(payload): Json<UpdateNoteRequest>,
) -> Response {
    if !session.is_owner {
        return auth_required_response();
    }

    let Ok(Some(existing)) = state.db.get_note_by_slug(&slug, &AccessScope::Owner) else {
        return zero_leak_not_found();
    };

    // Apply optional zone/publish frontmatter updates cleanly
    let mut final_content = payload.content;
    if payload.zone.is_some() || payload.publish.is_some() {
        let mut parsed = parse_frontmatter(&final_content);
        if let Some(ref z) = payload.zone {
            let zl = z.trim().to_ascii_lowercase();
            parsed.frontmatter.zone = Some(zl.clone());
            if payload.publish.is_none() {
                parsed.frontmatter.publish = Some(zl == "public");
            }
        }
        if let Some(pub_flag) = payload.publish {
            parsed.frontmatter.publish = Some(pub_flag);
            if payload.zone.is_none() {
                parsed.frontmatter.zone = Some(if pub_flag { "public" } else { "private" }.to_string());
            }
        }
        if let Ok(serialized) = serialize_document(&parsed.frontmatter, &parsed.body) {
            final_content = serialized;
        }
    }

    let outcome = match state.store.write_note_atomic(WriteRequest {
        rel_path: existing.rel_path.clone(),
        content: final_content.clone(),
        base_sha256: payload.base_sha256,
        actor: Actor::Web,
        ensure_id: true,
    }) {
        Ok(o) => o,
        Err(err) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({"error": err.to_string()})),
            )
                .into_response();
        }
    };

    let zone = outcome
        .zone_eval
        .as_ref()
        .map(|z| z.zone)
        .unwrap_or(SecurityZone::Private);

    if let Some(ref ze) = outcome.zone_eval
        && let Some(ref msg) = ze.alert_message
    {
        state.emit_domain_event(DomainEvent::SecurityAlert {
            rel_path: outcome.rel_path.clone(),
            message: msg.clone(),
            reasons: ze.secret_reasons.clone(),
        });
    }

    if !outcome.was_noop {
        let saved_content = state.store.read_raw_file(&outcome.rel_path).ok();
        state.notify_note_upsert(
            &outcome.rel_path,
            &outcome.content_sha256,
            saved_content,
            outcome.sync_seq,
            &Actor::Web,
            outcome.note_id.as_deref(),
            zone,
            None,
            outcome.conflict_fork_path.as_deref(),
        );
    }

    let updated_note = state
        .db
        .get_note_by_path(&outcome.rel_path, &AccessScope::Owner)
        .ok()
        .flatten()
        .map(|rec| build_note_detail_json(&state, &rec, true));

    Json(serde_json::json!({
        "note": updated_note,
        "content_sha256": outcome.content_sha256,
        "sync_seq": outcome.sync_seq,
        "conflict_fork_path": outcome.conflict_fork_path,
        "was_noop": outcome.was_noop,
    }))
    .into_response()
}

#[derive(Deserialize)]
pub struct CreateNoteRequest {
    pub title: String,
    pub content: String,
    #[serde(default)]
    pub folder: Option<String>,
    #[serde(default)]
    pub rel_path: Option<String>,
    #[serde(default)]
    pub zone: Option<String>,
}

pub async fn post_create_note(
    State(state): State<Arc<AppState>>,
    axum::Extension(session): axum::Extension<SessionContext>,
    Json(payload): Json<CreateNoteRequest>,
) -> Response {
    if !session.is_owner {
        return auth_required_response();
    }

    let folder = payload
        .folder
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("00-Inbox");
    let rel_path = payload
        .rel_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| {
            let slug = slugify(if payload.title.trim().is_empty() {
                "quick-capture"
            } else {
                payload.title.trim()
            });
            format!("{}/{slug}.md", folder.trim_end_matches('/'))
        });

    let zone_str = payload
        .zone
        .as_deref()
        .map(|s| s.trim().to_ascii_lowercase())
        .unwrap_or_else(|| "private".to_string());
    let is_public = zone_str == "public";

    let mut parsed = parse_frontmatter(&payload.content);
    if parsed.frontmatter.title.is_none() && !payload.title.trim().is_empty() {
        parsed.frontmatter.title = Some(payload.title.trim().to_string());
    }
    parsed.frontmatter.zone = Some(if is_public { "public" } else { "private" }.to_string());
    parsed.frontmatter.publish = Some(is_public);
    parsed.frontmatter.author_type = Some("human".to_string());
    parsed.frontmatter.author_id = Some(
        state
            .config
            .owner_email
            .clone()
            .unwrap_or_else(|| "owner".to_string()),
    );

    let full_md = match serialize_document(&parsed.frontmatter, &parsed.body) {
        Ok(s) => s,
        Err(err) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({"error": err.to_string()})),
            )
                .into_response();
        }
    };

    let outcome = match state.store.write_note_atomic(WriteRequest {
        rel_path: rel_path.clone(),
        content: full_md.clone(),
        base_sha256: None,
        actor: Actor::Web,
        ensure_id: true,
    }) {
        Ok(o) => o,
        Err(err) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({"error": err.to_string()})),
            )
                .into_response();
        }
    };

    let zone = outcome
        .zone_eval
        .as_ref()
        .map(|z| z.zone)
        .unwrap_or(SecurityZone::Private);
    let saved_content = state.store.read_raw_file(&outcome.rel_path).ok();
    state.notify_note_upsert(
        &outcome.rel_path,
        &outcome.content_sha256,
        saved_content,
        outcome.sync_seq,
        &Actor::Web,
        outcome.note_id.as_deref(),
        zone,
        None,
        outcome.conflict_fork_path.as_deref(),
    );

    let created = state
        .db
        .get_note_by_path(&outcome.rel_path, &AccessScope::Owner)
        .ok()
        .flatten()
        .map(|rec| note_summary_json(&rec));

    (
        StatusCode::CREATED,
        Json(serde_json::json!({
            "note": created,
            "sync_seq": outcome.sync_seq,
            "content_sha256": outcome.content_sha256,
        })),
    )
        .into_response()
}

#[derive(Deserialize)]
pub struct TreeQuery {
    pub path: Option<String>,
    pub depth: Option<usize>,
}

pub async fn get_tree(
    State(state): State<Arc<AppState>>,
    axum::Extension(session): axum::Extension<SessionContext>,
    Query(q): Query<TreeQuery>,
) -> Response {
    if !session.is_owner {
        return auth_required_response();
    }
    let scope = scope_for(&session);
    let taxonomy = state.taxonomy_snapshot();
    let Ok(tree) = state
        .db
        .get_tree(&taxonomy, &scope, q.path.as_deref(), q.depth)
    else {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({"error": "failed to build tree"})),
        )
            .into_response();
    };

    let roots: Vec<Value> = tree.roots.iter().map(tree_node_to_web_json).collect();
    let unclassified_notes: Vec<Value> = tree
        .unclassified_notes
        .iter()
        .map(tree_note_brief_to_web_json)
        .collect();

    Json(serde_json::json!({
        "version": tree.taxonomy_version,
        "taxonomy_version": tree.taxonomy_version,
        "total_notes": tree.total_notes,
        "unclassified_count": tree.unclassified_count,
        "unclassified_notes": unclassified_notes,
        "roots": roots,
    }))
    .into_response()
}

pub async fn get_folders(
    State(state): State<Arc<AppState>>,
    axum::Extension(session): axum::Extension<SessionContext>,
) -> Response {
    if !session.is_owner {
        return auth_required_response();
    }
    let scope = scope_for(&session);
    match build_folder_tree(&state.db, &state.config.vault_dir, &scope) {
        Ok(resp) => Json(resp).into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({"error": err.to_string()})),
        )
            .into_response(),
    }
}

#[derive(Deserialize)]
pub struct GraphQuery {
    pub domain: Option<String>,
}

pub async fn get_graph(
    State(state): State<Arc<AppState>>,
    axum::Extension(session): axum::Extension<SessionContext>,
    Query(q): Query<GraphQuery>,
) -> Response {
    if !session.is_owner {
        return auth_required_response();
    }
    let scope = scope_for(&session);
    let Ok(graph) = state.db.get_graph(&scope, q.domain.as_deref()) else {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({"error": "failed to load graph"})),
        )
            .into_response();
    };

    let taxonomy = state.taxonomy_snapshot();
    let colors = domain_color_map(&taxonomy);

    let nodes: Vec<Value> = graph
        .nodes
        .into_iter()
        .map(|n| {
            let domain = n
                .tree_path
                .as_deref()
                .and_then(|tp| tp.split('/').next())
                .unwrap_or("inbox")
                .to_string();
            let color = n
                .tree_path
                .as_deref()
                .and_then(|tp| colors.get(tp))
                .or_else(|| colors.get(&domain))
                .cloned();
            serde_json::json!({
                "id": n.id,
                "slug": n.slug,
                "title": n.title,
                "rel_path": n.rel_path,
                "tree_path": n.tree_path,
                "domain": domain,
                "color": color,
                "maturity": n.maturity,
                "note_type": n.note_type,
                "security_zone": n.security_zone.as_str(),
                "author_type": n.author_type,
                "degree": n.degree,
            })
        })
        .collect();

    Json(serde_json::json!({
        "nodes": nodes,
        "edges": graph.edges,
    }))
    .into_response()
}

pub async fn get_canvases(
    State(state): State<Arc<AppState>>,
    axum::Extension(session): axum::Extension<SessionContext>,
) -> Response {
    if !session.is_owner {
        return auth_required_response();
    }
    let canvas_dir = state.config.vault_dir.join("60-Canvases");
    let mut list = Vec::new();

    if canvas_dir.exists()
        && let Ok(entries) = fs::read_dir(&canvas_dir)
    {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|s| s.to_str()) != Some("canvas") {
                continue;
            }
            let Some(fname) = path.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            let rel_path = format!("60-Canvases/{fname}");
            if ZoneGatekeeper::is_vault_only_path(&rel_path) {
                continue;
            }
            let title = fname.strip_suffix(".canvas").unwrap_or(fname).to_string();
            let slug = derive_slug(&rel_path);
            let raw = fs::read_to_string(&path).unwrap_or_default();
            let parsed: Value = serde_json::from_str(&raw).unwrap_or_else(|_| serde_json::json!({}));
            let node_count = parsed
                .get("nodes")
                .and_then(|v| v.as_array())
                .map(|a| a.len())
                .unwrap_or(0);
            let edge_count = parsed
                .get("edges")
                .and_then(|v| v.as_array())
                .map(|a| a.len())
                .unwrap_or(0);

            if !session.is_owner && slug != "knowledge-tree" {
                continue;
            }

            list.push(serde_json::json!({
                "slug": slug,
                "title": title,
                "rel_path": rel_path,
                "security_zone": if slug == "knowledge-tree" { "public" } else { "private" },
                "node_count": node_count,
                "edge_count": edge_count,
            }));
        }
    }

    list.sort_by(|a, b| {
        a.get("title")
            .and_then(|v| v.as_str())
            .cmp(&b.get("title").and_then(|v| v.as_str()))
    });

    Json(serde_json::json!({ "canvases": list })).into_response()
}

pub async fn get_canvas_by_slug(
    State(state): State<Arc<AppState>>,
    axum::Extension(session): axum::Extension<SessionContext>,
    Path(slug): Path<String>,
) -> Response {
    if !session.is_owner {
        return auth_required_response();
    }

    let canvas_dir = state.config.vault_dir.join("60-Canvases");
    if let Ok(entries) = fs::read_dir(&canvas_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|s| s.to_str()) != Some("canvas") {
                continue;
            }
            let Some(fname) = path.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            let rel_path = format!("60-Canvases/{fname}");
            if derive_slug(&rel_path) == slug
                && let Ok(raw) = fs::read_to_string(&path)
                && let Ok(doc) = serde_json::from_str::<Value>(&raw)
            {
                let title = fname.strip_suffix(".canvas").unwrap_or(fname);
                let mut nodes = doc
                    .get("nodes")
                    .and_then(|v| v.as_array())
                    .cloned()
                    .unwrap_or_default();
                // Enrich `file` nodes with clickable `slug` for brain-web
                for node in &mut nodes {
                    if let Some(file_rel) = node.get("file").and_then(|v| v.as_str())
                        && let Ok(Some(rec)) = state.db.get_note_by_path(file_rel, &AccessScope::Owner)
                    {
                        node["slug"] = Value::String(rec.slug);
                    }
                }
                let edges = doc
                    .get("edges")
                    .and_then(|v| v.as_array())
                    .cloned()
                    .unwrap_or_default();
                return Json(serde_json::json!({
                    "slug": slug,
                    "title": title,
                    "rel_path": rel_path,
                    "nodes": nodes,
                    "edges": edges,
                }))
                .into_response();
            }
        }
    }

    // Fallback: locate any accessible `.canvas` file anywhere in the vault by slug
    let scope = scope_for(&session);
    for item in collect_vault_canvases(&state.config.vault_dir, &scope) {
        if item.slug == slug {
            let abs = state.config.vault_dir.join(&item.rel_path);
            if let Ok(raw) = fs::read_to_string(&abs)
                && let Ok(doc) = serde_json::from_str::<Value>(&raw)
            {
                let mut nodes = doc
                    .get("nodes")
                    .and_then(|v| v.as_array())
                    .cloned()
                    .unwrap_or_default();
                for node in &mut nodes {
                    if let Some(file_rel) = node.get("file").and_then(|v| v.as_str())
                        && let Ok(Some(rec)) =
                            state.db.get_note_by_path(file_rel, &AccessScope::Owner)
                    {
                        node["slug"] = Value::String(rec.slug);
                    }
                }
                let edges = doc
                    .get("edges")
                    .and_then(|v| v.as_array())
                    .cloned()
                    .unwrap_or_default();
                return Json(serde_json::json!({
                    "slug": item.slug,
                    "title": item.title,
                    "rel_path": item.rel_path,
                    "nodes": nodes,
                    "edges": edges,
                }))
                .into_response();
            }
        }
    }

    zero_leak_not_found()
}

#[derive(Deserialize)]
pub struct SearchParams {
    pub q: Option<String>,
    pub mode: Option<String>,
    pub tree_path: Option<String>,
    pub limit: Option<usize>,
}

pub async fn get_search(
    State(state): State<Arc<AppState>>,
    axum::Extension(session): axum::Extension<SessionContext>,
    Query(params): Query<SearchParams>,
) -> Response {
    if !session.is_owner {
        return auth_required_response();
    }
    let q_str = params.q.unwrap_or_default();
    if q_str.trim().is_empty() {
        return Json(serde_json::json!({ "hits": [] })).into_response();
    }

    let mode = match params
        .mode
        .as_deref()
        .unwrap_or("hybrid")
        .to_ascii_lowercase()
        .as_str()
    {
        "lexical" | "fts" => SearchMode::Lexical,
        "semantic" | "vector" => SearchMode::Semantic,
        _ => SearchMode::Hybrid,
    };

    let scope = scope_for(&session);
    let query = SearchQuery {
        query: q_str,
        mode,
        tree_path: params.tree_path.filter(|s| !s.trim().is_empty()),
        limit: params.limit.unwrap_or(20).clamp(1, 100),
        query_embedding: None,
    };

    match state.db.hybrid_search(&query, &scope) {
        Ok(hits) => {
            let formatted: Vec<Value> = hits
                .into_iter()
                .map(|h| {
                    let match_type = match (h.lexical_rank, h.semantic_rank) {
                        (Some(_), Some(_)) => "hybrid",
                        (Some(_), None) => "fts",
                        (None, Some(_)) => "vector",
                        _ => "hybrid",
                    };
                    serde_json::json!({
                        "id": h.note_id,
                        "note_id": h.note_id,
                        "slug": h.slug,
                        "title": h.title,
                        "rel_path": h.rel_path,
                        "tree_path": h.tree_path,
                        "security_zone": h.security_zone.as_str(),
                        "note_type": h.note_type,
                        "maturity": h.maturity,
                        "snippet": h.snippet,
                        "score": h.score,
                        "match_type": match_type,
                    })
                })
                .collect();
            Json(serde_json::json!({ "hits": formatted })).into_response()
        }
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({"error": err.to_string()})),
        )
            .into_response(),
    }
}

pub async fn get_asset(
    State(state): State<Arc<AppState>>,
    axum::Extension(session): axum::Extension<SessionContext>,
    Path(asset_path): Path<String>,
) -> Response {
    if !session.is_owner {
        return auth_required_response();
    }
    let Ok(clean) = brain_core::SyncStore::sanitize_rel_path(&asset_path) else {
        return zero_leak_not_found();
    };
    if ZoneGatekeeper::is_vault_only_path(&clean) || clean.ends_with(".md") {
        return zero_leak_not_found();
    }

    let candidates = [
        state.config.vault_dir.join("_system/assets").join(&clean),
        state.config.vault_dir.join(&clean),
    ];

    for abs in candidates {
        if abs.is_file()
            && let Ok(bytes) = fs::read(&abs)
        {
            let mime = mime_guess::from_path(&abs).first_or_octet_stream();
            let mut resp = (StatusCode::OK, bytes).into_response();
            resp.headers_mut().insert(
                header::CONTENT_TYPE,
                HeaderValue::from_str(mime.as_ref())
                    .unwrap_or_else(|_| HeaderValue::from_static("application/octet-stream")),
            );
            return resp;
        }
    }

    zero_leak_not_found()
}

pub async fn get_events_sse(
    State(state): State<Arc<AppState>>,
    axum::Extension(session): axum::Extension<SessionContext>,
) -> Response {
    if !session.is_owner {
        return auth_required_response();
    }
    let rx = state.events_tx.subscribe();
    let stream: std::pin::Pin<Box<dyn Stream<Item = Result<Event, Infallible>> + Send>> =
        Box::pin(BroadcastStream::new(rx).filter_map(move |msg| {
            let env = msg.ok()?;
            let data = if env.event_type == "device_sync_updated" {
                let device = env.payload.get("device").cloned().unwrap_or(Value::Null);
                serde_json::json!({
                    "type": env.event_type,
                    "timestamp": env.timestamp,
                    "device": device,
                    "payload": env.payload,
                })
                .to_string()
            } else if env.event_type == "vault_batch_deleted" {
                serde_json::json!({
                    "type": env.event_type,
                    "paths": env.payload.get("paths").cloned().unwrap_or_else(|| serde_json::json!([])),
                    "folder_path": env.payload.get("folder_path").cloned().unwrap_or(Value::Null),
                    "trashed_count": env.payload.get("trashed_count").cloned().unwrap_or_else(|| serde_json::json!(0)),
                    "trash_count": env.payload.get("trash_count").cloned().unwrap_or_else(|| serde_json::json!(0)),
                    "timestamp": env.timestamp,
                    "payload": env.payload,
                })
                .to_string()
            } else {
                serde_json::json!({
                    "type": env.event_type,
                    "timestamp": env.timestamp,
                    "payload": env.payload,
                })
                .to_string()
            };
            Some(Ok(Event::default()
                .id(env.id)
                .event(env.event_type)
                .data(data)))
        }));

    Sse::new(stream)
        .keep_alive(
            KeepAlive::new()
                .interval(Duration::from_secs(20))
                .text("ping"),
        )
        .into_response()
}

// --- Owner Studio Endpoints (STRICT 404 when !session.is_owner) ---

pub async fn studio_get_triage(
    State(state): State<Arc<AppState>>,
    axum::Extension(session): axum::Extension<SessionContext>,
) -> Response {
    if !session.is_owner {
        return zero_leak_not_found();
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

pub fn format_triage_items(
    state: &AppState,
    items: Vec<brain_core::db::TriageItem>,
) -> Vec<Value> {
    items
        .into_iter()
        .map(|t| {
            let candidates_raw: Vec<Value> =
                serde_json::from_str(&t.top_candidates_json).unwrap_or_default();
            let top_candidates: Vec<Value> = candidates_raw
                .into_iter()
                .map(|c| {
                    let lbl = c
                        .get("label")
                        .or_else(|| c.get("tree_path"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    let prob = c
                        .get("probability")
                        .and_then(|v| v.as_f64())
                        .unwrap_or(0.0);
                    serde_json::json!({
                        "tree_path": lbl,
                        "label": lbl,
                        "probability": prob,
                    })
                })
                .collect();
            let excerpt = state
                .store
                .read_raw_file(&t.rel_path)
                .ok()
                .map(|raw| {
                    let p = parse_frontmatter(&raw);
                    p.body.chars().take(240).collect::<String>()
                });
            serde_json::json!({
                "id": t.id,
                "note_id": t.note_id,
                "slug": t.note_slug,
                "title": t.note_title,
                "rel_path": t.rel_path,
                "excerpt": excerpt,
                "suggested_path": t.suggested_path,
                "confidence": t.confidence,
                "top_candidates": top_candidates,
                "top_candidates_json": t.top_candidates_json,
                "sensitive_prob": t.sensitive_prob,
                "public_prob": t.public_prob,
                "maturity_score": t.maturity_score,
                "status": t.status,
                "created_at": t.created_at,
                "resolved_at": t.resolved_at,
            })
        })
        .collect()
}

#[derive(Deserialize)]
pub struct TriageDecisionPayload {
    pub id: i64,
    #[serde(default)]
    pub action: String,
    #[serde(default)]
    pub tree_path: Option<String>,
    #[serde(default)]
    pub lock: Option<bool>,
}

pub async fn studio_post_triage(
    State(state): State<Arc<AppState>>,
    axum::Extension(session): axum::Extension<SessionContext>,
    Json(payload): Json<TriageDecisionPayload>,
) -> Response {
    if !session.is_owner {
        return zero_leak_not_found();
    }
    execute_triage_decision(
        &state,
        payload.id,
        &payload.action,
        payload.tree_path.as_deref(),
        payload.lock.unwrap_or(false),
    )
}

pub fn execute_triage_decision(
    state: &AppState,
    triage_id: i64,
    raw_action: &str,
    tree_path: Option<&str>,
    lock: bool,
) -> Response {
    let (norm_action, eff_lock) = match raw_action.trim().to_ascii_lowercase().as_str() {
        "lock" => ("APPROVE", true),
        "approve" | "approved" => ("APPROVE", lock),
        "override" | "overridden" => ("OVERRIDE", true),
        "dismiss" | "dismissed" => ("DISMISS", lock),
        other => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({"error": format!("invalid triage action: {other}")})),
            )
                .into_response();
        }
    };

    let item_before = state.db.get_triage_item(triage_id).ok().flatten();
    let taxonomy = state.taxonomy_snapshot();
    match apply_triage_decision(&state.store, &taxonomy, triage_id, norm_action, tree_path, eff_lock)
    {
        Ok(final_rel_path) => {
            if let Some(item) = item_before {
                let chosen = tree_path
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or(&item.suggested_path)
                    .to_string();
                state.emit_domain_event(DomainEvent::TriageDecisionRecorded {
                    note_id: item.note_id,
                    decision: norm_action.to_string(),
                    tree_path: chosen,
                });
            }
            let _ = state.tree_tx.send(format!("triage:{triage_id}"));
            let _ = state
                .git_tx
                .send((Actor::Web, format!("triage {norm_action} -> {final_rel_path}")));
            state.broadcast_alert("triage", Some(format!("Triage #{triage_id} {norm_action}")), None);
            Json(serde_json::json!({
                "ok": true,
                "final_rel_path": final_rel_path,
                "action": norm_action,
            }))
            .into_response()
        }
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({"error": err.to_string()})),
        )
            .into_response(),
    }
}

pub async fn studio_post_jev_classify(
    State(state): State<Arc<AppState>>,
    axum::Extension(session): axum::Extension<SessionContext>,
    Path(id): Path<String>,
) -> Response {
    if !session.is_owner {
        return zero_leak_not_found();
    }
    execute_jev_classify(&state, &id, None).await
}

pub async fn execute_jev_classify(
    state: &AppState,
    id_or_slug: &str,
    fallback_rel_path: Option<&str>,
) -> Response {
    let target = state
        .resolve_note_flexible(id_or_slug, &AccessScope::Owner)
        .ok()
        .flatten()
        .or_else(|| {
            fallback_rel_path.and_then(|rp| {
                state
                    .db
                    .get_note_by_path(rp, &AccessScope::Owner)
                    .ok()
                    .flatten()
            })
        });

    let Some(note) = target else {
        return zero_leak_not_found();
    };

    let taxonomy = state.taxonomy_snapshot();
    match state
        .jev
        .classify_and_route(&state.store, &taxonomy, &note.id)
        .await
    {
        Ok((judgment, decision)) => {
            let (auto_filed, new_path) = match &decision {
                JevDecision::AutoFiled { new_rel_path, .. } => (true, new_rel_path.clone()),
                _ => (false, note.rel_path.clone()),
            };

            state.emit_domain_event(DomainEvent::JevClassificationCompleted {
                note_id: note.id.clone(),
                suggested_path: judgment.primary_choice.label.clone(),
                confidence: judgment.primary_choice.confidence,
                auto_filed,
            });

            if auto_filed {
                let _ = state.tree_tx.send(format!("jev:{new_path}"));
                let _ = state.git_tx.send((
                    Actor::Jev,
                    format!(
                        "file {} -> {} (conf={:.2})",
                        note.slug, judgment.primary_choice.label, judgment.primary_choice.confidence
                    ),
                ));
                if let Ok(content) = state.store.read_raw_file(&new_path) {
                    let sha = sha256_hex(content.as_bytes());
                    let seq = state.db.latest_sync_seq().unwrap_or(0);
                    state.broadcast_delta(
                        seq,
                        if new_path != note.rel_path { "rename" } else { "upsert" },
                        &new_path,
                        if new_path != note.rel_path {
                            Some(note.rel_path.clone())
                        } else {
                            None
                        },
                        Some(sha),
                        Some(content),
                        &Actor::Jev.as_tag(),
                        None,
                    );
                }
            } else {
                state.broadcast_alert(
                    "triage",
                    Some(format!("Note `{}` queued for Jev triage", note.title)),
                    None,
                );
            }

            Json(serde_json::json!({
                "note_id": note.id,
                "rel_path": new_path,
                "suggested_path": judgment.primary_choice.label,
                "confidence": judgment.primary_choice.confidence,
                "note_type": judgment.note_type_choice.label,
                "maturity_score": judgment.maturity_score.mean,
                "sensitive_prob": judgment.is_sensitive_candidate,
                "public_prob": judgment.suggest_public,
                "auto_filed": auto_filed,
                "top_candidates": judgment.primary_choice.top_k,
                "decision": decision,
            }))
            .into_response()
        }
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({"error": err.to_string()})),
        )
            .into_response(),
    }
}

pub async fn studio_get_proposals(
    State(state): State<Arc<AppState>>,
    axum::Extension(session): axum::Extension<SessionContext>,
) -> Response {
    if !session.is_owner {
        return zero_leak_not_found();
    }
    match state.db.list_staged_proposals(None) {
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

pub fn format_proposals(items: Vec<brain_core::db::StagedProposal>) -> Vec<Value> {
    items
        .into_iter()
        .map(|p| {
            serde_json::json!({
                "id": p.id,
                "agent_id": p.agent_id,
                "target_note_id": p.target_note_id,
                "target_slug": p.target_slug,
                "target_title": p.target_title,
                "target_path": p.target_rel_path,
                "target_rel_path": p.target_rel_path,
                "base_sha256": p.base_sha256,
                "unified_diff": p.unified_diff,
                "rationale": p.rationale,
                "status": p.status,
                "created_at": p.created_at,
                "resolved_at": p.resolved_at,
            })
        })
        .collect()
}

#[derive(Deserialize)]
pub struct ProposalDecisionPayload {
    pub id: String,
    #[serde(default)]
    pub decision: Option<String>,
    #[serde(default)]
    pub action: Option<String>,
}

pub async fn studio_post_proposals(
    State(state): State<Arc<AppState>>,
    axum::Extension(session): axum::Extension<SessionContext>,
    Json(payload): Json<ProposalDecisionPayload>,
) -> Response {
    if !session.is_owner {
        return zero_leak_not_found();
    }
    let decision = payload
        .decision
        .as_deref()
        .or(payload.action.as_deref())
        .unwrap_or("");
    execute_proposal_decision(&state, &payload.id, decision)
}

pub fn execute_proposal_decision(state: &AppState, proposal_id: &str, decision: &str) -> Response {
    let Ok(Some(proposal)) = state.db.get_staged_proposal(proposal_id) else {
        return zero_leak_not_found();
    };

    match decision.trim().to_ascii_lowercase().as_str() {
        "reject" | "rejected" => {
            if let Err(err) = state.db.update_proposal_status(proposal_id, "REJECTED") {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(serde_json::json!({"error": err.to_string()})),
                )
                    .into_response();
            }
            state.broadcast_alert("proposal", Some(format!("Proposal {proposal_id} rejected")), None);
            Json(serde_json::json!({"ok": true, "status": "REJECTED"})).into_response()
        }
        "approve" | "approved" => {
            let Ok(current_raw) = state.store.read_raw_file(&proposal.target_rel_path) else {
                return zero_leak_not_found();
            };
            let current_sha = sha256_hex(current_raw.as_bytes());
            if current_sha != proposal.base_sha256 {
                let _ = state.db.update_proposal_status(proposal_id, "STALE");
                return (
                    StatusCode::CONFLICT,
                    Json(serde_json::json!({
                        "error": "target note changed since proposal was created; marked STALE",
                        "status": "STALE"
                    })),
                )
                    .into_response();
            }

            let patched = match apply_unified_diff(&current_raw, &proposal.unified_diff) {
                Ok(p) => p,
                Err(err) => {
                    return (
                        StatusCode::CONFLICT,
                        Json(serde_json::json!({"error": format!("failed to apply diff: {err}")})),
                    )
                        .into_response();
                }
            };

            let actor = Actor::Agent(format!("{}+approved-by(owner)", proposal.agent_id));
            let outcome = match state.store.write_note_atomic(WriteRequest {
                rel_path: proposal.target_rel_path.clone(),
                content: patched.clone(),
                base_sha256: Some(current_sha),
                actor: actor.clone(),
                ensure_id: true,
            }) {
                Ok(o) => o,
                Err(err) => {
                    return (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        Json(serde_json::json!({"error": err.to_string()})),
                    )
                        .into_response();
                }
            };

            let _ = state.db.update_proposal_status(proposal_id, "APPROVED");
            let zone = outcome
                .zone_eval
                .as_ref()
                .map(|z| z.zone)
                .unwrap_or(SecurityZone::Private);
            state.notify_note_upsert(
                &outcome.rel_path,
                &outcome.content_sha256,
                Some(patched),
                outcome.sync_seq,
                &actor,
                Some(&proposal.target_note_id),
                zone,
                None,
                outcome.conflict_fork_path.as_deref(),
            );
            state.emit_domain_event(DomainEvent::AgentProposalApproved {
                proposal_id: proposal.id.clone(),
                agent_id: proposal.agent_id.clone(),
                target_note_id: proposal.target_note_id.clone(),
            });
            state.broadcast_alert(
                "proposal",
                Some(format!("Approved proposal from {}", proposal.agent_id)),
                None,
            );
            Json(serde_json::json!({
                "ok": true,
                "status": "APPROVED",
                "sync_seq": outcome.sync_seq,
                "content_sha256": outcome.content_sha256,
            }))
            .into_response()
        }
        other => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({"error": format!("invalid proposal decision: {other}")})),
        )
            .into_response(),
    }
}

pub async fn studio_get_conflicts(
    State(state): State<Arc<AppState>>,
    axum::Extension(session): axum::Extension<SessionContext>,
) -> Response {
    if !session.is_owner {
        return zero_leak_not_found();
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

pub fn format_conflicts(
    state: &AppState,
    items: Vec<brain_core::db::ConflictForkRecord>,
) -> Vec<Value> {
    items
        .into_iter()
        .map(|c| {
            let main_content = state.store.read_raw_file(&c.original_path).unwrap_or_default();
            let fork_content = state.store.read_raw_file(&c.fork_path).unwrap_or_default();
            let main_sha256 = sha256_hex(main_content.as_bytes());
            let note = state
                .db
                .get_note_by_path(&c.original_path, &AccessScope::Owner)
                .ok()
                .flatten();
            serde_json::json!({
                "id": c.id,
                "note_id": c.note_id,
                "slug": note.as_ref().map(|n| n.slug.clone()).unwrap_or_else(|| derive_slug(&c.original_path)),
                "title": note.as_ref().map(|n| n.title.clone()).unwrap_or_else(|| c.original_path.clone()),
                "original_path": c.original_path,
                "fork_path": c.fork_path,
                "losing_actor": c.losing_actor,
                "main_content": main_content,
                "fork_content": fork_content,
                "main_sha256": main_sha256,
                "created_at": c.created_at,
                "resolved_at": c.resolved_at,
            })
        })
        .collect()
}

#[derive(Deserialize)]
pub struct ResolveConflictPayload {
    pub id: i64,
    pub resolution: String,
    #[serde(default)]
    pub merged_content: Option<String>,
}

pub async fn studio_post_conflicts(
    State(state): State<Arc<AppState>>,
    axum::Extension(session): axum::Extension<SessionContext>,
    Json(payload): Json<ResolveConflictPayload>,
) -> Response {
    if !session.is_owner {
        return zero_leak_not_found();
    }
    execute_conflict_resolution(
        &state,
        payload.id,
        &payload.resolution,
        payload.merged_content.as_deref(),
    )
}

pub fn execute_conflict_resolution(
    state: &AppState,
    conflict_id: i64,
    resolution: &str,
    merged_content: Option<&str>,
) -> Response {
    let Ok(Some(conflict)) = state.db.get_conflict_fork(conflict_id) else {
        return zero_leak_not_found();
    };

    match resolution.trim().to_ascii_lowercase().as_str() {
        "keep_main" => {}
        "keep_fork" => {
            let Ok(fork_md) = state.store.read_raw_file(&conflict.fork_path) else {
                return (
                    StatusCode::NOT_FOUND,
                    Json(serde_json::json!({"error": "conflict fork file missing"})),
                )
                    .into_response();
            };
            match state.store.write_note_atomic(WriteRequest {
                rel_path: conflict.original_path.clone(),
                content: fork_md.clone(),
                base_sha256: None,
                actor: Actor::Web,
                ensure_id: true,
            }) {
                Ok(out) => {
                    let zone = out
                        .zone_eval
                        .as_ref()
                        .map(|z| z.zone)
                        .unwrap_or(SecurityZone::Private);
                    state.notify_note_upsert(
                        &out.rel_path,
                        &out.content_sha256,
                        Some(fork_md),
                        out.sync_seq,
                        &Actor::Web,
                        out.note_id.as_deref(),
                        zone,
                        None,
                        None,
                    );
                }
                Err(err) => {
                    return (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        Json(serde_json::json!({"error": err.to_string()})),
                    )
                        .into_response();
                }
            }
        }
        "custom_merge" => {
            let Some(merged) = merged_content else {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({"error": "merged_content required for custom_merge"})),
                )
                    .into_response();
            };
            match state.store.write_note_atomic(WriteRequest {
                rel_path: conflict.original_path.clone(),
                content: merged.to_string(),
                base_sha256: None,
                actor: Actor::Web,
                ensure_id: true,
            }) {
                Ok(out) => {
                    let zone = out
                        .zone_eval
                        .as_ref()
                        .map(|z| z.zone)
                        .unwrap_or(SecurityZone::Private);
                    state.notify_note_upsert(
                        &out.rel_path,
                        &out.content_sha256,
                        Some(merged.to_string()),
                        out.sync_seq,
                        &Actor::Web,
                        out.note_id.as_deref(),
                        zone,
                        None,
                        None,
                    );
                }
                Err(err) => {
                    return (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        Json(serde_json::json!({"error": err.to_string()})),
                    )
                        .into_response();
                }
            }
        }
        other => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({"error": format!("invalid resolution: {other}")})),
            )
                .into_response();
        }
    }

    if let Ok(Some(del_seq)) = state.store.delete_note(&conflict.fork_path, &Actor::Web) {
        state.notify_note_delete(&conflict.fork_path, del_seq, &Actor::Web, None);
    }
    let _ = state.db.resolve_conflict_fork(conflict_id);
    state.broadcast_alert(
        "conflict",
        Some(format!("Resolved conflict #{conflict_id} ({resolution})")),
        None,
    );

    Json(serde_json::json!({
        "ok": true,
        "resolution": resolution,
    }))
    .into_response()
}

pub async fn studio_get_activity(
    State(state): State<Arc<AppState>>,
    axum::Extension(session): axum::Extension<SessionContext>,
) -> Response {
    if !session.is_owner {
        return zero_leak_not_found();
    }
    let audit_raw = state
        .db
        .list_recent_activity(None, None, 100)
        .unwrap_or_default();
    let audit_log: Vec<Value> = audit_raw
        .into_iter()
        .map(|a| {
            let meta: Option<Value> = a
                .metadata_json
                .as_deref()
                .and_then(|s| serde_json::from_str(s).ok());
            serde_json::json!({
                "id": a.id,
                "agent_id": a.agent_id,
                "action": a.action,
                "target_path": a.target_path,
                "metadata": meta,
                "created_at": a.created_at,
            })
        })
        .collect();

    let commits = state.git.recent_commits(30).await.unwrap_or_default();
    let stats = state.db.get_dashboard_stats().ok();

    Json(serde_json::json!({
        "audit_log": audit_log,
        "commits": commits,
        "counts": stats.map(|s| serde_json::json!({
            "inbox": s.inbox_count,
            "triage_pending": s.pending_triage,
            "proposals_open": s.open_proposals,
            "conflicts_open": s.unresolved_conflicts,
        })),
    }))
    .into_response()
}

#[derive(Deserialize)]
pub struct GitRevertPayload {
    pub sha: String,
}

pub async fn studio_post_git_revert(
    State(state): State<Arc<AppState>>,
    axum::Extension(session): axum::Extension<SessionContext>,
    Json(payload): Json<GitRevertPayload>,
) -> Response {
    if !session.is_owner {
        return zero_leak_not_found();
    }
    match state.git.revert_commit(&payload.sha).await {
        Ok(new_head) => {
            let _ = state.store.reindex_vault();
            state.emit_domain_event(DomainEvent::KnowledgeTreeMutated {
                reason: format!("git_revert:{}", payload.sha),
            });
            let _ = state.tree_tx.send("git_revert".to_string());
            Json(serde_json::json!({
                "ok": true,
                "new_head_sha": new_head,
            }))
            .into_response()
        }
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({"error": err.to_string()})),
        )
            .into_response(),
    }
}

// --- Full Online Note CRUD & Bulk Operations (ADR-0016 — 401 when unauthenticated) ---

#[derive(Deserialize)]
pub struct RenameNotePayload {
    pub new_rel_path: String,
}

pub async fn patch_rename_note(
    State(state): State<Arc<AppState>>,
    axum::Extension(session): axum::Extension<SessionContext>,
    Path(slug): Path<String>,
    Json(payload): Json<RenameNotePayload>,
) -> Response {
    if !session.is_owner {
        return auth_required_response();
    }

    let Ok(Some(existing)) = state.resolve_note_flexible(&slug, &AccessScope::Owner) else {
        return zero_leak_not_found();
    };

    match state
        .store
        .rename_or_move_note(&existing.rel_path, &payload.new_rel_path, &Actor::Web)
    {
        Ok(outcome) => {
            let new_slug = outcome.note.as_ref().map(|n| n.slug.clone());
            let content = state.store.read_raw_file(&outcome.new_rel_path).ok();
            let sha = content
                .as_deref()
                .map(|c| sha256_hex(c.as_bytes()));
            state.broadcast_delta(
                outcome.sync_seq,
                "rename",
                &outcome.new_rel_path,
                Some(outcome.old_rel_path.clone()),
                sha,
                content,
                &Actor::Web.as_tag(),
                None,
            );
            state.emit_note_changed(
                &outcome.new_rel_path,
                Some(&outcome.old_rel_path),
                new_slug.as_deref(),
                outcome.sync_seq,
                &Actor::Web.as_tag(),
            );
            state.emit_domain_event(DomainEvent::KnowledgeTreeMutated {
                reason: format!("rename:{}->{}", outcome.old_rel_path, outcome.new_rel_path),
            });
            let _ = state.git_tx.send((
                Actor::Web,
                format!("rename {} -> {}", outcome.old_rel_path, outcome.new_rel_path),
            ));
            let _ = state.tree_tx.send(format!("rename:{}", outcome.new_rel_path));

            let note_detail = outcome
                .note
                .as_ref()
                .map(|rec| build_note_detail_json(&state, rec, true));

            Json(serde_json::json!({
                "ok": true,
                "old_rel_path": outcome.old_rel_path,
                "new_rel_path": outcome.new_rel_path,
                "rewritten_links_count": outcome.rewritten_links_count,
                "sync_seq": outcome.sync_seq,
                "note": note_detail,
            }))
            .into_response()
        }
        Err(BrainError::Conflict(msg)) => (
            StatusCode::CONFLICT,
            Json(serde_json::json!({"error": msg})),
        )
            .into_response(),
        Err(BrainError::NotFound(_)) => zero_leak_not_found(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({"error": err.to_string()})),
        )
            .into_response(),
    }
}

#[derive(Deserialize, Default)]
pub struct DeleteNoteQuery {
    pub reason: Option<String>,
}

#[derive(Deserialize, Default)]
pub struct DeleteNoteBody {
    pub reason: Option<String>,
}

pub async fn delete_note_by_slug(
    State(state): State<Arc<AppState>>,
    axum::Extension(session): axum::Extension<SessionContext>,
    Path(slug): Path<String>,
    Query(q): Query<DeleteNoteQuery>,
    body: Option<Json<DeleteNoteBody>>,
) -> Response {
    if !session.is_owner {
        return auth_required_response();
    }

    let reason = body
        .and_then(|Json(b)| b.reason)
        .or(q.reason)
        .unwrap_or_else(|| "manual".to_string());

    let state_bg = Arc::clone(&state);
    let task_res = tokio::task::spawn_blocking(move || {
        let Some(existing) = state_bg.resolve_note_flexible(&slug, &AccessScope::Owner)? else {
            return Err(BrainError::NotFound(slug));
        };
        let outcome = state_bg
            .store
            .soft_delete_path(&existing.rel_path, &Actor::Web, &reason)?;
        let trash_count = state_bg.db.count_trashed_items().unwrap_or(0);
        Ok((outcome, trash_count))
    })
    .await;

    match task_res {
        Ok(Ok((outcome, trash_count))) => {
            state.broadcast_delta(
                outcome.sync_seq,
                "delete",
                &outcome.trashed_item.original_rel_path,
                None,
                None,
                None,
                &Actor::Web.as_tag(),
                None,
            );
            state.emit_note_deleted(
                &outcome.trashed_item.original_rel_path,
                outcome.sync_seq,
                &Actor::Web.as_tag(),
                Some(&outcome.trashed_item.id),
            );
            state.emit_domain_event(DomainEvent::KnowledgeTreeMutated {
                reason: format!("trash:{}", outcome.trashed_item.original_rel_path),
            });
            let _ = state.git_tx.send((
                Actor::Human(String::new()),
                format!("trash {}", outcome.trashed_item.original_rel_path),
            ));
            let _ = state
                .tree_tx
                .send(format!("trash:{}", outcome.trashed_item.original_rel_path));

            Json(serde_json::json!({
                "ok": true,
                "deleted_rel_path": outcome.trashed_item.original_rel_path,
                "sync_seq": outcome.sync_seq,
                "trashed_item": outcome.trashed_item,
                "trash_count": trash_count,
            }))
            .into_response()
        }
        Ok(Err(BrainError::NotFound(_))) => zero_leak_not_found(),
        Ok(Err(err)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({"error": err.to_string()})),
        )
            .into_response(),
        Err(join_err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({"error": format!("blocking task failed: {join_err}")})),
        )
            .into_response(),
    }
}

#[derive(Deserialize)]
pub struct BulkTrashPayload {
    pub paths: Vec<String>,
    #[serde(default)]
    pub reason: Option<String>,
}

pub async fn post_bulk_trash(
    State(state): State<Arc<AppState>>,
    axum::Extension(session): axum::Extension<SessionContext>,
    Json(payload): Json<BulkTrashPayload>,
) -> Response {
    if !session.is_owner {
        return auth_required_response();
    }

    let reason = payload
        .reason
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("bulk_trash")
        .to_string();
    let paths = payload.paths;

    let state_bg = Arc::clone(&state);
    let task_res = tokio::task::spawn_blocking(move || {
        let outcome = state_bg
            .store
            .soft_delete_paths_batch(&paths, &Actor::Web, &reason)?;
        let trash_count = state_bg.db.count_trashed_items().unwrap_or(0);
        Ok::<_, BrainError>((outcome, trash_count))
    })
    .await;

    match task_res {
        Ok(Ok((outcome, trash_count))) => {
            for (item, &seq) in outcome
                .trashed_items
                .iter()
                .zip(outcome.trashed_sync_seqs.iter())
            {
                state.broadcast_delta(
                    seq,
                    "delete",
                    &item.original_rel_path,
                    None,
                    None,
                    None,
                    &Actor::Web.as_tag(),
                    None,
                );
            }

            if !outcome.trashed_items.is_empty() {
                let n = outcome.trashed_items.len();
                let deleted_paths: Vec<String> = outcome
                    .trashed_items
                    .iter()
                    .map(|i| i.original_rel_path.clone())
                    .collect();
                state.emit_vault_batch_deleted(deleted_paths, None, n, trash_count);
                let _ = state.git_tx.send((
                    Actor::Human(String::new()),
                    format!("trash {n} item(s)"),
                ));
                let _ = state.tree_tx.send(format!("bulk_trash:{n}"));
            }

            Json(serde_json::json!({
                "ok": true,
                "trashed_count": outcome.trashed_items.len(),
                "trash_count": trash_count,
                "trashed_items": outcome.trashed_items,
                "failed": outcome.failed,
            }))
            .into_response()
        }
        Ok(Err(err)) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({"error": err.to_string()})),
        )
            .into_response(),
        Err(join_err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({"error": format!("blocking task failed: {join_err}")})),
        )
            .into_response(),
    }
}

#[derive(Deserialize)]
pub struct BulkMovePayload {
    pub paths: Vec<String>,
    pub target_dir: String,
}

pub async fn post_bulk_move(
    State(state): State<Arc<AppState>>,
    axum::Extension(session): axum::Extension<SessionContext>,
    Json(payload): Json<BulkMovePayload>,
) -> Response {
    if !session.is_owner {
        return auth_required_response();
    }

    let raw_target = payload.target_dir.replace('\\', "/");
    let trimmed_target = raw_target.trim().trim_matches('/');
    let clean_dir = if trimmed_target.is_empty() {
        String::new()
    } else {
        match SyncStore::sanitize_rel_path(trimmed_target) {
            Ok(d) => {
                if ZoneGatekeeper::is_vault_only_path(&d)
                    || ZoneGatekeeper::is_protected_system_path(&d, false)
                {
                    return (
                        StatusCode::BAD_REQUEST,
                        Json(serde_json::json!({
                            "error": format!("target_dir is blocked or protected: {d}")
                        })),
                    )
                        .into_response();
                }
                d
            }
            Err(err) => {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({"error": err.to_string()})),
                )
                    .into_response();
            }
        }
    };

    let mut moved = Vec::new();
    let mut failed = Vec::new();

    for path in payload.paths {
        let clean_src = match SyncStore::sanitize_rel_path(&path) {
            Ok(p) => p,
            Err(err) => {
                failed.push(serde_json::json!({
                    "path": path,
                    "error": err.to_string(),
                }));
                continue;
            }
        };
        let file_name = clean_src.rsplit('/').next().unwrap_or(&clean_src);
        let new_rel = if clean_dir.is_empty() {
            file_name.to_string()
        } else {
            format!("{clean_dir}/{file_name}")
        };

        match state
            .store
            .rename_or_move_note(&clean_src, &new_rel, &Actor::Web)
        {
            Ok(outcome) => {
                let slug = outcome
                    .note
                    .as_ref()
                    .map(|n| n.slug.clone())
                    .unwrap_or_else(|| derive_slug(&outcome.new_rel_path));
                let content = state.store.read_raw_file(&outcome.new_rel_path).ok();
                let sha = content.as_deref().map(|c| sha256_hex(c.as_bytes()));
                state.broadcast_delta(
                    outcome.sync_seq,
                    "rename",
                    &outcome.new_rel_path,
                    Some(outcome.old_rel_path.clone()),
                    sha,
                    content,
                    &Actor::Web.as_tag(),
                    None,
                );
                state.emit_note_changed(
                    &outcome.new_rel_path,
                    Some(&outcome.old_rel_path),
                    Some(&slug),
                    outcome.sync_seq,
                    &Actor::Web.as_tag(),
                );
                moved.push(serde_json::json!({
                    "old_rel_path": outcome.old_rel_path,
                    "new_rel_path": outcome.new_rel_path,
                    "slug": slug,
                    "sync_seq": outcome.sync_seq,
                }));
            }
            Err(err) => {
                failed.push(serde_json::json!({
                    "path": path,
                    "error": err.to_string(),
                }));
            }
        }
    }

    if !moved.is_empty() {
        let n = moved.len();
        let dest_label = if clean_dir.is_empty() {
            "/"
        } else {
            clean_dir.as_str()
        };
        state.emit_domain_event(DomainEvent::KnowledgeTreeMutated {
            reason: format!("bulk_move:{n}->{dest_label}"),
        });
        let _ = state.git_tx.send((
            Actor::Human(String::new()),
            format!("move {n} item(s) -> {dest_label}"),
        ));
        let _ = state.tree_tx.send(format!("bulk_move:{n}"));
    }

    Json(serde_json::json!({
        "ok": true,
        "moved_count": moved.len(),
        "moved": moved,
        "failed": failed,
    }))
    .into_response()
}

#[derive(Deserialize)]
pub struct FolderTrashPayload {
    pub path: String,
    #[serde(default)]
    pub reason: Option<String>,
}

pub async fn post_trash_folder(
    State(state): State<Arc<AppState>>,
    axum::Extension(session): axum::Extension<SessionContext>,
    Json(payload): Json<FolderTrashPayload>,
) -> Response {
    if !session.is_owner {
        return auth_required_response();
    }

    let folder_path = payload.path;
    let reason = payload.reason;
    let state_bg = Arc::clone(&state);
    let task_res = tokio::task::spawn_blocking(move || {
        let outcome =
            state_bg
                .store
                .soft_delete_folder(&folder_path, &Actor::Web, reason.as_deref())?;
        let trash_count = state_bg.db.count_trashed_items().unwrap_or(0);
        Ok::<_, BrainError>((outcome, trash_count))
    })
    .await;

    match task_res {
        Ok(Ok((outcome, trash_count))) => {
            for (item, &seq) in outcome
                .trashed_items
                .iter()
                .zip(outcome.trashed_sync_seqs.iter())
            {
                state.broadcast_delta(
                    seq,
                    "delete",
                    &item.original_rel_path,
                    None,
                    None,
                    None,
                    &Actor::Web.as_tag(),
                    None,
                );
            }

            let deleted_paths: Vec<String> = outcome
                .trashed_items
                .iter()
                .map(|i| i.original_rel_path.clone())
                .collect();
            state.emit_vault_batch_deleted(
                deleted_paths,
                Some(outcome.folder_path.clone()),
                outcome.trashed_count,
                trash_count,
            );
            let _ = state.git_tx.send((
                Actor::Human(String::new()),
                format!(
                    "trash folder {} ({} files)",
                    outcome.folder_path, outcome.trashed_count
                ),
            ));
            let _ = state
                .tree_tx
                .send(format!("trash_folder:{}", outcome.folder_path));

            Json(serde_json::json!({
                "ok": true,
                "folder_path": outcome.folder_path,
                "trashed_count": outcome.trashed_count,
                "trash_count": trash_count,
                "removed_empty_dirs": outcome.removed_empty_dirs,
                "trashed_items": outcome.trashed_items,
            }))
            .into_response()
        }
        Ok(Err(BrainError::NotFound(_))) => zero_leak_not_found(),
        Ok(Err(err)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({"error": err.to_string()})),
        )
            .into_response(),
        Err(join_err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({"error": format!("blocking task failed: {join_err}")})),
        )
            .into_response(),
    }
}

#[derive(Deserialize)]
pub struct FolderRenamePayload {
    pub old_path: String,
    pub new_path: String,
}

pub async fn post_rename_folder(
    State(state): State<Arc<AppState>>,
    axum::Extension(session): axum::Extension<SessionContext>,
    Json(payload): Json<FolderRenamePayload>,
) -> Response {
    if !session.is_owner {
        return auth_required_response();
    }

    match state
        .store
        .rename_folder(&payload.old_path, &payload.new_path, &Actor::Web)
    {
        Ok(outcome) => {
            for entry in &outcome.moved_entries {
                let content = state.store.read_raw_file(&entry.new_rel_path).ok();
                let sha = content.as_deref().map(|c| sha256_hex(c.as_bytes())).or_else(|| {
                    fs::read(state.config.vault_dir.join(&entry.new_rel_path))
                        .ok()
                        .map(|b| sha256_hex(&b))
                });
                state.broadcast_delta(
                    entry.sync_seq,
                    "rename",
                    &entry.new_rel_path,
                    Some(entry.old_rel_path.clone()),
                    sha,
                    content,
                    &Actor::Web.as_tag(),
                    None,
                );
                state.emit_note_changed(
                    &entry.new_rel_path,
                    Some(&entry.old_rel_path),
                    entry.slug.as_deref(),
                    entry.sync_seq,
                    &Actor::Web.as_tag(),
                );
            }

            state.emit_domain_event(DomainEvent::KnowledgeTreeMutated {
                reason: format!("rename_folder:{}->{}", outcome.old_path, outcome.new_path),
            });
            let _ = state.git_tx.send((
                Actor::Human(String::new()),
                format!(
                    "rename folder {} -> {} ({} files)",
                    outcome.old_path, outcome.new_path, outcome.moved_files
                ),
            ));
            let _ = state
                .tree_tx
                .send(format!("rename_folder:{}", outcome.new_path));

            Json(serde_json::json!({
                "ok": true,
                "old_path": outcome.old_path,
                "new_path": outcome.new_path,
                "moved_files": outcome.moved_files,
                "rewritten_links_count": outcome.rewritten_links_count,
            }))
            .into_response()
        }
        Err(BrainError::Conflict(msg)) => (
            StatusCode::CONFLICT,
            Json(serde_json::json!({"error": msg})),
        )
            .into_response(),
        Err(BrainError::NotFound(_)) => zero_leak_not_found(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({"error": err.to_string()})),
        )
            .into_response(),
    }
}

// --- Owner Studio: Automated Vault Hygiene Scanner & 30-Day Trash Bin (STRICT 404 when !is_owner) ---

#[derive(Deserialize, Default)]
pub struct HygieneScanParams {
    #[serde(default)]
    pub include_jev: Option<bool>,
}

pub async fn studio_post_hygiene_scan(
    State(state): State<Arc<AppState>>,
    axum::Extension(session): axum::Extension<SessionContext>,
    Query(q): Query<HygieneScanParams>,
    body: Option<Json<HygieneScanParams>>,
) -> Response {
    if !session.is_owner {
        return zero_leak_not_found();
    }

    let include_jev = body
        .and_then(|Json(b)| b.include_jev)
        .or(q.include_jev)
        .unwrap_or(false);

    match scan_vault_hygiene(
        &state.config.vault_dir,
        &state.db,
        Some(&state.jev),
        include_jev,
    )
    .await
    {
        Ok(report) => Json(report).into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({"error": err.to_string()})),
        )
            .into_response(),
    }
}

#[derive(Deserialize)]
pub struct HygienePreviewQuery {
    pub path: String,
}

pub async fn studio_get_hygiene_preview(
    State(state): State<Arc<AppState>>,
    axum::Extension(session): axum::Extension<SessionContext>,
    Query(q): Query<HygienePreviewQuery>,
) -> Response {
    if !session.is_owner {
        return zero_leak_not_found();
    }

    match preview_vault_file(&state.config.vault_dir, &state.db, &q.path) {
        Ok(preview) => Json(preview).into_response(),
        Err(BrainError::NotFound(_)) | Err(BrainError::VaultOnlyBlocked(_)) => zero_leak_not_found(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({"error": err.to_string()})),
        )
            .into_response(),
    }
}

pub async fn studio_get_trash(
    State(state): State<Arc<AppState>>,
    axum::Extension(session): axum::Extension<SessionContext>,
) -> Response {
    if !session.is_owner {
        return zero_leak_not_found();
    }

    match state.db.list_trashed_items() {
        Ok(items) => {
            let total_bytes: usize = items.iter().map(|i| i.size_bytes).sum();
            let total_count = items.len();
            Json(serde_json::json!({
                "items": items,
                "total_count": total_count,
                "total_bytes": total_bytes,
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

pub async fn studio_post_trash_restore(
    State(state): State<Arc<AppState>>,
    axum::Extension(session): axum::Extension<SessionContext>,
    Path(id): Path<String>,
) -> Response {
    if !session.is_owner {
        return zero_leak_not_found();
    }

    let state_bg = Arc::clone(&state);
    let task_res = tokio::task::spawn_blocking(move || {
        let outcome = state_bg.store.restore_trashed_item(&id, &Actor::Web)?;
        let content = state_bg.store.read_raw_file(&outcome.restored_rel_path).ok();
        let sha = content.as_deref().map(|c| sha256_hex(c.as_bytes()));
        let trash_count = state_bg.db.count_trashed_items().unwrap_or(0);
        Ok::<_, BrainError>((outcome, content, sha, trash_count))
    })
    .await;

    match task_res {
        Ok(Ok((outcome, content, sha, trash_count))) => {
            let slug = outcome.note.as_ref().map(|n| n.slug.clone());

            state.broadcast_delta(
                outcome.sync_seq,
                "upsert",
                &outcome.restored_rel_path,
                None,
                sha,
                content,
                &Actor::Web.as_tag(),
                None,
            );
            state.emit_note_changed(
                &outcome.restored_rel_path,
                None,
                slug.as_deref(),
                outcome.sync_seq,
                &Actor::Web.as_tag(),
            );
            state.emit_domain_event(DomainEvent::KnowledgeTreeMutated {
                reason: format!("restore:{}", outcome.restored_rel_path),
            });
            let _ = state.git_tx.send((
                Actor::Web,
                format!("restore {}", outcome.restored_rel_path),
            ));
            let _ = state
                .tree_tx
                .send(format!("restore:{}", outcome.restored_rel_path));

            let note_json = outcome.note.as_ref().map(note_summary_json);
            Json(serde_json::json!({
                "ok": true,
                "id": outcome.id,
                "restored_rel_path": outcome.restored_rel_path,
                "sync_seq": outcome.sync_seq,
                "trash_count": trash_count,
                "note": note_json,
            }))
            .into_response()
        }
        Ok(Err(BrainError::NotFound(_))) => zero_leak_not_found(),
        Ok(Err(err)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({"error": err.to_string()})),
        )
            .into_response(),
        Err(join_err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({"error": format!("blocking task failed: {join_err}")})),
        )
            .into_response(),
    }
}

#[derive(Deserialize)]
pub struct BulkRestoreTrashPayload {
    pub ids: Vec<String>,
}

pub async fn studio_post_trash_bulk_restore(
    State(state): State<Arc<AppState>>,
    axum::Extension(session): axum::Extension<SessionContext>,
    Json(payload): Json<BulkRestoreTrashPayload>,
) -> Response {
    if !session.is_owner {
        return zero_leak_not_found();
    }

    let ids = payload.ids;
    let state_bg = Arc::clone(&state);
    let task_res = tokio::task::spawn_blocking(move || {
        let outcome = state_bg
            .store
            .restore_trashed_items_batch(&ids, &Actor::Web)?;
        let trash_count = state_bg.db.count_trashed_items().unwrap_or(0);
        Ok::<_, BrainError>((outcome, trash_count))
    })
    .await;

    match task_res {
        Ok(Ok((outcome, trash_count))) => {
            for item in &outcome.restored_items {
                state.broadcast_delta(
                    item.sync_seq,
                    "upsert",
                    &item.restored_rel_path,
                    None,
                    Some(item.content_sha256.clone()),
                    item.content.clone(),
                    &Actor::Web.as_tag(),
                    None,
                );
            }

            if outcome.restored_count > 0 {
                let n = outcome.restored_count;
                state.emit_domain_event(DomainEvent::KnowledgeTreeMutated {
                    reason: format!("bulk_restore:{n}"),
                });
                let _ = state.git_tx.send((
                    Actor::Web,
                    format!("restore {n} item(s)"),
                ));
                let _ = state.tree_tx.send(format!("bulk_restore:{n}"));
            }

            Json(serde_json::json!({
                "ok": true,
                "restored_count": outcome.restored_count,
                "restored_paths": outcome.restored_paths,
                "failed": outcome.failed,
                "trash_count": trash_count,
            }))
            .into_response()
        }
        Ok(Err(err)) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({"error": err.to_string()})),
        )
            .into_response(),
        Err(join_err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({"error": format!("blocking task failed: {join_err}")})),
        )
            .into_response(),
    }
}

pub async fn studio_delete_trash_item(
    State(state): State<Arc<AppState>>,
    axum::Extension(session): axum::Extension<SessionContext>,
    Path(id): Path<String>,
) -> Response {
    if !session.is_owner {
        return zero_leak_not_found();
    }

    match state.store.purge_trashed_item(&id) {
        Ok(item) => {
            let _ = state.git_tx.send((
                Actor::Web,
                format!("purge trash {}", item.original_rel_path),
            ));
            Json(serde_json::json!({
                "ok": true,
                "id": item.id,
                "purged_rel_path": item.original_rel_path,
            }))
            .into_response()
        }
        Err(BrainError::NotFound(_)) => zero_leak_not_found(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({"error": err.to_string()})),
        )
            .into_response(),
    }
}

pub async fn studio_post_trash_empty(
    State(state): State<Arc<AppState>>,
    axum::Extension(session): axum::Extension<SessionContext>,
) -> Response {
    if !session.is_owner {
        return zero_leak_not_found();
    }

    match state.store.empty_trash() {
        Ok((purged_count, freed_bytes)) => {
            if purged_count > 0 {
                let _ = state.git_tx.send((
                    Actor::Web,
                    format!("empty trash ({purged_count} item(s))"),
                ));
            }
            Json(serde_json::json!({
                "ok": true,
                "purged_count": purged_count,
                "freed_bytes": freed_bytes,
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
