use std::collections::BTreeMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;

use chrono::Utc;
use serde::{Deserialize, Serialize};

use crate::db::AccessScope;
use crate::domain::Actor;
use crate::domain::frontmatter::{parse_frontmatter, serialize_document};
use crate::domain::taxonomy::{FlatTaxonomyNode, TaxonomyManifest};
use crate::domain::zone::{SecurityZone, ZoneGatekeeper};
use crate::error::{BrainError, BrainResult};
use crate::parser::ofm::parse_ofm;
use crate::sync_store::{SyncStore, WriteRequest};

pub const NOTE_TYPES: &[&str] = &[
    "evergreen",
    "project",
    "reference",
    "log",
    "skill",
    "meeting",
    "stockpick",
    "study",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChoiceCandidate {
    pub label: String,
    pub probability: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChoiceResult {
    pub label: String,
    pub probability: f64,
    pub confidence: f64,
    pub top_k: Vec<ChoiceCandidate>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScoreResult {
    pub mean: f64,
    pub confidence: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JevJudgment {
    pub primary_choice: ChoiceResult,
    pub facet_nouls: BTreeMap<String, f64>,
    pub note_type_choice: ChoiceResult,
    pub maturity_score: ScoreResult,
    pub is_sensitive_candidate: f64,
    pub suggest_public: f64,
    pub is_mock: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "outcome", rename_all = "snake_case")]
pub enum JevDecision {
    AutoFiled {
        new_rel_path: String,
        tree_path: String,
        confidence: f64,
    },
    QueuedForTriage {
        triage_id: i64,
        reason: String,
    },
    Skipped {
        reason: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JevFeedbackEntry {
    pub timestamp: String,
    pub note_id: String,
    pub rel_path: String,
    pub title: String,
    pub jev_suggested: String,
    pub human_chosen: String,
    pub action: String,
    pub confidence: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JevHygieneScore {
    pub is_low_value_trash: f64,
    pub keep_value: f64,
    pub is_mock: bool,
}

#[derive(Clone)]
pub struct JevClient {
    api_key: Option<String>,
    api_url: String,
    dry_run: bool,
    http: reqwest::Client,
}

impl JevClient {
    pub fn new(api_key: Option<String>, api_url: String, dry_run: bool) -> Self {
        let cleaned_key = api_key.filter(|k| !k.trim().is_empty());
        let http = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(15))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            api_key: cleaned_key,
            api_url,
            dry_run,
            http,
        }
    }

    pub fn is_mock_mode(&self) -> bool {
        self.api_key.is_none()
    }

    pub fn is_dry_run(&self) -> bool {
        self.dry_run
    }

    /// Run a single batched Jev System-1 evaluation (`Choice`, `Score`, `Noul`).
    /// Falls back cleanly to a deterministic heuristic evaluator when `JEV_API_KEY` is unset.
    pub async fn evaluate(
        &self,
        title: &str,
        body: &str,
        headings: &[String],
        taxonomy: &TaxonomyManifest,
    ) -> BrainResult<JevJudgment> {
        let flat_nodes = taxonomy.all_nodes_flat();
        let leaf_nodes: Vec<FlatTaxonomyNode> = flat_nodes
            .iter()
            .filter(|n| n.depth > 0)
            .cloned()
            .collect();
        let candidates = if leaf_nodes.is_empty() {
            flat_nodes
        } else {
            leaf_nodes
        };

        let excerpt = build_jev_excerpt(title, headings, body, 3000);

        if let Some(ref key) = self.api_key {
            match self.call_live_jev_api(key, &excerpt, &candidates).await {
                Ok(judgment) => return Ok(judgment),
                Err(err) => {
                    tracing::warn!(error = %err, "Jev API call failed; falling back to local heuristic evaluator");
                }
            }
        }

        Ok(evaluate_mock(&excerpt, title, body, &candidates))
    }

    async fn call_live_jev_api(
        &self,
        api_key: &str,
        excerpt: &str,
        candidates: &[FlatTaxonomyNode],
    ) -> BrainResult<JevJudgment> {
        let tree_options: Vec<serde_json::Value> = candidates
            .iter()
            .map(|c| {
                serde_json::json!({
                    "id": c.id,
                    "label": c.label,
                    "description": c.description.as_deref().unwrap_or("")
                })
            })
            .collect();

        let payload = serde_json::json!({
            "context": excerpt,
            "tasks": [
                {
                    "key": "primary_tree_node",
                    "primitive": "choice",
                    "options": tree_options
                },
                {
                    "key": "note_type",
                    "primitive": "choice",
                    "options": NOTE_TYPES
                },
                {
                    "key": "maturity",
                    "primitive": "score",
                    "min": 1,
                    "max": 5,
                    "question": "Rate note maturity from 1 (raw scratch) to 5 (canonical evergreen reference)."
                },
                {
                    "key": "is_sensitive_candidate",
                    "primitive": "noul",
                    "question": "Does this note contain secrets, API keys, passwords, bank/account numbers, or highly sensitive financial/private data?"
                },
                {
                    "key": "suggest_public",
                    "primitive": "noul",
                    "question": "Is this a clean, self-contained technical or educational note suitable for a public digital garden?"
                }
            ]
        });

        let resp = self
            .http
            .post(&self.api_url)
            .bearer_auth(api_key)
            .json(&payload)
            .send()
            .await?
            .error_for_status()?;

        let json: serde_json::Value = resp.json().await?;
        parse_live_jev_response(&json, candidates)
    }

    /// Classify a note by `note_id` and route it via the Auto-File Gate or Triage Queue.
    /// Hard-enforces:
    /// - NEVER processes `vault-only` notes
    /// - NEVER sets `publish: true`
    /// - Auto-files iff `confidence >= 0.85 && sensitive < 0.20 && !jev_locked && !dry_run`
    pub async fn classify_and_route(
        &self,
        store: &SyncStore,
        taxonomy: &TaxonomyManifest,
        note_id: &str,
    ) -> BrainResult<(JevJudgment, JevDecision)> {
        let note = store
            .db()
            .get_note_by_id(note_id, &AccessScope::Owner)?
            .ok_or_else(|| BrainError::NotFound(format!("note {note_id}")))?;

        if note.security_zone == SecurityZone::VaultOnly
            || ZoneGatekeeper::is_vault_only_path(&note.rel_path)
        {
            return Err(BrainError::VaultOnlyBlocked(note.rel_path));
        }

        let raw = store.read_raw_file(&note.rel_path)?;
        let mut parsed_doc = parse_frontmatter(&raw);

        let ofm = parse_ofm(
            &parsed_doc.body,
            parsed_doc.frontmatter.title.as_deref(),
            &note.title,
            &parsed_doc.frontmatter.tags,
        );
        let heading_strings: Vec<String> = ofm.headings.iter().map(|h| h.text.clone()).collect();

        let judgment = self
            .evaluate(&ofm.title, &parsed_doc.body, &heading_strings, taxonomy)
            .await?;

        let locked = parsed_doc.frontmatter.jev_locked.unwrap_or(false);
        let can_auto_file = !self.dry_run
            && !locked
            && judgment.primary_choice.confidence >= taxonomy.confidence_auto_file
            && judgment.is_sensitive_candidate < taxonomy.sensitive_block_threshold
            && taxonomy.is_valid_tree_path(&judgment.primary_choice.label);

        if can_auto_file {
            // Update frontmatter cleanly (NEVER touch `publish`!)
            parsed_doc.frontmatter.tree_path = Some(judgment.primary_choice.label.clone());
            parsed_doc.frontmatter.tree_facets = judgment
                .facet_nouls
                .iter()
                .filter(|(_, p)| **p >= 0.5)
                .map(|(k, _)| k.clone())
                .collect();
            parsed_doc.frontmatter.note_type = Some(judgment.note_type_choice.label.clone());
            parsed_doc.frontmatter.maturity = Some(judgment.maturity_score.mean);
            parsed_doc.frontmatter.jev_confidence = Some(judgment.primary_choice.confidence);
            parsed_doc.frontmatter.jev_classified_at = Some(Utc::now().to_rfc3339());

            let updated_md = serialize_document(&parsed_doc.frontmatter, &parsed_doc.body)?;
            store.write_note_atomic(WriteRequest {
                rel_path: note.rel_path.clone(),
                content: updated_md,
                base_sha256: None,
                actor: Actor::Jev,
                ensure_id: true,
            })?;

            // Link-preserving move if note lives in `00-Inbox/` and taxonomy resolves a Disk Spine folder
            let mut final_rel_path = note.rel_path.clone();
            if note.rel_path.starts_with("00-Inbox/")
                && let Some(target_dir) = taxonomy.resolve_disk_dir(&judgment.primary_choice.label)
                {
                    let filename = note
                        .rel_path
                        .rsplit('/')
                        .next()
                        .unwrap_or("note.md");
                    let candidate_dest = format!("{}/{filename}", target_dir.trim_end_matches('/'));
                    if candidate_dest != note.rel_path {
                        store.rename_note(&note.rel_path, &candidate_dest, &Actor::Jev)?;
                        final_rel_path = candidate_dest;
                    }
                }

            let meta = serde_json::json!({
                "tree_path": judgment.primary_choice.label,
                "confidence": judgment.primary_choice.confidence,
                "moved_to": final_rel_path,
                "is_mock": judgment.is_mock
            });
            let _ = store.db().record_audit_log(
                "jev",
                "jev_classify",
                Some(&final_rel_path),
                Some(&meta.to_string()),
            );

            return Ok((
                judgment.clone(),
                JevDecision::AutoFiled {
                    new_rel_path: final_rel_path,
                    tree_path: judgment.primary_choice.label,
                    confidence: judgment.primary_choice.confidence,
                },
            ));
        }

        // Enqueue in Triage Queue
        let reason = if locked {
            "jev_locked is true".to_string()
        } else if self.dry_run {
            "dry_run mode enabled".to_string()
        } else if judgment.is_sensitive_candidate >= taxonomy.sensitive_block_threshold {
            format!(
                "sensitive probability {:.2} >= threshold {:.2}",
                judgment.is_sensitive_candidate, taxonomy.sensitive_block_threshold
            )
        } else {
            format!(
                "confidence {:.2} < auto-file threshold {:.2}",
                judgment.primary_choice.confidence, taxonomy.confidence_auto_file
            )
        };

        let top_json = serde_json::to_string(&judgment.primary_choice.top_k)?;
        let triage_id = store.db().upsert_triage_item(
            &note.id,
            &judgment.primary_choice.label,
            judgment.primary_choice.confidence,
            &top_json,
            judgment.is_sensitive_candidate,
            judgment.suggest_public,
            Some(judgment.maturity_score.mean),
        )?;

        Ok((
            judgment,
            JevDecision::QueuedForTriage { triage_id, reason },
        ))
    }

    /// Score a stale orphan candidate for the Vault Hygiene Scanner using
    /// `Noul("is_low_value_trash")` + `Score("keep_value")` (with deterministic local fallback).
    pub async fn score_hygiene_orphan(
        &self,
        title: &str,
        body: &str,
        word_count: usize,
        days_stale: i64,
    ) -> JevHygieneScore {
        if let Some(ref api_key) = self.api_key {
            let excerpt = build_jev_excerpt(title, &[], body, 1500);
            let payload = serde_json::json!({
                "context": excerpt,
                "tasks": [
                    {
                        "key": "is_low_value_trash",
                        "primitive": "noul",
                        "question": "Is this stale unlinked note disposable low-value scratch, stub, or clutter safe to move to Trash?"
                    },
                    {
                        "key": "keep_value",
                        "primitive": "score",
                        "min": 1,
                        "max": 5,
                        "question": "Rate this note's long-term knowledge retention value from 1 (disposable scratch) to 5 (valuable evergreen reference to keep)."
                    }
                ]
            });

            if let Ok(resp) = self
                .http
                .post(&self.api_url)
                .bearer_auth(api_key)
                .json(&payload)
                .send()
                .await
                && let Ok(ok_resp) = resp.error_for_status()
                && let Ok(json) = ok_resp.json::<serde_json::Value>().await
            {
                let results = json.get("results").unwrap_or(&json);
                let trash_prob = results
                    .get("is_low_value_trash")
                    .and_then(|v| v.get("probability").or(Some(v)))
                    .and_then(|v| v.as_f64());
                let keep_val = results
                    .get("keep_value")
                    .and_then(|v| v.get("mean").or_else(|| v.get("score")).or(Some(v)))
                    .and_then(|v| v.as_f64());
                if let (Some(tp), Some(kv)) = (trash_prob, keep_val) {
                    return JevHygieneScore {
                        is_low_value_trash: (tp.clamp(0.0, 1.0) * 100.0).round() / 100.0,
                        keep_value: (kv.clamp(1.0, 5.0) * 100.0).round() / 100.0,
                        is_mock: false,
                    };
                }
            }
        }

        heuristic_hygiene_score(title, body, word_count, days_stale)
    }
}

/// Deterministic offline heuristic scorer for stale orphan notes (`Noul` + `Score` approximation).
pub fn heuristic_hygiene_score(
    title: &str,
    body: &str,
    word_count: usize,
    days_stale: i64,
) -> JevHygieneScore {
    let lower_title = title.to_ascii_lowercase();
    let lower_body = body.to_ascii_lowercase();

    let mut trash_prob: f64 = 0.45;
    if word_count < 20 {
        trash_prob += 0.30;
    } else if word_count < 45 {
        trash_prob += 0.16;
    } else if word_count >= 65 {
        trash_prob -= 0.10;
    }

    if days_stale > 180 {
        trash_prob += 0.12;
    } else if days_stale > 120 {
        trash_prob += 0.06;
    }

    let disposable_hints = [
        "untitled", "scratch", "draft", "temp", "tmp", "test", "todo", "quick", "copy", "old",
    ];
    if disposable_hints.iter().any(|h| lower_title.contains(h)) {
        trash_prob += 0.18;
    }

    if body.contains("## ") || body.contains("```") || lower_body.contains("http") {
        trash_prob -= 0.18;
    }

    let clamped_trash = (trash_prob.clamp(0.05, 0.96) * 100.0).round() / 100.0;
    let keep_value = (((1.0 - clamped_trash) * 4.0 + 1.0).clamp(1.0, 5.0) * 100.0).round() / 100.0;

    JevHygieneScore {
        is_low_value_trash: clamped_trash,
        keep_value,
        is_mock: true,
    }
}

/// Apply an owner triage decision (`APPROVED`, `OVERRIDDEN`, `DISMISSED`), update frontmatter + Disk Spine,
/// set `jev_locked: true` when overridden/locked, and append to `_system/jev-feedback.jsonl`.
pub fn apply_triage_decision(
    store: &SyncStore,
    taxonomy: &TaxonomyManifest,
    triage_id: i64,
    action: &str,
    chosen_tree_path: Option<&str>,
    lock_note: bool,
) -> BrainResult<String> {
    let item = store
        .db()
        .get_triage_item(triage_id)?
        .ok_or_else(|| BrainError::NotFound(format!("triage item {triage_id}")))?;

    let status = match action.to_ascii_uppercase().as_str() {
        "APPROVE" | "APPROVED" => "APPROVED",
        "OVERRIDE" | "OVERRIDDEN" => "OVERRIDDEN",
        "DISMISS" | "DISMISSED" => "DISMISSED",
        other => {
            return Err(BrainError::InvalidInput(format!(
                "invalid triage action: {other}"
            )));
        }
    };

    let target_tree_path = chosen_tree_path
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&item.suggested_path)
        .to_string();

    let mut final_rel_path = item.rel_path.clone();

    if status != "DISMISSED" {
        let raw = store.read_raw_file(&item.rel_path)?;
        let mut parsed = parse_frontmatter(&raw);
        parsed.frontmatter.tree_path = Some(target_tree_path.clone());
        parsed.frontmatter.jev_classified_at = Some(Utc::now().to_rfc3339());
        if lock_note || status == "OVERRIDDEN" {
            parsed.frontmatter.jev_locked = Some(true);
        }
        let updated = serialize_document(&parsed.frontmatter, &parsed.body)?;
        store.write_note_atomic(WriteRequest {
            rel_path: item.rel_path.clone(),
            content: updated,
            base_sha256: None,
            actor: Actor::Web,
            ensure_id: true,
        })?;

        if item.rel_path.starts_with("00-Inbox/")
            && let Some(target_dir) = taxonomy.resolve_disk_dir(&target_tree_path) {
                let filename = item.rel_path.rsplit('/').next().unwrap_or("note.md");
                let dest = format!("{}/{filename}", target_dir.trim_end_matches('/'));
                if dest != item.rel_path {
                    store.rename_note(&item.rel_path, &dest, &Actor::Web)?;
                    final_rel_path = dest;
                }
            }
    }

    store.db().resolve_triage_item(triage_id, status)?;

    let fb = JevFeedbackEntry {
        timestamp: Utc::now().to_rfc3339(),
        note_id: item.note_id,
        rel_path: final_rel_path.clone(),
        title: item.note_title,
        jev_suggested: item.suggested_path,
        human_chosen: target_tree_path,
        action: status.to_string(),
        confidence: item.confidence,
    };
    log_jev_feedback(store.vault_dir(), &fb)?;

    Ok(final_rel_path)
}

/// Append a compact JSONL line to `_system/jev-feedback.jsonl` for taxonomy tuning.
pub fn log_jev_feedback(vault_dir: &Path, entry: &JevFeedbackEntry) -> BrainResult<()> {
    let feedback_path = vault_dir.join("_system/jev-feedback.jsonl");
    if let Some(parent) = feedback_path.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&feedback_path)?;
    let line = serde_json::to_string(entry)?;
    writeln!(file, "{line}")?;
    Ok(())
}

fn build_jev_excerpt(title: &str, headings: &[String], body: &str, max_chars: usize) -> String {
    let mut s = String::new();
    s.push_str("Title: ");
    s.push_str(title);
    s.push('\n');
    if !headings.is_empty() {
        s.push_str("Headings: ");
        s.push_str(&headings.join(" | "));
        s.push('\n');
    }
    s.push_str("Body:\n");
    let body_slice: String = body.chars().take(max_chars).collect();
    s.push_str(&body_slice);
    s
}

/// Deterministic offline/mock Jev evaluator used when no `JEV_API_KEY` is configured.
fn evaluate_mock(
    excerpt: &str,
    title: &str,
    body: &str,
    candidates: &[FlatTaxonomyNode],
) -> JevJudgment {
    let text_lower = excerpt.to_ascii_lowercase();
    let tokens: Vec<String> = text_lower
        .split(|c: char| !c.is_alphanumeric())
        .filter(|t| t.len() >= 2)
        .map(str::to_string)
        .collect();

    let mut raw_scores: Vec<(String, f64)> = Vec::new();
    for node in candidates {
        let mut corpus = format!(
            "{} {} {}",
            node.id.replace('/', " "),
            node.label,
            node.description.as_deref().unwrap_or("")
        )
        .to_ascii_lowercase();
        corpus = corpus.replace('-', " ");

        let node_words: Vec<&str> = corpus
            .split(|c: char| !c.is_alphanumeric())
            .filter(|w| w.len() >= 3)
            .collect();

        let mut score = 0.25f64; // base prior
        for nw in &node_words {
            let hits = tokens.iter().filter(|t| t.as_str() == *nw).count();
            if hits > 0 {
                score += 1.5 + (hits.min(4) as f64) * 0.45;
            }
        }
        raw_scores.push((node.id.clone(), score));
    }

    if raw_scores.is_empty() {
        raw_scores.push(("engineering/backend".to_string(), 1.0));
    }

    // Softmax with temperature to produce calibrated probabilities
    let max_score = raw_scores
        .iter()
        .map(|(_, s)| *s)
        .fold(f64::NEG_INFINITY, f64::max);
    let exp_scores: Vec<(String, f64)> = raw_scores
        .into_iter()
        .map(|(id, s)| (id, ((s - max_score) * 0.85).exp()))
        .collect();
    let sum_exp: f64 = exp_scores.iter().map(|(_, e)| *e).sum::<f64>().max(1e-9);

    let mut probs: Vec<ChoiceCandidate> = exp_scores
        .into_iter()
        .map(|(label, e)| ChoiceCandidate {
            label,
            probability: ((e / sum_exp) * 1000.0).round() / 1000.0,
        })
        .collect();
    probs.sort_by(|a, b| b.probability.total_cmp(&a.probability));

    let top = probs.first().cloned().unwrap_or(ChoiceCandidate {
        label: "engineering/backend".to_string(),
        probability: 0.5,
    });
    let top_k: Vec<ChoiceCandidate> = probs.iter().take(3).cloned().collect();

    // Multi-axis facet nouls for strong runner-ups >= 0.15
    let mut facet_nouls = BTreeMap::new();
    for cand in probs.iter().skip(1).take(3) {
        if cand.probability >= 0.15 {
            facet_nouls.insert(cand.label.clone(), (cand.probability * 2.2).min(0.95));
        }
    }

    // Heuristic note_type selection
    let note_type = if text_lower.contains("stockpick") || text_lower.contains("watchlist") {
        "stockpick"
    } else if text_lower.contains("cpns") || text_lower.contains("twk") || text_lower.contains("tiu")
    {
        "study"
    } else if text_lower.contains("meeting") || text_lower.contains("agenda") {
        "meeting"
    } else if text_lower.contains("skill") || text_lower.contains("playbook") {
        "skill"
    } else if text_lower.contains("project") || text_lower.contains("milestone") {
        "project"
    } else if text_lower.contains("daily") || text_lower.contains("log") {
        "log"
    } else {
        "evergreen"
    };

    // Maturity score (1.0 - 5.0 based on length & structure)
    let word_count = body.split_whitespace().count();
    let has_headings = body.contains("## ");
    let maturity = match (word_count, has_headings) {
        (0..=30, _) => 1.5,
        (31..=120, false) => 2.5,
        (31..=120, true) => 3.2,
        (121..=350, _) => 4.0,
        _ => 4.6,
    };

    // Sensitivity Noul: hard boost if regex secret scanner or sensitive financial keywords hit
    let secrets = ZoneGatekeeper::scan_secrets(body);
    let sensitive_keywords = [
        "password",
        "secret_key",
        "api_key",
        "bank account",
        "pin code",
        "seed phrase",
        "private key",
        "credit card",
    ];
    let kw_hits = sensitive_keywords
        .iter()
        .filter(|kw| text_lower.contains(*kw))
        .count();
    let is_sensitive_candidate: f64 = if !secrets.is_empty() {
        0.96
    } else if kw_hits >= 2 {
        0.78
    } else if kw_hits == 1 {
        0.42
    } else {
        0.04
    };

    let suggest_public: f64 = if is_sensitive_candidate >= 0.20 {
        0.02
    } else if maturity >= 3.5 && !title.to_ascii_lowercase().contains("personal") {
        0.72
    } else {
        0.25
    };

    JevJudgment {
        primary_choice: ChoiceResult {
            label: top.label.clone(),
            probability: top.probability,
            confidence: top.probability,
            top_k,
        },
        facet_nouls,
        note_type_choice: ChoiceResult {
            label: note_type.to_string(),
            probability: 0.88,
            confidence: 0.88,
            top_k: vec![ChoiceCandidate {
                label: note_type.to_string(),
                probability: 0.88,
            }],
        },
        maturity_score: ScoreResult {
            mean: maturity,
            confidence: 0.82,
        },
        is_sensitive_candidate,
        suggest_public,
        is_mock: true,
    }
}

fn parse_live_jev_response(
    json: &serde_json::Value,
    candidates: &[FlatTaxonomyNode],
) -> BrainResult<JevJudgment> {
    let results = json.get("results").unwrap_or(json);

    let primary_node = results
        .get("primary_tree_node")
        .ok_or_else(|| BrainError::InvalidInput("missing primary_tree_node in Jev response".into()))?;

    let primary_label = primary_node
        .get("label")
        .or_else(|| primary_node.get("value"))
        .and_then(|v| v.as_str())
        .or_else(|| candidates.first().map(|c| c.id.as_str()))
        .unwrap_or("engineering/backend")
        .to_string();
    let primary_prob = primary_node
        .get("probability")
        .or_else(|| primary_node.get("confidence"))
        .and_then(|v| v.as_f64())
        .unwrap_or(0.5);

    let mut top_k = Vec::new();
    if let Some(arr) = primary_node.get("top_k").and_then(|v| v.as_array()) {
        for item in arr.iter().take(3) {
            if let (Some(lbl), Some(p)) = (
                item.get("label").and_then(|v| v.as_str()),
                item.get("probability").and_then(|v| v.as_f64()),
            ) {
                top_k.push(ChoiceCandidate {
                    label: lbl.to_string(),
                    probability: p,
                });
            }
        }
    }
    if top_k.is_empty() {
        top_k.push(ChoiceCandidate {
            label: primary_label.clone(),
            probability: primary_prob,
        });
    }

    let note_type_label = results
        .get("note_type")
        .and_then(|v| v.get("label").or_else(|| v.get("value")))
        .and_then(|v| v.as_str())
        .unwrap_or("evergreen")
        .to_string();
    let note_type_prob = results
        .get("note_type")
        .and_then(|v| v.get("probability").or_else(|| v.get("confidence")))
        .and_then(|v| v.as_f64())
        .unwrap_or(0.8);

    let maturity_mean = results
        .get("maturity")
        .and_then(|v| v.get("mean").or_else(|| v.get("score")))
        .and_then(|v| v.as_f64())
        .unwrap_or(3.0);
    let maturity_conf = results
        .get("maturity")
        .and_then(|v| v.get("confidence"))
        .and_then(|v| v.as_f64())
        .unwrap_or(0.8);

    let is_sensitive = results
        .get("is_sensitive_candidate")
        .and_then(|v| v.get("probability").or(Some(v)))
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    let suggest_public = results
        .get("suggest_public")
        .and_then(|v| v.get("probability").or(Some(v)))
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);

    let mut facet_nouls = BTreeMap::new();
    for cand in top_k.iter().skip(1) {
        if cand.probability >= 0.15 {
            facet_nouls.insert(cand.label.clone(), cand.probability);
        }
    }

    Ok(JevJudgment {
        primary_choice: ChoiceResult {
            label: primary_label,
            probability: primary_prob,
            confidence: primary_prob,
            top_k,
        },
        facet_nouls,
        note_type_choice: ChoiceResult {
            label: note_type_label.clone(),
            probability: note_type_prob,
            confidence: note_type_prob,
            top_k: vec![ChoiceCandidate {
                label: note_type_label,
                probability: note_type_prob,
            }],
        },
        maturity_score: ScoreResult {
            mean: maturity_mean,
            confidence: maturity_conf,
        },
        is_sensitive_candidate: is_sensitive,
        suggest_public,
        is_mock: false,
    })
}
