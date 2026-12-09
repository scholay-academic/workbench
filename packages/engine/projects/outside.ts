/**
 * Data outside the vault (writing-model, 3.4): a file or folder that stays
 * where it is, such as a patent's engineering models, circuits and firmware,
 * registered by its path and the SHA-256 of every file in it. Nothing is
 * copied, and nothing is ever written to it: Scholay only reads it.
 *
 * A project keeps `.scholay/outside.json` (one record per registration) and
 * `.scholay/outside/<digest>.json` (each registration's listing, written once
 * and named by its content before the record that points to it). A check
 * reads the folder again and says whether it is the same, changed or gone; a
 * folder that moved is found again only if every file is the same; a changed
 * one is registered again as a newer version, and the earlier listing stays.
 */
import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { z } from "zod/v4";
import { tr } from "../../core/i18n.ts";
import { compareListings, isLeftOut, listingLines, needsReading, type OutsideEntry } from "../../core/outside-files.ts";
import { OperationError } from "../errors.ts";
import { atomicJson, digest, isWithin, readJson, readReplaced } from "../kernel/files.ts";

export const OutsideCheckSchema = z.object({
  at: z.number(),
  /** same: every file as registered; changed: files changed, added or removed; missing: nothing at the path; unreadable: the path cannot be read. */
  state: z.enum(["same", "changed", "missing", "unreadable"]),
  /** A full check read every file; a quick one read only files whose size or time differ. */
  full: z.boolean(),
  changed: z.number(),
  added: z.number(),
  removed: z.number(),
  /** Up to 50 paths of each, inside the registered folder. */
  examples: z.object({ changed: z.array(z.string()), added: z.array(z.string()), removed: z.array(z.string()) }),
});
export type OutsideCheck = z.infer<typeof OutsideCheckSchema>;

export const OutsideRecordSchema = z.object({
  id: z.string(),
  title: z.string(),
  /** The absolute path, as it was found when registered or found again. */
  path: z.string(),
  kind: z.enum(["file", "folder"]),
  files: z.number(),
  bytes: z.number(),
  /** SHA-256 of the listing (`core/outside-files.ts`); it names the listing's own file. */
  digest: z.string(),
  registeredAt: z.number(),
  /** The registration this one is a newer version of. */
  supersedes: z.string().optional(),
  /** Entries not followed: symbolic links and anything that is not a file or folder. */
  skipped: z.array(z.string()),
  /** Earlier paths, when the folder was found again somewhere else. */
  movedFrom: z.array(z.object({ path: z.string(), at: z.number() })).default([]),
  lastCheck: OutsideCheckSchema.optional(),
  /** Set when the person no longer wants it listed; the record and its listing stay, and it can be listed again. */
  forgottenAt: z.number().optional(),
});
export type OutsideRecord = z.infer<typeof OutsideRecordSchema>;

const records = ".scholay/outside.json";
const listings = ".scholay/outside";
const maxFiles = 200_000;
const parallel = 4;

export type OutsideGuards = {
  /** Folders a registration may neither be inside of nor contain: Scholay's data, the library, the vault's other projects. */
  protected: string[];
  /** True for the earlier app's live folders. */
  isLive: (p: string) => boolean;
};

const updates = new Map<string, Promise<unknown>>();
function exclusive<T>(root: string, operation: () => Promise<T>): Promise<T> {
  const pending = (updates.get(root) ?? Promise.resolve()).catch(() => undefined).then(operation);
  updates.set(root, pending);
  return pending.finally(() => {
    if (updates.get(root) === pending) updates.delete(root);
  });
}

export async function outsideRecords(root: string): Promise<OutsideRecord[]> {
  const raw = await readJson<unknown[]>(path.join(root, records), []);
  return raw.map((r) => OutsideRecordSchema.parse(r));
}

/** The registrations to show: not forgotten, and not followed by a newer version. */
export async function currentOutside(root: string) {
  const all = await outsideRecords(root);
  const followed = new Set(all.map((r) => r.supersedes).filter(Boolean));
  return all.filter((r) => !r.forgottenAt && !followed.has(r.id));
}

async function sha256(file: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

/** Run `work` over `items`, a few at a time. */
async function pool<T>(items: T[], work: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(parallel, items.length) }, async () => {
      while (next < items.length) await work(items[next++]);
    }),
  );
}

type Found = { rel: string; full: string; size: number; mtimeMs: number };

/** Walk a file or folder without following links. */
async function walk(target: string): Promise<{ kind: "file" | "folder"; files: Found[]; skipped: string[] }> {
  const top = await fs.lstat(target);
  if (top.isFile()) return { kind: "file", files: [{ rel: "", full: target, size: top.size, mtimeMs: top.mtimeMs }], skipped: [] };
  if (!top.isDirectory()) throw new OperationError("invalid_input", tr("Choose a file or a folder"));
  const files: Found[] = [];
  const skipped: string[] = [];
  const visit = async (dir: string, prefix: string) => {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (isLeftOut(e.name)) continue;
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) await visit(full, rel);
      else if (e.isFile()) {
        const s = await fs.lstat(full);
        files.push({ rel, full, size: s.size, mtimeMs: s.mtimeMs });
        if (files.length > maxFiles) throw new OperationError("refused", tr("The folder holds more than {count} files; register a smaller folder"), { count: String(maxFiles) });
      } else skipped.push(rel);
    }
  };
  await visit(target, "");
  return { kind: "folder", files, skipped };
}

async function readAll(found: Found[]): Promise<OutsideEntry[]> {
  const out: OutsideEntry[] = new Array(found.length);
  const indexed = found.map((f, i) => ({ f, i }));
  await pool(indexed, async ({ f, i }) => {
    out[i] = { rel: f.rel, size: f.size, mtimeMs: f.mtimeMs, sha256: await sha256(f.full) };
  });
  return out;
}

async function listing(root: string, record: OutsideRecord): Promise<OutsideEntry[]> {
  const file = path.join(root, listings, `${record.digest}.json`);
  const text = await readReplaced(file, "utf8").catch(() => null);
  if (text === null) throw new OperationError("conflict", tr("The listing of this registration is missing from the project"));
  const entries = JSON.parse(text) as OutsideEntry[];
  if (digest(listingLines(entries)) !== record.digest) throw new OperationError("conflict", tr("The listing of this registration failed its digest check"));
  return entries;
}

/** Where a registration may point: an existing file or folder outside the project, Scholay's data and the library, not containing them. */
async function checkPlace(root: string, chosen: string, guards: OutsideGuards) {
  if (!path.isAbsolute(chosen) || chosen.includes("\0")) throw new OperationError("invalid_input", tr("Give the file or folder's full path"));
  const target = await fs.realpath(chosen).catch(() => null);
  if (!target) throw new OperationError("not_found", tr("Nothing is at that path"));
  if (guards.isLive(target)) throw new OperationError("refused", tr("The earlier app's live data cannot be registered"));
  const realRoot = await fs.realpath(root).catch(() => root);
  if (isWithin(realRoot, target)) throw new OperationError("refused", tr("This is inside the project: it is one of the project's own files, not data outside it"));
  if (isWithin(target, realRoot)) throw new OperationError("refused", tr("This folder holds the project itself; choose a folder beside it"));
  for (const p of guards.protected) {
    const real = await fs.realpath(p).catch(() => path.resolve(p));
    if (isWithin(real, target) || isWithin(target, real)) throw new OperationError("refused", tr("This is Scholay's own data or the library, or holds them"));
  }
  return target;
}

async function save(root: string, all: OutsideRecord[]) {
  await atomicJson(path.join(root, records), all);
}

/**
 * Register a file or folder outside the project by reading every file in it.
 * The same path read the same again returns its registration; read changed,
 * or with `replaces`, it becomes a newer version of the one before.
 */
export function registerOutside(root: string, input: { path: string; title?: string; replaces?: string }, guards: OutsideGuards): Promise<{ record: OutsideRecord; created: boolean }> {
  return exclusive(root, async () => {
    const target = await checkPlace(root, input.path, guards);
    const all = await outsideRecords(root);
    const earlier = input.replaces ? all.find((r) => r.id === input.replaces) : undefined;
    if (input.replaces && !earlier) throw new OperationError("not_found", tr("There is no such registration"));
    const walked = await walk(target);
    const entries = await readAll(walked.files);
    const lines = listingLines(entries);
    const id = digest(lines);
    const followed = new Set(all.map((r) => r.supersedes).filter(Boolean));
    const same = all.find((r) => r.digest === id && r.path === target && !followed.has(r.id));
    if (same) {
      if (same.forgottenAt) {
        delete same.forgottenAt;
        await save(root, all);
      }
      return { record: same, created: false };
    }
    // The listing is written first, once, under its own digest; the record that points to it is the single step that registers it.
    const file = path.join(root, listings, `${id}.json`);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, JSON.stringify(entries), { flag: "wx" }).catch((e) => {
      if (e.code !== "EEXIST") throw e;
    });
    const previous = earlier ?? all.filter((r) => r.path === target && !followed.has(r.id) && !r.forgottenAt).sort((a, b) => b.registeredAt - a.registeredAt)[0];
    const record: OutsideRecord = {
      id: digest(`${id}\n${target}\n${Date.now()}`).slice(0, 16),
      title: (input.title?.trim() || previous?.title || path.basename(target)).slice(0, 300),
      path: target,
      kind: walked.kind,
      files: entries.length,
      bytes: entries.reduce((n, e) => n + e.size, 0),
      digest: id,
      registeredAt: Date.now(),
      ...(previous ? { supersedes: previous.id } : {}),
      skipped: walked.skipped.slice(0, 200),
      movedFrom: [],
      lastCheck: { at: Date.now(), state: "same", full: true, changed: 0, added: 0, removed: 0, examples: { changed: [], added: [], removed: [] } },
    };
    all.push(record);
    await save(root, all);
    return { record, created: true };
  });
}

/** Read a file or folder now and compare it with a registration's listing. */
async function compareNow(target: string, registered: OutsideEntry[], full: boolean): Promise<Omit<OutsideCheck, "at" | "full">> {
  const none = { changed: 0, added: 0, removed: 0, examples: { changed: [], added: [], removed: [] } };
  const stat = await fs.lstat(target).catch((e) => e as NodeJS.ErrnoException);
  if (stat instanceof Error) return { state: stat.code === "ENOENT" || stat.code === "ENOTDIR" ? "missing" : "unreadable", ...none };
  let walked;
  try {
    walked = await walk(target);
  } catch (e: any) {
    if (e instanceof OperationError) throw e;
    return { state: "unreadable", ...none };
  }
  const byRel = new Map(registered.map((e) => [e.rel, e]));
  const now: OutsideEntry[] = [];
  const toRead: Found[] = [];
  for (const f of walked.files) {
    const r = byRel.get(f.rel);
    const decision = full ? "read" : needsReading(r, f);
    if (decision === "same") now.push(r!);
    else if (decision === "changed") now.push({ rel: f.rel, size: f.size, mtimeMs: f.mtimeMs, sha256: "" });
    else toRead.push(f);
  }
  try {
    now.push(...(await readAll(toRead)));
  } catch {
    return { state: "unreadable", ...none };
  }
  const c = compareListings(registered, now);
  return {
    state: c.same ? "same" : "changed",
    changed: c.changed.length,
    added: c.added.length,
    removed: c.removed.length,
    examples: { changed: c.changed.slice(0, 50), added: c.added.slice(0, 50), removed: c.removed.slice(0, 50) },
  };
}

/** Check a registration against what is at its path now, and keep the result on it. */
export function checkOutside(root: string, id: string, full: boolean): Promise<OutsideRecord> {
  return exclusive(root, async () => {
    const all = await outsideRecords(root);
    const record = all.find((r) => r.id === id);
    if (!record) throw new OperationError("not_found", tr("There is no such registration"));
    const result = await compareNow(record.path, await listing(root, record), full);
    record.lastCheck = { at: Date.now(), full, ...result };
    await save(root, all);
    return record;
  });
}

/**
 * The registered folder is now somewhere else: the new place is taken only if
 * every file there is the same as registered, read whole. Otherwise it is
 * refused, and the new place can be registered as a newer version.
 */
export function relocateOutside(root: string, id: string, chosen: string, guards: OutsideGuards): Promise<OutsideRecord> {
  return exclusive(root, async () => {
    const all = await outsideRecords(root);
    const record = all.find((r) => r.id === id);
    if (!record) throw new OperationError("not_found", tr("There is no such registration"));
    const target = await checkPlace(root, chosen, guards);
    const result = await compareNow(target, await listing(root, record), true);
    if (result.state !== "same")
      throw new OperationError("conflict", tr("The files there are not the ones registered ({changed} changed, {added} added, {removed} removed); register them as a newer version instead"), {
        changed: String(result.changed),
        added: String(result.added),
        removed: String(result.removed),
      });
    if (target !== record.path) record.movedFrom.push({ path: record.path, at: Date.now() });
    record.path = target;
    record.lastCheck = { at: Date.now(), full: true, ...result };
    await save(root, all);
    return record;
  });
}

/** Stop listing a registration, or list it again. Its record and listing stay; nothing outside is touched. */
export function forgetOutside(root: string, id: string, forget: boolean): Promise<OutsideRecord> {
  return exclusive(root, async () => {
    const all = await outsideRecords(root);
    const record = all.find((r) => r.id === id);
    if (!record) throw new OperationError("not_found", tr("There is no such registration"));
    if (forget) record.forgottenAt = Date.now();
    else delete record.forgottenAt;
    await save(root, all);
    return record;
  });
}

/** A page of a registration's files as registered: path and size. */
export async function outsideFiles(root: string, id: string, offset: number, limit: number, under?: string) {
  const record = (await outsideRecords(root)).find((r) => r.id === id);
  if (!record) throw new OperationError("not_found", tr("There is no such registration"));
  const prefix = under?.replace(/^\/+|\/+$/g, "");
  const entries = (await listing(root, record)).filter((e) => !prefix || e.rel === prefix || e.rel.startsWith(`${prefix}/`)).sort((a, b) => (a.rel < b.rel ? -1 : 1));
  const page = entries.slice(offset, offset + limit).map((e) => ({ path: e.rel, size: e.size }));
  return { record, total: entries.length, offset, files: page, nextOffset: offset + page.length < entries.length ? offset + page.length : null };
}
