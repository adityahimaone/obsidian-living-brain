use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::Path;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use walkdir::WalkDir;

use crate::db::{BrainDb, NoteHygieneRow};
use crate::domain::frontmatter::parse_frontmatter;
use crate::domain::zone::{SecurityZone, ZoneGatekeeper};
use crate::error::{BrainError, BrainResult};
use crate::jev::{JevClient, heuristic_hygiene_score};
use crate::parser::ofm::parse_ofm;
use crate::sync_store::{SyncStore, sha256_hex};

const STALE_DAYS_THRESHOLD: i64 = 90;
const STALE_MAX_WORDS: usize = 80;
const EMPTY_STUB_MAX_WORDS: usize = 15;
const SAFETY_SUBSTANTIVE_WORDS: usize = 150;
const MAX_JEV_LIVE_BATCH: usize = 40;
const PREVIEW_MAX_CHARS: usize = 32_768;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HygieneCandidate {
    pub path: String,
    pub title: String,
    pub category: String,
    pub reason: String,
    pub size_bytes: usize,
    pub word_count: usize,
    pub backlink_count: usize,
    pub outlink_count: usize,
    pub updated_at: String,
    pub default_checked: bool,
    pub has_backlinks_warning: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duplicate_kind: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recommended_keep: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub days_stale: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub jev_trash_prob: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub jev_keep_value: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub jev_is_mock: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DuplicateGroup {
    pub group_id: String,
    pub duplicate_kind: String,
    pub label: String,
    pub keep_path: String,
    pub items: Vec<HygieneCandidate>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HygieneSummary {
    pub total_candidates: usize,
    pub default_checked_count: usize,
    pub reclaimable_bytes: usize,
    pub sync_conflicts_count: usize,
    pub empty_untitled_count: usize,
    pub duplicates_groups_count: usize,
    pub duplicates_redundant_count: usize,
    pub stale_orphans_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HygieneScanReport {
    pub scanned_at: String,
    pub scanned_files: usize,
    pub include_jev: bool,
    pub summary: HygieneSummary,
    pub sync_conflicts: Vec<HygieneCandidate>,
    pub empty_untitled: Vec<HygieneCandidate>,
    pub duplicates: Vec<DuplicateGroup>,
    pub stale_orphans: Vec<HygieneCandidate>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HygienePreviewResponse {
    pub path: String,
    pub title: String,
    pub size_bytes: usize,
    pub word_count: usize,
    pub backlink_count: usize,
    pub updated_at: String,
    pub content: String,
    pub truncated: bool,
}

#[derive(Debug, Clone)]
struct ScannedFile {
    rel_path: String,
    file_name: String,
    title: String,
    is_markdown: bool,
    size_bytes: usize,
    word_count: usize,
    backlink_count: usize,
    outlink_count: usize,
    content_sha256: String,
    updated_at: String,
    days_stale: i64,
}

/// Returns true if the relative path MUST be strictly excluded from Vault Hygiene scanning.
fn is_hygiene_excluded_path(rel_path: &str) -> bool {
    let norm = rel_path.replace('\\', "/");
    let trimmed = norm.trim_start_matches('/');
    if trimmed.is_empty() {
        return true;
    }
    if ZoneGatekeeper::is_vault_only_path(trimmed)
        || ZoneGatekeeper::is_ignored_system_path(trimmed)
    {
        return true;
    }
    // Strictly skip `_system/` (templates, taxonomy, trash, assets, logs)
    if trimmed == "_system" || trimmed.starts_with("_system/") {
        return true;
    }
    for seg in trimmed.split('/') {
        if seg.eq_ignore_ascii_case("keys")
            || seg.eq_ignore_ascii_case("finance")
            || seg == ".git"
            || seg == ".obsidian"
            || seg == ".stfolder"
            || seg == ".trash"
            || seg == ".evomem.db"
            || seg == ".DS_Store"
        {
            return true;
        }
    }
    false
}

fn is_sync_conflict_path(rel_path: &str, file_name: &str) -> bool {
    let lower_name = file_name.to_ascii_lowercase();
    let lower_path = rel_path.to_ascii_lowercase();
    lower_name.contains(".sync-conflict-")
        || lower_name.ends_with(".conflict.md")
        || lower_path.starts_with("_conflicts/")
        || lower_path.contains("/_conflicts/")
}

fn is_untitled_artifact(file_name: &str) -> bool {
    let lower = file_name.to_ascii_lowercase();
    let has_target_ext =
        lower.ends_with(".md") || lower.ends_with(".canvas") || lower.ends_with(".base");
    if !has_target_ext {
        return false;
    }
    let stem = lower
        .rsplit_once('.')
        .map(|(s, _)| s)
        .unwrap_or(&lower)
        .trim();
    stem == "untitled"
        || stem
            .strip_prefix("untitled")
            .is_some_and(|rest| {
                rest.starts_with(' ')
                    || rest.starts_with('-')
                    || rest.starts_with('_')
                    || rest.chars().all(|c| c.is_ascii_digit())
            })
}

fn normalize_title_key(title: &str) -> String {
    let mut tokens = Vec::new();
    let mut cur = String::new();
    for ch in title.chars() {
        if ch.is_alphanumeric() {
            for lc in ch.to_lowercase() {
                cur.push(lc);
            }
        } else if !cur.is_empty() {
            tokens.push(std::mem::take(&mut cur));
        }
    }
    if !cur.is_empty() {
        tokens.push(cur);
    }
    tokens.join(" ")
}

/// Higher score = cleaner, more canonical Disk Spine path (preferred for `recommended_keep`).
fn path_cleanliness_score(rel_path: &str) -> i32 {
    let lower = rel_path.to_ascii_lowercase();
    let mut score = 0i32;

    if lower.starts_with("10-projects/")
        || lower.starts_with("20-areas/")
        || lower.starts_with("30-knowledge/")
        || lower.starts_with("40-agents/")
        || lower.starts_with("50-daily/")
        || lower.starts_with("60-canvases/")
    {
        score += 50;
    } else if lower.starts_with("90-archive/") || lower.contains("/archive/") {
        score -= 40;
    } else if lower.starts_with("00-inbox/") {
        score -= 10;
    } else if lower.starts_with("notes/") {
        score -= 5;
    }

    let noisy_markers = ["copy", "backup", "old", "draft", "tmp", "temp", "hermes"];
    for marker in noisy_markers {
        if lower.contains(marker) {
            score -= 15;
        }
    }

    // Prefer shallower clean paths slightly
    let depth = rel_path.matches('/').count() as i32;
    score -= depth * 2;
    score
}

/// Compare two files to pick the canonical `recommended_keep` copy (smaller Ordering = better keep).
fn compare_canonical_keep(a: &ScannedFile, b: &ScannedFile) -> std::cmp::Ordering {
    b.backlink_count
        .cmp(&a.backlink_count)
        .then_with(|| path_cleanliness_score(&b.rel_path).cmp(&path_cleanliness_score(&a.rel_path)))
        .then_with(|| b.updated_at.cmp(&a.updated_at))
        .then_with(|| a.rel_path.len().cmp(&b.rel_path.len()))
        .then_with(|| a.rel_path.cmp(&b.rel_path))
}

/// Hard safety invariant: NEVER pre-check notes with `backlink_count > 0` or `word_count >= 150`
/// (except exact SHA-256 byte-for-byte duplicate copies whose `recommended_keep` twin is preserved
/// AND whose `backlink_count == 0`).
fn enforce_safety_invariant(item: &mut HygieneCandidate) {
    item.has_backlinks_warning = item.backlink_count > 0;
    if item.backlink_count > 0 {
        item.default_checked = false;
        return;
    }
    if item.recommended_keep == Some(true) {
        item.default_checked = false;
        return;
    }
    let is_redundant_exact_dup = item.category == "duplicates"
        && item.duplicate_kind.as_deref() == Some("exact_hash")
        && item.recommended_keep == Some(false);
    if item.word_count >= SAFETY_SUBSTANTIVE_WORDS && !is_redundant_exact_dup {
        item.default_checked = false;
    }
}

/// Scan the entire Canonical Vault for low-signal clutter across 4 categories:
/// 1. `sync_conflicts`
/// 2. `empty_untitled`
/// 3. `duplicates` (exact SHA-256 + same normalized title)
/// 4. `stale_orphans` (with optional Jev `Noul("is_low_value_trash")` + `Score("keep_value")`)
pub async fn scan_vault_hygiene(
    vault_dir: &Path,
    db: &BrainDb,
    jev_client_opt: Option<&JevClient>,
    include_jev: bool,
) -> BrainResult<HygieneScanReport> {
    let now = Utc::now();
    let db_stats: HashMap<String, NoteHygieneRow> = db.load_hygiene_note_stats()?;

    let mut scanned_files: Vec<ScannedFile> = Vec::new();

    if vault_dir.exists() {
        let walker = WalkDir::new(vault_dir).into_iter().filter_entry(|entry| {
            if entry.depth() == 0 {
                return true;
            }
            let Ok(rel) = entry.path().strip_prefix(vault_dir) else {
                return false;
            };
            let rel_str = rel.to_string_lossy().replace('\\', "/");
            !is_hygiene_excluded_path(&rel_str)
        });

        for entry in walker.filter_map(Result::ok) {
            if !entry.file_type().is_file() {
                continue;
            }
            let Ok(rel) = entry.path().strip_prefix(vault_dir) else {
                continue;
            };
            let rel_path = rel.to_string_lossy().replace('\\', "/");
            if is_hygiene_excluded_path(&rel_path) {
                continue;
            }
            let Some(file_name) = entry.path().file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            if file_name.contains(".tmp.") {
                continue;
            }

            let Ok(meta) = entry.metadata() else {
                continue;
            };
            let size_bytes = meta.len() as usize;
            let fs_mtime: DateTime<Utc> = meta
                .modified()
                .map(DateTime::<Utc>::from)
                .unwrap_or(now);
            let updated_at = fs_mtime.to_rfc3339();
            let days_stale = (now - fs_mtime).num_days().max(0);

            let is_markdown = rel_path.to_ascii_lowercase().ends_with(".md");
            let db_row = db_stats.get(&rel_path);

            let (title, word_count, backlink_count, outlink_count, content_sha256) =
                if let Some(row) = db_row {
                    // Use fast DB metadata; recompute SHA only if disk size drifted
                    let sha = if row.size_bytes == size_bytes && !row.content_sha256.is_empty() {
                        row.content_sha256.clone()
                    } else {
                        match fs::read(entry.path()) {
                            Ok(bytes) => sha256_hex(&bytes),
                            Err(_) => row.content_sha256.clone(),
                        }
                    };
                    (
                        row.title.clone(),
                        row.word_count,
                        row.backlink_count,
                        row.outlink_count,
                        sha,
                    )
                } else {
                    let Ok(bytes) = fs::read(entry.path()) else {
                        continue;
                    };
                    let sha = sha256_hex(&bytes);
                    if is_markdown {
                        let raw_str = String::from_utf8_lossy(&bytes);
                        let parsed = parse_frontmatter(&raw_str);
                        let zone_eval = ZoneGatekeeper::evaluate(&rel_path, &parsed.frontmatter, &raw_str);
                        if zone_eval.zone == SecurityZone::VaultOnly {
                            // Strictly airgapped — never include in hygiene scan!
                            continue;
                        }
                        let fallback_title = file_name
                            .strip_suffix(".md")
                            .or_else(|| file_name.strip_suffix(".MD"))
                            .unwrap_or(file_name);
                        let ofm = parse_ofm(
                            &parsed.body,
                            parsed.frontmatter.title.as_deref(),
                            fallback_title,
                            &parsed.frontmatter.tags,
                        );
                        (ofm.title, ofm.word_count, 0, ofm.wikilinks.len() + ofm.embeds.len(), sha)
                    } else {
                        let stem = file_name
                            .rsplit_once('.')
                            .map(|(s, _)| s)
                            .filter(|s| !s.is_empty())
                            .unwrap_or(file_name);
                        (stem.to_string(), 0, 0, 0, sha)
                    }
                };

            scanned_files.push(ScannedFile {
                rel_path,
                file_name: file_name.to_string(),
                title,
                is_markdown,
                size_bytes,
                word_count,
                backlink_count,
                outlink_count,
                content_sha256,
                updated_at,
                days_stale,
            });
        }
    }

    let total_scanned = scanned_files.len();
    let mut sync_conflicts: Vec<HygieneCandidate> = Vec::new();
    let mut empty_untitled: Vec<HygieneCandidate> = Vec::new();
    let mut conflict_paths: HashSet<String> = HashSet::new();
    let mut empty_paths: HashSet<String> = HashSet::new();

    // Pass 1: sync_conflicts & empty_untitled
    for f in &scanned_files {
        if is_sync_conflict_path(&f.rel_path, &f.file_name) {
            conflict_paths.insert(f.rel_path.clone());
            let reason = if f.file_name.to_ascii_lowercase().contains(".sync-conflict-") {
                "Syncthing conflict artifact (*.sync-conflict-*)".to_string()
            } else if f.file_name.to_ascii_lowercase().ends_with(".conflict.md") {
                "Unresolved conflict fork (*.conflict.md)".to_string()
            } else {
                "Legacy conflict folder artifact (_conflicts/*)".to_string()
            };
            let mut cand = HygieneCandidate {
                path: f.rel_path.clone(),
                title: f.title.clone(),
                category: "sync_conflicts".to_string(),
                reason,
                size_bytes: f.size_bytes,
                word_count: f.word_count,
                backlink_count: f.backlink_count,
                outlink_count: f.outlink_count,
                updated_at: f.updated_at.clone(),
                default_checked: f.backlink_count == 0 && f.word_count < SAFETY_SUBSTANTIVE_WORDS,
                has_backlinks_warning: f.backlink_count > 0,
                group_id: None,
                duplicate_kind: None,
                recommended_keep: None,
                days_stale: None,
                jev_trash_prob: None,
                jev_keep_value: None,
                jev_is_mock: None,
            };
            enforce_safety_invariant(&mut cand);
            sync_conflicts.push(cand);
            continue;
        }

        let is_zero_bytes = f.size_bytes == 0;
        let is_untitled = is_untitled_artifact(&f.file_name);
        let is_micro_stub =
            f.is_markdown && f.word_count < EMPTY_STUB_MAX_WORDS && f.backlink_count == 0;

        if is_zero_bytes || is_untitled || is_micro_stub {
            empty_paths.insert(f.rel_path.clone());
            let reason = if is_zero_bytes {
                "Empty 0-byte file".to_string()
            } else if is_untitled {
                format!("Untitled scratch artifact ({}, {} words)", f.file_name, f.word_count)
            } else {
                format!(
                    "Micro-stub note ({} words, 0 backlinks)",
                    f.word_count
                )
            };
            let mut cand = HygieneCandidate {
                path: f.rel_path.clone(),
                title: f.title.clone(),
                category: "empty_untitled".to_string(),
                reason,
                size_bytes: f.size_bytes,
                word_count: f.word_count,
                backlink_count: f.backlink_count,
                outlink_count: f.outlink_count,
                updated_at: f.updated_at.clone(),
                default_checked: f.backlink_count == 0 && f.word_count < SAFETY_SUBSTANTIVE_WORDS,
                has_backlinks_warning: f.backlink_count > 0,
                group_id: None,
                duplicate_kind: None,
                recommended_keep: None,
                days_stale: None,
                jev_trash_prob: None,
                jev_keep_value: None,
                jev_is_mock: None,
            };
            enforce_safety_invariant(&mut cand);
            empty_untitled.push(cand);
        }
    }

    // Pass 2: duplicates (exact_hash + same_title)
    let mut duplicates: Vec<DuplicateGroup> = Vec::new();
    let mut exact_dup_pairs: HashSet<(String, String)> = HashSet::new();

    // 2a. Exact content_sha256 duplicates (skip 0-byte files and sync_conflicts)
    let mut by_hash: BTreeMap<String, Vec<&ScannedFile>> = BTreeMap::new();
    for f in &scanned_files {
        if f.size_bytes == 0 || conflict_paths.contains(&f.rel_path) {
            continue;
        }
        by_hash
            .entry(f.content_sha256.clone())
            .or_default()
            .push(f);
    }

    for (sha, mut members) in by_hash {
        if members.len() < 2 {
            continue;
        }
        members.sort_by(|a, b| compare_canonical_keep(a, b));
        let keep = members[0];
        let short_sha = &sha[..sha.len().min(8)];
        let group_id = format!("dup-exact-{short_sha}");

        for i in 0..members.len() {
            for j in (i + 1)..members.len() {
                let p1 = members[i].rel_path.clone();
                let p2 = members[j].rel_path.clone();
                exact_dup_pairs.insert(if p1 < p2 { (p1, p2) } else { (p2, p1) });
            }
        }

        let mut items = Vec::with_capacity(members.len());
        for (idx, m) in members.iter().enumerate() {
            let is_keep = idx == 0;
            let mut cand = HygieneCandidate {
                path: m.rel_path.clone(),
                title: m.title.clone(),
                category: "duplicates".to_string(),
                reason: if is_keep {
                    "Recommended canonical copy (highest backlinks / cleanest path)".to_string()
                } else {
                    format!("Exact SHA-256 duplicate of {}", keep.rel_path)
                },
                size_bytes: m.size_bytes,
                word_count: m.word_count,
                backlink_count: m.backlink_count,
                outlink_count: m.outlink_count,
                updated_at: m.updated_at.clone(),
                default_checked: !is_keep && m.backlink_count == 0,
                has_backlinks_warning: m.backlink_count > 0,
                group_id: Some(group_id.clone()),
                duplicate_kind: Some("exact_hash".to_string()),
                recommended_keep: Some(is_keep),
                days_stale: None,
                jev_trash_prob: None,
                jev_keep_value: None,
                jev_is_mock: None,
            };
            enforce_safety_invariant(&mut cand);
            items.push(cand);
        }

        duplicates.push(DuplicateGroup {
            group_id,
            duplicate_kind: "exact_hash".to_string(),
            label: format!("{} (exact match, {} copies)", keep.title, members.len()),
            keep_path: keep.rel_path.clone(),
            items,
        });
    }

    // 2b. Same-normalized-title duplicate groups across `.md` notes
    let mut by_title: BTreeMap<String, Vec<&ScannedFile>> = BTreeMap::new();
    for f in &scanned_files {
        if !f.is_markdown || f.size_bytes == 0 || conflict_paths.contains(&f.rel_path) {
            continue;
        }
        let norm = normalize_title_key(&f.title);
        if norm.len() < 2 || norm == "untitled" || norm.starts_with("untitled ") {
            continue;
        }
        by_title.entry(norm).or_default().push(f);
    }

    for (norm_title, mut members) in by_title {
        if members.len() < 2 {
            continue;
        }
        // Skip if every single pair in this group is already represented in `exact_hash`
        let all_already_exact = members.iter().enumerate().all(|(i, a)| {
            members.iter().skip(i + 1).all(|b| {
                let key = if a.rel_path < b.rel_path {
                    (a.rel_path.clone(), b.rel_path.clone())
                } else {
                    (b.rel_path.clone(), a.rel_path.clone())
                };
                exact_dup_pairs.contains(&key)
            })
        });
        if all_already_exact {
            continue;
        }

        members.sort_by(|a, b| compare_canonical_keep(a, b));
        let keep = members[0];
        let slug_hash = &sha256_hex(norm_title.as_bytes())[..8];
        let group_id = format!("dup-title-{slug_hash}");

        let mut items = Vec::with_capacity(members.len());
        for (idx, m) in members.iter().enumerate() {
            let is_keep = idx == 0;
            let mut cand = HygieneCandidate {
                path: m.rel_path.clone(),
                title: m.title.clone(),
                category: "duplicates".to_string(),
                reason: if is_keep {
                    "Recommended canonical copy (highest backlinks / cleanest path)".to_string()
                } else {
                    format!("Same normalized title as {} — compare side-by-side", keep.rel_path)
                },
                size_bytes: m.size_bytes,
                word_count: m.word_count,
                backlink_count: m.backlink_count,
                outlink_count: m.outlink_count,
                updated_at: m.updated_at.clone(),
                default_checked: false, // Same-title copies differ in bytes — always manual review!
                has_backlinks_warning: m.backlink_count > 0,
                group_id: Some(group_id.clone()),
                duplicate_kind: Some("same_title".to_string()),
                recommended_keep: Some(is_keep),
                days_stale: None,
                jev_trash_prob: None,
                jev_keep_value: None,
                jev_is_mock: None,
            };
            enforce_safety_invariant(&mut cand);
            items.push(cand);
        }

        duplicates.push(DuplicateGroup {
            group_id,
            duplicate_kind: "same_title".to_string(),
            label: format!("{} (same title, {} copies)", keep.title, members.len()),
            keep_path: keep.rel_path.clone(),
            items,
        });
    }

    // Pass 3: stale_orphans (>90d untouched, 0 backlinks, 0 outlinks, <80 words)
    let mut stale_raw: Vec<&ScannedFile> = scanned_files
        .iter()
        .filter(|f| {
            f.is_markdown
                && !conflict_paths.contains(&f.rel_path)
                && !empty_paths.contains(&f.rel_path)
                && f.days_stale > STALE_DAYS_THRESHOLD
                && f.backlink_count == 0
                && f.outlink_count == 0
                && f.word_count < STALE_MAX_WORDS
        })
        .collect();
    stale_raw.sort_by(|a, b| {
        b.days_stale
            .cmp(&a.days_stale)
            .then_with(|| a.word_count.cmp(&b.word_count))
            .then_with(|| a.rel_path.cmp(&b.rel_path))
    });

    let mut stale_orphans: Vec<HygieneCandidate> = Vec::with_capacity(stale_raw.len());
    for (idx, f) in stale_raw.into_iter().enumerate() {
        let body = fs::read_to_string(vault_dir.join(&f.rel_path))
            .ok()
            .map(|raw| parse_frontmatter(&raw).body)
            .unwrap_or_default();

        let score = if include_jev && idx < MAX_JEV_LIVE_BATCH {
            if let Some(client) = jev_client_opt {
                client
                    .score_hygiene_orphan(&f.title, &body, f.word_count, f.days_stale)
                    .await
            } else {
                heuristic_hygiene_score(&f.title, &body, f.word_count, f.days_stale)
            }
        } else {
            heuristic_hygiene_score(&f.title, &body, f.word_count, f.days_stale)
        };

        let mut cand = HygieneCandidate {
            path: f.rel_path.clone(),
            title: f.title.clone(),
            category: "stale_orphans".to_string(),
            reason: format!(
                "Untouched {}d, 0 backlinks, 0 outlinks, {} words",
                f.days_stale, f.word_count
            ),
            size_bytes: f.size_bytes,
            word_count: f.word_count,
            backlink_count: f.backlink_count,
            outlink_count: f.outlink_count,
            updated_at: f.updated_at.clone(),
            default_checked: false, // Stale orphans always require explicit human review
            has_backlinks_warning: false,
            group_id: None,
            duplicate_kind: None,
            recommended_keep: None,
            days_stale: Some(f.days_stale),
            jev_trash_prob: Some(score.is_low_value_trash),
            jev_keep_value: Some(score.keep_value),
            jev_is_mock: Some(score.is_mock),
        };
        enforce_safety_invariant(&mut cand);
        stale_orphans.push(cand);
    }

    sync_conflicts.sort_by(|a, b| a.path.cmp(&b.path));
    empty_untitled.sort_by(|a, b| a.size_bytes.cmp(&b.size_bytes).then_with(|| a.path.cmp(&b.path)));
    duplicates.sort_by(|a, b| {
        a.duplicate_kind
            .cmp(&b.duplicate_kind)
            .then_with(|| b.items.len().cmp(&a.items.len()))
            .then_with(|| a.label.cmp(&b.label))
    });

    // Compute aggregate summary metrics
    let duplicates_redundant: Vec<&HygieneCandidate> = duplicates
        .iter()
        .flat_map(|g| g.items.iter())
        .filter(|i| i.recommended_keep == Some(false))
        .collect();

    let all_candidates: Vec<&HygieneCandidate> = sync_conflicts
        .iter()
        .chain(empty_untitled.iter())
        .chain(duplicates_redundant.iter().copied())
        .chain(stale_orphans.iter())
        .collect();

    let mut seen_reclaim_paths: HashSet<&str> = HashSet::new();
    let mut reclaimable_bytes = 0usize;
    let mut default_checked_count = 0usize;
    for c in &all_candidates {
        if seen_reclaim_paths.insert(c.path.as_str()) {
            reclaimable_bytes += c.size_bytes;
            if c.default_checked {
                default_checked_count += 1;
            }
        }
    }

    let summary = HygieneSummary {
        total_candidates: seen_reclaim_paths.len(),
        default_checked_count,
        reclaimable_bytes,
        sync_conflicts_count: sync_conflicts.len(),
        empty_untitled_count: empty_untitled.len(),
        duplicates_groups_count: duplicates.len(),
        duplicates_redundant_count: duplicates_redundant.len(),
        stale_orphans_count: stale_orphans.len(),
    };

    Ok(HygieneScanReport {
        scanned_at: now.to_rfc3339(),
        scanned_files: total_scanned,
        include_jev,
        summary,
        sync_conflicts,
        empty_untitled,
        duplicates,
        stale_orphans,
    })
}

/// Safe live file preview for `GET /api/studio/hygiene/preview?path=<rel_path>`.
/// Strictly rejects `..`, absolute paths, `vault-only` paths/frontmatter, and `_system/` internals.
pub fn preview_vault_file(
    vault_dir: &Path,
    db: &BrainDb,
    rel_path: &str,
) -> BrainResult<HygienePreviewResponse> {
    let clean = SyncStore::sanitize_rel_path(rel_path)?;
    if ZoneGatekeeper::is_vault_only_path(&clean) {
        return Err(BrainError::VaultOnlyBlocked(clean));
    }
    if ZoneGatekeeper::is_protected_system_path(&clean, true) {
        return Err(BrainError::InvalidPath(format!(
            "cannot preview protected system path: {clean}"
        )));
    }

    let abs = vault_dir.join(&clean);
    if !abs.exists() || !abs.is_file() {
        return Err(BrainError::NotFound(clean));
    }

    let meta = fs::metadata(&abs)?;
    let size_bytes = meta.len() as usize;
    let updated_at = meta
        .modified()
        .map(|st| DateTime::<Utc>::from(st).to_rfc3339())
        .unwrap_or_default();

    let raw_bytes = fs::read(&abs)?;
    let full_text = String::from_utf8_lossy(&raw_bytes).into_owned();

    let file_name = clean.rsplit('/').next().unwrap_or(&clean);
    let mut title = file_name
        .rsplit_once('.')
        .map(|(s, _)| s)
        .filter(|s| !s.is_empty())
        .unwrap_or(file_name)
        .to_string();
    let mut word_count = 0usize;

    if clean.to_ascii_lowercase().ends_with(".md") {
        let parsed = parse_frontmatter(&full_text);
        let eval = ZoneGatekeeper::evaluate(&clean, &parsed.frontmatter, &full_text);
        if eval.zone == SecurityZone::VaultOnly {
            return Err(BrainError::VaultOnlyBlocked(clean));
        }
        let ofm = parse_ofm(
            &parsed.body,
            parsed.frontmatter.title.as_deref(),
            &title,
            &parsed.frontmatter.tags,
        );
        title = ofm.title;
        word_count = ofm.word_count;
    }

    let backlink_count = db.get_backlink_count_for_path(&clean)?;

    let char_count = full_text.chars().count();
    let (content, truncated) = if char_count > PREVIEW_MAX_CHARS {
        let cut: String = full_text.chars().take(PREVIEW_MAX_CHARS).collect();
        (cut, true)
    } else {
        (full_text, false)
    };

    Ok(HygienePreviewResponse {
        path: clean,
        title,
        size_bytes,
        word_count,
        backlink_count,
        updated_at,
        content,
        truncated,
    })
}
