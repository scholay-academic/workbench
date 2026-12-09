import { FuzzySuggestModal, ItemView, Notice, setIcon, type App, type TFile, type WorkspaceLeaf } from "obsidian";
import type { EngineLink } from "../engine-link.ts";
import { askText } from "../host.ts";
import { locale, t, tc, tError } from "../i18n.ts";
import { pageHead } from "./page-head.ts";
import { formatIcon } from "./projects.ts";
import { projectPathOf } from "../current-project.ts";
import { DeliveryModal, renderDeliveries, type Deliverable } from "./progress.ts";
import { checksState, renderChecks } from "./output-checks.ts";

export const OUTPUT_VIEW = "scholay-output";

type Step = { name: string; status: string; detail?: string };
type Check = { id: string; format?: string; ok: boolean; detail: string };
type Build = {
  id: string;
  createdAt: number;
  endedAt?: number;
  status: string;
  formats: string[];
  inputs: Record<string, string>;
  steps: Step[];
  outputs: { path: string; size: number; format?: string }[];
  outputRoot?: string;
  error?: string;
  template?: string;
  templateVersion?: string;
  review?: { structural?: { at: number; ok: boolean; checks: Check[] }; layout: Record<string, { at: number; note: string }> };
  manualReview?: string;
  release?: string;
  purpose?: string;
  purposeName?: string;
  delivery?: string;
  cleared?: number;
};
type Latest = { buildId: string; status: string; at: number; cleared: boolean; olderThanText: boolean; rebuild: "can" | "text-only"; delivery?: string };
type Purpose = { id: string; name: string; manuscript?: string; parts?: string[]; formats: string[]; template?: string; latest: Latest | null };

const formatLabel = (f: string) => (f === "pdf" ? "PDF" : f === "word" ? "Word" : f === "html" ? "HTML" : f === "ppt" ? t("Slides") : f === "filing" ? "ZIP" : f);
const when = (at: number) => (at ? new Date(at).toLocaleString() : "");
/** How long a build took, in the interface's language: "1 min, 3 sec", "1分钟3秒". */
const duration = (ms: number) => {
  const total = Math.max(1, Math.round(ms / 1000));
  const parts = total >= 3600 ? { hours: Math.floor(total / 3600), minutes: Math.floor((total % 3600) / 60) } : total >= 60 ? { minutes: Math.floor(total / 60), seconds: total % 60 } : { seconds: total };
  const DurationFormat = (Intl as any).DurationFormat;
  if (DurationFormat) return new DurationFormat(locale(), { style: "short" }).format(parts) as string;
  return Object.entries(parts).map(([unit, n]) => `${n}${unit[0]}`).join(" ");
};
const size = (n: number) => (n > 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const statusLabel = (s: string, delivered = false) =>
  delivered
    ? t("Delivered")
    : s === "running"
    ? t("Building…")
    : s === "candidate"
      ? t("Candidate")
      : s === "sealed"
        ? t("Sealed release")
        : s === "failed"
          ? t("Failed")
          : s === "cancelled"
            ? t("Stopped")
            : t("Interrupted");
/** The engine's names for a build's steps, as the page shows them; a format's own name (PDF, Word, HTML) stays as it is. */
const stepNames: Record<string, string> = {
  "Input preflight": /*i18n*/ "Inputs fixed",
  "Citation check": /*i18n*/ "Citations",
  "Patent check": /*i18n*/ "Checks of the form",
  "Format check": /*i18n*/ "Checks",
  "Manual check": /*i18n*/ "Your review",
  Slides: /*i18n*/ "Slides",
  "Filing package": /*i18n*/ "Filing package",
};
const stepLabel = (name: string) => (stepNames[name] ? t(stepNames[name]) : name);
/** An analysis run's status: the engine's word as a label (an earlier app's run may still say "candidate"). */
const runLabel = (s?: string) => (s === "completed" ? t("Finished") : s === "failed" ? t("Failed") : s === "timed-out" ? t("Stopped") : s === "candidate" ? t("Candidate") : (s ?? ""));
/** A status as a small coloured label. */
const statusChip = (parent: HTMLElement, tone: string, text: string, title?: string) => parent.createSpan({ cls: `scholay-status is-${tone}`, text, attr: title ? { title } : {} });

/**
 * Output (plan, 2.5; writing model, 5 and 6): make each purpose from fixed
 * inputs, see what was built and checked, record your own review of each
 * format's layout, and deliver. The three records are shown apart: a build
 * that passed its checks has not been looked at by anyone until a person says
 * so here. Only the latest build of a purpose keeps its files.
 */
export class OutputView extends ItemView {
  private off: (() => void) | null = null;
  private timer: number | null = null;
  private all = false;
  /** Counts refreshes: one overtaken by a later one draws nothing, so the page is never drawn twice or from older data. */
  private turn = 0;
  /** The independent checks' choices and last result, kept across redraws, for one project. */
  private checks = { projectId: "", state: checksState() };

  constructor(
    leaf: WorkspaceLeaf,
    private readonly link: EngineLink,
    private readonly project: () => Promise<string | null>,
    private readonly openTemplate: () => void = () => {},
  ) {
    super(leaf);
  }
  getViewType() {
    return OUTPUT_VIEW;
  }
  getDisplayText() {
    return t("Output");
  }
  override getIcon() {
    return "package-check";
  }

  override async onOpen() {
    this.contentEl.addClasses(["scholay-page", "scholay-output"]);
    this.off = this.link.onEvent((e) => {
      if (e?.type === "outputs/changed" || (e?.type === "project/changed" && e.what !== "comments")) this.schedule();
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
      new Notice(tError(e), 8000);
      return undefined;
    }
  }

  async refresh() {
    const turn = ++this.turn;
    const root = this.contentEl;
    const message = (cls: string, text: string) => {
      root.empty();
      pageHead(root, "file-output", t("Output"));
      root.createDiv({ cls: "scholay-page-body" }).createEl("p", { cls, text });
    };
    const projectId = await this.project();
    if (turn !== this.turn) return;
    if (!projectId) return message("scholay-empty", t("No project is open. Choose one under Projects, on the left."));
    let data: { builds: Build[]; running: string | null }, tools: Record<string, string | null>, purposes: { purposes: Purpose[]; source: string };
    try {
      [data, tools, purposes] = await Promise.all([
        this.link.call<{ builds: Build[]; running: string | null }>("outputs.builds", { projectId }),
        this.link.call<Record<string, string | null>>("outputs.tools", {}),
        this.link.call<{ purposes: Purpose[]; source: string }>("purposes.list", { projectId }),
      ]);
    } catch (e) {
      if (turn === this.turn) message("scholay-error", tError(e));
      return;
    }
    if (turn !== this.turn) return;
    const scroll = root.querySelector(".scholay-page-body")?.scrollTop ?? 0;
    root.empty();
    // The header: the template the outputs are typeset with, inspected on its own page.
    const actions = pageHead(root, "file-output", t("Output"));
    const template = actions.createEl("button", { text: t("Template inspection") });
    template.onclick = () => this.openTemplate();
    const body = root.createDiv({ cls: "scholay-page-body scholay-output-body" });

    // Purposes: one card each, named by what it is for, its file types only as marks beside it.
    body.createDiv({ cls: "scholay-section-head", text: t("Purposes") });
    const grid = body.createDiv({ cls: "scholay-purposes" });
    for (const p of purposes.purposes) this.renderPurpose(grid, p, projectId, !!data.running);
    body.createDiv({ cls: "scholay-meta scholay-note", text: purposes.source === "project" ? t("These purposes are listed in the project's purposes.yaml.") : t("These are the purposes of the project's genre; list your own in purposes.yaml.") });
    if (data.running) {
      const bar = body.createDiv({ cls: "scholay-toolbar" });
      bar.createDiv({ cls: "scholay-meta", text: t("Building…") });
      bar.createDiv({ cls: "scholay-spacer" });
      const stop = bar.createEl("button", { text: t("Stop") });
      stop.onclick = () => void this.run(() => this.link.call("outputs.stop", { projectId, buildId: data.running }));
    }
    const missing = Object.entries(tools).filter(([, v]) => !v).map(([k]) => k);
    if (missing.length) body.createDiv({ cls: "scholay-warning scholay-note", text: t("Not found on this computer: {tools}. Builds that need them will say so.", { tools: missing.join(", ") }) });
    body.createDiv({ cls: "scholay-meta scholay-note", text: t("A build reads fixed inputs, works outside the project and leaves a candidate. Nothing is handed over until you have reviewed its layout and made a delivery. Only the latest build of each purpose keeps its files.") });

    // Builds: the latest of each purpose, and one running, in full; the earlier ones as a list that opens one at a time.
    const latest = new Set(purposes.purposes.map((p) => p.latest?.buildId).filter((id): id is string => !!id));
    if (data.running) latest.add(data.running);
    const current = data.builds.filter((b) => latest.has(b.id));
    const earlier = data.builds.filter((b) => !latest.has(b.id));
    if (current.length) body.createDiv({ cls: "scholay-section-head", text: t("Builds") });
    for (const b of current) this.renderBuild(body, b, projectId, data.builds);
    if (earlier.length) {
      body.createDiv({ cls: "scholay-section-head", text: t("Earlier builds") });
      const list = body.createDiv({ cls: "scholay-build-list" });
      const shown = this.all ? earlier : earlier.slice(0, 8);
      for (const b of shown) this.renderBuild(list, b, projectId, data.builds, true);
      if (earlier.length > shown.length) {
        const more = list.createEl("button", { cls: "scholay-build-more", text: tc(earlier.length - shown.length, "Show {count} earlier build", "Show {count} earlier builds") });
        more.onclick = () => {
          this.all = true;
          void this.refresh();
        };
      }
    }
    if (!data.builds.length) body.createEl("p", { cls: "scholay-empty", text: t("Nothing has been built yet.") });
    if (this.checks.projectId !== projectId) this.checks = { projectId, state: checksState() };
    await renderChecks(body, this.link, projectId, this.checks.state, () => void this.refresh());
    if (turn !== this.turn) return;
    await renderDeliveries(this.app, this.link, body, projectId, this.deliverable(data.builds));
    await this.renderData(body, projectId);
    body.scrollTop = scroll;
  }

  /** A purpose as a card: what it is for, how its latest build stands, and "Make it". */
  private renderPurpose(grid: HTMLElement, p: Purpose, projectId: string, running: boolean) {
    const latest = p.latest;
    const card = grid.createDiv({ cls: `scholay-purpose-card${latest ? "" : " is-unbuilt"}` });
    const head = card.createDiv({ cls: "scholay-purpose-card-head" });
    setIcon(head.createSpan({ cls: "scholay-purpose-card-icon" }), formatIcon(p.formats));
    head.createSpan({ cls: "scholay-title", text: t(p.name) });
    // A mark only where it adds something: a purpose called "PDF" needs no PDF mark beside it.
    for (const f of p.formats) if (formatLabel(f) !== t(p.name)) head.createSpan({ cls: "scholay-format-mark", text: formatLabel(f) });
    const status = card.createDiv({ cls: "scholay-purpose-card-status" });
    if (latest) {
      statusChip(status, latest.delivery ? "delivered" : latest.status, statusLabel(latest.status, !!latest.delivery));
      // The time leads to the build itself, further down the page.
      const at = status.createEl("a", { cls: "scholay-meta", text: when(latest.at), href: "#" });
      at.onclick = (ev) => {
        ev.preventDefault();
        this.contentEl.querySelector(`[data-build="${latest.buildId}"]`)?.scrollIntoView({ behavior: "smooth", block: "start" });
      };
    } else status.createSpan({ cls: "scholay-meta", text: t("not built yet") });
    const meta = [latest ? (latest.rebuild === "can" ? t("can be rebuilt") : t("text only")) : "", p.manuscript ? t("from {manuscript}", { manuscript: p.manuscript }) : "", p.template ?? ""].filter(Boolean);
    if (meta.length) card.createDiv({ cls: "scholay-meta", text: meta.join(" · ") });
    if (latest?.olderThanText) card.createDiv({ cls: "scholay-warning scholay-note", text: t("Older than the text: it was built before the latest changes") });
    if (running) return;
    const foot = card.createDiv({ cls: "scholay-purpose-card-foot" });
    const build = foot.createEl("button", { text: t("Make it") });
    build.onclick = () => void this.run(() => this.link.call("outputs.build", { projectId, purpose: p.id }));
  }

  /** Datasets used for writing, and the analysis runs: what the figures and numbers of an output stand on. */
  private async renderData(root: HTMLElement, projectId: string) {
    const [datasets, runs, checks] = await Promise.all([
      this.link.call<{ versions: any[]; note: string }>("datasets.list", { projectId }).catch(() => ({ versions: [], note: "" })),
      this.link.call<any[]>("analysis.list", { projectId }).catch(() => []),
      this.link.call<any[]>("analysis.checks", { projectId }).catch(() => []),
    ]);
    // Named checks: a script the project names, run in isolation on copies of the files it reads.
    if (checks.length) {
      root.createDiv({ cls: "scholay-section-head", text: t("Checks") });
      for (const c of checks) {
        const row = root.createDiv({ cls: "scholay-row" });
        const body = row.createDiv({ cls: "scholay-row-body" });
        body.createDiv({ cls: "scholay-title", text: c.title || c.id });
        const last = c.runs[0];
        body.createDiv({
          cls: `scholay-meta${last?.status === "failed" || last?.status === "timed-out" ? " scholay-warning" : ""}`,
          text: [
            last ? `${last.status === "passed" ? t("passed") : last.status === "timed-out" ? t("stopped at the time limit") : t("failed")} · ${when(last.createdAt)}` : t("never run"),
            tc(c.inputs.length, "reads {count} file", "reads {count} files"),
            tc(c.runs.length, "{count} run", "{count} runs"),
          ].join(" · "),
        });
        body.createDiv({ cls: "scholay-path", text: c.script });
        if (last?.report) {
          const d = body.createEl("details");
          d.createEl("summary", { cls: "scholay-meta", text: t("What the last run reported") });
          d.createEl("pre", { cls: "scholay-build-log", text: last.report });
        }
        const go = row.createEl("button", { text: t("Run") });
        go.onclick = async () => {
          go.disabled = true;
          const r = await this.run(() => this.link.call<any>("analysis.check", { projectId, id: c.id }));
          if (r) new Notice(r.status === "passed" ? t("The check passed") : t("The check did not pass; see what it reported"));
          await this.refresh();
        };
      }
    }
    const head = root.createDiv({ cls: "scholay-toolbar" });
    head.createDiv({ cls: "scholay-section-head", text: t("Datasets") });
    head.createDiv({ cls: "scholay-spacer" });
    const register = head.createEl("button", { text: t("Register a CSV…") });
    register.onclick = () =>
      new CsvPicker(this.app, (file) => void this.run(() => this.link.call("datasets.register", { projectId, path: projectPathOf(file.path) ?? file.path })).then(() => this.refresh())).open();
    if (datasets.versions.length) root.createDiv({ cls: "scholay-meta scholay-note", text: t("A version is the exact bytes of a file at one moment. Using one for writing checks no value and clears no gate.") });
    for (const v of [...datasets.versions].sort((a, b) => b.registeredAt - a.registeredAt)) {
      const row = root.createDiv({ cls: "scholay-row" });
      const body = row.createDiv({ cls: "scholay-row-body" });
      body.createDiv({ cls: "scholay-title", text: v.title });
      body.createDiv({
        cls: "scholay-meta",
        text: [tc(v.rows, "{count} row", "{count} rows"), tc(v.columns.length, "{count} column", "{count} columns"), when(v.registeredAt), v.supersedes ? t("a newer version of an earlier one") : ""].filter(Boolean).join(" · "),
      });
      body.createDiv({ cls: "scholay-path", text: v.sourcePath });
      const label = row.createEl("label", { cls: "scholay-check" });
      const box = label.createEl("input", { type: "checkbox" });
      box.checked = v.selectedForWriting;
      box.onchange = () => void this.run(() => this.link.call("datasets.select", { projectId, id: v.id, selected: box.checked })).then(() => this.refresh());
      label.appendText(t("Used for writing"));
    }
    if (!datasets.versions.length) root.createDiv({ cls: "scholay-meta", text: t("No dataset is registered.") });
    if (!runs.length) return;
    root.createDiv({ cls: "scholay-section-head", text: t("Analysis runs") });
    const list = root.createDiv({ cls: "scholay-run-list" });
    for (const r of runs.slice(0, 12)) {
      const row = list.createDiv({ cls: "scholay-run-row" });
      statusChip(row, r.status ?? "", runLabel(r.status), r.status === "timed-out" ? t("stopped at the time limit") : undefined);
      const body = row.createDiv({ cls: "scholay-row-body" });
      body.createDiv({ cls: "scholay-title", text: r.title ?? r.id });
      body.createDiv({
        cls: "scholay-meta",
        text: [when(r.createdAt), tc(Object.keys(r.inputs ?? {}).length, "{count} input file", "{count} input files"), tc((r.outputs ?? []).length, "{count} output", "{count} outputs")].filter(Boolean).join(" · "),
      });
      if (r.folder) {
        const reveal = row.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("Show in the file manager") } });
        setIcon(reveal, "folder-search");
        reveal.onclick = () => void this.run(() => this.link.call("candidates.reveal", { projectId, folder: r.folder }));
      }
    }
  }

  /** Candidates that may be delivered: checks passed, every format reviewed, files kept. */
  private deliverable(builds: Build[]): Deliverable[] {
    return builds
      .filter((b) => b.status === "candidate" && b.outputRoot === "data" && !b.cleared && b.review?.structural?.ok && b.outputs.every((o) => b.review?.layout?.[o.format ?? ""]))
      .map((b) => ({ id: b.id, label: `${b.purposeName ? t(b.purposeName) : b.formats.map(formatLabel).join(", ")} · ${when(b.endedAt ?? b.createdAt)}` }));
  }

  /**
   * A build: in full as a card, or folded into one line of the earlier builds' list. The time shown is when it
   * ended, as the purpose's card and the sidebar show it, with how long it took.
   */
  private renderBuild(parent: HTMLElement, b: Build, projectId: string, all: Build[], folded = false) {
    const marks = b.formats.map(formatLabel).join(", ");
    const name = b.purposeName ? (t(b.purposeName) === marks ? marks : `${t(b.purposeName)} (${marks})`) : marks;
    const tone = b.delivery ? "delivered" : b.status;
    const meta = [
      b.endedAt ? t("took {duration}", { duration: duration(b.endedAt - b.createdAt) }) : "",
      tc(Object.keys(b.inputs).length, "{count} input file", "{count} input files"),
      b.template ?? b.templateVersion ?? "",
      b.release ?? "",
    ].filter(Boolean);
    let box: HTMLElement;
    if (folded) {
      const row = parent.createEl("details", { cls: `scholay-build-row is-${b.status}` });
      const line = row.createEl("summary");
      setIcon(line.createSpan({ cls: "scholay-build-row-chevron" }), "chevron-right");
      // A build whose files were cleared keeps its status, in grey: nothing of it is left to open.
      statusChip(line, b.cleared ? "cleared" : tone, statusLabel(b.status, !!b.delivery));
      line.createSpan({ cls: "scholay-title", text: name });
      line.createSpan({ cls: "scholay-meta", text: when(b.endedAt ?? b.createdAt) });
      box = row.createDiv({ cls: "scholay-build-detail" });
      box.createDiv({ cls: "scholay-meta", text: meta.join(" · ") });
    } else {
      box = parent.createDiv({ cls: `scholay-build is-${b.status}`, attr: { "data-build": b.id } });
      const head = box.createDiv({ cls: "scholay-build-head" });
      head.createSpan({ cls: "scholay-title", text: name });
      statusChip(head, tone, statusLabel(b.status, !!b.delivery));
      box.createDiv({ cls: "scholay-meta", text: [when(b.endedAt ?? b.createdAt), ...meta].join(" · ") });
    }

    // 1. Built: the steps.
    if (b.steps.length) {
      const steps = box.createDiv({ cls: "scholay-steps" });
      for (const s of b.steps) {
        const el = steps.createSpan({ cls: `scholay-step is-${s.status}`, attr: s.detail ? { "aria-label": t(s.detail) } : {} });
        const icon = el.createSpan({ cls: "scholay-tool-icon" });
        setIcon(icon, s.status === "passed" ? "check" : s.status === "failed" ? "x" : s.status === "running" ? "loader" : "circle");
        el.appendText(stepLabel(s.name));
      }
    }
    // A build's error and its checks' details are kept as the engine wrote them, in English; one the catalogues hold is translated.
    if (b.error) box.createEl("pre", { cls: "scholay-version-text scholay-build-error", text: t(b.error) });

    // The outputs, unless a newer build of the purpose took their place.
    if (b.cleared) box.createDiv({ cls: "scholay-meta scholay-note", text: t("Its files were cleared when a newer build of this purpose was made; its record stays.") });
    const outputs = b.cleared ? [] : b.outputs;
    if (outputs.length) {
      const files = box.createDiv({ cls: "scholay-build-files" });
      for (const o of outputs) {
        const row = files.createDiv({ cls: "scholay-output-file" });
        setIcon(row.createSpan({ cls: "scholay-output-file-icon" }), formatIcon([o.format ?? ""]));
        row.createSpan({ cls: "scholay-output-file-name", text: o.path.split("/").pop()!, attr: { title: o.path } });
        row.createSpan({ cls: "scholay-meta", text: size(o.size) });
        const open = row.createEl("button", { text: t("Open") });
        open.onclick = () => void this.run(() => this.link.call("outputs.open", { projectId, buildId: b.id, path: o.path }));
        const reveal = row.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("Show in the file manager") } });
        setIcon(reveal, "folder-search");
        reveal.onclick = () => void this.run(() => this.link.call("outputs.reveal", { projectId, buildId: b.id, path: o.path }));
      }
    }

    // 2. Structurally checked: the automatic checks.
    const checks = b.review?.structural;
    if (checks) {
      const d = box.createEl("details", { cls: "scholay-ledger" });
      d.open = !checks.ok;
      d.createEl("summary", {
        text: checks.ok ? tc(checks.checks.length, "{count} automatic check passed", "{count} automatic checks passed") : t("{failed} of {count} automatic checks failed", { failed: checks.checks.filter((c) => !c.ok).length, count: checks.checks.length }),
      });
      for (const c of checks.checks) d.createDiv({ cls: c.ok ? "scholay-meta" : "scholay-warning", text: `${c.ok ? "✓" : "✗"} ${c.id} — ${t(c.detail)}` });
      d.createDiv({ cls: "scholay-meta", text: t("These checks count and compare; they do not look at a page.") });
    }

    // 3. Layout reviewed by a person, per format: one line each, with its note under it. A build whose files were
    // cleared can no longer be looked at, so it is neither offered for review nor marked as waiting for one.
    if (b.status === "candidate" || b.status === "sealed") {
      const kept = b.outputRoot === "data" && !b.cleared;
      const reviewable = kept && b.status === "candidate";
      const made = [...new Set(b.outputs.map((o) => o.format ?? ""))].filter(Boolean);
      for (const f of made) {
        const r = b.review?.layout?.[f];
        if (!r && !kept) continue;
        const row = box.createDiv({ cls: `scholay-layout-review ${r ? "is-reviewed" : "is-waiting"}` });
        setIcon(row.createSpan({ cls: "scholay-layout-review-icon" }), r ? "check-circle-2" : "alert-circle");
        row.createSpan({
          cls: r ? "scholay-layout-review-text" : "scholay-layout-review-text scholay-warning",
          text: r ? t("{format}: layout reviewed by you, {when}", { format: formatLabel(f), when: when(r.at) }) : t("{format}: its layout has not been reviewed by a person", { format: formatLabel(f) }),
        });
        if (reviewable) {
          const btn = row.createEl("button", { text: r ? t("Review again") : t("I reviewed the layout…") });
          btn.onclick = async () => {
            // Several lines, and when reviewed before, the earlier note to change rather than type again.
            const note = await askText(this.app, t("What did you check in the {format} layout?", { format: formatLabel(f) }), t("Notes, fonts, spacing, captions, headers, page breaks, contents…"), { lines: 5, value: r?.note });
            if (note) await this.run(() => this.link.call("outputs.review", { projectId, buildId: b.id, format: f, note }));
          };
        }
        if (r?.note) row.createDiv({ cls: "scholay-layout-review-note", text: r.note });
      }
      if (b.manualReview) box.createDiv({ cls: "scholay-meta scholay-note", text: t("Review recorded by the earlier app: {text}", { text: b.manualReview }) });
    }

    const actions = box.createDiv({ cls: "scholay-build-actions" });
    if (b.outputRoot === "data") {
      const log = actions.createEl("button", { text: t("Log") });
      log.onclick = async () => {
        const r = await this.run(() => this.link.call<{ text: string }>("outputs.log", { projectId, buildId: b.id }));
        if (!r) return;
        const existing = box.querySelector(".scholay-build-log");
        if (existing) return void existing.remove();
        actions.before(createEl("pre", { cls: "scholay-version-text scholay-build-log", text: r.text || t("The log is empty") }));
      };
    }
    if (b.status === "candidate" && b.outputRoot === "data" && !b.cleared) {
      const deliver = actions.createEl("button", { text: t("Deliver…") });
      deliver.onclick = async () => {
        const occasions = await this.run(() => this.link.call<{ occasions: { id: string; title: string; date: string }[] }>("occasions.list", { projectId }));
        const choices = this.deliverable(all);
        if (!choices.some((c) => c.id === b.id)) return void new Notice(t("Review the layout of every format before delivering it"));
        new DeliveryModal(this.app, this.link, projectId, choices, occasions?.occasions ?? [], [b.id]).open();
      };
    }
    if (!actions.childElementCount) actions.remove();
  }
}

/** Choose a CSV file of the vault. */
class CsvPicker extends FuzzySuggestModal<TFile> {
  constructor(
    app: App,
    private readonly chosen: (file: TFile) => void,
  ) {
    super(app);
    this.setPlaceholder(t("A CSV file of this project"));
  }
  getItems() {
    return this.app.vault.getFiles().filter((f) => f.extension.toLowerCase() === "csv" && projectPathOf(f.path) !== null);
  }
  getItemText(f: TFile) {
    return f.path;
  }
  onChooseItem(f: TFile) {
    this.chosen(f);
  }
}
