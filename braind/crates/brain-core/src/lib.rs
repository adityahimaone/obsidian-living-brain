pub mod config;
pub mod db;
pub mod domain;
pub mod error;
pub mod git_historian;
pub mod jev;
pub mod parser;
pub mod sync_store;
pub mod tree;

pub use config::{AgentConfig, BrainConfig};
pub use db::{
    AccessScope, BrainDb, DeviceSyncStatus, DeviceSyncUpsert, SearchMode, SearchQuery,
    TailscalePeerUpsert,
};
pub use domain::{
    Actor, DomainEvent,
    frontmatter::{NoteFrontmatter, ParsedDocument},
    taxonomy::{FlatTaxonomyNode, TaxonomyManifest, TaxonomyNode},
    zone::{SecurityZone, ZoneEvaluation, ZoneGatekeeper},
};
pub use error::{BrainError, BrainResult};
pub use git_historian::{GitCommitInfo, GitHistorian};
pub use jev::{JevClient, JevDecision, JevFeedbackEntry, JevJudgment};
pub use sync_store::{SyncStore, WriteOutcome, WriteRequest};
