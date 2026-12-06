import { App, Modal, Notice, TFile } from "obsidian";
import { BrainApiClient } from "../api";
import { TriageDecisionAction, TriageItem } from "../types";

export class TriageQueueModal extends Modal {
  private readonly api: BrainApiClient;
  private readonly onCountsChanged: (remainingCount: number) => void;
  private items: TriageItem[] = [];
  private loading = true;
  private errorMessage: string | null = null;

  constructor(
    app: App,
    api: BrainApiClient,
    onCountsChanged: (remainingCount: number) => void
  ) {
    super(app);
    this.api = api;
    this.onCountsChanged = onCountsChanged;
  }

  async onOpen(): Promise<void> {
    this.modalEl.addClass("brain-modal");
    await this.loadItems();
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private async loadItems(): Promise<void> {
    this.loading = true;
    this.errorMessage = null;
    this.render();
    try {
      const all = await this.api.getTriageQueue();
      this.items = all.filter((item) => item.status === "PENDING");
      this.onCountsChanged(this.items.length);
    } catch (err) {
      this.errorMessage = err instanceof Error ? err.message : String(err);
    } finally {
      this.loading = false;
      this.render();
    }
  }

  private async decide(
    item: TriageItem,
    action: TriageDecisionAction,
    treePath?: string,
    lock?: boolean
  ): Promise<void> {
    try {
      await this.api.decideTriage(item.id, action, treePath, lock);
      this.items = this.items.filter((x) => x.id !== item.id);
      this.onCountsChanged(this.items.length);
      const label =
        action === "approve"
          ? `Approved → ${treePath ?? item.suggested_path}`
          : action === "override"
            ? `Moved → ${treePath}`
            : action === "lock"
              ? `Locked at ${treePath ?? item.suggested_path}`
              : "Dismissed";
      new Notice(`Jev Triage: ${label}`);
      this.render();
    } catch (err) {
      new Notice(
        `Jev Triage failed: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  private async openNote(relPath?: string): Promise<void> {
    if (!relPath) return;
    const file = this.app.vault.getAbstractFileByPath(relPath);
    if (file instanceof TFile) {
      await this.app.workspace.getLeaf(false).openFile(file);
      this.close();
    } else {
      new Notice(`Note not yet in local vault: ${relPath}`);
    }
  }

  private render(): void {
    const { contentEl } = this;
    contentEl.empty();

    const header = contentEl.createDiv({ cls: "brain-modal-header" });
    const titleWrap = header.createDiv();
    titleWrap.createEl("h2", { text: "Jev Triage Queue" });
    titleWrap.createDiv({
      cls: "brain-modal-subtitle",
      text: `${this.items.length} pending ${this.items.length === 1 ? "note" : "notes"} awaiting placement`,
    });

    const refreshBtn = header.createEl("button", { text: "Refresh" });
    refreshBtn.addEventListener("click", () => void this.loadItems());

    if (this.loading) {
      contentEl.createDiv({
        cls: "brain-empty-state",
        text: "Loading Jev triage queue from braind...",
      });
      return;
    }

    if (this.errorMessage) {
      contentEl.createDiv({
        cls: "brain-empty-state",
        text: `Failed to load triage queue: ${this.errorMessage}`,
      });
      return;
    }

    if (this.items.length === 0) {
      contentEl.createDiv({
        cls: "brain-empty-state",
        text: "Inbox zero — no low-confidence Jev items pending triage.",
      });
      return;
    }

    const list = contentEl.createDiv({ cls: "brain-card-list" });
    for (const item of this.items) {
      const card = list.createDiv({ cls: "brain-card" });

      const head = card.createDiv({ cls: "brain-card-head" });
      const meta = head.createDiv();
      const titleEl = meta.createDiv({
        cls: "brain-card-title",
        text: item.title || item.rel_path || item.note_id,
      });
      titleEl.addEventListener("click", () => void this.openNote(item.rel_path));
      if (item.rel_path) {
        meta.createDiv({ cls: "brain-card-path", text: item.rel_path });
      }

      const badges = card.createDiv({ cls: "brain-badges" });
      badges.createSpan({
        cls: `brain-badge ${item.confidence >= 0.75 ? "is-good" : "is-warn"}`,
        text: `Top confidence ${(item.confidence * 100).toFixed(0)}%`,
      });
      if (item.maturity_score !== null && item.maturity_score !== undefined) {
        badges.createSpan({
          cls: "brain-badge is-info",
          text: `Maturity ${item.maturity_score.toFixed(1)}/5`,
        });
      }
      if (item.sensitive_prob >= 0.2) {
        badges.createSpan({
          cls: "brain-badge is-danger",
          text: `Sensitive flag ${(item.sensitive_prob * 100).toFixed(0)}%`,
        });
      }
      if (item.public_prob >= 0.7) {
        badges.createSpan({
          cls: "brain-badge is-good",
          text: `Garden candidate ${(item.public_prob * 100).toFixed(0)}%`,
        });
      }

      // Top-3 candidates with probability bars
      const candidatesEl = card.createDiv({ cls: "brain-candidates" });
      const topCandidates = item.top_candidates.slice(0, 3);
      topCandidates.forEach((cand, idx) => {
        const row = candidatesEl.createDiv({ cls: "brain-candidate-row" });
        row.createSpan({
          cls: "brain-candidate-label",
          text: `${idx + 1}. ${cand.label}`,
        });

        const track = row.createDiv({ cls: "brain-prob-track" });
        const fill = track.createDiv({ cls: "brain-prob-fill" });
        const pct = Math.max(0, Math.min(100, Math.round(cand.probability * 100)));
        fill.style.width = `${pct}%`;

        row.createSpan({
          cls: "brain-prob-pct",
          text: `${pct}%`,
        });

        const pickBtn = row.createEl("button", {
          text: idx === 0 ? "Approve" : "Pick",
          cls: idx === 0 ? "mod-cta" : "",
        });
        pickBtn.addEventListener("click", () => {
          const action: TriageDecisionAction = idx === 0 ? "approve" : "override";
          void this.decide(item, action, cand.label, false);
        });
      });

      const actions = card.createDiv({ cls: "brain-actions" });

      const lockBtn = actions.createEl("button", {
        text: "Approve & Lock",
      });
      lockBtn.addEventListener("click", () => {
        void this.decide(item, "lock", item.suggested_path, true);
      });

      const dismissBtn = actions.createEl("button", {
        text: "Dismiss",
      });
      dismissBtn.addEventListener("click", () => {
        void this.decide(item, "dismiss");
      });

      if (item.rel_path) {
        const openBtn = actions.createEl("button", { text: "Open Note" });
        openBtn.addEventListener("click", () => void this.openNote(item.rel_path));
      }
    }
  }
}
