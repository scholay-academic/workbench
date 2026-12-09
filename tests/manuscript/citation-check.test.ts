// The check, the person's pairings, applying choices and the map against a project. The first and the last test
// are re-pointed from tests/desktop/citation-check.test.ts and tests/desktop/project-writing.test.ts (scholay-desktop
// at pre-rewrite): the same rules, on the new project and the new library. The second is new: records for cited
// works that have no file.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { engineFixture, blankItem } from "../helpers.ts";
import { digest } from "../../packages/engine/kernel/files.ts";

async function withProject(prefix: string) {
  const f = await engineFixture(prefix);
  const project = await f.call("projects.create", { name: "Paper", folder: path.join(f.root, "p") });
  const rel = "manuscript/chapters/01-introduction.md";
  const record = async (title: string, more: Record<string, unknown> = {}) =>
    (await f.call("library.save", { item: blankItem(title, { form: "publication", ...more }), allowDuplicate: true })).item.id as string;
  return { ...f, project, rel, chapter: path.join(project.root, rel), record };
}

test("the check reports cited, missing and uncited records, and applies choices", async () => {
  const f = await withProject("scholay-check-");
  try {
    const cited = await f.record("Stilt Houses of the Mekong", { doi: "10.1000/abc.1" }),
      outside = await f.record("Roof Forms and Ritual Meaning"),
      unused = await f.record("Material Flows in Rural Housing"),
      gone = await f.record("Measured Drawings of Village Houses");
    assert.match((await f.call("citations.check", { projectId: f.project.id })).note, /cites nothing yet/);
    await fs.writeFile(
      f.chapter,
      "# Paper\n\nText.\n\n## References\n\n- Lee (2020). Stilt Houses of the Mekong.\n- Srisuk (2012). Roof forms and ritual meaning. Asian Folklore.\n- Lefebvre (1991). The Production of Space.\n- Draughtsman (2001). Measured Drawings of Village Houses.\n",
    );
    await f.call("scope.add", { projectId: f.project.id, ids: [cited, unused] });
    await f.call("library.remove", { ids: [gone] });

    let report = await f.call("citations.check", { projectId: f.project.id });
    assert.equal(report.basis, "reference-list");
    assert.equal(report.inText, 0);
    assert.deepEqual(
      report.cited.map((c: any) => [c.itemId, c.inScope, c.role, c.confidence, c.by]),
      [
        [cited, true, "consulted", "sure", "line"],
        [outside, false, null, "sure", "line"],
      ],
    );
    // A removed record is not a match.
    assert.deepEqual(
      report.missing.map((m: any) => m.text),
      ["Lefebvre (1991). The Production of Space.", "Draughtsman (2001). Measured Drawings of Village Houses."],
    );
    assert.deepEqual(report.uncited.map((u: any) => [u.itemId, u.holdsFile]), [[unused, false]]);

    // A pairing by hand wins, and "none" moves a reference to the missing list.
    await f.call("citations.choose", { projectId: f.project.id, key: report.missing[0].key, itemId: unused });
    await f.call("citations.choose", { projectId: f.project.id, key: report.cited[1].key, itemId: null });
    report = await f.call("citations.check", { projectId: f.project.id });
    assert.deepEqual(
      report.cited.map((c: any) => [c.itemId, c.confidence]),
      [
        [cited, "sure"],
        [unused, "chosen"],
      ],
    );
    assert.equal(report.missing.length, 2);
    await f.call("citations.choose", { projectId: f.project.id, key: report.missing[0].key, clear: true });
    await f.call("citations.choose", { projectId: f.project.id, key: report.cited[1].key, clear: true });

    const applied = await f.call("citations.apply", { projectId: f.project.id, cite: [cited, outside], release: [unused] });
    assert.deepEqual([applied.cited, applied.consulted, applied.released, applied.kept], [2, 0, 1, 0]);
    report = await f.call("citations.check", { projectId: f.project.id });
    assert.deepEqual(
      report.cited.map((c: any) => [c.inScope, c.role]),
      [
        [true, "cited"],
        [true, "cited"],
      ],
    );
    assert.deepEqual(report.uncited, []);
    // Released, not deleted: the record is still in the library.
    assert.ok(f.store.items().some((i) => i.id === unused && !i.removed));
    // Every step can be taken back, the last first.
    for (const token of [...applied.undo].reverse()) await f.call("library.undo", { token });
    report = await f.call("citations.check", { projectId: f.project.id });
    assert.deepEqual(
      report.cited.map((c: any) => [c.inScope, c.role]),
      [
        [true, "consulted"],
        [false, null],
      ],
    );
    assert.deepEqual(report.uncited.map((u: any) => u.itemId), [unused]);

    // An assistant may read the check freely; changing the scope asks the person; a pairing is the person's own.
    assert.deepEqual(
      ["citations.check", "citations.map", "citations.apply", "citations.addRecords", "citations.choose"].map((n) => f.engine.catalogue.get(n).policy),
      ["free", "free", "confirm", "confirm", "never"],
    );
  } finally {
    await f.close();
  }
});

test("a cited work without a record becomes a reference-only record from its bibliography entry", async () => {
  const f = await withProject("scholay-refs-");
  try {
    const held = await f.record("Houses on Posts", { authors: "Lassen, Ulrik", metadata: { year: 2013 } });
    const key = f.store.item(held)!.citekey!;
    const dir = path.join(f.project.root, "manuscript");
    await fs.writeFile(
      path.join(dir, "references.bib"),
      "@book{Old1991,\n  title = {The Production of Space},\n  author = {Lefebvre, Henri},\n  year = {1991},\n  publisher = {Blackwell},\n  address = {Oxford}\n}\n@article{NoTitle2000, author = {Nobody}}\n",
    );
    await fs.appendFile(path.join(dir, "manuscript.yaml"), "bibliography:\n  - references.bib\n");
    await fs.writeFile(f.chapter, `# Introduction\n\nHouses stand on posts [@${key}, p. 1]. Space is produced [@Old1991, p. 26]. Elsewhere [@ghost2020; @NoTitle2000].\n`);

    let report = await f.call("citations.check", { projectId: f.project.id });
    assert.equal(report.basis, "citations");
    assert.deepEqual(report.cited.map((c: any) => [c.key, c.by, c.inScope]), [[key, "key", false]]);
    assert.deepEqual(report.missing.map((m: any) => [m.key, m.uses, m.hasEntry]), [["Old1991", 1, true], ["ghost2020", 1, false], ["NoTitle2000", 1, true]]);

    const added = await f.call("citations.addRecords", { projectId: f.project.id });
    assert.deepEqual(added.made.map((m: any) => [m.key, m.title]), [["Old1991", "The Production of Space"]]);
    assert.deepEqual(added.skipped.map((s: any) => s.key), ["ghost2020", "NoTitle2000"]);
    const made = f.store.item(added.made[0].itemId)!;
    assert.equal(made.authors, "Lefebvre, Henri");
    assert.deepEqual(
      [made.metadata.year, made.metadata.publisher, made.metadata.address, made.metadata.entryType, made.metadata.citationKey],
      ["1991", "Blackwell", "Oxford", "book", "Old1991"],
    );
    // Each field says it came from the bibliography; the record has no file.
    assert.deepEqual([made.provenance.title, made.provenance.authors, made.provenance["metadata.year"]], ["bib", "bib", "bib"]);
    assert.equal(f.store.assetsOf(made.id).length, 0);

    report = await f.call("citations.check", { projectId: f.project.id });
    assert.deepEqual(
      report.cited.map((c: any) => [c.key, c.by, c.role, c.inScope, c.noFile]),
      [
        [key, "key", "consulted", false, true],
        ["Old1991", "key", "cited", true, true],
      ].map((r, i) => (i === 0 ? [key, "key", null, false, true] : r)),
    );
    assert.deepEqual(report.missing.map((m: any) => m.key), ["ghost2020", "NoTitle2000"]);
    // The citation resolves to the record, and says there is no file to open.
    const cites = await f.call("citations.list", { projectId: f.project.id });
    assert.deepEqual(cites.map((c: any) => [c.key, c.status]), [[key, "no-file"], ["Old1991", "no-file"], ["ghost2020", "no-record"], ["NoTitle2000", "no-record"]]);
    // Asked again, nothing is made twice.
    assert.deepEqual((await f.call("citations.addRecords", { projectId: f.project.id })).made, []);

    for (const token of [...added.undo].reverse()) await f.call("library.undo", { token });
    assert.equal(f.store.item(made.id)!.removed, true);
    assert.deepEqual((await f.call("citations.check", { projectId: f.project.id })).missing.map((m: any) => m.key), ["Old1991", "ghost2020", "NoTitle2000"]);
  } finally {
    await f.close();
  }
});

test("the map ties each citing sentence to its works, and follows the manuscript's versions", async () => {
  const f = await withProject("scholay-map-");
  try {
    const inProject = await f.record("Stilt Houses of the Mekong", { citekey: "lee2020" }),
      outside = await f.record("Roof Forms and Ritual Meaning", { citekey: "srisuk2012" }),
      unused = await f.record("Material Flows in Rural Housing");
    await f.call("scope.add", { projectId: f.project.id, ids: [inProject, unused] });
    const text = "# Beliefs\n\nStilt houses answer the flood [@lee2020, p. 3]. A second sentence has none.\n\nThe roof carries meaning [@srisuk2012; @ghost].\n";
    await fs.writeFile(f.chapter, text);
    await f.call("manuscript.record", { projectId: f.project.id });

    const map = await f.call("citations.map", { projectId: f.project.id });
    assert.deepEqual(map.chapters.map((c: any) => [c.title, c.sentences.map((s: any) => s.keys)]), [["Beliefs", [["lee2020"], ["srisuk2012", "ghost"]]]]);
    assert.deepEqual(
      map.sources.map((s: any) => [s.key, s.itemId, s.inScope, s.uses]),
      [
        ["lee2020", inProject, true, 1],
        ["srisuk2012", outside, false, 1],
        ["ghost", null, false, 1],
      ],
    );
    assert.deepEqual(map.uncited.map((u: any) => u.itemId), [unused]);
    assert.equal(map.since, undefined);

    // The map follows the manuscript's versions: the version just recorded, against the text before it.
    const history = await f.call("manuscript.history", { projectId: f.project.id });
    const v = history.find((r: any) => r.kind === "change" && r.version !== null);
    const at = await f.call("citations.map", { projectId: f.project.id, rowId: v.id });
    assert.deepEqual(at.chapters.map((c: any) => [c.kept, c.sentences.map((s: any) => s.fresh)]), [[true, [true, true]]]);
    assert.deepEqual(at.sources.map((s: any) => [s.key, s.fresh]), [["lee2020", true], ["srisuk2012", true], ["ghost", true]]);
    assert.deepEqual(at.since, { rowId: v.before, dropped: [] });

    // An open proposal is mapped as the text would read, against the text on disk.
    const reworded = await f.call("manuscript.propose", {
      projectId: f.project.id,
      change: {
        reason: "Drop one citation, add another",
        evidence: [],
        edits: [{ path: f.rel, version: digest(text), before: "The roof carries meaning [@srisuk2012; @ghost].", after: "The roof carries meaning [@srisuk2012]. Floods return [@lee2020]." }],
      },
    });
    const open = await f.call("citations.map", { projectId: f.project.id, rowId: reworded.id });
    assert.deepEqual(
      open.chapters[0].sentences.map((s: any) => [s.keys, !!s.fresh]),
      [
        [["lee2020"], false],
        [["srisuk2012"], true],
        [["lee2020"], true],
      ],
    );
    assert.deepEqual(
      open.sources.filter((s: any) => s.uses).map((s: any) => [s.key, s.uses, !!s.fresh]),
      [
        ["lee2020", 2, false],
        ["srisuk2012", 1, false],
      ],
    );
    assert.deepEqual(open.since.dropped.map((d: any) => d.key), ["ghost"]);
    // Nothing was written, so the text on disk still maps as before.
    assert.deepEqual(
      (await f.call("citations.map", { projectId: f.project.id })).sources.map((s: any) => [s.key, s.uses]),
      [
        ["lee2020", 1],
        ["srisuk2012", 1],
        ["ghost", 1],
      ],
    );
    await assert.rejects(f.call("citations.map", { projectId: f.project.id, rowId: "no-such-row" }), /not in the history/);
  } finally {
    await f.close();
  }
});
