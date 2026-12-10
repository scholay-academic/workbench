// A presentation as a candidate: an editable PPTX written by Pandoc in the sandbox, a preview and the source.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { engineFixture } from "../helpers.ts";
import { readZip } from "../../packages/engine/kernel/zip.ts";
import { deckMarkdown, deckPreview } from "../../packages/engine/outputs/deck.ts";
import { findProgram, sandboxState } from "../../packages/engine/outputs/sandbox.ts";

// Found as the engine finds a program, on every system (Windows has no /usr/bin/which).
const have = (p: string) => !!findProgram(p);
// Worked out before any test is declared: npm test exits once every test it knows of has run (--test-force-exit),
// so a test declared after an await would not be known in time.
const canBuildDeck = (await sandboxState()).backend && have("pandoc") ? false : "needs a sandbox and Pandoc";
const deck = {
  title: "Stilt houses of Riverton",
  author: "A. Researcher",
  slides: [
    { title: "The question", bullets: ["Why are the houses raised?", "What changed after 1995? *not emphasis*"], notes: "Open with the map.\n\nThen the question." },
    { title: "Materials", bullets: [], table: { headers: ["Material", "Houses"], rows: [["Timber", "13"], ["Concrete | brick", "4"]] } },
    { title: "Enclosure", bullets: ["Records, not houses"], chart: { title: "Ground floor", data: [{ label: "Open", value: 5 }, { label: "Closed", value: 12 }] } },
  ],
};

test("a deck is written as Pandoc reads it, with its text taken literally", () => {
  const md = deckMarkdown(deck as any);
  assert.match(md, /^---\ntitle: "Stilt houses of Riverton"\nauthor: "A\. Researcher"\n---\n\n# The question\n\n- Why are the houses raised\?\n- What changed after 1995\? \\\*not emphasis\\\*\n/);
  assert.match(md, /::: notes\nOpen with the map\.\n\nThen the question\.\n\n:::/);
  assert.match(md, /\| Material \| Houses \|\n\| --- \| --- \|\n\| Timber \| 13 \|\n\| Concrete \\\| brick \| 4 \|/);
  // A chart's numbers are a table in the deck; the preview draws it.
  assert.match(md, /\| Ground floor \|  \|\n\| --- \| --- \|\n\| Open \| 5 \|\n\| Closed \| 12 \|/);
  const html = deckPreview(deck as any);
  assert.match(html, /<svg[^>]*>.*<rect[^>]*width="150"[^>]*\/>.*<rect[^>]*width="360"/s);
  assert.match(html, /Concrete \| brick/);
});

test("the deck is made in a new candidate folder: PPTX, preview and source; the limits hold", { skip: canBuildDeck }, async () => {
  const f = await engineFixture("scholay-deck-");
  try {
    const project = await f.call("projects.create", { name: "Deck", folder: path.join(f.root, "p") });
    const before = await fs.readdir(project.root);
    const made = await f.call("artefacts.deck", { projectId: project.id, deck });
    assert.deepEqual([made.slides, made.charts], [4, 1]); // the title slide and the three given
    assert.deepEqual(made.files.map((x: any) => x.path), ["deck.pptx", "preview.html", "deck.json", "deck.md"]);
    assert.match(made.note, /table of its numbers/);
    const folder = await f.engine.outputs.analyses.folder(project.id, made.folder);
    // A real presentation: the title slide and one slide a heading, speaker notes, and a table that is a table.
    // Read with the engine's own ZIP reader, on every system (Windows has no unzip).
    const entries = readZip(await fs.readFile(path.join(folder, "deck.pptx")));
    const names = entries.map((e) => e.name);
    assert.equal(names.filter((l) => /^ppt\/slides\/slide\d+\.xml$/.test(l)).length, 4);
    assert.ok(names.includes("ppt/notesSlides/notesSlide1.xml"));
    const slide = entries.find((e) => e.name === "ppt/slides/slide3.xml")!.bytes.toString("utf8");
    assert.match(slide, /<a:tbl>/);
    assert.match(slide, /Concrete \| brick/);
    assert.equal(JSON.parse(await fs.readFile(path.join(folder, "deck.json"), "utf8")).slides.length, 3);
    // Nothing is written in the project, and a second deck is a second folder.
    assert.deepEqual(await fs.readdir(project.root), before);
    const again = await f.call("artefacts.deck", { projectId: project.id, deck });
    assert.notEqual(again.folder, made.folder);
    assert.deepEqual((await fs.readdir(path.join(f.root, "data", "staging")).catch(() => [])).filter((n) => n.startsWith("deck-")), []);
    // At most 80 slides, 12 bullets, 10 columns by 20 rows, 24 points.
    const slide1 = deck.slides[0];
    await assert.rejects(f.call("artefacts.deck", { projectId: project.id, deck: { ...deck, slides: Array.from({ length: 81 }, () => slide1) } }), /<=80 items/);
    await assert.rejects(f.call("artefacts.deck", { projectId: project.id, deck: { ...deck, slides: [{ ...slide1, bullets: Array.from({ length: 13 }, () => "x") }] } }), /<=12 items/);
    await assert.rejects(f.call("artefacts.deck", { projectId: project.id, deck: { ...deck, slides: [{ title: "T", table: { headers: Array.from({ length: 11 }, () => "h"), rows: [] } }] } }), /<=10 items/);
    await assert.rejects(f.call("artefacts.deck", { projectId: project.id, deck: { ...deck, slides: [{ title: "T", chart: { data: Array.from({ length: 25 }, (_, i) => ({ label: String(i), value: i })) } }] } }), /<=24 items/);
    assert.equal(f.engine.catalogue.get("artefacts.deck").policy, "free");
  } finally {
    await f.close();
  }
});
