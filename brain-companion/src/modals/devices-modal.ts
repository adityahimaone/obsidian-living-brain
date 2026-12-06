import { App, Modal, Notice } from "obsidian";
import { BrainApiClient } from "../api";
import { DeviceSyncStatus, DevicesSyncResponse } from "../types";
import { formatPlatformLabel, formatRelativeTime } from "../utils";

function isDeviceOnline(device: DeviceSyncStatus): boolean {
  return (
    device.role === "hub" ||
    device.is_ws_connected ||
    device.is_tailscale_online ||
    device.state === "syncing"
  );
}

function formatStateLabel(state: DeviceSyncStatus["state"]): string {
  switch (state) {
    case "synced":
      return "Synced";
    case "syncing":
      return "Syncing";
    case "behind":
      return "Behind";
    case "conflict":
      return "Conflict";
    case "offline":
    default:
      return "Offline";
  }
}

function stateBadgeClass(state: DeviceSyncStatus["state"]): string {
  switch (state) {
    case "synced":
      return "brain-badge is-good";
    case "syncing":
      return "brain-badge is-info";
    case "behind":
      return "brain-badge is-warn";
    case "conflict":
      return "brain-badge is-danger";
    case "offline":
    default:
      return "brain-badge";
  }
}

function sortDevices(
  devices: DeviceSyncStatus[],
  currentDeviceId: string
): DeviceSyncStatus[] {
  return [...devices].sort((a, b) => {
    if (a.role !== b.role) return a.role === "hub" ? -1 : 1;
    const aSelf = currentDeviceId && a.device_id === currentDeviceId;
    const bSelf = currentDeviceId && b.device_id === currentDeviceId;
    if (aSelf !== bSelf) return aSelf ? -1 : 1;
    const aOnline = isDeviceOnline(a);
    const bOnline = isDeviceOnline(b);
    if (aOnline !== bOnline) return aOnline ? -1 : 1;
    return a.device_name.localeCompare(b.device_name);
  });
}

export class DevicesStatusModal extends Modal {
  private readonly api: BrainApiClient;
  private readonly currentDeviceId: string;
  private readonly onTriggerSync?: () => Promise<void>;
  private data: DevicesSyncResponse | null = null;
  private loading = true;
  private errorMessage: string | null = null;

  constructor(
    app: App,
    api: BrainApiClient,
    currentDeviceId: string,
    onTriggerSync?: () => Promise<void>
  ) {
    super(app);
    this.api = api;
    this.currentDeviceId = currentDeviceId;
    this.onTriggerSync = onTriggerSync;
  }

  async onOpen(): Promise<void> {
    this.modalEl.addClass("brain-modal");
    await this.loadDevices();
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private async loadDevices(): Promise<void> {
    this.loading = true;
    this.errorMessage = null;
    this.render();
    try {
      this.data = await this.api.getDevices();
    } catch (err) {
      this.errorMessage = err instanceof Error ? err.message : String(err);
      new Notice(`Failed to load device sync status: ${this.errorMessage}`);
    } finally {
      this.loading = false;
      this.render();
    }
  }

  private render(): void {
    const { contentEl } = this;
    contentEl.empty();

    const devices = this.data
      ? sortDevices(this.data.devices, this.currentDeviceId)
      : [];
    const onlineCount = devices.filter(isDeviceOnline).length;
    const headSeq = this.data?.head_seq ?? 0;
    const totalFiles = this.data?.total_files ?? 0;

    const header = contentEl.createDiv({ cls: "brain-modal-header" });
    const titleWrap = header.createDiv();
    titleWrap.createEl("h2", { text: "Devices Sync Status" });
    titleWrap.createDiv({
      cls: "brain-modal-subtitle",
      text: this.loading
        ? "Loading Tailnet & WebSocket device telemetry..."
        : `Head seq #${headSeq} · ${totalFiles} files · ${onlineCount}/${devices.length} online`,
    });

    const headerActions = header.createDiv({ cls: "brain-header-actions" });
    if (this.onTriggerSync) {
      const syncBtn = headerActions.createEl("button", {
        text: "Sync Now",
        cls: "mod-cta",
      });
      syncBtn.addEventListener("click", async () => {
        syncBtn.disabled = true;
        try {
          await this.onTriggerSync?.();
          await this.loadDevices();
        } finally {
          syncBtn.disabled = false;
        }
      });
    }

    const refreshBtn = headerActions.createEl("button", { text: "Refresh" });
    refreshBtn.addEventListener("click", () => void this.loadDevices());

    if (this.loading) {
      contentEl.createDiv({
        cls: "brain-empty-state",
        text: "Fetching live sync telemetry from braind...",
      });
      return;
    }

    if (this.errorMessage) {
      const errBox = contentEl.createDiv({ cls: "brain-empty-state" });
      errBox.createDiv({ text: `Could not reach braind: ${this.errorMessage}` });
      return;
    }

    if (devices.length === 0) {
      contentEl.createDiv({
        cls: "brain-empty-state",
        text: "No devices reported yet. Connect Brain Companion or verify Tailscale status on braind.",
      });
      return;
    }

    const list = contentEl.createDiv({ cls: "brain-card-list" });
    for (const device of devices) {
      this.renderDeviceCard(list, device, headSeq);
    }
  }

  private renderDeviceCard(
    parent: HTMLElement,
    device: DeviceSyncStatus,
    serverHeadSeq: number
  ): void {
    const card = parent.createDiv({ cls: "brain-card brain-device-card" });
    const online = isDeviceOnline(device);
    const isSelf =
      Boolean(this.currentDeviceId) && device.device_id === this.currentDeviceId;
    const effectiveHeadSeq = device.head_seq || serverHeadSeq;
    const pct = Math.max(0, Math.min(100, Math.round(device.progress_pct)));

    // Header row: online dot + name + badges
    const head = card.createDiv({ cls: "brain-card-head" });
    const identity = head.createDiv({ cls: "brain-device-identity" });

    const nameRow = identity.createDiv({ cls: "brain-device-name-row" });
    nameRow.createSpan({
      cls: `brain-status-dot ${online ? "is-synced" : "is-offline"}`,
      attr: { "aria-label": online ? "Online" : "Offline" },
    });
    nameRow.createSpan({
      cls: "brain-device-name",
      text: device.device_name,
    });
    if (device.role === "hub") {
      nameRow.createSpan({ cls: "brain-badge is-info", text: "VPS Hub" });
    }
    if (isSelf) {
      nameRow.createSpan({ cls: "brain-badge is-good", text: "This device" });
    }

    const subParts: string[] = [
      formatPlatformLabel(device.platform),
      online ? "Online" : "Offline",
    ];
    if (device.tailnet_ip) {
      subParts.push(device.tailnet_ip);
    }
    if (device.app_version) {
      subParts.push(`v${device.app_version}`);
    }
    identity.createDiv({
      cls: "brain-card-path",
      text: subParts.join(" · "),
    });

    const stateWrap = head.createDiv({ cls: "brain-device-state-wrap" });
    stateWrap.createSpan({
      cls: stateBadgeClass(device.state),
      text: formatStateLabel(device.state),
    });

    // Progress bar row
    const progressRow = card.createDiv({ cls: "brain-device-progress-row" });
    const track = progressRow.createDiv({ cls: "brain-prob-track brain-device-track" });
    const fill = track.createDiv({
      cls: `brain-prob-fill brain-device-fill is-${device.state}`,
    });
    fill.style.width = `${pct}%`;

    progressRow.createSpan({
      cls: "brain-prob-pct",
      text: `${pct}%`,
    });

    // Footer metadata row: seq / head_seq, files, pending, last-seen
    const meta = card.createDiv({ cls: "brain-device-meta" });
    const metaParts: string[] = [
      `seq #${device.last_sync_seq} / #${effectiveHeadSeq}`,
    ];
    if (device.total_files > 0 || device.synced_files > 0) {
      metaParts.push(`${device.synced_files}/${device.total_files} files`);
    }
    if (device.pending_ops > 0) {
      metaParts.push(`${device.pending_ops} pending`);
    }
    meta.createSpan({
      cls: "brain-device-meta-left",
      text: metaParts.join(" · "),
    });
    meta.createSpan({
      cls: "brain-device-meta-right",
      text: `Last seen: ${formatRelativeTime(device.last_seen_at)}`,
    });
  }
}
