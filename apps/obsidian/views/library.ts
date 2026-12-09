import { ItemView, Menu, Notice, setIcon, type WorkspaceLeaf } from "obsidian";
import type { Item, Snapshot, Tag } from "../../../packages/core/records.ts";
import { displayResourceForm } from "../../../packages/core/resource-classify.ts";
import { shortTagName } from "../../../packages/core/tag-name.ts";
import type { EngineLink } from "../engine-link.ts";
import { t, tc, tError } from "../i18n.ts";
import { askText } from "../host.ts";
import { undoNotice } from "../undo-notice.ts";
import { RecordModal, SourceSearch } from "./record.ts";

export const LIBRARY_VIEW = "scholay-library";

const formLabel: Record<string, string> = {
  publication: /*i18n*/ "Publication",
  patent: /*i18n*/ "Patent document",
  dataset: /*i18n*/ "Dataset",
  manuscript: /*i18n*/ "Manuscript",
  media: /*i18n*/ "Media",
  output: /*i18n*/ "Output",
  other: /*i18n*/ "Other",
};

export const collectionLabel: Record<string, string> = {
  manuscripts: /*i18n*/ "Manuscripts",
  data: /*i18n*/ "Data",
  works: /*i18n*/ "Works",
};

/**
 * The library: every record once, with its files, tags and the projects that
 * draw on it. Import, tag, remove with undo, and BibTeX export, each through
 * one catalogue operation.
 */
export class LibraryView extends ItemView {
  private snapshot: Snapshot | null = null;
  private query = "";
  private tagFilter = new Set<string>();
  private selected = new Set<string>();
  private showRemoved = false;
  /** The library is literature; records moved to a project's manuscripts, data or works are shown only on asking (R11). */
  private showMoved = false;
  private off: (() => void) | null = null;
  private refreshTimer: number | null = null;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly link: EngineLink,
    private readonly openSource: (assetId: string, page?: number) => void,
    private readonly project: () => Promise<string | null> = async () => null,
  ) {
    super(leaf);
  }

  getViewType() {
    return LIBRARY_VIEW;
  }
  getDisplayText() {
    return t("Library");
  }
  override getIcon() {
    return "library";
  }

  override async onOpen() {
    this.off = this.link.onEvent((e) => {
      if (e?.type === "library/changed") this.scheduleRefresh();
    });
    await this.refresh();
  }

  override async onClose() {
    this.off?.();
  }

  private scheduleRefresh() {
    if (this.refreshTimer) window.clearTimeout(this.refreshTimer);
    this.refreshTimer = window.setTimeout(() => void this.refresh(), 150);
  }

  async refresh() {
    try {
      this.snapshot = await this.link.call<Snapshot>("library.snapshot");
    } catch (e) {
      this.snapshot = null;
      this.renderError(e);
      return;
    }
    this.render();
  }

  private renderError(e: unknown) {
    const root = this.contentEl;
    root.empty();
    root.addClass("scholay-library");
    root.createEl("p", { cls: "scholay-error", text: t("The engine could not be reached: {reason}", { reason: tError(e) }) });
    const retry = root.createEl("button", { text: t("Try again") });
    retry.onclick = () => void this.refresh();
  }

  private visibleItems(s: Snapshot) {
    const q = this.query.trim().toLocaleLowerCase();
    return s.items
      .filter((i) => this.showRemoved || !i.removed)
      .filter((i) => (this.showMoved ? !!i.moved : !i.moved))
      .filter((i) => [...this.tagFilter].every((tag) => i.tagIds.includes(tag)))
      .filter(
        (i) =>
          !q ||
          [i.title, i.authors, i.doi, i.keywords, String(i.metadata.year ?? "")]
            .join(" ")
            .toLocaleLowerCase()
            .includes(q),
      )
      .sort((a, b) => a.title.localeCompare(b.title));
  }

  private render() {
    const s = this.snapshot;
    if (!s) return;
    const root = this.contentEl;
    root.empty();
    root.addClass("scholay-library");

    const live = s.items.filter((i) => !i.removed && !i.moved);
    const moved = s.items.filter((i) => !i.removed && i.moved).length;
    const counts = root.createDiv({ cls: "scholay-counts" });
    counts.setText(
      [
        tc(live.length, "{count} record", "{count} records"),
        tc(s.assets.length, "{count} file", "{count} files"),
        tc(s.tags.length, "{count} tag", "{count} tags"),
        tc(s.links.length, "{count} use in projects", "{count} uses in projects"),
      ].join(" · "),
    );
    const missing = s.assets.filter((a) => a.missing).length;
    if (missing) counts.createSpan({ cls: "scholay-warning", text: " · " + tc(missing, "{count} file missing", "{count} files missing") });

    // The search on a line of its own, the icons under it; the switch to other collections wraps rather than runs off the edge.
    const bar = root.createDiv({ cls: "scholay-toolbar scholay-library-bar" });
    const search = bar.createEl("input", {
      type: "search",
      placeholder: t("Search titles, authors, DOI"),
      value: this.query,
    });
    search.oninput = () => {
      this.query = search.value;
      this.renderList();
    };
    this.button(bar, "text-search", t("Search the text of the sources…"), () =>
      new SourceSearch(this.app, this.link, new Map(s.items.map((i) => [i.id, i.title])), (assetId, page) => this.openSource(assetId, page)).open(),
    );
    this.button(bar, "file-plus", t("Import files…"), () => void this.importFiles());
    this.button(bar, "link", t("Add a work by its DOI…"), () => void this.addByDoi());
    this.button(bar, "tag", t("Tag…"), (ev) => this.tagMenu(ev));
    this.button(bar, "trash", t("Remove"), () => void this.remove());
    this.button(bar, "download", t("Export BibTeX…"), () => void this.exportBibtex());
    if (moved || this.showMoved) {
      const other = bar.createEl("button", {
        cls: "scholay-library-other" + (this.showMoved ? " mod-cta" : ""),
        text: this.showMoved ? t("Back to the literature") : tc(moved, "{count} record in other collections", "{count} records in other collections"),
        attr: { title: t("Manuscripts, data and outputs moved out of the library: their files stay where they were") },
      });
      other.onclick = () => {
        this.showMoved = !this.showMoved;
        this.selected.clear();
        this.render();
      };
    }

    const tags = root.createDiv({ cls: "scholay-tags" });
    for (const tag of [...s.tags].sort((a, b) => a.name.localeCompare(b.name))) {
      const n = live.filter((i) => i.tagIds.includes(tag.id)).length;
      const chip = tags.createEl("button", {
        cls: "scholay-tag" + (this.tagFilter.has(tag.id) ? " is-active" : ""),
        text: `${shortTagName(tag.name)} ${n}`,
        attr: { "data-tone": tag.color ?? "", title: tag.name },
      });
      chip.onclick = () => {
        if (this.tagFilter.has(tag.id)) this.tagFilter.delete(tag.id);
        else this.tagFilter.add(tag.id);
        this.render();
      };
    }

    root.createDiv({ cls: "scholay-list" });
    this.renderList();
  }

  private renderList() {
    const s = this.snapshot;
    const list = this.contentEl.querySelector<HTMLElement>(".scholay-list");
    if (!s || !list) return;
    list.empty();
    const items = this.visibleItems(s);
    const tagsById = new Map(s.tags.map((t) => [t.id, t]));
    const head = list.createDiv({ cls: "scholay-list-head" });
    const all = head.createEl("input", { type: "checkbox" });
    all.checked = items.length > 0 && items.every((i) => this.selected.has(i.id));
    all.onchange = () => {
      for (const i of items) all.checked ? this.selected.add(i.id) : this.selected.delete(i.id);
      this.renderList();
    };
    head.createSpan({
      text:
        tc(items.length, "{count} shown", "{count} shown") +
        (this.selected.size ? " · " + tc(this.selected.size, "{count} selected", "{count} selected") : ""),
    });
    for (const item of items) this.row(list, item, s, tagsById);
    if (!items.length) list.createEl("p", { cls: "scholay-empty", text: t("Nothing matches.") });
  }

  private row(list: HTMLElement, item: Item, s: Snapshot, tagsById: Map<string, Tag>) {
    const row = list.createDiv({ cls: "scholay-row" + (item.removed ? " is-removed" : "") });
    const box = row.createEl("input", { type: "checkbox" });
    box.checked = this.selected.has(item.id);
    box.onchange = () => {
      box.checked ? this.selected.add(item.id) : this.selected.delete(item.id);
      this.renderList();
    };
    const body = row.createDiv({ cls: "scholay-row-body" });
    body.createDiv({ cls: "scholay-title", text: item.title || t("Untitled") });
    const year = item.metadata.year ? String(item.metadata.year) : "";
    const files = s.assets.filter((a) => a.itemId === item.id);
    const uses = s.links.filter((l) => l.itemId === item.id).length;
    const meta = [
      item.authors,
      year,
      t(formLabel[displayResourceForm(item.form)] ?? "Other"),
      // A work known only by its reference has a record and no file.
      files.length ? tc(files.length, "{count} file", "{count} files") : item.moved ? "" : t("no file: a reference only"),
      uses ? tc(uses, "{count} project use", "{count} project uses") : "",
    ].filter(Boolean);
    body.createDiv({ cls: "scholay-meta", text: meta.join(" · ") });
    if (item.tagIds.length) {
      const chips = body.createDiv({ cls: "scholay-row-tags" });
      for (const id of item.tagIds) {
        const tag = tagsById.get(id);
        if (tag) chips.createSpan({ cls: "scholay-tag", text: shortTagName(tag.name), attr: { "data-tone": tag.color ?? "" } });
      }
    }
    if (files.some((f) => f.missing)) body.createDiv({ cls: "scholay-warning", text: t("A file is missing") });
    if (item.removed) body.createDiv({ cls: "scholay-meta", text: t("Removed from the library") });
    if (item.moved) {
      const project = s.projects.find((p) => p.id === item.moved!.projectId)?.name;
      body.createDiv({
        cls: "scholay-meta",
        text: [t(collectionLabel[item.moved.collection]), project ?? t("no project"), item.moved.to.path ?? ""].filter(Boolean).join(" · "),
      });
      body.createDiv({ cls: "scholay-meta", text: t(item.moved.reason) });
      const back = row.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("Put back in the library") } });
      setIcon(back, "undo-2");
      back.onclick = () =>
        void this.run(async () => {
          await this.link.call("collections.moveBack", { itemId: item.id });
          await this.refresh();
        });
    }
    const open = files.find((f) => !f.missing);
    const pdf = files.find((f) => !f.missing && /\.pdf$/i.test(f.name));
    if (pdf) {
      // A PDF is read in Sources: its pages beside their text.
      body.addClass("is-clickable");
      body.onclick = () => this.openSource(pdf.id);
    } else if (open) {
      body.addClass("is-clickable");
      body.onclick = () => void this.run(() => this.link.call("library.open", { assetId: open.id }));
    }
    if (open) {
      const ext = row.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("Open the file") } });
      setIcon(ext, "external-link");
      ext.onclick = () => void this.run(() => this.link.call("library.open", { assetId: open.id }));
    }
    const edit = row.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("Edit the record…") } });
    setIcon(edit, "pencil");
    edit.onclick = async () => new RecordModal(this.app, this.link, item, s, await this.project(), () => void this.refresh()).open();
  }

  /** A work by its DOI: a record without a file, from the DOI's own registration data. It goes to the network, so it is asked first. */
  private async addByDoi() {
    const doi = await askText(this.app, t("Add a work by its DOI"), "10.1234/…");
    if (!doi) return;
    const projectId = await this.project();
    const r = await this.run(() => this.link.call<{ title: string; existing: boolean; undo?: string }>("library.fetchByDoi", { doi, ...(projectId ? { projectId } : {}) }));
    if (!r) return;
    if (r.existing) new Notice(t("The library already has it: {title}", { title: r.title }));
    else if (r.undo) undoNotice(this.link, t("Added, without a file: {title}", { title: r.title }), [r.undo]);
    await this.refresh();
  }

  private button(parent: HTMLElement, icon: string, label: string, onClick: (ev: MouseEvent) => void) {
    const b = parent.createEl("button", { cls: "clickable-icon", attr: { "aria-label": label } });
    setIcon(b, icon);
    b.onclick = onClick;
    return b;
  }

  private async run<T>(fn: () => Promise<T>): Promise<T | undefined> {
    try {
      return await fn();
    } catch (e) {
      new Notice(tError(e));
      return undefined;
    }
  }

  private chosen() {
    if (this.selected.size) return [...this.selected];
    new Notice(t("Select records first"));
    return null;
  }

  private async importFiles() {
    const r = await this.run(() =>
      this.link.call<{ itemIds: string[]; duplicates: string[] } | null>("library.import", {}),
    );
    if (!r) return;
    const added = r.itemIds.length - r.duplicates.length;
    new Notice(
      tc(added, "{count} record added", "{count} records added") +
        (r.duplicates.length ? " · " + tc(r.duplicates.length, "{count} already in the library", "{count} already in the library") : ""),
    );
  }

  private tagMenu(ev: MouseEvent) {
    const s = this.snapshot;
    const ids = this.chosen();
    if (!s || !ids) return;
    const menu = new Menu();
    for (const tag of [...s.tags].sort((a, b) => a.name.localeCompare(b.name))) {
      const all = ids.every((id) => s.items.find((i) => i.id === id)?.tagIds.includes(tag.id));
      menu.addItem((m) =>
        m
          .setTitle(tag.name)
          .setChecked(all)
          .onClick(async () => {
            const change = await this.run(() =>
              this.link.call<{ affected: number; undo: string }>("tags.assign", { ids, tagId: tag.id, add: !all }),
            );
            if (change)
              undoNotice(
                this.link,
                all
                  ? tc(change.affected, "Tag taken off {count} record", "Tag taken off {count} records")
                  : tc(change.affected, "Tag given to {count} record", "Tag given to {count} records"),
                [change.undo],
              );
          }),
      );
    }
    menu.addSeparator();
    menu.addItem((m) =>
      m.setTitle(t("New tag…")).onClick(() => {
        void (async () => {
          const name = await askText(this.app, t("New tag"), t("Tag name"));
          if (!name) return;
          const tag = await this.run(() => this.link.call<Tag>("tags.save", { name }));
          if (!tag) return;
          const change = await this.run(() =>
            this.link.call<{ affected: number; undo: string }>("tags.assign", { ids, tagId: tag.id, add: true }),
          );
          if (change)
            undoNotice(this.link, tc(change.affected, "Tag given to {count} record", "Tag given to {count} records"), [change.undo]);
        })();
      }),
    );
    menu.showAtMouseEvent(ev);
  }

  private async remove() {
    const ids = this.chosen();
    if (!ids) return;
    const r = await this.run(() => this.link.call<{ removed: number; undo: string } | null>("library.remove", { ids }));
    if (!r) return;
    this.selected.clear();
    undoNotice(this.link, tc(r.removed, "{count} record removed; files stay", "{count} records removed; files stay"), [r.undo]);
  }

  private async exportBibtex() {
    const s = this.snapshot;
    if (!s) return;
    const ids = this.selected.size ? [...this.selected] : this.visibleItems(s).map((i) => i.id);
    if (!ids.length) return void new Notice(t("Nothing to export"));
    const r = await this.run(() => this.link.call<{ path: string; entries: number } | null>("library.exportBibtex", { ids }));
    if (r) new Notice(tc(r.entries, "{count} entry written to {path}", "{count} entries written to {path}", { path: r.path }));
  }
}
