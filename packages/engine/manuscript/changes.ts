import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { atomicJson, readJson, safePath, digest, renameOver, readReplaced, statReplaced } from "../kernel/files.ts";
import { readConfig, isProtected } from "../projects/config.ts";
import {
  ChangeInputSchema,
  NEW_FILE,
  sourceBlocks,
  type ChangeSet,
  type ChangeInput,
  type ManuscriptAnchor,
} from "../../core/manuscript.ts";

/** Marks an accepted change whose source was written but whose anchor index needs a refresh. */
const writtenBackPrefix = "Written back";
const isWrittenBackError = (e?: string) => !!e && e.startsWith(writtenBackPrefix);

export { NEW_FILE };

/** A person's writing refused because the file is no longer the version their editor started from. */
export class HandWriteConflict extends Error {
  constructor(
    readonly path: string,
    readonly current: string,
  ) {
    super(`The file changed since the editor opened it: ${path}`);
  }
}
/**
 * A person's writing that could not be written. `leftAsIs` when recovery found the file edited again during the
 * write and left it as it was, with the change and its journal kept; otherwise nothing of it stayed.
 */
export class HandWriteFailed extends Error {
  constructor(
    message: string,
    readonly leftAsIs = false,
    readonly changeId?: string,
  ) {
    super(message);
  }
}
/** A path a change may not edit: why, for a caller that says it in the person's language. */
export class IneligiblePath extends Error {
  constructor(
    message: string,
    readonly reason: "not_project" | "protected" | "not_text" | "too_large",
  ) {
    super(message);
  }
}
export const changeSchema = ChangeInputSchema;
type Write = {
  path: string;
  before: string;
  after: string;
  version: string;
  result: string;
  anchors?: ManuscriptAnchor[];
};
type Transaction = {
  id: string;
  state: "prepared" | "writing" | "committed" | "restored" | "conflict";
  writes: Write[];
  error?: string;
};
/** What the gate does around an acceptance: refuse while a change is held, and learn what was written. */
export type GateHooks = {
  beforeAccept?: (root: string) => Promise<void>;
  afterWrite?: (root: string, writes: { path: string; after: string; result: string }[]) => Promise<void>;
};

/**
 * Proposals and their acceptance, brought from the earlier code base
 * (desktop/workbench/changes.ts at pre-rewrite): an edit names the exact text
 * and the file's digest; acceptance writes every file through a journal kept
 * in the project, whole or not at all, and recovers on start.
 */
export class ChangeService {
  private locks = new Map<string, Promise<unknown>>();
  constructor(private readonly hooks: GateHooks = {}) {}
  /** The proposals and the accepted changes of a project, newest first. */
  async list(root: string): Promise<ChangeSet[]> {
    const dir = await safePath(root, ".scholay/changes", true);
    const all: ChangeSet[] = [];
    for (const f of await fs.readdir(dir).catch(() => [] as string[])) {
      if (!/^[\da-f-]+\.json$/.test(f)) continue;
      const change = await readJson<
        Omit<ChangeSet, "status"> & { status: string }
      >(path.join(dir, f));
      // Earlier versions of Scholay kept a turned-down proposal as "rejected".
      if (change.status !== "rejected") all.push(change as ChangeSet);
    }
    return all.sort((a, b) => b.createdAt - a.createdAt);
  }
  /**
   * Removes what no one can act on any more: a proposal that was turned down,
   * and one that can no longer be applied because the text moved on or its
   * write was rolled back. Nothing was written for either, so nothing is kept.
   * A write that was interrupted and then found later edits is kept, because
   * the files were left as they are and its transaction says how.
   */
  async prune(root: string) {
    const dir = await safePath(root, ".scholay/changes", true);
    for (const f of await fs.readdir(dir).catch(() => [] as string[])) {
      if (!/^[\da-f-]+\.json$/.test(f)) continue;
      const file = path.join(dir, f),
        change = await readJson<Omit<ChangeSet, "status"> & { status: string }>(
          file,
        );
      if (change.status === "rejected") {
        await fs.rm(file, { force: true });
        continue;
      }
      if (change.status !== "conflict") continue;
      const journal = await safePath(
          root,
          `.scholay/transactions/${change.id}.json`,
          true,
        ),
        tx = await readJson<Transaction | null>(journal, null);
      if (tx && !["restored", "prepared"].includes(tx.state)) continue;
      await fs.rm(file, { force: true });
      if (tx) await fs.rm(journal, { force: true });
    }
  }
  /**
   * Turns a proposal down for good: nothing was written, so nothing is kept.
   * An interrupted write that found later edits keeps its record, because the
   * files were left as they are and the transaction says how.
   */
  private async discard(root: string, change: ChangeSet) {
    const journal = await safePath(
      root,
      `.scholay/transactions/${change.id}.json`,
      true,
    );
    const tx = await readJson<Transaction | null>(journal, null);
    if (tx && !["restored", "prepared"].includes(tx.state))
      throw new Error(
        "This proposal's write was interrupted and later edits were found, so its record is kept. Check the transaction record.",
      );
    await fs.rm(await safePath(root, `.scholay/changes/${change.id}.json`), {
      force: true,
    });
    if (tx) await fs.rm(journal, { force: true });
  }
  /** `missing` allows a path with no file yet, for a file a change creates. */
  private async eligible(root: string, rel: string, missing = false) {
    const config = await readConfig(root);
    if (!config) throw new IneligiblePath("This folder is not a project", "not_project");
    const full = await safePath(root, rel, missing);
    const actual = path
      .relative(await fs.realpath(root), full)
      .split(path.sep)
      .join("/");
    if (isProtected(config, rel) || isProtected(config, actual))
      throw new IneligiblePath("This path is protected; create a new working version", "protected");
    if (!/\.(tex|bib|sty|cls|css|md|txt|csv|json|py|yaml|yml)$/.test(actual))
      throw new IneligiblePath("A proposed change can only edit text files", "not_text");
    const stat = await statReplaced(full).catch((e) => {
      if (missing && e.code === "ENOENT") return null;
      throw e;
    });
    if (stat && stat.size > 5_000_000)
      throw new IneligiblePath("The file is too large; narrow the change", "too_large");
    return full;
  }
  async propose(
    root: string,
    raw: ChangeInput,
    source: ChangeSet["source"] = "manual",
  ) {
    const input = changeSchema.parse(raw);
    await this.prepare(root, input);
    const change: ChangeSet = {
      ...input,
      id: randomUUID(),
      createdAt: Date.now(),
      status: "proposed",
      source,
    };
    await atomicJson(
      await safePath(root, `.scholay/changes/${change.id}.json`, true),
      change,
    );
    return change;
  }
  /** One proposal or accepted change as recorded, or null. */
  async get(root: string, id: string): Promise<ChangeSet | null> {
    if (!/^[\da-f-]{36}$/.test(id)) return null;
    return readJson<ChangeSet | null>(await safePath(root, `.scholay/changes/${id}.json`, true), null);
  }
  /** Whether a change may write this path (inside the project, not protected, a text file, not too large): its full path, or an error. */
  async check(root: string, rel: string) {
    return this.eligible(root, rel, true);
  }
  /**
   * A proposal recorded as it is given, for the assistant's change set: its
   * paths are checked, but not its texts against the files, which may move on
   * while a turn writes; acceptance checks them, as for every proposal.
   */
  async open(root: string, raw: ChangeInput, source: ChangeSet["source"], turn?: string, amendedVia?: ChangeSet["amendedVia"]) {
    const input = changeSchema.parse(raw);
    for (const e of input.edits) await this.eligible(root, e.path, true);
    const change: ChangeSet = { ...input, id: randomUUID(), createdAt: Date.now(), status: "proposed", source, ...(turn ? { turn } : {}), ...(amendedVia ? { amendedVia } : {}) };
    await atomicJson(await safePath(root, `.scholay/changes/${change.id}.json`, true), change);
    return change;
  }
  /** An open proposal with its edits replaced; with none left, it is discarded and null comes back. */
  async revise(root: string, id: string, edits: ChangeInput["edits"], amendedVia?: ChangeSet["amendedVia"]) {
    const change = await this.get(root, id);
    if (!change || !["proposed", "conflict"].includes(change.status)) throw new Error("This proposal has already been handled");
    if (!edits.length) {
      await this.discard(root, change);
      return null;
    }
    const next = changeSchema.parse({ ...change, edits });
    for (const e of next.edits) await this.eligible(root, e.path, true);
    const revised: ChangeSet = { ...change, edits: next.edits, status: "proposed", ...(amendedVia ? { amendedVia } : {}) };
    delete revised.error;
    await atomicJson(await safePath(root, `.scholay/changes/${id}.json`, true), revised);
    return revised;
  }
  /** Turns an open proposal down; nothing was written, so nothing is kept. */
  async remove(root: string, id: string) {
    const change = await this.get(root, id);
    if (change && ["proposed", "conflict"].includes(change.status)) await this.discard(root, change);
  }
  /** Each file, whole, as an open proposal would leave it; throws if it no longer applies. */
  async preview(root: string, change: ChangeInput) {
    return (await this.prepare(root, change)).map(({ path, after }) => ({
      path,
      after,
    }));
  }
  /** A file, whole, just before and just after an accepted change, from its write log. */
  async written(root: string, id: string, rel: string) {
    if (!/^[\da-f-]{36}$/.test(id)) return null;
    const tx = await readJson<Transaction | null>(
      await safePath(root, `.scholay/transactions/${id}.json`, true),
      null,
    );
    const write =
      tx?.state === "committed"
        ? tx.writes.find((w) => w.path === rel)
        : undefined;
    return write ? { before: write.before, after: write.after } : null;
  }
  /**
   * Why a proposal cannot be applied as it stands, or null when it can: the
   * reading accepting does (each file writable and unchanged since it was
   * proposed, each original found once), with nothing written.
   */
  async blocker(root: string, change: ChangeInput): Promise<string | null> {
    try {
      await this.prepare(root, change);
      return null;
    } catch (e: any) {
      return e?.message ?? String(e);
    }
  }

  private async prepare(root: string, input: ChangeInput): Promise<Write[]> {
    const grouped = new Map<string, ChangeInput["edits"]>();
    for (const edit of input.edits)
      grouped.set(edit.path, [...(grouped.get(edit.path) ?? []), edit]);
    const result: Write[] = [];
    for (const [rel, edits] of grouped) {
      if (edits.some((e) => e.create)) {
        if (edits.length > 1)
          throw new Error(
            `A new file takes one edit with its whole text: ${rel}`,
          );
        const full = await this.eligible(root, rel, true);
        if (await statReplaced(full).catch(() => null))
          throw new Error(
            `The file already exists: ${rel}. Read it and propose an edit instead.`,
          );
        result.push({
          path: rel,
          before: "",
          after: edits[0].after,
          version: NEW_FILE,
          result: digest(edits[0].after),
        });
        continue;
      }
      const full = await this.eligible(root, rel),
        text = await readReplaced(full, "utf8"),
        version = digest(text);
      if (edits.some((e) => e.version !== version))
        throw new Error(
          `The source changed: ${rel}. Re-read it and create the proposal again.`,
        );
      // The whole file at once, as the assistant's change set keeps it: the text it was, and the text it becomes.
      if (edits.some((e) => e.whole)) {
        if (edits.length > 1 || edits[0].before !== text)
          throw new Error(`The source changed: ${rel}. Re-read it and create the proposal again.`);
        if (edits[0].after === text) throw new Error("The proposal changes nothing");
        result.push({
          path: rel,
          before: text,
          after: edits[0].after,
          version,
          result: digest(edits[0].after),
          anchors: await readJson<ManuscriptAnchor[]>(
            await safePath(root, `.scholay/anchors/${digest(rel)}.json`, true),
            [],
          ),
        });
        continue;
      }
      const spans = edits
        .map((edit) => {
          const start = text.indexOf(edit.before);
          if (start < 0 || text.indexOf(edit.before, start + 1) >= 0)
            throw new Error(
              `The original text cannot be located uniquely: ${rel}. Widen the context.`,
            );
          return { start, end: start + edit.before.length, edit };
        })
        .sort((a, b) => b.start - a.start);
      let after = text,
        boundary = text.length;
      for (const s of spans) {
        if (s.end > boundary)
          throw new Error("The edit ranges overlap; split the proposal");
        after = after.slice(0, s.start) + s.edit.after + after.slice(s.end);
        boundary = s.start;
      }
      if (after === text) throw new Error("The proposal changes nothing");
      result.push({
        path: rel,
        before: text,
        after,
        version,
        result: digest(after),
        anchors: await readJson<ManuscriptAnchor[]>(
          await safePath(root, `.scholay/anchors/${digest(rel)}.json`, true),
          [],
        ),
      });
    }
    return result;
  }
  async decide(
    root: string,
    id: string,
    decision: "accept" | "reject",
    failAfter?: number,
    via: "app" | "assistant" = "app",
  ): Promise<ChangeSet> {
    if (!/^[\da-f-]{36}$/.test(id)) throw new Error("Invalid proposal ID");
    const prior = this.locks.get(root) ?? Promise.resolve();
    const operation = prior
      .catch(() => {})
      .then(async () => {
        const file = await safePath(root, `.scholay/changes/${id}.json`),
          change = await readJson<ChangeSet>(file);
        if (!["proposed", "conflict"].includes(change.status))
          throw new Error("This proposal has already been handled");
        if (decision === "reject") {
          await this.discard(root, change);
          return change;
        }
        await this.hooks.beforeAccept?.(root);
        let writes: Write[];
        try {
          writes = await this.prepare(root, change);
        } catch (e: any) {
          change.status = "conflict";
          change.error = e.message;
          await atomicJson(file, change);
          return change;
        }
        return this.commit(root, file, change, writes, via, failAfter);
      });
    this.locks.set(root, operation);
    try {
      return await operation;
    } finally {
      if (this.locks.get(root) === operation) this.locks.delete(root);
    }
  }

  /**
   * A person's own writing of one file, written as a version: the whole text, against the version their editor
   * started from. `guard` runs inside the same lock as every acceptance, after the person's earlier writing is taken
   * in, and may refuse. Recorded as written by hand (`acceptedVia: hand`), never as an accepted proposal. Null when
   * the text is the file's already.
   */
  async writeByHand(
    root: string,
    input: { path: string; version: string; text: string; title?: string },
    guard: () => Promise<void>,
    failAfter?: number,
  ): Promise<ChangeSet | null> {
    const prior = this.locks.get(root) ?? Promise.resolve();
    const operation = prior
      .catch(() => {})
      .then(async () => {
        await this.hooks.beforeAccept?.(root);
        await guard();
        const full = await this.eligible(root, input.path);
        const current = await readReplaced(full, "utf8");
        const version = digest(current);
        if (version !== input.version)
          throw new HandWriteConflict(input.path, version);
        if (current === input.text) return null;
        const id = randomUUID();
        const change: ChangeSet = {
          ...(input.title ? { title: input.title } : {}),
          reason: "Written by hand",
          evidence: [],
          edits: [{ path: input.path, version, before: current, after: input.text, whole: true }],
          id,
          createdAt: Date.now(),
          // Recorded before anything is written, so recovery finds it; "accepted" once every write is through.
          status: "recovering",
          // Said now, so a write recovery completes after a stop is still recorded as the person's.
          acceptedVia: "hand",
          source: "manual",
        };
        const writes = await this.prepare(root, change);
        const file = await safePath(root, `.scholay/changes/${id}.json`, true);
        await atomicJson(file, change);
        const written = await this.commit(root, file, change, writes, "hand", failAfter);
        if (written.status !== "accepted") {
          // Nothing stayed written: the record goes, as a turned-down proposal's does, unless recovery left files as they are.
          const journal = await safePath(root, `.scholay/transactions/${id}.json`, true);
          const tx = await readJson<Transaction | null>(journal, null);
          const leftAsIs = tx?.state === "conflict";
          if (!leftAsIs) {
            await fs.rm(file, { force: true });
            await fs.rm(journal, { force: true });
          }
          throw new HandWriteFailed(written.error ?? "", leftAsIs, leftAsIs ? id : undefined);
        }
        return written;
      });
    this.locks.set(root, operation);
    try {
      return await operation;
    } finally {
      if (this.locks.get(root) === operation) this.locks.delete(root);
    }
  }

  /**
   * Resolves when no acceptance and no write by hand is in progress for this root. Whoever goes on synchronously
   * after it (marking a job, say) is seen by the next one's guard, and none is half done.
   */
  async idle(root: string): Promise<void> {
    for (let held = this.locks.get(root); held; held = this.locks.get(root)) await held.catch(() => {});
  }

  /** Write a prepared change through the journal: whole, or rolled back. */
  private async commit(
    root: string,
    file: string,
    change: ChangeSet,
    writes: Write[],
    via: NonNullable<ChangeSet["acceptedVia"]>,
    failAfter?: number,
  ): Promise<ChangeSet> {
        const id = change.id;
        const journal = await safePath(
          root,
          `.scholay/transactions/${id}.json`,
          true,
        );
        const tx: Transaction = { id, state: "prepared", writes };
        await atomicJson(journal, tx);
        try {
          tx.state = "writing";
          await atomicJson(journal, tx);
          for (let i = 0; i < writes.length; i++) {
            await this.write(
              root,
              writes[i].path,
              writes[i].after,
              writes[i].version,
            );
            if (failAfter === i + 1)
              throw new Error("Simulated multi-file write interruption");
          }
          tx.state = "committed";
          await atomicJson(journal, tx);
          await this.hooks.afterWrite?.(root, writes);
          change.status = "accepted";
          change.acceptedAt = Date.now();
          change.acceptedVia = via;
          change.results = Object.fromEntries(
            writes.map((w) => [w.path, w.result]),
          );
          delete change.error;
          await this.mapAnchors(root, tx, change);
          await atomicJson(file, change);
          return change;
        } catch (e: any) {
          if (tx.state === "committed") {
            // The source transaction is durable. A secondary index error must not
            // revert an accepted source; startup recovery can rebuild metadata.
            change.status = "accepted";
            change.error = `${writtenBackPrefix}; the location index needs a refresh: ${e.message}`;
            await atomicJson(file, change);
            return change;
          }
          tx.error = e.message;
          await this.restore(root, tx, journal);
          change.status = "conflict";
          change.error =
            tx.state === "conflict"
              ? "Recovery found later manual edits; the files were left as they are. Check the transaction record."
              : e.message + "; this write was rolled back.";
          await atomicJson(file, change);
          return change;
        }
  }
  private async mapAnchors(root: string, tx: Transaction, change: ChangeSet) {
    for (const w of tx.writes) {
      if (!w.anchors?.length) continue;
      // A later human edit must be resolved by the normal conservative locator.
      if (
        digest(await readReplaced(await this.eligible(root, w.path))) !==
        w.result
      )
        continue;
      const spans = change.edits
        .filter((e) => e.path === w.path)
        .map((e) => {
          const start = w.before.indexOf(e.before);
          return {
            start,
            end: start + e.before.length,
            delta: e.after.length - e.before.length,
          };
        });
      const blocks = sourceBlocks(w.after, w.path);
      const anchors = w.anchors.map((a) => {
        if (a.state !== "located" || a.version !== w.version) return a;
        let shift = 0,
          growth = 0;
        for (const s of spans) {
          if (s.end <= a.start) shift += s.delta;
          else if (s.start >= a.end) continue;
          else if (s.start >= a.start && s.end <= a.end) growth += s.delta;
          else return a; // Cross-paragraph replacement needs explicit relocation.
        }
        const block = blocks.find(
          (b) =>
            b.start === a.start + shift && b.end === a.end + shift + growth,
        );
        // Splitting/merging blocks is intentionally not assigned an old identity.
        return block ? { ...a, ...block } : a;
      });
      await atomicJson(
        await safePath(root, `.scholay/anchors/${digest(w.path)}.json`, true),
        anchors,
      );
    }
  }
  private async write(
    root: string,
    rel: string,
    text: string,
    expected: string,
  ) {
    if (expected === NEW_FILE) {
      const full = await this.eligible(root, rel, true);
      await fs.mkdir(path.dirname(full), { recursive: true });
      // Exclusive, so a file that appeared meanwhile is never overwritten.
      const handle = await fs.open(full, "wx").catch((e) => {
        throw e.code === "EEXIST"
          ? new Error("An outside change was found before writing; stopped")
          : e;
      });
      try {
        await handle.writeFile(text);
        await handle.sync();
      } finally {
        await handle.close();
      }
      return;
    }
    const full = await this.eligible(root, rel),
      current = await readReplaced(full);
    if (digest(current) !== expected)
      throw new Error("An outside change was found before writing; stopped");
    const temp = full + ".scholay-" + randomUUID();
    try {
      const mode = (await statReplaced(full)).mode;
      const handle = await fs.open(temp, "wx", mode);
      try {
        await handle.writeFile(text);
        await handle.sync();
      } finally {
        await handle.close();
      }
      if (digest(await readReplaced(full)) !== expected)
        throw new Error("An outside change was found during writing; stopped");
      await renameOver(temp, full);
    } finally {
      await fs.rm(temp, { force: true });
    }
  }
  private async restore(root: string, tx: Transaction, journal: string) {
    let conflict = false;
    for (const w of tx.writes.slice().reverse()) {
      if (w.version === NEW_FILE) {
        // Undoing a file this change created removes it, unless it was edited since.
        const full = await this.eligible(root, w.path, true),
          made = await readReplaced(full).catch(() => null);
        if (made && digest(made) === w.result) await fs.rm(full);
        else if (made) conflict = true;
        continue;
      }
      const current = digest(
        await readReplaced(await this.eligible(root, w.path)),
      );
      if (current === w.result)
        await this.write(root, w.path, w.before, current);
      else if (current !== w.version) conflict = true;
    }
    tx.state = conflict ? "conflict" : "restored";
    await atomicJson(journal, tx);
  }
  async recover(root: string) {
    const dir = await safePath(root, ".scholay/transactions", true);
    for (const name of await fs.readdir(dir).catch(() => [] as string[])) {
      if (!/^[\da-f-]+\.json$/.test(name)) continue;
      const file = path.join(dir, name),
        tx = await readJson<Transaction>(file);
      const changeFile = await safePath(
          root,
          `.scholay/changes/${tx.id}.json`,
          true,
        ),
        change = await readJson<ChangeSet | null>(changeFile, null);
      // The proposal was discarded; there is nothing to bring back.
      if (!change) continue;
      if (
        tx.state === "committed" &&
        (change.status !== "accepted" || isWrittenBackError(change.error))
      ) {
        change.status = "accepted";
        change.acceptedAt = Date.now();
        change.results = Object.fromEntries(
          tx.writes.map((w) => [w.path, w.result]),
        );
        await this.mapAnchors(root, tx, change);
        delete change.error;
        await atomicJson(changeFile, change);
      } else if (["prepared", "writing"].includes(tx.state)) {
        await this.restore(root, tx, file);
        change.status = "conflict";
        change.error =
          tx.state === "restored"
            ? "The last write did not finish and has been rolled back; review it again."
            : "Recovery found an outside change; check it manually.";
        await atomicJson(changeFile, change);
      }
    }
  }
}
