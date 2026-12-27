pub mod auth;
pub mod background;
pub mod mcp;
pub mod state;
pub mod sync;
pub mod web;

use std::sync::Arc;
use std::time::Duration;

use axum::{
    Router, middleware,
    routing::{delete, get, patch, post},
};
use tokio::sync::mpsc;
use tower_http::compression::CompressionLayer;
use tower_http::trace::TraceLayer;

use brain_core::{BrainConfig, BrainDb, BrainResult, GitHistorian};

use crate::auth::auth_cache_middleware;
use crate::background::{spawn_jev_worker, spawn_trash_sweeper, spawn_tree_projector};
use crate::state::AppState;

/// Initialize `AppState` and spawn background Jev, Tree/Canvas projector, and Git Historian workers.
pub fn init_runtime_state(
    config: BrainConfig,
    tree_debounce: Duration,
) -> BrainResult<Arc<AppState>> {
    let db = Arc::new(BrainDb::open(&config.db_path)?);
    let git = GitHistorian::new(config.vault_dir.clone());
    let git_tx = git.spawn_debounced_committer(Duration::from_secs(config.git_debounce_secs));
    let (jev_tx, jev_rx) = mpsc::unbounded_channel();
    let (tree_tx, tree_rx) = mpsc::unbounded_channel();

    let state = AppState::new(config, db, git_tx, jev_tx, tree_tx)?;
    spawn_jev_worker(Arc::clone(&state), jev_rx);
    spawn_tree_projector(Arc::clone(&state), tree_rx, tree_debounce);
    spawn_trash_sweeper(Arc::clone(&state));
    Ok(state)
}

/// Public Web Plane router (`https://brain.yourdomain.com` or local HTTP dev):
/// hosts embedded `brain-web` SPA + SSR `/n/:slug` + Auth + dual-mode REST/SSE + Owner Studio (`404` when unauth).
pub fn build_public_router(state: Arc<AppState>) -> Router {
    Router::new()
        // Health & Auth
        .route("/api/health", get(web::api::get_health))
        .route("/api/auth/me", get(auth::get_auth_me))
        .route("/api/auth/login", post(auth::post_password_login))
        .route("/api/auth/dev-login", post(auth::post_dev_login))
        .route("/api/auth/logout", post(auth::post_logout))
        .route(
            "/api/auth/passkey/register/start",
            post(auth::post_passkey_register_start),
        )
        .route(
            "/api/auth/passkey/register/finish",
            post(auth::post_passkey_register_finish),
        )
        .route(
            "/api/auth/passkey/login/start",
            post(auth::post_passkey_login_start),
        )
        .route(
            "/api/auth/passkey/login/finish",
            post(auth::post_passkey_login_finish),
        )
        .route("/api/auth/passkey/start", post(auth::post_passkey_login_start))
        .route(
            "/api/auth/passkey/finish",
            post(auth::post_passkey_login_finish),
        )
        .route("/api/auth/passkeys", get(auth::get_passkeys))
        .route("/api/auth/passkeys/{id}", delete(auth::delete_passkey))
        .route(
            "/api/auth/oauth/{provider}/start",
            get(auth::get_oauth_start),
        )
        .route(
            "/api/auth/oauth/{provider}/callback",
            get(auth::get_oauth_callback),
        )
        // Owner-Gated Content, Tree, Graph, Canvases, Search, Assets, Devices, SSE (401 when locked)
        .route(
            "/api/notes",
            get(web::api::get_notes).post(web::api::post_create_note),
        )
        .route("/api/notes/recent", get(web::api::get_recent_notes))
        .route("/api/notes/bulk-trash", post(web::api::post_bulk_trash))
        .route("/api/notes/bulk-move", post(web::api::post_bulk_move))
        .route(
            "/api/notes/{slug}",
            get(web::api::get_note_by_slug)
                .put(web::api::put_note_by_slug)
                .delete(web::api::delete_note_by_slug),
        )
        .route(
            "/api/notes/{slug}/rename",
            patch(web::api::patch_rename_note),
        )
        .route("/api/tree", get(web::api::get_tree))
        .route("/api/folders", get(web::api::get_folders))
        .route("/api/folders/trash", post(web::api::post_trash_folder))
        .route("/api/folders/rename", post(web::api::post_rename_folder))
        .route("/api/graph", get(web::api::get_graph))
        .route("/api/canvases", get(web::api::get_canvases))
        .route("/api/canvases/{slug}", get(web::api::get_canvas_by_slug))
        .route("/api/search", get(web::api::get_search))
        .route("/api/assets/{*path}", get(web::api::get_asset))
        .route("/api/events", get(web::api::get_events_sse))
        .route("/api/devices", get(web::api::get_devices))
        .route("/api/devices/sync", post(web::api::post_devices_sync))
        // Owner Studio (strict 404 when unauthenticated!)
        .route(
            "/api/studio/triage",
            get(web::api::studio_get_triage).post(web::api::studio_post_triage),
        )
        .route(
            "/api/studio/jev/classify/{id}",
            post(web::api::studio_post_jev_classify),
        )
        .route(
            "/api/studio/proposals",
            get(web::api::studio_get_proposals).post(web::api::studio_post_proposals),
        )
        .route(
            "/api/studio/conflicts",
            get(web::api::studio_get_conflicts).post(web::api::studio_post_conflicts),
        )
        .route("/api/studio/activity", get(web::api::studio_get_activity))
        .route(
            "/api/studio/git/revert",
            post(web::api::studio_post_git_revert),
        )
        .route(
            "/api/studio/hygiene/scan",
            post(web::api::studio_post_hygiene_scan),
        )
        .route(
            "/api/studio/hygiene/preview",
            get(web::api::studio_get_hygiene_preview),
        )
        .route("/api/studio/trash", get(web::api::studio_get_trash))
        .route(
            "/api/studio/trash/empty",
            post(web::api::studio_post_trash_empty),
        )
        .route(
            "/api/studio/trash/bulk-restore",
            post(web::api::studio_post_trash_bulk_restore),
        )
        .route(
            "/api/studio/trash/{id}",
            delete(web::api::studio_delete_trash_item),
        )
        .route(
            "/api/studio/trash/{id}/restore",
            post(web::api::studio_post_trash_restore),
        )
        // Embedded brain-web SPA + <1ms Rust HTML/OG injection on `/n/:slug`
        .fallback(web::static_embed::serve_spa_or_asset)
        .layer(middleware::from_fn_with_state(
            Arc::clone(&state),
            auth_cache_middleware,
        ))
        .layer(CompressionLayer::new())
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}

/// Tailnet Private Plane router (`<tailnet-ip>:8787`):
/// hosts Native Sync (`WSS /sync/ws`, `/sync/changes`, `/sync/file`), Streamable HTTP MCP (`/mcp`),
/// and Obsidian Companion Control API (`/api/plugin/*`).
pub fn build_tailnet_router(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/api/health", get(sync::ws::tailnet_get_health))
        .route("/sync/ws", get(sync::ws::get_sync_ws))
        .route("/sync/changes", get(sync::ws::get_sync_changes))
        .route("/sync/file", get(sync::ws::get_sync_file))
        .route("/sync/manifest", get(sync::ws::get_sync_manifest))
        .route("/mcp", post(mcp::post_mcp))
        .route(
            "/api/plugin/jev/classify/{id}",
            post(sync::ws::plugin_post_jev_classify),
        )
        .route("/api/plugin/triage", get(sync::ws::plugin_get_triage))
        .route(
            "/api/plugin/triage/{id}/decide",
            post(sync::ws::plugin_post_triage_decide),
        )
        .route("/api/plugin/proposals", get(sync::ws::plugin_get_proposals))
        .route(
            "/api/plugin/proposals/{id}/decide",
            post(sync::ws::plugin_post_proposal_decide),
        )
        .route("/api/plugin/conflicts", get(sync::ws::plugin_get_conflicts))
        .route(
            "/api/plugin/conflicts/{id}/resolve",
            post(sync::ws::plugin_post_conflict_resolve),
        )
        .route(
            "/api/plugin/tree/rebuild",
            post(sync::ws::plugin_post_tree_rebuild),
        )
        .route("/api/plugin/devices", get(sync::ws::plugin_get_devices))
        .route(
            "/api/plugin/devices/sync",
            post(sync::ws::plugin_post_devices_sync),
        )
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}

/// Local VPS Unix Socket router (`/run/braind/brain.sock`):
/// hosts Streamable HTTP MCP (`/mcp`) and local agent/health endpoints for Hermes & Stockpick bots.
pub fn build_unix_router(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/api/health", get(sync::ws::tailnet_get_health))
        .route("/mcp", post(mcp::post_mcp))
        .route(
            "/api/plugin/tree/rebuild",
            post(sync::ws::plugin_post_tree_rebuild),
        )
        .route("/api/plugin/devices", get(sync::ws::plugin_get_devices))
        .route(
            "/api/plugin/devices/sync",
            post(sync::ws::plugin_post_devices_sync),
        )
        .with_state(state)
}
