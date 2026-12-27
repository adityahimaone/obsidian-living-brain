use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use argon2::{
    Argon2,
    password_hash::{PasswordHasher, PasswordVerifier, phc::PasswordHash},
};
use axum::{
    Json,
    extract::{Path, Query, Request, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    middleware::Next,
    response::{IntoResponse, Redirect, Response},
};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;
use webauthn_rs::prelude::{Passkey, PublicKeyCredential, RegisterPublicKeyCredential};

use brain_core::{AgentConfig, config::constant_time_eq};

use crate::state::{AppState, PendingPasskeyAuthentication, PendingPasskeyRegistration};

type HmacSha256 = Hmac<Sha256>;

pub const SESSION_COOKIE_NAME: &str = "brain_session";
const SESSION_TTL_HOURS: i64 = 24 * 7;
const SESSION_MAX_AGE_SECS: i64 = 60 * 60 * 24 * 7;
const CHALLENGE_TTL_SECS: u64 = 300;
const LOGIN_MAX_ATTEMPTS_PER_MIN: usize = 10;

#[derive(Debug, Clone, Default)]
pub struct SessionContext {
    pub is_owner: bool,
    pub email: Option<String>,
    pub auth_method: Option<String>,
    pub session_id: Option<String>,
}

#[derive(Debug, Clone)]
pub enum TailnetPrincipal {
    OwnerCompanion { id: String },
    Agent(AgentConfig),
    /// An Obsidian device: sync and plugin routes only, never MCP.
    Device { id: String },
}

impl TailnetPrincipal {
    pub fn id(&self) -> &str {
        match self {
            TailnetPrincipal::OwnerCompanion { id } => id,
            TailnetPrincipal::Agent(a) => &a.id,
            TailnetPrincipal::Device { id } => id,
        }
    }

    pub fn is_companion_owner(&self) -> bool {
        match self {
            TailnetPrincipal::OwnerCompanion { .. } => true,
            TailnetPrincipal::Agent(a) => a.id == "brain-companion",
            TailnetPrincipal::Device { .. } => true,
        }
    }

    pub fn as_agent_config(&self) -> AgentConfig {
        match self {
            TailnetPrincipal::Agent(a) => a.clone(),
            TailnetPrincipal::OwnerCompanion { id } => AgentConfig {
                id: id.clone(),
                token: String::new(),
                read_prefixes: vec!["*".to_string()],
                write_prefixes: vec!["*".to_string()],
                can_propose: true,
                rate_limit_rpm: 0,
                can_request_sync: true,
            },
            // Never reaches MCP (see `post_mcp`); deny everything if it ever does.
            TailnetPrincipal::Device { id } => AgentConfig {
                id: id.clone(),
                token: String::new(),
                read_prefixes: vec!["\0".to_string()],
                write_prefixes: Vec::new(),
                can_propose: false,
                rate_limit_rpm: 0,
                can_request_sync: false,
            },
        }
    }
}

pub fn sign_session_cookie(secret: &str, session_id: &str) -> String {
    let mut mac =
        HmacSha256::new_from_slice(secret.as_bytes()).expect("HMAC accepts any key length");
    mac.update(session_id.as_bytes());
    let sig = URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes());
    format!("{session_id}.{sig}")
}

pub fn verify_session_cookie(secret: &str, cookie_val: &str) -> Option<String> {
    let (session_id, sig_b64) = cookie_val.split_once('.')?;
    if session_id.is_empty() || sig_b64.is_empty() {
        return None;
    }
    let expected = sign_session_cookie(secret, session_id);
    if constant_time_eq(expected.as_bytes(), cookie_val.as_bytes()) {
        Some(session_id.to_string())
    } else {
        None
    }
}

pub fn extract_cookie(headers: &HeaderMap, name: &str) -> Option<String> {
    let raw = headers.get(header::COOKIE)?.to_str().ok()?;
    for part in raw.split(';') {
        let trimmed = part.trim();
        if let Some((k, v)) = trimmed.split_once('=')
            && k.trim() == name
        {
            return Some(v.trim().to_string());
        }
    }
    None
}

pub fn build_session_set_cookie(signed_val: &str) -> HeaderValue {
    let cookie = format!(
        "{SESSION_COOKIE_NAME}={signed_val}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age={SESSION_MAX_AGE_SECS}"
    );
    HeaderValue::from_str(&cookie).expect("valid cookie header")
}

pub fn build_clear_session_cookie() -> HeaderValue {
    HeaderValue::from_static(
        "brain_session=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0",
    )
}

pub fn resolve_session_from_headers(state: &AppState, headers: &HeaderMap) -> SessionContext {
    let Some(raw_cookie) = extract_cookie(headers, SESSION_COOKIE_NAME) else {
        return SessionContext::default();
    };
    let Some(session_id) = verify_session_cookie(&state.config.session_secret, &raw_cookie) else {
        return SessionContext::default();
    };
    match state.db.get_valid_session(&session_id) {
        Ok(Some(rec)) => SessionContext {
            is_owner: true,
            email: Some(rec.user_email),
            auth_method: Some(rec.auth_method),
            session_id: Some(rec.session_id),
        },
        _ => SessionContext::default(),
    }
}

/// Public-plane middleware:
/// 1. Resolves `SessionContext` from signed `brain_session` cookie and attaches it to request extensions.
/// 2. Enforces `Cache-Control: private, no-store, max-age=0` + `Vary: Cookie` on EVERY authenticated
///    response (and on auth/cookie-setting responses) so Cloudflare NEVER caches private views!
pub async fn auth_cache_middleware(
    State(state): State<Arc<AppState>>,
    mut req: Request,
    next: Next,
) -> Response {
    let session = resolve_session_from_headers(&state, req.headers());
    let is_owner = session.is_owner;
    let is_auth_route = req.uri().path().starts_with("/api/auth/");
    req.extensions_mut().insert(session);

    let mut resp = next.run(req).await;
    let sets_cookie = resp.headers().contains_key(header::SET_COOKIE);

    if is_owner || sets_cookie || is_auth_route {
        resp.headers_mut().insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("private, no-store, max-age=0"),
        );
        resp.headers_mut()
            .insert(header::VARY, HeaderValue::from_static("Cookie"));
    } else if !resp.headers().contains_key(header::VARY) {
        resp.headers_mut()
            .insert(header::VARY, HeaderValue::from_static("Cookie"));
    }

    resp
}

/// Authenticate a Bearer token on the Tailnet or Unix Socket plane.
pub fn authenticate_bearer(
    state: &AppState,
    headers: &HeaderMap,
    query_token: Option<&str>,
) -> Result<TailnetPrincipal, (StatusCode, Json<serde_json::Value>)> {
    let token = headers
        .get(header::AUTHORIZATION)
        .and_then(|h| h.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer ").or_else(|| s.strip_prefix("bearer ")))
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .or_else(|| query_token.map(str::trim).filter(|t| !t.is_empty()));

    let Some(token) = token else {
        return Err((
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({"error": "missing bearer token"})),
        ));
    };

    authenticate_raw_token(state, token)
}

pub fn authenticate_raw_token(
    state: &AppState,
    token: &str,
) -> Result<TailnetPrincipal, (StatusCode, Json<serde_json::Value>)> {
    if state.config.verify_owner_dev_token(token) {
        return Ok(TailnetPrincipal::OwnerCompanion {
            id: "owner-companion".to_string(),
        });
    }

    if let Some(agent) = state.config.find_agent_by_token(token) {
        if !state.check_agent_rate_limit(&agent.id, agent.rate_limit_rpm) {
            return Err((
                StatusCode::TOO_MANY_REQUESTS,
                Json(serde_json::json!({"error": "agent rate limit exceeded"})),
            ));
        }
        return Ok(TailnetPrincipal::Agent(agent.clone()));
    }

    if let Some(device) = state.config.find_device_by_token(token) {
        let id = format!("device:{}", device.id);
        if !state.check_agent_rate_limit(&id, 600) {
            return Err((
                StatusCode::TOO_MANY_REQUESTS,
                Json(serde_json::json!({"error": "device rate limit exceeded"})),
            ));
        }
        return Ok(TailnetPrincipal::Device { id });
    }

    Err((
        StatusCode::UNAUTHORIZED,
        Json(serde_json::json!({"error": "invalid bearer token"})),
    ))
}

/// `/sync/*` and `/api/plugin/*` move whole files and decide proposals, so agent tokens,
/// which are limited to folders, are refused there.
pub fn require_device(
    principal: Result<TailnetPrincipal, (StatusCode, Json<serde_json::Value>)>,
) -> Result<TailnetPrincipal, (StatusCode, Json<serde_json::Value>)> {
    let principal = principal?;
    if principal.is_companion_owner() {
        Ok(principal)
    } else {
        Err((
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({"error": "agent tokens cannot use sync or plugin routes"})),
        ))
    }
}

/// Constant zero-leak `404 Not Found` response identical for nonexistent resources & unauthenticated studio routes.
pub fn zero_leak_not_found() -> Response {
    (
        StatusCode::NOT_FOUND,
        Json(serde_json::json!({"error": "Not found"})),
    )
        .into_response()
}

/// Strict Full Vault Lock Gate `401 Unauthorized` response for unauthenticated data/content endpoints (ADR-0013).
pub fn auth_required_response() -> Response {
    (
        StatusCode::UNAUTHORIZED,
        Json(serde_json::json!({"error": "authentication_required"})),
    )
        .into_response()
}

/// Hash a plaintext password using Argon2id with a CSPRNG salt, returning a PHC string (`$argon2id$...`).
pub fn hash_password(password: &str) -> Result<String, String> {
    Argon2::default()
        .hash_password(password.as_bytes())
        .map(|h| h.to_string())
        .map_err(|e| format!("failed to hash password: {e}"))
}

/// Verify a plaintext password against a stored Argon2id PHC hash string.
pub fn verify_password(password: &str, phc_hash: &str) -> bool {
    let Ok(parsed) = PasswordHash::new(phc_hash.trim()) else {
        return false;
    };
    Argon2::default()
        .verify_password(password.as_bytes(), &parsed)
        .is_ok()
}

fn extract_client_ip(headers: &HeaderMap) -> String {
    if let Some(ip) = headers
        .get("cf-connecting-ip")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return ip.to_string();
    }
    if let Some(xff) = headers
        .get("x-forwarded-for")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split(',').next())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return xff.to_string();
    }
    if let Some(real_ip) = headers
        .get("x-real-ip")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return real_ip.to_string();
    }
    "direct".to_string()
}

fn owner_user_uuid(email: &str) -> Uuid {
    let mut hasher = Sha256::new();
    hasher.update(b"living-brain-owner:");
    hasher.update(email.trim().to_ascii_lowercase().as_bytes());
    let digest = hasher.finalize();
    let mut bytes = [0u8; 16];
    bytes.copy_from_slice(&digest[..16]);
    bytes[6] = (bytes[6] & 0x0f) | 0x50; // version 5
    bytes[8] = (bytes[8] & 0x3f) | 0x80; // RFC 4122 variant
    Uuid::from_bytes(bytes)
}

// --- Public Plane Auth Handlers ---

#[derive(Serialize)]
pub struct AuthMeResponse {
    pub authenticated: bool,
    pub is_owner: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub email: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auth_method: Option<String>,
    pub has_passkeys: bool,
    pub passkey_count: usize,
    pub password_enabled: bool,
}

fn build_auth_me(state: &AppState, session: &SessionContext) -> AuthMeResponse {
    let passkey_count = state.db.count_webauthn_credentials().unwrap_or(0);
    AuthMeResponse {
        authenticated: session.is_owner,
        is_owner: session.is_owner,
        email: if session.is_owner {
            session.email.clone()
        } else {
            None
        },
        auth_method: if session.is_owner {
            session.auth_method.clone()
        } else {
            None
        },
        has_passkeys: passkey_count > 0,
        passkey_count,
        password_enabled: state.config.has_password_auth(),
    }
}

pub async fn get_auth_me(
    State(state): State<Arc<AppState>>,
    axum::Extension(session): axum::Extension<SessionContext>,
) -> impl IntoResponse {
    Json(build_auth_me(&state, &session))
}

#[derive(Deserialize)]
pub struct PasswordLoginRequest {
    pub password: String,
}

pub async fn post_password_login(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(payload): Json<PasswordLoginRequest>,
) -> Response {
    let client_ip = extract_client_ip(&headers);
    if let Err(retry_after_secs) =
        state.check_login_rate_limit(&client_ip, LOGIN_MAX_ATTEMPTS_PER_MIN)
    {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            Json(serde_json::json!({
                "error": "rate_limited",
                "retry_after_secs": retry_after_secs
            })),
        )
            .into_response();
    }

    let Some(expected_hash) = state
        .config
        .owner_password_hash
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
    else {
        return (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({"error": "password_auth_not_configured"})),
        )
            .into_response();
    };

    let candidate = payload.password;
    let verified = tokio::task::spawn_blocking(move || verify_password(&candidate, &expected_hash))
        .await
        .unwrap_or(false);

    if !verified {
        return (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({"error": "invalid_password"})),
        )
            .into_response();
    }

    issue_owner_session_response(&state, "password")
}

#[derive(Deserialize)]
pub struct DevLoginRequest {
    pub token: String,
}

pub async fn post_dev_login(
    State(state): State<Arc<AppState>>,
    Json(payload): Json<DevLoginRequest>,
) -> Response {
    if !state.config.verify_owner_dev_token(payload.token.trim()) {
        return (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({"error": "invalid owner token"})),
        )
            .into_response();
    }

    issue_owner_session_response(&state, "dev_token")
}

pub async fn post_logout(
    State(state): State<Arc<AppState>>,
    axum::Extension(session): axum::Extension<SessionContext>,
) -> Response {
    if let Some(sid) = session.session_id {
        let _ = state.db.revoke_session(&sid);
    }
    let mut resp = Json(serde_json::json!({"ok": true, "authenticated": false})).into_response();
    resp.headers_mut()
        .insert(header::SET_COOKIE, build_clear_session_cookie());
    resp
}

// --- Real Cryptographic WebAuthn Passkeys (`webauthn-rs`) ---

fn prune_expired_registrations(map: &mut HashMap<String, PendingPasskeyRegistration>) {
    let now = Instant::now();
    map.retain(|_, v| now.duration_since(v.created_at) < Duration::from_secs(CHALLENGE_TTL_SECS));
}

fn prune_expired_authentications(map: &mut HashMap<String, PendingPasskeyAuthentication>) {
    let now = Instant::now();
    map.retain(|_, v| now.duration_since(v.created_at) < Duration::from_secs(CHALLENGE_TTL_SECS));
}

fn load_stored_passkeys(state: &AppState) -> Vec<(brain_core::db::WebAuthnCredentialRecord, Passkey)> {
    state
        .db
        .list_webauthn_credentials(None)
        .unwrap_or_default()
        .into_iter()
        .filter_map(|rec| {
            serde_json::from_str::<Passkey>(&rec.passkey_json)
                .ok()
                .map(|pk| (rec, pk))
        })
        .collect()
}

#[derive(Deserialize, Default)]
pub struct PasskeyRegisterStartRequest {
    #[serde(default)]
    pub label: Option<String>,
}

pub async fn post_passkey_register_start(
    State(state): State<Arc<AppState>>,
    axum::Extension(session): axum::Extension<SessionContext>,
    body: Option<Json<PasskeyRegisterStartRequest>>,
) -> Response {
    if !session.is_owner {
        return auth_required_response();
    }

    let label = body
        .and_then(|Json(b)| b.label)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let email = state
        .config
        .owner_email
        .clone()
        .unwrap_or_else(|| "owner@brain.local".to_string());
    let user_id = owner_user_uuid(&email);

    let existing = load_stored_passkeys(&state);
    let exclude_credentials = if existing.is_empty() {
        None
    } else {
        Some(existing.iter().map(|(_, pk)| pk.cred_id().clone()).collect())
    };

    let (ccr, reg_state) = match state.webauthn.start_passkey_registration(
        user_id,
        &email,
        "Living Brain Owner",
        exclude_credentials,
    ) {
        Ok(pair) => pair,
        Err(err) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({"error": format!("webauthn registration start failed: {err}")})),
            )
                .into_response();
        }
    };

    let ccr_json = match serde_json::to_value(&ccr) {
        Ok(v) => v,
        Err(err) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({"error": err.to_string()})),
            )
                .into_response();
        }
    };

    let challenge_id = Uuid::new_v4().to_string();
    {
        let mut guard = state
            .passkey_registrations
            .lock()
            .expect("passkey registrations lock poisoned");
        prune_expired_registrations(&mut guard);
        guard.insert(
            challenge_id.clone(),
            PendingPasskeyRegistration {
                state: reg_state,
                label,
                created_at: Instant::now(),
            },
        );
    }

    let public_key = ccr_json
        .get("publicKey")
        .cloned()
        .unwrap_or(ccr_json);

    Json(serde_json::json!({
        "challenge_id": challenge_id,
        "publicKey": public_key,
    }))
    .into_response()
}

#[derive(Deserialize)]
pub struct PasskeyRegisterFinishRequest {
    #[serde(default)]
    pub challenge_id: Option<String>,
    #[serde(default)]
    pub label: Option<String>,
    pub credential: RegisterPublicKeyCredential,
}

pub async fn post_passkey_register_finish(
    State(state): State<Arc<AppState>>,
    axum::Extension(session): axum::Extension<SessionContext>,
    Json(payload): Json<PasskeyRegisterFinishRequest>,
) -> Response {
    if !session.is_owner {
        return auth_required_response();
    }

    let pending = {
        let mut guard = state
            .passkey_registrations
            .lock()
            .expect("passkey registrations lock poisoned");
        prune_expired_registrations(&mut guard);
        if let Some(ref cid) = payload.challenge_id {
            guard.remove(cid)
        } else if guard.len() == 1 {
            // Convenience fallback when caller omits challenge_id on single active registration
            let only_key = guard.keys().next().cloned();
            only_key.and_then(|k| guard.remove(&k))
        } else {
            None
        }
    };

    let Some(pending) = pending else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({"error": "unknown or expired registration challenge"})),
        )
            .into_response();
    };

    let passkey = match state
        .webauthn
        .finish_passkey_registration(&payload.credential, &pending.state)
    {
        Ok(pk) => pk,
        Err(err) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({"error": format!("passkey attestation verification failed: {err}")})),
            )
                .into_response();
        }
    };

    let email = state
        .config
        .owner_email
        .clone()
        .unwrap_or_else(|| "owner@brain.local".to_string());
    let cred_id_bytes: &[u8] = passkey.cred_id().as_ref();
    let cred_id_b64 = URL_SAFE_NO_PAD.encode(cred_id_bytes);
    let passkey_json = match serde_json::to_string(&passkey) {
        Ok(s) => s,
        Err(err) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({"error": err.to_string()})),
            )
                .into_response();
        }
    };

    let final_label = payload
        .label
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or(pending.label);

    let saved = match state.db.save_webauthn_credential(
        &email,
        &cred_id_b64,
        &passkey_json,
        final_label.as_deref(),
    ) {
        Ok(rec) => rec,
        Err(err) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({"error": err.to_string()})),
            )
                .into_response();
        }
    };

    let passkey_count = state.db.count_webauthn_credentials().unwrap_or(1);
    Json(serde_json::json!({
        "ok": true,
        "passkey": {
            "id": saved.id,
            "credential_id": saved.credential_id,
            "label": saved.label,
            "created_at": saved.created_at,
            "last_used_at": saved.last_used_at,
        },
        "passkey_count": passkey_count,
    }))
    .into_response()
}

pub async fn post_passkey_login_start(State(state): State<Arc<AppState>>) -> Response {
    let stored = load_stored_passkeys(&state);
    if stored.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({"error": "no_passkeys_registered"})),
        )
            .into_response();
    }

    let passkeys: Vec<Passkey> = stored.into_iter().map(|(_, pk)| pk).collect();
    let (rcr, auth_state) = match state.webauthn.start_passkey_authentication(&passkeys) {
        Ok(pair) => pair,
        Err(err) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({"error": format!("webauthn login start failed: {err}")})),
            )
                .into_response();
        }
    };

    let rcr_json = match serde_json::to_value(&rcr) {
        Ok(v) => v,
        Err(err) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({"error": err.to_string()})),
            )
                .into_response();
        }
    };

    let challenge_id = Uuid::new_v4().to_string();
    {
        let mut guard = state
            .passkey_authentications
            .lock()
            .expect("passkey authentications lock poisoned");
        prune_expired_authentications(&mut guard);
        guard.insert(
            challenge_id.clone(),
            PendingPasskeyAuthentication {
                state: auth_state,
                created_at: Instant::now(),
            },
        );
    }

    let public_key = rcr_json
        .get("publicKey")
        .cloned()
        .unwrap_or(rcr_json);

    Json(serde_json::json!({
        "challenge_id": challenge_id,
        "publicKey": public_key,
    }))
    .into_response()
}

#[derive(Deserialize)]
pub struct PasskeyLoginFinishRequest {
    pub challenge_id: String,
    pub credential: PublicKeyCredential,
}

pub async fn post_passkey_login_finish(
    State(state): State<Arc<AppState>>,
    Json(payload): Json<PasskeyLoginFinishRequest>,
) -> Response {
    let pending = {
        let mut guard = state
            .passkey_authentications
            .lock()
            .expect("passkey authentications lock poisoned");
        prune_expired_authentications(&mut guard);
        guard.remove(&payload.challenge_id)
    };

    let Some(pending) = pending else {
        return (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({"error": "unknown or expired passkey challenge"})),
        )
            .into_response();
    };

    let auth_result = match state
        .webauthn
        .finish_passkey_authentication(&payload.credential, &pending.state)
    {
        Ok(res) => res,
        Err(err) => {
            return (
                StatusCode::UNAUTHORIZED,
                Json(serde_json::json!({"error": format!("passkey signature verification failed: {err}")})),
            )
                .into_response();
        }
    };

    // Update counter & last_used_at in SQLite for the matched credential
    let stored = load_stored_passkeys(&state);
    for (rec, mut pk) in stored {
        if pk.update_credential(&auth_result).is_some()
            && let Ok(updated_json) = serde_json::to_string(&pk)
        {
            let _ = state
                .db
                .update_webauthn_credential_usage(&rec.credential_id, &updated_json);
            break;
        }
    }

    issue_owner_session_response(&state, "passkey")
}

pub async fn get_passkeys(
    State(state): State<Arc<AppState>>,
    axum::Extension(session): axum::Extension<SessionContext>,
) -> Response {
    if !session.is_owner {
        return auth_required_response();
    }
    let creds = state.db.list_webauthn_credentials(None).unwrap_or_default();
    let list: Vec<serde_json::Value> = creds
        .into_iter()
        .map(|c| {
            serde_json::json!({
                "id": c.id,
                "credential_id": c.credential_id,
                "label": c.label,
                "created_at": c.created_at,
                "last_used_at": c.last_used_at,
            })
        })
        .collect();
    Json(serde_json::json!({ "passkeys": list })).into_response()
}

pub async fn delete_passkey(
    State(state): State<Arc<AppState>>,
    axum::Extension(session): axum::Extension<SessionContext>,
    Path(id): Path<i64>,
) -> Response {
    if !session.is_owner {
        return auth_required_response();
    }
    match state.db.delete_webauthn_credential(id) {
        Ok(true) => {
            let passkey_count = state.db.count_webauthn_credentials().unwrap_or(0);
            Json(serde_json::json!({
                "ok": true,
                "deleted_id": id,
                "passkey_count": passkey_count,
            }))
            .into_response()
        }
        Ok(false) => zero_leak_not_found(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({"error": err.to_string()})),
        )
            .into_response(),
    }
}

// --- GitHub / Google OAuth Hooks (strictly pinned to config.owner_email) ---

#[derive(Deserialize)]
pub struct OAuthCallbackQuery {
    pub code: Option<String>,
    pub state: Option<String>,
}

pub async fn get_oauth_start(
    State(state): State<Arc<AppState>>,
    Path(provider): Path<String>,
) -> Response {
    let provider_lower = provider.to_ascii_lowercase();
    let nonce = Uuid::new_v4().to_string();
    let redirect_uri = format!(
        "{}/api/auth/oauth/{provider_lower}/callback",
        state.config.public_origin.trim_end_matches('/')
    );

    let authorize_url = match provider_lower.as_str() {
        "github" => match std::env::var("GITHUB_CLIENT_ID") {
            Ok(client_id) if !client_id.is_empty() => format!(
                "https://github.com/login/oauth/authorize?client_id={client_id}&redirect_uri={redirect_uri}&scope=user:email&state={nonce}"
            ),
            _ => {
                return (
                    StatusCode::NOT_IMPLEMENTED,
                    Json(serde_json::json!({"error": "GITHUB_CLIENT_ID not configured"})),
                )
                    .into_response();
            }
        },
        "google" => match std::env::var("GOOGLE_CLIENT_ID") {
            Ok(client_id) if !client_id.is_empty() => format!(
                "https://accounts.google.com/o/oauth2/v2/auth?client_id={client_id}&redirect_uri={redirect_uri}&response_type=code&scope=openid%20email&state={nonce}"
            ),
            _ => {
                return (
                    StatusCode::NOT_IMPLEMENTED,
                    Json(serde_json::json!({"error": "GOOGLE_CLIENT_ID not configured"})),
                )
                    .into_response();
            }
        },
        _ => return zero_leak_not_found(),
    };

    if let Ok(mut guard) = state.oauth_states.lock() {
        let now = Instant::now();
        guard.retain(|_, (_, ts)| now.duration_since(*ts) < Duration::from_secs(300));
        guard.insert(nonce, (provider_lower, now));
    }

    Redirect::temporary(&authorize_url).into_response()
}

pub async fn get_oauth_callback(
    State(state): State<Arc<AppState>>,
    Path(provider): Path<String>,
    Query(q): Query<OAuthCallbackQuery>,
) -> Response {
    let provider_lower = provider.to_ascii_lowercase();
    let (Some(code), Some(oauth_state)) = (q.code, q.state) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({"error": "missing OAuth code or state"})),
        )
            .into_response();
    };

    let valid_state = state
        .oauth_states
        .lock()
        .ok()
        .and_then(|mut g| g.remove(&oauth_state))
        .map(|(p, ts)| p == provider_lower && Instant::now().duration_since(ts) < Duration::from_secs(300))
        .unwrap_or(false);

    if !valid_state {
        return (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({"error": "invalid or expired OAuth state"})),
        )
            .into_response();
    }

    let Some(expected_owner_email) = state.config.owner_email.as_deref().filter(|s| !s.is_empty())
    else {
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({"error": "owner_email not pinned in braind config"})),
        )
            .into_response();
    };

    let verified_email = match provider_lower.as_str() {
        "github" => exchange_github_email(&code).await,
        "google" => {
            let redirect_uri = format!(
                "{}/api/auth/oauth/google/callback",
                state.config.public_origin.trim_end_matches('/')
            );
            exchange_google_email(&code, &redirect_uri).await
        }
        _ => return zero_leak_not_found(),
    };

    match verified_email {
        Ok(email) if email.eq_ignore_ascii_case(expected_owner_email) => {
            let session_id = Uuid::now_v7().to_string();
            let method = format!("oauth:{provider_lower}");
            if state
                .db
                .create_session(&session_id, &email, &method, SESSION_TTL_HOURS)
                .is_err()
            {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(serde_json::json!({"error": "failed to create session"})),
                )
                    .into_response();
            }
            let signed = sign_session_cookie(&state.config.session_secret, &session_id);
            let mut resp = Redirect::temporary("/").into_response();
            resp.headers_mut()
                .insert(header::SET_COOKIE, build_session_set_cookie(&signed));
            resp
        }
        Ok(_) => (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({"error": "OAuth identity does not match pinned owner_email"})),
        )
            .into_response(),
        Err(msg) => (
            StatusCode::BAD_GATEWAY,
            Json(serde_json::json!({"error": msg})),
        )
            .into_response(),
    }
}

async fn exchange_github_email(code: &str) -> Result<String, String> {
    let client_id = std::env::var("GITHUB_CLIENT_ID").map_err(|_| "GITHUB_CLIENT_ID missing")?;
    let client_secret =
        std::env::var("GITHUB_CLIENT_SECRET").map_err(|_| "GITHUB_CLIENT_SECRET missing")?;
    let http = reqwest::Client::builder()
        .user_agent("braind/0.1")
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| e.to_string())?;

    let token_res: serde_json::Value = http
        .post("https://github.com/login/oauth/access_token")
        .header(header::ACCEPT, "application/json")
        .json(&serde_json::json!({
            "client_id": client_id,
            "client_secret": client_secret,
            "code": code
        }))
        .send()
        .await
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;

    let access_token = token_res
        .get("access_token")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "GitHub OAuth missing access_token".to_string())?;

    let emails: Vec<serde_json::Value> = http
        .get("https://api.github.com/user/emails")
        .bearer_auth(access_token)
        .header(header::ACCEPT, "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;

    emails
        .iter()
        .find(|e| e.get("verified").and_then(|v| v.as_bool()) == Some(true)
            && e.get("primary").and_then(|v| v.as_bool()) == Some(true))
        .or_else(|| emails.iter().find(|e| e.get("verified").and_then(|v| v.as_bool()) == Some(true)))
        .and_then(|e| e.get("email").and_then(|v| v.as_str()))
        .map(str::to_string)
        .ok_or_else(|| "no verified GitHub email found".to_string())
}

async fn exchange_google_email(code: &str, redirect_uri: &str) -> Result<String, String> {
    let client_id = std::env::var("GOOGLE_CLIENT_ID").map_err(|_| "GOOGLE_CLIENT_ID missing")?;
    let client_secret =
        std::env::var("GOOGLE_CLIENT_SECRET").map_err(|_| "GOOGLE_CLIENT_SECRET missing")?;
    let http = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| e.to_string())?;

    let token_res: serde_json::Value = http
        .post("https://oauth2.googleapis.com/token")
        .form(&[
            ("client_id", client_id.as_str()),
            ("client_secret", client_secret.as_str()),
            ("code", code),
            ("redirect_uri", redirect_uri),
            ("grant_type", "authorization_code"),
        ])
        .send()
        .await
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;

    let access_token = token_res
        .get("access_token")
        .and_then(|v| v.as_str())
        .ok_or_else(|| "Google OAuth missing access_token".to_string())?;

    let userinfo: serde_json::Value = http
        .get("https://www.googleapis.com/oauth2/v3/userinfo")
        .bearer_auth(access_token)
        .send()
        .await
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;

    if userinfo.get("email_verified").and_then(|v| v.as_bool()) != Some(true) {
        return Err("Google email not verified".to_string());
    }
    userinfo
        .get("email")
        .and_then(|v| v.as_str())
        .map(str::to_string)
        .ok_or_else(|| "Google userinfo missing email".to_string())
}

fn issue_owner_session_response(state: &AppState, auth_method: &str) -> Response {
    let session_id = Uuid::now_v7().to_string();
    let email = state
        .config
        .owner_email
        .clone()
        .unwrap_or_else(|| "owner@brain.local".to_string());

    if let Err(err) = state
        .db
        .create_session(&session_id, &email, auth_method, SESSION_TTL_HOURS)
    {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({"error": err.to_string()})),
        )
            .into_response();
    }

    let signed = sign_session_cookie(&state.config.session_secret, &session_id);
    let passkey_count = state.db.count_webauthn_credentials().unwrap_or(0);
    let mut resp = Json(AuthMeResponse {
        authenticated: true,
        is_owner: true,
        email: Some(email),
        auth_method: Some(auth_method.to_string()),
        has_passkeys: passkey_count > 0,
        passkey_count,
        password_enabled: state.config.has_password_auth(),
    })
    .into_response();
    resp.headers_mut()
        .insert(header::SET_COOKIE, build_session_set_cookie(&signed));
    resp
}
