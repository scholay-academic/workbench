import fs from "node:fs/promises";
import os from "node:os";
import { execFile } from "node:child_process";
import { constants } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  normaliseDoi,
  type Asset,
  type AssetView,
  type Item,
  type Link,
  type LinkView,
  type Note,
  type Project,
  type Provenance,
  type Snapshot,
  type Tag,
} from "../../core/records.ts";
import {
  isTagTone,
  tagKey,
  tagNameProblem,
  type TagTone,
} from "../../core/tag-name.ts";
import { displayResourceForm } from "../../core/resource-classify.ts";
import { patentOf } from "../../core/patents.ts";
import { bibliography } from "../../core/bibtex.ts";
import { citekeyFor } from "../../core/citations.ts";
import { fileDigest, isWithin, renameOver, readReplaced, lstatReplaced, statReplaced, withOpenReplaced, digest } from "../kernel/files.ts";
import { FileFingerprints } from "../kernel/fingerprints.ts";
import { UndoShelf } from "../kernel/undo.ts";
import type { EventBus } from "../kernel/events.ts";
import type { Store } from "../store/store.ts";
import { OperationError } from "../errors.ts";
import { tr } from "../../core/i18n.ts";
import { imageResizeArgsOf, imageResizersOf } from "../../core/platform.ts";
import { findProgram, here } from "../kernel/platform.ts";

export type ItemInput = Omit<
  Item,
  "id" | "createdAt" | "updatedAt" | "provenance" | "tagIds" | "removed"
> & { id?: string; tagIds?: string[] };

export type ImportResult = {
  itemIds: string[];
  duplicates: string[];
  datasets: string[];
};
export type TagChange = { affected: number; undo: string };

const bibliographicFields = ["title", "authors", "doi", "keywords"] as const;

/** The role a link gets when nobody has chosen one (distillation, 4.3). */
function defaultRole(item: Item): Link["role"] {
  const form = displayResourceForm(item.form);
  if (form === "publication" || item.form === "patent") return "consulted";
  if (form === "dataset") return "input";
  if (form === "output") return "output";
  if (form === "manuscript" || item.origin === "own" || item.origin === "generated")
    return "own";
  return undefined;
}

/**
 * One library for every project (P1). Files given to it are copied into the
 * library folder, never moved or changed (P2, P6); removing a record, a tag
 * or a link never deletes a file (P7).
 */
export class Library {
  private fingerprints = new FileFingerprints();
  /** Told the new files each import added, so their text can be read in the background. */
  onImported: (assetIds: string[]) => void = () => undefined;
  readonly undo = new UndoShelf(10 * 60_000);
  constructor(
    private readonly store: Store,
    readonly root: string,
    private readonly events: EventBus,
  ) {}

  private get incoming() {
    return path.join(this.root, ".incoming");
  }

  /**
   * Finish or discard copies an interrupted import left. A copy whose asset
   * was recorded is moved to its place; any other is removed (it is only ever
   * a copy; the original was not touched).
   */
  async start() {
    await fs.mkdir(this.incoming, { recursive: true });
    const report = { finished: 0, discarded: 0 };
    for (const name of await fs.readdir(this.incoming)) {
      const staged = path.join(this.incoming, name);
      const asset = this.store.asset(name);
      if (asset && asset.path) {
        const target = this.heldPath(asset);
        if (!(await exists(target))) {
          await fs.mkdir(path.dirname(target), { recursive: true });
          await renameOver(staged, target);
          report.finished++;
          continue;
        }
      }
      await fs.rm(staged, { force: true });
      report.discarded++;
    }
    return report;
  }

  // ── Reading ──────────────────────────────────────────────────────────

  private project(id: string): Project {
    const p = this.store.project(id);
    if (!p) throw new OperationError("not_found", tr("There is no such project"));
    return p;
  }

  private heldPath(asset: Asset) {
    return path.join(this.root, asset.path);
  }

  /** The absolute path of an asset's file, checked to stay inside its folder. */
  async resolve(assetId: string) {
    const asset = this.store.asset(assetId);
    if (!asset) throw new OperationError("not_found", tr("There is no such file"));
    return this.resolveAsset(asset);
  }

  private async resolveAsset(asset: Asset) {
    let base: string, rel: string, place: string;
    if (asset.inPlace) {
      base = this.project(asset.inPlace.projectId).root;
      rel = asset.inPlace.path;
      place = "the project";
    } else {
      base = this.root;
      rel = asset.path;
      place = "the library";
    }
    const full = path.resolve(base, rel);
    if (!rel || path.isAbsolute(rel) || !isWithin(path.resolve(base), full))
      throw new OperationError("refused", `The file's path escapes ${place}`);
    let real: string;
    try {
      real = await fs.realpath(full);
    } catch (e: any) {
      if (e.code === "ENOENT")
        throw new OperationError("not_found", tr("The file does not exist"));
      throw e;
    }
    const realBase = await fs.realpath(base);
    if (!isWithin(realBase, real))
      throw new OperationError("refused", `The file's path escapes ${place}`);
    return real;
  }

  async read(assetId: string) {
    const file = await this.resolve(assetId);
    const bytes = await withOpenReplaced(file, constants.O_RDONLY | constants.O_NOFOLLOW, (handle) => handle.readFile());
    const { version } = await this.fingerprints.read(file);
    if (digest(bytes) !== version) throw new OperationError("conflict", tr("The file is changing; try again shortly"));
    return { bytes, version };
  }

  /** Everything the library holds, with what is found on disk (by stat only; contents are compared by `checkFiles`). */
  async snapshot(): Promise<Snapshot> {
    const assets: AssetView[] = [];
    for (const asset of this.store.assets()) {
      let file: string | null = null;
      try {
        file = await this.resolveAsset(asset);
      } catch {
        file = null;
      }
      assets.push({ ...asset, missing: !file || undefined, file });
    }
    const byId = new Map(assets.map((a) => [a.id, a]));
    const links: LinkView[] = this.store.links().map((l) => {
      const asset = l.assetId ? byId.get(l.assetId) : undefined;
      return {
        ...l,
        sourceChanged:
          (!!asset && !!l.version && l.version !== asset.version) || undefined,
        missing: (!!l.assetId && (!asset || !!asset.missing)) || undefined,
      };
    });
    return {
      root: this.root,
      items: this.store.items(),
      assets,
      links,
      tags: this.store.tags(),
      projects: this.store.projects(),
    };
  }

  /**
   * Compare every file with what was recorded. A file whose bytes changed has
   * its new version recorded, and the old one kept, so notes and links made on
   * it say they are of the old version (G3). Nothing else is re-derived.
   */
  async checkFiles() {
    const report = { checked: 0, changed: [] as string[], missing: [] as string[] };
    for (const asset of this.store.assets()) {
      report.checked++;
      let file: string;
      try {
        file = await this.resolveAsset(asset);
      } catch {
        if (!asset.missing) this.store.putAsset({ ...asset, missing: true });
        report.missing.push(asset.id);
        continue;
      }
      const now = await this.fingerprints.read(file);
      if (now.version !== asset.version || asset.missing) {
        if (now.version !== asset.version) report.changed.push(asset.id);
        this.store.putAsset({
          ...asset,
          version: now.version,
          size: now.size,
          missing: undefined,
          earlierVersions:
            now.version !== asset.version
              ? [...(asset.earlierVersions ?? []), asset.version]
              : asset.earlierVersions,
        });
      }
    }
    if (report.changed.length || report.missing.length)
      this.events.emit({ type: "library/changed" });
    return report;
  }

  // ── Import ───────────────────────────────────────────────────────────

  /** A held or in-place asset whose current bytes are `version`, if there is one. */
  private async findByContent(version: string, size: number) {
    // The recorded versions first; then any file whose size is the same now,
    // since a file can have been changed outside Scholay since it was recorded.
    const ordered = [
      ...this.store.assetsWithVersion(version),
      ...this.store.assets().filter((a) => a.importedOriginal?.version === version),
      ...this.store.assets(),
    ];
    const seen = new Set<string>();
    for (const a of ordered) {
      if (seen.has(a.id)) continue;
      seen.add(a.id);
      if (a.importedOriginal?.version === version) return a;
      try {
        const file = await this.resolveAsset(a);
        if ((await statReplaced(file)).size !== size) continue;
        if ((await this.fingerprints.read(file)).version === version) return a;
      } catch {
        // A missing or unreadable file cannot be the same content.
      }
    }
    return null;
  }

  /**
   * Copy files into the library. The same content is the same file: it reuses
   * its record, which comes back with its notes if it had been removed. A PDF
   * becomes a publication; any other file a dataset. With `itemId` the files
   * are attached to that record and its form is kept.
   */
  async importFiles(files: string[], itemId?: string): Promise<ImportResult> {
    const result: ImportResult = { itemIds: [], duplicates: [], datasets: [] };
    const added: string[] = [];
    if (itemId && !this.store.item(itemId))
      throw new OperationError("not_found", tr("There is no such record"));
    for (const source of files) {
      const stat = await statReplaced(source).catch(() => null);
      if (!stat?.isFile())
        throw new OperationError("invalid_input", `Not a file: ${source}`);
      const version = await fileDigest(source);
      const same = await this.findByContent(version, stat.size);
      if (same && (!itemId || same.itemId === itemId)) {
        const item = this.store.item(same.itemId)!;
        if (item.removed)
          this.store.putItem({ ...item, removed: undefined, updatedAt: Date.now() });
        result.itemIds.push(item.id);
        result.duplicates.push(item.id);
        continue;
      }
      const id = itemId ?? randomUUID();
      const assetId = randomUUID();
      const name = path.basename(source);
      const staged = path.join(this.incoming, assetId);
      await fs.copyFile(source, staged, constants.COPYFILE_EXCL); // fs-direct: a file the person names from outside the library, copied once
      // A file from a FAT drive or a share often has every bit set; the library keeps documents, not programs, and
      // only the person's own account writes them.
      const mode = (await statReplaced(staged)).mode & 0o777;
      if (mode & 0o133) await fs.chmod(staged, mode & 0o644);
      if ((await fileDigest(staged)) !== version) {
        await fs.rm(staged, { force: true });
        throw new OperationError("conflict", `The file changed while it was read: ${name}`);
      }
      const now = Date.now();
      const isPdf = /\.pdf$/i.test(name);
      const asset: Asset = {
        id: assetId,
        itemId: id,
        path: path.join(id, assetId, name),
        name,
        version,
        size: stat.size,
      };
      this.store.transaction(() => {
        if (!itemId) {
          const item: Item = {
            id,
            title: name.replace(/\.[^.]+$/, ""),
            authors: "",
            doi: "",
            keywords: "",
            annotation: "",
            metadata: {},
            provenance: { title: "file" },
            tagIds: [],
            form: isPdf ? "publication" : "dataset",
            createdAt: now,
            updatedAt: now,
          };
          this.store.putItem(item);
        }
        this.store.putAsset(asset);
      });
      const target = this.heldPath(asset);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await renameOver(staged, target);
      added.push(assetId);
      result.itemIds.push(id);
      if (!itemId && !isPdf) result.datasets.push(id);
    }
    if (added.length) this.ensureCitekeys();
    if (files.length)
      this.events.emit({ type: "library/changed", ids: result.itemIds });
    if (added.length) this.onImported(added);
    return result;
  }

  // ── Records ──────────────────────────────────────────────────────────

  private duplicateOf(doi: string, except?: string) {
    if (!doi) return null;
    return (
      this.store
        .items()
        .find((i) => i.id !== except && !i.removed && normaliseDoi(i.doi) === doi) ?? null
    );
  }

  /**
   * Create or edit a record. A DOI another record already has is reported and
   * nothing is written, unless `allowDuplicate`. A field the user changes
   * records the user as its source; labels the user sets win (P9). `by` names
   * another source for what changes: a bibliography entry, a catalogue.
   */
  save(input: ItemInput, allowDuplicate = false, by: Provenance = "user") {
    const doi = normaliseDoi(input.doi ?? "");
    const existing = input.id ? this.store.item(input.id) : null;
    if (input.id && !existing)
      throw new OperationError("not_found", tr("There is no such record"));
    // Only a DOI that is new to this record can make it a duplicate.
    const other = doi !== existing?.doi ? this.duplicateOf(doi, input.id) : null;
    if (other && !allowDuplicate) return { item: other, duplicate: true };
    const now = Date.now();
    const provenance: Record<string, Provenance> = { ...(existing?.provenance ?? {}) };
    const next = { ...input, doi } as Record<string, unknown>;
    for (const field of bibliographicFields)
      if ((next[field] ?? "") !== ((existing as any)?.[field] ?? "") && next[field])
        provenance[field] = by;
    for (const [k, v] of Object.entries(input.metadata ?? {}))
      if (JSON.stringify(v) !== JSON.stringify(existing?.metadata?.[k]))
        provenance[`metadata.${k}`] = by;
    const labelsChanged =
      !!existing &&
      ((input.form !== undefined && input.form !== existing.form) ||
        (input.origin !== undefined && input.origin !== existing.origin) ||
        (input.visibility !== undefined && input.visibility !== existing.visibility));
    // A citation key, once given, stays unless the person changes it; it must stay unique.
    const citekey = input.citekey?.trim() || existing?.citekey;
    if (citekey && citekey !== existing?.citekey) {
      if (this.store.items().some((i) => i.citekey === citekey && i.id !== existing?.id))
        throw new OperationError("conflict", tr("Another record already has that citation key"));
      provenance.citekey = "user";
    }
    // A patent document names its application or publication; its fields are checked (R11).
    if ((input.form ?? existing?.form) === "patent") {
      const { problems } = patentOf(input.metadata ?? {});
      if (problems.length) throw new OperationError("invalid_input", tr("The patent document's fields are not valid: {problems}"), { problems: problems.join("; ") });
    }
    const item: Item = {
      id: existing?.id ?? randomUUID(),
      citekey,
      title: input.title,
      authors: input.authors,
      doi,
      keywords: input.keywords,
      annotation: input.annotation,
      metadata: input.metadata ?? {},
      provenance,
      tagIds: input.tagIds ?? existing?.tagIds ?? [],
      form: input.form ?? existing?.form,
      origin: input.origin ?? existing?.origin,
      visibility: input.visibility ?? existing?.visibility,
      labelBy: labelsChanged ? "you" : (input.labelBy ?? existing?.labelBy),
      source: input.source ?? existing?.source,
      removed: existing?.removed,
      moved: existing?.moved,
      published: input.published ?? existing?.published,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.store.putItem(item);
    if (!item.citekey) this.ensureCitekeys();
    this.events.emit({ type: "library/changed", ids: [item.id] });
    return { item: this.store.item(item.id)!, duplicate: false };
  }

  /** Which projects draw on these records: what the user is told before removing them. */
  usage(ids: string[]) {
    const projects = new Set<string>();
    for (const id of ids) for (const l of this.store.linksTo(id)) projects.add(l.projectId);
    return [...projects].map((id) => this.store.project(id)?.name ?? id);
  }

  /** Mark records removed for every project. Files, notes and links stay; undo puts them back. */
  removeItems(ids: string[]) {
    const before = ids
      .map((id) => this.store.item(id))
      .filter((i): i is Item => !!i && !i.removed);
    this.store.transaction(() => {
      for (const item of before)
        this.store.putItem({ ...item, removed: true, updatedAt: Date.now() });
    });
    this.events.emit({ type: "library/changed", ids });
    const undo = this.undo.offer(() => {
      this.store.transaction(() => {
        for (const item of before) {
          const now = this.store.item(item.id);
          if (now) this.store.putItem({ ...now, removed: undefined });
        }
      });
      this.events.emit({ type: "library/changed", ids });
    });
    return { removed: before.length, undo };
  }

  undoChange(token: string) {
    try {
      this.undo.take(token);
    } catch (e: any) {
      throw new OperationError("unavailable", e.message);
    }
  }

  private previews = new Map<string, { bytes: Buffer; type: string }>();

  /**
   * A preview of an image file, at most `size` pixels on its long edge, made
   * on request from the original and kept only in memory. The original is the
   * only copy stored (design, storage rule).
   */
  async preview(assetId: string, size = 1600) {
    const asset = this.store.asset(assetId);
    if (!asset) throw new OperationError("not_found", tr("There is no such file"));
    if (!/\.(jpe?g|png|gif|webp|tiff?|heic|bmp)$/i.test(asset.name))
      throw new OperationError("refused", tr("Only an image file has a preview"));
    const key = `${asset.version}|${size}`;
    let hit = this.previews.get(key);
    if (!hit) {
      const file = await this.resolve(assetId);
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-preview-"));
      try {
        const out = path.join(dir, "preview.jpg");
        // sips on macOS, else ImageMagick; the first that makes the copy is used.
        for (const name of imageResizersOf(here().system)) {
          const program = findProgram(name);
          const args = program && imageResizeArgsOf(name, file, out, size);
          if (!program || !args) continue;
          const made = await new Promise<boolean>((resolve) => execFile(program, args, { timeout: 60_000 }, (e) => resolve(!e)));
          if (made && (await statReplaced(out).catch(() => null))?.size) {
            hit = { bytes: await readReplaced(out), type: "image/jpeg" };
            break;
          }
        }
        // Without any of them the original is shown as it is.
        hit ??= { bytes: await readReplaced(file), type: `image/${/\.png$/i.test(asset.name) ? "png" : "jpeg"}` };
      } finally {
        await fs.rm(dir, { recursive: true, force: true });
      }
      this.previews.set(key, hit);
      while (this.previews.size > 32) this.previews.delete(this.previews.keys().next().value!);
    }
    return { dataUrl: `data:${hit.type};base64,${hit.bytes.toString("base64")}`, bytes: hit.bytes.length };
  }

  /**
   * Give every record a citation key: the one it came with (metadata
   * citekey or citationKey), else one made from author, year and title,
   * made unique with a letter. A key once given is never changed here.
   */
  ensureCitekeys() {
    const items = this.store.items();
    const used = new Set(items.map((i) => i.citekey).filter((k): k is string => !!k));
    const changed: Item[] = [];
    for (const item of items) {
      if (item.citekey) continue;
      const given = String(item.metadata.citekey ?? item.metadata.citationKey ?? "").trim();
      let key = given && !used.has(given) ? given : citekeyFor(item);
      if (used.has(key)) {
        let n = 0;
        while (used.has(`${key}${String.fromCharCode(97 + (n % 26))}${n >= 26 ? Math.floor(n / 26) : ""}`)) n++;
        key = `${key}${String.fromCharCode(97 + (n % 26))}${n >= 26 ? Math.floor(n / 26) : ""}`;
      }
      used.add(key);
      changed.push({ ...item, citekey: key, provenance: { ...item.provenance, citekey: given === key ? "import" : "generated" } });
    }
    if (changed.length) this.store.transaction(() => changed.forEach((i) => this.store.putItem(i)));
    return changed.length;
  }

  /** Set how a file's printed page numbers map to its PDF pages. */
  setPageOffset(assetId: string, offset: number) {
    const asset = this.store.asset(assetId);
    if (!asset) throw new OperationError("not_found", tr("There is no such file"));
    const next = { ...asset, pageOffset: offset || undefined };
    this.store.putAsset(next);
    this.events.emit({ type: "library/changed", ids: [asset.itemId] });
    return next;
  }

  bibliography(ids: string[]) {
    const items = ids.map((id) => {
      const item = this.store.item(id);
      if (!item) throw new OperationError("not_found", tr("There is no such record"));
      return item;
    });
    return bibliography(items);
  }

  // ── Tags ─────────────────────────────────────────────────────────────

  private tagByName(name: string, except?: string) {
    const key = tagKey(name);
    return this.store.tags().find((t) => t.id !== except && tagKey(t.name) === key) ?? null;
  }

  /**
   * Create a tag, or rename or recolour one. A name already in use returns
   * that tag when creating, and is refused when renaming. `color` "" clears.
   * `strict` applies the width rule a person typing a name is held to;
   * imported names are kept as they are.
   */
  saveTag(input: { name: string; id?: string; color?: string }, strict = true): Tag {
    const name = input.name.trim();
    const problem = tagNameProblem(name);
    if (problem && (strict || !name)) throw new OperationError("invalid_input", problem);
    if (input.color !== undefined && input.color !== "" && !isTagTone(input.color))
      throw new OperationError("invalid_input", tr("That is not a tag colour"));
    const color =
      input.color === undefined ? undefined : input.color === "" ? null : (input.color as TagTone);
    if (!input.id) {
      const same = this.tagByName(name);
      if (same) return same;
      const tag: Tag = { id: randomUUID(), name, ...(color ? { color } : {}) };
      this.store.putTag(tag);
      this.events.emit({ type: "library/changed" });
      return tag;
    }
    const existing = this.store.tag(input.id);
    if (!existing) throw new OperationError("not_found", tr("There is no such tag"));
    if (this.tagByName(name, input.id))
      throw new OperationError("conflict", tr("There is already a tag with that name"));
    const tag: Tag = { id: existing.id, name };
    const keep = color === undefined ? existing.color : color;
    if (keep) tag.color = keep;
    this.store.putTag(tag);
    this.events.emit({ type: "library/changed" });
    return tag;
  }

  /** Everything needed to put tags and the items' tag lists back exactly. */
  private tagUndo(tags: Tag[], itemIds: string[]) {
    const items = itemIds
      .map((id) => this.store.item(id))
      .filter((i): i is Item => !!i)
      .map((i) => ({ id: i.id, tagIds: [...i.tagIds] }));
    return this.undo.offer(() => {
      this.store.transaction(() => {
        for (const t of tags) this.store.putTag(t);
        for (const { id, tagIds } of items) {
          const now = this.store.item(id);
          if (now) this.store.putItem({ ...now, tagIds });
        }
      });
      this.events.emit({ type: "library/changed" });
    });
  }

  private requireTag(id: string) {
    const tag = this.store.tag(id);
    if (!tag) throw new OperationError("not_found", tr("There is no such tag"));
    return tag;
  }

  assignTag(ids: string[], tagId: string, add: boolean): TagChange {
    this.requireTag(tagId);
    const affected = ids
      .map((id) => this.store.item(id))
      .filter((i): i is Item => !!i && i.tagIds.includes(tagId) !== add);
    const undo = this.tagUndo([], affected.map((i) => i.id));
    this.store.transaction(() => {
      for (const item of affected)
        this.store.putItem({
          ...item,
          tagIds: add ? [...item.tagIds, tagId] : item.tagIds.filter((t) => t !== tagId),
        });
    });
    this.events.emit({ type: "library/changed", ids: affected.map((i) => i.id) });
    return { affected: affected.length, undo };
  }

  /** How many records carry a tag, and in how many projects they are used. */
  tagUsage(id: string) {
    this.requireTag(id);
    const items = this.store.items().filter((i) => !i.removed && i.tagIds.includes(id));
    const projects = new Set<string>();
    for (const i of items) for (const l of this.store.linksTo(i.id)) projects.add(l.projectId);
    return { items: items.length, projects: projects.size };
  }

  // ── Notes ────────────────────────────────────────────────────────────

  notes(assetId: string) {
    return this.store.notesOf(assetId).sort((a, b) => a.page - b.page || a.createdAt - b.createdAt);
  }

  /** A note belongs to a page of one file version; refused when the file has changed since it was opened. */
  async saveNote(input: Omit<Note, "id" | "createdAt"> & { id?: string }) {
    const asset = this.store.asset(input.assetId);
    if (!asset) throw new OperationError("not_found", tr("There is no such file"));
    const file = await this.resolveAsset(asset);
    if ((await this.fingerprints.read(file)).version !== input.version)
      throw new OperationError("conflict", tr("The file has changed since it was opened"));
    const existing = input.id ? this.store.notesOf(asset.id).find((n) => n.id === input.id) : undefined;
    const note: Note = {
      id: existing?.id ?? randomUUID(),
      assetId: asset.id,
      page: input.page,
      quote: input.quote,
      note: input.note,
      version: input.version,
      createdAt: existing?.createdAt ?? Date.now(),
    };
    this.store.putNote(note);
    this.events.emit({ type: "library/changed", ids: [asset.itemId] });
    return note;
  }

  // ── Scope ────────────────────────────────────────────────────────────

  /** Draw records into a project. Copies nothing, never duplicates, never overwrites a role already set. */
  addToScope(projectId: string, itemIds: string[]) {
    this.project(projectId);
    const existing = new Set(this.store.linksOf(projectId).map((l) => l.itemId));
    const added: Link[] = [];
    this.store.transaction(() => {
      for (const id of itemIds) {
        const item = this.store.item(id);
        if (!item) throw new OperationError("not_found", tr("There is no such record"));
        // Literature only: a record moved to another collection is not drawn into a project's literature (R11).
        if (item.moved) throw new OperationError("invalid_input", tr("This record is not literature: it was moved to the project's {collection}"), { collection: item.moved.collection });
        if (existing.has(id)) continue;
        existing.add(id);
        const link: Link = {
          id: randomUUID(),
          projectId,
          itemId: id,
          assetId: null,
          path: null,
          version: null,
          role: defaultRole(item),
        };
        this.store.putLink(link);
        added.push(link);
      }
    });
    this.events.emit({ type: "library/changed", ids: itemIds });
    return { added: added.length };
  }

  /**
   * Set the role records play in a project (distillation, 4.3 and 6.5). Only
   * records already in its scope; undo puts the earlier roles back.
   */
  setRoles(projectId: string, itemIds: string[], role: NonNullable<Link["role"]>) {
    this.project(projectId);
    const ids = new Set(itemIds);
    const before = this.store.linksOf(projectId).filter((l) => ids.has(l.itemId) && l.role !== role);
    this.store.transaction(() => {
      for (const l of before) this.store.putLink({ ...l, role });
    });
    this.events.emit({ type: "library/changed", ids: itemIds });
    return {
      changed: new Set(before.map((l) => l.itemId)).size,
      undo: this.undo.offer(() => {
        this.store.transaction(() => {
          for (const l of before) if (this.store.linksOf(projectId).some((x) => x.id === l.id)) this.store.putLink(l);
        });
        this.events.emit({ type: "library/changed", ids: itemIds });
      }),
    };
  }

  /**
   * Records for works known only by their reference (plan, 2.1): no file, the
   * fields as the bibliography or a catalogue gave them, each marked as
   * coming from it. A work whose DOI the library already has is not added
   * again. Undo removes the records it made.
   */
  addReferences(inputs: { title: string; authors: string; doi: string; metadata: Record<string, unknown> }[], by: Provenance = "bib") {
    const made: Item[] = [];
    const existing: Item[] = [];
    for (const input of inputs) {
      const r = this.save({ ...input, keywords: "", annotation: "", form: "publication", origin: "external", labelBy: "rule" }, false, by);
      (r.duplicate ? existing : made).push(r.item);
    }
    const ids = made.map((i) => i.id);
    return {
      made,
      existing,
      undo: this.undo.offer(() => {
        this.store.transaction(() => {
          for (const id of ids) {
            for (const l of this.store.linksTo(id)) this.store.deleteLink(l.id);
            const now = this.store.item(id);
            // Only a record that still has no file is taken back.
            if (now && !this.store.assetsOf(id).length) this.store.putItem({ ...now, removed: true, updatedAt: Date.now() });
          }
        });
        this.events.emit({ type: "library/changed", ids });
      }),
    };
  }

  /** Let a project go of records. The links go; files stay. Undo puts the links back. */
  removeFromScope(projectId: string, itemIds: string[]) {
    this.project(projectId);
    const ids = new Set(itemIds);
    const gone = this.store.linksOf(projectId).filter((l) => ids.has(l.itemId));
    this.store.transaction(() => {
      for (const l of gone) this.store.deleteLink(l.id);
    });
    this.events.emit({ type: "library/changed", ids: itemIds });
    return {
      removed: gone.length,
      undo: this.undo.offer(() => {
        this.store.transaction(() => {
          for (const l of gone) this.store.putLink(l);
        });
        this.events.emit({ type: "library/changed", ids: itemIds });
      }),
    };
  }
}

async function exists(file: string) {
  try {
    await lstatReplaced(file);
    return true;
  } catch (e: any) {
    if (e.code === "ENOENT") return false;
    throw e;
  }
}
