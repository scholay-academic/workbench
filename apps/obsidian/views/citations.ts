import { ItemView, Menu, Notice, SuggestModal, setIcon, type App, type WorkspaceLeaf } from "obsidian";
import { roleLabel } from "./record.ts";
import type { EngineLink } from "../engine-link.ts";
import { t, tc, tError } from "../i18n.ts";
import { pageHead, segmented } from "./page-head.ts";

export const CITATIONS_VIEW = "scholay-citations";

type Report = {
  basis: "citations" | "reference-list";
  manuscript: string | null;
  inText?: number;
  note?: string;
  cited: { key: string; text: string; uses?: number; itemId: string; title: string; role: string | null; inScope: boolean; confidence: "sure" | "likely" | "chosen"; by: string; noFile: boolean }[];
  missing: { key: string; text: string; uses?: number; hasEntry: boolean }[];
  uncited: { itemId: string; title: string; role: string | null; holdsFile: boolean }[];
};
type CitationMap = {
  note?: string;
  chapters: { path: string; title: string; kept: boolean; sentences: { id: string; text: string; keys: string[]; fresh?: boolean }[] }[];
  sources: { key: string; title: string; itemId: string | null; inScope: boolean; confident: boolean; uses: number; fresh?: boolean }[];
  since?: { rowId: string; dropped: { key: string; title: string }[] };
};
type Row = { id: string; kind: string; version: number | null; at: number; current: boolean; change?: { reason?: string } };
type Candidate = { itemId: string; citekey: string; title: string; authors: string; year: string; inScope: boolean; hasPdf: boolean };

const roleText = (role: string | null) => (role && roleLabel[role] ? t(roleLabel[role]) : t("no role"));
/** Roles a person chose for an uncited work; marking every uncited work leaves these as they are. */
const chosenRoles = new Set(["consulted", "to-cite", "prior-art", "own"]);
/** A row of the check or the map's works: what it is on the left, what can be done about it on the right. */
const listRow = (parent: HTMLElement, cls = "") => {
  const row = parent.createDiv({ cls: `scholay-cite-row ${cls}`.trim() });
  return { row, main: row.createDiv({ cls: "scholay-cite-main" }), side: row.createDiv({ cls: "scholay-cite-side" }) };
};
/** A part of the check or of the map, folded under its head. */
const section = (parent: HTMLElement, title: string, open: boolean) => {
  const d = parent.createEl("details", { cls: "scholay-cite-section", attr: open ? { open: "" } : {} });
  d.createEl("summary", { cls: "scholay-section-head" }).createSpan({ text: title });
  return d;
};
const byLabel = (by: string) =>
  by === "doi" ? t("matched by DOI") : by === "key" ? t("matched by key") : by === "title" ? t("matched by title") : by === "line" ? t("matched by the reference's words") : by === "choice" ? t("paired by you") : t("paired by the project's records");

/** Choose a library record: the project's own first. */
class RecordPicker extends SuggestModal<Candidate> {
  constructor(
    app: App,
    private readonly link: EngineLink,
    private readonly projectId: string,
    private readonly chosen: (c: Candidate) => void,
  ) {
    super(app);
    this.setPlaceholder(t("Search the library by title, author, year or key"));
  }
  async getSuggestions(query: string) {
    return this.link.call<Candidate[]>("citations.candidates", { projectId: this.projectId, query, limit: 40 }).catch(() => []);
  }
  renderSuggestion(c: Candidate, el: HTMLElement) {
    el.createDiv({ cls: "scholay-title", text: c.title });
    el.createDiv({ cls: "scholay-meta", text: [c.authors, c.year, `@${c.citekey}`, c.inScope ? t("in this project") : "", c.hasPdf ? "" : t("no file")].filter(Boolean).join(" · ") });
  }
  onChooseSuggestion(c: Candidate) {
    this.chosen(c);
  }
}

/**
 * Citations (distillation, 6.5): the check, in three lists, with the person's
 * choices; and the map of which sentence cites which work, at any version.
 * Nothing changes until a choice is applied, and every change can be undone.
 */
export class CitationsView extends ItemView {
  private off: (() => void) | null = null;
  private tab: "check" | "map" = "check";
  private rowId = "";
  /** What the person has marked and not yet applied: itemId → what to do. */
  private pending = new Map<string, "cite" | "consulted" | "toCite" | "release">();
  private undo: string[] = [];

  constructor(
    leaf: WorkspaceLeaf,
    private readonly link: EngineLink,
    private readonly project: () => Promise<string | null>,
    private readonly openCited: (key: string) => void,
  ) {
    super(leaf);
  }
  getViewType() {
    return CITATIONS_VIEW;
  }
  getDisplayText() {
    return t("Citations");
  }
  override getIcon() {
    return "quote";
  }
  override async onOpen() {
    this.contentEl.addClasses(["scholay-page", "scholay-citations"]);
    this.off = this.link.onEvent((e) => {
      if ((e?.type === "project/changed" && e.what === "citations") || e?.type === "manuscript/changed") void this.refresh();
    });
    await this.refresh();
  }
  override async onClose() {
    this.off?.();
  }
  private async run<T>(fn: () => Promise<T>) {
    try {
      return await fn();
    } catch (e) {
      new Notice(tError(e));
      return undefined;
    }
  }

  async refresh() {
    const root = this.contentEl;
    const projectId = await this.project();
    const scroll = root.querySelector(".scholay-page-body")?.scrollTop ?? 0;
    root.empty();
    const actions = pageHead(root, "quote", t("Citations"));
    if (!projectId) {
      root.createDiv({ cls: "scholay-page-body" }).createEl("p", { cls: "scholay-empty", text: t("No project is open. Choose one under Projects, on the left.") });
      return;
    }
    if (this.undo.length) {
      const u = actions.createEl("button", { text: t("Undo the last change") });
      u.onclick = async () => {
        const tokens = this.undo.splice(0).reverse();
        for (const token of tokens) await this.run(() => this.link.call("library.undo", { token }));
        await this.refresh();
      };
    }
    segmented(actions, t("Citations"), [{ value: "check", text: t("Check") }, { value: "map", text: t("Map") }], this.tab, (v) => {
      // The other list opens at its top.
      if (v !== this.tab) body.scrollTop = 0;
      this.tab = v;
      void this.refresh();
    });
    const body = root.createDiv({ cls: "scholay-page-body scholay-citations-body" });
    try {
      if (this.tab === "check") await this.renderCheck(body, projectId);
      else await this.renderMap(body, projectId);
    } catch (e) {
      body.createEl("p", { cls: "scholay-error", text: tError(e) });
    }
    body.scrollTop = scroll;
  }

  private async renderCheck(root: HTMLElement, projectId: string) {
    const r = await this.link.call<Report>("citations.check", { projectId });
    root.createDiv({
      cls: "scholay-counts",
      text: [
        r.manuscript ?? "",
        r.basis === "reference-list" ? t("read from the reference list: what is listed, not what is cited ({count} citation marks in the text)", { count: r.inText ?? 0 }) : t("read from the citations in the text"),
      ]
        .filter(Boolean)
        .join(" · "),
    });
    if (r.note) root.createEl("p", { cls: "scholay-empty", text: t(r.note) });
    for (const id of [...this.pending.keys()]) if (![...r.cited.map((c) => c.itemId), ...r.uncited.map((u) => u.itemId)].includes(id)) this.pending.delete(id);

    // The choices made below are applied together; the button is there only once there is one.
    const bar = root.createDiv({ cls: "scholay-toolbar scholay-cite-bar" });
    const apply = bar.createEl("button", { cls: "mod-cta" });
    const showApply = () => {
      apply.setText(tc(this.pending.size, "Apply {count} choice", "Apply {count} choices"));
      apply.toggle(this.pending.size > 0);
    };
    showApply();
    apply.onclick = async () => {
      const of = (what: string) => [...this.pending].filter(([, w]) => w === what).map(([id]) => id);
      const done = await this.run(() => this.link.call<any>("citations.apply", { projectId, cite: of("cite"), consulted: of("consulted"), toCite: of("toCite"), release: of("release") }));
      if (!done) return;
      this.undo = done.undo;
      this.pending.clear();
      new Notice(t("{cited} set as cited, {consulted} as consulted, {toCite} as to cite, {released} released, {kept} kept because their file is in the project", { cited: done.cited, consulted: done.consulted, toCite: done.toCite, released: done.released, kept: done.kept }));
      await this.refresh();
    };
    const toCite = r.cited.filter((c) => c.confidence !== "likely" && (c.role !== "cited" || !c.inScope));
    if (toCite.length) {
      const all = bar.createEl("button", { cls: "scholay-cite-all", text: t("Mark every found work as cited ({count})", { count: toCite.length }) });
      all.onclick = () => {
        for (const c of toCite) this.pending.set(c.itemId, "cite");
        void this.refresh();
      };
    }
    const choice = (el: HTMLElement, itemId: string, options: [string, string][]) => {
      const sel = el.createEl("select", { cls: "dropdown" });
      sel.createEl("option", { value: "", text: t("Leave as it is") });
      for (const [value, label] of options) sel.createEl("option", { value, text: label });
      sel.value = this.pending.get(itemId) ?? "";
      sel.onchange = () => {
        if (sel.value) this.pending.set(itemId, sel.value as "cite" | "consulted" | "toCite" | "release");
        else this.pending.delete(itemId);
        showApply();
      };
    };
    const choose = (key: string, more: Record<string, unknown>) => void this.run(() => this.link.call("citations.choose", { projectId, key, ...more })).then(() => this.refresh());
    const pick = (key: string) => new RecordPicker(this.app, this.link, projectId, (c) => choose(key, { itemId: c.itemId })).open();
    /** A work with no record needs a decision, so its answer is in view; a found work keeps its answers behind a small menu. */
    const pair = (el: HTMLElement, key: string, found: boolean, chosen: boolean) => {
      if (!found) {
        el.createEl("button", { text: t("Pair with a record…") }).onclick = () => pick(key);
        return;
      }
      const b = el.createEl("button", { cls: `clickable-icon scholay-cite-more${chosen ? " is-chosen" : ""}`, attr: { "aria-label": chosen ? t("Paired by you…") : t("Not this record?") } });
      setIcon(b, chosen ? "link" : "more-horizontal");
      b.onclick = (ev) => {
        const menu = new Menu();
        menu.addItem((i) => i.setTitle(t("Pair with a record…")).onClick(() => pick(key)));
        menu.addItem((i) => i.setTitle(t("None of the library's")).onClick(() => choose(key, { itemId: null })));
        if (chosen) menu.addItem((i) => i.setTitle(t("Take back my pairing")).onClick(() => choose(key, { clear: true })));
        menu.showAtMouseEvent(ev);
      };
    };

    // 1. Cited and found.
    const found = section(root, t("Cited and found ({count})", { count: r.cited.length }), true);
    const foundList = found.createDiv({ cls: "scholay-cite-list" });
    for (const c of r.cited) {
      const { main, side } = listRow(foundList);
      const title = main.createDiv({ cls: "scholay-title is-clickable", text: c.title });
      title.onclick = () => this.openCited(c.key);
      main.createDiv({
        cls: "scholay-meta",
        text: [
          r.basis === "citations" ? `@${c.key}` : "",
          c.uses === undefined ? "" : c.uses === 0 ? t("listed only") : tc(c.uses, "cited {count} time", "cited {count} times"),
          // Its role is said only where it is not the expected one: "cited 28 times · cited" said the same twice.
          c.inScope ? (c.role === "cited" ? "" : roleText(c.role)) : t("not in this project"),
          c.confidence === "likely" ? t("likely, not sure") : "",
          byLabel(c.by),
          c.noFile ? t("no file: a reference only") : "",
        ]
          .filter(Boolean)
          .join(" · "),
      });
      if (c.confidence === "likely" || r.basis === "reference-list") main.createDiv({ cls: "scholay-meta scholay-note", text: c.text });
      if (c.confidence !== "likely" && (c.role !== "cited" || !c.inScope)) choice(side, c.itemId, [["cite", t("Set as cited")]]);
      pair(side, c.key, true, c.confidence === "chosen");
    }

    // 2. Cited with no record.
    const missing = section(root, t("Cited with no record ({count})", { count: r.missing.length }), r.missing.length > 0);
    const makeable = r.missing.filter((m) => m.hasEntry);
    if (makeable.length) {
      const make = missing.createEl("button", { cls: "scholay-cite-all", text: tc(makeable.length, "Make a record for {count} work, from its bibliography entry", "Make records for {count} works, from their bibliography entries") });
      make.onclick = async () => {
        const done = await this.run(() => this.link.call<any>("citations.addRecords", { projectId }));
        if (!done) return;
        this.undo = done.undo;
        new Notice(
          [tc(done.made.length, "{count} record made, without a file", "{count} records made, without files"), done.skipped.length ? t("{count} skipped: {why}", { count: done.skipped.length, why: done.skipped.map((s: any) => `${s.key} — ${t(s.reason)}`).join("; ") }) : ""]
            .filter(Boolean)
            .join(". "),
        );
        await this.refresh();
      };
    }
    const missingList = missing.createDiv({ cls: "scholay-cite-list" });
    for (const m of r.missing) {
      const { main, side } = listRow(missingList);
      main.createDiv({ cls: "scholay-title", text: m.text });
      main.createDiv({
        cls: "scholay-meta",
        text: [r.basis === "citations" ? `@${m.key}` : "", m.uses === undefined ? "" : m.uses === 0 ? t("listed only") : tc(m.uses, "cited {count} time", "cited {count} times"), m.hasEntry ? "" : t("not in the bibliography file")]
          .filter(Boolean)
          .join(" · "),
      });
      pair(side, m.key, false, false);
    }

    // 3. In scope but uncited.
    const uncited = section(root, t("In this project but not cited ({count})", { count: r.uncited.length }), false);
    if (r.uncited.some((u) => !chosenRoles.has(u.role ?? ""))) {
      const all = uncited.createEl("button", { cls: "scholay-cite-all", text: t("Mark every uncited work without a role as consulted") });
      all.onclick = () => {
        for (const u of r.uncited) if (!chosenRoles.has(u.role ?? "")) this.pending.set(u.itemId, "consulted");
        void this.refresh();
      };
    }
    const uncitedList = uncited.createDiv({ cls: "scholay-cite-list" });
    for (const u of r.uncited) {
      const { main, side } = listRow(uncitedList);
      main.createDiv({ cls: "scholay-title", text: u.title });
      main.createDiv({ cls: "scholay-meta", text: [roleText(u.role), u.holdsFile ? t("its file is in the project folder") : ""].filter(Boolean).join(" · ") });
      choice(side, u.itemId, [...(u.role === "consulted" ? [] : [["consulted", t("Set as consulted")] as [string, string]]), ...(u.role === "to-cite" ? [] : [["toCite", t("Set as to cite")] as [string, string]]), ["release", t("Release from this project")]]);
    }
  }

  private async renderMap(root: HTMLElement, projectId: string) {
    const rows = await this.link.call<Row[]>("manuscript.history", { projectId });
    const bar = root.createDiv({ cls: "scholay-toolbar" });
    const sel = bar.createEl("select", { cls: "dropdown", attr: { "aria-label": t("Version") } });
    sel.createEl("option", { value: "", text: t("The text as it is now") });
    for (const row of rows.filter((x) => x.kind === "change").slice(0, 200))
      sel.createEl("option", {
        value: row.id,
        text: row.version === null ? t("Open proposal of {date}", { date: new Date(row.at).toLocaleString() }) : t("Version {n} of {date}", { n: row.version, date: new Date(row.at).toLocaleString() }),
      });
    sel.value = this.rowId;
    if (sel.value !== this.rowId) this.rowId = sel.value = "";
    sel.onchange = () => {
      this.rowId = sel.value;
      void this.refresh();
    };
    const map = await this.link.call<CitationMap>("citations.map", { projectId, ...(this.rowId ? { rowId: this.rowId } : {}) });
    if (map.note) root.createEl("p", { cls: "scholay-empty", text: t(map.note) });
    const sentences = map.chapters.reduce((n, c) => n + c.sentences.length, 0);
    const cited = map.sources.filter((s) => s.uses);
    root.createDiv({
      cls: "scholay-counts",
      text: [
        tc(sentences, "{count} citing sentence", "{count} citing sentences"),
        tc(cited.length, "{count} work cited", "{count} works cited"),
        t("{count} not in this project", { count: cited.filter((s) => s.itemId && !s.inScope).length }),
        t("{count} unknown to the library", { count: cited.filter((s) => !s.itemId).length }),
      ].join(" · "),
    });
    if (map.since) {
      const fresh = map.chapters.reduce((n, c) => n + c.sentences.filter((s) => s.fresh).length, 0);
      const box = root.createDiv({ cls: "scholay-proposal" });
      box.createDiv({
        cls: "scholay-meta",
        text: [
          t("Since the version before:"),
          tc(fresh, "{count} citing sentence new or reworded", "{count} citing sentences new or reworded"),
          tc(cited.filter((s) => s.fresh).length, "{count} work newly cited", "{count} works newly cited"),
          tc(map.since.dropped.length, "{count} work no longer cited", "{count} works no longer cited"),
        ].join(" "),
      });
      for (const d of map.since.dropped) box.createDiv({ cls: "scholay-meta scholay-warning", text: t("No longer cited: {title}", { title: d.title }) });
    } else if (this.rowId && !map.note) root.createDiv({ cls: "scholay-meta", text: t("Not compared: there is no earlier text of every chapter to compare with.") });
    const titles = new Map(map.sources.map((s) => [s.key, s]));
    // A part with no citing sentence is named once at the end, not given a head of its own.
    const silent = map.chapters.filter((c) => !c.sentences.length && c.kept);
    for (const c of map.chapters) {
      if (silent.includes(c)) continue;
      const d = section(root, `${c.title} (${c.sentences.length})`, c.sentences.some((s) => s.fresh) || !this.rowId);
      if (!c.kept) d.querySelector("summary")!.createSpan({ cls: "scholay-meta", text: t("this version's text was not kept") });
      const list = d.createDiv({ cls: "scholay-cite-list" });
      for (const s of c.sentences) {
        const row = list.createDiv({ cls: `scholay-cite-sentence${s.fresh ? " is-fresh" : ""}` });
        row.createDiv({ cls: "scholay-comment-text", text: s.text });
        const chips = row.createDiv({ cls: "scholay-tags" });
        if (s.fresh) chips.createSpan({ cls: "scholay-chip", text: t("new or reworded") });
        for (const k of s.keys) {
          const src = titles.get(k);
          // The whole title, cut by the page's width with an ellipsis; the full title and the key on hover.
          const chip = chips.createSpan({
            cls: `scholay-tag is-clickable scholay-cite-chip${src?.itemId ? (src.inScope ? "" : " is-outside") : " is-unknown"}`,
            text: src?.itemId ? src.title : `@${k}`,
            attr: { "aria-label": [src?.itemId ? src.title : "", `@${k}`, src?.itemId ? (src.inScope ? t("in this project") : t("in the library, not in this project")) : t("unknown to the library"), src?.confident === false ? t("likely, not sure") : ""].filter(Boolean).join(" · ") },
          });
          chip.onclick = () => this.openCited(k);
        }
      }
    }
    if (silent.length) root.createDiv({ cls: "scholay-meta scholay-note", text: t("No citing sentence: {parts}", { parts: silent.map((c) => c.title).join(", ") }) });
    const works = section(root, t("Works ({count})", { count: map.sources.length }), false);
    const workList = works.createDiv({ cls: "scholay-cite-list" });
    for (const s of [...map.sources].sort((a, b) => b.uses - a.uses)) {
      const { main } = listRow(workList);
      main.createDiv({ cls: "scholay-title", text: s.title });
      main.createDiv({
        cls: "scholay-meta",
        text: [`@${s.key}`, tc(s.uses, "in {count} sentence", "in {count} sentences"), s.itemId ? (s.inScope ? t("in this project") : t("in the library, not in this project")) : t("unknown to the library"), s.fresh ? t("newly cited") : ""]
          .filter(Boolean)
          .join(" · "),
      });
    }
  }
}
