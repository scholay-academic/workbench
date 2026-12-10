import fs from "node:fs/promises";
import path from "node:path";
import { atomicJson, readJson, digest, safePath, readReplaced, statReplaced } from "../kernel/files.ts";
import { chapterTitle, sourceBlocks, type ManuscriptAnchor } from "../../core/manuscript.ts";

export type ManuscriptChapter = {
  path: string;
  title: string;
  version: string;
  text: string;
  anchors: ManuscriptAnchor[];
};

/**
 * Anchors, brought from the earlier code base (desktop/workbench/anchors.ts at
 * pre-rewrite): each block of a chapter keeps a stable id while its text is
 * found once, or its neighbours tell it apart; otherwise it becomes an
 * unresolved tombstone, so a comment on it is never silently moved.
 */

export async function readChapter(
  root: string,
  relative: string,
): Promise<ManuscriptChapter> {
  const file = await safePath(root, relative);
  if (!/\.(md|markdown|tex|bib|sty|cls|css|yaml|yml|json)$/.test(file))
    throw new Error("Choose a manuscript source file");
  const stat = await statReplaced(file);
  if (stat.size > 5_000_000)
    throw new Error("The manuscript is too large; split it into chapters");
  const text = await readReplaced(file, "utf8"),
    version = digest(text);
  const registry = await safePath(
    root,
    `.scholay/anchors/${digest(relative)}.json`,
    true,
  );
  const old = await readJson<ManuscriptAnchor[]>(registry, []);
  if (old.length && old.every((a) => a.version === version))
    return {
      path: relative,
      version,
      text,
      title: chapterTitle(text, relative),
      anchors: old,
    };
  const current = sourceBlocks(text, relative),
    used = new Set<string>();
  const anchors: ManuscriptAnchor[] = current.map((part, index) => {
    const stable = digest(
      `${relative}\n${version}\n${part.start}\n${part.text}`,
    );
    const newId = `${stable.slice(0, 8)}-${stable.slice(8, 12)}-5${stable.slice(13, 16)}-8${stable.slice(17, 20)}-${stable.slice(20, 32)}`;
    const candidates = old.filter(
      (a) => a.state === "located" && a.text === part.text && !used.has(a.id),
    );
    const occurrences = current.filter((p) => p.text === part.text).length;
    let previous =
      candidates.length === 1 && occurrences === 1 ? candidates[0] : undefined;
    if (candidates.length > 1 || occurrences > 1) {
      const matches = candidates.filter((c) => {
        const i = old.findIndex((a) => a.id === c.id);
        return (
          current[index - 1]?.text === old[i - 1]?.text &&
          current[index + 1]?.text === old[i + 1]?.text
        );
      });
      const currentMatches = current.filter(
        (p, i) =>
          p.text === part.text &&
          current[i - 1]?.text === current[index - 1]?.text &&
          current[i + 1]?.text === current[index + 1]?.text,
      );
      if (matches.length === 1 && currentMatches.length === 1)
        previous = matches[0];
    }
    if (previous) used.add(previous.id);
    return {
      ...part,
      id: previous?.id ?? newId,
      path: relative,
      version,
      state: "located",
      ...(previous ? { previousVersion: previous.version } : {}),
    };
  });
  // Tombstones keep old comments visible; ambiguity is never silently retargeted.
  anchors.push(
    ...old
      .filter((a) => !used.has(a.id))
      .map((a) => ({
        ...a,
        state: "unresolved" as const,
        version,
        previousVersion: a.previousVersion ?? a.version,
      })),
  );
  await atomicJson(registry, anchors);
  return {
    path: relative,
    title: chapterTitle(text, relative),
    version,
    text,
    anchors,
  };
}
const heading = (text: string, fallback: string) => chapterTitle(text, fallback);
/**
 * The chapters a main file inputs, in order, as `read` gives the files; the
 * main file itself when it inputs none. Null when the main file cannot be read.
 */
export async function chaptersFrom(
  entry: string,
  read: (relative: string) => Promise<string | null>,
) {
  const main = await read(entry);
  if (main === null) return null;
  const base = path.dirname(entry),
    ordered: { path: string; title: string }[] = [];
  const seen = new Set<string>();
  for (const m of main.matchAll(/^[^%\n]*?\\(?:input|include)\{([^}]+)\}/gm)) {
    const rel = path.posix.join(
      base,
      m[1].endsWith(".tex") ? m[1] : m[1] + ".tex",
    );
    if (seen.has(rel) || /\/styles\//.test(rel)) continue;
    seen.add(rel);
    const text = await read(rel);
    ordered.push({
      path: rel,
      title: text === null ? path.basename(rel) : heading(text, rel),
    });
  }
  return ordered.length
    ? ordered
    : [{ path: entry, title: heading(main, entry) }];
}
export const chapterOrder = async (root: string, entry: string) =>
  (await chaptersFrom(entry, async (rel) =>
    readReplaced(await safePath(root, rel), "utf8"),
  ))!;
