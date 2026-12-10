/**
 * Citations (plan, 2.4; design, 3a; distillation, 6.5).
 *
 * A citation names a source and a page; the engine finds the record, its file,
 * the PDF page, and the slices on that page with their checks. The text never
 * has to name a slice.
 *
 * One rule says which record a key stands for, wherever it is asked (the
 * editor's hover, the list, a build, the check): the person's own pairing,
 * then the citation check's matching (DOI, the key a record was registered
 * with, the title), then the project's own record of its keys (its earlier
 * source cards).
 *
 * The check compares what the manuscript cites with what the project draws
 * on, in three lists, and changes nothing until the person applies a choice.
 * The map says which sentence of which chapter cites which work, at any row
 * of the history.
 */
import { manuscriptParts } from "../../core/genres.ts";
import fs from "node:fs/promises";
import path from "node:path";
import { citationsIn, type Citation } from "../../core/citations.ts";
import {
  inTextCitations,
  listedReferences,
  markdownReferences,
  nociteKeys,
  matchReference,
  texCitations,
  type Candidate,
  type CitationReport,
  type CitedReference,
} from "../../core/citation-check.ts";
import { citingSentenceAt, citingSentencesIn, type CitationMap } from "../../core/citation-map.ts";
import { noteFromBib, noteFromRecord, noteText } from "../../core/notes.ts";
import type { Asset, Item } from "../../core/records.ts";
import { tr } from "../../core/i18n.ts";
import { OperationError } from "../errors.ts";
import { projectPath, readManuscriptFile } from "../projects/config.ts";
import { atomicJson, readJson, readReplaced, statReplaced } from "../kernel/files.ts";
import type { EventBus } from "../kernel/events.ts";
import type { Store } from "../store/store.ts";
import type { Sources } from "../sources/sources.ts";
import type { Library } from "../library/library.ts";
import type { Manuscripts } from "./manuscript.ts";
import type { Projects } from "../projects/projects.ts";

export type Via = "choice" | "project" | "doi" | "key" | "title" | "line";
export type ResolvedCitation = Citation & {
  path: string;
  status: "resolved" | "no-record" | "no-file" | "no-page";
  itemId?: string;
  title?: string;
  assetId?: string;
  /** The PDF's own page the locator points to, after the file's page offset. */
  pdfPage?: number;
  via?: Via;
  /** The sentence the citation sits in, as a reader sees it (in `list` only). */
  sentence?: string;
};

/** A manuscript as it stood at one row of its history: each file's text, or null where that text was not kept. */
export type ManuscriptAt = { chapters: string[]; read: (relative: string) => Promise<string | null> };

const MAX_FILE = 20_000_000;
type Found = { item: Item; confidence: "sure" | "likely" | "chosen"; via: Via };
type Matcher = (reference: CitedReference) => Found | null;

export class Citations {
  constructor(
    private readonly store: Store,
    private readonly projects: Projects,
    private readonly manuscripts: Manuscripts,
    private readonly sources: Sources,
    private readonly library: Library,
    private readonly events: EventBus,
  ) {}

  // ── What a key stands for ────────────────────────────────────────────

  /** The project's own record of its keys (from its earlier source cards). */
  private async pairings(root: string): Promise<Record<string, string>> {
    return readJson<Record<string, string>>(path.join(root, ".scholay", "citation-keys.json"), {});
  }

  /** The person's own pairings; null means "none of the library's". */
  async choices(projectId: string): Promise<Record<string, string | null>> {
    const { project } = await this.projects.open(projectId);
    return readJson<Record<string, string | null>>(path.join(project.root, ".scholay", "citation-choices.json"), {});
  }

  /** Pair a reference with a record by hand, say it is none of the library's (null), or take the choice back (undefined). */
  async choose(projectId: string, key: string, itemId: string | null | undefined) {
    const { project } = await this.projects.open(projectId);
    if (itemId && !this.store.item(itemId)) throw new OperationError("not_found", tr("There is no such record"));
    const map = { ...(await this.choices(projectId)) };
    if (itemId === undefined) delete map[key];
    else map[key] = itemId;
    await atomicJson(path.join(project.root, ".scholay", "citation-choices.json"), map);
    this.events.emit({ type: "project/changed", projectId, what: "citations" });
    return { key, itemId: itemId ?? null, chosen: itemId !== undefined };
  }

  /** Records a text can cite: not removed, and not ones that live in a project (manuscripts, datasets, outputs). */
  private citable(): Item[] {
    return this.store.items().filter((i) => !i.removed && !i.source && !i.moved);
  }

  /** The one rule: the person's pairing, the check's matching, the project's own record of its keys. */
  private async matcher(projectId: string): Promise<Matcher> {
    const { project } = await this.projects.open(projectId);
    const candidates = this.citable();
    const byId = new Map(this.store.items().filter((i) => !i.removed).map((i) => [i.id, i]));
    const light: Candidate[] = candidates.map((i) => ({ id: i.id, title: i.title, doi: i.doi, citekey: i.citekey, metadata: i.metadata }));
    const choices = await this.choices(projectId).catch(() => ({}) as Record<string, string | null>);
    const pairs = await this.pairings(project.root).catch(() => ({}) as Record<string, string>);
    const seen = new Map<string, Found | null>();
    return (r) => {
      if (seen.has(r.key)) return seen.get(r.key)!;
      const own = choices[r.key];
      let found: Found | null = null;
      if (own === null) found = null;
      else if (own && byId.has(own)) found = { item: byId.get(own)!, confidence: "chosen", via: "choice" };
      else {
        const m = matchReference(r, light);
        if (m) found = { item: byId.get(m.itemId)!, confidence: m.confidence, via: m.by };
        else if (pairs[r.key] && byId.has(pairs[r.key])) found = { item: byId.get(pairs[r.key])!, confidence: "sure", via: "project" };
      }
      seen.set(r.key, found);
      return found;
    };
  }

  // ── What the manuscript cites ────────────────────────────────────────

  private reader(root: string) {
    return async (relative: string) => {
      try {
        const file = projectPath(root, relative);
        if ((await statReplaced(file)).size > MAX_FILE) return null;
        return await readReplaced(file, "utf8");
      } catch {
        return null;
      }
    };
  }

  /** What a key stands for in the library itself: the record with that citation key. */
  private known() {
    const byKey = new Map(this.citable().filter((i) => i.citekey).map((i) => [i.citekey!, i]));
    return (key: string) => {
      const i = byKey.get(key);
      return i ? { title: i.title, doi: i.doi, text: [i.authors, i.metadata.year && `(${i.metadata.year})`, i.title].filter(Boolean).join(" ") } : null;
    };
  }

  /** The references of the manuscript on disk, or as it stood at one row of the history. */
  /** `extraKeys` names keys to describe from the bibliography even where nothing cites them yet. */
  async references(projectId: string, at?: ManuscriptAt, extraKeys: string[] = []) {
    const { project, config } = await this.projects.open(projectId);
    const m = await readManuscriptFile(project.root, config);
    const disk = this.reader(project.root);
    const out: Pick<CitationReport, "basis" | "manuscript" | "format" | "inText" | "note"> & { references: CitedReference[] } = {
      basis: "citations",
      manuscript: null,
      format: config.manuscript.format,
      references: [],
    };
    if (config.manuscript.format === "latex") {
      if (!m.entry) return { ...out, note: tr("This manuscript names no entry file.") };
      out.manuscript = m.entry;
      out.references = await texCitations(m.entry, at?.read ?? disk, at?.chapters, extraKeys);
      if (!out.references.length) out.note = tr("The manuscript has no \\cite commands yet.");
      return out;
    }
    out.manuscript = config.manuscript.file;
    const dir = path.posix.dirname(config.manuscript.file);
    const paths = at?.chapters ?? manuscriptParts(m).map((c) => path.posix.join(dir, c.file));
    const texts: string[] = [];
    for (const p of paths) {
      const text = await (at?.read ?? disk)(p);
      if (text !== null) texts.push(text);
    }
    const bibs: string[] = [];
    const named = (m.bibliography ?? []).filter((b) => /\.bib$/i.test(b)).map((b) => path.posix.join(dir, b));
    // Chapters set in the manuscript's own LaTeX cite by the bibliography its entry names, and the entry may
    // list works the text does not cite. Only the entry is read: the chapters it inputs are the Markdown ones now.
    const listedOnly: string[] = [...extraKeys];
    if (m.typesetting?.entry) {
      const entry = (await at?.read(m.typesetting.entry)) ?? (await disk(m.typesetting.entry)) ?? "";
      listedOnly.push(...nociteKeys(entry));
      for (const x of entry.replace(/(?<!\\)%.*$/gm, "").matchAll(/\\(?:addbibresource|bibliography)\s*\{([^}]*)\}/g))
        for (const name of x[1].split(",").map((n) => n.trim()).filter(Boolean)) named.push(path.posix.join(path.posix.dirname(m.typesetting.entry), /\.bib$/i.test(name) ? name : `${name}.bib`));
    }
    for (const b of new Set(named)) {
      const text = (await at?.read(b)) ?? (await disk(b));
      if (text !== null) bibs.push(text);
    }
    out.references = markdownReferences(texts, bibs, this.known(), listedOnly);
    if (out.references.length) return out;
    // No citation keys: a typed reference list says what is listed, not what is cited.
    const paragraphs = texts.flatMap((t) => t.split(/\r?\n/).map((l) => l.trim()).filter(Boolean));
    const listed = listedReferences(paragraphs);
    if (listed?.length) return { ...out, basis: "reference-list" as const, references: listed, inText: inTextCitations(paragraphs) };
    return { ...out, note: tr("The manuscript cites nothing yet: no citation such as [@key, p. 22], and no reference list under a heading such as References.") };
  }

  /**
   * Each cited work as a note of the whole text names it (design, 4): from the
   * library's record where the check finds one, else from the manuscript's
   * bibliography entry; `found` says whether the library has the work. Reads only.
   */
  async notes(projectId: string): Promise<Record<string, { text: string; found: boolean; itemId?: string }>> {
    const read = await this.references(projectId);
    const match = await this.matcher(projectId);
    const out: Record<string, { text: string; found: boolean; itemId?: string }> = {};
    for (const r of read.references) {
      const found = match(r);
      if (found && found.confidence !== "likely") out[r.key] = { text: noteText(noteFromRecord(found.item)), found: true, itemId: found.item.id };
      else out[r.key] = { text: r.entry ? noteText(noteFromBib(r.entry)) : "", found: false };
    }
    return out;
  }

  // ── The check ────────────────────────────────────────────────────────

  /** Compare what the manuscript cites with what the project draws on. Reads only. */
  async check(projectId: string, at?: ManuscriptAt): Promise<CitationReport> {
    const read = await this.references(projectId, at);
    const report: CitationReport = { basis: read.basis, manuscript: read.manuscript, format: read.format, inText: read.inText, note: read.note, cited: [], missing: [], uncited: [] };
    const byId = new Map(this.store.items().filter((i) => !i.removed).map((i) => [i.id, i]));
    const links = this.store.linksOf(projectId);
    const role = (itemId: string) => links.find((l) => l.itemId === itemId && l.role)?.role ?? null;
    const inScope = new Set(links.map((l) => l.itemId));
    const match = await this.matcher(projectId);
    const citedIds = new Set<string>();
    for (const r of read.references) {
      const found = match(r);
      if (!found) {
        report.missing.push({ key: r.key, text: r.text, uses: r.uses, hasEntry: !!r.entry || read.basis === "reference-list" });
        continue;
      }
      if (found.confidence !== "likely") citedIds.add(found.item.id);
      report.cited.push({
        key: r.key,
        text: r.text,
        uses: r.uses,
        itemId: found.item.id,
        title: found.item.title,
        role: role(found.item.id),
        inScope: inScope.has(found.item.id),
        confidence: found.confidence,
        by: found.via,
        noFile: !this.store.assetsOf(found.item.id).some((a) => !a.deleted),
      });
    }
    if (!read.references.length) return report;
    for (const itemId of inScope) {
      const item = byId.get(itemId);
      if (!item || item.source || citedIds.has(itemId)) continue;
      report.uncited.push({
        itemId,
        title: item.title,
        role: role(itemId),
        holdsFile: links.some((l) => l.itemId === itemId && (l.path || l.assetId)) || this.store.assetsOf(itemId).some((a) => a.inPlace?.projectId === projectId),
      });
    }
    report.uncited.sort((a, b) => a.title.localeCompare(b.title));
    return report;
  }

  /**
   * Apply what the person decided after a check (distillation, 6.5): the cited
   * become `cited` (drawn into the project if they are not), others become
   * `consulted` or `to-cite` (writing model, 3.1), others are released. A release never deletes a record, and a
   * record whose file sits in the project folder is kept.
   */
  async apply(projectId: string, choices: { cite: string[]; consulted: string[]; toCite?: string[]; release: string[] }) {
    await this.projects.open(projectId);
    const undo: string[] = [];
    if (choices.cite.length) {
      const before = new Set(this.store.linksOf(projectId).map((l) => l.itemId));
      this.library.addToScope(projectId, choices.cite);
      const added = choices.cite.filter((id) => !before.has(id));
      undo.push(this.library.setRoles(projectId, choices.cite, "cited").undo);
      if (added.length) undo.push(this.library.undo.offer(() => void this.library.removeFromScope(projectId, added)));
    }
    if (choices.consulted.length) undo.push(this.library.setRoles(projectId, choices.consulted, "consulted").undo);
    if (choices.toCite?.length) undo.push(this.library.setRoles(projectId, choices.toCite, "to-cite").undo);
    const held = (id: string) => this.store.assetsOf(id).some((a) => a.inPlace?.projectId === projectId && !a.deleted);
    const releasable = choices.release.filter((id) => !held(id));
    let released = 0;
    if (releasable.length) {
      const r = this.library.removeFromScope(projectId, releasable);
      released = new Set(releasable.filter((id) => !this.store.linksOf(projectId).some((l) => l.itemId === id))).size;
      undo.push(r.undo);
    }
    this.events.emit({ type: "project/changed", projectId, what: "citations" });
    return { cited: choices.cite.length, consulted: choices.consulted.length, toCite: choices.toCite?.length ?? 0, released, kept: choices.release.length - released, undo };
  }

  /**
   * A record for each cited work the library does not have (plan, 2.1): made
   * from its bibliography entry, with no file, drawn into the project as
   * cited. The record carries the key, so the check finds it from then on.
   */
  async addRecords(projectId: string, keys?: string[]) {
    // Keys named here may not be cited yet: a work is put in the library before the text cites it.
    const read = await this.references(projectId, undefined, keys ?? []);
    const match = await this.matcher(projectId);
    const wanted = keys ? new Set(keys) : null;
    const skipped: { key: string; reason: string }[] = [];
    const inputs: { key: string; input: Parameters<Library["addReferences"]>[0][number] }[] = [];
    for (const r of read.references) {
      if (wanted && !wanted.has(r.key)) continue;
      if (match(r)) {
        if (wanted) skipped.push({ key: r.key, reason: tr("The library already has a record for it") });
        continue;
      }
      if (read.basis === "reference-list") {
        inputs.push({ key: r.key, input: { title: r.text.slice(0, 400), authors: "", doi: r.doi ?? "", metadata: { reference: r.text } } });
        continue;
      }
      const e = r.entry;
      if (!e || !e.title) {
        skipped.push({ key: r.key, reason: e ? tr("Its bibliography entry has no title") : tr("It is not in the bibliography file") });
        continue;
      }
      const f = e.fields;
      const metadata: Record<string, unknown> = { citationKey: r.key, entryType: e.type };
      const take = (name: string, from: string | undefined) => {
        if (from) metadata[name] = from;
      };
      take("year", e.year);
      take("venue", f.journal ?? f.journaltitle ?? f.booktitle);
      take("publisher", f.publisher ?? f.institution ?? f.school ?? f.organization);
      take("volume", f.volume);
      take("issue", f.number ?? f.issue);
      take("pages", f.pages);
      take("address", f.address ?? f.location);
      take("editor", f.author ? f.editor : undefined);
      take("url", f.url ?? f.howpublished);
      take("language", f.language ?? f.langid);
      take("edition", f.edition);
      take("note", f.note);
      inputs.push({ key: r.key, input: { title: e.title, authors: e.author, doi: e.doi, metadata } });
    }
    const r = this.library.addReferences(inputs.map((x) => x.input));
    const ids = [...r.made, ...r.existing].map((i) => i.id);
    const undo: string[] = [r.undo];
    if (ids.length) undo.push(...(await this.apply(projectId, { cite: ids, consulted: [], release: [] })).undo);
    this.events.emit({ type: "project/changed", projectId, what: "citations" });
    return {
      made: r.made.map((i) => ({ itemId: i.id, key: String(i.metadata.citationKey ?? ""), title: i.title })),
      alreadyThere: r.existing.map((i) => ({ itemId: i.id, title: i.title })),
      skipped,
      undo,
    };
  }

  // ── The map ──────────────────────────────────────────────────────────

  /** The manuscript as it stood at one row of the history. A chapter's own text is never taken from another time. */
  private async manuscriptAt(projectId: string, rowId: string): Promise<ManuscriptAt & { entry?: string }> {
    const { project, config } = await this.projects.open(projectId);
    const m = await readManuscriptFile(project.root, config);
    const chapters = (await this.manuscripts.chapters(projectId)).map((c) => c.path);
    const disk = this.reader(project.root);
    const texts = new Map<string, Promise<string | null>>();
    const read = (relative: string) => {
      if (!texts.has(relative))
        texts.set(
          relative,
          (async () => {
            const kept = chapters.includes(relative) || relative === m.entry || /\.bib$/i.test(relative) ? (await this.manuscripts.versionText(projectId, rowId, relative).catch(() => null))?.text ?? null : null;
            // The entry file and the bibliography say how the text is put together and what a key stands for:
            // where a version did not keep them, today's serve. So does any file that is not a chapter.
            return kept ?? (chapters.includes(relative) ? null : disk(relative));
          })(),
        );
      return texts.get(relative)!;
    };
    return { chapters, read, entry: m.entry };
  }

  /**
   * Which sentence of which chapter cites which work, and whether that work is
   * in the project: of the text on disk, or of one row of the history compared
   * with the row before it.
   */
  async map(projectId: string, rowId?: string): Promise<CitationMap> {
    const { project } = await this.projects.open(projectId);
    const chapters = await this.manuscripts.chapters(projectId);
    const disk = this.reader(project.root);
    let at: ManuscriptAt | undefined;
    let before: (ManuscriptAt & { rowId: string }) | null = null;
    if (rowId) {
      const row = (await this.manuscripts.history(projectId)).find((r) => r.id === rowId);
      if (!row) throw new OperationError("not_found", tr("This version is not in the history"));
      at = await this.manuscriptAt(projectId, rowId);
      if (row.before) before = { ...(await this.manuscriptAt(projectId, row.before)), rowId: row.before };
    }
    const report = await this.check(projectId, at);
    const map: CitationMap = {
      manuscript: report.manuscript,
      basis: report.basis,
      note: report.note,
      rowId,
      chapters: [],
      sources: [],
      uncited: report.uncited.map(({ itemId, title }) => ({ itemId, title })),
    };
    if (report.basis === "reference-list") {
      map.note = tr("This manuscript lists its references without citation keys, so its sentences cannot be tied to the works they cite.");
      return map;
    }
    const known = new Map<string, CitationMap["sources"][number]>();
    for (const c of report.cited)
      known.set(c.key, { key: c.key, title: c.title, reference: c.text, itemId: c.itemId, inScope: c.inScope, confident: c.confidence !== "likely", uses: 0 });
    for (const m of report.missing)
      known.set(m.key, { key: m.key, title: m.text, reference: m.text, itemId: null, inScope: false, confident: true, uses: 0 });
    const text = at ? at.read : disk;
    // Every key a sentence was written with, to tell a new sentence from an old one.
    const worded = (s: { text: string; keys: string[] }) => s.text + "\n" + s.keys.join(",");
    const written = new Map<string, string>();
    for (const chapter of chapters) {
      const source = await text(chapter.path);
      // On disk, a chapter that cannot be read is simply not part of the text.
      if (source === null && !at) continue;
      const sentences = citingSentencesIn(source ?? "", chapter.path)
        .map((s, index) => ({ id: `${chapter.path}#${index}`, ...s }))
        .map((s) => {
          written.set(s.id, worded(s));
          // A key the check did not report is a macro or a stray brace.
          return { ...s, keys: s.keys.filter((k) => known.has(k)) };
        })
        .filter((s) => s.keys.length);
      for (const s of sentences) for (const k of s.keys) known.get(k)!.uses++;
      // A chapter with no heading is named by its file, without the extension.
      const title = chapter.title === chapter.path || chapter.title === path.posix.basename(chapter.path) ? path.posix.basename(chapter.path).replace(/\.(tex|md|markdown)$/i, "") : chapter.title;
      map.chapters.push({ path: chapter.path, title, kept: source !== null, sentences });
    }
    map.sources = [...known.values()];
    if (at && map.chapters.length && map.chapters.every((c) => !c.kept))
      map.note = tr("The text of this version cannot be read, so neither can its citations.");
    if (before && map.chapters.every((c) => c.kept)) {
      const texts = await Promise.all(before.chapters.map((p) => before!.read(p)));
      if (texts.length && texts.every((t) => t !== null)) {
        const earlier = texts.flatMap((t, i) => citingSentencesIn(t!, before!.chapters[i]));
        const was = new Set(earlier.map(worded));
        const cited = new Set(earlier.flatMap((s) => s.keys));
        for (const c of map.chapters) for (const s of c.sentences) if (!was.has(written.get(s.id)!)) s.fresh = true;
        for (const s of map.sources) if (s.uses && !cited.has(s.key)) s.fresh = true;
        const dropped = [...cited].filter((k) => !known.get(k)?.uses);
        const titles = dropped.length
          ? new Map((await this.references(projectId, before)).references.map((r) => [r.key, r.title || r.text]))
          : new Map<string, string>();
        map.since = { rowId: before.rowId, dropped: dropped.map((key) => ({ key, title: known.get(key)?.title ?? titles.get(key) ?? key })) };
      }
    }
    return map;
  }

  // ── One citation, to its page ────────────────────────────────────────

  /** The record each key stands for, by the same rule as everywhere else; null where there is none. */
  async records(projectId: string, keys: string[]) {
    const refs = new Map((await this.references(projectId).catch(() => ({ references: [] as CitedReference[] }))).references.map((r) => [r.key, r]));
    const match = await this.matcher(projectId);
    return new Map(keys.map((k) => [k, match(refs.get(k) ?? this.bare(k))?.item ?? null] as const));
  }

  /**
   * The rule a change of the manuscript meets before it is written or
   * gathered: a citation it adds stands for a record of the library, by the
   * same rule as everywhere else. A key already cited before the change is not
   * the change's to answer for; the build refuses it. A person's own writing,
   * taken in at a fixed point, does not come here.
   */
  async assertCitable(projectId: string, files: { path: string; before: string | null; after: string }[]) {
    const keysOf = (rel: string, text: string | null) =>
      new Set(
        text === null || !/\.(tex|md|markdown)$/i.test(rel)
          ? []
          : citationsIn(text, rel)
              .map((c) => c.key)
              .filter((k) => !/[#\\]/.test(k)),
      );
    // What the manuscript cites already, in any of its files: a citation moved or converted is not added.
    const cited = new Set<string>();
    for (const f of files) for (const k of keysOf(f.path, f.before)) cited.add(k);
    for (const rel of await this.manuscripts.sources(projectId).catch(() => [] as string[])) {
      const { project } = await this.projects.open(projectId);
      for (const k of keysOf(rel, await readReplaced(projectPath(project.root, rel), "utf8").catch(() => null))) cited.add(k);
    }
    const added = new Set<string>();
    for (const f of files) for (const k of keysOf(f.path, f.after)) if (!cited.has(k)) added.add(k);
    if (!added.size) return;
    const records = await this.records(projectId, [...added]);
    const missing = [...added].filter((k) => !records.get(k));
    if (missing.length)
      throw new OperationError("refused", tr("Cited works not in the library: {keys}. Add each to the library first (a record from its bibliography entry, a DOI or a file), then cite it."), {
        keys: missing.map((k) => `@${k}`).join(", "),
      });
  }

  /** A key the manuscript's bibliography does not describe: what the library itself knows by that key. */
  private bare(key: string): CitedReference {
    const own = this.known()(key);
    return { key, uses: 1, text: own?.text ?? key, title: own?.title, doi: own?.doi };
  }

  /** The first PDF of a record that is there. */
  private pdfOf(itemId: string): Asset | undefined {
    return this.store.assetsOf(itemId).find((a) => /\.pdf$/i.test(a.name) && !a.missing && !a.deleted);
  }

  /** Every citation of the manuscript, resolved as far as the records allow. */
  async list(projectId: string): Promise<ResolvedCitation[]> {
    const { project } = await this.projects.open(projectId);
    const refs = new Map((await this.references(projectId)).references.map((r) => [r.key, r]));
    const match = await this.matcher(projectId);
    const out: ResolvedCitation[] = [];
    for (const ch of await this.manuscripts.chapters(projectId)) {
      const text = await readReplaced(projectPath(project.root, ch.path), "utf8").catch(() => null);
      if (text === null) continue;
      for (const c of citationsIn(text, ch.path))
        out.push({ ...(await this.resolveOne(c, ch.path, match(refs.get(c.key) ?? this.bare(c.key)))), sentence: citingSentenceAt(text, ch.path, c.start, c.end) });
    }
    return out;
  }

  private async resolveOne(c: Citation, p: string, found: Found | null): Promise<ResolvedCitation> {
    if (!found) return { ...c, path: p, status: "no-record" };
    const base = { ...c, path: p, itemId: found.item.id, title: found.item.title, via: found.via };
    const pdf = this.pdfOf(found.item.id);
    if (!pdf) return { ...base, status: "no-file" };
    if (!c.locator || c.locator.label !== "page") return { ...base, status: "resolved", assetId: pdf.id };
    // A locator that names the PDF's own page is that page; a printed page number is moved by the file's offset.
    const pdfPage = c.locator.pdf ? c.locator.from : c.locator.from + (pdf.pageOffset ?? 0);
    const count = await this.sources.pageCount(pdf.id).catch(() => 0);
    if (pdfPage < 1 || (count && pdfPage > count)) return { ...base, status: "no-page", assetId: pdf.id, pdfPage };
    return { ...base, status: "resolved", assetId: pdf.id, pdfPage };
  }

  /**
   * One citation, for the editor's hover: the record, the page as read, and
   * the slices on it with whether a person's check on each still holds.
   */
  async at(projectId: string, key: string, locator: string) {
    const refs = new Map((await this.references(projectId).catch(() => ({ references: [] as CitedReference[] }))).references.map((r) => [r.key, r]));
    const match = await this.matcher(projectId);
    const c = citationsIn(`[@${key}${locator ? ", " + locator : ""}]`, "x.md")[0] ?? { key, locator: null, start: 0, end: 0 };
    const r = await this.resolveOne(c, "", match(refs.get(key) ?? this.bare(key)));
    if (r.status !== "resolved" || !r.assetId || !r.pdfPage) return { citation: r, page: null };
    const d = await this.sources.pageDetail(r.assetId, r.pdfPage);
    return {
      citation: r,
      page: {
        page: r.pdfPage,
        count: d.count,
        readable: d.page.readable,
        inUse: d.page.inUse,
        excerpt: d.page.text.slice(0, 600),
        paragraphs: d.found.filter((s) => s.level === "paragraph").length,
        made: d.made.map((s) => ({ id: s.id, level: s.level, text: (s.text || s.note || "").slice(0, 200), checked: s.checks.some((x) => x.holds) })),
        pageChecked: d.checks.some((x) => x.holds),
      },
    };
  }

  /** Records to offer while typing `[@`: the project's scope first, then the library. */
  async candidates(projectId: string | null, query: string, limit = 20) {
    const q = query.trim().toLocaleLowerCase();
    const inScope = new Set(projectId ? this.store.linksOf(projectId).map((l) => l.itemId) : []);
    const items = this.store.items().filter((i) => !i.removed && i.citekey);
    const score = (i: Item) => {
      const hay = [i.citekey, i.title, i.authors, String(i.metadata.year ?? ""), String(i.metadata.titleEnglish ?? "")].join(" ").toLocaleLowerCase();
      if (q && !hay.includes(q)) return -1;
      return (inScope.has(i.id) ? 10 : 0) + (i.citekey!.toLocaleLowerCase().startsWith(q) ? 5 : 0);
    };
    return items
      .map((i) => ({ i, s: score(i) }))
      .filter((x) => x.s >= 0)
      .sort((a, b) => b.s - a.s || a.i.title.localeCompare(b.i.title))
      .slice(0, limit)
      .map(({ i }) => ({
        itemId: i.id,
        citekey: i.citekey!,
        title: i.title,
        authors: i.authors,
        year: i.metadata.year ? String(i.metadata.year) : "",
        inScope: inScope.has(i.id),
        hasPdf: !!this.pdfOf(i.id),
      }));
  }

  /** The record behind a key, for "open the cited page" when no locator is given. */
  async item(key: string) {
    const item = this.store.items().find((i) => i.citekey === key);
    if (!item) throw new OperationError("not_found", tr("No record has that citation key"));
    return item;
  }
}
