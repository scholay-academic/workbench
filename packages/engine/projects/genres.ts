/**
 * Genres and purposes (writing model, sections 5 and 7). The profiles ship
 * with the engine (`profiles/`) and are read as data. A project's purposes
 * are its profile's defaults, or the list in its own `purposes.yaml`, a file
 * of the manuscript: changing it is a recorded version.
 */
import fs from "node:fs/promises";
import path from "node:path";
import yaml from "js-yaml";
import { ProfileSchema, PurposesFileSchema, purposesOfKind, type GenreId, type Profile, type Purpose } from "../../core/genres.ts";
import { tr } from "../../core/i18n.ts";
import { OperationError } from "../errors.ts";
import { resourceDir } from "../outputs/templates.ts";
import type { Projects } from "./projects.ts";
import { manuscriptEntry, type ProjectConfig } from "./config.ts";
import { readReplaced } from "../kernel/files.ts";

/** Where a project lists its own purposes, relative to the project. */
export const purposesFile = "purposes.yaml";

export class Genres {
  private cache = new Map<string, Profile>();

  constructor(private readonly projects: Projects) {}

  private dir() {
    return resourceDir("profiles", "../../../profiles");
  }

  async profile(id: GenreId): Promise<Profile> {
    const known = this.cache.get(id);
    if (known) return known;
    const text = await readReplaced(path.join(this.dir(), `${id}.yaml`), "utf8").catch(() => null);
    if (text === null) throw new OperationError("not_found", tr("There is no genre {name}"), { name: id });
    const profile = ProfileSchema.parse(yaml.load(text));
    this.cache.set(id, profile);
    return profile;
  }

  async list() {
    const out: Profile[] = [];
    for (const f of (await fs.readdir(this.dir()).catch(() => [] as string[])).sort())
      if (f.endsWith(".yaml")) out.push(await this.profile(f.replace(/\.yaml$/, "") as GenreId));
    return out;
  }

  /**
   * A project's purposes, with where they come from. A purpose that names a
   * manuscript the project does not have, or a part role its profile does not
   * know, is refused here rather than when it is built.
   */
  async purposes(projectId: string): Promise<{ genre: GenreId; source: "profile" | "project"; purposes: Purpose[] }> {
    const { project, config } = await this.projects.open(projectId);
    const profile = await this.profile(config.genre);
    const text = await readReplaced(path.join(project.root, purposesFile), "utf8").catch(() => null);
    if (text === null) return { genre: config.genre, source: "profile", purposes: purposesOfKind(profile, config.kind) };
    let parsed;
    try {
      parsed = PurposesFileSchema.parse(yaml.load(text) ?? {});
    } catch (e: any) {
      throw new OperationError("invalid_input", tr("This project's purposes.yaml cannot be read: {error}"), { error: String(e?.message ?? e).slice(0, 400) });
    }
    for (const p of parsed.purposes) this.assertPurpose(config, profile, p);
    return { genre: config.genre, source: "project", purposes: parsed.purposes };
  }

  async purpose(projectId: string, purposeId: string) {
    const { purposes } = await this.purposes(projectId);
    const p = purposes.find((x) => x.id === purposeId);
    if (!p) throw new OperationError("not_found", tr("This project has no purpose {name}"), { name: purposeId });
    return p;
  }

  private assertPurpose(config: ProjectConfig, profile: Profile, p: Purpose) {
    let m;
    try {
      m = manuscriptEntry(config, p.manuscript);
    } catch {
      throw new OperationError("invalid_input", tr("The purpose {name} names a manuscript the project does not have"), { name: p.id });
    }
    if (m.format === "file") throw new OperationError("invalid_input", tr("The purpose {name} names a file manuscript, which is not built"), { name: p.id });
    const known = new Set(profile.manuscripts.flatMap((x) => x.parts));
    const unknown = (p.parts ?? []).filter((r) => !known.has(r));
    if (unknown.length) throw new OperationError("invalid_input", tr("The purpose {name} names parts its genre does not have: {parts}"), { name: p.id, parts: unknown.join(", ") });
  }
}
