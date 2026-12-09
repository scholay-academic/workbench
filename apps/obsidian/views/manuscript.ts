import { ItemView, Menu, Modal, Notice, TFile, setIcon, type App, type WorkspaceLeaf } from "obsidian";
import { inlineDiff } from "../../../packages/core/diff.ts";
import { renderChangeReview } from "./change-review.ts";
import { pageHead, segmented } from "./page-head.ts";
import type { EngineLink } from "../engine-link.ts";
import { locale, t, tc, tError } from "../i18n.ts";
import { vaultPathOf } from "../current-project.ts";

export const MANUSCRIPT_VIEW = "scholay-manuscript";

type Overview = {
  title: string;
  format: string;
  chapters: { path: string; title: string; words: number; missing?: boolean }[];
  words: number;
  versions: number;
  lastVersionAt: number | null;
  outsideNow: boolean;
  proposals: number;
  staleProposals: number;
  held: { id: string; path: string; jobId?: string; protected: boolean; at: number; found: string }[];
  job: string | null;
};
type Row = {
  id: string;
  kind: string;
  version: number | null;
  at: number;
  current: boolean;
  paths?: string[];
  changeId?: string;
  change?: { status: string; source: string; acceptedVia?: string; title?: string; reason: string; paths: string[]; error?: string; duringJob?: string; turn?: string; amendedVia?: string };
  /** Why an open proposal can no longer be applied as it stands; null when it can. */
  stale?: string | null;
};

const when = (at: number) => (at ? new Date(at).toLocaleString() : "");
/** A day of the history, as its list is headed: "Wed, 9 Dec 2026", "2026年12月9日周三"; in the interface's language, the order of the computer's own in English. */
const day = (at: number) => new Date(at).toLocaleDateString(locale() === "zh" ? "zh-CN" : locale() === "ja" ? "ja-JP" : undefined, { weekday: "short", year: "numeric", month: "short", day: "numeric" });
const time = (at: number) => new Date(at).toLocaleTimeString();
/** The files of a change by their names, three at most: what an untitled change is known by. */
const fileNames = (paths: string[]) => {
  const names = paths.map((p) => p.split("/").pop()!);
  return names.length > 3 ? tc(names.length - 3, "{names} and {count} more file", "{names} and {count} more files", { names: names.slice(0, 3).join(", ") }) : names.join(", ");
};

/**
 * The manuscript of the project this vault is: chapters and words, versions
 * read from the records, what waits (proposals, changes held at the gate),
 * and a fixed point on request. Writing itself happens in Obsidian's editor.
 */
export class ManuscriptView extends ItemView {
  private off: (() => void) | null = null;
  private timer: number | null = null;
  /** Counts renders: a render that was overtaken by a later one writes nothing more. */
  private turn = 0;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly link: EngineLink,
    private readonly project: () => Promise<string | null>,
  ) {
    super(leaf);
  }
  getViewType() {
    return MANUSCRIPT_VIEW;
  }
  getDisplayText() {
    return t("Versions");
  }
  override getIcon() {
    return "history";
  }

  override async onOpen() {
    this.contentEl.addClass("scholay-page", "scholay-manuscript");
    this.off = this.link.onEvent((e) => {
      if (e?.type === "manuscript/changed") this.schedule();
    });
    await this.refresh();
  }
  override async onClose() {
    this.off?.();
  }
  private schedule() {
    if (this.timer) window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.refresh(), 200);
  }

  private async run<T>(fn: () => Promise<T>) {
    try {
      return await fn();
    } catch (e) {
      new Notice(tError(e));
      return undefined;
    }
  }

  /** Which list the page shows; the first time, proposals to decide when there are any. */
  private filter: "pending" | "stale" | "history" | null = null;
  /** Proposals opened in place, with their edits once read. */
  private opened = new Map<string, Promise<any> | null>();

  async refresh() {
    const root = this.contentEl;
    const turn = ++this.turn;
    const current = () => turn === this.turn;
    const projectId = await this.project();
    if (!current()) return;
    if (!projectId) {
      root.empty();
      pageHead(root, "history", t("Versions"));
      root.createEl("p", { cls: "scholay-empty", text: t("No project is open. Choose one under Projects, on the left.") });
      return;
    }
    let o: Overview, rows: Row[];
    try {
      [o, rows] = await Promise.all([
        this.link.call<Overview>("manuscript.overview", { projectId }),
        this.link.call<Row[]>("manuscript.history", { projectId }),
      ]);
    } catch (e) {
      if (current()) {
        root.empty();
        root.createEl("p", { cls: "scholay-error", text: tError(e) });
      }
      return;
    }
    if (!current()) return;
    const scroll = root.querySelector<HTMLElement>(".scholay-page-body")?.scrollTop ?? 0;
    root.empty();
    const waiting = rows.filter((r) => r.kind === "change" && r.version === null);
    const pending = waiting.filter((r) => !r.stale);
    const stale = waiting.filter((r) => r.stale);
    const history = rows.filter((r) => !(r.kind === "change" && r.version === null));
    this.filter ??= pending.length ? "pending" : "history";

    // The header: the three lists, a version recorded now, and what is done less often.
    const actions = pageHead(root, "history", t("Versions"));
    segmented(
      actions,
      t("Which list"),
      [
        { value: "pending", text: t("To decide {count}", { count: pending.length }) },
        { value: "stale", text: t("Outdated {count}", { count: stale.length }) },
        { value: "history", text: t("History {count}", { count: o.versions }) },
      ],
      this.filter,
      (v) => {
        this.filter = v;
        void this.refresh();
      },
    );
    const record = actions.createEl("button", { text: t("Record a version now") });
    record.onclick = async () => {
      const r = await this.run(() => this.link.call<any>("manuscript.record", { projectId }));
      if (!r) return;
      if (r.adopted) new Notice(t("Your writing is recorded as a version"));
      else if (r.held.length) new Notice(t("A change made during a job is held; decide below"));
      else new Notice(t("Nothing has changed since the last version"));
    };
    const more = actions.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("More") } });
    setIcon(more, "more-horizontal");
    more.onclick = (ev) => {
      const menu = new Menu();
      // An imported LaTeX manuscript can be converted to Markdown chapters, once, after its report says every chapter comes back as it was.
      if (o.format === "latex") menu.addItem((i) => i.setTitle(t("Convert to Markdown…")).setIcon("file-code").onClick(() => new ConversionModal(this.app, this.link, projectId, () => void this.refresh()).open()));
      menu.addItem((i) =>
        i
          .setTitle(t("Take in a draft…"))
          .setIcon("file-input")
          .onClick(async () => {
            const d = await this.run(() => this.link.call<any>("drafts.import", { projectId }));
            if (d) new Notice(d.change ? t("Taken in: {name}. It is shaped as a change and can be proposed.", { name: d.name }) : t("Taken in: {name}. It is beside the records; the manuscript is not changed.", { name: d.name }));
            await this.refresh();
          }),
      );
      menu.showAtMouseEvent(ev);
    };

    const body = root.createDiv({ cls: "scholay-page-body scholay-versions" });
    // What waits for the person at the gate comes first, whichever list is shown.
    for (const h of o.held) {
      const row = body.createDiv({ cls: "scholay-held" });
      row.createDiv({
        cls: "scholay-warning",
        text: h.protected ? t("A protected file was changed outside Scholay: {path}", { path: h.path }) : t("Changed outside Scholay while a job ran: {path}", { path: h.path }),
      });
      const bar = row.createDiv({ cls: "scholay-toolbar" });
      if (!h.protected) {
        bar.createEl("button", { text: t("Keep as a version"), cls: "mod-cta" }).onclick = () => void this.run(() => this.link.call("gate.keep", { projectId, heldId: h.id }));
        bar.createEl("button", { text: t("Undo") }).onclick = () => void this.run(() => this.link.call("gate.undo", { projectId, heldId: h.id }));
      } else bar.createEl("button", { text: t("Accept the change") }).onclick = () => void this.run(() => this.link.call("gate.keep", { projectId, heldId: h.id }));
    }
    if (o.job) body.createDiv({ cls: "scholay-task", text: t("A job is running in this project") });

    if (this.filter === "pending") {
      if (!pending.length) body.createDiv({ cls: "scholay-empty", text: t("No proposal waits for a decision.") });
      for (const r of pending) this.renderProposal(body, r, projectId);
      if (stale.length) this.staleNote(body, stale.length);
    } else if (this.filter === "stale") {
      this.renderStale(body, stale, projectId);
    } else {
      this.renderHistory(body, history, projectId, new Set(o.chapters.map((c) => c.path)));
      void this.renderDrafts(body, projectId, current);
    }
    body.scrollTop = scroll;
  }

  private staleNote(body: HTMLElement, count: number) {
    const note = body.createDiv({ cls: "scholay-notice" });
    setIcon(note.createSpan(), "info");
    note.createSpan({ text: tc(count, "{count} more proposal can no longer be applied as it stands and is not counted here.", "{count} more proposals can no longer be applied as they stand and are not counted here.") });
    const see = note.createEl("a", { text: t("See them"), href: "#" });
    see.onclick = (ev) => {
      ev.preventDefault();
      this.filter = "stale";
      void this.refresh();
    };
  }

  /** A proposal that can still be applied: closed, its title and who made it; open, its edits as an inline difference, to accept or decline. */
  private renderProposal(body: HTMLElement, r: Row, projectId: string) {
    const open = this.opened.has(r.id);
    const card = body.createDiv({ cls: "scholay-proposal" + (open ? " is-open" : "") });
    const head = card.createDiv({ cls: "scholay-proposal-head is-clickable" });
    setIcon(head.createSpan({ cls: "scholay-proposal-icon" }), "git-pull-request");
    head.createSpan({ cls: "scholay-proposal-title", text: r.change?.title || r.change?.reason || t("Open proposal") });
    head.createSpan({ cls: "scholay-meta", text: [r.change?.source === "ai" ? t("the assistant") : t("by hand"), when(r.at), (r.change?.paths ?? []).map((p) => p.split("/").pop()).join(", ")].filter(Boolean).join(" · ") });
    setIcon(head.createSpan({ cls: "scholay-proposal-chevron" }), open ? "chevron-down" : "chevron-right");
    head.onclick = () => {
      if (open) this.opened.delete(r.id);
      else this.opened.set(r.id, null);
      void this.refresh();
    };
    if (!open || !r.changeId) return;
    const detail = card.createDiv({ cls: "scholay-proposal-body" });
    // The assistant's change set of a turn: reviewed by file and by hunk.
    if (r.change?.turn) {
      void renderChangeReview(detail.createDiv({ cls: "scholay-chat-card" }), {
        link: this.link,
        projectId,
        changeId: r.changeId,
        openFile: (rel) => {
          const file = this.app.vault.getAbstractFileByPath(vaultPathOf(rel));
          if (file instanceof TFile) void this.app.workspace.getLeaf("tab").openFile(file, { active: true });
        },
        onChange: () => void this.refresh(),
      });
      return;
    }
    if (r.change?.reason && r.change.reason !== r.change.title) detail.createDiv({ cls: "scholay-meta", text: r.change.reason });
    const edits = detail.createDiv({ cls: "scholay-proposal-edits", text: t("Working…") });
    let loading = this.opened.get(r.id);
    if (!loading) {
      loading = this.link.call<any>("manuscript.proposal", { projectId, changeId: r.changeId });
      this.opened.set(r.id, loading);
    }
    void loading
      .then((c) => {
        edits.empty();
        for (const e of c.edits ?? []) {
          edits.createDiv({ cls: "scholay-proposal-path", text: e.path });
          const line = edits.createDiv({ cls: "scholay-diff-inline" });
          for (const part of inlineDiff(e.create ? "" : e.before, e.after)) line.createSpan({ cls: `is-${part.kind}`, text: part.text });
        }
      })
      .catch((e) => edits.setText(tError(e)));
    const bar = detail.createDiv({ cls: "scholay-toolbar" });
    bar.createEl("button", { text: t("Accept and record as a version"), cls: "mod-cta" }).onclick = () => void this.run(() => this.link.call("manuscript.accept", { projectId, changeId: r.changeId }));
    bar.createEl("button", { text: t("Decline") }).onclick = () => void this.run(() => this.link.call("manuscript.discard", { projectId, changeId: r.changeId }));
  }

  /** Proposals that can no longer be applied as they stand: why, and the way to decline them, one by one or all. */
  private renderStale(body: HTMLElement, stale: Row[], projectId: string) {
    if (!stale.length) {
      body.createDiv({ cls: "scholay-empty", text: t("No proposal is outdated.") });
      return;
    }
    const note = body.createDiv({ cls: "scholay-notice" });
    setIcon(note.createSpan(), "info");
    note.createSpan({ text: t("These were made against a text that has changed since, or against a file that is protected now. They cannot be applied as they stand and are not counted as waiting. Declining one removes it.") });
    for (const r of stale) {
      const row = body.createDiv({ cls: "scholay-row" });
      const main = row.createDiv({ cls: "scholay-row-body" });
      main.createDiv({ cls: "scholay-title", text: r.change?.title || r.change?.reason || t("Open proposal") });
      main.createDiv({ cls: "scholay-meta", text: [when(r.at), (r.change?.paths ?? []).join(", ")].filter(Boolean).join(" · ") });
      main.createDiv({ cls: "scholay-meta", text: t(r.stale ?? "") });
      const bar = row.createDiv({ cls: "scholay-toolbar" });
      bar.createEl("button", { text: t("Decline") }).onclick = () => void this.run(() => this.link.call("manuscript.discard", { projectId, changeId: r.changeId }));
    }
  }

  private async renderDrafts(body: HTMLElement, projectId: string, current: () => boolean) {
    const drafts = await this.link.call<any[]>("drafts.list", { projectId }).catch(() => []);
    if (!current() || !drafts.length) return;
    const d = body.createEl("details");
    d.createEl("summary", { cls: "scholay-section-head", text: t("Drafts taken in ({count})", { count: drafts.length }) });
    for (const x of drafts.slice(0, 50)) {
      const row = d.createDiv({ cls: "scholay-row" });
      const main = row.createDiv({ cls: "scholay-row-body is-clickable" });
      main.createDiv({ cls: "scholay-title", text: x.name });
      main.createDiv({ cls: "scholay-meta", text: [when(x.importedAt), tc(x.bytes, "{count} byte", "{count} bytes"), x.change ? t("shaped as a change") : ""].filter(Boolean).join(" · ") });
      main.onclick = () => new DraftModal(this.app, this.link, projectId, x.id, x.name).open();
    }
  }

  /** The history as a timeline: a head for each day, a mark for each version on one line down the side. */
  private renderHistory(body: HTMLElement, rows: Row[], projectId: string, chapters: Set<string>) {
    const list = body.createDiv({ cls: "scholay-timeline" });
    let heading = "";
    rows.forEach((r, i) => {
      const d = day(r.at);
      if (d !== heading) list.createDiv({ cls: "scholay-timeline-day", text: (heading = d) });
      // A change made outside is found when the text is next read, so it is placed after the version before it.
      const before = rows.slice(i + 1).find((x) => x.version !== null)?.version ?? null;
      this.renderRow(list, r, projectId, before, chapters);
    });
  }

  private renderRow(root: HTMLElement, r: Row, projectId: string, before: number | null, chapters: Set<string>) {
    const row = root.createDiv({ cls: `scholay-version-row is-${r.kind}${r.current ? " is-current" : ""}` });
    row.createDiv({ cls: "scholay-version-mark" });
    const body = row.createDiv({ cls: "scholay-version-body" });
    const head = body.createDiv({ cls: "scholay-version-head" });
    const paths = r.change?.paths ?? r.paths ?? [];
    if (r.kind === "start") head.createSpan({ cls: "scholay-version-title", text: t("v0 · the starting text") });
    else if (r.kind === "outside") {
      head.createSpan({ cls: "scholay-version-title", text: t("Edited outside Scholay") });
      if (paths.length) head.createSpan({ cls: "scholay-version-files", text: fileNames(paths), attr: { title: paths.join("\n") } });
    } else {
      head.createSpan({ cls: "scholay-version-number", text: `v${r.version}` });
      // A change without a title is known by the files it changed.
      if (r.change?.title) head.createSpan({ cls: "scholay-version-title", text: r.change.title });
      else if (paths.length) head.createSpan({ cls: "scholay-version-files", text: fileNames(paths), attr: { title: paths.join("\n") } });
    }
    if (r.current) head.createSpan({ cls: "scholay-version-now", text: t("the text now") });
    const meta = [r.kind === "outside" && before !== null ? t("noticed after v{version}", { version: before }) : time(r.at)];
    // A file changed outside that is no chapter (the project's AGENTS.md, a note) leaves the text as it was: say so.
    if (r.kind === "outside" && paths.length && !paths.some((p) => chapters.has(p))) {
      meta.push(t("no chapter changed"));
      row.addClass("is-no-chapter");
    }
    if (r.change?.acceptedVia === "hand") meta.push(r.change.duringJob ? t("changed during a job, kept") : t("written by hand"));
    else if (r.change?.acceptedVia === "assistant") meta.push(t("by the assistant"));
    if (r.change?.amendedVia === "app") meta.push(t("edited before it was accepted"));
    body.createDiv({ cls: "scholay-meta", text: meta.filter(Boolean).join(" · "), attr: { title: when(r.at) } });
    if (r.change?.reason && r.change.reason !== "Written by hand" && r.change.reason !== r.change.title) {
      // A long reason shows its first lines; a click shows the rest.
      const reason = body.createDiv({ cls: "scholay-version-reason", text: r.change.reason });
      reason.onclick = () => reason.toggleClass("is-open", !reason.hasClass("is-open"));
    }
    if (r.change?.error) body.createDiv({ cls: "scholay-warning", text: t(r.change.error) });
    if (paths.length && r.kind !== "outside") {
      const view = row.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("Read this version") } });
      setIcon(view, "eye");
      view.onclick = () => new VersionModal(this.app, this.link, projectId, r, paths).open();
    }
  }
}

class VersionModal extends Modal {
  constructor(
    app: App,
    private readonly link: EngineLink,
    private readonly projectId: string,
    private readonly row: Row,
    private readonly paths: string[],
  ) {
    super(app);
  }
  override async onOpen() {
    this.modalEl.addClass("scholay-wide-modal");
    this.setTitle(this.row.version === null ? t("Open proposal") : this.row.kind === "start" ? t("v0 · the starting text") : `v${this.row.version}`);
    for (const p of this.paths) {
      this.contentEl.createDiv({ cls: "scholay-section-head", text: p });
      try {
        const v = await this.link.call<any>("manuscript.versionText", { projectId: this.projectId, rowId: this.row.id, path: p });
        if (v.text === null) this.contentEl.createDiv({ cls: "scholay-warning", text: t("The text of this moment was not kept") });
        else this.contentEl.createEl("pre", { cls: "scholay-version-text", text: v.text });
      } catch (e) {
        this.contentEl.createDiv({ cls: "scholay-error", text: tError(e) });
      }
    }
  }
  override onClose() {
    this.contentEl.empty();
  }
}

/** The report of a conversion to Markdown, chapter by chapter, and the step itself once every chapter comes back as it was. */
class ConversionModal extends Modal {
  constructor(
    app: App,
    private readonly link: EngineLink,
    private readonly projectId: string,
    private readonly done: () => void,
  ) {
    super(app);
  }
  override async onOpen() {
    this.modalEl.addClass("scholay-wide-modal");
    this.titleEl.setText(t("Convert to Markdown"));
    const el = this.contentEl;
    el.createDiv({ cls: "scholay-meta", text: t("Each chapter is converted, written back as LaTeX and compared with the chapter it came from. Nothing is written until you convert.") });
    const status = el.createDiv({ cls: "scholay-meta", text: t("Working…") });
    let report: any;
    try {
      report = await this.link.call<any>("manuscript.conversion", { projectId: this.projectId });
    } catch (e) {
      status.setText(tError(e));
      return;
    }
    status.setText(
      report.same
        ? t("Every chapter comes back as the LaTeX it was. The LaTeX it is typeset in stays as it is; builds write the Markdown back as it.")
        : t("Some chapters would not come back as they are. The manuscript is not converted while that is so."),
    );
    el.createDiv({
      cls: report.citations.same ? "scholay-meta" : "scholay-meta scholay-warning",
      text: report.citations.same
        ? tc(report.citations.works, "{count} work is cited or listed, as often as now.", "{count} works are cited or listed, each as often as now.")
        : t("These works would not be cited as they are now: {keys}", { keys: report.citations.differing.map((d: any) => `${d.key} (${d.before ?? "–"} → ${d.after ?? "–"})`).join(", ") }),
    });
    for (const c of report.chapters) {
      const row = el.createDiv({ cls: "scholay-comment" });
      row.createDiv({ cls: "scholay-title", text: `${c.latex} → ${c.markdown}` });
      row.createDiv({
        cls: c.differences.length ? "scholay-meta scholay-warning" : "scholay-meta",
        text: [
          tc(c.paragraphs, "{count} paragraph", "{count} paragraphs"),
          tc(c.headings, "{count} heading", "{count} headings"),
          tc(c.citations, "{count} citation", "{count} citations"),
          tc(c.rawBlocks, "{count} block stays LaTeX", "{count} blocks stay LaTeX"),
          c.differences.length ? tc(c.differences.length, "{count} paragraph does not come back the same", "{count} paragraphs do not come back the same") : t("comes back the same"),
        ].join(" · "),
      });
      for (const d of c.differences.slice(0, 3)) {
        const diff = row.createDiv({ cls: "scholay-diff" });
        diff.createDiv({ cls: "is-before", text: (d.original ?? "").slice(0, 400) });
        diff.createDiv({ cls: "is-after", text: (d.generated ?? "").slice(0, 400) });
      }
    }
    if (report.openProposals) el.createDiv({ cls: "scholay-warning", text: tc(report.openProposals, "{count} open proposal edits the LaTeX chapters and cannot be applied afterwards.", "{count} open proposals edit the LaTeX chapters and cannot be applied afterwards.") });
    const bar = el.createDiv({ cls: "scholay-toolbar" });
    const go = bar.createEl("button", { text: t("Convert"), cls: "mod-cta" });
    go.disabled = !report.same || !report.citations.same;
    go.onclick = async () => {
      go.disabled = true;
      try {
        await this.link.call("manuscript.convert", { projectId: this.projectId });
        new Notice(t("Converted. The chapters are Markdown now, in one recorded version."));
        this.done();
        this.close();
      } catch (e) {
        new Notice(tError(e), 8000);
        go.disabled = false;
      }
    };
  }
  override onClose() {
    this.contentEl.empty();
  }
}

/** A draft taken in from elsewhere, to read. */
class DraftModal extends Modal {
  constructor(
    app: App,
    private readonly link: EngineLink,
    private readonly projectId: string,
    private readonly id: string,
    private readonly name: string,
  ) {
    super(app);
  }
  override async onOpen() {
    this.modalEl.addClass("scholay-wide-modal");
    this.titleEl.setText(this.name);
    try {
      const d = await this.link.call<any>("drafts.read", { projectId: this.projectId, id: this.id, lines: 2000 });
      this.contentEl.createDiv({ cls: "scholay-meta", text: t("A draft is material to work from. The manuscript changes only by your writing or by a proposal.") });
      this.contentEl.createEl("pre", { cls: "scholay-version-text", text: d.text });
    } catch (e) {
      this.contentEl.createEl("p", { cls: "scholay-error", text: tError(e) });
    }
  }
  override onClose() {
    this.contentEl.empty();
  }
}
