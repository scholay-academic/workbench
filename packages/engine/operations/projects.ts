import { projectProgress } from "../projects/progress.ts";
import { conversionPlan, convertManuscript } from "../manuscript/convert.ts";
import { OperationError } from "../errors.ts";
import { tr } from "../../core/i18n.ts";
import { z } from "zod/v4";
import { ChangeInputSchema, ChangeSetSchema, ChangeSummarySchema, summarizeChange } from "../../core/manuscript.ts";
import { ProjectSchema } from "../../core/records.ts";
import { operation, type CallContext } from "../catalogue.ts";
import type { Engine } from "../engine.ts";
import { CommentSchema, addComments, readComments, setDisposition } from "../manuscript/comments.ts";
import path from "node:path";
import fs from "node:fs/promises";
import { digest } from "../kernel/files.ts";
import { genreIds, partRoleNames, startOfKind } from "../../core/genres.ts";
import { DatasetVersionSchema, datasetNote, datasetVersions, readDataset, registerDataset, registerLink, selectDataset } from "../projects/datasets.ts";
import { projectCard, projectSummary } from "../projects/summary.ts";
import { OutsideRecordSchema, checkOutside, currentOutside, forgetOutside, outsideFiles, outsideRecords, registerOutside, relocateOutside, type OutsideGuards } from "../projects/outside.ts";
import { isLiveData } from "../engine.ts";
import { manuscriptReading } from "../manuscript/reading.ts";

const op = operation<Engine, any, any>;

/** What a registration outside the vault may not be inside of or contain: Scholay's data, the library and the other projects. */
const outsideGuards = (engine: Engine, root: string): OutsideGuards => ({
  protected: [engine.dataDir, engine.library.root, ...engine.projects.list().map((p) => p.root).filter((r) => r !== root)],
  isLive: isLiveData,
});
const outsideNote =
  "Data outside the vault is read, never copied or written. A quick check compares sizes and times and reads only files that differ; a full check reads every file.";

const ConversionSchema = z.object({
  projectId: z.string(),
  entry: z.string(),
  macros: z.record(z.string(), z.unknown()),
  chapters: z.array(
    z.object({
      latex: z.string(),
      markdown: z.string(),
      bytes: z.number(),
      headings: z.number(),
      paragraphs: z.number(),
      notes: z.number(),
      comments: z.number(),
      citations: z.number(),
      spans: z.number(),
      rawBlocks: z.number(),
      rawInlines: z.number(),
      keptCommands: z.number(),
      differences: z.array(z.object({ original: z.string().nullable(), generated: z.string().nullable() })),
    }),
  ),
  same: z.boolean(),
  citations: z.object({ works: z.number(), same: z.boolean(), differing: z.array(z.object({ key: z.string(), before: z.number().nullable(), after: z.number().nullable() })) }),
  openProposals: z.number(),
  converted: z.object({ changeId: z.string(), at: z.number() }).optional(),
});
const CitationReportSchema = z.object({
  basis: z.enum(["citations", "reference-list"]),
  manuscript: z.string().nullable(),
  format: z.enum(["markdown", "latex"]).nullable(),
  inText: z.number().optional(),
  note: z.string().optional(),
  cited: z.array(
    z.object({
      key: z.string(),
      text: z.string(),
      uses: z.number().optional(),
      itemId: z.string(),
      title: z.string(),
      role: z.string().nullable(),
      inScope: z.boolean(),
      confidence: z.enum(["sure", "likely", "chosen"]),
      by: z.enum(["doi", "key", "title", "line", "choice", "project"]),
      noFile: z.boolean(),
    }),
  ),
  missing: z.array(z.object({ key: z.string(), text: z.string(), uses: z.number().optional(), hasEntry: z.boolean() })),
  uncited: z.array(z.object({ itemId: z.string(), title: z.string(), role: z.string().nullable(), holdsFile: z.boolean() })),
});
const CitationMapSchema = z.object({
  manuscript: z.string().nullable(),
  basis: z.enum(["citations", "reference-list"]),
  note: z.string().optional(),
  rowId: z.string().optional(),
  chapters: z.array(
    z.object({
      path: z.string(),
      title: z.string(),
      kept: z.boolean(),
      sentences: z.array(z.object({ id: z.string(), text: z.string(), keys: z.array(z.string()), fresh: z.boolean().optional() })),
    }),
  ),
  sources: z.array(
    z.object({ key: z.string(), title: z.string(), reference: z.string(), itemId: z.string().nullable(), inScope: z.boolean(), confident: z.boolean(), uses: z.number(), fresh: z.boolean().optional() }),
  ),
  uncited: z.array(z.object({ itemId: z.string(), title: z.string() })),
  since: z.object({ rowId: z.string(), dropped: z.array(z.object({ key: z.string(), title: z.string() })) }).optional(),
});
const projectId = z.string();
/** Files of a change set by path, each whole or by the numbers of its hunks. */
const Selection = z.array(z.object({ path: z.string().min(1).max(4096), hunks: z.array(z.number().int().min(0)).max(500).optional() })).max(30);
const via = (ctx: CallContext<Engine>) => (ctx.caller === "agent" ? ("assistant" as const) : ("app" as const));
const Held = z.object({
  id: z.string(),
  path: z.string(),
  recorded: z.string(),
  found: z.string(),
  jobId: z.string().optional(),
  protected: z.boolean(),
  at: z.number(),
});

export const projectOperations = [
  op({
    name: "projects.create",
    class: "act",
    summary:
      "Make a new project: a folder with the fixed skeleton (manuscript, notes, figures, data, releases), one Markdown chapter (or the parts its genre starts with, such as a patent's claims, description and abstract), and Scholay installed in its vault. Its genre (thesis, paper, patent or general, the default) decides its parts and default purposes.",
    input: z.object({ name: z.string().min(1), folder: z.string().optional(), chapterTitle: z.string().optional(), genre: z.enum(genreIds).optional(), kind: z.string().min(1).max(63).optional() }),
    output: ProjectSchema,
    effects: ["project"],
    policy: "confirm",
    host: [],
    run: async ({ engine }, input) => {
      // A genre may name the parts its manuscript starts with (a patent's claims, description and abstract).
      // A genre with kinds (a patent's invention, utility model, design) takes one, the first unless named.
      const profile = input.genre ? await engine.genres.profile(input.genre) : undefined;
      if (input.kind && !profile?.kinds?.some((k) => k.id === input.kind)) throw new OperationError("invalid_input", tr("The genre has no kind {kind}"), { kind: input.kind });
      const kind = profile?.kinds ? (input.kind ?? profile.kinds[0].id) : undefined;
      const starts = profile ? startOfKind(profile, kind)?.map((role) => ({ role, title: tr(partRoleNames[role] ?? role) })) : undefined;
      const p = await engine.projects.create({ ...input, ...(kind ? { kind } : {}), ...(starts?.length ? { starts } : {}) });
      await engine.manuscripts.fixedPoint(p.id);
      return p;
    },
  }),
  op({
    name: "projects.open",
    class: "act",
    summary: "Open a project's folder as a vault in Obsidian.",
    input: z.object({ projectId }),
    output: z.object({ ok: z.literal(true) }),
    effects: [],
    policy: "never",
    host: ["openVault"],
    run: async ({ engine, host }, { projectId }) => {
      const { project } = await engine.projects.open(projectId);
      await engine.projects.installPlugin(project.root);
      await host.request("openVault", { path: project.root });
      return { ok: true as const };
    },
  }),
  op({
    name: "projects.hide",
    class: "edit",
    summary: "Hide a project from the list, or show it again. Nothing in its folder changes.",
    input: z.object({ projectId, hidden: z.boolean() }),
    output: z.object({ ok: z.literal(true) }),
    effects: ["project"],
    policy: "never",
    host: [],
    run: ({ engine }, { projectId, hidden }) => {
      engine.projects.hide(projectId, hidden);
      return { ok: true as const };
    },
  }),
  op({
    name: "projects.setKind",
    class: "edit",
    summary:
      "Say what kind of work a project is: a thesis, a paper or an analysis. It sets the project's icon and its genre (thesis, or paper for a paper or an analysis), which decides its default purposes; no manuscript file changes.",
    input: z.object({ projectId, kind: z.enum(["thesis", "paper", "analysis"]) }),
    output: z.object({ ok: z.literal(true) }),
    effects: ["project"],
    policy: "free",
    host: [],
    run: async ({ engine }, { projectId, kind }) => {
      await engine.projects.setKind(projectId, kind, async (root, rel) => {
        await engine.manuscripts.gate.record(root, [{ path: rel, digest: digest(await fs.readFile(path.join(root, rel))) }]);
      });
      return { ok: true as const };
    },
  }),
  op({
    name: "projects.cards",
    class: "query",
    summary:
      "Every project with what its card shows: its kind and genre, its manuscript's title, when a version was last recorded, how many works the manuscript cites (found or not), how many data files are registered, how many versions and open proposals it has. A number that could not be read is null.",
    input: z.object({}),
    output: z.array(
      ProjectSchema.extend({
        links: z.number(),
        genre: z.string().nullable(),
        title: z.string().nullable(),
        lastChangedAt: z.number().nullable(),
        cited: z.number().nullable(),
        missing: z.number().nullable(),
        datasets: z.number().nullable(),
        versions: z.number().nullable(),
        proposals: z.number().nullable(),
      }),
    ),
    effects: [],
    policy: "free",
    host: [],
    run: async ({ engine }) => {
      const cards = [];
      for (const p of engine.store.projects()) cards.push(await projectCard(engine, p));
      return cards.sort((a, b) => a.name.localeCompare(b.name));
    },
  }),
  op({
    name: "project.summary",
    class: "query",
    summary:
      "The project's main view (contents, works, progress): its card's numbers; each manuscript with its parts, their roles and words, whether each was changed by hand since the last version and how many places use Obsidian syntax a build does not read, whether the whole text exists, companions out of date; each purpose's latest build and whether it is older than the text, the deliveries; the occasions in date order with what went out and came back, and the next thing due; proposals, comments, and what is held or running.",
    input: z.object({ projectId }),
    output: z.record(z.string(), z.unknown()),
    effects: [],
    policy: "free",
    host: [],
    run: ({ engine }, { projectId }) => projectSummary(engine, projectId),
  }),
  op({
    name: "manuscript.reading",
    class: "query",
    summary:
      "The whole text for reading: each chapter of a Markdown manuscript with its raw LaTeX turned into what it stands for (figures with captions, the abstract's heading and keywords, tables) and each citation a mark with the number of the work it cites, and the works cited, once each in the order first cited, with their words from the library's record or the bibliography entry. Reads only.",
    input: z.object({ projectId }),
    output: z.record(z.string(), z.unknown()),
    effects: [],
    policy: "free",
    host: [],
    run: ({ engine }, { projectId }) => manuscriptReading(engine, projectId),
  }),
  op({
    name: "manuscript.addChapter",
    class: "act",
    summary:
      "Add a chapter, or a part with its role (a patent's claims, an appendix), at the end of a Markdown manuscript (the main one unless a companion is named), with its title as heading: one recorded version. The roles a part may take are its genre's. Refused where the manuscript is typeset in its own LaTeX.",
    input: z.object({ projectId, title: z.string().min(1).max(200), manuscriptId: z.string().optional(), role: z.string().max(60).optional() }),
    output: z.object({ path: z.string(), changeId: z.string(), role: z.string().optional() }),
    effects: ["version"],
    policy: "confirm",
    host: [],
    run: async ({ engine }, { projectId, title, manuscriptId, role }) => {
      const { config } = await engine.projects.open(projectId);
      const kind = config.manuscripts.find((m) => (manuscriptId ? m.id === manuscriptId : m.role === "main"))?.role ?? "main";
      const profile = await engine.genres.profile(config.genre).catch(() => null);
      const roles = profile?.manuscripts.find((m) => m.role === kind)?.parts;
      return engine.manuscripts.addChapter(projectId, title, { manuscriptId, role, roles });
    },
  }),
  op({
    name: "manuscripts.list",
    class: "query",
    summary:
      "The project's manuscripts (writing model, 4.1): the main one and its companions (slides for a meeting, a proposal report, a reply), each with its role, format (Markdown, LaTeX or a single file), title, number of parts, whether its parts are read in order, and for a companion the version of the project it was written against and how many recorded versions of the main manuscript came after it (outdated).",
    input: z.object({ projectId }),
    output: z.array(z.record(z.string(), z.unknown())),
    effects: [],
    policy: "free",
    host: [],
    run: async ({ engine }, { projectId }) => {
      const { config } = await engine.projects.open(projectId);
      const profile = await engine.genres.profile(config.genre).catch(() => null);
      // Whether its parts are read in order, as its genre says: only then is there a whole text.
      return (await engine.manuscripts.manuscripts(projectId)).map((m) => ({ ...m, ordered: profile?.manuscripts.find((x) => x.role === m.role)?.ordered ?? true }));
    },
  }),
  op({
    name: "manuscripts.add",
    class: "act",
    summary:
      "Add a companion manuscript, anchored to the project's latest version: a new Markdown manuscript with one part (one recorded version), or a file already in the project, such as a PPTX made in PowerPoint, versioned from now on by its digest. Nothing of the main manuscript changes.",
    input: z.object({ projectId, title: z.string().min(1).max(200), format: z.enum(["markdown", "file"]), file: z.string().max(4096).optional() }),
    output: z.record(z.string(), z.unknown()),
    effects: ["version", "project"],
    policy: "confirm",
    host: [],
    run: ({ engine }, { projectId, ...input }) => engine.manuscripts.addCompanion(projectId, input),
  }),
  op({
    name: "manuscripts.anchor",
    class: "act",
    summary:
      "Anchor a companion manuscript to the project's latest version, once it has been brought up to date with the main manuscript: it is no longer shown out of date. The configuration's change is told to the gate.",
    input: z.object({ projectId, manuscriptId: z.string() }),
    output: z.record(z.string(), z.unknown()),
    effects: ["project"],
    policy: "confirm",
    host: [],
    ask: (_engine, { manuscriptId }) => ({ text: /* i18n */ "Mark this companion as up to date with the latest version", items: [manuscriptId] }),
    run: ({ engine }, { projectId, manuscriptId }) => engine.manuscripts.anchor(projectId, manuscriptId),
  }),
  op({
    name: "genres.list",
    class: "query",
    summary: "The genres a project can have (thesis, paper, patent, general): each profile's parts, default purposes, literature roles and kinds of occasion.",
    input: z.object({}),
    output: z.array(z.record(z.string(), z.unknown())),
    effects: [],
    policy: "free",
    host: [],
    run: ({ engine }) => engine.genres.list(),
  }),
  op({
    name: "purposes.list",
    class: "query",
    summary:
      "The project's purposes: each output named by what it is for (PDF, editable copy, review copy…), with the manuscript and parts it takes, its formats and template, and its latest build: whether its files are kept, whether it is older than the text, and whether it can be rebuilt. A build started with formats counts for a purpose of the main manuscript that names nothing but formats the build made, once it is a candidate or delivered, or failed with exactly those formats; a stopped or interrupted one never counts. It never counts for a purpose that names parts, a template, an exporter, a school's formatting, a comparison with what was handed over or another manuscript, nor while the main manuscript lists parts with roles. They are the genre's defaults, or the project's own purposes.yaml, a file of the manuscript whose changes are recorded versions.",
    input: z.object({ projectId }),
    output: z.object({ genre: z.string(), source: z.enum(["profile", "project"]), purposes: z.array(z.record(z.string(), z.unknown())) }),
    effects: [],
    policy: "free",
    host: [],
    run: async ({ engine }, { projectId }) => {
      const listed = await engine.genres.purposes(projectId);
      const latest = await engine.outputs.latestByPurpose(projectId, listed.purposes);
      return { ...listed, purposes: listed.purposes.map((p) => ({ ...p, latest: latest[p.id] ?? null })) };
    },
  }),
  op({
    name: "projects.at",
    class: "query",
    summary: "The project whose folder this is, if any.",
    input: z.object({ root: z.string() }),
    output: ProjectSchema.nullable(),
    effects: [],
    policy: "free",
    host: [],
    run: ({ engine }, { root }) => engine.projects.list().find((p) => p.root === root) ?? null,
  }),
  op({
    name: "project.progress",
    class: "query",
    summary:
      "How far the project is, derived from its records: words per chapter, figures and tables, citations and how many lead to a page that a person's check makes ready to quote, works cited against works in scope, comments with nothing done about them, and the last build of each format with whether the text has changed since.",
    input: z.object({ projectId }),
    output: z.record(z.string(), z.unknown()),
    effects: [],
    policy: "free",
    host: [],
    run: ({ engine }, { projectId }) => projectProgress(engine, projectId),
  }),
  op({
    name: "project.writable",
    class: "query",
    summary: "Whether an ordinary write may change a file of the project, or it is protected.",
    input: z.object({ projectId, path: z.string() }),
    output: z.object({ writable: z.boolean() }),
    effects: [],
    policy: "free",
    host: [],
    run: async ({ engine }, { projectId, path: rel }) => ({ writable: await engine.manuscripts.writable(projectId, rel) }),
  }),
  op({
    name: "project.files",
    class: "query",
    summary: "One page of one folder of the project (never a recursive scan): its files and folders. Hidden entries are left out.",
    input: z.object({ projectId, dir: z.string().default(""), page: z.number().int().min(1).default(1) }),
    output: z.object({
      dir: z.string(),
      page: z.number(),
      total: z.number(),
      more: z.boolean(),
      entries: z.array(z.object({ name: z.string(), path: z.string(), kind: z.enum(["file", "folder"]) })),
    }),
    effects: [],
    policy: "free",
    host: [],
    run: ({ engine }, { projectId, dir, page }) => engine.projects.files(projectId, dir, page),
  }),
  op({
    name: "project.readFile",
    class: "query",
    summary: "A text file of the project by lines: from a line (1 is the first), up to 400 lines.",
    input: z.object({ projectId, path: z.string(), from: z.number().int().min(1).default(1), lines: z.number().int().min(1).max(2000).default(400) }),
    output: z.object({ path: z.string(), from: z.number(), lines: z.string(), total: z.number(), more: z.boolean() }),
    effects: [],
    policy: "free",
    host: [],
    run: ({ engine }, { projectId, path, from, lines }) => engine.projects.readFile(projectId, path, from, lines),
  }),
  op({
    name: "manuscript.overview",
    class: "query",
    summary:
      "The manuscript at a glance: its chapters with titles and word counts, versions, open proposals, changes held at the gate, and whether a job runs.",
    input: z.object({ projectId }),
    output: z.object({
      projectId: z.string(),
      title: z.string(),
      format: z.enum(["markdown", "latex"]),
      chapters: z.array(z.object({ path: z.string(), role: z.string(), title: z.string(), words: z.number(), missing: z.boolean().optional(), version: z.string() })),
      words: z.number(),
      versions: z.number(),
      lastVersionAt: z.number().nullable(),
      outsideNow: z.boolean(),
      proposals: z.number(),
      staleProposals: z.number(),
      outsidePaths: z.array(z.string()),
      held: z.array(Held),
      job: z.string().nullable(),
    }),
    effects: [],
    policy: "free",
    host: [],
    run: ({ engine }, { projectId }) => engine.manuscripts.overview(projectId),
  }),
  op({
    name: "manuscript.chapter",
    class: "query",
    summary: "One chapter with its anchors: a stable id for each heading, paragraph and source block.",
    input: z.object({ projectId, path: z.string() }),
    output: z.object({
      path: z.string(),
      title: z.string(),
      version: z.string(),
      text: z.string(),
      anchors: z.array(z.record(z.string(), z.unknown())),
    }),
    effects: [],
    policy: "free",
    host: [],
    run: ({ engine }, { projectId, path }) => engine.manuscripts.chapter(projectId, path),
  }),
  op({
    name: "manuscript.history",
    class: "query",
    summary:
      "The history read from the records, newest first: open proposals, numbered versions, edits found outside Scholay, and the starting text.",
    input: z.object({ projectId }),
    output: z.array(z.record(z.string(), z.unknown())),
    effects: [],
    policy: "free",
    host: [],
    run: ({ engine }, { projectId }) => engine.manuscripts.history(projectId),
  }),
  op({
    name: "manuscript.versionText",
    class: "query",
    summary: "One file as it stood at a row of the history; no text when that moment's text was not kept.",
    input: z.object({ projectId, rowId: z.string(), path: z.string() }),
    output: z.record(z.string(), z.unknown()),
    effects: [],
    policy: "free",
    host: [],
    run: ({ engine }, { projectId, rowId, path }) => engine.manuscripts.versionText(projectId, rowId, path),
  }),
  op({
    name: "manuscript.propose",
    class: "edit",
    summary:
      "Propose a change: each edit names a file, its current digest, the exact original text and the revised text. A change may bring figures with it (files: a file of a candidate folder of this project, to a new place under figures/), written together with the text. Nothing is written until it is accepted. Answers with the change summed up, without its texts: its id, status and turn, and for each file the version a further edit names, how many places change and how many characters (manuscript.proposal reads the texts).",
    input: z.object({ projectId, change: ChangeInputSchema }),
    output: ChangeSummarySchema,
    effects: ["proposal"],
    policy: "free",
    host: [],
    run: async (ctx, { projectId, change }) =>
      summarizeChange(await ctx.engine.manuscripts.propose(projectId, change, ctx.caller === "agent" ? "ai" : "manual"), digest),
  }),
  op({
    name: "manuscript.proposal",
    class: "query",
    summary:
      "One proposal as recorded: its reason, evidence, status and each edit's original and revised text. A turn's change set holds each file whole; with a path, only that file's edits.",
    input: z.object({ projectId, changeId: z.string(), path: z.string().min(1).max(4096).optional() }),
    output: ChangeSetSchema,
    effects: [],
    policy: "free",
    host: [],
    run: ({ engine }, { projectId, changeId, path }) => engine.manuscripts.proposal(projectId, changeId, path),
  }),
  op({
    name: "manuscript.preview",
    class: "query",
    summary: "Each file, whole, as an open proposal would leave it; with a path, only that file.",
    input: z.object({ projectId, changeId: z.string(), path: z.string().min(1).max(4096).optional() }),
    output: z.array(z.object({ path: z.string(), after: z.string() })),
    effects: [],
    policy: "free",
    host: [],
    run: ({ engine }, { projectId, changeId, path }) => engine.manuscripts.preview(projectId, changeId, path),
  }),
  op({
    name: "manuscript.accept",
    class: "edit",
    summary:
      "Accept a proposal: written whole or not at all, after the person's own writing is taken in. Refused while a change is held at the gate. Answers with the change summed up, as a proposal does: accepted, with each file's version as written, or a conflict, with why nothing was written.",
    input: z.object({ projectId, changeId: z.string() }),
    output: ChangeSummarySchema,
    effects: ["version"],
    policy: "confirm",
    host: [],
    ask: async (engine, { projectId, changeId }) => {
      const c = await engine.manuscripts.proposal(projectId, changeId);
      // Every file the acceptance writes: those its text changes, and those it brings (a figure, put in place first).
      const items = [...new Set([...c.edits.map((e) => e.path), ...(c.files ?? []).map((f) => f.path)])];
      return { text: /* i18n */ "Write this proposal into the manuscript as a version: {title}", vars: { title: c.title || c.reason.slice(0, 120) || changeId }, items };
    },
    run: async (ctx, { projectId, changeId }) => summarizeChange(await ctx.engine.manuscripts.decide(projectId, changeId, "accept", via(ctx)), digest),
  }),
  op({
    name: "files.read",
    class: "query",
    summary:
      "Read a text file of the project as the assistant's running turn has it: with the turn's own changes in it, or as it stands when the turn has not changed it.",
    input: z.object({ projectId, path: z.string().min(1).max(4096) }),
    output: z.object({ path: z.string(), text: z.string(), staged: z.boolean() }),
    effects: [],
    policy: "free",
    host: [],
    run: (ctx, { projectId, path }) => ctx.engine.manuscripts.readForTurn(projectId, path),
  }),
  op({
    name: "files.write",
    class: "edit",
    summary:
      "Write a text file of the project (a chapter, manuscript.yaml, notes, the template's LaTeX, a bibliography): its whole new text goes into the running turn's change set, not into the project. The person accepts or rejects it afterwards, by file or by hunk.",
    input: z.object({ projectId, path: z.string().min(1).max(4096), text: z.string().max(2_000_000) }),
    output: z.object({ id: z.string().nullable(), path: z.string(), files: z.number() }),
    effects: ["changes"],
    policy: "free",
    host: [],
    run: async (ctx, { projectId, path, text }) => {
      const c = await ctx.engine.manuscripts.stage(projectId, path, text);
      return { id: c?.id ?? null, path, files: c?.edits.length ?? 0 };
    },
  }),
  op({
    name: "files.edit",
    class: "edit",
    summary:
      "Replace an exact text, found once, in a text file of the project as the running turn has it; the result goes into the turn's change set, not into the project.",
    input: z.object({ projectId, path: z.string().min(1).max(4096), old: z.string().min(1).max(2_000_000), new: z.string().max(2_000_000) }),
    output: z.object({ id: z.string().nullable(), path: z.string(), files: z.number() }),
    effects: ["changes"],
    policy: "free",
    host: [],
    run: async (ctx, input) => {
      const c = await ctx.engine.manuscripts.stageEdit(input.projectId, input.path, input.old, input.new);
      return { id: c?.id ?? null, path: input.path, files: c?.edits.length ?? 0 };
    },
  }),
  op({
    name: "changes.review",
    class: "query",
    summary:
      "A change set by file and hunk: each file's lines removed and added, and whether it still stands as the set found it (or changed since, and whether the hunks still find their place).",
    input: z.object({ projectId, changeId: z.string() }),
    output: z.record(z.string(), z.unknown()),
    effects: [],
    policy: "free",
    host: [],
    run: (ctx, { projectId, changeId }) => ctx.engine.manuscripts.review(projectId, changeId),
  }),
  op({
    name: "changes.accept",
    class: "edit",
    summary:
      "Accept a change set, or the files and hunks named: written through the journal as a version, placed in the files as they stand now. What is not named stays open.",
    input: z.object({ projectId, changeId: z.string(), files: Selection.optional() }),
    output: z.object({ accepted: z.string().nullable(), left: z.string().nullable() }),
    effects: ["version"],
    policy: "confirm",
    host: [],
    run: (ctx, { projectId, changeId, files }) => ctx.engine.manuscripts.settle(projectId, changeId, "accept", files, via(ctx)),
  }),
  op({
    name: "changes.revise",
    class: "edit",
    summary:
      "Rewrite one hunk of an open change set before deciding on it: the lines it adds replaced by the text given. Named by the file, its version as reviewed and the hunk's number; refused while the turn that gathers the set runs. Nothing is written to the project.",
    input: z.object({ projectId, changeId: z.string(), path: z.string().min(1).max(4096), version: z.string().length(64), hunk: z.number().int().min(0), text: z.string().max(2_000_000) }),
    output: z.object({ left: z.string().nullable() }),
    effects: ["proposal"],
    policy: "free",
    host: [],
    run: (ctx, { projectId, changeId, ...input }) => ctx.engine.manuscripts.amend(projectId, changeId, input, via(ctx)),
  }),
  op({
    name: "changes.reject",
    class: "edit",
    summary: "Reject a change set, or the files and hunks named: taken out of it; nothing is written. What is not named stays open.",
    input: z.object({ projectId, changeId: z.string(), files: Selection.optional() }),
    output: z.object({ accepted: z.string().nullable(), left: z.string().nullable() }),
    effects: ["proposal"],
    policy: "free",
    host: [],
    run: (ctx, { projectId, changeId, files }) => ctx.engine.manuscripts.settle(projectId, changeId, "reject", files, via(ctx)),
  }),
  op({
    name: "manuscript.discard",
    class: "edit",
    summary: "Turn a proposal down. Nothing was written, so nothing is kept. Answers with the change summed up, as discarded.",
    input: z.object({ projectId, changeId: z.string() }),
    output: ChangeSummarySchema,
    effects: ["proposal"],
    policy: "free",
    host: [],
    run: async (ctx, { projectId, changeId }) => summarizeChange(await ctx.engine.manuscripts.decide(projectId, changeId, "reject", via(ctx)), digest, true),
  }),
  op({
    name: "manuscript.write",
    class: "edit",
    summary:
      "Save the person's own writing of one chapter from a shell's editor: its whole text, against the version (digest) the editor started from. Written through the journal with a digest-checked write, as a version recorded as written by hand (acceptedVia hand, as writing found in the vault is), never as an accepted proposal. What the person wrote elsewhere since the last version is taken in first. Refused when the chapter changed since the editor opened it (a conflict whose detail carries the version it is now), when a proposal waits on the chapter, when a job holds the project, and while a change is held at the gate. A text the chapter already has writes nothing.",
    input: z.object({ projectId, path: z.string().min(1).max(4096), version: z.string().length(64), text: z.string().max(5_000_000), title: z.string().max(500).optional() }),
    output: z.object({ path: z.string(), changeId: z.string().nullable(), version: z.string(), written: z.boolean() }),
    effects: ["version"],
    policy: "never",
    host: [],
    run: ({ engine }, { projectId, ...input }) => engine.manuscripts.write(projectId, input),
  }),
  op({
    name: "manuscript.record",
    class: "act",
    summary:
      "A fixed point now: what was written by hand since the last version becomes a version; a change made during a job or to a protected file is held.",
    input: z.object({ projectId }),
    output: z.object({ adopted: ChangeSetSchema.nullable(), held: z.array(Held), waiting: z.array(Held) }),
    effects: ["version"],
    policy: "free",
    host: [],
    run: ({ engine }, { projectId }) => engine.manuscripts.fixedPoint(projectId),
  }),
  op({
    name: "manuscript.conversion",
    class: "query",
    summary:
      "What converting a LaTeX manuscript to Markdown chapters would do: each chapter is converted, written back as LaTeX, and compared with the chapter it came from. Lists, chapter by chapter, what becomes Markdown, what stays LaTeX, and any paragraph that would not come back as it was. Writes nothing in the project.",
    input: z.object({ projectId }),
    output: ConversionSchema,
    effects: [],
    policy: "never",
    host: [],
    run: ({ engine }, { projectId }) => conversionPlan(engine, projectId),
  }),
  op({
    name: "manuscript.convert",
    class: "act",
    summary:
      "Convert a LaTeX manuscript to Markdown chapters, as one recorded version. Refused unless every chapter comes back as the LaTeX it was, while a job runs, and while a change is held. The LaTeX chapters stay in place, protected; builds write the Markdown back as them.",
    input: z.object({ projectId, confirmed: z.boolean().optional() }),
    output: ConversionSchema,
    effects: ["version", "configuration"],
    policy: "never",
    host: ["confirm"],
    run: async ({ engine, host }, { projectId, confirmed }) => {
      if (!confirmed) {
        if (!host.has("confirm")) throw new OperationError("refused", tr("Converting a manuscript needs a person's confirmation"));
        const yes = await host.request<boolean>("confirm", {
          message: tr("Convert this manuscript's LaTeX chapters to Markdown? It is recorded as one version; the LaTeX chapters stay in place, protected."),
        });
        if (!yes) throw new OperationError("cancelled", tr("Not converted"));
      }
      return convertManuscript(engine, projectId);
    },
  }),
  op({
    name: "gate.keep",
    class: "edit",
    summary: "Keep a held change as a version, recorded as made outside Scholay during that job.",
    input: z.object({ projectId, heldId: z.string() }),
    output: ChangeSetSchema.nullable(),
    effects: ["version"],
    policy: "never",
    host: [],
    run: ({ engine }, { projectId, heldId }) => engine.manuscripts.keepHeld(projectId, heldId),
  }),
  op({
    name: "gate.undo",
    class: "edit",
    summary: "Put a held file back as it was recorded. The outside text is kept beside the records first.",
    input: z.object({ projectId, heldId: z.string() }),
    output: z.object({ path: z.string(), savedAs: z.string() }),
    effects: ["file"],
    policy: "never",
    host: [],
    run: ({ engine }, { projectId, heldId }) => engine.manuscripts.undoHeld(projectId, heldId),
  }),

  op({
    name: "citations.list",
    class: "query",
    summary:
      "Every citation in the manuscript, in order, resolved: the record its key stands for, the file, the PDF page its locator points to after the file's page offset, and the sentence it sits in.",
    input: z.object({ projectId }),
    output: z.array(z.record(z.string(), z.unknown())),
    effects: [],
    policy: "free",
    host: [],
    run: ({ engine }, { projectId }) => engine.citations.list(projectId),
  }),
  op({
    name: "citations.at",
    class: "query",
    summary: "One citation by key and locator: its record, the page as read, and the slices on that page with whether a check on each holds.",
    input: z.object({ projectId, key: z.string(), locator: z.string().default("") }),
    output: z.object({ citation: z.record(z.string(), z.unknown()), page: z.record(z.string(), z.unknown()).nullable() }),
    effects: [],
    policy: "free",
    host: [],
    run: ({ engine }, { projectId, key, locator }) => engine.citations.at(projectId, key, locator),
  }),
  op({
    name: "citations.candidates",
    class: "query",
    summary: "Records to cite, by key, title, author or year: the project's scope first, then the library.",
    input: z.object({ projectId: z.string().nullable(), query: z.string(), limit: z.number().int().min(1).max(100).optional() }),
    output: z.array(z.object({ itemId: z.string(), citekey: z.string(), title: z.string(), authors: z.string(), year: z.string(), inScope: z.boolean(), hasPdf: z.boolean() })),
    effects: [],
    policy: "free",
    host: [],
    run: ({ engine }, { projectId, query, limit }) => engine.citations.candidates(projectId, query, limit),
  }),
  op({
    name: "citations.check",
    class: "query",
    summary:
      "The citation check: what the manuscript cites against what the project draws on, in three lists. cited: found in the library (with its role, whether it is in scope, how it was matched, and whether the record holds a file). missing: cited with no record. uncited: in scope but not cited. Changes nothing.",
    input: z.object({ projectId }),
    output: CitationReportSchema,
    effects: [],
    policy: "free",
    host: [],
    run: ({ engine }, { projectId }) => engine.citations.check(projectId),
  }),
  op({
    name: "citations.choose",
    class: "edit",
    summary: "The person's own pairing of a reference with a record, remembered for this project: a record, none of the library's (itemId null), or the choice taken back (clear).",
    input: z.object({ projectId, key: z.string(), itemId: z.string().nullable().optional(), clear: z.boolean().optional() }),
    output: z.object({ key: z.string(), itemId: z.string().nullable(), chosen: z.boolean() }),
    effects: ["pairing"],
    policy: "never",
    host: [],
    run: ({ engine }, { projectId, key, itemId, clear }) => engine.citations.choose(projectId, key, clear ? undefined : (itemId ?? null)),
  }),
  op({
    name: "citations.apply",
    class: "act",
    summary:
      "Apply choices from the citation check to the project's scope: cite sets the role cited (drawing the record in if needed), consulted sets consulted (read, not cited), toCite sets to cite (chosen, not yet in the text), release lets the project go of a record. `background` is the earlier name of consulted. No record or file is deleted; a record whose file sits in the project folder is kept. Returns undo tokens.",
    input: z.object({ projectId, cite: z.array(z.string()).default([]), consulted: z.array(z.string()).default([]), background: z.array(z.string()).default([]), toCite: z.array(z.string()).default([]), release: z.array(z.string()).default([]) }),
    output: z.object({ cited: z.number(), consulted: z.number(), toCite: z.number(), released: z.number(), kept: z.number(), undo: z.array(z.string()) }),
    effects: ["link"],
    policy: "confirm",
    host: [],
    ask: (engine, { cite, consulted, background, toCite, release }) => ({
      text: /* i18n */ "Apply choices from the citation check to this project's scope",
      items: [
        ...cite.map((id: string) => `cited: ${engine.store.item(id)?.title || id}`),
        ...[...consulted, ...background].map((id: string) => `consulted: ${engine.store.item(id)?.title || id}`),
        ...toCite.map((id: string) => `to cite: ${engine.store.item(id)?.title || id}`),
        ...release.map((id: string) => `released: ${engine.store.item(id)?.title || id}`),
      ],
    }),
    run: ({ engine }, { projectId, cite, consulted, background, toCite, release }) => engine.citations.apply(projectId, { cite, consulted: [...consulted, ...background], toCite, release }),
  }),
  op({
    name: "citations.addRecords",
    class: "edit",
    summary:
      "Make a library record for cited works that have none, from their bibliography entries: a reference without a file, each field marked as coming from the bibliography, drawn into the project as cited. All missing works, or only the keys named; a key named may be one the text does not cite yet, so that a work is in the library before it is cited. Returns what was made, what was skipped and why, and undo tokens.",
    input: z.object({ projectId, keys: z.array(z.string()).optional() }),
    output: z.object({
      made: z.array(z.object({ itemId: z.string(), key: z.string(), title: z.string() })),
      alreadyThere: z.array(z.object({ itemId: z.string(), title: z.string() })),
      skipped: z.array(z.object({ key: z.string(), reason: z.string() })),
      undo: z.array(z.string()),
    }),
    effects: ["item", "link"],
    policy: "confirm",
    host: [],
    ask: (_engine, { keys }) =>
      keys?.length
        ? { text: /* i18n */ "Make library records for these works from their bibliography entries", items: keys.map((k: string) => `@${k}`) }
        : { text: /* i18n */ "Make library records for every cited work the library lacks, from their bibliography entries" },
    run: ({ engine }, { projectId, keys }) => engine.citations.addRecords(projectId, keys),
  }),
  op({
    name: "citations.map",
    class: "query",
    summary:
      "The citation map: which sentence of which chapter cites which work, and whether each work is in the project, in the library only, or unknown to it. Of the text on disk, or of one row of the history (rowId from manuscript.history), then compared with the row before: new or reworded citing sentences, newly cited works, works no longer cited.",
    input: z.object({ projectId, rowId: z.string().optional() }),
    output: CitationMapSchema,
    effects: [],
    policy: "free",
    host: [],
    run: ({ engine }, { projectId, rowId }) => engine.citations.map(projectId, rowId),
  }),
  op({
    name: "template.inspect",
    class: "query",
    summary:
      "Inspect the manuscript's template by its sources, without interpreting TeX: whole layout declarations with file and line, documented parameters, the manuscript's own settings and the template's defaults, the citation mode (footnotes, numeric, author-date or unknown) and known conflicts. Documented values and declarations are not proof of the built layout; PDF and Word are checked separately.",
    input: z.object({ projectId }),
    output: z.object({
      format: z.enum(["latex", "markdown"]),
      entry: z.string().optional(),
      template: z.string().optional(),
      templateVersion: z.string().optional(),
      wordEngine: z.enum(["native-thesis", "pandoc"]),
      citationMode: z.enum(["footnotes", "numeric", "author-date", "unknown"]),
      parameters: z.array(z.object({ group: z.enum(["declarations", "documented", "manuscript", "defaults"]), name: z.string(), value: z.string(), source: z.string(), line: z.number().optional() })),
      sources: z.array(z.object({ path: z.string(), role: z.string(), version: z.string(), bytes: z.number() })),
      issues: z.array(z.object({ message: z.string(), text: z.string(), vars: z.record(z.string(), z.string()).optional() })),
    }),
    effects: [],
    policy: "free",
    host: [],
    run: async ({ engine }, { projectId }) => {
      const { project, config } = await engine.projects.open(projectId);
      return engine.template.inspect(project.root, config, (await engine.manuscripts.chapters(projectId)).map((c) => c.path));
    },
  }),
  op({
    name: "template.source",
    class: "query",
    summary: "The text of one source the template inspection lists, by its path there, a page of lines at a time.",
    input: z.object({ projectId, path: z.string(), from: z.number().int().min(1).optional(), lines: z.number().int().min(1).max(2000).optional() }),
    output: z.object({ path: z.string(), version: z.string(), from: z.number(), lines: z.number(), text: z.string() }),
    effects: [],
    policy: "free",
    host: [],
    run: async ({ engine }, { projectId, path: rel, from, lines }) => {
      const { project, config } = await engine.projects.open(projectId);
      return engine.template.source(project.root, config, (await engine.manuscripts.chapters(projectId)).map((c) => c.path), rel, from, lines);
    },
  }),
  op({
    name: "sources.setPageOffset",
    class: "edit",
    summary: "Say how a file's printed page numbers map to its PDF pages: PDF page = printed page + offset.",
    input: z.object({ assetId: z.string(), offset: z.number().int().min(-2000).max(2000) }),
    output: z.record(z.string(), z.unknown()),
    effects: ["asset"],
    policy: "free",
    host: [],
    run: ({ engine }, { assetId, offset }) => engine.library.setPageOffset(assetId, offset),
  }),

  op({
    name: "comments.list",
    class: "query",
    summary: "The project's comments: remarks on the text or on an object, with their review round and what was done about each.",
    input: z.object({ projectId, round: z.string().optional() }),
    output: z.array(CommentSchema),
    effects: [],
    policy: "free",
    host: [],
    run: async ({ engine }, { projectId, round }) => {
      const { project } = await engine.projects.open(projectId);
      const all = await readComments(project.root);
      return round ? all.filter((c) => c.round === round) : all;
    },
  }),
  op({
    name: "comments.add",
    class: "edit",
    summary: "Add a comment on a place in the text (an anchor, or a location written out) or on an object, with an optional review round, and the occasion it came back on.",
    input: z.object({
      projectId,
      text: z.string().min(1),
      round: z.string().optional(),
      occasion: z.string().optional(),
      author: z.enum(["writer", "supervisor", "reviewer"]).optional(),
      target: CommentSchema.shape.target,
    }),
    output: CommentSchema,
    effects: ["comment"],
    policy: "free",
    host: [],
    run: async (ctx, { projectId, text, round, occasion, author, target }) => {
      const { project } = await ctx.engine.projects.open(projectId);
      if (occasion && !(await ctx.engine.deliveries.occasions(projectId)).some((o) => o.id === occasion)) throw new OperationError("not_found", tr("There is no such occasion"));
      const all = await addComments(project.root, [
        { author: ctx.caller === "agent" ? "assistant" : (author ?? "writer"), text, ...(round ? { round } : {}), ...(occasion ? { occasion } : {}), ...(target ? { target } : {}) },
      ]);
      ctx.engine.events.emit({ type: "project/changed", projectId, what: "comments" });
      return all[all.length - 1];
    },
  }),
  op({
    name: "comments.dispose",
    class: "edit",
    summary: "Say what was done about a comment: its status, a note, and the change that handled it.",
    input: z.object({ projectId, id: z.string(), status: z.string(), note: z.string().optional(), changeId: z.string().optional() }),
    output: CommentSchema,
    effects: ["comment"],
    policy: "free",
    host: [],
    run: async ({ engine }, { projectId, id, status, note, changeId }) => {
      const { project } = await engine.projects.open(projectId);
      const c = await setDisposition(project.root, id, { status, ...(note ? { note } : {}), ...(changeId ? { changeId } : {}) });
      engine.events.emit({ type: "project/changed", projectId, what: "comments" });
      return c;
    },
  }),
  op({
    name: "datasets.list",
    class: "query",
    summary: "The project's dataset versions: rows, columns, blank cells per column, the literal value counts of its gate columns, and which are used for writing.",
    input: z.object({ projectId }),
    output: z.object({ versions: z.array(DatasetVersionSchema), note: z.string() }),
    effects: [],
    policy: "free",
    host: [],
    run: async ({ engine }, { projectId }) => ({ versions: await datasetVersions((await engine.projects.open(projectId)).project.root), note: datasetNote }),
  }),
  op({
    name: "datasets.rows",
    class: "query",
    summary: "Up to 50 rows of one dataset version from an offset, as they were frozen. Status fields are literal; a selected version is not a verified one.",
    input: z.object({ projectId, id: z.string(), offset: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(50).default(30) }),
    output: z.object({ version: DatasetVersionSchema, offset: z.number(), rows: z.array(z.record(z.string(), z.string())), nextOffset: z.number().nullable() }),
    effects: [],
    policy: "free",
    host: [],
    run: async ({ engine }, { projectId, id, offset, limit }) => readDataset((await engine.projects.open(projectId)).project.root, id, offset, limit),
  }),
  op({
    name: "datasets.register",
    class: "edit",
    summary:
      "Register a UTF-8 CSV of the project as a dataset version by freezing its exact bytes, or a web address (a page or code repository) with the version it was read at. A newer version of the same file or address takes over from the one before it. On GitHub, GitLab, Gitee and Codeberg a commit or tag opens exactly that version; an address holding a password, token or key is refused.",
    input: z
      .object({
        projectId,
        path: z.string().optional(),
        url: z.string().max(4096).optional(),
        title: z.string().max(300).optional(),
        pin: z.object({ kind: z.enum(["commit", "tag", "version", "date"]), value: z.string().max(200) }).optional(),
      })
      .refine((i) => !!i.path !== !!i.url, { message: "Give either a file path or a web address" }),
    output: DatasetVersionSchema,
    effects: ["dataset"],
    policy: "never",
    host: [],
    run: async ({ engine }, { projectId, path: rel, url, title, pin }) => {
      const root = (await engine.projects.open(projectId)).project.root;
      const v = url ? await registerLink(root, { url, title, pin }) : await registerDataset(root, rel!);
      engine.events.emit({ type: "project/changed", projectId, what: "datasets" });
      return v;
    },
  }),
  op({
    name: "datasets.select",
    class: "edit",
    summary: "Use a dataset version for writing, or stop using it. Its snapshot is checked against its digest first.",
    input: z.object({ projectId, id: z.string(), selected: z.boolean() }),
    output: z.array(DatasetVersionSchema),
    effects: ["dataset"],
    policy: "never",
    host: [],
    run: async ({ engine }, { projectId, id, selected }) => {
      const all = await selectDataset((await engine.projects.open(projectId)).project.root, id, selected);
      engine.events.emit({ type: "project/changed", projectId, what: "datasets" });
      return all;
    },
  }),
  op({
    name: "outside.list",
    class: "query",
    summary:
      "The project's data outside the vault: each file or folder registered by its path and the SHA-256 of every file in it, never copied. Its files and size, when it was registered, and its last check (same, changed, missing or unreadable). With all, also earlier versions and those the person stopped listing.",
    input: z.object({ projectId, all: z.boolean().default(false) }),
    output: z.object({ records: z.array(OutsideRecordSchema), note: z.string() }),
    effects: [],
    policy: "free",
    host: [],
    run: async ({ engine }, { projectId, all }) => {
      const root = (await engine.projects.open(projectId)).project.root;
      return { records: all ? await outsideRecords(root) : await currentOutside(root), note: outsideNote };
    },
  }),
  op({
    name: "outside.files",
    class: "query",
    summary: "A page of up to 500 files of a registration outside the vault, as registered: each path inside it and its size. under narrows to one folder inside it.",
    input: z.object({ projectId, id: z.string(), under: z.string().max(1000).optional(), offset: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(500).default(200) }),
    output: z.object({ record: OutsideRecordSchema, total: z.number(), offset: z.number(), files: z.array(z.object({ path: z.string(), size: z.number() })), nextOffset: z.number().nullable() }),
    effects: [],
    policy: "free",
    host: [],
    run: async ({ engine }, { projectId, id, under, offset, limit }) => outsideFiles((await engine.projects.open(projectId)).project.root, id, offset, limit, under),
  }),
  op({
    name: "outside.register",
    class: "edit",
    summary:
      "Register a file or folder outside the vault as the project's data, by its full path, reading every file once for its SHA-256. Nothing is copied or written there. The same place read the same again returns its registration; read changed, or with replaces, it is a newer version of the earlier one, which stays. Refused inside the project, for Scholay's own data, the library or another project, and for a folder that holds any of them.",
    input: z.object({ projectId, path: z.string().max(4096).optional(), title: z.string().max(300).optional(), replaces: z.string().optional() }),
    output: z.object({ record: OutsideRecordSchema, created: z.boolean() }).nullable(),
    effects: ["outside"],
    policy: "never",
    host: ["pickFiles"],
    run: async ({ engine, host }, { projectId, path: chosen, title, replaces }) => {
      const root = (await engine.projects.open(projectId)).project.root;
      let target = chosen;
      if (!target) {
        if (!host.has("pickFiles")) throw new OperationError("invalid_input", tr("Give the file or folder's full path"));
        target = (await host.request<string[] | null>("pickFiles", { multiple: false, folders: true }))?.[0];
        if (!target) return null;
      }
      const r = await registerOutside(root, { path: target, title, replaces }, outsideGuards(engine, root));
      engine.events.emit({ type: "project/changed", projectId, what: "datasets" });
      return r;
    },
  }),
  op({
    name: "outside.check",
    class: "edit",
    summary:
      "Check a registration outside the vault against what is at its path now: same, changed (with how many files changed, were added or removed, and up to 50 of each), missing or unreadable. A quick check reads only files whose size or time differ; full reads every file. The result is kept on the registration.",
    input: z.object({ projectId, id: z.string(), full: z.boolean().default(false) }),
    output: OutsideRecordSchema,
    effects: ["outside"],
    policy: "free",
    host: [],
    run: async ({ engine }, { projectId, id, full }) => {
      const r = await checkOutside((await engine.projects.open(projectId)).project.root, id, full);
      engine.events.emit({ type: "project/changed", projectId, what: "datasets" });
      return r;
    },
  }),
  op({
    name: "outside.relocate",
    class: "edit",
    summary:
      "The registered file or folder is now at another path: the new place is read whole and taken only if every file is the same as registered; the earlier path is kept as where it was. Otherwise refused, and the new place can be registered as a newer version.",
    input: z.object({ projectId, id: z.string(), path: z.string().max(4096).optional() }),
    output: OutsideRecordSchema.nullable(),
    effects: ["outside"],
    policy: "never",
    host: ["pickFiles"],
    run: async ({ engine, host }, { projectId, id, path: chosen }) => {
      const root = (await engine.projects.open(projectId)).project.root;
      let target = chosen;
      if (!target) {
        if (!host.has("pickFiles")) throw new OperationError("invalid_input", tr("Give the file or folder's full path"));
        target = (await host.request<string[] | null>("pickFiles", { multiple: false, folders: true }))?.[0];
        if (!target) return null;
      }
      const r = await relocateOutside(root, id, target, outsideGuards(engine, root));
      engine.events.emit({ type: "project/changed", projectId, what: "datasets" });
      return r;
    },
  }),
  op({
    name: "outside.reveal",
    class: "act",
    summary: "Show a registration outside the vault in the file manager, at its registered path.",
    input: z.object({ projectId, id: z.string() }),
    output: z.object({ ok: z.literal(true) }),
    effects: [],
    policy: "never",
    host: ["reveal"],
    run: async ({ engine, host }, { projectId, id }) => {
      const record = (await outsideRecords((await engine.projects.open(projectId)).project.root)).find((r) => r.id === id);
      if (!record) throw new OperationError("not_found", tr("There is no such registration"));
      await host.request("reveal", { path: record.path });
      return { ok: true as const };
    },
  }),
  op({
    name: "outside.forget",
    class: "edit",
    summary: "Stop listing a registration outside the vault (forget true), or list it again (forget false). Its record and listing stay in the project; nothing outside is touched. Returns the registration, whose id undoes it.",
    input: z.object({ projectId, id: z.string(), forget: z.boolean().default(true) }),
    output: OutsideRecordSchema,
    effects: ["outside"],
    policy: "never",
    host: [],
    run: async ({ engine }, { projectId, id, forget }) => {
      const r = await forgetOutside((await engine.projects.open(projectId)).project.root, id, forget);
      engine.events.emit({ type: "project/changed", projectId, what: "datasets" });
      return r;
    },
  }),
];
