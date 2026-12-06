use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::error::BrainResult;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaxonomyManifest {
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default = "default_confidence_auto_file")]
    pub confidence_auto_file: f64,
    #[serde(default = "default_sensitive_block_threshold")]
    pub sensitive_block_threshold: f64,
    #[serde(default)]
    pub roots: Vec<TaxonomyNode>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaxonomyNode {
    pub id: String,
    pub label: String,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub disk_dir: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub children: Vec<TaxonomyNode>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FlatTaxonomyNode {
    pub id: String,
    pub label: String,
    pub color: String,
    pub disk_dir: Option<String>,
    pub description: Option<String>,
    pub parent_id: Option<String>,
    pub depth: usize,
}

fn default_version() -> u32 {
    1
}

fn default_confidence_auto_file() -> f64 {
    0.85
}

fn default_sensitive_block_threshold() -> f64 {
    0.20
}

impl Default for TaxonomyManifest {
    fn default() -> Self {
        Self::default_manifest()
    }
}

impl TaxonomyManifest {
    /// Load `_system/taxonomy.yaml`, falling back to sensible built-in defaults if missing.
    pub fn load_or_default(path: &Path) -> Self {
        match Self::load(path) {
            Ok(m) if !m.roots.is_empty() => m,
            Ok(_) | Err(_) => Self::default_manifest(),
        }
    }

    pub fn load(path: &Path) -> BrainResult<Self> {
        let raw = fs::read_to_string(path)?;
        let manifest: Self = serde_yaml::from_str(&raw)?;
        Ok(manifest)
    }

    /// Default 6-root Living Brain taxonomy matching `docs/architecture.md` §3.3.
    pub fn default_manifest() -> Self {
        Self {
            version: 1,
            confidence_auto_file: 0.85,
            sensitive_block_threshold: 0.20,
            roots: vec![
                TaxonomyNode {
                    id: "engineering".into(),
                    label: "Engineering & Dev".into(),
                    color: Some("#3b82f6".into()),
                    disk_dir: Some("30-Knowledge/Dev".into()),
                    description: Some("Software engineering, infrastructure, backend, and frontend systems.".into()),
                    children: vec![
                        TaxonomyNode {
                            id: "engineering/infra".into(),
                            label: "Infrastructure & VPS".into(),
                            color: None,
                            disk_dir: None,
                            description: Some("Linux, Nginx/Caddy, Docker, Tailscale, DNS, networking, deployments.".into()),
                            children: vec![],
                        },
                        TaxonomyNode {
                            id: "engineering/backend".into(),
                            label: "Backend & Systems".into(),
                            color: None,
                            disk_dir: None,
                            description: Some("Rust, Go, APIs, SQLite, distributed sync, databases.".into()),
                            children: vec![],
                        },
                        TaxonomyNode {
                            id: "engineering/frontend".into(),
                            label: "Frontend & UI Craft".into(),
                            color: None,
                            disk_dir: None,
                            description: Some("React, TypeScript, CSS, WebGL graphs, UX.".into()),
                            children: vec![],
                        },
                        TaxonomyNode {
                            id: "engineering/architecture".into(),
                            label: "Architecture & ADRs".into(),
                            color: None,
                            disk_dir: Some("30-Knowledge/Concepts".into()),
                            description: Some("Architecture Decision Records, domain-driven design, system diagrams, RFCs.".into()),
                            children: vec![],
                        },
                        TaxonomyNode {
                            id: "engineering/security".into(),
                            label: "Security & Privacy".into(),
                            color: None,
                            disk_dir: None,
                            description: Some("Authentication, WebAuthn Passkeys, OAuth, zero-leak access controls, encryption.".into()),
                            children: vec![],
                        },
                    ],
                },
                TaxonomyNode {
                    id: "skills".into(),
                    label: "Skills & Playbooks".into(),
                    color: Some("#8b5cf6".into()),
                    disk_dir: Some("30-Knowledge/Skills".into()),
                    description: Some("Reusable agent skills, prompts, design craft, and engineering SOPs.".into()),
                    children: vec![
                        TaxonomyNode {
                            id: "skills/ai-agents".into(),
                            label: "Agent Skills & Prompts".into(),
                            color: None,
                            disk_dir: None,
                            description: Some("Reusable skills for Antigravity, Claude Code, Codex, and Hermes Agent.".into()),
                            children: vec![],
                        },
                        TaxonomyNode {
                            id: "skills/design".into(),
                            label: "Design & Motion Skills".into(),
                            color: None,
                            disk_dir: None,
                            description: Some("Typography, UI systems, GSAP, brand craft.".into()),
                            children: vec![],
                        },
                        TaxonomyNode {
                            id: "skills/engineering".into(),
                            label: "Engineering SOPs".into(),
                            color: None,
                            disk_dir: None,
                            description: Some("Debugging, DevOps, testing, reverse engineering playbooks.".into()),
                            children: vec![],
                        },
                        TaxonomyNode {
                            id: "skills/productivity".into(),
                            label: "Knowledge & Workflow Playbooks".into(),
                            color: None,
                            disk_dir: None,
                            description: Some("Obsidian vault workflows, note-taking methods, MOC templates, taxonomy curation.".into()),
                            children: vec![],
                        },
                    ],
                },
                TaxonomyNode {
                    id: "markets".into(),
                    label: "Trading & Markets".into(),
                    color: Some("#10b981".into()),
                    disk_dir: Some("20-Areas/Trading".into()),
                    description: Some("Equity research, daily stockpicks, trading strategies, and market analysis.".into()),
                    children: vec![
                        TaxonomyNode {
                            id: "markets/stockpick-daily".into(),
                            label: "Daily Stockpicks".into(),
                            color: None,
                            disk_dir: Some("40-Agents/Stockpick-Daily".into()),
                            description: Some("Automated daily equity screening, watchlists, and market briefs.".into()),
                            children: vec![],
                        },
                        TaxonomyNode {
                            id: "markets/research".into(),
                            label: "Stockpick & Company Research".into(),
                            color: None,
                            disk_dir: None,
                            description: Some("Deep-dive ticker theses, earnings summaries, sector rotations, valuation notes.".into()),
                            children: vec![],
                        },
                        TaxonomyNode {
                            id: "markets/strategies".into(),
                            label: "Trading Strategies & Risk".into(),
                            color: None,
                            disk_dir: None,
                            description: Some("Backtests, position sizing, macro thesis, post-mortems.".into()),
                            children: vec![],
                        },
                        TaxonomyNode {
                            id: "markets/macro".into(),
                            label: "Macro & Market Regimes".into(),
                            color: None,
                            disk_dir: None,
                            description: Some("Central bank policy, interest rates, inflation, commodities, FX trends.".into()),
                            children: vec![],
                        },
                    ],
                },
                TaxonomyNode {
                    id: "study".into(),
                    label: "Study & CPNS 2026".into(),
                    color: Some("#f59e0b".into()),
                    disk_dir: Some("10-Projects/CPNS-2026".into()),
                    description: Some("Structured study notes, exam prep, and CPNS 2026 materials.".into()),
                    children: vec![
                        TaxonomyNode {
                            id: "study/cpns-twk".into(),
                            label: "CPNS — TWK".into(),
                            color: None,
                            disk_dir: None,
                            description: Some("Wawasan Kebangsaan, Pancasila, UUD 1945, NKRI, sejarah.".into()),
                            children: vec![],
                        },
                        TaxonomyNode {
                            id: "study/cpns-tiu".into(),
                            label: "CPNS — TIU".into(),
                            color: None,
                            disk_dir: None,
                            description: Some("Verbal, numerik, figural, silogisme, logika analitis.".into()),
                            children: vec![],
                        },
                        TaxonomyNode {
                            id: "study/cpns-tkp".into(),
                            label: "CPNS — TKP".into(),
                            color: None,
                            disk_dir: None,
                            description: Some("Pelayanan publik, jejaring kerja, sosial budaya, TIK, profesionalisme.".into()),
                            children: vec![],
                        },
                        TaxonomyNode {
                            id: "study/cpns-practice".into(),
                            label: "CPNS — Mock Exams, Flashcards & Plan".into(),
                            color: None,
                            disk_dir: None,
                            description: Some("CPNS tryout reviews, score error analyses, flashcards, study timetables.".into()),
                            children: vec![],
                        },
                    ],
                },
                TaxonomyNode {
                    id: "agents".into(),
                    label: "Agent Memory & Ops".into(),
                    color: Some("#ec4899".into()),
                    disk_dir: Some("40-Agents/Memory".into()),
                    description: Some("Cross-agent shared memory, Hermes ops, episodic learnings.".into()),
                    children: vec![
                        TaxonomyNode {
                            id: "agents/hermes".into(),
                            label: "Hermes Agent".into(),
                            color: None,
                            disk_dir: Some("40-Agents/Hermes".into()),
                            description: Some("Hermes runtime notes, capabilities, lessons learned, session logs.".into()),
                            children: vec![],
                        },
                        TaxonomyNode {
                            id: "agents/episodic".into(),
                            label: "Episodic Memory".into(),
                            color: None,
                            disk_dir: None,
                            description: Some("Decisions, bug fixes, user preferences, and cross-session learnings.".into()),
                            children: vec![],
                        },
                        TaxonomyNode {
                            id: "agents/digests".into(),
                            label: "Daily Digests & Telemetry".into(),
                            color: None,
                            disk_dir: Some("50-Daily".into()),
                            description: Some("Automated daily summaries, cron job reports, vault health digests.".into()),
                            children: vec![],
                        },
                    ],
                },
                TaxonomyNode {
                    id: "work-life".into(),
                    label: "Work, Projects & Personal".into(),
                    color: Some("#64748b".into()),
                    disk_dir: Some("20-Areas/Work".into()),
                    description: Some("Professional work, active projects, meetings, tasks, and personal reflections.".into()),
                    children: vec![
                        TaxonomyNode {
                            id: "work-life/work".into(),
                            label: "Work & Career".into(),
                            color: None,
                            disk_dir: None,
                            description: Some("Career goals, work projects, team processes.".into()),
                            children: vec![],
                        },
                        TaxonomyNode {
                            id: "work-life/projects".into(),
                            label: "Active Projects".into(),
                            color: None,
                            disk_dir: Some("10-Projects".into()),
                            description: Some("Bounded personal or engineering initiatives with milestones and deadlines.".into()),
                            children: vec![],
                        },
                        TaxonomyNode {
                            id: "work-life/meetings".into(),
                            label: "Meetings".into(),
                            color: None,
                            disk_dir: Some("20-Areas/Meetings".into()),
                            description: Some("Meeting agendas, minutes, action items.".into()),
                            children: vec![],
                        },
                        TaxonomyNode {
                            id: "work-life/tasks".into(),
                            label: "Tasks & Planning".into(),
                            color: None,
                            disk_dir: Some("20-Areas/Tasks".into()),
                            description: Some("Actionable to-do lists, weekly priorities, checklists, and reminders.".into()),
                            children: vec![],
                        },
                        TaxonomyNode {
                            id: "work-life/personal".into(),
                            label: "Personal".into(),
                            color: None,
                            disk_dir: Some("20-Areas/Personal".into()),
                            description: Some("Personal life, habits, journals, reading notes.".into()),
                            children: vec![],
                        },
                    ],
                },
            ],
        }
    }

    pub fn all_nodes_flat(&self) -> Vec<FlatTaxonomyNode> {
        let mut out = Vec::new();
        for root in &self.roots {
            flatten_node(root, None, None, "#64748b", 0, &mut out);
        }
        out
    }

    pub fn find_node(&self, tree_path: &str) -> Option<FlatTaxonomyNode> {
        self.all_nodes_flat()
            .into_iter()
            .find(|n| n.id == tree_path)
    }

    pub fn resolve_disk_dir(&self, tree_path: &str) -> Option<String> {
        if let Some(node) = self.find_node(tree_path)
            && node.disk_dir.is_some() {
                return node.disk_dir;
            }
        // Fallback: try matching parent prefixes
        let mut current = tree_path;
        while let Some((parent, _)) = current.rsplit_once('/') {
            if let Some(node) = self.find_node(parent)
                && node.disk_dir.is_some() {
                    return node.disk_dir;
                }
            current = parent;
        }
        None
    }

    pub fn is_valid_tree_path(&self, tree_path: &str) -> bool {
        self.find_node(tree_path).is_some()
    }

    fn pick_valid(&self, candidates: &[&str]) -> Option<String> {
        for &cand in candidates {
            if self.is_valid_tree_path(cand) {
                return Some(cand.to_string());
            }
        }
        None
    }

    /// Resolve the effective `tree_path` for indexing into SQLite without mutating Markdown on disk.
    /// Respects valid explicit frontmatter `tree_path`; otherwise infers deterministically from `rel_path`.
    pub fn resolve_effective_tree_path(
        &self,
        frontmatter_tree_path: Option<&str>,
        rel_path: &str,
    ) -> Option<String> {
        if let Some(raw) = frontmatter_tree_path {
            let trimmed = raw.trim();
            if !trimmed.is_empty() && self.is_valid_tree_path(trimmed) {
                return Some(trimmed.to_string());
            }
        }
        self.infer_tree_path(rel_path)
    }

    /// Deterministically infer a canonical `taxonomy.yaml` `tree_path` from a vault `rel_path`
    /// (case-insensitive). Returns `None` if unmatched so `build_tree` surfaces it under `"Vault / Other"`.
    pub fn infer_tree_path(&self, rel_path: &str) -> Option<String> {
        let norm = rel_path
            .replace('\\', "/")
            .trim()
            .trim_start_matches('/')
            .to_ascii_lowercase();
        if norm.is_empty() {
            return None;
        }

        let tokens = split_tokens(&norm);
        let file_name = norm.rsplit('/').next().unwrap_or(&norm);
        let file_tokens = split_tokens(file_name);

        // 1. Study & CPNS 2026
        if starts_with_any(
            &norm,
            &[
                "cpns-2026/",
                "new-cpns-2026/",
                "notes/back-cpns/",
                "10-projects/cpns-2026/",
                "notes/cpns-2026/",
                "notes/cpns/",
                "cpns/",
            ],
        ) {
            if matches_any_keyword(
                &norm,
                &tokens,
                &["twk", "wawasan", "pancasila", "uud", "nkri", "bhinneka", "nasionalisme"],
            ) {
                return self.pick_valid(&["study/cpns-twk", "study"]);
            }
            if matches_any_keyword(
                &norm,
                &tokens,
                &["tiu", "intelegensia", "silogisme", "numerik", "figural", "verbal", "deret", "analitis"],
            ) {
                return self.pick_valid(&["study/cpns-tiu", "study"]);
            }
            if matches_any_keyword(
                &norm,
                &tokens,
                &["tkp", "karakteristik", "pelayanan", "jejaring", "profesionalisme", "radikalisme"],
            ) {
                return self.pick_valid(&["study/cpns-tkp", "study"]);
            }
            return self.pick_valid(&["study/cpns-practice", "study"]);
        }

        // 2. Skills & Playbooks
        if starts_with_any(
            &norm,
            &[
                "notes/skills/",
                "notes/skills hermes/",
                "30-knowledge/skills/",
                "skills/",
            ],
        ) {
            if matches_any_keyword(
                &norm,
                &tokens,
                &["design", "ui", "ux", "motion", "gsap", "brand", "typography", "css"],
            ) {
                return self.pick_valid(&["skills/design", "skills"]);
            }
            if matches_any_keyword(
                &norm,
                &tokens,
                &[
                    "devops", "docker", "nginx", "git", "rust", "go", "sql", "debug", "test",
                    "tests", "testing", "security",
                ],
            ) {
                return self.pick_valid(&["skills/engineering", "skills"]);
            }
            return self.pick_valid(&["skills/ai-agents", "skills"]);
        }

        // 3. Trading & Markets (check stockpick daily before general stockpick)
        if starts_with_any(
            &norm,
            &[
                "notes/stockpick daily/",
                "notes/stockpick-daily/",
                "40-agents/stockpick-daily/",
                "stockpick daily/",
                "stockpick-daily/",
            ],
        ) {
            return self.pick_valid(&["markets/stockpick-daily", "markets"]);
        }
        if starts_with_any(&norm, &["notes/stockpick/", "stockpick/"]) {
            return self.pick_valid(&["markets/research", "markets/stockpick-research", "markets"]);
        }
        if starts_with_any(&norm, &["notes/trading/", "20-areas/trading/", "trading/"]) {
            return self.pick_valid(&["markets/strategies", "markets"]);
        }

        // 4. Agent Memory & Ops
        if starts_with_any(
            &norm,
            &[
                "notes/hermes agent/",
                "notes/hermes/",
                "40-agents/hermes/",
                "hermes/",
            ],
        ) {
            return self.pick_valid(&["agents/hermes", "agents"]);
        }
        if starts_with_any(&norm, &["40-agents/memory/", "40-agents/"]) {
            return self.pick_valid(&["agents/episodic", "agents"]);
        }
        if starts_with_any(&norm, &["50-daily/", "notes/daily/", "daily/"]) {
            return self.pick_valid(&["agents/digests", "agents/episodic", "agents"]);
        }

        // 5. Engineering & Dev
        if starts_with_any(&norm, &["30-knowledge/concepts/"]) {
            return self.pick_valid(&["engineering/architecture", "engineering/backend", "engineering"]);
        }
        if starts_with_any(&norm, &["notes/dev/", "30-knowledge/dev/", "dev/"]) {
            if matches_any_keyword(
                &norm,
                &tokens,
                &["security", "webauthn", "passkey", "oauth", "encryption", "privacy"],
            ) {
                return self.pick_valid(&["engineering/security", "engineering/infra", "engineering"]);
            }
            if matches_any_keyword(&norm, &tokens, &["architecture", "adr", "rfc", "blueprint"]) {
                return self.pick_valid(&["engineering/architecture", "engineering/backend", "engineering"]);
            }
            if matches_any_keyword(
                &norm,
                &tokens,
                &["react", "vite", "css", "ui", "ux", "frontend", "typescript", "tailwind"],
            ) {
                return self.pick_valid(&["engineering/frontend", "engineering"]);
            }
            if matches_any_keyword(
                &norm,
                &tokens,
                &["rust", "go", "api", "sql", "sqlite", "postgres", "backend", "mcp"],
            ) {
                return self.pick_valid(&["engineering/backend", "engineering"]);
            }
            return self.pick_valid(&["engineering/infra", "engineering"]);
        }

        // 6. Work, Projects, Meetings, Tasks & Personal
        if starts_with_any(&norm, &["notes/work/", "20-areas/work/", "work/"]) {
            return self.pick_valid(&["work-life/work", "work-life"]);
        }
        if starts_with_any(&norm, &["notes/projects/", "10-projects/", "projects/"]) {
            return self.pick_valid(&["work-life/projects", "work-life/work", "work-life"]);
        }
        if starts_with_any(
            &norm,
            &[
                "notes/meeting/",
                "notes/meetings/",
                "20-areas/meetings/",
                "meetings/",
                "meeting/",
            ],
        ) {
            return self.pick_valid(&["work-life/meetings", "work-life"]);
        }
        if starts_with_any(&norm, &["notes/tasks/", "20-areas/tasks/", "tasks/"]) {
            return self.pick_valid(&["work-life/tasks", "work-life/work", "work-life"]);
        }
        if starts_with_any(&norm, &["notes/personal/", "20-areas/personal/", "personal/"]) {
            return self.pick_valid(&["work-life/personal", "work-life"]);
        }

        // 7. Templates & Excalidraw playbooks
        if starts_with_any(
            &norm,
            &[
                "templates/",
                "notes/templates/",
                "_system/templates/",
                "excalidraw/",
                "notes/excalidraw/",
                "_system/excalidraw/",
            ],
        ) {
            return self.pick_valid(&["skills/productivity", "skills/ai-agents", "skills"]);
        }

        // 8. Filename-level engineering inference (skip 00-inbox/ so raw inbox captures stay untriaged)
        if !starts_with_any(&norm, &["00-inbox/"]) {
            if matches_any_keyword(
                file_name,
                &file_tokens,
                &["nginx", "apache", "php", "docker", "vps", "tailscale"],
            ) {
                return self.pick_valid(&["engineering/infra", "engineering"]);
            }
            if matches_any_keyword(file_name, &file_tokens, &["react", "vite", "css", "ui"]) {
                return self.pick_valid(&["engineering/frontend", "engineering"]);
            }
            if matches_any_keyword(file_name, &file_tokens, &["rust", "go", "api", "sql"]) {
                return self.pick_valid(&["engineering/backend", "engineering"]);
            }
        }

        None
    }
}

fn starts_with_any(norm: &str, prefixes: &[&str]) -> bool {
    prefixes.iter().any(|p| norm.starts_with(p))
}

fn split_tokens(s: &str) -> Vec<&str> {
    s.split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|t| !t.is_empty())
        .collect()
}

fn matches_any_keyword(haystack: &str, tokens: &[&str], keywords: &[&str]) -> bool {
    keywords
        .iter()
        .any(|&kw| tokens.contains(&kw) || (kw.len() >= 5 && haystack.contains(kw)))
}

fn flatten_node(
    node: &TaxonomyNode,
    parent_id: Option<&str>,
    inherited_dir: Option<&str>,
    inherited_color: &str,
    depth: usize,
    out: &mut Vec<FlatTaxonomyNode>,
) {
    let effective_color = node
        .color
        .as_deref()
        .unwrap_or(inherited_color)
        .to_string();
    let effective_dir = node
        .disk_dir
        .as_deref()
        .or(inherited_dir)
        .map(str::to_string);

    out.push(FlatTaxonomyNode {
        id: node.id.clone(),
        label: node.label.clone(),
        color: effective_color.clone(),
        disk_dir: effective_dir.clone(),
        description: node.description.clone(),
        parent_id: parent_id.map(str::to_string),
        depth,
    });

    for child in &node.children {
        flatten_node(
            child,
            Some(&node.id),
            effective_dir.as_deref(),
            &effective_color,
            depth + 1,
            out,
        );
    }
}
