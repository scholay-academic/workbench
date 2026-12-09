/**
 * A project's configuration (design, section 4): `scholay.project.json` names
 * the project and its manuscript; `manuscript/manuscript.yaml` holds the
 * manuscript's title, authors, chapter order, citation style and template.
 */
import fs from "node:fs/promises";
import path from "node:path";
import yaml from "js-yaml";
import { z } from "zod/v4";
import { isWithin } from "../kernel/files.ts";
import { genreIds, genreOfKind } from "../../core/genres.ts";

const ManuscriptRefSchema = z.object({
  format: z.enum(["markdown", "latex"]),
  /** The manuscript file, relative to the project: `manuscript/manuscript.yaml`. */
  file: z.string(),
});

/**
 * One manuscript of a project (writing model, 4.1): the main one or a
 * companion; Markdown or LaTeX with its `manuscript.yaml`, or a single file
 * (a PPTX, a picture) versioned by its digest.
 */
export const ManuscriptEntrySchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
  role: z.enum(["main", "companion"]),
  format: z.enum(["markdown", "latex", "file"]),
  /** For Markdown and LaTeX, its manuscript.yaml; for a file manuscript, the file. Relative to the project. */
  file: z.string(),
  title: z.string().max(300).optional(),
  /** For a companion: the main manuscript's version it was written against. */
  anchor: z.object({ manuscript: z.string(), row: z.string(), at: z.number() }).optional(),
});

const shared = {
  id: z.string(),
  name: z.string(),
  createdAt: z.number(),
  /** Paths no ordinary write may change, besides those always protected. */
  protectedPaths: z.array(z.string()),
  /**
   * Named verification checks (distillation, 7.4): a Python script of the
   * project and the files it reads, run in isolation on digested copies.
   */
  checks: z
    .array(z.object({ id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/), title: z.string().default(""), script: z.string(), inputs: z.array(z.string()).max(50).default([]) }))
    .optional(),
  /** For a project imported from the earlier app: where it came from. */
  importedFrom: z.object({ root: z.string(), projectId: z.string(), at: z.number() }).optional(),
};

/** Format 2: one manuscript, no genre. Still read; written only by the migration's tests. */
export const ProjectConfigV2Schema = z.object({ format: z.literal(2), ...shared, manuscript: ManuscriptRefSchema });

/** Format 3 (writing model): a genre and one or more manuscripts, exactly one of them main. */
export const ProjectConfigV3Schema = z
  .object({
    format: z.literal(3),
    ...shared,
    genre: z.enum(genreIds),
    /** The kind within the genre, where its profile has kinds: a patent's invention, utility or design. Kept once chosen. */
    kind: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/).optional(),
    manuscripts: z.array(ManuscriptEntrySchema).min(1).max(40) })
  .superRefine((c, ctx) => {
    if (c.manuscripts.filter((m) => m.role === "main").length !== 1) ctx.addIssue({ code: "custom", message: "A project has exactly one main manuscript" });
    if (c.manuscripts[0]?.format === "file" && c.manuscripts[0].role === "main") ctx.addIssue({ code: "custom", message: "The main manuscript is Markdown or LaTeX" });
    if (new Set(c.manuscripts.map((m) => m.id)).size !== c.manuscripts.length) ctx.addIssue({ code: "custom", message: "Two manuscripts have the same id" });
  });
export type ProjectConfigV3 = z.infer<typeof ProjectConfigV3Schema>;

/**
 * A project's configuration as the engine uses it: format 3, with `manuscript`
 * naming the main manuscript as format 2 did, so that code which works on
 * the one manuscript keeps doing so. `manuscript` is never written.
 */
export type ProjectConfig = ProjectConfigV3 & { manuscript: { format: "markdown" | "latex"; file: string } };

/** A configuration of either format, as the engine uses it. A format 2 project takes its genre from `kind`, the card's choice. */
export function normalizeConfig(raw: unknown, kind?: string | null): ProjectConfig {
  const format = (raw as { format?: unknown } | null)?.format;
  if (format === 2) {
    const { manuscript, format: _f, ...rest } = ProjectConfigV2Schema.parse(raw);
    return { ...rest, format: 3, genre: genreOfKind(kind), manuscripts: [{ id: "main", role: "main", format: manuscript.format, file: manuscript.file }], manuscript };
  }
  const v3 = ProjectConfigV3Schema.parse(raw);
  const main = v3.manuscripts.find((m) => m.role === "main")!;
  return { ...v3, manuscript: { format: main.format as "markdown" | "latex", file: main.file } };
}

/** The configuration as it is written: format 3, without the derived `manuscript`. */
export function storedConfig(config: ProjectConfig | ProjectConfigV3): ProjectConfigV3 {
  const { manuscript: _m, ...rest } = config as ProjectConfig;
  return ProjectConfigV3Schema.parse({ ...rest, format: 3 });
}

/** One manuscript of the project by id; the main one when none is named. */
export function manuscriptEntry(config: ProjectConfig, id?: string) {
  const m = id ? config.manuscripts.find((x) => x.id === id) : config.manuscripts.find((x) => x.role === "main");
  if (!m) throw new Error(`This project has no manuscript ${id}`);
  return m;
}

export const ManuscriptFileSchema = z.object({
  title: z.string(),
  authors: z.array(z.string()).default([]),
  language: z.string().optional(),
  /** Markdown: chapter files in reading order, relative to the manuscript folder. */
  chapters: z.array(z.string()).default([]),
  /**
   * The parts and their roles (writing model, 4.2), for a manuscript whose parts are not all chapters, such as a
   * patent's claims and description. Without it the chapters are the parts, each a chapter.
   */
  parts: z.array(z.object({ file: z.string(), role: z.string().min(1).max(60) })).max(200).optional(),
  /** LaTeX: the entry file, relative to the project; its inputs are the chapters. */
  entry: z.string().optional(),
  citationStyle: z.string().optional(),
  template: z.string().optional(),
  bibliography: z.array(z.string()).optional(),
  /**
   * Markdown chapters typeset in the manuscript's own LaTeX sources (plan, 2.4): the entry file they are set in,
   * the file the entry inputs for each chapter, and the macros a chapter's LaTeX is written with. A build writes
   * each chapter back as that file; nothing else of the LaTeX changes.
   */
  typesetting: z
    .object({
      entry: z.string(),
      /** Chapter (as listed in `chapters`) → the LaTeX file it becomes, relative to the project. */
      inputs: z.record(z.string(), z.string()),
      headings: z.array(z.string()).optional(),
      cite: z.string().optional(),
      located: z.string().optional(),
      note: z.string().optional(),
      /** Language → the macro that sets text in it. */
      spans: z.record(z.string(), z.string()).optional(),
    })
    .optional(),
  /** How outputs are made where there is a choice: Word by the native thesis exporter or by Pandoc. */
  outputs: z
    .object({
      word: z.enum(["native-thesis", "pandoc"]).optional(),
      /** The school formatting the native exporter applies (`school-native-1`). */
      templateVersion: z.string().optional(),
    })
    .optional(),
});
export type ManuscriptFile = z.infer<typeof ManuscriptFileSchema>;

export const configFile = "scholay.project.json";
/** Always protected, whatever the configuration says. */
export const alwaysProtected = [configFile, ".scholay", ".git", ".obsidian", "releases"];

export async function readConfig(root: string, kind?: string | null): Promise<ProjectConfig | null> {
  try {
    return normalizeConfig(JSON.parse(await fs.readFile(path.join(root, configFile), "utf8")), kind);
  } catch (e: any) {
    if (e.code === "ENOENT") return null;
    throw new Error(`This project's ${configFile} cannot be read: ${e.message}`);
  }
}

export async function readManuscriptFile(root: string, config: Pick<ProjectConfig, "manuscript">): Promise<ManuscriptFile> {
  const text = await fs.readFile(path.join(root, config.manuscript.file), "utf8");
  return ManuscriptFileSchema.parse(yaml.load(text) ?? {});
}

export const dumpManuscriptFile = (m: ManuscriptFile) =>
  yaml.dump(Object.fromEntries(Object.entries(m).filter(([, v]) => v !== undefined)), { lineWidth: 100 });

/** Whether a project-relative path is protected. */
export function isProtected(config: ProjectConfig, rel: string) {
  const clean = rel.replaceAll("\\", "/").replace(/^\.\//, "");
  return [...alwaysProtected, ...config.protectedPaths].some(
    (p) => clean === p || clean.startsWith(p.replace(/\/$/, "") + "/"),
  );
}

/** A project-relative path, refused if it leaves the project. */
export function projectPath(root: string, rel: string) {
  if (!rel || rel.includes("\0") || path.isAbsolute(rel) || rel.split(/[\\/]/).includes(".."))
    throw new Error("Invalid project-relative path");
  const full = path.join(root, rel);
  if (!isWithin(root, full)) throw new Error("The path leaves the project");
  return full;
}
