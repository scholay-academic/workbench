// Projects, proposals, anchors, history and the gate. The acceptance and
// anchor tests are re-pointed from tests/desktop/workbench.test.ts
// (scholay-desktop at pre-rewrite) at the new project skeleton; the gate's are new.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { engineFixture, scriptedHost } from "../helpers.ts";
import { atomicJson, digest } from "../../packages/engine/kernel/files.ts";
import { readChapter } from "../../packages/engine/manuscript/anchors.ts";

async function withProject(name = "测试论文") {
  const f = await engineFixture("scholay-project-");
  const project = await f.call("projects.create", { name, folder: path.join(f.root, "projects", name) });
  const chapters = (await f.call("manuscript.overview", { projectId: project.id })).chapters;
  return { ...f, project, root: project.root, rel: chapters[0].path };
}

test("a new project has the fixed skeleton, one chapter in manuscript.yaml, and refuses a folder that is not empty", async () => {
  const f = await withProject("Lao Houses");
  try {
    for (const d of ["manuscript/chapters", "notes", "figures", "data", "releases", ".scholay"])
      assert.ok((await fs.stat(path.join(f.root, d))).isDirectory(), d);
    assert.equal(f.rel, "manuscript/chapters/01-introduction.md");
    const o = await f.call("manuscript.overview", { projectId: f.project.id });
    assert.equal(o.title, "Lao Houses");
    assert.equal(o.format, "markdown");
    assert.deepEqual(o.chapters.map((c: any) => [c.title, c.words]), [["Introduction", 1]]);
    assert.equal(o.versions, 0);
    await assert.rejects(f.call("projects.create", { name: "Again", folder: f.root }), /not empty/);
    // Protected paths refuse a proposal.
    const config = JSON.parse(await fs.readFile(path.join(f.root, "scholay.project.json"), "utf8"));
    // Format 3 (writing model): a genre, and the one manuscript as the main one.
    assert.equal(config.format, 3);
    assert.equal(config.genre, "general");
    assert.deepEqual(config.manuscripts, [{ id: "main", role: "main", format: "markdown", file: "manuscript/manuscript.yaml" }]);
    assert.equal(config.manuscript, undefined);
    await fs.writeFile(path.join(f.root, "releases", "final.pdf.txt"), "sealed");
    await assert.rejects(
      f.call("manuscript.propose", {
        projectId: f.project.id,
        change: { reason: "x", evidence: [], edits: [{ path: "releases/final.pdf.txt", version: digest("sealed"), before: "sealed", after: "x" }] },
      }),
      /protected/,
    );
  } finally {
    await f.close();
  }
});

test("source versions, ambiguity and multi-file rollback prevent destructive acceptance", async () => {
  const f = await withProject();
  try {
    const file = path.join(f.root, f.rel);
    await fs.writeFile(file, "# 引言\n\n这里记录研究问题。\n\n结束。\n");
    await f.call("manuscript.record", { projectId: f.project.id });
    const chapter = await f.call("manuscript.chapter", { projectId: f.project.id, path: f.rel });
    const paragraph = chapter.anchors.find((a: any) => a.kind === "paragraph" && a.text === "这里记录研究问题。");
    const input = {
      reason: "验收",
      evidence: [],
      edits: [{ path: f.rel, version: chapter.version, before: paragraph.text, after: "这里记录研究问题、资料范围与证据限制。", anchorId: paragraph.id }],
    };
    const change = await f.call("manuscript.propose", { projectId: f.project.id, change: input });
    const accepted = await f.call("manuscript.accept", { projectId: f.project.id, changeId: change.id });
    assert.equal(accepted.status, "accepted");
    const next = await f.call("manuscript.chapter", { projectId: f.project.id, path: f.rel });
    assert.equal(next.anchors.find((a: any) => a.text === input.edits[0].after)?.id, paragraph.id);

    // A proposal made against a text that has changed since is not applied.
    const stale = await f.call("manuscript.propose", {
      projectId: f.project.id,
      change: { ...input, edits: [{ ...input.edits[0], version: next.version, before: input.edits[0].after, after: "建议文本" }] },
    });
    await fs.appendFile(file, "\n外部编辑\n");
    assert.equal((await f.call("manuscript.accept", { projectId: f.project.id, changeId: stale.id })).status, "conflict");
    assert.match(await fs.readFile(file, "utf8"), /外部编辑/);

    // Two files: an interrupted write is rolled back, both stay as they were.
    await fs.writeFile(path.join(f.root, "notes", "a.md"), "first");
    await fs.writeFile(path.join(f.root, "notes", "b.md"), "second");
    const multi = await f.engine.manuscripts.changes.propose(f.root, {
      reason: "two files",
      evidence: [],
      edits: [
        { path: "notes/a.md", version: digest("first"), before: "first", after: "FIRST" },
        { path: "notes/b.md", version: digest("second"), before: "second", after: "SECOND" },
      ],
    });
    assert.equal((await f.engine.manuscripts.changes.decide(f.root, multi.id, "accept", 1)).status, "conflict");
    assert.equal(await fs.readFile(path.join(f.root, "notes", "a.md"), "utf8"), "first");
    assert.equal(await fs.readFile(path.join(f.root, "notes", "b.md"), "utf8"), "second");
    // An ambiguous original is refused.
    await fs.writeFile(path.join(f.root, "notes", "c.md"), "same\n\nsame\n");
    await assert.rejects(
      f.engine.manuscripts.changes.propose(f.root, {
        reason: "ambiguous",
        evidence: [],
        edits: [{ path: "notes/c.md", version: digest("same\n\nsame\n"), before: "same", after: "x" }],
      }),
      /located uniquely/,
    );
  } finally {
    await f.close();
  }
});

test("anchors survive insertion and phrase edits; changed, split or duplicated paragraphs are not guessed", async () => {
  const f = await withProject("Anchors");
  try {
    const file = path.join(f.root, f.rel);
    await fs.writeFile(file, "First.\n\nUnique.\n\nLast.\n");
    const old = await readChapter(f.root, f.rel);
    const id = old.anchors.find((a) => a.text === "Unique.")!.id;
    await fs.writeFile(file, "Inserted.\n\nFirst.\n\nUnique.\n\nLast.\n");
    assert.equal((await readChapter(f.root, f.rel)).anchors.find((a) => a.text === "Unique.")?.id, id);
    await fs.writeFile(file, "Inserted.\n\nFirst.\n\nChanged.\n\nLast.\n");
    assert.equal((await readChapter(f.root, f.rel)).anchors.find((a) => a.id === id)?.state, "unresolved");

    await fs.writeFile(file, "First.\n\nA paragraph with a phrase.\n\nLast.\n");
    await f.call("manuscript.record", { projectId: f.project.id });
    const before = await readChapter(f.root, f.rel);
    const paragraph = before.anchors.find((a) => a.text === "A paragraph with a phrase." && a.state === "located")!;
    const change = await f.call("manuscript.propose", {
      projectId: f.project.id,
      change: { reason: "phrase", evidence: [], edits: [{ path: f.rel, version: before.version, before: "a phrase", after: "an accepted phrase" }] },
    });
    // The record as proposed, put back below as if the acceptance had not been recorded.
    const proposed = await f.call("manuscript.proposal", { projectId: f.project.id, changeId: change.id });
    await f.call("manuscript.accept", { projectId: f.project.id, changeId: change.id });
    let current = await readChapter(f.root, f.rel);
    assert.equal(current.anchors.find((a) => a.text === "A paragraph with an accepted phrase.")?.id, paragraph.id);
    // The source is durable even when the anchor index was lost: recovery maps it again.
    await atomicJson(path.join(f.root, `.scholay/anchors/${digest(f.rel)}.json`), before.anchors);
    await atomicJson(path.join(f.root, `.scholay/changes/${change.id}.json`), proposed);
    await f.engine.manuscripts.changes.recover(f.root);
    current = await readChapter(f.root, f.rel);
    assert.equal(current.anchors.find((a) => a.text === "A paragraph with an accepted phrase.")?.id, paragraph.id);
    // A split is not given the old identity.
    const split = await f.call("manuscript.propose", {
      projectId: f.project.id,
      change: { reason: "split", evidence: [], edits: [{ path: f.rel, version: current.version, before: "with an accepted", after: "with\n\nan accepted" }] },
    });
    await f.call("manuscript.accept", { projectId: f.project.id, changeId: split.id });
    assert.equal((await readChapter(f.root, f.rel)).anchors.find((a) => a.id === paragraph.id)?.state, "unresolved");
    // New duplicates never take an old anchor.
    await fs.writeFile(file, "Solo.\n\nOther.\n");
    const solo = (await readChapter(f.root, f.rel)).anchors.find((a) => a.text === "Solo.")!;
    await fs.writeFile(file, "Solo.\n\nSolo.\n");
    assert.equal((await readChapter(f.root, f.rel)).anchors.find((a) => a.id === solo.id)?.state, "unresolved");
  } finally {
    await f.close();
  }
});

test("writing by hand becomes a version at the next fixed point; the history and each version's text read from the records", async () => {
  const f = await withProject("Hand");
  try {
    const file = path.join(f.root, f.rel);
    const id = f.project.id;
    await fs.writeFile(file, "# Introduction\n\nThe village lies on the river.\n");
    // Nothing happens until a fixed point.
    assert.equal((await f.call("manuscript.overview", { projectId: id })).versions, 0);
    const first = await f.call("manuscript.record", { projectId: id });
    assert.equal(first.adopted.acceptedVia, "hand");
    assert.equal(first.adopted.source, "outside");
    await fs.writeFile(file, "# Introduction\n\nThe village lies on the river bank.\n");
    // Accepting a proposal is a fixed point too: the hand edit is taken in first, then the proposal.
    const v = digest("# Introduction\n\nThe village lies on the river bank.\n");
    const change = await f.call("manuscript.propose", {
      projectId: id,
      change: { reason: "add", evidence: [], edits: [{ path: f.rel, version: v, before: "river bank.", after: "river bank, facing west." }] },
    });
    await f.call("manuscript.accept", { projectId: id, changeId: change.id });
    const rows = await f.call("manuscript.history", { projectId: id });
    assert.deepEqual(rows.map((r: any) => [r.kind, r.version, r.change?.acceptedVia ?? null]), [
      ["change", 3, "app"],
      ["change", 2, "hand"],
      ["change", 1, "hand"],
      ["start", 0, null],
    ]);
    assert.equal(rows[0].current, true);
    const v1 = await f.call("manuscript.versionText", { projectId: id, rowId: rows[2].id, path: f.rel });
    assert.equal(v1.text, "# Introduction\n\nThe village lies on the river.\n");
    assert.equal(v1.origin, "record");
    const v0 = await f.call("manuscript.versionText", { projectId: id, rowId: "start", path: f.rel });
    assert.equal(v0.text, "# Introduction\n\n");
    // An open proposal is on top and reads as the file with it applied.
    const open = await f.call("manuscript.propose", {
      projectId: id,
      change: { reason: "more", evidence: [], edits: [{ path: f.rel, version: digest(await fs.readFile(file, "utf8")), before: "facing west.", after: "facing west, on posts." }] },
    });
    const top = (await f.call("manuscript.history", { projectId: id }))[0];
    assert.deepEqual([top.kind, top.version, top.changeId], ["change", null, open.id]);
    assert.match((await f.call("manuscript.versionText", { projectId: id, rowId: top.id, path: f.rel })).text, /on posts/);
    await f.call("manuscript.discard", { projectId: id, changeId: open.id });
    assert.equal((await f.call("manuscript.history", { projectId: id })).length, 4);
    // A chapter added by hand to manuscript.yaml and written comes in as a new file.
    await fs.writeFile(path.join(f.root, "manuscript/chapters/02-houses.md"), "# Houses\n\nOn posts.\n");
    const yaml = path.join(f.root, "manuscript/manuscript.yaml");
    await fs.writeFile(yaml, (await fs.readFile(yaml, "utf8")).replace("chapters:\n  - chapters/01-introduction.md", "chapters:\n  - chapters/01-introduction.md\n  - chapters/02-houses.md"));
    const added = await f.call("manuscript.record", { projectId: id });
    assert.deepEqual(added.adopted.edits.map((e: any) => [e.path, !!e.create]).sort(), [
      ["manuscript/chapters/02-houses.md", true],
      ["manuscript/manuscript.yaml", false],
    ]);
    assert.deepEqual((await f.call("manuscript.overview", { projectId: id })).chapters.map((c: any) => c.title), ["Introduction", "Houses"]);
    // Taken out of the list and moved away by hand, the chapter is recorded as removed, so the history stops comparing it.
    const housesText = await fs.readFile(path.join(f.root, "manuscript/chapters/02-houses.md"), "utf8");
    // The gate may never have recorded the file (a project older than the gate's records): the history's digest stands in.
    const gatePath = path.join(f.root, ".scholay/gate.json");
    const gate = JSON.parse(await fs.readFile(gatePath, "utf8"));
    delete gate.files["manuscript/chapters/02-houses.md"];
    await fs.writeFile(gatePath, JSON.stringify(gate));
    await fs.writeFile(yaml, (await fs.readFile(yaml, "utf8")).replace("\n  - chapters/02-houses.md", ""));
    await fs.mkdir(path.join(f.root, "notes/archive"), { recursive: true });
    await fs.rename(path.join(f.root, "manuscript/chapters/02-houses.md"), path.join(f.root, "notes/archive/02-houses.md"));
    const removed = await f.call("manuscript.record", { projectId: id });
    assert.deepEqual(removed.adopted.edits.map((e: any) => [e.path, e.after === "", !!e.whole]).sort(), [
      ["manuscript/chapters/02-houses.md", true, true],
      ["manuscript/manuscript.yaml", false, false],
    ]);
    const after = await f.call("manuscript.overview", { projectId: id });
    assert.deepEqual([after.outsideNow, after.outsidePaths], [false, []]);
    const history = await f.call("manuscript.history", { projectId: id });
    assert.equal(history[0].kind, "change");
    assert.equal((await f.call("manuscript.versionText", { projectId: id, rowId: history[1].id, path: "manuscript/chapters/02-houses.md" })).text, housesText);
    // Once taken in, the removal is not found again.
    assert.equal((await f.call("manuscript.record", { projectId: id })).adopted, null);
  } finally {
    await f.close();
  }
});

test("a file changed during a job is held; acceptances wait; it can be kept as a version or undone", async () => {
  const f = await withProject("Gate");
  try {
    const id = f.project.id;
    const file = path.join(f.root, f.rel);
    await fs.writeFile(file, "# Introduction\n\nRecorded text.\n");
    await f.call("manuscript.record", { projectId: id });
    f.engine.projects.startJob(id, "job-1");
    await fs.writeFile(file, "# Introduction\n\nWritten from the shell during the job.\n");
    const r = await f.call("manuscript.record", { projectId: id });
    assert.equal(r.adopted, null);
    assert.equal(r.held.length, 1);
    assert.equal(r.held[0].jobId, "job-1");
    f.engine.projects.endJob(id);
    // While it is held, no proposal is accepted.
    const change = await f.call("manuscript.propose", {
      projectId: id,
      change: { reason: "x", evidence: [], edits: [{ path: f.rel, version: digest(await fs.readFile(file, "utf8")), before: "the shell", after: "a shell" }] },
    });
    await assert.rejects(f.call("manuscript.accept", { projectId: id, changeId: change.id }), /waiting for your decision/);
    // Undo puts the recorded text back and keeps the outside text beside the records.
    const undone = await f.call("gate.undo", { projectId: id, heldId: r.held[0].id });
    assert.equal(await fs.readFile(file, "utf8"), "# Introduction\n\nRecorded text.\n");
    assert.equal(await fs.readFile(path.join(f.root, ".scholay/texts", undone.savedAs), "utf8"), "# Introduction\n\nWritten from the shell during the job.\n");
    assert.equal((await f.call("manuscript.overview", { projectId: id })).held.length, 0);
    // Again, and this time it is kept: a version recorded as made during that job.
    f.engine.projects.startJob(id, "job-2");
    await fs.writeFile(file, "# Introduction\n\nKept this time.\n");
    const again = await f.call("manuscript.record", { projectId: id });
    f.engine.projects.endJob(id);
    const kept = await f.call("gate.keep", { projectId: id, heldId: again.held[0].id });
    assert.equal(kept.duringJob, "job-2");
    assert.equal(kept.acceptedVia, "hand");
    assert.equal((await f.call("manuscript.overview", { projectId: id })).held.length, 0);
    // A protected file changed at any time is held, and undo is refused: there is no copy.
    await fs.writeFile(path.join(f.root, "releases", "r.txt"), "sealed");
    await f.call("manuscript.record", { projectId: id });
    await fs.writeFile(path.join(f.root, "releases", "r.txt"), "tampered");
    const prot = await f.call("manuscript.record", { projectId: id });
    assert.equal(prot.held[0].protected, true);
    await assert.rejects(f.call("gate.undo", { projectId: id, heldId: prot.held[0].id }), /put it back yourself/);
    // An assistant cannot keep or undo a held change.
    await assert.rejects(
      f.engine.catalogue.call("gate.keep", { projectId: id, heldId: prot.held[0].id }, { engine: f.engine, host: scriptedHost().host, caller: "agent" }),
      /not available to an assistant/,
    );
  } finally {
    await f.close();
  }
});

test("a proposal that can no longer be applied is told apart from one that waits, and is not counted as waiting", async () => {
  const f = await withProject("Stale");
  try {
    const file = path.join(f.root, f.rel);
    // A first version, so that what is written by hand afterwards is seen.
    await fs.appendFile(file, "\nThe first paragraph.\n");
    await f.call("manuscript.record", { projectId: f.project.id });
    const text = await fs.readFile(file, "utf8");
    const propose = (before: string, after: string, version: string) =>
      f.call("manuscript.propose", { projectId: f.project.id, change: { title: after, reason: "x", evidence: [], edits: [{ path: f.rel, version, before, after }] } });
    const first = await propose("# Introduction", "# Opening", digest(text));
    let o = await f.call("manuscript.overview", { projectId: f.project.id });
    assert.deepEqual([o.proposals, o.staleProposals], [1, 0]);

    // The chapter is written by hand and recorded: the proposal was made against the text before.
    await fs.writeFile(file, text + "\nA paragraph written by hand.\n");
    o = await f.call("manuscript.overview", { projectId: f.project.id });
    assert.deepEqual(o.outsidePaths, [f.rel], "changed by hand, not recorded yet");
    await f.call("manuscript.record", { projectId: f.project.id });
    o = await f.call("manuscript.overview", { projectId: f.project.id });
    assert.deepEqual([o.proposals, o.staleProposals, o.outsidePaths], [0, 1, []]);
    const row = (await f.call("manuscript.history", { projectId: f.project.id })).find((r: any) => r.changeId === first.id);
    assert.match(row.stale, /source changed/);
    assert.equal(row.change.title, "# Opening");

    // One made against the text now waits; the card counts only that one.
    await propose("A paragraph written by hand.", "A paragraph, reworded.", digest(await fs.readFile(file, "utf8")));
    o = await f.call("manuscript.overview", { projectId: f.project.id });
    assert.deepEqual([o.proposals, o.staleProposals], [1, 1]);
    assert.equal((await f.call("projects.cards", {})).find((c: any) => c.id === f.project.id).proposals, 1);
  } finally {
    await f.close();
  }
});

test("a new chapter is added at the end as one recorded version; a manuscript typeset in its own LaTeX refuses it", async () => {
  const f = await withProject("Chapters");
  try {
    const before = await f.call("manuscript.overview", { projectId: f.project.id });
    const added = await f.call("manuscript.addChapter", { projectId: f.project.id, title: "第二章 田野调查" });
    assert.equal(added.path, "manuscript/chapters/02-chapter.md");
    assert.equal(await fs.readFile(path.join(f.root, added.path), "utf8"), "# 第二章 田野调查\n\n");
    const o = await f.call("manuscript.overview", { projectId: f.project.id });
    assert.deepEqual(o.chapters.map((c: any) => c.title), ["Introduction", "第二章 田野调查"]);
    assert.equal(o.versions, before.versions + 1);
    const latin = await f.call("manuscript.addChapter", { projectId: f.project.id, title: "Field notes" });
    assert.equal(latin.path, "manuscript/chapters/03-field-notes.md");

    const yamlFile = path.join(f.root, "manuscript", "manuscript.yaml");
    await fs.appendFile(yamlFile, "typesetting:\n  entry: thesis.tex\n  inputs: {}\n");
    await f.call("manuscript.record", { projectId: f.project.id });
    await assert.rejects(f.call("manuscript.addChapter", { projectId: f.project.id, title: "Another" }), /own LaTeX/);
  } finally {
    await f.close();
  }
});

test("the left sidebar's summary: the card's numbers, chapters with their words and hand changes, comments and outputs", async () => {
  const f = await withProject("Summary");
  try {
    await fs.appendFile(path.join(f.root, f.rel), "\nThe first paragraph.\n");
    await f.call("manuscript.record", { projectId: f.project.id });
    let s = await f.call("project.summary", { projectId: f.project.id });
    assert.deepEqual(s.chapters.map((c: any) => [c.title, c.changed]), [["Introduction", false]]);
    assert.deepEqual([s.cited, s.missing, s.datasets, s.proposals, s.staleProposals], [0, 0, 0, 0, 0]);
    assert.deepEqual(s.comments, { total: 0, open: 0 });
    assert.deepEqual(s.outputs, []);
    await fs.appendFile(path.join(f.root, f.rel), "\nAs shown before [@nobody2020, p. 3].\n");
    s = await f.call("project.summary", { projectId: f.project.id });
    assert.deepEqual(s.chapters.map((c: any) => c.changed), [true]);
    assert.deepEqual([s.cited, s.missing], [1, 1]);
  } finally {
    await f.close();
  }
});

test("the whole text for reading: citations numbered by work across chapters, and the works cited once each at the end", async () => {
  const f = await withProject("Reading");
  try {
    await fs.writeFile(path.join(f.root, f.rel), "# Introduction\n\nOne [@b2020]. Two [@a2019; @b2020, p. 3].\n");
    await fs.writeFile(path.join(f.root, "manuscript/chapters/02-houses.md"), "# Houses\n\nThree [@c2021]. Four [@a2019].\n");
    const yaml = path.join(f.root, "manuscript/manuscript.yaml");
    await fs.writeFile(yaml, (await fs.readFile(yaml, "utf8")).replace("chapters:\n  - chapters/01-introduction.md", "chapters:\n  - chapters/01-introduction.md\n  - chapters/02-houses.md"));
    const r = await f.call("manuscript.reading", { projectId: f.project.id });
    assert.equal(r.format, "markdown");
    assert.deepEqual(r.chapters.map((c: any) => c.notes.map((n: any) => [n.n, n.key])), [[[1, "b2020"], [2, "a2019"], [1, "b2020"]], [[3, "c2021"], [2, "a2019"]]]);
    assert.deepEqual(r.works.map((w: any) => [w.n, w.key, w.found]), [[1, "b2020", false], [2, "a2019", false], [3, "c2021", false]]);
    assert.match(r.chapters[1].markdown, /Three <sup class="scholay-note" data-i="0" data-n="3" data-key="c2021">3<\/sup>\./);
  } finally {
    await f.close();
  }
});
