import test from "node:test";
import assert from "node:assert/strict";
import { inlineDiff } from "../../packages/core/diff.ts";
import { recordIncomplete } from "../../packages/core/records.ts";

const show = (parts: { kind: string; text: string }[]) => parts.map((p) => (p.kind === "same" ? p.text : p.kind === "del" ? `[-${p.text}-]` : `{+${p.text}+}`)).join("");

test("an inline difference: Chinese by character, other scripts by word, the same text around it kept", () => {
  assert.equal(show(inlineDiff("从构造关系看，这一安排也为空气流通提供了条件。", "这一安排还为空气流通提供了条件。")), "[-从构造关系看，-]这一安排[-也-]{+还+}为空气流通提供了条件。");
  assert.equal(show(inlineDiff("The roof carries meaning.", "The steep roof carries meaning.")), "The {+steep +}roof carries meaning.");
  assert.equal(show(inlineDiff("same", "same")), "same");
  assert.deepEqual(inlineDiff("", "new"), [{ kind: "ins", text: "new" }]);
});

test("a record is incomplete without a title of its own or its authors", () => {
  assert.equal(recordIncomplete({ title: "Paksy-village-2010", authors: "" }, "Paksy-village-2010.pdf"), true);
  assert.equal(recordIncomplete({ title: "Chiranthanut_Funo_Nukada_2010_Paksy", authors: "Chiranthanut, C." }, "Chiranthanut_Funo_Nukada_2010_Paksy.pdf"), true);
  assert.equal(recordIncomplete({ title: "バーン・パクシー村の空間構成に関する考察", authors: "" }, "Paksy-village-2010.pdf"), true);
  assert.equal(recordIncomplete({ title: "バーン・パクシー村の空間構成に関する考察", authors: "Chiranthanut, Chantanee" }, "Paksy-village-2010.pdf"), false);
});

test("a chapter for reading: figures, the abstract's macros, tables, \\par and citations become what they stand for", async () => {
  const { readingChapter } = await import("../../packages/core/reading.ts");
  const text = [
    "```{=latex}",
    "\\BTTChineseAbstract{%",
    "```",
    "",
    "第一段。`\\par`{=latex}",
    "第二段，引用一处[@lee2020, p. 3; @srisuk2012]，又一处`\\cite[Fig. 1]{yang2019}`{=latex}。",
    "",
    "```{=latex}",
    "}{皖南徽州古城，干栏式建筑}",
    "```",
    "",
    "```{=latex}",
    "\\noindent",
    "\\begin{minipage}{\\textwidth}",
    "\\includegraphics[width=0.9\\textwidth]{figures/a.jpg}",
    "\\bttfigurecaption{图3.1\\quad 地方材料（田野调查照片）}",
    "\\end{minipage}",
    "```",
    "",
    "```{=latex}",
    "\\clearpage",
    "```",
    "",
    "```{=latex}",
    "\\btttablecaption{表1.1\\quad 研究问题}",
    "\\begin{tabular}{p{0.3\\textwidth}p{0.4\\textwidth}}",
    "\\toprule",
    "问题 & 章节 \\\\",
    "\\midrule",
    "house\\_id & 第二章 \\\\",
    "\\bottomrule",
    "\\end{tabular}",
    "```",
  ].join("\n");
  const r = readingChapter(text, "04_writing_layer");
  assert.match(r.markdown, /<h2 class="scholay-reading-abstract">摘要<\/h2>/);
  assert.match(r.markdown, /<b>关键词：<\/b>皖南徽州古城，干栏式建筑/);
  assert.match(r.markdown, /第一段。\n\n第二段/);
  assert.deepEqual(r.notes.map((n) => [n.n, n.key, n.locator?.raw ?? null]), [[1, "lee2020", "p. 3"], [2, "srisuk2012", null], [3, "yang2019", "Fig. 1"]]);
  assert.match(r.markdown, /引用一处<sup class="scholay-note" data-i="0" data-n="1" data-key="lee2020">1<\/sup><sup class="scholay-note-sep">,<\/sup><sup class="scholay-note" data-i="1" data-n="2"/);
  assert.match(r.markdown, /data-scholay-src="04_writing_layer\/figures\/a\.jpg"/);
  assert.match(r.markdown, /<div class="scholay-reading-caption">图3\.1　地方材料（田野调查照片）<\/div>/);
  assert.match(r.markdown, /表1\.1　研究问题<\/div>\n\n\| 问题 \| 章节 \|\n\| --- \| --- \|\n\| house\\_id \| 第二章 \|/);
  assert.doesNotMatch(r.markdown, /clearpage|\{=latex\}|p0\.3/);
  assert.equal(r.figures, 1);
});

test("citations are numbered by the work they cite, in the order first cited, across chapters", async () => {
  const { readingChapter } = await import("../../packages/core/reading.ts");
  const numbers = new Map<string, number>();
  const one = readingChapter("甲[@b2020]。乙[@a2019; @b2020, p. 3]。\n", "", numbers);
  const two = readingChapter("丙[@c2021]。丁[@a2019]。\n", "", numbers);
  assert.deepEqual(one.notes.map((n) => [n.n, n.key, n.locator?.raw ?? null]), [[1, "b2020", null], [2, "a2019", null], [1, "b2020", "p. 3"]]);
  assert.deepEqual(two.notes.map((n) => [n.n, n.key]), [[3, "c2021"], [2, "a2019"]]);
  assert.deepEqual([...numbers], [["b2020", 1], ["a2019", 2], ["c2021", 3]]);
  // The same work cited again carries its number again; each mark knows its own place, and so its own page.
  assert.match(one.markdown, /乙<sup class="scholay-note" data-i="1" data-n="2" data-key="a2019">2<\/sup><sup class="scholay-note-sep">,<\/sup><sup class="scholay-note" data-i="2" data-n="1" data-key="b2020">1<\/sup>。/);
  // A chapter read alone numbers its works from 1.
  assert.deepEqual(readingChapter("丙[@c2021]。\n").notes.map((n) => n.n), [1]);
});

test("raw LaTeX is read with its citations where it is shown: a figure's source, a table's cell, a list's item", async () => {
  const { readingChapter } = await import("../../packages/core/reading.ts");
  const text = [
    "前文[@a2020]。",
    "",
    "```{=latex}",
    "\\begin{figure}[htbp]",
    "  \\centering",
    "  \\includegraphics[width=0.9\\linewidth]{../assets/figures/fig-01.png}",
    "  \\caption{祭家灵仪式}",
    "  \\figsource{《民族历史》，2011年。\\cite{keo2011}}",
    "\\end{figure}",
    "```",
    "",
    "后文[@b2021; @keo2011, p. 4]。",
    "",
    "```{=latex}",
    "\\begin{table}\\caption{对照}",
    "\\begin{tabular}{ll}",
    "house\\_id & 见\\cite[p. 9]{c2019} \\\\",
    "\\end{tabular}",
    "\\end{table}",
    "```",
    "",
    "```{=latex}",
    "\\addcontentsline{toc}{section}{参考文献}",
    "\\begin{enumerate}",
    "\\item 《\\emph{Bangkok Recorder}》，\\url{https://example.org/a\\textasciitilde b}。",
    "\\item 第二条。",
    "\\end{enumerate}",
    "```",
    "",
  ].join("\n");
  const r = readingChapter(text, "manuscript");
  // Works are numbered as a reader meets them: the figure's source comes before the text after it.
  assert.deepEqual(r.notes.map((n) => [n.n, n.key]), [[1, "a2020"], [2, "keo2011"], [3, "b2021"], [2, "keo2011"], [4, "c2019"]]);
  assert.match(r.markdown, /data-scholay-src="assets\/figures\/fig-01\.png"/);
  assert.match(r.markdown, /<div class="scholay-reading-caption">祭家灵仪式<\/div><div class="scholay-reading-source">《民族历史》，2011年。<sup class="scholay-note" data-i="1" data-n="2" data-key="keo2011">2<\/sup><\/div>/);
  assert.match(r.markdown, /\| house\\_id \| 见<sup class="scholay-note" data-i="4" data-n="4" data-key="c2019">4<\/sup> \|/);
  assert.match(r.markdown, /<ol class="scholay-reading-list"><li>《Bangkok Recorder》，https:\/\/example\.org\/a~b。<\/li><li>第二条。<\/li><\/ol>/);
  assert.doesNotMatch(r.markdown, /addcontentsline|\\cite|\{=latex\}/);
});

test("a fenced note is read as a note, and a passage read is found again in its source", async () => {
  const { readingChapter, findPassage } = await import("../../packages/core/reading.ts");
  const source = "## 2.1　研究现状\n\n**第一，文献分析法。**本文系统整理皖南传统住宅。\n\n::: {.note}\n注：四行依次据调查报告第1–2页[@dossier]。\n:::\n\n::: {.aside}\n一段。\n\n两段。\n:::\n\n如图1.1所示`\\cite[Fig. 1]{marsh}`{=latex}，徽州古城历史城市与湄公河相连。\n";
  const r = readingChapter(source);
  assert.match(r.markdown, /<p class="scholay-reading-note">注：四行依次据调查报告第1–2页<sup class="scholay-note" data-i="0" data-n="1" data-key="dossier">1<\/sup>。\n<\/p>/);
  assert.doesNotMatch(r.markdown, /:::/);
  assert.match(r.markdown, /一段。\n\n两段。/);
  // Whitespace of another kind, emphasis marks and a citation between the words do not hide a passage.
  assert.equal(findPassage(source, "2.1 研究现状"), source.indexOf("2.1"));
  assert.equal(findPassage(source, "第一，文献分析法。本文系统整理皖南"), source.indexOf("第一"));
  assert.equal(findPassage(source, "如图1.1所示，徽州古城历史城市"), source.indexOf("如图"));
  assert.equal(findPassage(source, "不在这一章里的话"), null);
  assert.equal(findPassage(source, "一段"), null);
});

test("a note names the work in a few words, from a record or from a bibliography entry", async () => {
  const { noteText, noteFromRecord, noteFromBib, locatorText } = await import("../../packages/core/notes.ts");
  assert.equal(noteText(noteFromRecord({ title: "Changing Landscape of Riverton", authors: "Ada Marsh; Ben Okoro; Chen Lin; Dana Weiss", metadata: { year: 2017, venue: "Sustainability" } })), "Marsh et al., “Changing Landscape of Riverton”, Sustainability, 2017");
  const { bibEntries } = await import("../../packages/core/citation-check.ts");
  const bib = bibEntries(`@article{paksy,
  author = {Chiranthanut, Chantanee and Funo, Shuji and Nukada, Naoko},
  title = {バーン・パクシー村の空間構成に関する考察},
  journaltitle = {日本建築学会計画系論文集},
  year = {2010}
}
@report{dossier,
  author = {{Department of Museums and Archaeology, Ministry of Information and Culture, Ruritania}},
  title = {Nomination to UNESCO's List of World Heritage Sites: City of Riverton},
  year = {1994},
  institution = {Ministry of Information and Culture, Ruritania}
}`);
  assert.equal(noteText(noteFromBib(bib.get("paksy")!)), "Chiranthanut, Funo, Nukada, 《バーン・パクシー村の空間構成に関する考察》, 《日本建築学会計画系論文集》, 2010");
  // A name wholly in braces is a body's: its "and" does not split it, and it is given whole.
  assert.deepEqual(bib.get("dossier")!.names, [{ name: "Department of Museums and Archaeology, Ministry of Information and Culture, Ruritania", body: true }]);
  assert.equal(noteText(noteFromBib(bib.get("dossier")!)), "Department of Museums and Archaeology, Ministry of Information and Culture, Ruritania, “Nomination to UNESCO's List of World Heritage Sites: City of Riverton”, 1994");
  assert.equal(noteText(noteFromRecord({ title: "徽州古城传统民居研究", authors: "陈某", metadata: { year: 2019, venue: "某某大学" } })), "陈某, 《徽州古城传统民居研究》, 某某大学, 2019");
  assert.equal(noteText(noteFromRecord({ title: "中国南方干栏及其变迁", authors: "石拓", metadata: { year: 2016, publisher: "华南理工大学出版社（广州）" } })), "石拓, 《中国南方干栏及其变迁》, 华南理工大学出版社（广州）, 2016");
  assert.equal(noteText(noteFromRecord({ title: "Conservation of Riverton World Heritage Site", authors: "Erin Halloway", metadata: { year: 2010, venue: "Museums, Cultural Mapping \\& Heritage Tourism" } })), "Halloway, “Conservation of Riverton World Heritage Site”, Museums, Cultural Mapping & Heritage Tourism, 2010");
  // A body's name in a record is given whole; a Lao title is quoted as a Latin one is, not in book quotes.
  assert.equal(noteText(noteFromRecord({ title: "Fascicule n° 2 : Détails architecturaux", authors: "La Maison du Patrimoine", metadata: {} })), "La Maison du Patrimoine, “Fascicule n° 2 : Détails architecturaux”");
  assert.equal(noteText(noteFromRecord({ title: "ເຮືອນລາວ", authors: "Sophie Clément-Charpentier; Pierre Clément", metadata: { year: 2003, publisher: "Dokked Publishing and Distribution" } })), "Clément-Charpentier, Clément, “ເຮືອນລາວ”, Dokked Publishing and Distribution, 2003");
  assert.equal(locatorText({ label: "page", from: 18, raw: "PDF第18页", pdf: true }), "PDF p. 18");
});

// What a browser reads in HTML text: its references as the characters they stand for.
const unescape = (s: string) => s.replace(/&#10;/g, "\n").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
// Markdown's blocks: an HTML block ends at the first blank line.
const markdownBlocks = (markdown: string) => markdown.trim().split(/\n(?:[ \t]*\n)+/);
const fence = (latex: string) => `\`\`\`{=latex}\n${latex}\n\`\`\``;

test("reading: kept LaTeX with blank lines in it stays whole in its box, shown as written", async () => {
  const { readingChapter } = await import("../../packages/core/reading.ts");
  const tikz = [
    "\\begin{figure}[htbp]",
    "\\centering",
    "\\begin{tikzpicture}[x=1cm, y=1cm]",
    "\\draw (0,0) rectangle (4,3);",
    "",
    "% 柱",
    "\\node at (2,1.5) {柱 & 梁 <a>};",
    "",
    "",
    "  ",
    "\\draw[->] (0,0) -- (1,1);",
    "\\end{tikzpicture}",
    "\\bttfigurecaption{图1.4\\quad 干栏式住宅剖面示意}",
    "\\end{figure}",
  ].join("\n");
  const kept = ["\\begin{center}", "第一行", "", "", "  ", "第二行", "\\end{center}"].join("\n");
  const r = readingChapter(["前文。", fence(tikz), fence(kept), "后文。", ""].join("\n\n"));
  const blocks = markdownBlocks(r.markdown);
  assert.equal(blocks.length, 4);
  assert.deepEqual([blocks[0], blocks[3]], ["前文。", "后文。"]);
  // The code, folded, and the caption under it are one block: nothing of the code is read as text.
  assert.match(blocks[1], /^<div class="scholay-reading-figure is-drawn"><details class="scholay-raw"><summary>TikZ<\/summary><pre>[^\n]*<\/pre><\/details><div class="scholay-reading-caption">图1\.4　干栏式住宅剖面示意<\/div><\/div>$/);
  assert.match(blocks[2], /^<pre class="scholay-raw">[^\n]*<\/pre>$/);
  // Its blank lines, a line of spaces and the characters HTML escapes are shown as written; two blank lines stay two.
  const shown = (html: string) => unescape(/<pre[^>]*>(.*)<\/pre>/.exec(html)![1]);
  assert.equal(shown(blocks[1]), tikz);
  assert.equal(shown(blocks[2]), kept);
  assert.equal(r.figures, 1);
});

test("reading: keywords, a caption, a source, an item, a note or a cell over a blank line stay in their element", async () => {
  const { readingChapter } = await import("../../packages/core/reading.ts");
  const text = [
    fence("\\BTTChineseAbstract{%"),
    "摘要正文。",
    fence("}{皖南徽州古城，\n\n干栏式建筑}"),
    fence("\\begin{figure}[htbp]\n\\centering\n\\includegraphics[width=\\linewidth]{figures/b.jpg}\n\\caption{干栏式住宅\n\n（剖面）}\n\\figsource{作者自绘。\n\n据田野测量。}\n\\end{figure}"),
    fence("\\begin{itemize}\n\\item 第一项。\n\n第一项的第二段。\n\\item 第二项。\n\\end{itemize}"),
    fence("\\btttablecaption{表2.1\\quad 测量}\n\\begin{tabular}{p{0.3\\textwidth}p{0.4\\textwidth}}\n\\toprule\n部位 & 尺寸 \\\\\n\\midrule\n柱 & 高 2.1 m\n\n（估计） \\\\\n\\bottomrule\n\\end{tabular}\n\\bttnote{注：第一句。\n\n第二句。}"),
    "",
  ].join("\n\n");
  assert.deepEqual(markdownBlocks(readingChapter(text).markdown), [
    '<h2 class="scholay-reading-abstract">摘要</h2>',
    "摘要正文。",
    '<p class="scholay-reading-keywords"><b>关键词：</b>皖南徽州古城，&#10;&#10;干栏式建筑</p>',
    '<div class="scholay-reading-figure"><img class="scholay-reading-image" data-scholay-src="figures/b.jpg" alt="干栏式住宅&#10;&#10;（剖面）"><div class="scholay-reading-caption">干栏式住宅&#10;&#10;（剖面）</div><div class="scholay-reading-source">作者自绘。&#10;&#10;据田野测量。</div></div>',
    '<ul class="scholay-reading-list"><li>第一项。&#10;&#10;第一项的第二段。</li><li>第二项。</li></ul>',
    '<div class="scholay-reading-caption is-table">表2.1　测量</div>',
    '<p class="scholay-reading-note">注：第一句。&#10;&#10;第二句。</p>',
    "| 部位 | 尺寸 |\n| --- | --- |\n| 柱 | 高 2.1 m&#10;&#10;（估计） |",
  ]);
});

test("reading: a Pandoc table caption after a table is set as the table's caption", async () => {
  const { readingChapter } = await import("../../packages/core/reading.ts");
  const r = readingChapter("| a | b |\n|---|---|\n| 1 | 2 |\n\n: 表 1 · 确认的<批量>邀请链\n\nAfter.\n\n: not a caption\n");
  assert.match(r.markdown, /\| 1 \| 2 \|\n\n<div class="scholay-reading-caption is-table">表 1 · 确认的&lt;批量&gt;邀请链<\/div>/);
  assert.match(r.markdown, /^: not a caption$/m);
});
