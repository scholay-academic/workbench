// The writing model (docs/design/writing-model.md; docs/milestones/r9.md):
// genres as profile files, the configuration's format 3, several
// manuscripts, parts and purposes.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { engineFixture } from "../helpers.ts";
import { normalizeConfig, storedConfig } from "../../packages/engine/projects/config.ts";
import { manuscriptParts, partsForPurpose } from "../../packages/core/genres.ts";

const v2 = { format: 2, id: "p1", name: "Old", createdAt: 1, manuscript: { format: "latex", file: "manuscript/manuscript.yaml" }, protectedPaths: ["a.tex"] };

test("a format 2 configuration is read as format 3, its genre from the card's kind, and written without the derived manuscript", () => {
  const c = normalizeConfig(v2, "thesis");
  assert.equal(c.format, 3);
  assert.equal(c.genre, "thesis");
  assert.deepEqual(c.manuscripts, [{ id: "main", role: "main", format: "latex", file: "manuscript/manuscript.yaml" }]);
  assert.deepEqual(c.manuscript, { format: "latex", file: "manuscript/manuscript.yaml" });
  assert.equal(normalizeConfig(v2, "analysis").genre, "paper");
  assert.equal(normalizeConfig(v2, undefined).genre, "paper");
  const stored = storedConfig(c);
  assert.equal("manuscript" in stored, false);
  assert.deepEqual(stored.protectedPaths, ["a.tex"]);
  // Exactly one main manuscript, and no two with one id.
  const two = { ...stored, manuscripts: [...stored.manuscripts, { id: "b", role: "main", format: "markdown", file: "b.yaml" }] };
  assert.throws(() => normalizeConfig(two), /exactly one main/);
  const same = { ...stored, manuscripts: [...stored.manuscripts, { id: "main", role: "companion", format: "file", file: "x.pptx" }] };
  assert.throws(() => normalizeConfig(same), /same id/);
});

test("parts are the chapters unless a manuscript lists parts with roles; a purpose takes the parts of its roles in order", () => {
  assert.deepEqual(manuscriptParts({ chapters: ["a.md", "b.md"] }), [
    { file: "a.md", role: "chapter" },
    { file: "b.md", role: "chapter" },
  ]);
  const parts = manuscriptParts({ chapters: [], parts: [{ file: "c.md", role: "claims" }, { file: "d.md", role: "description" }, { file: "e.md", role: "abstract" }] });
  assert.deepEqual(partsForPurpose(parts, { parts: ["abstract", "claims"] }).map((p) => p.file), ["c.md", "e.md"]);
  assert.equal(partsForPurpose(parts, {}).length, 3);
});

test("the four genres ship as profiles; a project's purposes are its genre's until it lists its own in purposes.yaml, a recorded file", async () => {
  const f = await engineFixture("scholay-genres-");
  try {
    const genres = await f.call("genres.list");
    assert.deepEqual(genres.map((g: any) => g.id).sort(), ["general", "paper", "patent", "thesis"]);
    assert.equal(genres.find((g: any) => g.id === "patent").manuscripts[0].ordered, false);

    const p = await f.call("projects.create", { name: "Houses", folder: path.join(f.root, "projects", "Houses"), genre: "thesis" });
    let purposes = await f.call("purposes.list", { projectId: p.id });
    assert.equal(purposes.genre, "thesis");
    assert.equal(purposes.source, "profile");
    assert.deepEqual(purposes.purposes.map((x: any) => x.name), ["PDF", "Editable copy", "Web page", "Slides"]);

    // Choosing a kind on the card writes the genre into the configuration; the gate does not hold Scholay's own write.
    await f.call("projects.setKind", { projectId: p.id, kind: "paper" });
    const config = JSON.parse(await fs.readFile(path.join(p.root, "scholay.project.json"), "utf8"));
    assert.equal(config.genre, "paper");
    const held = await f.call("manuscript.record", { projectId: p.id });
    assert.equal(held.held.length, 0);
    // A format 2 configuration is written as format 3 when a kind is chosen, keeping every other field.
    const v2config = { format: 2, id: config.id, name: config.name, createdAt: config.createdAt, manuscript: { format: "markdown", file: "manuscript/manuscript.yaml" }, protectedPaths: ["manuscript/chapters/01-introduction.md"] };
    await fs.writeFile(path.join(p.root, "scholay.project.json"), JSON.stringify(v2config));
    await f.call("manuscript.record", { projectId: p.id });
    await f.call("projects.setKind", { projectId: p.id, kind: "thesis" });
    const upgraded = JSON.parse(await fs.readFile(path.join(p.root, "scholay.project.json"), "utf8"));
    assert.deepEqual([upgraded.format, upgraded.genre, upgraded.manuscripts[0].role, upgraded.protectedPaths, "manuscript" in upgraded], [3, "thesis", "main", ["manuscript/chapters/01-introduction.md"], false]);
    assert.equal((await f.call("manuscript.record", { projectId: p.id })).held.length, 0);

    // The project's own purposes: a file of the manuscript, so writing it by hand becomes a version.
    await fs.writeFile(path.join(p.root, "purposes.yaml"), "purposes:\n  - { id: supervisor, name: For the supervisor, formats: [word], template: scholay-paper@2 }\n");
    purposes = await f.call("purposes.list", { projectId: p.id });
    assert.equal(purposes.source, "project");
    assert.deepEqual(purposes.purposes.map((x: any) => [x.id, x.template]), [["supervisor", "scholay-paper@2"]]);
    const recorded = await f.call("manuscript.record", { projectId: p.id });
    assert.equal(recorded.held.length, 0);
    const history = await f.call("manuscript.history", { projectId: p.id });
    assert.ok(history.some((r: any) => r.kind === "change" && r.version !== null && (r.paths ?? r.change?.paths ?? []).includes("purposes.yaml")));

    // A purpose naming a manuscript or a part the project cannot have is refused when the purposes are read.
    await fs.writeFile(path.join(p.root, "purposes.yaml"), "purposes:\n  - { id: x, name: X, manuscript: slides, formats: [pdf] }\n");
    await assert.rejects(f.call("purposes.list", { projectId: p.id }), /names a manuscript the project does not have/);
    await fs.writeFile(path.join(p.root, "purposes.yaml"), "purposes:\n  - { id: x, name: X, parts: [claims], formats: [pdf] }\n");
    await assert.rejects(f.call("purposes.list", { projectId: p.id }), /parts its genre does not have/);
    await fs.writeFile(path.join(p.root, "purposes.yaml"), "purposes: [}\n");
    await assert.rejects(f.call("purposes.list", { projectId: p.id }), /purposes.yaml cannot be read/);
  } finally {
    await f.close();
  }
});

test("a companion manuscript is added as one recorded version and anchored to the latest; a file companion is watched by its digest", async () => {
  const f = await engineFixture("scholay-companions-");
  try {
    const p = await f.call("projects.create", { name: "Houses", folder: path.join(f.root, "projects", "Houses"), genre: "thesis" });
    await fs.writeFile(path.join(p.root, "manuscript/chapters/01-introduction.md"), "# Introduction\n\nHouses stand on posts.\n");
    await f.call("manuscript.record", { projectId: p.id });
    const slides = await f.call("manuscripts.add", { projectId: p.id, title: "Group meeting 4 December", format: "markdown" });
    assert.equal(slides.id, "group-meeting-4-december");
    assert.equal(slides.role, "companion");
    // Anchored to the latest version once it exists: its own first version, which holds the thesis as it stood.
    const latest = (await f.call("manuscript.history", { projectId: p.id })).find((r: any) => r.kind === "change" && r.version !== null);
    assert.ok((latest.change?.paths ?? []).some((x: string) => x.startsWith("manuscript/companions/group-meeting-4-december/")));
    assert.equal(slides.anchor.row, latest.id);
    assert.equal(await fs.readFile(path.join(p.root, "manuscript/companions/group-meeting-4-december/01-group-meeting-4-december.md"), "utf8"), "# Group meeting 4 December\n\n");
    const list = await f.call("manuscripts.list", { projectId: p.id });
    assert.deepEqual(list.map((m: any) => [m.id, m.role, m.parts]), [["main", "main", 1], ["group-meeting-4-december", "companion", 1]]);
    // The main manuscript is unchanged, and its overview still lists only its own chapters.
    const overview = await f.call("manuscript.overview", { projectId: p.id });
    assert.deepEqual(overview.chapters.map((c: any) => c.path), ["manuscript/chapters/01-introduction.md"]);

    // What the person writes in the companion becomes a version, as in the main manuscript.
    const part = path.join(p.root, "manuscript/companions/group-meeting-4-december/01-group-meeting-4-december.md");
    await fs.writeFile(part, "# Group meeting 4 December\n\n## Since last time\n\nTwo villages visited.\n");
    const r = await f.call("manuscript.record", { projectId: p.id });
    assert.equal(r.held.length, 0);
    const rows = await f.call("manuscript.history", { projectId: p.id });
    assert.ok(rows.some((row: any) => row.version !== null && (row.paths ?? row.change?.paths ?? []).includes("manuscript/companions/group-meeting-4-december/01-group-meeting-4-december.md")));

    // A deck made in PowerPoint, already in the project, as a file manuscript.
    await fs.mkdir(path.join(p.root, "notes"), { recursive: true });
    await fs.writeFile(path.join(p.root, "notes/meeting.pptx"), "deck bytes");
    const deck = await f.call("manuscripts.add", { projectId: p.id, title: "Meeting deck", format: "file", file: "notes/meeting.pptx" });
    assert.equal(deck.format, "file");
    await assert.rejects(f.call("manuscripts.add", { projectId: p.id, title: "Again", format: "file", file: "notes/meeting.pptx" }), /already a manuscript/);
    await assert.rejects(f.call("manuscripts.add", { projectId: p.id, title: "Release", format: "file", file: "releases/x.pdf" }), /protected/);
    await fs.writeFile(path.join(p.root, "notes/meeting.pptx"), "deck bytes, changed");
    await f.call("manuscript.record", { projectId: p.id });
    const after = await f.call("manuscript.history", { projectId: p.id });
    assert.ok(after.some((row: any) => row.version !== null && (row.paths ?? row.change?.paths ?? []).includes("notes/meeting.pptx")));
    // A file that is not text is kept by its bytes; the version records its digest and size.
    const pptx = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00, 0xff, 0xfe, 0x01]);
    await fs.writeFile(path.join(p.root, "notes/meeting.pptx"), pptx);
    await f.call("manuscript.record", { projectId: p.id });
    const d = createHash("sha256").update(pptx).digest("hex");
    assert.deepEqual(await fs.readFile(path.join(p.root, ".scholay/files", d)), pptx);
    const binaryRow = (await f.call("manuscript.history", { projectId: p.id })).find((row: any) => row.version !== null && (row.paths ?? row.change?.paths ?? []).includes("notes/meeting.pptx"));
    const text = await f.call("manuscript.versionText", { projectId: p.id, rowId: binaryRow.id, path: "notes/meeting.pptx" });
    assert.equal(text.text, `[file sha256:${d}, 9 bytes]\n`);
    // A purpose cannot build a file manuscript.
    await fs.writeFile(path.join(p.root, "purposes.yaml"), "purposes:\n  - { id: deck, name: Deck, manuscript: meeting-deck, formats: [ppt] }\n");
    await assert.rejects(f.call("purposes.list", { projectId: p.id }), /file manuscript/);
  } finally {
    await f.close();
  }
});
