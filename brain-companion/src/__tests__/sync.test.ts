import { describe, expect, it, vi } from "vitest";
import { BrainApiClient, HttpRequestOptions, HttpResponse } from "../api";
import {
  SyncEngine,
  SyncStatePersistence,
  SyncVaultAdapter,
  SyncWebSocketLike,
  detectPlatform,
  generateDeviceId,
} from "../sync";
import {
  BrainCompanionSettings,
  DEFAULT_EXCLUDED_PREFIXES,
  DevicePlatform,
  SyncChangeRecord,
  SyncChangesResponse,
  SyncStatusSnapshot,
} from "../types";
import {
  buildWsUrl,
  classifyDiffLine,
  extractFrontmatterId,
  formatPlatformLabel,
  formatRelativeTime,
  formatStatusBarText,
  isExcludedPath,
  parseConflictForkPath,
  sha256Hex,
} from "../utils";

class MemoryVault implements SyncVaultAdapter {
  readonly files = new Map<string, string>();
  writeCalls = 0;
  deleteCalls = 0;
  renameCalls = 0;

  async exists(relPath: string): Promise<boolean> {
    return this.files.has(relPath);
  }

  async read(relPath: string): Promise<string | null> {
    return this.files.get(relPath) ?? null;
  }

  async write(relPath: string, content: string): Promise<void> {
    this.writeCalls += 1;
    this.files.set(relPath, content);
  }

  async delete(relPath: string): Promise<void> {
    this.deleteCalls += 1;
    this.files.delete(relPath);
  }

  readonly trashed: string[] = [];

  async trash(relPath: string): Promise<void> {
    this.trashed.push(relPath);
    this.files.delete(relPath);
  }

  async rename(oldPath: string, newPath: string): Promise<void> {
    this.renameCalls += 1;
    const content = this.files.get(oldPath);
    if (content !== undefined) {
      this.files.delete(oldPath);
      this.files.set(newPath, content);
    }
  }

  async listFiles(): Promise<string[]> {
    return Array.from(this.files.keys());
  }
}

class FakeWebSocket implements SyncWebSocketLike {
  readyState = 0; // CONNECTING
  readonly sent: string[] = [];
  onopen: ((ev?: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror: ((ev?: unknown) => void) | null = null;
  onclose: ((ev?: { code?: number; reason?: string }) => void) | null = null;

  constructor(public readonly url: string) {}

  open(): void {
    this.readyState = 1; // OPEN
    this.onopen?.();
  }

  send(data: string): void {
    this.sent.push(data);
  }

  emitServerFrame(frame: unknown): void {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }

  close(): void {
    this.readyState = 3; // CLOSED
    this.onclose?.({ code: 1000 });
  }

  sentFrames(): Record<string, unknown>[] {
    return this.sent.map((raw) => JSON.parse(raw) as Record<string, unknown>);
  }
}

function makeSettings(
  overrides: Partial<BrainCompanionSettings> = {}
): BrainCompanionSettings {
  return {
    serverUrl: "https://brain-vps.tailnet.ts.net:8787",
    bearerToken: "test-companion-token",
    deviceId: "11111111-2222-4333-8444-555555555555",
    deviceName: "macbook-test",
    autoSync: true,
    syncIntervalSec: 60,
    excludedPrefixes: [...DEFAULT_EXCLUDED_PREFIXES],
    ...overrides,
  };
}

function makeHarness(opts: {
  initialState?: SyncStatePersistence;
  settings?: Partial<BrainCompanionSettings>;
  changesResponse?: { latest_seq: number; changes: SyncChangeRecord[] };
  pages?: (since: number) => SyncChangesResponse;
  manifest?: { seq: number; files: { rel_path: string; sha256: string }[] };
  remoteFiles?: Record<string, string>;
  health?: Record<string, unknown>;
  platform?: DevicePlatform;
  appVersion?: string;
  statusHeartbeatMs?: number;
  progressReportEveryFiles?: number;
  progressReportIntervalMs?: number;
} = {}) {
  const vault = new MemoryVault();
  const settings = makeSettings(opts.settings);
  const sockets: FakeWebSocket[] = [];
  const notifications: string[] = [];
  const conflicts: Array<{ relPath: string; forkPath: string }> = [];
  const persistedSnapshots: SyncStatePersistence[] = [];
  const statuses: SyncStatusSnapshot[] = [];

  const transport = vi.fn(
    async (req: HttpRequestOptions): Promise<HttpResponse> => {
      const url = new URL(req.url);
      if (url.pathname === "/api/health") {
        const body = opts.health ?? {
          status: "ok",
          sync_seq: opts.changesResponse?.latest_seq ?? 0,
          triage_count: 0,
          proposal_count: 0,
          conflict_count: 0,
        };
        return { status: 200, text: JSON.stringify(body), json: body };
      }
      if (url.pathname === "/sync/changes") {
        const body =
          opts.pages?.(Number(url.searchParams.get("since") ?? 0)) ??
          opts.changesResponse ?? { latest_seq: 0, changes: [] };
        return { status: 200, text: JSON.stringify(body), json: body };
      }
      if (url.pathname === "/sync/manifest" && opts.manifest) {
        return { status: 200, text: JSON.stringify(opts.manifest), json: opts.manifest };
      }
      if (url.pathname === "/sync/file") {
        const filePath = url.searchParams.get("path") ?? "";
        const content = opts.remoteFiles?.[filePath];
        if (content === undefined) {
          return { status: 404, text: "not found", json: null };
        }
        const sha = await sha256Hex(content);
        const body = {
          rel_path: filePath,
          content,
          content_sha256: sha,
        };
        return { status: 200, text: JSON.stringify(body), json: body };
      }
      return { status: 404, text: "not found", json: null };
    }
  );

  const api = new BrainApiClient(() => settings, transport);

  const engine = new SyncEngine({
    vault,
    api,
    getSettings: () => settings,
    initialState: opts.initialState ?? { lastSyncSeq: 0, knownHashes: {} },
    persistState: async (state) => {
      persistedSnapshots.push({
        lastSyncSeq: state.lastSyncSeq,
        knownHashes: { ...state.knownHashes },
        pending: state.pending,
      });
    },
    notify: (msg) => notifications.push(msg),
    onStatusChange: (s) => statuses.push(s),
    onConflictFork: (relPath, forkPath) => conflicts.push({ relPath, forkPath }),
    webSocketFactory: (url) => {
      const sock = new FakeWebSocket(url);
      sockets.push(sock);
      return sock;
    },
    platform: opts.platform ?? "macos",
    appVersion: opts.appVersion ?? "0.1.0",
    statusHeartbeatMs: opts.statusHeartbeatMs ?? 30_000,
    progressReportEveryFiles: opts.progressReportEveryFiles ?? 5,
    progressReportIntervalMs: opts.progressReportIntervalMs ?? 500,
    debounceMs: 10,
    remoteEchoTtlMs: 100,
  });

  return {
    vault,
    settings,
    sockets,
    notifications,
    conflicts,
    persistedSnapshots,
    statuses,
    transport,
    api,
    engine,
  };
}

describe("Web Crypto SHA-256 & utility helpers", () => {
  it("computes standard SHA-256 hex digest using Web Crypto API", async () => {
    const hash = await sha256Hex("hello");
    expect(hash).toBe(
      "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824"
    );
  });

  it("builds mobile-safe wss:// URL with device, since, and no token in the address", () => {
    const url = buildWsUrl(
      "https://brain-vps.tailnet.ts.net:8787/",
      "iphone-16",
      142
    );
    expect(url).toBe(
      "wss://brain-vps.tailnet.ts.net:8787/sync/ws?device=iphone-16&since=142"
    );
  });

  it("extracts frontmatter UUIDv7 id, parses conflict fork path, classifies diff, and formats status bar", () => {
    const md = `---\nid: 019b8f2a-4c1d-7a2e-9b10-3f8a1c2d4e5f\ntitle: "Test"\n---\nBody`;
    expect(extractFrontmatterId(md)).toBe(
      "019b8f2a-4c1d-7a2e-9b10-3f8a1c2d4e5f"
    );

    const parsed = parseConflictForkPath(
      "_system/_conflicts/tailscale.2026-12-06T12-30-00Z.human-iphone.conflict.md"
    );
    expect(parsed.slug).toBe("tailscale");
    expect(parsed.timestamp).toBe("2026-12-06T12-30-00Z");
    expect(parsed.losingActor).toBe("human-iphone");

    expect(classifyDiffLine("@@ -1,3 +1,4 @@")).toBe("hunk");
    expect(classifyDiffLine("+added line")).toBe("add");
    expect(classifyDiffLine("-removed line")).toBe("del");
    expect(classifyDiffLine("--- a/note.md")).toBe("meta");
    expect(classifyDiffLine(" unchanged")).toBe("ctx");

    expect(
      formatStatusBarText({
        state: "synced",
        lastSyncSeq: 142,
        triageCount: 2,
        proposalCount: 1,
        conflictCount: 0,
        lastError: null,
      })
    ).toBe("Brain: Synced #142 · 2 Triage · 1 Proposal");
  });
});

describe("Excluded vault-only path filtering", () => {
  it("hard-blocks Keys/, Finance/, .obsidian/, .trash/, .git/, secrets, and custom prefixes", () => {
    const prefixes = ["Keys/", "Finance/", "ScratchPrivate/"];
    expect(isExcludedPath("Keys/aws-root.md", prefixes)).toBe(true);
    expect(isExcludedPath("Notes/Keys/ssh-keys.md", prefixes)).toBe(true);
    expect(isExcludedPath("Finance/bank-accounts.md", prefixes)).toBe(true);
    expect(isExcludedPath("Notes/Finance/tax-2026.md", prefixes)).toBe(true);
    expect(isExcludedPath(".obsidian/workspace.json", prefixes)).toBe(true);
    expect(isExcludedPath(".trash/old-note.md", prefixes)).toBe(true);
    expect(isExcludedPath(".git/HEAD", prefixes)).toBe(true);
    expect(isExcludedPath("30-Knowledge/Dev/.env", prefixes)).toBe(true);
    expect(isExcludedPath("30-Knowledge/Dev/origin.key", prefixes)).toBe(true);
    expect(isExcludedPath("ScratchPrivate/draft.md", prefixes)).toBe(true);

    // Allowed canonical vault paths
    expect(isExcludedPath("00-Inbox/new-idea.md", prefixes)).toBe(false);
    expect(isExcludedPath("30-Knowledge/Dev/tailscale.md", prefixes)).toBe(false);
    expect(isExcludedPath("60-Canvases/Knowledge Tree.canvas", prefixes)).toBe(false);
    expect(
      isExcludedPath("_system/_conflicts/note.2026-12-06T12-00-00Z.agent.conflict.md", prefixes)
    ).toBe(false);
  });

  it("never pushes local edits or applies remote deltas for excluded vault-only paths", async () => {
    const h = makeHarness();
    await h.engine.start();
    h.sockets[0].open();

    await h.vault.write("Keys/api.md", "sk-secret-key-123");
    await h.vault.write("Finance/bank.md", "account 9999");

    const pushedKeys = await h.engine.pushLocalUpsert("Keys/api.md");
    const pushedFinance = await h.engine.pushLocalUpsert("Finance/bank.md");
    expect(pushedKeys).toBe(false);
    expect(pushedFinance).toBe(false);

    const pushFrames = h.sockets[0]
      .sentFrames()
      .filter((f) => f.type === "push");
    expect(pushFrames).toHaveLength(0);

    // Also block remote writes attempting to write into Keys/
    const applied = await h.engine.applyRemoteChange({
      seq: 50,
      op: "upsert",
      rel_path: "Keys/injected.md",
      content: "should-never-land",
      actor: "web",
    });
    expect(applied).toBe(false);
    expect(await h.vault.exists("Keys/injected.md")).toBe(false);

    h.engine.stop();
  });
});

describe("SHA-256 echo-loop prevention", () => {
  it("never echoes back a remote delta write as a local push, even after TTL expires", async () => {
    const h = makeHarness();
    await h.engine.start();
    const sock = h.sockets[0];
    sock.open();

    const remoteBody = "# Tailscale Mesh\nSynced from VPS.";
    const remoteSha = await sha256Hex(remoteBody);

    // 1. Server sends live delta
    await h.engine.handleServerMessage(
      JSON.stringify({
        type: "delta",
        seq: 42,
        op: "upsert",
        rel_path: "30-Knowledge/Dev/tailscale.md",
        content_sha256: remoteSha,
        content: remoteBody,
        actor: "human:iphone",
      })
    );

    expect(await h.vault.read("30-Knowledge/Dev/tailscale.md")).toBe(remoteBody);
    expect(h.engine.getLastSyncSeq()).toBe(42);
    expect(h.engine.getKnownHash("30-Knowledge/Dev/tailscale.md")).toBe(remoteSha);

    // 2. Obsidian fires local modify event immediately for the remote write -> MUST NOT push!
    const immediateEcho = await h.engine.pushLocalUpsert(
      "30-Knowledge/Dev/tailscale.md"
    );
    expect(immediateEcho).toBe(false);

    // 3. Even after echo TTL expires, identical SHA-256 in knownHashes MUST still prevent push!
    await new Promise((r) => setTimeout(r, 120));
    const lateEcho = await h.engine.pushLocalUpsert(
      "30-Knowledge/Dev/tailscale.md"
    );
    expect(lateEcho).toBe(false);

    expect(sock.sentFrames().filter((f) => f.type === "push")).toHaveLength(0);

    // 4. Incoming remote delta with identical SHA-256 MUST NOT rewrite disk (zero FS churn)
    const writesBefore = h.vault.writeCalls;
    const rewrote = await h.engine.applyRemoteChange({
      seq: 43,
      op: "upsert",
      rel_path: "30-Knowledge/Dev/tailscale.md",
      content_sha256: remoteSha,
      content: remoteBody,
      actor: "human:iphone",
    });
    expect(rewrote).toBe(false);
    expect(h.vault.writeCalls).toBe(writesBefore);

    // 5. Genuine user edit with new content DOES push with accurate base_sha256
    const editedBody = remoteBody + "\nAdded locally on Mac.";
    const editedSha = await sha256Hex(editedBody);
    await h.vault.write("30-Knowledge/Dev/tailscale.md", editedBody);

    const didPush = await h.engine.pushLocalUpsert(
      "30-Knowledge/Dev/tailscale.md"
    );
    expect(didPush).toBe(true);

    const pushFrames = sock.sentFrames().filter((f) => f.type === "push");
    expect(pushFrames).toHaveLength(1);
    expect(pushFrames[0]).toMatchObject({
      type: "push",
      rel_path: "30-Knowledge/Dev/tailscale.md",
      base_sha256: remoteSha,
      content_sha256: editedSha,
      content: editedBody,
      device: "macbook-test",
    });

    h.engine.stop();
  });
});

describe("Offline sync_seq cursor progression & mobile wake-up catch-up", () => {
  it("applies missed upsert, rename, and delete operations in seq order and persists cursor", async () => {
    const initialBody = "Original inbox draft";
    const initialSha = await sha256Hex(initialBody);
    const updatedBody = "Updated evergreen note";
    const updatedSha = await sha256Hex(updatedBody);

    const h = makeHarness({
      initialState: {
        lastSyncSeq: 10,
        knownHashes: {
          "00-Inbox/draft.md": initialSha,
          "00-Inbox/obsolete.md": "deadbeef",
        },
      },
      changesResponse: {
        latest_seq: 14,
        changes: [
          // Duplicate older seq should be skipped
          {
            seq: 9,
            op: "upsert",
            rel_path: "00-Inbox/stale.md",
            content: "should be ignored",
            actor: "web",
          },
          // Out-of-order array should still be applied sorted by seq
          {
            seq: 13,
            op: "delete",
            rel_path: "00-Inbox/obsolete.md",
            actor: "human:iphone",
          },
          {
            seq: 11,
            op: "rename",
            old_path: "00-Inbox/draft.md",
            rel_path: "30-Knowledge/Dev/draft.md",
            content_sha256: initialSha,
            actor: "jev",
          },
          {
            seq: 12,
            op: "upsert",
            rel_path: "30-Knowledge/Dev/new-note.md",
            content_sha256: updatedSha,
            // No inline content -> must fetch from GET /sync/file
            actor: "agent:hermes",
          },
        ],
      },
      remoteFiles: {
        "30-Knowledge/Dev/new-note.md": updatedBody,
      },
    });

    // Seed local files that existed prior to offline period
    await h.vault.write("00-Inbox/draft.md", initialBody);
    await h.vault.write("00-Inbox/obsolete.md", "delete me");

    await h.engine.catchUp();

    expect(h.engine.getLastSyncSeq()).toBe(14);
    expect(await h.vault.exists("00-Inbox/stale.md")).toBe(false);
    expect(await h.vault.exists("00-Inbox/draft.md")).toBe(false);
    expect(await h.vault.read("30-Knowledge/Dev/draft.md")).toBe(initialBody);
    expect(await h.vault.read("30-Knowledge/Dev/new-note.md")).toBe(updatedBody);
    expect(await h.vault.exists("00-Inbox/obsolete.md")).toBe(false);

    // Verify persisted state progressed cleanly to #14
    const lastSaved = h.persistedSnapshots[h.persistedSnapshots.length - 1];
    expect(lastSaved.lastSyncSeq).toBe(14);
    expect(lastSaved.knownHashes["30-Knowledge/Dev/draft.md"]).toBe(initialSha);
    expect(lastSaved.knownHashes["30-Knowledge/Dev/new-note.md"]).toBe(updatedSha);
    expect(lastSaved.knownHashes["00-Inbox/obsolete.md"]).toBeUndefined();

    h.engine.stop();
  });

  it("sends a delete made offline after Obsidian was closed, unless the note came back", async () => {
    const first = makeHarness({ initialState: { lastSyncSeq: 0, knownHashes: { "a.md": "x", "b.md": "y" } } });
    await first.engine.pushLocalDelete("a.md");
    await first.engine.pushLocalDelete("b.md");
    const saved = first.persistedSnapshots[first.persistedSnapshots.length - 1];
    expect(saved.pending?.map((p) => p.relPath)).toEqual(["a.md", "b.md"]);

    const h = makeHarness({ initialState: saved });
    await h.vault.write("b.md", "restored");
    await h.engine.start();
    h.sockets[0].open();
    await new Promise((r) => setTimeout(r, 20));

    const sent = h.sockets[0].sentFrames().filter((f) => f.type === "delete" || f.type === "push");
    expect(sent.map((f) => [f.type, f.rel_path])).toEqual([["delete", "a.md"], ["push", "b.md"]]);
    h.engine.stop();
    // Not confirmed, so it is still waiting.
    await new Promise((r) => setTimeout(r, 0));
    expect(h.engine.buildStatusFrame().pending_ops).toBe(2);
  });

  it("queues local edits while offline and flushes them when WebSocket reconnects", async () => {
    const h = makeHarness();
    await h.vault.write("00-Inbox/offline-note.md", "Written on airplane mode");

    // Socket not open yet -> queued offline
    const pushedOffline = await h.engine.pushLocalUpsert(
      "00-Inbox/offline-note.md"
    );
    expect(pushedOffline).toBe(false);

    // Connect and open WebSocket -> auth frame + catchUp + flushOfflineQueue
    await h.engine.start();
    h.sockets[0].open();

    // Allow microtasks/promises from onopen catchUp().then(flushOfflineQueue) to complete
    await new Promise((r) => setTimeout(r, 20));

    const frames = h.sockets[0].sentFrames();
    expect(frames.some((f) => f.type === "auth")).toBe(true);
    const pushes = frames.filter((f) => f.type === "push");
    expect(pushes).toHaveLength(1);
    expect(pushes[0].rel_path).toBe("00-Inbox/offline-note.md");

    h.engine.stop();
  });
});

describe("Conflict fork notification handling", () => {
  it("notifies user, updates conflict count, and triggers catch-up on ack with conflict_fork_path", async () => {
    const winnerBody = "# Winner revision from Mac";
    const winnerSha = await sha256Hex(winnerBody);
    const forkPath =
      "_system/_conflicts/idea.2026-12-06T12-30-00Z.human-iphone.conflict.md";
    const forkBody = "# Losing revision from iPhone";

    const h = makeHarness({
      health: {
        status: "ok",
        sync_seq: 101,
        triage_count: 0,
        proposal_count: 0,
        conflict_count: 1,
      },
      changesResponse: {
        latest_seq: 101,
        changes: [
          {
            seq: 101,
            op: "upsert",
            rel_path: forkPath,
            content: forkBody,
            actor: "human:iphone",
          },
        ],
      },
    });

    await h.engine.start();
    const sock = h.sockets[0];
    sock.open();

    // Local device edits and pushes
    await h.vault.write("00-Inbox/idea.md", forkBody);
    await h.engine.pushLocalUpsert("00-Inbox/idea.md");
    const pushFrame = sock
      .sentFrames()
      .find((f) => f.type === "push") as Record<string, string>;
    expect(pushFrame).toBeDefined();

    // Server detects base_sha256 collision and returns ack with conflict_fork_path
    await h.engine.handleServerMessage(
      JSON.stringify({
        type: "ack",
        request_id: pushFrame.request_id,
        seq: 100,
        rel_path: "00-Inbox/idea.md",
        content_sha256: winnerSha,
        conflict_fork_path: forkPath,
      })
    );

    // Allow catch-up triggered by conflict ack to finish
    await new Promise((r) => setTimeout(r, 20));

    expect(h.conflicts).toEqual([
      { relPath: "00-Inbox/idea.md", forkPath },
    ]);
    expect(
      h.notifications.some(
        (m) => m.includes("00-Inbox/idea.md") && m.includes(forkPath)
      )
    ).toBe(true);
    expect(h.engine.getStatus().conflictCount).toBe(1);
    expect(await h.vault.read(forkPath)).toBe(forkBody);
    expect(h.engine.getLastSyncSeq()).toBe(101);

    h.engine.stop();
  });
});

describe("Debounced vault events, live alert badges & REST API client", () => {
  it("coalesces rapid onVaultModify bursts into a single push frame", async () => {
    const h = makeHarness();
    await h.engine.start();
    const sock = h.sockets[0];
    sock.open();

    await h.vault.write("00-Inbox/burst.md", "v1");
    h.engine.onVaultModify("00-Inbox/burst.md");
    await h.vault.write("00-Inbox/burst.md", "v2");
    h.engine.onVaultModify("00-Inbox/burst.md");
    await h.vault.write("00-Inbox/burst.md", "v3-final");
    h.engine.onVaultModify("00-Inbox/burst.md");

    // Wait slightly longer than debounceMs (10ms in test harness)
    await new Promise((r) => setTimeout(r, 35));

    const pushes = sock.sentFrames().filter((f) => f.type === "push");
    expect(pushes).toHaveLength(1);
    expect(pushes[0].content).toBe("v3-final");

    h.engine.stop();
  });

  it("updates triage/proposal/conflict status counts from live WS alert frames", async () => {
    const h = makeHarness();
    await h.engine.start();
    h.sockets[0].open();

    await h.engine.handleServerMessage(
      JSON.stringify({
        type: "alert",
        kind: "triage",
        message: "1 new note queued for Jev triage",
        triage_count: 2,
        proposal_count: 1,
        conflict_count: 0,
      })
    );

    const status = h.engine.getStatus();
    expect(status.triageCount).toBe(2);
    expect(status.proposalCount).toBe(1);
    expect(formatStatusBarText(status)).toContain("2 Triage · 1 Proposal");
    expect(
      h.notifications.some((n) => n.includes("1 new note queued for Jev triage"))
    ).toBe(true);

    h.engine.stop();
  });

  it("sends Bearer auth headers on Jev classify, triage, proposals, conflicts, and tree rebuild API calls", async () => {
    const calls: HttpRequestOptions[] = [];
    const api = new BrainApiClient(
      () => makeSettings(),
      async (req): Promise<HttpResponse> => {
        calls.push(req);
        if (req.url.includes("/api/plugin/jev/classify/")) {
          const body = {
            note_id: "019b-test",
            suggested_path: "engineering/infra",
            confidence: 0.91,
            sensitive_prob: 0.01,
            public_prob: 0.4,
            auto_filed: true,
            top_candidates: [
              { label: "engineering/infra", probability: 0.91 },
              { label: "engineering/backend", probability: 0.06 },
              { label: "skills/engineering", probability: 0.03 },
            ],
          };
          return { status: 200, text: JSON.stringify(body), json: body };
        }
        return { status: 200, text: JSON.stringify({ ok: true }), json: { ok: true } };
      }
    );

    const classified = await api.classifyNote("019b-test", "00-Inbox/test.md");
    expect(classified.suggested_path).toBe("engineering/infra");
    expect(classified.top_candidates).toHaveLength(3);

    await api.decideTriage(7, "override", "engineering/backend", false);
    await api.decideProposal("prop-1", "approve");
    await api.resolveConflict(3, "keep_main");
    await api.rebuildTreeCanvases();

    expect(calls).toHaveLength(5);
    for (const call of calls) {
      expect(call.headers?.["Authorization"]).toBe("Bearer test-companion-token");
    }
    expect(calls[0].url).toContain("/api/plugin/jev/classify/019b-test");
    expect(calls[1].url).toContain("/api/plugin/triage/7/decide");
    expect(calls[2].url).toContain("/api/plugin/proposals/prop-1/decide");
    expect(calls[3].url).toContain("/api/plugin/conflicts/3/resolve");
    expect(calls[4].url).toContain("/api/plugin/tree/rebuild");
  });
});

describe("ADR-0014 Device Identity, Platform Detection, Live Progress Telemetry & Devices API", () => {
  it("normalizes Obsidian Platform flags with mobile priority and safe test fallbacks", () => {
    // Obsidian sets isMacOS: true on iOS/iPadOS; isIosApp must win!
    expect(detectPlatform({ isIosApp: true, isMacOS: true })).toBe("ios");
    expect(detectPlatform({ isAndroidApp: true, isLinux: true })).toBe("android");
    expect(detectPlatform({ isMacOS: true })).toBe("macos");
    expect(detectPlatform({ isWin: true })).toBe("windows");
    expect(detectPlatform({ isLinux: true })).toBe("linux");

    // Safe user-agent fallbacks when Obsidian Platform object is unavailable
    expect(detectPlatform(null, "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)")).toBe("ios");
    expect(detectPlatform(null, "Mozilla/5.0 (Linux; Android 15; SM-S928B)")).toBe("android");
    expect(detectPlatform(null, "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7)")).toBe("macos");
    expect(detectPlatform(null, "Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe("windows");
    expect(detectPlatform(null, "CustomRuntime/1.0")).toBe("linux");

    expect(formatPlatformLabel("macos")).toBe("macOS");
    expect(formatPlatformLabel("windows")).toBe("Windows");
    expect(formatPlatformLabel("ios")).toBe("iOS");
    expect(formatPlatformLabel("android")).toBe("Android");
    expect(formatPlatformLabel("linux")).toBe("Linux");

    const now = Date.parse("2026-12-06T12:05:00Z");
    expect(formatRelativeTime("2026-12-06T12:04:55Z", now)).toBe("Just now");
    expect(formatRelativeTime("2026-12-06T12:03:00Z", now)).toBe("2m ago");
    expect(formatRelativeTime(null, now)).toBe("Never");
  });

  it("generates stable UUIDv4 device IDs with Web Crypto and fallback without Node built-ins", () => {
    const id1 = generateDeviceId();
    const id2 = generateDeviceId();
    expect(id1).toMatch(/^[0-9a-f-]{36}$/i);
    expect(id2).toMatch(/^[0-9a-f-]{36}$/i);
    expect(id1).not.toBe(id2);

    // Verify fallback path when crypto.randomUUID is absent
    const originalRandomUUID = globalThis.crypto.randomUUID;
    Object.defineProperty(globalThis.crypto, "randomUUID", {
      value: undefined,
      configurable: true,
    });
    try {
      const fallbackId = generateDeviceId();
      expect(fallbackId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
      );
    } finally {
      Object.defineProperty(globalThis.crypto, "randomUUID", {
        value: originalRandomUUID,
        configurable: true,
      });
    }
  });

  it("emits incremental WS status frames during batch catch-up (0% -> partial -> 100%) and on connect/ack", async () => {
    const batchChanges: SyncChangeRecord[] = Array.from({ length: 12 }, (_, idx) => ({
      seq: idx + 1,
      op: "upsert" as const,
      rel_path: `30-Knowledge/Note-${idx + 1}.md`,
      content: `# Note ${idx + 1}\nBody content`,
      actor: "human:mac",
    }));

    const h = makeHarness({
      platform: "android",
      appVersion: "0.1.0",
      settings: {
        deviceId: "android-s24-uuid",
        deviceName: "aditya-s24",
      },
      changesResponse: {
        latest_seq: 12,
        changes: batchChanges,
      },
      progressReportEveryFiles: 5,
    });

    // Connect socket BEFORE catch-up so every incremental status frame is transmitted
    const startPromise = h.engine.start();
    const sock = h.sockets[0];
    sock.readyState = 1; // Mark open immediately without triggering duplicate onopen catchUp
    await startPromise;

    const statusFrames = sock.sentFrames().filter((f) => f.type === "status");
    // Expect: 0/12 (0%), 5/12 (42%), 10/12 (83%), and final 12/12 (100% synced, pending_ops: 0)
    expect(statusFrames.length).toBeGreaterThanOrEqual(4);

    expect(statusFrames[0]).toMatchObject({
      type: "status",
      device_id: "android-s24-uuid",
      device_name: "aditya-s24",
      platform: "android",
      synced_files: 0,
      total_files: 12,
      pending_ops: 12,
      state: "syncing",
      app_version: "0.1.0",
    });

    const partial5 = statusFrames.find(
      (f) => f.state === "syncing" && f.synced_files === 5 && f.total_files === 12
    );
    expect(partial5).toBeDefined();
    expect(partial5?.last_sync_seq).toBe(5);
    expect(partial5?.pending_ops).toBe(7);

    const partial10 = statusFrames.find(
      (f) => f.state === "syncing" && f.synced_files === 10 && f.total_files === 12
    );
    expect(partial10).toBeDefined();
    expect(partial10?.last_sync_seq).toBe(10);
    expect(partial10?.pending_ops).toBe(2);

    const finalFrame = statusFrames[statusFrames.length - 1];
    expect(finalFrame).toMatchObject({
      type: "status",
      device_id: "android-s24-uuid",
      device_name: "aditya-s24",
      platform: "android",
      last_sync_seq: 12,
      synced_files: 12,
      total_files: 12,
      pending_ops: 0,
      state: "synced",
      app_version: "0.1.0",
    });

    // Also verify onopen sends auth with device_id + platform and initial status frame,
    // and server status alert triggers status response
    const beforeOpenCount = sock.sentFrames().length;
    sock.open();
    await new Promise((r) => setTimeout(r, 20));
    const afterOpenFrames = sock.sentFrames().slice(beforeOpenCount);
    expect(afterOpenFrames[0]).toMatchObject({
      type: "auth",
      device: "aditya-s24",
      device_id: "android-s24-uuid",
      platform: "android",
    });
    expect(afterOpenFrames.some((f) => f.type === "status")).toBe(true);

    const beforeAlertCount = sock.sentFrames().length;
    await h.engine.handleServerMessage(
      JSON.stringify({
        type: "alert",
        kind: "status",
        triage_count: 1,
        proposal_count: 0,
        conflict_count: 0,
      })
    );
    const alertReplyFrames = sock
      .sentFrames()
      .slice(beforeAlertCount)
      .filter((f) => f.type === "status");
    expect(alertReplyFrames).toHaveLength(1);
    expect(alertReplyFrames[0].state).toBe("synced");

    h.engine.stop();
  });

  it("emits status state='conflict' on conflict ack/alert and periodic heartbeat while connected", async () => {
    const h = makeHarness({
      platform: "ios",
      settings: {
        deviceId: "iphone-16-uuid",
        deviceName: "iphone-16",
      },
      statusHeartbeatMs: 25,
    });

    await h.engine.start();
    const sock = h.sockets[0];
    sock.open();
    await new Promise((r) => setTimeout(r, 65));

    // Heartbeat should have fired at least once while connected
    const heartbeatFrames = sock.sentFrames().filter((f) => f.type === "status");
    expect(heartbeatFrames.length).toBeGreaterThanOrEqual(3);

    // Simulate conflict alert -> must immediately emit state: "conflict"
    const countBeforeConflict = sock.sentFrames().length;
    await h.engine.handleServerMessage(
      JSON.stringify({
        type: "alert",
        kind: "conflict",
        conflict_count: 1,
        fork_path: "_system/_conflicts/note.2026-12-06T12-00-00Z.human-ios.conflict.md",
      })
    );
    const conflictFrames = sock
      .sentFrames()
      .slice(countBeforeConflict)
      .filter((f) => f.type === "status");
    expect(conflictFrames.length).toBeGreaterThanOrEqual(1);
    expect(conflictFrames[0]).toMatchObject({
      type: "status",
      device_id: "iphone-16-uuid",
      platform: "ios",
      state: "conflict",
    });

    h.engine.stop();
  });

  it("parses GET /api/plugin/devices with Bearer auth into typed DeviceSyncStatus entries", async () => {
    const calls: HttpRequestOptions[] = [];
    const api = new BrainApiClient(
      () => makeSettings(),
      async (req): Promise<HttpResponse> => {
        calls.push(req);
        const body = {
          head_seq: 250,
          total_files: 150,
          devices: [
            {
              device_id: "vps-hub",
              device_name: "vm-0-16-ubuntu",
              platform: "linux",
              role: "hub",
              tailnet_ip: "100.80.220.71",
              last_sync_seq: 250,
              head_seq: 250,
              synced_files: 150,
              total_files: 150,
              progress_pct: 100,
              state: "synced",
              pending_ops: 0,
              app_version: "0.1.0",
              is_tailscale_online: true,
              is_ws_connected: false,
              last_seen_at: "2026-12-06T12:00:00Z",
              updated_at: "2026-12-06T12:00:00Z",
            },
            {
              device_id: "mac-uuid",
              device_name: "adityas-macbook-pro",
              platform: "macos",
              role: "client",
              tailnet_ip: "100.80.220.10",
              last_sync_seq: 250,
              head_seq: 250,
              synced_files: 150,
              total_files: 150,
              progress_pct: 100,
              state: "synced",
              pending_ops: 0,
              app_version: "0.1.0",
              is_tailscale_online: true,
              is_ws_connected: true,
              last_seen_at: "2026-12-06T12:00:00Z",
              updated_at: "2026-12-06T12:00:00Z",
            },
            {
              device_id: "android-uuid",
              device_name: "aditya-s24",
              platform: "android",
              role: "client",
              tailnet_ip: "100.80.220.12",
              last_sync_seq: 200,
              head_seq: 250,
              synced_files: 120,
              total_files: 150,
              progress_pct: 80,
              state: "syncing",
              pending_ops: 30,
              app_version: "0.1.0",
              is_tailscale_online: true,
              is_ws_connected: true,
              last_seen_at: "2026-12-06T12:00:00Z",
              updated_at: "2026-12-06T12:00:00Z",
            },
            {
              device_id: "win-uuid",
              device_name: "aditya-rtx-4070-super",
              platform: "windows",
              role: "client",
              tailnet_ip: "100.80.220.11",
              last_sync_seq: 250,
              head_seq: 250,
              synced_files: 150,
              total_files: 150,
              progress_pct: 100,
              state: "synced",
              pending_ops: 0,
              app_version: null,
              is_tailscale_online: true,
              is_ws_connected: false,
              last_seen_at: "2026-12-06T11:55:00Z",
              updated_at: "2026-12-06T11:55:00Z",
            },
          ],
        };
        return { status: 200, text: JSON.stringify(body), json: body };
      }
    );

    const res = await api.getDevices();
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe("GET");
    expect(calls[0].url).toContain("/api/plugin/devices");
    expect(calls[0].headers?.["Authorization"]).toBe("Bearer test-companion-token");

    expect(res.head_seq).toBe(250);
    expect(res.total_files).toBe(150);
    expect(res.devices).toHaveLength(4);
    expect(res.devices[0]).toMatchObject({
      device_id: "vps-hub",
      role: "hub",
      platform: "linux",
      progress_pct: 100,
      state: "synced",
    });
    expect(res.devices[2]).toMatchObject({
      device_id: "android-uuid",
      device_name: "aditya-s24",
      platform: "android",
      progress_pct: 80,
      synced_files: 120,
      total_files: 150,
      pending_ops: 30,
      state: "syncing",
      is_ws_connected: true,
    });
  });

  it("includes all required vault-only and system entries in DEFAULT_EXCLUDED_PREFIXES", () => {
    for (const required of [
      "Keys/",
      "Notes/Keys/",
      "Finance/",
      "Notes/Finance/",
      ".obsidian/",
      ".trash/",
      ".git/",
      ".stfolder/",
      ".evomem.db",
    ]) {
      expect(DEFAULT_EXCLUDED_PREFIXES).toContain(required);
    }
    expect(isExcludedPath("Notes/Keys/secret.md")).toBe(true);
    expect(isExcludedPath("Notes/Finance/ledger.md")).toBe(true);
    expect(isExcludedPath(".stfolder/syncthing")).toBe(true);
    expect(isExcludedPath("Notes/.stfolder/marker")).toBe(true);
    expect(isExcludedPath(".evomem.db")).toBe(true);
  });

  it("triggers immediate bidirectional syncNow on incoming sync_now WS frame when broadcast or targeting this device", async () => {
    let remotePullSeq = 0;
    const remoteNote = "# Pulled on sync_now\nRemote change from VPS.\n";
    const remoteSha = await sha256Hex(remoteNote);

    const h = makeHarness({
      platform: "macos",
      settings: {
        deviceId: "mac-pro-device-id",
        deviceName: "Aditya's MacBook Pro",
      },
    });

    // Customize transport to return a new remote change when sync_now fires
    h.transport.mockImplementation(async (req: HttpRequestOptions): Promise<HttpResponse> => {
      const url = new URL(req.url);
      if (url.pathname === "/api/health") {
        const body = { status: "ok", sync_seq: remotePullSeq, triage_count: 0, proposal_count: 0, conflict_count: 0 };
        return { status: 200, text: JSON.stringify(body), json: body };
      }
      if (url.pathname === "/sync/changes") {
        const since = Number(url.searchParams.get("since") ?? "0");
        const changes =
          remotePullSeq > since
            ? [
                {
                  seq: remotePullSeq,
                  op: "upsert" as const,
                  rel_path: "10-Work/remote-trigger.md",
                  content_sha256: remoteSha,
                  content: remoteNote,
                  actor: "web",
                },
              ]
            : [];
        const body = { latest_seq: remotePullSeq, changes };
        return { status: 200, text: JSON.stringify(body), json: body };
      }
      return { status: 404, text: "not found", json: null };
    });

    await h.engine.start();
    const sock = h.sockets[0];
    sock.readyState = 1; // Open socket

    // Stage a dirty local file (unsynced) and a new remote change
    await h.vault.write("00-Inbox/local-dirty.md", "# Local Dirty Note\nCreated offline.\n");
    remotePullSeq = 15;

    // 1) Targeted at a DIFFERENT device -> must be ignored (no pull, no push)
    const callsBeforeIgnored = h.transport.mock.calls.length;
    const sentBeforeIgnored = sock.sentFrames().length;
    await h.engine.handleServerMessage(
      JSON.stringify({
        type: "sync_now",
        target_device_id: "some-other-device-id",
        requested_at: "2026-12-06T15:50:00Z",
      })
    );
    expect(h.transport.mock.calls.length).toBe(callsBeforeIgnored);
    expect(sock.sentFrames().length).toBe(sentBeforeIgnored);
    expect(await h.vault.exists("10-Work/remote-trigger.md")).toBe(false);

    // 2) Targeted at THIS device -> triggers syncNow (pulls remote + pushes dirty local + emits status frames)
    await h.engine.handleServerMessage(
      JSON.stringify({
        type: "sync_now",
        target_device_id: "mac-pro-device-id",
        requested_at: "2026-12-06T15:50:01Z",
      })
    );

    expect(await h.vault.read("10-Work/remote-trigger.md")).toBe(remoteNote);
    expect(h.engine.getLastSyncSeq()).toBe(15);

    const framesAfterTargeted = sock.sentFrames().slice(sentBeforeIgnored);
    expect(
      framesAfterTargeted.some(
        (f) => f.type === "push" && f.rel_path === "00-Inbox/local-dirty.md"
      )
    ).toBe(true);
    expect(
      framesAfterTargeted.some(
        (f) => f.type === "status" && f.device_id === "mac-pro-device-id" && f.state === "syncing"
      )
    ).toBe(true);
    expect(
      framesAfterTargeted.some(
        (f) => f.type === "status" && f.device_id === "mac-pro-device-id" && f.state === "synced"
      )
    ).toBe(true);

    // 3) Broadcast sync_now (no target_device_id) -> also triggers syncNow
    const callsBeforeBroadcast = h.transport.mock.calls.length;
    await h.engine.handleServerMessage(
      JSON.stringify({
        type: "sync_now",
        requested_at: "2026-12-06T15:50:02Z",
      })
    );
    expect(h.transport.mock.calls.length).toBeGreaterThan(callsBeforeBroadcast);

    h.engine.stop();
  });
});


const upsert = (seq: number, rel_path: string, extra: Partial<SyncChangeRecord> = {}): SyncChangeRecord => ({
  seq,
  op: "upsert",
  rel_path,
  content: `note ${seq}`,
  actor: "hub",
  ...extra,
});

describe("Catch-up never loses a note", () => {
  const all = Array.from({ length: 2500 }, (_, i) => upsert(i + 1, `Notes/n${i + 1}.md`));

  it.each([
    ["a paged hub", true],
    ["an older hub that only caps the page", false],
  ])("reads every page from %s", async (_name, paged) => {
    const h = makeHarness({
      pages: (since) => {
        const changes = all.filter((c) => c.seq > since).slice(0, 1000);
        const last = changes.at(-1)?.seq ?? since;
        const more = paged ? { has_more: last < 2500, next_since: last } : {};
        return { latest_seq: 2500, changes, ...more };
      },
    });
    await h.engine.catchUp();
    expect(h.vault.files.size).toBe(2500);
    expect(h.persistedSnapshots.at(-1)?.lastSyncSeq).toBe(2500);
  });

  it("skips a file that is gone and keeps going", async () => {
    const h = makeHarness({
      changesResponse: {
        latest_seq: 3,
        changes: [upsert(1, "a.md"), upsert(2, "gone.md", { content: null }), upsert(3, "b.md")],
      },
    });
    await h.engine.catchUp();
    expect([...h.vault.files.keys()].sort()).toEqual(["a.md", "b.md"]);
    expect(h.persistedSnapshots.at(-1)?.lastSyncSeq).toBe(3);
  });

  it.each([
    ["changed", { op: "upsert" as const, content: "from the hub" }, "from the hub"],
    ["deleted", { op: "delete" as const, content: null }, undefined],
  ])("keeps a copy of an offline edit when the hub %s the note", async (_name, change, expected) => {
    const h = makeHarness({
      initialState: { lastSyncSeq: 1, knownHashes: { "a.md": await sha256Hex("old") } },
      changesResponse: { latest_seq: 2, changes: [upsert(2, "a.md", change)] },
    });
    h.vault.files.set("a.md", "written offline");
    await h.engine.catchUp();
    expect(h.vault.files.get("a.md")).toBe(expected);
    const copies = [...h.vault.files.keys()].filter((p) => p.startsWith("_system/_conflicts/"));
    expect(copies).toHaveLength(1);
    expect(h.vault.files.get(copies[0])).toBe("written offline");
  });

  it("leaves an unsent edit alone when the hub has nothing newer", async () => {
    const h = makeHarness({
      initialState: { lastSyncSeq: 1, knownHashes: { "a.md": await sha256Hex("old") } },
      changesResponse: { latest_seq: 2, changes: [upsert(2, "a.md", { content: "old" })] },
    });
    h.vault.files.set("a.md", "written offline");
    await h.engine.catchUp();
    expect([...h.vault.files]).toEqual([["a.md", "written offline"]]);
  });

  it("does not send the token in the address and asks the socket for new changes only", async () => {
    const h = makeHarness();
    await h.engine.start();
    h.sockets[0].open();
    expect(h.sockets[0].url).not.toContain("test-companion-token");
    expect(h.sockets[0].sentFrames()[0]).toMatchObject({ type: "auth", live_only: true });
    h.engine.stop();
  });
});

describe("Check against the hub", () => {
  it("previews without writing, then repairs without deleting anything for good", async () => {
    const h = makeHarness({
      initialState: {
        lastSyncSeq: 9,
        knownHashes: { "gone.md": await sha256Hex("was synced"), "stale.md": await sha256Hex("v1") },
      },
      manifest: {
        seq: 9,
        files: [
          { rel_path: "hole.md", sha256: await sha256Hex("skipped once") },
          { rel_path: "stale.md", sha256: await sha256Hex("v2") },
        ],
      },
      remoteFiles: { "hole.md": "skipped once", "stale.md": "v2" },
    });
    h.vault.files.set("gone.md", "was synced");
    h.vault.files.set("stale.md", "v1");
    h.vault.files.set("mine.md", "only here");

    const check = await h.engine.checkAgainstHub();
    expect(check).toMatchObject({
      missing: ["hole.md"],
      different: ["stale.md"],
      newHere: ["mine.md"],
      goneOnHub: ["gone.md"],
    });
    expect(h.vault.files.size).toBe(3);

    await h.engine.repairFromCheck(check);
    expect(h.vault.files.get("hole.md")).toBe("skipped once");
    expect(h.vault.files.get("stale.md")).toBe("v2");
    expect(h.vault.files.get("mine.md")).toBe("only here");
    expect(h.vault.trashed).toEqual(["gone.md"]);
  });
});
