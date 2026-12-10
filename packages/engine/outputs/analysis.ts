/**
 * Isolated analysis and candidate artefacts (distillation, 7.4).
 *
 * An analysis is Python run in the build sandbox: no network, the project
 * unreadable. Its named inputs are frozen into `inputs/` first; whatever it
 * writes to `outputs/` is kept, with the code, the inputs and a manifest, as
 * a candidate in the data folder. The run is recorded in `.scholay/analyses/`.
 *
 * Artefacts are a few text files (a report, a figure's source, code) written
 * to a new candidate folder. Neither ever writes the manuscript, a source or
 * a release.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { tr } from "../../core/i18n.ts";
import type { Engine } from "../engine.ts";
import { OperationError } from "../errors.ts";
import { atomicJson, copyReplaced, digest, readReplaced, lstatReplaced, statReplaced } from "../kernel/files.ts";
import { projectPath } from "../projects/config.ts";
import { findProgram, readStaged, requireSandbox, runSandboxed } from "./sandbox.ts";

const maxInputs = 50;
const maxInputBytes = 200_000_000;
const maxOutputs = 100;
const maxOutputBytes = 200_000_000;
const analysisLimitMs = 5 * 60_000;
const artefactTypes = /\.(md|txt|csv|json|svg|html|tex|bib|py|yaml|yml)$/i;
const flatName = /^[A-Za-z0-9][A-Za-z0-9._ -]{0,119}$/;

export type AnalysisRun = {
  id: string;
  createdAt: number;
  endedAt: number;
  status: "completed" | "failed" | "timed-out";
  title: string;
  inputs: Record<string, string>;
  code: string;
  outputs: { path: string; version: string; size: number }[];
  exitCode: number;
  log: string;
  folder: string;
};

/** One run of a named check (distillation, 7.4): what it read, by digest, and what it reported. */
export type CheckRun = {
  id: string;
  checkId: string;
  title: string;
  createdAt: number;
  endedAt?: number;
  status: "passed" | "failed" | "timed-out";
  /** The script first, then its inputs, each with the digest of the copy that ran. */
  inputs: Record<string, string>;
  exitCode?: number;
  report: string;
};

export class Analyses {
  constructor(private readonly engine: Engine) {}

  private dir(projectId: string, name: string) {
    return path.join(this.engine.dataDir, "candidates", projectId, name);
  }

  async list(projectId: string): Promise<AnalysisRun[]> {
    const { project } = await this.engine.projects.open(projectId);
    const dir = path.join(project.root, ".scholay", "analyses");
    const out: AnalysisRun[] = [];
    for (const f of await fs.readdir(dir).catch(() => [])) {
      const r = await readReplaced(path.join(dir, f), "utf8").then(JSON.parse, () => null);
      if (r?.id) out.push(r);
    }
    return out.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
  }

  /** Run Python on frozen inputs. Results must be written to `outputs/`. */
  async run(projectId: string, input: { title: string; code: string; inputs: string[] }): Promise<AnalysisRun> {
    const { project } = await this.engine.projects.open(projectId);
    await requireSandbox();
    const python = this.engine.tools.python("analysis") ?? findProgram("python3");
    if (!python) throw new OperationError("unavailable", tr("{tool} is needed for this build and was not found"), { tool: "python3" });
    if (!input.code.trim()) throw new OperationError("invalid_input", tr("An analysis needs its code"));
    if (input.inputs.length > maxInputs) throw new OperationError("invalid_input", tr("An analysis takes at most 50 inputs"));
    const id = randomUUID();
    const stage = path.join(this.engine.dataDir, "staging", `analysis-${id}`);
    const folder = this.dir(projectId, `analysis-${id}`);
    const createdAt = Date.now();
    try {
      await fs.mkdir(path.join(stage, "inputs"), { recursive: true });
      await fs.mkdir(path.join(stage, "outputs"), { recursive: true });
      const inputs: Record<string, string> = {};
      let total = 0;
      for (const rel of [...new Set(input.inputs)]) {
        let source: string;
        try {
          source = projectPath(project.root, rel);
        } catch {
          throw new OperationError("refused", tr("The path leaves the project"));
        }
        const stat = await statReplaced(source).catch(() => null);
        if (!stat?.isFile()) throw new OperationError("not_found", tr("There is no such file in the project"));
        total += stat.size;
        if (total > maxInputBytes) throw new OperationError("refused", tr("The inputs of an analysis are at most 200 MB in all"));
        const target = path.join(stage, "inputs", rel);
        await fs.mkdir(path.dirname(target), { recursive: true });
        await copyReplaced(source, target);
        inputs[rel] = digest(await readReplaced(target));
      }
      await fs.writeFile(path.join(stage, "analysis.py"), input.code);
      const log = path.join(stage, "log.txt");
      await fs.writeFile(log, "");
      const r = await runSandboxed(python, ["-I", "-B", "analysis.py"], { cwd: stage, stage, deny: [project.root], log, limitMs: analysisLimitMs, env: { MPLBACKEND: "Agg", MPLCONFIGDIR: path.join(stage, ".tmp") } });
      // What it left in outputs/, bounded, copied out of staging as plain files: staging is not moved, so no access
      // list or label a program set on it, and no link, comes with it (readStaged refuses a link whenever it is read).
      const outputs: AnalysisRun["outputs"] = [];
      let bytes = 0;
      await fs.mkdir(folder, { recursive: true });
      const copyOut = async (rel: string, kept?: (b: Buffer, rel: string) => void) => {
        const from = path.join(stage, rel);
        const st = await lstatReplaced(from).catch(() => null);
        if (st?.isDirectory()) {
          await fs.mkdir(path.join(folder, rel), { recursive: true });
          for (const name of (await fs.readdir(from)).sort()) await copyOut(path.join(rel, name), kept);
        } else if (st?.isFile()) {
          const b = await readStaged(stage, from);
          kept?.(b, rel.split(path.sep).join("/"));
          await fs.writeFile(path.join(folder, rel), b);
        }
      };
      await copyOut("outputs", (b, rel) => {
        bytes += b.length;
        if (outputs.length >= maxOutputs || bytes > maxOutputBytes) throw new OperationError("refused", tr("An analysis keeps at most 100 output files and 200 MB"));
        outputs.push({ path: rel, version: digest(b), size: b.length });
      });
      await copyOut("inputs");
      await copyOut("analysis.py");
      const logText = await readStaged(stage, log, "utf8").catch(() => "");
      await fs.writeFile(path.join(folder, "log.txt"), logText);
      await fs.rm(stage, { recursive: true, force: true });
      const run: AnalysisRun = {
        id,
        createdAt,
        endedAt: Date.now(),
        status: r.timedOut ? "timed-out" : r.code === 0 ? "completed" : "failed",
        title: input.title.trim().slice(0, 200) || "Analysis",
        inputs,
        code: `analysis-${id}/analysis.py`,
        outputs,
        exitCode: r.code,
        log: logText.slice(-8000),
        folder: `analysis-${id}`,
      };
      await fs.writeFile(path.join(folder, "manifest.json"), JSON.stringify(run, null, 2));
      await atomicJson(path.join(project.root, ".scholay", "analyses", `${id}.json`), run);
      return run;
    } catch (e) {
      await fs.rm(stage, { recursive: true, force: true });
      await fs.rm(folder, { recursive: true, force: true });
      throw e;
    }
  }

  /** The project's named checks, each with its runs, newest first. */
  async checks(projectId: string) {
    const { project, config } = await this.engine.projects.open(projectId);
    const dir = path.join(project.root, ".scholay", "checks");
    const runs: CheckRun[] = [];
    for (const f of await fs.readdir(dir).catch(() => [])) {
      const r = await readReplaced(path.join(dir, f), "utf8").then(JSON.parse, () => null);
      if (r?.id && r.checkId) runs.push(r);
    }
    runs.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
    return (config.checks ?? []).map((c) => ({
      ...c,
      runs: runs.filter((r) => r.checkId === c.id).map((r) => ({ id: r.id, createdAt: r.createdAt, status: r.status, report: String(r.report ?? "").slice(-2000) })),
    }));
  }

  /**
   * Run a named check: its script and its inputs are copied, at their own
   * paths, into a folder outside the project and digested; the script runs
   * there with no network and the project unreadable; the record of the run
   * goes to `.scholay/checks/`. A check passes when the script ends with code
   * 0 and does not report `"passed": false`. Nothing else of the project is run.
   */
  async check(projectId: string, checkId: string): Promise<CheckRun> {
    const { project, config } = await this.engine.projects.open(projectId);
    const named = (config.checks ?? []).find((c) => c.id === checkId);
    if (!named) throw new OperationError("not_found", tr("This project has no check of that name"));
    await requireSandbox();
    const python = this.engine.tools.python("analysis") ?? findProgram("python3");
    if (!python) throw new OperationError("unavailable", tr("{tool} is needed for this build and was not found"), { tool: "python3" });
    if (!/\.py$/i.test(named.script)) throw new OperationError("refused", tr("A check is a Python script"));
    const id = randomUUID();
    const stage = path.join(this.engine.dataDir, "staging", `check-${id}`);
    const createdAt = Date.now();
    try {
      await fs.mkdir(stage, { recursive: true });
      const inputs: Record<string, string> = {};
      let total = 0;
      for (const rel of [...new Set([named.script, ...named.inputs])]) {
        let source: string;
        try {
          source = projectPath(project.root, rel);
        } catch {
          throw new OperationError("refused", tr("The path leaves the project"));
        }
        const stat = await statReplaced(source).catch(() => null);
        if (!stat?.isFile()) throw new OperationError("not_found", tr("The check names a file the project does not have: {path}"), { path: rel });
        total += stat.size;
        if (total > maxInputBytes) throw new OperationError("refused", tr("The inputs of an analysis are at most 200 MB in all"));
        const target = path.join(stage, rel);
        await fs.mkdir(path.dirname(target), { recursive: true });
        await copyReplaced(source, target);
        inputs[rel] = digest(await readReplaced(target));
      }
      const log = path.join(stage, ".scholay-check.log");
      await fs.writeFile(log, "");
      const r = await runSandboxed(python, ["-I", "-B", named.script], { cwd: stage, stage, deny: [project.root], log, limitMs: analysisLimitMs, env: { MPLBACKEND: "Agg", MPLCONFIGDIR: path.join(stage, ".tmp") } });
      const report = (await readStaged(stage, log, "utf8")).slice(-8000);
      const saidFailed = /"passed"\s*:\s*false/.test(report);
      const run: CheckRun = {
        id,
        checkId: named.id,
        title: named.title,
        createdAt,
        endedAt: Date.now(),
        status: r.timedOut ? "timed-out" : r.code === 0 && !saidFailed ? "passed" : "failed",
        inputs,
        exitCode: r.code,
        report,
      };
      await atomicJson(path.join(project.root, ".scholay", "checks", `${id}.json`), run);
      return run;
    } finally {
      await fs.rm(stage, { recursive: true, force: true });
    }
  }

  /** Write a few text files into a new candidate folder. Never the manuscript, a source or a release. */
  async artefacts(projectId: string, input: { title: string; files: { name: string; content: string }[] }) {
    await this.engine.projects.open(projectId);
    if (!input.files.length || input.files.length > 20) throw new OperationError("invalid_input", tr("Artefacts are 1 to 20 files"));
    const names = new Set<string>();
    for (const f of input.files) {
      if (!flatName.test(f.name) || !artefactTypes.test(f.name) || names.has(f.name.toLowerCase()))
        throw new OperationError("invalid_input", tr("An artefact has a plain, unique file name of a text type: {name}"), { name: f.name });
      names.add(f.name.toLowerCase());
    }
    const id = randomUUID();
    const folder = this.dir(projectId, `artifact-${id}`);
    await fs.mkdir(folder, { recursive: true });
    const files = [];
    for (const f of input.files) {
      await fs.writeFile(path.join(folder, f.name), f.content, { flag: "wx" });
      files.push({ path: f.name, version: digest(f.content), size: Buffer.byteLength(f.content) });
    }
    const manifest = { id, createdAt: Date.now(), title: input.title.trim().slice(0, 200) || "Artefacts", files, folder: `artifact-${id}` };
    await fs.writeFile(path.join(folder, "manifest.json"), JSON.stringify(manifest, null, 2));
    return manifest;
  }

  /** A candidate folder's manifest, as it was written. */
  async manifest(projectId: string, name: string) {
    const dir = await this.folder(projectId, name);
    const m = await readReplaced(path.join(dir, "manifest.json"), "utf8").then(JSON.parse, () => null);
    if (!m || typeof m !== "object") throw new OperationError("not_found", tr("This candidate folder has no manifest"));
    return m as Record<string, unknown>;
  }

  /** One file of a candidate folder, for opening it: a plain name or a path inside the folder, never outside it. */
  async file(projectId: string, name: string, rel: string) {
    const dir = await this.folder(projectId, name);
    const full = path.resolve(dir, rel);
    if (!full.startsWith(dir + path.sep)) throw new OperationError("invalid_input", tr("There is no such file in this candidate"));
    if (!(await statReplaced(full).catch(() => null))?.isFile()) throw new OperationError("not_found", tr("There is no such file in this candidate"));
    return full;
  }

  /** Where a candidate folder of this project is, for opening it. */
  async folder(projectId: string, name: string) {
    await this.engine.projects.open(projectId);
    if (!/^(analysis|artifact|deck)-[0-9a-f-]{36}$/.test(name)) throw new OperationError("invalid_input", tr("There is no such candidate folder"));
    const dir = this.dir(projectId, name);
    if (!(await statReplaced(dir).catch(() => null))?.isDirectory()) throw new OperationError("not_found", tr("There is no such candidate folder"));
    return dir;
  }
}
