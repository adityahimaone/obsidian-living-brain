import { App, Modal, Notice, TFile } from "obsidian";
import { BrainApiClient } from "../api";
import { StagedProposal } from "../types";
import { classifyDiffLine } from "../utils";

export class ProposalsModal extends Modal {
  private readonly api: BrainApiClient;
  private readonly onApproved: () => Promise<void>;
  private readonly onCountsChanged: (openCount: number) => void;
  private proposals: StagedProposal[] = [];
  private loading = true;
  private errorMessage: string | null = null;

  constructor(
    app: App,
    api: BrainApiClient,
    onApproved: () => Promise<void>,
    onCountsChanged: (openCount: number) => void
  ) {
    super(app);
    this.api = api;
    this.onApproved = onApproved;
    this.onCountsChanged = onCountsChanged;
  }

  async onOpen(): Promise<void> {
    this.modalEl.addClass("brain-modal");
    await this.loadProposals();
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private async loadProposals(): Promise<void> {
    this.loading = true;
    this.errorMessage = null;
    this.render();
    try {
      const all = await this.api.getProposals();
      this.proposals = all.filter(
        (p) => p.status === "OPEN" || p.status === "STALE"
      );
      this.onCountsChanged(
        this.proposals.filter((p) => p.status === "OPEN").length
      );
    } catch (err) {
      this.errorMessage = err instanceof Error ? err.message : String(err);
    } finally {
      this.loading = false;
      this.render();
    }
  }

  private async decide(
    proposal: StagedProposal,
    action: "approve" | "reject"
  ): Promise<void> {
    try {
      await this.api.decideProposal(proposal.id, action);
      this.proposals = this.proposals.filter((p) => p.id !== proposal.id);
      this.onCountsChanged(
        this.proposals.filter((p) => p.status === "OPEN").length
      );
      new Notice(
        action === "approve"
          ? `Approved proposal from ${proposal.agent_id}`
          : `Rejected proposal from ${proposal.agent_id}`
      );
      if (action === "approve") {
        await this.onApproved();
      }
      this.render();
    } catch (err) {
      new Notice(
        `Proposal ${action} failed: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  private async openTargetNote(relPath?: string): Promise<void> {
    if (!relPath) return;
    const file = this.app.vault.getAbstractFileByPath(relPath);
    if (file instanceof TFile) {
      await this.app.workspace.getLeaf(false).openFile(file);
      this.close();
    } else {
      new Notice(`Target note not in local vault: ${relPath}`);
    }
  }

  private render(): void {
    const { contentEl } = this;
    contentEl.empty();

    const header = contentEl.createDiv({ cls: "brain-modal-header" });
    const titleWrap = header.createDiv();
    titleWrap.createEl("h2", { text: "Staged Agent Proposals" });
    titleWrap.createDiv({
      cls: "brain-modal-subtitle",
      text: `${this.proposals.length} pending ${this.proposals.length === 1 ? "proposal" : "proposals"} against human notes`,
    });

    const refreshBtn = header.createEl("button", { text: "Refresh" });
    refreshBtn.addEventListener("click", () => void this.loadProposals());

    if (this.loading) {
      contentEl.createDiv({
        cls: "brain-empty-state",
        text: "Loading staged agent proposals...",
      });
      return;
    }

    if (this.errorMessage) {
      contentEl.createDiv({
        cls: "brain-empty-state",
        text: `Failed to load proposals: ${this.errorMessage}`,
      });
      return;
    }

    if (this.proposals.length === 0) {
      contentEl.createDiv({
        cls: "brain-empty-state",
        text: "No staged agent proposals pending review.",
      });
      return;
    }

    const list = contentEl.createDiv({ cls: "brain-card-list" });
    for (const proposal of this.proposals) {
      const card = list.createDiv({ cls: "brain-card" });

      const head = card.createDiv({ cls: "brain-card-head" });
      const meta = head.createDiv();
      const titleEl = meta.createDiv({
        cls: "brain-card-title",
        text:
          proposal.target_title ||
          proposal.target_rel_path ||
          proposal.target_note_id,
      });
      titleEl.addEventListener(
        "click",
        () => void this.openTargetNote(proposal.target_rel_path)
      );
      if (proposal.target_rel_path) {
        meta.createDiv({
          cls: "brain-card-path",
          text: proposal.target_rel_path,
        });
      }

      const badges = card.createDiv({ cls: "brain-badges" });
      badges.createSpan({
        cls: "brain-badge is-info",
        text: `agent: ${proposal.agent_id}`,
      });
      badges.createSpan({
        cls: `brain-badge ${proposal.status === "STALE" ? "is-warn" : "is-good"}`,
        text: proposal.status,
      });
      if (proposal.base_sha256) {
        badges.createSpan({
          cls: "brain-badge",
          text: `base ${proposal.base_sha256.slice(0, 8)}`,
        });
      }

      // Agent rationale
      card.createDiv({
        cls: "brain-rationale",
        text: proposal.rationale || "(No rationale provided)",
      });

      // Colored unified diff
      const diffEl = card.createDiv({ cls: "brain-diff" });
      const lines = (proposal.unified_diff || "").split(/\r?\n/);
      for (const line of lines) {
        const kind = classifyDiffLine(line);
        const cls =
          kind === "add"
            ? "brain-diff-line is-add"
            : kind === "del"
              ? "brain-diff-line is-del"
              : kind === "hunk"
                ? "brain-diff-line is-hunk"
                : kind === "meta"
                  ? "brain-diff-line is-meta"
                  : "brain-diff-line";
        diffEl.createDiv({ cls, text: line || " " });
      }

      const actions = card.createDiv({ cls: "brain-actions" });

      const approveBtn = actions.createEl("button", {
        text: proposal.status === "STALE" ? "Stale (Cannot Apply)" : "Approve & Apply",
        cls: proposal.status === "STALE" ? "" : "mod-cta",
      });
      if (proposal.status === "STALE") {
        approveBtn.disabled = true;
      } else {
        approveBtn.addEventListener(
          "click",
          () => void this.decide(proposal, "approve")
        );
      }

      const rejectBtn = actions.createEl("button", {
        text: "Reject",
        cls: "mod-warning",
      });
      rejectBtn.addEventListener(
        "click",
        () => void this.decide(proposal, "reject")
      );

      if (proposal.target_rel_path) {
        const openBtn = actions.createEl("button", { text: "Open Target Note" });
        openBtn.addEventListener(
          "click",
          () => void this.openTargetNote(proposal.target_rel_path)
        );
      }
    }
  }
}
