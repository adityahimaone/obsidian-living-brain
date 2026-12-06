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
                    ],
                },
                TaxonomyNode {
                    id: "markets".into(),
                    label: "Trading & Stockpick".into(),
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
                            id: "markets/strategies".into(),
                            label: "Trading Strategies & Risk".into(),
                            color: None,
                            disk_dir: None,
                            description: Some("Backtests, position sizing, macro thesis, post-mortems.".into()),
                            children: vec![],
                        },
                    ],
                },
                TaxonomyNode {
                    id: "study".into(),
                    label: "Study & Exams".into(),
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
                    ],
                },
                TaxonomyNode {
                    id: "work-life".into(),
                    label: "Work, Meetings & Personal".into(),
                    color: Some("#64748b".into()),
                    disk_dir: Some("20-Areas/Work".into()),
                    description: Some("Professional work, meetings, tasks, and personal reflections.".into()),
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
                            id: "work-life/meetings".into(),
                            label: "Meetings".into(),
                            color: None,
                            disk_dir: Some("20-Areas/Meetings".into()),
                            description: Some("Meeting agendas, minutes, action items.".into()),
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
