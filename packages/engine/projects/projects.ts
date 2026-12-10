/**
 * Projects (plan, 2.3; design, 4). Every project has the same small skeleton
 * and is a folder the engine creates, or an earlier project imported into a
 * new folder; an existing folder is not adopted as it is.
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Project } from "../../core/records.ts";
import { tr } from "../../core/i18n.ts";
import { projectFolderName } from "../../core/project-folder.ts";
import { OperationError } from "../errors.ts";
import { atomicJson, isWithin, readReplaced, statReplaced } from "../kernel/files.ts";
import bundle from "../../../packaging/bundle.json" with { type: "json" };
import type { EventBus } from "../kernel/events.ts";
import type { Store } from "../store/store.ts";
import { configFile, dumpManuscriptFile, normalizeConfig, projectPath, readConfig, readManuscriptFile, storedConfig, type ProjectConfig } from "./config.ts";
import { genreOfKind, type GenreId } from "../../core/genres.ts";

export const skeleton = ["manuscript/chapters", "notes", "figures", "data", "releases", ".scholay"];

const fileSlug = (s: string) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "chapter";

export class Projects {
  /** The job running in each project, while one runs. */
  private jobs = new Map<string, string>();

  constructor(
    private readonly store: Store,
    private readonly events: EventBus,
    /** Where the engine's plugin files are, to install into a new project's vault; null when not run from a plugin. */
    private readonly pluginDir: string | null,
    private readonly dataDir: string,
  ) {}

  /** Where new projects are made, unless a folder is named. */
  root() {
    return this.store.setting<string>(
      "projects.root",
      process.env.SCHOLAY_PROJECTS_ROOT || path.join(os.homedir(), "Documents", "Scholay Workbench", "Projects"),
    );
  }
  setRoot(root: string) {
    this.store.setSetting("projects.root", path.resolve(root));
  }

  list() {
    return this.store.projects();
  }

  get(id: string): Project {
    const p = this.store.project(id);
    if (!p) throw new OperationError("not_found", tr("There is no such project"));
    return p;
  }

  /** The project and its configuration; refused for a folder of the earlier app, which has none of the new kind. */
  async open(id: string): Promise<{ project: Project; config: ProjectConfig }> {
    const project = this.get(id);
    const config = await readConfig(project.root, project.kind);
    if (!config)
      throw new OperationError(
        "refused",
        project.state === "archive"
          ? tr("This is an earlier folder kept as an archive; it is not opened as a project")
          : tr("This project's folder has no configuration"),
      );
    return { project, config };
  }

  /** A new Markdown project with the skeleton, one chapter, and the plugin installed in its vault. */
  /**
   * A new project in a new folder. Its manuscript starts with one chapter, or, where its genre names the parts it
   * starts with (`starts`, a patent's claims, description and abstract), with one file per part, each with its role.
   */
  async create(input: { name: string; folder?: string; chapterTitle?: string; genre?: GenreId; kind?: string; starts?: { role: string; title: string }[] }) {
    const name = input.name.trim();
    if (!name) throw new OperationError("invalid_input", tr("Name the project"));
    const root = path.resolve(input.folder ?? path.join(this.root(), projectFolderName(name)));
    const existing = await fs.readdir(root).catch(() => null);
    if (existing && existing.filter((n) => n !== ".DS_Store").length)
      throw new OperationError("refused", tr("That folder is not empty; a project is made in a new folder"));
    const id = randomUUID();
    const now = Date.now();
    for (const d of skeleton) await fs.mkdir(path.join(root, d), { recursive: true });
    if (input.starts?.length) {
      // A request is a form, YAML data (writing model, 4.4); every other part is Markdown with its title as heading.
      const parts = input.starts.map((p, i) => ({ file: `parts/${String(i + 1).padStart(2, "0")}-${fileSlug(p.role)}.${p.role === "request" ? "yaml" : "md"}`, role: p.role, title: p.title }));
      await fs.mkdir(path.join(root, "manuscript", "parts"), { recursive: true });
      for (const p of parts) await fs.writeFile(path.join(root, "manuscript", p.file), p.role === "request" ? requestStart(name) : `# ${p.title}\n\n`, { flag: "wx" });
      await fs.writeFile(
        path.join(root, "manuscript", "manuscript.yaml"),
        dumpManuscriptFile({ title: name, authors: [], chapters: [], parts: parts.map(({ file, role }) => ({ file, role })) }),
        { flag: "wx" },
      );
    } else {
      const chapterTitle = input.chapterTitle?.trim() || "Introduction";
      const chapter = `chapters/01-${fileSlug(chapterTitle)}.md`;
      await fs.writeFile(path.join(root, "manuscript", chapter), `# ${chapterTitle}\n\n`, { flag: "wx" });
      await fs.writeFile(
        path.join(root, "manuscript", "manuscript.yaml"),
        dumpManuscriptFile({ title: name, authors: [], chapters: [chapter] }),
        { flag: "wx" },
      );
    }
    const genre = input.genre ?? "general";
    const config = storedConfig({
      format: 3,
      id,
      name,
      createdAt: now,
      genre,
      ...(input.kind ? { kind: input.kind } : {}),
      manuscripts: [{ id: "main", role: "main", format: "markdown", file: "manuscript/manuscript.yaml" }],
      protectedPaths: [],
    });
    await atomicJson(path.join(root, configFile), config);
    await this.installPlugin(root);
    const project: Project = { id, name, root, state: "new", createdAt: now, ...(genre === "thesis" || genre === "paper" ? { kind: genre } : {}) };
    this.store.putProject(project);
    this.events.emit({ type: "projects/changed" });
    return project;
  }

  /** Register a folder the engine itself prepared (an import) as a project. */
  register(project: Project) {
    this.store.putProject(project);
    this.events.emit({ type: "projects/changed" });
    return project;
  }

  /**
   * Make the folder a vault that opens with Scholay: copy this plugin into it
   * and point it at this engine's data folder. Nothing happens when the engine
   * does not run from a plugin (tests, scripts).
   */
  async installPlugin(root: string) {
    if (!this.pluginDir) return false;
    const target = path.join(root, ".obsidian", "plugins", "scholay-workbench");
    await fs.mkdir(target, { recursive: true });
    for (const f of bundle.pluginFiles)
      await fs.copyFile(path.join(this.pluginDir, f), path.join(target, f)).catch(() => undefined); // fs-direct: files shipped with the plugin
    for (const d of bundle.engineFolders) await fs.cp(path.join(this.pluginDir, d), path.join(target, d), { recursive: true, force: true }).catch(() => undefined); // fs-direct: folders shipped with the plugin
    await atomicJson(path.join(target, "data.json"), { dataDir: this.dataDir });
    await atomicJson(path.join(root, ".obsidian", "community-plugins.json"), ["scholay-workbench"]);
    return true;
  }

  hide(id: string, hidden: boolean) {
    const p = this.get(id);
    this.store.putProject({ ...p, hidden: hidden || undefined });
    this.events.emit({ type: "projects/changed" });
  }

  /**
   * The kind of work a project is, as its card shows it. A project of format 3
   * keeps its genre in its configuration; choosing a kind writes the genre there
   * (thesis → thesis, paper and analysis → paper), as Scholay's own write. The
   * `onWrite` callback tells the project's gate, so the write is not held as an outside edit.
   */
  async setKind(id: string, kind: "thesis" | "paper" | "analysis", onWrite?: (root: string, rel: string) => Promise<void>) {
    const p = this.get(id);
    this.store.putProject({ ...p, kind });
    const raw = JSON.parse(await readReplaced(path.join(p.root, configFile), "utf8").catch(() => "null"));
    // A format 3 configuration takes the genre; a format 2 one is written as format 3 with it (writing model, 12).
    if (raw?.format === 3 || raw?.format === 2) {
      const config = normalizeConfig(raw, kind);
      const genre = genreOfKind(kind);
      if (raw.format === 2 || config.genre !== genre) {
        await atomicJson(path.join(p.root, configFile), storedConfig({ ...config, genre }));
        await onWrite?.(p.root, configFile);
      }
    }
    this.events.emit({ type: "projects/changed" });
  }

  async relocate(id: string, root: string) {
    const p = this.get(id);
    if (this.jobs.has(id)) throw new OperationError("refused", tr("A job is running in this project"));
    const config = await readConfig(root);
    if (!config || config.id !== id) throw new OperationError("refused", tr("That folder is not this project"));
    this.store.putProject({ ...p, root: path.resolve(root) });
    this.events.emit({ type: "projects/changed" });
  }

  async manuscriptFile(id: string) {
    const { project, config } = await this.open(id);
    return readManuscriptFile(project.root, config);
  }

  /** One page of one directory of the project, never a recursive scan. Hidden entries are left out. */
  async files(id: string, dir = "", page = 1, size = 200) {
    const { project } = await this.open(id);
    const rel = dir.replace(/^\/+|\/+$/g, "");
    const full = rel ? projectPath(project.root, rel) : project.root;
    const entries = await fs.readdir(full, { withFileTypes: true }).catch(() => {
      throw new OperationError("not_found", tr("There is no such folder in the project"));
    });
    const visible = entries
      .filter((e) => !e.name.startsWith("."))
      .map((e) => ({ name: e.name, path: rel ? `${rel}/${e.name}` : e.name, kind: e.isDirectory() ? ("folder" as const) : ("file" as const) }))
      .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "folder" ? -1 : 1));
    const start = (page - 1) * size;
    return { dir: rel, page, total: visible.length, entries: visible.slice(start, start + size), more: start + size < visible.length };
  }

  /** A text file of the project, by lines. */
  async readFile(id: string, rel: string, from = 1, lines = 400) {
    const { project } = await this.open(id);
    let full: string;
    try {
      full = projectPath(project.root, rel);
    } catch {
      throw new OperationError("refused", tr("The path leaves the project"));
    }
    const stat = await statReplaced(full).catch(() => null);
    if (!stat?.isFile()) throw new OperationError("not_found", tr("There is no such file in the project"));
    if (stat.size > 20_000_000) throw new OperationError("refused", tr("The file is too large to read as text"));
    const buf = await readReplaced(full);
    if (buf.subarray(0, 8000).includes(0)) throw new OperationError("refused", tr("This is not a text file"));
    const all = buf.toString("utf8").split("\n");
    const start = Math.max(1, from);
    return { path: rel, from: start, lines: all.slice(start - 1, start - 1 + lines).join("\n"), total: all.length, more: start - 1 + lines < all.length };
  }

  /**
   * The absolute path of a file inside the project, for an operation that takes
   * the file in (a library import). Links are followed and the real file must
   * still lie in the project's real folder.
   */
  async projectFile(id: string, rel: string) {
    const { project } = await this.open(id);
    let full: string;
    try {
      full = projectPath(project.root, rel);
    } catch {
      throw new OperationError("refused", tr("The path leaves the project"));
    }
    const real = await fs.realpath(full).catch(() => null);
    if (!real) throw new OperationError("not_found", tr("There is no such file in the project"));
    if (!isWithin(await fs.realpath(project.root), real)) throw new OperationError("refused", tr("The path leaves the project"));
    const stat = await statReplaced(real);
    if (!stat.isFile()) throw new OperationError("not_found", tr("There is no such file in the project"));
    return real;
  }

  // Jobs: one runs at a time per project (the assistant's; tests start their own).
  jobOf(id: string) {
    return this.jobs.get(id) ?? null;
  }
  startJob(id: string, jobId: string) {
    if (this.jobs.has(id)) throw new OperationError("refused", tr("A job is running in this project"));
    this.jobs.set(id, jobId);
  }
  endJob(id: string) {
    this.jobs.delete(id);
  }
}

/** A new request form: the name to fill in, and the fields the office asks for, empty. */
export const requestStart = (title: string) =>
  `# The request: the form filed with the application (YAML data).\ntitle: ${JSON.stringify(title)}\napplicants: []\ninventors: []\n`;
