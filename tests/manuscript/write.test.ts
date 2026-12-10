// A chapter written by the person in a shell's editor (manuscript.write): written as a version recorded as their
// own writing, never as an accepted proposal, and refused when it would overwrite something it did not see.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { engineFixture } from "../helpers.ts";

const chapter = "# Opening\n\nA first paragraph about the harbour.\n\nA second paragraph about the market.\n";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

async function withChapter() {
  const f = await engineFixture("scholay-write-");
  const project = await f.call("projects.create", { name: "Written", folder: path.join(f.root, "projects", "Written") });
  const rel = (await f.call("manuscript.overview", { projectId: project.id })).chapters[0].path;
  const file = path.join(project.root, rel);
  await fs.writeFile(file, chapter);
  await f.call("manuscript.record", { projectId: project.id });
  return { ...f, project, id: project.id as string, rel: rel as string, file };
}

const refusal = (code: string, re?: RegExp) => (e: any) => {
  assert.equal(e.code, code, e.message);
  if (re) assert.match(e.message, re);
  return true;
};

test("the person's writing is a version recorded as written by hand, and the gate knows it", async () => {
  const f = await withChapter();
  try {
    const text = chapter.replace("the market", "the market at dawn");
    const r = await f.call("manuscript.write", { projectId: f.id, path: f.rel, version: sha(chapter), text, title: "Written in the editor" });
    assert.equal(r.written, true);
    assert.equal(r.version, sha(text));
    assert.equal(await fs.readFile(f.file, "utf8"), text);
    const change = await f.call("manuscript.proposal", { projectId: f.id, changeId: r.changeId });
    assert.equal(change.status, "accepted");
    assert.equal(change.acceptedVia, "hand");
    assert.equal(change.source, "manual");
    assert.equal(change.title, "Written in the editor");
    assert.deepEqual(change.results, { [f.rel]: sha(text) });
    assert.equal(change.edits[0].whole, true);
    assert.equal(change.edits[0].before, chapter);
    // It is a numbered version in the history, the current one, and no proposal waits.
    const history = await f.call("manuscript.history", { projectId: f.id });
    const row = history.find((h: any) => h.changeId === r.changeId);
    assert.ok(row && row.kind === "change" && typeof row.version === "number");
    assert.equal(history.find((h: any) => h.current)?.changeId, r.changeId);
    const overview = await f.call("manuscript.overview", { projectId: f.id });
    assert.equal(overview.proposals, 0);
    assert.deepEqual(overview.outsidePaths, []);
    // The gate learned the write: a fixed point takes nothing in again.
    const fixed = await f.call("manuscript.record", { projectId: f.id });
    assert.equal(fixed.adopted, null);
    // The journal holds the write, committed.
    const tx = JSON.parse(await fs.readFile(path.join(f.project.root, ".scholay", "transactions", `${r.changeId}.json`), "utf8"));
    assert.equal(tx.state, "committed");
    // The same text again writes nothing.
    const again = await f.call("manuscript.write", { projectId: f.id, path: f.rel, version: sha(text), text });
    assert.deepEqual(again, { path: f.rel, changeId: null, version: sha(text), written: false });
  } finally {
    await f.close();
  }
});

test("a chapter changed since the editor opened it is a conflict that names its version now", async () => {
  const f = await withChapter();
  try {
    const elsewhere = chapter + "\nA paragraph written in the vault.\n";
    await fs.writeFile(f.file, elsewhere);
    await assert.rejects(
      f.call("manuscript.write", { projectId: f.id, path: f.rel, version: sha(chapter), text: chapter + "\nFrom the editor.\n" }),
      (e: any) => refusal("conflict", /changed since the editor opened it/)(e) && e.data.version === sha(elsewhere) && e.data.path === f.rel,
    );
    assert.equal(await fs.readFile(f.file, "utf8"), elsewhere);
    // The vault's writing was taken in as its own version first; nothing from the editor was recorded.
    const changes = (await f.engine.manuscripts.changes.list(f.project.root)).filter((c) => c.status === "accepted");
    assert.ok(changes.some((c) => c.acceptedVia === "hand" && c.source === "outside" && c.results?.[f.rel] === sha(elsewhere)));
    assert.ok(!changes.some((c) => c.source === "manual"));
  } finally {
    await f.close();
  }
});

test("refused while a proposal waits on the chapter, while a job holds the project, and while a change is held", async () => {
  const f = await withChapter();
  try {
    const text = chapter.replace("harbour", "harbour wall");
    const write = () => f.call("manuscript.write", { projectId: f.id, path: f.rel, version: sha(chapter), text });

    const proposal = await f.call("manuscript.propose", {
      projectId: f.id,
      change: { reason: "tighter", evidence: [], edits: [{ path: f.rel, version: sha(chapter), before: "A first paragraph", after: "The first paragraph" }] },
    });
    await assert.rejects(write(), (e: any) => refusal("refused", /A proposal waits/)(e) && e.data.changes.includes(proposal.id));
    await f.call("manuscript.discard", { projectId: f.id, changeId: proposal.id });

    f.engine.projects.startJob(f.id, "job-1");
    await assert.rejects(write(), refusal("refused", /A job is running/));
    // A change made while the job runs is held at the gate; after the job, saving is still refused until it is decided.
    await fs.writeFile(f.file, chapter + "\nWritten during the job.\n");
    await f.call("manuscript.record", { projectId: f.id });
    f.engine.projects.endJob(f.id);
    await assert.rejects(
      f.call("manuscript.write", { projectId: f.id, path: f.rel, version: sha(chapter + "\nWritten during the job.\n"), text }),
      refusal("refused", /waiting for your decision/),
    );
    assert.equal(await fs.readFile(f.file, "utf8"), chapter + "\nWritten during the job.\n");
    assert.ok(!(await f.engine.manuscripts.changes.list(f.project.root)).some((c) => c.source === "manual"));
  } finally {
    f.engine.projects.endJob(f.id);
    await f.close();
  }
});

test("only a chapter of the manuscript, only by a person, and nothing kept of a write that fails", async () => {
  const f = await withChapter();
  try {
    await assert.rejects(
      f.call("manuscript.write", { projectId: f.id, path: "notes/plan.md", version: sha(""), text: "x" }),
      refusal("not_found", /no chapter/),
    );
    await assert.rejects(
      f.engine.catalogue.call("manuscript.write", { projectId: f.id, path: f.rel, version: sha(chapter), text: "x" }, { engine: f.engine, host: { has: () => false, request: async () => null as any }, caller: "agent" }),
      /not available to an assistant/,
    );
    // A write interrupted after the file was written is rolled back, and leaves no record.
    await assert.rejects(f.engine.manuscripts.write(f.id, { path: f.rel, version: sha(chapter), text: chapter + "\nLost.\n" }, 1), (e: any) => refusal("conflict", /nothing of it was kept/)(e) && e.data.outcome === "rolled_back");
    assert.equal(await fs.readFile(f.file, "utf8"), chapter);
    assert.ok(!(await f.engine.manuscripts.changes.list(f.project.root)).some((c) => c.source === "manual"));
    const describe = f.engine.catalogue.describe().find((o) => o.name === "manuscript.write")!;
    assert.equal(describe.policy, "never");
  } finally {
    await f.close();
  }
});

test("a protected chapter is refused in words the person's language has", async () => {
  const f = await engineFixture("scholay-write-protected-");
  try {
    const project = await f.call("projects.create", { name: "Sealed", folder: path.join(f.root, "projects", "Sealed") });
    const rel = (await f.call("manuscript.overview", { projectId: project.id })).chapters[0].path;
    const configPath = path.join(project.root, "scholay.project.json");
    const config = JSON.parse(await fs.readFile(configPath, "utf8"));
    await fs.writeFile(configPath, JSON.stringify({ ...config, protectedPaths: [...(config.protectedPaths ?? []), rel] }, null, 2));
    await fs.writeFile(path.join(project.root, rel), chapter);
    await f.call("manuscript.record", { projectId: project.id });
    for (const held of (await f.call("manuscript.overview", { projectId: project.id })).held ?? [])
      await f.call("gate.keep", { projectId: project.id, heldId: held.id });
    await assert.rejects(
      f.call("manuscript.write", { projectId: project.id, path: rel, version: sha(chapter), text: chapter + "\nMore.\n" }),
      (e: any) => refusal("refused", /is protected; it is not saved from an editor/)(e) && e.data.reason === "protected" && !/proposed change/.test(e.message),
    );
    assert.equal(await fs.readFile(path.join(project.root, rel), "utf8"), chapter);
  } finally {
    await f.close();
  }
});

test("a write that recovery cannot roll back because the chapter changed again says so, and keeps its record", async () => {
  const f = await withChapter();
  const service = f.engine.manuscripts.changes as any;
  const write = service.write;
  try {
    // Another program writes the chapter right after the engine did, and then the write is interrupted.
    const other = chapter + "\nWritten by another program during the save.\n";
    service.write = async function (this: unknown, ...args: unknown[]) {
      await write.apply(service, args);
      await fs.writeFile(f.file, other);
    };
    await assert.rejects(
      f.engine.manuscripts.write(f.id, { path: f.rel, version: sha(chapter), text: chapter + "\nFrom the editor.\n" }, 1),
      (e: any) => refusal("conflict", /changed again while it was being written, and was left as it is/)(e) && e.data.outcome === "left_as_is" && typeof e.data.changeId === "string",
    );
    service.write = write;
    assert.equal(await fs.readFile(f.file, "utf8"), other);
    const kept = await f.call("manuscript.proposal", { projectId: f.id, changeId: (await f.engine.manuscripts.changes.list(f.project.root)).find((c) => c.source === "manual")!.id });
    assert.equal(kept.status, "conflict");
    assert.equal(kept.acceptedVia, "hand");
    // The record kept for review is the person's own writing, not a proposal: it does not stop them saving again.
    const again = await f.call("manuscript.write", { projectId: f.id, path: f.rel, version: sha(other), text: other + "\nFrom the editor.\n" });
    assert.equal(again.written, true);
  } finally {
    service.write = write;
    await f.close();
  }
});

test("a proposal in conflict, which can still be accepted, waits on the chapter as a proposed one does", async () => {
  const f = await withChapter();
  try {
    const proposal = await f.call("manuscript.propose", {
      projectId: f.id,
      change: { reason: "tighter", evidence: [], edits: [{ path: f.rel, version: sha(chapter), before: "A first paragraph", after: "The first paragraph" }] },
    });
    // The chapter changes in the vault, so accepting the proposal finds it in conflict.
    const elsewhere = chapter + "\nA paragraph written in the vault.\n";
    await fs.writeFile(f.file, elsewhere);
    await f.call("manuscript.record", { projectId: f.id });
    await f.call("manuscript.accept", { projectId: f.id, changeId: proposal.id }).catch(() => null);
    const after = await f.call("manuscript.proposal", { projectId: f.id, changeId: proposal.id });
    assert.equal(after.status, "conflict");
    const text = elsewhere.replace("harbour", "harbour wall");
    await assert.rejects(
      f.call("manuscript.write", { projectId: f.id, path: f.rel, version: sha(elsewhere), text }),
      (e: any) => refusal("refused", /A proposal waits/)(e) && e.data.changes.includes(proposal.id),
    );
    assert.equal(await fs.readFile(f.file, "utf8"), elsewhere);
    // Once it is discarded, the person's writing is saved.
    await f.call("manuscript.discard", { projectId: f.id, changeId: proposal.id });
    assert.equal((await f.call("manuscript.write", { projectId: f.id, path: f.rel, version: sha(elsewhere), text })).written, true);
  } finally {
    await f.close();
  }
});

test("a proposal on the chapter waits whichever way its path is spelled", async () => {
  const f = await withChapter();
  try {
    const text = chapter.replace("harbour", "harbour wall");
    const dir = path.posix.dirname(f.rel);
    const base = path.posix.basename(f.rel);
    const spellings = [`./${f.rel}`, `${dir}//${base}`, `${dir}/./${base}`];
    // On a system that ignores case (APFS, NTFS by default) the same file is reached in capitals.
    const upper = f.rel.toUpperCase();
    if (await fs.stat(path.join(f.project.root, upper)).then(() => true, () => false)) spellings.push(upper);
    // And through a link inside the project.
    await fs.symlink(base, path.join(f.project.root, dir, "linked.md"));
    spellings.push(`${dir}/linked.md`);
    for (const spelling of spellings) {
      const proposal = await f.call("manuscript.propose", {
        projectId: f.id,
        change: { reason: "tighter", evidence: [], edits: [{ path: spelling, version: sha(chapter), before: "A first paragraph", after: "The first paragraph" }] },
      });
      assert.equal(proposal.status, "proposed", spelling);
      await assert.rejects(
        f.call("manuscript.write", { projectId: f.id, path: f.rel, version: sha(chapter), text }),
        (e: any) => refusal("refused", /A proposal waits/)(e) && e.data.changes.includes(proposal.id),
        spelling,
      );
      assert.equal(await fs.readFile(f.file, "utf8"), chapter, spelling);
      await f.call("manuscript.discard", { projectId: f.id, changeId: proposal.id });
    }
    // A proposal on another file does not stop the chapter being saved.
    await fs.writeFile(path.join(f.project.root, "notes.md"), "Invented notes.\n");
    await f.call("manuscript.propose", {
      projectId: f.id,
      change: { reason: "other", evidence: [], edits: [{ path: "notes.md", version: sha("Invented notes.\n"), before: "Invented", after: "Made-up" }] },
    });
    assert.equal((await f.call("manuscript.write", { projectId: f.id, path: f.rel, version: sha(chapter), text })).written, true);
  } finally {
    await f.close();
  }
});

test("a job cannot start while a person's writing is being written; it starts once the write has landed", async () => {
  const f = await withChapter();
  const service = f.engine.manuscripts.changes as any;
  const write = service.write;
  try {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let entered!: () => void;
    const inside = new Promise<void>((r) => (entered = r));
    service.write = async function (this: unknown, ...args: unknown[]) {
      entered();
      await held;
      return write.apply(service, args);
    };
    const text = chapter + "\nFrom the editor.\n";
    const saving = f.call("manuscript.write", { projectId: f.id, path: f.rel, version: sha(chapter), text });
    await inside;
    // The write has passed its check and is in the journal's hands; a job asked to start now waits for it.
    let started = false;
    const starting = f.engine.manuscripts.startJob(f.id, "job-race").then(() => (started = true));
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(started, false);
    assert.equal(f.engine.projects.jobOf(f.id), null);
    release();
    assert.equal((await saving).written, true);
    await starting;
    assert.equal(f.engine.projects.jobOf(f.id), "job-race");
    assert.equal(await fs.readFile(f.file, "utf8"), text);
    // And a write after the job started is refused.
    service.write = write;
    await assert.rejects(
      f.call("manuscript.write", { projectId: f.id, path: f.rel, version: sha(text), text: text + "More.\n" }),
      refusal("refused", /A job is running/),
    );
  } finally {
    service.write = write;
    f.engine.projects.endJob(f.id);
    await f.close();
  }
});
