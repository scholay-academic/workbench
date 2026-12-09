import assert from "node:assert/strict";
import test from "node:test";
import { markdownCitations } from "../../packages/core/citations.ts";
import { formatCell, numberTables, parseCsv, parseTableBlock, tablesForPandoc, writeTableBlock } from "../../packages/core/table-blocks.ts";

const block = (head: string, csv: string) => "```table\n" + head + "\n---\n" + csv + "\n```";

test("a table block parses its head and its CSV rows", () => {
  const b = parseTableBlock('id: share\ncaption: 各月占比\nformat:\n  占比: "0.0%"\n---\n类型,人数,占比\n"A, 起步",12,0.153\nB,3,0.05');
  assert.equal(b.id, "share");
  assert.deepEqual(b.header, ["类型", "人数", "占比"]);
  assert.deepEqual(b.rows[0], ["A, 起步", "12", "0.153"]);
  assert.deepEqual(b.align, ["l", "r", "r"], "numeric columns are right-aligned unless the block says otherwise");
});

test("a table block refuses what it cannot draw", () => {
  assert.throws(() => parseTableBlock("caption: x\n---\na\n1"), /id/);
  assert.throws(() => parseTableBlock("id: t\n---\na\n1"), /caption/);
  assert.throws(() => parseTableBlock("id: t\ncaption: x\n---\na,b\n1"), /Row 1/);
  assert.throws(() => parseTableBlock("id: t\ncaption: x\nformat:\n  c: \"0.0\"\n---\na\n1"), /no column c/);
  assert.throws(() => parseTableBlock("id: t\ncaption: x\nalign: lr\n---\na\n1"), /align/);
});

test("cells are formatted by their column, and other cells are shown as written", () => {
  assert.equal(formatCell("0.01249999999999996", "0.000"), "0.012");
  assert.equal(formatCell("0.153", "0.0%"), "15.3%");
  assert.equal(formatCell("1475", "#,##0"), "1,475");
  assert.equal(formatCell("0.0003290934", "p"), "< .001");
  assert.equal(formatCell("0.04382164182573096", "p"), ".044");
  assert.equal(formatCell("0.001490697921349315", "g3"), "0.00149");
  assert.equal(formatCell("1.300311660051142", "g3"), "1.30");
  assert.equal(formatCell("—", "0.000"), "—");
  assert.equal(formatCell("2（2.9%）", "0.0"), "2（2.9%）");
});

test("tables are numbered in manuscript order and references become their numbers", () => {
  const ch1 = `见 @tbl:b 与 @tbl:a。\n\n${block("id: a\ncaption: 甲", "x,y\n1,2")}\n`;
  const ch2 = `${block("id: b\ncaption: 乙\nnote: 来源见附录", "x,y\n3,4")}\n`;
  const { numbers, problems } = numberTables([{ path: "1.md", text: ch1 }, { path: "2.md", text: ch2 }]);
  assert.deepEqual(problems, []);
  assert.deepEqual([...numbers], [["a", 1], ["b", 2]]);
  const out = tablesForPandoc(ch1, numbers, "zh-CN");
  assert.match(out, /^见 表 2 与 表 1。/);
  assert.match(out, /\*\*表 1 · 甲\*\*\n\n\| x \| y \|\n\|:---\|---:\|\n\| 1 \| 2 \|/);
  assert.match(tablesForPandoc(ch2, numbers, "zh-CN"), /注：来源见附录/);
  assert.match(tablesForPandoc(ch1, numbers, "en"), /\*\*Table 1\. 甲\*\*/);
});

test("a duplicate id, a bad block and a reference to no table are each reported", () => {
  const t = `${block("id: a\ncaption: x", "p\n1")}\n${block("id: a\ncaption: y", "p\n1")}\n${block("id: b", "p\n1")}\n@tbl:zz\n`;
  const { problems } = numberTables([{ path: "c.md", text: t }]);
  assert.equal(problems.length, 3);
  assert.match(problems.join("\n"), /used twice/);
  assert.match(problems.join("\n"), /caption/);
  assert.match(problems.join("\n"), /@tbl:zz names no table/);
});

test("a cross-reference is not a citation", () => {
  assert.deepEqual(markdownCitations("如 @tbl:a 所示 [@smith2020, p. 3]").map((c) => c.key), ["smith2020"]);
});

test("a written block reads back as the same table, pipes and commas included", () => {
  const text = writeTableBlock({ id: "t", caption: "说明, 含逗号", header: ["a", "b"], rows: [["x|y", "1,234"], ['say "hi"', "2"]], format: { b: "#,##0" } });
  const b = parseTableBlock(text.replace(/^```table\n/, "").replace(/\n```$/, ""));
  assert.equal(b.caption, "说明, 含逗号");
  assert.deepEqual(b.rows, [["x|y", "1,234"], ['say "hi"', "2"]]);
  assert.deepEqual(parseCsv('a,"b\nc"\n1,2'), [["a", "b\nc"], ["1", "2"]]);
  assert.match(tablesForPandoc(text, new Map([["t", 1]]), "zh"), /\| x\\\|y \| 1,234 \|/);
});
