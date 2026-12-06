use std::fmt;
use std::str::FromStr;
use std::sync::OnceLock;

use regex::Regex;
use serde::{Deserialize, Serialize};

use crate::domain::frontmatter::NoteFrontmatter;
use crate::error::BrainError;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SecurityZone {
    VaultOnly,
    Private,
    Public,
}

impl SecurityZone {
    pub fn as_str(&self) -> &'static str {
        match self {
            SecurityZone::VaultOnly => "vault-only",
            SecurityZone::Private => "private",
            SecurityZone::Public => "public",
        }
    }

    pub fn is_indexable(&self) -> bool {
        !matches!(self, SecurityZone::VaultOnly)
    }
}

impl fmt::Display for SecurityZone {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for SecurityZone {
    type Err = BrainError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_ascii_lowercase().as_str() {
            "vault-only" | "vault_only" => Ok(SecurityZone::VaultOnly),
            "private" => Ok(SecurityZone::Private),
            "public" => Ok(SecurityZone::Public),
            other => Err(BrainError::InvalidInput(format!(
                "unknown security zone: {other}"
            ))),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ZoneEvaluation {
    pub zone: SecurityZone,
    pub secret_detected: bool,
    pub secret_reasons: Vec<String>,
    pub demoted_from_public: bool,
    pub alert_message: Option<String>,
}

pub struct ZoneGatekeeper;

fn secret_patterns() -> &'static Vec<(&'static str, Regex)> {
    static PATTERNS: OnceLock<Vec<(&'static str, Regex)>> = OnceLock::new();
    PATTERNS.get_or_init(|| {
        vec![
            (
                "API secret key (sk-...)",
                Regex::new(r"\bsk-[A-Za-z0-9_\-]{12,}\b").expect("valid regex"),
            ),
            (
                "GitHub personal access token (ghp_...)",
                Regex::new(r"\bghp_[A-Za-z0-9]{20,}\b").expect("valid regex"),
            ),
            (
                "GitHub fine-grained token (github_pat_...)",
                Regex::new(r"\bgithub_pat_[A-Za-z0-9_]{20,}\b").expect("valid regex"),
            ),
            (
                "PEM private key block",
                Regex::new(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----").expect("valid regex"),
            ),
            (
                "AWS access key ID (AKIA...)",
                Regex::new(r"\bAKIA[0-9A-Z]{16}\b").expect("valid regex"),
            ),
            (
                "Slack token (xox...)",
                Regex::new(r"\bxox[baprs]-[A-Za-z0-9\-]{10,}\b").expect("valid regex"),
            ),
        ]
    })
}

impl ZoneGatekeeper {
    /// Returns true for paths that are STRICTLY `vault-only` (airgapped from SQLite, Jev, Web, Agents, Sync).
    pub fn is_vault_only_path(rel_path: &str) -> bool {
        let normalized = rel_path.replace('\\', "/");
        let trimmed = normalized.trim_start_matches('/');
        let lower = trimmed.to_ascii_lowercase();

        // Check path segments for restricted directories (`Keys/`, `Finance/`) or `.env` files
        for seg in lower.split('/') {
            if seg == "keys" || seg == "finance" {
                return true;
            }
            if seg == ".env" || seg.starts_with(".env.") || seg.ends_with(".env") {
                return true;
            }
            if seg.ends_with(".key")
                || seg.ends_with(".pem")
                || seg.ends_with(".p12")
                || seg.ends_with(".pfx")
                || seg == "id_rsa"
                || seg == "id_ed25519"
            {
                return true;
            }
        }

        false
    }

    /// Returns true for paths inside the Soft-Delete Trash quarantine (`_system/_trash/`).
    pub fn is_trash_path(rel_path: &str) -> bool {
        let normalized = rel_path.replace('\\', "/");
        let trimmed = normalized.trim_start_matches('/');
        trimmed == "_system/_trash" || trimmed.starts_with("_system/_trash/")
    }

    /// Returns true for internal tooling / VCS directories that are never indexed as notes.
    pub fn is_ignored_system_path(rel_path: &str) -> bool {
        let normalized = rel_path.replace('\\', "/");
        let trimmed = normalized.trim_start_matches('/');
        if Self::is_trash_path(trimmed) {
            return true;
        }
        for seg in trimmed.split('/') {
            if seg == ".git"
                || seg == ".obsidian"
                || seg == ".trash"
                || seg == ".stfolder"
                || seg == ".DS_Store"
                || seg == ".evomem.db"
            {
                return true;
            }
        }
        false
    }

    /// Returns true for protected system paths that cannot be moved, renamed, or trashed directly.
    /// Note: `_system/_conflicts/` artifacts ARE allowed to be trashed by the Hygiene Scanner,
    /// while `_system/_trash/` and all other `_system/` config/system files are blocked.
    pub fn is_protected_system_path(rel_path: &str, allow_conflicts: bool) -> bool {
        let normalized = rel_path.replace('\\', "/");
        let trimmed = normalized.trim_start_matches('/');
        if Self::is_ignored_system_path(trimmed) {
            return true;
        }
        if trimmed == "_system" || trimmed.starts_with("_system/") {
            if allow_conflicts && trimmed.starts_with("_system/_conflicts/") {
                return false;
            }
            return true;
        }
        false
    }

    /// Scan arbitrary Markdown content for leaked credentials/secrets.
    pub fn scan_secrets(content: &str) -> Vec<String> {
        let mut findings = Vec::new();
        for (label, re) in secret_patterns() {
            if re.is_match(content) {
                findings.push((*label).to_string());
            }
        }
        findings
    }

    /// Compute the effective `SecurityZone` with default-deny precedence:
    /// `vault-only` > `private` (default) > `public` (requires explicit `publish: true` and zero detected secrets).
    pub fn evaluate(
        rel_path: &str,
        frontmatter: &NoteFrontmatter,
        raw_content: &str,
    ) -> ZoneEvaluation {
        // Hard invariant 1: vault-only path or frontmatter ALWAYS wins, even if `publish: true`.
        let fm_vault_only = frontmatter
            .security
            .as_deref()
            .map(|s| s.trim().eq_ignore_ascii_case("vault-only"))
            .unwrap_or(false)
            || frontmatter
                .zone
                .as_deref()
                .map(|z| z.trim().eq_ignore_ascii_case("vault-only"))
                .unwrap_or(false);

        if Self::is_vault_only_path(rel_path) || fm_vault_only {
            return ZoneEvaluation {
                zone: SecurityZone::VaultOnly,
                secret_detected: false,
                secret_reasons: Vec::new(),
                demoted_from_public: false,
                alert_message: None,
            };
        }

        let secret_reasons = Self::scan_secrets(raw_content);
        let secret_detected = !secret_reasons.is_empty();

        // Explicit opt-in required for Public Garden.
        let explicitly_private = frontmatter
            .zone
            .as_deref()
            .map(|z| z.trim().eq_ignore_ascii_case("private"))
            .unwrap_or(false);
        let requested_public = frontmatter.publish == Some(true) && !explicitly_private;

        if requested_public && secret_detected {
            let alert = format!(
                "SECURITY ALERT: Auto-demoted `{rel_path}` from public to private due to detected secret(s): {}",
                secret_reasons.join(", ")
            );
            return ZoneEvaluation {
                zone: SecurityZone::Private,
                secret_detected: true,
                secret_reasons,
                demoted_from_public: true,
                alert_message: Some(alert),
            };
        }

        if requested_public {
            ZoneEvaluation {
                zone: SecurityZone::Public,
                secret_detected: false,
                secret_reasons,
                demoted_from_public: false,
                alert_message: None,
            }
        } else {
            ZoneEvaluation {
                zone: SecurityZone::Private,
                secret_detected,
                secret_reasons,
                demoted_from_public: false,
                alert_message: None,
            }
        }
    }
}
