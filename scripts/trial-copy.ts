/**
 * Prepare a trial on a copy of the Workbench's own data (after cutover).
 *
 *   npm run trial:copy -- <trial folder> [--from <data folder>]
 *
 * Makes, inside <trial folder>:
 *   data/scholay.sqlite  a consistent copy of the database, read with a backup, never written
 *   Library/             a clone of the library folder (APFS clone: no extra space)
 *   Projects/            a clone of every project's folder
 *
 * The copy is pointed at the cloned library and the cloned project folders, and
 * the cutover record is not carried over, so an engine opened on the copy works
 * on the clones and refuses the live library. Nothing in the live folders is
 * written. A project whose folder is missing is pointed into Projects/ all the
 * same, so the copy never names a live folder.
 */
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { defaultDataDir } from "../packages/engine/kernel/platform.ts";

const args = process.argv.slice(2);
const at = args.indexOf("--from");
const from = path.resolve(at >= 0 ? args[at + 1] : defaultDataDir());
const trialArg = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--from");
if (!trialArg) {
  console.error("Name a trial folder: npm run trial:copy -- <folder> [--from <data folder>]");
  process.exit(2);
}
const trial = path.resolve(trialArg);
if (fs.existsSync(path.join(trial, "data"))) throw new Error(`${trial} already holds a trial; choose a new folder`);
const live = path.join(from, "scholay.sqlite");
if (!fs.existsSync(live)) throw new Error(`There is no Workbench database in ${from}`);

// 1. A consistent copy of the database. While an engine has it open, its WAL is in use: it is read with a
// backup, read only. With no engine, there is no WAL beside it and the file is whole by itself; a WAL
// database cannot be opened read only without its -shm, so the file is cloned instead, and checked.
fs.mkdirSync(path.join(trial, "data"), { recursive: true });
const copy = path.join(trial, "data", "scholay.sqlite");
if (fs.existsSync(`${live}-wal`) || fs.existsSync(`${live}-shm`)) {
  // Read through a read-only connection, which sees what the engine has committed, into a new whole file.
  const source = new DatabaseSync(live, { readOnly: true });
  try {
    source.exec(`VACUUM INTO '${copy.replace(/'/g, "''")}'`);
  } finally {
    source.close();
  }
} else {
  fs.copyFileSync(live, copy, fs.constants.COPYFILE_FICLONE);
}
{
  const copied = new DatabaseSync(copy);
  const check = (copied.prepare("PRAGMA quick_check").all() as { quick_check: string }[]).map((r) => r.quick_check).join("; ");
  copied.close();
  if (check !== "ok") throw new Error(`The copied database does not pass its check: ${check}`);
}

// 2. The library folder the database names, cloned.
const db = new DatabaseSync(copy);
const row = db.prepare("SELECT value FROM settings WHERE key = 'library.root'").get() as { value: string } | undefined;
if (!row) throw new Error("The database names no library folder");
const liveLibrary = JSON.parse(row.value) as string;
const library = path.join(trial, "Library");
fs.cpSync(liveLibrary, library, { recursive: true, mode: fs.constants.COPYFILE_FICLONE, preserveTimestamps: true, verbatimSymlinks: true });

// 3. Every project's folder, cloned; the copy names the clones only.
const projects = path.join(trial, "Projects");
fs.mkdirSync(projects, { recursive: true });
const clonedProjects: { name: string; live: string; clone: string; cloned: boolean }[] = [];
for (const r of db.prepare("SELECT id, data FROM projects").all() as { id: string; data: string }[]) {
  const p = JSON.parse(r.data) as { name: string; root: string };
  let clone = path.join(projects, path.basename(p.root));
  for (let n = 2; fs.existsSync(clone); n++) clone = path.join(projects, `${path.basename(p.root)} ${n}`);
  const cloned = fs.existsSync(p.root);
  if (cloned) fs.cpSync(p.root, clone, { recursive: true, mode: fs.constants.COPYFILE_FICLONE, preserveTimestamps: true, verbatimSymlinks: true });
  db.prepare("UPDATE projects SET data = ? WHERE id = ?").run(JSON.stringify({ ...p, root: clone }), r.id);
  clonedProjects.push({ name: p.name, live: p.root, clone, cloned });
}

// 4. The copy works on the clones, and is not a cutover data folder.
db.prepare("UPDATE settings SET value = ? WHERE key = 'library.root'").run(JSON.stringify(library));
db.prepare("DELETE FROM settings WHERE key = 'cutover.takenAt'").run();
const counts = {
  items: (db.prepare("SELECT count(*) AS n FROM items").get() as { n: number }).n,
  files: (db.prepare("SELECT count(*) AS n FROM assets").get() as { n: number }).n,
  layers: (db.prepare("SELECT count(*) AS n FROM layers").get() as { n: number }).n,
};
db.close();
console.log(JSON.stringify({ trial, from, library: { live: liveLibrary, clone: library }, projects: clonedProjects, ...counts }, null, 2));
