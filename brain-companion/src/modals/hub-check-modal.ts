import { App, Modal, Notice, Setting } from "obsidian";
import { SyncEngine } from "../sync";
import { HubCheck } from "../types";

/** Shows what differs from the hub, and changes it only after a click. */
export class HubCheckModal extends Modal {
  constructor(app: App, private readonly engine: SyncEngine) {
    super(app);
  }

  async onOpen(): Promise<void> {
    this.modalEl.addClass("brain-modal");
    this.contentEl.createEl("h3", { text: "Check against the hub" });
    const status = this.contentEl.createEl("p", { text: "Comparing…" });
    let check: HubCheck;
    try {
      check = await this.engine.checkAgainstHub();
    } catch (err) {
      status.setText(err instanceof Error ? err.message : String(err));
      return;
    }
    const groups: [string, string[]][] = [
      ["To download from the hub", check.missing],
      ["Different (your version is kept as a copy if it has unsent edits)", check.different],
      ["Only here, to send to the hub", check.newHere],
      ["Deleted on the hub, to move to .trash", check.goneOnHub],
    ];
    const total = groups.reduce((n, [, paths]) => n + paths.length, 0);
    status.setText(total ? `${total} files differ.` : "Everything matches.");
    if (!total) return;
    for (const [title, paths] of groups) {
      if (!paths.length) continue;
      this.contentEl.createEl("h4", { text: `${title}: ${paths.length}` });
      const list = this.contentEl.createEl("ul");
      for (const path of paths.slice(0, 20)) list.createEl("li", { text: path });
      if (paths.length > 20) list.createEl("li", { text: `and ${paths.length - 20} more` });
    }
    new Setting(this.contentEl).addButton((button) =>
      button
        .setButtonText("Repair")
        .setCta()
        .onClick(async () => {
          button.setDisabled(true);
          try {
            await this.engine.repairFromCheck(check);
            new Notice("Brain Sync: repaired.");
            this.close();
          } catch (err) {
            new Notice(err instanceof Error ? err.message : String(err), 8000);
            button.setDisabled(false);
          }
        })
    );
  }

  onClose(): void {
    this.contentEl.empty();
  }
}
