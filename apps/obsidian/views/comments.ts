import { ItemView, Notice, setIcon, type WorkspaceLeaf } from "obsidian";
import type { EngineLink } from "../engine-link.ts";
import { askText } from "../host.ts";
import { t, tc, tError } from "../i18n.ts";
import { vaultPathOf } from "../current-project.ts";
import { pageHead } from "./page-head.ts";

export const COMMENTS_VIEW = "scholay-comments";

type Comment = {
  id: string;
  author: "writer" | "supervisor" | "reviewer" | "assistant";
  round?: string;
  text: string;
  target?: { anchorId?: string; path?: string; location?: string };
  disposition?: { status: string; note?: string; changeId?: string };
  createdAt: number;
};

const authorLabel = (a: string) => (a === "writer" ? t("You") : a === "supervisor" ? t("Supervisor") : a === "reviewer" ? t("Reviewer") : t("Assistant"));
/** What was done about a comment is said in the record's own words; a comment without any is still to be dealt with. */
const none = "\u0000none";
const statusOf = (c: Comment) => c.disposition?.status.trim() || none;

/**
 * Comments (design, 2): remarks on a place in the text or on an object, by the
 * writer, a supervisor, a reviewer or the assistant, with their review round
 * and what was done about each.
 */
export class CommentsView extends ItemView {
  private off: (() => void) | null = null;
  private round = "";
  private status = "";

  constructor(
    leaf: WorkspaceLeaf,
    private readonly link: EngineLink,
    private readonly project: () => Promise<string | null>,
  ) {
    super(leaf);
  }
  getViewType() {
    return COMMENTS_VIEW;
  }
  getDisplayText() {
    return t("Comments");
  }
  override getIcon() {
    return "message-square-text";
  }
  override async onOpen() {
    this.contentEl.addClasses(["scholay-page", "scholay-comments"]);
    this.off = this.link.onEvent((e) => {
      if (e?.type === "project/changed" && e.what === "comments") void this.refresh();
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
    const message = (cls: string, text: string) => {
      root.empty();
      pageHead(root, "message-square-text", t("Comments"));
      root.createDiv({ cls: "scholay-page-body" }).createEl("p", { cls, text });
    };
    const projectId = await this.project();
    if (!projectId) return message("scholay-empty", t("No project is open. Choose one under Projects, on the left."));
    let all: Comment[];
    try {
      all = await this.link.call<Comment[]>("comments.list", { projectId });
    } catch (e) {
      return message("scholay-error", tError(e));
    }
    const scroll = root.querySelector(".scholay-page-body")?.scrollTop ?? 0;
    root.empty();
    const head = pageHead(root, "message-square-text", t("Comments"));
    const add = head.createEl("button", { text: t("Add a comment…") });
    add.onclick = async () => {
      const text = await askText(this.app, t("Add a comment"), t("Your remark"));
      if (text) await this.run(() => this.link.call("comments.add", { projectId, text, ...(this.round ? { round: this.round } : {}) })).then(() => this.refresh());
    };
    const body = root.createDiv({ cls: "scholay-page-body scholay-comments-body" });

    // The filters, and the counts they give.
    const rounds = [...new Set(all.map((c) => c.round ?? ""))].filter(Boolean).sort();
    const bar = body.createDiv({ cls: "scholay-comments-filter" });
    const roundSel = bar.createEl("select", { cls: "dropdown", attr: { "aria-label": t("Review round") } });
    roundSel.createEl("option", { value: "", text: t("Every round") });
    for (const r of rounds) roundSel.createEl("option", { value: r, text: r });
    roundSel.value = this.round;
    roundSel.onchange = () => {
      this.round = roundSel.value;
      void this.refresh();
    };
    const inRound = all.filter((c) => !this.round || c.round === this.round);
    const counts = new Map<string, number>();
    for (const c of inRound) counts.set(statusOf(c), (counts.get(statusOf(c)) ?? 0) + 1);
    // Statuses that recur are offered by name; the ones written once are gathered.
    const named = [...counts.entries()].filter(([k, n]) => k !== none && n > 1).sort((a, b) => b[1] - a[1]);
    const once = [...counts.entries()].filter(([k, n]) => k !== none && n === 1).length;
    const statusSel = bar.createEl("select", { cls: "dropdown", attr: { "aria-label": t("What was done") } });
    statusSel.createEl("option", { value: "", text: t("Every status") });
    if (counts.has(none)) statusSel.createEl("option", { value: none, text: t("Nothing recorded yet ({count})", { count: counts.get(none)! }) });
    for (const [k, n] of named) statusSel.createEl("option", { value: k, text: `${k} (${n})` });
    if (once) statusSel.createEl("option", { value: "\u0000once", text: t("Other statuses ({count})", { count: once }) });
    statusSel.value = this.status;
    if (statusSel.value !== this.status) this.status = statusSel.value = "";
    statusSel.onchange = () => {
      this.status = statusSel.value;
      void this.refresh();
    };
    const shown = inRound.filter((c) => (!this.status ? true : this.status === "\u0000once" ? statusOf(c) !== none && counts.get(statusOf(c)) === 1 : statusOf(c) === this.status));
    const tally = bar.createDiv({ cls: "scholay-counts" });
    tally.createSpan({ text: tc(inRound.length, "{count} comment", "{count} comments") });
    // The comments still waiting for a record are one click away.
    const open = counts.get(none) ?? 0;
    const waiting = tally.createEl(open && this.status !== none ? "a" : "span", { cls: open ? "scholay-comments-waiting" : "", text: t("{count} with nothing recorded yet", { count: open }), attr: open && this.status !== none ? { href: "#" } : {} });
    if (waiting.tagName === "A")
      waiting.onclick = (ev) => {
        ev.preventDefault();
        this.status = none;
        void this.refresh();
      };
    if (shown.length !== inRound.length) tally.createSpan({ text: tc(shown.length, "{count} shown", "{count} shown") });

    // One card a comment: who wrote it and in which round, where it is, what it says, and what was done about it.
    const list = body.createDiv({ cls: "scholay-comment-cards" });
    for (const c of shown.slice(0, 300)) {
      const card = list.createDiv({ cls: `scholay-comment-card${c.disposition ? " is-recorded" : ""}` });
      const top = card.createDiv({ cls: "scholay-comment-card-head" });
      top.createSpan({ cls: `scholay-comment-author is-${c.author}`, text: authorLabel(c.author) });
      if (c.round) top.createSpan({ cls: "scholay-comment-round", text: c.round });
      const where = c.target?.location ?? c.target?.path ?? "";
      if (where) {
        const place = top.createSpan({ cls: "scholay-comment-place", text: where, attr: { title: where } });
        if (c.target?.path) {
          place.addClass("is-clickable");
          place.setAttrs({ role: "link", tabindex: "0", "aria-label": t("Open the place") });
          const go = () => void this.app.workspace.openLinkText(vaultPathOf(c.target!.path!), "", false);
          place.onclick = go;
          place.onkeydown = (ev) => ev.key === "Enter" && go();
        }
      } else top.createDiv({ cls: "scholay-spacer" });
      top.createSpan({ cls: "scholay-meta", text: new Date(c.createdAt).toLocaleDateString() });
      card.createDiv({ cls: "scholay-comment-text", text: c.text });
      const record = async () => {
        const status = await askText(this.app, t("What was done about it?"), c.disposition?.status ?? t("In your own words"));
        if (status) await this.run(() => this.link.call("comments.dispose", { projectId, id: c.id, status })).then(() => this.refresh());
      };
      if (c.disposition) {
        const done = card.createDiv({ cls: "scholay-comment-done" });
        const words = done.createDiv({ cls: "scholay-comment-done-text" });
        words.createSpan({ cls: "scholay-comment-done-status", text: c.disposition.status });
        if (c.disposition.note) words.createSpan({ text: c.disposition.note });
        const edit = done.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("Change what was done…") } });
        setIcon(edit, "pencil");
        edit.onclick = record;
      } else {
        const done = card.createDiv({ cls: "scholay-comment-done is-empty" });
        const btn = done.createEl("button", { text: t("Record what was done…") });
        btn.onclick = record;
      }
    }
    if (shown.length > 300) body.createDiv({ cls: "scholay-meta", text: t("Showing the first 300 of {count}", { count: shown.length }) });
    if (!shown.length) body.createEl("p", { cls: "scholay-empty", text: t("No comment here.") });
    body.scrollTop = scroll;
  }
}
