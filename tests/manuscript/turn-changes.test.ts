// The assistant's change set (design, 4): a turn's writes gathered as one
// proposal, read back while the turn runs, and accepted or rejected by the
// set, the file or the hunk; only what is accepted is written, as a version.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { engineFixture } from "../helpers.ts";

const chapter = "# Introduction\n\nThe first paragraph.\n\nThe second paragraph.\n\nThe third paragraph.\n";

async function withTurn() {
  const f = await engineFixture("scholay-turn-changes-");
  const project = await f.call("projects.create", { name: "Changes", folder: path.join(f.root, "projects", "Changes") });
  const rel = (await f.call("manuscript.overview", { projectId: project.id })).chapters[0].path;
  const file = path.join(project.root, rel);
  await fs.writeFile(file, chapter);
  await f.call("manuscript.record", { projectId: project.id });
  // A turn of the assistant, as the assistant marks one.
  await f.engine.manuscripts.fixedPoint(project.id);
  f.engine.projects.startJob(project.id, "job-1");
  const id = project.id;
  return { ...f, project, id, rel, file, end: () => f.engine.projects.endJob(id) };
}

test("a turn's writes gather in one change set; its reads show them; the project is not written", async () => {
  const f = await withTurn();
  try {
    const first = await f.call("files.write", { projectId: f.id, path: f.rel, text: chapter.replace("first", "first, rewritten,") });
    await f.call("files.edit", { projectId: f.id, path: f.rel, old: "The third paragraph.", new: "The third paragraph, extended." });
    const note = await f.call("files.write", { projectId: f.id, path: "notes/plan.md", text: "- a plan\n" });
    assert.equal(note.id, first.id);
    assert.equal(note.files, 2);
    const read = await f.call("files.read", { projectId: f.id, path: f.rel });
    assert.equal(read.staged, true);
    assert.match(read.text, /first, rewritten,[\s\S]*third paragraph, extended/);
    assert.equal(await fs.readFile(f.file, "utf8"), chapter);
    await assert.rejects(fs.stat(path.join(f.project.root, "notes/plan.md")));
    // The assistant's exact edits go into the same set, against the text the turn has.
    const version = (await f.call("manuscript.chapter", { projectId: f.id, path: f.rel })).version;
    const proposed = await f.engine.manuscripts.propose(f.id, { reason: "asked", evidence: [], edits: [{ path: f.rel, version, before: "The second paragraph.", after: "The second paragraph, too." }] }, "ai");
    assert.equal(proposed.id, first.id);
    assert.equal(await f.engine.manuscripts.turnChange(f.id, "job-1"), first.id);
    const review = await f.call("changes.review", { projectId: f.id, changeId: first.id });
    assert.deepEqual(review.files.map((x: any) => [x.path, x.create, x.hunks.length, x.changedSince, x.outdated]), [
      [f.rel, false, 3, false, null],
      ["notes/plan.md", true, 1, false, null],
    ]);
    // Writing a file back as it was takes it out of the set.
    await f.call("files.write", { projectId: f.id, path: "notes/plan.md", text: "" });
    assert.equal((await f.call("changes.review", { projectId: f.id, changeId: first.id })).files.length, 1);
  } finally {
    f.end();
    await f.close();
  }
});

test("by the hunk: one accepted, one rejected, the rest left open; each acceptance is a version", async () => {
  const f = await withTurn();
  try {
    const set = await f.call("files.write", { projectId: f.id, path: f.rel, text: chapter.replace("first", "FIRST").replace("third", "THIRD") });
    await f.call("files.write", { projectId: f.id, path: "notes/plan.md", text: "- a plan\n" });
    f.end();
    const hunks = (await f.call("changes.review", { projectId: f.id, changeId: set.id })).files[0].hunks;
    assert.deepEqual(hunks.map((h: any) => h.added), [["The FIRST paragraph."], ["The THIRD paragraph."]]);
    const accepted = await f.call("changes.accept", { projectId: f.id, changeId: set.id, files: [{ path: f.rel, hunks: [0] }] });
    assert.ok(accepted.accepted);
    assert.equal(accepted.left, set.id);
    assert.equal(await fs.readFile(f.file, "utf8"), chapter.replace("first", "FIRST"));
    // What is left of the chapter: its other hunk, on the text as accepted.
    let left = await f.call("changes.review", { projectId: f.id, changeId: set.id });
    assert.deepEqual(left.files.map((x: any) => [x.path, x.hunks.length, x.changedSince]), [[f.rel, 1, false], ["notes/plan.md", 1, false]]);
    await f.call("changes.reject", { projectId: f.id, changeId: set.id, files: [{ path: f.rel, hunks: [0] }] });
    left = await f.call("changes.review", { projectId: f.id, changeId: set.id });
    assert.deepEqual(left.files.map((x: any) => x.path), ["notes/plan.md"]);
    const rest = await f.call("changes.accept", { projectId: f.id, changeId: set.id });
    assert.equal(rest.left, null);
    assert.equal(await fs.readFile(path.join(f.project.root, "notes/plan.md"), "utf8"), "- a plan\n");
    assert.equal(await fs.readFile(f.file, "utf8"), chapter.replace("first", "FIRST"));
    const versions = (await f.call("manuscript.history", { projectId: f.id })).filter((r: any) => r.change?.status === "accepted" && r.change.source === "ai");
    assert.equal(versions.length, 2);
  } finally {
    await f.close();
  }
});

test("a file changed since: placed in the file as it stands, or outdated where its own lines changed", async () => {
  const f = await withTurn();
  try {
    const set = await f.call("files.write", { projectId: f.id, path: f.rel, text: chapter.replace("third", "THIRD") });
    f.end();
    // The person rewrites the first paragraph meanwhile: the assistant's hunk still finds its place.
    await fs.writeFile(f.file, chapter.replace("first", "first, by hand,"));
    let review = await f.call("changes.review", { projectId: f.id, changeId: set.id });
    assert.deepEqual([review.files[0].changedSince, review.files[0].outdated], [true, null]);
    await f.call("changes.accept", { projectId: f.id, changeId: set.id });
    assert.equal(await fs.readFile(f.file, "utf8"), chapter.replace("first", "first, by hand,").replace("third", "THIRD"));
    // The person rewrites the very paragraph the assistant changed: it no longer applies, and nothing is written.
    f.engine.projects.startJob(f.id, "job-2");
    const second = await f.call("files.write", { projectId: f.id, path: f.rel, text: (await fs.readFile(f.file, "utf8")).replace("second", "SECOND") });
    f.engine.projects.endJob(f.id);
    const before = (await fs.readFile(f.file, "utf8")).replace("second", "second, by hand,");
    await fs.writeFile(f.file, before);
    review = await f.call("changes.review", { projectId: f.id, changeId: second.id });
    assert.equal(review.files[0].outdated, "moved");
    await assert.rejects(f.call("changes.accept", { projectId: f.id, changeId: second.id }), /no longer find their place|changed/);
    assert.equal(await fs.readFile(f.file, "utf8"), before);
  } finally {
    await f.close();
  }
});

test("outside a turn a write is refused; a protected or a binary file is never taken in", async () => {
  const f = await withTurn();
  try {
    await assert.rejects(f.call("files.write", { projectId: f.id, path: "scholay.project.json", text: "{}" }), /protected/);
    await assert.rejects(f.call("files.write", { projectId: f.id, path: "figures/a.png", text: "x" }), /text files/);
    await assert.rejects(f.call("files.edit", { projectId: f.id, path: f.rel, old: "nowhere", new: "x" }), /not found once/);
    f.end();
    await assert.rejects(f.call("files.write", { projectId: f.id, path: "notes/plan.md", text: "x" }), /No turn of the assistant is running/);
    const read = await f.call("files.read", { projectId: f.id, path: f.rel });
    assert.deepEqual([read.staged, read.text], [false, chapter]);
  } finally {
    await f.close();
  }
});

test("a hunk rewritten before deciding: only after the turn, against the text as reviewed; then accepted as rewritten", async () => {
  const f = await withTurn();
  try {
    const set = await f.call("files.write", { projectId: f.id, path: f.rel, text: chapter.replace("first", "FIRST").replace("third", "THIRD") });
    await f.call("files.write", { projectId: f.id, path: "notes/plan.md", text: "- a plan\n" });
    let review = await f.call("changes.review", { projectId: f.id, changeId: set.id });
    assert.equal(review.running, true);
    const file = review.files[0];
    const amend = (hunk: number, text: string, version = file.version, path = f.rel) => f.call("changes.revise", { projectId: f.id, changeId: set.id, path, version, hunk, text });
    await assert.rejects(amend(1, "x"), /still running/);
    f.end();
    review = await f.call("changes.review", { projectId: f.id, changeId: set.id });
    assert.equal(review.running, false);
    // The second hunk rewritten; the first is kept as the assistant wrote it; the file is not touched.
    assert.equal((await amend(1, "The third paragraph, as I would put it.\nAnd a line more.")).left, set.id);
    assert.equal(await fs.readFile(f.file, "utf8"), chapter);
    review = await f.call("changes.review", { projectId: f.id, changeId: set.id });
    assert.deepEqual(review.files[0].hunks.map((h: any) => h.added), [["The FIRST paragraph."], ["The third paragraph, as I would put it.", "And a line more."]]);
    // Numbered on the text as it was shown: an old version is refused, and so is a hunk that is not there.
    await assert.rejects(amend(0, "x"), /moved on/);
    await assert.rejects(amend(5, "x", review.files[0].version), /no such change/);
    // A hunk written back as the base was leaves the file's other hunk; emptied, a new file leaves the set.
    await amend(0, "The first paragraph.", review.files[0].version);
    const note = (await f.call("changes.review", { projectId: f.id, changeId: set.id })).files[1];
    await amend(0, "", note.version, "notes/plan.md");
    review = await f.call("changes.review", { projectId: f.id, changeId: set.id });
    assert.deepEqual(review.files.map((x: any) => [x.path, x.hunks.length]), [[f.rel, 1]]);
    const done = await f.call("changes.accept", { projectId: f.id, changeId: set.id });
    assert.equal(done.left, null);
    assert.equal(await fs.readFile(f.file, "utf8"), chapter.replace("The third paragraph.", "The third paragraph, as I would put it.\nAnd a line more."));
    // The version says the assistant's text was rewritten in the interface before it was accepted.
    const versions = (await f.call("manuscript.history", { projectId: f.id })).filter((r: any) => r.change?.status === "accepted" && r.change.source === "ai");
    assert.deepEqual(versions.map((r: any) => r.change.amendedVia), ["app"]);
  } finally {
    await f.close();
  }
});

test("a hunk removed outright: an emptied hunk adds no line", async () => {
  const f = await withTurn();
  try {
    const set = await f.call("files.write", { projectId: f.id, path: f.rel, text: chapter.replace("The second paragraph.", "The second paragraph.\n\nA paragraph added.") });
    f.end();
    const file = (await f.call("changes.review", { projectId: f.id, changeId: set.id })).files[0];
    assert.equal(file.hunks.length, 1);
    // Clearing the added lines brings the file back to its base: the set has nothing left and is gone.
    assert.equal((await f.call("changes.revise", { projectId: f.id, changeId: set.id, path: f.rel, version: file.version, hunk: 0, text: "" })).left, null);
    await assert.rejects(f.call("changes.accept", { projectId: f.id, changeId: set.id }), /already been handled/);
  } finally {
    await f.close();
  }
});
