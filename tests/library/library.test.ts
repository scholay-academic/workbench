// Re-pointed from the earlier code base's tests/desktop/library.test.ts and
// tags.test.ts (scholay-desktop at pre-rewrite): the same rules, against the
// new library module and the catalogue. Attaching a file to a project by
// copying it into the project is gone (projects draw through scope), so the
// tests about project copies became scope tests.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { blankItem, engineFixture, scriptedHost } from "../helpers.ts";
import { imageResizersOf, systemOf } from "../../packages/core/platform.ts";
import { findProgram } from "../../packages/engine/kernel/platform.ts";
import { isPublicationItem } from "../../packages/core/resource-classify.ts";
import { shortTagName, tagNameProblem, tagWidth } from "../../packages/core/tag-name.ts";

const project = (f: Awaited<ReturnType<typeof engineFixture>>, name = "Paper") => {
  const p = { id: randomUUID(), name, root: path.join(f.root, name), state: "new" as const, createdAt: Date.now() };
  f.store.putProject(p);
  return p;
};

test("new non-PDF imports are datasets, while attachments keep the existing form", async () => {
  const f = await engineFixture();
  try {
    const names = ["article.PDF", "feedback.docx", "book.epub", "answers.csv", "notes.txt"];
    const sources = await Promise.all(names.map((n, i) => f.file(n, `file ${i}`)));
    const result = await f.call("library.import", { files: sources });
    assert.equal(result.itemIds.length, names.length);
    assert.deepEqual(result.duplicates, []);
    assert.deepEqual(result.datasets, result.itemIds.slice(1));
    const items = f.store.items();
    assert.equal(items.find((i) => i.id === result.itemIds[0])?.form, "publication");
    for (const id of result.datasets)
      assert.equal(items.find((i) => i.id === id)?.form, "dataset");
    assert.deepEqual(items.filter(isPublicationItem).map((i) => i.id), [result.itemIds[0]]);
    assert.equal(f.store.item(result.itemIds[0])?.provenance.title, "file");

    assert.deepEqual(await f.call("library.import", { files: [sources[1]] }), {
      itemIds: [result.itemIds[1]],
      duplicates: [result.itemIds[1]],
      datasets: [],
    });
    const attachment = await f.file("supplement.docx", "supplementary material");
    assert.deepEqual(await f.call("library.import", { files: [attachment], itemId: result.itemIds[0] }), {
      itemIds: [result.itemIds[0]],
      duplicates: [],
      datasets: [],
    });
    assert.equal(f.store.item(result.itemIds[0])?.form, "publication");
    assert.equal(f.store.assetsOf(result.itemIds[0]).length, 2);

    const { form, ...rest } = f.store.item(result.itemIds[1])!;
    assert.equal(form, "dataset");
    const saved = await f.call("library.save", { item: { ...rest, annotation: "Keep as feedback" } });
    assert.equal(saved.item.form, "dataset");
    assert.deepEqual(await f.call("library.import", { files: [] }), { itemIds: [], duplicates: [], datasets: [] });
  } finally {
    await f.close();
  }
});

test("originals are copied, never moved, and the same content is one file", async () => {
  const f = await engineFixture();
  try {
    const source = await f.file("中文 paper.txt", "original");
    const { itemIds: [item] } = await f.call("library.import", { files: [source] });
    assert.equal(await fs.readFile(source, "utf8"), "original");
    assert.deepEqual((await f.call("library.import", { files: [source] })).duplicates, [item]);
    assert.equal(f.store.assets().length, 1);
    const asset = f.store.assets()[0];
    assert.equal(asset.path, path.join(item, asset.id, "中文 paper.txt"));
    assert.equal(new TextDecoder().decode((await f.library.read(asset.id)).bytes), "original");
    // Nothing is left half-imported.
    assert.deepEqual(await fs.readdir(path.join(f.library.root, ".incoming")), []);
  } finally {
    await f.close();
  }
});

test("a removed record comes back, with its notes, when its file is imported again", async () => {
  const f = await engineFixture();
  try {
    const source = await f.file("a.pdf", "pdf bytes");
    const { itemIds: [item] } = await f.call("library.import", { files: [source] });
    const asset = f.store.assetsOf(item)[0];
    const note = await f.call("notes.save", { assetId: asset.id, page: 2, quote: "q", note: "n", version: asset.version });
    const removed = await f.call("library.remove", { ids: [item] });
    assert.equal(removed.removed, 1);
    assert.equal(f.store.item(item)?.removed, true);
    await f.call("library.import", { files: [source] });
    assert.equal(f.store.item(item)?.removed, undefined);
    assert.deepEqual((await f.call("notes.list", { assetId: asset.id })).map((n: any) => n.id), [note.id]);
  } finally {
    await f.close();
  }
});

test("DOI conflict never overwrites metadata; the user's edits are recorded as theirs", async () => {
  const f = await engineFixture();
  try {
    const input = blankItem("First", { doi: "https://doi.org/10.1/ABC", authors: "A", annotation: "note" });
    const first = (await f.call("library.save", { item: input })).item;
    assert.equal(first.doi, "10.1/abc");
    const duplicate = await f.call("library.save", { item: { ...input, title: "Second", doi: "10.1/abc" } });
    assert.equal(duplicate.duplicate, true);
    assert.equal(f.store.items().length, 1);
    assert.equal(duplicate.item.title, "First");
    await f.call("library.save", { item: { ...input, title: "Second" }, allowDuplicate: true });
    assert.equal(f.store.items().length, 2);
    const edited = (await f.call("library.save", { item: { ...first, title: "First, corrected", metadata: { year: "2020" } } })).item;
    assert.equal(edited.provenance.title, "user");
    assert.equal(edited.provenance["metadata.year"], "user");
    assert.equal(edited.createdAt, first.createdAt);
  } finally {
    await f.close();
  }
});

test("library reads reject traversal and symlink escape, missing originals fail explicitly", async () => {
  const f = await engineFixture();
  try {
    const source = await f.file("original.txt", "safe");
    await f.call("library.import", { files: [source] });
    const asset = f.store.assets()[0];
    const file = await f.library.resolve(asset.id);
    await fs.unlink(file);
    await fs.symlink(source, file);
    await assert.rejects(f.library.read(asset.id), /escapes the library/);
    await fs.unlink(file);
    await assert.rejects(f.library.read(asset.id), /does not exist/);
    f.store.putAsset({ ...asset, path: "../original.txt" });
    await assert.rejects(f.library.read(asset.id), /escapes the library/);
  } finally {
    await f.close();
  }
});

test("a note is refused on a version the file no longer has; a missing original shows on its file and on the links that use it", async () => {
  const f = await engineFixture();
  try {
    const source = await f.file("lost.pdf", "version one");
    const { itemIds } = await f.call("library.import", { files: [source] });
    const asset = f.store.assets()[0];
    const p = project(f);
    f.store.putLink({ id: "l1", projectId: p.id, itemId: itemIds[0], assetId: asset.id, path: "references/lost.pdf", version: asset.version });
    const note = await f.call("notes.save", { assetId: asset.id, page: 1, quote: "one", note: "on version one", version: asset.version });
    assert.equal((await f.call("notes.list", { assetId: asset.id }))[0].id, note.id);
    const held = await f.library.resolve(asset.id);
    await fs.writeFile(held, "version two, changed outside Scholay");
    await assert.rejects(
      f.call("notes.save", { assetId: asset.id, page: 1, quote: "", note: "late", version: asset.version }),
      /changed since it was opened/,
    );
    await fs.unlink(held);
    const snap = await f.call("library.snapshot");
    assert.equal(snap.assets[0].missing, true);
    assert.equal(snap.links[0].missing, true);
  } finally {
    await f.close();
  }
});

test("deduplication checks current bytes after external edits; checkFiles records the change", async () => {
  const f = await engineFixture();
  try {
    const source = await f.file("source.txt", "first");
    const { itemIds } = await f.call("library.import", { files: [source] });
    const asset = f.store.assets()[0];
    await fs.writeFile(await f.library.resolve(asset.id), "second");
    await fs.writeFile(source, "second");
    assert.deepEqual((await f.call("library.import", { files: [source] })).duplicates, itemIds);
    const report = await f.call("library.checkFiles");
    assert.deepEqual(report.changed, [asset.id]);
    assert.deepEqual(f.store.asset(asset.id)?.earlierVersions, [asset.version]);
    const item = f.store.items()[0];
    await f.call("library.save", { item: { ...item, authors: "Smith, John; Doe, Jane" } });
    assert.match((await f.call("library.bibtex", { ids: itemIds })).text, /author=\{Smith, John and Doe, Jane\}/);
  } finally {
    await f.close();
  }
});

test("an interrupted import is finished or discarded on start, never left half done", async () => {
  const f = await engineFixture();
  try {
    const source = await f.file("x.pdf", "bytes");
    const { itemIds: [item] } = await f.call("library.import", { files: [source] });
    const asset = f.store.assetsOf(item)[0];
    const placed = await f.library.resolve(asset.id);
    // Recorded, but the copy never reached its place.
    await fs.rename(placed, path.join(f.library.root, ".incoming", asset.id));
    // A copy that was never recorded.
    await fs.writeFile(path.join(f.library.root, ".incoming", randomUUID()), "orphan");
    const report = await f.library.start();
    assert.deepEqual(report, { finished: 1, discarded: 1 });
    assert.equal(await fs.readFile(placed, "utf8"), "bytes");
    assert.deepEqual(await fs.readdir(path.join(f.library.root, ".incoming")), []);
  } finally {
    await f.close();
  }
});

test("removing records used by a project asks first; a cancelled removal changes nothing; undo restores", async () => {
  const f = await engineFixture();
  try {
    const a = (await f.call("library.save", { item: blankItem("a") })).item.id;
    const p = project(f, "Thesis");
    assert.deepEqual(await f.call("scope.add", { projectId: p.id, ids: [a] }), { added: 1 });
    assert.deepEqual(await f.call("scope.add", { projectId: p.id, ids: [a] }), { added: 0 });
    assert.equal(f.store.linksOf(p.id)[0].role, "consulted");
    await assert.rejects(f.call("library.remove", { ids: [a] }), /confirm first/);
    const no = scriptedHost({ confirm: () => false });
    assert.equal(await f.call("library.remove", { ids: [a] }, no.host), null);
    assert.equal(no.asked[0].params.vars.projects, "Thesis");
    assert.equal(f.store.item(a)?.removed, undefined);
    const yes = scriptedHost({ confirm: () => true });
    const { undo } = await f.call("library.remove", { ids: [a] }, yes.host);
    assert.equal(f.store.item(a)?.removed, true);
    assert.equal(f.store.linksOf(p.id).length, 1, "links stay");
    await f.call("library.undo", { token: undo });
    assert.equal(f.store.item(a)?.removed, undefined);
    await assert.rejects(f.call("library.undo", { token: undo }), /no longer be undone/);
    const out = await f.call("scope.remove", { projectId: p.id, ids: [a] });
    assert.equal(f.store.linksOf(p.id).length, 0);
    await f.call("library.undo", { token: out.undo });
    assert.equal(f.store.linksOf(p.id).length, 1);
  } finally {
    await f.close();
  }
});

test("a tag name is at most ten width units: five Chinese characters or ten letters", () => {
  assert.equal(tagWidth("方法论研究法"), 12);
  assert.equal(tagWidth("Heritage"), 8);
  assert.equal(tagNameProblem("方法论研究"), null);
  assert.equal(tagNameProblem("Fieldwork1"), null);
  assert.match(tagNameProblem("方法论研究法")!, /five Chinese/);
  assert.match(tagNameProblem("Fieldwork10")!, /ten letters/);
  assert.match(tagNameProblem("  ")!, /Enter a tag name/);
  assert.equal(shortTagName("方法论研究法"), "方法论研究…");
  assert.equal(shortTagName("Heritage"), "Heritage");
});

test("tags are unique ignoring case; a person is held to the width, an import is not", async () => {
  const f = await engineFixture();
  try {
    const first = await f.call("tags.save", { name: "Heritage", color: "red" });
    assert.equal((await f.call("tags.save", { name: " heritage " })).id, first.id);
    assert.equal(f.store.tags().length, 1);
    assert.equal(first.color, "red");
    await assert.rejects(f.call("tags.save", { name: "A far too long tag name" }), /ten letters/);
    const long = f.library.saveTag({ name: "A far too long category name" }, false);
    assert.equal(long.name, "A far too long category name");
    const renamed = await f.call("tags.save", { name: "Buildings", id: first.id });
    assert.equal(renamed.color, "red");
    f.library.saveTag({ name: "Other" }, false);
    await assert.rejects(f.call("tags.save", { name: "other", id: renamed.id }), /already a tag/);
    assert.equal((await f.call("tags.save", { name: "Buildings", id: first.id, color: "" })).color, undefined);
    await assert.rejects(f.call("tags.save", { name: "Buildings", id: first.id, color: "pink" }), /colour/);
  } finally {
    await f.close();
  }
});

test("assigning a tag comes with an exact undo, and its usage counts the records that carry it", async () => {
  const f = await engineFixture();
  try {
    const save = async (t: string) => (await f.call("library.save", { item: blankItem(t), allowDuplicate: true })).item.id;
    const [a, b, c] = [await save("a"), await save("b"), await save("c")];
    const carries = (id: string) => f.store.item(id)!.tagIds;
    const sites = await f.call("tags.save", { name: "Sites" });
    const places = await f.call("tags.save", { name: "Places" });
    await f.call("tags.assign", { ids: [a], tagId: places.id, add: true });
    const change = await f.call("tags.assign", { ids: [a, b, c], tagId: places.id, add: true });
    assert.equal(change.affected, 2);
    assert.deepEqual(carries(b), [places.id]);
    await f.call("library.undo", { token: change.undo });
    assert.deepEqual(carries(a), [places.id]);
    assert.deepEqual(carries(b), []);
    assert.deepEqual(carries(c), []);

    await f.call("tags.assign", { ids: [a, b], tagId: sites.id, add: true });
    assert.deepEqual(await f.call("tags.usage", { id: sites.id }), { items: 2, projects: 0 });
  } finally {
    await f.close();
  }
});

test("records removed from the library are not counted on a tag", async () => {
  const f = await engineFixture();
  try {
    const ids = [];
    for (const [t, form] of [["paper", undefined], ["draft", "manuscript"], ["rows", "dataset"]] as const)
      ids.push((await f.call("library.save", { item: blankItem(t, form ? { form } : {}) })).item.id);
    const tag = await f.call("tags.save", { name: "Pilot" });
    await f.call("tags.assign", { ids, tagId: tag.id, add: true });
    assert.equal((await f.call("tags.usage", { id: tag.id })).items, 3);
    await f.call("library.remove", { ids: [ids[2]] });
    assert.equal((await f.call("tags.usage", { id: tag.id })).items, 2);
  } finally {
    await f.close();
  }
});

test("a dataset's BibTeX entry type comes from its form; only a record that never had one falls back to the keyword", async () => {
  const f = await engineFixture();
  try {
    const save = async (title: string, more: Record<string, unknown>) =>
      (await f.call("library.save", { item: blankItem(title, more) })).item.id;
    const ids = [
      await save("Rows", { form: "dataset", keywords: "survey" }),
      await save("Old rows", { keywords: "datasets" }),
      await save("Paper", { form: "publication", keywords: "datasets" }),
    ];
    const { text } = await f.call("library.bibtex", { ids });
    const entry = (title: string) => text.split("\n\n").find((e: string) => e.includes(`title={${title}}`)) ?? "";
    assert.match(entry("Rows"), /^@misc\{/);
    assert.match(entry("Old rows"), /^@misc\{/);
    assert.match(entry("Paper"), /^@article\{/);
  } finally {
    await f.close();
  }
});

test("BibTeX export writes the file the host chose, and a cancelled choice writes nothing", async () => {
  const f = await engineFixture();
  try {
    const id = (await f.call("library.save", { item: blankItem("A {braced} title", { metadata: { year: 2021, venue: "J" } }) })).item.id;
    const target = path.join(f.root, "out", "refs.bib");
    const pick = scriptedHost({ pickSavePath: () => target });
    assert.deepEqual(await f.call("library.exportBibtex", { ids: [id] }, pick.host), { path: target, entries: 1 });
    const text = await fs.readFile(target, "utf8");
    assert.match(text, /title=\{A \\\{braced\\\} title\}/);
    assert.match(text, /year=\{2021\}/);
    assert.match(text, /journal=\{J\}/);
    const cancel = scriptedHost({ pickSavePath: () => null });
    assert.equal(await f.call("library.exportBibtex", { ids: [id] }, cancel.host), null);
  } finally {
    await f.close();
  }
});

test("an image keeps only its original; a preview is made on request and nothing else is stored", async () => {
  const f = await engineFixture();
  try {
    // A 2 x 2 PNG, whole: ImageMagick refuses one whose checksum is wrong, where sips let it pass.
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVQI12M0TjvDwMDAxMDAwMDAAAAQTQFplbpTkgAAAABJRU5ErkJggg==", "base64");
    const source = await f.file("photo.png", png);
    const { itemIds } = await f.call("library.import", { files: [source] });
    const asset = f.store.assetsOf(itemIds[0])[0];
    const preview = await f.call("library.preview", { assetId: asset.id, size: 64 });
    // Made smaller as a JPEG where sips or ImageMagick is found; else the original is shown as it is.
    const resizer = imageResizersOf(systemOf(process.platform)).some((name) => findProgram(name));
    assert.match(preview.dataUrl, resizer ? /^data:image\/jpeg;base64,\/9j\// : /^data:image\/png;base64,/);
    const held = await fs.readdir(path.join(f.library.root, itemIds[0], asset.id));
    assert.deepEqual(held, ["photo.png"]);
    assert.deepEqual(new Uint8Array((await f.library.read(asset.id)).bytes), new Uint8Array(png));
  } finally {
    await f.close();
  }
});
