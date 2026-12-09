import { Component, ItemView, MarkdownRenderer, MarkdownView, Notice, TFile, setIcon, type ViewStateResult, type WorkspaceLeaf } from "obsidian";
import type { EngineLink } from "../engine-link.ts";
import { t, tError } from "../i18n.ts";
import { vaultPathOf } from "../current-project.ts";
import { findPassage } from "../../../packages/core/reading.ts";
import { pageHead, segmented } from "./page-head.ts";
import { OutlinePane, PageColumns, ReferencesPane, columnButtons, elementOutline, revealInEditor, type CitationUse } from "./page-columns.ts";

export const FULLTEXT_VIEW = "scholay-fulltext";

type Overview = { title: string; format: string; chapters: { path: string; title: string; words: number; missing?: boolean }[] };
type Anchor = { id: string; start: number; end: number; kind: "heading" | "paragraph" | "source" };
type Chapter = { path: string; title: string; text: string; anchors: Anchor[] };
type Locator = { label: "page"; from: number; to?: number; raw: string; pdf?: true } | { label: "other"; raw: string };
type Note = { n: number; key: string; locator: Locator | null };
type Work = { n: number; key: string; text: string; found: boolean };
type Reading = { title: string; format: string; chapters: { path: string; title: string; missing: boolean; markdown: string; notes: Note[] }[]; works: Work[] };
type Mode = "reading" | "source";

/** A block of a chapter as the engine anchors it, or text between anchors that is not blank. */
const blocks = (c: Chapter) => {
  const sorted = [...c.anchors].sort((a, b) => a.start - b.start);
  const out: { start: number; end: number }[] = [];
  let at = 0;
  for (const a of sorted) {
    if (a.start < at) continue;
    if (c.text.slice(at, a.start).trim()) out.push({ start: at, end: a.start });
    out.push({ start: a.start, end: a.end });
    at = a.end;
  }
  if (c.text.slice(at).trim()) out.push({ start: at, end: c.text.length });
  return out;
};

/** Text kept as LaTeX (Pandoc's raw spans and blocks) is shown quietly, without its `{=latex}` marker. */
const quietRaw = (el: HTMLElement) => {
  for (const code of Array.from(el.querySelectorAll<HTMLElement>("code"))) {
    const pre = code.parentElement?.tagName === "PRE" ? code.parentElement : null;
    if (pre) {
      if (/\{=latex\}|language-\{?=?latex/.test(code.className)) pre.addClass("scholay-raw-block");
      continue;
    }
    const next = code.nextSibling;
    if (next?.nodeType === Node.TEXT_NODE && next.nodeValue?.startsWith("{=latex}")) {
      next.nodeValue = next.nodeValue.slice("{=latex}".length);
      code.addClass("scholay-raw");
    }
  }
};

/** The page a note cites, in the interface's words. */
function pageOf(l: Locator | null) {
  if (!l) return "";
  if (l.label === "other") return l.raw.trim();
  const page = l.to && l.to !== l.from ? `${l.from}–${l.to}` : String(l.from);
  return l.pdf ? t("PDF page {page}", { page }) : t("page {page}", { page });
}

/**
 * The whole manuscript in one place (design, 4), in two modes. Reading, the
 * first: the chapters as a reader sees them, set like the thesis, with figures
 * and their captions, each citation a mark with the number of the work it
 * cites, and the works cited listed once at the end; a mark shows its work and
 * opens the source at the page cited. Source: each block as written, a double
 * click opening its chapter in the editor at that line, where the writing
 * happens and is recorded.
 */
export class FullTextView extends ItemView {
  private off: (() => void) | null = null;
  private timer: number | null = null;
  private turn = 0;
  private rendered: Component | null = null;
  private mode: Mode = "reading";
  /** The page's own columns: its outline, and the works it cites. */
  private columns: PageColumns | null = null;
  private outlinePane = new OutlinePane(() => this.columns?.chosen());
  private refs: ReferencesPane;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly link: EngineLink,
    private readonly project: () => Promise<string | null>,
    private readonly openCited: (key: string, locator: string) => void = () => {},
  ) {
    super(leaf);
    this.refs = new ReferencesPane(link, project, {
      scope: () => null,
      reveal: (use, nth) => void this.reveal(use, nth),
      openCited: (key, locator) => this.openCited(key, locator),
      chosen: () => this.columns?.chosen(),
    });
  }
  getViewType() {
    return FULLTEXT_VIEW;
  }
  getDisplayText() {
    return t("Whole text");
  }
  override getIcon() {
    return "book-open-text";
  }
  override getState() {
    return { mode: this.mode };
  }
  override async setState(state: any, result: ViewStateResult) {
    if (state?.mode === "reading" || state?.mode === "source") {
      const changed = state.mode !== this.mode;
      this.mode = state.mode;
      if (changed) await this.refresh();
    }
    return super.setState(state, result);
  }

  override async onOpen() {
    this.contentEl.addClass("scholay-page", "scholay-fulltext");
    this.off = this.link.onEvent((e) => {
      if (e?.type === "manuscript/changed" || e?.type === "library/changed") this.schedule();
    });
    // A note's box closes on a click elsewhere or on Escape.
    this.registerDomEvent(this.contentEl, "click", (ev) => {
      if (!(ev.target as HTMLElement).closest(".scholay-note, .scholay-note-box")) this.closeNote();
    });
    this.registerDomEvent(document, "keydown", (ev) => {
      if (ev.key === "Escape") this.closeNote();
    });
    await this.refresh();
  }
  override async onClose() {
    this.off?.();
    if (this.timer) window.clearTimeout(this.timer);
    this.columns?.destroy();
    this.outlinePane.destroy();
    this.refs.destroy();
  }
  private schedule() {
    if (this.timer) window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.refresh(), 500);
  }

  async refresh() {
    const turn = ++this.turn;
    const current = () => turn === this.turn;
    const projectId = await this.project();
    if (!current()) return;
    const root = this.contentEl;
    if (!projectId) {
      root.empty();
      root.createEl("p", { cls: "scholay-empty", text: t("No project is open. Choose one under Projects, on the left.") });
      return;
    }

    let reading: Reading | null = null;
    let overview: Overview | null = null;
    let chapters: (Chapter | null)[] = [];
    try {
      if (this.mode === "reading") reading = await this.link.call<Reading>("manuscript.reading", { projectId });
      if (this.mode === "source" || reading?.format !== "markdown") {
        overview = await this.link.call<Overview>("manuscript.overview", { projectId });
        chapters = await Promise.all(overview.chapters.map((c) => (c.missing ? null : this.link.call<Chapter>("manuscript.chapter", { projectId, path: c.path }).catch(() => null))));
      }
    } catch (e) {
      if (current()) {
        root.empty();
        root.createEl("p", { cls: "scholay-error", text: tError(e) });
      }
      return;
    }
    if (!current()) return;

    // A manuscript kept in LaTeX has no reading of its own: it is shown as written, without the switch.
    const readable = (reading ?? overview)?.format === "markdown";
    const shown: Mode = readable ? this.mode : "source";
    // Keep the reader's place across a refresh of the same mode.
    const oldBody = root.querySelector<HTMLElement>(".scholay-page-body");
    const scroll = oldBody?.dataset.mode === shown ? oldBody.scrollTop : 0;

    this.rendered && this.removeChild(this.rendered);
    const component = (this.rendered = this.addChild(new Component()));
    this.columns?.destroy();
    root.empty();

    // The header: the two modes, the page's columns, and in source mode how to edit.
    const actions = pageHead(root, "book-open-text", t("Whole text"));
    const headings: HTMLElement[] = [];
    if (shown === "source") actions.createSpan({ cls: "scholay-meta", text: t("Double-click a passage to edit it") });
    const buttons = actions.createDiv({ cls: "scholay-column-buttons" });
    if (readable)
      segmented(actions, t("Reading or source"), [{ value: "reading", text: t("Reading") }, { value: "source", text: t("Source text") }], this.mode, (v) => {
        if (v === this.mode) return;
        this.mode = v;
        void this.refresh();
        this.app.workspace.requestSaveLayout();
      });
    const middle = root.createDiv();
    const body = middle.createDiv({ cls: "scholay-page-body scholay-fulltext-body" });
    body.dataset.mode = shown;
    const columns = (this.columns = new PageColumns(this.app, middle, { outline: true, references: true }, { text: () => body.querySelector<HTMLElement>(".scholay-reading") ?? (body.firstElementChild as HTMLElement | null), scroller: () => body }));
    columnButtons(buttons, columns);
    columns.left!.appendChild(this.outlinePane.el);
    columns.right!.appendChild(this.refs.el);
    void this.refs.refresh();

    if (reading && reading.format === "markdown") await this.renderReading(body, reading, component, headings, current);
    else if (overview) await this.renderSource(body, overview, chapters, component, headings, current);
    if (!current()) return;
    body.scrollTop = scroll;
    // The outline: chapters, their sections, and the references at the end.
    this.outlinePane.show(elementOutline(headings, body));
    columns.measure();
  }

  /** A column of this page opened or closed, from a command. */
  toggleColumn(side: "outline" | "references") {
    this.columns?.toggle(side);
  }

  /** One citation in the text: its mark in the reading, or the chapter opened at it. */
  private async reveal(use: CitationUse, nth: number) {
    const section = Array.from(this.contentEl.querySelectorAll<HTMLElement>(".scholay-reading-chapter")).find((s) => s.dataset.path === use.path);
    const mark = section ? Array.from(section.querySelectorAll<HTMLElement>("sup.scholay-note")).filter((m) => m.dataset.key === use.key)[nth] : undefined;
    if (mark) {
      mark.scrollIntoView({ block: "center" });
      mark.addClass("is-flash");
      window.setTimeout(() => mark.removeClass("is-flash"), 1600);
      return;
    }
    const leaf = await this.openAt(use.path, 0);
    if (leaf?.view instanceof MarkdownView) revealInEditor(leaf.view, use);
  }

  // ── Reading ──────────────────────────────────────────────────────────

  private async renderReading(body: HTMLElement, r: Reading, component: Component, headings: HTMLElement[], current: () => boolean) {
    const works = new Map(r.works.map((w) => [w.n, w]));
    const page = body.createDiv({ cls: "scholay-reading" });
    page.createDiv({ cls: "scholay-reading-title", text: r.title });
    for (const c of r.chapters) {
      if (!current()) return;
      const section = page.createDiv({ cls: "scholay-reading-chapter" });
      section.dataset.path = c.path;
      if (c.missing) {
        section.createEl("p", { cls: "scholay-error", text: t("The file is missing") });
        continue;
      }
      await MarkdownRenderer.render(this.app, c.markdown, section, vaultPathOf(c.path), component);
      // Figures: each image from its file in the vault.
      for (const img of Array.from(section.querySelectorAll<HTMLImageElement>("img[data-scholay-src]"))) {
        const file = this.app.vault.getAbstractFileByPath(vaultPathOf(img.dataset.scholaySrc ?? ""));
        if (file instanceof TFile) img.src = this.app.vault.getResourcePath(file);
        else img.replaceWith(createDiv({ cls: "scholay-reading-missing", text: t("The image is missing: {path}", { path: img.dataset.scholaySrc ?? "" }) }));
      }
      // A figure's source is named as such, in the interface's language.
      for (const source of Array.from(section.querySelectorAll<HTMLElement>(".scholay-reading-source")))
        source.prepend(createSpan({ cls: "scholay-reading-source-label", text: t("Source:") }));
      // Citations: each mark shows the work it cites, with the page cited there.
      for (const mark of Array.from(section.querySelectorAll<HTMLElement>("sup.scholay-note"))) {
        const note = c.notes[Number(mark.dataset.i)];
        const work = note && works.get(note.n);
        if (!note || !work) continue;
        mark.dataset.key = note.key;
        if (!work.found) mark.addClass("is-unmatched");
        mark.setAttr("aria-label", t("Work cited {n}", { n: note.n }));
        mark.setAttr("role", "button");
        mark.tabIndex = 0;
        mark.onclick = (ev) => {
          ev.stopPropagation();
          this.showNote(mark, note, work);
        };
      }
      // A double click opens the chapter to edit, at the passage when it can be found there.
      section.ondblclick = (ev) => {
        const target = ev.target as HTMLElement;
        if (target.closest("a, sup.scholay-note")) return;
        const block = target.closest("p, li, h1, h2, h3, h4, h5, h6, td");
        // The passage as written: without the numbers of its citations.
        const copy = block?.cloneNode(true) as HTMLElement | undefined;
        copy?.querySelectorAll("sup.scholay-note, sup.scholay-note-sep").forEach((mark) => mark.remove());
        void this.openAtPassage(c.path, copy?.textContent ?? "");
      };
      headings.push(...Array.from(section.querySelectorAll<HTMLElement>("h1, h2, h3")));
    }
    // The works cited, once each, at the end: the number in the text is the entry's.
    if (r.works.length && current()) {
      const end = page.createDiv({ cls: "scholay-reading-works" });
      headings.push(end.createEl("h1", { text: t("References") }));
      const list = end.createEl("ol");
      for (const w of r.works) {
        const li = list.createEl("li");
        li.value = w.n;
        if (w.found) {
          const a = li.createEl("a", { text: w.text || w.key, href: "#", attr: { "aria-label": t("Open the source") } });
          a.onclick = (ev) => {
            ev.preventDefault();
            this.openCited(w.key, "");
          };
        } else {
          li.createSpan({ text: w.text || w.key });
          li.createSpan({ cls: "scholay-reading-unmatched", text: ` · ${t("not matched to a library record yet")}` });
        }
      }
    }
  }

  private noteBox: HTMLElement | null = null;
  private closeNote() {
    this.noteBox?.remove();
    this.noteBox = null;
  }

  /** The work a citation names, beside its mark, with the page cited there and the way to the source at that page. */
  private showNote(mark: HTMLElement, n: Note, w: Work) {
    this.closeNote();
    const body = mark.closest<HTMLElement>(".scholay-page-body");
    if (!body) return;
    const box = (this.noteBox = body.createDiv({ cls: "scholay-note-box" }));
    box.createDiv({ cls: "scholay-meta", text: [t("Work cited {n}", { n: n.n }), pageOf(n.locator)].filter(Boolean).join(" · ") });
    box.createDiv({ text: w.text || w.key });
    if (!w.found) box.createDiv({ cls: "scholay-reading-unmatched", text: t("This work is not matched to a library record yet: pair it in Citations to open it from here.") });
    else {
      const open = box.createEl("button", { cls: "mod-cta" });
      setIcon(open.createSpan(), "file-text");
      open.createSpan({ text: n.locator ? t("Open the source at {page}", { page: pageOf(n.locator) }) : t("Open the source") });
      open.onclick = () => {
        this.closeNote();
        this.openCited(n.key, n.locator?.raw ?? "");
      };
    }
    const r = mark.getBoundingClientRect(), b = body.getBoundingClientRect();
    box.style.top = `${r.bottom - b.top + body.scrollTop + 6}px`;
    box.style.left = `${Math.max(8, Math.min(r.left - b.left - 20, b.width - 360))}px`;
  }

  /** Opens a chapter in the editor at the passage read, found by its first words; at its start when they are not found. */
  private async openAtPassage(path: string, passage: string) {
    const projectId = await this.project();
    const chapter = projectId ? await this.link.call<Chapter>("manuscript.chapter", { projectId, path }).catch(() => null) : null;
    const at = chapter ? findPassage(chapter.text, passage) : null;
    await this.openAt(path, chapter && at !== null ? chapter.text.slice(0, at).split("\n").length - 1 : 0);
  }

  // ── Source ───────────────────────────────────────────────────────────

  private async renderSource(body: HTMLElement, o: Overview, chapters: (Chapter | null)[], component: Component, headings: HTMLElement[], current: () => boolean) {
    body.createDiv({ cls: "scholay-title", text: o.title });
    for (let i = 0; i < o.chapters.length; i++) {
      const info = o.chapters[i];
      const chapter = chapters[i];
      const section = body.createDiv({ cls: "scholay-fulltext-chapter" });
      const head = section.createDiv({ cls: "scholay-fulltext-chapter-head" });
      const open = head.createEl("a", { cls: "scholay-meta", text: t("Open the chapter"), href: "#" });
      open.onclick = (ev) => {
        ev.preventDefault();
        void this.openAt(info.path, 0);
      };
      if (!chapter) {
        section.createEl("p", { cls: "scholay-error", text: info.missing ? t("The file is missing") : t("This chapter could not be read") });
        continue;
      }
      const markdown = /\.(md|markdown)$/i.test(chapter.path);
      for (const b of blocks(chapter)) {
        if (!current()) return;
        const source = chapter.text.slice(b.start, b.end);
        const el = section.createDiv({ cls: "scholay-fulltext-block" });
        const line = chapter.text.slice(0, b.start).split("\n").length - 1;
        el.ondblclick = (ev) => {
          if ((ev.target as HTMLElement).closest("a")) return;
          void this.openAt(chapter.path, line);
        };
        if (markdown) {
          await MarkdownRenderer.render(this.app, source, el, vaultPathOf(chapter.path), component);
          quietRaw(el);
        } else el.createEl("pre", { cls: "scholay-fulltext-source", text: source });
        // The chapter's headings, its title first, make the outline.
        headings.push(...Array.from(el.querySelectorAll<HTMLElement>("h1, h2, h3")));
      }
    }
  }

  /** Opens a chapter in the editor, in its own tab, with the cursor at a line. */
  private async openAt(path: string, line: number): Promise<WorkspaceLeaf | undefined> {
    const file = this.app.vault.getAbstractFileByPath(vaultPathOf(path));
    if (!(file instanceof TFile)) return void new Notice(t("The file is missing"));
    try {
      const ws = this.app.workspace;
      const open: WorkspaceLeaf[] = [];
      ws.iterateRootLeaves((leaf) => {
        if ((leaf.view as any).file?.path === file.path) open.push(leaf);
      });
      const leaf = open[0] ?? ws.getLeaf("tab");
      await leaf.openFile(file, { active: true, eState: { line } });
      // Made active as the tab bar does it, without the flash revealLeaf gives a tab.
      ws.setActiveLeaf(leaf, { focus: true });
      return leaf;
    } catch (e) {
      new Notice(tError(e));
    }
  }
}
