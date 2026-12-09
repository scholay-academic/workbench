// A LaTeX chapter into Markdown, and back through Pandoc with the skeleton's writer: what comes back is what TeX
// read before.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { findProgram } from "../../packages/engine/kernel/platform.ts";
import yaml from "js-yaml";
import { chapterReader, defaultMacros, detectMacros, latexToMarkdown, texDifferences, texParagraphs, type TypesettingMacros } from "../../packages/core/latex-markdown.ts";
import { markdownCitations } from "../../packages/core/citations.ts";
import { wordCount } from "../../packages/core/manuscript.ts";
import { markdownCitingSentences } from "../../packages/core/citation-map.ts";

// Pandoc ends lines as the system does unless told; the chapters are kept with LF on every system.
const have = (p: string) => !!findProgram(p);
const writer = fileURLToPath(new URL("../../templates/latex-skeleton/1/writer.lua", import.meta.url));
const macros: TypesettingMacros = { spans: { lo: "bttlaotext" }, note: "bttnote", cite: "cite", located: "pagescite", headings: ["section", "subsection", "subsubsection"] };

const chapter = String.raw`% Evidence: SLC-0079-I027, SLC-0079-I028
\section{第一章\quad 绪论}

\subsection{1.1 研究背景}

徽州古城位于皖南北部\cite{Survey2013}。占比 50\%，见表1\pagescite[第2–3页，图1；第5页]{Marsh2016}\pagescite[22--25]{Yang2015}。
称为\bttlaotext{ເຮືອນ}的住宅，\textbf{C01} 与 house\_id，共 $n=17$ 条；图源\cite[Fig. 1]{Marsh2016}。 % a remark
2. 第二行以数字开头，点\ 对 \mbox{□1 18-29} 结束。

\noindent
\begin{minipage}{\textwidth}
\begin{center}
  \includegraphics[width=0.82\textwidth]{figures/a.png}

  \bttfigurecaption{图1.1\quad 分区图\cite{Marsh2016}}
\end{center}
\end{minipage}

\bttnote{注：据\pagescite[第282–284页]{Okoro2015}整理。}

\BTTChineseAbstract{%
摘要第一行。
摘要第二行。
}{关键词}

\clearpage
\section{附录}
\begin{longtable}{ll}
a & b \\
\end{longtable}
`;

test("a chapter's prose becomes Markdown and what Markdown cannot say stays LaTeX", () => {
  const { markdown, stats } = latexToMarkdown(chapter, macros);
  const blocks = markdown.trimEnd().split("\n\n");
  assert.equal(blocks[0], "<!--% Evidence: SLC-0079-I027, SLC-0079-I028-->");
  assert.equal(blocks[1], "# 第一章\u2003绪论");
  assert.equal(blocks[2], "## 1.1 研究背景");
  assert.equal(
    blocks[3],
    [
      "徽州古城位于皖南北部[@Survey2013]。占比 50%，见表1[@Marsh2016, 第2–3页，图1；第5页; @Yang2015, 22--25]。",
      "称为[ເຮືອນ]{lang=lo}的住宅，**C01** 与 house\\_id，共 $n=17$ 条；图源`\\cite[Fig. 1]{Marsh2016}`{=latex}。 <!--% a remark-->",
      "2\\. 第二行以数字开头，点`\\ 对`{=latex} `\\mbox{□1 18-29}`{=latex} 结束。",
    ].join("\n"),
  );
  // A figure is one raw block, its blank line and its indentation kept.
  assert.match(blocks[4], /^```\{=latex\}\n\\noindent\n\\begin\{minipage\}/);
  const figure = markdown.slice(markdown.indexOf("```{=latex}\n\\noindent"), markdown.indexOf("::: {.note}"));
  assert.match(figure, /\n {2}\\includegraphics.*\n\n {2}\\bttfigurecaption/);
  assert.match(markdown, /::: \{\.note\}\n注：据\[@Okoro2015, 第282–284页\]整理。\n:::/);
  // A command that wraps prose: its two lines stay LaTeX and the prose between them is prose.
  assert.match(markdown, /```\{=latex\}\n\\BTTChineseAbstract\{%\n```\n\n摘要第一行。\n摘要第二行。\n\n```\{=latex\}\n\}\{关键词\}\n```/);
  // A page break and the heading under it are apart, so the heading is a heading.
  assert.match(markdown, /```\{=latex\}\n\\clearpage\n```\n\n# 附录\n\n```\{=latex\}\n\\begin\{longtable\}/);
  assert.deepEqual([stats.headings, stats.notes, stats.spans, stats.citations, stats.keptCommands], [3, 1, 1, 4, ["\\cite[Fig. 1]{Marsh2016}"]]);

  // Every citation is still a citation: in the prose, in the note, in the raw span and in the figure's caption.
  assert.deepEqual(markdownCitations(markdown).map((c) => [c.key, c.locator?.raw ?? null]), [
    ["Survey2013", null],
    ["Marsh2016", "第2–3页，图1；第5页"],
    ["Yang2015", "22--25"],
    ["Marsh2016", "Fig. 1"],
    ["Marsh2016", null],
    ["Okoro2015", "第282–284页"],
  ]);
  assert.deepEqual(markdownCitingSentences(markdown).map((s) => s.keys), [["Survey2013"], ["Marsh2016", "Yang2015"], ["Marsh2016"], ["Marsh2016"], ["Okoro2015"]]);
});

test("the macros a manuscript is written with are read from its preamble and its chapters", () => {
  const preamble = String.raw`\DeclareRobustCommand{\bttlaotext}[1]{{\XeTeXlinebreaklocale "lo"\bttlaofont #1}}
\DeclareRobustCommand{\bttthaitext}[1]{{\XeTeXlinebreaklocale "th"\bttthaifont #1}}
\renewcommand{\pagescite}[2][]{\cite[#1]{#2}}
\newcommand{\bttnote}[1]{\par #1\par}
% \newcommand{\oldnote}[1]{#1}`;
  assert.deepEqual(detectMacros([preamble], [chapter]), { spans: { lo: "bttlaotext", th: "bttthaitext" }, note: "bttnote", cite: "cite", located: "pagescite", headings: ["section", "subsection", "subsubsection", "paragraph", "subparagraph"] });
  assert.deepEqual(detectMacros([""], ["\\chapter{One}\nText \\cite[p. 3]{a}."]).headings[0], "chapter");
  assert.equal(detectMacros([""], ["Text \\cite[p. 3]{a}."]).located, "cite");
});

test("two LaTeX texts are compared as TeX reads them", () => {
  assert.deepEqual(texParagraphs("a  b \n   c\n\n\n\nd\n"), ["a b\nc", "d"]);
  // Spaces, blank lines in a row, and a blank line after a heading, a page break or opening comment lines change nothing.
  assert.deepEqual(texDifferences("\\section{A}\ntext  one\n\n\n% note\nnext\n\\clearpage\nlast", "\\section{A}\n\ntext one\n\n% note\n\nnext\n\\clearpage\n\nlast\n"), []);
  // A paragraph break does, and so does a word.
  assert.equal(texDifferences("one\ntwo", "one\n\ntwo").length, 2);
  assert.deepEqual(texDifferences("a\n\nb\n\nc", "a\n\nB\n\nc"), [{ original: "b", generated: "B" }]);
  // A comment in the middle of a paragraph belongs to it.
  assert.equal(texDifferences("one\n% note\ntwo", "one\n% note\n\ntwo").length > 0, true);
});

test("the chapter comes back from Pandoc as the LaTeX it was", { skip: have("pandoc") ? false : "needs Pandoc" }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scholay-roundtrip-"));
  try {
    const { markdown } = latexToMarkdown(chapter, macros);
    fs.writeFileSync(path.join(dir, "c.md"), markdown);
    fs.writeFileSync(path.join(dir, "meta.yaml"), yaml.dump({ typesetting: macros }));
    const back = execFileSync(findProgram("pandoc")!, ["--eol=lf", "--from", chapterReader, "--metadata-file", "meta.yaml", "--to", writer, "c.md"], { cwd: dir, encoding: "utf8" });
    assert.deepEqual(texDifferences(chapter, back, macros.headings), []);
    // What a person then writes in Markdown is written the manuscript's way.
    fs.writeFileSync(path.join(dir, "new.md"), "## 新的一节 {.unnumbered}\n\n新的一段[@Lee2020, 第3页]，另见[@a; @b]，[ລາວ]{lang=lo} 与 *强调*、50% 和 A_B。[^1]\n\n- 一项[@Lee2020]\n- 二项\n\n[^1]: 脚注。\n");
    const written = execFileSync(findProgram("pandoc")!, ["--eol=lf", "--from", chapterReader, "--metadata-file", "meta.yaml", "--to", writer, "new.md"], { cwd: dir, encoding: "utf8" });
    assert.match(written, /^\\subsection\*\{新的一节\}\n\n新的一段\\pagescite\[第3页\]\{Lee2020\}，另见\\cite\{a,b\}，\\bttlaotext\{ລາວ\} 与 \\emph\{强调\}、50\\% 和 A\\_B。\\footnote\{脚注。\}\n/);
    assert.match(written, /\\begin\{itemize\}[\s\S]*\\item\s+一项\\cite\{Lee2020\}[\s\S]*\\end\{itemize\}/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("a note written in Markdown with a line of space or a comment in it keeps its lines in the LaTeX", { skip: have("pandoc") ? false : "needs Pandoc" }, () => {
  // The Word exporter's test of such a note starts from this LaTeX (tests/writing/test_vertical_space.py, FROM_MARKDOWN).
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scholay-note-"));
  try {
    fs.writeFileSync(path.join(dir, "meta.yaml"), yaml.dump({ typesetting: macros }));
    const vskip = "正文\\footnote{第一段注释。\n\\vskip 6pt\n第二段注释。}继续。\n";
    const cases: Array<[string, string]> = [
      ["正文^[第一段注释。\n\\vskip 6pt\n第二段注释。]继续。\n", vskip],
      ["正文[^1]继续。\n\n[^1]: 第一段注释。\n    \\vskip 6pt\n    第二段注释。\n", vskip],
      ["正文^[第一段注释。\n\\smallbreak\n第二段注释。]继续。\n", "正文\\footnote{第一段注释。\n\\smallbreak\n第二段注释。}继续。\n"],
      ["正文^[第一段注释。\n<!--% 待核对 -->\n第二段注释。]继续。\n", "正文\\footnote{第一段注释。\n% 待核对 \n第二段注释。}继续。\n"],
      ["正文[^1]继续。\n\n[^1]: 第一段注释。\n    <!--% 待核对 -->\n    第二段注释。\n", "正文\\footnote{第一段注释。\n% 待核对 \n第二段注释。}继续。\n"],
    ];
    for (const [markdown, latex] of cases) {
      fs.writeFileSync(path.join(dir, "note.md"), markdown);
      assert.equal(execFileSync(findProgram("pandoc")!, ["--eol=lf", "--from", chapterReader, "--metadata-file", "meta.yaml", "--to", writer, "note.md"], { cwd: dir, encoding: "utf8" }), latex);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("a converted chapter counts the words its LaTeX counted, text kept as LaTeX included", () => {
  const tex = String.raw`% Evidence: A-01, A-02
\section{Roofs}
The roof is steep \laoword{ຫຼັງຄາ}.

\begin{abstract}
木构干栏建筑的屋顶坡度较大。
\end{abstract}
`;
  const { markdown } = latexToMarkdown(tex, { ...defaultMacros, spans: { lo: "laoword" } });
  assert.match(markdown, /```\{=latex\}/);
  // The comment line and the span's attribute are not words; the environment's text is.
  assert.equal(wordCount(markdown, "one.md"), wordCount(tex, "one.tex"));
  assert.match(markdown, /\{lang=lo\}/);
  // One heading word, four words, one Lao word, thirteen characters.
  assert.equal(wordCount(markdown, "one.md"), 1 + 4 + 1 + 13);
});
