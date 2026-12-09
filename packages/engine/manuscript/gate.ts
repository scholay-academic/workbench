/**
 * The gate (plan, 6). Every watched file has the digest a recorded operation
 * last gave it, and for manuscript sources the text itself, kept by digest.
 * A digest no recorded operation produced is an outside edit:
 *
 * - in a manuscript source while no job runs: it is the person's own writing,
 *   taken in as a version, recorded as written by hand, at the next fixed point;
 * - while a job runs, or in a protected path: it is held. Acceptances are
 *   refused until the person keeps it as a version or undoes it.
 *
 * Who made a change is judged by time, and recorded as such; it never decides
 * whether a change is found.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { ChangeSet } from "../../core/manuscript.ts";
import { tr } from "../../core/i18n.ts";
import { OperationError } from "../errors.ts";
import { atomicJson, digest, readJson, replaceChecked, readReplaced } from "../kernel/files.ts";
import { projectPath } from "../projects/config.ts";

export type Held = {
  id: string;
  path: string;
  /** The digest last recorded; "" when the file was not there. */
  recorded: string;
  /** The digest found; "" when the file is gone. */
  found: string;
  jobId?: string;
  protected: boolean;
  at: number;
};
/** `checked`: a fixed point has looked at the project at least once; before that, files are only recorded. */
type GateFile = { files: Record<string, { digest: string; at: number }>; held: Held[]; checked?: boolean };

/** `known`: for a file gone from the disk that the gate never saw, the digest the records last gave it. */
export type Watched = { sources: string[]; protectedFiles: string[]; known?: Record<string, string> };

const gateFile = (root: string) => path.join(root, ".scholay", "gate.json");
const textFile = (root: string, d: string) => path.join(root, ".scholay", "texts", d);

/**
 * Where the bytes of a file are kept by digest: a file manuscript that is not text (a PPTX, a picture), and
 * every file of a delivery. One store per project, so a file is kept once however often it is used.
 */
export const contentFile = (root: string, d: string) => path.join(root, ".scholay", "files", d);
const bytesFile = contentFile;

/** A file that is not text: a zero byte near its start, or bytes that are not UTF-8. */
export function isBinary(bytes: Buffer) {
  if (bytes.subarray(0, 8000).includes(0)) return true;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return false;
  } catch {
    return true;
  }
}

/**
 * What a version records of a file that is not text: one line with its digest and size. The bytes themselves
 * are kept beside the texts, under the same digest, so a version can still be traced to them.
 */
export const fileMarker = (d: string, size: number) => `[file sha256:${d}, ${size} bytes]\n`;

async function readNow(root: string, rel: string) {
  try {
    const bytes = await readReplaced(projectPath(root, rel));
    const d = digest(bytes);
    if (isBinary(bytes)) return { text: fileMarker(d, bytes.length), digest: d, bytes };
    return { text: bytes.toString("utf8"), digest: d };
  } catch (e: any) {
    if (e.code === "ENOENT") return { text: null, digest: "" };
    throw e;
  }
}

export class Gate {
  private locks = new Map<string, Promise<unknown>>();

  private serial<T>(root: string, fn: () => Promise<T>): Promise<T> {
    const prior = this.locks.get(root) ?? Promise.resolve();
    const op = prior.catch(() => undefined).then(fn);
    this.locks.set(root, op);
    return op;
  }

  private read(root: string) {
    return readJson<GateFile>(gateFile(root), null as any).catch(() => null);
  }

  /** Keep a text by its digest, so an edit can be shown and undone later. */
  /** Keep what was found: a text by its digest; a file that is not text by its bytes, its marker under the same digest. */
  private async keepFound(root: string, now: { text: string | null; digest: string; bytes?: Buffer }) {
    if (now.text === null) return;
    if (!now.bytes) return void (await this.keepText(root, now.text));
    for (const [file, content] of [[bytesFile(root, now.digest), now.bytes], [textFile(root, now.digest), now.text]] as const) {
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, content, { flag: "wx" }).catch((e) => {
        if (e.code !== "EEXIST") throw e;
      });
    }
  }

  private async keepText(root: string, text: string) {
    const d = digest(text);
    await fs.mkdir(path.dirname(textFile(root, d)), { recursive: true });
    await fs.writeFile(textFile(root, d), text, { flag: "wx" }).catch((e) => {
      if (e.code !== "EEXIST") throw e;
    });
    return d;
  }

  async text(root: string, d: string) {
    if (!d) return "";
    return readReplaced(textFile(root, d), "utf8").catch(() => null);
  }

  /** Learn what a recorded operation wrote: these digests are now the recorded ones. */
  async learn(root: string, writes: { path: string; after: string; result: string }[]) {
    await this.serial(root, async () => {
      const g = (await this.read(root)) ?? { files: {}, held: [] };
      for (const w of writes) {
        await this.keepText(root, w.after);
        g.files[w.path] = { digest: w.result, at: Date.now() };
      }
      await atomicJson(gateFile(root), g);
    });
  }

  /** Record the digests of files a Scholay operation wrote outside the manuscript (a sealed release), so they are not taken for outside edits. */
  async record(root: string, files: { path: string; digest: string }[]) {
    await this.serial(root, async () => {
      const g = (await this.read(root)) ?? { files: {}, held: [] };
      for (const f of files) g.files[f.path] = { digest: f.digest, at: Date.now() };
      await atomicJson(gateFile(root), g);
    });
  }

  /**
   * Record files a Scholay operation rewrote from `before` to `after` (the
   * evidence migration). A file is recorded only if the gate last knew it as
   * `before`, or holds exactly that change; anything else stays as it is.
   */
  async recordRewrite(root: string, files: { path: string; before: string; after: string }[]) {
    return this.serial(root, async () => {
      const g = await this.read(root);
      const recorded: string[] = [];
      if (!g) return recorded;
      for (const f of files) {
        const held = g.held.filter((h) => h.path === f.path && h.recorded === f.before && h.found === f.after);
        if (g.files[f.path]?.digest !== f.before && !held.length) continue;
        if ((await readNow(root, f.path)).digest !== f.after) continue;
        g.files[f.path] = { digest: f.after, at: Date.now() };
        g.held = g.held.filter((h) => !held.includes(h));
        recorded.push(f.path);
      }
      if (recorded.length) await atomicJson(gateFile(root), g);
      return recorded;
    });
  }

  async held(root: string) {
    return (await this.read(root))?.held ?? [];
  }

  /** Refuse while anything is held. */
  async assertClear(root: string) {
    const held = await this.held(root);
    if (held.length)
      throw new OperationError("refused", tr("A change made outside Scholay is waiting for your decision"), {
        paths: held.map((h) => h.path),
      });
  }

  /**
   * Compare every watched file with its recorded digest. The first check of a
   * project only records what is there. `jobId` is the job running now, if any.
   */
  async check(root: string, watched: Watched, jobId: string | null, write: (change: ChangeSet, tx: unknown) => Promise<void>) {
    return this.serial(root, async () => {
      const existing = await this.read(root);
      const g: GateFile = existing ?? { files: {}, held: [] };
      // Files a recorded write produced before the first check are known; the rest is recorded as found.
      const adoptions: { path: string; before: string; after: string; recorded: string; found: string }[] = [];
      const newlyHeld: Held[] = [];
      const all = [
        ...watched.sources.map((p) => ({ p, isProtected: false })),
        ...watched.protectedFiles.map((p) => ({ p, isProtected: true })),
      ];
      for (const { p, isProtected } of all) {
        const now = await readNow(root, p);
        const rec = g.files[p];
        if (!existing?.checked || (!rec && isProtected)) {
          // A first sighting is only recorded.
          if (!isProtected) await this.keepFound(root, now);
          if (now.digest) g.files[p] = { digest: now.digest, at: Date.now() };
          continue;
        }
        const recorded = rec?.digest ?? watched.known?.[p] ?? "";
        if (now.digest === recorded) {
          // Back as it was recorded (put back by the assistant's turn, or by the person): nothing is waiting any more.
          g.held = g.held.filter((h) => h.path !== p);
          continue;
        }
        if (g.held.some((h) => h.path === p && h.found === now.digest)) continue;
        if (jobId || isProtected) {
          if (!isProtected) await this.keepFound(root, now);
          const h: Held = { id: randomUUID(), path: p, recorded, found: now.digest, protected: isProtected, at: Date.now(), ...(jobId ? { jobId } : {}) };
          g.held = g.held.filter((x) => x.path !== p);
          g.held.push(h);
          newlyHeld.push(h);
          continue;
        }
        const before = (await this.text(root, recorded)) ?? "";
        if (now.bytes) await this.keepFound(root, now);
        adoptions.push({ path: p, before, after: now.text ?? "", recorded, found: now.digest });
      }
      let adopted: ChangeSet | null = null;
      if (adoptions.length) {
        adopted = await this.adopt(root, adoptions, undefined, write);
        for (const a of adoptions) {
          if (a.found) g.files[a.path] = { digest: a.found, at: Date.now() };
          else delete g.files[a.path];
        }
      }
      g.checked = true;
      await atomicJson(gateFile(root), g);
      return { adopted, held: newlyHeld, waiting: g.held };
    });
  }

  /** Record what a person wrote as a version: a change accepted by hand, with its transaction kept like any other. */
  private async adopt(
    root: string,
    files: { path: string; before: string; after: string; recorded: string; found: string }[],
    jobId: string | undefined,
    write: (change: ChangeSet, tx: unknown) => Promise<void>,
  ) {
    const now = Date.now();
    const id = randomUUID();
    for (const f of files) if (f.after) await this.keepText(root, f.after);
    const change: ChangeSet = {
      id,
      reason: jobId ? "Changed outside Scholay while a job ran; kept as a version" : "Written by hand",
      evidence: [],
      edits: files.map((f) => ({
        path: f.path,
        version: f.recorded || "0".repeat(64),
        before: f.before,
        after: f.after,
        // A file that is gone is recorded as its whole text taken out.
        ...(f.recorded ? (f.found ? {} : { whole: true }) : { create: true }),
      })),
      createdAt: now,
      status: "accepted",
      acceptedAt: now,
      acceptedVia: "hand",
      source: "outside",
      results: Object.fromEntries(files.map((f) => [f.path, f.found])),
      ...(jobId ? { duringJob: jobId } : {}),
    };
    const tx = {
      id,
      state: "committed",
      writes: files.map((f) => ({ path: f.path, before: f.before, after: f.after, version: f.recorded || "0".repeat(64), result: f.found })),
    };
    await write(change, tx);
    return change;
  }

  /** Keep a held change as a version, recorded as made outside Scholay during that job. */
  async keep(root: string, heldId: string, write: (change: ChangeSet, tx: unknown) => Promise<void>) {
    return this.serial(root, async () => {
      const g = await this.read(root);
      const h = g?.held.find((x) => x.id === heldId);
      if (!g || !h) throw new OperationError("not_found", tr("Nothing is held under that name"));
      const now = await readNow(root, h.path);
      if (now.digest !== h.found) throw new OperationError("conflict", tr("The file has changed again; check it once more"));
      let change: ChangeSet | null = null;
      if (!h.protected) {
        const before = (await this.text(root, h.recorded)) ?? "";
        change = await this.adopt(root, [{ path: h.path, before, after: now.text ?? "", recorded: h.recorded, found: h.found }], h.jobId, write);
      }
      if (h.found) g.files[h.path] = { digest: h.found, at: Date.now() };
      else delete g.files[h.path];
      g.held = g.held.filter((x) => x.id !== heldId);
      await atomicJson(gateFile(root), g);
      return change;
    });
  }

  /**
   * Put the file back as it was recorded. The outside text is kept beside the
   * records first, so nothing is lost. A protected file has no kept text: the
   * person puts it back, and the project stays held until then.
   */
  async undo(root: string, heldId: string) {
    return this.serial(root, async () => {
      const g = await this.read(root);
      const h = g?.held.find((x) => x.id === heldId);
      if (!g || !h) throw new OperationError("not_found", tr("Nothing is held under that name"));
      if (h.protected) throw new OperationError("refused", tr("Scholay keeps no copy of a protected file; put it back yourself"));
      const original = await this.text(root, h.recorded);
      if (original === null) throw new OperationError("refused", tr("No copy of the recorded text was kept; it cannot be put back"));
      const now = await readNow(root, h.path);
      if (now.digest !== h.found) throw new OperationError("conflict", tr("The file has changed again; check it once more"));
      await this.keepFound(root, now);
      const file = projectPath(root, h.path);
      if (h.recorded) await replaceChecked(file, original, now.digest || null);
      else await fs.rm(file, { force: true });
      g.held = g.held.filter((x) => x.id !== heldId);
      await atomicJson(gateFile(root), g);
      return { path: h.path, savedAs: now.digest };
    });
  }
}
