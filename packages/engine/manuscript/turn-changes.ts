/**
 * The assistant's change set (design, 4): every write of one turn, gathered
 * as one proposal instead of reaching the project. While the turn runs, the
 * agent reads its own edits back; afterwards the person accepts or rejects
 * them by the set, the file or the hunk. Only what is accepted is written,
 * through the journal, as a version; what is left stays open.
 *
 * Each file of the set is one whole-file edit: the text the file had when the
 * turn first wrote it (its base), and the text the turn left. Its hunks are
 * the difference between the two (core/hunks.ts).
 */
import fs from "node:fs/promises";
import { applyHunks, applyHunksTo, hunkCounts, lineHunks, type Hunk } from "../../core/hunks.ts";
import { tr } from "../../core/i18n.ts";
import { NEW_FILE, type ChangeInput, type ChangeSet } from "../../core/manuscript.ts";
import { OperationError } from "../errors.ts";
import { digest } from "../kernel/files.ts";
import type { ChangeService } from "./changes.ts";

type Edit = ChangeInput["edits"][number];
/** What a person chose: files by path, each whole or by the numbers of its hunks. */
export type Selection = { path: string; hunks?: number[] }[];
/** One hunk rewritten: the file's text as last reviewed (its digest), the hunk's number, and the lines it adds instead. */
export type AmendInput = { path: string; version: string; hunk: number; text: string };

/** Why a file of a set cannot be written as it stands: a file now where a new one goes, the file gone, or changed where its hunks are. */
export type Outdated = "exists" | "gone" | "moved" | null;
export type ReviewFile = { path: string; version: string; create: boolean; hunks: Hunk[]; removed: number; added: number; changedSince: boolean; outdated: Outdated };
export type Review = { id: string; status: ChangeSet["status"]; turn: string | null; createdAt: number; error?: string; files: ReviewFile[] };

/** The text a file had before the turn wrote it; null for a file the turn makes. */
const baseOf = (e: Edit) => (e.create ? null : e.before);

async function readOr(full: string): Promise<string | null> {
  return fs.readFile(full, "utf8").catch((e) => (e?.code === "ENOENT" ? null : Promise.reject(e)));
}

export class TurnChanges {
  /** The open set of each turn, by job. */
  private ids = new Map<string, string>();

  constructor(
    private readonly changes: ChangeService,
    /** The rule a write meets before it is gathered (the citations it adds stand for records). */
    private readonly guard: (root: string, rel: string, before: string | null, after: string) => Promise<void> = async () => {},
  ) {}

  /** A turn's open change set, or null. */
  async of(root: string, jobId: string): Promise<ChangeSet | null> {
    const id = this.ids.get(jobId);
    if (id) {
      const c = await this.changes.get(root, id);
      if (c?.status === "proposed") return c;
      this.ids.delete(jobId);
    }
    const found = (await this.changes.list(root)).find((c) => c.turn === jobId && c.status === "proposed") ?? null;
    if (found) this.ids.set(jobId, found.id);
    return found;
  }

  /** The text a turn's set has for a file, or null when it has none. */
  async read(root: string, jobId: string, rel: string): Promise<string | null> {
    const e = (await this.of(root, jobId))?.edits.find((x) => x.path === rel);
    return e ? e.after : null;
  }

  /**
   * A file's text written into the turn's set. `base` is what the file was
   * before the agent's own write reached it, where it did; otherwise the file
   * as it stands is the base. Writing a file back to its base takes it out.
   */
  async write(root: string, jobId: string, rel: string, text: string, base?: string | null): Promise<ChangeSet | null> {
    const full = await this.changes.check(root, rel);
    const c = await this.of(root, jobId);
    const edits = [...(c?.edits ?? [])];
    const i = edits.findIndex((e) => e.path === rel);
    const was = i >= 0 ? baseOf(edits[i]) : base !== undefined ? base : await readOr(full);
    if (text !== was) await this.guard(root, rel, was, text);
    const edit: Edit | null =
      was === null
        ? text
          ? { path: rel, version: NEW_FILE, before: "", after: text, create: true }
          : null
        : text === was
          ? null
          : { path: rel, version: digest(was), before: was, after: text, whole: true };
    if (i >= 0) {
      if (edit) edits[i] = edit;
      else edits.splice(i, 1);
    } else if (edit) edits.push(edit);
    else return c;
    if (edits.length > 30) throw new OperationError("refused", tr("One turn changes at most 30 files; let the person review these first"));
    if (!c) {
      const made = await this.changes.open(root, { reason: "", evidence: [], edits }, "ai", jobId);
      this.ids.set(jobId, made.id);
      return made;
    }
    return this.changes.revise(root, c.id, edits);
  }

  /** An exact text, found once in the file as the turn has it, replaced. */
  async edit(root: string, jobId: string, rel: string, old: string, replacement: string) {
    const current = (await this.read(root, jobId, rel)) ?? (await readOr(await this.changes.check(root, rel)));
    if (current === null) throw new OperationError("not_found", tr("There is no file {path}"), { path: rel });
    const at = old ? current.indexOf(old) : -1;
    if (at < 0 || current.indexOf(old, at + 1) >= 0)
      throw new OperationError("conflict", tr("The text to replace is not found once in {path}; read the file again and give more of it"), { path: rel });
    return this.write(root, jobId, rel, current.slice(0, at) + replacement + current.slice(at + old.length));
  }

  /** A proposal's exact edits made in the turn's set, against the text the turn has: the same change set, not one of its own. */
  async propose(root: string, jobId: string, input: ChangeInput): Promise<ChangeSet | null> {
    const byPath = new Map<string, Edit[]>();
    for (const e of input.edits) byPath.set(e.path, [...(byPath.get(e.path) ?? []), e]);
    let last: ChangeSet | null = await this.of(root, jobId);
    for (const [rel, edits] of byPath) {
      const full = await this.changes.check(root, rel);
      const disk = await readOr(full);
      const current = (await this.read(root, jobId, rel)) ?? disk;
      if (edits.some((e) => e.create)) {
        if (current !== null) throw new OperationError("conflict", tr("The file already exists: {path}"), { path: rel });
        last = await this.write(root, jobId, rel, edits[0].after);
        continue;
      }
      if (current === null) throw new OperationError("not_found", tr("There is no file {path}"), { path: rel });
      // The version the agent read: the file as it stands, or as this turn has it.
      if (edits.some((e) => e.version !== digest(current) && (disk === null || e.version !== digest(disk))))
        throw new OperationError("conflict", tr("The source changed: {path}. Read it again and propose again."), { path: rel });
      const spans = edits
        .map((e) => {
          const start = e.whole ? 0 : current.indexOf(e.before);
          if (e.whole ? e.before !== current : start < 0 || current.indexOf(e.before, start + 1) >= 0)
            throw new OperationError("conflict", tr("The text to replace is not found once in {path}; read the file again and give more of it"), { path: rel });
          return { start, end: start + e.before.length, after: e.after };
        })
        .sort((a, b) => b.start - a.start);
      let text = current, boundary = current.length;
      for (const s of spans) {
        if (s.end > boundary) throw new OperationError("conflict", tr("The edits overlap; split them"));
        text = text.slice(0, s.start) + s.after + text.slice(s.end);
        boundary = s.start;
      }
      last = await this.write(root, jobId, rel, text);
    }
    return last;
  }

  /** A change set by file: its hunks, and whether each file still stands as the set found it. */
  async review(root: string, id: string): Promise<Review | null> {
    const c = await this.changes.get(root, id);
    if (!c) return null;
    const files: ReviewFile[] = [];
    for (const e of c.edits) {
      const was = baseOf(e);
      const hunks = lineHunks(was ?? "", e.after);
      const disk = await this.changes.check(root, e.path).then(readOr, () => null);
      let changedSince = false;
      let outdated: Outdated = null;
      if (was === null) outdated = disk !== null && c.status !== "accepted" ? "exists" : null;
      else if (disk === null) outdated = c.status === "accepted" ? null : "gone";
      else if (disk !== was && c.status !== "accepted") {
        changedSince = true;
        if (applyHunksTo(disk, hunks) === null) outdated = "moved";
      }
      files.push({ path: e.path, version: digest(e.after), create: !!e.create, hunks, ...hunkCounts(hunks), changedSince, outdated });
    }
    return { id: c.id, status: c.status, turn: c.turn ?? null, createdAt: c.createdAt, ...(c.error ? { error: c.error } : {}), files };
  }

  /**
   * One hunk of an open set rewritten by a person (or the assistant's tool):
   * the lines it adds replaced, the file's other hunks kept. The file's text
   * in the set must be the one the hunks were numbered on. A file brought
   * back to its base leaves the set; a set with nothing left is discarded.
   */
  async amend(root: string, id: string, input: AmendInput, via: "app" | "assistant"): Promise<ChangeSet | null> {
    const c = await this.changes.get(root, id);
    if (!c || !["proposed", "conflict"].includes(c.status)) throw new OperationError("conflict", tr("This proposal has already been handled"));
    const i = c.edits.findIndex((e) => e.path === input.path);
    if (i < 0) throw new OperationError("not_found", tr("There is no file {path}"), { path: input.path });
    const e = c.edits[i];
    if (digest(e.after) !== input.version) throw new OperationError("conflict", tr("These changes moved on since they were shown; look at them again"));
    const was = baseOf(e);
    const hunks = lineHunks(was ?? "", e.after);
    const h = hunks.find((x) => x.index === input.hunk);
    if (!h) throw new OperationError("not_found", tr("There is no such change in {path}"), { path: input.path });
    // Nothing given: the hunk adds no line (not one blank line).
    const added = input.text === "" ? [] : input.text.split("\n");
    const after = applyHunks(was ?? "", hunks.map((x) => (x.index === h.index ? { ...x, added } : x)), () => true);
    const edits = [...c.edits];
    if (after === (was ?? "")) edits.splice(i, 1);
    else edits[i] = { ...e, after };
    return this.changes.revise(root, c.id, edits, via);
  }

  /**
   * The parts chosen, accepted or rejected; the rest stays open. Rejecting
   * takes the chosen hunks out of the set. Accepting writes them as a change of
   * their own, placed in the files as they are now, through `accept` (the
   * journal and the gate, as every acceptance); the set as a whole, when all
   * of it is chosen and every file still stands as it found it.
   */
  async decide(root: string, id: string, decision: "accept" | "reject", selection: Selection | undefined, accept: (changeId: string) => Promise<ChangeSet>) {
    const c = await this.changes.get(root, id);
    if (!c || !["proposed", "conflict"].includes(c.status)) throw new OperationError("conflict", tr("This proposal has already been handled"));
    type Choice = Set<number> | "all";
    const chosen = new Map<string, Choice>(
      selection ? selection.map((s): [string, Choice] => [s.path, s.hunks ? new Set(s.hunks) : "all"]) : c.edits.map((e): [string, Choice] => [e.path, "all"]),
    );
    const pick = (path: string, h: Hunk) => {
      const ch = chosen.get(path);
      return ch === "all" || (ch instanceof Set && ch.has(h.index));
    };
    const files = c.edits.map((e) => ({ e, was: baseOf(e), hunks: lineHunks(baseOf(e) ?? "", e.after) }));

    if (decision === "reject") {
      const left: Edit[] = [];
      for (const { e, was, hunks } of files) {
        if (!chosen.has(e.path)) {
          left.push(e);
          continue;
        }
        const kept = applyHunks(was ?? "", hunks, (h) => !pick(e.path, h));
        if (kept !== (was ?? "")) left.push({ ...e, after: kept });
      }
      return { accepted: null, left: await this.changes.revise(root, c.id, left) };
    }

    const disk = new Map<string, string | null>();
    for (const { e } of files) disk.set(e.path, await readOr(await this.changes.check(root, e.path)));
    const everything = files.every(({ e, hunks }) => hunks.every((h) => pick(e.path, h)));
    if (everything && files.every(({ e, was }) => disk.get(e.path) === was)) {
      const done = await accept(c.id);
      if (done.status !== "accepted") throw new OperationError("conflict", tr("It could not be written: {reason}"), { reason: done.error ?? "" });
      return { accepted: done, left: null };
    }
    // The chosen parts as a change of their own, placed in the files as they stand now.
    const parts: Edit[] = [];
    const settled = new Map<string, string>();
    for (const { e, was, hunks } of files) {
      const sel = hunks.filter((h) => pick(e.path, h));
      if (!sel.length) continue;
      const now = disk.get(e.path) ?? null;
      if (was === null) {
        if (now !== null) throw new OperationError("conflict", tr("A file now stands where this one would go: {path}"), { path: e.path });
        parts.push({ path: e.path, version: NEW_FILE, before: "", after: e.after, create: true });
        settled.set(e.path, e.after);
        continue;
      }
      if (now === null) throw new OperationError("conflict", tr("The file is gone: {path}"), { path: e.path });
      const target = applyHunks(was, hunks, (h) => pick(e.path, h));
      const merged = now === was ? target : applyHunksTo(now, sel);
      if (merged === null) throw new OperationError("conflict", tr("{path} changed since where these changes are; they no longer find their place"), { path: e.path });
      if (merged !== now) parts.push({ path: e.path, version: digest(now), before: now, after: merged, whole: true });
      settled.set(e.path, target);
    }
    if (!parts.length) throw new OperationError("refused", tr("Nothing was chosen that would change a file"));
    const part = await this.changes.open(root, { reason: c.reason, evidence: c.evidence, ...(c.title ? { title: c.title } : {}), edits: parts }, c.source, undefined, c.amendedVia);
    let done: ChangeSet;
    try {
      done = await accept(part.id);
    } catch (e) {
      await this.changes.remove(root, part.id);
      throw e;
    }
    if (done.status !== "accepted") {
      await this.changes.remove(root, part.id).catch(() => undefined);
      throw new OperationError("conflict", tr("It could not be written: {reason}"), { reason: done.error ?? "" });
    }
    // What is left: each file's other hunks, on its text as accepted.
    const left: Edit[] = [];
    for (const { e } of files) {
      const t = settled.get(e.path);
      if (t === undefined) left.push(e);
      else if (t !== e.after) left.push({ path: e.path, version: digest(t), before: t, after: e.after, whole: true });
    }
    return { accepted: done, left: await this.changes.revise(root, c.id, left) };
  }
}
