/**
 * Outputs (plan, 2.5; distillation, 7): a build reads fixed inputs, works in
 * a staging folder outside the project, runs each program in the sandbox, and
 * leaves a candidate in the data folder with three review records: built,
 * structurally checked, and layout reviewed by a person per format. A
 * delivery needs the third (`deliveries.ts`). Only the latest build of a
 * purpose keeps its files (writing model, 9); a build's record stays.
 *
 * One build runs at a time per project. A build is never rerun on its own.
 */
import { execFile } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { promisify } from "node:util";
import { officeDirs, venvPython } from "../kernel/platform.ts";
import { versionLineOf } from "../../core/platform.ts";
import yaml from "js-yaml";
import { latexCitations, latexFootnoteNotes, markdownCitations } from "../../core/citations.ts";
import { bibEntries } from "../../core/citation-check.ts";
import { chapterReader } from "../../core/latex-markdown.ts";
import { crossReferences, findTableBlocks, numberTables, tablesForPandoc } from "../../core/table-blocks.ts";
import { tr } from "../../core/i18n.ts";
import { parsePdfFonts, wordFootnotes } from "../../core/output-facts.ts";
import {
  BuildSchema,
  buildFormats,
  supersededBuilds,
  cslItem,
  formatExtension,
  latexFootnotes,
  latexUsesFootnoteCitations,
  madeForPurpose,
  markdownFootnotes,
  markdownLanguageSpans,
  obsidianEmbedsToPandoc,
  texLogProblems,
  type Build,
  type BuildFormat,
  type Check,
} from "../../core/outputs.ts";
import type { Project } from "../../core/records.ts";
import type { Engine } from "../engine.ts";
import { OperationError } from "../errors.ts";
import { atomicJson, digest, isWithin, readReplaced, statReplaced } from "../kernel/files.ts";
import { contentFile } from "../manuscript/gate.ts";
import { manuscriptEntry, projectPath, readManuscriptFile, type ManuscriptFile, type ProjectConfig } from "../projects/config.ts";
import { manuscriptParts, partsForPurpose, type Purpose } from "../../core/genres.ts";
import { purposesFile } from "../projects/genres.ts";
import { latexInputs, listFiles, markdownInputs, stageInputs } from "./inputs.ts";
import { copyStaged, findProgram, readStaged, runSandboxed } from "./sandbox.ts";
import { Templates, defaultTemplate, resourceDir } from "./templates.ts";
import { Analyses } from "./analysis.ts";
import { readZip, writeZip, zipPart } from "../kernel/zip.ts";
import { pictureCandidates, readRequest, type Patents } from "../patent/patent.ts";
import { abstractXml, briefDescriptionText, briefDescriptionXml, claimsXml, descriptionBlocks, descriptionXml, designViews, designViewsXml, drawingFileName, drawingsXml, filingText, jpegSize, millimetres, numberParagraphs, viewFileName } from "../../core/patent-application.ts";
import { claimsForPandoc, parseClaims } from "../../core/claims.ts";
import { numeralsForPandoc } from "../../core/reference-numerals.ts";
import { amendmentsTable } from "../patent/amendments-table.ts";

/** A message with its values put in, for a check's detail. */
const fill = (message: string, values?: Record<string, string | number>) => message.replace(/\{(\w+)\}/g, (w, k: string) => (values && k in values ? String(values[k]) : w));

const exec = promisify(execFile);
const stepNames: Record<BuildFormat, string> = { pdf: "PDF", word: "Word", html: "HTML", ppt: "Slides", filing: "Filing package" };
const sha = async (file: string) => digest(await readReplaced(file));
const fileSlug = (s: string) =>
  s
    .normalize("NFKC")
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60) || "manuscript";

type Ctx = {
  project: Project;
  config: ProjectConfig;
  m: ManuscriptFile;
  build: Build;
  stage: string;
  out: string;
  log: string;
  signal: AbortSignal;
  checks: Check[];
  /** The project's purposes.yaml as it stood when the build began, when the purpose came from it. */
  purposes?: string;
  /** The purpose built, and every part of its manuscript with its role. */
  purpose?: Purpose;
  parts?: { file: string; role: string }[];
};

/** A name with no folder in it, that does not begin with a dot: a build's id, a release's folder. */
const plainName = (s: unknown) => typeof s === "string" && !!s && !/[\\/\0]/.test(s) && !s.startsWith(".");

/**
 * A path inside a folder, by its relative path: refused if it leaves the folder, by its name or through a link
 * (the same real-path rule as a project's files). A file that exists is returned as the real one; one that does
 * not, by its path in the folder. Deliveries use the same rule for the files they keep.
 */
export async function within(root: string, rel: string) {
  const leaves = () => new OperationError("refused", tr("The output's path leaves its build's folder"));
  if (!rel || rel.includes("\0") || path.isAbsolute(rel) || rel.split(/[\\/]/).includes("..")) throw leaves();
  const full = path.join(root, rel);
  if (full === root || !isWithin(root, full)) throw leaves();
  const real = await fsp.realpath(full).catch(() => null);
  if (!real) return full;
  const realRoot = await fsp.realpath(root).catch(() => null);
  if (!realRoot || real === realRoot || !isWithin(realRoot, real)) throw leaves();
  return real;
}

export class Outputs {
  readonly templates: Templates;
  readonly analyses: Analyses;
  private running = new Map<string, { id: string; abort: AbortController; done: Promise<void> }>();
  private closed = false;

  constructor(private readonly engine: Engine) {
    this.templates = new Templates(engine.dataDir);
    this.analyses = new Analyses(engine);
  }

  private buildFile(root: string, id: string) {
    return path.join(root, ".scholay", "builds", `${id}.json`);
  }
  candidateDir(projectId: string, id: string) {
    return path.join(this.engine.dataDir, "candidates", projectId, id);
  }
  private stageDir(id: string) {
    return path.join(this.engine.dataDir, "staging", id);
  }

  /** The programs builds use, where they are, or null. */
  tools() {
    const python = venvPython(path.join(this.engine.dataDir, "tools", "writing"));
    return {
      latexmk: findProgram("latexmk"),
      xelatex: findProgram("xelatex"),
      pandoc: findProgram("pandoc"),
      soffice: findProgram("soffice", officeDirs()),
      pdffonts: findProgram("pdffonts"),
      python: fs.existsSync(python) ? python : null, // fs-direct: a tool environment's program
    };
  }
  private versionCache = new Map<string, string>();
  /** What each tool found says its version is: the first line it prints, cached by its path and change time. */
  async toolVersions(tools: Record<string, string>) {
    const out: Record<string, string> = {};
    for (const [name, file] of Object.entries(tools)) {
      const stat = await statReplaced(file).catch(() => null);
      const key = `${file}:${stat?.mtimeMs ?? 0}`;
      let v: string | undefined = this.versionCache.get(key);
      if (v === undefined) {
        const flag = name === "pdffonts" ? "-v" : "--version";
        v = await exec(file, [flag], { timeout: 30_000, maxBuffer: 4_000_000 }).then(
          (r) => `${r.stdout}\n${r.stderr}`,
          (e: any) => `${e.stdout ?? ""}\n${e.stderr ?? ""}`,
        ).then(versionLineOf);
        this.versionCache.set(key, v ?? "");
      }
      if (v) out[name] = v;
    }
    return out;
  }

  /**
   * Whether a build can be made again (writing model, 9): its template's files are installed with the digests it
   * recorded, and every tool it used gives the version it gave. Otherwise its text is in the history and its
   * layout is not promised. A build that recorded no tool versions (an earlier one) is "text only".
   */
  async rebuild(build: Build): Promise<"can" | "text-only"> {
    // A filing package is written by the engine from its inputs alone: no template, no program.
    if (build.formats.includes("filing") && build.status !== "failed") return "can";
    if (!build.toolVersions || !build.template) return "text-only";
    const template = await this.templates.get(build.template).catch(() => null);
    if (!template) return "text-only";
    for (const [rel, d] of Object.entries(build.generated ?? {})) if (rel.startsWith("template/") && template.digests[rel.slice(9)] !== d) return "text-only";
    const now = await this.toolVersions(Object.fromEntries(Object.entries(this.tools()).filter(([, v]) => v)) as Record<string, string>);
    for (const [name, v] of Object.entries(build.toolVersions)) if (now[name] !== v) return "text-only";
    return "can";
  }

  private need(name: keyof ReturnType<Outputs["tools"]>) {
    const p = this.tools()[name];
    if (!p) throw new OperationError("unavailable", tr("{tool} is needed for this build and was not found"), { tool: name });
    return p;
  }

  // Records ---------------------------------------------------------------

  async list(projectId: string): Promise<Build[]> {
    const { project } = await this.engine.projects.open(projectId);
    const dir = path.join(project.root, ".scholay", "builds");
    const out: Build[] = [];
    for (const f of await fsp.readdir(dir).catch(() => [])) {
      if (!f.endsWith(".json")) continue;
      const raw = await readReplaced(path.join(dir, f), "utf8").then(JSON.parse, () => null);
      // A record's id names its folder of candidates and its own record file: one that is not a plain name is not a build.
      if (!raw?.id || !plainName(raw.id)) continue;
      const parsed = BuildSchema.safeParse({ inputs: {}, ...raw });
      // An earlier build whose record does not fit is still listed, with what can be read of it.
      out.push(
        parsed.success
          ? parsed.data
          : BuildSchema.parse({ id: raw.id, createdAt: Number(raw.createdAt) || 0, status: ["candidate", "failed", "cancelled", "interrupted", "sealed"].includes(raw.status) ? raw.status : "interrupted", inputs: raw.inputs ?? {}, formats: raw.formats ?? [], outputs: raw.outputs ?? [], error: raw.error, manualReview: raw.manualReview }),
      );
    }
    return out.sort((a, b) => b.createdAt - a.createdAt);
  }

  async get(projectId: string, id: string) {
    const b = (await this.list(projectId)).find((x) => x.id === id);
    if (!b) throw new OperationError("not_found", tr("There is no such build"));
    return b;
  }

  private async save(project: Project, build: Build) {
    if (this.closed) return;
    await atomicJson(this.buildFile(project.root, build.id), build);
    this.engine.events.emit({ type: "outputs/changed", projectId: project.id, buildId: build.id });
  }

  /** Where one output of a build is on disk. */
  async outputFile(projectId: string, id: string, rel: string) {
    return (await this.outputPlace(projectId, id, rel)).file;
  }

  /**
   * Where one output of a build is on disk, and the folder it must stay in: the build's own candidates folder for
   * a build kept in the engine's data, the project for one built into the project or taken in as a release. The
   * build record is a file of the project, which an assistant can write: an output path that leaves that folder,
   * by its name or through a link, is refused, and a file that exists is returned as the real one.
   */
  async outputPlace(projectId: string, id: string, rel: string): Promise<{ file: string; root: string }> {
    const { project } = await this.engine.projects.open(projectId);
    const build = await this.get(projectId, id);
    const o = build.outputs.find((x) => x.path === rel);
    if (!o) throw new OperationError("not_found", tr("The build has no such output"));
    if (build.cleared) throw new OperationError("not_found", tr("The files of that build were cleared; build it again"));
    if (build.release) {
      // A release taken in as a delivery may have been moved away by the person; its files are in the store by digest.
      const there = await within(project.root, path.join("releases", build.release, path.basename(rel)));
      const kept = await within(project.root, path.relative(project.root, contentFile(project.root, o.version)));
      return { file: !fs.existsSync(there) && fs.existsSync(kept) ? kept : there, root: project.root }; // fs-direct: releases/ is the person's folder; the content store is never replaced
    }
    if (build.outputRoot === "data") {
      const root = await within(path.join(this.engine.dataDir, "candidates", projectId), build.id);
      return { file: await within(root, rel), root };
    }
    return { file: await within(project.root, rel), root: project.root };
  }

  async log(projectId: string, id: string, tail = 16000) {
    await this.get(projectId, id);
    const text = await readReplaced(path.join(this.candidateDir(projectId, id), "log.txt"), "utf8").catch(() => "");
    return { text: text.length > tail ? `…\n${text.slice(-tail)}` : text, cut: text.length > tail };
  }

  /** On open: a build that was running when the engine stopped is interrupted, and is not run again. */
  async recover() {
    for (const p of this.engine.store.projects()) {
      if (p.state === "archive") continue;
      const dir = path.join(p.root, ".scholay", "builds");
      for (const f of await fsp.readdir(dir).catch(() => [])) {
        const file = path.join(dir, f);
        const raw = await readReplaced(file, "utf8").then(JSON.parse, () => null);
        if (raw?.status !== "running") continue;
        await atomicJson(file, { ...raw, status: "interrupted", endedAt: Date.now(), error: "The engine stopped while this build ran" });
        await fsp.rm(this.stageDir(raw.id), { recursive: true, force: true });
      }
    }
  }

  close() {
    this.closed = true;
    for (const r of this.running.values()) r.abort.abort();
  }

  busy() {
    return this.running.size > 0;
  }
  runningIn(projectId: string) {
    return this.running.get(projectId)?.id ?? null;
  }

  // Building --------------------------------------------------------------

  /**
   * Start a build of one purpose (writing model, 5), or, as before, of formats of the main manuscript. A purpose
   * says the manuscript, the parts, the formats and the template; a purpose that names none of the last keeps the
   * manuscript's own. It runs in the background; its record tells how far it is.
   */
  async start(projectId: string, request: string[] | { purpose: string }) {
    const opened = await this.engine.projects.open(projectId);
    const { project } = opened;
    let { config } = opened;
    if (this.running.has(projectId)) throw new OperationError("refused", tr("A build is running in this project"));
    const purpose = Array.isArray(request) ? null : await this.engine.genres.purpose(projectId, request.purpose);
    const formats: string[] = purpose ? purpose.formats : (request as string[]);
    const wanted = buildFormats.filter((f) => formats.includes(f));
    if (!wanted.length || wanted.length !== new Set(formats).size) throw new OperationError("invalid_input", tr("Choose formats among PDF, Word, HTML and slides"));
    // A filing package is built for a purpose of a patent project, alone: it is the office's files, not a document.
    if (wanted.includes("filing") && (!purpose || wanted.length > 1 || opened.config.genre !== "patent")) throw new OperationError("invalid_input", tr("A filing package is built for a patent's purpose, on its own"));
    if (purpose?.against && !wanted.includes("filing")) throw new OperationError("invalid_input", tr("A purpose of two versions is built as a filing package"));
    let m: ManuscriptFile;
    let allParts: { file: string; role: string }[] | undefined;
    if (purpose) {
      const entry = manuscriptEntry(config, purpose.manuscript);
      if (entry.format === "file") throw new OperationError("invalid_input", tr("The purpose {name} names a file manuscript, which is not built"), { name: purpose.id });
      config = { ...config, manuscript: { format: entry.format, file: entry.file } };
      const own = await readManuscriptFile(project.root, config);
      const all = manuscriptParts(own);
      allParts = all;
      // A form (a patent's request, YAML data) is not a document: a build of documents leaves it out.
      const parts = partsForPurpose(all, purpose).filter((p) => wanted.includes("filing") || !/\.ya?ml$/i.test(p.file));
      if (purpose.parts?.length && (entry.format === "latex" || own.typesetting?.entry) && parts.length !== all.length)
        throw new OperationError("refused", tr("This manuscript is typeset in its own LaTeX: a purpose takes all of its parts"));
      if (!parts.length && entry.format === "markdown") throw new OperationError("refused", tr("The purpose {name} takes no part of its manuscript"), { name: purpose.id });
      m = {
        ...own,
        chapters: entry.format === "markdown" ? parts.map((p) => p.file) : own.chapters,
        parts: undefined,
        template: purpose.template ?? own.template,
        outputs: { ...own.outputs, ...(purpose.word ? { word: purpose.word } : {}), ...(purpose.templateVersion ? { templateVersion: purpose.templateVersion } : {}) },
      };
    } else m = await readManuscriptFile(project.root, config);
    const build: Build = BuildSchema.parse({
      id: randomUUID(),
      createdAt: Date.now(),
      status: "running",
      ...(purpose ? { purpose: purpose.id, purposeName: purpose.name, ...(purpose.manuscript ? { manuscript: purpose.manuscript } : {}) } : {}),
      formats: wanted,
      inputs: {},
      // Fresh lists: a schema default would be one array shared by every build.
      outputs: [],
      generated: {},
      outputRoot: "data",
      steps: ["Input preflight", wanted.includes("filing") ? "Patent check" : "Citation check", ...wanted.map((f) => stepNames[f]), "Format check", "Manual check"].map((name) => ({ name, status: "pending" })),
      review: { layout: {} },
    });
    await fsp.mkdir(path.dirname(this.buildFile(project.root, build.id)), { recursive: true });
    await this.save(project, build);
    // A purpose of the project's own purposes.yaml is part of what the build read.
    const listed = purpose ? await readReplaced(path.join(project.root, purposesFile)).catch(() => null) : null;
    const abort = new AbortController();
    const done = this.run(project, config, m, build, abort.signal, listed ? digest(listed) : undefined, purpose ?? undefined, allParts).finally(() => this.running.delete(projectId));
    this.running.set(projectId, { id: build.id, abort, done });
    return build;
  }

  stop(projectId: string, id: string) {
    const r = this.running.get(projectId);
    if (!r || r.id !== id) throw new OperationError("refused", tr("That build is not running"));
    r.abort.abort();
    return { ok: true };
  }

  /** For tests and scripts: wait until the project's build has ended. */
  async settled(projectId: string) {
    await this.running.get(projectId)?.done;
  }

  private async run(project: Project, config: ProjectConfig, m: ManuscriptFile, build: Build, signal: AbortSignal, purposes?: string, purpose?: Purpose, parts?: { file: string; role: string }[]) {
    const out = this.candidateDir(project.id, build.id);
    const ctx: Ctx = { project, config, m, build, stage: this.stageDir(build.id), out, log: path.join(out, "log.txt"), signal, checks: [], purposes, purpose, parts };
    try {
      await fsp.mkdir(ctx.stage, { recursive: true });
      await fsp.mkdir(path.join(out, "generated"), { recursive: true });
      await fsp.writeFile(ctx.log, `Build ${build.id} of ${project.name}, ${new Date(build.createdAt).toISOString()}\n`);
      const t = this.tools();
      build.tools = Object.fromEntries(Object.entries(t).filter(([, v]) => v).map(([k, v]) => [k, v as string]));
      build.toolVersions = await this.toolVersions(build.tools);
      // LaTeX is compiled as it is; so are Markdown chapters set in the manuscript's own LaTeX, once written back as it.
      if (build.formats.includes("filing")) await this.filing(ctx);
      else if (config.manuscript.format === "latex" || m.typesetting?.entry) await this.latex(ctx);
      else await this.markdown(ctx);
      if (ctx.purposes) build.inputs = { ...build.inputs, [purposesFile]: ctx.purposes };
      build.status = "candidate";
    } catch (e: any) {
      const stopped = signal.aborted;
      build.status = stopped ? "cancelled" : "failed";
      build.error = stopped ? "Build cancelled" : (e?.message ?? String(e));
      for (const s of build.steps) if (s.status === "running") Object.assign(s, { status: "failed", endedAt: Date.now(), detail: build.error });
      await fsp.appendFile(ctx.log, `\n${build.error}\n`).catch(() => undefined);
    } finally {
      build.endedAt = Date.now();
      await fsp.writeFile(path.join(out, "manifest.json"), JSON.stringify(build, null, 2)).catch(() => undefined);
      await this.save(project, build).catch(() => undefined);
      await fsp.rm(ctx.stage, { recursive: true, force: true }).catch(() => undefined);
    }
    if (build.status === "candidate") await this.clearSuperseded(project, build).catch(() => undefined);
  }

  /**
   * Only the latest build of a purpose keeps its files (writing model, 9): once a build ends as a candidate, the
   * files of the earlier builds of its purpose are cleared from the engine's candidates folder, unless one went
   * into a delivery. They are the engine's own copies, made again from the recorded inputs; the records stay in
   * the project, with their inputs, checks and review, and say when their files were cleared.
   */
  private async clearSuperseded(project: Project, latest: Build) {
    if (this.closed) return;
    for (const old of supersededBuilds(await this.list(project.id), latest)) {
      const dir = this.candidateDir(project.id, old.id);
      // Only a file in the build's own folder is removed: a record whose output path leaves it is passed over.
      for (const o of old.outputs) {
        const file = await within(dir, o.path).catch(() => null);
        if (file) await fsp.rm(file, { force: true });
      }
      await fsp.rm(path.join(dir, "generated"), { recursive: true, force: true });
      await this.save(project, { ...old, cleared: Date.now() });
    }
  }

  /**
   * Each purpose's latest build that ended (writing model, 8, Works): its status, whether its files are still
   * there, whether it is older than the text (an input differs from the file now), and whether it can be rebuilt.
   * A build started with formats counts for the purposes whose output it made (`madeForPurpose`), so that a build
   * an assistant started by format is found under its purpose; its record is not changed.
   */
  async latestByPurpose(projectId: string, purposes: Purpose[]) {
    const { project, config } = await this.engine.projects.open(projectId);
    // A build by formats reads the main manuscript's chapters: while that manuscript lists parts with roles, or
    // cannot be read, no build by formats counts for a purpose.
    const own = await readManuscriptFile(project.root, config).catch(() => null);
    const main = { id: manuscriptEntry(config).id, partsWithRoles: !own || !!own.parts?.length };
    const out: Record<string, { buildId: string; status: Build["status"]; at: number; formats: string[]; cleared: boolean; olderThanText: boolean; rebuild: "can" | "text-only"; delivery?: string }> = {};
    for (const b of await this.list(projectId)) {
      if (b.status === "running") continue;
      const these = purposes.filter((p) => !out[p.id] && madeForPurpose(b, p, main));
      if (!these.length) continue;
      let older = false;
      for (const [rel, d] of Object.entries(b.inputs)) {
        const now = await readReplaced(projectPath(project.root, rel)).then(digest, () => "");
        if (now !== d) {
          older = true;
          break;
        }
      }
      const latest = { buildId: b.id, status: b.status, at: b.endedAt ?? b.createdAt, formats: b.formats, cleared: !!b.cleared, olderThanText: older, rebuild: await this.rebuild(b), ...(b.delivery ? { delivery: b.delivery } : {}) };
      for (const p of these) out[p.id] = { ...latest };
    }
    return out;
  }

  /** A build that went into a delivery: its files are kept, and it is not cleared. */
  async markDelivered(projectId: string, id: string, deliveryId: string) {
    const { project } = await this.engine.projects.open(projectId);
    const build = await this.get(projectId, id);
    const delivered: Build = { ...build, status: "sealed", delivery: deliveryId };
    await this.save(project, delivered);
    return delivered;
  }

  private async step(ctx: Ctx, name: string, fn: () => Promise<string | void>) {
    if (ctx.signal.aborted) throw new OperationError("cancelled", "Build cancelled");
    const s = ctx.build.steps.find((x) => x.name === name)!;
    Object.assign(s, { status: "running", startedAt: Date.now() });
    await this.save(ctx.project, ctx.build);
    const detail = await fn();
    Object.assign(s, { status: "passed", endedAt: Date.now(), ...(detail ? { detail } : {}) });
    await this.save(ctx.project, ctx.build);
  }

  /** Run a program in the sandbox; a non-zero exit fails the build with the end of its output. */
  private async program(ctx: Ctx, program: string, args: string[], cwd: string, env: Record<string, string> = {}, office = false) {
    const r = await runSandboxed(program, args, { cwd, stage: ctx.stage, deny: [ctx.project.root], log: ctx.log, signal: ctx.signal, env, office });
    if (r.stopped) throw new OperationError("cancelled", "Build cancelled");
    if (r.timedOut) throw new OperationError("internal", `${path.basename(program)} took longer than 20 minutes and was stopped`);
    if (r.code !== 0) {
      const tail = (await readReplaced(ctx.log, "utf8").catch(() => "")).trim().split("\n").slice(-12).join("\n");
      throw new OperationError("internal", `${path.basename(program)} failed (${r.code})\n${tail}`);
    }
  }

  /** Keep an output in the candidate folder and on the record. */
  private async keep(ctx: Ctx, from: string, name: string, format: BuildFormat) {
    const target = path.join(ctx.out, name);
    const bytes = await copyStaged(ctx.stage, from, target);
    ctx.build.outputs.push({ path: name, version: digest(bytes), size: bytes.length, format });
  }

  /** Keep a file the engine made for the build beside the candidate, and its digest on the record. */
  private async generated(ctx: Ctx, staged: string, name: string) {
    const target = path.join(ctx.out, "generated", name);
    await fsp.mkdir(path.dirname(target), { recursive: true });
    ctx.build.generated = { ...ctx.build.generated, [name]: digest(await copyStaged(ctx.stage, staged, target)) };
  }

  private async preflight(ctx: Ctx) {
    // A build needs a fixed text: what the person wrote becomes a version first; nothing is built past a held change.
    await this.engine.manuscripts.fixedPoint(ctx.project.id);
    await this.engine.manuscripts.gate.assertClear(ctx.project.root);
  }

  private async compile(ctx: Ctx, cwd: string, tex: string, outdir: string) {
    await this.program(ctx, this.need("latexmk"), ["-norc", "-xelatex", "-no-shell-escape", "-halt-on-error", "-interaction=nonstopmode", "-e", "$max_repeat=12", `-outdir=${outdir}`, tex], cwd, {
      TEXMFHOME: path.join(ctx.stage, "_texmf-home"),
      TEXMFVAR: path.join(ctx.stage, "_texmf-var"),
    });
  }

  // LaTeX: an imported project builds as before -----------------------------

  /**
   * Markdown chapters as the LaTeX their manuscript is set in: each is staged
   * by digest and written back by Pandoc with the skeleton's writer, in the
   * sandbox, as the file the entry inputs. Returns those files by path.
   */
  private async chaptersAsLatex(ctx: Ctx) {
    const { project, config, m, build, stage } = ctx;
    const t = m.typesetting!;
    const mdir = path.posix.dirname(config.manuscript.file);
    if (!m.chapters.length) throw new OperationError("refused", tr("The manuscript has no chapter"));
    const inputs = new Map<string, string>();
    for (const rel of [config.manuscript.file, ...m.chapters.map((c) => path.posix.join(mdir, c))]) {
      const bytes = await readReplaced(projectPath(project.root, rel)).catch(() => null);
      if (!bytes) throw new OperationError("refused", `${rel} cannot be read`);
      inputs.set(rel, digest(bytes));
    }
    await stageInputs(project.root, stage, inputs);
    const template = await this.templates.get("latex-skeleton@1");
    build.template = `${template.id}@${template.version}`;
    const work = path.join(stage, "_build");
    await fsp.mkdir(path.join(work, "template"), { recursive: true });
    await fsp.mkdir(path.join(work, "chapters"), { recursive: true });
    for (const f of template.files) {
      await fsp.copyFile(path.join(template.dir, f), path.join(work, "template", f)); // fs-direct: a file of an installed template, never replaced, checked by digest
      if ((await sha(path.join(work, "template", f))) !== template.digests[f]) throw new OperationError("conflict", tr("The template changed while the build was being prepared"));
      build.generated = { ...build.generated, [`template/${f}`]: template.digests[f] };
    }
    const macros = Object.fromEntries(Object.entries({ headings: t.headings, cite: t.cite, located: t.located, note: t.note, spans: t.spans }).filter(([, v]) => v !== undefined));
    await fsp.writeFile(path.join(work, "typesetting.yaml"), yaml.dump({ typesetting: macros }));
    await this.generated(ctx, path.join(work, "typesetting.yaml"), "typesetting.yaml");
    const overlay = new Map<string, string>();
    const pandoc = this.need("pandoc");
    const texts = await Promise.all(m.chapters.map(async (chapter) => ({ path: chapter, text: await readStaged(ctx.stage, path.join(stage, mdir, chapter), "utf8") })));
    const tables = numberTables(texts);
    if (tables.problems.length) throw new OperationError("refused", `${tr("Some tables cannot be built")}\n${tables.problems.slice(0, 12).join("\n")}`);
    for (const [i, chapter] of m.chapters.entries()) {
      const target = t.inputs[chapter];
      if (!target) throw new OperationError("refused", `${chapter} has no LaTeX file named for it in the manuscript's typesetting`);
      const made = path.join("_build", "chapters", `${String(i + 1).padStart(2, "0")}.tex`);
      // A chapter with table blocks is read from a copy where each block is a Pandoc table.
      let read = path.posix.join(mdir, chapter);
      if (findTableBlocks(texts[i].text).length || crossReferences(texts[i].text).length) {
        read = path.posix.join("_build", "chapters", `${String(i + 1).padStart(2, "0")}.md`);
        await fsp.writeFile(path.join(stage, read), tablesForPandoc(texts[i].text, tables.numbers, m.language ?? "en"));
      }
      // LF line ends on every system: Pandoc writes CRLF on Windows otherwise, and a chapter must come out the same everywhere.
      await this.program(ctx, pandoc, ["--eol=lf", "--from", chapterReader, "--metadata-file", "_build/typesetting.yaml", "--to", "_build/template/writer.lua", "--output", made, read], stage);
      overlay.set(target, await readStaged(ctx.stage, path.join(stage, made), "utf8"));
      await this.generated(ctx, path.join(stage, made), target);
    }
    return { overlay, inputs };
  }

  private async latex(ctx: Ctx) {
    const { project, config, m, build, stage } = ctx;
    const typeset = config.manuscript.format === "markdown" ? m.typesetting : undefined;
    const entry = typeset?.entry ?? m.entry;
    if (!entry) throw new OperationError("refused", tr("The manuscript names no entry file"));
    const dir = path.join(stage, path.posix.dirname(entry));
    const stem = path.posix.basename(entry).replace(/\.tex$/i, "");
    const name = (f: BuildFormat) => `${stem}.${formatExtension[f]}`;
    let texts = new Map<string, string>();
    let bibs: string[] = [];

    await this.step(ctx, "Input preflight", async () => {
      await this.preflight(ctx);
      const chapters = typeset ? await this.chaptersAsLatex(ctx) : { overlay: new Map<string, string>(), inputs: new Map<string, string>() };
      const fixed = await latexInputs(project.root, entry, chapters.overlay);
      if (fixed.problems.length) throw new OperationError("refused", fixed.problems.slice(0, 12).join("\n"));
      await stageInputs(project.root, stage, fixed.files);
      // What the build wrote itself takes the place the entry looks for it in.
      for (const [rel, text] of chapters.overlay) {
        await fsp.mkdir(path.dirname(path.join(stage, rel)), { recursive: true });
        await fsp.writeFile(path.join(stage, rel), text);
      }
      build.inputs = Object.fromEntries([...chapters.inputs, ...fixed.files]);
      if (m.outputs?.templateVersion) build.templateVersion = m.outputs.templateVersion;
      for (const rel of [...fixed.files.keys(), ...chapters.overlay.keys()]) if (/\.tex$/i.test(rel)) texts.set(rel, await readStaged(ctx.stage, path.join(stage, rel), "utf8"));
      bibs = [...fixed.files.keys()].filter((f) => /\.bib$/i.test(f));
      return typeset ? `${build.inputs ? Object.keys(build.inputs).length : 0} files; ${chapters.overlay.size} chapters written as LaTeX` : `${fixed.files.size} files`;
    });

    let citations = 0;
    let footnoteNotes = 0;
    let plainNotes = 0;
    await this.step(ctx, "Citation check", async () => {
      const known = new Set<string>();
      for (const b of bibs) for (const key of bibEntries(await readStaged(ctx.stage, path.join(stage, b), "utf8")).keys()) known.add(key);
      const real = (cs: ReturnType<typeof latexCitations>) => cs.filter((c) => !/[#\\]/.test(c.key));
      const cited = [...texts.values()].flatMap((t) => real(latexCitations(t)));
      citations = cited.length;
      footnoteNotes = [...texts.values()].reduce((n, t) => n + latexFootnoteNotes(real(latexCitations(t))), 0);
      plainNotes = [...texts.values()].reduce((n, t) => n + latexFootnotes(t), 0);
      const keys = [...new Set(cited.map((c) => c.key))];
      const missing = keys.filter((k) => !known.has(k));
      if (missing.length) throw new OperationError("refused", `${missing.length} cited keys are not in the bibliography: ${missing.slice(0, 12).join(", ")}`);
      // The bibliography typesets them; the library is what they stand for (one rule, citations.ts), as in the Markdown build.
      const records = await this.engine.citations.records(project.id, keys);
      const unrecorded = keys.filter((k) => !records.get(k));
      if (unrecorded.length) throw new OperationError("refused", `${unrecorded.length} cited keys have no record in the library: ${unrecorded.slice(0, 12).map((k) => `@${k}`).join(", ")}`);
      return `${citations} citations of ${keys.length} records, each in the bibliography and in the library. This does not show that the evidence is verified.`;
    });

    const pdf = path.join(dir, "build", `${stem}.pdf`);
    let compiled = false;
    const compileOnce = async () => {
      if (compiled) return;
      await this.compile(ctx, dir, path.posix.basename(entry), "build");
      compiled = true;
      await copyStaged(ctx.stage, path.join(dir, "build", `${stem}.log`), path.join(ctx.out, `${stem}.tex.log`)).catch(() => undefined);
    };
    const native = m.outputs?.word === "native-thesis";
    const bibArgs = bibs.flatMap((b) => ["--bibliography", path.relative(dir, path.join(stage, b))]);

    for (const f of build.formats as BuildFormat[]) {
      await this.step(ctx, stepNames[f], async () => {
        if (f === "pdf") {
          await compileOnce();
          await this.keep(ctx, pdf, name("pdf"), "pdf");
          return;
        }
        if (f === "word" && native) {
          // The native thesis exporter works from the sources and the compiled PDF.
          await compileOnce();
          const tools = path.join(stage, "_tools");
          await fsp.cp(resourceDir("writing", "../../../tools/writing"), tools, { recursive: true, filter: (s) => !s.includes("__pycache__") }); // fs-direct: files shipped with the engine
          const docx = path.join("build", name("word"));
          await this.program(ctx, this.need("python"), [path.join(tools, "native_thesis.py"), path.posix.basename(entry), path.join("build", `${stem}.pdf`), docx], dir, {
            PYTHONDONTWRITEBYTECODE: "1",
            SCHOLAY_SOFFICE: this.need("soffice"),
          }, true);
          await this.keep(ctx, path.join(dir, docx), name("word"), "word");
          return "native thesis exporter";
        }
        const pandoc = this.need("pandoc");
        const base = ["-f", "latex", path.posix.basename(entry), "--citeproc", ...bibArgs];
        const target = path.join("build", name(f));
        await fsp.mkdir(path.join(dir, "build"), { recursive: true });
        if (f === "word") await this.program(ctx, pandoc, [...base, "-o", target], dir);
        else if (f === "html") {
          const css = path.join(dir, "config", "report.css");
          await this.program(ctx, pandoc, [...base, "-s", "--embed-resources", "--mathml", "--toc", ...(fs.existsSync(css) ? ["--css", "config/report.css"] : []), "-o", target], dir); // fs-direct: the build's own staging folder
        } else await this.program(ctx, pandoc, [...base, "-t", "pptx", "--slide-level", "2", "-o", target], dir);
        await this.keep(ctx, path.join(dir, target), name(f), f);
        return "Pandoc";
      });
    }

    await this.step(ctx, "Format check", async () => {
      const entryText = texts.get(entry) ?? "";
      if (compiled) {
        const log = await readStaged(ctx.stage, path.join(dir, "build", `${stem}.log`), "latin1").catch(() => "");
        const p = texLogProblems(log);
        ctx.checks.push({ id: "tex-references", ok: !p.undefined.length && !p.general, detail: p.undefined.length ? `Undefined: ${p.undefined.slice(0, 10).join(", ")}` : p.general ? "The TeX log reports undefined references" : "No undefined reference or citation in the TeX log" });
      }
      if (build.formats.includes("pdf")) ctx.checks.push(await this.fontsEmbedded(path.join(ctx.out, name("pdf"))));
      if (build.formats.includes("word") && native) {
        const docx = path.join(ctx.out, name("word"));
        const r = await exec(this.need("python"), [path.join(resourceDir("writing", "../../../tools/writing"), "check_native.py"), docx], { env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" }, timeout: 300_000 }).then(
          (x) => ({ ok: true, text: `${x.stdout}${x.stderr}` }),
          (e: any) => ({ ok: false, text: `${e.stdout ?? ""}${e.stderr ?? e.message}` }),
        );
        ctx.checks.push({ id: "word-native", format: "word", ok: r.ok, detail: r.text.trim().split("\n").slice(-3).join(" ") || "The native Word regression checks passed" });
        if (latexUsesFootnoteCitations(entryText)) ctx.checks.push(await this.wordNotes(docx, footnoteNotes + plainNotes, `${citations} citations in the source, ${footnoteNotes} notes once runs of citations are one note, and ${plainNotes} hand-written notes`));
      }
      this.concludeChecks(ctx);
      return `${ctx.checks.length} checks`;
    });
  }

  // Markdown: through Pandoc and the template -------------------------------

  private async markdown(ctx: Ctx) {
    const { project, config, m, build, stage } = ctx;
    const mdir = path.posix.dirname(config.manuscript.file);
    const chapters = m.chapters.map((c) => path.posix.join(mdir, c));
    const stem = fileSlug(m.title);
    const name = (f: BuildFormat) => `${stem}.${formatExtension[f]}`;
    const work = path.join(stage, "_build");
    const staged: string[] = [];
    let source = "";
    let groups = 0;

    await this.step(ctx, "Input preflight", async () => {
      await this.preflight(ctx);
      if (!chapters.length) throw new OperationError("refused", tr("The manuscript has no chapter"));
      const fixed = await markdownInputs(project.root, config.manuscript.file, chapters, () => listFiles(project.root));
      if (fixed.problems.length) throw new OperationError("refused", fixed.problems.slice(0, 12).join("\n"));
      const template = await this.templates.get(m.template ?? defaultTemplate);
      build.template = `${template.id}@${template.version}`;
      await stageInputs(project.root, stage, fixed.files);
      build.inputs = Object.fromEntries(fixed.files);
      await fsp.mkdir(path.join(work, "template"), { recursive: true });
      await fsp.mkdir(path.join(work, "chapters"), { recursive: true });
      for (const f of template.files) {
        await fsp.copyFile(path.join(template.dir, f), path.join(work, "template", f)); // fs-direct: a file of an installed template, never replaced, checked by digest
        if ((await sha(path.join(work, "template", f))) !== template.digests[f]) throw new OperationError("conflict", tr("The template changed while the build was being prepared"));
        build.generated = { ...build.generated, [`template/${f}`]: template.digests[f] };
      }
      // Tables are numbered across the manuscript before any chapter is written for Pandoc.
      const texts = await Promise.all(chapters.map(async (chapter) => ({ path: chapter, text: await readStaged(ctx.stage, path.join(stage, chapter), "utf8") })));
      const tables = numberTables(texts);
      if (tables.problems.length) throw new OperationError("refused", `${tr("Some tables cannot be built")}\n${tables.problems.slice(0, 12).join("\n")}`);
      const lang = m.language ?? "en";
      // A patent's parts as they are printed: claims keep their numbers, reference numerals follow their names,
      // the description's paragraphs are numbered.
      const roleOf = new Map((ctx.parts ?? []).map((p) => [path.posix.join(mdir, p.file), p.role]));
      const patent = config.genre === "patent";
      const printed = (chapter: string, text: string) => {
        if (!patent) return numeralsForPandoc(text, { lang, claims: false });
        const role = roleOf.get(chapter);
        const t = claimsForPandoc(numeralsForPandoc(text, { lang, claims: role === "claims" }));
        return role === "description" ? numberParagraphs(t) : t;
      };
      // Each chapter as Pandoc reads it: tables as Pandoc tables, images by their path from the project, Obsidian's embeds as images.
      for (const [i, chapter] of chapters.entries()) {
        const text = printed(chapter, texts[i].text);
        const images = fixed.images.get(chapter) ?? new Map<string, string>();
        const resolved = obsidianEmbedsToPandoc(tablesForPandoc(text, tables.numbers, lang), (n) => images.get(n) ?? n).replace(/(!\[[^\]]*\]\(\s*<?)([^)\s>]+)(>?)/g, (whole, a: string, p: string, b: string) => {
          const hit = images.get(decodeURI(p));
          return hit ? `${a}${encodeURI(hit)}${b}` : whole;
        });
        const file = path.join("_build", "chapters", `${String(i + 1).padStart(2, "0")}.md`);
        await fsp.writeFile(path.join(stage, file), resolved.endsWith("\n") ? `${resolved}\n` : `${resolved}\n\n`);
        staged.push(file);
        source += `${text}\n`;
      }
      // A patent's parts carry their own headings, as the office's documents do: no title page of the project's name.
      const meta = { ...(config.genre === "patent" ? {} : { title: m.title }), ...(m.authors.length ? { author: m.authors } : {}), lang: m.language ?? "en" };
      await fsp.writeFile(path.join(work, "meta.yaml"), yaml.dump(meta));
      await this.generated(ctx, path.join(work, "meta.yaml"), "meta.yaml");
      return `${fixed.files.size} files, template ${build.template}`;
    });

    await this.step(ctx, "Citation check", async () => {
      const cited = markdownCitations(source);
      const keys = [...new Set(cited.map((c) => c.key))];
      const records = await this.engine.citations.records(project.id, keys);
      const missing = keys.filter((k) => !records.get(k));
      if (missing.length) throw new OperationError("refused", `${missing.length} cited keys have no record in the library: ${missing.slice(0, 12).map((k) => `@${k}`).join(", ")}`);
      await fsp.writeFile(path.join(work, "references.json"), JSON.stringify(keys.map((k) => cslItem(records.get(k)!, k)), null, 1));
      await this.generated(ctx, path.join(work, "references.json"), "references.json");
      // One note per citation group: `[@a; @b]` is one, and so is a citation in the running text.
      groups = new Set(cited.map((c) => c.start)).size;
      return `${cited.length} citations of ${keys.length} records, each in the library. This does not show that the evidence is verified.`;
    });

    const pandoc = this.need("pandoc");
    const common = ["--from", "markdown+smart", "--defaults", "_build/template/defaults.yaml", "--metadata-file", "_build/meta.yaml", "--citeproc", "--lua-filter", "_build/template/languages.lua", "--bibliography", "_build/references.json", "--csl", "_build/template/notes.csl", ...staged];
    for (const f of build.formats as BuildFormat[]) {
      await this.step(ctx, stepNames[f], async () => {
        const target = path.join("_build", `paper.${formatExtension[f]}`);
        if (f === "pdf") {
          await this.program(ctx, pandoc, [...common, "--template", "_build/template/template.tex", "-t", "latex", "-s", "--eol=lf", "-o", "_build/paper.tex"], stage);
          await this.generated(ctx, path.join(work, "paper.tex"), "paper.tex");
          await this.compile(ctx, stage, "_build/paper.tex", "_build/out");
          await copyStaged(ctx.stage, path.join(work, "out", "paper.log"), path.join(ctx.out, `${stem}.tex.log`)).catch(() => undefined);
          await this.keep(ctx, path.join(work, "out", "paper.pdf"), name("pdf"), "pdf");
          return "Pandoc, then XeLaTeX";
        }
        if (f === "word") await this.program(ctx, pandoc, [...common, "--reference-doc", "_build/template/reference.docx", "-o", target], stage);
        else if (f === "html") await this.program(ctx, pandoc, [...common, "-s", "--embed-resources", "--mathml", "--toc", "-o", target], stage);
        else await this.program(ctx, pandoc, [...common, "-t", "pptx", "--slide-level", "2", "-o", target], stage);
        await this.keep(ctx, path.join(stage, target), name(f), f);
        return "Pandoc";
      });
    }

    await this.step(ctx, "Format check", async () => {
      const spans = markdownLanguageSpans(source);
      const languages = [...new Set(spans.map((s) => s.lang))];
      if (build.formats.includes("pdf")) {
        const log = await readStaged(ctx.stage, path.join(work, "out", "paper.log"), "latin1").catch(() => "");
        const p = texLogProblems(log);
        ctx.checks.push({ id: "tex-references", format: "pdf", ok: !p.undefined.length && !p.general, detail: p.undefined.length ? `Undefined: ${p.undefined.slice(0, 10).join(", ")}` : "No undefined reference or citation in the TeX log" });
        const missing = [...log.matchAll(/Missing character: There is no (\S+)/g)].length;
        ctx.checks.push({ id: "pdf-glyphs", format: "pdf", ok: !missing, detail: missing ? `${missing} characters have no glyph in their font; mark their language, as in [ข้อความ]{lang=th}` : "Every character has a glyph" });
        ctx.checks.push(await this.fontsEmbedded(path.join(ctx.out, name("pdf"))));
        const tex = await readStaged(ctx.stage, path.join(work, "paper.tex"), "utf8");
        const kept = [...tex.matchAll(/\\foreignlanguage\{|\\begin\{otherlanguage\}/g)].length;
        if (spans.length) ctx.checks.push({ id: "pdf-languages", format: "pdf", ok: kept >= spans.length, detail: `The ${spans.length} language spans of the source are kept in LaTeX (${kept} marked runs in all)` });
      }
      if (build.formats.includes("word")) {
        const docx = path.join(ctx.out, name("word"));
        const hand = markdownFootnotes(source);
        ctx.checks.push(await this.wordNotes(docx, groups + hand, `${groups} citation notes and ${hand} notes written by hand in the source`));
        if (languages.length) {
          const xml = await this.docxPart(docx, "word/document.xml");
          const found = new Set([...xml.matchAll(/<w:lang [^>]*w:val="([^"]+)"/g)].map((x) => x[1].toLowerCase()));
          const lost = languages.filter((l) => !found.has(l.toLowerCase()));
          ctx.checks.push({ id: "word-languages", format: "word", ok: !lost.length, detail: lost.length ? `Language marks lost in Word: ${lost.join(", ")}` : `Language marks kept: ${languages.join(", ")}` });
        }
      }
      this.concludeChecks(ctx);
      return `${ctx.checks.length} checks`;
    });
  }

  // A patent's filing package ------------------------------------------------

  /**
   * A patent's filing package. For a design (R13) the office's own files are `130001/130001.xml` with each view as a JPEG named
   * by its place, and `130002/130002.xml` with the brief description, made from the recorded version and zipped.
   * Against what was filed (replacement pages), only the views replaced since and, if it changed, the brief
   * description go in, beside a table of the amendments; an amendment the comparison marks as certainly beyond
   * the filed pictures or text fails the build. For an invention or a utility model (R14) they are `100001.xml`
   * (claims), `100002.xml` (description), `100003.xml` with each figure as a JPEG and its size in millimetres
   * (drawings) and `100004.xml` (abstract); against what was filed, each changed document goes in whole. No
   * program runs: the files are written by the engine.
   */
  private async filing(ctx: Ctx) {
    const { project, config, build, stage } = ctx;
    const kind = config.kind ?? "invention";
    const mdir = path.posix.dirname(config.manuscript.file);
    const parts = (ctx.parts ?? []).map((p) => ({ path: path.posix.join(mdir, p.file), role: p.role }));
    const role = (r: string) => parts.find((p) => p.role === r) ?? null;
    const against = ctx.purpose?.against ? await this.engine.patents.filed(project.id) : null;
    if (ctx.purpose?.against && !against) throw new OperationError("refused", tr("Nothing was delivered on a filing occasion: make the filed version a delivery on the filing first"));
    const texts = new Map<string, string>();
    let amendments: Awaited<ReturnType<Patents["amendments"]>> | null = null;

    await this.step(ctx, "Input preflight", async () => {
      await this.preflight(ctx);
      const fixed = await markdownInputs(project.root, config.manuscript.file, parts.map((p) => p.path), () => listFiles(project.root));
      if (fixed.problems.length) throw new OperationError("refused", fixed.problems.slice(0, 12).join("\n"));
      await stageInputs(project.root, stage, fixed.files);
      build.inputs = Object.fromEntries(fixed.files);
      for (const p of parts) texts.set(p.path, await readStaged(ctx.stage, path.join(stage, p.path), "utf8"));
      if (against) build.against = { delivery: against.id, title: against.title, ...(against.version ? { version: against.version } : {}) };
      return `${fixed.files.size} files${against ? `, against ${against.title}` : ""}`;
    });

    await this.step(ctx, "Patent check", async () => {
      const r = await this.engine.patents.check(project.id);
      for (const p of r.problems) ctx.checks.push({ id: `patent-${p.check}`, ok: false, detail: `${p.part}:${p.line} ${fill(p.message, p.values)}` });
      if (r.problems.length) this.concludeChecks(ctx);
      if (against) {
        amendments = await this.engine.patents.amendments(project.id, against.id);
        const certain = amendments.flags.filter((f) => f.certain);
        ctx.checks.push({ id: "within-filing", ok: !certain.length, detail: certain.length ? certain.map((f) => `${f.path}:${f.line} ${fill(f.message, f.values)}`).join("; ") : `${amendments.flags.length} passages for a person to judge; none certainly beyond what was filed` });
        if (!amendments.changed) ctx.checks.push({ id: "amended", ok: false, detail: "Nothing changed since the filing: there are no replacement pages" });
        this.concludeChecksIfFailed(ctx);
      }
      return r.kind === "design" ? `${r.views.length} views` : `${r.claims.length} claims, ${r.numerals.length} reference numerals`;
    });

    const zipName = `${fileSlug(ctx.m.title)}${against ? " - replacement" : ""}.zip`;
    const entries: { name: string; bytes: Buffer }[] = [];
    await this.step(ctx, stepNames.filing, async () => {
      const request = readRequest(role("request") ? texts.get(role("request")!.path)! : null).request;
      if (kind === "design") {
        const viewsPart = role("views")!;
        const views = designViews(texts.get(viewsPart.path) ?? "");
        const brief = role("brief-description");
        const take = against ? new Set(amendments!.views.filter((v) => v.status === "replaced" || v.status === "renamed").map((v) => v.index)) : null;
        const chosen = views.map((v, i) => ({ ...v, index: i + 1 })).filter((v) => !take || take.has(v.index));
        const listed: { index: number; name: string; file: string }[] = [];
        for (const [n, v] of chosen.entries()) {
          const rel = pictureCandidates(viewsPart.path, v.file).find((c) => build.inputs[c]);
          if (!rel) throw new OperationError("refused", tr("The picture of {name} is not in the project: {file}").replace("{name}", v.name).replace("{file}", v.file));
          const file = viewFileName(request?.case, v.index);
          entries.push({ name: `130001/${file}`, bytes: await readStaged(ctx.stage, path.join(stage, rel)) });
          // Replacement pages number their views from 1 and keep each file's name from its place as filed.
          listed.push({ index: against ? n + 1 : v.index, name: v.name, file });
        }
        if (listed.length) entries.unshift({ name: "130001/130001.xml", bytes: Buffer.from(designViewsXml({ title: request?.title ?? ctx.m.title, pages: request?.briefDescriptionPages ?? 1, views: listed })) });
        const briefChanged = !against || amendments!.parts.some((p) => p.role === "brief-description" && p.status !== "same");
        if (brief && briefChanged) entries.push({ name: "130002/130002.xml", bytes: Buffer.from(briefDescriptionXml(briefDescriptionText(texts.get(brief.path) ?? ""))) });
      } else {
        // An invention or a utility model: claims, description, drawings and abstract, each the office's file
        // 100001 to 100004. Against what was filed, a document goes in whole when its part (or, for the drawings,
        // one of its pictures) changed since.
        const changed = (r: string) => !against || amendments!.parts.some((p) => p.role === r && p.status !== "same") || (r === "drawings" && amendments!.views.some((v) => v.status !== "same"));
        const claimsPart = role("claims");
        if (claimsPart && changed("claims")) {
          const claims = parseClaims(texts.get(claimsPart.path) ?? "");
          if (!claims.length) throw new OperationError("refused", tr("The claims part has no claims block"));
          entries.push({ name: "100001/100001.xml", bytes: Buffer.from(claimsXml(claims.map((c) => ({ n: c.n, text: filingText(c.text, { claims: true }) })))) });
        }
        const descriptionPart = role("description");
        if (descriptionPart && changed("description")) {
          const blocks = descriptionBlocks(texts.get(descriptionPart.path) ?? "");
          const other = blocks.filter((b) => b.kind === "other");
          if (other.length) throw new OperationError("refused", tr("The description has blocks the office's file does not take yet (lists, tables, pictures, formulas): {where}").replace("{where}", other.map((b) => `${descriptionPart.path}:${b.line}`).join(", ")));
          entries.push({ name: "100002/100002.xml", bytes: Buffer.from(descriptionXml(request?.title ?? ctx.m.title, blocks)) });
        }
        const drawingsPart = role("drawings");
        if (drawingsPart && changed("drawings")) {
          const figures = designViews(texts.get(drawingsPart.path) ?? "");
          const listed: { num: number; file: string; wi: string; he: string }[] = [];
          const pictures: { name: string; bytes: Buffer }[] = [];
          for (const [i, f] of figures.entries()) {
            const rel = pictureCandidates(drawingsPart.path, f.file).find((c) => build.inputs[c]);
            if (!rel) throw new OperationError("refused", tr("The picture of {name} is not in the project: {file}").replace("{name}", f.name || f.file).replace("{file}", f.file));
            const bytes = await readStaged(ctx.stage, path.join(stage, rel));
            const size = jpegSize(bytes);
            if (!size) throw new OperationError("refused", tr("{name} is not a JPEG picture: the office takes drawings as JPEG").replace("{name}", f.name || f.file));
            if (!size.dpiX || !size.dpiY) throw new OperationError("refused", tr("{name} gives no resolution: the office's file gives each figure's size in millimetres").replace("{name}", f.name || f.file));
            const file = drawingFileName(request?.case, i + 1);
            pictures.push({ name: `100003/${file}`, bytes });
            listed.push({ num: i + 1, file, wi: millimetres(size.width, size.dpiX), he: millimetres(size.height, size.dpiY) });
          }
          if (listed.length) entries.push({ name: "100003/100003.xml", bytes: Buffer.from(drawingsXml(listed)) }, ...pictures);
        }
        const abstractPart = role("abstract");
        if (abstractPart && changed("abstract")) {
          const paragraphs = descriptionBlocks(texts.get(abstractPart.path) ?? "").filter((b) => b.kind === "p").map((b) => b.text);
          entries.push({ name: "100004/100004.xml", bytes: Buffer.from(abstractXml(paragraphs)) });
        }
      }
      if (against) {
        const table = amendmentsTable(ctx.m.title, amendments!, build.inputs);
        entries.push({ name: "amendments.json", bytes: Buffer.from(JSON.stringify(amendments, null, 1)) });
        await fsp.writeFile(path.join(ctx.out, "Amendments.html"), await table(async (rel) => readStaged(ctx.stage, path.join(stage, rel)), async (d) => readReplaced(contentFile(project.root, d))));
        const bytes = await readReplaced(path.join(ctx.out, "Amendments.html"));
        build.outputs.push({ path: "Amendments.html", version: digest(bytes), size: bytes.length, format: "filing" });
      }
      const zip = writeZip(entries.filter((e) => e.name !== "amendments.json"), new Date(new Date().toDateString()));
      await fsp.writeFile(path.join(ctx.out, zipName), zip);
      build.outputs.unshift({ path: zipName, version: digest(zip), size: zip.length, format: "filing" });
      const json = entries.find((e) => e.name === "amendments.json");
      if (json) {
        await fsp.writeFile(path.join(stage, "amendments.json"), json.bytes);
        await this.generated(ctx, path.join(stage, "amendments.json"), "amendments.json");
      }
      return `${entries.filter((e) => e.name.endsWith(".jpg")).length} pictures, ${entries.filter((e) => e.name.endsWith(".xml")).length} office files`;
    });

    await this.step(ctx, "Format check", async () => {
      const back = readZip(await readReplaced(path.join(ctx.out, zipName)));
      const same = back.length === entries.filter((e) => e.name !== "amendments.json").length && back.every((e) => digest(e.bytes) === digest(entries.find((x) => x.name === e.name)?.bytes ?? Buffer.alloc(0)));
      ctx.checks.push({ id: "filing-zip", format: "filing", ok: same, detail: same ? `The ZIP reads back as written: ${back.length} files` : "The ZIP does not read back as written" });
      const xml = back.filter((e) => e.name.endsWith(".xml"));
      // Every picture an office file names is in the package, beside it: a design's views, an invention's figures.
      const named = xml.flatMap((e) => {
        const dir = e.name.split("/")[0];
        const text = e.bytes.toString("utf8");
        return [...text.matchAll(/<视图>([^<]+)<\/视图>/g), ...text.matchAll(/<img file="([^"]+)"/g)].map((m) => `${dir}/${m[1]}`);
      });
      const missing = named.filter((n) => !back.some((e) => e.name === n));
      ctx.checks.push({ id: "filing-views", format: "filing", ok: !missing.length, detail: missing.length ? `Named in an office file but not in the package: ${missing.join(", ")}` : `Every picture the office files name is in the package (${named.length})` });
      const jpeg = back.filter((e) => e.name.endsWith(".jpg")).every((e) => e.bytes[0] === 0xff && e.bytes[1] === 0xd8 && e.bytes[2] === 0xff);
      ctx.checks.push({ id: "filing-jpeg", format: "filing", ok: jpeg, detail: jpeg ? "Every picture is a JPEG file" : "A picture in the package is not a JPEG file" });
      this.concludeChecks(ctx);
      return `${ctx.checks.length} checks`;
    });
  }

  /** Conclude the checks now if one has failed; otherwise go on. */
  private concludeChecksIfFailed(ctx: Ctx) {
    if (ctx.checks.some((c) => !c.ok)) this.concludeChecks(ctx);
  }

  // Checks ------------------------------------------------------------------

  /** The second review record. A failed check fails the build: its outputs stay to be looked at, and cannot be delivered. */
  private concludeChecks(ctx: Ctx) {
    const ok = ctx.checks.every((c) => c.ok);
    ctx.build.review = { layout: ctx.build.review?.layout ?? {}, structural: { at: Date.now(), ok, checks: ctx.checks } };
    if (!ok) throw new OperationError("internal", ctx.checks.filter((c) => !c.ok).map((c) => `${c.id}: ${c.detail}`).join("\n"));
  }

  private async fontsEmbedded(pdf: string): Promise<Check> {
    const pdffonts = this.tools().pdffonts;
    if (!pdffonts) return { id: "pdf-fonts", format: "pdf", ok: true, detail: "Not checked: pdffonts was not found" };
    const { stdout } = await exec(pdffonts, [pdf], { maxBuffer: 16_000_000 });
    // The same reading of pdffonts' table as the independent checks' (core/output-facts.ts).
    const fonts = parsePdfFonts(stdout);
    const loose = [...new Set(fonts.filter((f) => !f.embedded).map((f) => f.name))];
    return { id: "pdf-fonts", format: "pdf", ok: !loose.length, detail: loose.length ? `Not embedded: ${loose.join(", ")}` : `All ${fonts.length} fonts are embedded` };
  }

  private async docxPart(docx: string, part: string) {
    const bytes = await zipPart(docx, part);
    if (!bytes) throw new Error(`The Word file has no ${part}`);
    return bytes.toString("utf8");
  }

  /** Word's footnotes: the markers in the text and the notes themselves must each equal what the source has. */
  private async wordNotes(docx: string, expected: number, what: string): Promise<Check> {
    const body = await this.docxPart(docx, "word/document.xml");
    const notes = await this.docxPart(docx, "word/footnotes.xml").catch(() => "");
    // The same count as the independent checks' (core/output-facts.ts).
    const written = wordFootnotes(body, notes);
    const markers = written.markers;
    const real = written.notes.length;
    return {
      id: "word-footnotes",
      format: "word",
      ok: markers === expected && real === expected,
      detail: `${markers} footnote markers and ${real} notes in Word; ${what}`,
    };
  }

  // The person's review ------------------------------------------------------

  /** The third review record: a person looked at the layout of one format, and says what they checked. */
  async review(projectId: string, id: string, format: string, note: string) {
    const { project } = await this.engine.projects.open(projectId);
    const build = await this.get(projectId, id);
    if (build.status !== "candidate") throw new OperationError("refused", tr("Only a candidate is reviewed"));
    if (!build.outputs.some((o) => (o.format ?? "") === format)) throw new OperationError("invalid_input", tr("The build has no output of that format"));
    if (!note.trim()) throw new OperationError("invalid_input", tr("Say what you checked in the layout"));
    build.review = { structural: build.review?.structural, layout: { ...build.review?.layout, [format]: { at: Date.now(), note: note.trim() } } };
    const manual = build.steps.find((s) => s.name === "Manual check");
    const all = build.outputs.every((o) => build.review!.layout[o.format ?? ""]);
    if (manual) Object.assign(manual, all ? { status: "passed", endedAt: Date.now() } : { status: "pending" });
    await this.save(project, build);
    return build;
  }
}
