import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { engineFixture } from "../helpers.ts";
import { makePdf, paragraph } from "../pdf.ts";
import { agentTools } from "../../packages/engine/assistant/tools.ts";
import { decide } from "../../packages/core/assistant.ts";

test("an agent takes a file of its project into the library, attached to the record made for a cited work", async () => {
  const f = await engineFixture("scholay-projfile-");
  try {
    const project = await f.call("projects.create", { name: "Houses", folder: path.join(f.root, "p") });
    const pdf = makePdf([[...paragraph(80, ["The turtle-shell house of the Black Tai."])]]);
    await fs.mkdir(path.join(project.root, "data/sources"), { recursive: true });
    await fs.writeFile(path.join(project.root, "data/sources/kashinaga.pdf"), pdf);
    await fs.writeFile(
      path.join(project.root, "manuscript/references.bib"),
      "@article{Kashinaga2010Turtle,\n  author = {Kashinaga, Masao},\n  title = {The Turtle-Shell House},\n  year = {2010}\n}\n",
    );
    await fs.appendFile(path.join(project.root, "manuscript/manuscript.yaml"), "bibliography:\n  - references.bib\n");
    await fs.writeFile(
      path.join(project.root, "manuscript/chapters/01-introduction.md"),
      "# Introduction\n\nRoofs are rounded [@Kashinaga2010Turtle, p. 1].\n",
    );

    const made = await f.call("citations.addRecords", { projectId: project.id });
    assert.equal(made.made.length, 1);
    const itemId = made.made[0].itemId;
    assert.equal(f.store.assetsOf(itemId).length, 0, "the record is made without a file");

    const r = await f.call("library.importProjectFiles", { projectId: project.id, paths: ["data/sources/kashinaga.pdf"], itemId });
    assert.deepEqual(r, { itemIds: [itemId], duplicates: [], datasets: [] });
    assert.equal(f.store.assetsOf(itemId).length, 1);
    assert.equal(f.store.item(itemId)!.title, "The Turtle-Shell House", "the record keeps its bibliography fields");
    await fs.access(path.join(project.root, "data/sources/kashinaga.pdf"));
    assert.ok(f.store.linksOf(project.id).some((l) => l.itemId === itemId));
    const cites = await f.call("citations.list", { projectId: project.id });
    assert.equal(cites[0].status, "resolved");

    // The same bytes again reuse the record.
    const again = await f.call("library.importProjectFiles", { projectId: project.id, paths: ["data/sources/kashinaga.pdf"] });
    assert.deepEqual(again.duplicates, [itemId]);
  } finally {
    await f.close();
  }
});

test("a file outside the project is refused, by path or through a link", async () => {
  const f = await engineFixture("scholay-projfile-");
  try {
    const project = await f.call("projects.create", { name: "Houses", folder: path.join(f.root, "p") });
    const outside = await f.file("private.pdf", makePdf([[...paragraph(80, ["Not the project's."])]]));
    await fs.symlink(outside, path.join(project.root, "link.pdf"));
    const call = (p: string) => f.call("library.importProjectFiles", { projectId: project.id, paths: [p] });
    await assert.rejects(call("../private.pdf"), /leaves the project/);
    await assert.rejects(call(outside), /leaves the project/);
    await assert.rejects(call("link.pdf"), /leaves the project/);
    await assert.rejects(call("data/none.pdf"), /no such file/);
    assert.equal(f.store.items().length, 0, "nothing was added");
  } finally {
    await f.close();
  }
});

test("importing a project file is offered to an agent and always put to the person", async () => {
  const f = await engineFixture("scholay-projfile-");
  try {
    const tool = agentTools(f.engine.catalogue).find((t) => t.name === "library_intake")!;
    assert.equal(tool.actions.import_files.name, "library.importProjectFiles");
    assert.ok(!("library.import" in tool.actions), "the picker import is not offered");
    const op = f.engine.catalogue.get("library.importProjectFiles");
    assert.equal(decide(op, "apply"), "ask");
    assert.equal(decide(op, "propose", true), "ask");
    assert.equal(decide(op, "read"), "refuse");
  } finally {
    await f.close();
  }
});
