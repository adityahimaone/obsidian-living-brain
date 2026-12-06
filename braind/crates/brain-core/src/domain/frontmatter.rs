use std::collections::BTreeMap;

use chrono::Utc;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::error::BrainResult;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct NoteFrontmatter {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub zone: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub security: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub publish: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tree_path: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tree_facets: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub maturity: Option<f64>,
    #[serde(
        default,
        skip_serializing_if = "Vec::is_empty",
        deserialize_with = "deserialize_string_or_vec"
    )]
    pub tags: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_run: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub confidence: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub jev_confidence: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub jev_classified_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub jev_locked: Option<bool>,
    #[serde(flatten)]
    pub extra: BTreeMap<String, serde_yaml::Value>,
}

fn deserialize_string_or_vec<'de, D>(deserializer: D) -> Result<Vec<String>, D::Error>
where
    D: serde::Deserializer<'de>,
{
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum StringOrVec {
        One(String),
        Many(Vec<String>),
        Null,
    }

    match Option::<StringOrVec>::deserialize(deserializer)? {
        Some(StringOrVec::One(s)) => Ok(s
            .split(',')
            .map(|x| x.trim().trim_start_matches('#').to_string())
            .filter(|x| !x.is_empty())
            .collect()),
        Some(StringOrVec::Many(v)) => Ok(v
            .into_iter()
            .map(|x| x.trim().trim_start_matches('#').to_string())
            .filter(|x| !x.is_empty())
            .collect()),
        _ => Ok(Vec::new()),
    }
}

#[derive(Debug, Clone)]
pub struct ParsedDocument {
    pub frontmatter: NoteFrontmatter,
    pub body: String,
    pub has_frontmatter: bool,
}

/// Parse optional YAML frontmatter delimited by `---` lines while preserving the Markdown body verbatim.
pub fn parse_frontmatter(raw: &str) -> ParsedDocument {
    let normalized = raw.strip_prefix('\u{feff}').unwrap_or(raw);

    let after_open = if let Some(rest) = normalized.strip_prefix("---\r\n") {
        rest
    } else if let Some(rest) = normalized.strip_prefix("---\n") {
        rest
    } else {
        return ParsedDocument {
            frontmatter: NoteFrontmatter::default(),
            body: normalized.to_string(),
            has_frontmatter: false,
        };
    };

    // Locate closing `---` on its own line
    let mut offset = 0usize;
    for line in after_open.split_inclusive('\n') {
        let trimmed = line.trim_end_matches(&['\r', '\n'][..]);
        if trimmed == "---" || trimmed == "..." {
            let yaml_block = &after_open[..offset];
            let body = &after_open[offset + line.len()..];
            let frontmatter = serde_yaml::from_str::<NoteFrontmatter>(yaml_block)
                .unwrap_or_else(|_| NoteFrontmatter::default());
            return ParsedDocument {
                frontmatter,
                body: body.to_string(),
                has_frontmatter: true,
            };
        }
        offset += line.len();
    }

    // Handle closing `---` at EOF without trailing newline
    if let Some(idx) = after_open.rfind("\n---") {
        let tail = after_open[idx + 4..].trim();
        if tail.is_empty() {
            let yaml_block = &after_open[..idx];
            let frontmatter = serde_yaml::from_str::<NoteFrontmatter>(yaml_block)
                .unwrap_or_else(|_| NoteFrontmatter::default());
            return ParsedDocument {
                frontmatter,
                body: String::new(),
                has_frontmatter: true,
            };
        }
    }

    ParsedDocument {
        frontmatter: NoteFrontmatter::default(),
        body: normalized.to_string(),
        has_frontmatter: false,
    }
}

/// Serialize frontmatter + Markdown body back into a canonical Obsidian note string.
pub fn serialize_document(fm: &NoteFrontmatter, body: &str) -> BrainResult<String> {
    let yaml = serde_yaml::to_string(fm)?;
    let yaml_clean = yaml.trim_end();
    if body.is_empty() {
        Ok(format!("---\n{yaml_clean}\n---\n"))
    } else if body.starts_with('\n') {
        Ok(format!("---\n{yaml_clean}\n---{body}"))
    } else {
        Ok(format!("---\n{yaml_clean}\n---\n{body}"))
    }
}

/// Ensure an immutable UUIDv7 `id:` is assigned to frontmatter. Returns the note ID.
pub fn ensure_uuidv7(fm: &mut NoteFrontmatter) -> String {
    if let Some(existing) = fm.id.as_deref() {
        let trimmed = existing.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    let id = Uuid::now_v7().to_string();
    fm.id = Some(id.clone());
    id
}

/// Inject mandatory agent provenance fields per ADR-0005 and Domain Model Context 5.
pub fn inject_agent_provenance(
    fm: &mut NoteFrontmatter,
    agent_id: &str,
    source_run: Option<&str>,
    confidence: Option<f64>,
) {
    fm.author_type = Some("agent".to_string());
    fm.author_id = Some(agent_id.to_string());
    if let Some(run) = source_run {
        fm.source_run = Some(run.to_string());
    } else if fm.source_run.is_none() {
        fm.source_run = Some(format!("run-{}", Uuid::now_v7()));
    }
    fm.updated_at = Some(Utc::now().to_rfc3339());
    if let Some(c) = confidence {
        fm.confidence = Some(c);
    } else if fm.confidence.is_none() {
        fm.confidence = Some(1.0);
    }
}

/// Derive a clean URL-safe slug from a vault relative path.
pub fn derive_slug(rel_path: &str) -> String {
    let normalized = rel_path.replace('\\', "/");
    let stem = normalized
        .rsplit('/')
        .next()
        .unwrap_or(&normalized)
        .strip_suffix(".md")
        .or_else(|| normalized.rsplit('/').next().unwrap_or(&normalized).strip_suffix(".canvas"))
        .unwrap_or_else(|| normalized.rsplit('/').next().unwrap_or(&normalized));

    slugify(stem)
}

/// Derive a disambiguated slug using the full relative path when a basename slug collides.
pub fn derive_full_path_slug(rel_path: &str) -> String {
    let normalized = rel_path.replace('\\', "/");
    let without_ext = normalized
        .strip_suffix(".md")
        .or_else(|| normalized.strip_suffix(".canvas"))
        .unwrap_or(&normalized);
    slugify(without_ext)
}

pub fn slugify(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut last_dash = true;
    for ch in input.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            last_dash = false;
        } else if !last_dash {
            out.push('-');
            last_dash = true;
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() {
        "untitled".to_string()
    } else {
        trimmed
    }
}
