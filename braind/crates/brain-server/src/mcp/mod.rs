use std::sync::Arc;

use axum::{
    Json,
    extract::State,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use brain_core::{
    Actor, AgentConfig, DomainEvent, SecurityZone, WriteRequest,
    db::{AccessScope, SearchMode, SearchQuery},
    domain::{
        frontmatter::{
            inject_agent_provenance, parse_frontmatter, serialize_document,
        },
        zone::ZoneGatekeeper,
    },
    parser::ofm::parse_ofm,
};

use crate::auth::{TailnetPrincipal, authenticate_bearer};
use crate::state::AppState;
use crate::web::api::trigger_device_sync;

const SUPPORTED_PROTOCOL_VERSION: &str = "2025-03-26";

#[derive(Debug, Deserialize)]
pub struct JsonRpcRequest {
    pub jsonrpc: String,
    #[serde(default)]
    pub id: Option<Value>,
    pub method: String,
    #[serde(default)]
    pub params: Option<Value>,
}

#[derive(Debug, Serialize)]
pub struct JsonRpcResponse {
    pub jsonrpc: &'static str,
    pub id: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<JsonRpcError>,
}

#[derive(Debug, Serialize)]
pub struct JsonRpcError {
    pub code: i64,
    pub message: String,
}

fn rpc_ok(id: Value, result: Value) -> Response {
    Json(JsonRpcResponse {
        jsonrpc: "2.0",
        id,
        result: Some(result),
        error: None,
    })
    .into_response()
}

fn rpc_err(id: Value, code: i64, message: impl Into<String>) -> Response {
    Json(JsonRpcResponse {
        jsonrpc: "2.0",
        id,
        result: None,
        error: Some(JsonRpcError {
            code,
            message: message.into(),
        }),
    })
    .into_response()
}

fn tool_ok(payload: Value) -> Value {
    let text = serde_json::to_string_pretty(&payload).unwrap_or_else(|_| payload.to_string());
    json!({
        "content": [
            { "type": "text", "text": text }
        ],
        "structuredContent": payload,
        "isError": false
    })
}

fn tool_err(message: impl Into<String>) -> Value {
    let msg = message.into();
    json!({
        "content": [
            { "type": "text", "text": msg }
        ],
        "isError": true
    })
}

/// Streamable HTTP MCP endpoint (`POST /mcp`) shared identically across Tailnet `:8787` and VPS Unix socket.
pub async fn post_mcp(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(req): Json<JsonRpcRequest>,
) -> Response {
    let principal = match authenticate_bearer(&state, &headers, None) {
        Ok(p) => p,
        Err(err_resp) => return err_resp.into_response(),
    };
    if matches!(principal, TailnetPrincipal::Device { .. }) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({"error": "device tokens cannot use MCP"})),
        )
            .into_response();
    }
    let agent = principal.as_agent_config();

    if req.jsonrpc != "2.0" {
        return rpc_err(
            req.id.unwrap_or(Value::Null),
            -32600,
            "Invalid Request: jsonrpc must be 2.0",
        );
    }

    // Notifications (no `id`) return 202 Accepted cleanly per Streamable HTTP MCP spec
    if req.method == "notifications/initialized" || req.id.is_none() {
        return StatusCode::ACCEPTED.into_response();
    }

    let id = req.id.unwrap_or(Value::Null);

    match req.method.as_str() {
        "initialize" => {
            let client_ver = req
                .params
                .as_ref()
                .and_then(|p| p.get("protocolVersion"))
                .and_then(|v| v.as_str())
                .unwrap_or(SUPPORTED_PROTOCOL_VERSION);
            let proto = match client_ver {
                "2024-11-05" | "2025-03-26" => client_ver,
                _ => SUPPORTED_PROTOCOL_VERSION,
            };
            rpc_ok(
                id,
                json!({
                    "protocolVersion": proto,
                    "capabilities": {
                        "tools": { "listChanged": false }
                    },
                    "serverInfo": {
                        "name": "braind",
                        "version": env!("CARGO_PKG_VERSION")
                    }
                }),
            )
        }
        "ping" => rpc_ok(id, json!({})),
        "tools/list" => rpc_ok(id, json!({ "tools": mcp_tool_definitions() })),
        "tools/call" => {
            let Some(params) = req.params else {
                return rpc_err(id, -32602, "Missing params for tools/call");
            };
            let Some(tool_name) = params.get("name").and_then(|v| v.as_str()) else {
                return rpc_err(id, -32602, "Missing tool name");
            };
            let args = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));

            let result = dispatch_tool(&state, &agent, tool_name, &args).await;
            rpc_ok(id, result)
        }
        other => rpc_err(id, -32601, format!("Method not found: {other}")),
    }
}

pub fn mcp_tool_definitions() -> Value {
    json!([
        {
            "name": "get_tree_branch",
            "description": "Browse the Living Knowledge Tree hierarchy with note counts, descriptions, and top note titles (filtered by agent read ACL, never vault-only).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "path": { "type": "string", "description": "Optional taxonomy node path (e.g. 'engineering/backend')" },
                    "depth": { "type": "integer", "minimum": 0, "maximum": 5, "description": "Optional max tree depth" }
                }
            }
        },
        {
            "name": "search_memory",
            "description": "Hybrid search across Living Brain combining SQLite FTS5 BM25 + semantic vector similarity (Reciprocal Rank Fusion).",
            "inputSchema": {
                "type": "object",
                "required": ["query"],
                "properties": {
                    "query": { "type": "string", "description": "Search query string" },
                    "mode": { "type": "string", "enum": ["hybrid", "lexical", "semantic"], "default": "hybrid" },
                    "tree_path": { "type": "string", "description": "Optional taxonomy prefix filter" },
                    "limit": { "type": "integer", "minimum": 1, "maximum": 50, "default": 10 }
                }
            }
        },
        {
            "name": "get_note",
            "description": "Fetch full Markdown, frontmatter, and optional 1-hop backlinks/outgoing links for a note by UUIDv7, slug, or rel_path.",
            "inputSchema": {
                "type": "object",
                "required": ["id_or_slug"],
                "properties": {
                    "id_or_slug": { "type": "string", "description": "Note UUIDv7 id, URL slug, or relative path" },
                    "include_backlinks": { "type": "boolean", "default": true }
                }
            }
        },
        {
            "name": "traverse_graph",
            "description": "Return structured 1-2 hop neighborhood subgraph around a note for contextual reasoning.",
            "inputSchema": {
                "type": "object",
                "required": ["note_id"],
                "properties": {
                    "note_id": { "type": "string", "description": "Target note UUIDv7 id or slug" },
                    "hops": { "type": "integer", "minimum": 1, "maximum": 2, "default": 1 },
                    "edge_types": {
                        "type": "array",
                        "items": { "type": "string", "enum": ["wikilink", "embed", "agent_ref"] }
                    }
                }
            }
        },
        {
            "name": "write_memory",
            "description": "Create or update a note inside an allowed Scoped Write Namespace (e.g. 00-Inbox/, 40-Agents/Memory/, 40-Agents/Hermes/, 40-Agents/Stockpick-Daily/, 50-Daily/). Automatically injects provenance frontmatter and commits to Git.",
            "inputSchema": {
                "type": "object",
                "required": ["namespace", "filename", "content"],
                "properties": {
                    "namespace": { "type": "string", "description": "Allowed write namespace prefix (e.g. '40-Agents/Memory')" },
                    "filename": { "type": "string", "description": "Markdown filename (e.g. 'rust-sync-notes.md')" },
                    "content": { "type": "string", "description": "Markdown body or full note content" },
                    "frontmatter": { "type": "object", "description": "Optional frontmatter fields (title, tree_path, tags, note_type, source_run, confidence)" },
                    "expected_sha256": { "type": "string", "description": "Optional. Write only if the file still has this SHA-256: the `content_sha256` from get_note. An empty string requires that the file does not exist yet. On a mismatch nothing is written and the error starts with 'sha256 mismatch'. Without it the file is replaced." }
                }
            }
        },
        {
            "name": "propose_edit",
            "description": "Submit a Staged Proposal (unified diff + rationale) to edit a human-authored note outside write namespaces without modifying the file directly.",
            "inputSchema": {
                "type": "object",
                "required": ["note_id", "unified_diff", "rationale"],
                "properties": {
                    "note_id": { "type": "string", "description": "Target note UUIDv7 id, slug, or rel_path" },
                    "unified_diff": { "type": "string", "description": "Standard unified diff (@@ -old +new @@)" },
                    "rationale": { "type": "string", "description": "Why this edit improves the note" }
                }
            }
        },
        {
            "name": "jev_classify",
            "description": "Run fast Jev System-1 Choice/Score/Noul classification against live taxonomy.yaml on raw text or an existing note id.",
            "inputSchema": {
                "type": "object",
                "required": ["text_or_note_id"],
                "properties": {
                    "text_or_note_id": { "type": "string", "description": "Either an accessible note id/slug or raw Markdown text" }
                }
            }
        },
        {
            "name": "vault_status",
            "description": "Vault and sync health: newest change number, note and queue counts, and how far each device is. No network addresses.",
            "inputSchema": { "type": "object", "properties": {} }
        },
        {
            "name": "vault_map",
            "description": "The whole readable vault in compact form: taxonomy, folders, notes as [slug, title, folder index, domain, updated day] and links as [from index, to index]. No note text. Pass the last `version` as `since` to get `unchanged` when nothing moved.",
            "inputSchema": {
                "type": "object",
                "properties": { "since": { "type": "string" } }
            }
        },
        {
            "name": "request_sync",
            "description": "Ask connected devices to sync now; offline ones do so when they return. Needs `can_request_sync` for this token.",
            "inputSchema": {
                "type": "object",
                "properties": { "device": { "type": "string", "description": "Device id. Leave out for all devices." } }
            }
        },
        {
            "name": "list_recent_activity",
            "description": "Inspect recent human/agent vault activity for session continuity (filtered by agent read ACL).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "hours": { "type": "integer", "minimum": 1, "maximum": 720, "default": 24 },
                    "actor": { "type": "string", "description": "Optional agent/actor id filter" }
                }
            }
        }
    ])
}

async fn dispatch_tool(state: &AppState, agent: &AgentConfig, name: &str, args: &Value) -> Value {
    let access = AccessScope::Agent {
        read_prefixes: agent.read_prefixes.clone(),
    };

    match name {
        "get_tree_branch" => {
            let path = args.get("path").and_then(|v| v.as_str());
            let depth = args
                .get("depth")
                .and_then(|v| v.as_u64())
                .map(|d| d as usize);
            let taxonomy = state.taxonomy_snapshot();
            let _ = state.db.record_audit_log(
                &agent.id,
                "get_tree_branch",
                path,
                Some(&json!({"depth": depth}).to_string()),
            );
            match state.db.get_tree(&taxonomy, &access, path, depth) {
                Ok(tree) => tool_ok(serde_json::to_value(tree).unwrap_or_else(|_| json!({}))),
                Err(err) => tool_err(format!("get_tree_branch failed: {err}")),
            }
        }
        "search_memory" => {
            let Some(query_str) = args.get("query").and_then(|v| v.as_str()) else {
                return tool_err("missing required argument `query`");
            };
            let mode = match args
                .get("mode")
                .and_then(|v| v.as_str())
                .unwrap_or("hybrid")
                .to_ascii_lowercase()
                .as_str()
            {
                "lexical" | "fts" => SearchMode::Lexical,
                "semantic" | "vector" => SearchMode::Semantic,
                _ => SearchMode::Hybrid,
            };
            let tree_path = args
                .get("tree_path")
                .and_then(|v| v.as_str())
                .map(str::to_string);
            let limit = args
                .get("limit")
                .and_then(|v| v.as_u64())
                .unwrap_or(10)
                .clamp(1, 50) as usize;

            let _ = state.db.record_audit_log(
                &agent.id,
                "search",
                tree_path.as_deref(),
                Some(&json!({"query": query_str, "limit": limit}).to_string()),
            );

            let q = SearchQuery {
                query: query_str.to_string(),
                mode,
                tree_path,
                limit,
                query_embedding: None,
            };
            match state.db.hybrid_search(&q, &access) {
                Ok(hits) => tool_ok(json!({ "hits": hits })),
                Err(err) => tool_err(format!("search_memory failed: {err}")),
            }
        }
        "get_note" => {
            let Some(id_or_slug) = args.get("id_or_slug").and_then(|v| v.as_str()) else {
                return tool_err("missing required argument `id_or_slug`");
            };
            if ZoneGatekeeper::is_vault_only_path(id_or_slug) {
                return tool_err("access denied: vault-only resource");
            }
            let include_backlinks = args
                .get("include_backlinks")
                .and_then(|v| v.as_bool())
                .unwrap_or(true);

            let Ok(Some(note)) = state.resolve_note_flexible(id_or_slug, &access) else {
                return tool_err(format!("note not found or outside read ACL: {id_or_slug}"));
            };

            let raw_markdown = match state.store.read_raw_file(&note.rel_path) {
                Ok(md) => md,
                Err(err) => return tool_err(format!("failed to read note: {err}")),
            };
            let frontmatter: Value = serde_json::from_str(&note.frontmatter_json)
                .unwrap_or_else(|_| json!({}));

            let _ = state.db.record_audit_log(
                &agent.id,
                "read",
                Some(&note.rel_path),
                Some(&json!({"note_id": note.id}).to_string()),
            );

            let mut out = json!({
                "id": note.id,
                "slug": note.slug,
                "rel_path": note.rel_path,
                "title": note.title,
                "security_zone": note.security_zone.as_str(),
                "tree_path": note.tree_path,
                // Hash of the `markdown` returned here: the index can lag behind the file.
                "content_sha256": brain_core::sync_store::sha256_hex(raw_markdown.as_bytes()),
                "frontmatter": frontmatter,
                "markdown": raw_markdown,
            });

            if include_backlinks {
                let backlinks = state
                    .db
                    .get_backlinks(&note.id, &access)
                    .unwrap_or_default();
                let outgoing = state
                    .db
                    .get_outgoing_links(&note.id, &access)
                    .unwrap_or_default();
                out["backlinks"] = serde_json::to_value(backlinks).unwrap_or_else(|_| json!([]));
                out["outgoing_links"] =
                    serde_json::to_value(outgoing).unwrap_or_else(|_| json!([]));
            }

            tool_ok(out)
        }
        "traverse_graph" => {
            let Some(note_ref) = args.get("note_id").and_then(|v| v.as_str()) else {
                return tool_err("missing required argument `note_id`");
            };
            let Ok(Some(note)) = state.resolve_note_flexible(note_ref, &access) else {
                return tool_err(format!("note not found or outside read ACL: {note_ref}"));
            };
            let hops = args
                .get("hops")
                .and_then(|v| v.as_u64())
                .unwrap_or(1)
                .clamp(1, 2) as u8;
            let edge_types: Option<Vec<String>> = args
                .get("edge_types")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_str().map(str::to_string))
                        .collect()
                });

            let _ = state.db.record_audit_log(
                &agent.id,
                "traverse_graph",
                Some(&note.rel_path),
                Some(&json!({"hops": hops}).to_string()),
            );

            match state
                .db
                .traverse_graph(&note.id, hops, edge_types.as_deref(), &access)
            {
                Ok(graph) => tool_ok(serde_json::to_value(graph).unwrap_or_else(|_| json!({}))),
                Err(err) => tool_err(format!("traverse_graph failed: {err}")),
            }
        }
        "vault_status" => handle_vault_status(state, agent),
        "vault_map" => {
            let since = args.get("since").and_then(|v| v.as_str());
            handle_vault_map(state, agent, &access, since)
        }
        "request_sync" => {
            if !agent.can_request_sync {
                return tool_err("request_sync is not allowed for this token");
            }
            let device = args.get("device").and_then(|v| v.as_str()).map(str::to_string);
            let _ = state
                .db
                .record_audit_log(&agent.id, "request_sync", device.as_deref(), None);
            match trigger_device_sync(state, device) {
                Ok(body) => tool_ok(body),
                Err(err) => tool_err(format!("request_sync failed: {err}")),
            }
        }
        "write_memory" => handle_write_memory(state, agent, args).await,
        "propose_edit" => handle_propose_edit(state, agent, &access, args),
        "jev_classify" => handle_jev_classify(state, agent, &access, args).await,
        "list_recent_activity" => {
            let hours = args
                .get("hours")
                .and_then(|v| v.as_u64())
                .map(|h| h.clamp(1, 720) as u32);
            let actor = args.get("actor").and_then(|v| v.as_str());
            match state.db.list_recent_activity(hours, actor, 100) {
                Ok(entries) => {
                    let filtered: Vec<_> = entries
                        .into_iter()
                        .filter(|e| match &e.target_path {
                            Some(p) => agent.can_read(p),
                            None => true,
                        })
                        .collect();
                    tool_ok(json!({ "activity": filtered }))
                }
                Err(err) => tool_err(format!("list_recent_activity failed: {err}")),
            }
        }
        unknown => tool_err(format!("unknown tool: {unknown}")),
    }
}

/// Compact answers carry the text only, so large payloads are not sent twice.
fn tool_compact(payload: Value) -> Value {
    json!({
        "content": [{ "type": "text", "text": payload.to_string() }],
        "isError": false
    })
}

fn handle_vault_status(state: &AppState, agent: &AgentConfig) -> Value {
    let stats = match state.db.get_dashboard_stats() {
        Ok(s) => s,
        Err(err) => return tool_err(format!("vault_status failed: {err}")),
    };
    let devices = match state.db.list_devices_with_progress(&state.connected_ws_device_ids()) {
        Ok((_, _, devices)) => devices,
        Err(err) => return tool_err(format!("vault_status failed: {err}")),
    };
    let devices: Vec<Value> = devices
        .iter()
        .map(|d| {
            json!({
                "id": d.device_id,
                "name": d.device_name,
                "platform": d.platform,
                "role": d.role,
                "state": d.state,
                "last_sync_seq": d.last_sync_seq,
                "progress_pct": d.progress_pct,
                "last_seen_at": d.last_seen_at,
                "last_synced_at": d.last_synced_at,
                "last_error": d.last_error,
                "pending_ops": d.pending_ops,
                "app_version": d.app_version,
                "connected": d.is_ws_connected,
            })
        })
        .collect();
    let folders = match state.db.folder_counts(&AccessScope::Agent {
        read_prefixes: agent.read_prefixes.clone(),
    }) {
        Ok(f) => f,
        Err(err) => return tool_err(format!("vault_status failed: {err}")),
    };
    let _ = state
        .db
        .record_audit_log(&agent.id, "vault_status", None, None);
    tool_compact(json!({
        "head_seq": stats.latest_sync_seq,
        "total_notes": stats.total_notes,
        "inbox": stats.inbox_count,
        "triage": stats.pending_triage,
        "proposals": stats.open_proposals,
        "conflicts": stats.unresolved_conflicts,
        "devices": devices,
        "folders": folders,
    }))
}

fn handle_vault_map(
    state: &AppState,
    agent: &AgentConfig,
    access: &AccessScope,
    since: Option<&str>,
) -> Value {
    let graph = match state.db.get_graph(access, None) {
        Ok(g) => g,
        Err(err) => return tool_err(format!("vault_map failed: {err}")),
    };
    let taxonomy = state.taxonomy_snapshot();
    let head = state.db.latest_sync_seq().unwrap_or(0);
    let version = format!(
        "{head}.{}.{}.{}",
        graph.nodes.len(),
        graph.edges.len(),
        taxonomy.version
    );
    if since == Some(version.as_str()) {
        return tool_compact(json!({ "version": version, "unchanged": true }));
    }
    let updated = state.db.note_updated_days().unwrap_or_default();

    let mut folders: Vec<String> = Vec::new();
    let mut folder_index = std::collections::HashMap::new();
    let mut note_index = std::collections::HashMap::new();
    let notes: Vec<Value> = graph
        .nodes
        .iter()
        .enumerate()
        .map(|(i, n)| {
            note_index.insert(n.id.clone(), i);
            let folder = n.rel_path.rsplit_once('/').map_or("", |(f, _)| f).to_string();
            let f = *folder_index.entry(folder.clone()).or_insert_with(|| {
                folders.push(folder);
                folders.len() - 1
            });
            let domain = n
                .tree_path
                .as_deref()
                .and_then(|t| t.split('/').next())
                .unwrap_or("inbox");
            let file = n.rel_path.rsplit('/').next().unwrap_or("");
            json!([n.slug, n.title, f, domain, updated.get(&n.id), file])
        })
        .collect();
    let links: Vec<Value> = graph
        .edges
        .iter()
        .filter_map(|e| Some(json!([note_index.get(&e.source)?, note_index.get(&e.target)?])))
        .collect();
    let tree: Vec<Value> = taxonomy
        .all_nodes_flat()
        .into_iter()
        .map(|n| json!({ "id": n.id, "label": n.label, "color": n.color }))
        .collect();

    let _ = state.db.record_audit_log(&agent.id, "vault_map", None, None);
    tool_compact(json!({
        "version": version,
        "taxonomy": tree,
        "folders": folders,
        "notes": notes,
        "links": links,
    }))
}

async fn handle_write_memory(state: &AppState, agent: &AgentConfig, args: &Value) -> Value {
    let Some(namespace) = args.get("namespace").and_then(|v| v.as_str()) else {
        return tool_err("missing required argument `namespace`");
    };
    let Some(filename) = args.get("filename").and_then(|v| v.as_str()) else {
        return tool_err("missing required argument `filename`");
    };
    let Some(content) = args.get("content").and_then(|v| v.as_str()) else {
        return tool_err("missing required argument `content`");
    };

    let expected_sha256 = match args.get("expected_sha256") {
        None | Some(Value::Null) => None,
        Some(Value::String(sha)) => Some(sha.as_str()),
        Some(_) => return tool_err("`expected_sha256` must be a string"),
    };

    let ns_clean = namespace.trim().trim_matches('/');
    let mut fname_clean = filename.trim().trim_start_matches('/').to_string();
    if !fname_clean.ends_with(".md") {
        fname_clean.push_str(".md");
    }
    let raw_rel = if ns_clean.is_empty() {
        fname_clean
    } else {
        format!("{ns_clean}/{fname_clean}")
    };

    let rel_path = match brain_core::SyncStore::sanitize_rel_path(&raw_rel) {
        Ok(p) => p,
        Err(err) => return tool_err(format!("invalid path: {err}")),
    };

    if ZoneGatekeeper::is_vault_only_path(&rel_path) {
        return tool_err(format!("hard-blocked vault-only path: {rel_path}"));
    }

    if !agent.can_write(&rel_path) {
        return tool_err(format!(
            "write denied: `{rel_path}` is outside agent `{}` scoped write_prefixes ({:?}); use `propose_edit` for human-authored notes.",
            agent.id, agent.write_prefixes
        ));
    }

    let mut parsed = parse_frontmatter(content);
    let mut source_run: Option<String> = None;
    let mut confidence: Option<f64> = None;

    if let Some(fm_obj) = args.get("frontmatter").and_then(|v| v.as_object()) {
        if let Some(t) = fm_obj.get("title").and_then(|v| v.as_str()) {
            parsed.frontmatter.title = Some(t.to_string());
        }
        if let Some(tp) = fm_obj.get("tree_path").and_then(|v| v.as_str()) {
            parsed.frontmatter.tree_path = Some(tp.to_string());
        }
        if let Some(nt) = fm_obj.get("note_type").and_then(|v| v.as_str()) {
            parsed.frontmatter.note_type = Some(nt.to_string());
        }
        if let Some(tags) = fm_obj.get("tags").and_then(|v| v.as_array()) {
            parsed.frontmatter.tags = tags
                .iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect();
        }
        if let Some(sr) = fm_obj.get("source_run").and_then(|v| v.as_str()) {
            source_run = Some(sr.to_string());
        }
        if let Some(c) = fm_obj.get("confidence").and_then(|v| v.as_f64()) {
            confidence = Some(c);
        }
    }

    // Agents NEVER autonomously publish notes to Public Garden
    parsed.frontmatter.publish = Some(false);
    parsed.frontmatter.zone = Some("private".to_string());

    inject_agent_provenance(
        &mut parsed.frontmatter,
        &agent.id,
        source_run.as_deref(),
        confidence,
    );

    let full_md = match serialize_document(&parsed.frontmatter, &parsed.body) {
        Ok(s) => s,
        Err(err) => return tool_err(format!("failed to serialize frontmatter: {err}")),
    };

    let actor = Actor::Agent(agent.id.clone());
    let request = WriteRequest {
        rel_path: rel_path.clone(),
        content: full_md,
        base_sha256: None,
        actor: actor.clone(),
        ensure_id: true,
    };
    let written = match expected_sha256 {
        Some(expected) => state.store.write_note_if_unchanged(request, expected),
        None => state.store.write_note_atomic(request),
    };
    let outcome = match written {
        Ok(o) => o,
        // Callers match on the leading "sha256 mismatch", so it goes out unwrapped.
        Err(brain_core::BrainError::Conflict(message)) => return tool_err(message),
        Err(err) => return tool_err(format!("write_memory failed: {err}")),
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
        &actor,
        outcome.note_id.as_deref(),
        zone,
        None,
        outcome.conflict_fork_path.as_deref(),
    );

    // Commit immediately via on-demand Git CLI so agent writes are auditable & revertible immediately
    let commit_sha = state
        .git
        .commit_changes(&actor, &format!("write {}", outcome.rel_path))
        .await
        .ok()
        .flatten();

    let _ = state.db.record_audit_log(
        &agent.id,
        "write",
        Some(&outcome.rel_path),
        Some(
            &json!({
                "note_id": outcome.note_id,
                "sync_seq": outcome.sync_seq,
                "commit_sha": commit_sha,
            })
            .to_string(),
        ),
    );

    tool_ok(json!({
        "ok": true,
        "note_id": outcome.note_id,
        "rel_path": outcome.rel_path,
        "content_sha256": outcome.content_sha256,
        "sync_seq": outcome.sync_seq,
        "commit_sha": commit_sha,
    }))
}

fn handle_propose_edit(
    state: &AppState,
    agent: &AgentConfig,
    access: &AccessScope,
    args: &Value,
) -> Value {
    if !agent.can_propose {
        return tool_err(format!(
            "agent `{}` is not permitted to create staged proposals (`can_propose = false`)",
            agent.id
        ));
    }

    let Some(note_ref) = args.get("note_id").and_then(|v| v.as_str()) else {
        return tool_err("missing required argument `note_id`");
    };
    let Some(unified_diff) = args.get("unified_diff").and_then(|v| v.as_str()) else {
        return tool_err("missing required argument `unified_diff`");
    };
    let Some(rationale) = args.get("rationale").and_then(|v| v.as_str()) else {
        return tool_err("missing required argument `rationale`");
    };

    if ZoneGatekeeper::is_vault_only_path(note_ref) {
        return tool_err("access denied: vault-only note");
    }

    let Ok(Some(target)) = state.resolve_note_flexible(note_ref, access) else {
        return tool_err(format!("target note not found or outside read ACL: {note_ref}"));
    };

    if target.security_zone == SecurityZone::VaultOnly
        || ZoneGatekeeper::is_vault_only_path(&target.rel_path)
    {
        return tool_err("access denied: vault-only note");
    }

    match state.db.create_staged_proposal(
        &agent.id,
        &target.id,
        &target.content_sha256,
        unified_diff,
        rationale,
    ) {
        Ok(proposal_id) => {
            let _ = state.db.record_audit_log(
                &agent.id,
                "propose",
                Some(&target.rel_path),
                Some(
                    &json!({
                        "proposal_id": proposal_id,
                        "target_note_id": target.id,
                        "rationale": rationale,
                    })
                    .to_string(),
                ),
            );
            state.emit_domain_event(DomainEvent::AgentProposalSubmitted {
                proposal_id: proposal_id.clone(),
                agent_id: agent.id.clone(),
                target_note_id: target.id.clone(),
            });
            state.broadcast_alert(
                "proposal",
                Some(format!(
                    "New staged proposal from {} on {}",
                    agent.id, target.title
                )),
                None,
            );
            tool_ok(json!({
                "ok": true,
                "proposal_id": proposal_id,
                "status": "OPEN",
                "target_note_id": target.id,
                "target_rel_path": target.rel_path,
                "base_sha256": target.content_sha256,
            }))
        }
        Err(err) => tool_err(format!("failed to create staged proposal: {err}")),
    }
}

async fn handle_jev_classify(
    state: &AppState,
    agent: &AgentConfig,
    access: &AccessScope,
    args: &Value,
) -> Value {
    let Some(input) = args.get("text_or_note_id").and_then(|v| v.as_str()) else {
        return tool_err("missing required argument `text_or_note_id`");
    };
    if ZoneGatekeeper::is_vault_only_path(input) {
        return tool_err("access denied: vault-only resource");
    }

    let taxonomy = state.taxonomy_snapshot();
    let (title, body, headings, target_path) =
        if let Ok(Some(note)) = state.resolve_note_flexible(input, access) {
            let raw = state.store.read_raw_file(&note.rel_path).unwrap_or_default();
            let parsed = parse_frontmatter(&raw);
            let ofm = parse_ofm(
                &parsed.body,
                parsed.frontmatter.title.as_deref(),
                &note.title,
                &parsed.frontmatter.tags,
            );
            let hs: Vec<String> = ofm.headings.into_iter().map(|h| h.text).collect();
            (ofm.title, parsed.body, hs, Some(note.rel_path))
        } else {
            let parsed = parse_frontmatter(input);
            let ofm = parse_ofm(
                &parsed.body,
                parsed.frontmatter.title.as_deref(),
                "Draft Note",
                &parsed.frontmatter.tags,
            );
            let hs: Vec<String> = ofm.headings.into_iter().map(|h| h.text).collect();
            (ofm.title, parsed.body, hs, None)
        };

    let _ = state.db.record_audit_log(
        &agent.id,
        "jev_classify",
        target_path.as_deref(),
        None,
    );

    match state.jev.evaluate(&title, &body, &headings, &taxonomy).await {
        Ok(judgment) => tool_ok(serde_json::to_value(judgment).unwrap_or_else(|_| json!({}))),
        Err(err) => tool_err(format!("jev_classify failed: {err}")),
    }
}
