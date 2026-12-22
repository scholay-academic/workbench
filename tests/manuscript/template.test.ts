// The first test is brought from tests/desktop/template.test.ts (scholay-desktop at pre-rewrite), re-pointed at the
// new project: a source's text is read through template.source, and an issue carries its wording apart from its
// values. The others are new.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { engineFixture } from "../helpers.ts";
import { cslCitationMode, declarationsIn, latexCitationMode } from "../../packages/engine/manuscript/template.ts";

async function latexProject(f: Awaited<ReturnType<typeof engineFixture>>, files: Record<string, string>) {
  const root = path.join(f.root, "projects", "latex");
  const id = "22222222-2222-4222-8222-222222222222";
  const all: Record<string, string> = {
    "scholay.project.json": JSON.stringify({ format: 2, id, name: "Test", createdAt: 1, manuscript: { format: "latex", file: "manuscript/manuscript.yaml" }, protectedPaths: [] }),
    "manuscript/manuscript.yaml": "title: Test\nentry: paper/main.tex\noutputs:\n  word: native-thesis\n  templateVersion: school-1\n",
    ...files,
  };
  for (const [rel, text] of Object.entries(all)) {
    await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true });
    await fs.writeFile(path.join(root, rel), text);
  }
  for (const d of ["releases", ".scholay"]) await fs.mkdir(path.join(root, d), { recursive: true });
  f.engine.projects.register({ id, name: "Test", root, state: "imported", createdAt: 1 });
  return { id, root };
}

test("template inspection exposes documented values and disabled footnotes without interpreting them", async () => {
  const f = await engineFixture("scholay-template-");
  try {
    const p = await latexProject(f, {
      "paper/config/template_parameters.yaml": "page:\n  spacing: 22\nfootnote: null\n",
      "paper/main.tex": "\\input{style}\n% \\BTTUseFootnoteCitations\n",
      "paper/style.tex": "\\newcommand{\\BTTUseFootnoteCitations}{enabled}\n\\setlength{\\parindent}{2em}\n\\renewcommand{\\pagescite}[2][]{\\cite{#2}}",
    });
    const first = await f.call("template.inspect", { projectId: p.id });
    assert.equal(first.citationMode, "numeric");
    assert.equal(first.parameters.find((x: any) => x.name === "page.spacing")?.value, "22");
    assert.equal(first.parameters.find((x: any) => x.name === "footnote")?.value, "Not set");
    assert(first.issues.some((i: any) => i.message.includes("discards")));
    assert(first.sources.some((s: any) => s.path.endsWith("style.tex")));
    assert.deepEqual([first.wordEngine, first.templateVersion, first.entry], ["native-thesis", "school-1", "paper/main.tex"]);
    // A declaration is kept whole, with its file and line.
    const indent = first.parameters.find((x: any) => x.name === "\\setlength");
    assert.deepEqual([indent.value, indent.source, indent.line, indent.group], ["\\setlength{\\parindent}{2em}", "paper/style.tex", 2, "declarations"]);
    const sourcePath = first.parameters.find((x: any) => x.name === "page.spacing")!.source;
    const opened = await f.call("template.source", { projectId: p.id, path: sourcePath });
    assert.equal(opened.text, "page:\n  spacing: 22\nfootnote: null\n");
    assert.equal(opened.version, first.sources.find((s: any) => s.path === sourcePath).version);
    await fs.appendFile(path.join(p.root, "paper/main.tex"), "\n\\BTTUseFootnoteCitations\n");
    assert.equal((await f.call("template.inspect", { projectId: p.id })).citationMode, "footnotes");
    await fs.appendFile(path.join(p.root, "paper/style.tex"), "\n\\input{/etc/passwd}");
    const safe = await f.call("template.inspect", { projectId: p.id });
    assert(safe.issues.length > 0);
    assert(!safe.sources.some((s: any) => s.path === "/etc/passwd" || s.path.includes("passwd")));
    // Only a source the inspection lists can be read through it.
    await assert.rejects(f.call("template.source", { projectId: p.id, path: "scholay.project.json" }), /not among/);
    // The last issue always says what an inspection is not.
    assert.match(safe.issues.at(-1).message, /not proof of the compiled layout/);
  } finally {
    await f.close();
  }
});

test("chapters are told from the template by where the entry inputs them, and are not scanned for declarations", async () => {
  const f = await engineFixture("scholay-template2-");
  try {
    const p = await latexProject(f, {
      "paper/main.tex": "\\documentclass[12pt]{article}\n\\usepackage{local}\n\\input{preamble}\n\\begin{document}\n\\input{sections/one}\n\\end{document}\n",
      "paper/local.sty": "\\linespread{1.5}\n",
      "paper/preamble.tex": "\\geometry{a4paper,\n  margin=25mm}\n",
      "paper/sections/one.tex": "\\section{One}\n\\setlength{\\parindent}{0pt}\nText.\n",
    });
    const r = await f.call("template.inspect", { projectId: p.id });
    assert.deepEqual(r.sources.map((s: any) => [s.path, s.role]), [["paper/main.tex", "entry"], ["paper/local.sty", "package"], ["paper/preamble.tex", "included"], ["paper/sections/one.tex", "included"]]);
    assert.deepEqual(
      r.parameters.map((x: any) => [x.name, x.source, x.line]),
      [
        ["\\documentclass", "paper/main.tex", 1],
        ["\\usepackage", "paper/main.tex", 2],
        ["\\linespread", "paper/local.sty", 1],
        ["\\geometry", "paper/preamble.tex", 1],
      ],
    );
    assert.equal(r.parameters[3].value, "\\geometry{a4paper,\n  margin=25mm}");
    assert.equal(r.citationMode, "unknown");
  } finally {
    await f.close();
  }
});

test("a Markdown manuscript is inspected through the template it names", async () => {
  const f = await engineFixture("scholay-template3-");
  try {
    const project = await f.call("projects.create", { name: "Paper", folder: path.join(f.root, "p") });
    const r = await f.call("template.inspect", { projectId: project.id });
    assert.deepEqual([r.format, r.template, r.citationMode, r.wordEngine], ["markdown", "scholay-paper@3", "footnotes", "pandoc"]);
    assert.equal(r.parameters.find((x: any) => x.group === "manuscript" && x.name === "title")?.value, "Paper");
    assert.equal(r.parameters.find((x: any) => x.group === "defaults" && x.name === "variables.linestretch")?.value, "1.5");
    assert.equal(r.parameters.find((x: any) => x.group === "defaults" && x.name === "variables.babelfonts.lao")?.value, "\\ScholayLaoFont");
    // The fonts are lists, the first installed one taken: macOS's own first.
    assert.match(String(r.parameters.find((x: any) => x.group === "defaults" && x.name.startsWith("variables.scholayfonts.lao"))?.value), /^Lao MN/);
    assert.equal(r.sources.find((s: any) => s.role === "word-reference")?.path, "template:scholay-paper@3/reference.docx");
    const csl = await f.call("template.source", { projectId: project.id, path: "template:scholay-paper@3/notes.csl", lines: 5 });
    assert.match(csl.text, /<style/);
    await assert.rejects(f.call("template.source", { projectId: project.id, path: "template:scholay-paper@3/reference.docx" }), /not text/);
    assert.match(r.issues.at(-1).message, /not proof of the built layout/);
    // Free to an assistant: it reads and changes nothing.
    assert.deepEqual(["template.inspect", "template.source"].map((n) => f.engine.catalogue.get(n).policy), ["free", "free"]);
  } finally {
    await f.close();
  }
});

test("the citation mode is read from what the sources declare", () => {
  assert.equal(latexCitationMode(["\\usepackage[backend=biber,style=verbose-ibid]{biblatex}"], "").mode, "footnotes");
  assert.equal(latexCitationMode(["\\usepackage[backend=biber,style=authoryear]{biblatex}"], "").mode, "author-date");
  assert.equal(latexCitationMode(["\\usepackage[backend=biber]{biblatex}"], "").mode, "numeric");
  assert.equal(latexCitationMode(["\\bibliographystyle{unsrt}"], "").mode, "numeric");
  assert.equal(latexCitationMode(["\\bibliographystyle{apalike}"], "").mode, "author-date");
  assert.equal(latexCitationMode(["\\section{x}"], "").mode, "unknown");
  assert.equal(cslCitationMode('<style xmlns="http://purl.org/net/xbiblio/csl" class="note" version="1.0">'), "footnotes");
  assert.equal(cslCitationMode('<style class="in-text"><citation><layout><text variable="citation-number"/></layout></citation></style>'), "numeric");
  assert.equal(cslCitationMode('<style class="in-text"><citation><layout><names variable="author"/></layout></citation></style>'), "author-date");
  assert.deepEqual(declarationsIn("\\newcommand{\\x}[1]{a {b} #1}\ntext \\ctexset{section={format=\\bfseries}}").map((d) => [d.name, d.value, d.line]), [
    ["\\newcommand", "\\newcommand{\\x}[1]{a {b} #1}", 1],
    ["\\ctexset", "\\ctexset{section={format=\\bfseries}}", 2],
  ]);
});
