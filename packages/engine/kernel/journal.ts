import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { atomicJson, copyReplaced, currentDigest, digest, readJson, removeReplaced, renameOver } from "./files.ts";

/** One file of a multi-file write. `expected` is the digest the file must have now, or null if it must not exist. */
export type JournalWrite = {
  file: string;
  content: string | Uint8Array;
  expected: string | null;
};

type Step = {
  file: string;
  staged: string;
  backup: string | null;
  before: string | null;
  after: string;
};
type Entry = {
  id: string;
  label: string;
  state: "prepared" | "applying" | "committed";
  steps: Step[];
  at: number;
};

/**
 * Every write that touches more than one file goes through here, so that it
 * applies whole or not at all. The entry is written before any target is
 * touched; an entry found on start that never reached "committed" is rolled
 * back, file by file, from the backups it names.
 */
export class Journal {
  constructor(private readonly dir: string) {}

  private entryPath(id: string) {
    return path.join(this.dir, id + ".json");
  }

  async apply(label: string, writes: JournalWrite[]) {
    const files = writes.map((w) => path.resolve(w.file));
    if (new Set(files).size !== files.length)
      throw new Error("A file appears twice in one write");
    const id = `${Date.now()}-${randomUUID()}`;
    const work = path.join(this.dir, id);
    await fs.mkdir(work, { recursive: true });
    const steps: Step[] = [];
    const staging: string[] = [];
    // Stage every new file and keep every old one before anything is replaced.
    try {
      for (const [i, w] of writes.entries()) {
        const file = files[i];
        const before = await currentDigest(file);
        if (before !== w.expected)
          throw new Error(`The file has changed since it was read: ${file}`);
        await fs.mkdir(path.dirname(file), { recursive: true });
        const staged = `${file}.${id}.staged`;
        await fs.writeFile(staged, w.content, { flag: "wx" });
        staging.push(staged);
        let backup: string | null = null;
        if (before !== null) {
          backup = path.join(work, String(i));
          await copyReplaced(file, backup);
        }
        steps.push({ file, staged, backup, before, after: digest(w.content) });
      }
    } catch (e) {
      for (const staged of staging) await fs.rm(staged, { force: true });
      await fs.rm(work, { recursive: true, force: true });
      throw e;
    }
    const entry: Entry = { id, label, state: "prepared", steps, at: Date.now() };
    await atomicJson(this.entryPath(id), entry);
    try {
      await atomicJson(this.entryPath(id), { ...entry, state: "applying" });
      for (const step of steps) {
        if ((await currentDigest(step.file)) !== step.before)
          throw new Error(`The file has changed since it was read: ${step.file}`);
        await renameOver(step.staged, step.file);
      }
    } catch (e) {
      await this.rollBack({ ...entry, state: "applying" });
      throw e;
    }
    await atomicJson(this.entryPath(id), { ...entry, state: "committed" });
    await this.cleanUp(entry);
    return steps.map((s) => ({ file: s.file, version: s.after }));
  }

  /** Called on start: roll back whatever did not commit, and tidy what did. */
  async recover() {
    const report = { rolledBack: [] as string[], tidied: [] as string[] };
    let names: string[] = [];
    try {
      names = (await fs.readdir(this.dir)).filter((n) => n.endsWith(".json"));
    } catch (e: any) {
      if (e.code === "ENOENT") return report;
      throw e;
    }
    for (const name of names.sort()) {
      const entry = await readJson<Entry>(path.join(this.dir, name));
      if (entry.state === "committed") report.tidied.push(entry.id);
      else {
        await this.rollBack(entry);
        report.rolledBack.push(entry.id);
      }
      await this.cleanUp(entry);
    }
    return report;
  }

  private async rollBack(entry: Entry) {
    for (const step of [...entry.steps].reverse()) {
      await fs.rm(step.staged, { force: true });
      if (entry.state === "prepared") continue;
      const now = await currentDigest(step.file);
      if (now !== step.after) continue; // never applied, or changed since by someone else
      // Put back as apply put it in place, through a staged copy renamed over the file, so that a reader sees the
      // whole of one version; a file the write created is removed as a replace (kernel/files.ts).
      if (step.backup) {
        const restoring = `${step.file}.${entry.id}.restoring`;
        await fs.copyFile(step.backup, restoring); // fs-direct: the journal's own backup, never replaced
        try {
          await renameOver(restoring, step.file);
        } finally {
          await fs.rm(restoring, { force: true });
        }
      } else await removeReplaced(step.file);
    }
  }

  private async cleanUp(entry: Entry) {
    for (const step of entry.steps) {
      await fs.rm(step.staged, { force: true });
      await fs.rm(`${step.file}.${entry.id}.restoring`, { force: true });
    }
    await fs.rm(path.join(this.dir, entry.id), { recursive: true, force: true });
    await fs.rm(this.entryPath(entry.id), { force: true });
  }
}
