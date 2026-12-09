// Works (writing model, 8): each purpose's latest build. A build started with formats is found under the purpose
// whose output it made. Found on the thesis on 2026-12-07: its current PDF and Word builds had been started with
// formats by an assistant, and the sidebar said "not built" for both. A purpose that names parts, a template, an
// exporter, a school's formatting or another manuscript makes something else and is never matched. A build by
// formats that was stopped or interrupted made nothing and stands for no purpose: counted, it would show in the
// Works list as a dated build with no warning (found in review on 2026-12-07).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { engineFixture } from "../helpers.ts";
import { BuildSchema, madeForPurpose, type BuildFormat } from "../../packages/core/outputs.ts";
import type { Purpose } from "../../packages/core/genres.ts";
import { digest } from "../../packages/engine/kernel/files.ts";

test("a build by formats made the output of a purpose that names nothing beyond those formats of the main manuscript", () => {
  const main = { id: "main", partsWithRoles: false };
  const b = (formats: string[], extra: Record<string, unknown> = {}) => BuildSchema.parse({ id: "b", createdAt: 1, status: "candidate", formats, inputs: {}, ...extra });
  const p = (formats: BuildFormat[], extra: Partial<Purpose> = {}) => ({ id: "x", name: "X", formats, ...extra });

  // The same formats of the main manuscript, whether the purpose names it or not, in any order.
  assert.ok(madeForPurpose(b(["pdf"]), p(["pdf"]), main));
  assert.ok(madeForPurpose(b(["pdf"]), p(["pdf"], { manuscript: "main" }), main));
  assert.ok(madeForPurpose(b(["word", "pdf"]), p(["pdf", "word"]), main));
  // Another format, or only some of the purpose's.
  assert.ok(!madeForPurpose(b(["pdf"]), p(["word"]), main));
  assert.ok(!madeForPurpose(b(["pdf"]), p(["pdf", "word"]), main));
  // More formats than the purpose's: a candidate or a delivered build made its output; a failed one may have failed
  // on the other format.
  assert.ok(madeForPurpose(b(["pdf", "word"]), p(["pdf"]), main));
  assert.ok(madeForPurpose(b(["pdf", "word"], { status: "sealed", delivery: "d1" }), p(["word"]), main));
  assert.ok(!madeForPurpose(b(["pdf", "word"], { status: "failed" }), p(["pdf"]), main));
  // With the purpose's own formats, a failed build failed on its output: it is the latest attempt, shown as failed.
  assert.ok(madeForPurpose(b(["pdf"], { status: "failed" }), p(["pdf"]), main));
  // A stopped or interrupted build by formats made nothing to show: it stands for no purpose, whatever it was of.
  for (const status of ["cancelled", "interrupted"]) {
    assert.ok(!madeForPurpose(b(["pdf"], { status }), p(["pdf"]), main), status);
    assert.ok(!madeForPurpose(b(["pdf", "word"], { status }), p(["pdf"]), main), status);
    assert.ok(!madeForPurpose(b(["pdf", "word"], { status }), p(["pdf", "word"]), main), status);
  }
  // A purpose that names anything beyond its formats makes something else, even where it restates the manuscript's own.
  for (const extra of [{ manuscript: "group-meeting" }, { parts: ["chapter"] }, { template: "scholay-paper@1" }, { word: "native-thesis" }, { templateVersion: "school-native-1" }, { against: "filing" }] as Partial<Purpose>[])
    assert.ok(!madeForPurpose(b(["pdf"]), p(["pdf"], extra), main), JSON.stringify(extra));
  // A main manuscript whose parts have roles is not what a build by formats read (it reads the chapters).
  assert.ok(!madeForPurpose(b(["pdf"]), p(["pdf"]), { id: "main", partsWithRoles: true }));
  // A build of a purpose made that purpose's output and no other, whatever the two name.
  assert.ok(madeForPurpose(b(["pdf"], { purpose: "x" }), p(["pdf"], { template: "scholay-paper@2" }), main));
  assert.ok(!madeForPurpose(b(["pdf"], { purpose: "review-copy" }), p(["pdf"]), main));
});

test("the Works list and the Output page name a build started with formats under the purpose whose output it made", async () => {
  const f = await engineFixture("scholay-latest-");
  try {
    const p = await f.call("projects.create", { name: "Thesis", folder: path.join(f.root, "projects", "Thesis"), genre: "thesis" });
    const chapter = "manuscript/chapters/01-introduction.md";
    const digestOf = async (rel: string) => digest(await fs.readFile(path.join(p.root, rel)));
    const inputs = { "manuscript/manuscript.yaml": await digestOf("manuscript/manuscript.yaml"), [chapter]: await digestOf(chapter) };
    // Build records as the engine leaves them, one second apart, newest last.
    let n = 0;
    const record = async (extra: Record<string, unknown>) => {
      n += 1;
      const b = BuildSchema.parse({ id: `b${n}`, createdAt: n * 1000, endedAt: n * 1000 + 500, status: "candidate", inputs, outputRoot: "data", ...extra });
      const file = path.join(p.root, ".scholay", "builds", `${b.id}.json`);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, JSON.stringify(b));
      return b.id;
    };
    const listed = async () => (await f.call("purposes.list", { projectId: p.id })).purposes;
    // The Output page reads purposes.list and the sidebar's Works list project.summary: they name the same builds.
    const latest = async () => {
      const page = await listed();
      const works = (await f.call("project.summary", { projectId: p.id })).purposes;
      assert.deepEqual(works.map((x: any) => [x.id, x.latest]), page.map((x: any) => [x.id, x.latest]));
      return Object.fromEntries(page.map((x: any) => [x.id, x.latest?.buildId ?? null]));
    };
    const none = { "review-copy": null, "editable-copy": null, "web-page": null, slides: null };
    assert.deepEqual(await latest(), none);

    // As on the thesis on 2026-12-06: the PDF, then the Word file, each built with formats.
    const pdf = await record({ formats: ["pdf"] });
    const word = await record({ formats: ["word"] });
    assert.deepEqual(await latest(), { ...none, "review-copy": pdf, "editable-copy": word });
    assert.deepEqual((await listed()).find((x: any) => x.id === "review-copy").latest, { buildId: pdf, status: "candidate", at: 1500, formats: ["pdf"], cleared: false, olderThanText: false, rebuild: "text-only" });

    // The newest build that made the output is the latest, however it was started.
    const own = await record({ formats: ["pdf"], purpose: "review-copy", purposeName: "PDF" });
    assert.deepEqual(await latest(), { ...none, "review-copy": own, "editable-copy": word });
    // A newer build by formats that was stopped before its inputs were read, or that the engine was closed under
    // (recover() ends it when the engine starts again), made nothing: the good builds stay the latest.
    await record({ formats: ["pdf"], status: "cancelled", error: "Build cancelled", inputs: {} });
    await record({ formats: ["word"], status: "interrupted", endedAt: Date.now(), error: "The engine stopped while this build ran" });
    assert.deepEqual(await latest(), { ...none, "review-copy": own, "editable-copy": word });
    await record({ formats: ["pdf"], status: "cancelled", error: "Build cancelled", inputs: {} });
    const pdfAgain = await record({ formats: ["pdf"] });
    await record({ formats: ["pdf"], status: "interrupted", error: "The engine stopped while this build ran" });
    assert.deepEqual(await latest(), { ...none, "review-copy": pdfAgain, "editable-copy": word });
    const both = await record({ formats: ["pdf", "word"] });
    assert.deepEqual(await latest(), { ...none, "review-copy": both, "editable-copy": both });
    // A failed PDF and Word build may have failed on either format: it stands for neither.
    const failedBoth = await record({ formats: ["pdf", "word"], status: "failed", error: "word-footnotes: 2 footnote markers and 1 notes in Word" });
    assert.deepEqual(await latest(), { ...none, "review-copy": both, "editable-copy": both });
    // A failed build of the purpose's own formats is its latest attempt, as a failed build of the purpose is.
    const failedWord = await record({ formats: ["word"], status: "failed", error: "The native exporter failed" });
    // A build still running is nobody's latest yet; a build of another purpose is that purpose's alone.
    await record({ formats: ["pdf"], status: "running" });
    const page = await record({ formats: ["html"], purpose: "web-page", purposeName: "Web page" });
    assert.deepEqual(await latest(), { "review-copy": both, "editable-copy": failedWord, "web-page": page, slides: null });

    // The project's own purposes. One that names the main manuscript is matched; one that names parts, a template,
    // an exporter, a school's formatting or another manuscript is not, though a build of its own still counts.
    const meeting = await f.call("manuscripts.add", { projectId: p.id, title: "Group meeting", format: "markdown" });
    await fs.writeFile(
      path.join(p.root, "purposes.yaml"),
      [
        "purposes:",
        "  - { id: whole, name: Whole thesis, manuscript: main, formats: [pdf] }",
        "  - { id: both, name: PDF and Word, formats: [word, pdf] }",
        "  - { id: chapters, name: Chapters only, parts: [chapter], formats: [pdf] }",
        "  - { id: paper, name: Paper template, template: scholay-paper@1, formats: [pdf] }",
        "  - { id: native, name: Native Word, word: native-thesis, formats: [word] }",
        "  - { id: school, name: School format, templateVersion: school-native-1, formats: [word] }",
        `  - { id: meeting, name: Group meeting, manuscript: ${meeting.id}, formats: [pdf] }`,
        "",
      ].join("\n"),
    );
    // A purpose build newer than every PDF built by formats: it is the build of a purpose no longer listed, not "whole"'s.
    await record({ formats: ["pdf"], purpose: "review-copy", purposeName: "PDF" });
    const chapters = await record({ formats: ["pdf"], purpose: "chapters", purposeName: "Chapters only" });
    const purposes = { whole: both, both: failedBoth, chapters, paper: null, native: null, school: null, meeting: null };
    assert.deepEqual(await latest(), purposes);

    // The text moved on since: the latest built by formats is older than the text, as a purpose's own build is.
    await fs.appendFile(path.join(p.root, chapter), "One more sentence.\n");
    assert.equal((await listed()).find((x: any) => x.id === "whole").latest.olderThanText, true);

    // A main manuscript that lists parts with roles: a build by formats read its chapters, so it stands for no purpose.
    await fs.writeFile(path.join(p.root, "manuscript/manuscript.yaml"), "title: Thesis\nauthors: []\nchapters: []\nparts:\n  - { file: chapters/01-introduction.md, role: chapter }\n");
    assert.deepEqual(await latest(), { ...purposes, whole: null, both: null });

    // Nothing was written into the builds' records: a build by formats still names no purpose.
    const builds = (await f.call("outputs.builds", { projectId: p.id })).builds;
    assert.deepEqual([pdf, word, both].map((id) => builds.find((x: any) => x.id === id).purpose), [undefined, undefined, undefined]);
  } finally {
    await f.close();
  }
});
