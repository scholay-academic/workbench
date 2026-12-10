import { DeckSchema, createDeck } from "../outputs/deck.ts";
import { z } from "zod/v4";
import { BuildSchema, buildFormats } from "../../core/outputs.ts";
import { DeliverySchema, OccasionSchema, occasionKinds } from "../../core/deliveries.ts";
import { readComments } from "../manuscript/comments.ts";
import { FactSchema, NoteSchema, RowSchema, UnmeasuredSchema, outputKinds } from "../../core/output-facts.ts";
import { compareOutputs, inspectOutput, inspectStage, sourceFile, type OutputSource } from "../outputs/inspect.ts";
import { fileDigest, statReplaced } from "../kernel/files.ts";
import { contentFile } from "../manuscript/gate.ts";
import fsp from "node:fs/promises";
import { operation } from "../catalogue.ts";
import type { Engine } from "../engine.ts";

const op = operation<Engine, any, any>;
const projectId = z.string();
const buildId = z.string();

/** An output named by where it is: a build's output, a delivery's file, or a file (in the project; anywhere, when a person names it). */
const OutputSourceSchema = z.union([
  z.object({ build: z.string(), path: z.string() }),
  z.object({ delivery: z.string(), path: z.string() }),
  z.object({ file: z.string().min(1).max(4096) }),
]);
const MeasuredFileSchema = z.object({ label: z.string(), digest: z.string(), size: z.number() });

/** The file a source names, for an operation of the engine, with its digest and size. */
async function measuredFile(engine: Engine, projectId: string, source: OutputSource, person: boolean) {
  const { project } = await engine.projects.open(projectId);
  const { file, label } = await sourceFile(
    {
      projectRoot: project.root,
      projectFile: (rel) => engine.projects.projectFile(projectId, rel),
      buildFile: (id, rel) => engine.outputs.outputPlace(projectId, id, rel),
      deliveryFile: (id, rel) => engine.deliveries.file(projectId, id, rel),
    },
    source,
    person,
  );
  return { file, root: project.root, info: { label, digest: await fileDigest(file), size: (await statReplaced(file)).size } };
}

/** What the independent checks can read: a PDF or a Word file, by its name. */
const measurable = (p: string) => /\.(pdf|docx)$/i.test(p);
const MeasurableSchema = z.object({
  source: z.union([z.object({ build: z.string(), path: z.string() }), z.object({ delivery: z.string(), path: z.string() })]),
  at: z.number(),
  /** For a build: its purpose's name, or its formats. For a delivery: its title. */
  name: z.string(),
  purpose: z.boolean(),
});

export const outputOperations = [
  op({
    name: "outputs.measurable",
    class: "query",
    summary:
      "The PDF and Word outputs whose files are still kept, which outputs.formatReport and outputs.compare can read: each build's outputs, newest first (a build whose files were cleared is left out), then each delivery's files.",
    input: z.object({ projectId }),
    output: z.object({ outputs: z.array(MeasurableSchema) }),
    effects: [],
    policy: "free",
    host: [],
    run: async ({ engine }, { projectId }) => {
      const { project } = await engine.projects.open(projectId);
      const outputs: z.infer<typeof MeasurableSchema>[] = [];
      for (const b of await engine.outputs.list(projectId)) {
        if (b.cleared || b.status === "running") continue;
        for (const o of b.outputs.filter((o) => measurable(o.path))) {
          const file = await engine.outputs.outputFile(projectId, b.id, o.path).catch(() => null);
          if (!file || !(await statReplaced(file).catch(() => null))?.isFile()) continue;
          outputs.push({ source: { build: b.id, path: o.path }, at: b.endedAt ?? b.createdAt, name: b.purposeName ?? b.formats.join(", "), purpose: !!b.purposeName });
        }
      }
      for (const d of await engine.deliveries.list(projectId))
        for (const f of d.files.filter((f) => measurable(f.path)))
          if ((await statReplaced(contentFile(project.root, f.digest)).catch(() => null))?.isFile()) outputs.push({ source: { delivery: d.id, path: f.path }, at: d.createdAt, name: d.title, purpose: false });
      return { outputs };
    },
  }),
  op({
    name: "outputs.builds",
    class: "query",
    summary:
      "The project's builds, newest first: status, steps, outputs, the automatic checks, and the person's layout review per format. Earlier builds of an imported project are listed as they were recorded. An assistant gets the newest 5 unless it names a limit.",
    input: z.object({ projectId, limit: z.number().int().min(1).max(500).optional() }),
    output: z.object({ builds: z.array(BuildSchema), running: z.string().nullable(), total: z.number() }),
    effects: [],
    policy: "free",
    host: [],
    run: async ({ engine, caller }, { projectId, limit }) => {
      const all = await engine.outputs.list(projectId);
      // An assistant gets the newest few unless it asks for more: a long history does not fit a tool result.
      const n = limit ?? (caller === "agent" ? 5 : all.length);
      return { builds: all.slice(0, n), running: engine.outputs.runningIn(projectId), total: all.length };
    },
  }),
  op({
    name: "outputs.build",
    class: "act",
    summary:
      "Build one purpose of the project (purposes.list: PDF, editable copy, review copy…) from fixed inputs, in a sandbox, into a candidate: the purpose says the manuscript, parts, formats and template. Formats (pdf, word, html, ppt) may be named instead of a purpose, for the main manuscript. It runs in the background; outputs.builds tells how far it is. A candidate is not a release.",
    input: z
      .object({ projectId, purpose: z.string().min(1).max(63).optional(), formats: z.array(z.enum(buildFormats)).min(1).optional() })
      .refine((x) => !!x.purpose !== !!x.formats, { message: "Name a purpose or formats, not both" }),
    output: BuildSchema,
    effects: ["build"],
    policy: "free",
    host: [],
    run: ({ engine }, { projectId, purpose, formats }) => engine.outputs.start(projectId, purpose ? { purpose } : formats!),
  }),
  op({
    name: "outputs.compare",
    class: "query",
    summary:
      "Compare two PDF or two Word files independently of the build's own checks: two builds' outputs, two deliveries' files, or an output against a reference file (in the project; a person may name one anywhere). Each is read from the file itself (text of each page, page numbers and restarts, running headers, fonts and embedding, images, every page's pixels; Word's text, notes, sections, styles, fonts, spacing, captions, contents fields, and its pages as LibreOffice lays them out), and every fact is said to be the same or to differ, with the pages, notes or paragraphs that differ. It says what was measured and what was not; it judges no layout, which stays a person's review.",
    input: z.object({ projectId, reference: OutputSourceSchema, candidate: OutputSourceSchema, pixels: z.boolean().default(true), paginate: z.boolean().default(true) }),
    output: z.object({
      kind: z.enum(outputKinds),
      reference: MeasuredFileSchema,
      candidate: MeasuredFileSchema,
      rows: z.array(RowSchema),
      same: z.number(),
      total: z.number(),
      measured: z.array(NoteSchema),
      notMeasured: z.array(UnmeasuredSchema),
    }),
    effects: [],
    policy: "free",
    host: [],
    run: async ({ engine, caller }, { projectId, reference, candidate, pixels, paginate }) => {
      const person = caller !== "agent";
      const a = await measuredFile(engine, projectId, reference, person);
      const b = await measuredFile(engine, projectId, candidate, person);
      const r = await compareOutputs(a.file, b.file, { stage: inspectStage(engine.dataDir), deny: [a.root], pixels, paginate });
      return { ...r, reference: a.info, candidate: b.info };
    },
  }),
  op({
    name: "outputs.formatReport",
    class: "query",
    summary:
      "The measured facts of one PDF or Word file, read from the file itself and not from the build that made it: for a PDF its pages, size, each page's first and last line, the page numbers printed in runs (a new run is a restart), fonts and those not embedded, images; for Word its paragraphs, footnote markers and notes, numbering restart, sections (size, margins, page-number format and start, headers and footers), styles, fonts, sizes, line spacing, indentation, captions, tables, pictures, the contents' fields and whether Word is asked to update them, language marks, and the pages as LibreOffice lays them out. It says what was measured and what was not. No verdict: a person reviews the layout. An assistant gets the per-page or per-note entries only if it asks for items.",
    input: z.object({ projectId, output: OutputSourceSchema, items: z.boolean().optional(), paginate: z.boolean().default(true) }),
    output: z.object({ kind: z.enum(outputKinds), file: MeasuredFileSchema, facts: z.array(FactSchema), measured: z.array(NoteSchema), notMeasured: z.array(UnmeasuredSchema) }),
    effects: [],
    policy: "free",
    host: [],
    run: async ({ engine, caller }, { projectId, output, items, paginate }) => {
      const f = await measuredFile(engine, projectId, output, caller !== "agent");
      const r = await inspectOutput(f.file, { stage: inspectStage(engine.dataDir), deny: [f.root], paginate });
      // A long thesis has thousands of paragraphs: an assistant gets the entries only when it asks for them.
      const keep = items ?? caller !== "agent";
      return { ...r, file: f.info, facts: keep ? r.facts : r.facts.map(({ items: _, ...f }) => f) };
    },
  }),
  op({
    name: "outputs.stop",
    class: "act",
    summary: "Stop the build that is running. Its record is kept as cancelled.",
    input: z.object({ projectId, buildId }),
    output: z.object({ ok: z.boolean() }),
    effects: ["build"],
    policy: "free",
    host: [],
    run: ({ engine }, { projectId, buildId }) => engine.outputs.stop(projectId, buildId),
  }),
  op({
    name: "outputs.log",
    class: "query",
    summary: "The end of a build's log: what each program printed.",
    input: z.object({ projectId, buildId }),
    output: z.object({ text: z.string(), cut: z.boolean() }),
    effects: [],
    policy: "free",
    host: [],
    run: ({ engine }, { projectId, buildId }) => engine.outputs.log(projectId, buildId),
  }),
  op({
    name: "outputs.review",
    class: "edit",
    summary: "Record that a person reviewed the layout of one format of a candidate, with what they checked. Only a person records this.",
    input: z.object({ projectId, buildId, format: z.string(), note: z.string().min(1) }),
    output: BuildSchema,
    effects: ["review"],
    policy: "never",
    host: [],
    run: ({ engine }, { projectId, buildId, format, note }) => engine.outputs.review(projectId, buildId, format, note),
  }),
  op({
    name: "deliveries.make",
    class: "act",
    summary:
      "Make a delivery (writing model, 6.1): one handing-over of reviewed candidates, fixed now, with its title, occasion and recipients, and files of the project added if asked. Each build must have passed its checks and had every format reviewed by a person, and the text must be as it read it; the builds must have read one version. Its files are kept by content. This replaces sealing.",
    input: z.object({
      projectId,
      buildIds: z.array(z.string()).min(1).max(12),
      title: z.string().min(1).max(200),
      occasion: z.string().optional(),
      recipients: z.array(z.string().max(200)).max(50).optional(),
      attachments: z.array(z.string().max(4096)).max(200).optional(),
      note: z.string().max(4000).optional(),
    }),
    output: DeliverySchema,
    effects: ["delivery"],
    policy: "confirm",
    host: [],
    ask: (_engine, { title, buildIds }) => ({ text: /* i18n */ "Make this delivery from the chosen builds; it cannot be changed afterwards", items: [title, ...buildIds] }),
    run: ({ engine }, input) => engine.deliveries.make(input.projectId, input),
  }),
  op({
    name: "deliveries.list",
    class: "query",
    summary: "The project's deliveries, newest first: what was handed over, on which occasion, to whom, from which version and builds, with every file by digest; what the store keeps; and the entries of releases/ not yet taken in.",
    input: z.object({ projectId }),
    output: z.object({ deliveries: z.array(DeliverySchema), storage: z.record(z.string(), z.number()), pendingReleases: z.array(z.string()) }),
    effects: [],
    policy: "free",
    host: [],
    run: async ({ engine }, { projectId }) => ({ deliveries: await engine.deliveries.list(projectId), storage: await engine.deliveries.storage(projectId), pendingReleases: await engine.deliveries.pendingReleases(projectId) }),
  }),
  op({
    name: "deliveries.export",
    class: "act",
    summary: "Write a delivery's files to a folder of Scholay's data, each checked against its digest, and show the folder. The delivery is not changed.",
    input: z.object({ projectId, deliveryId: z.string() }),
    output: z.object({ folder: z.string() }),
    effects: [],
    policy: "never",
    host: ["reveal"],
    run: async ({ engine, host }, { projectId, deliveryId }) => {
      const folder = await engine.deliveries.export(projectId, deliveryId);
      if (host.has("reveal")) await host.request("reveal", { path: folder });
      return { folder };
    },
  }),
  op({
    name: "deliveries.importReleases",
    class: "act",
    summary:
      "Take each entry of the project's releases folder in as a delivery, its files kept by content: a folder as a delivery, a ZIP of the same files as the form that delivery was handed over in. Nothing in releases/ is changed or removed; the report says, per entry, that every file is kept.",
    input: z.object({ projectId }),
    output: z.object({ entries: z.array(z.record(z.string(), z.unknown())), storage: z.record(z.string(), z.number()) }),
    effects: ["delivery"],
    policy: "confirm",
    host: [],
    ask: () => ({ text: /* i18n */ "Take the releases folder in as deliveries; nothing in it is changed", items: [] }),
    run: ({ engine }, { projectId }) => engine.deliveries.importReleases(projectId),
  }),
  op({
    name: "deliveries.publish",
    class: "act",
    summary:
      "Mark a delivery published (a paper appeared, a patent application was published) and make a library record for the published work: the person's own, linked back to the project, the delivery and its version, with the delivery's PDF (or the named file) copied into the library. The record joins the project's literature as own; other projects may then cite it. Asks the person first.",
    input: z.object({
      projectId,
      deliveryId: z.string(),
      title: z.string(),
      authors: z.string(),
      date: z.string(),
      venue: z.string().optional(),
      doi: z.string().optional(),
      citekey: z.string().optional(),
      url: z.string().optional(),
      file: z.string().optional(),
      patent: z.object({ applicationNumber: z.string().optional(), publicationNumber: z.string().optional(), classification: z.string().optional(), publicationDate: z.string().optional(), office: z.string().optional() }).optional(),
    }),
    output: z.object({ itemId: z.string(), file: z.string().nullable(), delivery: z.record(z.string(), z.unknown()) }),
    effects: ["delivery", "item", "asset", "link"],
    policy: "confirm",
    host: [],
    ask: (_engine, { title, date, venue }) => ({
      text: /* i18n */ "Mark this delivery published and add the published work to the library",
      items: [title, [venue, date].filter(Boolean).join(", ")],
    }),
    run: ({ engine }, { projectId, deliveryId, ...input }) => engine.deliveries.publish(projectId, deliveryId, input),
  }),
  op({
    name: "occasions.list",
    class: "query",
    summary: "The project's occasions (writing model, 6.2): dated events with a counterpart (a group meeting, a defence, a filing), each with its deadline, things to do, and the deliveries and comments that name it; and the kinds its genre has.",
    input: z.object({ projectId }),
    output: z.object({ kinds: z.array(z.string()), occasions: z.array(z.record(z.string(), z.unknown())) }),
    effects: [],
    policy: "free",
    host: [],
    run: async ({ engine }, { projectId }) => {
      const { project, config } = await engine.projects.open(projectId);
      const occasions = await engine.deliveries.occasions(projectId);
      const deliveries = await engine.deliveries.list(projectId);
      const comments = await readComments(project.root);
      const profile = await engine.genres.profile(config.genre).catch(() => null);
      return {
        kinds: occasionKinds(profile?.occasions ?? []),
        occasions: occasions.map((o) => ({
          ...o,
          deliveries: deliveries.filter((d) => d.occasion === o.id).map((d) => ({ id: d.id, title: d.title, createdAt: d.createdAt, recipients: d.recipients })),
          comments: comments.filter((c) => c.occasion === o.id).length,
        })),
      };
    },
  }),
  op({
    name: "occasions.add",
    class: "edit",
    summary: "Add an occasion: its kind (one the genre has, or other), title, date, counterpart, deadline and a note. Fees are recorded in the note, never paid.",
    input: z.object({
      projectId,
      kind: z.string(),
      title: z.string().min(1).max(200),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      counterpart: z.string().max(200).optional(),
      deadline: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      note: z.string().max(4000).optional(),
    }),
    output: OccasionSchema,
    effects: ["occasion"],
    policy: "free",
    host: [],
    run: ({ engine }, { projectId, ...input }) => engine.deliveries.addOccasion(projectId, input),
  }),
  op({
    name: "occasions.update",
    class: "edit",
    summary: "Change an occasion: its title, date, counterpart, deadline or note; add a thing to do, or mark one done.",
    input: z.object({
      projectId,
      id: z.string(),
      title: z.string().max(200).optional(),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      counterpart: z.string().max(200).optional(),
      deadline: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
      note: z.string().max(4000).optional(),
      addTodo: z.string().max(1000).optional(),
      todo: z.object({ id: z.string(), done: z.boolean() }).optional(),
    }),
    output: OccasionSchema,
    effects: ["occasion"],
    policy: "free",
    host: [],
    run: ({ engine }, { projectId, id, ...change }) => engine.deliveries.updateOccasion(projectId, id, change),
  }),
  op({
    name: "outputs.open",
    class: "act",
    summary: "Open an output of a build in the application the system uses for its type.",
    input: z.object({ projectId, buildId, path: z.string() }),
    output: z.object({ ok: z.literal(true) }),
    effects: [],
    policy: "never",
    host: ["open"],
    run: async ({ engine, host }, { projectId, buildId, path }) => {
      await host.request("open", { path: await engine.outputs.outputFile(projectId, buildId, path) });
      return { ok: true as const };
    },
  }),
  op({
    name: "outputs.reveal",
    class: "act",
    summary: "Show an output of a build in the file manager.",
    input: z.object({ projectId, buildId, path: z.string() }),
    output: z.object({ ok: z.literal(true) }),
    effects: [],
    policy: "never",
    host: ["reveal"],
    run: async ({ engine, host }, { projectId, buildId, path }) => {
      await host.request("reveal", { path: await engine.outputs.outputFile(projectId, buildId, path) });
      return { ok: true as const };
    },
  }),
  op({
    name: "analysis.run",
    class: "act",
    summary:
      "Run Python in isolation on named files of the project: no network, the project unreadable. The inputs are frozen into inputs/ at their paths; results must be written to outputs/. Five minutes at most. The code, inputs, outputs and a manifest are kept as a candidate; the manuscript is never written.",
    input: z.object({ projectId, title: z.string().default(""), code: z.string().min(1).max(400_000), inputs: z.array(z.string()).max(50).default([]) }),
    output: z.record(z.string(), z.unknown()),
    effects: ["analysis"],
    policy: "free",
    host: [],
    run: async ({ engine }, { projectId, ...input }) => {
      const r = await engine.outputs.analyses.run(projectId, input);
      engine.events.emit({ type: "project/changed", projectId, what: "analyses" });
      return r as any;
    },
  }),
  op({
    name: "analysis.list",
    class: "query",
    summary: "The project's analysis runs, newest first: inputs by digest, outputs, exit code and the end of the log.",
    input: z.object({ projectId }),
    output: z.array(z.record(z.string(), z.unknown())),
    effects: [],
    policy: "free",
    host: [],
    run: ({ engine }, { projectId }) => engine.outputs.analyses.list(projectId) as any,
  }),
  op({
    name: "analysis.checks",
    class: "query",
    summary: "The project's named checks: for each, its script, the files it reads, and its runs with their results, newest first.",
    input: z.object({ projectId: z.string() }),
    output: z.array(
      z.object({
        id: z.string(),
        title: z.string(),
        script: z.string(),
        inputs: z.array(z.string()),
        runs: z.array(z.object({ id: z.string(), createdAt: z.number(), status: z.string(), report: z.string() })),
      }),
    ),
    effects: [],
    policy: "free",
    host: [],
    run: ({ engine }, { projectId }) => engine.outputs.analyses.checks(projectId),
  }),
  op({
    name: "analysis.check",
    class: "act",
    summary:
      "Run one of the project's named checks: its script and inputs are copied and digested, and the script runs in isolation (no network, the project unreadable, 5 minutes). The run is recorded with what it read and what it reported. Only a check the project names can be run.",
    input: z.object({ projectId: z.string(), id: z.string() }),
    output: z.object({ id: z.string(), checkId: z.string(), title: z.string(), createdAt: z.number(), endedAt: z.number().optional(), status: z.enum(["passed", "failed", "timed-out"]), inputs: z.record(z.string(), z.string()), exitCode: z.number().optional(), report: z.string() }),
    effects: ["check"],
    policy: "free",
    host: [],
    run: async ({ engine }, { projectId, id }) => {
      const run = await engine.outputs.analyses.check(projectId, id);
      engine.events.emit({ type: "project/changed", projectId, what: "analyses" });
      return run;
    },
  }),
  op({
    name: "artefacts.create",
    class: "act",
    summary: "Write 1 to 20 text files (md, txt, csv, json, svg, html, tex, bib, py, yaml) into a new candidate folder with a manifest. Never the manuscript, a source or a release.",
    input: z.object({ projectId, title: z.string().default(""), files: z.array(z.object({ name: z.string(), content: z.string().max(2_000_000) })).min(1).max(20) }),
    output: z.record(z.string(), z.unknown()),
    effects: ["artefact"],
    policy: "free",
    host: [],
    run: ({ engine }, { projectId, ...input }) => engine.outputs.analyses.artefacts(projectId, input),
  }),
  op({
    name: "artefacts.deck",
    class: "act",
    summary:
      "Make a presentation as a candidate: an editable PPTX (titles, bullets, speaker notes and tables as text), an HTML preview and the source. The deck's title and author make the title slide, so `slides` are the slides after it. At most 80 slides, 12 bullets a slide, tables of 10 by 20, charts of 24 points; a chart goes into the PPTX as the table of its numbers and is drawn in the preview. A new folder each time; nothing is overwritten and the manuscript is not touched.",
    input: z.object({ projectId: z.string(), deck: DeckSchema }),
    output: z.object({
      id: z.string(),
      createdAt: z.number(),
      title: z.string(),
      slides: z.number(),
      charts: z.number(),
      files: z.array(z.object({ path: z.string(), version: z.string(), size: z.number() })),
      folder: z.string(),
      note: z.string().optional(),
    }),
    effects: ["candidate"],
    policy: "free",
    host: [],
    run: async ({ engine }, { projectId, deck }) => {
      const made = await createDeck(engine, projectId, deck);
      engine.events.emit({ type: "project/changed", projectId, what: "analyses" });
      return made;
    },
  }),
  op({
    name: "candidates.manifest",
    class: "query",
    summary: "What a candidate folder of an analysis, artefacts or a deck holds: its manifest (title, files, when made).",
    input: z.object({ projectId, folder: z.string() }),
    output: z.record(z.string(), z.unknown()),
    effects: [],
    policy: "free",
    host: [],
    run: async ({ engine }, { projectId, folder }) => engine.outputs.analyses.manifest(projectId, folder),
  }),
  op({
    name: "candidates.open",
    class: "act",
    summary: "Open a file of a candidate folder in the application the system uses for its type.",
    input: z.object({ projectId, folder: z.string(), path: z.string() }),
    output: z.object({ ok: z.literal(true) }),
    effects: [],
    policy: "never",
    host: ["open"],
    run: async ({ engine, host }, { projectId, folder, path }) => {
      await host.request("open", { path: await engine.outputs.analyses.file(projectId, folder, path) });
      return { ok: true as const };
    },
  }),
  op({
    name: "candidates.reveal",
    class: "act",
    summary: "Show a candidate folder of an analysis or of artefacts in the file manager.",
    input: z.object({ projectId, folder: z.string() }),
    output: z.object({ ok: z.literal(true) }),
    effects: [],
    policy: "never",
    host: ["reveal"],
    run: async ({ engine, host }, { projectId, folder }) => {
      await host.request("reveal", { path: await engine.outputs.analyses.folder(projectId, folder) });
      return { ok: true as const };
    },
  }),
  op({
    name: "outputs.tools",
    class: "query",
    summary: "The programs builds use and where each was found: latexmk, xelatex, pandoc, LibreOffice, pdffonts, and the Python environment of the Word exporter.",
    input: z.object({}),
    output: z.record(z.string(), z.string().nullable()),
    effects: [],
    policy: "free",
    host: [],
    run: ({ engine }) => engine.outputs.tools(),
  }),
  op({
    name: "templates.list",
    class: "query",
    summary: "The templates a Markdown manuscript can name in manuscript.yaml, each a fixed version.",
    input: z.object({}),
    output: z.array(z.object({ name: z.string(), title: z.string(), summary: z.string(), installed: z.boolean() })),
    effects: [],
    policy: "free",
    host: [],
    run: ({ engine }) => engine.outputs.templates.list(),
  }),
];
