/**
 * The host functions the engine may ask the interface for (plan, 4.3): file
 * pickers, a confirmation, opening and revealing a file. Each answers one
 * request and decides nothing.
 */
import { App, Modal, Setting } from "obsidian";
import type { HostHandlers } from "../../packages/protocol/client.ts";
import { t } from "./i18n.ts";
import { checkedPath } from "./open-check.ts";

declare const require: (id: string) => any;

function electron() {
  try {
    return require("electron");
  } catch {
    return null;
  }
}

function dialog() {
  const e = electron();
  return e?.remote?.dialog ?? null;
}

class ConfirmModal extends Modal {
  private answered = false;
  constructor(
    app: App,
    private readonly message: string,
    private readonly detail: string,
    private readonly action: string,
    private readonly done: (ok: boolean) => void,
  ) {
    super(app);
  }
  override onOpen() {
    this.setTitle(this.message);
    if (this.detail) this.contentEl.createEl("p", { text: this.detail });
    new Setting(this.contentEl)
      .addButton((b) =>
        b.setButtonText(t("Cancel")).onClick(() => this.close()),
      )
      .addButton((b) =>
        b
          .setButtonText(this.action)
          .setWarning()
          .onClick(() => {
            this.answered = true;
            this.done(true);
            this.close();
          }),
      );
  }
  override onClose() {
    if (!this.answered) this.done(false);
    this.contentEl.empty();
  }
}

/** Choose one file on this computer with the system's dialog, of the given extensions; null when cancelled or when there is no dialog. */
export async function chooseFile(name: string, extensions: string[]): Promise<string | null> {
  const d = dialog();
  if (!d) return null;
  const r = await d.showOpenDialog({ properties: ["openFile"], filters: [{ name, extensions }] });
  return r.canceled ? null : (r.filePaths[0] ?? null);
}

/**
 * Open a file or folder in the application the system gives it, after the open check (open-check.ts) as the last
 * step; throws the refusal, in the person's words, when the check refuses it.
 */
export async function openWithSystem(target: string): Promise<void> {
  const shell = electron()?.shell;
  if (!shell?.openPath) throw new Error(t("This Obsidian cannot open files"));
  const error = await shell.openPath(await checkedPath(target));
  if (error) throw new Error(error);
}

export function hostFunctions(app: App): HostHandlers {
  return {
    async pickFiles(p: { multiple?: boolean; folders?: boolean }) {
      const d = dialog();
      if (!d) throw new Error("This Obsidian cannot show a file picker");
      // With folders, a folder may be chosen as well as a file (data outside the vault).
      const properties: ("openFile" | "openDirectory" | "multiSelections")[] = ["openFile"];
      if (p.folders) properties.push("openDirectory");
      if (p.multiple !== false) properties.push("multiSelections");
      const r = await d.showOpenDialog({ properties });
      return r.canceled ? null : r.filePaths;
    },
    async pickSavePath(p: { defaultName?: string; extensions?: string[] }) {
      const d = dialog();
      if (!d) throw new Error("This Obsidian cannot show a file picker");
      const r = await d.showSaveDialog({
        defaultPath: p.defaultName,
        filters: p.extensions?.length ? [{ name: p.extensions.join(", "), extensions: p.extensions }] : undefined,
      });
      return r.canceled ? null : (r.filePath ?? null);
    },
    confirm(p: { message: string; detail?: string; vars?: Record<string, string>; action?: string }) {
      return new Promise<boolean>((resolve) =>
        new ConfirmModal(
          app,
          t(p.message, p.vars),
          p.detail ? t(p.detail, p.vars) : "",
          t(p.action ?? "OK"),
          resolve,
        ).open(),
      );
    },
    // Each of these checks the path itself as its last step before the system has it (open-check.ts), and hands
    // the system only the path the check answered; a refusal answers the request with an error in the person's words.
    async open(p: { path: string }) {
      await openWithSystem(p.path);
      return true;
    },
    async reveal(p: { path: string }) {
      const shell = electron()?.shell;
      if (!shell?.showItemInFolder) throw new Error(t("This Obsidian cannot open files"));
      shell.showItemInFolder(await checkedPath(p.path));
      return true;
    },
    /** Open a folder as a vault in a new window, as Obsidian's own "Open folder as vault" does. */
    async openVault(p: { path: string }) {
      const ipc = electron()?.ipcRenderer;
      const folder = await checkedPath(p.path);
      if (ipc?.sendSync) {
        const r = ipc.sendSync("vault-open", folder, false);
        if (r === true || r === undefined) return true;
      }
      window.open(`obsidian://open?path=${encodeURIComponent(folder)}`);
      return true;
    },
  };
}

/**
 * Ask for text; resolves to null when cancelled. One line, unless `lines` asks for a box of that many (Enter then
 * starts a new line and Cmd or Ctrl+Enter answers); `value` is the text it opens with, to be changed rather than typed
 * again. Enter while an input method is composing never answers.
 */
export function askText(app: App, title: string, placeholder = "", options: { lines?: number; value?: string } = {}): Promise<string | null> {
  return new Promise((resolve) => {
    let value = options.value ?? "";
    let done = false;
    const modal = new (class extends Modal {
      override onOpen() {
        this.setTitle(title);
        const input: HTMLInputElement | HTMLTextAreaElement = options.lines
          ? this.contentEl.createEl("textarea", { placeholder, cls: "scholay-text-input", attr: { rows: String(options.lines) } })
          : this.contentEl.createEl("input", { type: "text", placeholder, cls: "scholay-text-input" });
        input.value = value;
        (input as HTMLElement).addEventListener("input", () => (value = input.value));
        (input as HTMLElement).addEventListener("keydown", (ev) => {
          if (ev.key !== "Enter" || ev.isComposing) return;
          if (options.lines && !ev.metaKey && !ev.ctrlKey) return;
          ev.preventDefault();
          finish(true);
        });
        new Setting(this.contentEl)
          .addButton((b) => b.setButtonText(t("Cancel")).onClick(() => finish(false)))
          .addButton((b) => b.setButtonText(t("OK")).setCta().onClick(() => finish(true)));
        window.setTimeout(() => input.focus(), 0);
      }
      override onClose() {
        if (!done) resolve(null);
        this.contentEl.empty();
      }
    })(app);
    const finish = (ok: boolean) => {
      done = true;
      resolve(ok && value.trim() ? value.trim() : null);
      modal.close();
    };
    modal.open();
  });
}
