use std::fs;
use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio::net::TcpListener;
use tokio_tungstenite::tungstenite::Message as WsMsg;

use brain_core::{AgentConfig, BrainConfig, sync_store::sha256_hex};
use brain_server::{
    auth::hash_password,
    background::{parse_tailscale_status_json, sync_tailscale_peers_into_db},
    build_public_router, build_tailnet_router, init_runtime_state,
};

struct TestHarness {
    _tmp: TempDir,
    vault_dir: std::path::PathBuf,
    public_url: String,
    tailnet_url: String,
    tailnet_ws_url: String,
    state: Arc<brain_server::state::AppState>,
}

async fn spawn_harness() -> TestHarness {
    let tmp = TempDir::new().expect("tempdir");
    let vault_dir = tmp.path().join("vault");
    let db_path = tmp.path().join("index.db");
    fs::create_dir_all(vault_dir.join("00-Inbox")).unwrap();
    fs::create_dir_all(vault_dir.join("30-Knowledge/Dev")).unwrap();
    fs::create_dir_all(vault_dir.join("40-Agents/Memory")).unwrap();
    fs::create_dir_all(vault_dir.join("40-Agents/Stockpick-Daily")).unwrap();
    fs::create_dir_all(vault_dir.join("60-Canvases")).unwrap();
    fs::create_dir_all(vault_dir.join("Keys")).unwrap();
    fs::create_dir_all(vault_dir.join("Finance")).unwrap();

    // Seed vault-only secrets (MUST NEVER be indexed or leaked)
    fs::write(
        vault_dir.join("Keys/api.md"),
        "---\ntitle: API Keys\npublish: true\nzone: public\n---\nOPENAI_KEY=sk-supersecret1234567890\n",
    )
    .unwrap();
    fs::write(
        vault_dir.join("Finance/bank.md"),
        "---\ntitle: Bank Account\n---\nAccount 99887766\n",
    )
    .unwrap();

    // Seed private note
    fs::write(
        vault_dir.join("30-Knowledge/Dev/private-architecture.md"),
        "---\ntitle: Private Architecture\nzone: private\npublish: false\ntree_path: engineering/backend\n---\n# Private Architecture\n\nInternal secret design note.\n",
    )
    .unwrap();

    // Seed public notes (one links to the private note AND to the second public note)
    fs::write(
        vault_dir.join("30-Knowledge/Dev/public-guide.md"),
        "---\ntitle: Public Guide\nzone: public\npublish: true\ntree_path: engineering/backend\nmaturity: 4\n---\n# Public Guide\n\nSee [[private-architecture]] and [[public-second]] for context.\n",
    )
    .unwrap();
    fs::write(
        vault_dir.join("30-Knowledge/Dev/public-second.md"),
        "---\ntitle: Public Second\nzone: public\npublish: true\ntree_path: engineering/infra\nmaturity: 5\n---\n# Public Second\n\nPublic companion guide.\n",
    )
    .unwrap();

    let password_hash = hash_password("correct-horse-battery-staple").expect("argon2 hash");

    let cfg = BrainConfig {
        vault_dir: vault_dir.clone(),
        db_path,
        owner_email: Some("owner@example.com".to_string()),
        owner_password_hash: Some(password_hash),
        owner_dev_token: Some("test-owner-secret".to_string()),
        webauthn_rp_id: Some("notes.adityahimaone.space".to_string()),
        webauthn_rp_origin: Some("https://notes.adityahimaone.space".to_string()),
        session_secret: "test-hmac-secret-0123456789abcdef".to_string(),
        public_origin: "http://127.0.0.1".to_string(),
        git_debounce_secs: 60,
        jev_dry_run: true,
        agents: vec![
            AgentConfig {
                id: "antigravity".to_string(),
                token: "ag-token-123".to_string(),
                read_prefixes: vec!["*".to_string()],
                write_prefixes: vec!["00-Inbox/".to_string(), "40-Agents/Memory/".to_string()],
                can_propose: true,
                rate_limit_rpm: 120,
                can_request_sync: false,
            },
            AgentConfig {
                id: "stockpick-bot".to_string(),
                token: "sp-token-456".to_string(),
                read_prefixes: vec!["40-Agents/Stockpick-Daily/".to_string()],
                write_prefixes: vec!["40-Agents/Stockpick-Daily/".to_string()],
                can_propose: false,
                rate_limit_rpm: 120,
                can_request_sync: false,
            },
            AgentConfig {
                id: "brain-companion".to_string(),
                token: "companion-token-789".to_string(),
                read_prefixes: vec!["*".to_string()],
                write_prefixes: vec!["*".to_string()],
                can_propose: true,
                rate_limit_rpm: 600,
                can_request_sync: true,
            },
        ],
        devices: vec![brain_core::config::DeviceToken {
            id: "mac".to_string(),
            token: "mac-device-token".to_string(),
        }],
        ..BrainConfig::default()
    };

    let state = init_runtime_state(cfg, Duration::from_millis(100)).expect("init state");
    state.git.ensure_repo().await.expect("git init");
    let stats = state.store.reindex_vault().expect("reindex");
    assert_eq!(stats.indexed_notes, 3);
    assert_eq!(stats.skipped_vault_only, 2);

    let pub_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let pub_addr = pub_listener.local_addr().unwrap();
    let pub_router = build_public_router(Arc::clone(&state));
    tokio::spawn(async move {
        axum::serve(pub_listener, pub_router).await.unwrap();
    });

    let tail_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let tail_addr = tail_listener.local_addr().unwrap();
    let tail_router = build_tailnet_router(Arc::clone(&state));
    tokio::spawn(async move {
        axum::serve(tail_listener, tail_router).await.unwrap();
    });

    TestHarness {
        _tmp: tmp,
        vault_dir,
        public_url: format!("http://{pub_addr}"),
        tailnet_url: format!("http://{tail_addr}"),
        tailnet_ws_url: format!("ws://{tail_addr}"),
        state,
    }
}

#[tokio::test]
async fn full_vault_lock_gate_ssr_and_cache_control() {
    let h = spawn_harness().await;
    let client = reqwest::Client::new();

    // 1. Unauthenticated /api/health returns only { status, version, locked: true } (zero note counts)
    let health: Value = client
        .get(format!("{}/api/health", h.public_url))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(health["status"], "ok");
    assert_eq!(health["locked"], true);
    assert!(health.get("sync_seq").is_none());
    assert!(health.get("triage_count").is_none());

    // 2. Unauthenticated ALL data endpoints MUST return 401 {"error":"authentication_required"}
    for path in [
        "/api/notes",
        "/api/notes/public-guide",
        "/api/notes/private-architecture",
        "/api/tree",
        "/api/folders",
        "/api/graph",
        "/api/canvases",
        "/api/canvases/knowledge-tree",
        "/api/search?q=public",
        "/api/events",
        "/api/devices",
    ] {
        let r = client
            .get(format!("{}{path}", h.public_url))
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 401, "expected 401 for unauth {path}");
        let body: Value = r.json().await.unwrap();
        assert_eq!(body["error"], "authentication_required", "bad body for {path}");
    }

    // 3. Unauthenticated studio routes MUST still return 404 (never 403)
    for path in [
        "/api/studio/triage",
        "/api/studio/proposals",
        "/api/studio/conflicts",
        "/api/studio/activity",
        "/studio/triage",
    ] {
        let r = client
            .get(format!("{}{path}", h.public_url))
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 404, "expected 404 for unauth {path}");
    }

    // 4. Unauthenticated GET /n/:slug MUST serve bare index.html with ZERO note title, OG tags, or <article id="ssr-note">
    for slug in ["public-guide", "private-architecture"] {
        let ssr_res = client
            .get(format!("{}/n/{slug}", h.public_url))
            .send()
            .await
            .unwrap();
        assert_eq!(ssr_res.status(), 200);
        let ssr_html = ssr_res.text().await.unwrap();
        assert!(!ssr_html.contains("Public Guide"));
        assert!(!ssr_html.contains("Private Architecture"));
        assert!(!ssr_html.contains(r#"property="og:title""#));
        assert!(!ssr_html.contains(r#"<article id="ssr-note""#));
    }

    // 5. Dev-token login issues signed HttpOnly; Secure; SameSite=Lax cookie & private, no-store
    let login_res = client
        .post(format!("{}/api/auth/dev-login", h.public_url))
        .json(&json!({ "token": "test-owner-secret" }))
        .send()
        .await
        .unwrap();
    assert_eq!(login_res.status(), 200);
    let set_cookie = login_res
        .headers()
        .get("set-cookie")
        .unwrap()
        .to_str()
        .unwrap()
        .to_string();
    assert!(set_cookie.contains("brain_session="));
    assert!(set_cookie.contains("HttpOnly"));
    assert!(set_cookie.contains("Secure"));
    assert!(set_cookie.contains("SameSite=Lax"));
    let cookie_pair = set_cookie.split(';').next().unwrap().to_string();

    // 6. Authenticated requests access notes, SSR /n/:slug, and studio with Cache-Control: private, no-store + Vary: Cookie
    let priv_res = client
        .get(format!("{}/api/notes/private-architecture", h.public_url))
        .header("Cookie", &cookie_pair)
        .send()
        .await
        .unwrap();
    assert_eq!(priv_res.status(), 200);
    let cc = priv_res
        .headers()
        .get("cache-control")
        .unwrap()
        .to_str()
        .unwrap();
    assert!(cc.contains("private") && cc.contains("no-store"));
    let vary = priv_res.headers().get("vary").unwrap().to_str().unwrap();
    assert!(vary.contains("Cookie"));
    let priv_body: Value = priv_res.json().await.unwrap();
    assert_eq!(priv_body["slug"], "private-architecture");

    // Authenticated SSR /n/public-guide injects title, OG tags, and <article id="ssr-note">
    let authed_ssr = client
        .get(format!("{}/n/public-guide", h.public_url))
        .header("Cookie", &cookie_pair)
        .send()
        .await
        .unwrap();
    assert_eq!(authed_ssr.status(), 200);
    assert!(
        authed_ssr
            .headers()
            .get("cache-control")
            .unwrap()
            .to_str()
            .unwrap()
            .contains("private, no-store")
    );
    let authed_html = authed_ssr.text().await.unwrap();
    assert!(authed_html.contains("<title>Public Guide — Living Brain</title>"));
    assert!(authed_html.contains(r#"property="og:title" content="Public Guide""#));
    assert!(authed_html.contains(r#"<article id="ssr-note""#));

    let studio_res = client
        .get(format!("{}/api/studio/activity", h.public_url))
        .header("Cookie", &cookie_pair)
        .send()
        .await
        .unwrap();
    assert_eq!(studio_res.status(), 200);
    assert!(
        studio_res
            .headers()
            .get("cache-control")
            .unwrap()
            .to_str()
            .unwrap()
            .contains("private, no-store")
    );

    // 7. Logout revokes session -> studio returns 404 and data endpoints return 401 again
    let logout_res = client
        .post(format!("{}/api/auth/logout", h.public_url))
        .header("Cookie", &cookie_pair)
        .send()
        .await
        .unwrap();
    assert_eq!(logout_res.status(), 200);

    let after_logout_studio = client
        .get(format!("{}/api/studio/triage", h.public_url))
        .header("Cookie", &cookie_pair)
        .send()
        .await
        .unwrap();
    assert_eq!(after_logout_studio.status(), 404);

    let after_logout_notes = client
        .get(format!("{}/api/notes", h.public_url))
        .header("Cookie", &cookie_pair)
        .send()
        .await
        .unwrap();
    assert_eq!(after_logout_notes.status(), 401);
}

#[tokio::test]
async fn websocket_sync_delta_broadcast_and_conflict_auto_fork() {
    let h = spawn_harness().await;
    let http = reqwest::Client::new();

    // Connect Device A with query token
    let ws_url_a = format!(
        "{}/sync/ws?device=macbook&since=0&token=companion-token-789",
        h.tailnet_ws_url
    );
    let (mut ws_a, _) = tokio_tungstenite::connect_async(&ws_url_a).await.unwrap();
    // Consume initial status alert frame
    let first_a = ws_a.next().await.unwrap().unwrap();
    assert!(first_a.to_text().unwrap().contains(r#""type":"alert""#));

    // Connect Device B using mobile-style initial `{type:"auth"}` frame (no query token)
    let ws_url_b = format!("{}/sync/ws?device=iphone&since=0", h.tailnet_ws_url);
    let (mut ws_b, _) = tokio_tungstenite::connect_async(&ws_url_b).await.unwrap();
    ws_b.send(WsMsg::Text(
        json!({
            "type": "auth",
            "token": "companion-token-789",
            "device": "iphone",
            "since": 0
        })
        .to_string()
        .into(),
    ))
    .await
    .unwrap();
    let first_b = ws_b.next().await.unwrap().unwrap();
    assert!(first_b.to_text().unwrap().contains(r#""type":"alert""#));

    // Device A pushes a new note
    let v1_content = "---\ntitle: Synced Note\nzone: private\n---\nHello from MacBook v1\n";
    let v1_sha = sha256_hex(v1_content.as_bytes());
    ws_a.send(WsMsg::Text(
        json!({
            "type": "push",
            "request_id": "req-1",
            "rel_path": "30-Knowledge/Dev/synced-note.md",
            "base_sha256": null,
            "content_sha256": v1_sha,
            "content": v1_content,
            "device": "macbook"
        })
        .to_string()
        .into(),
    ))
    .await
    .unwrap();

    // Device A receives ack
    let ack_a: Value = serde_json::from_str(ws_a.next().await.unwrap().unwrap().to_text().unwrap()).unwrap();
    assert_eq!(ack_a["type"], "ack");
    assert_eq!(ack_a["request_id"], "req-1");
    assert!(ack_a["conflict_fork_path"].is_null());

    // Device B receives real-time delta broadcast!
    let delta_b: Value = serde_json::from_str(ws_b.next().await.unwrap().unwrap().to_text().unwrap()).unwrap();
    assert_eq!(delta_b["type"], "delta");
    assert_eq!(delta_b["op"], "upsert");
    assert_eq!(delta_b["rel_path"], "30-Knowledge/Dev/synced-note.md");
    assert!(delta_b["content"].as_str().unwrap().contains("Hello from MacBook v1"));

    // Device B pushes conflicting revision with stale base_sha256 -> triggers Auto-Fork Law!
    let v2_conflict = "---\ntitle: Synced Note\nzone: private\n---\nOffline edit from iPhone\n";
    ws_b.send(WsMsg::Text(
        json!({
            "type": "push",
            "request_id": "req-conflict",
            "rel_path": "30-Knowledge/Dev/synced-note.md",
            "base_sha256": "0000000000000000stale0000000000000000",
            "content_sha256": sha256_hex(v2_conflict.as_bytes()),
            "content": v2_conflict,
            "device": "iphone"
        })
        .to_string()
        .into(),
    ))
    .await
    .unwrap();

    let ack_b: Value = serde_json::from_str(ws_b.next().await.unwrap().unwrap().to_text().unwrap()).unwrap();
    assert_eq!(ack_b["type"], "ack");
    assert_eq!(ack_b["request_id"], "req-conflict");
    let fork_path = ack_b["conflict_fork_path"]
        .as_str()
        .expect("conflict_fork_path must be set");
    assert!(fork_path.starts_with("_system/_conflicts/"));
    assert!(fork_path.ends_with(".conflict.md"));
    assert!(h.vault_dir.join(fork_path).exists());

    // Verify HTTP cursor catch-up `/sync/changes?since=0` & `/sync/file`
    let changes: Value = http
        .get(format!("{}/sync/changes?since=0", h.tailnet_url))
        .bearer_auth("companion-token-789")
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(changes["latest_seq"].as_i64().unwrap() >= 2);
    assert!(!changes["changes"].as_array().unwrap().is_empty());

    let file_res: Value = http
        .get(format!(
            "{}/sync/file?path=30-Knowledge/Dev/synced-note.md",
            h.tailnet_url
        ))
        .bearer_auth("companion-token-789")
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(file_res["rel_path"], "30-Knowledge/Dev/synced-note.md");

    // Verify companion tree rebuild generates Knowledge Tree.canvas
    let rebuild: Value = http
        .post(format!("{}/api/plugin/tree/rebuild", h.tailnet_url))
        .bearer_auth("companion-token-789")
        .json(&json!({}))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(rebuild["ok"], true);
    assert!(h.vault_dir.join("60-Canvases/Knowledge Tree.canvas").exists());
}

#[tokio::test]
async fn mcp_tools_scoped_writes_staged_proposals_and_audit() {
    let h = spawn_harness().await;
    let http = reqwest::Client::new();

    // 1. Initialize + notifications/initialized
    let init_res: Value = http
        .post(format!("{}/mcp", h.tailnet_url))
        .bearer_auth("ag-token-123")
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": { "protocolVersion": "2025-03-26" }
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(init_res["result"]["serverInfo"]["name"], "braind");

    let notif = http
        .post(format!("{}/mcp", h.tailnet_url))
        .bearer_auth("ag-token-123")
        .json(&json!({
            "jsonrpc": "2.0",
            "method": "notifications/initialized"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(notif.status(), 202);

    // 2. tools/list returns all 8 tools
    let list_res: Value = http
        .post(format!("{}/mcp", h.tailnet_url))
        .bearer_auth("ag-token-123")
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/list",
            "params": {}
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let tool_names: Vec<&str> = list_res["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["name"].as_str().unwrap())
        .collect();
    for expected in [
        "get_tree_branch",
        "search_memory",
        "get_note",
        "traverse_graph",
        "write_memory",
        "propose_edit",
        "jev_classify",
        "list_recent_activity",
    ] {
        assert!(tool_names.contains(&expected), "missing MCP tool {expected}");
    }

    // 3. write_memory inside allowed namespace injects provenance + commits to Git
    let write_res: Value = http
        .post(format!("{}/mcp", h.tailnet_url))
        .bearer_auth("ag-token-123")
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {
                "name": "write_memory",
                "arguments": {
                    "namespace": "40-Agents/Memory",
                    "filename": "lesson-rust-tls.md",
                    "content": "# Rustls Origin TLS\n\nZero Caddy overhead.",
                    "frontmatter": {
                        "title": "Rustls Origin TLS",
                        "source_run": "session-42",
                        "confidence": 0.95
                    }
                }
            }
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(write_res["result"]["isError"], false);
    let written_md = fs::read_to_string(h.vault_dir.join("40-Agents/Memory/lesson-rust-tls.md")).unwrap();
    assert!(written_md.contains("author_type: agent"));
    assert!(written_md.contains("author_id: antigravity"));
    assert!(written_md.contains("source_run: session-42"));
    let commits = h.state.git.recent_commits(5).await.unwrap();
    assert!(commits.iter().any(|c| c.message.contains("agent(antigravity)")));

    // 3b. expected_sha256 refuses to replace a file that changed since it was read
    let path = h.vault_dir.join("40-Agents/Memory/lesson-rust-tls.md");
    let call = |name: &'static str, arguments: Value| {
        let request = http
            .post(format!("{}/mcp", h.tailnet_url))
            .bearer_auth("ag-token-123")
            .json(&json!({
                "jsonrpc": "2.0",
                "id": 31,
                "method": "tools/call",
                "params": { "name": name, "arguments": arguments }
            }));
        async move {
            let response: Value = request.send().await.unwrap().json().await.unwrap();
            response["result"].clone()
        }
    };
    let write = |filename: &'static str, body: &'static str, expected: &str| {
        call(
            "write_memory",
            json!({
                "namespace": "40-Agents/Memory",
                "filename": filename,
                "content": body,
                "expected_sha256": expected
            }),
        )
    };
    let read = || call("get_note", json!({ "id_or_slug": "40-Agents/Memory/lesson-rust-tls.md" }));
    let seen = read().await["structuredContent"]["content_sha256"].as_str().unwrap().to_string();

    // The owner edits the file behind braind's back.
    fs::write(&path, format!("{written_md}\nEdited by the owner.\n")).unwrap();
    for stale in [seen.as_str(), ""] {
        let res = write("lesson-rust-tls.md", "Overwritten", stale).await;
        assert_eq!(res["isError"], true);
        assert!(res["content"][0]["text"].as_str().unwrap().starts_with("sha256 mismatch"));
    }
    assert!(fs::read_to_string(&path).unwrap().contains("Edited by the owner."));

    // get_note hashes the file it returns, so a fresh read is enough to write again.
    let fresh = read().await["structuredContent"]["content_sha256"].as_str().unwrap().to_string();
    let res = write("lesson-rust-tls.md", "Replaced on purpose", &fresh).await;
    assert_eq!(res["isError"], false);
    assert!(fs::read_to_string(&path).unwrap().contains("Replaced on purpose"));

    // An empty string creates a new file, and a hash never matches a missing one.
    assert_eq!(write("guard-new.md", "New", &fresh).await["isError"], true);
    assert!(!h.vault_dir.join("40-Agents/Memory/guard-new.md").exists());
    assert_eq!(write("guard-new.md", "New", "").await["isError"], false);

    // 4. write_memory outside allowed namespace is DENIED
    let denied_write: Value = http
        .post(format!("{}/mcp", h.tailnet_url))
        .bearer_auth("ag-token-123")
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 4,
            "method": "tools/call",
            "params": {
                "name": "write_memory",
                "arguments": {
                    "namespace": "30-Knowledge/Dev",
                    "filename": "public-guide.md",
                    "content": "Attempted direct overwrite"
                }
            }
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(denied_write["result"]["isError"], true);

    // 5. propose_edit creates Staged Proposal WITHOUT modifying the human file on disk
    let orig_human = fs::read_to_string(h.vault_dir.join("30-Knowledge/Dev/public-guide.md")).unwrap();
    let diff = "@@ -7,3 +7,4 @@\n # Public Guide\n \n See [[private-architecture]] and [[public-second]] for context.\n+Added by approved proposal.\n";
    let prop_res: Value = http
        .post(format!("{}/mcp", h.tailnet_url))
        .bearer_auth("ag-token-123")
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 5,
            "method": "tools/call",
            "params": {
                "name": "propose_edit",
                "arguments": {
                    "note_id": "public-guide",
                    "unified_diff": diff,
                    "rationale": "Add helpful footnote"
                }
            }
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(prop_res["result"]["isError"], false);
    assert_eq!(
        fs::read_to_string(h.vault_dir.join("30-Knowledge/Dev/public-guide.md")).unwrap(),
        orig_human
    );

    // 6. stockpick-bot (`can_propose = false`) is denied propose_edit
    let sp_denied: Value = http
        .post(format!("{}/mcp", h.tailnet_url))
        .bearer_auth("sp-token-456")
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 6,
            "method": "tools/call",
            "params": {
                "name": "propose_edit",
                "arguments": {
                    "note_id": "public-guide",
                    "unified_diff": diff,
                    "rationale": "Should be denied"
                }
            }
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(sp_denied["result"]["isError"], true);

    // 7. get_note denies vault-only Keys/api.md and list_recent_activity shows audit entries
    let vault_only_res: Value = http
        .post(format!("{}/mcp", h.tailnet_url))
        .bearer_auth("ag-token-123")
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 7,
            "method": "tools/call",
            "params": {
                "name": "get_note",
                "arguments": { "id_or_slug": "Keys/api.md" }
            }
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(vault_only_res["result"]["isError"], true);

    let act_res: Value = http
        .post(format!("{}/mcp", h.tailnet_url))
        .bearer_auth("ag-token-123")
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 8,
            "method": "tools/call",
            "params": {
                "name": "list_recent_activity",
                "arguments": { "hours": 24 }
            }
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(act_res["result"]["isError"], false);
    assert!(
        act_res["result"]["structuredContent"]["activity"]
            .as_array()
            .unwrap()
            .len()
            >= 2
    );
}

#[tokio::test]
async fn argon2_password_login_rate_limit_and_webauthn_challenges() {
    let h = spawn_harness().await;
    let client = reqwest::Client::new();

    // 1. /api/auth/me when unauthenticated leaks no email and reports password_enabled & passkey_count
    let me_anon: Value = client
        .get(format!("{}/api/auth/me", h.public_url))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(me_anon["authenticated"], false);
    assert_eq!(me_anon["is_owner"], false);
    assert_eq!(me_anon["has_passkeys"], false);
    assert_eq!(me_anon["passkey_count"], 0);
    assert_eq!(me_anon["password_enabled"], true);
    assert!(me_anon.get("email").is_none());

    // 2. Passkey login start with 0 registered passkeys returns 400 no_passkeys_registered
    let pk_none = client
        .post(format!("{}/api/auth/passkey/login/start", h.public_url))
        .json(&json!({}))
        .send()
        .await
        .unwrap();
    assert_eq!(pk_none.status(), 400);
    let pk_none_body: Value = pk_none.json().await.unwrap();
    assert_eq!(pk_none_body["error"], "no_passkeys_registered");

    // 3. Unauthenticated passkey register start returns 401
    let unauth_reg = client
        .post(format!("{}/api/auth/passkey/register/start", h.public_url))
        .json(&json!({ "label": "Unauthorized" }))
        .send()
        .await
        .unwrap();
    assert_eq!(unauth_reg.status(), 401);

    // 4. Wrong password returns 401 invalid_password
    let wrong = client
        .post(format!("{}/api/auth/login", h.public_url))
        .header("X-Forwarded-For", "198.51.100.10")
        .json(&json!({ "password": "wrong-password" }))
        .send()
        .await
        .unwrap();
    assert_eq!(wrong.status(), 401);
    let wrong_body: Value = wrong.json().await.unwrap();
    assert_eq!(wrong_body["error"], "invalid_password");

    // 5. Correct Argon2id password succeeds and sets signed HttpOnly; Secure; SameSite=Lax cookie
    let login = client
        .post(format!("{}/api/auth/login", h.public_url))
        .header("X-Forwarded-For", "198.51.100.11")
        .json(&json!({ "password": "correct-horse-battery-staple" }))
        .send()
        .await
        .unwrap();
    assert_eq!(login.status(), 200);
    assert!(
        login
            .headers()
            .get("cache-control")
            .unwrap()
            .to_str()
            .unwrap()
            .contains("private, no-store")
    );
    let cookie = login
        .headers()
        .get("set-cookie")
        .unwrap()
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_string();
    let login_body: Value = login.json().await.unwrap();
    assert_eq!(login_body["authenticated"], true);
    assert_eq!(login_body["email"], "owner@example.com");
    assert_eq!(login_body["auth_method"], "password");
    assert_eq!(login_body["has_passkeys"], false);
    assert_eq!(login_body["passkey_count"], 0);

    // 6. Authenticated WebAuthn passkey register/start returns real FIDO2 challenge bound to rp_id
    let reg_start_res = client
        .post(format!("{}/api/auth/passkey/register/start", h.public_url))
        .header("Cookie", &cookie)
        .json(&json!({ "label": "MacBook Pro Touch ID" }))
        .send()
        .await
        .unwrap();
    assert_eq!(reg_start_res.status(), 200);
    let reg_start: Value = reg_start_res.json().await.unwrap();
    let challenge_id = reg_start["challenge_id"].as_str().unwrap();
    assert!(!challenge_id.is_empty());
    assert_eq!(reg_start["publicKey"]["rp"]["id"], "notes.adityahimaone.space");
    assert_eq!(reg_start["publicKey"]["user"]["name"], "owner@example.com");
    assert!(reg_start["publicKey"]["challenge"].as_str().unwrap().len() >= 32);
    assert!(!reg_start["publicKey"]["pubKeyCredParams"].as_array().unwrap().is_empty());

    // 7. Forged/invalid attestation is cryptographically rejected by webauthn-rs
    let forged = client
        .post(format!("{}/api/auth/passkey/register/finish", h.public_url))
        .header("Cookie", &cookie)
        .json(&json!({
            "challenge_id": challenge_id,
            "label": "Forged Key",
            "credential": {
                "id": "fake-id",
                "rawId": "ZmFrZS1pZA",
                "type": "public-key",
                "response": {
                    "attestationObject": "o2NmbXRkbm9uZQ",
                    "clientDataJSON": "e30"
                },
                "extensions": {}
            }
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(forged.status(), 400);

    // 8. GET /api/auth/passkeys returns empty list cleanly
    let list_pk: Value = client
        .get(format!("{}/api/auth/passkeys", h.public_url))
        .header("Cookie", &cookie)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(list_pk["passkeys"].as_array().unwrap().len(), 0);

    // 9. Per-IP login rate limit triggers 429 on 11th attempt within 60s
    for _ in 0..10 {
        let r = client
            .post(format!("{}/api/auth/login", h.public_url))
            .header("X-Forwarded-For", "203.0.113.77")
            .json(&json!({ "password": "bad" }))
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 401);
    }
    let throttled = client
        .post(format!("{}/api/auth/login", h.public_url))
        .header("X-Forwarded-For", "203.0.113.77")
        .json(&json!({ "password": "bad" }))
        .send()
        .await
        .unwrap();
    assert_eq!(throttled.status(), 429);
    let throttled_body: Value = throttled.json().await.unwrap();
    assert_eq!(throttled_body["error"], "rate_limited");
}

#[tokio::test]
async fn per_device_sync_telemetry_and_tailscale_discovery() {
    let h = spawn_harness().await;
    let http = reqwest::Client::new();

    // Authenticate owner on public plane
    let login = http
        .post(format!("{}/api/auth/dev-login", h.public_url))
        .json(&json!({ "token": "test-owner-secret" }))
        .send()
        .await
        .unwrap();
    let cookie = login
        .headers()
        .get("set-cookie")
        .unwrap()
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_string();

    // Subscribe to internal SSE channel to verify device_sync_updated broadcasts
    let mut sse_rx = h.state.events_tx.subscribe();

    // Connect Android device over WS and emit partial catch-up status (80%)
    let ws_url = format!(
        "{}/sync/ws?device=aditya-s24&device_id=dev-android-s24&platform=android&since=0&token=companion-token-789",
        h.tailnet_ws_url
    );
    let (mut ws_android, _) = tokio_tungstenite::connect_async(&ws_url).await.unwrap();
    let _ = ws_android.next().await; // initial status alert

    ws_android
        .send(WsMsg::Text(
            json!({
                "type": "status",
                "device_id": "dev-android-s24",
                "device_name": "aditya-s24",
                "platform": "android",
                "last_sync_seq": 0,
                "synced_files": 80,
                "total_files": 100,
                "pending_ops": 4,
                "state": "syncing",
                "app_version": "0.2.0"
            })
            .to_string()
            .into(),
        ))
        .await
        .unwrap();

    // Wait for SSE device_sync_updated event reflecting 80% progress
    let mut saw_80 = false;
    for _ in 0..10 {
        if let Ok(Ok(ev)) = tokio::time::timeout(Duration::from_secs(2), sse_rx.recv()).await
            && ev.event_type == "device_sync_updated"
            && ev.payload["device"]["progress_pct"] == 80
        {
            saw_80 = true;
            break;
        }
    }
    assert!(saw_80, "expected SSE device_sync_updated with progress_pct=80");

    // Merge Tailscale status JSON (Self VPS Hub + Mac + Windows + Android peer)
    let ts_json = json!({
        "Self": {
            "HostName": "vm-0-16-ubuntu",
            "OS": "linux",
            "TailscaleIPs": ["100.80.220.71"],
            "Online": true
        },
        "Peer": {
            "nodekey:mac": {
                "HostName": "adityas-macbook-pro",
                "OS": "macOS",
                "TailscaleIPs": ["100.80.220.10"],
                "Online": true,
                "LastSeen": "2026-12-06T14:00:00Z"
            },
            "nodekey:win": {
                "HostName": "aditya-rtx-4070-super",
                "OS": "windows",
                "TailscaleIPs": ["100.80.220.20"],
                "Online": true,
                "LastSeen": "2026-12-06T14:00:00Z"
            },
            "nodekey:s24": {
                "HostName": "aditya-s24",
                "OS": "android",
                "TailscaleIPs": ["100.80.220.30"],
                "Online": true,
                "LastSeen": "2026-12-06T14:00:00Z"
            }
        }
    })
    .to_string();

    let peers = parse_tailscale_status_json(&ts_json).expect("parse tailscale json");
    assert_eq!(peers.len(), 4);
    sync_tailscale_peers_into_db(&h.state, &peers);

    // Check GET /api/devices (owner-authenticated) AND GET /api/plugin/devices (Bearer-authenticated)
    let web_devices: Value = http
        .get(format!("{}/api/devices", h.public_url))
        .header("Cookie", &cookie)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let plugin_devices: Value = http
        .get(format!("{}/api/plugin/devices", h.tailnet_url))
        .bearer_auth("companion-token-789")
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();

    assert_eq!(web_devices["total_files"], 3);
    assert_eq!(plugin_devices["total_files"], 3);
    let list = web_devices["devices"].as_array().unwrap();
    assert_eq!(list.len(), 4);

    // Hub is always first, role="hub", state="synced", progress_pct=100
    assert_eq!(list[0]["device_id"], "vps-hub");
    assert_eq!(list[0]["role"], "hub");
    assert_eq!(list[0]["progress_pct"], 100);
    assert_eq!(list[0]["state"], "synced");

    // Android S24 preserved its live 80% syncing progress AND picked up tailnet_ip from Tailscale merge!
    let s24 = list
        .iter()
        .find(|d| d["device_name"] == "aditya-s24")
        .expect("aditya-s24 present");
    assert_eq!(s24["platform"], "android");
    assert_eq!(s24["progress_pct"], 80);
    assert_eq!(s24["state"], "syncing");
    assert_eq!(s24["tailnet_ip"], "100.80.220.30");
    assert_eq!(s24["is_ws_connected"], true);

    // Mac OS normalized to "macos"
    let mac = list
        .iter()
        .find(|d| d["device_name"] == "adityas-macbook-pro")
        .expect("mac present");
    assert_eq!(mac["platform"], "macos");
    assert_eq!(mac["is_tailscale_online"], true);

    // Android completes catch-up -> 100% synced
    ws_android
        .send(WsMsg::Text(
            json!({
                "type": "status",
                "device_id": "dev-android-s24",
                "device_name": "aditya-s24",
                "platform": "android",
                "last_sync_seq": 0,
                "synced_files": 100,
                "total_files": 100,
                "pending_ops": 0,
                "state": "synced",
                "app_version": "0.2.0"
            })
            .to_string()
            .into(),
        ))
        .await
        .unwrap();

    tokio::time::sleep(Duration::from_millis(80)).await;
    let after: Value = http
        .get(format!("{}/api/devices", h.public_url))
        .header("Cookie", &cookie)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let s24_done = after["devices"]
        .as_array()
        .unwrap()
        .iter()
        .find(|d| d["device_name"] == "aditya-s24")
        .unwrap();
    assert_eq!(s24_done["progress_pct"], 100);
    assert_eq!(s24_done["state"], "synced");
}

#[tokio::test]
async fn remote_trigger_device_sync_pushes_ws_and_queues_offline() {
    let h = spawn_harness().await;
    let http = reqwest::Client::new();

    // Unauthenticated POST /api/devices/sync must be rejected (401)
    let unauth = http
        .post(format!("{}/api/devices/sync", h.public_url))
        .json(&json!({}))
        .send()
        .await
        .unwrap();
    assert_eq!(unauth.status(), 401);

    // Unauthenticated POST /api/plugin/devices/sync must be rejected (401)
    let unauth_plugin = http
        .post(format!("{}/api/plugin/devices/sync", h.tailnet_url))
        .json(&json!({}))
        .send()
        .await
        .unwrap();
    assert_eq!(unauth_plugin.status(), 401);

    // Authenticate owner on public plane
    let login = http
        .post(format!("{}/api/auth/dev-login", h.public_url))
        .json(&json!({ "token": "test-owner-secret" }))
        .send()
        .await
        .unwrap();
    let cookie = login
        .headers()
        .get("set-cookie")
        .unwrap()
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_string();

    // Connect MacBook Pro over WS
    let ws_mac_url = format!(
        "{}/sync/ws?device=MacBook%20Pro&device_id=dev-mac-pro&platform=macos&since=0&token=companion-token-789",
        h.tailnet_ws_url
    );
    let (mut ws_mac, _) = tokio_tungstenite::connect_async(&ws_mac_url).await.unwrap();
    // Drain initial catch-up deltas + initial status alert
    loop {
        let msg = tokio::time::timeout(Duration::from_secs(2), ws_mac.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        if let WsMsg::Text(txt) = msg {
            let v: Value = serde_json::from_str(&txt).unwrap();
            if v["type"] == "alert" && v["kind"] == "status" {
                break;
            }
        }
    }

    // Seed an offline device (Windows PC) in device_sync_status via Tailscale discovery
    let ts_json = json!({
        "Self": {
            "HostName": "vm-0-16-ubuntu",
            "OS": "linux",
            "TailscaleIPs": ["100.80.220.71"],
            "Online": true
        },
        "Peer": {
            "nodekey:win": {
                "HostName": "aditya-windows-pc",
                "OS": "windows",
                "TailscaleIPs": ["100.80.220.20"],
                "Online": false,
                "LastSeen": "2026-12-06T14:00:00Z"
            }
        }
    })
    .to_string();
    let peers = parse_tailscale_status_json(&ts_json).expect("parse tailscale json");
    sync_tailscale_peers_into_db(&h.state, &peers);

    // Trigger Sync All via owner-authenticated POST /api/devices/sync
    let resp = http
        .post(format!("{}/api/devices/sync", h.public_url))
        .header("Cookie", &cookie)
        .json(&json!({}))
        .send()
        .await
        .unwrap();
    assert_eq!(resp.status(), 200);
    let body: Value = resp.json().await.unwrap();

    let triggered: Vec<String> = serde_json::from_value(body["triggered"].clone()).unwrap();
    let offline_queued: Vec<String> =
        serde_json::from_value(body["offline_queued"].clone()).unwrap();
    assert!(
        triggered.contains(&"dev-mac-pro".to_string()),
        "expected dev-mac-pro in triggered: {body}"
    );
    assert!(
        offline_queued.iter().any(|id| id.contains("aditya-windows-pc")),
        "expected offline Windows device in offline_queued: {body}"
    );
    let msg_text = body["message"].as_str().unwrap_or("");
    assert!(msg_text.contains("MacBook Pro"));
    assert!(msg_text.contains("aditya-windows-pc"));

    // Connected Mac WS client must immediately receive { type: "sync_now", requested_at }
    let mac_frame = tokio::time::timeout(Duration::from_secs(2), ws_mac.next())
        .await
        .expect("timed out waiting for sync_now")
        .unwrap()
        .unwrap();
    let WsMsg::Text(mac_txt) = mac_frame else {
        panic!("expected text frame");
    };
    let mac_json: Value = serde_json::from_str(&mac_txt).unwrap();
    assert_eq!(mac_json["type"], "sync_now");
    assert!(mac_json["requested_at"].as_str().is_some());
    assert!(mac_json.get("target_device_id").is_none());

    // Connect a second client (Android) and test targeted sync_now via Tailnet POST /api/plugin/devices/sync
    let ws_android_url = format!(
        "{}/sync/ws?device=Android%20S24&device_id=dev-android-s24&platform=android&since=0&token=companion-token-789",
        h.tailnet_ws_url
    );
    let (mut ws_android, _) = tokio_tungstenite::connect_async(&ws_android_url)
        .await
        .unwrap();
    loop {
        let msg = tokio::time::timeout(Duration::from_secs(2), ws_android.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        if let WsMsg::Text(txt) = msg {
            let v: Value = serde_json::from_str(&txt).unwrap();
            if v["type"] == "alert" && v["kind"] == "status" {
                break;
            }
        }
    }

    let targeted_resp = http
        .post(format!("{}/api/plugin/devices/sync", h.tailnet_url))
        .bearer_auth("companion-token-789")
        .json(&json!({ "device_id": "dev-android-s24" }))
        .send()
        .await
        .unwrap();
    assert_eq!(targeted_resp.status(), 200);
    let targeted_body: Value = targeted_resp.json().await.unwrap();
    assert_eq!(targeted_body["triggered"], json!(["dev-android-s24"]));
    assert_eq!(targeted_body["offline_queued"], json!([]));

    // Android receives targeted sync_now
    let android_frame = tokio::time::timeout(Duration::from_secs(2), ws_android.next())
        .await
        .expect("timed out waiting for targeted sync_now on android")
        .unwrap()
        .unwrap();
    let WsMsg::Text(android_txt) = android_frame else {
        panic!("expected text frame");
    };
    let android_json: Value = serde_json::from_str(&android_txt).unwrap();
    assert_eq!(android_json["type"], "sync_now");
    assert_eq!(android_json["target_device_id"], "dev-android-s24");

    // Mac must NOT receive Android's targeted sync_now
    let mac_none = tokio::time::timeout(Duration::from_millis(120), ws_mac.next()).await;
    assert!(
        mac_none.is_err(),
        "mac should not receive sync_now targeted at dev-android-s24"
    );

    // Offline Windows device connecting later must receive its queued sync_now frame!
    let offline_win_id = offline_queued
        .iter()
        .find(|id| id.contains("aditya-windows-pc"))
        .unwrap()
        .clone();
    let ws_win_url = format!(
        "{}/sync/ws?device=aditya-windows-pc&device_id={}&platform=windows&since=0&token=companion-token-789",
        h.tailnet_ws_url, offline_win_id
    );
    let (mut ws_win, _) = tokio_tungstenite::connect_async(&ws_win_url).await.unwrap();
    let mut saw_queued_sync_now = false;
    for _ in 0..10 {
        let Ok(Some(Ok(WsMsg::Text(txt)))) =
            tokio::time::timeout(Duration::from_secs(2), ws_win.next()).await
        else {
            break;
        };
        let v: Value = serde_json::from_str(&txt).unwrap();
        if v["type"] == "sync_now" && v["target_device_id"] == offline_win_id {
            saw_queued_sync_now = true;
            break;
        }
    }
    assert!(
        saw_queued_sync_now,
        "offline device should receive queued sync_now upon reconnecting"
    );
}

#[tokio::test]
async fn folders_endpoint_and_inferred_tree_branches_end_to_end() {
    let h = spawn_harness().await;
    let client = reqwest::Client::new();

    // Seed real Obsidian-style folders WITHOUT tree_path frontmatter + a canvas file
    fs::create_dir_all(h.vault_dir.join("New-CPNS-2026/SKD/TWK")).unwrap();
    fs::write(
        h.vault_dir.join("New-CPNS-2026/SKD/TWK/UUD-1945.md"),
        "# UUD 1945\n\nPasal-pasal penting.\n",
    )
    .unwrap();
    fs::create_dir_all(h.vault_dir.join("Notes/Skills")).unwrap();
    fs::write(
        h.vault_dir.join("Notes/Skills/gsap-motion.md"),
        "# GSAP Motion\n\nScrollTrigger notes.\n",
    )
    .unwrap();
    fs::write(
        h.vault_dir.join("60-Canvases/Knowledge Tree.canvas"),
        r#"{"nodes":[],"edges":[]}"#,
    )
    .unwrap();
    fs::write(h.vault_dir.join("README.md"), "# Vault Root Note\n").unwrap();

    h.state.store.reindex_vault().unwrap();

    // Owner login
    let login_res = client
        .post(format!("{}/api/auth/dev-login", h.public_url))
        .json(&json!({ "token": "test-owner-secret" }))
        .send()
        .await
        .unwrap();
    assert_eq!(login_res.status(), 200);
    let cookie = login_res
        .headers()
        .get("set-cookie")
        .unwrap()
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_string();

    // 1. GET /api/folders returns complete nested folder structure + canvases + root_files
    let folders_res = client
        .get(format!("{}/api/folders", h.public_url))
        .header("Cookie", &cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(folders_res.status(), 200);
    let folders_body: Value = folders_res.json().await.unwrap();
    assert_eq!(folders_body["total_notes"], 6);
    assert_eq!(folders_body["total_canvases"], 1);
    assert_eq!(folders_body["total_files"], 7);
    assert_eq!(folders_body["root_files"].as_array().unwrap().len(), 1);
    assert_eq!(folders_body["root_files"][0]["rel_path"], "README.md");

    let top_names: Vec<&str> = folders_body["folders"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| f["name"].as_str().unwrap())
        .collect();
    assert!(top_names.contains(&"New-CPNS-2026"));
    assert!(top_names.contains(&"Notes"));
    assert!(top_names.contains(&"60-Canvases"));
    assert!(!top_names.contains(&"Keys"));
    assert!(!top_names.contains(&"Finance"));

    // 2. GET /api/tree includes inferred branches + Vault / Other for unmatched root note
    let tree_res = client
        .get(format!("{}/api/tree", h.public_url))
        .header("Cookie", &cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(tree_res.status(), 200);
    let tree_body: Value = tree_res.json().await.unwrap();
    assert_eq!(tree_body["total_notes"], 6);
    assert_eq!(tree_body["unclassified_count"], 1);
    assert_eq!(tree_body["unclassified_notes"].as_array().unwrap().len(), 1);

    let roots = tree_body["roots"].as_array().unwrap();
    let study = roots.iter().find(|r| r["id"] == "study").unwrap();
    assert_eq!(study["note_count"], 1);
    let skills = roots.iter().find(|r| r["id"] == "skills").unwrap();
    assert_eq!(skills["note_count"], 1);
    let other = roots.iter().find(|r| r["id"] == "unclassified").unwrap();
    assert_eq!(other["label"], "Vault / Other");
    assert_eq!(other["note_count"], 1);

    // 3. GET /api/notes?limit=5000 succeeds and returns all 6 notes cleanly
    let notes_res = client
        .get(format!("{}/api/notes?limit=5000", h.public_url))
        .header("Cookie", &cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(notes_res.status(), 200);
    let notes_body: Value = notes_res.json().await.unwrap();
    assert_eq!(notes_body["notes"].as_array().unwrap().len(), 6);
}

#[tokio::test]
async fn v3_crud_trash_hygiene_and_enriched_metadata_endpoints() {
    let h = spawn_harness().await;
    let client = reqwest::Client::new();

    // Seed additional files for hygiene & CRUD
    fs::create_dir_all(h.vault_dir.join("CPNS-2026")).unwrap();
    fs::write(
        h.vault_dir.join("CPNS-2026/MOC-CPNS.sync-conflict-20260601.md"),
        "# Conflict\n\nTiny conflict artifact.\n",
    )
    .unwrap();
    fs::write(h.vault_dir.join("Untitled.md"), "").unwrap();
    fs::write(
        h.vault_dir.join("30-Knowledge/Dev/link-parent.md"),
        "# Parent\n\nReferencing [[30-Knowledge/Dev/public-guide]].\n",
    )
    .unwrap();
    h.state.store.reindex_vault().unwrap();

    // 1. Unauthenticated access checks:
    //    - /api/notes/recent, /api/notes/bulk-trash, /api/notes/bulk-move, PATCH rename, DELETE -> 401
    //    - /api/studio/hygiene/* and /api/studio/trash* -> strict 404 stealth!
    assert_eq!(
        client
            .get(format!("{}/api/notes/recent", h.public_url))
            .send()
            .await
            .unwrap()
            .status(),
        401
    );
    assert_eq!(
        client
            .post(format!("{}/api/notes/bulk-trash", h.public_url))
            .json(&json!({ "paths": ["Untitled.md"] }))
            .send()
            .await
            .unwrap()
            .status(),
        401
    );
    assert_eq!(
        client
            .post(format!("{}/api/studio/hygiene/scan", h.public_url))
            .json(&json!({ "include_jev": false }))
            .send()
            .await
            .unwrap()
            .status(),
        404
    );
    assert_eq!(
        client
            .get(format!("{}/api/studio/hygiene/preview?path=Untitled.md", h.public_url))
            .send()
            .await
            .unwrap()
            .status(),
        404
    );
    assert_eq!(
        client
            .get(format!("{}/api/studio/trash", h.public_url))
            .send()
            .await
            .unwrap()
            .status(),
        404
    );

    // Owner login
    let login_res = client
        .post(format!("{}/api/auth/dev-login", h.public_url))
        .json(&json!({ "token": "test-owner-secret" }))
        .send()
        .await
        .unwrap();
    assert_eq!(login_res.status(), 200);
    let cookie = login_res
        .headers()
        .get("set-cookie")
        .unwrap()
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_string();

    // 2. Enriched metadata on GET /api/notes/recent, GET /api/tree, GET /api/folders
    let recent: Value = client
        .get(format!("{}/api/notes/recent?limit=10", h.public_url))
        .header("Cookie", &cookie)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let recent_arr = recent["notes"].as_array().unwrap();
    assert!(!recent_arr.is_empty());
    let pub_summary = recent_arr
        .iter()
        .find(|n| n["rel_path"] == "30-Knowledge/Dev/public-guide.md")
        .expect("public-guide in recent");
    assert!(pub_summary["excerpt"].as_str().unwrap().len() > 5);
    assert!(pub_summary["size_bytes"].as_u64().unwrap() > 10);
    assert!(pub_summary["backlink_count"].as_u64().unwrap() >= 1);

    let folders: Value = client
        .get(format!("{}/api/folders", h.public_url))
        .header("Cookie", &cookie)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(folders["total_notes"].as_u64().unwrap() >= 4);

    // 3. PATCH /api/notes/:slug/rename rewrites wikilinks and updates slug/path
    let rename_res = client
        .patch(format!("{}/api/notes/public-guide/rename", h.public_url))
        .header("Cookie", &cookie)
        .json(&json!({ "new_rel_path": "30-Knowledge/Dev/public-guide-v3.md" }))
        .send()
        .await
        .unwrap();
    assert_eq!(rename_res.status(), 200);
    let rename_body: Value = rename_res.json().await.unwrap();
    assert_eq!(rename_body["ok"], true);
    assert_eq!(rename_body["new_rel_path"], "30-Knowledge/Dev/public-guide-v3.md");
    assert!(rename_body["rewritten_links_count"].as_u64().unwrap() >= 1);
    assert_eq!(rename_body["note"]["slug"], "public-guide-v3");

    // 4. POST /api/studio/hygiene/scan + GET /api/studio/hygiene/preview
    let scan_res = client
        .post(format!("{}/api/studio/hygiene/scan", h.public_url))
        .header("Cookie", &cookie)
        .json(&json!({ "include_jev": false }))
        .send()
        .await
        .unwrap();
    assert_eq!(scan_res.status(), 200);
    let scan_body: Value = scan_res.json().await.unwrap();
    assert!(!scan_body["sync_conflicts"].as_array().unwrap().is_empty());
    assert!(!scan_body["empty_untitled"].as_array().unwrap().is_empty());

    let prev_res = client
        .get(format!(
            "{}/api/studio/hygiene/preview?path=CPNS-2026/MOC-CPNS.sync-conflict-20260601.md",
            h.public_url
        ))
        .header("Cookie", &cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(prev_res.status(), 200);
    let prev_body: Value = prev_res.json().await.unwrap();
    assert!(prev_body["content"].as_str().unwrap().contains("Tiny conflict artifact"));
    // Preview strictly blocks traversal & vault-only
    assert_eq!(
        client
            .get(format!("{}/api/studio/hygiene/preview?path=../secret.txt", h.public_url))
            .header("Cookie", &cookie)
            .send()
            .await
            .unwrap()
            .status(),
        400
    );
    assert_eq!(
        client
            .get(format!("{}/api/studio/hygiene/preview?path=Keys/secret.md", h.public_url))
            .header("Cookie", &cookie)
            .send()
            .await
            .unwrap()
            .status(),
        404
    );

    // 5. POST /api/notes/bulk-trash + GET /api/studio/trash + restore + DELETE single + empty trash
    let bulk_res = client
        .post(format!("{}/api/notes/bulk-trash", h.public_url))
        .header("Cookie", &cookie)
        .json(&json!({
            "paths": [
                "CPNS-2026/MOC-CPNS.sync-conflict-20260601.md",
                "Untitled.md"
            ],
            "reason": "hygiene_scan"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(bulk_res.status(), 200);
    let bulk_body: Value = bulk_res.json().await.unwrap();
    assert_eq!(bulk_body["trashed_count"], 2);

    let trash_list: Value = client
        .get(format!("{}/api/studio/trash", h.public_url))
        .header("Cookie", &cookie)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(trash_list["total_count"], 2);

    // Restore one trashed item
    let first_id = trash_list["items"][0]["id"].as_str().unwrap().to_string();
    let restore_res = client
        .post(format!("{}/api/studio/trash/{first_id}/restore", h.public_url))
        .header("Cookie", &cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(restore_res.status(), 200);
    let restore_body: Value = restore_res.json().await.unwrap();
    assert_eq!(restore_body["ok"], true);

    // Soft-delete note via DELETE /api/notes/:slug
    let del_res = client
        .delete(format!("{}/api/notes/public-guide-v3", h.public_url))
        .header("Cookie", &cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(del_res.status(), 200);
    let del_body: Value = del_res.json().await.unwrap();
    assert_eq!(del_body["ok"], true);
    assert_eq!(del_body["deleted_rel_path"], "30-Knowledge/Dev/public-guide-v3.md");

    // Empty Trash permanently purges remaining items
    let empty_res = client
        .post(format!("{}/api/studio/trash/empty", h.public_url))
        .header("Cookie", &cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(empty_res.status(), 200);
    let empty_body: Value = empty_res.json().await.unwrap();
    assert_eq!(empty_body["purged_count"], 2);

    let trash_after: Value = client
        .get(format!("{}/api/studio/trash", h.public_url))
        .header("Cookie", &cookie)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(trash_after["total_count"], 0);

    // 6. POST /api/notes/bulk-move moves a note into a new target directory
    let move_res = client
        .post(format!("{}/api/notes/bulk-move", h.public_url))
        .header("Cookie", &cookie)
        .json(&json!({
            "paths": ["30-Knowledge/Dev/link-parent.md"],
            "target_dir": "10-Projects/Moved"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(move_res.status(), 200);
    let move_body: Value = move_res.json().await.unwrap();
    assert_eq!(move_body["moved_count"], 1);
    assert_eq!(
        move_body["moved"][0]["new_rel_path"],
        "10-Projects/Moved/link-parent.md"
    );
    assert!(h.vault_dir.join("10-Projects/Moved/link-parent.md").exists());
}

#[tokio::test]
async fn folder_trash_rename_and_static_brand_asset_mimes() {
    let h = spawn_harness().await;
    let client = reqwest::Client::new();

    // 0. Static brand asset MIME type mapping guarantees
    use brain_server::web::static_embed::content_type_for_asset;
    assert_eq!(content_type_for_asset("favicon.svg"), "image/svg+xml");
    assert_eq!(content_type_for_asset("logo.svg"), "image/svg+xml");
    assert_eq!(content_type_for_asset("logo-dark.svg"), "image/svg+xml");
    assert_eq!(content_type_for_asset("apple-touch-icon.png"), "image/png");
    assert_eq!(content_type_for_asset("icon-192.png"), "image/png");
    assert_eq!(content_type_for_asset("icon-512.png"), "image/png");
    assert_eq!(
        content_type_for_asset("manifest.webmanifest"),
        "application/manifest+json"
    );

    // 1. Unauthenticated POST /api/folders/trash & /api/folders/rename -> 401
    assert_eq!(
        client
            .post(format!("{}/api/folders/trash", h.public_url))
            .json(&json!({ "path": "TestDelete" }))
            .send()
            .await
            .unwrap()
            .status(),
        401
    );
    assert_eq!(
        client
            .post(format!("{}/api/folders/rename", h.public_url))
            .json(&json!({ "old_path": "TestDelete", "new_path": "Renamed" }))
            .send()
            .await
            .unwrap()
            .status(),
        401
    );

    // Owner login
    let login = client
        .post(format!("{}/api/auth/dev-login", h.public_url))
        .json(&json!({ "token": "test-owner-secret" }))
        .send()
        .await
        .unwrap();
    assert_eq!(login.status(), 200);
    let cookie = login
        .headers()
        .get("set-cookie")
        .unwrap()
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_string();

    // 2. Protected / invalid paths -> 400 Bad Request
    for bad in [
        "",
        "/",
        ".",
        "..",
        "Test/../Other",
        "_system",
        "_system/_trash",
        ".git",
        ".obsidian",
        ".stfolder",
        "Keys",
        "Finance",
        "Notes/Keys",
        "Notes/Finance",
    ] {
        let res = client
            .post(format!("{}/api/folders/trash", h.public_url))
            .header("Cookie", &cookie)
            .json(&json!({ "path": bad }))
            .send()
            .await
            .unwrap();
        assert_eq!(
            res.status(),
            400,
            "expected 400 for POST /api/folders/trash path={bad:?}"
        );
    }

    // Seed nested folder with .md + .canvas + empty folder + external referencing note
    fs::create_dir_all(h.vault_dir.join("TestDelete/Sub")).unwrap();
    fs::write(
        h.vault_dir.join("TestDelete/Sub/a.md"),
        "# Note A\n\nInside nested subfolder.\n",
    )
    .unwrap();
    fs::write(
        h.vault_dir.join("TestDelete/b.md"),
        "# Note B\n\nInside parent folder.\n",
    )
    .unwrap();
    fs::write(
        h.vault_dir.join("TestDelete/Sub/map.canvas"),
        r#"{"nodes":[],"edges":[]}"#,
    )
    .unwrap();
    fs::create_dir_all(h.vault_dir.join("EmptyDir")).unwrap();
    fs::create_dir_all(h.vault_dir.join("KeepMe")).unwrap();
    fs::write(
        h.vault_dir.join("KeepMe/ref.md"),
        "# Ref\n\nPoints to [[TestDelete/Sub/a]].\n",
    )
    .unwrap();
    h.state.store.reindex_vault().unwrap();

    // Subscribe to WS broadcast + SSE events to verify real-time deltas
    let mut ws_rx = h.state.ws_tx.subscribe();
    let mut sse_rx = h.state.events_tx.subscribe();

    // 3. Delete empty folder -> 200, trashed_count: 0, removed_empty_dirs: 1
    let empty_res = client
        .post(format!("{}/api/folders/trash", h.public_url))
        .header("Cookie", &cookie)
        .json(&json!({ "path": "EmptyDir" }))
        .send()
        .await
        .unwrap();
    assert_eq!(empty_res.status(), 200);
    let empty_body: Value = empty_res.json().await.unwrap();
    assert_eq!(empty_body["ok"], true);
    assert_eq!(empty_body["folder_path"], "EmptyDir");
    assert_eq!(empty_body["trashed_count"], 0);
    assert_eq!(empty_body["removed_empty_dirs"], 1);
    assert!(!h.vault_dir.join("EmptyDir").exists());

    // Drain SSE from empty delete
    while sse_rx.try_recv().is_ok() {}

    // 4. Rename folder first -> moves files, preserves wikilinks, broadcasts WS rename + SSE note_changed
    let conflict_res = client
        .post(format!("{}/api/folders/rename", h.public_url))
        .header("Cookie", &cookie)
        .json(&json!({ "old_path": "TestDelete", "new_path": "KeepMe" }))
        .send()
        .await
        .unwrap();
    assert_eq!(conflict_res.status(), 409);

    let rename_res = client
        .post(format!("{}/api/folders/rename", h.public_url))
        .header("Cookie", &cookie)
        .json(&json!({ "old_path": "TestDelete", "new_path": "MovedFolder" }))
        .send()
        .await
        .unwrap();
    assert_eq!(rename_res.status(), 200);
    let rename_body: Value = rename_res.json().await.unwrap();
    assert_eq!(rename_body["ok"], true);
    assert_eq!(rename_body["old_path"], "TestDelete");
    assert_eq!(rename_body["new_path"], "MovedFolder");
    assert_eq!(rename_body["moved_files"], 3);
    assert_eq!(rename_body["rewritten_links_count"], 1);
    assert!(!h.vault_dir.join("TestDelete").exists());
    assert!(h.vault_dir.join("MovedFolder/Sub/a.md").exists());

    let ref_content = fs::read_to_string(h.vault_dir.join("KeepMe/ref.md")).unwrap();
    assert!(ref_content.contains("[[MovedFolder/Sub/a]]"));

    let mut ws_renames = 0usize;
    while let Ok(frame) = ws_rx.try_recv() {
        if let brain_server::state::WsBroadcastFrame::Delta { op, .. } = frame
            && op == "rename"
        {
            ws_renames += 1;
        }
    }
    assert_eq!(ws_renames, 3);

    let mut sse_changed = 0usize;
    let mut sse_tree_mut = false;
    while let Ok(ev) = sse_rx.try_recv() {
        if ev.event_type == "note_changed" {
            sse_changed += 1;
        } else if ev.event_type == "KnowledgeTreeMutated" {
            sse_tree_mut = true;
        }
    }
    assert_eq!(sse_changed, 3);
    assert!(sse_tree_mut);

    // 5. Soft-delete the renamed nested folder -> moves all 3 files to _system/_trash/, removes empty dirs
    let trash_res = client
        .post(format!("{}/api/folders/trash", h.public_url))
        .header("Cookie", &cookie)
        .json(&json!({ "path": "MovedFolder" }))
        .send()
        .await
        .unwrap();
    assert_eq!(trash_res.status(), 200);
    let trash_body: Value = trash_res.json().await.unwrap();
    assert_eq!(trash_body["ok"], true);
    assert_eq!(trash_body["folder_path"], "MovedFolder");
    assert_eq!(trash_body["trashed_count"], 3);
    assert_eq!(trash_body["trash_count"], 3);
    assert_eq!(trash_body["removed_empty_dirs"], 2);
    let trashed_items = trash_body["trashed_items"].as_array().unwrap();
    assert_eq!(trashed_items.len(), 3);
    assert!(!h.vault_dir.join("MovedFolder").exists());

    let mut ws_deletes = 0usize;
    while let Ok(frame) = ws_rx.try_recv() {
        if let brain_server::state::WsBroadcastFrame::Delta { op, .. } = frame
            && op == "delete"
        {
            ws_deletes += 1;
        }
    }
    assert_eq!(ws_deletes, 3);

    let mut sse_individual_deleted = 0usize;
    let mut sse_batch_deleted = Vec::new();
    while let Ok(ev) = sse_rx.try_recv() {
        if ev.event_type == "note_deleted" {
            sse_individual_deleted += 1;
        } else if ev.event_type == "vault_batch_deleted" {
            sse_batch_deleted.push(ev);
        }
    }
    assert_eq!(
        sse_individual_deleted, 0,
        "folder trash must NOT emit N individual note_deleted SSE events"
    );
    assert_eq!(sse_batch_deleted.len(), 1);
    assert_eq!(sse_batch_deleted[0].payload["folder_path"], "MovedFolder");
    assert_eq!(sse_batch_deleted[0].payload["trashed_count"], 3);
    assert_eq!(sse_batch_deleted[0].payload["trash_count"], 3);
    assert_eq!(
        sse_batch_deleted[0].payload["paths"]
            .as_array()
            .unwrap()
            .len(),
        3
    );

    // Folder must be gone from /api/folders and notes gone from /api/notes
    let folders_after: Value = client
        .get(format!("{}/api/folders", h.public_url))
        .header("Cookie", &cookie)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let folder_names: Vec<&str> = folders_after["folders"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| f["name"].as_str().unwrap())
        .collect();
    assert!(!folder_names.contains(&"MovedFolder"));
    assert!(folder_names.contains(&"KeepMe"));

    let notes_after: Value = client
        .get(format!("{}/api/notes?limit=500", h.public_url))
        .header("Cookie", &cookie)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(
        notes_after["notes"]
            .as_array()
            .unwrap()
            .iter()
            .all(|n| !n["rel_path"].as_str().unwrap().starts_with("MovedFolder/"))
    );

    // Restoring all 3 trashed items from Trash Bin brings the folder & files back!
    for item in trashed_items {
        let id = item["id"].as_str().unwrap();
        let r = client
            .post(format!("{}/api/studio/trash/{id}/restore", h.public_url))
            .header("Cookie", &cookie)
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), 200);
    }
    assert!(h.vault_dir.join("MovedFolder/Sub/a.md").exists());
    assert!(h.vault_dir.join("MovedFolder/b.md").exists());
    assert!(h.vault_dir.join("MovedFolder/Sub/map.canvas").exists());

    let folders_restored: Value = client
        .get(format!("{}/api/folders", h.public_url))
        .header("Cookie", &cookie)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(
        folders_restored["folders"]
            .as_array()
            .unwrap()
            .iter()
            .any(|f| f["name"] == "MovedFolder")
    );
}

#[tokio::test]
async fn batched_folder_trash_single_sse_and_bulk_restore_endpoint() {
    let h = spawn_harness().await;
    let client = reqwest::Client::new();

    // 1. Unauthenticated POST /api/studio/trash/bulk-restore MUST return strict 404 stealth
    let unauth = client
        .post(format!("{}/api/studio/trash/bulk-restore", h.public_url))
        .json(&json!({ "ids": ["fake-id"] }))
        .send()
        .await
        .unwrap();
    assert_eq!(unauth.status(), 404);

    // Owner login
    let login = client
        .post(format!("{}/api/auth/dev-login", h.public_url))
        .json(&json!({ "token": "test-owner-secret" }))
        .send()
        .await
        .unwrap();
    assert_eq!(login.status(), 200);
    let cookie = login
        .headers()
        .get("set-cookie")
        .unwrap()
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_string();

    // 2. Seed nested folder with 12 .md notes + 2 .canvas files = 14 files
    fs::create_dir_all(h.vault_dir.join("BatchFolder/Nested")).unwrap();
    for i in 0..12 {
        let rel = if i < 6 {
            format!("BatchFolder/note-{i:02}.md")
        } else {
            format!("BatchFolder/Nested/note-{i:02}.md")
        };
        fs::write(
            h.vault_dir.join(&rel),
            format!("# Batch Note {i:02}\n\nContent for batched SSE test.\n"),
        )
        .unwrap();
    }
    fs::write(
        h.vault_dir.join("BatchFolder/map-a.canvas"),
        r#"{"nodes":[],"edges":[]}"#,
    )
    .unwrap();
    fs::write(
        h.vault_dir.join("BatchFolder/Nested/map-b.canvas"),
        r#"{"nodes":[],"edges":[]}"#,
    )
    .unwrap();
    h.state.store.reindex_vault().unwrap();

    // Open a real HTTP SSE connection to `/api/events` to verify wire-level `event: vault_batch_deleted`
    let mut sse_resp = client
        .get(format!("{}/api/events", h.public_url))
        .header("Cookie", &cookie)
        .send()
        .await
        .unwrap();
    assert_eq!(sse_resp.status(), 200);
    let mut internal_sse_rx = h.state.events_tx.subscribe();
    let mut ws_rx = h.state.ws_tx.subscribe();

    // 3. Trash entire folder -> 1 single `vault_batch_deleted` SSE event, 0 `note_deleted`, 14 WS deletes
    let trash_res = client
        .post(format!("{}/api/folders/trash", h.public_url))
        .header("Cookie", &cookie)
        .json(&json!({ "path": "BatchFolder" }))
        .send()
        .await
        .unwrap();
    assert_eq!(trash_res.status(), 200);
    let trash_body: Value = trash_res.json().await.unwrap();
    assert_eq!(trash_body["ok"], true);
    assert_eq!(trash_body["folder_path"], "BatchFolder");
    assert_eq!(trash_body["trashed_count"], 14);
    assert_eq!(trash_body["trash_count"], 14);
    let trashed_items = trash_body["trashed_items"].as_array().unwrap();
    assert_eq!(trashed_items.len(), 14);
    assert!(!h.vault_dir.join("BatchFolder").exists());

    // Read the wire SSE frame from `/api/events`
    let sse_chunk = tokio::time::timeout(Duration::from_secs(3), async {
        let mut buf = String::new();
        while let Ok(Some(bytes)) = sse_resp.chunk().await {
            buf.push_str(&String::from_utf8_lossy(&bytes));
            if buf.contains("event: vault_batch_deleted") && buf.contains("\n\n") {
                return buf;
            }
        }
        buf
    })
    .await
    .expect("timed out waiting for vault_batch_deleted SSE event");
    assert!(sse_chunk.contains("event: vault_batch_deleted"));
    assert!(
        !sse_chunk.contains("event: note_deleted"),
        "wire SSE must not emit per-file note_deleted events"
    );
    let data_line = sse_chunk
        .lines()
        .find(|l| l.starts_with("data: "))
        .expect("SSE data line")
        .strip_prefix("data: ")
        .unwrap();
    let sse_json: Value = serde_json::from_str(data_line).unwrap();
    assert_eq!(sse_json["type"], "vault_batch_deleted");
    assert_eq!(sse_json["folder_path"], "BatchFolder");
    assert_eq!(sse_json["trashed_count"], 14);
    assert_eq!(sse_json["trash_count"], 14);
    assert_eq!(sse_json["paths"].as_array().unwrap().len(), 14);
    assert!(sse_json["timestamp"].as_str().is_some());

    // Confirm broadcast channel had strictly 1 vault_batch_deleted and 0 note_deleted
    let mut batch_events = 0usize;
    let mut single_events = 0usize;
    while let Ok(ev) = internal_sse_rx.try_recv() {
        if ev.event_type == "vault_batch_deleted" {
            batch_events += 1;
        } else if ev.event_type == "note_deleted" {
            single_events += 1;
        }
    }
    assert_eq!(batch_events, 1);
    assert_eq!(single_events, 0);

    let mut ws_deletes = 0usize;
    while let Ok(frame) = ws_rx.try_recv() {
        if let brain_server::state::WsBroadcastFrame::Delta { op, .. } = frame
            && op == "delete"
        {
            ws_deletes += 1;
        }
    }
    assert_eq!(ws_deletes, 14);

    // 4. POST /api/studio/trash/bulk-restore restores all 14 items cleanly
    let ids: Vec<String> = trashed_items
        .iter()
        .map(|it| it["id"].as_str().unwrap().to_string())
        .collect();
    let restore_res = client
        .post(format!("{}/api/studio/trash/bulk-restore", h.public_url))
        .header("Cookie", &cookie)
        .json(&json!({ "ids": ids }))
        .send()
        .await
        .unwrap();
    assert_eq!(restore_res.status(), 200);
    let restore_body: Value = restore_res.json().await.unwrap();
    assert_eq!(restore_body["ok"], true);
    assert_eq!(restore_body["restored_count"], 14);
    assert_eq!(restore_body["restored_paths"].as_array().unwrap().len(), 14);
    assert!(restore_body["failed"].as_array().unwrap().is_empty());
    assert_eq!(restore_body["trash_count"], 0);

    assert!(h.vault_dir.join("BatchFolder/note-00.md").exists());
    assert!(h.vault_dir.join("BatchFolder/Nested/note-11.md").exists());
    assert!(h.vault_dir.join("BatchFolder/map-a.canvas").exists());
    assert!(h.vault_dir.join("BatchFolder/Nested/map-b.canvas").exists());

    // 5. POST /api/notes/bulk-trash returns trash_count and emits strictly 1 vault_batch_deleted (folder_path: null)
    while internal_sse_rx.try_recv().is_ok() {}
    let bulk_res = client
        .post(format!("{}/api/notes/bulk-trash", h.public_url))
        .header("Cookie", &cookie)
        .json(&json!({
            "paths": ["BatchFolder/note-00.md", "BatchFolder/note-01.md"],
            "reason": "bulk_test"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(bulk_res.status(), 200);
    let bulk_body: Value = bulk_res.json().await.unwrap();
    assert_eq!(bulk_body["ok"], true);
    assert_eq!(bulk_body["trashed_count"], 2);
    assert_eq!(bulk_body["trash_count"], 2);

    let mut bulk_sse_batch = 0usize;
    let mut bulk_sse_single = 0usize;
    while let Ok(ev) = internal_sse_rx.try_recv() {
        if ev.event_type == "vault_batch_deleted" {
            bulk_sse_batch += 1;
            assert!(ev.payload["folder_path"].is_null());
            assert_eq!(ev.payload["trashed_count"], 2);
            assert_eq!(ev.payload["trash_count"], 2);
        } else if ev.event_type == "note_deleted" {
            bulk_sse_single += 1;
        }
    }
    assert_eq!(bulk_sse_batch, 1);
    assert_eq!(bulk_sse_single, 0);
}



async fn mcp_call(h: &TestHarness, token: &str, name: &str, args: Value) -> Value {
    reqwest::Client::new()
        .post(format!("{}/mcp", h.tailnet_url))
        .bearer_auth(token)
        .json(&json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": name, "arguments": args } }))
        .send()
        .await
        .unwrap()
        .json::<Value>()
        .await
        .unwrap()["result"]
        .clone()
}

fn payload(result: &Value) -> Value {
    serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap()
}

#[tokio::test]
async fn sync_and_plugin_routes_are_for_devices_and_the_owner_only() {
    let h = spawn_harness().await;
    let http = reqwest::Client::new();
    let get = |path: &str, token: &str| {
        http.get(format!("{}{path}", h.tailnet_url)).bearer_auth(token).send()
    };
    for path in [
        "/sync/changes?since=0",
        "/sync/file?path=30-Knowledge/Dev/public-guide.md",
        "/sync/manifest",
        "/api/plugin/proposals",
        "/api/plugin/devices",
    ] {
        for agent in ["ag-token-123", "sp-token-456"] {
            assert_eq!(get(path, agent).await.unwrap().status(), 403, "{path} {agent}");
        }
        for allowed in ["mac-device-token", "companion-token-789", "test-owner-secret"] {
            assert_eq!(get(path, allowed).await.unwrap().status(), 200, "{path} {allowed}");
        }
    }
    let mcp = http
        .post(format!("{}/mcp", h.tailnet_url))
        .bearer_auth("mac-device-token")
        .json(&json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }))
        .send()
        .await
        .unwrap();
    assert_eq!(mcp.status(), 403);
    assert!(
        tokio_tungstenite::connect_async(format!("{}/sync/ws?token=ag-token-123", h.tailnet_ws_url))
            .await
            .is_err()
    );

    // The same refusal when the token comes in the first frame.
    let (mut ws, _) = tokio_tungstenite::connect_async(format!("{}/sync/ws", h.tailnet_ws_url))
        .await
        .unwrap();
    ws.send(WsMsg::Text(json!({ "type": "auth", "token": "ag-token-123" }).to_string().into()))
        .await
        .unwrap();
    let reply = ws.next().await.unwrap().unwrap().into_text().unwrap();
    assert!(reply.contains("\"type\":\"error\""), "{reply}");
}

#[tokio::test]
async fn catch_up_pages_and_manifest_lists_what_a_device_should_hold() {
    let h = spawn_harness().await;
    let http = reqwest::Client::new();
    for i in 0..5 {
        h.state
            .store
            .write_note_atomic(brain_core::WriteRequest {
                rel_path: format!("00-Inbox/n{i}.md"),
                content: format!("# Note {i}\n"),
                base_sha256: None,
                actor: brain_core::Actor::Human("test".into()),
                ensure_id: true,
            })
            .unwrap();
    }
    let get = async |path: String| -> Value {
        http.get(format!("{}{path}", h.tailnet_url))
            .bearer_auth("mac-device-token")
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap()
    };
    let (mut since, mut pages, mut seen) = (0, 0, Vec::new());
    loop {
        let page = get(format!("/sync/changes?since={since}&limit=2")).await;
        for c in page["changes"].as_array().unwrap() {
            if let Some(content) = c["content"].as_str() {
                assert_eq!(c["content_sha256"], sha256_hex(content.as_bytes()));
            }
            seen.push(c["rel_path"].as_str().unwrap().to_string());
        }
        since = page["next_since"].as_i64().unwrap();
        pages += 1;
        assert!(pages < 20);
        if page["has_more"] != true {
            assert_eq!(page["latest_seq"].as_i64().unwrap(), since);
            break;
        }
    }
    for i in 0..5 {
        assert!(seen.contains(&format!("00-Inbox/n{i}.md")));
    }

    let manifest = get("/sync/manifest".to_string()).await;
    let paths: Vec<&str> = manifest["files"].as_array().unwrap().iter().map(|f| f["rel_path"].as_str().unwrap()).collect();
    assert!(paths.contains(&"00-Inbox/n0.md"));
    assert!(paths.iter().all(|p| !p.starts_with("Keys/") && !p.starts_with("Finance/") && !p.starts_with('.') && !p.starts_with("_system/_trash")));
}

#[tokio::test]
async fn vault_tools_give_map_and_status_within_the_read_prefixes() {
    let h = spawn_harness().await;

    let map = payload(&mcp_call(&h, "ag-token-123", "vault_map", json!({})).await);
    assert_eq!(map["notes"].as_array().unwrap().len(), 3);
    assert_eq!(map["links"].as_array().unwrap().len(), 2);
    let again = payload(&mcp_call(&h, "ag-token-123", "vault_map", json!({ "since": map["version"] })).await);
    assert_eq!(again["unchanged"], true);

    let narrow = payload(&mcp_call(&h, "sp-token-456", "vault_map", json!({})).await);
    assert_eq!(narrow["notes"].as_array().unwrap().len(), 0);
    assert_eq!(narrow["folders"].as_array().unwrap().len(), 0);

    let tailscale = parse_tailscale_status_json(
        r#"{"Self":{"ID":"a","HostName":"hub","OS":"linux","TailscaleIPs":["100.64.0.1"],"Online":true},
            "Peer":{"k":{"ID":"b","HostName":"pc","OS":"windows","TailscaleIPs":["100.64.0.2"],"Online":true}}}"#,
    )
    .unwrap();
    sync_tailscale_peers_into_db(&h.state, &tailscale);
    let status = mcp_call(&h, "ag-token-123", "vault_status", json!({})).await;
    assert!(!status["content"][0]["text"].as_str().unwrap().contains("100.64"));
    let pc = payload(&status)["devices"].as_array().unwrap().iter().find(|d| d["name"] == "pc").unwrap().clone();
    assert_eq!(pc["state"], "never");
    assert!(pc["last_synced_at"].is_null());

    // Counts cover the whole hub, and say how much of each folder this token is shown.
    let counts = |v: &serde_json::Value, key: &str| -> u64 {
        v["folders"].as_array().unwrap().iter().map(|f| f[key].as_u64().unwrap()).sum()
    };
    let wide = payload(&status);
    assert_eq!(counts(&wide, "total"), wide["total_notes"].as_u64().unwrap());
    assert_eq!(counts(&wide, "visible"), 3);
    let limited = payload(&mcp_call(&h, "sp-token-456", "vault_status", json!({})).await);
    assert_eq!(counts(&limited, "total"), counts(&wide, "total"));
    assert_eq!(counts(&limited, "visible"), 0);

    let denied = mcp_call(&h, "ag-token-123", "request_sync", json!({})).await;
    assert_eq!(denied["isError"], true);
    let asked = mcp_call(&h, "companion-token-789", "request_sync", json!({})).await;
    assert_eq!(asked["isError"], false);
}
