// The project's main view (writing-model 8, milestone R12): contents, works and progress, the same frame for every genre.
// Parts with roles in place of chapters; the whole text only with a reading order; Obsidian syntax found in a
// manuscript; purposes with their latest build; the timeline with the next thing due.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { engineFixture } from "../helpers.ts";
import { obsidianSyntax } from "../../packages/core/obsidian-syntax.ts";
import { nextDue } from "../../packages/engine/projects/summary.ts";

test("Obsidian's own syntax is found in a manuscript; Scholay Markdown, code and raw LaTeX are not", () => {
  const text = [
    "# Chapter",
    "See [[Field notes]] and ![[Interview summary]].",
    "A figure: ![[figures/house.png|Stilt house]] and ![](figures/x.jpg).",
    "> [!note] Remember",
    "A paragraph to quote. ^p12",
    "%% to check %%",
    "A note^[With a footnote.] and x^2^ and [@Li2020, p. 4] and [ຮືອນ]{lang=lo}.",
    "`[[not a link]]`",
    "```",
    "[[inside code]]",
    "```",
    "\\begin{figure}",
    "%% a TeX comment, not Obsidian's",
    "\\end{figure}",
  ].join("\n");
  assert.deepEqual(
    obsidianSyntax(text).map((m) => [m.kind, m.line]),
    [
      ["wikilink", 2],
      ["embed", 2],
      ["callout", 4],
      ["block-ref", 5],
      ["comment", 6],
    ],
  );
  assert.deepEqual(obsidianSyntax("# Clean\n\nText with [@key] only.\n"), []);
});

test("the next thing due is the first deadline or date not yet passed", () => {
  const o = [
    { id: "a", date: "2026-11-30" },
    { id: "b", date: "2026-12-01", deadline: "2026-12-20" },
    { id: "c", date: "2026-12-10" },
  ];
  assert.deepEqual(nextDue(o, "2026-12-04"), { id: "c", date: "2026-12-10", due: "2026-12-10", days: 6 });
  assert.equal(nextDue(o, "2026-12-11")?.id, "b");
  assert.equal(nextDue(o, "2026-12-21"), null);
});

test("a patent's contents are its parts with roles, with no whole text; its works and timeline are the same frame", async () => {
  const f = await engineFixture("scholay-main-view-");
  try {
    const p = await f.call("projects.create", { name: "Keyboard", folder: path.join(f.root, "Keyboard"), genre: "patent" });
    let s = await f.call("project.summary", { projectId: p.id });
    assert.equal(s.genre, "patent");
    assert.equal(s.wholeText, false);
    const [main] = s.manuscripts;
    // A patent is an invention unless another kind is chosen (R13): request, claims, description, drawings, abstract.
    assert.deepEqual(main.parts.map((x: any) => [x.role, x.title]).slice(1), [["claims", "Claims"], ["description", "Description"], ["drawings", "Drawings"], ["abstract", "Abstract"]]);
    assert.equal(main.parts[0].role, "request");
    assert.equal(main.ordered, false);
    assert.ok(main.roles.includes("drawings"));
    await assert.rejects(f.call("manuscript.reading", { projectId: p.id }), /no reading order/);
    assert.equal((await f.call("manuscripts.list", { projectId: p.id }))[0].ordered, false);

    // A part of a role the genre has; a chapter is not one.
    const added = await f.call("manuscript.addChapter", { projectId: p.id, title: "Figure", role: "abstract-drawing" });
    assert.equal(added.role, "abstract-drawing");
    await assert.rejects(f.call("manuscript.addChapter", { projectId: p.id, title: "Introduction", role: "chapter" }), /no part of the kind/);

    // Obsidian syntax in a part is counted on it.
    await fs.writeFile(path.join(p.root, main.parts[2].path), "# Description\n\nAs in [[prior art notes]].\n");
    s = await f.call("project.summary", { projectId: p.id });
    assert.deepEqual(s.manuscripts[0].parts.map((x: any) => [x.role, x.obsidian]), [["request", 0], ["claims", 0], ["description", 1], ["drawings", 0], ["abstract", 0], ["abstract-drawing", 0]]);
    assert.equal(s.obsidian, 1);

    // Works: the genre's purposes with no build yet; no deliveries.
    assert.deepEqual(s.purposes.map((x: any) => [x.id, x.latest]), [["claims-description", null], ["review-copy", null], ["filing-package", null], ["replacement-pages", null]]);
    assert.deepEqual([s.deliveries.count, s.deliveries.last], [0, null]);

    // Progress: an occasion of the genre's kinds, the next thing due.
    const soon = new Date(Date.now() + 3 * 86_400_000);
    const day = `${soon.getFullYear()}-${String(soon.getMonth() + 1).padStart(2, "0")}-${String(soon.getDate()).padStart(2, "0")}`;
    await f.call("occasions.add", { projectId: p.id, kind: "filing", title: "File the application", date: day });
    await f.call("occasions.add", { projectId: p.id, kind: "notice", title: "Office notice", date: "2026-01-05" });
    s = await f.call("project.summary", { projectId: p.id });
    assert.deepEqual(s.occasions.map((o: any) => o.title), ["Office notice", "File the application"]);
    assert.deepEqual([s.next.title, s.next.days], ["File the application", 3]);
  } finally {
    await f.close();
  }
});

test("a thesis has its whole text and chapters; a companion is listed with its parts and takes a section", async () => {
  const f = await engineFixture("scholay-main-view-thesis-");
  try {
    const p = await f.call("projects.create", { name: "Thesis", folder: path.join(f.root, "Thesis"), genre: "thesis" });
    const companion = await f.call("manuscripts.add", { projectId: p.id, title: "Group meeting", format: "markdown" });
    await f.call("manuscript.addChapter", { projectId: p.id, title: "Results", manuscriptId: companion.id });
    const s = await f.call("project.summary", { projectId: p.id });
    assert.equal(s.wholeText, true);
    const [main, slides] = s.manuscripts;
    assert.deepEqual([main.role, main.ordered, main.roles, main.parts.map((x: any) => x.role)], ["main", true, ["chapter"], ["chapter"]]);
    assert.deepEqual([slides.role, slides.title, slides.parts.map((x: any) => x.title)], ["companion", "Group meeting", ["Group meeting", "Results"]]);
    assert.deepEqual(s.purposes.map((x: any) => x.id), ["review-copy", "editable-copy", "web-page", "slides"]);
    assert.ok((await f.call("manuscript.reading", { projectId: p.id })).chapters.length);
    // The card says the genre.
    assert.equal((await f.call("projects.cards", {})).find((c: any) => c.id === p.id).genre, "thesis");
  } finally {
    await f.close();
  }
});
