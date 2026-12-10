/**
 * The programs Scholay uses and does not ship (plan, R7): which are there,
 * which are missing, and how each is installed.
 *
 * Scholay installs three Python environments itself, into its data folder: the
 * Word exporter's, the analysis one, and the layout model's for editions (with
 * the model's weights), each from a pinned list, wheels only.
 * A program of the system (Pandoc, Poppler, Tesseract, LibreOffice) is
 * installed through Homebrew when that is there, by the command shown to the
 * person first; TeX is theirs to install. An installation is a download: it
 * is refused offline and while a turn or a build runs, never offered to an
 * assistant, and one runs at a time.
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { execFile, execFileSync, spawn } from "node:child_process";
import { promisify } from "node:util";
import { tr } from "../../core/i18n.ts";
import type { Engine } from "../engine.ts";
import { OperationError } from "../errors.ts";
import { findProgram, here, installCommand, officeDirs, pointFolder, pythonNames, venvPython } from "../kernel/platform.ts";
import { sandboxInstallOf, sandboxOf, type ExternalTool } from "../../core/platform.ts";
import { sandboxState } from "../outputs/sandbox.ts";
import { resourceDir } from "../outputs/templates.ts";
import { lstatReplaced, renameOver } from "../kernel/files.ts";

const exec = promisify(execFile);

export type ToolStatus = {
  id: string;
  /** What it is for. */
  purpose: string;
  found: string | null;
  /** How it is installed: by Scholay into its data folder, through Homebrew, or by the person. */
  install: "scholay" | "homebrew" | "manual";
  /** The command that installs it, where one command does. */
  command?: string;
  detail?: string;
  /** Values for the placeholders of `detail`, where it is a message of the catalogues. */
  vars?: Record<string, string>;
};

const environments = { writing: "writing.txt", analysis: "analysis.txt", sources: "sources.txt" } as const;

/** The layout model an edition's regions come from: its folder in the model's repository, and where it is kept. */
/**
 * Environments whose pinned list is complete, installed without dependency resolution, and the import that
 * proves one works. MinerU's own list names much its layout model never loads, some of it without wheels.
 */
const exactLists: Partial<Record<keyof typeof environments, string>> = {
  sources: "import torch, pypdfium2; from mineru.model.layout.pp_doclayoutv2 import PPDocLayoutV2LayoutModel",
};

const layoutModel = { repo: "MinerU-4_models_torch", folder: "Layout/PP-DocLayoutV2", dir: "PP-DocLayoutV2" };
type EnvironmentId = keyof typeof environments;

const brewed: Record<string, { program: string; command: string[]; purpose: string }> = {
  pandoc: { program: "pandoc", command: ["install", "pandoc"], purpose: tr("Markdown builds, Word, HTML, slides, and writing chapters back as LaTeX") },
  poppler: { program: "pdftotext", command: ["install", "poppler"], purpose: tr("Reading a PDF's text and fonts") },
  tesseract: { program: "tesseract", command: ["install", "tesseract", "tesseract-lang"], purpose: tr("Recognising the text of scanned pages") },
  libreoffice: { program: "soffice", command: ["install", "--cask", "libreoffice"], purpose: tr("The native Word exporter's pagination") },
  imagemagick: { program: "magick", command: ["install", "imagemagick"], purpose: tr("Cleaning the figures cut out of pages") },
};

export class Tools {
  private installing: string | null = null;

  constructor(private readonly engine: Engine) {}

  private root() {
    return path.join(this.engine.dataDir, "tools");
  }
  /** The Python of an environment Scholay installed, when it is ready. */
  python(id: EnvironmentId) {
    const p = venvPython(path.join(this.root(), id));
    return fs.existsSync(p) ? p : null; // fs-direct: a tool environment, put in place only by renameOver
  }
  /** The layout model's weights, when they are there. */
  layoutModel() {
    const p = path.join(this.root(), "models", layoutModel.dir);
    return fs.existsSync(path.join(p, "config.json")) && fs.existsSync(path.join(p, "model.safetensors")) ? p : null; // fs-direct: a tool environment, put in place only by renameOver
  }
  private requirements(id: EnvironmentId) {
    const given = process.env[`SCHOLAY_REQUIREMENTS_${id.toUpperCase()}`];
    if (given) return given.split(/\s+/).filter(Boolean);
    return fs
      // fs-direct: a file shipped with the engine
      .readFileSync(path.join(resourceDir("requirements", "../../../tools/requirements"), environments[id]), "utf8")
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#"));
  }
  /** A Python new enough for the pinned wheels and old enough to have them. */
  private basePython() {
    for (const name of pythonNames()) {
      const found = findProgram(name);
      // A versioned name says its version; plain `python` (Windows) is asked.
      if (found && (/\d$/.test(name) || this.fitsWheels(found))) return found;
    }
    return null;
  }
  private fitting = new Map<string, boolean>();
  private fitsWheels(python: string) {
    let fits = this.fitting.get(python);
    if (fits === undefined) {
      try {
        fits = /^3\.1[123]\./.test(execFileSync(python, ["-c", "import platform; print(platform.python_version())"], { encoding: "utf8", timeout: 10_000, windowsHide: true }).trim());
      } catch {
        fits = false;
      }
      this.fitting.set(python, fits);
    }
    return fits;
  }

  async status(): Promise<ToolStatus[]> {
    const brew = here().system === "darwin" && findProgram("brew");
    const out: ToolStatus[] = [];
    for (const [id, purpose] of [
      ["writing", tr("The native Word exporter")],
      ["analysis", tr("Isolated analyses and named checks")],
      ["sources", tr("Editions: the layout of pages and the figures on them")],
    ] as const) {
      // The layout environment is ready only with the model's weights beside it.
      const ready = id === "sources" && !this.layoutModel() ? null : this.python(id);
      let record: { python?: string; packages?: string[] } | null = null;
      try {
        // fs-direct: written once in a new environment folder, never replaced
        if (ready) record = JSON.parse(fs.readFileSync(path.join(this.root(), id, "ready.json"), "utf8"));
      } catch {
        // An environment put there by hand has no record of its own.
      }
      out.push({
        id,
        purpose,
        found: ready,
        install: "scholay",
        detail: ready ? (record?.python ? `Python ${record.python}, ${record.packages?.length ?? 0} packages` : "installed by hand") : this.basePython() ? `${this.requirements(id).length} pinned packages` : `needs Python 3.12 or 3.13 first (${installCommand("python")})`,
      });
    }
    for (const [id, b] of Object.entries(brewed))
      out.push({ id, purpose: b.purpose, found: findProgram(b.program, id === "libreoffice" ? officeDirs() : []), install: brew ? "homebrew" : "manual", command: installCommand(id as ExternalTool) });
    // The sandbox every build and analysis runs in; without it nothing is built, and the reason is given.
    const sandbox = await sandboxState();
    const backend = sandboxOf(here().system);
    out.push({
      id: "sandbox",
      purpose: tr("Isolation for builds and analyses"),
      found: sandbox.backend ? sandbox.program : null,
      install: "manual",
      // The install command only where the program is missing, not where it is there and blocked.
      ...(backend && sandboxInstallOf(backend) && !sandbox.backend && sandbox.vars?.command ? { command: sandbox.vars.command } : {}),
      ...(sandbox.backend ? {} : { detail: sandbox.reason, ...(sandbox.vars ? { vars: sandbox.vars } : {}) }),
    });
    out.push({ id: "tex", purpose: tr("PDF builds (latexmk and XeLaTeX)"), found: findProgram("latexmk") && findProgram("xelatex") ? findProgram("latexmk") : null, install: "manual", command: installCommand("tex"), ...(here().system === "darwin" ? { detail: tr("about 5 GB, and asks for the computer's password") } : here().system === "win32" ? { detail: tr("TeX Live from CTAN, kept in the folder its installer proposes under C:\\texlive. MiKTeX, or a TeX inside your own folder, cannot run in Scholay's sandbox") } : {}) });
    return out;
  }

  private async run(program: string, args: string[], log: string, limitMs: number, env: Record<string, string> = {}) {
    await fsp.appendFile(log, `\n$ ${path.basename(program)} ${args.join(" ")}\n`);
    const out = fs.createWriteStream(log, { flags: "a" });
    return new Promise<void>((resolve, reject) => {
      const child = spawn(program, args, { env: { ...process.env, PIP_DISABLE_PIP_VERSION_CHECK: "1", PYTHONDONTWRITEBYTECODE: "1", HOMEBREW_NO_AUTO_UPDATE: "1", ...env }, stdio: ["ignore", "pipe", "pipe"] });
      child.stdout.pipe(out, { end: false });
      child.stderr.pipe(out, { end: false });
      const timer = setTimeout(() => child.kill("SIGTERM"), limitMs);
      child.on("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        out.end();
        if (code === 0) resolve();
        else reject(new OperationError("internal", tr("The installation failed; its log says why: {log}"), { log }));
      });
    });
  }

  /** Install one tool. Returns its status afterwards. */
  async install(id: string) {
    this.engine.requireOnline();
    if (this.engine.assistant.busy() || this.engine.outputs.busy()) throw new OperationError("refused", tr("Stop the running turn or build first, then install"));
    if (this.installing) throw new OperationError("refused", tr("Another installation is running: {tool}"), { tool: this.installing });
    this.installing = id;
    const log = path.join(this.root(), `install-${id}.log`);
    try {
      await fsp.mkdir(this.root(), { recursive: true });
      await fsp.writeFile(log, `Installing ${id}, ${new Date().toISOString()}\n`);
      if (id in environments) {
        await this.environment(id as EnvironmentId, log);
        if (id === "sources") await this.downloadLayoutModel(log);
      }
      else if (id in brewed) {
        const brew = findProgram("brew");
        if (!brew) throw new OperationError("unavailable", tr("Homebrew is not installed; install {tool} yourself"), { tool: id });
        await this.run(brew, brewed[id].command, log, 45 * 60_000);
      } else throw new OperationError("refused", tr("Scholay does not install {tool}; the command for it is shown"), { tool: id });
    } finally {
      this.installing = null;
    }
    this.engine.events.emit({ type: "engine/notice", message: `tools:${id}` });
    return (await this.status()).find((t) => t.id === id)!;
  }

  /**
   * The layout model's weights, from the model's own repository (Hugging Face,
   * or ModelScope when that does not answer), into a folder beside the one they
   * will have; checked, then put in place.
   */
  private async downloadLayoutModel(log: string) {
    const python = this.python("sources");
    if (!python) throw new OperationError("internal", tr("The installation did not bring {tool}"), { tool: "sources" });
    const target = path.join(this.root(), "models", `${layoutModel.dir}-${Date.now()}`);
    // One source at a time, each in a process of its own with its own time limit: a download that stalls
    // raises nothing, so it is stopped, and the next source is tried.
    const from = (call: string) =>
      [
        "import os, shutil, sys",
        "os.environ['MINERU_TELEMETRY_DISABLED'] = '1'",
        "target, repo, folder = sys.argv[1], sys.argv[2], sys.argv[3]",
        "shutil.rmtree(target + '.dl', ignore_errors=True)",
        call,
        "shutil.move(os.path.join(target + '.dl', folder), target)",
        "shutil.rmtree(target + '.dl', ignore_errors=True)",
      ].join("\n");
    const sources = [
      { script: from("from huggingface_hub import snapshot_download\nsnapshot_download('opendatalab/' + repo, allow_patterns=[folder + '/*'], local_dir=target + '.dl')"), limit: 10 * 60_000 },
      { script: from("from modelscope import snapshot_download\nsnapshot_download('OpenDataLab/' + repo, allow_patterns=[folder + '/*'], local_dir=target + '.dl')"), limit: 20 * 60_000 },
    ];
    await fsp.mkdir(path.dirname(target), { recursive: true });
    let last: unknown = null;
    for (const source of sources) {
      try {
        await this.run(python, ["-c", source.script, target, layoutModel.repo, layoutModel.folder], log, source.limit, { MINERU_TELEMETRY_DISABLED: "1" });
        for (const f of ["config.json", "model.safetensors"])
          if (!fs.existsSync(path.join(target, f))) throw new OperationError("internal", tr("The installation did not bring {tool}"), { tool: layoutModel.dir }); // fs-direct: the installation's own folder
        last = null;
        break;
      } catch (e) {
        last = e;
        await fsp.rm(target, { recursive: true, force: true });
        await fsp.rm(`${target}.dl`, { recursive: true, force: true });
      }
    }
    if (last) throw last;
    const alias = path.join(this.root(), "models", layoutModel.dir);
    if (fs.existsSync(alias)) await renameOver(alias, `${alias}.previous-${Date.now()}`); // fs-direct: a tool's folder, put in place only by renameOver
    await renameOver(target, alias);
  }

  /**
   * A Python environment in the data folder: made beside the place it will
   * have, filled from the pinned list with wheels only, checked by importing
   * what was installed, and only then put in place. An earlier one is kept
   * beside it until the new one is there.
   */
  private async environment(id: EnvironmentId, log: string) {
    const base = this.basePython();
    if (!base) throw new OperationError("unavailable", tr("Python 3.12 or 3.13 is needed first: {command}"), { command: installCommand("python") });
    const requirements = this.requirements(id);
    const target = path.join(this.root(), "environments", `${id}-${Date.now()}`);
    await fsp.mkdir(path.dirname(target), { recursive: true });
    try {
      await this.run(base, ["-m", "venv", target], log, 5 * 60_000);
      const python = venvPython(target);
      const extra = (process.env.SCHOLAY_PIP_ARGS ?? "").split(/\s+/).filter(Boolean);
      const exact = exactLists[id];
      await this.run(python, ["-m", "pip", "install", "--only-binary=:all:", ...(exact ? ["--no-deps"] : []), ...extra, ...requirements], log, 20 * 60_000);
      if (exact) await this.run(python, ["-I", "-c", exact], log, 5 * 60_000, { MINERU_TELEMETRY_DISABLED: "1" });
      const { stdout: version } = await exec(python, ["-c", "import platform; print(platform.python_version())"]);
      const { stdout: frozen } = await exec(python, ["-m", "pip", "freeze"]);
      const packages = frozen.split("\n").map((l) => l.trim()).filter(Boolean);
      for (const r of requirements) {
        const name = r.split("==")[0].toLowerCase().replace(/_/g, "-");
        if (!packages.some((p) => p.toLowerCase().replace(/_/g, "-").startsWith(`${name}==`))) throw new OperationError("internal", tr("The installation did not bring {tool}"), { tool: r });
      }
      await fsp.writeFile(path.join(target, "ready.json"), JSON.stringify({ id, python: version.trim(), installedAt: Date.now(), requirements, packages }, null, 2));
    } catch (e) {
      await fsp.rm(target, { recursive: true, force: true });
      throw e;
    }
    // The name the engine looks for points at the new environment; what was there before is set aside, not deleted.
    const alias = path.join(this.root(), id);
    const old = await lstatReplaced(alias).catch(() => null);
    if (old && !old.isSymbolicLink()) await renameOver(alias, path.join(this.root(), `${id}.previous-${Date.now()}`));
    await pointFolder(alias, target);
  }
}
