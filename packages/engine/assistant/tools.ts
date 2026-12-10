/**
 * Door 3's tools (plan, 4.5): grouped by the chain, each with a few actions,
 * and each action one catalogue operation. The project is the conversation's
 * and is filled in by the engine, so an agent cannot reach another project.
 * An operation that is `never` for an assistant, or that needs the interface
 * (a file picker, a confirmation dialog), is not offered.
 */
import type { Catalogue, Operation } from "../catalogue.ts";

export type ToolGroup = { name: string; summary: string; actions: Record<string, string> };

export const toolGroups: ToolGroup[] = [
  {
    name: "project",
    summary: "This project: its state, how far it is, one page of a folder, a text file by lines, and the drafts taken in from elsewhere.",
    actions: { state: "manuscript.overview", progress: "project.progress", files: "project.files", read_file: "project.readFile", drafts: "drafts.list", read_draft: "drafts.read" },
  },
  {
    name: "library",
    summary: "Search the library's records by author, title, year or citation key; the project's own sources first.",
    actions: { search: "citations.candidates" },
  },
  {
    name: "library_intake",
    summary:
      "Add to the library: a work by its DOI, as a record without a file, from the DOI's own registration data (it goes to the network); or files that lie in this project's folder, as new records or attached to one (for a record without a file, make it first with citations.add_records). Asks the user each time.",
    actions: { fetch_by_doi: "library.fetchByDoi", import_files: "library.importProjectFiles" },
  },
  {
    name: "catalogues",
    summary: "Scholay's online catalogues: papers, journals, tools, skills and news, and DataCite's datasets. They need the network and, for Scholay's own, the person's research sign-in. A catalogue's result is not a source: cite only what the library holds.",
    actions: { query: "catalogues.query", status: "catalogues.status" },
  },
  { name: "scope", summary: "Add library records to this project's literature, or set the role one plays there: cited, to-cite (chosen, not yet in the text), consulted (read, not cited), prior-art (compared against) or own.", actions: { add: "scope.add", set_role: "scope.setRole" } },
  {
    name: "scope_change",
    summary: "Change what this project draws on: apply choices from the citation check (set cited, consulted or to cite, release), or remove records from its scope. Asks the user. No record or file is deleted.",
    actions: { apply_check: "citations.apply", remove: "scope.remove" },
  },
  {
    name: "sources",
    summary: "Read the library's sources: a file's pages and sections, a page's text with its slices, full-text search, and what a citation resolves to.",
    actions: { overview: "sources.overview", page: "sources.page", search: "sources.search", cited: "citations.at" },
  },
  {
    name: "sources_prepare",
    summary:
      "Prepare a source for use: recognise text in chosen languages, correct a page's text, say how its printed page numbers map to PDF pages (read them from the PDF's own pages first), make or adjust a slice, set its note or working translation. Recorded as made by the assistant; a person's check is never set this way.",
    actions: {
      page_offset: "sources.setPageOffset",
      ocr: "sources.ocr",
      correct_page: "sources.correctPage",
      make_slice: "slices.make",
      adjust_slice: "slices.adjust",
      note_slice: "slices.note",
      translate_slice: "slices.translate",
    },
  },
  {
    name: "manuscript",
    summary:
      "Read the manuscript: overview, one chapter with its anchors and version (digest), the history, a file at a moment of the history, and the project's manuscripts (the main one and its companions, such as a meeting's slides).",
    actions: { overview: "manuscript.overview", chapter: "manuscript.chapter", history: "manuscript.history", version_text: "manuscript.versionText", manuscripts: "manuscripts.list" },
  },
  {
    name: "files",
    summary:
      "Read, write or edit any text file of the project: a chapter, manuscript.yaml, notes, the template's LaTeX, a bibliography. A write or an edit goes into this turn's change set, not into the project; a read shows your own changes. The person accepts or rejects them afterwards, by file or by hunk.",
    actions: { read: "files.read", write: "files.write", edit: "files.edit" },
  },
  {
    name: "manuscript_propose",
    summary:
      "Propose exact edits, and read or preview a proposal. Each edit names the file, its current version (the digest manuscript.chapter returns), the exact original text (it must occur once) and the revised text. During a turn they go into the turn's change set, with your other writes. Nothing is written until it is accepted.",
    actions: { propose: "manuscript.propose", proposal: "manuscript.proposal", preview: "manuscript.preview" },
  },
  {
    name: "manuscript_accept",
    summary: "Accept a proposal (written whole or not at all) or discard it. Whether accepting is allowed depends on this turn's scope.",
    actions: { accept: "manuscript.accept", discard: "manuscript.discard" },
  },
  { name: "analysis", summary: "Run Python in isolation on named project files (no network, the project unreadable; results go to outputs/), list earlier runs, or run one of the project's named checks. A run is a candidate; it never writes the manuscript.", actions: { run: "analysis.run", runs: "analysis.list", checks: "analysis.checks", check: "analysis.check" } },
  { name: "artefacts", summary: "Write a few text files (a report, a figure's source, code) into a new candidate folder, or make a presentation there (PPTX, an HTML preview and its source).", actions: { create: "artefacts.create", deck: "artefacts.deck" } },
  {
    name: "datasets",
    summary:
      "The project's frozen dataset versions and up to 50 rows of one; and its data outside the vault (engineering files, models, firmware), registered by path and digest: the registrations, a page of their files, and a check of whether they changed. Versions are separate observations of a file, not independent samples; selection clears no gate. Only the person registers data outside the vault or says where it moved.",
    actions: { versions: "datasets.list", rows: "datasets.rows", outside: "outside.list", outside_files: "outside.files", outside_check: "outside.check" },
  },
  {
    name: "outputs",
    summary:
      "The project's purposes (each output named by what it is for, with its latest build), its builds with their steps, checks and review records; the end of a build's log; the deliveries made and the occasions; the programs builds use; the templates; and independent checks of a PDF or Word output read from the file itself: its measured format facts, or two outputs compared fact by fact. These measure and compare; they judge no layout, which stays the person's review.",
    actions: {
      purposes: "purposes.list",
      builds: "outputs.builds",
      log: "outputs.log",
      deliveries: "deliveries.list",
      occasions: "occasions.list",
      tools: "tools.status",
      templates: "templates.list",
      measurable: "outputs.measurable",
      format_report: "outputs.formatReport",
      compare: "outputs.compare",
    },
  },
  { name: "build", summary: "Build one purpose of the project from fixed inputs into a candidate, in the background, or stop the running build. A candidate is not a delivery.", actions: { build: "outputs.build", stop: "outputs.stop" } },
  {
    name: "patent",
    summary:
      "A patent application: the checks of its form (claims, reference numerals, request, a design's views and brief description), its amendments since filing against the filed delivery (what an examiner would call beyond the filed text is marked), and a delivery compared with a ZIP handed over to the office.",
    actions: { check: "patent.check", amendments: "patent.amendments", compare: "deliveries.compare" },
  },
  { name: "deliver", summary: "Make a delivery of reviewed candidates: one handing-over on an occasion, fixed. Asks the user, and is refused without their layout review of every format. Mark a delivery published once the work has appeared, which adds it to the library as the person's own (asks the user).", actions: { deliver: "deliveries.make", publish: "deliveries.publish" } },
  { name: "occasion", summary: "Add an occasion of the project (a group meeting, a defence, a submission) or change one: its date, deadline, note, things to do.", actions: { add: "occasions.add", update: "occasions.update" } },
  {
    name: "citations",
    summary:
      "The manuscript's citations: each one resolved to its record, file and PDF page; the citation check (cited and found, cited with no record, in scope but uncited); the citation map (which sentence cites which work, at any version); and records made from bibliography entries for works the library lacks: every cited one, or the keys named, cited yet or not, so a work can be added before it is cited (asks the user).",
    actions: { list: "citations.list", check: "citations.check", map: "citations.map", add_records: "citations.addRecords" },
  },
  {
    name: "template",
    summary:
      "The manuscript's template, inspected by its sources: declarations, documented parameters, citation mode and conflicts, and the text of one of its sources. Inspect before revising or exporting; a declaration is not the built layout.",
    actions: { inspect: "template.inspect", source: "template.source" },
  },
  {
    name: "guide",
    summary: "Scholay's reading for an assistant: the format policy, its skills (with their reference files), skills the user installed, and inherited domain guides by field. List, then read what the task needs.",
    actions: { list: "guides.list", read: "guides.read" },
  },
  { name: "comment", summary: "List the project's comments, or add one on a place in the text or an object. Yours are recorded as the assistant's.", actions: { list: "comments.list", add: "comments.add" } },
  {
    name: "ask_user",
    summary:
      "Ask the person and wait for the answer, in the conversation: choices to click (each may show a picture from the project), several at once, short fields to fill, or their own words. Use it when the next step is theirs to decide rather than guessing; the answer is the result.",
    actions: { ask: "assistant.question", wait: "assistant.awaitAnswer" },
  },
  {
    name: "session",
    summary: "For an agent working outside Scholay's Assistant: end this session when the work asked for is done. What it changed waits for the person's review in Scholay.",
    actions: { close: "assistant.endOutside" },
  },
];

/** Input fields the engine fills in for the agent. */
const filled = new Set(["projectId", "conversationId"]);

type JsonSchema = Record<string, any>;

/** A short type of a JSON Schema, to name each action's fields in the tool's description. */
function typeOf(s: JsonSchema | undefined, depth = 0): string {
  if (!s) return "any";
  if (s.enum) return s.enum.map((v: unknown) => JSON.stringify(v)).join("|");
  if (s.const !== undefined) return JSON.stringify(s.const);
  if (s.anyOf || s.oneOf) return (s.anyOf ?? s.oneOf).map((x: JsonSchema) => typeOf(x, depth)).join("|");
  if (s.type === "array") return `${typeOf(s.items, depth)}[]`;
  if (s.type === "object" && s.properties) {
    if (depth > 2) return "object";
    const req = new Set<string>(s.required ?? []);
    return `{${Object.entries(s.properties)
      .map(([k, v]) => `${k}${req.has(k) ? "" : "?"}: ${typeOf(v as JsonSchema, depth + 1)}`)
      .join(", ")}}`;
  }
  if (s.type === "object") return "object";
  return Array.isArray(s.type) ? s.type.join("|") : (s.type ?? "any");
}

export type AgentTool = {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  actions: Record<string, Operation<any>>;
};

/**
 * The tools an agent is offered, from the catalogue. Each takes `action` and
 * that action's fields side by side; the description names each action's
 * fields with their types.
 */
export function agentTools<E>(catalogue: Catalogue<E>): AgentTool[] {
  const described = new Map(catalogue.describe().map((d) => [d.name, d]));
  const out: AgentTool[] = [];
  for (const g of toolGroups) {
    const actions: Record<string, Operation<any>> = {};
    const properties: Record<string, JsonSchema> = {};
    const lines: string[] = [g.summary, "", "Actions:"];
    for (const [action, name] of Object.entries(g.actions)) {
      if (!catalogue.has(name)) continue;
      const op = catalogue.get(name);
      if (op.policy === "never" || op.host.length) continue;
      actions[action] = op;
      const schema = described.get(name)!.input as JsonSchema;
      const req = new Set<string>((schema.required ?? []).filter((k: string) => !filled.has(k)));
      const fields = Object.entries((schema.properties ?? {}) as Record<string, JsonSchema>).filter(([k]) => !filled.has(k));
      for (const [k, v] of fields) if (!properties[k]) properties[k] = v;
      lines.push(
        `- ${action}: ${op.summary}` +
          (fields.length ? ` Fields: ${fields.map(([k, v]) => `${k}${req.has(k) ? "" : "?"}: ${typeOf(v)}`).join("; ")}.` : ""),
      );
    }
    if (!Object.keys(actions).length) continue;
    out.push({
      name: g.name,
      description: lines.join("\n"),
      inputSchema: {
        type: "object",
        properties: { action: { type: "string", enum: Object.keys(actions), description: "Which action" }, ...properties },
        required: ["action"],
        additionalProperties: true,
      },
      actions,
    });
  }
  return out;
}
