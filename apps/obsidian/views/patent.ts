/**
 * A patent application's checks and its amendments since filing (R13), each
 * a list the person reads and clicks through to the part. The plugin holds no
 * rule: the engine's `patent.check` and `patent.amendments` say what is wrong
 * and what changed.
 */
import { Modal, Notice, type App } from "obsidian";
import type { EngineLink } from "../engine-link.ts";
import { t, tError } from "../i18n.ts";
import { partRoleNames } from "../../../packages/core/genres.ts";

type Values = Record<string, string | number>;
type Problem = { check: "claims" | "numerals" | "form"; part: string; line: number; message: string; values?: Values };
type Check = { kind: string; claims: { n: number }[]; independent: number[]; numerals: { ref: string; name: string; uses: number; figures: string[] }[]; views: { name: string; file: string }[]; problems: Problem[] };
type Amendments = {
  delivery: { title: string; createdAt: number };
  parts: { path: string; role: string; status: string; added: { line: number; text: string }[]; removed: string[] }[];
  views: { index: number; name: string; status: string; filedName?: string }[];
  flags: { path: string; line: number; message: string; values?: Values; certain: boolean }[];
  changed: boolean;
};

const checkNames: Record<Problem["check"], string> = { claims: /*i18n*/ "Claims", numerals: /*i18n*/ "Reference numerals", form: /*i18n*/ "Form" };
const statusNames: Record<string, string> = {
  changed: /*i18n*/ "changed",
  added: /*i18n*/ "added",
  removed: /*i18n*/ "removed",
  replaced: /*i18n*/ "replaced",
  renamed: /*i18n*/ "renamed",
};
const roleName = (r: string) => (partRoleNames[r] ? t(partRoleNames[r]) : r);
const fileName = (p: string) => p.split("/").pop() ?? p;

/** The checks of the application's form, grouped by check; a row opens its part. */
export class PatentChecksModal extends Modal {
  constructor(
    app: App,
    private readonly link: EngineLink,
    private readonly projectId: string,
    private readonly openFile: (path: string) => Promise<void>,
  ) {
    super(app);
  }
  override async onOpen() {
    this.setTitle(t("The application's checks"));
    const el = this.contentEl;
    el.addClass("scholay-patent-modal");
    let c: Check;
    try {
      c = await this.link.call<Check>("patent.check", { projectId: this.projectId });
    } catch (e) {
      el.createDiv({ cls: "scholay-meta is-warning", text: tError(e) });
      return;
    }
    const facts =
      c.kind === "design"
        ? t("{count} views", { count: c.views.length })
        : `${t("{count} claims, {independent} independent", { count: c.claims.length, independent: c.independent.length })} · ${t("{count} reference numerals", { count: c.numerals.length })}`;
    el.createDiv({ cls: "scholay-meta", text: facts });
    el.createDiv({ cls: "scholay-meta", text: t("These are the checks of the application's form. Whether a claim is new, inventive or supported is yours to judge.") });
    if (!c.problems.length) el.createEl("p", { text: t("Nothing to look at.") });
    for (const check of ["claims", "numerals", "form"] as const) {
      const list = c.problems.filter((p) => p.check === check);
      if (!list.length) continue;
      el.createEl("h4", { text: `${t(checkNames[check])} (${list.length})` });
      const ul = el.createEl("ul", { cls: "scholay-patent-list" });
      for (const p of list) {
        const li = ul.createEl("li", { cls: "is-clickable" });
        li.createSpan({ cls: "scholay-patent-where", text: `${fileName(p.part)}:${p.line}` });
        li.createSpan({ text: t(p.message, p.values) });
        li.onclick = () => void this.openFile(p.part).then(() => this.close());
      }
    }
    if (c.numerals.length) {
      el.createEl("h4", { text: t("Reference numerals") });
      const table = el.createEl("table", { cls: "scholay-patent-table" });
      for (const n of c.numerals) {
        const tr = table.createEl("tr");
        tr.createEl("td", { text: n.ref });
        tr.createEl("td", { text: n.name });
        tr.createEl("td", { text: n.figures.join(", ") || "–", cls: n.figures.length ? "" : "is-warning" });
      }
    }
  }
  override onClose() {
    this.contentEl.empty();
  }
}

/** What changed since the filed delivery, and what needs the person's judgement. */
export class AmendmentsModal extends Modal {
  constructor(
    app: App,
    private readonly link: EngineLink,
    private readonly projectId: string,
    private readonly openFile: (path: string) => Promise<void>,
  ) {
    super(app);
  }
  override async onOpen() {
    this.setTitle(t("Since filing"));
    const el = this.contentEl;
    el.addClass("scholay-patent-modal");
    let a: Amendments;
    try {
      a = await this.link.call<Amendments>("patent.amendments", { projectId: this.projectId });
    } catch (e) {
      el.createDiv({ cls: "scholay-meta is-warning", text: tError(e) });
      return;
    }
    el.createDiv({ cls: "scholay-meta", text: t("Compared with {title}, delivered {date}.", { title: a.delivery.title, date: new Date(a.delivery.createdAt).toLocaleDateString() }) });
    el.createDiv({ cls: "scholay-meta", text: t("An amendment may not go beyond what was filed. What is certainly beyond it is marked in red; the rest is for you to judge.") });
    if (!a.changed) {
      el.createEl("p", { text: t("Nothing has changed since filing.") });
      return;
    }
    const ul = el.createEl("ul", { cls: "scholay-patent-list" });
    for (const v of a.views.filter((x) => x.status !== "same")) {
      const li = ul.createEl("li");
      li.createSpan({ cls: "scholay-patent-where", text: t("View {index}", { index: v.index }) });
      li.createSpan({ text: `${v.name}${v.filedName ? ` (${v.filedName})` : ""}: ${t(statusNames[v.status] ?? v.status)}` });
    }
    for (const p of a.parts.filter((x) => x.status !== "same")) {
      const li = ul.createEl("li", { cls: "is-clickable" });
      li.createSpan({ cls: "scholay-patent-where", text: roleName(p.role) });
      li.createSpan({ text: `${fileName(p.path)}: ${t(statusNames[p.status] ?? p.status)}${p.added.length || p.removed.length ? ` (+${p.added.length} −${p.removed.length})` : ""}` });
      li.onclick = () => void this.openFile(p.path).then(() => this.close());
    }
    if (a.flags.length) {
      el.createEl("h4", { text: t("For your judgement") });
      const fl = el.createEl("ul", { cls: "scholay-patent-list" });
      for (const f of a.flags) {
        const li = fl.createEl("li", { cls: "is-clickable" + (f.certain ? " is-warning" : "") });
        li.createSpan({ cls: "scholay-patent-where", text: `${fileName(f.path)}:${f.line}` });
        li.createSpan({ text: t(f.message, f.values) });
        li.onclick = () => void this.openFile(f.path).then(() => this.close(), (e) => new Notice(tError(e)));
      }
    }
  }
  override onClose() {
    this.contentEl.empty();
  }
}
