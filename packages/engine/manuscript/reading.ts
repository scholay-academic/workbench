/**
 * The whole text for reading (design, 4): every chapter of a Markdown
 * manuscript as a reader sees it, its citations numbered by work, and the
 * works cited once each, in the order first cited, with their words. The rules
 * are core/reading.ts and core/notes.ts; this reads the files and the records.
 * Nothing is written.
 */
import path from "node:path";
import { readingChapter, type ReadingNote } from "../../core/reading.ts";
import type { Engine } from "../engine.ts";
import { projectPath, readManuscriptFile } from "../projects/config.ts";
import { OperationError } from "../errors.ts";
import { tr } from "../../core/i18n.ts";
import type { GenreId } from "../../core/genres.ts";
import { readReplaced } from "../kernel/files.ts";

export type ReadingView = {
  title: string;
  format: "markdown" | "latex";
  chapters: { path: string; title: string; missing: boolean; markdown: string; figures: number; notes: ReadingNote[] }[];
  /** Each work cited, once, by its number: the note's words, and whether a record of the library is matched to it. */
  works: { n: number; key: string; text: string; found: boolean }[];
};

/** Whether the main manuscript of a project of this genre is read in order, so that "the whole text" exists. */
export async function wholeText(engine: Engine, genre: GenreId) {
  const profile = await engine.genres.profile(genre).catch(() => null);
  return profile?.manuscripts.find((m) => m.role === "main")?.ordered ?? true;
}

export async function manuscriptReading(engine: Engine, projectId: string): Promise<ReadingView> {
  const { project, config } = await engine.projects.open(projectId);
  // The whole text exists only where the genre gives the parts a reading order (writing model, 4.2).
  if (!(await wholeText(engine, config.genre))) throw new OperationError("refused", tr("This manuscript's parts have no reading order, so there is no whole text: open each part"));
  const m = await readManuscriptFile(project.root, config);
  if (config.manuscript.format !== "markdown") return { title: m.title, format: config.manuscript.format, chapters: [], works: [] };
  // A figure's path in raw LaTeX is read from where its typesetting entry sits, as TeX reads it.
  const base = path.posix.dirname(m.typesetting?.entry ?? config.manuscript.file);
  const notes = await engine.citations.notes(projectId).catch(() => ({}) as Awaited<ReturnType<typeof engine.citations.notes>>);
  const chapters: ReadingView["chapters"] = [];
  const numbers = new Map<string, number>();
  for (const c of await engine.manuscripts.chapters(projectId)) {
    const text = await readReplaced(projectPath(project.root, c.path), "utf8").catch(() => null);
    if (text === null) {
      chapters.push({ path: c.path, title: c.title, missing: true, markdown: "", figures: 0, notes: [] });
      continue;
    }
    const r = readingChapter(text, base === "." ? "" : base, numbers);
    chapters.push({ path: c.path, title: c.title, missing: false, markdown: r.markdown, figures: r.figures, notes: r.notes });
  }
  const works = [...numbers].map(([key, n]) => ({ n, key, text: notes[key]?.text ?? "", found: notes[key]?.found ?? false })).sort((a, b) => a.n - b.n);
  return { title: m.title, format: "markdown", chapters, works };
}
