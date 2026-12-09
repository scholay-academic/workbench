import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { engineFixture } from "../helpers.ts";
import { makePdf, paragraph } from "../pdf.ts";

test("a citation resolves to its record, the PDF page after the page offset, and the slices on that page", async () => {
  const f = await engineFixture("scholay-cite-");
  try {
    const pdf = makePdf([
      [{ y: 80, text: "Front matter of the book", size: 14 }],
      [...paragraph(80, ["The stilt house is raised on posts and the space below", "is used for storage, for weaving and for animals."])],
    ]);
    const file = await f.file("houses.pdf", pdf);
    const { itemIds } = await f.call("library.import", { files: [file] });
    await f.engine.tasks.idle();
    const item = f.store.item(itemIds[0])!;
    const given = item.citekey;
    assert.ok(given, "a key is given at import");
    await f.call("library.save", { item: { ...item, title: "Houses on Posts", authors: "Lassen, Ulrik", metadata: { year: 2013 } } });
    assert.equal(f.store.item(itemIds[0])!.citekey, given, "editing the record does not change its key");
    await f.call("library.save", { item: { ...f.store.item(itemIds[0])!, citekey: "lassen2013houses" } });
    const key = f.store.item(itemIds[0])!.citekey;
    assert.equal(key, "lassen2013houses");
    assert.equal(f.store.item(itemIds[0])!.provenance.citekey, "user");
    const assetId = f.store.assetsOf(itemIds[0])[0].id;
    const project = await f.call("projects.create", { name: "Cite", folder: path.join(f.root, "p") });
    const chapter = path.join(project.root, "manuscript/chapters/01-introduction.md");
    await fs.writeFile(chapter, `# Introduction\n\nHouses stand on posts [@${key}, p. 1]. Elsewhere [@missing2020, p. 3].\n`);
    let cites = await f.call("citations.list", { projectId: project.id });
    assert.deepEqual(cites.map((c: any) => [c.key, c.status, c.pdfPage ?? null]), [[key, "resolved", 1], ["missing2020", "no-record", null]]);
    // The book's printed page 1 is the PDF's page 2.
    await f.call("sources.setPageOffset", { assetId, offset: 1 });
    cites = await f.call("citations.list", { projectId: project.id });
    assert.equal(cites[0].pdfPage, 2);
    const at = await f.call("citations.at", { projectId: project.id, key, locator: "p. 1" });
    assert.equal(at.page.page, 2);
    assert.match(at.page.excerpt, /stilt house/);
    assert.equal(at.page.paragraphs, 1);
    // A slice checked on that page shows as checked under the citation.
    const found = (await f.call("sources.page", { assetId, page: 2 })).found.find((s: any) => s.level === "paragraph");
    const made = await f.call("slices.make", { assetId, foundId: found.id });
    await f.call("marks.check", { target: { kind: "slice", sliceId: made.id } });
    const again = await f.call("citations.at", { projectId: project.id, key, locator: "p. 1" });
    assert.deepEqual(again.page.made.map((s: any) => s.checked), [true]);
    const outOfRange = await f.call("citations.at", { projectId: project.id, key, locator: "p. 40" });
    assert.equal(outOfRange.citation.status, "no-page");
    const offered = await f.call("citations.candidates", { projectId: project.id, query: "posts" });
    assert.deepEqual(offered.map((c: any) => c.citekey), [key]);
  } finally {
    await f.close();
  }
});
