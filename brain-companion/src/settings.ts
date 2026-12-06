import { App, Notice, PluginSettingTab, Setting } from "obsidian";
import type BrainCompanionPlugin from "./main";
import { DEFAULT_EXCLUDED_PREFIXES } from "./types";
import { formatPlatformLabel, parsePrefixList } from "./utils";

export class BrainCompanionSettingTab extends PluginSettingTab {
  private readonly plugin: BrainCompanionPlugin;

  constructor(app: App, plugin: BrainCompanionPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    containerEl.createEl("h2", { text: "Brain Companion — Living Brain Sync & Control" });

    new Setting(containerEl)
      .setName("Tailnet Server URL")
      .setDesc(
        "Private Tailscale URL for braind (e.g. https://brain-vps.tailnet.ts.net:8787 or http://100.x.y.z:8787)."
      )
      .addText((text) =>
        text
          .setPlaceholder("https://brain-vps.tailnet.ts.net:8787")
          .setValue(this.plugin.settings.serverUrl)
          .onChange(async (value) => {
            this.plugin.settings.serverUrl = value.trim();
            await this.plugin.savePluginState();
          })
      );

    let tokenVisible = false;
    new Setting(containerEl)
      .setName("Bearer Token")
      .setDesc("Companion authentication token configured in braind.toml.")
      .addText((text) => {
        text.inputEl.type = "password";
        text
          .setPlaceholder("Enter brain-companion bearer token")
          .setValue(this.plugin.settings.bearerToken)
          .onChange(async (value) => {
            this.plugin.settings.bearerToken = value.trim();
            await this.plugin.savePluginState();
          });
      })
      .addExtraButton((btn) =>
        btn
          .setIcon("eye")
          .setTooltip("Show / hide token")
          .onClick(() => {
            tokenVisible = !tokenVisible;
            const input = containerEl.querySelector(
              'input[placeholder="Enter brain-companion bearer token"]'
            ) as HTMLInputElement | null;
            if (input) {
              input.type = tokenVisible ? "text" : "password";
            }
          })
      );

    new Setting(containerEl)
      .setName("Device Name")
      .setDesc("Identifier stamped in sync_log & conflict forks (e.g. macbook-pro, iphone, windows-pc).")
      .addText((text) =>
        text
          .setPlaceholder("macbook-pro")
          .setValue(this.plugin.settings.deviceName)
          .onChange(async (value) => {
            this.plugin.settings.deviceName = value.trim() || "obsidian-device";
            await this.plugin.savePluginState();
          })
      );

    const deviceId = this.plugin.syncEngine.getDeviceId();
    const detectedPlatform = this.plugin.syncEngine.getPlatform();
    new Setting(containerEl)
      .setName("Device Identity & Platform")
      .setDesc(
        `Persistent Device ID: ${deviceId} · Detected platform: ${formatPlatformLabel(detectedPlatform)} (${detectedPlatform})`
      )
      .addButton((btn) =>
        btn.setButtonText("View Devices Sync Status").onClick(() => {
          this.plugin.openDevicesModal();
        })
      );

    new Setting(containerEl)
      .setName("Auto-Sync Enabled")
      .setDesc("Maintain real-time WebSocket sync and automatic mobile wake-up catch-up.")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.autoSync).onChange(async (value) => {
          this.plugin.settings.autoSync = value;
          await this.plugin.savePluginState();
          await this.plugin.restartSync();
        })
      );

    new Setting(containerEl)
      .setName("Fallback Sync Interval (seconds)")
      .setDesc("Periodic HTTP catch-up interval (minimum 15s) if WebSocket is sleeping on mobile.")
      .addText((text) =>
        text
          .setPlaceholder("60")
          .setValue(String(this.plugin.settings.syncIntervalSec))
          .onChange(async (value) => {
            const parsed = Number.parseInt(value, 10);
            if (!Number.isNaN(parsed) && parsed >= 15) {
              this.plugin.settings.syncIntervalSec = parsed;
              await this.plugin.savePluginState();
            }
          })
      );

    new Setting(containerEl)
      .setName("Excluded Prefixes")
      .setDesc(
        `Comma-separated vault-only prefixes never synced to braind. Hard floor always protects: ${DEFAULT_EXCLUDED_PREFIXES.join(", ")}`
      )
      .addTextArea((area) => {
        area
          .setPlaceholder("Keys/,Finance/,.obsidian/,.trash/,.git/")
          .setValue(this.plugin.settings.excludedPrefixes.join(","))
          .onChange(async (value) => {
            this.plugin.settings.excludedPrefixes = parsePrefixList(value);
            await this.plugin.savePluginState();
          });
        area.inputEl.rows = 3;
      });

    // Connection test section
    const testResultEl = containerEl.createDiv();

    new Setting(containerEl)
      .setName("Test Connection")
      .setDesc("Verify Tailnet reachability, Bearer token auth, and current sync_seq cursor.")
      .addButton((btn) =>
        btn
          .setButtonText("Test Connection")
          .setCta()
          .onClick(async () => {
            btn.setDisabled(true);
            btn.setButtonText("Testing...");
            testResultEl.empty();
            const start = Date.now();
            try {
              const health = await this.plugin.api.health();
              const ms = Date.now() - start;
              const banner = testResultEl.createDiv({
                cls: "brain-test-result is-ok",
              });
              banner.setText(
                `Connected to braind (${ms} ms) — status: ${health.status}, server seq #${health.sync_seq ?? 0}, triage: ${health.triage_count ?? 0}, proposals: ${health.proposal_count ?? 0}, conflicts: ${health.conflict_count ?? 0}`
              );
              await this.plugin.restartSync();
            } catch (err) {
              const banner = testResultEl.createDiv({
                cls: "brain-test-result is-err",
              });
              banner.setText(
                `Connection failed: ${err instanceof Error ? err.message : String(err)}`
              );
            } finally {
              btn.setDisabled(false);
              btn.setButtonText("Test Connection");
            }
          })
      );

    containerEl.createEl("h3", { text: "Sync Cursor Maintenance" });

    new Setting(containerEl)
      .setName("Sync Cursor State")
      .setDesc(
        `Local cursor: #${this.plugin.syncEngine.getLastSyncSeq()} · Tracked files: ${Object.keys(this.plugin.syncEngine.getKnownHashesSnapshot()).length}`
      )
      .addButton((btn) =>
        btn.setButtonText("Force Full Sync Now").onClick(async () => {
          await this.plugin.runForceFullSync();
          this.display();
        })
      )
      .addButton((btn) =>
        btn
          .setButtonText("Reset Cursor to #0")
          .setWarning()
          .onClick(async () => {
            await this.plugin.resetSyncCursor();
            new Notice("Sync cursor reset to #0. Run Force Full Sync to re-catch up.");
            this.display();
          })
      );
  }
}
