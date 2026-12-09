import { syncFolder } from "./platform.ts";
import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";

export const digest = (content: string | Uint8Array) =>
  createHash("sha256").update(content).digest("hex");
export async function fileDigest(file: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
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
 * Replaces `to` with `from`. Windows refuses to replace a file another handle has open (the engine reading the same
 * record, a virus scanner, an indexer) with EPERM, EACCES or EBUSY; that lasts milliseconds, so the rename is tried
 * again for up to about three seconds, as graceful-fs does. Elsewhere the first error is final.
 */
export async function renameOver(from: string, to: string, platform: NodeJS.Platform = process.platform) {
  for (let attempt = 0, waited = 0; ; attempt++) {
    try {
      return await fs.rename(from, to);
    } catch (e: any) {
      if (platform !== "win32" || !["EPERM", "EACCES", "EBUSY"].includes(e?.code) || waited >= 3000) throw e;
      const pause = Math.min(10 * 2 ** attempt, 500);
      await new Promise((r) => setTimeout(r, pause));
      waited += pause;
    }
  }
}
export async function readJson<T>(file: string, fallback?: T): Promise<T> {
  try {
    return JSON.parse(await fs.readFile(file, "utf8"));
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
