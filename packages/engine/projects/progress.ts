/**
 * How far a project is (plan, 2.3; the writing audit's gap W5). Derived from
 * the records each time, never declared: words of the text per chapter,
 * figures and tables, citations and how many lead to a page that is ready to
 * quote, works cited against works in scope, comments still open, and the
 * last build of each format with whether the text has changed since.
 */
import fs from "node:fs/promises";
import { readJson } from "../kernel/files.ts";
import { projectPath } from "./config.ts";
import { readComments } from "../manuscript/comments.ts";
import { lastOutputs } from "./summary.ts";
import type { Engine } from "../engine.ts";
import path from "node:path";

export async function projectProgress(engine: Engine, projectId: string) {
  const { project } = await engine.projects.open(projectId);
  const chapters = await engine.manuscripts.chapters(projectId);
  let figures = 0;
  let tables = 0;
  for (const c of chapters) {
    const text = await fs.readFile(projectPath(project.root, c.path), "utf8").catch(() => "");
    const clean = text.replace(/(^|[^\\])%.*$/gm, "$1");
    figures += (clean.match(/\\includegraphics\b|\\begin\{tikzpicture\}|!\[[^\]]*\]\([^)]+\)|!\[\[[^\]]+\]\]/g) ?? []).length;
    tables += (clean.match(/\\begin\{(?:tabular|longtable|tabularx)\*?\}|^\|?\s*:?-{3,}:?\s*\|/gm) ?? []).length;
  }

  const cites = await engine.citations.list(projectId).catch(() => []);
  const count = (status: string) => cites.filter((c) => c.status === status).length;
  // A cited page is ready to quote when a person's check of its text, or of a slice on it, still holds.
  const pages = new Map<string, { assetId: string; page: number }>();
  for (const c of cites) if (c.status === "resolved" && c.assetId && c.pdfPage) pages.set(`${c.assetId}:${c.pdfPage}`, { assetId: c.assetId, page: c.pdfPage });
  const checkedPages = new Set<string>();
  for (const assetId of new Set([...pages.values()].map((p) => p.assetId))) {
    const made = new Map(engine.sources.made(assetId).map((s) => [s.id, s]));
    for (const m of engine.sources.marksOf(assetId)) {
      if (m.kind !== "checked") continue;
      const t = m.target as any;
      const span = t.kind === "pageText" ? [t.page, t.page] : made.has(t.sliceId) ? [made.get(t.sliceId)!.start.page, made.get(t.sliceId)!.end.page] : null;
      if (!span) continue;
      for (let n = span[0]; n <= span[1]; n++) if (pages.has(`${assetId}:${n}`) && (await engine.sources.holds(m).catch(() => false))) checkedPages.add(`${assetId}:${n}`);
    }
  }

  const check = await engine.citations.check(projectId).catch(() => null);
  const inScope = engine.store.linksOf(projectId).length;
  const comments = await readComments(project.root).catch(() => []);

  // The last build of each format, and whether any of its inputs is different now.
  const formats = Object.fromEntries((await lastOutputs(engine, projectId, project.root)).map(({ format, ...rest }) => [format, rest]));

  const held = await readJson<{ held?: unknown[] }>(path.join(project.root, ".scholay", "gate.json"), {});
  return {
    projectId,
    chapters: chapters.map((c) => ({ path: c.path, title: c.title, words: c.words })),
    words: chapters.reduce((n, c) => n + c.words, 0),
    figures,
    tables,
    citations: { total: cites.length, toAPage: count("resolved"), noRecord: count("no-record"), noFile: count("no-file"), pastTheFile: count("no-page"), pagesCited: pages.size, pagesReadyToQuote: checkedPages.size },
    works: { cited: check ? new Set(check.cited.map((c) => c.itemId)).size : 0, citedWithNoRecord: check?.missing.length ?? 0, inScope, inScopeUncited: check?.uncited.length ?? 0 },
    comments: { total: comments.length, open: comments.filter((c) => !c.disposition?.status?.trim()).length },
    builds: formats,
    held: held.held?.length ?? 0,
  };
}
