/**
 * Guides (plan, 4.5; distillation, 8.5): what an assistant can read through
 * the `guide` tool. The format policy; Scholay's entry skills; the domain
 * guides inherited from the earlier product, served as reference; and skills
 * the person installed from a project file into Scholay's data folder and
 * enabled for a project. Nothing here is an agent's own skill, and nothing is
 * written into an agent's folders.
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { formatPolicy, inheritedNote, parseSkill, skillProblem, taskTemplate, taskTemplates } from "../../core/guides.ts";
import { tr } from "../../core/i18n.ts";
import { OperationError } from "../errors.ts";
import { digest, safePath, readReplaced, lstatReplaced, renameOver } from "../kernel/files.ts";
import type { EventBus } from "../kernel/events.ts";
import type { Store } from "../store/store.ts";
import type { Projects } from "../projects/projects.ts";
import { resourceDir } from "../outputs/templates.ts";

export type GuideKind = "policy" | "skill" | "installed" | "guide";
export type GuideEntry = {
  /** `policy:format`, `skill:<name>`, `installed:<name>`, `guide:<set>/<name>`. */
  id: string;
  kind: GuideKind;
  name: string;
  description: string;
  /** For a domain guide: the set it belongs to. */
  set?: string;
  /** Files that can be read: the main one first. */
  files: string[];
  /** For an installed skill: whether it is enabled in the project asked about. */
  enabled?: boolean;
  installedAt?: number;
};

const MAX_BYTES = 20_000_000,
  MAX_FILES = 200;

export class Guides {
  private cache: GuideEntry[] | null = null;

  constructor(
    private readonly dataDir: string,
    private readonly store: Store,
    private readonly projects: Projects,
    private readonly events: EventBus,
  ) {}

  private resources() {
    return resourceDir("resources", "../../../resources");
  }
  private home() {
    return path.join(this.dataDir, "skills");
  }

  /** Files under a folder, relative, SKILL.md first; symbolic links are not followed. */
  private async filesOf(dir: string) {
    const out: string[] = [];
    const walk = async (rel: string) => {
      for (const e of await fsp.readdir(path.join(dir, rel), { withFileTypes: true }).catch(() => [])) {
        if (e.name.startsWith(".") || e.name === "skill.json") continue;
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) await walk(r);
        else if (e.isFile()) out.push(r);
      }
    };
    await walk("");
    return out.sort((a, b) => (a === "SKILL.md" ? -1 : b === "SKILL.md" ? 1 : a.localeCompare(b)));
  }

  /** What ships with Scholay: read once. */
  private async builtIn(): Promise<GuideEntry[]> {
    if (this.cache) return this.cache;
    const out: GuideEntry[] = [
      { id: "policy:format", kind: "policy", name: "format-policy", description: "The format policy every turn carries: inspect the template first, keep citations and footnotes, review PDF and Word separately.", files: ["policy.md"] },
    ];
    const skills = path.join(this.resources(), "skills");
    for (const name of (await fsp.readdir(skills).catch(() => [])).sort()) {
      const text = await readReplaced(path.join(skills, name, "SKILL.md"), "utf8").catch(() => null);
      const s = text && parseSkill(text);
      if (s) out.push({ id: `skill:${s.name}`, kind: "skill", name: s.name, description: s.description, files: await this.filesOf(path.join(skills, name)) });
    }
    const guides = path.join(this.resources(), "guides");
    for (const set of (await fsp.readdir(guides).catch(() => [])).sort())
      for (const name of (await fsp.readdir(path.join(guides, set)).catch(() => [])).sort()) {
        const text = await readReplaced(path.join(guides, set, name, "SKILL.md"), "utf8").catch(() => null);
        const s = text && parseSkill(text);
        if (s) out.push({ id: `guide:${set}/${name}`, kind: "guide", name: s.name || name, description: s.description, set, files: await this.filesOf(path.join(guides, set, name)) });
      }
    this.cache = out;
    return out;
  }

  private enabledIn(projectId: string) {
    return new Set(this.store.setting<string[]>(`skills.enabled.${projectId}`, []));
  }

  private async installed(projectId?: string): Promise<GuideEntry[]> {
    const on = projectId ? this.enabledIn(projectId) : new Set<string>();
    const out: GuideEntry[] = [];
    for (const name of (await fsp.readdir(this.home()).catch(() => [])).sort()) {
      const record = await readReplaced(path.join(this.home(), name, "skill.json"), "utf8").then(JSON.parse, () => null);
      if (!record) continue;
      out.push({ id: `installed:${record.name}`, kind: "installed", name: record.name, description: record.description, files: record.files, installedAt: record.installedAt, ...(projectId ? { enabled: on.has(record.name) } : {}) });
    }
    return out;
  }

  /** Everything there is to read; installed skills say whether they are enabled in the project. */
  async list(projectId?: string, kind?: GuideKind, query?: string) {
    const q = query?.trim().toLocaleLowerCase();
    return [...(await this.builtIn()), ...(await this.installed(projectId))]
      .filter((g) => !kind || g.kind === kind)
      .filter((g) => !q || `${g.id} ${g.name} ${g.description}`.toLocaleLowerCase().includes(q));
  }

  private async locate(id: string, file?: string) {
    const entry = (await this.list()).find((g) => g.id === id);
    if (!entry) throw new OperationError("not_found", tr("There is no such guide"));
    const rel = file ?? entry.files[0];
    if (!entry.files.includes(rel)) throw new OperationError("not_found", tr("That guide has no such file"));
    if (entry.kind === "policy") return { entry, rel, full: null };
    const base =
      entry.kind === "skill"
        ? path.join(this.resources(), "skills", path.basename(entry.id.slice("skill:".length)))
        : entry.kind === "guide"
          ? path.join(this.resources(), "guides", ...entry.id.slice("guide:".length).split("/"))
          : path.join(this.home(), entry.name);
    // A built-in skill's folder is named as the skill; an installed one too.
    return { entry, rel, full: path.join(base, rel) };
  }

  /** One file of a guide, a page of lines at a time. An inherited guide says what it is first. */
  async read(id: string, file?: string, from = 1, lines = 400) {
    const { entry, rel, full } = await this.locate(id, file);
    const text = full === null ? formatPolicy : await readReplaced(full, "utf8");
    const all = text.split("\n");
    const start = Math.max(1, from);
    return {
      id,
      kind: entry.kind,
      name: entry.name,
      file: rel,
      files: entry.files,
      from: start,
      lines: all.length,
      ...(entry.kind === "guide" ? { note: inheritedNote } : {}),
      text: all.slice(start - 1, start - 1 + Math.min(lines, 2000)).join("\n"),
    };
  }

  /**
   * Install a skill from a project file into Scholay's data folder: the
   * SKILL.md named, with the files beside it. At most 20 MB and 200 files; a
   * skill written for the earlier agent's container is refused. Installed
   * disabled: the person enables it per project.
   */
  async install(projectId: string, rel: string) {
    const { project } = await this.projects.open(projectId);
    const file = await safePath(project.root, rel);
    if (path.basename(file) !== "SKILL.md") throw new OperationError("invalid_input", tr("Name the skill's SKILL.md file"));
    const text = await readReplaced(file, "utf8").catch(() => null);
    if (text === null) throw new OperationError("not_found", tr("There is no such file in the project"));
    const problem = skillProblem(text);
    if (problem) throw new OperationError("refused", problem);
    const skill = parseSkill(text)!;
    if ((await this.builtIn()).some((g) => g.kind === "skill" && g.name === skill.name))
      throw new OperationError("conflict", tr("Scholay already has a skill of that name"));
    const from = path.dirname(file);
    // The skill's own folder, never the project's root or a folder that holds other things by accident: bounded.
    const files = await this.filesOf(from);
    if (files.length > MAX_FILES) throw new OperationError("refused", tr("A skill holds at most 200 files"));
    let total = 0;
    const digests: Record<string, string> = {};
    const staging = path.join(this.home(), `.installing-${process.pid}-${Date.now()}`);
    await fsp.mkdir(staging, { recursive: true });
    try {
      for (const f of files) {
        const source = path.join(from, f);
        if ((await lstatReplaced(source)).isSymbolicLink()) continue;
        const bytes = await readReplaced(source);
        total += bytes.length;
        if (total > MAX_BYTES) throw new OperationError("refused", tr("A skill holds at most 20 MB"));
        digests[f] = digest(bytes);
        await fsp.mkdir(path.dirname(path.join(staging, f)), { recursive: true });
        await fsp.writeFile(path.join(staging, f), bytes);
      }
      const record = { name: skill.name, description: skill.description, files: Object.keys(digests), digests, installedAt: Date.now(), from: { projectId, path: rel } };
      await fsp.writeFile(path.join(staging, "skill.json"), JSON.stringify(record, null, 2));
      const target = path.join(this.home(), skill.name);
      // A skill installed again replaces the earlier copy; what was enabled stays enabled.
      const old = `${target}.replaced-${Date.now()}`;
      const had = fs.existsSync(target); // fs-direct: a skill's folder, put in place only by renameOver
      if (had) await renameOver(target, old);
      await renameOver(staging, target);
      if (had) await fsp.rm(old, { recursive: true, force: true });
    } catch (e) {
      await fsp.rm(staging, { recursive: true, force: true });
      throw e;
    }
    this.events.emit({ type: "project/changed", projectId, what: "guides" });
    return (await this.installed(projectId)).find((g) => g.name === skill.name)!;
  }

  /** Enable or disable an installed skill for one project. */
  async enable(projectId: string, id: string, on: boolean) {
    await this.projects.open(projectId);
    const entry = (await this.installed(projectId)).find((g) => g.id === id);
    if (!entry) throw new OperationError("not_found", tr("There is no such installed skill"));
    const set = this.enabledIn(projectId);
    if (on) set.add(entry.name);
    else set.delete(entry.name);
    this.store.setSetting(`skills.enabled.${projectId}`, [...set].sort());
    this.events.emit({ type: "project/changed", projectId, what: "guides" });
    return { ...entry, enabled: on };
  }

  /** Take an installed skill out of Scholay's data folder. The project file it came from is not touched. */
  async remove(id: string) {
    const entry = (await this.installed()).find((g) => g.id === id);
    if (!entry) throw new OperationError("not_found", tr("There is no such installed skill"));
    await fsp.rm(path.join(this.home(), entry.name), { recursive: true, force: true });
    for (const p of this.projects.list()) {
      const set = this.enabledIn(p.id);
      if (set.delete(entry.name)) this.store.setSetting(`skills.enabled.${p.id}`, [...set].sort());
    }
    return { ok: true };
  }

  /** The task templates, for the interface. */
  tasks() {
    return taskTemplates;
  }

  /**
   * What a turn is told about its task and its reading (distillation, 8.2):
   * the format policy, the task with its requirements and its entry skill's
   * text, and the skills enabled for the project by name.
   */
  async forTurn(projectId: string, taskId?: string) {
    const task = taskTemplate(taskId);
    const skill = await this.read(`skill:${task.skill}`).catch(() => null);
    const enabled = (await this.installed(projectId)).filter((g) => g.enabled);
    return {
      policy: formatPolicy,
      task: { id: task.id, name: task.name, requirements: task.requirements, general: task.id === "general" },
      entry: skill ? { id: `skill:${task.skill}`, text: parseSkill(skill.text)?.body.trim() ?? skill.text } : null,
      skills: enabled.map((g) => ({ id: g.id, description: g.description })),
    };
  }
}
