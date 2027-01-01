import { BrainApiClient, BrainApiError } from "./api";
import {
  BrainCompanionSettings,
  ClientWsFrame,
  DevicePlatform,
  DeviceSyncState,
  HubCheck,
  PendingOp,
  ServerWsFrame,
  SyncChangeRecord,
  SyncConnectionState,
  SyncStatusSnapshot,
} from "./types";
import {
  PlatformLike,
  buildWsUrl,
  conflictCopyPath,
  detectPlatform,
  generateDeviceId,
  isExcludedPath,
  makeRequestId,
  normalizeVaultPath,
  sha256Hex,
} from "./utils";

export { detectPlatform, generateDeviceId };
export type { PlatformLike };

/**
 * Minimal cross-platform vault adapter so SyncEngine stays decoupled from Obsidian's
 * runtime classes and is 100% unit-testable without mocks of Electron/Capacitor.
 */
export interface SyncVaultAdapter {
  exists(relPath: string): Promise<boolean>;
  read(relPath: string): Promise<string | null>;
  write(relPath: string, content: string): Promise<void>;
  delete(relPath: string): Promise<void>;
  trash(relPath: string): Promise<void>;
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
  pending?: PendingOp[];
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
  platform?: DevicePlatform;
  platformInfo?: PlatformLike;
  appVersion?: string;
  statusHeartbeatMs?: number;
  progressReportEveryFiles?: number;
  progressReportIntervalMs?: number;
  debounceMs?: number;
  remoteEchoTtlMs?: number;
}

const WS_OPEN = 1;
const DELETED_SENTINEL = "__BRAIN_DELETED__";

export class SyncEngine {
  private readonly vault: SyncVaultAdapter;
  private readonly api: BrainApiClient;
  private readonly getSettings: () => BrainCompanionSettings;
  private readonly persistState: (state: SyncStatePersistence) => Promise<void>;
  private readonly notify: (message: string, timeoutMs?: number) => void;
  private readonly onStatusChange?: (status: SyncStatusSnapshot) => void;
  private readonly onConflictFork?: (relPath: string, forkPath: string) => void;
  private readonly webSocketFactory: WebSocketFactory;
  private readonly platform: DevicePlatform;
  private readonly appVersion: string;
  private readonly statusHeartbeatMs: number;
  private readonly progressReportEveryFiles: number;
  private readonly progressReportIntervalMs: number;
  private readonly fallbackDeviceId: string;
  private readonly debounceMs: number;
  private readonly remoteEchoTtlMs: number;

  private lastSyncSeq: number;
  private knownHashes: Record<string, string>;
  private state: SyncConnectionState = "offline";
  private triageCount = 0;
  private proposalCount = 0;
  private conflictCount = 0;
  private lastError: string | null = null;
  private totalFilesEstimate = 0;

  private ws: SyncWebSocketLike | null = null;
  private stopped = true;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private statusHeartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private fallbackIntervalTimer: ReturnType<typeof setInterval> | null = null;
  private catchUpInFlight: Promise<void> | null = null;
  private catchUpAgain = false;
  private catchUpFailed = false;
  private applying: Promise<unknown> = Promise.resolve();
  /** The last content sent per path, to recognise it when the hub sends it back. */
  private readonly lastPushed = new Map<string, string>();
  private syncNowInFlight: Promise<{ pushed: number; pulled: number }> | null = null;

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
    { relPath: string; sha256: string | null; op: PendingOp }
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
    this.platform = options.platform ?? detectPlatform(options.platformInfo);
    this.appVersion = options.appVersion ?? "0.1.0";
    this.statusHeartbeatMs = options.statusHeartbeatMs ?? 30_000;
    this.progressReportEveryFiles = Math.max(
      1,
      options.progressReportEveryFiles ?? 5
    );
    this.progressReportIntervalMs = Math.max(
      50,
      options.progressReportIntervalMs ?? 500
    );
    this.fallbackDeviceId = generateDeviceId();
    this.debounceMs = options.debounceMs ?? 400;
    this.remoteEchoTtlMs = options.remoteEchoTtlMs ?? 5000;

    this.lastSyncSeq = Math.max(0, options.initialState.lastSyncSeq || 0);
    this.knownHashes = { ...(options.initialState.knownHashes || {}) };
    this.totalFilesEstimate = Object.keys(this.knownHashes).length;
    for (const op of options.initialState.pending ?? []) this.offlineQueue.set(op.relPath, op);
  }

  getPlatform(): DevicePlatform {
    return this.platform;
  }

  getDeviceId(): string {
    const configured = this.getSettings().deviceId?.trim();
    return configured || this.fallbackDeviceId;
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
    const prevConflictCount = this.conflictCount;
    if (counts.triageCount !== undefined) this.triageCount = counts.triageCount;
    if (counts.proposalCount !== undefined) this.proposalCount = counts.proposalCount;
    if (counts.conflictCount !== undefined) this.conflictCount = counts.conflictCount;
    this.emitStatus();
    if (
      counts.conflictCount !== undefined &&
      counts.conflictCount !== prevConflictCount &&
      this.isSocketOpen()
    ) {
      this.emitWsStatus({
        state: this.conflictCount > 0 ? "conflict" : "synced",
      });
    }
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
    this.requeueInflight();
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
   * Immediately executes a bidirectional sync (remote catch-up + local dirty flush +
   * offline queue flush + live `%` progress telemetry frames).
   * Deduplicates concurrent triggers cleanly.
   */
  async syncNow(): Promise<{ pushed: number; pulled: number }> {
    if (this.syncNowInFlight) {
      return this.syncNowInFlight;
    }
    const run = this.forceFullSync();
    this.syncNowInFlight = run;
    try {
      return await run;
    } finally {
      this.syncNowInFlight = null;
    }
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
    const files = (await this.vault.listFiles())
      .map((rawPath) => normalizeVaultPath(rawPath))
      .filter((relPath) => !isExcludedPath(relPath, settings.excludedPrefixes));

    if (files.length > 0 && this.isSocketOpen()) {
      const targetTotal = Math.max(
        this.totalFilesEstimate,
        Object.keys(this.knownHashes).length,
        files.length
      );
      this.totalFilesEstimate = targetTotal;
      let scanned = 0;
      let lastReportAt = Date.now();

      for (const relPath of files) {
        const didPush = await this.pushLocalUpsert(relPath);
        scanned += 1;
        if (didPush) {
          pushed += 1;
          const now = Date.now();
          if (
            pushed % this.progressReportEveryFiles === 0 ||
            now - lastReportAt >= this.progressReportIntervalMs
          ) {
            lastReportAt = now;
            this.emitWsStatus({
              state: "syncing",
              syncedFiles: Math.min(targetTotal, Object.keys(this.knownHashes).length),
              totalFiles: targetTotal,
              pendingOps:
                Math.max(0, files.length - scanned) +
                this.offlineQueue.size +
                this.inflightPushes.size,
            });
          }
        }
      }
    } else {
      for (const relPath of files) {
        const didPush = await this.pushLocalUpsert(relPath);
        if (didPush) pushed++;
      }
    }

    await this.flushOfflineQueue();
    await this.refreshServerCounts();

    if (this.isSocketOpen()) {
      this.setState("synced");
      const finalCount = Math.max(Object.keys(this.knownHashes).length, files.length);
      this.totalFilesEstimate = finalCount;
      this.emitWsStatus({
        state: this.conflictCount > 0 ? "conflict" : "synced",
        syncedFiles: Object.keys(this.knownHashes).length,
        totalFiles: finalCount,
        pendingOps: this.offlineQueue.size + this.inflightPushes.size,
      });
    } else if (!this.stopped && settings.autoSync) {
      this.connectWebSocket();
    }
    return { pushed, pulled };
  }

  /**
   * Pulls all missed `upsert` / `delete` / `rename` operations since `lastSyncSeq`.
   * Emits real-time incremental `status` telemetry frames over `/sync/ws` during batch catch-up.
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
        do {
          this.catchUpAgain = false;
          await this.pullPages();
        } while (this.catchUpAgain);

        this.catchUpFailed = false;
        await this.savePersistedState();
        await this.refreshServerCounts();
        this.lastError = null;
        this.setState("synced");

        const finalCount = Object.keys(this.knownHashes).length;
        this.totalFilesEstimate = finalCount;
        this.emitWsStatus({
          state: this.conflictCount > 0 ? "conflict" : "synced",
          syncedFiles: finalCount,
          totalFiles: finalCount,
          pendingOps: this.offlineQueue.size,
        });
      } catch (err) {
        this.catchUpFailed = true;
        this.lastError = err instanceof Error ? err.message : String(err);
        await this.savePersistedState();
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

  private async pullPages(): Promise<void> {
    let since = this.lastSyncSeq;
    for (;;) {
      const res = await this.api.getChanges(since);
      const changes = [...(res.changes ?? [])]
        .sort((a, b) => a.seq - b.seq)
        .filter((c) => c.seq > since);
      const excluded = this.getSettings().excludedPrefixes;
      const batchTotal = changes.length;

      if (batchTotal > 0) {
        const baselineFiles = Object.keys(this.knownHashes).length;
        const fresh = new Set(
          changes
            .filter((c) => c.op !== "delete")
            .map((c) => normalizeVaultPath(c.rel_path))
            .filter((p) => !isExcludedPath(p, excluded) && !(p in this.knownHashes))
        );
        const estimatedTotal = Math.max(batchTotal, baselineFiles + fresh.size);
        const syncedStart = Math.max(0, estimatedTotal - batchTotal);
        this.totalFilesEstimate = estimatedTotal;
        this.emitWsStatus({
          state: "syncing",
          syncedFiles: syncedStart,
          totalFiles: estimatedTotal,
          pendingOps: batchTotal + this.offlineQueue.size,
        });

        let processed = 0;
        let lastReportAt = Date.now();
        for (const change of changes) {
          try {
            await this.serial(() => this.applyRemoteChange(change));
          } catch (err) {
            // A note that no longer exists is settled by a later entry. Anything else stops here.
            if (!(err instanceof BrainApiError && err.status === 404)) throw err;
          }
          this.lastSyncSeq = Math.max(this.lastSyncSeq, change.seq);
          processed += 1;

          const now = Date.now();
          if (
            processed < batchTotal &&
            (processed % this.progressReportEveryFiles === 0 ||
              now - lastReportAt >= this.progressReportIntervalMs)
          ) {
            lastReportAt = now;
            this.emitWsStatus({
              state: "syncing",
              syncedFiles: Math.min(estimatedTotal, syncedStart + processed),
              totalFiles: estimatedTotal,
              pendingOps: batchTotal - processed + this.offlineQueue.size,
            });
          }
        }
      }

      const last = changes.length ? changes[changes.length - 1].seq : since;
      // Hubs without `has_more` cap a page at 1,000.
      const more = res.has_more ?? (changes.length >= 1000 && last < res.latest_seq);
      const next = res.next_since ?? (more ? last : Math.max(last, res.latest_seq ?? last));
      this.lastSyncSeq = Math.max(this.lastSyncSeq, next);
      if (!more || next <= since) return;
      since = next;
      await this.savePersistedState();
    }
  }

  private serial<T>(run: () => Promise<T>): Promise<T> {
    const result = this.applying.then(run);
    this.applying = result.catch(() => undefined);
    return result;
  }

  /* ======================== Check against the hub ======================== */

  /** Compares every file with the hub and says what a repair would do. Changes nothing. */
  async checkAgainstHub(): Promise<HubCheck> {
    const excluded = this.getSettings().excludedPrefixes;
    const manifest = await this.api.getManifest();
    if (!manifest.files?.length) {
      throw new Error("The hub listed no files, so nothing was compared.");
    }
    const hashes: Record<string, string> = {};
    for (const f of manifest.files) {
      const path = normalizeVaultPath(f.rel_path);
      if (!isExcludedPath(path, excluded)) hashes[path] = f.sha256;
    }
    const check: HubCheck = { missing: [], different: [], newHere: [], goneOnHub: [], hashes };
    const here = new Set<string>();
    for (const raw of await this.vault.listFiles()) {
      const path = normalizeVaultPath(raw);
      if (isExcludedPath(path, excluded)) continue;
      const content = await this.vault.read(path);
      if (content === null) continue;
      here.add(path);
      const sha = await sha256Hex(content);
      if (!(path in hashes)) {
        (this.knownHashes[path] === sha ? check.goneOnHub : check.newHere).push(path);
      } else if (hashes[path] !== sha) {
        check.different.push(path);
      }
    }
    check.missing = Object.keys(hashes).filter((p) => !here.has(p));
    return check;
  }

  async repairFromCheck(check: HubCheck): Promise<void> {
    for (const path of [...check.missing, ...check.different]) {
      // The hub still has what was last synced, so the difference is a local edit.
      if (this.knownHashes[path] === check.hashes[path] && (await this.vault.exists(path))) {
        await this.pushLocalUpsert(path);
        continue;
      }
      try {
        await this.serial(() =>
          this.applyRemoteChange({ seq: this.lastSyncSeq, op: "upsert", rel_path: path, content: null, content_sha256: check.hashes[path], actor: "hub" })
        );
      } catch (err) {
        if (!(err instanceof BrainApiError && err.status === 404)) throw err;
      }
    }
    for (const path of check.newHere) {
      delete this.knownHashes[path];
      await this.pushLocalUpsert(path);
    }
    for (const path of check.goneOnHub) {
      const content = await this.vault.read(path);
      if (content === null || (await sha256Hex(content)) !== this.knownHashes[path]) continue;
      delete this.knownHashes[path];
      this.markRemoteEcho(path, DELETED_SENTINEL);
      await this.vault.trash(path);
    }
    await this.savePersistedState();
  }

  /** Writes the local text aside before the hub's version replaces or removes it. */
  private async keepCopy(relPath: string, content: string): Promise<void> {
    const device = this.getSettings().deviceName || "obsidian-device";
    const now = new Date();
    let n = 1;
    let copy = conflictCopyPath(relPath, device, now, n);
    while (await this.vault.exists(copy)) copy = conflictCopyPath(relPath, device, now, ++n);
    await this.vault.write(copy, content);
    this.notify(`Brain Sync kept your version of "${relPath}" in "${copy}".`, 10000);
    this.onConflictFork?.(relPath, copy);
    this.scheduleLocalOp(copy, "upsert");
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
      await this.queue({ kind: "upsert", relPath });
      return false;
    }

    const requestId = makeRequestId();
    this.lastPushed.set(relPath, contentSha);
    this.inflightPushes.set(requestId, { relPath, sha256: contentSha, op: { kind: "upsert", relPath } });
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
      await this.queue({ kind: "delete", relPath });
      return false;
    }

    const requestId = makeRequestId();
    this.inflightPushes.set(requestId, { relPath, sha256: null, op: { kind: "delete", relPath } });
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
      await this.queue({ kind: "rename", relPath: newPath, oldPath });
      return false;
    }

    const requestId = makeRequestId();
    this.inflightPushes.set(requestId, {
      relPath: newPath,
      sha256: contentSha ?? baseSha,
      op: { kind: "rename", relPath: newPath, oldPath },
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
      if (!(await this.vault.exists(relPath))) {
        delete this.knownHashes[relPath];
        return false;
      }
      const local = await this.vault.read(relPath);
      if (local !== null && (await this.isUnsynced(relPath, local))) {
        // Never synced under this name: a new note of this device, not the deleted one.
        if (!(relPath in this.knownHashes)) return false;
        await this.keepCopy(relPath, local);
      }
      delete this.knownHashes[relPath];
      this.lastPushed.delete(relPath);
      this.markRemoteEcho(relPath, DELETED_SENTINEL);
      await this.vault.delete(relPath);
      return true;
    }

    if (change.op === "rename") {
      const oldPath = change.old_path ? normalizeVaultPath(change.old_path) : "";
      if (oldPath && !isExcludedPath(oldPath, excluded) && (await this.vault.exists(oldPath))) {
        if (!(await this.vault.exists(relPath))) {
          // The local text moves along, and the upsert below decides about its content.
          this.markRemoteEcho(oldPath, DELETED_SENTINEL);
          if (change.content_sha256) this.markRemoteEcho(relPath, change.content_sha256);
          await this.vault.rename(oldPath, relPath);
          if (oldPath in this.knownHashes) this.knownHashes[relPath] = this.knownHashes[oldPath];
          delete this.knownHashes[oldPath];
        } else {
          await this.applyRemoteChange({ ...change, op: "delete", rel_path: oldPath });
        }
      }
    }

    // Upsert (also the second half of a rename)
    let content = change.content ?? null;
    if (content === null) {
      const remoteSha = change.content_sha256 ?? null;
      if (remoteSha) {
        const localContent = await this.vault.read(relPath);
        if (localContent !== null && (await sha256Hex(localContent)) === remoteSha) {
          this.knownHashes[relPath] = remoteSha;
          return false;
        }
      }
      content = (await this.api.getFile(relPath)).content;
    }

    const finalSha = await sha256Hex(content);
    const localContent = await this.vault.read(relPath);
    if (localContent !== null) {
      const localSha = await sha256Hex(localContent);
      // Identical, or nothing this device has not seen: a local edit then waits to be sent.
      if (
        localSha === finalSha ||
        this.knownHashes[relPath] === finalSha ||
        this.lastPushed.get(relPath) === finalSha
      ) {
        this.knownHashes[relPath] = finalSha;
        return false;
      }
      if (await this.isUnsynced(relPath, localContent)) await this.keepCopy(relPath, localContent);
    }

    this.markRemoteEcho(relPath, finalSha);
    this.knownHashes[relPath] = finalSha;
    this.lastPushed.delete(relPath);
    await this.vault.write(relPath, content);
    return true;
  }

  private async isUnsynced(relPath: string, content: string): Promise<boolean> {
    const sha = await sha256Hex(content);
    return this.knownHashes[relPath] !== sha && this.lastPushed.get(relPath) !== sha;
  }

  /** The hub stored something else than was sent: a new note id, or the other side of a conflict. */
  private async takeHubVersion(relPath: string, sentSha: string): Promise<void> {
    const local = await this.vault.read(relPath);
    if (local === null || (await sha256Hex(local)) !== sentSha) {
      // Typed on since. Keep the old position so the catch-up makes a copy first.
      this.knownHashes[relPath] = sentSha;
      return;
    }
    try {
      const file = await this.api.getFile(relPath);
      const sha = await sha256Hex(file.content);
      this.markRemoteEcho(relPath, sha);
      this.knownHashes[relPath] = sha;
      await this.vault.write(relPath, file.content);
    } catch {
      this.knownHashes[relPath] = sentSha;
    }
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
      this.lastSyncSeq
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
      // Send initial auth handshake frame (includes device_id & platform for v2 telemetry)
      this.sendFrame({
        type: "auth",
        token: settings.bearerToken.trim(),
        device: settings.deviceName || "obsidian-device",
        since: this.lastSyncSeq,
        live_only: true,
        device_id: this.getDeviceId(),
        platform: this.platform,
      });
      this.emitWsStatus({
        state: this.conflictCount > 0 ? "conflict" : "syncing",
      });
      this.startPingLoop();
      this.startStatusHeartbeatLoop();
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
      this.stopStatusHeartbeatLoop();
      if (this.ws === socket) {
        this.ws = null;
      }
      this.requeueInflight();
      void this.savePersistedState();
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
        // While behind, only the paged catch-up may move the position.
        if (this.catchUpInFlight || this.catchUpFailed) {
          this.catchUpAgain = true;
          void this.catchUp();
          break;
        }
        try {
          await this.serial(() =>
            this.applyRemoteChange({
              seq: frame.seq,
              op: frame.op,
              rel_path: frame.rel_path,
              old_path: frame.old_path,
              content_sha256: frame.content_sha256,
              content: frame.content,
              actor: frame.actor,
            })
          );
        } catch {
          this.catchUpFailed = true;
          void this.catchUp();
          break;
        }
        if (frame.seq > this.lastSyncSeq) {
          this.lastSyncSeq = frame.seq;
        }
        await this.savePersistedState();
        this.totalFilesEstimate = Math.max(
          this.totalFilesEstimate,
          Object.keys(this.knownHashes).length
        );
        this.emitStatus();
        this.emitWsStatus({
          state: this.conflictCount > 0 ? "conflict" : "synced",
        });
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

        const sent = inflight?.sha256;
        if (sent && (frame.conflict_fork_path || (frame.content_sha256 && frame.content_sha256 !== sent))) {
          await this.serial(() => this.takeHubVersion(relPath, sent));
        }

        await this.savePersistedState();
        this.totalFilesEstimate = Math.max(
          this.totalFilesEstimate,
          Object.keys(this.knownHashes).length
        );

        if (frame.conflict_fork_path) {
          const forkPath = normalizeVaultPath(frame.conflict_fork_path);
          this.conflictCount += 1;
          this.notify(
            `Brain Sync Conflict on "${relPath}". Saved fork to "${forkPath}". Use "Resolve Conflict Forks" to review.`,
            10000
          );
          this.onConflictFork?.(relPath, forkPath);
          this.emitWsStatus({ state: "conflict" });
          // Pull winner + conflict fork file cleanly
          void this.catchUp();
        } else if (this.inflightPushes.size === 0 && this.offlineQueue.size === 0) {
          this.emitWsStatus({
            state: this.conflictCount > 0 ? "conflict" : "synced",
            pendingOps: 0,
          });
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

        if (frame.kind === "conflict") {
          if (this.conflictCount === 0) {
            this.conflictCount = 1;
          }
          if (frame.fork_path) {
            this.notify(
              `Brain Conflict Fork created: ${frame.fork_path}`,
              8000
            );
            this.onConflictFork?.("", frame.fork_path);
          } else if (frame.message) {
            this.notify(`Brain: ${frame.message}`, 6000);
          }
          this.emitWsStatus({ state: "conflict" });
        } else if (frame.kind === "status") {
          // Server auth/initial status acknowledgement
          this.emitWsStatus({
            state:
              this.conflictCount > 0
                ? "conflict"
                : this.state === "syncing"
                  ? "syncing"
                  : "synced",
          });
        } else if (frame.message) {
          this.notify(`Brain: ${frame.message}`, 5000);
        }
        this.emitStatus();
        break;
      }

      case "sync_now": {
        const target =
          typeof frame.target_device_id === "string"
            ? frame.target_device_id.trim()
            : "";
        const myDeviceId = this.getDeviceId();
        if (!target || target === myDeviceId) {
          await this.syncNow();
        }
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
        // A note that is back since it was queued is sent, never deleted on the hub.
        if (await this.vault.exists(op.relPath)) await this.pushLocalUpsert(op.relPath);
        else await this.pushLocalDelete(op.relPath);
      } else if (op.kind === "rename" && op.oldPath) {
        await this.pushLocalRename(op.oldPath, op.relPath);
      }
    }
    await this.savePersistedState();
  }

  /** No answer will come on a closed socket, so what was sent and not confirmed is sent again. */
  private requeueInflight(): void {
    for (const { op } of this.inflightPushes.values()) {
      if (!this.offlineQueue.has(op.relPath)) this.offlineQueue.set(op.relPath, op);
    }
    this.inflightPushes.clear();
  }

  private async queue(op: PendingOp): Promise<void> {
    this.offlineQueue.set(op.relPath, op);
    await this.savePersistedState();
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

  /**
   * Builds a v2 ADR-0014 telemetry `status` WebSocket frame aligned 1:1 with `braind`.
   */
  buildStatusFrame(overrides?: {
    state?: DeviceSyncState;
    syncedFiles?: number;
    totalFiles?: number;
    pendingOps?: number;
    lastSyncSeq?: number;
  }): Extract<ClientWsFrame, { type: "status" }> {
    const settings = this.getSettings();
    const knownCount = Object.keys(this.knownHashes).length;
    const syncedFiles = overrides?.syncedFiles ?? knownCount;
    const totalFiles =
      overrides?.totalFiles ?? Math.max(this.totalFilesEstimate, knownCount, syncedFiles);
    const pendingOps =
      overrides?.pendingOps ?? this.offlineQueue.size + this.inflightPushes.size;
    const defaultState: DeviceSyncState =
      this.conflictCount > 0
        ? "conflict"
        : this.state === "syncing"
          ? "syncing"
          : this.state === "offline"
            ? "offline"
            : "synced";

    return {
      type: "status",
      device_id: this.getDeviceId(),
      device_name: settings.deviceName || "obsidian-device",
      platform: this.platform,
      last_sync_seq: overrides?.lastSyncSeq ?? this.lastSyncSeq,
      synced_files: syncedFiles,
      total_files: totalFiles,
      pending_ops: pendingOps,
      state: overrides?.state ?? defaultState,
      app_version: this.appVersion,
      last_error: this.lastError ?? "",
    };
  }

  emitWsStatus(overrides?: {
    state?: DeviceSyncState;
    syncedFiles?: number;
    totalFiles?: number;
    pendingOps?: number;
    lastSyncSeq?: number;
  }): void {
    if (!this.isSocketOpen()) return;
    this.sendFrame(this.buildStatusFrame(overrides));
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
    // Up to five minutes, spread out so devices do not all return in the same second.
    const base = Math.min(300_000, 1000 * Math.pow(2, this.reconnectAttempts));
    const delay = base * (0.8 + Math.random() * 0.4);
    this.reconnectAttempts = Math.min(this.reconnectAttempts + 1, 9);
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

  private startStatusHeartbeatLoop(): void {
    this.stopStatusHeartbeatLoop();
    this.statusHeartbeatTimer = setInterval(() => {
      if (this.isSocketOpen()) {
        this.emitWsStatus();
      }
    }, this.statusHeartbeatMs);
  }

  private stopStatusHeartbeatLoop(): void {
    if (this.statusHeartbeatTimer) {
      clearInterval(this.statusHeartbeatTimer);
      this.statusHeartbeatTimer = null;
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
    this.stopStatusHeartbeatLoop();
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
      pending: [...this.offlineQueue.values(), ...[...this.inflightPushes.values()].map((p) => p.op)],
    });
  }
}
