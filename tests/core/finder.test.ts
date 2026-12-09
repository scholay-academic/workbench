import test from "node:test";
import assert from "node:assert/strict";
import { findSlices, headingDepth, type FinderPage } from "../../packages/core/finder.ts";
import { readability } from "../../packages/core/readability.ts";

const page = (n: number, text: string, more: Partial<FinderPage> = {}): FinderPage => ({ page: n, text, readable: readability(text).readable, ...more });
const run = (pages: FinderPage[], outline?: { title: string; page: number; depth: number }[]) =>
  findSlices({ itemId: "i", assetId: "a", version: "v", pages, outline, pageDigests: Object.fromEntries(pages.map((p) => [String(p.page), "d" + p.page])) }, 0);
const of = (r: ReturnType<typeof run>, level: string) => r.slices.filter((s) => s.level === level);

test("headings are told from body lines, in several scripts", () => {
  assert.equal(headingDepth("ບົດທີ 2"), 1);
  assert.equal(headingDepth("บทที่ 3 วิธีการศึกษา"), 1);
  assert.equal(headingDepth("第三章 研究方法"), 1);
  assert.equal(headingDepth("第二节 田野调查"), 2);
  assert.equal(headingDepth("2.1 ປະຫວັດ ແລະຄວາມເປັນມາຂອງຊົນເຜົ່າມົ້ງຂາວ"), 2);
  assert.equal(headingDepth("3.3.1 ບ້ານຫາດນາແລ້ງ ເມືອງນາແລ"), 3);
  assert.equal(headingDepth("## 4.1.1 Beliefs about timber"), 2);
  assert.equal(headingDepth("1. Introduction"), 1);
  assert.equal(headingDepth("2005 was the year the survey began, and the first houses were measured."), null);
  assert.equal(headingDepth("1 2 3"), null);
});

test("paragraphs come from blank lines; headings start sections; a paragraph runs across a page break", () => {
  const r = run([
    page(1, "Chapter 1\nIntroduction\n\nThe stilt house is raised on posts and the space below is used for storage and work.\n\nIt is entered by a ladder from the side, and the hearth stands"),
    page(2, "in the middle of the main room, under the ridge.\n\n1.1 Materials\n\nTimber comes from the village forest, cut in the dry season.\n\n12"),
  ]);
  const paras = of(r, "paragraph");
  assert.equal(paras.length, 3);
  assert.deepEqual([paras[1].start.page, paras[1].end.page], [1, 2]);
  assert.match(paras[1].text, /ladder from the side, and the hearth stands in the middle/);
  assert.equal(r.stats.crossPage, 1);
  const sections = of(r, "section");
  assert.deepEqual(sections.map((s) => [s.title, s.depth]), [["Chapter 1 Introduction", 1], ["1.1 Materials", 2]]);
  assert.equal(sections[0].end.page, 2, "the chapter runs to the end");
  assert.ok(!paras.some((p) => p.text === "12"), "a page number is not a paragraph");
  assert.equal(r.stats.pageFallback, 0);
});

test("layout text is divided by first-line indents", () => {
  const r = run([
    page(18, "            ບົດທີ 2\n         ການສຶກສາຊົນເຜົ່າມົ້ງຂາວ\n     2.1 ປະຫວັດ ແລະຄວາມເປັນມາ\n          ສາທາລະນະລັດປະຊາທິປະໄຕປະຊາຊົນລາວປະກອບດ້ວຍຫລາຍຊົນເຜົ່າ\n       ທີ່ມີແບບແຜນໃນການດໍາລົງຊີວິດທີ່ແຕກຕ່າງກັນ\n       ຂອງປະເທດລາວ\n          ຊົນເຜົ່າມົ້ງໄດ້ກໍາເນີດມາເປັນເວລາ 4000 ຫາ 5000 ປີ\n       ຖິ່ນຖານຢູ່ຕອນເໜືອຂອງທະວີບອາຊີ"),
  ]);
  assert.equal(of(r, "paragraph").length, 2);
  assert.deepEqual(of(r, "section").map((s) => s.depth), [1, 2]);
  assert.equal(of(r, "section")[0].title, "ບົດທີ 2 ການສຶກສາຊົນເຜົ່າມົ້ງຂາວ");
});

test("the page is the slice when the text shows no structure or cannot be read", () => {
  const r = run([
    page(1, "a line of text that runs on\nand another line of text\nand a third line of text"),
    page(2, "deg ".repeat(100)),
    page(3, "   "),
  ]);
  const pages = of(r, "page");
  assert.equal(pages.length, 3);
  assert.equal(pages[0].unreadable, undefined);
  assert.equal(pages[1].unreadable, true);
  assert.equal(pages[2].unreadable, true);
  assert.equal(r.stats.pageFallback, 3);
  assert.equal(r.stats.unreadable, 2);
  assert.equal(of(r, "paragraph").length, 0);
});

test("recogniser blocks give paragraphs with boxes and regions; bookmarks give sections", () => {
  const text = "Timber and bamboo.\n\nThe granary stands apart.\n\nFigure 3. A granary";
  const r = run(
    [
      page(5, text, {
        blocks: [
          { kind: "paragraph", start: 0, end: 18, box: { x: 0.1, y: 0.1, w: 0.8, h: 0.1 } },
          { kind: "paragraph", start: 20, end: 45, box: { x: 0.1, y: 0.25, w: 0.8, h: 0.1 } },
          { kind: "image", start: 47, end: 47, box: { x: 0.1, y: 0.4, w: 0.8, h: 0.4 } },
          { kind: "caption", start: 47, end: text.length, box: { x: 0.1, y: 0.82, w: 0.5, h: 0.04 } },
        ],
      }),
      page(6, "Another page.\n\nWith two paragraphs."),
    ],
    [{ title: "Granaries", page: 5, depth: 1 }, { title: "Houses", page: 6, depth: 1 }],
  );
  assert.equal(of(r, "paragraph")[0].region?.box.y, 0.1);
  assert.equal(of(r, "region").length, 2);
  assert.deepEqual(of(r, "section").map((s) => [s.title, s.basis, s.start.page, s.end.page]), [
    ["Granaries", "outline", 5, 6],
    ["Houses", "outline", 6, 6],
  ]);
});

test("found slices have stable ids and carry the digests of the pages they were cut from", () => {
  const pages = [page(1, "The first paragraph.\n\nThe second paragraph."), page(2, "The third paragraph, alone.")];
  const a = run(pages), b = run(pages);
  assert.deepEqual(a.slices.map((s) => s.id), b.slices.map((s) => s.id));
  assert.ok(a.slices.every((s) => s.maker === "finder"));
  assert.deepEqual(of(a, "paragraph")[0].pageDigests, { "1": "d1" });
});

test("a running header or footer is not a paragraph and does not join pages", () => {
  const bodies = ["The granary stands apart from the house", "and is raised higher than the house itself", "so that rats cannot reach the rice stored", "inside it through the long dry season"];
  const pages = bodies.map((body, i) =>
    page(i + 1, `Journal of Houses ${i + 1}\n\n${body}\n\nDownloaded from the archive on 2020-0${i + 1}-01`),
  );
  const r = run(pages);
  const paras = of(r, "paragraph");
  assert.ok(!paras.some((p) => /Downloaded|Journal of Houses/.test(p.text)));
  assert.equal(r.stats.crossPage, 3, "the body runs on across the pages once the footer is set aside");
});

test("table rows, addresses and list items are not taken for headings", async () => {
  const { followsNumbering, headingNumbers } = await import("../../packages/core/finder.ts");
  assert.equal(headingDepth("84.4 27.3–99.9 99.9"), null);
  assert.equal(headingDepth("37. https://doi.org/10.3390/heritage"), null);
  assert.deepEqual(headingNumbers("2.3.1 ບ້ານຫາດນາແລ້ງ"), [2, 3, 1]);
  assert.deepEqual(headingNumbers("ບົດທີ ໒"), [2]);
  assert.equal(followsNumbering([2, 4], [2, 5]), true);
  assert.equal(followsNumbering([2, 4], [3]), true);
  assert.equal(followsNumbering([2, 4], [2, 4, 1]), true);
  assert.equal(followsNumbering([2, 4], [2]), false, "a list item 2. after 2.4");
  assert.equal(followsNumbering([3, 1], [1]), false);
  const r = run([
    page(1, "1. Introduction\n\nThe village lies on the river bank and its houses face the water.\n\n2. Materials\n\nThree materials are used:\n\n1. Timber\n\nCut in the dry season from the village forest.\n\n2. Bamboo\n\nSplit and woven for walls and floors.\n\n3. Results\n\nThe houses last about forty years."),
  ]);
  assert.deepEqual(of(r, "section").map((s) => s.title), ["1. Introduction", "2. Materials", "3. Results"]);
  assert.ok(of(r, "paragraph").some((p) => p.text === "1. Timber"), "a list item stays in the text");
});

test("bookmarks that only number slides are not sections", () => {
  const r = run(
    [page(1, "1 Overview\n\nThe site covers the old town and its buffer zone along the river."), page(2, "2 Findings\n\nThe mission found the bridge plan unsuitable for the setting.")],
    [{ title: "Slide1", page: 1, depth: 1 }, { title: "Slide2", page: 2, depth: 1 }],
  );
  assert.deepEqual(of(r, "section").map((s) => [s.title, s.basis]), [["1 Overview", "headings"], ["2 Findings", "headings"]]);
});

test("Chinese, full-width and Roman-numeral headings are told from body lines", () => {
  assert.equal(headingDepth("（四）徽州古城寺庙园林建筑"), 3);
  assert.equal(headingDepth("１．寺庙在皖南的重要性"), 1);
  assert.equal(headingDepth("２．１ 园林布局"), 2);
  assert.equal(headingDepth("II. ເຮືອນຫຼັງໜຶ່ງຢູ່ບ້ານຄອນໂນ"), 1);
  assert.equal(headingDepth("Ⅱ. Methods"), 1);
  assert.equal(headingDepth("IV. The roofs are steep and the eaves deep, as the rains require."), null);
});

test("list items with hanging indents are paragraphs of their own", () => {
  const r = run([
    page(1, "The problems are these:\n1) The jurisdiction over tourism is unclear, with little\n   control over visitors.\n2) Labour skills have not kept pace with\n   the demands of society.\n- A bulleted point that runs on\n  to a second line."),
  ]);
  assert.deepEqual(of(r, "paragraph").map((p) => p.text.split("\n")[0]), [
    "The problems are these:",
    "1) The jurisdiction over tourism is unclear, with little",
    "2) Labour skills have not kept pace with",
    "- A bulleted point that runs on",
  ]);
});

test("a heading that wraps onto a second short line keeps it", () => {
  const r = run([page(1, "2.3 Opportunities and Strengths of Sustainable Cities\nand Communities in Riverton\n\nDespite many challenges, the province has made progress in its plans.")]);
  assert.deepEqual(of(r, "section").map((s) => s.title), ["2.3 Opportunities and Strengths of Sustainable Cities and Communities in Riverton"]);
  assert.equal(of(r, "paragraph").length, 1);
});
