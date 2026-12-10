/**
 * The platform rules of `core/platform.ts`, asked of the system the engine runs on: the data
 * folder, the search for a program, and the `PATH` a started program is given.
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { agentDirsOf, dataDirOf, folderSyncOf, fontDirsOf, installCommandOf, officeDirsOf, pathDirsOf, programNamesOf, pythonNamesOf, systemOf, toolDirsOf, venvPythonOf, type ExternalTool, type Place } from "../../core/platform.ts";

export const here = (): Place => ({ system: systemOf(process.platform), home: os.homedir(), env: process.env });

export const defaultDataDir = () => dataDirOf(here());

const unique = (dirs: string[]) => [...new Set(dirs.filter(Boolean))];

/** Where command-line tools live when the engine was started from an app with a short PATH. */
export const toolPath = () => unique([...toolDirsOf(here()), ...pathDirsOf(here())]).join(path.delimiter);

/** The `PATH` an agent is started with: its own, then the engine's Node, the tool folders and the usual places for an agent's command. */
export const agentPath = () =>
  unique([...pathDirsOf(here()), path.dirname(process.execPath), ...toolDirsOf(here()), ...agentDirsOf(here())]).join(path.delimiter);

export const officeDirs = () => officeDirsOf(here());

export const fontDirs = () => fontDirsOf(here());

/** Make a rename in a folder durable, where the system can. */
export async function syncFolder(dir: string) {
  if (!folderSyncOf(here().system)) return;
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
        if (fs.statSync(p).isFile()) return p;
      } catch {
        // Not here.
      }
    }
  return null;
}

/** A program by name: in the extra folders, then the tool folders, then `PATH`. */
export const findProgram = (name: string, extra: string[] = []) => programIn([...extra, ...toolPath().split(path.delimiter)], name);
