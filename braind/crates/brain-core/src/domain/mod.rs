pub mod frontmatter;
pub mod taxonomy;
pub mod zone;

use serde::{Deserialize, Serialize};

/// Actor identity participating in sync, edits, and Git history.
/// Priority for conflict tie-breaking: Human (4) > Web (3) > Jev (2) > Agent (1).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", content = "id", rename_all = "snake_case")]
pub enum Actor {
    Human(String),
    Web,
    Jev,
    Agent(String),
}

impl Actor {
    pub fn priority(&self) -> u8 {
        match self {
            Actor::Human(_) => 4,
            Actor::Web => 3,
            Actor::Jev => 2,
            Actor::Agent(_) => 1,
        }
    }

    pub fn as_tag(&self) -> String {
        match self {
            Actor::Human(dev) if !dev.is_empty() => format!("human:{dev}"),
            Actor::Human(_) => "human".to_string(),
            Actor::Web => "web".to_string(),
            Actor::Jev => "jev".to_string(),
            Actor::Agent(id) => format!("agent:{id}"),
        }
    }

    pub fn as_commit_prefix(&self) -> String {
        match self {
            Actor::Human(dev) if !dev.is_empty() => format!("human({dev})"),
            Actor::Human(_) => "human".to_string(),
            Actor::Web => "human(web)".to_string(),
            Actor::Jev => "jev".to_string(),
            Actor::Agent(id) => format!("agent({id})"),
        }
    }

    pub fn filename_token(&self) -> String {
        let raw = self.as_tag();
        raw.chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                    c
                } else {
                    '-'
                }
            })
            .collect()
    }

    pub fn parse_tag(tag: &str) -> Self {
        let t = tag.trim();
        if t == "web" {
            Actor::Web
        } else if t == "jev" {
            Actor::Jev
        } else if let Some(rest) = t.strip_prefix("agent:") {
            Actor::Agent(rest.to_string())
        } else if let Some(rest) = t.strip_prefix("human:") {
            Actor::Human(rest.to_string())
        } else if t == "human" {
            Actor::Human("owner".to_string())
        } else {
            Actor::Human(t.to_string())
        }
    }
}

/// Typed in-process domain events broadcast between `braind` subsystems and SSE/WSS clients.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum DomainEvent {
    VaultDocumentChanged {
        rel_path: String,
        note_id: Option<String>,
        sync_seq: i64,
        actor: String,
        security_zone: String,
    },
    ConflictForkCreated {
        original_path: String,
        fork_path: String,
        losing_actor: String,
    },
    JevClassificationCompleted {
        note_id: String,
        suggested_path: String,
        confidence: f64,
        auto_filed: bool,
    },
    TriageDecisionRecorded {
        note_id: String,
        decision: String,
        tree_path: String,
    },
    KnowledgeTreeMutated {
        reason: String,
    },
    AgentProposalSubmitted {
        proposal_id: String,
        agent_id: String,
        target_note_id: String,
    },
    AgentProposalApproved {
        proposal_id: String,
        agent_id: String,
        target_note_id: String,
    },
    SecurityAlert {
        rel_path: String,
        message: String,
        reasons: Vec<String>,
    },
}
