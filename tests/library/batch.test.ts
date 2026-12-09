// Re-pointed from tests/desktop/library-batch.test.ts (scholay-desktop at pre-rewrite): the same batch rules on the
// new library. A project draws the records by scope, so the parts about a copy in the project folder are gone.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { engineFixture } from "../helpers.ts";
import { digest } from "../../packages/engine/kernel/files.ts";
import { importPublicationBatch, type PublicationBatch } from "../../packages/engine/library/batch.ts";

async function fixture() {
  const f = await engineFixture("scholay-batch-");
  const directory = path.join(await fs.realpath(f.root), "intake");
  await fs.mkdir(directory);
  // A small contract fixture; acceptance uses real publisher PDFs.
  const bytes = Buffer.from("%PDF-1.4\ncontract fixture\n%%EOF");
  await fs.writeFile(path.join(directory, "中文 paper.pdf"), bytes);
  const batch: PublicationBatch = {
    version: 1,
    id: "batch-1",
    title: "主题资料",
    entries: [
      {
        key: "paper-1",
        file: "中文 paper.pdf",
        sha256: digest(bytes),
        title: "A verified publication",
        authors: "First Author; Second Author",
        doi: "10.1234/example",
        tags: "建筑; 传承",
        annotation: "保留原文，研究用途待核验",
        collections: ["建筑", "本次收录"],
        metadata: { year: 2024, venue: "Research Journal", abstract: "Source abstract", sourceUrl: "https://example.org/paper", pdfPages: 2, volume: "4", issue: "2", pages: "12–20" },
      },
    ],
  };
  return { ...f, batch, directory };
}

test("publication batch retries preserve IDs and human metadata, and the records carry where their fields came from", async () => {
  const f = await fixture();
  try {
    const project = await f.call("projects.create", { name: "Batch", folder: path.join(f.root, "p") });
    f.batch.projectId = project.id;
    const first = await importPublicationBatch(f.library, f.batch, f.directory);
    const item = f.store.items()[0];
    assert.deepEqual([item.title, item.authors, item.doi, item.keywords], ["A verified publication", "First Author; Second Author", "10.1234/example", "建筑; 传承"]);
    assert.deepEqual([item.provenance.title, item.provenance["metadata.venue"]], ["batch", "batch"]);
    assert.deepEqual(f.store.tags().map((t) => t.name).sort(), ["建筑", "本次收录"].sort());
    assert.equal(item.tagIds.length, 2);
    f.library.save({ ...item, annotation: "human note" });
    const again = await importPublicationBatch(f.library, f.batch, f.directory);
    assert.equal(again.receipts[0].itemId, first.receipts[0].itemId);
    assert.equal(again.receipts[0].assetId, first.receipts[0].assetId);
    assert.deepEqual([first.receipts[0].reused, again.receipts[0].reused], [false, true]);
    assert.equal(f.store.items().length, 1);
    assert.equal(f.store.assets().length, 1);
    assert.equal(f.store.linksOf(project.id).length, 1);
    assert.equal(f.store.items()[0].annotation, "human note");
    assert.equal(f.store.items()[0].provenance.annotation ?? "user", "user");
    const bib = f.library.bibliography([item.id]);
    assert.match(bib, /author=\{First Author and Second Author\}/);
    assert.match(bib, /journal=\{Research Journal\}/);
    assert.match(bib, /volume=\{4\}/);
    assert.match(bib, /number=\{2\}/);
    assert.match(bib, /pages=\{12--20\}/);
    assert.equal((await f.library.read(first.receipts[0].assetId)).version, f.batch.entries[0].sha256);
  } finally {
    await f.close();
  }
});

test("batch preflight rejects DOI/hash conflicts and escaping files before any write", async () => {
  const f = await fixture();
  try {
    const second = { ...f.batch.entries[0], key: "paper-2", doi: "10.1234/other", sha256: "0".repeat(64) };
    await assert.rejects(importPublicationBatch(f.library, { ...f.batch, entries: [...f.batch.entries, second] }, f.directory), /digest mismatch/);
    assert.equal(f.store.items().length, 0);
    assert.equal(f.store.tags().length, 0);
    await fs.symlink(path.join(f.root, "data", "scholay.sqlite"), path.join(f.directory, "escape.pdf"));
    await assert.rejects(importPublicationBatch(f.library, { ...f.batch, entries: [{ ...f.batch.entries[0], file: "escape.pdf" }] }, f.directory), /symlink escapes/);
    await assert.rejects(importPublicationBatch(f.library, { ...f.batch, entries: [{ ...f.batch.entries[0], file: "../file.pdf" }] }, f.directory), /path escapes/);
    await importPublicationBatch(f.library, f.batch, f.directory);
    await assert.rejects(importPublicationBatch(f.library, { ...f.batch, id: "different-batch" }, f.directory), /already exists/);
    assert.equal(f.store.items().length, 1);
    await fs.writeFile(await f.library.resolve(f.store.assets()[0].id), "%PDF-1.4\nexternally changed");
    await assert.rejects(importPublicationBatch(f.library, f.batch, f.directory), /modified or is missing/);
    assert.equal(f.store.assets().length, 1);
  } finally {
    await f.close();
  }
});

test("a manifest chosen for import is a batch by itself and never chooses a project", async () => {
  const f = await fixture();
  try {
    const project = await f.call("projects.create", { name: "Batch", folder: path.join(f.root, "p") });
    const manifest = path.join(f.directory, "topic.scholay-literature.json");
    await fs.writeFile(manifest, JSON.stringify({ ...f.batch, projectId: project.id }));
    await assert.rejects(f.call("library.import", { files: [manifest, path.join(f.directory, "中文 paper.pdf")] }), /by itself/);
    const r = await f.call("library.import", { files: [manifest] });
    assert.equal(r.itemIds.length, 1);
    assert.deepEqual(r.duplicates, []);
    assert.equal(f.store.linksOf(project.id).length, 0, "a chosen manifest draws nothing into a project");
    assert.deepEqual((await f.call("library.import", { files: [manifest] })).duplicates, r.itemIds);
    await fs.writeFile(manifest, "{ not json");
    await assert.rejects(f.call("library.import", { files: [manifest] }), /not valid JSON/);
    await fs.writeFile(manifest, JSON.stringify({ version: 1, id: "x", title: "x", entries: [] }));
    await assert.rejects(f.call("library.import", { files: [manifest] }), /expected fields/);
  } finally {
    await f.close();
  }
});
