import {
  BrainCompanionSettings,
  ConflictFork,
  DeviceRole,
  DeviceSyncState,
  DeviceSyncStatus,
  DevicesSyncResponse,
  HealthResponse,
  JevCandidate,
  JevClassifyResult,
  StagedProposal,
  SyncChangesResponse,
  SyncFileResponse,
  SyncManifestResponse,
  TreeRebuildResponse,
  TriageDecisionAction,
  TriageItem,
  TriggerDeviceSyncResponse,
} from "./types";
import { normalizeHttpUrl, normalizePlatform } from "./utils";

export interface HttpRequestOptions {
  url: string;
  method: "GET" | "POST" | "PUT" | "DELETE";
  headers?: Record<string, string>;
  body?: string;
}

export interface HttpResponse {
  status: number;
  text: string;
  json: unknown;
}

export type HttpTransport = (req: HttpRequestOptions) => Promise<HttpResponse>;

/**
 * Default cross-platform HTTP transport: uses Obsidian's `requestUrl` when running
 * inside Obsidian (bypasses mobile WebView CORS restrictions on Tailscale hosts)
 * and falls back to standard `fetch` in test/browser contexts.
 */
export async function defaultHttpTransport(
  req: HttpRequestOptions,
  obsidianRequestUrl?: (opts: {
    url: string;
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    throw?: boolean;
  }) => Promise<{ status: number; text: string; json: unknown }>
): Promise<HttpResponse> {
  if (obsidianRequestUrl) {
    const res = await obsidianRequestUrl({
      url: req.url,
      method: req.method,
      headers: req.headers,
      body: req.body,
      throw: false,
    });
    let parsed: unknown = null;
    try {
      parsed = res.json;
    } catch {
      try {
        parsed = res.text ? JSON.parse(res.text) : null;
      } catch {
        parsed = null;
      }
    }
    return { status: res.status, text: res.text ?? "", json: parsed };
  }

  const response = await globalThis.fetch(req.url, {
    method: req.method,
    headers: req.headers,
    body: req.body,
  });
  const text = await response.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }
  return { status: response.status, text, json: parsed };
}

export class BrainApiError extends Error {
  constructor(
    public readonly status: number,
    message: string
  ) {
    super(message);
    this.name = "BrainApiError";
  }
}

export class BrainApiClient {
  private readonly getSettings: () => BrainCompanionSettings;
  private readonly transport: HttpTransport;

  constructor(
    getSettings: () => BrainCompanionSettings,
    transport: HttpTransport
  ) {
    this.getSettings = getSettings;
    this.transport = transport;
  }

  private baseUrl(): string {
    return normalizeHttpUrl(this.getSettings().serverUrl);
  }

  private headers(hasBody = false): Record<string, string> {
    const token = this.getSettings().bearerToken.trim();
    const headers: Record<string, string> = {
      Accept: "application/json",
    };
    if (token) {
      headers["Authorization"] = `Bearer ${token}`;
    }
    if (hasBody) {
      headers["Content-Type"] = "application/json";
    }
    return headers;
  }

  private async requestJson<T>(
    method: "GET" | "POST" | "PUT" | "DELETE",
    path: string,
    payload?: unknown
  ): Promise<T> {
    const url = `${this.baseUrl()}${path}`;
    const body = payload !== undefined ? JSON.stringify(payload) : undefined;
    const res = await this.transport({
      url,
      method,
      headers: this.headers(body !== undefined),
      body,
    });

    if (res.status < 200 || res.status >= 300) {
      const detail =
        (res.json &&
          typeof res.json === "object" &&
          "error" in res.json &&
          typeof (res.json as Record<string, unknown>).error === "string" &&
          (res.json as Record<string, unknown>).error) ||
        (res.json &&
          typeof res.json === "object" &&
          "message" in res.json &&
          typeof (res.json as Record<string, unknown>).message === "string" &&
          (res.json as Record<string, unknown>).message) ||
        res.text ||
        `HTTP ${res.status}`;
      throw new BrainApiError(res.status, `${method} ${path} failed (${res.status}): ${detail}`);
    }

    return (res.json ?? {}) as T;
  }

  async health(): Promise<HealthResponse> {
    return this.requestJson<HealthResponse>("GET", "/api/health");
  }

  async getChanges(since: number): Promise<SyncChangesResponse> {
    const seq = Math.max(0, Math.floor(since));
    return this.requestJson<SyncChangesResponse>(
      "GET",
      `/sync/changes?since=${encodeURIComponent(String(seq))}`
    );
  }

  async getManifest(): Promise<SyncManifestResponse> {
    return this.requestJson<SyncManifestResponse>("GET", "/sync/manifest");
  }

  async getFile(relPath: string): Promise<SyncFileResponse> {
    const url = `${this.baseUrl()}/sync/file?path=${encodeURIComponent(relPath)}`;
    const res = await this.transport({
      url,
      method: "GET",
      headers: this.headers(false),
    });
    if (res.status < 200 || res.status >= 300) {
      throw new BrainApiError(
        res.status,
        `GET /sync/file?path=${relPath} failed (${res.status}): ${res.text}`
      );
    }
    if (
      res.json &&
      typeof res.json === "object" &&
      "content" in res.json &&
      typeof (res.json as Record<string, unknown>).content === "string"
    ) {
      return res.json as SyncFileResponse;
    }
    return {
      rel_path: relPath,
      content: res.text,
      content_sha256: "",
    };
  }

  async classifyNote(
    idOrPath: string,
    relPath?: string
  ): Promise<JevClassifyResult> {
    const encoded = encodeURIComponent(idOrPath);
    const raw = await this.requestJson<Record<string, unknown>>(
      "POST",
      `/api/plugin/jev/classify/${encoded}`,
      relPath ? { rel_path: relPath } : {}
    );
    return normalizeClassifyResult(raw, idOrPath, relPath);
  }

  async getTriageQueue(): Promise<TriageItem[]> {
    const raw = await this.requestJson<unknown>("GET", "/api/plugin/triage");
    const list = extractArray(raw, ["items", "triage", "data"]);
    return list.map(normalizeTriageItem);
  }

  async decideTriage(
    id: number | string,
    action: TriageDecisionAction,
    treePath?: string,
    lock?: boolean
  ): Promise<void> {
    await this.requestJson<unknown>(
      "POST",
      `/api/plugin/triage/${encodeURIComponent(String(id))}/decide`,
      {
        action,
        ...(treePath ? { tree_path: treePath } : {}),
        ...(lock !== undefined ? { lock } : {}),
      }
    );
  }

  async getProposals(): Promise<StagedProposal[]> {
    const raw = await this.requestJson<unknown>("GET", "/api/plugin/proposals");
    const list = extractArray(raw, ["proposals", "items", "data"]);
    return list.map(normalizeProposal);
  }

  async decideProposal(
    id: string,
    action: "approve" | "reject"
  ): Promise<void> {
    await this.requestJson<unknown>(
      "POST",
      `/api/plugin/proposals/${encodeURIComponent(id)}/decide`,
      { action }
    );
  }

  async getConflicts(): Promise<ConflictFork[]> {
    const raw = await this.requestJson<unknown>("GET", "/api/plugin/conflicts");
    const list = extractArray(raw, ["conflicts", "items", "data"]);
    return list.map(normalizeConflict);
  }

  async resolveConflict(
    id: number | string,
    resolution: "keep_main" | "keep_fork"
  ): Promise<void> {
    await this.requestJson<unknown>(
      "POST",
      `/api/plugin/conflicts/${encodeURIComponent(String(id))}/resolve`,
      { resolution }
    );
  }

  async rebuildTreeCanvases(): Promise<TreeRebuildResponse> {
    return this.requestJson<TreeRebuildResponse>(
      "POST",
      "/api/plugin/tree/rebuild",
      {}
    );
  }

  async getDevices(): Promise<DevicesSyncResponse> {
    const raw = await this.requestJson<Record<string, unknown>>(
      "GET",
      "/api/plugin/devices"
    );
    const headSeq = Number(raw.head_seq ?? 0) || 0;
    const totalFiles = Number(raw.total_files ?? 0) || 0;
    const rawDevices = extractArray(raw, ["devices", "items", "data"]);
    return {
      head_seq: headSeq,
      total_files: totalFiles,
      devices: rawDevices.map((d) => normalizeDeviceStatus(d, headSeq, totalFiles)),
    };
  }

  async triggerDeviceSync(deviceId?: string): Promise<TriggerDeviceSyncResponse> {
    const payload = deviceId?.trim() ? { device_id: deviceId.trim() } : {};
    return this.requestJson<TriggerDeviceSyncResponse>(
      "POST",
      "/api/plugin/devices/sync",
      payload
    );
  }
}

function extractArray(raw: unknown, keys: string[]): Record<string, unknown>[] {
  if (Array.isArray(raw)) {
    return raw as Record<string, unknown>[];
  }
  if (raw && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    for (const key of keys) {
      if (Array.isArray(obj[key])) {
        return obj[key] as Record<string, unknown>[];
      }
    }
  }
  return [];
}

function parseCandidates(raw: unknown): JevCandidate[] {
  let source: unknown = raw;
  if (typeof raw === "string") {
    try {
      source = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(source)) return [];
  return source
    .map((entry) => {
      if (!entry || typeof entry !== "object") return null;
      const e = entry as Record<string, unknown>;
      const label = String(e.label ?? e.path ?? e.tree_path ?? "");
      const probability = Number(e.probability ?? e.prob ?? e.score ?? 0);
      return label ? { label, probability } : null;
    })
    .filter((c): c is JevCandidate => c !== null);
}

function normalizeClassifyResult(
  raw: Record<string, unknown>,
  fallbackId: string,
  fallbackRelPath?: string
): JevClassifyResult {
  const candidates = parseCandidates(
    raw.top_candidates ?? raw.top_candidates_json ?? raw.candidates
  );
  const suggestedPath = String(
    raw.suggested_path ?? raw.tree_path ?? candidates[0]?.label ?? "00-Inbox"
  );
  return {
    note_id: String(raw.note_id ?? raw.id ?? fallbackId),
    rel_path:
      typeof raw.rel_path === "string" ? raw.rel_path : fallbackRelPath,
    suggested_path: suggestedPath,
    confidence: Number(raw.confidence ?? candidates[0]?.probability ?? 0),
    note_type: typeof raw.note_type === "string" ? raw.note_type : undefined,
    maturity_score:
      raw.maturity_score !== undefined ? Number(raw.maturity_score) : undefined,
    sensitive_prob: Number(raw.sensitive_prob ?? 0),
    public_prob: Number(raw.public_prob ?? 0),
    auto_filed: Boolean(raw.auto_filed ?? false),
    top_candidates:
      candidates.length > 0
        ? candidates
        : [{ label: suggestedPath, probability: Number(raw.confidence ?? 0) }],
  };
}

function normalizeTriageItem(raw: Record<string, unknown>): TriageItem {
  const candidates = parseCandidates(
    raw.top_candidates ?? raw.top_candidates_json
  );
  const suggestedPath = String(raw.suggested_path ?? candidates[0]?.label ?? "");
  return {
    id: (raw.id as number | string) ?? String(raw.note_id ?? ""),
    note_id: String(raw.note_id ?? ""),
    title: typeof raw.title === "string" ? raw.title : undefined,
    rel_path: typeof raw.rel_path === "string" ? raw.rel_path : undefined,
    suggested_path: suggestedPath,
    confidence: Number(raw.confidence ?? 0),
    top_candidates:
      candidates.length > 0
        ? candidates
        : suggestedPath
          ? [{ label: suggestedPath, probability: Number(raw.confidence ?? 0) }]
          : [],
    sensitive_prob: Number(raw.sensitive_prob ?? 0),
    public_prob: Number(raw.public_prob ?? 0),
    maturity_score:
      raw.maturity_score !== undefined && raw.maturity_score !== null
        ? Number(raw.maturity_score)
        : null,
    status: (raw.status as TriageItem["status"]) ?? "PENDING",
    created_at: String(raw.created_at ?? ""),
  };
}

function normalizeProposal(raw: Record<string, unknown>): StagedProposal {
  return {
    id: String(raw.id ?? ""),
    agent_id: String(raw.agent_id ?? "agent"),
    target_note_id: String(raw.target_note_id ?? ""),
    target_title:
      typeof raw.target_title === "string" ? raw.target_title : undefined,
    target_rel_path:
      typeof raw.target_rel_path === "string"
        ? raw.target_rel_path
        : typeof raw.rel_path === "string"
          ? raw.rel_path
          : undefined,
    base_sha256: String(raw.base_sha256 ?? ""),
    unified_diff: String(raw.unified_diff ?? ""),
    rationale: String(raw.rationale ?? ""),
    status: (raw.status as StagedProposal["status"]) ?? "OPEN",
    created_at: String(raw.created_at ?? ""),
  };
}

function normalizeConflict(raw: Record<string, unknown>): ConflictFork {
  return {
    id: raw.id as number | string | undefined,
    note_id:
      typeof raw.note_id === "string" ? raw.note_id : null,
    original_path: String(raw.original_path ?? ""),
    fork_path: String(raw.fork_path ?? ""),
    losing_actor: String(raw.losing_actor ?? "unknown"),
    created_at:
      typeof raw.created_at === "string" ? raw.created_at : undefined,
    resolved_at:
      typeof raw.resolved_at === "string" ? raw.resolved_at : null,
  };
}

function normalizeDeviceRole(raw: unknown): DeviceRole {
  return String(raw ?? "").toLowerCase() === "hub" ? "hub" : "client";
}

function normalizeDeviceSyncState(raw: unknown): DeviceSyncState {
  const val = String(raw ?? "").toLowerCase();
  if (
    val === "synced" ||
    val === "syncing" ||
    val === "behind" ||
    val === "offline" ||
    val === "conflict"
  ) {
    return val;
  }
  return "offline";
}

function normalizeDeviceStatus(
  raw: Record<string, unknown>,
  fallbackHeadSeq: number,
  fallbackTotalFiles: number
): DeviceSyncStatus {
  const headSeq =
    typeof raw.head_seq === "number" ? raw.head_seq : fallbackHeadSeq;
  const totalFiles =
    typeof raw.total_files === "number" ? raw.total_files : fallbackTotalFiles;
  const rawPct = Number(raw.progress_pct ?? 0);
  const progressPct = Number.isFinite(rawPct)
    ? Math.max(0, Math.min(100, Math.round(rawPct)))
    : 0;

  return {
    device_id: String(raw.device_id ?? raw.id ?? ""),
    device_name: String(raw.device_name ?? raw.name ?? "unknown-device"),
    platform: normalizePlatform(raw.platform),
    role: normalizeDeviceRole(raw.role),
    tailnet_ip: typeof raw.tailnet_ip === "string" ? raw.tailnet_ip : null,
    last_sync_seq: Number(raw.last_sync_seq ?? 0) || 0,
    head_seq: headSeq,
    synced_files: Number(raw.synced_files ?? 0) || 0,
    total_files: totalFiles,
    progress_pct: progressPct,
    state: normalizeDeviceSyncState(raw.state),
    pending_ops: Number(raw.pending_ops ?? 0) || 0,
    app_version: typeof raw.app_version === "string" ? raw.app_version : null,
    is_tailscale_online: Boolean(raw.is_tailscale_online),
    is_ws_connected: Boolean(raw.is_ws_connected),
    last_seen_at: String(raw.last_seen_at ?? ""),
    updated_at: String(raw.updated_at ?? raw.last_seen_at ?? ""),
  };
}
