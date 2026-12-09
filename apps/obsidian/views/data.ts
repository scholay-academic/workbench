import { ItemView, Notice, TFile, TFolder, setIcon, type WorkspaceLeaf } from "obsidian";
import type { EngineLink } from "../engine-link.ts";
import { t, tc, tError } from "../i18n.ts";
import { vaultPathOf } from "../current-project.ts";
import { pageHead } from "./page-head.ts";
import { askText } from "../host.ts";
import { pinFrom } from "../../../packages/core/web-links.ts";
import { collectionLabel } from "./library.ts";

export const DATA_VIEW = "scholay-data";

type DatasetVersion = {
  id: string;
  title: string;
  sourcePath: string;
  rows: number;
  columns: string[];
  registeredAt: number;
  selectedForWriting?: boolean;
  link?: { url: string; pin?: { kind: string; value: string }; openUrl: string; exact: boolean };
};

type OutsideRecord = {
  id: string;
  title: string;
  path: string;
  kind: "file" | "folder";
  files: number;
  bytes: number;
  registeredAt: number;
  supersedes?: string;
  skipped: string[];
  lastCheck?: { at: number; state: "same" | "changed" | "missing" | "unreadable"; full: boolean; changed: number; added: number; removed: number; examples: { changed: string[]; added: string[]; removed: string[] } };
};

/** A size in bytes as KB, MB or GB. */
function sizeText(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let n = bytes / 1024;
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toFixed(n < 10 ? 1 : 0)} ${units[i]}`;
}

/** The folders of a project that are not its manuscript, shown with their files. */
const folders = ["data", "notes", "figures"];

/**
 * The project's data (design, 4): everything of the project that is not the
 * manuscript. The datasets registered for analysis and writing, then the
 * files kept in the project's data, notes and figures folders. A kind of
 * file gets a page of its own only when it proves to matter.
 */
export class DataView extends ItemView {
  private off: (() => void) | null = null;
  private turn = 0;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly link: EngineLink,
    private readonly project: () => Promise<string | null>,
  ) {
    super(leaf);
  }
  getViewType() {
    return DATA_VIEW;
  }
  getDisplayText() {
    return t("Data");
  }
  override getIcon() {
    return "database";
  }

  override async onOpen() {
    this.contentEl.addClass("scholay-page", "scholay-data");
    this.off = this.link.onEvent((e) => {
      if (e?.type === "project/changed") void this.refresh();
    });
    this.registerEvent(this.app.vault.on("create", () => void this.refresh()));
    this.registerEvent(this.app.vault.on("delete", () => void this.refresh()));
    await this.refresh();
  }
  override async onClose() {
    this.off?.();
  }

  async refresh() {
    const turn = ++this.turn;
    const projectId = await this.project();
    const root = this.contentEl;
    if (turn !== this.turn) return;
    root.empty();
    pageHead(root, "database", t("Data"));
    const body = root.createDiv({ cls: "scholay-page-body" });
    if (!projectId) {
      body.createEl("p", { cls: "scholay-empty", text: t("No project is open. Choose one under Projects, on the left.") });
      return;
    }
    let versions: DatasetVersion[] = [];
    try {
      versions = (await this.link.call<{ versions: DatasetVersion[] }>("datasets.list", { projectId })).versions;
    } catch (e) {
      body.createEl("p", { cls: "scholay-error", text: tError(e) });
      return;
    }
    if (turn !== this.turn) return;

    // Datasets: one row per file, its latest version first.
    const head = body.createDiv({ cls: "scholay-section-head scholay-data-head" });
    head.createSpan({ text: t("Registered datasets") });
    head.createEl("button", { text: t("Add a link") }).onclick = () => void this.addLink(projectId);
    const bySource = new Map<string, DatasetVersion[]>();
    const grid = body.createDiv({ cls: "scholay-data-cards" });
    for (const v of [...versions].sort((a, b) => b.registeredAt - a.registeredAt)) bySource.set(v.sourcePath, [...(bySource.get(v.sourcePath) ?? []), v]);
    if (!bySource.size) body.createDiv({ cls: "scholay-meta scholay-note", text: t("No dataset is registered yet. Register one from the Output page to use it in an analysis.") });
    // One card a dataset: its name and size; the file by its name, its folder on hover; whether writing uses it.
    for (const [source, list] of bySource) {
      const v = list[0];
      const card = grid.createDiv({ cls: "scholay-data-card" });
      const top = card.createDiv({ cls: "scholay-data-card-head" });
      setIcon(top.createSpan({ cls: "scholay-data-icon" }), v.link ? "link" : "table");
      top.createSpan({ cls: "scholay-title", text: v.title || source, attr: { title: v.title || source } });
      const what = v.link
        ? [new URL(v.link.url).hostname, v.link.pin ? v.link.pin.value.slice(0, 12) : t("version not given"), v.link.pin && !v.link.exact ? t("the page may have changed") : ""]
        : [tc(v.rows, "{count} row", "{count} rows"), tc(v.columns.length, "{count} column", "{count} columns")];
      card.createDiv({ cls: "scholay-meta", text: [...what, tc(list.length, "{count} version", "{count} versions")].filter(Boolean).join(" · ") });
      const foot = card.createDiv({ cls: "scholay-data-card-line" });
      if (!v.link) foot.createSpan({ cls: "scholay-data-path", text: source.split("/").pop()!, attr: { title: source } });
      if (v.selectedForWriting) foot.createSpan({ cls: "scholay-data-used", text: t("used for writing") });
      if (v.link) {
        const url = v.link.openUrl;
        const open = card.createDiv({ cls: "scholay-data-card-foot" }).createEl("button", { text: t("Open") });
        open.setAttr("title", url);
        open.onclick = () => window.open(url);
      }
    }

    // Data outside the vault (writing-model, 3.4): registered by path and digest, never copied.
    const outside = await this.link.call<{ records: OutsideRecord[] }>("outside.list", { projectId }).catch(() => ({ records: [] as OutsideRecord[] }));
    if (turn !== this.turn) return;
    this.outsideSection(body, projectId, outside.records);

    // Records moved out of the library to this project's collections (R11): data whose files the library keeps,
    // manuscripts and works with where they are now.
    const moved = await this.link.call<{ itemId: string; title: string; collection: string; to: { kind: string; path?: string }; reason: string; files: number }[]>("collections.of", { projectId }).catch(() => []);
    if (turn !== this.turn) return;
    if (moved.length) {
      body.createDiv({ cls: "scholay-section-head", text: t("Records in this project's collections") });
      // Records moved for the same reason share it: said once above them, not under each.
      const byReason = new Map<string, typeof moved>();
      for (const m of moved) byReason.set(m.reason, [...(byReason.get(m.reason) ?? []), m]);
      for (const [reason, group] of byReason) {
        body.createDiv({ cls: "scholay-meta scholay-note scholay-data-reason", text: t(reason) });
        const list = body.createDiv({ cls: "scholay-data-list" });
        for (const m of group) {
          const row = list.createDiv({ cls: "scholay-data-row" });
          setIcon(row.createSpan({ cls: "scholay-data-icon" }), m.collection === "data" ? "database" : m.collection === "works" ? "package" : "file-text");
          const main = row.createDiv({ cls: "scholay-data-main" });
          main.createDiv({ cls: "scholay-title", text: m.title });
          // A path named by its digest is cut to the digest's first characters; the whole path on hover.
          const where = m.to.path ? m.to.path.replace(/[0-9a-f]{16,}/g, (h) => `${h.slice(0, 8)}…`) : "";
          const meta = main.createDiv({ cls: "scholay-meta", text: [t(collectionLabel[m.collection] ?? m.collection), where, m.files ? tc(m.files, "{count} file", "{count} files") : ""].filter(Boolean).join(" · ") });
          if (m.to.path) meta.setAttr("title", m.to.path);
        }
      }
    }

    // The other files of the project, by folder.
    body.createDiv({ cls: "scholay-section-head", text: t("Files in the project") });
    let any = false;
    for (const name of folders) {
      const folder = this.app.vault.getAbstractFileByPath(vaultPathOf(name));
      if (!(folder instanceof TFolder)) continue;
      const files: TFile[] = [];
      const walk = (f: TFolder) => {
        for (const c of f.children) {
          if (c instanceof TFile) files.push(c);
          else if (c instanceof TFolder) walk(c);
        }
      };
      walk(folder);
      const group = body.createDiv({ cls: "scholay-data-group" });
      const head = group.createDiv({ cls: "scholay-data-folder" });
      setIcon(head.createSpan({ cls: "scholay-data-icon" }), "folder");
      head.createSpan({ cls: "scholay-title", text: `${name}/` });
      head.createSpan({ cls: "scholay-meta", text: tc(files.length, "{count} file", "{count} files") });
      if (files.length) any = true;
      for (const f of files.sort((a, b) => a.path.localeCompare(b.path)).slice(0, 200)) {
        const link = group.createEl("a", { cls: "scholay-data-file", href: "#", text: f.path.slice(folder.path.length + 1) });
        link.onclick = (ev) => {
          ev.preventDefault();
          void this.app.workspace
            .getLeaf("tab")
            .openFile(f, { active: true })
            .catch((e) => new Notice(tError(e)));
        };
      }
    }
    if (!any) body.createDiv({ cls: "scholay-empty", text: t("The project's data, notes and figures folders are empty.") });
  }

  /** Each registration outside the vault with its place, size and last check, and what can be done with it. */
  private outsideSection(body: HTMLElement, projectId: string, records: OutsideRecord[]) {
    const head = body.createDiv({ cls: "scholay-section-head scholay-data-head" });
    head.createSpan({ text: t("Outside the vault") });
    head.createEl("button", { text: t("Register a file or folder") }).onclick = () => void this.outsideCall("outside.register", { projectId });
    if (!records.length) body.createDiv({ cls: "scholay-meta scholay-note", text: t("Large files that stay where they are, such as engineering models, circuits and firmware, can be registered by their path. Scholay reads them for their digests and never copies or changes them.") });
    for (const r of records) {
      const row = body.createDiv({ cls: "scholay-data-row scholay-outside-row" });
      setIcon(row.createSpan({ cls: "scholay-data-icon" }), r.kind === "folder" ? "folder-symlink" : "file-symlink");
      const main = row.createDiv({ cls: "scholay-data-main" });
      main.createDiv({ cls: "scholay-title", text: r.title });
      // The path is cut at its start when long, so its end stays in view; the inner span keeps it read left to right.
      const where = main.createDiv({ cls: "scholay-meta scholay-outside-path" });
      where.createSpan({ text: r.path, attr: { dir: "ltr" } });
      where.setAttr("title", r.path);
      main.createDiv({
        cls: "scholay-meta",
        text: [
          r.kind === "folder" ? tc(r.files, "{count} file", "{count} files") : "",
          sizeText(r.bytes),
          t("registered {date}", { date: new Date(r.registeredAt).toLocaleDateString() }),
          r.supersedes ? t("a newer version") : "",
          r.skipped.length ? tc(r.skipped.length, "{count} link not followed", "{count} links not followed") : "",
        ]
          .filter(Boolean)
          .join(" · "),
      });
      const c = r.lastCheck;
      if (c) {
        const state = main.createDiv({ cls: `scholay-meta scholay-outside-state is-${c.state}` });
        const when = new Date(c.at).toLocaleString();
        const label =
          c.state === "same"
            ? c.full ? t("The same, every file read ({when})", { when }) : t("The same by size and time ({when})", { when })
            : c.state === "changed"
              ? t("Changed: {changed} changed, {added} added, {removed} removed ({when})", { changed: String(c.changed), added: String(c.added), removed: String(c.removed), when })
              : c.state === "missing"
                ? t("Nothing is at this path any more ({when}); if it moved, say where", { when })
                : t("This path cannot be read ({when})", { when });
        state.setText(label);
        const examples = [...c.examples.changed, ...c.examples.added, ...c.examples.removed].slice(0, 8);
        if (c.state === "changed" && examples.length) state.setAttr("title", examples.join("\n"));
      }
      const actions = row.createDiv({ cls: "scholay-outside-actions" });
      actions.createEl("button", { text: t("Check") }).onclick = () => void this.outsideCall("outside.check", { projectId, id: r.id, full: false });
      actions.createEl("button", { text: t("Read every file") }).onclick = () => void this.outsideCall("outside.check", { projectId, id: r.id, full: true });
      if (c?.state === "changed") actions.createEl("button", { text: t("Register as a newer version") }).onclick = () => void this.outsideCall("outside.register", { projectId, path: r.path, replaces: r.id });
      if (c?.state === "missing") actions.createEl("button", { text: t("It moved…") }).onclick = () => void this.outsideCall("outside.relocate", { projectId, id: r.id });
      else actions.createEl("button", { text: t("Show") }).onclick = () => void this.link.call("outside.reveal", { projectId, id: r.id }).catch((e) => new Notice(tError(e)));
      actions.createEl("button", { text: t("Stop listing") }).onclick = async () => {
        try {
          await this.link.call("outside.forget", { projectId, id: r.id, forget: true });
          const n = new Notice(t("{title} is no longer listed. Click to list it again.", { title: r.title }), 8000);
          n.noticeEl.onclick = () => void this.link.call("outside.forget", { projectId, id: r.id, forget: false }).catch((e) => new Notice(tError(e)));
        } catch (e) {
          new Notice(tError(e));
        }
      };
    }
  }

  /** Registering and checking read every file, which takes a while for a large folder: say so while it runs. */
  private async outsideCall(name: string, input: Record<string, unknown>) {
    const reading = name === "outside.check" && !input.full ? null : new Notice(t("Reading the files; a large folder can take a minute"), 0);
    try {
      await this.link.call(name, input);
    } catch (e) {
      new Notice(tError(e), 10000);
    } finally {
      reading?.hide();
      void this.refresh();
    }
  }

  /** A web address as a dataset version: the address, then the version read (a commit, tag, release or date; may be left empty). */
  private async addLink(projectId: string) {
    const url = await askText(this.app, t("Add a link"), "https://");
    if (!url) return;
    const pinned = await askText(this.app, t("The version you read: a commit, tag, release or date (optional)"), "a1b2c3d / v1.2 / 2026-12-03");
    try {
      const pin = pinned ? pinFrom(pinned, url) : undefined;
      await this.link.call("datasets.register", { projectId, url, ...(pin ? { pin } : {}) });
    } catch (e) {
      new Notice(tError(e));
    }
  }
}
