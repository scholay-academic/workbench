/**
 * Independent checks on the Output page (roadmap D3): one output measured from the file itself, or two compared
 * fact by fact, by the engine's `outputs.formatReport` and `outputs.compare`. The page chooses the files and shows
 * what came back; what is measured, and how, is the engine's. Nothing here says a layout is acceptable.
 */
import { Notice, setIcon } from "obsidian";
import type { EngineLink } from "../engine-link.ts";
import { chooseFile } from "../host.ts";
import { t, tc, tError } from "../i18n.ts";

type Source = { build: string; path: string } | { delivery: string; path: string } | { file: string };
type Choice = { key: string; label: string; source: Source };
type Note = { text: string; vars?: Record<string, string | number> };
type Unmeasured = { facts: string[]; why: Note };
type Fact = { id: string; label: string; value: string; items?: string[]; unit?: string; via?: string };
type Row = { id: string; label: string; via?: string; unit?: string; same: boolean; both: boolean; reference: string; candidate: string; differ?: number[]; differCount?: number };
type MeasuredFile = { label: string; digest: string; size: number };
type Comparison = { kind: string; reference: MeasuredFile; candidate: MeasuredFile; rows: Row[]; same: number; total: number; measured: Note[]; notMeasured: Unmeasured[] };
type Report = { kind: string; file: MeasuredFile; facts: Fact[]; measured: Note[]; notMeasured: Unmeasured[] };

/** An output the engine says can be measured: its files are still kept (outputs.measurable). */
type Measurable = { source: { build: string; path: string } | { delivery: string; path: string }; at: number; name: string; purpose: boolean };

/** What the section keeps across the page's redraws: the files chosen, those picked from the computer, and the last result. */
export type ChecksState = {
  reference: string;
  candidate: string;
  picked: Choice[];
  busy: boolean;
  result: { compare: Comparison } | { report: Report } | null;
};
export const checksState = (): ChecksState => ({ reference: "", candidate: "", picked: [], busy: false, result: null });

const when = (at: number) => (at ? new Date(at).toLocaleString() : "");
const units: Record<string, string> = {
  page: /*i18n*/ "Pages that differ: {list}",
  paragraph: /*i18n*/ "Paragraphs that differ: {list}",
  note: /*i18n*/ "Notes that differ: {list}",
  section: /*i18n*/ "Sections that differ: {list}",
  part: /*i18n*/ "Headers or footers that differ: {list}",
  image: /*i18n*/ "Images that differ: {list}",
  caption: /*i18n*/ "Captions that differ: {list}",
  file: /*i18n*/ "Picture files that differ: {list}",
  style: /*i18n*/ "Styles that differ: {list}",
};
const label = (x: { label: string; via?: string }) => (x.via ? t("Laid out by {program}: {fact}", { program: x.via, fact: t(x.label) }) : t(x.label));
const said = (n: Note) => t(n.text, n.vars);
const shown = (v: string) => v || t("none");

/** The outputs the section offers: those the engine says are kept, and files picked from the computer. */
function choices(outputs: Measurable[], picked: Choice[]): Choice[] {
  const out = outputs.map(({ source, at, name, purpose }): Choice => {
    const key = JSON.stringify(source);
    if ("build" in source) return { key, source, label: t("Build: {name} · {when} · {file}", { name: purpose ? t(name) : name, when: when(at), file: source.path.split("/").pop()! }) };
    return { key, source, label: t("Delivery: {title} · {file}", { title: name, file: source.path }) };
  });
  return [...out, ...picked];
}

/** The section: two choices, "Compare" and "Measure", and the last result under them. */
export async function renderChecks(root: HTMLElement, link: EngineLink, projectId: string, state: ChecksState, redraw: () => void) {
  const outputs = await link.call<{ outputs: Measurable[] }>("outputs.measurable", { projectId }).then((r) => r.outputs).catch(() => [] as Measurable[]);
  const all = choices(outputs, state.picked);
  const head = root.createDiv({ cls: "scholay-toolbar" });
  head.createDiv({ cls: "scholay-section-head", text: t("Independent checks") });
  head.createDiv({ cls: "scholay-spacer" });
  const pick = head.createEl("button", { text: t("Choose a file…") });
  pick.onclick = async () => {
    const file = await chooseFile(t("PDF or Word"), ["pdf", "docx"]);
    if (!file) return;
    const source = { file };
    const key = JSON.stringify(source);
    if (!state.picked.some((c) => c.key === key)) state.picked.push({ key, source, label: t("File: {path}", { path: file }) });
    // A file brought in is usually the reference: an approved copy, or one handed back.
    state.reference = key;
    redraw();
  };
  root.createDiv({ cls: "scholay-meta scholay-note", text: t("Measure an output from the file itself, or compare two, with other programs than the build used. They say what is the same, what differs and what was not measured; they do not judge the layout against the requirements, which stays your review.") });
  if (all.length < 1) return void root.createDiv({ cls: "scholay-meta", text: t("No PDF or Word output is kept yet. Build one, or choose a file.") });
  if (!all.some((c) => c.key === state.candidate)) state.candidate = all[0].key;
  if (!all.some((c) => c.key === state.reference)) state.reference = (all.find((c) => c.key !== state.candidate) ?? all[0]).key;

  const box = root.createDiv({ cls: "scholay-checks" });
  const select = (name: string, value: string, set: (v: string) => void) => {
    const row = box.createDiv({ cls: "scholay-checks-choice" });
    row.createSpan({ cls: "scholay-meta", text: name });
    const sel = row.createEl("select", { cls: "dropdown", attr: { "aria-label": name } });
    for (const c of all) sel.createEl("option", { value: c.key, text: c.label });
    sel.value = value;
    sel.onchange = () => set(sel.value);
  };
  select(t("Reference"), state.reference, (v) => (state.reference = v));
  select(t("Candidate"), state.candidate, (v) => (state.candidate = v));
  const actions = box.createDiv({ cls: "scholay-build-actions" });
  const source = (key: string) => all.find((c) => c.key === key)!.source;
  const go = async (fn: () => Promise<ChecksState["result"]>) => {
    // Drawn at once, busy: the buttons off and the hint shown while the engine measures.
    state.busy = true;
    redraw();
    try {
      state.result = await fn();
    } catch (e) {
      new Notice(tError(e), 8000);
    } finally {
      state.busy = false;
      redraw();
    }
  };
  const measure = actions.createEl("button", { text: t("Measure the candidate") });
  const compare = actions.createEl("button", { text: t("Compare"), cls: "mod-cta" });
  measure.disabled = compare.disabled = pick.disabled = state.busy;
  measure.onclick = () => void go(async () => ({ report: await link.call<Report>("outputs.formatReport", { projectId, output: source(state.candidate) }) }));
  compare.onclick = () => {
    if (state.reference === state.candidate) return void new Notice(t("Choose two different files to compare"));
    void go(async () => ({ compare: await link.call<Comparison>("outputs.compare", { projectId, reference: source(state.reference), candidate: source(state.candidate) }) }));
  };
  if (state.busy) {
    const busy = box.createDiv({ cls: "scholay-checks-head" });
    setIcon(busy.createSpan({ cls: "scholay-tool-icon" }), "loader");
    busy.createSpan({ cls: "scholay-meta", text: t("Measuring… a Word file is laid out by LibreOffice first, which takes a while.") });
    return;
  }
  if (state.result && "compare" in state.result) renderComparison(box, state.result.compare);
  if (state.result && "report" in state.result) renderReport(box, state.result.report);
}

function renderLimits(root: HTMLElement, measured: Note[], notMeasured: Unmeasured[], open = false) {
  const d = root.createEl("details", { cls: "scholay-ledger" });
  // When nothing could be measured, the reasons are the result: shown, not folded.
  d.open = open;
  d.createEl("summary", { text: tc(notMeasured.length, "What was measured, and {count} thing not measured", "What was measured, and {count} things not measured") });
  for (const m of measured) d.createDiv({ cls: "scholay-meta", text: said(m) });
  for (const n of notMeasured) d.createDiv({ cls: "scholay-warning", text: t("Not measured: {facts}. {why}.", { facts: n.facts.map((f) => t(f)).join("; "), why: said(n.why) }) });
}

function renderComparison(root: HTMLElement, r: Comparison) {
  const head = root.createDiv({ cls: "scholay-checks-head" });
  if (!r.total) {
    // Nothing measured in both files is not a match: say so, and why.
    setIcon(head.createSpan({ cls: "scholay-tool-icon" }), "alert-triangle");
    head.createSpan({ cls: "scholay-title", text: t("Nothing could be compared") });
    root.createDiv({ cls: "scholay-meta", text: t("Reference: {reference} · candidate: {candidate}", { reference: r.reference.label, candidate: r.candidate.label }) });
    return renderLimits(root, r.measured, r.notMeasured, true);
  }
  setIcon(head.createSpan({ cls: "scholay-tool-icon" }), r.same === r.total ? "equal" : "diff");
  head.createSpan({ cls: "scholay-title", text: t("{same} of {total} facts the same", { same: r.same, total: r.total }) });
  root.createDiv({ cls: "scholay-meta", text: t("Reference: {reference} · candidate: {candidate}", { reference: r.reference.label, candidate: r.candidate.label }) });
  const differ = r.rows.filter((x) => !x.same);
  for (const x of differ) {
    const row = root.createDiv({ cls: "scholay-checks-row is-different" });
    row.createDiv({ cls: "scholay-title", text: label(x) });
    if (!x.both) row.createDiv({ cls: "scholay-meta", text: x.reference ? t("Measured in the reference only") : t("Measured in the candidate only") });
    else {
      if (x.reference !== x.candidate) row.createDiv({ cls: "scholay-meta", text: t("Reference: {reference} · candidate: {candidate}", { reference: shown(x.reference), candidate: shown(x.candidate) }) });
      if (x.differ?.length) {
        const list = x.differ.join(", ") + (x.differCount! > x.differ.length ? ` … (${x.differCount})` : "");
        row.createDiv({ cls: "scholay-meta", text: t(units[x.unit ?? ""] ?? units.page, { list }) });
      }
    }
  }
  const same = r.rows.filter((x) => x.same);
  if (same.length) {
    const d = root.createEl("details", { cls: "scholay-ledger" });
    d.createEl("summary", { text: tc(same.length, "{count} fact the same", "{count} facts the same") });
    for (const x of same) d.createDiv({ cls: "scholay-meta", text: `${label(x)}: ${shown(x.reference)}` });
  }
  renderLimits(root, r.measured, r.notMeasured);
}

function renderReport(root: HTMLElement, r: Report) {
  const head = root.createDiv({ cls: "scholay-checks-head" });
  setIcon(head.createSpan({ cls: "scholay-tool-icon" }), "ruler");
  head.createSpan({ cls: "scholay-title", text: r.facts.length ? t("Measured: {file}", { file: r.file.label }) : t("Nothing could be measured in {file}", { file: r.file.label }) });
  for (const f of r.facts) {
    const row = root.createDiv({ cls: "scholay-checks-row" });
    row.createDiv({ cls: "scholay-title", text: label(f) });
    row.createDiv({ cls: "scholay-meta scholay-checks-value", text: shown(f.value) });
    // Entries a person can read (headers, page numbers, captions, sections), not the digests of page text.
    const readable = f.items?.filter((i) => !/^[0-9a-f]{16}$/.test(i));
    if (readable?.length) {
      const d = row.createEl("details");
      d.createEl("summary", { cls: "scholay-meta", text: tc(readable.length, "{count} entry", "{count} entries") });
      d.createEl("pre", { cls: "scholay-build-log", text: readable.slice(0, 400).map((i, n) => `${n + 1}\t${i}`).join("\n") });
    }
  }
  renderLimits(root, r.measured, r.notMeasured, !r.facts.length);
}
