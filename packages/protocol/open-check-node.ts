/**
 * What the rule of `open-check.ts` needs to know of a path, read on this machine: every link followed, the mode, and
 * on macOS whether it is a Finder alias, has an application's file type or carries a per-file Open With binding.
 * The engine reads a path so before it sends `open` or `reveal` (`packages/engine/kernel/open-guard.ts`); a host
 * reads it again, with `checkBeforeOpening`, immediately before it
 * opens or shows the path, so a file swapped in after the engine's check is refused too. Node only.
 */
import { execFile } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { programReason, type OpenTarget, type ProgramReason, type System } from "./open-check.ts";

/** The flag in a Finder information's flags (bytes 8 and 9) that marks an alias (kIsAlias). */
const kIsAlias = 0x8000;
/** File types Finder gives an alias: to a file, a folder, an application, a disk and the rest. */
const aliasTypes = new Set(["alis", "fdrp", "fapa", "fdev", "srvr", "shdr", "hdsk", "rdev", "sdev", "flpy", "fsrv"]);
/** How a bookmark file, which is what a Finder alias holds today, begins. */
const bookmarkMagic = Buffer.from("book\0\0\0\0mark", "latin1");

/** This machine's system, as the rule knows it. */
export const thisSystem = (): System => (process.platform === "darwin" || process.platform === "win32" ? process.platform : "linux");

/** File types Finder gives an application or another program the system launches (kinds of APPL). */
const applicationTypes = new Set(["APPL", "APPC", "APPD", "appe", "FNDR", "cdev", "dfil"]);
/** The extended attribute that binds one file to the application that opens it, overriding its type. */
const openWithAttribute = "com.apple.LaunchServices.OpenWith";

const run = promisify(execFile);

/** What macOS's own marks say of a file or folder: an alias, an application's file type, a per-file Open With binding. */
export type FinderMarks = { alias: boolean; application: boolean; openWith: boolean };

/**
 * Read a file's or folder's macOS marks with the system's own xattr: whether it is a Finder alias (its Finder
 * information marks it so or gives it an alias's type, or a plain file holds bookmark data), whether its Finder
 * information gives it an application's file type, and whether it carries a per-file Open With binding.
 * `fs.realpath` follows none of these and the system honours all of them when it opens the path, so they are looked
 * for here. Where the attributes cannot be listed, a file is judged by its content alone.
 */
export async function finderMarks(file: string, directory: boolean): Promise<FinderMarks> {
  const names = await run("/usr/bin/xattr", [file], { timeout: 5000, maxBuffer: 1 << 20 })
    .then(({ stdout }) => new Set(stdout.split("\n").map((l) => l.trim()).filter(Boolean)))
    .catch(() => null);
  const marks: FinderMarks = { alias: false, application: false, openWith: names?.has(openWithAttribute) ?? false };
  const info =
    names === null || names.has("com.apple.FinderInfo")
      ? await run("/usr/bin/xattr", ["-px", "com.apple.FinderInfo", file], { timeout: 5000 })
          .then(({ stdout }) => Buffer.from(stdout.replace(/\s+/g, ""), "hex"))
          .catch(() => null)
      : null;
  if (info && info.length >= 10) {
    const type = info.subarray(0, 4).toString("latin1");
    if (info.readUInt16BE(8) & kIsAlias) marks.alias = true;
    if (!directory && aliasTypes.has(type)) marks.alias = true;
    if (!directory && applicationTypes.has(type)) marks.application = true;
  }
  if (directory || marks.alias) return marks;
  const handle = await fs.open(file, "r").catch(() => null);
  if (!handle) return marks;
  try {
    const head = Buffer.alloc(bookmarkMagic.length);
    const { bytesRead } = await handle.read(head, 0, head.length, 0);
    marks.alias = bytesRead === head.length && head.equals(bookmarkMagic);
    return marks;
  } finally {
    await handle.close();
  }
}

/** Whether a file or folder is a macOS Finder alias (`finderMarks`). */
export async function isFinderAlias(file: string, directory: boolean): Promise<boolean> {
  return (await finderMarks(file, directory)).alias;
}

/**
 * What a path is, with its links followed, and the path it resolves to; null when there is nothing there (a link
 * that leads nowhere, or whose target goes while it is read, is nothing).
 */
export async function readOpenTarget(target: string): Promise<(OpenTarget & { realPath: string }) | null> {
  const given = path.resolve(target);
  const link = await fs.lstat(given).catch(() => null);
  if (!link) return null;
  const real = await fs.realpath(given).catch(() => null);
  const stat = real ? await fs.stat(real).catch(() => null) : null;
  if (!real || !stat) return null;
  const directory = stat.isDirectory();
  // An execute bit, or an access control entry that lets this account execute it with no bit set.
  const executable =
    stat.isFile() &&
    ((stat.mode & 0o111) !== 0 ||
      (process.platform !== "win32" &&
        (await fs.access(real, fsConstants.X_OK).then(
          () => true,
          () => false,
        ))));
  return {
    realPath: real,
    name: path.basename(given),
    realName: path.basename(real),
    directory,
    executable,
    // Only macOS has Finder marks; reading them reads the file, so it is done only where they can exist.
    ...(process.platform === "darwin" ? await finderMarks(real, directory) : {}),
  };
}

/** What a check found: the path to open (every link followed), or why it must not be opened. */
export type OpenCheck =
  | { ok: true; path: string }
  | { ok: false; missing: true; path: string }
  | { ok: false; missing: false; path: string; reason: ProgramReason };

/**
 * Check a path with the rule, here and now. A host calls it immediately before it opens or shows a path the engine
 * sent, and opens only the `path` it answers when `ok`; anything else it refuses. `system` is for tests: the rule
 * judged as on another system, the file read on this one.
 */
export async function checkBeforeOpening(target: string, system: System = thisSystem()): Promise<OpenCheck> {
  const found = await readOpenTarget(target);
  if (!found) return { ok: false, missing: true, path: target };
  const reason = programReason(found, system);
  return reason ? { ok: false, missing: false, path: target, reason } : { ok: true, path: found.realPath };
}
