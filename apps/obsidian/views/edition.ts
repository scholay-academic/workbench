import { Component, ItemView, MarkdownRenderer, Notice, type ViewStateResult, type WorkspaceLeaf } from "obsidian";
import type { EngineLink } from "../engine-link.ts";
import { t, tc, tError } from "../i18n.ts";
import { incompleteNotice } from "./source.ts";
import { announceTitle, pageHead, segmented } from "./page-head.ts";
import { OutlinePane, PageColumns, columnButtons, elementOutline } from "./page-columns.ts";

export const EDITION_VIEW = "scholay-edition";

type Manifest = {
  editionVersion: number;
  builtAt: number;
  file: { name: string; version: string };
  layout: { model: string | null; dpi: number };
  recognised: { pages: number[]; languages: string[] };
  doubts: string[];
  stats: { pages: number; textPages: number; figures: number; headings: number; footnotes: number };
};
type Edition = { manifest: Manifest; markdown: string; current: boolean } | null;
type Task = { id: string; kind: string; state: string; progress?: { done: number; total: number }; error?: string; params?: { assetId?: string } };

/** Pieces of about this many characters are rendered one after another, so a long book shows its start at once. */
const pieceSize = 40_000;
const figureRef = /!\[([^\]]*)\]\((figures\/p\d{4}-\d+\.jpg)\)/gu;

/** The edition split at blank lines into pieces of about `pieceSize` characters; a block is never cut. */
function pieces(markdown: string) {
  const out: string[] = [];
  let cur = "";
  for (const block of markdown.split(/\n{2,}/u)) {
    if (cur && cur.length + block.length > pieceSize) {
      out.push(cur);
      cur = "";
    }
    cur += (cur ? "\n\n" : "") + block;
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * A source read as its edition (design, 3a, "The edition"): the Markdown the
 * engine made from it, with its figures, a contents from its headings and a
 * mark at each page break. A page mark opens the original at that page, which
 * stays the evidence. The view only reads; building is one operation.
 */
export class EditionView extends ItemView {
  private assetId = "";
  private page = 0;
  private turn = 0;
  private rendered: Component | null = null;
  private off: (() => void) | null = null;
  private timer: number | null = null;
  private observer: IntersectionObserver | null = null;
  private title = "";
  private itemId = "";
  private incomplete = false;
  /** The page asked for last: where the switch to the original goes, and what the assistant is told. */
  private shownPage = 0;
  /** The page's own column: the outline of its headings. */
  private columns: PageColumns | null = null;
  private outlinePane = new OutlinePane(() => this.columns?.chosen());

  constructor(
    leaf: WorkspaceLeaf,
    private readonly link: EngineLink,
    private readonly switchMode: (mode: "original" | "edition", assetId: string, page: number) => void,
    private readonly openRecord: (itemId: string) => void,
  ) {
    super(leaf);
  }
  getViewType() {
    return EDITION_VIEW;
  }
  getDisplayText() {
    return this.title || t("Edition");
  }
  override getIcon() {
    return "book-text";
  }
  override getState() {
    return { assetId: this.assetId, page: this.shownPage || this.page };
  }
  override async setState(state: any, result: ViewStateResult) {
    if (state?.assetId) {
      this.assetId = state.assetId;
      this.page = state.page ?? 0;
      this.shownPage = this.page;
      await this.refresh();
    }
    return super.setState(state, result);
  }

  override async onOpen() {
    this.contentEl.addClass("scholay-page", "scholay-edition");
    this.off = this.link.onEvent((e) => {
      if ((e?.type === "sources/changed" && e.assetId === this.assetId) || (e?.type === "tasks/changed" && e.task?.kind === "edition" && e.task?.params?.assetId === this.assetId))
        this.schedule();
    });
  }
  override async onClose() {
    this.off?.();
    this.columns?.destroy();
    this.outlinePane.destroy();
    this.observer?.disconnect();
    if (this.timer) window.clearTimeout(this.timer);
  }
  private schedule() {
    if (this.timer) window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.refresh(), 400);
  }

  async refresh() {
    if (!this.assetId) return;
    const turn = ++this.turn;
    const current = () => turn === this.turn;
    let edition: Edition;
    let tasks: Task[];
    try {
      const [e, o] = await Promise.all([
        this.link.call<Edition>("sources.edition", { assetId: this.assetId }),
        this.link.call<{ name: string; title: string; itemId: string; incomplete: boolean; tasks: Task[] }>("sources.overview", { assetId: this.assetId }),
      ]);
      edition = e;
      tasks = o.tasks ?? [];
      this.title = o.title || o.name;
      this.itemId = o.itemId;
      this.incomplete = o.incomplete;
    } catch (e) {
      if (!current()) return;
      this.contentEl.empty();
      this.contentEl.createEl("p", { cls: "scholay-error", text: tError(e) });
      return;
    }
    if (!current()) return;
    announceTitle(this);

    const root = this.contentEl;
    const oldBody = root.querySelector<HTMLElement>(".scholay-edition-body");
    const scroll = oldBody?.scrollTop ?? 0;
    this.observer?.disconnect();
    this.rendered && this.removeChild(this.rendered);
    const component = (this.rendered = this.addChild(new Component()));
    this.columns?.destroy();
    root.empty();

    // The page's header: the outline of its headings, and the switch to the original at the same page.
    const actions = pageHead(root, "book-text", this.title);
    const headings: HTMLElement[] = [];
    const buttons = actions.createDiv({ cls: "scholay-column-buttons" });
    segmented(actions, t("Original or edition"), [{ value: "original", text: t("Original") }, { value: "edition", text: t("Edition") }], "edition", (v) => {
      if (v === "original") this.switchMode("original", this.assetId, this.shownPage || 1);
    });
    if (this.incomplete) incompleteNotice(root, () => this.openRecord(this.itemId));
    const middle = root.createDiv();
    const body = middle.createDiv({ cls: "scholay-page-body scholay-edition-body" });
    const columns = (this.columns = new PageColumns(this.app, middle, { outline: true, references: false }, { text: () => body.querySelector<HTMLElement>(".scholay-edition-text") ?? (body.firstElementChild as HTMLElement | null), scroller: () => body }));
    columnButtons(buttons, columns);
    columns.left!.appendChild(this.outlinePane.el);
    this.outlinePane.show(elementOutline([], body));

    // What the edition is and whether it is being built.
    const head = body.createDiv({ cls: "scholay-edition-head" });
    const live = tasks.find((x) => x.kind === "edition" && (x.state === "queued" || x.state === "running"));
    const failed = tasks.filter((x) => x.kind === "edition" && x.state === "failed").at(-1);
    if (edition) {
      const s = edition.manifest.stats;
      head.createDiv({
        cls: "scholay-meta",
        text: [
          tc(s.pages, "{count} page", "{count} pages"),
          tc(s.figures, "{count} figure or table", "{count} figures and tables"),
          tc(s.headings, "{count} heading", "{count} headings"),
          tc(s.footnotes, "{count} footnote", "{count} footnotes"),
          tc(s.pages - s.textPages, "{count} page without readable text", "{count} pages without readable text"),
        ].join(" · "),
      });
      head.createDiv({ cls: "scholay-meta", text: t("Made from the text read and the layout of each page. A page mark opens the original at that page.") });
      for (const d of edition.manifest.doubts) head.createDiv({ cls: "scholay-edition-doubt", text: t("In doubt: {what}", { what: d }) });
      if (!edition.current) head.createDiv({ cls: "scholay-meta", text: t("Made by earlier rules; building it again brings it up to date.") });
    } else if (!live) {
      head.createEl("p", { cls: "scholay-empty", text: t("This source has no edition yet.") });
      const original = head.createEl("button", { text: t("Read the original") });
      original.onclick = () => this.switchMode("original", this.assetId, this.shownPage || 1);
    }
    if (live) {
      const line = head.createDiv({ cls: "scholay-task" });
      line.setText(t("Building the edition: {done} of {total}", { done: live.progress?.done ?? 0, total: live.progress?.total ?? "…" }));
      const stop = line.createEl("a", { text: t("Stop"), href: "#" });
      stop.onclick = (ev) => {
        ev.preventDefault();
        void this.run(() => this.link.call("tasks.cancel", { id: live.id }));
      };
    } else {
      if (failed) head.createDiv({ cls: "scholay-error", text: t("The last task failed: {reason}", { reason: failed.error ?? "" }) });
      const build = head.createEl("button", { cls: !edition || !edition.current ? "mod-cta" : "", text: edition ? t("Build it again") : t("Build the edition") });
      build.onclick = () => void this.run(() => this.link.call("sources.buildEdition", { assetId: this.assetId, again: !!edition }));
    }
    if (!edition) return;

    // The text, piece by piece; figures are fetched as they come into view.
    this.observer = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (!e.isIntersecting) continue;
          const img = e.target as HTMLImageElement;
          this.observer?.unobserve(img);
          const file = img.dataset.figure;
          if (!file) continue;
          this.link
            .call<{ dataUrl: string }>("sources.editionFigure", { assetId: this.assetId, file })
            .then((f) => (img.src = f.dataUrl))
            .catch(() => img.addClass("is-missing"));
        }
      },
      { root: body, rootMargin: "800px 0px" },
    );
    const text = body.createDiv({ cls: "scholay-edition-text" });
    let target: HTMLElement | null = null;
    for (const piece of pieces(edition.markdown)) {
      if (!current()) return;
      const el = text.createDiv();
      // Figures stand in as named placeholders, so nothing is fetched by the renderer itself.
      await MarkdownRenderer.render(this.app, piece.replace(figureRef, "![$1](#scholay-figure:$2)"), el, "", component);
      for (const img of Array.from(el.querySelectorAll<HTMLImageElement>("img"))) {
        const m = /#scholay-figure:(.+)$/u.exec(img.getAttribute("src") ?? "");
        if (!m) continue;
        img.removeAttribute("src");
        img.dataset.figure = m[1];
        img.addClass("scholay-edition-figure");
        this.observer.observe(img);
      }
      for (const mark of Array.from(el.querySelectorAll<HTMLElement>("span.scholay-page"))) {
        const page = Number(mark.dataset.page);
        const printed = mark.dataset.printed;
        mark.setText(printed && printed !== String(page) ? t("p. {page} ({printed})", { page, printed }) : t("p. {page}", { page }));
        mark.setAttr("aria-label", t("Open the original at this page"));
        mark.onclick = () => this.switchMode("original", this.assetId, page);
        if (this.page && page === this.page) target = mark;
      }
      headings.push(...Array.from(el.querySelectorAll<HTMLElement>("h1, h2, h3, h4")));
      if (target && this.page) {
        target.scrollIntoView({ block: "start" });
        this.page = 0;
      }
      // Let the first piece show before the rest is rendered.
      await new Promise((r) => window.setTimeout(r, 0));
    }
    if (!current()) return;
    if (!target && scroll) body.scrollTop = scroll;
    this.outlinePane.show(elementOutline(headings, body));
    this.columns?.measure();
  }

  /** A column of this page opened or closed, from a command. */
  toggleColumn(side: "outline" | "references") {
    this.columns?.toggle(side);
  }

  private async run<T>(fn: () => Promise<T>): Promise<T | undefined> {
    try {
      return await fn();
    } catch (e) {
      new Notice(tError(e));
      return undefined;
    }
  }
}
