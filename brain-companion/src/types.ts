export type DevicePlatform = "macos" | "windows" | "ios" | "android" | "linux";

export type DeviceRole = "hub" | "client";

export type DeviceSyncState =
  | "synced"
  | "syncing"
  | "behind"
  | "offline"
  | "conflict";

export interface BrainCompanionSettings {
  serverUrl: string;
  bearerToken: string;
  deviceId: string;
  deviceName: string;
  autoSync: boolean;
  syncIntervalSec: number;
  excludedPrefixes: string[];
}

export interface PersistedPluginData {
  settings: BrainCompanionSettings;
  lastSyncSeq: number;
  knownHashes: Record<string, string>;
  /** Changes the hub has not confirmed, kept so closing Obsidian does not lose a delete or a rename. */
  pending?: PendingOp[];
}

export interface PendingOp {
  kind: "upsert" | "delete" | "rename";
  relPath: string;
  oldPath?: string;
}

export const DEFAULT_EXCLUDED_PREFIXES = [
  "Keys/",
  "Notes/Keys/",
  "Finance/",
  "Notes/Finance/",
  ".obsidian/",
  ".trash/",
  ".git/",
  ".stfolder/",
  ".evomem.db",
];

export const DEFAULT_SETTINGS: BrainCompanionSettings = {
  serverUrl: "https://brain-vps.tailnet.ts.net:8787",
  bearerToken: "",
  deviceId: "",
  deviceName: "obsidian-device",
  autoSync: true,
  syncIntervalSec: 60,
  excludedPrefixes: [...DEFAULT_EXCLUDED_PREFIXES],
};

export const DEFAULT_PERSISTED_DATA: PersistedPluginData = {
  settings: { ...DEFAULT_SETTINGS },
  lastSyncSeq: 0,
  knownHashes: {},
};

export type SyncConnectionState = "synced" | "syncing" | "offline";

export interface SyncStatusSnapshot {
  state: SyncConnectionState;
  lastSyncSeq: number;
  triageCount: number;
  proposalCount: number;
  conflictCount: number;
  lastError: string | null;
}

export type SyncOp = "upsert" | "delete" | "rename";

export interface SyncChangeRecord {
  seq: number;
  op: SyncOp;
  rel_path: string;
  old_path?: string | null;
  content_sha256?: string | null;
  content?: string | null;
  actor: string;
  created_at?: string;
}

export interface SyncChangesResponse {
  latest_seq: number;
  changes: SyncChangeRecord[];
  /** Missing on hubs older than the paged catch-up. */
  has_more?: boolean;
  next_since?: number;
}

export interface SyncManifestResponse {
  seq: number;
  files: { rel_path: string; sha256: string }[];
}

export interface HubCheck {
  /** On the hub, not here. */
  missing: string[];
  /** Both have it, with other content. */
  different: string[];
  /** Only here and never synced: would be sent to the hub. */
  newHere: string[];
  /** Only here, synced once and unchanged: gone on the hub, would go to the trash. */
  goneOnHub: string[];
  hashes: Record<string, string>;
}

export interface SyncFileResponse {
  rel_path: string;
  content: string;
  content_sha256: string;
  sync_seq?: number;
}

/* WebSocket Frames: Client -> Server */
export type ClientWsFrame =
  | {
      type: "auth";
      token: string;
      device: string;
      since: number;
      device_id?: string;
      platform?: DevicePlatform;
      live_only?: boolean;
    }
  | {
      type: "status";
      device_id: string;
      device_name: string;
      platform: DevicePlatform;
      last_sync_seq: number;
      synced_files: number;
      total_files: number;
      pending_ops: number;
      state: DeviceSyncState;
      app_version: string;
      /** Empty when nothing is wrong, which clears what the hub remembered. */
      last_error: string;
    }
  | {
      type: "push";
      request_id: string;
      rel_path: string;
      base_sha256: string | null;
      content_sha256: string;
      content: string;
      device: string;
    }
  | {
      type: "delete";
      request_id: string;
      rel_path: string;
      base_sha256: string | null;
      device: string;
    }
  | {
      type: "rename";
      request_id: string;
      old_path: string;
      rel_path: string;
      base_sha256: string | null;
      device: string;
    }
  | {
      type: "ping";
    };

/* WebSocket Frames: Server -> Client */
export type ServerWsFrame =
  | {
      type: "delta";
      seq: number;
      op: SyncOp;
      rel_path: string;
      old_path?: string | null;
      content_sha256?: string | null;
      content?: string | null;
      actor: string;
    }
  | {
      type: "ack";
      request_id?: string;
      seq: number;
      rel_path: string;
      content_sha256?: string | null;
      conflict_fork_path?: string | null;
    }
  | {
      type: "alert";
      kind: "triage" | "proposal" | "conflict" | "tree_updated" | string;
      message?: string;
      triage_count?: number;
      proposal_count?: number;
      conflict_count?: number;
      fork_path?: string | null;
    }
  | {
      type: "sync_now";
      target_device_id?: string | null;
      requested_at?: string;
    }
  | {
      type: "pong";
    }
  | {
      type: "error";
      request_id?: string;
      message: string;
    };

/* Jev, Triage, Proposal & Conflict Control Plane Types */
export interface JevCandidate {
  label: string;
  probability: number;
}

export interface JevClassifyResult {
  note_id: string;
  rel_path?: string;
  suggested_path: string;
  confidence: number;
  note_type?: string;
  maturity_score?: number;
  sensitive_prob: number;
  public_prob: number;
  auto_filed?: boolean;
  top_candidates: JevCandidate[];
}

export interface TriageItem {
  id: number | string;
  note_id: string;
  title?: string;
  rel_path?: string;
  suggested_path: string;
  confidence: number;
  top_candidates: JevCandidate[];
  sensitive_prob: number;
  public_prob: number;
  maturity_score?: number | null;
  status: "PENDING" | "APPROVED" | "OVERRIDDEN" | "DISMISSED";
  created_at: string;
}

export type TriageDecisionAction = "approve" | "override" | "lock" | "dismiss";

export interface StagedProposal {
  id: string;
  agent_id: string;
  target_note_id: string;
  target_title?: string;
  target_rel_path?: string;
  base_sha256: string;
  unified_diff: string;
  rationale: string;
  status: "OPEN" | "APPROVED" | "REJECTED" | "STALE";
  created_at: string;
}

export interface ConflictFork {
  id?: number | string;
  note_id?: string | null;
  original_path: string;
  fork_path: string;
  losing_actor: string;
  created_at?: string;
  resolved_at?: string | null;
}

export interface HealthResponse {
  status: string;
  sync_seq?: number;
  triage_count?: number;
  proposal_count?: number;
  conflict_count?: number;
  version?: string;
}

export interface TreeRebuildResponse {
  ok?: boolean;
  canvases_written?: string[];
  message?: string;
}

export interface DeviceSyncStatus {
  device_id: string;
  device_name: string;
  platform: DevicePlatform;
  role: DeviceRole;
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

export interface DevicesSyncResponse {
  head_seq: number;
  total_files: number;
  devices: DeviceSyncStatus[];
}

export interface TriggerDeviceSyncResponse {
  triggered: string[];
  offline_queued: string[];
  requested_at?: string;
  message: string;
}
