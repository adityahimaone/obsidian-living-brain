import { BrainApiClient } from "./api";
import {
  BrainCompanionSettings,
  ClientWsFrame,
  ServerWsFrame,
  SyncChangeRecord,
  SyncConnectionState,
  SyncStatusSnapshot,
} from "./types";
import {
  buildWsUrl,
  isExcludedPath,
  makeRequestId,
  normalizeVaultPath,
  sha256Hex,
} from "./utils";

/**
 * Minimal cross-platform vault adapter so SyncEngine stays decoupled from Obsidian's
 * runtime classes and is 100% unit-testable without mocks of Electron/Capacitor.
 */
export interface SyncVaultAdapter {
  exists(relPath: string): Promise<boolean>;
  read(relPath: string): Promise<string | null>;
  write(relPath: string, content: string): Promise<void>;
  delete(relPath: string): Promise<void>;
  rename(oldPath: string, newPath: string): Promise<void>;
  listFiles(): Promise<string[]>;
}

/**
 * Minimal WebSocket interface compatible with browser/Capacitor/Electron WebSocket.
 */
export interface SyncWebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev?: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((ev?: unknown) => void) | null;
  onclose: ((ev?: { code?: number; reason?: string }) => void) | null;
}

export type WebSocketFactory = (url: string) => SyncWebSocketLike;

export interface SyncStatePersistence {
  lastSyncSeq: number;
  knownHashes: Record<string, string>;
}

export interface SyncEngineOptions {
  vault: SyncVaultAdapter;
  api: BrainApiClient;
  getSettings: () => BrainCompanionSettings;
  initialState: SyncStatePersistence;
  persistState: (state: SyncStatePersistence) => Promise<void>;
  notify: (message: string, timeoutMs?: number) => void;
  onStatusChange?: (status: SyncStatusSnapshot) => void;
  onConflictFork?: (relPath: string, forkPath: string) => void;
  webSocketFactory?: WebSocketFactory;
  debounceMs?: number;
  remoteEchoTtlMs?: number;
}

const WS_OPEN = 1;
const DELETED_SENTINEL = "__BRAIN_DELETED__";

interface PendingOp {
  kind: "upsert" | "delete" | "rename";
  relPath: string;
  oldPath?: string;
}

export class SyncEngine {
  private readonly vault: SyncVaultAdapter;
  private readonly api: BrainApiClient;
  private readonly getSettings: () => BrainCompanionSettings;
  private readonly persistState: (state: SyncStatePersistence) => Promise<void>;
  private readonly notify: (message: string, timeoutMs?: number) => void;
  private readonly onStatusChange?: (status: SyncStatusSnapshot) => void;
  private readonly onConflictFork?: (relPath: string, forkPath: string) => void;
  private readonly webSocketFactory: WebSocketFactory;
  private readonly debounceMs: number;
  private readonly remoteEchoTtlMs: number;

  private lastSyncSeq: number;
  private knownHashes: Record<string, string>;
  private state: SyncConnectionState = "offline";
  private triageCount = 0;
  private proposalCount = 0;
  private conflictCount = 0;
  private lastError: string | null = null;

  private ws: SyncWebSocketLike | null = null;
  private stopped = true;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private fallbackIntervalTimer: ReturnType<typeof setInterval> | null = null;
  private catchUpInFlight: Promise<void> | null = null;

  /** Tracks recently applied remote writes/deletes to prevent local FS echo loops. */
  private readonly recentlyAppliedRemote = new Map<
    string,
    { sha256: string; expiresAt: number }
  >();

  /** Per-path debounce timers for local Obsidian vault events. */
  private readonly debounceTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();

  /** Local edits queued while offline so they flush cleanly upon reconnect. */
  private readonly offlineQueue = new Map<string, PendingOp>();

  /** Tracks pending request_id -> local hash in flight so ack updates knownHashes accurately. */
  private readonly inflightPushes = new Map<
    string,
    { relPath: string; sha256: string | null }
  >();

  constructor(options: SyncEngineOptions) {
    this.vault = options.vault;
    this.api = options.api;
    this.getSettings = options.getSettings;
    this.persistState = options.persistState;
    this.notify = options.notify;
    this.onStatusChange = options.onStatusChange;
    this.onConflictFork = options.onConflictFork;
    this.webSocketFactory =
      options.webSocketFactory ??
      ((url: string) => new globalThis.WebSocket(url) as unknown as SyncWebSocketLike);
    this.debounceMs = options.debounceMs ?? 400;
    this.remoteEchoTtlMs = options.remoteEchoTtlMs ?? 5000;

    this.lastSyncSeq = Math.max(0, options.initialState.lastSyncSeq || 0);
    this.knownHashes = { ...(options.initialState.knownHashes || {}) };
  }

  getStatus(): SyncStatusSnapshot {
    return {
      state: this.state,
      lastSyncSeq: this.lastSyncSeq,
      triageCount: this.triageCount,
      proposalCount: this.proposalCount,
      conflictCount: this.conflictCount,
      lastError: this.lastError,
    };
  }

  getLastSyncSeq(): number {
    return this.lastSyncSeq;
  }

  getKnownHash(relPath: string): string | undefined {
    return this.knownHashes[normalizeVaultPath(relPath)];
  }

  getKnownHashesSnapshot(): Record<string, string> {
    return { ...this.knownHashes };
  }

  updateCounts(counts: {
    triageCount?: number;
    proposalCount?: number;
    conflictCount?: number;
  }): void {
    if (counts.triageCount !== undefined) this.triageCount = counts.triageCount;
    if (counts.proposalCount !== undefined) this.proposalCount = counts.proposalCount;
    if (counts.conflictCount !== undefined) this.conflictCount = counts.conflictCount;
    this.emitStatus();
  }

  async start(): Promise<void> {
    this.stopped = false;
    const settings = this.getSettings();
    if (!settings.autoSync || !settings.serverUrl.trim()) {
      this.setState("offline");
      return;
    }

    this.scheduleFallbackInterval();
    this.connectWebSocket();
    await this.catchUp();
  }

  stop(): void {
    this.stopped = true;
    this.clearTimers();
    for (const timer of this.debounceTimers.values()) {
      clearTimeout(timer);
    }
    this.debounceTimers.clear();
    if (this.ws) {
      try {
        this.ws.onopen = null;
        this.ws.onmessage = null;
        this.ws.onerror = null;
        this.ws.onclose = null;
        this.ws.close(1000, "plugin unload");
      } catch {
        // Ignore close errors during teardown
      }
      this.ws = null;
    }
    this.setState("offline");
  }

  async restart(): Promise<void> {
    this.stop();
    await this.start();
  }

  /**
   * Called on mobile/desktop `visibilitychange` when returning to foreground.
   */
  async handleVisibilityResume(): Promise<void> {
    if (this.stopped || !this.getSettings().autoSync) return;
    if (!this.isSocketOpen()) {
      this.connectWebSocket();
    }
    await this.catchUp();
    await this.flushOfflineQueue();
  }

  /**
   * Forces an immediate catch-up from `braind`, refreshes badge counts,
   * and scans local non-excluded files to push any offline changes.
   */
  async forceFullSync(): Promise<{ pushed: number; pulled: number }> {
    this.setState("syncing");
    const beforeSeq = this.lastSyncSeq;
    await this.catchUp();
    const pulled = Math.max(0, this.lastSyncSeq - beforeSeq);

    let pushed = 0;
    const settings = this.getSettings();
    const files = await this.vault.listFiles();
    for (const rawPath of files) {
      const relPath = normalizeVaultPath(rawPath);
      if (isExcludedPath(relPath, settings.excludedPrefixes)) continue;
      const didPush = await this.pushLocalUpsert(relPath);
      if (didPush) pushed++;
    }

    await this.flushOfflineQueue();
    await this.refreshServerCounts();

    if (this.isSocketOpen()) {
      this.setState("synced");
    } else if (!this.stopped && settings.autoSync) {
      this.connectWebSocket();
    }
    return { pushed, pulled };
  }

  /**
   * Pulls all missed `upsert` / `delete` / `rename` operations since `lastSyncSeq`.
   */
  async catchUp(): Promise<void> {
    if (this.catchUpInFlight) {
      return this.catchUpInFlight;
    }

    const run = (async () => {
      const settings = this.getSettings();
      if (!settings.serverUrl.trim()) return;

      this.setState("syncing");
      try {
        const res = await this.api.getChanges(this.lastSyncSeq);
        const changes = [...(res.changes ?? [])].sort((a, b) => a.seq - b.seq);

        for (const change of changes) {
          if (change.seq <= this.lastSyncSeq) continue;
          await this.applyRemoteChange(change);
          if (change.seq > this.lastSyncSeq) {
            this.lastSyncSeq = change.seq;
          }
        }

        if (typeof res.latest_seq === "number" && res.latest_seq > this.lastSyncSeq) {
          this.lastSyncSeq = res.latest_seq;
        }

        await this.savePersistedState();
        await this.refreshServerCounts();
        this.lastError = null;
        this.setState("synced");
      } catch (err) {
        this.lastError = err instanceof Error ? err.message : String(err);
        if (!this.isSocketOpen()) {
          this.setState("offline");
        }
      }
    })();

    this.catchUpInFlight = run;
    try {
      await run;
    } finally {
      this.catchUpInFlight = null;
    }
  }

  /* ======================== Local Vault Event Handlers ======================== */

  onVaultCreate(rawPath: string): void {
    this.scheduleLocalOp(rawPath, "upsert");
  }

  onVaultModify(rawPath: string): void {
    this.scheduleLocalOp(rawPath, "upsert");
  }

  onVaultDelete(rawPath: string): void {
    this.scheduleLocalOp(rawPath, "delete");
  }

  onVaultRename(rawOldPath: string, rawNewPath: string): void {
    const oldPath = normalizeVaultPath(rawOldPath);
    const newPath = normalizeVaultPath(rawNewPath);
    const excluded = this.getSettings().excludedPrefixes;
    const oldExcluded = isExcludedPath(oldPath, excluded);
    const newExcluded = isExcludedPath(newPath, excluded);

    if (oldExcluded && newExcluded) return;
    if (oldExcluded && !newExcluded) {
      this.scheduleLocalOp(newPath, "upsert");
      return;
    }
    if (!oldExcluded && newExcluded) {
      this.scheduleLocalOp(oldPath, "delete");
      return;
    }

    // Cancel any pending debounce on oldPath
    const oldTimer = this.debounceTimers.get(oldPath);
    if (oldTimer) {
      clearTimeout(oldTimer);
      this.debounceTimers.delete(oldPath);
    }

    const existingTimer = this.debounceTimers.get(newPath);
    if (existingTimer) clearTimeout(existingTimer);

    const timer = setTimeout(() => {
      this.debounceTimers.delete(newPath);
      void this.pushLocalRename(oldPath, newPath);
    }, this.debounceMs);
    this.debounceTimers.set(newPath, timer);
  }

  private scheduleLocalOp(rawPath: string, kind: "upsert" | "delete"): void {
    const relPath = normalizeVaultPath(rawPath);
    if (isExcludedPath(relPath, this.getSettings().excludedPrefixes)) {
      return;
    }

    const existing = this.debounceTimers.get(relPath);
    if (existing) clearTimeout(existing);

    const timer = setTimeout(() => {
      this.debounceTimers.delete(relPath);
      if (kind === "upsert") {
        void this.pushLocalUpsert(relPath);
      } else {
        void this.pushLocalDelete(relPath);
      }
    }, this.debounceMs);
    this.debounceTimers.set(relPath, timer);
  }

  /**
   * Reads a local file, verifies it is not excluded and not an echo of a remote write
   * or identical to `knownHashes[relPath]`, and sends a `push` frame over WSS.
   * Returns true if a push frame was actually transmitted.
   */
  async pushLocalUpsert(rawPath: string): Promise<boolean> {
    const relPath = normalizeVaultPath(rawPath);
    const settings = this.getSettings();
    if (isExcludedPath(relPath, settings.excludedPrefixes)) {
      return false;
    }

    const content = await this.vault.read(relPath);
    if (content === null) {
      return false;
    }

    const contentSha = await sha256Hex(content);

    // Echo-loop guard #1: recently written by remote sync
    if (this.isRecentRemoteEcho(relPath, contentSha)) {
      return false;
    }

    // Echo-loop guard #2: content SHA-256 already matches last known synced state
    const baseSha = this.knownHashes[relPath] ?? null;
    if (baseSha === contentSha) {
      return false;
    }

    if (!this.isSocketOpen()) {
      this.offlineQueue.set(relPath, { kind: "upsert", relPath });
      return false;
    }

    const requestId = makeRequestId();
    this.inflightPushes.set(requestId, { relPath, sha256: contentSha });
    this.sendFrame({
      type: "push",
      request_id: requestId,
      rel_path: relPath,
      base_sha256: baseSha,
      content_sha256: contentSha,
      content,
      device: settings.deviceName || "obsidian-device",
    });
    return true;
  }

  async pushLocalDelete(rawPath: string): Promise<boolean> {
    const relPath = normalizeVaultPath(rawPath);
    const settings = this.getSettings();
    if (isExcludedPath(relPath, settings.excludedPrefixes)) {
      return false;
    }

    if (this.isRecentRemoteEcho(relPath, DELETED_SENTINEL)) {
      return false;
    }

    const baseSha = this.knownHashes[relPath] ?? null;
    if (!this.isSocketOpen()) {
      this.offlineQueue.set(relPath, { kind: "delete", relPath });
      return false;
    }

    const requestId = makeRequestId();
    this.inflightPushes.set(requestId, { relPath, sha256: null });
    this.sendFrame({
      type: "delete",
      request_id: requestId,
      rel_path: relPath,
      base_sha256: baseSha,
      device: settings.deviceName || "obsidian-device",
    });
    return true;
  }

  async pushLocalRename(rawOldPath: string, rawNewPath: string): Promise<boolean> {
    const oldPath = normalizeVaultPath(rawOldPath);
    const newPath = normalizeVaultPath(rawNewPath);
    const settings = this.getSettings();
    if (
      isExcludedPath(oldPath, settings.excludedPrefixes) ||
      isExcludedPath(newPath, settings.excludedPrefixes)
    ) {
      return false;
    }

    const content = await this.vault.read(newPath);
    const contentSha = content !== null ? await sha256Hex(content) : null;
    if (contentSha && this.isRecentRemoteEcho(newPath, contentSha)) {
      return false;
    }

    const baseSha = this.knownHashes[oldPath] ?? null;
    if (!this.isSocketOpen()) {
      this.offlineQueue.set(newPath, {
        kind: "rename",
        relPath: newPath,
        oldPath,
      });
      return false;
    }

    const requestId = makeRequestId();
    this.inflightPushes.set(requestId, {
      relPath: newPath,
      sha256: contentSha ?? baseSha,
    });
    this.sendFrame({
      type: "rename",
      request_id: requestId,
      old_path: oldPath,
      rel_path: newPath,
      base_sha256: baseSha,
      device: settings.deviceName || "obsidian-device",
    });

    if (baseSha && !this.knownHashes[newPath]) {
      this.knownHashes[newPath] = contentSha ?? baseSha;
    }
    delete this.knownHashes[oldPath];
    await this.savePersistedState();
    return true;
  }

  /* ======================== Remote Application ======================== */

  /**
   * Applies a single remote `upsert`, `delete`, or `rename` operation to the local vault
   * with strict SHA-256 echo-loop prevention and excluded-path enforcement.
   */
  async applyRemoteChange(change: SyncChangeRecord): Promise<boolean> {
    const relPath = normalizeVaultPath(change.rel_path);
    const excluded = this.getSettings().excludedPrefixes;

    if (isExcludedPath(relPath, excluded)) {
      return false;
    }

    if (change.op === "delete") {
      const exists = await this.vault.exists(relPath);
      delete this.knownHashes[relPath];
      if (!exists) {
        return false;
      }
      this.markRemoteEcho(relPath, DELETED_SENTINEL);
      await this.vault.delete(relPath);
      return true;
    }

    if (change.op === "rename") {
      const oldPath = change.old_path ? normalizeVaultPath(change.old_path) : "";
      if (oldPath && !isExcludedPath(oldPath, excluded)) {
        const oldExists = await this.vault.exists(oldPath);
        const newExists = await this.vault.exists(relPath);
        const oldHash = this.knownHashes[oldPath];

        if (oldExists && !newExists) {
          const existingContent = await this.vault.read(oldPath);
          const sha =
            change.content_sha256 ||
            (existingContent !== null ? await sha256Hex(existingContent) : oldHash ?? "");
          this.markRemoteEcho(oldPath, DELETED_SENTINEL);
          if (sha) this.markRemoteEcho(relPath, sha);
          await this.vault.rename(oldPath, relPath);
          delete this.knownHashes[oldPath];
          if (sha) this.knownHashes[relPath] = sha;
          return true;
        }
        if (oldExists && newExists) {
          this.markRemoteEcho(oldPath, DELETED_SENTINEL);
          await this.vault.delete(oldPath);
          delete this.knownHashes[oldPath];
        }
      }
      // Fall through to upsert content at new relPath if rename source wasn't present locally
    }

    // Upsert (or rename fallback)
    let content = change.content ?? null;
    let remoteSha = change.content_sha256 ?? null;

    if (content === null) {
      // Check if our local file ALREADY has the target SHA-256 before even fetching!
      if (remoteSha) {
        const localContent = await this.vault.read(relPath);
        if (localContent !== null) {
          const localSha = await sha256Hex(localContent);
          if (localSha === remoteSha) {
            this.knownHashes[relPath] = remoteSha;
            return false;
          }
        }
      }
      const fetched = await this.api.getFile(relPath);
      content = fetched.content;
      remoteSha = fetched.content_sha256 || remoteSha;
    }

    const finalSha = remoteSha || (await sha256Hex(content));
    const localContent = await this.vault.read(relPath);
    if (localContent !== null) {
      const localSha = await sha256Hex(localContent);
      if (localSha === finalSha) {
        // Identical content already on disk: record hash and skip write to avoid echo loops
        this.knownHashes[relPath] = finalSha;
        return false;
      }
    }

    this.markRemoteEcho(relPath, finalSha);
    this.knownHashes[relPath] = finalSha;
    await this.vault.write(relPath, content);
    return true;
  }

  /* ======================== WebSocket Lifecycle ======================== */

  private connectWebSocket(): void {
    const settings = this.getSettings();
    if (this.stopped || !settings.autoSync || !settings.serverUrl.trim()) {
      return;
    }

    if (this.ws) {
      try {
        this.ws.onopen = null;
        this.ws.onmessage = null;
        this.ws.onerror = null;
        this.ws.onclose = null;
        this.ws.close();
      } catch {
        // Ignore stale socket close errors
      }
      this.ws = null;
    }

    const url = buildWsUrl(
      settings.serverUrl,
      settings.deviceName || "obsidian-device",
      this.lastSyncSeq,
      settings.bearerToken.trim()
    );

    this.setState("syncing");
    let socket: SyncWebSocketLike;
    try {
      socket = this.webSocketFactory(url);
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      this.setState("offline");
      this.scheduleReconnect();
      return;
    }

    this.ws = socket;

    socket.onopen = () => {
      this.reconnectAttempts = 0;
      this.lastError = null;
      // Send initial auth handshake frame for servers validating via frame instead of query
      this.sendFrame({
        type: "auth",
        token: settings.bearerToken.trim(),
        device: settings.deviceName || "obsidian-device",
        since: this.lastSyncSeq,
      });
      this.startPingLoop();
      this.setState("synced");
      void this.catchUp().then(() => this.flushOfflineQueue());
    };

    socket.onmessage = (event: { data: unknown }) => {
      void this.handleServerMessage(event.data);
    };

    socket.onerror = () => {
      this.lastError = "WebSocket connection error";
    };

    socket.onclose = () => {
      this.stopPingLoop();
      if (this.ws === socket) {
        this.ws = null;
      }
      if (!this.stopped) {
        this.setState("offline");
        this.scheduleReconnect();
      }
    };
  }

  /**
   * Processes an incoming server WebSocket frame (`delta`, `ack`, `alert`, `pong`, `error`).
   * Exposed as public so unit tests can drive exact protocol frames deterministically.
   */
  async handleServerMessage(rawData: unknown): Promise<void> {
    const text = typeof rawData === "string" ? rawData : String(rawData ?? "");
    if (!text) return;

    let frame: ServerWsFrame;
    try {
      frame = JSON.parse(text) as ServerWsFrame;
    } catch {
      return;
    }

    switch (frame.type) {
      case "delta": {
        await this.applyRemoteChange({
          seq: frame.seq,
          op: frame.op,
          rel_path: frame.rel_path,
          old_path: frame.old_path,
          content_sha256: frame.content_sha256,
          content: frame.content,
          actor: frame.actor,
        });
        if (frame.seq > this.lastSyncSeq) {
          this.lastSyncSeq = frame.seq;
        }
        await this.savePersistedState();
        this.emitStatus();
        break;
      }

      case "ack": {
        const inflight = frame.request_id
          ? this.inflightPushes.get(frame.request_id)
          : undefined;
        if (frame.request_id) {
          this.inflightPushes.delete(frame.request_id);
        }

        const relPath = normalizeVaultPath(frame.rel_path);
        const resolvedSha = frame.content_sha256 ?? inflight?.sha256 ?? null;
        if (resolvedSha) {
          this.knownHashes[relPath] = resolvedSha;
        } else if (inflight && inflight.sha256 === null) {
          delete this.knownHashes[relPath];
        }

        if (typeof frame.seq === "number" && frame.seq > this.lastSyncSeq) {
          this.lastSyncSeq = frame.seq;
        }

        await this.savePersistedState();

        if (frame.conflict_fork_path) {
          const forkPath = normalizeVaultPath(frame.conflict_fork_path);
          this.conflictCount += 1;
          this.notify(
            `Brain Sync Conflict on "${relPath}". Saved fork to "${forkPath}". Use "Resolve Conflict Forks" to review.`,
            10000
          );
          this.onConflictFork?.(relPath, forkPath);
          // Pull winner + conflict fork file cleanly
          void this.catchUp();
        }

        this.emitStatus();
        break;
      }

      case "alert": {
        if (typeof frame.triage_count === "number") {
          this.triageCount = frame.triage_count;
        }
        if (typeof frame.proposal_count === "number") {
          this.proposalCount = frame.proposal_count;
        }
        if (typeof frame.conflict_count === "number") {
          this.conflictCount = frame.conflict_count;
        }

        if (frame.kind === "conflict" && frame.fork_path) {
          this.notify(
            `Brain Conflict Fork created: ${frame.fork_path}`,
            8000
          );
          this.onConflictFork?.("", frame.fork_path);
        } else if (frame.message) {
          this.notify(`Brain: ${frame.message}`, 5000);
        }
        this.emitStatus();
        break;
      }

      case "error": {
        if (frame.request_id) {
          this.inflightPushes.delete(frame.request_id);
        }
        this.lastError = frame.message;
        this.notify(`Brain Sync error: ${frame.message}`, 6000);
        this.emitStatus();
        break;
      }

      case "pong":
      default:
        break;
    }
  }

  /* ======================== Helpers ======================== */

  private async flushOfflineQueue(): Promise<void> {
    if (!this.isSocketOpen() || this.offlineQueue.size === 0) return;
    const queued = Array.from(this.offlineQueue.values());
    this.offlineQueue.clear();

    for (const op of queued) {
      if (op.kind === "upsert") {
        await this.pushLocalUpsert(op.relPath);
      } else if (op.kind === "delete") {
        await this.pushLocalDelete(op.relPath);
      } else if (op.kind === "rename" && op.oldPath) {
        await this.pushLocalRename(op.oldPath, op.relPath);
      }
    }
  }

  private async refreshServerCounts(): Promise<void> {
    try {
      const health = await this.api.health();
      if (typeof health.triage_count === "number") {
        this.triageCount = health.triage_count;
      }
      if (typeof health.proposal_count === "number") {
        this.proposalCount = health.proposal_count;
      }
      if (typeof health.conflict_count === "number") {
        this.conflictCount = health.conflict_count;
      }
    } catch {
      // Non-fatal: keep last known counts
    }
  }

  private isSocketOpen(): boolean {
    return this.ws !== null && this.ws.readyState === WS_OPEN;
  }

  private sendFrame(frame: ClientWsFrame): void {
    if (!this.isSocketOpen() || !this.ws) return;
    this.ws.send(JSON.stringify(frame));
  }

  private markRemoteEcho(relPath: string, sha256: string): void {
    this.recentlyAppliedRemote.set(relPath, {
      sha256,
      expiresAt: Date.now() + this.remoteEchoTtlMs,
    });
  }

  private isRecentRemoteEcho(relPath: string, sha256: string): boolean {
    const entry = this.recentlyAppliedRemote.get(relPath);
    if (!entry) return false;
    if (Date.now() > entry.expiresAt) {
      this.recentlyAppliedRemote.delete(relPath);
      return false;
    }
    return entry.sha256 === sha256;
  }

  private scheduleReconnect(): void {
    if (this.stopped || !this.getSettings().autoSync) return;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    const delay = Math.min(30_000, 1000 * Math.pow(2, this.reconnectAttempts));
    this.reconnectAttempts = Math.min(this.reconnectAttempts + 1, 6);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connectWebSocket();
    }, delay);
  }

  private startPingLoop(): void {
    this.stopPingLoop();
    this.pingTimer = setInterval(() => {
      if (this.isSocketOpen()) {
        this.sendFrame({ type: "ping" });
      }
    }, 25_000);
  }

  private stopPingLoop(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private scheduleFallbackInterval(): void {
    if (this.fallbackIntervalTimer) {
      clearInterval(this.fallbackIntervalTimer);
      this.fallbackIntervalTimer = null;
    }
    const sec = Math.max(15, this.getSettings().syncIntervalSec || 60);
    this.fallbackIntervalTimer = setInterval(() => {
      if (!this.stopped && this.getSettings().autoSync) {
        void this.catchUp();
      }
    }, sec * 1000);
  }

  private clearTimers(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.stopPingLoop();
    if (this.fallbackIntervalTimer) {
      clearInterval(this.fallbackIntervalTimer);
      this.fallbackIntervalTimer = null;
    }
  }

  private setState(next: SyncConnectionState): void {
    this.state = next;
    this.emitStatus();
  }

  private emitStatus(): void {
    this.onStatusChange?.(this.getStatus());
  }

  private async savePersistedState(): Promise<void> {
    await this.persistState({
      lastSyncSeq: this.lastSyncSeq,
      knownHashes: { ...this.knownHashes },
    });
  }
}
