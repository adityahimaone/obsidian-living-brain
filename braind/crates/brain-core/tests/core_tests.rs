use std::fs;
use std::sync::Arc;

use brain_core::config::{AgentConfig, BrainConfig};
use brain_core::db::{AccessScope, BrainDb, SearchMode, SearchQuery};
use brain_core::domain::frontmatter::{
    NoteFrontmatter, ensure_uuidv7, inject_agent_provenance, parse_frontmatter, serialize_document,
};
use brain_core::domain::taxonomy::TaxonomyManifest;
use brain_core::domain::zone::{SecurityZone, ZoneGatekeeper};
use brain_core::domain::Actor;
use brain_core::git_historian::GitHistorian;
use brain_core::jev::{JevClient, JevDecision, apply_triage_decision};
use brain_core::parser::ofm::{
    LinkTargetInfo, parse_ofm, rewrite_path_qualified_wikilinks, scrub_html_for_public,
};
use brain_core::sync_store::{SyncStore, WriteRequest, apply_unified_diff, sha256_hex};
use brain_core::tree::{
    build_folder_tree, generate_master_canvas, project_canvases_to_vault,
};
use tempfile::TempDir;

#[test]
fn test_config_toml_and_agent_acl() {
    let dir = TempDir::new().unwrap();
    let cfg_path = dir.path().join("braind.toml");
    fs::write(
        &cfg_path,
        r#"
vault_dir = "/tmp/vault"
db_path = "/tmp/index.db"
public_listen = "0.0.0.0:443"
tailnet_listen = "100.64.0.1:8787"
owner_email = "aditya@example.com"
owner_dev_token = "dev-secret-123"

[[agents]]
id = "hermes"
token = "tok-hermes"
read_prefixes = ["30-Knowledge/", "40-Agents/"]
write_prefixes = ["40-Agents/Hermes/", "00-Inbox/"]
can_propose = true
"#,
    )
    .unwrap();

    let cfg = BrainConfig::load(Some(&cfg_path)).unwrap();
    assert_eq!(cfg.public_listen, "0.0.0.0:443");
    assert!(cfg.verify_owner_dev_token("dev-secret-123"));
    assert!(!cfg.verify_owner_dev_token("wrong"));

    let hermes = cfg.find_agent_by_token("tok-hermes").unwrap();
    assert_eq!(hermes.id, "hermes");
    assert!(hermes.can_read("30-Knowledge/Dev/rust.md"));
    assert!(!hermes.can_read("20-Areas/Personal/diary.md"));
    assert!(!hermes.can_read("Keys/openai.md"));
    assert!(hermes.can_write("40-Agents/Hermes/memory.md"));
    assert!(!hermes.can_write("30-Knowledge/Dev/rust.md"));

    // Even wildcard agent cannot read/write vault-only
    let wildcard = AgentConfig {
        id: "admin-bot".into(),
        token: "tok".into(),
        read_prefixes: vec!["*".into()],
        write_prefixes: vec!["*".into()],
        can_propose: true,
        rate_limit_rpm: 60,
        can_request_sync: false,
    };
    assert!(!wildcard.can_read("Finance/bank.md"));
    assert!(!wildcard.can_write("Keys/prod.key"));
}

#[test]
fn test_zone_gatekeeper_precedence_and_secret_demotion() {
    let pub_fm = NoteFrontmatter {
        publish: Some(true),
        ..Default::default()
    };

    // 1. Vault-only paths hard-block even when publish: true
    for blocked in &[
        "Keys/api-keys.md",
        "Notes/Keys/ssh.md",
        "Finance/bank-accounts.md",
        "30-Knowledge/.env",
        "30-Knowledge/server.key",
    ] {
        let eval = ZoneGatekeeper::evaluate(blocked, &pub_fm, "hello");
        assert_eq!(eval.zone, SecurityZone::VaultOnly, "must block {blocked}");
    }

    // 2. Frontmatter `security: vault-only` hard-blocks even when publish: true
    let mut fm_vo = pub_fm.clone();
    fm_vo.security = Some("vault-only".into());
    let eval = ZoneGatekeeper::evaluate("30-Knowledge/Dev/note.md", &fm_vo, "clean");
    assert_eq!(eval.zone, SecurityZone::VaultOnly);

    // 3. Default-deny: no publish flag -> Private
    let default_fm = NoteFrontmatter::default();
    let eval = ZoneGatekeeper::evaluate("30-Knowledge/Dev/note.md", &default_fm, "clean");
    assert_eq!(eval.zone, SecurityZone::Private);

    // 4. Clean note with publish: true -> Public
    let eval = ZoneGatekeeper::evaluate("30-Knowledge/Dev/note.md", &pub_fm, "clean public post");
    assert_eq!(eval.zone, SecurityZone::Public);
    assert!(!eval.demoted_from_public);

    // 5. Accidental secret pasted in publish: true note -> auto-demoted to Private + alert!
    let leaked_cases = [
        "My key is sk-proj-1234567890abcdef1234",
        "Token ghp_1234567890abcdefghij1234567890",
        "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA",
        "aws_access_key_id = AKIAIOSFODNN7EXAMPLE",
    ];
    for leaked in leaked_cases {
        let eval = ZoneGatekeeper::evaluate("30-Knowledge/Dev/oops.md", &pub_fm, leaked);
        assert_eq!(eval.zone, SecurityZone::Private);
        assert!(eval.secret_detected);
        assert!(eval.demoted_from_public);
        assert!(eval.alert_message.is_some());
    }
}

#[test]
fn test_frontmatter_uuidv7_and_agent_provenance() {
    let raw = "---\ntitle: \"Rust Core\"\ncustom_field: keep-me\ntags:\n  - rust\n---\n# Heading\n\nBody text stays exact.\n";
    let mut parsed = parse_frontmatter(raw);
    assert!(parsed.has_frontmatter);
    assert_eq!(parsed.frontmatter.title.as_deref(), Some("Rust Core"));

    let id = ensure_uuidv7(&mut parsed.frontmatter);
    assert_eq!(id.len(), 36);
    // Calling again is immutable
    assert_eq!(ensure_uuidv7(&mut parsed.frontmatter), id);

    inject_agent_provenance(&mut parsed.frontmatter, "hermes", Some("run-42"), Some(0.92));
    let out = serialize_document(&parsed.frontmatter, &parsed.body).unwrap();
    let reparsed = parse_frontmatter(&out);
    assert_eq!(reparsed.frontmatter.id.as_deref(), Some(id.as_str()));
    assert_eq!(reparsed.frontmatter.author_type.as_deref(), Some("agent"));
    assert_eq!(reparsed.frontmatter.author_id.as_deref(), Some("hermes"));
    assert_eq!(reparsed.frontmatter.source_run.as_deref(), Some("run-42"));
    assert_eq!(reparsed.frontmatter.confidence, Some(0.92));
    assert!(reparsed.frontmatter.extra.contains_key("custom_field"));
    assert_eq!(reparsed.body, "# Heading\n\nBody text stays exact.\n");
}

#[test]
fn test_ofm_parser_and_zone_scrubber() {
    let md = r#"# Distributed Sync

See [[Public Guide]] and [[Secret Plan|our roadmap]] and ![[diagram.png]].
Tags: #rust #systems/sync (not `#code-tag`)

> [!warning] Watch Out
> Always verify `base_sha256` before writing.

Inline math $E = mc^2$ and display:

$$
\sum_{i=1}^{n} x_i
$$

```mermaid
graph LR
  A --> B
```
"#;
    let parsed = parse_ofm(md, None, "fallback", &["obsidian".into()]);
    assert_eq!(parsed.title, "Distributed Sync");
    assert_eq!(parsed.headings.len(), 1);
    assert!(parsed.tags.contains(&"rust".to_string()));
    assert!(parsed.tags.contains(&"systems/sync".to_string()));
    assert!(parsed.tags.contains(&"obsidian".to_string()));
    assert!(!parsed.tags.contains(&"code-tag".to_string()));
    assert_eq!(parsed.wikilinks.len(), 2);
    assert_eq!(parsed.embeds.len(), 1);
    assert!(parsed.rendered_html.contains(r#"class="callout callout-warning""#));
    assert!(parsed.rendered_html.contains(r#"<pre class="mermaid">"#));
    assert!(parsed.rendered_html.contains(r#"class="math math-inline""#));
    assert!(parsed.rendered_html.contains(r#"class="math math-display""#));

    // Zone Scrubber: Public Guide stays linked, Secret Plan becomes unlinked plain text!
    let scrubbed = scrub_html_for_public(&parsed.rendered_html, |target| match target {
        "Public Guide" => Some(LinkTargetInfo {
            id: "1".into(),
            slug: "public-guide".into(),
            title: "Public Guide".into(),
            zone: SecurityZone::Public,
        }),
        "Secret Plan" => Some(LinkTargetInfo {
            id: "2".into(),
            slug: "secret-plan".into(),
            title: "Secret Plan".into(),
            zone: SecurityZone::Private,
        }),
        _ => None,
    });

    assert!(scrubbed.contains(r#"href="/n/public-guide""#));
    assert!(!scrubbed.contains("secret-plan"));
    assert!(!scrubbed.contains("Secret Plan"));
    assert!(scrubbed.contains(r#"<span class="wikilink-scrubbed">our roadmap</span>"#));

    // Path-qualified wikilink rewriter
    let rewritten = rewrite_path_qualified_wikilinks(
        "Link [[00-Inbox/idea#Intro|Idea]] and [[other]]",
        "00-Inbox/idea.md",
        "30-Knowledge/Dev/idea.md",
    );
    assert_eq!(
        rewritten,
        "Link [[30-Knowledge/Dev/idea#Intro|Idea]] and [[other]]"
    );
}

#[test]
fn test_sync_store_echo_loop_conflict_fork_and_zero_leak_queries() {
    let dir = TempDir::new().unwrap();
    let db = Arc::new(BrainDb::open_in_memory().unwrap());
    let store = SyncStore::new(dir.path().to_path_buf(), db.clone());
    let taxonomy = TaxonomyManifest::default_manifest();

    // Seed a vault-only file directly on disk (simulating accidental copy)
    fs::create_dir_all(dir.path().join("Keys")).unwrap();
    fs::write(
        dir.path().join("Keys/prod.md"),
        "---\npublish: true\n---\nTop secret prod key",
    )
    .unwrap();
    fs::create_dir_all(dir.path().join("Finance")).unwrap();
    fs::write(dir.path().join("Finance/bank.md"), "Account 12345").unwrap();

    // Write a public note & a private note via SyncStore
    let pub_content = "---\ntitle: \"Tailscale Mesh\"\npublish: true\ntree_path: engineering/infra\ntree_facets:\n  - agents/episodic\nmaturity: 4\n---\n# Tailscale Mesh\n\nWireGuard networking over [[Private Ops]].\n";
    let w1 = store
        .write_note_atomic(WriteRequest {
            rel_path: "30-Knowledge/Dev/tailscale.md".into(),
            content: pub_content.into(),
            base_sha256: None,
            actor: Actor::Human("macbook".into()),
            ensure_id: true,
        })
        .unwrap();
    assert!(!w1.was_noop);
    assert_eq!(w1.sync_seq, 1);

    // Echo-loop prevention: writing exact same on-disk content must be a no-op!
    let disk_content = store.read_raw_file("30-Knowledge/Dev/tailscale.md").unwrap();
    let w1_echo = store
        .write_note_atomic(WriteRequest {
            rel_path: "30-Knowledge/Dev/tailscale.md".into(),
            content: disk_content.clone(),
            base_sha256: Some(w1.content_sha256.clone()),
            actor: Actor::Human("macbook".into()),
            ensure_id: true,
        })
        .unwrap();
    assert!(w1_echo.was_noop);
    assert_eq!(w1_echo.sync_seq, 1);

    // Conflict Fork test: agent writes with stale base_sha256 against human's edit -> human wins, agent forked!
    let conflict_out = store
        .write_note_atomic(WriteRequest {
            rel_path: "30-Knowledge/Dev/tailscale.md".into(),
            content: format!("{disk_content}\nAgent concurrent edit.\n"),
            base_sha256: Some("0000stalehash".into()),
            actor: Actor::Agent("hermes".into()),
            ensure_id: true,
        })
        .unwrap();
    let fork_path = conflict_out
        .conflict_fork_path
        .expect("conflict fork must be created");
    assert!(fork_path.starts_with("_system/_conflicts/tailscale."));
    assert!(fork_path.ends_with(".conflict.md"));
    assert!(dir.path().join(&fork_path).exists());
    // Main file kept human content (human > agent tie-breaker!)
    assert_eq!(
        store.read_raw_file("30-Knowledge/Dev/tailscale.md").unwrap(),
        disk_content
    );
    assert_eq!(db.list_conflict_forks(true).unwrap().len(), 1);

    // Write a private note in same engineering/infra branch
    let priv_content = "---\ntitle: \"Private Ops\"\ntree_path: engineering/infra\nmaturity: 5\n---\n# Private Ops\n\nInternal VPS runbook linking to [[Tailscale Mesh]].\n";
    let w_priv = store
        .write_note_atomic(WriteRequest {
            rel_path: "30-Knowledge/Dev/private-ops.md".into(),
            content: priv_content.into(),
            base_sha256: None,
            actor: Actor::Human("macbook".into()),
            ensure_id: true,
        })
        .unwrap();
    assert!(w_priv.note_id.is_some());

    // Attempting to write vault-only via SyncStore must be rejected
    let blocked_res = store.write_note_atomic(WriteRequest {
        rel_path: "Keys/secret.md".into(),
        content: "secret".into(),
        base_sha256: None,
        actor: Actor::Human("macbook".into()),
        ensure_id: true,
    });
    assert!(blocked_res.is_err());

    // Reindex vault: verifies Keys/ and Finance/ are NEVER indexed and edges resolve!
    let stats = store.reindex_vault().unwrap();
    assert_eq!(stats.indexed_notes, 2);
    assert!(stats.skipped_vault_only >= 2);
    assert!(stats.edges_resolved >= 2);

    // Zero-leak SQL checks for Public scope:
    assert!(db.get_note_by_slug("private-ops", &AccessScope::Public).unwrap().is_none());
    assert!(db.get_note_by_slug("tailscale", &AccessScope::Public).unwrap().is_some());
    assert!(db.get_note_by_slug("private-ops", &AccessScope::Owner).unwrap().is_some());

    // Hybrid search: Public cannot find "runbook" (private note), Owner can!
    let pub_hits = db
        .hybrid_search(
            &SearchQuery {
                query: "runbook".into(),
                mode: SearchMode::Hybrid,
                ..Default::default()
            },
            &AccessScope::Public,
        )
        .unwrap();
    assert!(pub_hits.is_empty());

    let owner_hits = db
        .hybrid_search(
            &SearchQuery {
                query: "runbook".into(),
                mode: SearchMode::Hybrid,
                ..Default::default()
            },
            &AccessScope::Owner,
        )
        .unwrap();
    assert_eq!(owner_hits.len(), 1);
    assert_eq!(owner_hits[0].slug, "private-ops");

    // Tree zero-leak count check: engineering/infra has 2 notes for Owner, strictly 1 for Public!
    let owner_tree = db.get_tree(&taxonomy, &AccessScope::Owner, None, None).unwrap();
    let pub_tree = db.get_tree(&taxonomy, &AccessScope::Public, None, None).unwrap();
    assert_eq!(owner_tree.total_notes, 2);
    assert_eq!(pub_tree.total_notes, 1);
    let owner_eng = owner_tree.roots.iter().find(|r| r.id == "engineering").unwrap();
    let pub_eng = pub_tree.roots.iter().find(|r| r.id == "engineering").unwrap();
    assert_eq!(owner_eng.note_count, 2);
    assert_eq!(pub_eng.note_count, 1);

    // Multi-axis facet check: Tailscale Mesh appears under agents/episodic too!
    let pub_agents = pub_tree.roots.iter().find(|r| r.id == "agents").unwrap();
    assert_eq!(pub_agents.note_count, 1);

    // Graph zero-leak check: Public graph has 1 node, 0 edges; Owner graph has 2 nodes, 2 edges
    let pub_graph = db.get_graph(&AccessScope::Public, None).unwrap();
    assert_eq!(pub_graph.nodes.len(), 1);
    assert_eq!(pub_graph.edges.len(), 0);

    let owner_graph = db.get_graph(&AccessScope::Owner, None).unwrap();
    assert_eq!(owner_graph.nodes.len(), 2);
    assert_eq!(owner_graph.edges.len(), 2);

    // Traverse graph (1 hop from Tailscale Mesh as Owner finds Private Ops)
    let ts_id = db
        .get_note_by_slug("tailscale", &AccessScope::Owner)
        .unwrap()
        .unwrap()
        .id;
    let sub = db
        .traverse_graph(&ts_id, 1, None, &AccessScope::Owner)
        .unwrap();
    assert_eq!(sub.nodes.len(), 2);

    // Sync changes catch-up
    let changes = db.get_sync_changes_since(0, 100).unwrap();
    assert!(changes.len() >= 3);

    // JSON Canvas 1.0 projection + echo-loop idempotency
    let canvas_doc = generate_master_canvas(&owner_tree);
    assert!(!canvas_doc.nodes.is_empty());
    let written = project_canvases_to_vault(&store, &taxonomy).unwrap();
    assert!(written.contains(&"60-Canvases/Knowledge Tree.canvas".to_string()));
    assert!(written.contains(&"60-Canvases/Skills Knowledge Tree.canvas".to_string()));
    assert!(written.contains(&"60-Canvases/CPNS Knowledge Tree.canvas".to_string()));
    // Second run with no changes must be a complete no-op!
    let written_again = project_canvases_to_vault(&store, &taxonomy).unwrap();
    assert!(written_again.is_empty());
}

#[test]
fn test_unified_diff_application() {
    let original = "line1\nline2\nline3\nline4\n";
    let diff = "--- a/note.md\n+++ b/note.md\n@@ -1,4 +1,5 @@\n line1\n-line2\n+line2-updated\n line3\n+line3.5\n line4\n";
    let patched = apply_unified_diff(original, diff).unwrap();
    assert_eq!(patched, "line1\nline2-updated\nline3\nline3.5\nline4\n");

    // Stale context must fail cleanly
    let bad = apply_unified_diff("different\ncontent\n", diff);
    assert!(bad.is_err());
    assert_ne!(sha256_hex(original.as_bytes()), sha256_hex(patched.as_bytes()));
}

#[tokio::test]
async fn test_jev_mock_routing_triage_and_feedback() {
    let dir = TempDir::new().unwrap();
    let db = Arc::new(BrainDb::open_in_memory().unwrap());
    let store = SyncStore::new(dir.path().to_path_buf(), db.clone());
    let taxonomy = TaxonomyManifest::default_manifest();

    // 1. High-signal CPNS TWK note in 00-Inbox/ -> mock Jev should score study/cpns-twk high
    let w = store
        .write_note_atomic(WriteRequest {
            rel_path: "00-Inbox/pancasila-notes.md".into(),
            content: "# CPNS TWK Wawasan Kebangsaan\n\nPancasila UUD 1945 NKRI sejarah bangsa Indonesia.\nPancasila UUD 1945 NKRI Wawasan Kebangsaan.\n".into(),
            base_sha256: None,
            actor: Actor::Human("iphone".into()),
            ensure_id: true,
        })
        .unwrap();
    let note_id = w.note_id.unwrap();

    // Also create a referencing note with path-qualified wikilink to test link-preserving move
    store
        .write_note_atomic(WriteRequest {
            rel_path: "50-Daily/2026-12-06.md".into(),
            content: "Studied [[00-Inbox/pancasila-notes]] today.\n".into(),
            base_sha256: None,
            actor: Actor::Human("iphone".into()),
            ensure_id: true,
        })
        .unwrap();

    let jev = JevClient::new(None, "http://127.0.0.1:1/unused".into(), false);
    assert!(jev.is_mock_mode());
    let (judgment, decision) = jev
        .classify_and_route(&store, &taxonomy, &note_id)
        .await
        .unwrap();
    assert!(judgment.is_mock);
    assert_eq!(judgment.primary_choice.label, "study/cpns-twk");
    assert!(judgment.is_sensitive_candidate < 0.20);

    // Ensure Jev NEVER auto-published the note
    let updated_note = db.get_note_by_id(&note_id, &AccessScope::Owner).unwrap().unwrap();
    assert_eq!(updated_note.security_zone, SecurityZone::Private);

    match decision {
        JevDecision::AutoFiled { new_rel_path, .. } => {
            assert_eq!(new_rel_path, "10-Projects/CPNS-2026/pancasila-notes.md");
            // Verify path-qualified link in daily note was rewritten!
            let daily = store.read_raw_file("50-Daily/2026-12-06.md").unwrap();
            assert!(daily.contains("[[10-Projects/CPNS-2026/pancasila-notes]]"));
        }
        JevDecision::QueuedForTriage { triage_id, .. } => {
            // Even if below 0.85, applying triage decision must move + log feedback
            let moved = apply_triage_decision(
                &store,
                &taxonomy,
                triage_id,
                "APPROVED",
                Some("study/cpns-twk"),
                true,
            )
            .unwrap();
            assert_eq!(moved, "10-Projects/CPNS-2026/pancasila-notes.md");
        }
        JevDecision::Skipped { reason } => panic!("unexpected skip: {reason}"),
    }

    // 2. Sensitive note MUST be blocked from auto-filing and sent to Triage Queue!
    let w_sens = store
        .write_note_atomic(WriteRequest {
            rel_path: "00-Inbox/secret-bank.md".into(),
            content: "My password and bank account pin code with api_key sk-test-1234567890abcdef".into(),
            base_sha256: None,
            actor: Actor::Human("iphone".into()),
            ensure_id: true,
        })
        .unwrap();
    let sens_id = w_sens.note_id.unwrap();
    let (j2, d2) = jev.classify_and_route(&store, &taxonomy, &sens_id).await.unwrap();
    assert!(j2.is_sensitive_candidate >= 0.20);
    let triage_id = match d2 {
        JevDecision::QueuedForTriage { triage_id, .. } => triage_id,
        other => panic!("sensitive note MUST queue for triage, got {other:?}"),
    };
    // Verify file remained safely in 00-Inbox/
    assert!(dir.path().join("00-Inbox/secret-bank.md").exists());

    // Override & log feedback to _system/jev-feedback.jsonl
    apply_triage_decision(&store, &taxonomy, triage_id, "OVERRIDDEN", Some("work-life/personal"), true).unwrap();
    let fb_content = fs::read_to_string(dir.path().join("_system/jev-feedback.jsonl")).unwrap();
    assert!(fb_content.contains("work-life/personal"));
    assert!(fb_content.contains("OVERRIDDEN"));
}

#[tokio::test]
async fn test_git_historian_commit_log_and_revert() {
    let dir = TempDir::new().unwrap();
    let git = GitHistorian::new(dir.path().to_path_buf());
    git.ensure_repo().await.unwrap();

    fs::write(dir.path().join("note.md"), "version 1\n").unwrap();
    let sha1 = git
        .commit_changes(&Actor::Human("mac".into()), "initial note")
        .await
        .unwrap()
        .expect("should commit v1");

    fs::write(dir.path().join("note.md"), "version 2 by agent\n").unwrap();
    let sha2 = git
        .commit_changes(&Actor::Agent("hermes".into()), "agent update")
        .await
        .unwrap()
        .expect("should commit v2");
    assert_ne!(sha1, sha2);

    let commits = git.recent_commits(10).await.unwrap();
    assert_eq!(commits.len(), 2);
    assert!(commits[0].message.starts_with("agent(hermes):"));
    assert!(commits[1].message.starts_with("human(mac):"));

    // Reject invalid sha injection
    assert!(git.revert_commit("--exec=evil").await.is_err());

    // Revert agent commit and verify file restored to version 1
    let rev_sha = git.revert_commit(&sha2).await.unwrap();
    assert_ne!(rev_sha, sha2);
    assert_eq!(fs::read_to_string(dir.path().join("note.md")).unwrap(), "version 1\n");
}

#[test]
fn test_ops_configs_parse_cleanly() {
    let manifest_dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let repo_root = manifest_dir.join("../../..");
    let toml_path = repo_root.join("ops/braind.toml.example");
    if toml_path.exists() {
        let cfg = BrainConfig::load(Some(&toml_path)).unwrap();
        assert_eq!(cfg.agents.len(), 7);
        assert!(cfg.find_agent_by_id("hermes").is_some());
        assert!(cfg.find_agent_by_id("brain-companion").is_some());
    }
    let tax_path = repo_root.join("ops/taxonomy.yaml");
    if tax_path.exists() {
        let tax = TaxonomyManifest::load(&tax_path).unwrap();
        assert_eq!(tax.roots.len(), 6);
        assert!(tax.is_valid_tree_path("study/cpns-twk"));
        assert_eq!(
            tax.resolve_disk_dir("study/cpns-twk").as_deref(),
            Some("10-Projects/CPNS-2026/01-TWK")
        );
    }
}

#[test]
fn test_smart_path_to_tree_inference_and_non_mutating_indexing() {
    let manifest_dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let ops_tax_path = manifest_dir.join("../../../ops/taxonomy.yaml");
    let taxonomy = TaxonomyManifest::load_or_default(&ops_tax_path);

    let cases = [
        ("New-CPNS-2026/SKD/TWK/Pancasila-UUD-1945.md", Some("study/cpns-twk")),
        ("New-CPNS-2026/SKD/TIU/Silogisme-Verbal.md", Some("study/cpns-tiu")),
        ("CPNS-2026/TKP/Pelayanan-Publik.md", Some("study/cpns-tkp")),
        ("Notes/Back-CPNS/Tryout-01.md", Some("study/cpns-practice")),
        ("Notes/Skills/design-taste/SKILL.md", Some("skills/design")),
        ("Notes/Skills/brand-typography-ui.md", Some("skills/design")),
        ("Notes/Skills/docker-devops-debug.md", Some("skills/engineering")),
        ("Notes/Skills/hermes-agent-workflow.md", Some("skills/ai-agents")),
        ("Notes/Skills Hermes/prompt-playbook.md", Some("skills/ai-agents")),
        ("30-Knowledge/Skills/gsap-motion.md", Some("skills/design")),
        ("Notes/Stockpick Daily/2026-12-06.md", Some("markets/stockpick-daily")),
        ("40-Agents/Stockpick-Daily/2026-12-06.md", Some("markets/stockpick-daily")),
        ("Notes/Stockpick/BBCA-Thesis.md", Some("markets/research")),
        ("Notes/Trading/Swing-Risk-Rules.md", Some("markets/strategies")),
        ("20-Areas/Trading/Backtest.md", Some("markets/strategies")),
        ("Notes/Hermes Agent/VPS-Runtime.md", Some("agents/hermes")),
        ("40-Agents/Hermes/Session-Log.md", Some("agents/hermes")),
        ("40-Agents/Memory/Resolved-Bugs.md", Some("agents/episodic")),
        ("50-Daily/2026-12-06.md", Some("agents/digests")),
        ("Notes/Dev/nginx-vps-hardening.md", Some("engineering/infra")),
        ("30-Knowledge/Dev/react-vite-css-guide.md", Some("engineering/frontend")),
        ("Notes/Dev/rust-sql-api.md", Some("engineering/backend")),
        ("Notes/tailscale-vps-setup.md", Some("engineering/infra")),
        ("Notes/Work/Q4-Sprint-Plan.md", Some("work-life/work")),
        ("20-Areas/Work/Career.md", Some("work-life/work")),
        ("Notes/Projects/Living-Brain.md", Some("work-life/projects")),
        ("10-Projects/Launch-Checklist.md", Some("work-life/projects")),
        ("Notes/Meeting/Weekly-Sync.md", Some("work-life/meetings")),
        ("20-Areas/Meetings/1on1.md", Some("work-life/meetings")),
        ("Notes/Tasks/Today.md", Some("work-life/tasks")),
        ("20-Areas/Tasks/Backlog.md", Some("work-life/tasks")),
        ("Notes/Personal/Journal.md", Some("work-life/personal")),
        ("20-Areas/Personal/Reading.md", Some("work-life/personal")),
        ("Templates/Daily-Template.md", Some("skills/productivity")),
        ("Excalidraw/Architecture.md", Some("skills/productivity")),
        ("Notes/Archive/Old-Random-Note.md", None),
        ("00-Inbox/Untriaged-Capture.md", None),
    ];

    for (rel_path, expected) in cases {
        assert_eq!(
            taxonomy.infer_tree_path(rel_path).as_deref(),
            expected,
            "path inference mismatch for {rel_path}"
        );
    }

    // Valid explicit frontmatter wins; invalid frontmatter falls back to inference
    assert_eq!(
        taxonomy
            .resolve_effective_tree_path(Some("work-life/personal"), "New-CPNS-2026/SKD/TWK/x.md")
            .as_deref(),
        Some("work-life/personal")
    );
    assert_eq!(
        taxonomy
            .resolve_effective_tree_path(Some("nonexistent/branch"), "New-CPNS-2026/SKD/TWK/x.md")
            .as_deref(),
        Some("study/cpns-twk")
    );

    // End-to-end SyncStore indexing: infers tree_path WITHOUT mutating `.md` files on disk,
    // keeps ALL notes per branch (no 8-note cap), and exposes unmatched notes under "Vault / Other".
    let dir = TempDir::new().unwrap();
    let db = Arc::new(BrainDb::open_in_memory().unwrap());
    let store = SyncStore::new(dir.path().to_path_buf(), db.clone())
        .with_taxonomy_path(ops_tax_path.clone());

    let raw_twk = "# TWK Pancasila\n\nNo YAML frontmatter at all.\n";
    fs::create_dir_all(dir.path().join("New-CPNS-2026/SKD/TWK")).unwrap();
    fs::write(dir.path().join("New-CPNS-2026/SKD/TWK/pancasila.md"), raw_twk).unwrap();

    // Seed 12 notes under Notes/Skills to verify tree returns ALL 12 (no truncation at 8!)
    fs::create_dir_all(dir.path().join("Notes/Skills")).unwrap();
    for i in 1..=12 {
        fs::write(
            dir.path().join(format!("Notes/Skills/agent-skill-{i:02}.md")),
            format!("# Agent Skill {i:02}\n\nReusable agent workflow.\n"),
        )
        .unwrap();
    }

    fs::create_dir_all(dir.path().join("Notes/Stockpick Daily")).unwrap();
    fs::write(
        dir.path().join("Notes/Stockpick Daily/2026-12-06.md"),
        "# Daily Picks\n\nIDX watchlist.\n",
    )
    .unwrap();
    fs::create_dir_all(dir.path().join("Notes/Hermes Agent")).unwrap();
    fs::write(
        dir.path().join("Notes/Hermes Agent/runtime.md"),
        "# Hermes Runtime\n\nVPS agent notes.\n",
    )
    .unwrap();
    fs::create_dir_all(dir.path().join("Notes/Work")).unwrap();
    fs::write(
        dir.path().join("Notes/Work/roadmap.md"),
        "# Q4 Roadmap\n\nMilestones.\n",
    )
    .unwrap();
    fs::create_dir_all(dir.path().join("Notes/Archive")).unwrap();
    fs::write(
        dir.path().join("Notes/Archive/misc-old.md"),
        "# Old Misc\n\nArchived note.\n",
    )
    .unwrap();
    fs::create_dir_all(dir.path().join("60-Canvases")).unwrap();
    fs::write(
        dir.path().join("60-Canvases/Knowledge Tree.canvas"),
        r#"{"nodes":[],"edges":[]}"#,
    )
    .unwrap();

    let stats = store.reindex_vault().unwrap();
    assert_eq!(stats.indexed_notes, 17);

    // Crucial: on-disk `.md` file MUST NOT be mutated!
    assert_eq!(
        fs::read_to_string(dir.path().join("New-CPNS-2026/SKD/TWK/pancasila.md")).unwrap(),
        raw_twk
    );

    // Verify SQLite inferred tree_paths
    assert_eq!(
        db.get_note_by_path("New-CPNS-2026/SKD/TWK/pancasila.md", &AccessScope::Owner)
            .unwrap()
            .unwrap()
            .tree_path
            .as_deref(),
        Some("study/cpns-twk")
    );
    assert_eq!(
        db.get_note_by_path("Notes/Stockpick Daily/2026-12-06.md", &AccessScope::Owner)
            .unwrap()
            .unwrap()
            .tree_path
            .as_deref(),
        Some("markets/stockpick-daily")
    );
    assert_eq!(
        db.get_note_by_path("Notes/Hermes Agent/runtime.md", &AccessScope::Owner)
            .unwrap()
            .unwrap()
            .tree_path
            .as_deref(),
        Some("agents/hermes")
    );
    assert_eq!(
        db.get_note_by_path("Notes/Work/roadmap.md", &AccessScope::Owner)
            .unwrap()
            .unwrap()
            .tree_path
            .as_deref(),
        Some("work-life/work")
    );

    // Verify `build_tree`: all 12 skills notes returned (no 8-note cap) AND unmatched Archive note visible in Vault / Other!
    let tree = db.get_tree(&taxonomy, &AccessScope::Owner, None, None).unwrap();
    assert_eq!(tree.total_notes, 17);
    assert_eq!(tree.unclassified_count, 1);
    assert_eq!(tree.unclassified_notes.len(), 1);

    let skills_root = tree.roots.iter().find(|r| r.id == "skills").unwrap();
    let ai_agents = skills_root
        .children
        .iter()
        .find(|c| c.id == "skills/ai-agents")
        .unwrap();
    assert_eq!(ai_agents.note_count, 12);
    assert_eq!(ai_agents.top_notes.len(), 12);

    let other_root = tree.roots.iter().find(|r| r.id == "unclassified").unwrap();
    assert_eq!(other_root.label, "Vault / Other");
    assert_eq!(other_root.note_count, 1);
    assert_eq!(other_root.top_notes[0].rel_path, "Notes/Archive/misc-old.md");

    // Verify `build_folder_tree` builds full nested Obsidian folder explorer + canvases!
    let folders = build_folder_tree(&db, dir.path(), &AccessScope::Owner).unwrap();
    assert_eq!(folders.total_notes, 17);
    assert_eq!(folders.total_canvases, 1);
    assert_eq!(folders.total_files, 18);

    let cpns_dir = folders
        .folders
        .iter()
        .find(|f| f.name == "New-CPNS-2026")
        .expect("New-CPNS-2026 folder");
    assert_eq!(cpns_dir.note_count, 1);
    let skd_dir = cpns_dir.folders.iter().find(|f| f.name == "SKD").unwrap();
    let twk_dir = skd_dir.folders.iter().find(|f| f.name == "TWK").unwrap();
    assert_eq!(twk_dir.files.len(), 1);
    assert_eq!(twk_dir.files[0].kind, "note");
    assert_eq!(twk_dir.files[0].tree_path.as_deref(), Some("study/cpns-twk"));

    let canvases_dir = folders
        .folders
        .iter()
        .find(|f| f.name == "60-Canvases")
        .expect("60-Canvases folder");
    assert_eq!(canvases_dir.note_count, 0);
    assert_eq!(canvases_dir.file_count, 1);
    assert_eq!(canvases_dir.files[0].kind, "canvas");
    assert_eq!(canvases_dir.files[0].slug, "knowledge-tree");
}

#[test]
fn test_soft_delete_restore_purge_empty_and_rename_crud() {
    let dir = TempDir::new().unwrap();
    let db = Arc::new(BrainDb::open_in_memory().unwrap());
    let store = SyncStore::new(dir.path().to_path_buf(), Arc::clone(&db));

    // Create target note + referencing note with path-qualified wikilink
    store
        .write_note_atomic(WriteRequest {
            rel_path: "30-Knowledge/Dev/old-guide.md".into(),
            content: "# Old Guide\n\nDetailed architecture reference for Rust SQLite WAL indexing.\n".into(),
            base_sha256: None,
            actor: Actor::Web,
            ensure_id: true,
        })
        .unwrap();
    store
        .write_note_atomic(WriteRequest {
            rel_path: "50-Daily/2026-12-06.md".into(),
            content: "# Daily\n\nSee [[30-Knowledge/Dev/old-guide]] for details.\n".into(),
            base_sha256: None,
            actor: Actor::Web,
            ensure_id: true,
        })
        .unwrap();
    // Create a non-markdown canvas file to verify soft-delete works on ANY vault file
    fs::create_dir_all(dir.path().join("60-Canvases")).unwrap();
    fs::write(
        dir.path().join("60-Canvases/scratch.canvas"),
        r#"{"nodes":[],"edges":[]}"#,
    )
    .unwrap();

    // 1. Check enriched metadata (excerpt, size_bytes, backlink_count)
    let target = db
        .get_note_by_path("30-Knowledge/Dev/old-guide.md", &AccessScope::Owner)
        .unwrap()
        .unwrap();
    assert!(target.excerpt.contains("Detailed architecture reference"));
    assert!(!target.excerpt.starts_with("Old Guide"));
    assert!(target.size_bytes > 50);
    assert_eq!(target.backlink_count, 1);

    // 2. Rename/Move with wikilink rewrite + collision rejection
    let renamed = store
        .rename_or_move_note(
            "30-Knowledge/Dev/old-guide.md",
            "30-Knowledge/Dev/new-guide.md",
            &Actor::Web,
        )
        .unwrap();
    assert_eq!(renamed.old_rel_path, "30-Knowledge/Dev/old-guide.md");
    assert_eq!(renamed.new_rel_path, "30-Knowledge/Dev/new-guide.md");
    assert_eq!(renamed.rewritten_links_count, 1);
    assert!(dir.path().join("30-Knowledge/Dev/new-guide.md").exists());
    assert!(!dir.path().join("30-Knowledge/Dev/old-guide.md").exists());
    let daily_after = store.read_raw_file("50-Daily/2026-12-06.md").unwrap();
    assert!(daily_after.contains("[[30-Knowledge/Dev/new-guide]]"));

    // Collision MUST fail with BrainError::Conflict
    let collision = store.rename_or_move_note(
        "50-Daily/2026-12-06.md",
        "30-Knowledge/Dev/new-guide.md",
        &Actor::Web,
    );
    assert!(matches!(collision, Err(brain_core::BrainError::Conflict(_))));
    // Traversal and vault-only targets MUST fail
    assert!(store.rename_or_move_note("50-Daily/2026-12-06.md", "../escape.md", &Actor::Web).is_err());
    assert!(store.rename_or_move_note("50-Daily/2026-12-06.md", "Keys/leak.md", &Actor::Web).is_err());

    // 3. Soft-delete Markdown note + non-Markdown canvas file
    let del_md = store
        .soft_delete_path("30-Knowledge/Dev/new-guide.md", &Actor::Web, "manual")
        .unwrap();
    assert!(!dir.path().join("30-Knowledge/Dev/new-guide.md").exists());
    assert!(dir.path().join(&del_md.trashed_item.trash_rel_path).exists());
    assert!(
        db.get_note_by_path("30-Knowledge/Dev/new-guide.md", &AccessScope::Owner)
            .unwrap()
            .is_none()
    );
    assert_eq!(db.count_trashed_items().unwrap(), 1);

    // Reindexing MUST strictly ignore `_system/_trash/`!
    let reindex_stats = store.reindex_vault().unwrap();
    assert_eq!(reindex_stats.indexed_notes, 1); // only 50-Daily/2026-12-06.md!
    assert!(
        db.list_all_rel_paths()
            .unwrap()
            .iter()
            .all(|p| !p.starts_with("_system/_trash/"))
    );

    // Soft-delete canvas too
    let del_canvas = store
        .soft_delete_path("60-Canvases/scratch.canvas", &Actor::Web, "hygiene_scan")
        .unwrap();
    assert!(!dir.path().join("60-Canvases/scratch.canvas").exists());
    assert!(dir.path().join(&del_canvas.trashed_item.trash_rel_path).exists());
    assert_eq!(db.count_trashed_items().unwrap(), 2);

    // Cannot trash vault-only or _system/
    assert!(store.soft_delete_path("Keys/secret.md", &Actor::Web, "manual").is_err());
    assert!(store.soft_delete_path("_system/taxonomy.yaml", &Actor::Web, "manual").is_err());
    assert!(store.soft_delete_path(&del_md.trashed_item.trash_rel_path, &Actor::Web, "manual").is_err());

    // 4. Restore Markdown note — even if original path is now occupied (non-clobbering!)
    fs::write(
        dir.path().join("30-Knowledge/Dev/new-guide.md"),
        "# Brand New Replacement\n",
    )
    .unwrap();
    let restored = store
        .restore_trashed_item(&del_md.trashed_item.id, &Actor::Web)
        .unwrap();
    assert_eq!(
        restored.restored_rel_path,
        "30-Knowledge/Dev/new-guide (restored).md"
    );
    assert!(dir.path().join("30-Knowledge/Dev/new-guide (restored).md").exists());
    assert!(!dir.path().join(&del_md.trashed_item.trash_rel_path).exists());
    assert!(restored.note.is_some());
    assert_eq!(db.count_trashed_items().unwrap(), 1);

    // 5. Empty remaining trash
    let (purged_count, freed_bytes) = store.empty_trash().unwrap();
    assert_eq!(purged_count, 1);
    assert!(freed_bytes > 0);
    assert!(!dir.path().join(&del_canvas.trashed_item.trash_rel_path).exists());
    assert_eq!(db.count_trashed_items().unwrap(), 0);
}

#[tokio::test]
async fn test_hygiene_scanner_four_categories_and_safety_invariants() {
    use brain_core::{JevClient, preview_vault_file, scan_vault_hygiene};

    let dir = TempDir::new().unwrap();
    let db = Arc::new(BrainDb::open_in_memory().unwrap());
    let store = SyncStore::new(dir.path().to_path_buf(), Arc::clone(&db));

    // Seed vault-only files (MUST be strictly skipped!)
    fs::create_dir_all(dir.path().join("Keys")).unwrap();
    fs::create_dir_all(dir.path().join("Notes/Finance")).unwrap();
    fs::write(dir.path().join("Keys/Untitled.md"), "").unwrap();
    fs::write(dir.path().join("Notes/Finance/budget.sync-conflict-20260101.md"), "secret").unwrap();

    // Seed _system/ files (MUST be strictly skipped!)
    fs::create_dir_all(dir.path().join("_system")).unwrap();
    fs::write(dir.path().join("_system/Untitled.md"), "").unwrap();

    // Category 1: sync_conflicts
    fs::create_dir_all(dir.path().join("CPNS-2026")).unwrap();
    fs::write(
        dir.path().join("CPNS-2026/MOC-CPNS.sync-conflict-20260601.md"),
        "# Conflict Copy\n\nShort conflict note.\n",
    )
    .unwrap();
    // Large conflict note (>150 words) -> MUST NOT be default_checked!
    let big_words = "architecture ".repeat(170);
    fs::write(
        dir.path().join("CPNS-2026/Big.sync-conflict-20260602.md"),
        format!("# Big Conflict\n\n{big_words}\n"),
    )
    .unwrap();

    // Category 2: empty_untitled
    fs::write(dir.path().join("Untitled.md"), "").unwrap();
    fs::write(dir.path().join("Untitled 1.canvas"), "{}").unwrap();
    fs::write(dir.path().join("00-Inbox-stub.md"), "# Stub\n\nJust four words.\n").unwrap();

    // Category 3a: exact_hash duplicates (canonical has backlink + cleaner Spine path)
    let dup_body = "# Rust Async Guide\n\n".to_string() + &"tokio runtime details ".repeat(90);
    fs::create_dir_all(dir.path().join("30-Knowledge/Dev")).unwrap();
    fs::create_dir_all(dir.path().join("90-Archive")).unwrap();
    fs::write(dir.path().join("30-Knowledge/Dev/rust-async.md"), &dup_body).unwrap();
    fs::write(dir.path().join("90-Archive/rust-async-copy.md"), &dup_body).unwrap();

    // Category 3b: same_title duplicates (different content)
    fs::write(
        dir.path().join("30-Knowledge/Dev/api-integration.md"),
        "# API Integration\n\nCanonical production API integration guide with authentication details and retries.\n",
    )
    .unwrap();
    fs::write(
        dir.path().join("90-Archive/api-integration-old.md"),
        "# API Integration\n\nOlder draft notes from last quarter about API endpoints.\n",
    )
    .unwrap();

    // Linking note creating backlinks to canonical copies (so backlink_count > 0!)
    fs::create_dir_all(dir.path().join("50-Daily")).unwrap();
    fs::write(
        dir.path().join("50-Daily/index.md"),
        "# Index\n\nLinks to [[30-Knowledge/Dev/rust-async]] and [[30-Knowledge/Dev/api-integration]].\n",
    )
    .unwrap();

    // Category 4: stale_orphans (>90 days old, 0 backlinks, 0 outlinks, <80 words)
    let stale_path = dir.path().join("00-Inbox/old-scratch.md");
    fs::create_dir_all(stale_path.parent().unwrap()).unwrap();
    fs::write(
        &stale_path,
        "# Old Scratch\n\nQuick unfinished thought from months ago that has twenty words in total to avoid being classified as an empty stub note.\n",
    )
    .unwrap();
    // Set mtime to 150 days ago using `std::fs::File::set_modified`
    let old_time = std::time::SystemTime::now() - std::time::Duration::from_secs(150 * 86_400);
    fs::OpenOptions::new()
        .write(true)
        .open(&stale_path)
        .unwrap()
        .set_modified(old_time)
        .unwrap();

    // Reindex so SQLite knows edges & backlink counts
    store.reindex_vault().unwrap();

    let jev = JevClient::new(None, "http://127.0.0.1:1/unused".into(), false);
    let report = scan_vault_hygiene(dir.path(), &db, Some(&jev), true)
        .await
        .unwrap();

    // Vault-only and _system MUST never appear anywhere
    let all_paths: Vec<&str> = report
        .sync_conflicts
        .iter()
        .chain(report.empty_untitled.iter())
        .chain(report.duplicates.iter().flat_map(|g| g.items.iter()))
        .chain(report.stale_orphans.iter())
        .map(|c| c.path.as_str())
        .collect();
    assert!(all_paths.iter().all(|p| !p.starts_with("Keys/") && !p.starts_with("Notes/Finance/") && !p.starts_with("_system/")));

    // Verify all 4 categories found
    assert_eq!(report.sync_conflicts.len(), 2);
    let small_conflict = report
        .sync_conflicts
        .iter()
        .find(|c| c.path.contains("MOC-CPNS"))
        .unwrap();
    let big_conflict = report
        .sync_conflicts
        .iter()
        .find(|c| c.path.contains("Big.sync-conflict"))
        .unwrap();
    assert!(small_conflict.default_checked);
    assert!(
        !big_conflict.default_checked,
        "Hard safety invariant: >=150 words conflict must NEVER be default_checked"
    );

    assert!(report.empty_untitled.iter().any(|c| c.path == "Untitled.md"));
    assert!(report.empty_untitled.iter().any(|c| c.path == "Untitled 1.canvas"));
    assert!(report.empty_untitled.iter().any(|c| c.path == "00-Inbox-stub.md"));

    // Exact duplicate group: canonical kept, redundant copy checked even though >150 words (exact twin preserved!)
    let exact_group = report
        .duplicates
        .iter()
        .find(|g| g.duplicate_kind == "exact_hash")
        .expect("exact_hash duplicate group");
    assert_eq!(exact_group.keep_path, "30-Knowledge/Dev/rust-async.md");
    let keep_item = exact_group.items.iter().find(|i| i.recommended_keep == Some(true)).unwrap();
    let dup_item = exact_group.items.iter().find(|i| i.recommended_keep == Some(false)).unwrap();
    assert!(!keep_item.default_checked);
    assert!(keep_item.has_backlinks_warning);
    assert!(dup_item.default_checked);

    // Same-title duplicate group: canonical kept, neither pre-checked
    let title_group = report
        .duplicates
        .iter()
        .find(|g| g.duplicate_kind == "same_title")
        .expect("same_title duplicate group");
    assert_eq!(title_group.keep_path, "30-Knowledge/Dev/api-integration.md");
    assert!(title_group.items.iter().all(|i| !i.default_checked));

    // Stale orphan detected with Jev scores and NOT pre-checked
    let stale = report
        .stale_orphans
        .iter()
        .find(|c| c.path == "00-Inbox/old-scratch.md")
        .expect("stale orphan detected");
    assert!(!stale.default_checked);
    assert!(stale.days_stale.unwrap_or(0) >= 149);
    assert!(stale.jev_trash_prob.is_some());
    assert!(stale.jev_keep_value.is_some());

    // Preview blocks traversal and vault-only, allows active files
    let prev = preview_vault_file(dir.path(), &db, "00-Inbox/old-scratch.md").unwrap();
    assert!(prev.content.contains("Quick unfinished thought"));
    assert!(!prev.truncated);
    assert!(preview_vault_file(dir.path(), &db, "../etc/passwd").is_err());
    assert!(preview_vault_file(dir.path(), &db, "Keys/Untitled.md").is_err());
}

#[test]
fn test_soft_delete_folder_and_rename_folder_safety_and_restore() {
    let dir = TempDir::new().unwrap();
    let db = Arc::new(BrainDb::open_in_memory().unwrap());
    let store = SyncStore::new(dir.path().to_path_buf(), Arc::clone(&db));

    // Seed protected dirs so we verify rejection even when they exist on disk
    for protected in [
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
        fs::create_dir_all(dir.path().join(protected)).unwrap();
    }

    // 1. Strict rejection of empty/root/traversal/protected/vault-only folder paths
    for bad in [
        "",
        "/",
        "   ",
        ".",
        "..",
        "foo/../bar",
        "./foo",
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
        assert!(
            store.soft_delete_folder(bad, &Actor::Web, None).is_err(),
            "expected soft_delete_folder({bad:?}) to fail"
        );
        assert!(
            store.rename_folder(bad, "SafeTarget", &Actor::Web).is_err(),
            "expected rename_folder({bad:?}, SafeTarget) to fail"
        );
    }

    // Nonexistent folder returns NotFound
    assert!(matches!(
        store.soft_delete_folder("DoesNotExist", &Actor::Web, None),
        Err(brain_core::BrainError::NotFound(_))
    ));

    // 2. Deleting an empty folder cleanly
    fs::create_dir_all(dir.path().join("EmptyFolder")).unwrap();
    let empty_out = store
        .soft_delete_folder("/EmptyFolder/", &Actor::Web, None)
        .unwrap();
    assert_eq!(empty_out.folder_path, "EmptyFolder");
    assert_eq!(empty_out.trashed_count, 0);
    assert_eq!(empty_out.removed_empty_dirs, 1);
    assert!(!dir.path().join("EmptyFolder").exists());

    // 3. Nested folder with multiple .md + .canvas files
    store
        .write_note_atomic(WriteRequest {
            rel_path: "Work/Sub/alpha.md".into(),
            content: "# Alpha\n\nFirst nested note.\n".into(),
            base_sha256: None,
            actor: Actor::Web,
            ensure_id: true,
        })
        .unwrap();
    store
        .write_note_atomic(WriteRequest {
            rel_path: "Work/beta.md".into(),
            content: "# Beta\n\nSecond note.\n".into(),
            base_sha256: None,
            actor: Actor::Web,
            ensure_id: true,
        })
        .unwrap();
    fs::write(
        dir.path().join("Work/Sub/board.canvas"),
        r#"{"nodes":[],"edges":[]}"#,
    )
    .unwrap();

    let trash_out = store
        .soft_delete_folder("Work", &Actor::Web, None)
        .unwrap();
    assert_eq!(trash_out.folder_path, "Work");
    assert_eq!(trash_out.trashed_count, 3);
    assert_eq!(trash_out.trashed_items.len(), 3);
    assert_eq!(trash_out.removed_empty_dirs, 2); // Work/Sub + Work
    assert!(!dir.path().join("Work").exists());
    assert!(
        trash_out
            .trashed_items
            .iter()
            .all(|item| item.reason == "folder_delete:Work")
    );
    assert!(
        db.get_note_by_path("Work/Sub/alpha.md", &AccessScope::Owner)
            .unwrap()
            .is_none()
    );
    assert!(
        db.get_note_by_path("Work/beta.md", &AccessScope::Owner)
            .unwrap()
            .is_none()
    );

    // Restore all trashed files -> brings folder and notes back cleanly!
    for item in &trash_out.trashed_items {
        store.restore_trashed_item(&item.id, &Actor::Web).unwrap();
    }
    assert!(dir.path().join("Work/Sub/alpha.md").exists());
    assert!(dir.path().join("Work/beta.md").exists());
    assert!(dir.path().join("Work/Sub/board.canvas").exists());
    assert!(
        db.get_note_by_path("Work/Sub/alpha.md", &AccessScope::Owner)
            .unwrap()
            .is_some()
    );

    // 4. Folder containing a protected Keys/ subfolder: never trashes Keys/secret.md and never removes non-empty dirs
    fs::create_dir_all(dir.path().join("Mixed/Keys")).unwrap();
    fs::write(dir.path().join("Mixed/Keys/secret.md"), "top secret").unwrap();
    store
        .write_note_atomic(WriteRequest {
            rel_path: "Mixed/normal.md".into(),
            content: "# Normal\n\nSafe to trash.\n".into(),
            base_sha256: None,
            actor: Actor::Web,
            ensure_id: true,
        })
        .unwrap();
    let mixed_out = store
        .soft_delete_folder("Mixed", &Actor::Web, Some("cleanup"))
        .unwrap();
    assert_eq!(mixed_out.trashed_count, 1);
    assert_eq!(mixed_out.trashed_items[0].reason, "cleanup");
    assert_eq!(mixed_out.removed_empty_dirs, 0);
    assert!(dir.path().join("Mixed/Keys/secret.md").exists());
    assert!(!dir.path().join("Mixed/normal.md").exists());

    // 5. Folder rename: moves nested files, updates SQLite & rewrites path-qualified wikilinks, rejects collisions
    store
        .write_note_atomic(WriteRequest {
            rel_path: "50-Daily/today.md".into(),
            content: "# Today\n\nRef [[Work/Sub/alpha]] and [[Work/beta]].\n".into(),
            base_sha256: None,
            actor: Actor::Web,
            ensure_id: true,
        })
        .unwrap();
    fs::create_dir_all(dir.path().join("AlreadyExists")).unwrap();
    assert!(matches!(
        store.rename_folder("Work", "AlreadyExists", &Actor::Web),
        Err(brain_core::BrainError::Conflict(_))
    ));
    assert!(
        store.rename_folder("Work", "Work/Sub/Child", &Actor::Web).is_err(),
        "cannot rename folder into itself"
    );

    let rename_out = store
        .rename_folder("Work", "Projects/WorkV2", &Actor::Web)
        .unwrap();
    assert_eq!(rename_out.old_path, "Work");
    assert_eq!(rename_out.new_path, "Projects/WorkV2");
    assert_eq!(rename_out.moved_files, 3);
    assert_eq!(rename_out.rewritten_links_count, 2);
    assert!(!dir.path().join("Work").exists());
    assert!(dir.path().join("Projects/WorkV2/Sub/alpha.md").exists());
    assert!(dir.path().join("Projects/WorkV2/beta.md").exists());
    assert!(dir.path().join("Projects/WorkV2/Sub/board.canvas").exists());

    let daily = store.read_raw_file("50-Daily/today.md").unwrap();
    assert!(daily.contains("[[Projects/WorkV2/Sub/alpha]]"));
    assert!(daily.contains("[[Projects/WorkV2/beta]]"));

    let alpha = db
        .get_note_by_path("Projects/WorkV2/Sub/alpha.md", &AccessScope::Owner)
        .unwrap()
        .expect("moved alpha indexed");
    assert_eq!(alpha.backlink_count, 1);
    assert!(
        db.get_note_by_path("Work/Sub/alpha.md", &AccessScope::Owner)
            .unwrap()
            .is_none()
    );
}

#[test]
fn test_batched_200_file_nested_folder_soft_delete_benchmark_and_bulk_restore() {
    let dir = TempDir::new().unwrap();
    let vault_dir = dir.path().join("vault");
    let db_path = dir.path().join("index.db");
    fs::create_dir_all(&vault_dir).unwrap();

    // Use real on-disk SQLite WAL DB so the benchmark measures authentic WAL commit performance
    let db = Arc::new(BrainDb::open(&db_path).unwrap());
    let store = SyncStore::new(vault_dir.clone(), Arc::clone(&db));

    // Seed 200 files across 10 nested subdirectories: 190 indexed .md + 10 unindexed .canvas/.base/.sync-conflict
    let mut expected_paths: Vec<String> = Vec::with_capacity(200);
    for sub in 0..10 {
        let sub_dir = format!("BenchFolder/Sub{sub:02}/Deep");
        fs::create_dir_all(vault_dir.join(&sub_dir)).unwrap();
        for i in 0..19 {
            let rel = format!("{sub_dir}/note-{sub:02}-{i:02}.md");
            let content = format!(
                "---\ntitle: \"Bench Note {sub:02}-{i:02}\"\n---\n# Bench Note {sub:02}-{i:02}\n\nFast batched transactional soft delete benchmark body text.\n"
            );
            fs::write(vault_dir.join(&rel), content).unwrap();
            expected_paths.push(rel);
        }
        let extra_rel = match sub % 3 {
            0 => format!("{sub_dir}/board-{sub:02}.canvas"),
            1 => format!("{sub_dir}/table-{sub:02}.base"),
            _ => format!("{sub_dir}/dup-{sub:02}.sync-conflict-20261207.md"),
        };
        fs::write(vault_dir.join(&extra_rel), r#"{"nodes":[],"edges":[]}"#).unwrap();
        expected_paths.push(extra_rel);
    }
    assert_eq!(expected_paths.len(), 200);

    // Reindex vault so all 190 normal .md files (+ sync-conflict .md) are indexed in SQLite
    let reindex_stats = store.reindex_vault().unwrap();
    assert!(reindex_stats.indexed_notes >= 190);

    // Benchmark single-transaction batched soft_delete_folder on 200 files
    let start = std::time::Instant::now();
    let trash_out = store
        .soft_delete_folder("BenchFolder", &Actor::Web, None)
        .unwrap();
    let delete_elapsed = start.elapsed();
    eprintln!(
        "[bench] soft_delete_folder (200 nested files, SQLite WAL on disk): {} ms",
        delete_elapsed.as_millis()
    );

    assert_eq!(trash_out.folder_path, "BenchFolder");
    assert_eq!(trash_out.trashed_count, 200);
    assert_eq!(trash_out.trashed_items.len(), 200);
    assert_eq!(trash_out.trashed_sync_seqs.len(), 200);
    assert_eq!(trash_out.removed_empty_dirs, 21); // 10 Deep + 10 SubXX + 1 BenchFolder
    assert!(!vault_dir.join("BenchFolder").exists());
    assert_eq!(db.count_trashed_items().unwrap(), 200);
    assert!(
        delete_elapsed < std::time::Duration::from_millis(500),
        "200-file batched soft_delete_folder took {} ms (budget < 500ms)",
        delete_elapsed.as_millis()
    );

    // Verify indexed metadata was reused (title, word_count, sha256) and active index purged
    let sample_md = trash_out
        .trashed_items
        .iter()
        .find(|i| i.original_rel_path == "BenchFolder/Sub00/Deep/note-00-00.md")
        .expect("indexed note in trashed_items");
    assert_eq!(sample_md.title, "Bench Note 00-00");
    assert!(sample_md.word_count > 5);
    assert!(sample_md.content_sha256.is_some());
    assert!(
        db.get_note_by_path("BenchFolder/Sub00/Deep/note-00-00.md", &AccessScope::Owner)
            .unwrap()
            .is_none()
    );

    // Verify unindexed .canvas/.base files used fs::metadata cleanly
    let sample_canvas = trash_out
        .trashed_items
        .iter()
        .find(|i| i.original_rel_path == "BenchFolder/Sub00/Deep/board-00.canvas")
        .expect("canvas in trashed_items");
    assert!(sample_canvas.size_bytes > 0);
    assert_eq!(sample_canvas.word_count, 0);

    // Benchmark & verify single-transaction restore_trashed_items_batch brings all 200 files back
    let ids: Vec<String> = trash_out
        .trashed_items
        .iter()
        .map(|i| i.id.clone())
        .collect();
    let restore_start = std::time::Instant::now();
    let restore_out = store
        .restore_trashed_items_batch(&ids, &Actor::Web)
        .unwrap();
    let restore_elapsed = restore_start.elapsed();
    eprintln!(
        "[bench] restore_trashed_items_batch (200 nested files, SQLite WAL on disk): {} ms",
        restore_elapsed.as_millis()
    );

    assert_eq!(restore_out.restored_count, 200);
    assert_eq!(restore_out.restored_paths.len(), 200);
    assert!(restore_out.failed.is_empty());
    assert_eq!(db.count_trashed_items().unwrap(), 0);
    for rel in &expected_paths {
        assert!(
            vault_dir.join(rel).exists(),
            "restored file missing on disk: {rel}"
        );
    }
    assert!(
        db.get_note_by_path("BenchFolder/Sub00/Deep/note-00-00.md", &AccessScope::Owner)
            .unwrap()
            .is_some()
    );
    assert!(
        db.get_note_by_path("BenchFolder/Sub09/Deep/note-09-18.md", &AccessScope::Owner)
            .unwrap()
            .is_some()
    );
}



