/**
 * What a project's card and its page in the left sidebar show (design, 4):
 * computed once here so both say the same. Everything is read from the
 * records; nothing is written.
 */
import fs from "node:fs/promises";
import type { Project } from "../../core/records.ts";
import type { Engine } from "../engine.ts";
import { digest } from "../kernel/files.ts";
import { readComments } from "../manuscript/comments.ts";
import { projectPath, readManuscriptFile } from "./config.ts";
import { obsidianSyntax } from "../../core/obsidian-syntax.ts";
import { datasetVersions } from "./datasets.ts";
import { currentOutside } from "./outside.ts";

export type LastOutput = { format: string; buildId: string; at: number; status: string; sealed: boolean; changedSince: boolean };

/** The last build of each format that made something, and whether any of its inputs is different now. */
export async function lastOutputs(engine: Engine, projectId: string, root: string): Promise<LastOutput[]> {
  const builds = (await engine.outputs.list(projectId).catch(() => [])) as any[];
  const formats: Record<string, LastOutput> = {};
  const now = new Map<string, string>();
  const current = async (rel: string) => {
    if (!now.has(rel)) now.set(rel, await fs.readFile(projectPath(root, rel)).then(digest, () => ""));
    return now.get(rel)!;
  };
  for (const b of builds) {
    if (!["candidate", "sealed"].includes(b.status)) continue;
    for (const f of b.formats ?? []) {
      if (formats[f]) continue;
      let changed = false;
      for (const [rel, d] of Object.entries(b.inputs ?? {})) if ((await current(rel)) !== d) changed = true;
      formats[f] = { format: f, buildId: b.id, at: b.createdAt, status: b.status, sealed: b.status === "sealed", changedSince: changed };
    }
  }
  return Object.values(formats);
}

/** A project's card: its manuscript's title and four numbers, with the proposals that can still be applied. A number not read is null. */
export async function projectCard(engine: Engine, p: Project) {
  const card = {
    ...p,
    links: engine.store.linksOf(p.id).length,
    genre: null as string | null,
    title: null as string | null,
    lastChangedAt: null as number | null,
    cited: null as number | null,
    missing: null as number | null,
    datasets: null as number | null,
    versions: null as number | null,
    proposals: null as number | null,
  };
  if (p.state === "archive") return card;
  card.genre = (await engine.projects.open(p.id).catch(() => null))?.config.genre ?? null;
  const o = await engine.manuscripts.overview(p.id).catch(() => null);
  if (o) Object.assign(card, { title: o.title || null, lastChangedAt: o.lastVersionAt, versions: o.versions, proposals: o.proposals });
  const c = await engine.citations.check(p.id).catch(() => null);
  if (c && c.basis === "citations") Object.assign(card, { cited: c.cited.length + c.missing.length, missing: c.missing.length });
  const d = await datasetVersions(p.root).catch(() => null);
  if (d) card.datasets = new Set(d.map((v) => v.sourcePath)).size;
  // Data outside the vault counts as data files too: one per registration listed.
  const outside = await currentOutside(p.root).catch(() => null);
  if (outside?.length) card.datasets = (card.datasets ?? 0) + outside.length;
  return card;
}

/** A day as YYYY-MM-DD in local time. */
const day = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/**
 * The next thing on the timeline: of the occasions whose deadline or date has not passed, the one due first,
 * with the days left. An occasion's deadline is what is due; without one, its date.
 */
export function nextDue<T extends { date: string; deadline?: string }>(occasions: T[], today: string) {
  const due = (o: T) => o.deadline ?? o.date;
  const ahead = occasions.filter((o) => due(o) >= today).sort((a, b) => due(a).localeCompare(due(b)));
  if (!ahead.length) return null;
  const days = Math.round((Date.parse(`${due(ahead[0])}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
  return { ...ahead[0], due: due(ahead[0]), days };
}

/**
 * The project's main view (writing model, 8), the same for every genre:
 * - contents: each manuscript with its parts, their words, changes not yet recorded and Obsidian syntax a build
 *   would not read; whether the whole text exists (a reading order); companions out of date;
 * - works: each purpose's latest build, marked when older than the text; the deliveries;
 * - progress: the occasions in date order, what went out and what came back, the next thing due.
 * The card's numbers and what is held or running come with it. Everything is read; nothing is written.
 */
export async function projectSummary(engine: Engine, projectId: string) {
  const { project, config } = await engine.projects.open(projectId);
  const [card, o, comments, outputs, profile, listed] = await Promise.all([
    projectCard(engine, project),
    engine.manuscripts.overview(projectId),
    readComments(project.root).catch(() => []),
    lastOutputs(engine, projectId, project.root),
    engine.genres.profile(config.genre).catch(() => null),
    engine.manuscripts.manuscripts(projectId).catch(() => []),
  ]);
  const changed = new Set(o.outsidePaths);

  // Contents.
  const manuscripts = [];
  for (const m of listed as any[]) {
    const kind = profile?.manuscripts.find((x) => x.role === m.role);
    const parts = [];
    for (const c of m.format === "file" ? [] : await engine.manuscripts.chapters(projectId, m.id).catch(() => [])) {
      const text = c.missing ? null : await fs.readFile(projectPath(project.root, c.path), "utf8").catch(() => null);
      parts.push({ path: c.path, role: c.role, title: c.title, words: c.words, missing: !!c.missing, changed: changed.has(c.path), obsidian: text === null || !c.path.endsWith(".md") ? 0 : obsidianSyntax(text).length });
    }
    const file = m.format === "markdown" ? await readManuscriptFile(project.root, { manuscript: { format: "markdown", file: m.file } }).catch(() => null) : null;
    manuscripts.push({
      id: m.id,
      role: m.role,
      format: m.format,
      title: m.title,
      file: m.file,
      missing: m.missing,
      outdated: m.outdated,
      ordered: kind?.ordered ?? true,
      /** The roles a new part may take; empty where no part can be added here. */
      roles: file && !file.typesetting?.entry ? (file.parts?.length ? (kind?.parts ?? []) : (kind?.parts ?? ["chapter"]).slice(0, 1)) : [],
      words: parts.reduce((n, p) => n + p.words, 0),
      parts,
    });
  }
  const main = manuscripts.find((m) => m.role === "main");

  // Works.
  const purposes = await engine.genres
    .purposes(projectId)
    .then(async (l) => {
      const latest = await engine.outputs.latestByPurpose(projectId, l.purposes);
      return { error: null as string | null, items: l.purposes.map((p) => ({ id: p.id, name: p.name, formats: p.formats, manuscript: p.manuscript ?? null, latest: latest[p.id] ?? null })) };
    })
    .catch((e: any) => ({ error: String(e?.message ?? e).slice(0, 300), items: [] }));
  const deliveries = await engine.deliveries.list(projectId).catch(() => []);
  const pendingReleases = await engine.deliveries.pendingReleases(projectId).catch(() => [] as string[]);

  // Progress.
  const occasions = (await engine.deliveries.occasions(projectId).catch(() => []))
    .map((x) => ({
      id: x.id,
      kind: x.kind,
      title: x.title,
      date: x.date,
      ...(x.deadline ? { deadline: x.deadline } : {}),
      ...(x.counterpart ? { counterpart: x.counterpart } : {}),
      delivered: deliveries.filter((d) => d.occasion === x.id).length,
      cameBack: comments.filter((c) => c.occasion === x.id).length,
      todos: { open: x.todos.filter((t) => !t.done).length, total: x.todos.length },
    }))
    .sort((a, b) => a.date.localeCompare(b.date));

  return {
    ...card,
    genre: config.genre,
    patent: config.genre === "patent" ? await patentSummary(engine, projectId) : null,
    words: o.words,
    chapters: o.chapters.map((c) => ({ path: c.path, title: c.title, words: c.words, missing: !!c.missing, changed: changed.has(c.path) })),
    manuscripts,
    wholeText: main ? main.ordered && main.format !== "file" : false,
    obsidian: manuscripts.reduce((n, m) => n + m.parts.reduce((k, p) => k + p.obsidian, 0), 0),
    staleProposals: o.staleProposals,
    comments: { total: comments.length, open: comments.filter((c) => !c.disposition?.status?.trim()).length },
    outputs,
    purposes: purposes.items,
    purposesError: purposes.error,
    deliveries: {
      count: deliveries.length,
      last: deliveries[0] ? { id: deliveries[0].id, title: deliveries[0].title, at: deliveries[0].createdAt } : null,
      published: deliveries.filter((d) => d.published).length,
      pendingReleases: pendingReleases.length,
    },
    occasions,
    next: nextDue(occasions, day(new Date())),
    held: o.held.length,
    // What waits on the person in this project: asks and questions (assistant.waiting).
    waiting: engine.assistant.waiting(projectId).length,
    job: o.job,
  };
}

/**
 * A patent application at a glance (R13): its kind, claims, numerals or views, the problems of its form, and,
 * once it was filed, how far it has been amended since. A check that cannot run is said, not hidden.
 */
async function patentSummary(engine: Engine, projectId: string) {
  try {
    const c = await engine.patents.check(projectId);
    const filed = await engine.patents.filed(projectId);
    const a = filed ? await engine.patents.amendments(projectId, filed.id).catch(() => null) : null;
    return {
      kind: c.kind,
      claims: c.claims.length,
      independent: c.independent.length,
      numerals: c.numerals.length,
      views: c.views.length,
      problems: c.problems,
      filed: filed ? { id: filed.id, title: filed.title, at: filed.createdAt } : null,
      amendments: a
        ? {
            changed: a.parts.filter((p) => p.status !== "same").length + a.views.filter((v) => v.status !== "same").length,
            certain: a.flags.filter((f) => f.certain).length,
            judge: a.flags.filter((f) => !f.certain).length,
          }
        : null,
      error: null as string | null,
    };
  } catch (e: any) {
    return { kind: null, claims: 0, independent: 0, numerals: 0, views: 0, problems: [], filed: null, amendments: null, error: String(e?.message ?? e) };
  }
}
