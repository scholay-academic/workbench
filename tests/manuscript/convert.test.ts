// The conversion of an imported LaTeX manuscript to Markdown chapters, and a build of the result: the Markdown is
// written back as the LaTeX the entry inputs.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { findProgram } from "../../packages/engine/kernel/platform.ts";
import { engineFixture } from "../helpers.ts";
import { digest } from "../../packages/engine/kernel/files.ts";
import { sandboxState, windowsToolClosed } from "../../packages/engine/outputs/sandbox.ts";

const have = (program: string) => !!findProgram(program);
const canConvert = !!(await sandboxState()).backend && have("pandoc");
/** XeLaTeX under the user folder is found, and the sandbox refuses it before any grant. TeX Live at C:\texlive still runs. */
const latexInHome = ["latexmk", "xelatex", "biber"].some((name) => {
  const program = findProgram(name);
  return !!program && windowsToolClosed(program);
});
const canBuild = canConvert && have("latexmk") && have("xelatex") && have("biber") && !latexInHome;

const one = String.raw`% Evidence: S-1
\section{Houses}

A house stands on posts \pagescite[p. 3]{lassen2013}. Its floor is raised \pagescite[p. 22]{lassen2013}, as \laoword{ເຮືອນ} shows.

\begin{center}
\fbox{A figure}
\end{center}
`;
const two = "\\section{Roofs}\n\nThe roof is steep \\cite[Fig. 2]{lassen2013}.\n";

async function latexProject(f: Awaited<ReturnType<typeof engineFixture>>) {
  const root = path.join(await fs.realpath(f.root), "projects", "latex");
  const id = "44444444-4444-4444-8444-444444444444";
  const files: Record<string, string> = {
    "scholay.project.json": JSON.stringify({ format: 2, id, name: "LaTeX paper", createdAt: 1, manuscript: { format: "latex", file: "manuscript/manuscript.yaml" }, protectedPaths: [] }),
    "manuscript/manuscript.yaml": "title: LaTeX paper\nentry: paper/main.tex\n",
    "paper/main.tex": String.raw`\documentclass{article}
\usepackage[backend=biber]{biblatex}
\input{style}
\addbibresource{refs.bib}
\begin{document}
\input{sections/one}
\input{sections/two}
% Listed in the reference list without a citation in the text.
\nocite{%
  knapp2010,% a house book
  lassen2013}
\printbibliography
\end{document}
`,
    "paper/style.tex": String.raw`\newcommand{\laoword}[1]{{\XeTeXlinebreaklocale "lo" #1}}
\newcommand{\pagescite}[2][]{\cite[#1]{#2}}
`,
    "paper/sections/one.tex": one,
    "paper/sections/two.tex": two,
    "paper/refs.bib": "@book{lassen2013, title={Houses on Posts}, author={Lassen, Ulrik}, year={2013}, publisher={Press}}\n@book{knapp2010, title={Chinese Houses of Southeast Asia}, author={Knapp, Ronald}, year={2010}, publisher={Tuttle}}\n",
  };
  for (const [rel, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true });
    await fs.writeFile(path.join(root, rel), text);
  }
  for (const d of ["releases", ".scholay"]) await fs.mkdir(path.join(root, d), { recursive: true });
  f.engine.projects.register({ id, name: "LaTeX paper", root, state: "imported", createdAt: 1 });
  return { id, root };
}

test("a LaTeX manuscript is converted to Markdown chapters as one version, and only if each comes back as it was", { skip: canConvert ? false : "needs a sandbox and Pandoc" }, async () => {
  const f = await engineFixture("scholay-convert-");
  try {
    const p = await latexProject(f);
    const before = await f.call("citations.check", { projectId: p.id });
    const templateBefore = await f.call("template.inspect", { projectId: p.id });
    const plan = await f.call("manuscript.conversion", { projectId: p.id });
    assert.equal(plan.same, true);
    // The plan compares what is cited before and after: two works, one of them only listed.
    assert.deepEqual(plan.citations, { works: 2, same: true, differing: [] });
    assert.deepEqual(plan.chapters.map((c: any) => [c.latex, c.markdown, c.differences.length]), [
      ["paper/sections/one.tex", "manuscript/chapters/one.md", 0],
      ["paper/sections/two.tex", "manuscript/chapters/two.md", 0],
    ]);
    assert.deepEqual([plan.macros.located, plan.macros.spans], ["pagescite", { lo: "laoword" }]);
    // The report writes nothing in the project.
    assert.equal(await fs.stat(path.join(p.root, "manuscript/chapters/one.md")).catch(() => null), null);
    // It is a person's step: an assistant cannot convert, and without a confirmation nothing happens.
    assert.deepEqual(["manuscript.conversion", "manuscript.convert"].map((n) => f.engine.catalogue.get(n).policy), ["never", "never"]);
    await assert.rejects(f.call("manuscript.convert", { projectId: p.id }), /confirmation/);

    const done = await f.call("manuscript.convert", { projectId: p.id, confirmed: true });
    assert.ok(done.converted.changeId);
    const md = await fs.readFile(path.join(p.root, "manuscript/chapters/one.md"), "utf8");
    assert.equal(md, "<!--% Evidence: S-1-->\n\n# Houses\n\nA house stands on posts [@lassen2013, p. 3]. Its floor is raised [@lassen2013, p. 22], as [ເຮືອນ]{lang=lo} shows.\n\n```{=latex}\n\\begin{center}\n\\fbox{A figure}\n\\end{center}\n```\n");
    const config = JSON.parse(await fs.readFile(path.join(p.root, "scholay.project.json"), "utf8"));
    // A format 2 project is written back as format 3, its main manuscript now Markdown.
    assert.equal(config.format, 3);
    assert.equal(config.genre, "paper");
    assert.deepEqual(config.manuscripts, [{ id: "main", role: "main", format: "markdown", file: "manuscript/manuscript.yaml" }]);
    assert.deepEqual(config.protectedPaths, ["paper/sections/one.tex", "paper/sections/two.tex"]);
    const overview = await f.call("manuscript.overview", { projectId: p.id });
    assert.deepEqual(overview.chapters.map((c: any) => [c.path, c.title]), [["manuscript/chapters/one.md", "Houses"], ["manuscript/chapters/two.md", "Roofs"]]);
    assert.equal(overview.format, "markdown");
    assert.deepEqual(overview.held, []);
    // One version holds the conversion; the LaTeX chapters are as they were, and can no longer be changed by a proposal.
    const history = await f.call("manuscript.history", { projectId: p.id });
    const version = history.find((r: any) => r.changeId === done.converted.changeId);
    assert.deepEqual([version.kind, version.version !== null, version.change.paths.length], ["change", true, 3]);
    assert.equal(await fs.readFile(path.join(p.root, "paper/sections/one.tex"), "utf8"), one);
    await assert.rejects(
      f.call("manuscript.propose", { projectId: p.id, change: { reason: "x", evidence: [], edits: [{ path: "paper/sections/two.tex", version: digest(two), before: "steep", after: "flat" }] } }),
      /protected/,
    );
    // The citations are the same citations: the one written with the other command stayed LaTeX and still counts.
    const after = await f.call("citations.check", { projectId: p.id });
    assert.deepEqual(after.missing.map((m: any) => [m.key, m.uses]), before.missing.map((m: any) => [m.key, m.uses]));
    // A work the entry only lists (\nocite) is still listed after the conversion, with no use in the text.
    assert.deepEqual(after.missing.map((m: any) => [m.key, m.uses]), [["knapp2010", 0], ["lassen2013", 3]]);
    assert.match(await fs.readFile(path.join(p.root, "manuscript/chapters/two.md"), "utf8"), /`\\cite\[Fig\. 2\]\{lassen2013\}`\{=latex\}/);
    // The template is still the manuscript's own LaTeX: the same citation mode and declarations, read from its entry,
    // and the LaTeX chapter files a build writes are not inspected.
    const templateAfter = await f.call("template.inspect", { projectId: p.id });
    const declared = (t: any) => t.parameters.filter((x: any) => x.group === "declarations").map((x: any) => [x.name, x.value, x.source]);
    assert.equal(templateAfter.entry, "paper/main.tex");
    assert.equal(templateAfter.citationMode, templateBefore.citationMode);
    assert.deepEqual(declared(templateAfter), declared(templateBefore));
    assert.deepEqual(templateAfter.sources.map((x: any) => x.path).sort(), ["manuscript/manuscript.yaml", "paper/main.tex", "paper/style.tex"]);
    // The style and the entry are still the manuscript's own sources; the LaTeX chapters no longer are.
    assert.deepEqual((await f.engine.manuscripts.sources(p.id)).sort(), ["manuscript/chapters/one.md", "manuscript/chapters/two.md", "manuscript/manuscript.yaml", "paper/main.tex", "paper/refs.bib", "paper/style.tex"]);
    // Converted once: there is no LaTeX manuscript left to convert.
    await assert.rejects(f.call("manuscript.conversion", { projectId: p.id }), /Only a LaTeX manuscript/);
    // Writing goes on in Markdown and becomes a version as before.
    await fs.appendFile(path.join(p.root, "manuscript/chapters/two.md"), "\nA new paragraph in Markdown [@lassen2013, p. 40].\n");
    const recorded = await f.call("manuscript.record", { projectId: p.id });
    assert.ok(recorded.adopted);
  } finally {
    await f.close();
  }
});

test("Markdown chapters set in the manuscript's own LaTeX build as the LaTeX they are written back to", { skip: canBuild ? false : latexInHome ? "XeLaTeX is installed inside the user folder, which the sandbox keeps closed; TeX Live's default, C:\\texlive, is outside it" : "needs a sandbox, Pandoc, XeLaTeX and Biber" }, async () => {
  const f = await engineFixture("scholay-convert-build-");
  try {
    const p = await latexProject(f);
    await f.call("manuscript.convert", { projectId: p.id, confirmed: true });
    await fs.appendFile(path.join(p.root, "manuscript/chapters/two.md"), "\nA paragraph written in Markdown, 100% new [@lassen2013, p. 40].\n");
    // The work it cites is a record of the library, as every cited work must be for a build.
    assert.deepEqual((await f.call("citations.addRecords", { projectId: p.id })).skipped, []);
    const started = await f.call("outputs.build", { projectId: p.id, formats: ["pdf"] });
    await f.engine.outputs.settled(p.id);
    const b = await f.call("outputs.builds", { projectId: p.id }).then((r: any) => r.builds.find((x: any) => x.id === started.id));
    assert.equal(b.status, "candidate", b.error);
    assert.equal(b.template, "latex-skeleton@1");
    // The inputs are the Markdown chapters and the skeleton; the LaTeX chapters are made by the build.
    assert.deepEqual(Object.keys(b.inputs).sort(), ["manuscript/chapters/one.md", "manuscript/chapters/two.md", "manuscript/manuscript.yaml", "paper/main.tex", "paper/refs.bib", "paper/style.tex"]);
    assert.ok(b.generated["paper/sections/one.tex"] && b.generated["paper/sections/two.tex"]);
    const made = await fs.readFile(path.join(f.engine.outputs.candidateDir(p.id, b.id), "generated", "paper/sections/two.tex"), "utf8");
    assert.equal(made, `${two}\nA paragraph written in Markdown, 100\\% new \\pagescite[p. 40]{lassen2013}.\n`);
    // The first chapter was not touched, so it is the LaTeX it was converted from, but for the blank line Markdown puts after comment lines' block.
    assert.equal(b.generated["paper/sections/one.tex"], digest(one.replace("% Evidence: S-1\n", "% Evidence: S-1\n")));
    assert.match(b.steps[1].detail, /4 citations of 1 records, each in the bibliography and in the library/);
    // The frozen LaTeX chapters in the project were not written.
    assert.equal(await fs.readFile(path.join(p.root, "paper/sections/two.tex"), "utf8"), two);
  } finally {
    await f.close();
  }
});
