import test from "node:test";
import assert from "node:assert/strict";
import { buildEdition, escapeMarkdown, isDebris, joinLines, scriptOf, type EditionPage, garbledText } from "../../packages/core/edition.ts";

const page = (n: number, text: string, more: Partial<EditionPage> = {}): EditionPage => ({ page: n, text, readable: true, ...more });
const marker = (n: number) => `<span class="scholay-page" data-page="${n}"></span>`;

test("lines are joined as their script is written: no space in Chinese, Thai or Lao, a broken word made whole", () => {
  assert.equal(joinLines(["徽州古城传统民居的屋顶结构", "主要由叉手和椽子组成。"]), "徽州古城传统民居的屋顶结构主要由叉手和椽子组成。");
  assert.equal(joinLines(["徽 州 古 城 传统 民居"]), "徽州古城传统民居", "spaces a recogniser put between Han characters go");
  assert.equal(joinLines(["そ れ 以外 の 屋根形態 は ジ ュ アフ ェ ード で ある 。"]), "それ以外の屋根形態はジュアフェードである。", "and between Japanese kana");
  assert.equal(joinLines(["认为室内的是神主 ， 三个建筑 “ 南向 ”。"]), "认为室内的是神主，三个建筑“南向”。", "and beside full-width punctuation");
  assert.equal(joinLines(["ເຮືອນລາວແບບດັ້ງເດີມ", "ມີເສົາສູງ"]), "ເຮືອນລາວແບບດັ້ງເດີມມີເສົາສູງ");
  assert.equal(joinLines(["ห ม า ย ถึ ง ห้ อ ง น อ น ซึ่ ง ไม่ อ นุ ญา ต"]), "หมายถึงห้องนอนซึ่งไม่อนุญาต", "letters a recogniser spaced apart");
  assert.equal(joinLines(["เรือนไทยภาคกลาง มีใต้ถุนสูง"]), "เรือนไทยภาคกลาง มีใต้ถุนสูง", "a space between phrases stays");
  assert.equal(joinLines(["the house is raised on posts and the ex-", "ample shows"]), "the house is raised on posts and the example shows");
  assert.equal(joinLines(["to protect archaeolog‐", "ical sites"]), "to protect archaeological sites", "the Unicode hyphen too");
  assert.equal(joinLines(["a well-", "Known case"]), "a well- Known case", "a capital after a hyphen is a new word");
  assert.equal(scriptOf("ເຮືອນລາວ house"), "lao");
});

test("text that would become Markdown reads as itself", () => {
  assert.equal(escapeMarkdown("#tag and [[link]] and *stress* and $x$"), "\\#tag and \\[\\[link\\]\\] and \\*stress\\* and \\$x\\$");
  assert.equal(escapeMarkdown("1. not a list"), "1\\. not a list");
  assert.equal(escapeMarkdown("- not an item"), "\\- not an item");
  assert.equal(escapeMarkdown("a | b == c %% d"), "a \\| b =\\= c %\\% d");
  assert.equal(escapeMarkdown("<b>"), "\\<b\\>");
});

test("debris from pictures and stains is not text", () => {
  assert.ok(isDebris(". ค้ 1", "thai"));
  assert.ok(isDebris("agluy  a", "thai"), "stray Latin on a Thai page");
  assert.ok(isDebris("—", "latin"));
  assert.ok(!isDebris("agluy is a word here", "latin"));
  assert.ok(!isDebris("ศูนย์วัฒนธรรม", "thai"));
});

test("running heads and page numbers go; a paragraph cut by a page break is one paragraph with the page's marker inside", () => {
  const r = buildEdition({
    pages: [
      page(1, "SOCIAL SPACE\nThe house is raised on posts, and the space below is used\nfor storage and for work.\n\nIt is entered by a ladder from the side, and the\nhearth stands\n93"),
      page(2, "SOCIAL SPACE\nin the middle of the main room, under the ridge.\n\nTimber comes from the village forest.\n94"),
      page(3, "SOCIAL SPACE\nThe roof is thatched with grass, renewed every few years.\n95"),
    ],
  });
  assert.ok(!r.markdown.includes("SOCIAL SPACE"));
  assert.ok(!/^9[345]$/mu.test(r.markdown));
  assert.match(r.markdown, new RegExp(`and the hearth stands ${marker(2).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}in the middle of the main room`));
  assert.match(r.markdown, /^The house is raised on posts, and the space below is used for storage and for work\.$/mu);
  assert.equal(r.stats.crossPage, 1);
  assert.ok(r.stats.dropped.running >= 3 && r.stats.dropped.numbers >= 3);
  assert.ok(r.markdown.startsWith(marker(1)));
});

test("captions go with their figures, after the paragraph that runs on; footnotes go to the foot of their page", () => {
  const r = buildEdition({
    pages: [
      page(1, "第二章 干栏建筑\n\n四川成都十二桥商代建筑遗址发现了大量的建筑构件，遗址规模巨大。①\n\n图2-21 四川成都十二桥商代建筑遗址\n引自:《文物》1987年第12期\n\n复原建筑为干栏式，基础是由8排下端削尖的圆木桩\n\n① 成都市博物馆：《成都十二桥商代建筑遗址第一期发掘简报》。"),
      page(2, "打入土中形成。\n\n另外发现带有卯口的长木5根。"),
    ],
    figures: [{ page: 1, box: { x: 0.1, y: 0.4, w: 0.8, h: 0.3 }, kind: "figure", file: "figures/p0001-1.jpg" }],
  });
  const md = r.markdown;
  assert.match(md, /^# 第二章 干栏建筑$/mu);
  assert.match(md, /遗址规模巨大。①$/mu, "the note's reference stays in the text");
  assert.match(md, /^> ① 成都市博物馆/mu, "the note itself goes to the foot");
  assert.match(md, /圆木桩<span class="scholay-page" data-page="2"><\/span>打入土中形成。/u);
  const fig = md.indexOf("![图2-21 四川成都十二桥商代建筑遗址 引自:《文物》1987年第12期](figures/p0001-1.jpg)");
  assert.ok(fig > md.indexOf("打入土中形成"), "page 1's figure comes after the paragraph that runs on to page 2");
  assert.ok(fig < md.indexOf("另外发现"));
  assert.equal(r.stats.figures, 1);
  assert.equal(r.stats.footnotes, 1);
  assert.equal(r.script, "han");
});

test("with line boxes and a layout, each line is read as the region it sits in", () => {
  const text = "63\nChapter 3\nThe granary stands apart from the house.\nIt is raised higher.\nscan stamp\nFig. 4 The granary\n1 J. Vidal, Plants of Laos.";
  const at = (s: string) => text.indexOf(s);
  const line = (s: string, y: number) => ({ start: at(s), end: at(s) + s.length, box: { x: 0.1, y, w: 0.8, h: 0.02 } });
  const r = buildEdition({
    pages: [
      page(1, text, {
        lines: [line("63", 0.02), line("Chapter 3", 0.1), line("The granary stands apart from the house.", 0.2), line("It is raised higher.", 0.23), line("scan stamp", 0.95), line("Fig. 4 The granary", 0.6), line("1 J. Vidal, Plants of Laos.", 0.9)],
        regions: [
          { kind: "number", box: { x: 0, y: 0, w: 1, h: 0.05 } },
          { kind: "heading", box: { x: 0, y: 0.08, w: 1, h: 0.05 } },
          { kind: "text", box: { x: 0, y: 0.18, w: 1, h: 0.1 } },
          { kind: "figure", box: { x: 0.1, y: 0.3, w: 0.8, h: 0.25 } },
          { kind: "caption", box: { x: 0, y: 0.58, w: 1, h: 0.05 } },
          { kind: "footnote", box: { x: 0, y: 0.88, w: 1, h: 0.04 } },
          { kind: "footer", box: { x: 0, y: 0.93, w: 1, h: 0.05 } },
        ],
      }),
    ],
    figures: [{ page: 1, box: { x: 0.1, y: 0.3, w: 0.8, h: 0.25 }, kind: "figure", file: "figures/p0001-1.jpg" }],
    pageOffset: 62,
  });
  const md = r.markdown;
  assert.ok(md.startsWith('<span class="scholay-page" data-page="1"></span>'), "page 1 is printed page -61: no printed number");
  assert.match(md, /^# Chapter 3$/mu);
  assert.match(md, /^The granary stands apart from the house\. It is raised higher\.$/mu);
  assert.match(md, /^> 1 J\. Vidal, Plants of Laos\.$/mu);
  assert.match(md, /!\[Fig\. 4 The granary\]\(figures\/p0001-1\.jpg\)/u);
  assert.ok(!md.includes("scan stamp") && !/^63$/mu.test(md));
  assert.equal(r.stats.laidOut, 1);
});

test("a page without readable text keeps its marker, its figures, and says so; doubtful text is named", () => {
  const r = buildEdition({
    pages: [page(1, "", { readable: false }), page(2, "B u i l t a round 1 9 5 0 : n o metal y e t . T h e house s t a n d s")],
    figures: [{ page: 1, box: { x: 0, y: 0, w: 1, h: 0.5 }, kind: "figure", file: "figures/p0001-1.jpg" }],
    pageOffset: 0,
  });
  assert.match(r.markdown, /data-page="1" data-printed="1"/u);
  assert.match(r.markdown, /<!-- page 1: no readable text -->/u);
  assert.match(r.markdown, /!\[\]\(figures\/p0001-1\.jpg\)/u);
  assert.deepEqual(r.pages.map((p) => p.text), ["none", "text"]);
  assert.ok(r.doubts.some((d) => d.startsWith("words broken into letters")));
  assert.ok(r.doubts.some((d) => d.startsWith("1 of 2 pages without readable text")));
});

test("a heading whose level is not written in it nests under the heading before it", () => {
  const text = "2.2.2 Social Environment\n(1) Population\nAs of 2017 the province had 455,000 people.";
  const at = (s: string) => text.indexOf(s);
  const line = (s: string, y: number) => ({ start: at(s), end: at(s) + s.length, box: { x: 0.1, y, w: 0.8, h: 0.02 } });
  const r = buildEdition({
    pages: [
      page(1, text, {
        lines: [line("2.2.2 Social Environment", 0.1), line("(1) Population", 0.15), line("As of 2017 the province had 455,000 people.", 0.2)],
        regions: [
          { kind: "heading", box: { x: 0, y: 0.08, w: 1, h: 0.05 } },
          { kind: "heading", box: { x: 0, y: 0.135, w: 1, h: 0.04 } },
          { kind: "text", box: { x: 0, y: 0.18, w: 1, h: 0.06 } },
        ],
      }),
    ],
  });
  assert.match(r.markdown, /^### 2\.2\.2 Social Environment$/mu);
  assert.match(r.markdown, /^#### \(1\) Population$/mu);
});

test("a PDF's own text garbled throughout is told from real text with some capitals", () => {
  const shouting = "RERE KES BISESRRENROS PRKSKG ROE REERR CRRFEKERHRD SRRXSBRARR MRK EK LES EKREMSHR AREER PERSS ".repeat(3);
  const english = "The house is raised on posts, and the space below it is used for weaving and for keeping animals. ".repeat(3);
  const legacy = "ĉââćèïøøóïčøčþ đðŗÜđðŨîÿŠüîēúŠÜìĊęëĎÖÖĞćÖĆïēé÷đÿćĒăÖÙČĂđÿćìĊę×ċĚîêšîĒøÖ ÿŠüîđÿć×üĆâ ".repeat(3);
  const vietnamese = "Nghĩ về bản sắc kiến trúc Việt Nam, những ngôi nhà truyền thống được dựng bằng gỗ và tre. ".repeat(3);
  assert.equal(garbledText([shouting, shouting, shouting, english], "han"), "capitals");
  // A French work's plates in capitals are not garbage.
  assert.equal(garbledText([shouting, shouting, shouting, english], "latin"), null);
  assert.equal(garbledText([legacy, legacy, legacy]), "legacy-encoding");
  // A few all-capitals pages (a cover, a list of references) are not a garbled document.
  assert.equal(garbledText([shouting, ...Array(10).fill(english)]), null);
  assert.equal(garbledText(Array(5).fill(vietnamese)), null);
});

test("a line goes to the region that holds it: a formula inside a sentence or a table does not take it, and a table's own text stays", () => {
  // Modelled on a Word-made Chinese thesis (pp. 46–47): t-test sentences with inline formulas, a table
  // whose cells the model boxed as formulas, notes under the table the model calls "vision_footnote".
  const rows = [
    ["某某大学硕士学位论文", 0.04, "header"],
    ["表 4-1 两组儿童的人口学资料", 0.08, "title"],
    ["以两组儿童为组别，平均值差异的统计结果如表 4-3 所示。", 0.12, "note"],
    ["表 4-3 不同组别间的差异 t 检验", 0.2, "caption"],
    ["因变量指标组别 n M SD t df p", 0.24, "table"],
    ["正常⼉童 74 0.36 0.21", 0.27, "table"],
    ["c", 0.3, "table"],
    ["ADHD 儿童 70 0.39 0.27", 0.33, "table"],
    ["在 c 指标上，正常儿童（M = 0.36, SD = 0.21, n = 74）与 ADHD 儿童（M", 0.5, "text"],
    ["= 0.39, SD = 0.27, n = 70）之间的差异不显著，t(142) = -0.607, p = .545。", 0.53, "text"],
  ] as const;
  const text = rows.map((r) => r[0]).join("\n");
  let at = 0;
  const lines = rows.map(([s, y, what]) => {
    const start = text.indexOf(s, at);
    at = start + s.length;
    const w = what === "table" ? (s === "c" ? 0.02 : 0.5) : 0.7;
    return { start, end: start + s.length, box: { x: what === "table" ? 0.25 : 0.15, y, w, h: 0.02 } };
  });
  const tableBox = { x: 0.2, y: 0.22, w: 0.6, h: 0.14 };
  const regions = [
    { kind: "header", label: "header", box: { x: 0.3, y: 0.03, w: 0.4, h: 0.03 } },
    { kind: "heading", label: "paragraph_title", box: { x: 0.1, y: 0.07, w: 0.8, h: 0.03 } },
    { kind: "caption", label: "vision_footnote", box: { x: 0.1, y: 0.11, w: 0.8, h: 0.04 } },
    { kind: "caption", label: "figure_title", box: { x: 0.1, y: 0.19, w: 0.8, h: 0.03 } },
    { kind: "table", label: "table", box: tableBox },
    // A cell's symbol, and a formula in the middle of a sentence's line.
    { kind: "formula", label: "inline_formula", box: { x: 0.24, y: 0.295, w: 0.04, h: 0.03 } },
    { kind: "formula", label: "inline_formula", box: { x: 0.4, y: 0.265, w: 0.1, h: 0.03 } },
    { kind: "text", label: "text", box: { x: 0.1, y: 0.48, w: 0.8, h: 0.08 } },
    { kind: "formula", label: "inline_formula", box: { x: 0.45, y: 0.495, w: 0.1, h: 0.03 } },
    // A picture with no text in it, below the paragraph.
    { kind: "figure", label: "image", box: { x: 0.2, y: 0.6, w: 0.6, h: 0.2 } },
  ] satisfies EditionPage["regions"];
  const figures = [
    { page: 1, box: tableBox, kind: "table" as const, file: "figures/p0001-1.jpg" },
    { page: 1, box: { x: 0.2, y: 0.6, w: 0.6, h: 0.2 }, kind: "figure" as const, file: "figures/p0001-2.jpg" },
  ];
  const build = (textFrom?: "pdf" | "recognised") => buildEdition({ pages: [page(1, text, { lines, regions, textFrom })], figures });

  const r = build("pdf");
  const md = r.markdown;
  assert.ok(
    md.includes("在 c 指标上，正常儿童（M = 0.36, SD = 0.21, n = 74）与 ADHD 儿童（M = 0.39, SD = 0.27, n = 70）之间的差异不显著，t(142) = -0.607, p = .545。"),
    "the sentence is whole, though a formula's box holds the centre of one of its lines",
  );
  assert.match(md, /^以两组儿童为组别，平均值差异的统计结果如表 4-3 所示。$/mu, "a paragraph under a table is text, not a caption");
  assert.ok(!/^#+ 表 4-1/mu.test(md) && md.includes("*表 4-1 两组儿童的人口学资料*"), "a numbered table title the model took for a heading is a caption");
  // The table's own text stays, row by row, under its picture and caption, in the reading order.
  assert.ok(md.includes("![表 4-3 不同组别间的差异 t 检验](figures/p0001-1.jpg)\n\n*表 4-3 不同组别间的差异 t 检验*\n\n因变量指标组别 n M SD t df p\n正常儿童 74 0.36 0.21\nc\nADHD 儿童 70 0.39 0.27"));
  assert.ok(md.indexOf("p0001-1.jpg") < md.indexOf("在 c 指标上"), "the table stands before the text below it");
  assert.ok(md.indexOf("在 c 指标上") < md.indexOf("p0001-2.jpg"), "a picture with no text in it stands where it is on the page");
  assert.ok(!md.includes("⼉"), "a Kangxi radical is read as the character it stands for");
  assert.equal(r.stats.dropped.inFigures, 0);
  assert.equal(r.stats.dropped.running, 1);

  // A recogniser's reading of a table is not kept; the table's picture is.
  const ocr = build("recognised");
  assert.ok(!ocr.markdown.includes("因变量指标组别") && ocr.markdown.includes("p0001-1.jpg"));
  assert.equal(ocr.stats.dropped.inFigures, 4);
});

test("a caption set over two regions is one caption, and goes with the table next to it", () => {
  const text = "表 4-4 正常儿童与 ADHD 儿童在不同工作记忆负荷操纵下的\n认知作业水平重复测量方差分析（组间效应）";
  const second = text.indexOf("认知");
  const r = buildEdition({
    pages: [
      page(1, text, {
        lines: [
          { start: 0, end: second - 1, box: { x: 0.2, y: 0.1, w: 0.6, h: 0.02 } },
          { start: second, end: text.length, box: { x: 0.25, y: 0.13, w: 0.5, h: 0.02 } },
        ],
        regions: [
          { kind: "caption", label: "figure_title", box: { x: 0.15, y: 0.09, w: 0.7, h: 0.03 } },
          { kind: "caption", label: "figure_title", box: { x: 0.2, y: 0.125, w: 0.6, h: 0.03 } },
          { kind: "table", label: "table", box: { x: 0.2, y: 0.16, w: 0.6, h: 0.2 } },
          // The end of a table from the page before, at the top of the page.
          { kind: "table", label: "table", box: { x: 0.2, y: 0.0, w: 0.6, h: 0.07 } },
        ],
      }),
    ],
    figures: [
      { page: 1, box: { x: 0.2, y: 0.0, w: 0.6, h: 0.07 }, kind: "table", file: "figures/p0001-1.jpg" },
      { page: 1, box: { x: 0.2, y: 0.16, w: 0.6, h: 0.2 }, kind: "table", file: "figures/p0001-2.jpg" },
    ],
  });
  const caption = "表 4-4 正常儿童与 ADHD 儿童在不同工作记忆负荷操纵下的认知作业水平重复测量方差分析（组间效应）";
  assert.ok(r.markdown.includes(`![${caption}](figures/p0001-2.jpg)\n\n*${caption}*`));
  assert.ok(r.markdown.includes("![](figures/p0001-1.jpg)"));
  assert.ok(r.markdown.indexOf("p0001-1.jpg") < r.markdown.indexOf("p0001-2.jpg"));
  assert.equal(r.stats.captions, 1);
});
