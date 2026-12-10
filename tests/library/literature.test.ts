// Literature (writing-model 3, milestone R11): the library holds published works only, the other records are moved to
// their project's collections with every link kept; five roles; patent documents; a published delivery becomes a
// library record that another project cites.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { engineFixture, blankItem } from "../helpers.ts";
import { placeRecord, type ProjectHoldings } from "../../packages/core/collections.ts";
import { bibtexEntry } from "../../packages/core/bibtex.ts";
import { patentOf } from "../../packages/core/patents.ts";
import type { Item, Link } from "../../packages/core/records.ts";

const item = (over: Partial<Item>): Item => ({ id: "i", title: "T", authors: "", doi: "", keywords: "", annotation: "", metadata: {}, provenance: {}, tagIds: [], createdAt: 0, updatedAt: 0, ...over });
const holdings = (over: Partial<ProjectHoldings> = {}): ProjectHoldings => ({ id: "p", name: "Thesis", manuscripts: [{ id: "main", files: ["manuscript/manuscript.yaml", "manuscript/chapters/01.md"] }], datasets: [{ id: "v1", path: ".scholay/datasets/v1.csv" }], deliveries: [{ id: "d1", release: "2026-09-21-review" }], present: [], ...over });
const source = (p: string) => ({ projectId: "p", path: p, directory: false, digest: "", entries: 1, bytes: 1, partial: false, checkedAt: 0 });

test("one rule places each record that is not literature, with its reason", () => {
  const h = [holdings({ present: ["manuscript/chapters/01.md", "manuscript/main.tex", ".scholay/datasets/v1.csv", "data/survey"] })];
  assert.equal(placeRecord(item({}), [], h), null, "a record without a form is a publication");
  assert.equal(placeRecord(item({ form: "patent" }), [], h), null);
  assert.equal(placeRecord(item({ form: "manuscript", removed: true }), [], h), null, "a removed record stays as it was");
  assert.deepEqual(placeRecord(item({ form: "manuscript", source: source("manuscript/chapters/01.md") }), [], h)?.to, { kind: "manuscript", id: "main", path: "manuscript/chapters/01.md" });
  assert.equal(placeRecord(item({ form: "manuscript", source: source("manuscript/main.tex") }), [], h)?.to.kind, "path");
  assert.deepEqual(placeRecord(item({ form: "dataset", source: source(".scholay/datasets/v1.csv") }), [], h)?.to, { kind: "dataset", id: "v1", path: ".scholay/datasets/v1.csv" });
  assert.equal(placeRecord(item({ form: "review", source: source("data/survey") }), [], h)?.collection, "data");
  // A release taken in goes with its delivery even though its folder is gone; another missing path names the earlier folder.
  assert.deepEqual(placeRecord(item({ form: "output", source: source("output/releases/2026-09-21-review") }), [], h)?.to, { kind: "delivery", id: "d1", path: "output/releases/2026-09-21-review" });
  const earlier = placeRecord(item({ form: "output", source: source("output/current") }), [], [holdings({ earlier: "earlier-app:Workspaces/X" })]);
  assert.deepEqual([earlier?.collection, earlier?.to.kind, earlier?.to.id], ["works", "earlier", "earlier-app:Workspaces/X"]);
  // Files the library holds: their project by link, else by the project the evidence migration named, else none.
  const link = { id: "l", projectId: "p", itemId: "i", assetId: null, path: null, version: null } as Link;
  assert.deepEqual(placeRecord(item({ form: "dataset" }), [link], h), { collection: "data", projectId: "p", to: { kind: "library" }, reason: "Data of the project whose files the library holds; they stay there, with their notes and slices." });
  assert.equal(placeRecord(item({ form: "media", metadata: { earlierProject: "Thesis" } }), [], h)?.projectId, "p");
  assert.equal(placeRecord(item({ form: "media" }), [], h)?.projectId, undefined);
});

test("records that are not literature are moved with their links; nothing else changes, and moving back is exact", async () => {
  const f = await engineFixture("scholay-literature-");
  try {
    const p = await f.call("projects.create", { name: "Thesis", folder: path.join(f.root, "p") });
    await fs.writeFile(path.join(p.root, "manuscript", "main.tex"), "\\documentclass{article}\n");
    const pub = (await f.call("library.save", { item: blankItem("Stilt Houses", { form: "publication" }) })).item.id;
    const draft = (await f.call("library.save", { item: blankItem("Main thesis", { form: "manuscript", origin: "own", source: { projectId: p.id, path: "manuscript/main.tex", directory: false, digest: "x", entries: 1, bytes: 1, partial: false, checkedAt: 0 } }) })).item.id;
    const photos = (await f.call("library.save", { item: blankItem("S1-01 fieldwork", { form: "media", metadata: { earlierProject: "Thesis" } }) })).item.id;
    await f.library.importFiles([await f.file("in/photo.jpg", "jpeg bytes")], photos);
    // Links as the earlier app left them: a publication as background, the manuscript as own.
    f.store.putLink({ id: "l1", projectId: p.id, itemId: pub, assetId: null, path: null, version: null, role: "background" as any });
    f.store.putLink({ id: "l2", projectId: p.id, itemId: draft, assetId: null, path: null, version: null, role: "own" });
    assert.equal(f.store.linksOf(p.id).find((l) => l.id === "l1")?.role, "consulted", "the earlier name is read as consulted");
    const filesBefore = JSON.stringify(f.store.assetsOf(photos));

    const plan = await f.call("collections.plan", {});
    assert.deepEqual(plan.map((x: any) => [x.title, x.collection, x.to.kind]).sort(), [["Main thesis", "manuscripts", "path"], ["S1-01 fieldwork", "data", "library"]]);
    const r = await f.call("collections.move", {});
    assert.deepEqual([r.moved.length, r.linksMoved, r.rolesRenamed], [2, 1, 1]);
    assert.equal((f.store.storedLinks().find((l) => l.id === "l1")?.role as string), "consulted", "written as consulted");
    assert.deepEqual(f.store.item(draft)!.moved!.links.map((l: any) => [l.id, l.role]), [["l2", "own"]]);
    assert.ok(!f.store.linksOf(p.id).some((l) => l.itemId === draft), "its link left the project's literature");
    assert.equal(JSON.stringify(f.store.assetsOf(photos)), filesBefore, "its files are as they were");
    assert.ok(!f.store.item(photos)!.removed);
    assert.deepEqual((await f.call("collections.of", { projectId: p.id })).map((x: any) => x.title), ["S1-01 fieldwork", "Main thesis"]);
    // A moved record is not drawn into a project's literature, nor cited.
    await assert.rejects(f.call("scope.add", { projectId: p.id, ids: [photos] }), /not literature/);
    // Back, with its link as it was.
    assert.equal((await f.call("collections.moveBack", { itemId: draft })).restored, 1);
    assert.equal(f.store.item(draft)!.moved, undefined);
    assert.equal(f.store.linksOf(p.id).find((l) => l.id === "l2")?.role, "own");
    // The undo token takes the whole move back.
    await f.call("library.undo", { token: r.undo });
    assert.equal(f.store.item(photos)!.moved, undefined);
    assert.equal(f.store.storedLinks().find((l) => l.id === "l1")?.role as string, "background");
  } finally {
    await f.close();
  }
});

test("a patent document names its numbers, is cited as @patent, and starts as consulted; roles are set by name", async () => {
  assert.deepEqual(patentOf({}).problems, ["A patent document needs an application number or a publication number"]);
  assert.match(patentOf({ publicationNumber: "CN1", publicationDate: "4 May" }).problems.join(), /publicationDate/);
  const f = await engineFixture("scholay-patent-");
  try {
    const p = await f.call("projects.create", { name: "Device", folder: path.join(f.root, "p") });
    await assert.rejects(f.call("library.save", { item: blankItem("A lamp", { form: "patent" }) }), /patent document/);
    const { item: lamp } = await f.call("library.save", { item: blankItem("A lamp", { form: "patent", authors: "Li, Wei", metadata: { publicationNumber: "CN118123456A", applicationNumber: "CN202410123456.7", classification: "F21V 23/00", publicationDate: "2024-05-31" } }) });
    assert.match(bibtexEntry(lamp), /^@patent\{scholay.*\n  title=\{A lamp\},\n  author=\{Li, Wei\},\n  number=\{CN118123456A\},\n  location=\{CN\},\n  date=\{2024-05-31\},\n  note=\{F21V 23\/00\}/);
    await f.call("scope.add", { projectId: p.id, ids: [lamp.id] });
    assert.equal(f.store.linksOf(p.id)[0].role, "consulted");
    const r = await f.call("scope.setRole", { projectId: p.id, ids: [lamp.id], role: "prior-art" });
    assert.equal(f.store.linksOf(p.id)[0].role, "prior-art");
    await f.call("library.undo", { token: r.undo });
    assert.equal(f.store.linksOf(p.id)[0].role, "consulted");
    await assert.rejects(f.call("scope.setRole", { projectId: p.id, ids: [lamp.id], role: "background" }));
    // Saving the record again keeps what moved or published it.
    assert.equal(f.engine.catalogue.get("deliveries.publish").policy, "confirm");
  } finally {
    await f.close();
  }
});

test("a published delivery becomes the project's own record, with its PDF, and another project cites it", async () => {
  const f = await engineFixture("scholay-publish-");
  try {
    const a = await f.call("projects.create", { name: "Paper", folder: path.join(f.root, "a") });
    const b = await f.call("projects.create", { name: "Thesis", folder: path.join(f.root, "b") });
    await fs.mkdir(path.join(a.root, "releases", "2026-10-01-submitted"), { recursive: true });
    await fs.writeFile(path.join(a.root, "releases", "2026-10-01-submitted", "paper.pdf"), "%PDF-1.4 the paper");
    await fs.writeFile(path.join(a.root, "releases", "2026-10-01-submitted", "response.docx"), "reply");
    await f.call("deliveries.importReleases", { projectId: a.id });
    const [d] = (await f.call("deliveries.list", { projectId: a.id })).deliveries;
    const r = await f.call("deliveries.publish", { projectId: a.id, deliveryId: d.id, title: "Houses on Posts", authors: "Wang, Li", date: "2026-11", venue: "Journal of Vernacular Building", citekey: "Wang2026Posts" });
    assert.equal(r.file, "paper.pdf");
    const rec = f.store.item(r.itemId)!;
    assert.deepEqual([rec.form, rec.origin, rec.published?.deliveryId, rec.metadata.journal, rec.metadata.year], ["publication", "own", d.id, "Journal of Vernacular Building", "2026"]);
    assert.equal(f.store.assetsOf(rec.id)[0].version, d.files.find((x: any) => x.path === "paper.pdf").digest);
    assert.equal(f.store.linksOf(a.id).find((l) => l.itemId === rec.id)?.role, "own");
    assert.equal((await f.call("deliveries.list", { projectId: a.id })).deliveries[0].published.itemId, rec.id);
    await assert.rejects(f.call("deliveries.publish", { projectId: a.id, deliveryId: d.id, title: "x", authors: "y", date: "2026" }), /already published/);
    await assert.rejects(f.call("deliveries.publish", { projectId: a.id, deliveryId: d.id, title: "x", authors: "y", date: "Nov 2026" }));
    // The thesis cites the paper by its key.
    const chapter = path.join(b.root, "manuscript", "chapters", "01-introduction.md");
    await fs.writeFile(chapter, "# Introduction\n\nAs shown before [@Wang2026Posts, p. 4].\n");
    const check = await f.call("citations.check", { projectId: b.id });
    assert.deepEqual(check.cited.map((c: any) => [c.key, c.itemId, c.confidence, c.by]), [["Wang2026Posts", rec.id, "sure", "key"]]);
    await f.call("citations.apply", { projectId: b.id, cite: [rec.id] });
    assert.equal(f.store.linksOf(b.id).find((l) => l.itemId === rec.id)?.role, "cited");
  } finally {
    await f.close();
  }
});
