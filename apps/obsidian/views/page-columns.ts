import { EditorView } from "@codemirror/view";
import { MarkdownView, setIcon, type App } from "obsidian";
import type { EngineLink } from "../engine-link.ts";
import { t, tc, tError } from "../i18n.ts";

/**
 * A page's own two columns (design, 4): its outline on the left, the works it
 * cites on the right. They belong to the page they sit in, so two pages side
 * by side each show their own. They float above the page and never narrow its
 * text: where the margin beside the text is wide enough, a column rests in it
 * and stays as the person left it; where it is not, the column opens over the
 * text on demand, with a shadow, one at a time, and closes when something in
 * it is chosen.
 */

export type Side = "outline" | "references";

/** One heading of a page: its level, its words, and where it is (an element of a Scholay page, or a line of a chapter). */
export type OutlineEntry = { level: number; text: string; el?: HTMLElement; line?: number };

/** A page's headings as an outline: each heading element in order, by its level. */
export function headingEntries(headings: HTMLElement[]): OutlineEntry[] {
  return headings.filter((h) => h.isConnected).map((h) => ({ level: Number(h.tagName.slice(1)) || 2, text: (h.textContent ?? "").trim(), el: h }));
}

const WIDTH: Record<Side, number> = { outline: 220, references: 300 };
/** How far a column stands from the page's edges. */
const INSET = 8;
const stored = (app: App, side: Side) => (app as any).loadLocalStorage?.(`scholay-column-${side}`);

/** Where a page's text is: the element the words are set in, and the element that scrolls (whose scroll bar a column keeps clear of). */
export type TextPlace = { text: () => HTMLElement | null; scroller: () => HTMLElement | null };

export class PageColumns {
  readonly left: HTMLElement | null;
  readonly right: HTMLElement | null;
  /** Which columns fit in the margin beside the text. */
  private fits: Record<Side, boolean> = { outline: true, references: true };
  /** The column open over the text, if any. */
  private over: Side | null = null;
  private readonly buttons = new Map<Side, HTMLElement[]>();
  private readonly observer: ResizeObserver;

  /** `container` holds the page's text; the columns are laid above it, at its two sides. */
  constructor(
    private readonly app: App,
    readonly container: HTMLElement,
    has: { outline: boolean; references: boolean },
    private readonly place: TextPlace,
  ) {
    container.addClass("scholay-columns");
    this.left = has.outline ? container.createDiv({ cls: "scholay-column scholay-column-outline" }) : null;
    this.right = has.references ? container.createDiv({ cls: "scholay-column scholay-column-references" }) : null;
    this.observer = new ResizeObserver(() => this.measure());
    this.observer.observe(container);
    this.measure();
  }

  /** Whether a column is shown: in the margin as the person left it; over the text only when opened there. */
  isOpen(side: Side) {
    if (!this.column(side)) return false;
    if (!this.fits[side]) return this.over === side;
    // Kept as a word: Obsidian drops a stored false.
    return stored(this.app, side) !== "closed";
  }

  toggle(side: Side) {
    if (!this.column(side)) return;
    if (!this.fits[side]) this.over = this.over === side ? null : side;
    else {
      (this.app as any).saveLocalStorage?.(`scholay-column-${side}`, this.isOpen(side) ? "closed" : "open");
      // A column resting in its margin and one over the text are not both open over the words.
      if (this.over && this.over !== side) this.over = null;
    }
    this.paint();
  }

  /** Something in a column was chosen: a column open over the text closes. */
  chosen() {
    if (!this.over) return;
    this.over = null;
    this.paint();
  }

  /** A button that opens and closes a column, in a page's header or a chapter's actions. */
  bind(side: Side, button: HTMLElement) {
    const list = this.buttons.get(side) ?? [];
    list.push(button);
    this.buttons.set(side, list);
    this.paint();
  }

  /** The columns taken away, the container left as it was. */
  destroy() {
    this.observer.disconnect();
    this.left?.remove();
    this.right?.remove();
    this.container.removeClass("scholay-columns");
  }

  /** Where the text is now: after the page is drawn, resized, or switched between editing and reading. */
  measure() {
    const box = this.container.getBoundingClientRect();
    if (!box.width) return;
    const scroller = this.place.scroller();
    const bar = scroller ? scroller.offsetWidth - scroller.clientWidth : 0;
    this.right?.style.setProperty("right", `${bar + INSET}px`);
    const text = this.place.text()?.getBoundingClientRect();
    // The margin on each side of the words, less what a column needs to sit clear of them.
    const left = text && text.width ? text.left - box.left : 0;
    const right = text && text.width ? box.right - bar - text.right : 0;
    const fits = { outline: left >= WIDTH.outline + INSET + 12, references: right >= WIDTH.references + INSET + 12 };
    for (const side of ["outline", "references"] as const)
      if (fits[side] !== this.fits[side] && this.over === side) this.over = null;
    this.fits = fits;
    this.paint();
  }

  private column(side: Side) {
    return side === "outline" ? this.left : this.right;
  }

  private paint() {
    for (const side of ["outline", "references"] as const) {
      const col = this.column(side);
      const open = this.isOpen(side);
      col?.toggleClass("is-open", open);
      col?.toggleClass("is-over", !this.fits[side]);
      for (const b of this.buttons.get(side) ?? []) {
        b.toggleClass("is-active", open);
        b.setAttr("aria-pressed", String(open));
      }
    }
  }
}

/** The two buttons of a page's header that open and close its columns. */
export function columnButtons(root: HTMLElement, columns: PageColumns) {
  for (const [side, icon, label] of [
    ["outline", "list-tree", t("Outline")],
    ["references", "quote", t("References")],
  ] as const) {
    if (!(side === "outline" ? columns.left : columns.right)) continue;
    const b = root.createEl("button", { cls: "scholay-column-button", attr: { "aria-label": label } });
    setIcon(b.createSpan(), icon);
    b.createSpan({ text: label });
    b.onclick = () => columns.toggle(side);
    columns.bind(side, b);
  }
}

// ── The outline ──────────────────────────────────────────────────────────

/** What an outline is drawn from: the page's headings, the element that scrolls them, and how to say which one is being read. */
export type OutlineSource = {
  title?: string;
  entries: OutlineEntry[];
  scroller: HTMLElement | null;
  current: () => number;
  go: (e: OutlineEntry) => void;
};

/** A Scholay page's headings: each brought to the top when chosen; the one at the top of the page is being read. */
export function elementOutline(headings: HTMLElement[], scroller: HTMLElement | null): OutlineSource {
  const entries = headingEntries(headings);
  return {
    entries,
    scroller,
    current: () => {
      if (!scroller) return -1;
      // A heading at the top, or just under it, is the one being read; the next one below it is not yet.
      const top = scroller.getBoundingClientRect().top + 16;
      return entries.reduce((at, e, i) => (e.el && e.el.getBoundingClientRect().top <= top ? i : at), -1);
    },
    go: (e) => e.el?.isConnected && e.el.scrollIntoView({ block: "start" }),
  };
}

/** A chapter's headings, by line, from Obsidian's own reading of the file. */
export function chapterOutline(app: App, view: MarkdownView): OutlineSource {
  const entries: OutlineEntry[] = view.file ? (app.metadataCache.getFileCache(view.file)?.headings ?? []).map((h) => ({ level: h.level, text: h.heading, line: h.position.start.line })) : [];
  const cm = (view.editor as any)?.cm as EditorView | undefined;
  return {
    entries,
    scroller: cm?.scrollDOM ?? null,
    current: () => {
      if (!cm || view.getMode() !== "source") return -1;
      // The line at the top of the editor as it is on screen (CodeMirror's own visible ranges reach above it).
      const r = cm.scrollDOM.getBoundingClientRect();
      const line = cm.state.doc.lineAt(cm.posAtCoords({ x: r.left + r.width / 2, y: r.top + 20 }, false)).number - 1;
      return entries.reduce((at, e, i) => ((e.line ?? 0) <= line ? i : at), -1);
    },
    go: (e) => {
      if (e.line === undefined) return;
      if (!cm || view.getMode() !== "source") return view.setEphemeralState({ line: e.line });
      // At the top of the editor, with the cursor on it.
      const pos = cm.state.doc.line(Math.min(e.line + 1, cm.state.doc.lines)).from;
      cm.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: "start", yMargin: 12 }) });
      view.editor.focus();
    },
  };
}

/** The outline of one page, drawn in its left column; the heading being read is marked as the page scrolls. */
export class OutlinePane {
  readonly el = createDiv({ cls: "scholay-outline-pane" });
  private unlisten: (() => void) | null = null;

  constructor(private readonly chosen: () => void = () => {}) {}

  show(source: OutlineSource) {
    this.unlisten?.();
    this.unlisten = null;
    const root = this.el;
    root.empty();
    root.createDiv({ cls: "scholay-column-head" }).createSpan({ cls: "scholay-column-title", text: t("Outline") });
    const { entries, scroller } = source;
    if (!entries.length) {
      root.createEl("p", { cls: "scholay-empty", text: t("No headings") });
      return;
    }
    const top = Math.min(...entries.map((e) => e.level));
    const list = root.createDiv({ cls: "scholay-outline-list", attr: { role: "list" } });
    const rows = entries.map((e) => {
      const row = list.createDiv({ cls: "scholay-outline-item", text: e.text, attr: { role: "button", tabindex: "0" } });
      row.style.setProperty("--scholay-outline-depth", String(e.level - top));
      if (e.level === top) row.addClass("is-top");
      const go = () => {
        source.go(e);
        this.chosen();
      };
      row.onclick = go;
      row.onkeydown = (ev) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          go();
        }
      };
      return row;
    });
    let shown = -2;
    const mark = () => {
      const at = source.current();
      if (at === shown) return;
      shown = at;
      rows.forEach((r, i) => r.toggleClass("is-current", i === at));
      rows[at]?.scrollIntoView({ block: "nearest" });
    };
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        mark();
      });
    };
    if (scroller) {
      const s = scroller;
      s.addEventListener("scroll", onScroll, { passive: true });
      this.unlisten = () => {
        s.removeEventListener("scroll", onScroll);
        if (frame) window.cancelAnimationFrame(frame);
      };
    }
    mark();
  }

  destroy() {
    this.unlisten?.();
    this.el.remove();
  }
}

// ── The works cited ──────────────────────────────────────────────────────

type Locator = { label: "page"; from: number; to?: number; raw: string; pdf?: true } | { label: "other"; raw: string };
/** One citation as `citations.list` gives it. */
export type CitationUse = {
  key: string;
  locator: Locator | null;
  start: number;
  end: number;
  path: string;
  status: "resolved" | "no-record" | "no-file" | "no-page";
  itemId?: string;
  title?: string;
  pdfPage?: number;
  sentence?: string;
};
type Work = { n: number; key: string; title: string; status: CitationUse["status"]; uses: CitationUse[] };

/** The page a citation names, in the interface's words. */
function pageOf(l: Locator | null) {
  if (!l) return "";
  if (l.label === "other") return l.raw.trim();
  const page = l.to && l.to !== l.from ? `${l.from}–${l.to}` : String(l.from);
  return l.pdf ? t("PDF page {page}", { page }) : t("page {page}", { page });
}

const chapterName = (path: string) => path.split("/").pop()!.replace(/\.(md|markdown|tex)$/i, "");

/**
 * The works one page cites, drawn in its right column: numbered in the order
 * first cited in the whole manuscript, each with how often it is cited here,
 * folded open to each citation, its sentence and its page. Nothing is written.
 */
export class ReferencesPane {
  readonly el = createDiv({ cls: "scholay-references-pane" });
  /** Which works are folded open, by key, kept across refreshes. */
  private open = new Set<string>();
  private whole = false;
  private turn = 0;
  private timer: number | null = null;
  private off: (() => void) | null = null;

  constructor(
    private readonly link: EngineLink,
    private readonly project: () => Promise<string | null>,
    private readonly o: {
      /** The chapter the page is, by its project path; null for the whole manuscript. */
      scope: () => string | null;
      /** Go to one citation in the text. */
      reveal: (use: CitationUse, nth: number) => void;
      openCited: (key: string, locator: string) => void;
      chosen?: () => void;
    },
  ) {
    this.off = link.onEvent((e) => {
      if (e?.type === "manuscript/changed" || e?.type === "library/changed" || (e?.type === "project/changed" && e.what === "citations")) this.schedule();
    });
  }

  /** Read again soon: after a pause in a run of changes. */
  schedule(ms = 600) {
    if (this.timer) window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.refresh(), ms);
  }

  destroy() {
    this.off?.();
    if (this.timer) window.clearTimeout(this.timer);
    this.el.remove();
  }

  async refresh() {
    const turn = ++this.turn;
    const projectId = await this.project();
    let uses: CitationUse[] = [];
    let failed: unknown = null;
    if (projectId) uses = await this.link.call<CitationUse[]>("citations.list", { projectId }).catch((e) => ((failed = e), []));
    if (turn !== this.turn) return;
    const root = this.el;
    const scroll = root.scrollTop;
    root.empty();
    const head = root.createDiv({ cls: "scholay-column-head" });
    head.createSpan({ cls: "scholay-column-title", text: t("References") });
    if (!projectId) return void root.createEl("p", { cls: "scholay-empty", text: t("No project is open. Choose one under Projects, on the left.") });
    if (failed) return void root.createEl("p", { cls: "scholay-error", text: tError(failed) });

    // Numbers: the order each work is first cited in the whole manuscript.
    const works = new Map<string, Work>();
    for (const u of uses) if (!works.has(u.key)) works.set(u.key, { n: works.size + 1, key: u.key, title: u.title ?? "", status: u.status, uses: [] });
    const chapter = this.o.scope();
    const whole = !chapter || this.whole;
    for (const u of uses) if (whole || u.path === chapter) works.get(u.key)!.uses.push(u);
    const shown = [...works.values()].filter((w) => w.uses.length);

    if (chapter) {
      const seg = head.createDiv({ cls: "scholay-segmented", attr: { role: "group", "aria-label": t("Which works") } });
      for (const [value, text] of [
        [false, t("This chapter")],
        [true, t("Whole manuscript")],
      ] as const) {
        const b = seg.createEl("button", { text, cls: this.whole === value ? "is-on" : "" });
        b.setAttr("aria-pressed", String(this.whole === value));
        b.onclick = () => {
          if (this.whole === value) return;
          this.whole = value;
          void this.refresh();
        };
      }
    }
    const count = shown.reduce((a, w) => a + w.uses.length, 0);
    root.createDiv({ cls: "scholay-meta scholay-references-count", text: [tc(shown.length, "{count} work", "{count} works"), tc(count, "{count} citation", "{count} citations")].join(" · ") });
    if (!shown.length) return void root.createEl("p", { cls: "scholay-empty", text: whole ? t("The manuscript cites nothing yet.") : t("This chapter cites nothing yet.") });

    const list = root.createDiv({ cls: "scholay-references-list" });
    for (const w of shown) {
      const d = list.createEl("details", { cls: "scholay-reference" });
      d.open = this.open.has(w.key);
      d.ontoggle = () => (d.open ? this.open.add(w.key) : this.open.delete(w.key));
      const s = d.createEl("summary");
      s.createSpan({ cls: "scholay-reference-n", text: `[${w.n}]` });
      const words = s.createDiv({ cls: "scholay-reference-words" });
      words.createDiv({ cls: "scholay-reference-title", text: w.title || w.key });
      const meta = words.createDiv({ cls: "scholay-meta" });
      meta.createSpan({ text: `@${w.key}` });
      meta.createSpan({ text: ` · ${tc(w.uses.length, "cited {count} time", "cited {count} times")}` });
      const problem = w.status === "no-record" ? t("no library record") : w.status === "no-file" ? t("no file") : null;
      if (problem) {
        s.addClass("is-unmatched");
        meta.createSpan({ cls: "scholay-reference-problem", text: ` · ${problem}` });
      }

      const at = d.createDiv({ cls: "scholay-reference-uses" });
      // The nth citation of this work in its chapter, for finding its mark.
      const nth = new Map<string, number>();
      for (const u of w.uses) {
        const i = nth.get(u.path) ?? 0;
        nth.set(u.path, i + 1);
        const row = at.createDiv({ cls: "scholay-reference-use" });
        if (whole && uses.some((x) => x.path !== u.path)) row.createDiv({ cls: "scholay-meta", text: chapterName(u.path) });
        const sentence = row.createDiv({ cls: "scholay-reference-sentence", text: u.sentence || t("(no sentence)"), attr: { role: "button", tabindex: "0", "aria-label": t("Go to this citation") } });
        const go = () => {
          this.o.reveal(u, i);
          this.o.chosen?.();
        };
        sentence.onclick = go;
        sentence.onkeydown = (ev) => {
          if (ev.key === "Enter" || ev.key === " ") {
            ev.preventDefault();
            go();
          }
        };
        const page = pageOf(u.locator);
        if (u.status === "no-record") continue;
        const line = row.createDiv({ cls: "scholay-reference-page" });
        if (u.status === "no-file") line.createSpan({ cls: "scholay-meta", text: page ? `${page} · ${t("no file to open")}` : t("no file to open") });
        else {
          const b = line.createEl("button", { cls: "scholay-reference-open" });
          setIcon(b.createSpan(), "file-text");
          b.createSpan({ text: page ? t("Open at {page}", { page }) : t("Open the source") });
          b.onclick = () => {
            this.o.openCited(u.key, u.locator?.raw ?? "");
            this.o.chosen?.();
          };
          if (u.status === "no-page") line.createSpan({ cls: "scholay-reference-problem", text: t("the page is outside the file") });
        }
      }
    }
    root.scrollTop = scroll;
  }
}

/** One citation found in a chapter's editor: the occurrence of its key nearest its place in the file, the cursor put on it. */
export function revealInEditor(view: MarkdownView, use: CitationUse) {
  const cm = (view.editor as any)?.cm as EditorView | undefined;
  const text = view.editor.getValue();
  let best = -1;
  for (let i = text.indexOf(`@${use.key}`); i >= 0; i = text.indexOf(`@${use.key}`, i + 1)) if (best < 0 || Math.abs(i - use.start) < Math.abs(best - use.start)) best = i;
  // A LaTeX chapter names its key in braces.
  if (best < 0) best = Math.max(0, text.indexOf(use.key));
  if (!cm || view.getMode() !== "source") return view.setEphemeralState({ line: text.slice(0, best).split("\n").length - 1 });
  cm.dispatch({ selection: { anchor: best, head: best + use.key.length + 1 }, effects: EditorView.scrollIntoView(best, { y: "center" }) });
  view.editor.focus();
}
