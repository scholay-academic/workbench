/**
 * The platform rules of `core/platform.ts`, asked of the system the engine runs on: the data
 * folder, the search for a program, and the `PATH` a started program is given.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { agentDirsOf, dataDirOf, keptAccountsOf, sddlAccessOf, folderSyncOf, fontDirsOf, installCommandOf, officeDirsOf, pathDirsOf, programNamesOf, pythonNamesOf, systemOf, texLiveDirsOf, toolDirsOf, venvPythonOf, type ExternalTool, type Place } from "../../core/platform.ts";
import { renameOver } from "./files.ts";

export const here = (): Place => ({ system: systemOf(process.platform), home: os.homedir(), env: process.env });

export const defaultDataDir = () => dataDirOf(here());

const unique = (dirs: string[]) => [...new Set(dirs.filter(Boolean))];

/** TeX Live's folders of each year in C:\texlive, on Windows. */
const texLiveDirs = () => {
  const place = here();
  if (place.system !== "win32") return [];
  try {
    return texLiveDirsOf(place, fs.readdirSync(path.join(`${place.env.SystemDrive ?? "C:"}\\`, "texlive")));
  } catch {
    return [];
  }
};

/** Where command-line tools live when the engine was started from an app with a short PATH. */
export const toolPath = () => unique([...toolDirsOf(here()), ...texLiveDirs(), ...pathDirsOf(here())]).join(path.delimiter);

/** The `PATH` an agent is started with: its own, then the engine's Node, the tool folders and the usual places for an agent's command. */
export const agentPath = () =>
  unique([...pathDirsOf(here()), path.dirname(process.execPath), ...toolDirsOf(here()), ...texLiveDirs(), ...agentDirsOf(here())]).join(path.delimiter);

export const officeDirs = () => officeDirsOf(here());

export const fontDirs = () => fontDirsOf(here());

/** Make a rename in a folder durable, where the system can. */
export async function syncFolder(dir: string) {
  if (!folderSyncOf(here().system)) return;
  // fs-direct: a folder, opened to sync it
  const handle = await fsp.open(dir, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** The interpreter of a Python environment in a folder. */
export const venvPython = (dir: string) => path.join(dir, ...venvPythonOf(here().system));

export const pythonNames = () => pythonNamesOf(here().system);

/** The command that installs a program on this system. */
export const installCommand = (tool: ExternalTool) => installCommandOf(tool, here().system);

/** The first file in the folders that is the program, under any of the names it may have on this system. */
export function programIn(dirs: string[], name: string): string | null {
  const names = programNamesOf(name, here());
  for (const dir of dirs)
    for (const n of names) {
      const p = path.join(dir, n);
      try {
        fs.accessSync(p, fs.constants.X_OK);
        // fs-direct: a program on the PATH
        if (fs.statSync(p).isFile()) return p;
      } catch {
        // Not here.
      }
    }
  return null;
}

/** A program by name: in the extra folders, then the tool folders, then `PATH`. */
export const findProgram = (name: string, extra: string[] = []) => programIn([...extra, ...toolPath().split(path.delimiter)], name);

/** A program of Windows' own, by its full path, so that no folder on `PATH` can stand in for it. */
const windowsProgram = (name: string) => path.join(process.env.SystemRoot || "C:\\Windows", "System32", name);

let accountSid: string | null = null;
/** The person's account on Windows, as its security identifier (`whoami /user`), read once. */
export function windowsAccountSid(): string {
  if (accountSid) return accountSid;
  const out = execFileSync(windowsProgram("whoami.exe"), ["/user", "/fo", "csv", "/nh"], { encoding: "utf8", windowsHide: true });
  const sid = out.trim().match(/"(S-1-[0-9-]+)"\s*$/)?.[1];
  if (!sid) throw new Error(`Could not read this account's security identifier: ${out.trim()}`);
  return (accountSid = sid);
}

/** A file's access list on Windows, as SDDL, read with `icacls /save` (which writes it, in UTF-16, to a file). */
export function windowsAccessOf(file: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scholay-acl-"));
  try {
    const out = path.join(dir, "acl");
    execFileSync(windowsProgram("icacls.exe"), [file, "/save", out], { stdio: "ignore", windowsHide: true });
    // fs-direct: icacls's own output file
    const sddl = fs.readFileSync(out, "utf16le").split(/\r?\n/).find((l) => l.includes("D:"));
    if (!sddl) throw new Error(`No access list was read for ${file}`);
    return sddlAccessOf(sddl, windowsAccountSid());
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Leave a file to the person's own account: mode 0600 on macOS and Linux; on Windows, where a mode means
 * nothing, an access list with nothing inherited from the folder that lets in the account, the system and
 * Administrators (who read every file there, as root does elsewhere) and no one else. A file that cannot be
 * closed to others is an error, never left open.
 */
export function restrictToOwner(file: string) {
  if (here().system !== "win32") {
    fs.chmodSync(file, 0o600);
    return;
  }
  const kept = keptAccountsOf(windowsAccountSid());
  const icacls = windowsProgram("icacls.exe");
  execFileSync(icacls, [file, "/inheritance:r", "/grant:r", ...kept.map((sid) => `*${sid}:(F)`)], { stdio: "ignore", windowsHide: true });
  // An entry the file was made with (a default list, not inherited) is taken away by its account.
  const others = windowsAccessOf(file).allowed.filter((sid) => !kept.includes(sid));
  for (const sid of others) {
    if (!sid.startsWith("S-")) throw new Error(`The access list of ${file} names an account Scholay cannot remove: ${sid}`);
    execFileSync(icacls, [file, "/remove:g", `*${sid}`], { stdio: "ignore", windowsHide: true });
  }
  const after = windowsAccessOf(file);
  if (after.inherits || after.allowed.some((sid) => !kept.includes(sid))) throw new Error(`The access list of ${file} could not be closed to other accounts`);
}

/**
 * Write a file only the person's own account can read (a token, a session's key): created empty, closed to
 * others, and only then written. `exclusive` refuses a file that is already there.
 */
export function writePrivateFileSync(file: string, data: string, options: { exclusive?: boolean } = {}) {
  const fd = fs.openSync(file, options.exclusive ? "wx" : "w", 0o600);
  try {
    restrictToOwner(file);
    fs.writeSync(fd, data);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Point a name at a folder, in place of what the name pointed at before. On macOS and Linux a relative symbolic
 * link, made beside it and renamed over it in one step. On Windows a link to a folder needs a privilege a person
 * rarely has and a rename does not replace one, so it is a junction (which holds an absolute path), put in place
 * once the earlier link is taken away: for a moment between the two the name points nowhere.
 */
export async function pointFolder(alias: string, target: string) {
  const temp = path.join(path.dirname(alias), `.${path.basename(alias)}-link-${Date.now()}`);
  if (here().system === "win32") {
    await fsp.symlink(path.resolve(target), temp, "junction");
    // fs-direct: a tool folder's link, only this function replaces it
    if ((await fsp.lstat(alias).catch(() => null))?.isSymbolicLink()) await fsp.unlink(alias);
    await renameOver(temp, alias);
    return;
  }
  await fsp.symlink(path.relative(path.dirname(alias), target), temp);
  await renameOver(temp, alias);
}
