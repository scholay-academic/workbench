import { ItemView, Modal, Notice, Setting, setIcon, type App, type ViewStateResult, type WorkspaceLeaf } from "obsidian";
import type { Box, Mark, Slice } from "../../../packages/core/sources.ts";
import type { EngineLink } from "../engine-link.ts";
import { t, tc, tError } from "../i18n.ts";
import { undoNotice } from "../undo-notice.ts";
import { announceTitle, pageHead, segmented } from "./page-head.ts";

export const SOURCE_VIEW = "scholay-source";

type Overview = {
  assetId: string;
  itemId: string;
  name: string;
  title: string;
  incomplete: boolean;
  pages: { page: number; inUse: string | null; readable: boolean; why?: string }[];
  outline: { id: string; title: string; depth: number; page: number; endPage: number; basis?: string }[];
  stats: Record<string, any>;
  made: number;
  checks: number;
  checksHolding: number;
  tasks: { id: string; kind: string; state: string; progress?: { done: number; total: number }; error?: string }[];
};
type Check = { id: string; holds: boolean; at: number };
type Made = Slice & { current: boolean; hidden: Mark | null; checks: Check[] };
type PageDetail = {
  page: {
    page: number;
    inUse: string | null;
    text: string;
    digest: string;
    readable: boolean;
    why?: string;
    lines?: { start: number; end: number; box: Box }[];
    layers: { layer: string; engine: string; languages?: string[]; readable: boolean; why?: string; confidence?: number }[];
  };
  count: number;
  found: Slice[];
  made: Made[];
  checks: Check[];
};

const layerName: Record<string, string> = {
  extracted: /*i18n*/ "the PDF's own text",
  ocr: /*i18n*/ "OCR",
  corrected: /*i18n*/ "corrected text",
};
const levelName: Record<string, string> = {
  section: /*i18n*/ "Section",
  paragraph: /*i18n*/ "Paragraph",
  page: /*i18n*/ "Page",
  region: /*i18n*/ "Region",
};
const whyName: Record<string, string> = {
  empty: /*i18n*/ "no text",
  "no text": /*i18n*/ "no text",
  "repeated-token": /*i18n*/ "the OCR repeats itself",
  "repeated-line": /*i18n*/ "the OCR repeats itself",
  "repeated-pattern": /*i18n*/ "the OCR repeats itself",
  "broken-marks": /*i18n*/ "the text layer's marks have come loose",
};

/**
 * One source, read page by page: the page image beside the text in use, the
 * outline of sections, the paragraphs and regions on the page, and the two
 * marks. Every action is one catalogue operation.
 */
export class SourceView extends ItemView {
  private assetId = "";
  private pageNo = 1;
  private overview: Overview | null = null;
  private detail: PageDetail | null = null;
  private image: { dataUrl: string; width: number; height: number } | null = null;
  private selected: string | null = null;
  private drawing = false;
  /** Whether the page's hidden slices are listed, so a hidden mark can be taken back. */
  private showHidden = false;
  private off: (() => void) | null = null;
  private timer: number | null = null;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly link: EngineLink,
    private readonly switchMode: (mode: "original" | "edition", assetId: string, page: number) => void = () => {},
    private readonly openRecord: (itemId: string) => void = () => {},
  ) {
    super(leaf);
  }
  getViewType() {
    return SOURCE_VIEW;
  }
  getDisplayText() {
    return this.overview?.title || this.overview?.name || t("Source");
  }
  override getIcon() {
    return "book-open";
  }
  override getState() {
    return { assetId: this.assetId, page: this.pageNo };
  }
  override async setState(state: any, result: ViewStateResult) {
    if (state?.assetId) {
      if (state.assetId !== this.assetId) this.showHidden = false;
      this.assetId = state.assetId;
      this.pageNo = state.page ?? 1;
      await this.reload(true);
    }
    return super.setState(state, result);
  }

  override async onOpen() {
    this.contentEl.addClass("scholay-source");
    this.off = this.link.onEvent((e) => {
      if ((e?.type === "sources/changed" && e.assetId === this.assetId) || (e?.type === "tasks/changed" && e.task?.params?.assetId === this.assetId))
        this.schedule();
    });
  }
  override async onClose() {
    this.off?.();
  }

  private schedule() {
    if (this.timer) window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.reload(false), 250);
  }

  private async run<T>(fn: () => Promise<T>): Promise<T | undefined> {
    try {
      return await fn();
    } catch (e) {
      new Notice(tError(e));
      return undefined;
    }
  }

  private async reload(withImage: boolean) {
    if (!this.assetId) return;
    try {
      this.overview = await this.link.call<Overview>("sources.overview", { assetId: this.assetId });
      this.pageNo = Math.min(Math.max(1, this.pageNo), this.overview.pages.length || 1);
      this.detail = await this.link.call<PageDetail>("sources.page", { assetId: this.assetId, page: this.pageNo });
      if (withImage || !this.image)
        this.image = await this.link.call("sources.pageImage", { assetId: this.assetId, page: this.pageNo, dpi: 110 });
    } catch (e) {
      this.contentEl.empty();
      this.contentEl.createEl("p", { cls: "scholay-error", text: tError(e) });
      return;
    }
    (this.leaf as any).updateHeader?.();
    this.render();
  }

  private go(page: number) {
    this.pageNo = page;
    this.selected = null;
    this.drawing = false;
    this.image = null;
    void this.reload(true);
  }

  private render() {
    const o = this.overview, d = this.detail;
    if (!o || !d) return;
    const root = this.contentEl;
    root.empty();
    announceTitle(this);

    // Header: the source and the switch to its edition at the same page; then page navigation, OCR and drawing.
    const actions = pageHead(root, "file-text", o.title || o.name);
    segmented(actions, t("Original or edition"), [{ value: "original", text: t("Original") }, { value: "edition", text: t("Edition") }], "original", (v) => {
      if (v === "edition") this.switchMode("edition", this.assetId, this.pageNo);
    });
    if (o.incomplete) incompleteNotice(root, () => this.openRecord(o.itemId));
    const head = root.createDiv({ cls: "scholay-source-head" });
    const nav = head.createDiv({ cls: "scholay-toolbar" });
    const prev = nav.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("Previous page") } });
    setIcon(prev, "chevron-left");
    prev.disabled = this.pageNo <= 1;
    prev.onclick = () => this.go(this.pageNo - 1);
    const input = nav.createEl("input", { type: "number", value: String(this.pageNo), cls: "scholay-page-input" });
    input.min = "1";
    input.max = String(d.count);
    input.onchange = () => this.go(Number(input.value) || 1);
    nav.createSpan({ text: t("of {count}", { count: d.count }) });
    const next = nav.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("Next page") } });
    setIcon(next, "chevron-right");
    next.disabled = this.pageNo >= d.count;
    next.onclick = () => this.go(this.pageNo + 1);
    const ocr = nav.createEl("button", { text: t("Recognise text…") });
    ocr.onclick = () => void this.askOcr();
    const draw = nav.createEl("button", { text: this.drawing ? t("Drag on the page…") : t("Draw a region"), cls: this.drawing ? "mod-cta" : "" });
    draw.onclick = () => {
      this.drawing = !this.drawing;
      this.render();
    };

    const status = head.createDiv({ cls: "scholay-meta" });
    const readable = o.pages.filter((p) => p.readable).length;
    status.setText(
      [
        tc(o.pages.length, "{count} page", "{count} pages"),
        tc(readable, "{count} readable", "{count} readable"),
        tc(o.stats.paragraphs ?? 0, "{count} paragraph", "{count} paragraphs"),
        tc(o.outline.length, "{count} section", "{count} sections"),
        tc(o.stats.pageFallback ?? 0, "{count} page without finer structure", "{count} pages without finer structure"),
        tc(o.checksHolding, "{count} check holding", "{count} checks holding"),
      ].join(" · "),
    );
    const live = o.tasks.filter((x) => x.state === "queued" || x.state === "running");
    for (const task of live) {
      const line = head.createDiv({ cls: "scholay-task" });
      line.setText(
        t(task.kind === "ocr" ? /*i18n*/ "Recognising text: {done} of {total} pages" : task.kind === "edition" ? /*i18n*/ "Building the edition: {done} of {total}" : /*i18n*/ "Reading the text layer: {done} of {total} pages", {
          done: task.progress?.done ?? 0,
          total: task.progress?.total ?? "…",
        }),
      );
      const stop = line.createEl("a", { text: t("Stop"), href: "#" });
      stop.onclick = (ev) => {
        ev.preventDefault();
        void this.run(() => this.link.call("tasks.cancel", { id: task.id }));
      };
    }
    const failed = o.tasks.filter((x) => x.state === "failed").at(-1);
    if (failed) head.createDiv({ cls: "scholay-error", text: t("The last task failed: {reason}", { reason: failed.error ?? "" }) });

    const body = root.createDiv({ cls: "scholay-source-body" });
    this.renderOutline(body.createDiv({ cls: "scholay-outline" }));
    this.renderImage(body.createDiv({ cls: "scholay-page-image" }));
    this.renderText(body.createDiv({ cls: "scholay-page-text" }));
  }

  private renderOutline(el: HTMLElement) {
    const o = this.overview!;
    el.createDiv({ cls: "scholay-section-head", text: t("Sections") });
    if (!o.outline.length) el.createDiv({ cls: "scholay-empty", text: t("No sections found.") });
    for (const s of o.outline) {
      const row = el.createDiv({
        cls: "scholay-outline-row" + (s.page <= this.pageNo && s.endPage >= this.pageNo ? " is-here" : ""),
        text: s.title,
      });
      row.style.paddingLeft = `${(s.depth - 1) * 12}px`;
      row.title = t("Pages {from}–{to}", { from: s.page, to: s.endPage });
      row.onclick = () => this.go(s.page);
    }
    const unreadable = o.pages.filter((p) => !p.readable);
    if (unreadable.length) {
      el.createDiv({ cls: "scholay-section-head", text: tc(unreadable.length, "{count} page has no readable text", "{count} pages have no readable text") });
      const list = el.createDiv({ cls: "scholay-page-chips" });
      for (const p of unreadable.slice(0, 200)) {
        const chip = list.createEl("button", { cls: "scholay-tag", text: String(p.page) });
        chip.onclick = () => this.go(p.page);
      }
    }
  }

  /** The line boxes a slice covers on this page. */
  private boxesOf(s: Slice): Box[] {
    const d = this.detail!;
    // A made slice knows its place on the page; a found one is placed by the lines of the text in use.
    if (s.boxes?.length) return s.boxes.filter((b) => b.page === this.pageNo).map((b) => b.box);
    if (s.region && s.region.page === this.pageNo && (s.level === "region" || !d.page.lines)) return [s.region.box];
    if (!d.page.lines) return [];
    const from = s.start.page === this.pageNo ? s.start.offset : 0;
    const to = s.end.page === this.pageNo ? s.end.offset : Number.MAX_SAFE_INTEGER;
    if (s.level === "page") return [];
    return d.page.lines.filter((l) => l.end > from && l.start < to).map((l) => l.box);
  }

  private renderImage(el: HTMLElement) {
    if (!this.image) return;
    const frame = el.createDiv({ cls: "scholay-page-frame" + (this.drawing ? " is-drawing" : "") });
    frame.createEl("img", { attr: { src: this.image.dataUrl, alt: t("Page {page}", { page: this.pageNo }) } });
    const d = this.detail!;
    const all: (Slice | Made)[] = [...d.made, ...d.found.filter((f) => !d.made.some((m) => m.foundFrom === f.id))];
    for (const s of all) {
      const boxes = this.boxesOf(s);
      const cls = ["scholay-box"];
      if (s.level === "region") cls.push("is-region");
      if (s.id === this.selected) cls.push("is-selected");
      if ("checks" in s && s.checks.some((c) => c.holds)) cls.push("is-checked");
      for (const b of boxes) {
        const box = frame.createDiv({ cls: cls.join(" ") });
        Object.assign(box.style, { left: pct(b.x), top: pct(b.y), width: pct(b.w), height: pct(b.h) });
        box.onclick = () => {
          this.selected = s.id;
          this.render();
          this.contentEl.querySelector(`[data-slice="${s.id}"]`)?.scrollIntoView({ block: "nearest" });
        };
      }
    }
    if (this.drawing) this.enableDrawing(frame);
  }

  private enableDrawing(frame: HTMLElement) {
    let start: { x: number; y: number } | null = null;
    let ghost: HTMLElement | null = null;
    const at = (ev: MouseEvent) => {
      const r = frame.getBoundingClientRect();
      return { x: Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (ev.clientY - r.top) / r.height)) };
    };
    frame.onmousedown = (ev) => {
      ev.preventDefault();
      start = at(ev);
      ghost = frame.createDiv({ cls: "scholay-box is-region is-selected" });
    };
    frame.onmousemove = (ev) => {
      if (!start || !ghost) return;
      const p = at(ev);
      Object.assign(ghost.style, {
        left: pct(Math.min(start.x, p.x)),
        top: pct(Math.min(start.y, p.y)),
        width: pct(Math.abs(p.x - start.x)),
        height: pct(Math.abs(p.y - start.y)),
      });
    };
    frame.onmouseup = async (ev) => {
      if (!start) return;
      const p = at(ev);
      const box = { x: Math.min(start.x, p.x), y: Math.min(start.y, p.y), w: Math.abs(p.x - start.x), h: Math.abs(p.y - start.y) };
      start = null;
      if (box.w < 0.01 || box.h < 0.01) return this.render();
      const note = await askLine(this.app, t("A note for this region"), t("Optional"));
      const made = await this.run(() =>
        this.link.call<Slice>("slices.make", { assetId: this.assetId, region: { page: this.pageNo, box }, ...(note ? { note } : {}) }),
      );
      this.drawing = false;
      if (made) {
        this.selected = made.id;
        new Notice(t("Region saved"));
      }
      await this.reload(false);
    };
  }

  private renderText(el: HTMLElement) {
    const d = this.detail!;
    const p = d.page;
    const head = el.createDiv({ cls: "scholay-text-head" });
    if (p.readable) {
      const layer = p.layers.find((l) => l.layer === p.inUse);
      head.createSpan({
        text: t("Text from {layer}", { layer: t(layerName[p.inUse ?? ""] ?? p.inUse ?? "") }) +
          (layer?.languages?.length ? ` (${layer.languages.join("+")})` : "") +
          (layer?.confidence !== undefined ? " · " + t("confidence {value}", { value: layer.confidence }) : ""),
      });
    } else head.createSpan({ cls: "scholay-warning", text: t("No readable text on this page: {why}", { why: t(whyName[p.why ?? ""] ?? p.why ?? "") }) });
    const tools = el.createDiv({ cls: "scholay-toolbar" });
    if (p.readable) {
      const holding = d.checks.filter((c) => c.holds);
      const check = tools.createEl("button", { text: holding.length ? t("Page text checked ✓") : t("Check the page text") });
      check.disabled = holding.length > 0;
      check.onclick = () => void this.run(() => this.link.call("marks.check", { target: { kind: "pageText", assetId: this.assetId, page: this.pageNo } }));
      if (holding.length) {
        const back = tools.createEl("button", { text: t("Take the check back") });
        back.onclick = () => void this.takeBack(holding.map((c) => c.id), t("Check taken back"));
      }
    }
    const correct = tools.createEl("button", { text: t("Correct the text…") });
    correct.onclick = () => void this.correct();

    const list = el.createDiv({ cls: "scholay-slices" });
    const byPlace = (a: Slice, b: Slice) => (a.start.page - b.start.page) || (a.start.offset - b.start.offset);
    const made = d.made.filter((m) => !m.hidden);
    const shown: (Slice | Made)[] = [...made, ...d.found.filter((f) => !d.made.some((m) => m.foundFrom === f.id))];
    shown.sort(byPlace);
    if (!shown.length) list.createDiv({ cls: "scholay-empty", text: t("Nothing found on this page.") });
    for (const s of shown) this.renderSlice(list, s);
    const hidden = d.made.filter((m) => m.hidden).sort(byPlace);
    if (hidden.length) {
      const line = list.createDiv({ cls: "scholay-meta" });
      line.createSpan({ text: tc(hidden.length, "{count} hidden slice", "{count} hidden slices") + " · " });
      const toggle = line.createEl("a", { text: this.showHidden ? t("Collapse") : t("Show"), href: "#" });
      toggle.onclick = (ev) => {
        ev.preventDefault();
        this.showHidden = !this.showHidden;
        this.render();
      };
      if (this.showHidden) for (const s of hidden) this.renderSlice(list, s);
    }
  }

  private renderSlice(list: HTMLElement, s: Slice | Made) {
    const isMade = "checks" in s;
    const hiddenMark = isMade ? s.hidden : null;
    const row = list.createDiv({
      cls: "scholay-slice" + (s.id === this.selected ? " is-selected" : "") + (hiddenMark ? " is-hidden" : ""),
      attr: { "data-slice": s.id },
    });
    const meta = row.createDiv({ cls: "scholay-meta" });
    const span = s.start.page === s.end.page ? t("p. {page}", { page: s.start.page }) : t("pp. {from}–{to}", { from: s.start.page, to: s.end.page });
    const holding = isMade ? s.checks.filter((c) => c.holds) : [];
    const holds = holding.length > 0;
    const lapsed = isMade && !holds && s.checks.length > 0;
    meta.setText(
      [
        t(levelName[s.level] ?? s.level),
        span,
        isMade ? t(s.maker === "assistant" ? /*i18n*/ "made by the assistant" : /*i18n*/ "made by you") : t("found"),
        holds ? t("checked ✓") : "",
      ]
        .filter(Boolean)
        .join(" · "),
    );
    if (lapsed) row.createDiv({ cls: "scholay-warning", text: t("Checked against an earlier text; check it again") });
    if (isMade && !s.current) row.createDiv({ cls: "scholay-warning", text: t("The text under this slice has changed") });
    const text = s.level === "region" ? (s.note ?? t("A region of the page image")) : s.text || s.title || "";
    row.createDiv({ cls: "scholay-slice-text", text: text.length > 600 ? text.slice(0, 600) + "…" : text });
    if (s.unreadable) row.createDiv({ cls: "scholay-meta", text: t("Only the page image can be read") });
    row.onclick = (ev) => {
      if ((ev.target as HTMLElement).tagName === "BUTTON") return;
      this.selected = this.selected === s.id ? null : s.id;
      this.render();
    };
    const actions = row.createDiv({ cls: "scholay-toolbar" });
    if (!holds && !s.unreadable && s.level !== "page") {
      const check = actions.createEl("button", { text: t("Check against the page") });
      check.onclick = () => void this.checkSlice(s);
    }
    if (holds) {
      const back = actions.createEl("button", { text: t("Take the check back") });
      back.onclick = () => void this.takeBack(holding.map((c) => c.id), t("Check taken back"));
    }
    if (hiddenMark) {
      const show = actions.createEl("button", { text: t("Show again") });
      show.onclick = () => void this.takeBack([hiddenMark.id], t("Shown again"));
    } else if (isMade) {
      const hide = actions.createEl("button", { text: t("Hide") });
      hide.onclick = () => void this.run(() => this.link.call("marks.hide", { target: { kind: "slice", sliceId: s.id } }));
    }
  }

  /** Take marks back (a check, or a slice's hidden mark); the notice can put them back. */
  private async takeBack(ids: string[], message: string) {
    const tokens: string[] = [];
    for (const id of ids) {
      const r = await this.run(() => this.link.call<{ undo: string }>("marks.remove", { id }));
      if (r) tokens.push(r.undo);
    }
    if (tokens.length) undoNotice(this.link, message, tokens);
  }

  /** A found slice becomes a record first, then the person's check is recorded on it. */
  private async checkSlice(s: Slice | Made) {
    const made =
      "checks" in s
        ? s
        : await this.run(() => this.link.call<Slice>("slices.make", { assetId: this.assetId, foundId: s.id }));
    if (!made) return;
    const ok = await this.run(() => this.link.call("marks.check", { target: { kind: "slice", sliceId: made.id } }));
    if (ok) {
      this.selected = made.id;
      new Notice(t("Checked against page {page}", { page: this.pageNo }));
    }
  }

  private async correct() {
    const d = this.detail!;
    const text = await askText(this.app, t("Correct the text of page {page}", { page: this.pageNo }), d.page.text);
    if (text === null || text === d.page.text) return;
    await this.run(() =>
      this.link.call("sources.correctPage", { assetId: this.assetId, page: this.pageNo, text, basedOn: d.page.digest }),
    );
  }

  private async askOcr() {
    const languages = (await this.run(() => this.link.call<string[]>("sources.languages"))) ?? [];
    if (!languages.length) return void new Notice(t("No OCR languages are installed"));
    const choice = await new Promise<{ languages: string[]; pages?: number[] } | null>((resolve) =>
      new OcrModal(this.app, languages, this.pageNo, this.overview!.pages.length, resolve).open(),
    );
    if (!choice) return;
    const task = await this.run(() => this.link.call("sources.ocr", { assetId: this.assetId, ...choice }));
    if (task) new Notice(t("Recognition queued"));
  }
}

const pct = (v: number) => `${(v * 100).toFixed(3)}%`;

const common = ["lao", "tha", "chi_sim", "chi_tra", "chi_tra_vert", "eng", "vie", "khm", "jpn", "fra"];

class OcrModal extends Modal {
  private chosen = new Set<string>(["eng"]);
  private pagesChoice: "page" | "all" | "range" = "all";
  private range = "";
  private done = false;
  constructor(
    app: App,
    private readonly installed: string[],
    private readonly current: number,
    private readonly count: number,
    private readonly resolve: (v: { languages: string[]; pages?: number[] } | null) => void,
  ) {
    super(app);
  }
  override onOpen() {
    this.setTitle(t("Recognise text"));
    const el = this.contentEl;
    el.createEl("p", { text: t("Choose the languages printed on these pages.") });
    const langs = el.createDiv({ cls: "scholay-lang-list" });
    const ordered = [...common.filter((l) => this.installed.includes(l)), ...this.installed.filter((l) => !common.includes(l))];
    for (const l of ordered) {
      const label = langs.createEl("label", { cls: "scholay-lang" + (common.includes(l) ? "" : " is-more") });
      const box = label.createEl("input", { type: "checkbox" });
      box.checked = this.chosen.has(l);
      box.onchange = () => (box.checked ? this.chosen.add(l) : this.chosen.delete(l));
      label.appendText(" " + l);
    }
    new Setting(el).setName(t("Pages")).addDropdown((d) =>
      d
        .addOption("all", t("All {count} pages", { count: this.count }))
        .addOption("page", t("This page ({page})", { page: this.current }))
        .addOption("range", t("Some pages…"))
        .setValue(this.pagesChoice)
        .onChange((v) => {
          this.pagesChoice = v as any;
          rangeSetting.settingEl.toggle(v === "range");
        }),
    );
    const rangeSetting = new Setting(el)
      .setName(t("Which pages"))
      .setDesc(t("For example 1-10, 15"))
      .addText((x) => x.onChange((v) => (this.range = v)));
    rangeSetting.settingEl.toggle(false);
    new Setting(el)
      .addButton((b) => b.setButtonText(t("Cancel")).onClick(() => this.close()))
      .addButton((b) =>
        b
          .setButtonText(t("Recognise"))
          .setCta()
          .onClick(() => {
            if (!this.chosen.size) return void new Notice(t("Choose at least one language"));
            let pages: number[] | undefined;
            if (this.pagesChoice === "page") pages = [this.current];
            if (this.pagesChoice === "range") {
              pages = parseRange(this.range, this.count);
              if (!pages.length) return void new Notice(t("Name the pages, for example 1-10, 15"));
            }
            this.done = true;
            // The first language is the primary model: put the source's own script before English.
            const rank = (l: string) => (l === "eng" ? 1 : 0);
            this.resolve({ languages: [...this.chosen].sort((a, b) => rank(a) - rank(b)), pages });
            this.close();
          }),
      );
  }
  override onClose() {
    if (!this.done) this.resolve(null);
    this.contentEl.empty();
  }
}

export function parseRange(text: string, max: number) {
  const out = new Set<number>();
  for (const part of text.split(/[,，\s]+/u)) {
    const m = /^(\d+)(?:\s*[-–]\s*(\d+))?$/u.exec(part.trim());
    if (!m) continue;
    const a = Number(m[1]), b = Number(m[2] ?? m[1]);
    for (let n = Math.min(a, b); n <= Math.max(a, b); n++) if (n >= 1 && n <= max) out.add(n);
  }
  return [...out].sort((a, b) => a - b);
}

function askText(app: App, title: string, initial: string): Promise<string | null> {
  return new Promise((resolve) => {
    let done = false;
    const modal = new (class extends Modal {
      override onOpen() {
        this.setTitle(title);
        this.modalEl.addClass("scholay-wide-modal");
        const area = this.contentEl.createEl("textarea", { cls: "scholay-textarea" });
        area.value = initial;
        new Setting(this.contentEl)
          .addButton((b) => b.setButtonText(t("Cancel")).onClick(() => this.close()))
          .addButton((b) =>
            b
              .setButtonText(t("Save"))
              .setCta()
              .onClick(() => {
                done = true;
                resolve(area.value);
                this.close();
              }),
          );
      }
      override onClose() {
        if (!done) resolve(null);
        this.contentEl.empty();
      }
    })(app);
    modal.open();
  });
}

function askLine(app: App, title: string, placeholder: string): Promise<string> {
  return new Promise((resolve) => {
    let value = "";
    const modal = new (class extends Modal {
      override onOpen() {
        this.setTitle(title);
        const input = this.contentEl.createEl("input", { type: "text", placeholder, cls: "scholay-text-input" });
        input.oninput = () => (value = input.value);
        input.onkeydown = (ev) => {
          if (ev.key === "Enter") this.close();
        };
        new Setting(this.contentEl).addButton((b) => b.setButtonText(t("OK")).setCta().onClick(() => this.close()));
        window.setTimeout(() => input.focus(), 0);
      }
      override onClose() {
        resolve(value.trim());
        this.contentEl.empty();
      }
    })(app);
    modal.open();
  });
}

/** A record that still lacks its title or its authors says so on its source's page, with the way to complete it. */
export function incompleteNotice(root: HTMLElement, open: () => void) {
  const box = root.createDiv({ cls: "scholay-notice" });
  setIcon(box.createSpan(), "info");
  box.createSpan({ text: t("This record is not complete yet: its title is the file's name, or it has no authors.") });
  const link = box.createEl("a", { text: t("Complete the record"), href: "#" });
  link.onclick = (ev) => {
    ev.preventDefault();
    open();
  };
}
