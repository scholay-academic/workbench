/**
 * Templates (plan, 2.5): kept once, in Scholay's data folder, versioned. A
 * version is never changed after it is installed; a change is a new version,
 * and `manuscript.yaml` names the one a manuscript uses, so changing template
 * is a recorded change. Each build stages the template's files by digest.
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseTemplateName } from "../../core/outputs.ts";
import { tr } from "../../core/i18n.ts";
import { OperationError } from "../errors.ts";
import { digest, readReplaced, renameOver } from "../kernel/files.ts";

export const defaultTemplate = "scholay-paper@1";

export type Template = {
  id: string;
  version: number;
  name: string;
  summary: string;
  latex: string;
  defaults: string;
  csl: string;
  word: string;
  files: string[];
  dir: string;
  digests: Record<string, string>;
};

/** A folder of the engine's own resources: beside the bundled engine, or in the source tree. */
export function resourceDir(name: string, sourceRelative: string) {
  const candidates = [path.join(path.dirname(process.argv[1] ?? ""), name), fileURLToPath(new URL(sourceRelative, import.meta.url))];
  return candidates.find((p) => fs.existsSync(p)) ?? candidates[1]; // fs-direct: a folder shipped with the engine
}

export class Templates {
  constructor(private readonly dataDir: string) {}

  private builtIn() {
    return resourceDir("templates", "../../../templates");
  }
  private home(id: string, version: number) {
    return path.join(this.dataDir, "templates", id, String(version));
  }

  /** Copy a built-in template version into the data folder, once. */
  private async install(id: string, version: number) {
    const source = path.join(this.builtIn(), id, String(version));
    const target = this.home(id, version);
    const manifest = JSON.parse(await readReplaced(path.join(source, "template.json"), "utf8"));
    const staging = `${target}.installing-${process.pid}`;
    await fsp.rm(staging, { recursive: true, force: true });
    await fsp.mkdir(staging, { recursive: true });
    const digests: Record<string, string> = {};
    for (const f of manifest.files as string[]) {
      const bytes = await readReplaced(path.join(source, f));
      digests[f] = digest(bytes);
      await fsp.writeFile(path.join(staging, f), bytes);
    }
    await fsp.writeFile(path.join(staging, "template.json"), JSON.stringify({ ...manifest, digests, installedAt: Date.now() }, null, 2));
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await renameOver(staging, target).catch(async (e) => {
      // Another engine installed it first.
      await fsp.rm(staging, { recursive: true, force: true });
      if (!fs.existsSync(target)) throw e; // fs-direct: a template's folder, put in place only by renameOver
    });
  }

  /** The template a manuscript names, installed and with every file matching its recorded digest. */
  async get(name: string = defaultTemplate): Promise<Template> {
    const parsed = parseTemplateName(name);
    if (!parsed) throw new OperationError("invalid_input", tr("A template is named like scholay-paper@1"));
    const dir = this.home(parsed.id, parsed.version);
    if (!fs.existsSync(path.join(dir, "template.json"))) { // fs-direct: a file of an installed template, never replaced
      if (!fs.existsSync(path.join(this.builtIn(), parsed.id, String(parsed.version), "template.json"))) // fs-direct: a file shipped with the engine
        throw new OperationError("not_found", tr("There is no template {name}"), { name });
      await this.install(parsed.id, parsed.version);
    }
    const t = JSON.parse(await readReplaced(path.join(dir, "template.json"), "utf8"));
    for (const f of t.files as string[]) {
      const now = digest(await readReplaced(path.join(dir, f)));
      if (now !== t.digests[f]) throw new OperationError("conflict", tr("The template {name} was changed after it was installed: {path}"), { name, path: f });
    }
    return { ...t, dir };
  }

  /** Every template version there is: installed ones, and built-in ones not yet installed. */
  async list() {
    const out = new Map<string, { name: string; title: string; summary: string; installed: boolean }>();
    const scan = async (base: string, installed: boolean) => {
      for (const id of await fsp.readdir(base).catch(() => []))
        for (const v of await fsp.readdir(path.join(base, id)).catch(() => [])) {
          const t = await readReplaced(path.join(base, id, v, "template.json"), "utf8").then(JSON.parse, () => null);
          if (t) out.set(`${t.id}@${t.version}`, { name: `${t.id}@${t.version}`, title: t.name, summary: t.summary, installed: installed || (out.get(`${t.id}@${t.version}`)?.installed ?? false) });
        }
    };
    await scan(this.builtIn(), false);
    await scan(path.join(this.dataDir, "templates"), true);
    return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
  }
}
