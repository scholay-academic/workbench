import test from "node:test";
import assert from "node:assert/strict";
import { applyHunks, applyHunksTo, hunkCounts, lineHunks } from "../../packages/core/hunks.ts";

const base = ["# 第三章", "", "第一段。", "", "第二段。", "", "第三段。", ""].join("\n");

test("a change as hunks of lines: each applied or left alone, the text coming back exactly", () => {
  const proposed = ["# 第三章", "", "第一段，改过。", "", "第二段。", "", "第三段。", "", "新的一段。", ""].join("\n");
  const hunks = lineHunks(base, proposed);
  assert.deepEqual(
    hunks.map((h) => [h.index, h.start, h.removed, h.added]),
    [
      [0, 2, ["第一段。"], ["第一段，改过。"]],
      [1, 7, [], ["", "新的一段。"]],
    ],
  );
  assert.deepEqual(hunks[0].before, ["# 第三章", ""]);
  assert.deepEqual(hunks[0].after, ["", "第二段。", ""]);
  assert.equal(applyHunks(base, hunks, () => true), proposed);
  assert.equal(applyHunks(base, hunks, () => false), base);
  // One kept, the other not.
  assert.equal(applyHunks(base, hunks, (h) => h.index === 1), base + "\n新的一段。\n");
  assert.deepEqual(hunkCounts(hunks), { removed: 1, added: 3 });
  assert.deepEqual(lineHunks(base, base), []);
});

test("hunks find their place again in a text changed elsewhere, and not where their own lines changed", () => {
  const proposed = base.replace("第二段。", "第二段，由助手改写。");
  const hunks = lineHunks(base, proposed);
  // The person added a line at the top meanwhile: the hunk still finds its place.
  const meanwhile = "前言。\n\n" + base;
  assert.equal(applyHunksTo(meanwhile, hunks), "前言。\n\n" + proposed);
  // The person rewrote the same paragraph: the hunk no longer applies.
  assert.equal(applyHunksTo(base.replace("第二段。", "第二段，人改的。"), hunks), null);
  // An insertion is placed by the lines around it.
  const inserted = lineHunks(base, base.replace("第三段。", "插入。\n\n第三段。"));
  assert.equal(applyHunksTo(meanwhile, inserted), "前言。\n\n" + base.replace("第三段。", "插入。\n\n第三段。"));
});

test("a long text with two small changes is diffed quickly, into two hunks", () => {
  const lines = Array.from({ length: 6000 }, (_, i) => `第${i}行。`);
  const changed = [...lines];
  changed[1200] = "改了。";
  changed.splice(4000, 0, "加了。");
  const started = Date.now();
  const hunks = lineHunks(lines.join("\n"), changed.join("\n"));
  assert.ok(Date.now() - started < 500);
  assert.deepEqual(hunks.map((h) => [h.start, h.removed.length, h.added.length]), [[1200, 1, 1], [4000, 0, 1]]);
  assert.equal(applyHunks(lines.join("\n"), hunks, () => true), changed.join("\n"));
});

test("a rewrite of everything is one hunk, and a new file is all added", () => {
  const hunks = lineHunks("a\nb\nc", "x\ny");
  assert.equal(hunks.length, 1);
  assert.equal(applyHunks("a\nb\nc", hunks, () => true), "x\ny");
  const created = lineHunks("", "新文件。\n");
  assert.equal(applyHunks("", created, () => true), "新文件。\n");
});
