/**
 * A build's fixed inputs (distillation, 7.1): starting from the entry, every
 * file the manuscript names is followed and digested; anything that cannot
 * be followed statically, or that reaches for the shell, fails the build.
 * The inputs are then copied to staging and each digest is checked again.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { latexCandidates, latexMacroValues, latexReferences, markdownImages, soleMacro, type LatexReference } from "../../core/outputs.ts";
import { tr } from "../../core/i18n.ts";
import { OperationError } from "../errors.ts";
import { copyReplaced, digest, readReplaced, statReplaced } from "../kernel/files.ts";
import { projectPath } from "../projects/config.ts";

const maxFiles = 2000;
const textExtensions = /\.(tex|sty|cls|ltx|def|cfg|clo)$/i;

const exists = (file: string) =>
  statReplaced(file).then(
    (s) => s.isFile(),
    () => false,
  );

const posix = (p: string) => p.split(path.sep).join("/");

/** Project-relative path of a file named from the folder TeX runs in; null when it leaves the project. */
function relFrom(root: string, base: string, target: string) {
  if (path.isAbsolute(target)) return null;
  const rel = posix(path.normalize(path.join(base, target)));
  if (rel.startsWith("..")) return null;
  return rel;
}

export type FixedInputs = { files: Map<string, string>; problems: string[] };

/**
 * The inputs of a LaTeX manuscript. TeX runs in the entry's folder, so every
 * name is resolved from there. A local package or class is followed when the
 * file is there; one that is not is TeX's own. `overlay` holds the files the
 * build writes itself, by path: they are followed as given.
 */
export async function latexInputs(root: string, entry: string, overlay: Map<string, string> = new Map()): Promise<FixedInputs> {
  const base = path.posix.dirname(entry);
  const files = new Map<string, string>();
  const problems: string[] = [];
  const graphicsPaths: string[] = [];
  const queue = [entry];
  const seen = new Set<string>();
  // A file the build writes itself (a chapter made from Markdown) is followed as it will be, and is not an input.
  const read = async (rel: string) => {
    const made = overlay.get(rel);
    if (made !== undefined) return Buffer.from(made);
    const bytes = await readReplaced(projectPath(root, rel));
    files.set(rel, digest(bytes));
    return bytes;
  };
  const texts: string[] = [];
  const pending: { rel: string; ref: LatexReference }[] = [];
  const follow = async (rel: string, ref: LatexReference) => {
    let hit: string | null = null;
    let left = false;
    for (const candidate of latexCandidates(ref, graphicsPaths)) {
      const r = relFrom(root, base, candidate);
      if (r === null) {
        left = true;
        continue;
      }
      if (overlay.has(r) || (await exists(projectPath(root, r)))) {
        hit = r;
        break;
      }
    }
    if (hit) queue.push(hit);
    else if (ref.kind !== "package") problems.push(left ? `${rel}:${ref.line} names ${ref.target}, outside the project` : `${rel}:${ref.line} names ${ref.target}, which is not there`);
  };
  for (;;) {
    while (queue.length) {
      const rel = queue.shift()!;
      if (seen.has(rel)) continue;
      seen.add(rel);
      if (files.size >= maxFiles) {
        problems.push(`More than ${maxFiles} input files`);
        break;
      }
      let bytes: Buffer;
      try {
        bytes = await read(rel);
      } catch {
        problems.push(`${rel} cannot be read`);
        continue;
      }
      if (!textExtensions.test(rel)) continue;
      const text = bytes.toString("utf8");
      texts.push(text);
      const found = latexReferences(text);
      for (const f of found.forbidden) problems.push(`${rel} uses ${f}, which a build does not run`);
      graphicsPaths.push(...found.graphicsPaths);
      for (const u of found.unresolved) pending.push({ rel, ref: u });
      for (const ref of found.references) await follow(rel, ref);
    }
    // A target that is one macro is followed when its value can be known without running TeX.
    if (!pending.length) break;
    const values = latexMacroValues(texts);
    const now = pending.splice(0);
    for (const { rel, ref } of now) {
      const name = soleMacro(ref.target);
      const value = name ? values.get(name) : undefined;
      if (value) await follow(rel, { ...ref, target: value });
      else problems.push(`${rel}:${ref.line} names ${ref.target}, which cannot be followed before compiling`);
    }
    if (!queue.length) break;
  }
  // Documented parameters and the report stylesheet travel with the build for provenance.
  for (const extra of ["config/template_parameters.yaml", "config/template_parameters.yml", "config/template_parameters.json", "config/report.css"]) {
    const rel = posix(path.join(base, extra));
    if (!files.has(rel) && (await exists(projectPath(root, rel)))) await read(rel);
  }
  return { files, problems };
}

/** The inputs of a Markdown manuscript: its file, its chapters, and the local images they show. */
export async function markdownInputs(root: string, manuscriptFile: string, chapters: string[], vaultFiles: () => Promise<string[]>): Promise<FixedInputs & { images: Map<string, Map<string, string>> }> {
  const files = new Map<string, string>();
  const problems: string[] = [];
  const images = new Map<string, Map<string, string>>();
  const add = async (rel: string) => {
    const bytes = await readReplaced(projectPath(root, rel));
    files.set(rel, digest(bytes));
    return bytes;
  };
  await add(manuscriptFile);
  let listing: string[] | null = null;
  for (const chapter of chapters) {
    let text: string;
    try {
      text = (await add(chapter)).toString("utf8");
    } catch {
      problems.push(`${chapter} cannot be read`);
      continue;
    }
    const resolved = new Map<string, string>();
    for (const name of markdownImages(text)) {
      // A path beside the chapter, a path from the project, or (Obsidian's way) a bare file name anywhere in the vault.
      const tries = [posix(path.normalize(path.join(path.posix.dirname(chapter), name))), posix(path.normalize(name))].filter((r) => !r.startsWith(".."));
      let hit: string | null = null;
      for (const r of tries)
        if (await exists(projectPath(root, r))) {
          hit = r;
          break;
        }
      if (!hit && !name.includes("/")) {
        listing ??= await vaultFiles();
        const matches = listing.filter((f) => path.posix.basename(f) === name);
        if (matches.length === 1) hit = matches[0];
        else if (matches.length > 1) problems.push(`${chapter} shows ${name}, and ${matches.length} files have that name`);
      }
      if (!hit) {
        if (!problems.some((p) => p.includes(` ${name},`))) problems.push(`${chapter} shows ${name}, which is not there`);
        continue;
      }
      resolved.set(name, hit);
      if (!files.has(hit)) await add(hit);
    }
    images.set(chapter, resolved);
  }
  return { files, problems, images };
}

/** Copy the inputs into staging at their own paths, and check each digest again there. */
export async function stageInputs(root: string, stage: string, files: Map<string, string>) {
  for (const [rel, expected] of files) {
    const target = path.join(stage, rel);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await copyReplaced(projectPath(root, rel), target);
    const staged = digest(await readReplaced(target));
    if (staged !== expected) throw new OperationError("conflict", tr("An input changed while the build was being prepared: {path}"), { path: rel });
  }
}

/** Every file under a folder, project-relative, hidden entries left out; bounded. */
export async function listFiles(root: string, limit = 20000) {
  const out: string[] = [];
  const walk = async (rel: string, depth: number) => {
    if (out.length >= limit || depth > 12) return;
    const entries = await fs.readdir(rel ? projectPath(root, rel) : root, { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      if (e.name.startsWith(".")) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(r, depth + 1);
      else if (e.isFile()) out.push(r);
    }
  };
  await walk("", 0);
  return out;
}
