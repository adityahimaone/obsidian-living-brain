pub mod config;
pub mod db;
pub mod domain;
pub mod error;
pub mod git_historian;
pub mod hygiene;
pub mod jev;
pub mod parser;
pub mod sync_store;
pub mod tree;

pub use config::{AgentConfig, BrainConfig};
pub use db::{
    AccessScope, BrainDb, DeviceSyncStatus, DeviceSyncUpsert, IndexedNoteMeta,
    RestoreBatchDbEntry, SearchMode, SearchQuery, SoftDeleteBatchDbEntry, TailscalePeerUpsert,
    TrashedItemRecord,
};
pub use domain::{
    Actor, DomainEvent,
    frontmatter::{NoteFrontmatter, ParsedDocument},
    taxonomy::{FlatTaxonomyNode, TaxonomyManifest, TaxonomyNode},
    zone::{SecurityZone, ZoneEvaluation, ZoneGatekeeper},
};
pub use error::{BrainError, BrainResult};
pub use git_historian::{GitCommitInfo, GitHistorian};
pub use hygiene::{
    DuplicateGroup, HygieneCandidate, HygienePreviewResponse, HygieneScanReport, HygieneSummary,
    preview_vault_file, scan_vault_hygiene,
};
pub use jev::{JevClient, JevDecision, JevFeedbackEntry, JevHygieneScore, JevJudgment};
pub use sync_store::{
    BulkRestoreFailure, BulkRestoreOutcome, BulkTrashFailure, BulkTrashOutcome,
    FolderRenameOutcome, FolderTrashOutcome, MovedFolderFile, RenameOutcome, RestoreOutcome,
    RestoredBatchItem, SoftDeleteOutcome, SyncStore, WriteOutcome, WriteRequest,
};
