use std::fs;
use std::sync::Arc;
use std::time::Duration;

use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use tempfile::TempDir;
use tokio::net::TcpListener;
use tokio_tungstenite::tungstenite::Message as WsMsg;

use brain_core::{AgentConfig, BrainConfig, sync_store::sha256_hex};
use brain_server::{build_public_router, build_tailnet_router, init_runtime_state};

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

    let cfg = BrainConfig {
        vault_dir: vault_dir.clone(),
        db_path,
        owner_email: Some("owner@example.com".to_string()),
        owner_dev_token: Some("test-owner-secret".to_string()),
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
            },
            AgentConfig {
                id: "stockpick-bot".to_string(),
                token: "sp-token-456".to_string(),
                read_prefixes: vec!["40-Agents/Stockpick-Daily/".to_string()],
                write_prefixes: vec!["40-Agents/Stockpick-Daily/".to_string()],
                can_propose: false,
                rate_limit_rpm: 120,
            },
            AgentConfig {
                id: "brain-companion".to_string(),
                token: "companion-token-789".to_string(),
                read_prefixes: vec!["*".to_string()],
                write_prefixes: vec!["*".to_string()],
                can_propose: true,
                rate_limit_rpm: 600,
            },
        ],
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
async fn zero_leak_404_ssr_and_cache_control() {
    let h = spawn_harness().await;
    let client = reqwest::Client::new();

    // 1. Unauthenticated private note API & SSR MUST return 404 (never 403)
    let r = client
        .get(format!("{}/api/notes/private-architecture", h.public_url))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 404);

    let r = client
        .get(format!("{}/n/private-architecture", h.public_url))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 404);

    // 2. Unauthenticated studio routes MUST return 404 (never 403)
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

    // 3. Public /api/notes, /api/search, /api/tree, /api/graph NEVER leak private or vault-only
    let notes_json: Value = client
        .get(format!("{}/api/notes", h.public_url))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let notes_str = notes_json.to_string();
    assert!(notes_str.contains("public-guide"));
    assert!(!notes_str.contains("private-architecture"));
    assert!(!notes_str.contains("API Keys"));
    assert!(!notes_str.contains("Bank Account"));

    let search_json: Value = client
        .get(format!("{}/api/search?q=secret", h.public_url))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(search_json["hits"].as_array().unwrap().len(), 0);

    // 4. Rust HTML/OG injection on /n/public-guide scrubs private wikilink to plain text
    let ssr_html = client
        .get(format!("{}/n/public-guide", h.public_url))
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(ssr_html.contains("<title>Public Guide — Living Brain</title>"));
    assert!(ssr_html.contains(r#"property="og:title" content="Public Guide""#));
    assert!(ssr_html.contains(r#"<article id="ssr-note""#));
    assert!(ssr_html.contains(r#"<span class="wikilink-scrubbed">"#));
    assert!(!ssr_html.contains(r#"href="/n/private-architecture""#));
    assert!(ssr_html.contains(r#"href="/n/public-second""#));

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

    // 6. Authenticated requests access private notes + studio and ALWAYS carry Cache-Control: private, no-store + Vary: Cookie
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

    // 7. Logout revokes session -> studio immediately returns 404 again
    let logout_res = client
        .post(format!("{}/api/auth/logout", h.public_url))
        .header("Cookie", &cookie_pair)
        .send()
        .await
        .unwrap();
    assert_eq!(logout_res.status(), 200);

    let after_logout = client
        .get(format!("{}/api/studio/triage", h.public_url))
        .header("Cookie", &cookie_pair)
        .send()
        .await
        .unwrap();
    assert_eq!(after_logout.status(), 404);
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
async fn passkey_register_and_login_flow() {
    let h = spawn_harness().await;
    let client = reqwest::Client::new();

    // Sign in as owner first via dev-login to register a passkey
    let login = client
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

    let reg_start: Value = client
        .post(format!("{}/api/auth/passkey/register/start", h.public_url))
        .header("Cookie", &cookie)
        .json(&json!({}))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let reg_challenge = reg_start["publicKey"]["challenge"].as_str().unwrap();
    let client_data = URL_SAFE_NO_PAD.encode(
        json!({ "type": "webauthn.create", "challenge": reg_challenge }).to_string(),
    );

    let reg_finish = client
        .post(format!("{}/api/auth/passkey/register/finish", h.public_url))
        .header("Cookie", &cookie)
        .json(&json!({
            "id": "cred-touchid-01",
            "label": "MacBook Touch ID",
            "response": {
                "clientDataJSON": client_data,
                "attestationObject": "o2NmbXRkbm9uZQ"
            }
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(reg_finish.status(), 200);

    // Now start unauthenticated passkey login
    let auth_start: Value = client
        .post(format!("{}/api/auth/passkey/start", h.public_url))
        .json(&json!({}))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let auth_challenge = auth_start["publicKey"]["challenge"].as_str().unwrap();
    let auth_client_data = URL_SAFE_NO_PAD.encode(
        json!({ "type": "webauthn.get", "challenge": auth_challenge }).to_string(),
    );

    let auth_finish = client
        .post(format!("{}/api/auth/passkey/finish", h.public_url))
        .json(&json!({
            "id": "cred-touchid-01",
            "response": {
                "clientDataJSON": auth_client_data,
                "authenticatorData": "SZYN5YgOjGh0NBcPZHZgW4_krrmihjLHmVzzuoMdl2MFAAAAAA",
                "signature": "MEUCIQDummySig"
            }
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(auth_finish.status(), 200);
    let pk_cookie = auth_finish
        .headers()
        .get("set-cookie")
        .unwrap()
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_string();

    let me: Value = client
        .get(format!("{}/api/auth/me", h.public_url))
        .header("Cookie", &pk_cookie)
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(me["authenticated"], true);
    assert_eq!(me["is_owner"], true);
    assert_eq!(me["auth_method"], "passkey");
}
