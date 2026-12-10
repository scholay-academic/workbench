/**
 * An imported LaTeX manuscript converted to Markdown chapters (plan, 2.4).
 *
 * The LaTeX stays what the manuscript is typeset in: its entry, its style and
 * its bibliography are untouched, and a build writes each Markdown chapter
 * back as the file the entry inputs. So the conversion is checked by its own
 * undoing: each chapter is converted, written back by Pandoc in the sandbox,
 * and compared with the LaTeX it came from. A manuscript is converted only if
 * every chapter comes back as TeX reads the original. The conversion is one
 * recorded version; the LaTeX chapters stay where they are, protected, as
 * what the Markdown was made from.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import yaml from "js-yaml";
import { NEW_FILE, type ChangeInput } from "../../core/manuscript.ts";
import { chapterReader, detectMacros, latexToMarkdown, texDifferences, type TypesettingMacros } from "../../core/latex-markdown.ts";
import { markdownReferences, nociteKeys } from "../../core/citation-check.ts";
import { tr } from "../../core/i18n.ts";
import type { Engine } from "../engine.ts";
import { OperationError } from "../errors.ts";
import { atomicJson, digest, readReplaced, statReplaced } from "../kernel/files.ts";
import { configFile, dumpManuscriptFile, projectPath, readManuscriptFile, storedConfig, type ProjectConfig } from "../projects/config.ts";
import { findProgram, readStaged, runSandboxed } from "../outputs/sandbox.ts";
import { chapterOrder } from "./anchors.ts";

export type ChapterConversion = {
  /** The LaTeX chapter, and the Markdown chapter it becomes, both relative to the project. */
  latex: string;
  markdown: string;
  bytes: number;
  headings: number;
  paragraphs: number;
  notes: number;
  comments: number;
  citations: number;
  spans: number;
  /** Blocks and spans that stay LaTeX: figures, tables, commands Markdown has no word for. */
  rawBlocks: number;
  rawInlines: number;
  /** Citations kept as LaTeX because they use the other citation command. */
  keptCommands: number;
  /** Paragraphs that do not come back as they were. Empty when TeX reads the result as it read the original. */
  differences: { original: string | null; generated: string | null }[];
};

export type ConversionReport = {
  projectId: string;
  entry: string;
  macros: TypesettingMacros;
  chapters: ChapterConversion[];
  /** Every chapter comes back as the LaTeX it was. */
  same: boolean;
  /**
   * The works the manuscript cites or lists, and how often each is cited, read from the LaTeX before and from the
   * Markdown after. `differing` names each key whose count would change (null: not there on that side).
   */
  citations: { works: number; same: boolean; differing: { key: string; before: number | null; after: number | null }[] };
  /** Open proposals that edit the LaTeX chapters: they cannot be applied to Markdown chapters. */
  openProposals: number;
  converted?: { changeId: string; at: number };
};

type Planned = { report: ConversionReport; texts: Map<string, string>; config: ProjectConfig; root: string };

async function plan(engine: Engine, projectId: string): Promise<Planned> {
  const { project, config } = await engine.projects.open(projectId);
  const m = await readManuscriptFile(project.root, config);
  if (config.manuscript.format !== "latex" || !m.entry) throw new OperationError("refused", tr("Only a LaTeX manuscript is converted to Markdown"));
  const pandoc = findProgram("pandoc");
  if (!pandoc) throw new OperationError("unavailable", tr("{tool} is needed for this build and was not found"), { tool: "pandoc" });
  const read = (rel: string) => readReplaced(projectPath(project.root, rel), "utf8");
  // A chapter is what the entry inputs in the document's body; what it inputs before \begin{document} is its preamble.
  const main = (await read(m.entry)).replace(/(?<!\\)%[^\n]*/g, (c) => " ".repeat(c.length));
  const body = main.indexOf("\\begin{document}");
  const inBody = new Set<string>();
  for (const x of main.matchAll(/\\(?:input|include)\{([^}]+)\}/g))
    if (body < 0 || x.index! > body) inBody.add(path.posix.join(path.posix.dirname(m.entry), x[1].endsWith(".tex") ? x[1] : `${x[1]}.tex`));
  const chapters = (await chapterOrder(project.root, m.entry)).map((c) => c.path).filter((c) => inBody.has(c));
  if (!chapters.length) throw new OperationError("refused", tr("The entry file holds the text itself; there is no chapter file to convert"));
  const sources = new Map<string, string>();
  for (const c of chapters) sources.set(c, await read(c));
  // The preamble: everything the template inspection walks that is not a chapter.
  const inspected = await engine.template.inspect(project.root, config, chapters);
  const preamble: string[] = [];
  for (const s of inspected.sources) if (["entry", "included", "package"].includes(s.role) && !sources.has(s.path)) preamble.push(await read(s.path).catch(() => ""));
  const macros = detectMacros(preamble, [...sources.values()]);

  const mdir = path.posix.join(path.posix.dirname(config.manuscript.file), "chapters");
  const stage = path.join(engine.dataDir, "staging", `convert-${randomUUID()}`);
  const report: ConversionReport = { projectId, entry: m.entry, macros, chapters: [], same: true, citations: { works: 0, same: true, differing: [] }, openProposals: 0 };
  const texts = new Map<string, string>();
  try {
    await fs.mkdir(path.join(stage, "chapters"), { recursive: true });
    const template = await engine.outputs.templates.get("latex-skeleton@1");
    await fs.copyFile(path.join(template.dir, "writer.lua"), path.join(stage, "writer.lua")); // fs-direct: a file of an installed template, never replaced
    await fs.writeFile(path.join(stage, "typesetting.yaml"), yaml.dump({ typesetting: Object.fromEntries(Object.entries(macros).filter(([, v]) => v !== undefined)) }));
    const log = path.join(stage, "log.txt");
    await fs.writeFile(log, "");
    const names = new Set<string>();
    for (const [i, rel] of chapters.entries()) {
      const tex = sources.get(rel)!;
      const { markdown, stats } = latexToMarkdown(tex, macros);
      let name = path.posix.basename(rel).replace(/\.tex$/i, "");
      while (names.has(name)) name += "-2";
      names.add(name);
      const target = path.posix.join(mdir, `${name}.md`);
      if (await statReplaced(projectPath(project.root, target)).catch(() => null)) throw new OperationError("conflict", tr("The file already exists: {path}"), { path: target });
      const staged = path.join("chapters", `${i}.md`);
      await fs.writeFile(path.join(stage, staged), markdown);
      const r = await runSandboxed(pandoc, ["--eol=lf", "--from", chapterReader, "--metadata-file", "typesetting.yaml", "--to", "writer.lua", "--output", `chapters/${i}.tex`, staged], { cwd: stage, stage, deny: [project.root], log, limitMs: 120_000 });
      if (r.code !== 0) throw new OperationError("internal", `Pandoc could not write ${rel} back as LaTeX: ${(await readStaged(stage, log, "utf8").catch(() => "")).slice(-600)}`);
      const back = await readStaged(stage, path.join(stage, "chapters", `${i}.tex`), "utf8");
      const differences = texDifferences(tex, back, macros.headings);
      if (differences.length) report.same = false;
      texts.set(target, markdown);
      report.chapters.push({
        latex: rel,
        markdown: target,
        bytes: Buffer.byteLength(markdown),
        headings: stats.headings,
        paragraphs: stats.paragraphs,
        notes: stats.notes,
        comments: stats.comments,
        citations: stats.citations,
        spans: stats.spans,
        rawBlocks: stats.rawBlocks,
        rawInlines: stats.rawInlines,
        keptCommands: stats.keptCommands.length,
        differences: differences.slice(0, 20),
      });
    }
  } finally {
    await fs.rm(stage, { recursive: true, force: true });
  }
  // The same works, cited as often: what the check reads from the LaTeX now against what it will read from the Markdown.
  const before = new Map((await engine.citations.references(projectId)).references.map((r) => [r.key, r.uses ?? 0]));
  const after = new Map(markdownReferences([...texts.values()], [], () => null, nociteKeys(await read(m.entry))).map((r) => [r.key, r.uses ?? 0]));
  for (const key of new Set([...before.keys(), ...after.keys()]))
    if (before.get(key) !== after.get(key)) report.citations.differing.push({ key, before: before.get(key) ?? null, after: after.get(key) ?? null });
  report.citations.works = before.size;
  report.citations.same = !report.citations.differing.length;
  const proposals = (await engine.manuscripts.changes.list(project.root)).filter((c) => c.status === "proposed" || c.status === "conflict");
  report.openProposals = proposals.filter((c) => c.edits.some((e) => sources.has(e.path))).length;
  return { report, texts, config, root: project.root };
}

/** What converting would do, chapter by chapter. Nothing in the project is written. */
export async function conversionPlan(engine: Engine, projectId: string): Promise<ConversionReport> {
  return (await plan(engine, projectId)).report;
}

/**
 * Convert: the Markdown chapters and the manuscript's settings are written as
 * one version, the project is then a Markdown manuscript typeset in its own
 * LaTeX, and the LaTeX chapters are protected. Refused while a job runs, while
 * a change is held, and unless every chapter comes back as it was and the
 * same works are cited as often.
 */
export async function convertManuscript(engine: Engine, projectId: string): Promise<ConversionReport> {
  if (engine.projects.jobOf(projectId)) throw new OperationError("refused", tr("A job is running in this project"));
  await engine.manuscripts.fixedPoint(projectId);
  const { report, texts, config, root } = await plan(engine, projectId);
  await engine.manuscripts.gate.assertClear(root);
  if (!report.same) {
    const bad = report.chapters.filter((c) => c.differences.length).map((c) => `${c.latex} (${c.differences.length})`);
    throw new OperationError("refused", tr("Not converted: these chapters would not come back as the LaTeX they are: {chapters}"), { chapters: bad.join(", ") });
  }
  if (!report.citations.same)
    throw new OperationError("refused", tr("Not converted: these works would not be cited as they are now: {keys}"), { keys: report.citations.differing.map((d) => `${d.key} (${d.before ?? "–"} → ${d.after ?? "–"})`).join(", ") });
  const m = await readManuscriptFile(root, config);
  const before = await readReplaced(projectPath(root, config.manuscript.file), "utf8");
  const dir = path.posix.dirname(config.manuscript.file);
  const listed = report.chapters.map((c) => path.posix.relative(dir, c.markdown));
  const { entry, ...rest } = m;
  const after = dumpManuscriptFile({
    ...rest,
    chapters: listed,
    typesetting: {
      entry: entry!,
      inputs: Object.fromEntries(report.chapters.map((c, i) => [listed[i], c.latex])),
      headings: report.macros.headings,
      cite: report.macros.cite,
      located: report.macros.located,
      ...(report.macros.note ? { note: report.macros.note } : {}),
      ...(Object.keys(report.macros.spans).length ? { spans: report.macros.spans } : {}),
    },
  });
  const change: ChangeInput = {
    title: "Converted to Markdown",
    reason:
      "The LaTeX chapters converted to Markdown chapters. Each was written back as LaTeX and compared with the chapter it came from before this version was recorded; the LaTeX chapters stay in place, protected, and a build writes the Markdown back as them.",
    evidence: report.chapters.map((c) => `${c.latex} → ${c.markdown}`),
    edits: [
      ...report.chapters.map((c) => ({ path: c.markdown, version: NEW_FILE, before: "", after: texts.get(c.markdown)!, create: true })),
      { path: config.manuscript.file, version: digest(before), before, after },
    ],
  };
  const proposed = await engine.manuscripts.propose(projectId, change, "import");
  const accepted = await engine.manuscripts.decide(projectId, proposed.id, "accept", "app");
  if (accepted.status !== "accepted") throw new OperationError("conflict", tr("The conversion could not be recorded: {error}"), { error: accepted.error ?? accepted.status });
  // The project is a Markdown manuscript from here on; what it was converted from is kept as it is.
  const next: ProjectConfig = {
    ...config,
    manuscript: { ...config.manuscript, format: "markdown" },
    manuscripts: config.manuscripts.map((m) => (m.role === "main" ? { ...m, format: "markdown" as const } : m)),
    protectedPaths: [...new Set([...config.protectedPaths, ...report.chapters.map((c) => c.latex)])],
  };
  await atomicJson(path.join(root, configFile), storedConfig(next));
  await engine.manuscripts.gate.record(root, [{ path: configFile, digest: digest(await readReplaced(path.join(root, configFile))) }]);
  await engine.manuscripts.fixedPoint(projectId);
  engine.events.emit({ type: "manuscript/changed", projectId });
  return { ...report, converted: { changeId: accepted.id, at: accepted.acceptedAt ?? Date.now() } };
}
