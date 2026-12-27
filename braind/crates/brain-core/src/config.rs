use std::env;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::domain::zone::ZoneGatekeeper;
use crate::error::{BrainError, BrainResult};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrainConfig {
    #[serde(default = "default_vault_dir")]
    pub vault_dir: PathBuf,
    #[serde(default = "default_db_path")]
    pub db_path: PathBuf,
    #[serde(default)]
    pub taxonomy_path: Option<PathBuf>,
    #[serde(default = "default_public_listen")]
    pub public_listen: String,
    #[serde(default = "default_tailnet_listen")]
    pub tailnet_listen: String,
    #[serde(default)]
    pub unix_socket: Option<PathBuf>,
    #[serde(default)]
    pub tls_cert_path: Option<PathBuf>,
    #[serde(default)]
    pub tls_key_path: Option<PathBuf>,
    #[serde(default)]
    pub jev_api_key: Option<String>,
    #[serde(default = "default_jev_api_url")]
    pub jev_api_url: String,
    #[serde(default)]
    pub embedding_api_key: Option<String>,
    #[serde(default)]
    pub embedding_api_url: Option<String>,
    #[serde(default)]
    pub owner_email: Option<String>,
    #[serde(default)]
    pub owner_password_hash: Option<String>,
    #[serde(default)]
    pub owner_dev_token: Option<String>,
    #[serde(default)]
    pub webauthn_rp_id: Option<String>,
    #[serde(default)]
    pub webauthn_rp_origin: Option<String>,
    #[serde(default = "default_session_secret")]
    pub session_secret: String,
    #[serde(default = "default_public_origin")]
    pub public_origin: String,
    #[serde(default = "default_git_debounce_secs")]
    pub git_debounce_secs: u64,
    #[serde(default)]
    pub jev_dry_run: bool,
    #[serde(default)]
    pub agents: Vec<AgentConfig>,
    /// One token per Obsidian device. Only these, the owner token and the `brain-companion`
    /// entry may use `/sync/*` and `/api/plugin/*`. Remove an entry and restart to revoke it.
    #[serde(default)]
    pub devices: Vec<DeviceToken>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeviceToken {
    pub id: String,
    pub token: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentConfig {
    pub id: String,
    pub token: String,
    #[serde(default)]
    pub read_prefixes: Vec<String>,
    #[serde(default)]
    pub write_prefixes: Vec<String>,
    #[serde(default)]
    pub can_propose: bool,
    #[serde(default = "default_rate_limit_rpm")]
    pub rate_limit_rpm: u32,
    /// May call the `request_sync` MCP tool.
    #[serde(default)]
    pub can_request_sync: bool,
}

fn default_vault_dir() -> PathBuf {
    PathBuf::from("/srv/brain/vault")
}

fn default_db_path() -> PathBuf {
    PathBuf::from("/var/lib/brain/index.db")
}

fn default_public_listen() -> String {
    "127.0.0.1:8080".to_string()
}

fn default_tailnet_listen() -> String {
    "127.0.0.1:8787".to_string()
}

fn default_jev_api_url() -> String {
    "https://api.typesafe.ai/v1/jev/batch".to_string()
}

fn default_session_secret() -> String {
    "change-me-in-production-braind-session-secret".to_string()
}

fn default_public_origin() -> String {
    "http://localhost:8080".to_string()
}

fn default_git_debounce_secs() -> u64 {
    300
}

fn default_rate_limit_rpm() -> u32 {
    120
}

impl Default for BrainConfig {
    fn default() -> Self {
        Self {
            vault_dir: default_vault_dir(),
            db_path: default_db_path(),
            taxonomy_path: None,
            public_listen: default_public_listen(),
            tailnet_listen: default_tailnet_listen(),
            unix_socket: None,
            tls_cert_path: None,
            tls_key_path: None,
            jev_api_key: None,
            jev_api_url: default_jev_api_url(),
            embedding_api_key: None,
            embedding_api_url: None,
            owner_email: None,
            owner_password_hash: None,
            owner_dev_token: None,
            webauthn_rp_id: None,
            webauthn_rp_origin: None,
            session_secret: default_session_secret(),
            public_origin: default_public_origin(),
            git_debounce_secs: default_git_debounce_secs(),
            jev_dry_run: false,
            agents: Vec::new(),
            devices: Vec::new(),
        }
    }
}

impl BrainConfig {
    /// Load configuration from an optional TOML file and overlay environment variables.
    pub fn load(path: Option<&Path>) -> BrainResult<Self> {
        let mut cfg = match path {
            Some(p) => {
                let raw = fs::read_to_string(p).map_err(|e| {
                    BrainError::InvalidInput(format!("failed to read config {}: {}", p.display(), e))
                })?;
                toml::from_str::<Self>(&raw)?
            }
            None => Self::default(),
        };

        cfg.apply_env_overrides();
        Ok(cfg)
    }

    pub fn apply_env_overrides(&mut self) {
        if let Ok(v) = env::var("BRAIN_VAULT_DIR")
            && !v.is_empty() {
                self.vault_dir = PathBuf::from(v);
            }
        if let Ok(v) = env::var("BRAIN_DB_PATH")
            && !v.is_empty() {
                self.db_path = PathBuf::from(v);
            }
        if let Ok(v) = env::var("BRAIN_TAXONOMY_PATH")
            && !v.is_empty() {
                self.taxonomy_path = Some(PathBuf::from(v));
            }
        if let Ok(v) = env::var("BRAIN_PUBLIC_LISTEN")
            && !v.is_empty() {
                self.public_listen = v;
            }
        if let Ok(v) = env::var("BRAIN_TAILNET_LISTEN")
            && !v.is_empty() {
                self.tailnet_listen = v;
            }
        if let Ok(v) = env::var("BRAIN_UNIX_SOCKET")
            && !v.is_empty() {
                self.unix_socket = Some(PathBuf::from(v));
            }
        if let Ok(v) = env::var("BRAIN_TLS_CERT_PATH")
            && !v.is_empty() {
                self.tls_cert_path = Some(PathBuf::from(v));
            }
        if let Ok(v) = env::var("BRAIN_TLS_KEY_PATH")
            && !v.is_empty() {
                self.tls_key_path = Some(PathBuf::from(v));
            }
        if let Ok(v) = env::var("JEV_API_KEY")
            && !v.is_empty() {
                self.jev_api_key = Some(v);
            }
        if let Ok(v) = env::var("JEV_API_URL")
            && !v.is_empty() {
                self.jev_api_url = v;
            }
        if let Ok(v) = env::var("EMBEDDING_API_KEY")
            && !v.is_empty() {
                self.embedding_api_key = Some(v);
            }
        if let Ok(v) = env::var("EMBEDDING_API_URL")
            && !v.is_empty() {
                self.embedding_api_url = Some(v);
            }
        if let Ok(v) = env::var("BRAIN_OWNER_EMAIL")
            && !v.is_empty() {
                self.owner_email = Some(v);
            }
        if let Ok(v) = env::var("BRAIN_OWNER_PASSWORD_HASH")
            && !v.is_empty() {
                self.owner_password_hash = Some(v);
            }
        if let Ok(v) = env::var("BRAIN_OWNER_DEV_TOKEN")
            && !v.is_empty() {
                self.owner_dev_token = Some(v);
            }
        if let Ok(v) = env::var("BRAIN_WEBAUTHN_RP_ID")
            && !v.is_empty() {
                self.webauthn_rp_id = Some(v);
            }
        if let Ok(v) = env::var("BRAIN_WEBAUTHN_RP_ORIGIN")
            && !v.is_empty() {
                self.webauthn_rp_origin = Some(v);
            }
        if let Ok(v) = env::var("BRAIN_SESSION_SECRET")
            && !v.is_empty() {
                self.session_secret = v;
            }
        if let Ok(v) = env::var("BRAIN_PUBLIC_ORIGIN")
            && !v.is_empty() {
                self.public_origin = v;
            }
        if let Ok(v) = env::var("BRAIN_GIT_DEBOUNCE_SECS")
            && let Ok(secs) = v.parse::<u64>() {
                self.git_debounce_secs = secs;
            }
        if let Ok(v) = env::var("BRAIN_JEV_DRY_RUN")
            && let Ok(b) = v.parse::<bool>() {
                self.jev_dry_run = b;
            }
    }

    pub fn effective_taxonomy_path(&self) -> PathBuf {
        self.taxonomy_path
            .clone()
            .unwrap_or_else(|| self.vault_dir.join("_system/taxonomy.yaml"))
    }

    pub fn find_agent_by_token(&self, token: &str) -> Option<&AgentConfig> {
        self.agents
            .iter()
            .find(|a| !a.token.is_empty() && constant_time_eq(a.token.as_bytes(), token.as_bytes()))
    }

    pub fn find_device_by_token(&self, token: &str) -> Option<&DeviceToken> {
        self.devices
            .iter()
            .find(|d| !d.token.is_empty() && constant_time_eq(d.token.as_bytes(), token.as_bytes()))
    }

    pub fn find_agent_by_id(&self, id: &str) -> Option<&AgentConfig> {
        self.agents.iter().find(|a| a.id == id)
    }

    pub fn verify_owner_dev_token(&self, token: &str) -> bool {
        match &self.owner_dev_token {
            Some(expected) if !expected.is_empty() => {
                constant_time_eq(expected.as_bytes(), token.as_bytes())
            }
            _ => false,
        }
    }

    pub fn has_password_auth(&self) -> bool {
        self.owner_password_hash
            .as_deref()
            .map(|s| !s.trim().is_empty())
            .unwrap_or(false)
    }

    pub fn effective_webauthn_rp_origin(&self) -> String {
        self.webauthn_rp_origin
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(self.public_origin.trim())
            .trim_end_matches('/')
            .to_string()
    }

    pub fn effective_webauthn_rp_id(&self) -> String {
        if let Some(id) = self
            .webauthn_rp_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return id.to_string();
        }
        let origin = self.effective_webauthn_rp_origin();
        let stripped = origin
            .strip_prefix("https://")
            .or_else(|| origin.strip_prefix("http://"))
            .unwrap_or(&origin);
        let host_port = stripped.split('/').next().unwrap_or("localhost");
        let host = host_port
            .split(':')
            .next()
            .filter(|h| !h.is_empty())
            .unwrap_or("localhost");
        host.to_string()
    }
}

impl AgentConfig {
    pub fn can_read(&self, rel_path: &str) -> bool {
        if ZoneGatekeeper::is_vault_only_path(rel_path) {
            return false;
        }
        if self.read_prefixes.is_empty() || self.read_prefixes.iter().any(|p| p == "*" || p == "/")
        {
            return true;
        }
        let norm = normalize_prefix(rel_path);
        self.read_prefixes
            .iter()
            .any(|p| path_matches_prefix(&norm, p))
    }

    pub fn can_write(&self, rel_path: &str) -> bool {
        if ZoneGatekeeper::is_vault_only_path(rel_path) {
            return false;
        }
        let norm = normalize_prefix(rel_path);
        self.write_prefixes
            .iter()
            .any(|p| p == "*" || path_matches_prefix(&norm, p))
    }
}

fn normalize_prefix(path: &str) -> String {
    path.replace('\\', "/")
        .trim_start_matches('/')
        .to_string()
}

fn path_matches_prefix(norm_path: &str, prefix: &str) -> bool {
    let p = normalize_prefix(prefix);
    if p.is_empty() {
        return false;
    }
    if p.ends_with('/') {
        norm_path.starts_with(&p)
    } else {
        norm_path == p || norm_path.starts_with(&format!("{p}/"))
    }
}

pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}
