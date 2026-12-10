/**
 * A publication batch: a reviewed manifest (`*.scholay-literature.json`) that
 * names PDFs beside it with their digests and their bibliographic records.
 * The whole batch is checked before any record is added or any file copied; a
 * retry keeps the records, the files and what a person changed since.
 *
 * Brought from the earlier code base (desktop/library-batch.ts at
 * pre-rewrite). Changed here: collections are tags, the entry's `tags` text is
 * the record's keywords, each field is marked as coming from the batch, and a
 * project draws the records by scope (no copy is made in its folder).
 */
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod/v4";
import { tagNameProblem } from "../../core/tag-name.ts";
import { normaliseDoi } from "../../core/records.ts";
import { tr } from "../../core/i18n.ts";
import { OperationError } from "../errors.ts";
import { digest, readReplaced, statReplaced } from "../kernel/files.ts";
import type { Library } from "./library.ts";

const entrySchema = z.object({
  key: z.string().min(1).max(160),
  file: z.string().min(1),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  title: z.string().min(1),
  authors: z.string().min(1),
  doi: z.string(),
  tags: z.string(),
  annotation: z.string(),
  metadata: z.record(z.string(), z.unknown()),
  collections: z.array(z.string().min(1)),
});
export const publicationBatchSchema = z.object({
  version: z.literal(1),
  id: z.string().min(1).max(160),
  title: z.string().min(1),
  projectId: z.string().optional(),
  entries: z.array(entrySchema).min(1).max(500),
});
export type PublicationBatch = z.infer<typeof publicationBatchSchema>;

export const isBatchManifest = (file: string) => file.endsWith(".scholay-literature.json");

const refuse = (message: string, data?: Record<string, string>) => new OperationError("refused", message, data);

/** A manifest chosen for import, by itself: it never chooses a project. */
export async function importBatchFile(library: Library, file: string) {
  if ((await statReplaced(file)).size > 2_000_000) throw refuse(tr("The publication batch is too large"));
  let raw: unknown;
  try {
    raw = JSON.parse(await readReplaced(file, "utf8"));
  } catch {
    throw new OperationError("invalid_input", tr("The publication batch is not valid JSON"));
  }
  const parsed = publicationBatchSchema.safeParse(raw);
  if (!parsed.success) throw new OperationError("invalid_input", tr("The publication batch does not have the expected fields"), { issues: parsed.error.issues.slice(0, 5) });
  const result = await importPublicationBatch(library, { ...parsed.data, projectId: undefined }, path.dirname(file));
  return {
    itemIds: result.receipts.map((r) => r.itemId),
    duplicates: result.receipts.filter((r) => r.reused).map((r) => r.itemId),
    datasets: [] as string[],
  };
}

export async function importPublicationBatch(
  library: Library,
  raw: unknown,
  directory: string,
  progress: (receipt: { key: string; itemId: string; assetId: string; reused: boolean }) => Promise<void> = async () => {},
) {
  const batch = publicationBatchSchema.parse(raw);
  const root = await fs.realpath(directory);
  const snapshot = await library.snapshot();
  const keys = new Set<string>(),
    hashes = new Set<string>(),
    dois = new Set<string>();
  const prepared = [];
  if (batch.projectId && !snapshot.projects.some((p) => p.id === batch.projectId)) throw new OperationError("not_found", tr("There is no such project"));
  // Validate the complete batch before adding any records or copying any file.
  for (const entry of batch.entries) {
    const doi = normaliseDoi(entry.doi);
    if (keys.has(entry.key) || hashes.has(entry.sha256) || (doi && dois.has(doi))) throw refuse(tr("Duplicate in batch: {key}"), { key: entry.key });
    keys.add(entry.key);
    hashes.add(entry.sha256);
    if (doi) dois.add(doi);
    if (path.isAbsolute(entry.file) || entry.file.split(/[\\/]/).includes("..")) throw refuse(tr("Batch file path escapes the batch folder: {key}"), { key: entry.key });
    const file = await fs.realpath(path.resolve(root, entry.file)).catch(() => null);
    if (!file) throw refuse(tr("File cannot be imported: {key}"), { key: entry.key });
    const relative = path.relative(root, file);
    if (relative.startsWith(".." + path.sep) || relative === ".." || path.isAbsolute(relative)) throw refuse(tr("Batch file symlink escapes the batch folder: {key}"), { key: entry.key });
    const stat = await statReplaced(file);
    if (!stat.isFile() || stat.size > 55_000_000) throw refuse(tr("File cannot be imported: {key}"), { key: entry.key });
    const bytes = await readReplaced(file);
    if (!bytes.subarray(0, 1024).includes(Buffer.from("%PDF-")) || digest(bytes) !== entry.sha256) throw refuse(tr("PDF or content digest mismatch: {key}"), { key: entry.key });
    for (const name of entry.collections) {
      const problem = tagNameProblem(name);
      if (problem) throw new OperationError("invalid_input", problem);
    }
    const own = snapshot.items.find((item) => item.metadata.importBatchId === batch.id && item.metadata.importEntryKey === entry.key);
    if (own && (own.metadata.importSha256 !== entry.sha256 || own.removed)) throw refuse(tr("Imported entry has changed and needs manual review: {key}"), { key: entry.key });
    if (own) {
      // The file the batch brought earlier must still be there with the same bytes, read now.
      const held = snapshot.assets.filter((a) => a.itemId === own.id);
      let intact = !held.length;
      for (const a of held)
        if (!a.deleted && !a.missing && a.version === entry.sha256 && (await library.read(a.id).then((r) => r.version, () => null)) === entry.sha256) intact = true;
      if (!intact) throw refuse(tr("Imported file was modified or is missing and needs manual review: {key}"), { key: entry.key });
    }
    const conflict = snapshot.items.find((item) => !item.removed && item.id !== own?.id && doi && normaliseDoi(item.doi) === doi);
    const sameFile = snapshot.assets.find((a) => !a.deleted && !a.missing && a.version === entry.sha256 && a.itemId !== own?.id);
    if (conflict || sameFile) throw refuse(tr("Publication already exists and was not overwritten: {title}"), { title: entry.title });
    prepared.push({ entry, file, own });
  }
  const tags = new Map<string, string>();
  for (const name of new Set(batch.entries.flatMap((e) => e.collections))) tags.set(name, library.saveTag({ name }, false).id);
  const receipts = [];
  for (const { entry, file, own } of prepared) {
    const item =
      own ??
      library.save(
        {
          title: entry.title,
          authors: entry.authors,
          doi: entry.doi,
          keywords: entry.tags,
          annotation: entry.annotation,
          tagIds: entry.collections.map((name) => tags.get(name)!),
          form: "publication",
          metadata: { ...entry.metadata, importBatchId: batch.id, importBatchTitle: batch.title, importEntryKey: entry.key, importSha256: entry.sha256 },
        },
        false,
        "batch",
      ).item;
    // Retrying a partial batch preserves a person's edits and reuses the same record and file.
    await library.importFiles([file], item.id);
    const asset = (await library.snapshot()).assets.find((a) => a.itemId === item.id && !a.deleted && a.version === entry.sha256);
    if (!asset || (await library.read(asset.id)).version !== entry.sha256) throw refuse(tr("PDF import verification failed: {key}"), { key: entry.key });
    if (batch.projectId) library.addToScope(batch.projectId, [item.id]);
    const receipt = { key: entry.key, itemId: item.id, assetId: asset.id, reused: !!own };
    receipts.push(receipt);
    await progress(receipt);
  }
  return { batchId: batch.id, count: receipts.length, receipts };
}
