// Outputs: what a build's fixed inputs are, the build itself through the
// sandbox, the three review records and sealing. The builds run the real
// programs (Pandoc, XeLaTeX); a test that needs one that is missing is skipped
// and says so.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { cslItem, cslName, latexCandidates, latexMacroValues, latexFootnotes, latexReferences, markdownFootnotes, markdownImages, markdownLanguageSpans, obsidianEmbedsToPandoc, parseTemplateName, texLogProblems } from "../../packages/core/outputs.ts";
import { latexInputs } from "../../packages/engine/outputs/inputs.ts";
import { findProgram, sandboxProfile, sandboxState, windowsToolClosed } from "../../packages/engine/outputs/sandbox.ts";
import { digest } from "../../packages/engine/kernel/files.ts";
import { engineFixture } from "../helpers.ts";
import { makePdf, paragraph } from "../pdf.ts";

const have = (name: string) => !!findProgram(name);
const isolated = !!(await sandboxState()).backend;
const canBuild = isolated && have("pandoc") && have("latexmk") && have("xelatex");
/** XeLaTeX under the user folder is found, and the sandbox refuses it before any grant. TeX Live at C:\texlive still runs. */
const latexInHome = ["latexmk", "xelatex", "biber"].some((name) => {
  const program = findProgram(name);
  return !!program && windowsToolClosed(program);
});
const latexClosed = "XeLaTeX is installed inside the user folder, which the sandbox keeps closed; TeX Live's default, C:\\texlive, is outside it";
/** This paper cites a work with a Thai title and marks Lao: its glyph check passes with the Thai and Lao fonts macOS ships. Elsewhere the template takes other fonts, which a machine may lack. */
const paperFonts = process.platform === "darwin";

test("a LaTeX file's references are read without running TeX; what cannot be followed is said", () => {
  const r = latexReferences(String.raw`\documentclass{ctexart}
\usepackage{styles/local}
\input{chapters/one} % \input{not/this}
\include{chapters/two.tex}
\addbibresource{bib/refs.bib}
\bibliography{a,b}
\graphicspath{{figures/}{img/}}
\includegraphics[width=2cm]{plan}
\includegraphics{\LogoValue}
\newcommand{\fig}[1]{\includegraphics{#1}}
\write18{rm -rf x}
`);
  assert.deepEqual(r.references.map((x) => [x.kind, x.target]), [
    ["input", "chapters/one"],
    ["input", "chapters/two.tex"],
    ["bib", "bib/refs.bib"],
    ["bib", "a"],
    ["bib", "b"],
    ["graphics", "plan"],
    ["package", "ctexart"],
    ["package", "styles/local"],
  ]);
  assert.deepEqual(r.unresolved.map((x) => x.target), [String.raw`\LogoValue`]);
  assert.deepEqual(r.forbidden, [String.raw`\write18`]);
  assert.deepEqual(r.graphicsPaths, ["figures/", "img/"]);
  assert.deepEqual(latexCandidates({ kind: "graphics", target: "plan", line: 1 }, ["figures/"]).slice(0, 7), ["plan", "plan.pdf", "plan.png", "plan.jpg", "plan.jpeg", "figures/plan", "figures/plan.pdf"]);
  assert.deepEqual(latexCandidates({ kind: "input", target: "chapters/one", line: 1 }), ["chapters/one.tex", "chapters/one"]);
  // A value set through a one-argument setter, or defined as plain text, can be known.
  const values = latexMacroValues([String.raw`\newcommand{\LogoValue}{}
\newcommand{\LogoPath}[1]{\renewcommand{\LogoValue}{#1}}
\newcommand{\Plain}{figures/a.png}`, String.raw`\LogoPath{figures/cover/logo.png}`]);
  assert.equal(values.get("LogoValue"), "figures/cover/logo.png");
  assert.equal(values.get("Plain"), "figures/a.png");
});

test("Markdown: images, hand notes, language spans, Obsidian embeds; a record as a CSL item", () => {
  const text = "![a](figures/a.png) ![[plan.png|The plan]] ![web](https://example.org/x.png)\n\n```\n![no](code.png)\n```\nText[^1] and ^[inline].\n\n[^1]: note\n\n[ເຮືອນ]{lang=lo} [เรือน]{.term lang=th}";
  assert.deepEqual(markdownImages(text), ["figures/a.png", "plan.png"]);
  assert.equal(markdownFootnotes(text), 2);
  assert.deepEqual(markdownLanguageSpans(text).map((s) => s.lang), ["lo", "th"]);
  assert.equal(obsidianEmbedsToPandoc("![[plan.png|The plan]]", () => "figures/plan one.png"), "![The plan](figures/plan%20one.png)");
  assert.deepEqual(cslName("Lassen, Ulrik"), { family: "Lassen", given: "Ulrik" });
  assert.deepEqual(cslName("Ulrik Lassen"), { family: "Lassen", given: "Ulrik" });
  assert.deepEqual(cslName("王某某"), { literal: "王某某" });
  const item: any = { id: "i", citekey: "lassen2013houses", title: "Houses on Posts", authors: "Lassen, Ulrik; 王某某", doi: "10.1/x", metadata: { year: "2013", journal: "Journal of Houses", volume: 3, pages: "1-9" } };
  const csl = cslItem(item) as any;
  assert.equal(csl.id, "lassen2013houses");
  assert.equal(csl.type, "article-journal");
  assert.deepEqual(csl.issued, { "date-parts": [[2013]] });
  assert.equal(csl.author.length, 2);
  assert.equal((cslItem({ ...item, metadata: { publisher: "Press", year: 2001 } }) as any).type, "book");
  assert.deepEqual(parseTemplateName("scholay-paper@1"), { id: "scholay-paper", version: 1 });
  assert.equal(parseTemplateName("../x@1"), null);
  assert.deepEqual(texLogProblems("LaTeX Warning: Citation `k1' on page 3 undefined on input line 9.\nLaTeX Warning: There were undefined references.").undefined, ["k1"]);
});

test("the sandbox profile denies the network, confines writes and hides the project", () => {
  const p = sandboxProfile({ write: ["/tmp/stage one"], deny: ["/Users/x/project"] });
  assert.match(p, /\(deny network\*\)/);
  assert.match(p, /\(deny file-write\*\)/);
  assert.match(p, /\(allow file-write\* \(subpath "\/tmp\/stage one"\)/);
  assert.match(p, /\(deny file-read\* \(subpath "\/Users\/x\/project"\)\)/);
});

/** A LaTeX project made by hand in the new layout, as an imported one is. */
async function latexProject(f: Awaited<ReturnType<typeof engineFixture>>, more: Record<string, string> = {}) {
  const root = path.join(f.root, "projects", "latex");
  const id = "11111111-1111-4111-8111-111111111111";
  const files: Record<string, string> = {
    "scholay.project.json": JSON.stringify({ format: 2, id, name: "LaTeX paper", createdAt: 1, manuscript: { format: "latex", file: "manuscript/manuscript.yaml" }, protectedPaths: [] }),
    "manuscript/manuscript.yaml": "title: LaTeX paper\nentry: paper/main.tex\n",
    "paper/main.tex": String.raw`\documentclass{article}
\usepackage[backend=biber]{biblatex}
\usepackage{graphicx}
\addbibresource{refs.bib}
\newcommand{\FigValue}{}
\newcommand{\FigPath}[1]{\renewcommand{\FigValue}{#1}}
\FigPath{figures/box.png}
\begin{document}
\input{sections/one}
\includegraphics[width=2cm]{\FigValue}
\printbibliography
\end{document}
`,
    "paper/sections/one.tex": "A house on posts \\cite[p.~3]{lassen2013}.\n",
    "paper/refs.bib": "@book{lassen2013, title={Houses on Posts}, author={Lassen, Ulrik}, year={2013}, publisher={Press}}\n",
    ...more,
  };
  for (const [rel, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true });
    await fs.writeFile(path.join(root, rel), text);
  }
  // A one-pixel PNG.
  await fs.mkdir(path.join(root, "paper/figures"), { recursive: true });
  await fs.writeFile(path.join(root, "paper/figures/box.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64"));
  for (const d of ["releases", ".scholay"]) await fs.mkdir(path.join(root, d), { recursive: true });
  f.engine.projects.register({ id, name: "LaTeX paper", root, state: "imported", createdAt: 1 });
  return { id, root };
}

test("the fixed inputs of a LaTeX manuscript are followed from its entry, with a setter's value; a shell escape or a missing file fails", async () => {
  const f = await engineFixture("scholay-inputs-");
  try {
    const p = await latexProject(f);
    const fixed = await latexInputs(p.root, "paper/main.tex");
    assert.deepEqual([...fixed.files.keys()].sort(), ["paper/figures/box.png", "paper/main.tex", "paper/refs.bib", "paper/sections/one.tex"]);
    assert.deepEqual(fixed.problems, []);
    assert.equal(fixed.files.get("paper/sections/one.tex"), digest("A house on posts \\cite[p.~3]{lassen2013}.\n"));
    await fs.writeFile(path.join(p.root, "paper/sections/one.tex"), "\\input{sections/gone}\n\\write18{ls}\n\\input{../../outside}\n");
    const bad = await latexInputs(p.root, "paper/main.tex");
    assert.equal(bad.problems.length, 3);
    assert.ok(bad.problems.some((x) => /write18/.test(x)) && bad.problems.some((x) => /gone, which is not there/.test(x)) && bad.problems.some((x) => /outside/.test(x)));
  } finally {
    await f.close();
  }
});

/** A Markdown project citing one library record. */
async function markdownProject(f: Awaited<ReturnType<typeof engineFixture>>) {
  const pdf = makePdf([[...paragraph(80, ["The stilt house is raised on posts."])]]);
  const { itemIds } = await f.call("library.import", { files: [await f.file("houses.pdf", pdf)] });
  await f.engine.tasks.idle();
  await f.call("library.save", { item: { ...f.store.item(itemIds[0])!, title: "คติความเชื่อ Houses on Posts", authors: "Lassen, Ulrik", metadata: { year: 2013, publisher: "Press" }, citekey: "lassen2013houses" } });
  const project = await f.call("projects.create", { name: "Paper", folder: path.join(f.root, "projects", "Paper") });
  const chapter = path.join(project.root, "manuscript/chapters/01-introduction.md");
  await fs.writeFile(chapter, "# Introduction\n\nHouses stand on posts.[@lassen2013houses, p. 1] In Lao, [ເຮືອນ]{lang=lo}.[^h]\n\n[^h]: A note by hand.\n");
  return { project, chapter };
}
const built = async (f: Awaited<ReturnType<typeof engineFixture>>, projectId: string, formats: string[]) => {
  const b = await f.call("outputs.build", { projectId, formats });
  await f.engine.outputs.settled(projectId);
  return (await f.call("outputs.builds", { projectId })).builds.find((x: any) => x.id === b.id);
};

test("a Markdown paper builds to PDF and Word with page-bottom notes and its language marks; then review, delivery and clearing", { skip: canBuild && paperFonts ? false : "needs a sandbox, Pandoc, XeLaTeX and the paper template's macOS fonts" }, async () => {
  const f = await engineFixture("scholay-build-");
  try {
    const { project, chapter } = await markdownProject(f);
    const id = project.id;
    const b = await built(f, id, ["pdf", "word"]);
    assert.equal(b.status, "candidate", b.error);
    assert.deepEqual(b.steps.map((s: any) => [s.name, s.status]), [
      ["Input preflight", "passed"],
      ["Citation check", "passed"],
      ["PDF", "passed"],
      ["Word", "passed"],
      ["Format check", "passed"],
      ["Manual check", "pending"],
    ]);
    assert.deepEqual(Object.keys(b.inputs).sort(), ["manuscript/chapters/01-introduction.md", "manuscript/manuscript.yaml"]);
    assert.equal(b.template, "scholay-paper@3");
    assert.ok(b.generated["references.json"] && b.generated["template/notes.csl"]);
    const checks = Object.fromEntries(b.review.structural.checks.map((c: any) => [c.id, c]));
    assert.ok(b.review.structural.ok);
    assert.match(checks["word-footnotes"].detail, /2 footnote markers and 2 notes in Word; 1 citation notes and 1 notes written by hand/);
    assert.match(checks["word-languages"].detail, /lo/);
    assert.ok(checks["pdf-glyphs"].ok, "the Thai title of the cited record has its font without any mark by the writer");
    const dir = f.engine.outputs.candidateDir(id, b.id);
    assert.deepEqual((await fs.readdir(dir)).sort(), ["Paper.docx", "Paper.pdf", "Paper.tex.log", "generated", "log.txt", "manifest.json"]);
    // Staging is gone, and nothing was written into the project but the record.
    assert.deepEqual(await fs.readdir(path.join(f.root, "data", "staging")), []);
    assert.ok(b.toolVersions?.pandoc && /pandoc/i.test(b.toolVersions.pandoc), "the build records what its tools said their version was");
    const deliver = (buildIds: string[], extra: Record<string, unknown> = {}) => f.call("deliveries.make", { projectId: id, buildIds, title: "To the supervisor", ...extra });
    // A delivery needs the person's layout review of every format; an assistant cannot record one.
    await assert.rejects(deliver([b.id]), /layout has not been reviewed/);
    await assert.rejects(f.engine.catalogue.call("outputs.review", { projectId: id, buildId: b.id, format: "pdf", note: "x" }, { engine: f.engine, host: { has: () => false, request: async () => null } as any, caller: "agent" }), /not available to an assistant/);
    await f.call("outputs.review", { projectId: id, buildId: b.id, format: "pdf", note: "Notes at the foot of the page; fonts; margins." });
    await assert.rejects(deliver([b.id]), (e: any) => /layout has not been reviewed/.test(e.message) && e.data.formats === "word");
    const reviewed = await f.call("outputs.review", { projectId: id, buildId: b.id, format: "word", note: "Footnotes, headings, spacing." });
    assert.equal(reviewed.steps.at(-1).status, "passed");
    // The manuscript changed since the build: refused, and a new build is needed.
    await fs.writeFile(chapter, (await fs.readFile(chapter, "utf8")) + "\nOne more sentence.\n");
    await assert.rejects(deliver([b.id]), /manuscript changed since this build/);
    const again = await built(f, id, ["pdf"]);
    assert.equal(again.status, "candidate", again.error);
    await f.call("outputs.review", { projectId: id, buildId: again.id, format: "pdf", note: "Checked again." });
    // Builds of two versions are not one delivery.
    await assert.rejects(deliver([b.id, again.id]), /different versions/);
    const occasion = await f.call("occasions.add", { projectId: id, kind: "delivery", title: "Reading", date: "2026-12-04", counterpart: "Supervisor" });
    await assert.rejects(f.call("occasions.add", { projectId: id, kind: "defence", title: "x", date: "2026-12-04" }), /no occasion of the kind/);
    await fs.mkdir(path.join(project.root, "notes"), { recursive: true });
    await fs.writeFile(path.join(project.root, "notes", "revisions.md"), "What changed.\n");
    const delivery = await deliver([again.id], { occasion: occasion.id, recipients: ["A", "B"], attachments: ["notes/revisions.md"] });
    assert.deepEqual(delivery.recipients, ["A", "B"]);
    assert.ok(delivery.version?.row, "a delivery names the version it was made from");
    assert.deepEqual(delivery.files.map((x: any) => [x.path, x.role]).filter(([p]: any) => !p.startsWith("generated/")).sort(), [
      ["Paper.pdf", "output"],
      ["inputs/manuscript/chapters/01-introduction.md", "input"],
      ["inputs/manuscript/manuscript.yaml", "input"],
      ["notes/revisions.md", "attachment"],
    ]);
    // Every file is kept by content in the project's store.
    for (const x of delivery.files) assert.equal(digest(await fs.readFile(path.join(project.root, ".scholay", "files", x.digest))), x.digest);
    const delivered = (await f.call("outputs.builds", { projectId: id })).builds.find((x: any) => x.id === again.id);
    assert.deepEqual([delivered.status, delivered.delivery], ["sealed", delivery.id]);
    await assert.rejects(deliver([again.id]), /Only a candidate/);
    // Nothing is written to releases/ any more, and nothing is held at the gate afterwards.
    assert.deepEqual(await fs.readdir(path.join(project.root, "releases")), []);
    const r = await f.call("manuscript.record", { projectId: id });
    assert.deepEqual([r.held.length, r.waiting.length], [0, 0]);
    // Export writes the files out, each as kept.
    const { folder } = await f.call("deliveries.export", { projectId: id, deliveryId: delivery.id });
    assert.equal(digest(await fs.readFile(path.join(folder, "inputs/manuscript/chapters/01-introduction.md"))), again.inputs["manuscript/chapters/01-introduction.md"]);
    const occasions = await f.call("occasions.list", { projectId: id });
    assert.deepEqual(occasions.occasions[0].deliveries.map((d: any) => d.id), [delivery.id]);
    // Only the latest build of a group keeps its files: a new PDF and Word build clears the first one's, but a
    // delivered build is never cleared.
    const third = await built(f, id, ["pdf", "word"]);
    assert.equal(third.status, "candidate", third.error);
    const after = (await f.call("outputs.builds", { projectId: id })).builds;
    const first = after.find((x: any) => x.id === b.id);
    assert.ok(first.cleared, "the earlier PDF and Word build is cleared");
    assert.ok(first.inputs["manuscript/manuscript.yaml"] && first.review.layout.word, "its record stays, with its inputs and review");
    assert.deepEqual((await fs.readdir(f.engine.outputs.candidateDir(id, b.id))).sort(), ["Paper.tex.log", "log.txt", "manifest.json"]);
    await assert.rejects(f.engine.outputs.outputFile(id, b.id, "Paper.pdf"), /cleared/);
    assert.ok(!after.find((x: any) => x.id === again.id).cleared);
    assert.ok(await fs.stat(path.join(f.engine.outputs.candidateDir(id, again.id), "Paper.pdf")));
    assert.equal(await f.engine.outputs.rebuild(third), "can");
    assert.equal(await f.engine.outputs.rebuild({ ...third, toolVersions: { ...third.toolVersions, pandoc: "pandoc 0.1" } }), "text-only");
    // A later build starts with its own outputs, not the earlier build's.
    assert.deepEqual(again.outputs.map((o: any) => o.path), ["Paper.pdf"]);
  } finally {
    await f.close();
  }
});

test("a build is refused past a cited key with no record, and one build runs at a time and can be stopped", { skip: canBuild ? false : "needs a sandbox, Pandoc and XeLaTeX" }, async () => {
  const f = await engineFixture("scholay-build2-");
  try {
    const { project, chapter } = await markdownProject(f);
    const id = project.id;
    await fs.writeFile(chapter, "# Introduction\n\nA claim.[@nobody2020, p. 3]\n");
    const refused = await built(f, id, ["word"]);
    assert.equal(refused.status, "failed");
    assert.match(refused.error, /@nobody2020/);
    assert.deepEqual(refused.outputs, []);
    await fs.writeFile(chapter, "# Introduction\n\nHouses.[@lassen2013houses, p. 1]\n");
    const first = await f.call("outputs.build", { projectId: id, formats: ["pdf"] });
    await assert.rejects(f.call("outputs.build", { projectId: id, formats: ["word"] }), /A build is running/);
    await f.call("outputs.stop", { projectId: id, buildId: first.id });
    await f.engine.outputs.settled(id);
    const stopped = (await f.call("outputs.builds", { projectId: id })).builds.find((x: any) => x.id === first.id);
    assert.equal(stopped.status, "cancelled");
    assert.deepEqual(await fs.readdir(path.join(f.root, "data", "staging")), []);
  } finally {
    await f.close();
  }
});

test("a LaTeX manuscript compiles from its staged inputs with the project unreadable, and to HTML through Pandoc", { skip: canBuild && have("biber") && !latexInHome ? false : latexInHome ? latexClosed : "needs a sandbox, Pandoc, XeLaTeX and Biber" }, async () => {
  const f = await engineFixture("scholay-build3-");
  try {
    const p = await latexProject(f);
    // A key in the bibliography but not in the library is refused: the library is what a citation stands for.
    const unrecorded = await built(f, p.id, ["pdf"]);
    assert.equal(unrecorded.status, "failed");
    assert.match(unrecorded.error, /1 cited keys have no record in the library: @lassen2013/);
    assert.equal((await f.call("citations.addRecords", { projectId: p.id })).made.length, 1);
    const b = await built(f, p.id, ["pdf", "html"]);
    assert.equal(b.status, "candidate", b.error);
    assert.equal(Object.keys(b.inputs).length, 4);
    assert.match(b.steps[1].detail, /1 citations of 1 records, each in the bibliography and in the library/);
    assert.deepEqual(b.outputs.map((o: any) => o.path), ["main.pdf", "main.html"]);
    assert.ok(b.review.structural.checks.find((c: any) => c.id === "tex-references").ok);
    // A source that reads the project by an absolute path gets nothing: TeX's own access is paranoid and the sandbox hides the folder.
    await fs.writeFile(path.join(p.root, "secret.txt"), "not for the build");
    await fs.writeFile(path.join(p.root, "paper/sections/one.tex"), `A house \\cite{lassen2013}. \\IfFileExists{${path.join(p.root, "secret.txt")}}{SEEN}{HIDDEN}\n`);
    const hidden = await built(f, p.id, ["pdf"]);
    assert.equal(hidden.status, "candidate", hidden.error);
    const log = await fs.readFile(path.join(f.engine.outputs.candidateDir(p.id, hidden.id), "main.tex.log"), "latin1");
    assert.doesNotMatch(log, /secret\.txt\)/);
    // A key the bibliography lacks stops the build before anything is compiled.
    await fs.writeFile(path.join(p.root, "paper/sections/one.tex"), "A house \\cite{nobody}.\n");
    const refused = await built(f, p.id, ["pdf"]);
    assert.equal(refused.status, "failed");
    assert.match(refused.error, /nobody/);
  } finally {
    await f.close();
  }
});

test("on restart a build that was running is interrupted and is not run again", async () => {
  const f = await engineFixture("scholay-build4-");
  const { Engine } = await import("../../packages/engine/engine.ts");
  const project = await f.call("projects.create", { name: "P", folder: path.join(f.root, "projects", "P") });
  const file = path.join(project.root, ".scholay/builds/b1.json");
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify({ id: "b1", createdAt: 5, status: "running", formats: ["pdf"], inputs: {}, steps: [], outputs: [] }));
  f.engine.close();
  const again = await Engine.open({ dataDir: path.join(f.root, "data") });
  try {
    const b = (await again.outputs.list(project.id))[0];
    assert.equal(b.status, "interrupted");
    assert.equal(again.outputs.runningIn(project.id), null);
  } finally {
    again.close();
    await fs.rm(f.root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("an analysis runs on frozen inputs with the project and the network out of reach; artefacts go to a candidate folder", { skip: isolated && have("python3") ? false : "needs a sandbox and python3" }, async () => {
  const f = await engineFixture("scholay-analysis-");
  try {
    const p = await f.call("projects.create", { name: "A", folder: path.join(f.root, "projects", "A") });
    await fs.writeFile(path.join(p.root, "data/answers.csv"), "id,value\n1,3\n2,5\n");
    await fs.writeFile(path.join(p.root, "notes/private.md"), "not an input");
    const code = `
import csv, os, urllib.request
rows = list(csv.DictReader(open("inputs/data/answers.csv")))
open("outputs/sum.txt", "w").write(str(sum(int(r["value"]) for r in rows)))
try:
    open(${JSON.stringify(path.join(p.root, "notes/private.md"))}).read(); seen = "SEEN"
except Exception as e:
    seen = "hidden"
try:
    urllib.request.urlopen("http://example.org", timeout=3); net = "NET"
except Exception as e:
    net = "no network"
try:
    open(${JSON.stringify(path.join(p.root, "manuscript/chapters/01-introduction.md"))}, "w").write("x"); wrote = "WROTE"
except Exception as e:
    wrote = "no write"
open("outputs/report.txt", "w").write(f"{seen}; {net}; {wrote}")
`;
    const before = await fs.readFile(path.join(p.root, "manuscript/chapters/01-introduction.md"), "utf8");
    const run = await f.call("analysis.run", { projectId: p.id, title: "Sum", code, inputs: ["data/answers.csv"] });
    assert.equal(run.status, "completed", run.log);
    assert.deepEqual(run.outputs.map((o: any) => o.path).sort(), ["outputs/report.txt", "outputs/sum.txt"]);
    const dir = path.join(f.root, "data", "candidates", p.id, run.folder);
    assert.equal(await fs.readFile(path.join(dir, "outputs/sum.txt"), "utf8"), "8");
    assert.equal(await fs.readFile(path.join(dir, "outputs/report.txt"), "utf8"), "hidden; no network; no write");
    assert.equal(await fs.readFile(path.join(p.root, "manuscript/chapters/01-introduction.md"), "utf8"), before);
    assert.equal((await f.call("analysis.list", { projectId: p.id }))[0].id, run.id);
    assert.equal(run.inputs["data/answers.csv"], digest("id,value\n1,3\n2,5\n"));
    await assert.rejects(f.call("analysis.run", { projectId: p.id, code: "print(1)", inputs: ["../outside.csv"] }), /leaves the project/);
    const made = await f.call("artefacts.create", { projectId: p.id, title: "Report", files: [{ name: "report.md", content: "# Report\n" }, { name: "figure.svg", content: "<svg/>" }] });
    assert.deepEqual((await fs.readdir(path.join(f.root, "data", "candidates", p.id, made.folder))).sort(), ["figure.svg", "manifest.json", "report.md"]);
    await assert.rejects(f.call("artefacts.create", { projectId: p.id, files: [{ name: "../x.md", content: "x" }] }), /plain, unique file name/);
    await assert.rejects(f.call("artefacts.create", { projectId: p.id, files: [{ name: "run.sh", content: "x" }] }), /plain, unique file name/);
  } finally {
    await f.close();
  }
});

test("the paper template, version 2: an HTML anchor is a link target, subscript digits are set as subscripts, and self-labelled captions get no second number", { skip: have("pandoc") ? false : "needs Pandoc" }, async () => {
  const { execFileSync } = await import("node:child_process");
  const filter = path.join(import.meta.dirname, "../../templates/scholay-paper/2/languages.lua");
  const run = (md: string, to: string) => execFileSync(findProgram("pandoc")!, ["-f", "markdown", "-t", to, "-s", "--lua-filter", filter], { input: md, encoding: "utf8" });
  const md = 'K₇ = 0.092\n\n<span id="place"></span>\n\nSee [there](#place).\n\n![图 3 · Growth](x.png)\n';
  const latex = run(md, "latex");
  assert.match(latex, /K\\textsubscript\{7\} = 0\.092/);
  // Pandoc 3.1.3 (Ubuntu 24.04) writes \hypertarget and \hyperlink, later versions \label and \hyperref.
  // Either way the PDF's link goes to the same place on the same page; what matters is that the two agree.
  assert.ok((/\\label\{place\}/.test(latex) && /\\hyperref\[place\]\{there\}/.test(latex))
    || (/\\hypertarget\{place\}/.test(latex) && /\\hyperlink\{place\}\{there\}/.test(latex)), latex);
  assert.match(latex, /\\captionsetup\{labelformat=empty\}/);
  // Elsewhere the text is as written; a caption with no label of its own keeps the template's number.
  assert.match(run(md, "html"), /K₇ = 0\.092[\s\S]*<span id="place"><\/span>/);
  assert.doesNotMatch(run("![Growth](x.png)\n", "latex"), /labelformat=empty/);
  // Version 1 stays as it was installed.
  assert.doesNotMatch(await fs.readFile(path.join(import.meta.dirname, "../../templates/scholay-paper/1/languages.lua"), "utf8"), /subscript/);
});

test("a build is of one purpose: its formats, its parts and the project's purposes.yaml as an input", { skip: canBuild ? false : "needs a sandbox, Pandoc and XeLaTeX" }, async () => {
  const f = await engineFixture("scholay-purpose-");
  try {
    // A paper's default purpose: the editable copy is Word, and the record names it.
    const { project } = await markdownProject(f);
    const b = await f.call("outputs.build", { projectId: project.id, purpose: "editable-copy" });
    await f.engine.outputs.settled(project.id);
    const done = (await f.call("outputs.builds", { projectId: project.id })).builds.find((x: any) => x.id === b.id);
    assert.equal(done.status, "candidate", done.error);
    assert.deepEqual([done.purpose, done.purposeName, done.formats], ["editable-copy", "Editable copy", ["word"]]);
    await assert.rejects(f.call("outputs.build", { projectId: project.id, purpose: "nothing" }), /no purpose/);
    await assert.rejects(f.call("outputs.build", { projectId: project.id, purpose: "editable-copy", formats: ["pdf"] }), /not both/);

    // A patent's parts have roles and no reading order; a purpose takes only the claims.
    const patent = await f.call("projects.create", { name: "Keyboard", folder: path.join(f.root, "projects", "Keyboard"), genre: "patent" });
    const mdir = path.join(patent.root, "manuscript");
    await fs.writeFile(path.join(mdir, "chapters/claims.md"), "# Claims\n\n1. A keyboard with magnetic modules.\n");
    await fs.writeFile(path.join(mdir, "chapters/description.md"), "# Description\n\nThe modules attach by magnets.\n");
    await fs.writeFile(path.join(mdir, "manuscript.yaml"), "title: Keyboard\nauthors: []\nchapters: []\nparts:\n  - { file: chapters/claims.md, role: claims }\n  - { file: chapters/description.md, role: description }\n");
    await fs.writeFile(path.join(patent.root, "purposes.yaml"), "purposes:\n  - { id: claims, name: Claims, parts: [claims], formats: [word] }\n");
    const overview = await f.call("manuscript.overview", { projectId: patent.id });
    assert.deepEqual(overview.chapters.map((c: any) => [c.path, c.role]), [["manuscript/chapters/claims.md", "claims"], ["manuscript/chapters/description.md", "description"]]);
    const c = await f.call("outputs.build", { projectId: patent.id, purpose: "claims" });
    await f.engine.outputs.settled(patent.id);
    const claims = (await f.call("outputs.builds", { projectId: patent.id })).builds.find((x: any) => x.id === c.id);
    assert.equal(claims.status, "candidate", claims.error);
    assert.ok(claims.inputs["manuscript/chapters/claims.md"]);
    assert.equal(claims.inputs["manuscript/chapters/description.md"], undefined);
    assert.ok(claims.inputs["purposes.yaml"]);
    await assert.rejects(f.call("manuscript.addChapter", { projectId: patent.id, title: "More", role: "chapter" }), /no part of the kind/);
  } finally {
    await f.close();
  }
});

test("Hand-written LaTeX footnotes are counted; template code that defines notes is not", () => {
  assert.equal(latexFootnotes("图1－2\\footnote{田野调查照片，2026年。}取自，图\\footnote{作者据{\\emph{现场}}绘制。}。"), 2);
  assert.equal(latexFootnotes("% \\footnote{commented}\nText\\footnotetext{x}\\footnotemark"), 0);
  assert.equal(latexFootnotes("\\newcommand{\\x}[1]{\\footnote{\\bttshortsource{#1}}}\\footnote{\\btt@group@body}"), 0);
});
