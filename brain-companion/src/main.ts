import {
  Notice,
  Platform,
  Plugin,
  TAbstractFile,
  TFile,
  Vault,
  requestUrl,
} from "obsidian";
import { BrainApiClient, defaultHttpTransport } from "./api";
import { HubCheckModal } from "./modals/hub-check-modal";
import { ConflictsModal } from "./modals/conflicts-modal";
import { DevicesStatusModal } from "./modals/devices-modal";
import { ProposalsModal } from "./modals/proposals-modal";
import { TriageQueueModal } from "./modals/triage-modal";
import { BrainCompanionSettingTab } from "./settings";
import { SyncEngine, SyncStatePersistence, SyncVaultAdapter } from "./sync";
import {
  BrainCompanionSettings,
  DEFAULT_EXCLUDED_PREFIXES,
  DEFAULT_SETTINGS,
  DevicePlatform,
  PersistedPluginData,
  SyncStatusSnapshot,
} from "./types";
import {
  detectPlatform,
  extractFrontmatterId,
  formatStatusBarText,
  generateDeviceId,
  getParentDir,
  isExcludedPath,
  normalizeVaultPath,
} from "./utils";

function detectDefaultDeviceName(platform: DevicePlatform): string {
  switch (platform) {
    case "ios":
      return "obsidian-ios";
    case "android":
      return "obsidian-android";
    case "macos":
      return "obsidian-macos";
    case "windows":
      return "obsidian-windows";
    case "linux":
    default:
      return "obsidian-linux";
  }
}

/**
 * Adapts Obsidian's Vault API to SyncVaultAdapter using strictly POSIX string paths
 * (zero Node `fs` or `path` dependencies, safe on iOS & Android).
 */
class ObsidianVaultAdapter implements SyncVaultAdapter {
  private readonly vault: Vault;

  constructor(vault: Vault) {
    this.vault = vault;
  }

  async exists(relPath: string): Promise<boolean> {
    const norm = normalizeVaultPath(relPath);
    return this.vault.getAbstractFileByPath(norm) !== null;
  }

  async read(relPath: string): Promise<string | null> {
    const norm = normalizeVaultPath(relPath);
    const file = this.vault.getAbstractFileByPath(norm);
    if (!(file instanceof TFile)) return null;
    return this.vault.read(file);
  }

  async write(relPath: string, content: string): Promise<void> {
    const norm = normalizeVaultPath(relPath);
    const existing = this.vault.getAbstractFileByPath(norm);
    if (existing instanceof TFile) {
      await this.vault.modify(existing, content);
      return;
    }
    await this.ensureParentFolders(norm);
    await this.vault.create(norm, content);
  }

  async delete(relPath: string): Promise<void> {
    const norm = normalizeVaultPath(relPath);
    const existing = this.vault.getAbstractFileByPath(norm);
    if (existing instanceof TFile) {
      await this.vault.delete(existing);
    }
  }

  async trash(relPath: string): Promise<void> {
    const existing = this.vault.getAbstractFileByPath(normalizeVaultPath(relPath));
    if (existing instanceof TFile) {
      // Into the vault's own .trash, so it can be taken back.
      await this.vault.trash(existing, false);
    }
  }

  async rename(oldPath: string, newPath: string): Promise<void> {
    const normOld = normalizeVaultPath(oldPath);
    const normNew = normalizeVaultPath(newPath);
    const existing = this.vault.getAbstractFileByPath(normOld);
    if (!(existing instanceof TFile)) return;
    await this.ensureParentFolders(normNew);
    await this.vault.rename(existing, normNew);
  }

  async listFiles(): Promise<string[]> {
    return this.vault
      .getFiles()
      .filter((f) => this.isSyncableTextFile(f.path))
      .map((f) => normalizeVaultPath(f.path));
  }

  private isSyncableTextFile(path: string): boolean {
    const lower = path.toLowerCase();
    return (
      lower.endsWith(".md") ||
      lower.endsWith(".canvas") ||
      lower.endsWith(".yaml") ||
      lower.endsWith(".yml") ||
      lower.endsWith(".json") ||
      lower.endsWith(".jsonl")
    );
  }

  private async ensureParentFolders(relPath: string): Promise<void> {
    const parent = getParentDir(relPath);
    if (!parent) return;
    const segments = parent.split("/");
    let current = "";
    for (const seg of segments) {
      current = current ? `${current}/${seg}` : seg;
      if (!this.vault.getAbstractFileByPath(current)) {
        try {
          await this.vault.createFolder(current);
        } catch {
          // Folder may already exist due to concurrent write
        }
      }
    }
  }
}

export default class BrainCompanionPlugin extends Plugin {
  settings: BrainCompanionSettings = { ...DEFAULT_SETTINGS };
  api!: BrainApiClient;
  syncEngine!: SyncEngine;
  detectedPlatform: DevicePlatform = detectPlatform(Platform);

  private persistedState: SyncStatePersistence = {
    lastSyncSeq: 0,
    knownHashes: {},
  };
  private statusBarEl: HTMLElement | null = null;
  private statusDotEl: HTMLElement | null = null;
  private statusTextEl: HTMLElement | null = null;

  async onload(): Promise<void> {
    this.detectedPlatform = detectPlatform(Platform);
    await this.loadPluginState();

    this.api = new BrainApiClient(
      () => this.settings,
      (req) => defaultHttpTransport(req, requestUrl)
    );

    const vaultAdapter = new ObsidianVaultAdapter(this.app.vault);

    this.syncEngine = new SyncEngine({
      vault: vaultAdapter,
      api: this.api,
      getSettings: () => this.settings,
      initialState: this.persistedState,
      persistState: async (state) => {
        this.persistedState = state;
        await this.savePluginState();
      },
      notify: (message, timeoutMs) => {
        new Notice(message, timeoutMs);
      },
      onStatusChange: (status) => {
        this.renderStatusBar(status);
      },
      platform: this.detectedPlatform,
      appVersion: this.manifest.version,
      debounceMs: 400,
    });

    this.setupStatusBar();
    this.setupRibbons();
    this.setupCommands();
    this.addSettingTab(new BrainCompanionSettingTab(this.app, this));

    // Mobile & desktop wake-up catch-up on app foregrounding
    this.registerDomEvent(document, "visibilitychange", () => {
      if (document.visibilityState === "visible") {
        void this.syncEngine.handleVisibilityResume();
      }
    });

    // Wait until Obsidian finishes initial vault scan before attaching FS watchers
    this.app.workspace.onLayoutReady(() => {
      this.registerVaultEvents();
      if (this.settings.autoSync && this.settings.serverUrl.trim()) {
        void this.syncEngine.start();
      } else {
        this.renderStatusBar(this.syncEngine.getStatus());
      }
    });
  }

  onunload(): void {
    this.syncEngine?.stop();
  }

  /* ======================== Persistence ======================== */

  private async loadPluginState(): Promise<void> {
    const raw = (await this.loadData()) as
      | (Partial<PersistedPluginData> &
          Partial<BrainCompanionSettings> & { token?: string })
      | null;
    const savedSettings: Partial<BrainCompanionSettings> & { token?: string } =
      raw?.settings ?? (raw ?? {});
    const resolvedToken =
      typeof savedSettings.bearerToken === "string" &&
      savedSettings.bearerToken.trim().length > 0
        ? savedSettings.bearerToken
        : typeof savedSettings.token === "string"
          ? savedSettings.token
          : undefined;
    const hasDeviceId =
      typeof savedSettings.deviceId === "string" &&
      savedSettings.deviceId.trim().length > 0;
    const deviceId = hasDeviceId
      ? savedSettings.deviceId!.trim()
      : generateDeviceId();

    this.settings = {
      ...DEFAULT_SETTINGS,
      deviceName: detectDefaultDeviceName(this.detectedPlatform),
      ...savedSettings,
      ...(resolvedToken !== undefined ? { bearerToken: resolvedToken } : {}),
      deviceId,
      excludedPrefixes:
        Array.isArray(savedSettings.excludedPrefixes) &&
        savedSettings.excludedPrefixes.length > 0
          ? savedSettings.excludedPrefixes
          : [...DEFAULT_EXCLUDED_PREFIXES],
    };

    this.persistedState = {
      lastSyncSeq:
        typeof raw?.lastSyncSeq === "number" && raw.lastSyncSeq >= 0
          ? raw.lastSyncSeq
          : 0,
      knownHashes:
        raw?.knownHashes && typeof raw.knownHashes === "object"
          ? { ...raw.knownHashes }
          : {},
      pending: Array.isArray(raw?.pending) ? raw.pending : [],
    };

    // Persist newly generated deviceId immediately so identity remains stable across restarts
    if (!hasDeviceId) {
      await this.savePluginState();
    }
  }

  async savePluginState(): Promise<void> {
    const payload: PersistedPluginData = {
      settings: this.settings,
      lastSyncSeq: this.persistedState.lastSyncSeq,
      knownHashes: this.persistedState.knownHashes,
      pending: this.persistedState.pending,
    };
    await this.saveData(payload);
  }

  async restartSync(): Promise<void> {
    await this.syncEngine.restart();
  }

  async resetSyncCursor(): Promise<void> {
    this.syncEngine.stop();
    this.persistedState = {
      lastSyncSeq: 0,
      knownHashes: {},
    };
    await this.savePluginState();
    this.syncEngine = new SyncEngine({
      vault: new ObsidianVaultAdapter(this.app.vault),
      api: this.api,
      getSettings: () => this.settings,
      initialState: this.persistedState,
      persistState: async (state) => {
        this.persistedState = state;
        await this.savePluginState();
      },
      notify: (message, timeoutMs) => new Notice(message, timeoutMs),
      onStatusChange: (status) => this.renderStatusBar(status),
      platform: this.detectedPlatform,
      appVersion: this.manifest.version,
      debounceMs: 400,
    });
    if (this.settings.autoSync) {
      await this.syncEngine.start();
    } else {
      this.renderStatusBar(this.syncEngine.getStatus());
    }
  }

  /* ======================== Vault Listeners ======================== */

  private registerVaultEvents(): void {
    this.registerEvent(
      this.app.vault.on("create", (file: TAbstractFile) => {
        if (file instanceof TFile) {
          this.syncEngine.onVaultCreate(file.path);
        }
      })
    );

    this.registerEvent(
      this.app.vault.on("modify", (file: TAbstractFile) => {
        if (file instanceof TFile) {
          this.syncEngine.onVaultModify(file.path);
        }
      })
    );

    this.registerEvent(
      this.app.vault.on("delete", (file: TAbstractFile) => {
        if (file instanceof TFile) {
          this.syncEngine.onVaultDelete(file.path);
        }
      })
    );

    this.registerEvent(
      this.app.vault.on("rename", (file: TAbstractFile, oldPath: string) => {
        if (file instanceof TFile) {
          this.syncEngine.onVaultRename(oldPath, file.path);
        }
      })
    );
  }

  /* ======================== Status Bar & Ribbons ======================== */

  private setupStatusBar(): void {
    this.statusBarEl = this.addStatusBarItem();
    this.statusBarEl.addClass("brain-status-bar");
    this.statusDotEl = this.statusBarEl.createSpan({
      cls: "brain-status-dot is-offline",
    });
    this.statusTextEl = this.statusBarEl.createSpan({
      text: "Brain: Offline",
    });

    this.statusBarEl.addEventListener("click", () => {
      const status = this.syncEngine.getStatus();
      if (status.conflictCount > 0) {
        this.openConflictsModal();
      } else if (status.triageCount > 0) {
        this.openTriageModal();
      } else if (status.proposalCount > 0) {
        this.openProposalsModal();
      } else {
        void this.runForceFullSync();
      }
    });
  }

  private renderStatusBar(status: SyncStatusSnapshot): void {
    if (!this.statusDotEl || !this.statusTextEl) return;
    this.statusTextEl.setText(formatStatusBarText(status));
    this.statusDotEl.className = "brain-status-dot";
    if (status.state === "offline") {
      this.statusDotEl.addClass("is-offline");
    } else if (status.state === "syncing") {
      this.statusDotEl.addClass("is-syncing");
    } else if (
      status.conflictCount > 0 ||
      status.triageCount > 0 ||
      status.proposalCount > 0
    ) {
      this.statusDotEl.addClass("is-attention");
    } else {
      this.statusDotEl.addClass("is-synced");
    }
  }

  private setupRibbons(): void {
    this.addRibbonIcon("sparkles", "Brain: Open Jev Triage Queue", () => {
      this.openTriageModal();
    });

    this.addRibbonIcon(
      "git-pull-request",
      "Brain: Review Staged Agent Proposals",
      () => {
        this.openProposalsModal();
      }
    );

    this.addRibbonIcon("refresh-cw", "Brain: Force Full Sync Now", () => {
      void this.runForceFullSync();
    });
  }

  /* ======================== Command Palette ======================== */

  private setupCommands(): void {
    this.addCommand({
      id: "brain-jev-classify-current",
      name: "Brain: Classify current note with Jev",
      callback: () => {
        void this.classifyCurrentNote();
      },
    });

    this.addCommand({
      id: "brain-open-jev-triage",
      name: "Brain: Open Jev Triage Queue",
      callback: () => {
        this.openTriageModal();
      },
    });

    this.addCommand({
      id: "brain-review-agent-proposals",
      name: "Brain: Review Staged Agent Proposals",
      callback: () => {
        this.openProposalsModal();
      },
    });

    this.addCommand({
      id: "brain-resolve-conflict-forks",
      name: "Brain: Resolve Conflict Forks",
      callback: () => {
        this.openConflictsModal();
      },
    });

    this.addCommand({
      id: "brain-force-full-sync",
      name: "Brain: Force Full Sync Now",
      callback: () => {
        void this.runForceFullSync();
      },
    });

    this.addCommand({
      id: "brain-check-against-hub",
      name: "Brain: Check vault against the hub",
      callback: () => {
        new HubCheckModal(this.app, this.syncEngine).open();
      },
    });

    this.addCommand({
      id: "brain-rebuild-knowledge-tree",
      name: "Brain: Rebuild Knowledge Tree Canvases",
      callback: () => {
        void this.rebuildKnowledgeTreeCanvases();
      },
    });

    this.addCommand({
      id: "brain-view-devices-sync-status",
      name: "Brain: View Devices Sync Status",
      callback: () => {
        this.openDevicesModal();
      },
    });
  }

  /* ======================== Actions ======================== */

  private async classifyCurrentNote(): Promise<void> {
    const file = this.app.workspace.getActiveFile();
    if (!file) {
      new Notice("Brain: Open a note first to classify with Jev.");
      return;
    }

    const relPath = normalizeVaultPath(file.path);
    if (isExcludedPath(relPath, this.settings.excludedPrefixes)) {
      new Notice(
        `Brain: "${relPath}" is in a vault-only/excluded zone and is never sent to Jev.`
      );
      return;
    }

    new Notice(`Brain: Classifying "${file.basename}" with Jev...`, 2500);
    try {
      const content = await this.app.vault.read(file);
      const noteId = extractFrontmatterId(content) ?? relPath;
      const res = await this.api.classifyNote(noteId, relPath);

      const top3 = res.top_candidates
        .slice(0, 3)
        .map((c, i) => `${i + 1}. ${c.label} (${Math.round(c.probability * 100)}%)`)
        .join("\n");

      const confPct = Math.round(res.confidence * 100);
      const statusNote = res.auto_filed
        ? "Auto-filed to Disk Spine."
        : "Queued for Triage review.";
      const sensitiveWarning =
        res.sensitive_prob >= 0.2
          ? `\nWarning: Sensitive signal ${Math.round(res.sensitive_prob * 100)}%`
          : "";

      new Notice(
        `Jev Classification (${confPct}% confidence)\nSuggested: ${res.suggested_path}\n${top3}\n${statusNote}${sensitiveWarning}`,
        9000
      );

      await this.syncEngine.catchUp();
    } catch (err) {
      new Notice(
        `Jev classification failed: ${err instanceof Error ? err.message : String(err)}`,
        7000
      );
    }
  }

  private openTriageModal(): void {
    new TriageQueueModal(this.app, this.api, (remaining) => {
      this.syncEngine.updateCounts({ triageCount: remaining });
    }).open();
  }

  private openProposalsModal(): void {
    new ProposalsModal(
      this.app,
      this.api,
      async () => {
        await this.syncEngine.catchUp();
      },
      (openCount) => {
        this.syncEngine.updateCounts({ proposalCount: openCount });
      }
    ).open();
  }

  private openConflictsModal(): void {
    new ConflictsModal(
      this.app,
      this.api,
      async () => {
        await this.syncEngine.catchUp();
      },
      (remaining) => {
        this.syncEngine.updateCounts({ conflictCount: remaining });
      }
    ).open();
  }

  openDevicesModal(): void {
    new DevicesStatusModal(
      this.app,
      this.api,
      this.syncEngine.getDeviceId(),
      async () => {
        await this.syncEngine.forceFullSync();
      }
    ).open();
  }

  async runForceFullSync(): Promise<void> {
    new Notice("Brain: Starting full sync...", 2500);
    try {
      const { pushed, pulled } = await this.syncEngine.forceFullSync();
      new Notice(
        `Brain: Synced #${this.syncEngine.getLastSyncSeq()} (pulled ${pulled}, pushed ${pushed}).`,
        4000
      );
    } catch (err) {
      new Notice(
        `Brain: Full sync failed — ${err instanceof Error ? err.message : String(err)}`,
        6000
      );
    }
  }

  private async rebuildKnowledgeTreeCanvases(): Promise<void> {
    new Notice("Brain: Rebuilding Knowledge Tree canvases...", 2500);
    try {
      const res = await this.api.rebuildTreeCanvases();
      const count = res.canvases_written?.length;
      new Notice(
        count !== undefined
          ? `Brain: Rebuilt ${count} Knowledge Tree canvas${count === 1 ? "" : "es"}.`
          : `Brain: ${res.message || "Knowledge Tree canvases rebuilt."}`,
        5000
      );
      await this.syncEngine.catchUp();
    } catch (err) {
      new Notice(
        `Brain: Canvas rebuild failed — ${err instanceof Error ? err.message : String(err)}`,
        6000
      );
    }
  }
}
