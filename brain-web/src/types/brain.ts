export type SecurityZone = 'public' | 'private';

export type AuthorType = 'human' | 'agent';

export type NoteType =
  | 'evergreen'
  | 'project'
  | 'reference'
  | 'log'
  | 'skill'
  | 'meeting'
  | 'stockpick'
  | 'study';

export interface AuthSession {
  authenticated: boolean;
  is_owner: boolean;
  email?: string;
  auth_method?: 'passkey' | 'password' | 'oauth' | 'dev_token' | string;
  has_passkeys?: boolean;
  passkey_count?: number;
  password_enabled?: boolean;
}

export interface PasskeyRecord {
  id: number;
  credential_id: string;
  label: string | null;
  created_at: string;
  last_used_at: string | null;
}

export type DevicePlatform = 'macos' | 'windows' | 'android' | 'ios' | 'linux';
export type DeviceSyncState = 'synced' | 'syncing' | 'behind' | 'offline' | 'conflict' | 'never' | 'idle';

export interface DeviceSyncStatus {
  device_id: string;
  device_name: string;
  platform: DevicePlatform | string;
  role: 'hub' | 'client' | string;
  tailnet_ip: string | null;
  last_sync_seq: number;
  head_seq: number;
  synced_files: number;
  total_files: number;
  progress_pct: number;
  state: DeviceSyncState;
  pending_ops: number;
  app_version: string | null;
  is_tailscale_online: boolean;
  is_ws_connected: boolean;
  last_seen_at: string;
  updated_at: string;
}

export interface DevicesResponse {
  head_seq: number;
  total_files: number;
  devices: DeviceSyncStatus[];
}

export interface TriggerDeviceSyncResponse {
  triggered: string[];
  offline_queued: string[];
  message: string;
}

export interface NoteSummary {
  id: string;
  slug: string;
  rel_path: string;
  title: string;
  security_zone: SecurityZone;
  tree_path: string | null;
  tree_facets?: string[];
  note_type: NoteType | string | null;
  maturity: number | null;
  author_type: AuthorType | string;
  author_id: string;
  content_sha256: string;
  word_count: number;
  backlink_count?: number;
  size_bytes?: number;
  tags: string[];
  updated_at: string;
  created_at: string;
  excerpt?: string;
  jev_confidence?: number | null;
  jev_locked?: boolean;
}

export interface NoteHeading {
  level: number;
  text: string;
  id: string;
}

export interface NoteLinkRef {
  id: string;
  slug: string;
  title: string;
  rel_path?: string;
  tree_path?: string | null;
  edge_type?: 'wikilink' | 'embed' | 'agent_ref' | string;
  excerpt?: string;
}

export interface NoteDetail extends NoteSummary {
  frontmatter: Record<string, unknown>;
  raw_markdown?: string;
  rendered_html: string;
  headings: NoteHeading[];
  backlinks: NoteLinkRef[];
  outgoing_links: NoteLinkRef[];
  publish?: boolean;
  jev_classified_at?: string | null;
}

export interface TreeNoteItem {
  id: string;
  slug: string;
  title: string;
  rel_path?: string;
  excerpt?: string;
  word_count?: number;
  backlink_count?: number;
  size_bytes?: number;
  maturity: number | null;
  note_type?: string | null;
  security_zone: SecurityZone;
  author_type?: string;
  updated_at?: string;
  is_primary?: boolean;
}

export interface KnowledgeTreeNode {
  id: string;
  label: string;
  color?: string;
  disk_dir?: string;
  description?: string;
  note_count: number;
  direct_count?: number;
  avg_maturity: number | null;
  children: KnowledgeTreeNode[];
  notes: TreeNoteItem[];
}

export interface KnowledgeTreeResponse {
  version?: number;
  total_notes: number;
  unclassified_count?: number;
  unclassified_notes?: TreeNoteItem[];
  roots: KnowledgeTreeNode[];
}

export interface FolderFileItem {
  kind: 'note' | 'canvas';
  id: string | null;
  slug: string;
  title: string;
  name: string;
  rel_path: string;
  tree_path: string | null;
  security_zone: SecurityZone;
  excerpt?: string;
  word_count?: number;
  backlink_count?: number;
  size_bytes?: number;
  updated_at?: string;
}

export interface FolderNode {
  name: string;
  path: string;
  note_count: number;
  file_count: number;
  folders: FolderNode[];
  files: FolderFileItem[];
}

export interface FoldersResponse {
  total_notes: number;
  total_canvases: number;
  total_files: number;
  folders: FolderNode[];
  root_files: FolderFileItem[];
}

export interface GraphNode {
  id: string;
  slug: string;
  title: string;
  tree_path: string | null;
  domain: string;
  color?: string;
  maturity: number | null;
  note_type?: string | null;
  security_zone: SecurityZone;
  author_type: AuthorType | string;
  author_id?: string;
  degree?: number;
}

export interface GraphEdge {
  source: string;
  target: string;
  edge_type: 'wikilink' | 'embed' | 'tree_parent' | 'facet' | 'agent_ref' | string;
  weight?: number;
}

export interface GraphResponse {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface CanvasSummary {
  slug: string;
  title: string;
  rel_path: string;
  security_zone?: SecurityZone;
  node_count?: number;
  edge_count?: number;
  updated_at?: string;
}

export type JsonCanvasSide = 'top' | 'right' | 'bottom' | 'left';
export type JsonCanvasEnd = 'none' | 'arrow';

export interface JsonCanvasNode {
  id: string;
  type: 'text' | 'file' | 'link' | 'group';
  x: number;
  y: number;
  width: number;
  height: number;
  color?: string;
  text?: string;
  file?: string;
  subpath?: string;
  url?: string;
  label?: string;
  background?: string;
  backgroundStyle?: 'cover' | 'ratio' | 'repeat';
  slug?: string;
}

export interface JsonCanvasEdge {
  id: string;
  fromNode: string;
  fromSide?: JsonCanvasSide;
  fromEnd?: JsonCanvasEnd;
  toNode: string;
  toSide?: JsonCanvasSide;
  toEnd?: JsonCanvasEnd;
  color?: string;
  label?: string;
}

export interface JsonCanvasDocument {
  slug?: string;
  title?: string;
  rel_path?: string;
  nodes: JsonCanvasNode[];
  edges: JsonCanvasEdge[];
}

export interface SearchHit {
  id: string;
  slug: string;
  title: string;
  rel_path: string;
  tree_path: string | null;
  security_zone: SecurityZone;
  note_type?: string | null;
  maturity?: number | null;
  author_type?: string;
  snippet: string;
  score: number;
  tags?: string[];
  match_type?: 'hybrid' | 'fts' | 'vector' | string;
}

export interface TriageCandidate {
  tree_path: string;
  label?: string;
  probability: number;
}

export interface TriageItem {
  id: number;
  note_id: string;
  slug: string;
  title: string;
  rel_path: string;
  excerpt?: string;
  suggested_path: string;
  confidence: number;
  top_candidates: TriageCandidate[];
  sensitive_prob: number;
  public_prob: number;
  maturity_score: number | null;
  status: 'PENDING' | 'APPROVED' | 'OVERRIDDEN' | 'DISMISSED';
  created_at: string;
}

export interface StagedProposal {
  id: string;
  agent_id: string;
  target_note_id: string;
  target_slug?: string;
  target_title?: string;
  target_path?: string;
  base_sha256: string;
  unified_diff: string;
  rationale: string;
  status: 'OPEN' | 'APPROVED' | 'REJECTED' | 'STALE';
  created_at: string;
  resolved_at?: string | null;
}

export interface ConflictFork {
  id: number;
  note_id: string | null;
  slug?: string;
  title?: string;
  original_path: string;
  fork_path: string;
  losing_actor: string;
  main_content: string;
  fork_content: string;
  main_sha256?: string;
  created_at: string;
  resolved_at?: string | null;
}

export interface AgentAuditEntry {
  id: number;
  agent_id: string;
  action: string;
  target_path: string | null;
  metadata?: Record<string, unknown>;
  created_at: string;
}

export interface GitCommitEntry {
  sha: string;
  short_sha: string;
  author: string;
  message: string;
  timestamp: string;
  files_changed?: number;
}

export interface StudioActivityResponse {
  audit_log: AgentAuditEntry[];
  commits: GitCommitEntry[];
  counts?: {
    inbox: number;
    triage_pending: number;
    proposals_open: number;
    conflicts_open: number;
  };
}

export interface BrainSseEvent {
  id?: string;
  type: string;
  timestamp: string;
  payload: Record<string, unknown>;
}

export interface SsrNotePayload {
  slug: string;
  title: string;
  html: string;
  tree_path?: string;
  updated_at?: string;
}

export interface RenameNoteResponse {
  ok?: boolean;
  note?: NoteDetail;
  old_rel_path: string;
  new_rel_path: string;
  slug: string;
  rewritten_links_count: number;
  sync_seq?: number;
}

export interface TrashedItem {
  id: string;
  original_rel_path: string;
  trash_rel_path: string;
  title: string;
  reason: string;
  size_bytes: number;
  word_count: number;
  content_sha256: string | null;
  deleted_at: string;
  expires_at: string;
  days_remaining: number;
}

export interface TrashListResponse {
  items: TrashedItem[];
  total_count: number;
  total_bytes: number;
}

export interface SoftDeleteResponse {
  ok?: boolean;
  deleted_rel_path: string;
  sync_seq?: number;
  trash_count?: number;
  trashed_item: TrashedItem;
}

export interface BulkTrashResponse {
  ok?: boolean;
  trashed_count: number;
  trash_count?: number;
  trashed_items: TrashedItem[];
  failed: Array<{ path: string; error: string }>;
}

export interface BulkMoveItem {
  old_rel_path: string;
  new_rel_path: string;
  slug: string;
  sync_seq?: number;
}

export interface BulkMoveResponse {
  ok?: boolean;
  moved_count: number;
  moved: BulkMoveItem[];
  failed: Array<{ path: string; error: string }>;
}

export interface FolderTrashResponse {
  ok?: boolean;
  folder_path: string;
  trashed_count: number;
  trash_count?: number;
  removed_empty_dirs: number;
  trashed_items: TrashedItem[];
}

export interface FolderRenameResponse {
  ok?: boolean;
  old_path: string;
  new_path: string;
  moved_files: number;
  rewritten_links_count: number;
}

export interface RestoreTrashedResponse {
  ok?: boolean;
  id: string;
  restored_rel_path: string;
  sync_seq?: number;
  trash_count?: number;
  note: NoteSummary | null;
}

export interface BulkRestoreResponse {
  ok?: boolean;
  restored_count: number;
  restored_paths: string[];
  failed: Array<{ id: string; error: string }>;
  trash_count?: number;
}

export interface PurgeTrashedResponse {
  ok?: boolean;
  id: string;
  purged_rel_path: string;
}

export interface EmptyTrashResponse {
  ok?: boolean;
  purged_count: number;
  freed_bytes: number;
}

export type HygieneCategory =
  | 'sync_conflicts'
  | 'empty_untitled'
  | 'duplicates'
  | 'stale_orphans';

export interface HygieneCandidate {
  path: string;
  title: string;
  category: HygieneCategory;
  reason: string;
  size_bytes: number;
  word_count: number;
  backlink_count: number;
  outlink_count: number;
  updated_at: string;
  default_checked: boolean;
  has_backlinks_warning: boolean;
  group_id?: string;
  duplicate_kind?: 'exact_hash' | 'same_title';
  recommended_keep?: boolean;
  days_stale?: number;
  jev_trash_prob?: number;
  jev_keep_value?: number;
  jev_is_mock?: boolean;
}

export interface HygieneDuplicateGroup {
  group_id: string;
  duplicate_kind: 'exact_hash' | 'same_title';
  label: string;
  keep_path: string;
  items: HygieneCandidate[];
}

export interface HygieneScanSummary {
  total_candidates: number;
  default_checked_count: number;
  reclaimable_bytes: number;
  sync_conflicts_count: number;
  empty_untitled_count: number;
  duplicates_groups_count: number;
  duplicates_redundant_count: number;
  stale_orphans_count: number;
}

export interface HygieneScanReport {
  scanned_at: string;
  scanned_files: number;
  include_jev: boolean;
  summary: HygieneScanSummary;
  sync_conflicts: HygieneCandidate[];
  empty_untitled: HygieneCandidate[];
  duplicates: HygieneDuplicateGroup[];
  stale_orphans: HygieneCandidate[];
}

export interface HygienePreviewResponse {
  path: string;
  title: string;
  size_bytes: number;
  word_count: number;
  backlink_count: number;
  updated_at: string;
  content: string;
  truncated: boolean;
}
