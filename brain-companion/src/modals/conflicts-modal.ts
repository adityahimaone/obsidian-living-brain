import { App, Modal, Notice, TFile } from "obsidian";
import { BrainApiClient } from "../api";
import { ConflictFork } from "../types";
import { normalizeVaultPath, parseConflictForkPath } from "../utils";

export class ConflictsModal extends Modal {
  private readonly api: BrainApiClient;
  private readonly onResolved: () => Promise<void>;
  private readonly onCountsChanged: (remainingCount: number) => void;
  private conflicts: ConflictFork[] = [];
  private loading = true;

  constructor(
    app: App,
    api: BrainApiClient,
    onResolved: () => Promise<void>,
    onCountsChanged: (remainingCount: number) => void
  ) {
    super(app);
    this.api = api;
    this.onResolved = onResolved;
    this.onCountsChanged = onCountsChanged;
  }

  async onOpen(): Promise<void> {
    this.modalEl.addClass("brain-modal");
    await this.loadConflicts();
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private async loadConflicts(): Promise<void> {
    this.loading = true;
    this.render();

    const byForkPath = new Map<string, ConflictFork>();

    // 1. Pull server-tracked unresolved conflicts (if online)
    try {
      const serverConflicts = await this.api.getConflicts();
      for (const c of serverConflicts) {
        if (c.resolved_at) continue;
        const normFork = normalizeVaultPath(c.fork_path);
        byForkPath.set(normFork, {
          ...c,
          fork_path: normFork,
          original_path: normalizeVaultPath(c.original_path),
        });
      }
    } catch {
      // Offline fallback: still discover local _system/_conflicts/*.conflict.md files
    }

    // 2. Scan local vault for `_system/_conflicts/*.conflict.md`
    const allMd = this.app.vault.getMarkdownFiles();
    for (const file of allMd) {
      const norm = normalizeVaultPath(file.path);
      if (
        norm.startsWith("_system/_conflicts/") &&
        norm.endsWith(".conflict.md") &&
        !byForkPath.has(norm)
      ) {
        const parsed = parseConflictForkPath(norm);
        const guessedOriginal = this.guessOriginalPath(parsed.slug);
        byForkPath.set(norm, {
          original_path: guessedOriginal,
          fork_path: norm,
          losing_actor: parsed.losingActor,
          created_at: parsed.timestamp ?? undefined,
          resolved_at: null,
        });
      }
    }

    this.conflicts = Array.from(byForkPath.values());
    this.onCountsChanged(this.conflicts.length);
    this.loading = false;
    this.render();
  }

  private guessOriginalPath(slug: string): string {
    const targetName = `${slug.toLowerCase()}.md`;
    for (const file of this.app.vault.getMarkdownFiles()) {
      if (
        !file.path.startsWith("_system/_conflicts/") &&
        file.name.toLowerCase() === targetName
      ) {
        return file.path;
      }
    }
    return `${slug}.md`;
  }

  private async resolveKeepMain(conflict: ConflictFork): Promise<void> {
    try {
      if (conflict.id !== undefined) {
        await this.api.resolveConflict(conflict.id, "keep_main");
      }
      const forkFile = this.app.vault.getAbstractFileByPath(conflict.fork_path);
      if (forkFile instanceof TFile) {
        await this.app.vault.delete(forkFile);
      }
      this.conflicts = this.conflicts.filter(
        (c) => c.fork_path !== conflict.fork_path
      );
      this.onCountsChanged(this.conflicts.length);
      new Notice(`Kept main note and removed fork: ${conflict.fork_path}`);
      await this.onResolved();
      this.render();
    } catch (err) {
      new Notice(
        `Failed to resolve conflict: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  private async resolveKeepFork(conflict: ConflictFork): Promise<void> {
    try {
      const forkFile = this.app.vault.getAbstractFileByPath(conflict.fork_path);
      if (conflict.id !== undefined) {
        await this.api.resolveConflict(conflict.id, "keep_fork");
      } else if (forkFile instanceof TFile) {
        const forkContent = await this.app.vault.read(forkFile);
        const mainFile = this.app.vault.getAbstractFileByPath(
          conflict.original_path
        );
        if (mainFile instanceof TFile) {
          await this.app.vault.modify(mainFile, forkContent);
        } else {
          await this.app.vault.create(conflict.original_path, forkContent);
        }
        await this.app.vault.delete(forkFile);
      }

      // Clean up local fork if still present
      const remainingFork = this.app.vault.getAbstractFileByPath(
        conflict.fork_path
      );
      if (remainingFork instanceof TFile) {
        await this.app.vault.delete(remainingFork);
      }

      this.conflicts = this.conflicts.filter(
        (c) => c.fork_path !== conflict.fork_path
      );
      this.onCountsChanged(this.conflicts.length);
      new Notice(`Promoted conflict fork into: ${conflict.original_path}`);
      await this.onResolved();
      this.render();
    } catch (err) {
      new Notice(
        `Failed to promote fork: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  private async openBoth(conflict: ConflictFork): Promise<void> {
    const mainFile = this.app.vault.getAbstractFileByPath(
      conflict.original_path
    );
    const forkFile = this.app.vault.getAbstractFileByPath(conflict.fork_path);

    if (mainFile instanceof TFile) {
      await this.app.workspace.getLeaf(false).openFile(mainFile);
    } else {
      new Notice(`Main note not found locally: ${conflict.original_path}`);
    }

    if (forkFile instanceof TFile) {
      const splitLeaf = this.app.workspace.getLeaf("split");
      await splitLeaf.openFile(forkFile);
    } else {
      new Notice(`Conflict fork not found locally: ${conflict.fork_path}`);
    }

    this.close();
  }

  private render(): void {
    const { contentEl } = this;
    contentEl.empty();

    const header = contentEl.createDiv({ cls: "brain-modal-header" });
    const titleWrap = header.createDiv();
    titleWrap.createEl("h2", { text: "Conflict Forks (_system/_conflicts)" });
    titleWrap.createDiv({
      cls: "brain-modal-subtitle",
      text: `${this.conflicts.length} unresolved ${this.conflicts.length === 1 ? "conflict" : "conflicts"}`,
    });

    const refreshBtn = header.createEl("button", { text: "Refresh" });
    refreshBtn.addEventListener("click", () => void this.loadConflicts());

    if (this.loading) {
      contentEl.createDiv({
        cls: "brain-empty-state",
        text: "Scanning conflict forks...",
      });
      return;
    }

    if (this.conflicts.length === 0) {
      contentEl.createDiv({
        cls: "brain-empty-state",
        text: "Zero unresolved conflict forks. All devices are in agreement.",
      });
      return;
    }

    const list = contentEl.createDiv({ cls: "brain-card-list" });
    for (const conflict of this.conflicts) {
      const card = list.createDiv({ cls: "brain-card" });

      const head = card.createDiv({ cls: "brain-card-head" });
      const meta = head.createDiv();
      meta.createDiv({
        cls: "brain-card-title",
        text: conflict.original_path,
      });
      meta.createDiv({
        cls: "brain-card-path",
        text: `Fork: ${conflict.fork_path}`,
      });

      const badges = card.createDiv({ cls: "brain-badges" });
      badges.createSpan({
        cls: "brain-badge is-warn",
        text: `losing actor: ${conflict.losing_actor}`,
      });
      if (conflict.created_at) {
        badges.createSpan({
          cls: "brain-badge",
          text: conflict.created_at,
        });
      }

      const actions = card.createDiv({ cls: "brain-actions" });

      const keepMainBtn = actions.createEl("button", {
        text: "Keep Main",
        cls: "mod-cta",
      });
      keepMainBtn.addEventListener(
        "click",
        () => void this.resolveKeepMain(conflict)
      );

      const keepForkBtn = actions.createEl("button", {
        text: "Keep Fork",
        cls: "mod-warning",
      });
      keepForkBtn.addEventListener(
        "click",
        () => void this.resolveKeepFork(conflict)
      );

      const openBothBtn = actions.createEl("button", {
        text: "Open Both Side-by-Side",
      });
      openBothBtn.addEventListener("click", () => void this.openBoth(conflict));
    }
  }
}
