import { syncFolder } from "./platform.ts";
import fs from "node:fs/promises";
import { createReadStream, renameSync, type BigIntStats, type Stats } from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";

export const digest = (content: string | Uint8Array) =>
  createHash("sha256").update(content).digest("hex");
/** The SHA-256 of a file, read as a stream; a file the engine is replacing is read once the replace has ended. */
export function fileDigest(file: string) {
  return readWhileReplaced(file, async () => {
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    return hash.digest("hex");
  });
}
export function isWithin(root: string, candidate: string) {
  const rel = path.relative(root, candidate);
  return (
    rel === "" ||
    (!rel.startsWith(".." + path.sep) && rel !== ".." && !path.isAbsolute(rel))
  );
}
export function relativePath(value: string) {
  if (
    !value ||
    value.includes("\0") ||
    path.isAbsolute(value) ||
    value.split(/[\\/]/).includes("..")
  )
    throw new Error("Invalid project-relative path");
  return value.replaceAll("\\", "/").replace(/^\.\//, "");
}
export async function safePath(root: string, rel: string, missing = false) {
  const canonical = await fs.realpath(root);
  const full = path.join(canonical, relativePath(rel));
  let ancestor = full;
  while (true) {
    try {
      const real = await fs.realpath(ancestor);
      if (!isWithin(canonical, real))
        throw new Error("Symbolic link escapes the project");
      return path.join(real, path.relative(ancestor, full));
    } catch (e: any) {
      if (!missing || e.code !== "ENOENT" || ancestor === canonical) throw e;
      if ((await fs.lstat(ancestor).catch(() => null))?.isSymbolicLink())
        throw new Error("Broken symbolic link");
      ancestor = path.dirname(ancestor);
    }
  }
}
export async function atomicJson(file: string, value: unknown) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = file + "." + randomUUID() + ".tmp";
  const handle = await fs.open(temp, "wx", 0o600);
  try {
    await handle.writeFile(JSON.stringify(value, null, 2) + "\n");
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await renameOver(temp, file);
  } finally {
    await fs.rm(temp, { force: true });
  }
  await syncFolder(path.dirname(file));
}
/**
 * Replaces `to` with `from`. Windows refuses to replace a file another handle has open (a reader in another
 * process, a virus scanner, an indexer) with EPERM, EACCES or EBUSY; that lasts milliseconds, so the rename is
 * tried again for up to about three seconds, as graceful-fs does. On Windows it first waits, for up to three
 * seconds, for the engine's own reads of the name that are already under way to end, and the engine's reads that
 * begin while it runs wait for it (readWhileReplaced, below). Elsewhere nothing waits and the first error is final.
 * It also renames a folder to a name that is free (a tool or template put in place), with the same retries.
 */
export async function renameOver(from: string, to: string, platform: NodeJS.Platform = process.platform) {
  const done = replaceBegins(to);
  try {
    if (platform === "win32") await readsEnd(to, 3000);
    for (let attempt = 0, waited = 0; ; attempt++) {
      try {
        return await fs.rename(from, to);
      } catch (e: any) {
        if (platform !== "win32" || !["EPERM", "EACCES", "EBUSY"].includes(e?.code) || waited >= 3000) throw e;
        const pause = Math.min(10 * 2 ** attempt, 100);
        await new Promise((r) => setTimeout(r, pause));
        waited += pause;
      }
    }
  } finally {
    done();
  }
}

/** renameOver for a caller that cannot wait: the pauses between tries block the thread. */
export function renameOverSync(from: string, to: string, platform: NodeJS.Platform = process.platform) {
  const done = replaceBegins(to);
  try {
    for (let attempt = 0, waited = 0; ; attempt++) {
      try {
        return renameSync(from, to);
      } catch (e: any) {
        if (platform !== "win32" || !["EPERM", "EACCES", "EBUSY"].includes(e?.code) || waited >= 1000) throw e;
        const pause = Math.min(10 * 2 ** attempt, 100);
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, pause);
        waited += pause;
      }
    }
  } finally {
    done();
  }
}

/*
 * Reading a file while it is replaced (docs/design/replacing-files.md, with what Windows was measured to do).
 *
 * On macOS and Linux a rename over a file is atomic for readers and never refused: an open finds the old file or
 * the new one. On Windows neither holds. Node's rename is MoveFileExW with MOVEFILE_REPLACE_EXISTING, which does
 * not use POSIX semantics: although Node opens every file with FILE_SHARE_DELETE, the rename fails with EPERM for as
 * long as any handle to the target is open (renameOver tries again), so readers that keep the file open in turn can
 * hold a replace off for seconds; and an open that races a replace that does go through can fail with ENOENT, the
 * name briefly not found, or EPERM, the old file pending deletion. A reader that took that ENOENT for "absent" would
 * treat a real record as missing: readJson(file, fallback) would return the fallback.
 *
 * No replace Node offers avoids this (a POSIX-semantics rename needs FileRenameInformationEx, which Node does not
 * call; writing in place would let a reader see half a file), so the engine's own reads and replaces are
 * coordinated, both ways. Every replace goes through renameOver, which notes the name it is replacing while it runs
 * and first waits (up to three seconds) for the engine's reads of that name already under way. A read through
 * readWhileReplaced (readJson, readReplaced, statReplaced, lstatReplaced, existsReplaced, withOpenReplaced,
 * fileDigest, currentDigest) of a name being replaced first waits for that replace to end, so a read that begins
 * during a replace does not hold it off, and one that began before is waited for; and a read that fails with ENOENT,
 * EPERM, EACCES or EBUSY is tried again only if a replace of that name began or ended while it read. Anything else
 * is the answer at once: a file that is really absent costs nothing more than before, since no read waits on a
 * timer. tests/kernel/engine-reads.test.ts keeps the engine's other modules from reading, opening or renaming a
 * file by fs directly. Names are kept by their last part, lower-cased, because a reader and a writer may
 * reach one file by differently spelled folders (a short 8.3 name, a link resolved by realpath); two files of one
 * name in different folders can only make a read or a replace wait for the other, never answer wrongly. A replace by
 * another process is not seen: the engine is the one writer of its data and its project records, and a reader in
 * another process (the MCP shim) tries again on its own. Elsewhere than Windows nothing waits.
 */
type Replacing = { inFlight: number; touched: number; waiters: (() => void)[]; forget?: NodeJS.Timeout };
type Reading = { count: number; waiters: (() => void)[] };
const reading = new Map<string, Reading>();
const replacing = new Map<string, Replacing>();
let replaceEpoch = 0;
const replaceKey = (file: string) => path.basename(file).toLowerCase();

/** Notes that `file` is being replaced; the function returned notes that the replace ended. */
export function replaceBegins(file: string): () => void {
  const key = replaceKey(file);
  let r = replacing.get(key);
  if (!r) replacing.set(key, (r = { inFlight: 0, touched: 0, waiters: [] }));
  clearTimeout(r.forget);
  r.inFlight++;
  r.touched = ++replaceEpoch;
  const entry = r;
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    entry.inFlight--;
    entry.touched = ++replaceEpoch;
    for (const wake of entry.waiters.splice(0)) wake();
    // Kept a little while after it ends, for a read that began before it and fails after.
    if (!entry.inFlight) entry.forget = setTimeout(() => !entry.inFlight && replacing.delete(key), 10_000).unref();
  };
}

const whileReplacing = new Set(["ENOENT", "EPERM", "EACCES", "EBUSY"]);

/** Notes a read of `file` under way; the function returned notes that it ended. */
function readBegins(file: string): () => void {
  const key = replaceKey(file);
  let r = reading.get(key);
  if (!r) reading.set(key, (r = { count: 0, waiters: [] }));
  r.count++;
  const entry = r;
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    if (--entry.count) return;
    reading.delete(key);
    for (const wake of entry.waiters.splice(0)) wake();
  };
}

/** Waits until no read of `file`'s name is under way, for at most `capMs`. */
async function readsEnd(file: string, capMs: number) {
  const until = Date.now() + capMs;
  for (let r = reading.get(replaceKey(file)); r?.count && Date.now() < until; r = reading.get(replaceKey(file))) {
    let timer: NodeJS.Timeout | undefined;
    const entry = r;
    await new Promise<void>((wake) => {
      entry.waiters.push(wake);
      timer = setTimeout(wake, until - Date.now());
    });
    clearTimeout(timer);
  }
}

/**
 * Runs `read` on `file`, a file the engine may be replacing. On Windows it first waits for a replace of that name to
 * end, is counted as a read under way (a replace that begins meanwhile waits for it), and a failure a replace
 * explains is tried again once that replace has ended: for up to five seconds in all, or fifteen while a replace of
 * the name is still under way. Any other failure is the answer. A read waits on no timer of its own: each wait is
 * for one renameOver, which ends within about three seconds of retries plus its reads-under-way wait.
 */
export async function readWhileReplaced<T>(file: string, read: () => Promise<T>, platform: NodeJS.Platform = process.platform): Promise<T> {
  if (platform !== "win32") return read();
  const started = Date.now();
  const key = replaceKey(file);
  for (;;) {
    const now = replacing.get(key);
    if (now?.inFlight && Date.now() - started < 15_000) await new Promise<void>((wake) => now.waiters.push(wake));
    const epoch = replaceEpoch;
    const done = readBegins(file);
    try {
      return await read();
    } catch (e: any) {
      const r = replacing.get(key);
      if (!whileReplacing.has(e?.code) || !r || (!r.inFlight && r.touched <= epoch)) throw e;
      if (Date.now() - started > (r.inFlight ? 15_000 : 5000)) throw e;
    } finally {
      done();
    }
  }
}

/** fs.readFile for a file the engine may be replacing (records, versions, manuscript files, the journal). */
export function readReplaced(file: string): Promise<Buffer>;
export function readReplaced(file: string, encoding: BufferEncoding): Promise<string>;
export function readReplaced(file: string, encoding?: BufferEncoding): Promise<string | Buffer> {
  return readWhileReplaced<string | Buffer>(file, () => (encoding ? fs.readFile(file, encoding) : fs.readFile(file)));
}

/** fs.stat for a file the engine may be replacing. */
export function statReplaced(file: string): Promise<Stats>;
export function statReplaced(file: string, options: { bigint: true }): Promise<BigIntStats>;
export function statReplaced(file: string, options?: { bigint: true }): Promise<Stats | BigIntStats> {
  return readWhileReplaced<Stats | BigIntStats>(file, () => (options ? fs.stat(file, options) : fs.stat(file)));
}

/** fs.lstat for a file the engine may be replacing. */
export function lstatReplaced(file: string) {
  return readWhileReplaced(file, () => fs.lstat(file));
}

/** Whether a file the engine may be replacing exists (of any kind); errors other than its absence are thrown. */
export async function existsReplaced(file: string) {
  try {
    await statReplaced(file);
    return true;
  } catch (e: any) {
    if (e?.code === "ENOENT" || e?.code === "ENOTDIR") return false;
    throw e;
  }
}

/**
 * Opens a file the engine may be replacing, runs `use` on the handle and closes it, as one read: on Windows a
 * replace of the name waits for it, and an open that a replace explains is tried again.
 */
export function withOpenReplaced<T>(file: string, flags: number | string, use: (handle: fs.FileHandle) => Promise<T>) {
  return readWhileReplaced(file, async () => {
    const handle = await fs.open(file, flags);
    try {
      return await use(handle);
    } finally {
      await handle.close();
    }
  });
}

/** A JSON record; with a fallback, a record that does not exist is the fallback, and one being replaced is read. */
export async function readJson<T>(file: string, fallback?: T): Promise<T> {
  try {
    return JSON.parse(await readReplaced(file, "utf8"));
  } catch (e: any) {
    if (e.code === "ENOENT" && fallback !== undefined) return fallback;
    throw e;
  }
}
/** RFC 4180, including quoted newlines and escaped quotes. */
export function parseCsv(
  text: string,
  strict = false,
): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [],
    cell = "",
    quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (quoted && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (quoted || !cell) quoted = !quoted;
      else cell += c;
    } else if (c === "," && !quoted) {
      row.push(cell);
      cell = "";
    } else if ((c === "\n" || c === "\r") && !quoted) {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  if (quoted) throw new Error("Unterminated CSV quote");
  const headers = rows.shift()?.map((h) => h.replace(/^\uFEFF/, "")) ?? [];
  if (
    strict &&
    (!headers.length ||
      headers.some((h) => !h.trim()) ||
      new Set(headers).size !== headers.length)
  )
    throw new Error("CSV column names must be nonempty and unique");
  if (
    strict &&
    rows.some((r) => r.some(Boolean) && r.length !== headers.length)
  )
    throw new Error("CSV row width does not match its columns");
  return rows
    .filter((r) => r.some(Boolean))
    .map((r) => Object.fromEntries(headers.map((h, i) => [h, r[i] ?? ""])));
}

/** The digest of a file, or null when it does not exist. */
export async function currentDigest(file: string): Promise<string | null> {
  try {
    return await fileDigest(file);
  } catch (e: any) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
}

/**
 * Write `content` to `file` only when the file is still what the caller last
 * saw: `expected` is its digest, or null when it must not exist yet. The new
 * bytes are written and synced beside the target first, then renamed over it.
 */
export async function replaceChecked(
  file: string,
  content: string | Uint8Array,
  expected: string | null,
) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = file + "." + randomUUID() + ".tmp";
  const handle = await fs.open(temp, "wx", 0o644);
  try {
    await handle.writeFile(content);
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    const now = await currentDigest(file);
    if (now !== expected)
      throw new Error("The file has changed since it was read");
    if (expected === null) await fs.link(temp, file);
    else await renameOver(temp, file);
  } finally {
    await fs.rm(temp, { force: true });
  }
  return digest(content);
}
