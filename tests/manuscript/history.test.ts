// Brought from tests/desktop/manuscript-history.test.ts (scholay-desktop at pre-rewrite): the tests of the pure
// history functions, unchanged but for their imports. The tests that built a project are re-pointed in project.test.ts.
import test from "node:test";
import assert from "node:assert/strict";
import {
  manuscriptHistory,
  recordedPaths,
  rowBefore,
  textSources,
} from "../../packages/core/history.ts";
import type { BuildRun, ChangeSet } from "../../packages/core/manuscript.ts";

let n = 0;
const change = (
  status: ChangeSet["status"],
  at: number,
  path = "main.tex",
  from = "",
  to = "",
): ChangeSet => ({
  id: `change-${++n}`,
  title: `Edit ${path}`,
  reason: "",
  evidence: [],
  edits: [{ path, version: from, before: "a", after: "b" }],
  createdAt: at - 1,
  status,
  source: "manual",
  ...(status === "accepted" ? { acceptedAt: at, results: { [path]: to } } : {}),
});
const build = (
  at: number,
  inputs: Record<string, string>,
  status: BuildRun["status"] = "candidate",
): BuildRun => ({
  id: `build-${++n}`,
  createdAt: at,
  status,
  inputs,
  steps: [],
  outputs: [],
  templateVersion: "t",
});
const shape = (rows: ReturnType<typeof manuscriptHistory>) =>
  rows.map((r) => [r.kind, r.version, r.current]);

test("every accepted change makes the next version; a proposal still open does not", () => {
  const first = change("accepted", 100, "main.tex", "d0", "d1"),
    second = change("accepted", 200, "main.tex", "d1", "d2"),
    open = change("proposed", 300, "main.tex", "d2");
  const rows = manuscriptHistory([open, second, first], [], {
    "main.tex": { version: "d2", modifiedAt: 200 },
  });
  assert.deepEqual(
    rows.map((r) => r.id),
    [open.id, second.id, first.id, "start"],
  );
  assert.deepEqual(shape(rows), [
    ["change", null, false],
    ["change", 2, true],
    ["change", 1, false],
    ["start", 0, false],
  ]);
});

test("a build belongs to the text it fixed, not to whatever is newest now", () => {
  const before = build(50, { "main.tex": "d0" }),
    first = change("accepted", 100, "main.tex", "d0", "d1"),
    sealed = build(120, { "main.tex": "d1" }, "sealed"),
    failed = build(130, {}, "failed"),
    second = change("accepted", 200, "main.tex", "d1", "d2");
  const rows = manuscriptHistory([second, first], [failed, sealed, before]);
  const builds = Object.fromEntries(rows.map((r) => [r.id, r.builds]));
  assert.deepEqual(builds[second.id], []);
  assert.deepEqual(builds[first.id], [failed.id, sealed.id]);
  assert.deepEqual(builds.start, [before.id]);
});

test("an edit no accepted change explains is listed as its own unnumbered state", () => {
  const first = change("accepted", 100, "main.tex", "d0", "d1"),
    // Written against a digest the first change did not produce.
    second = change("accepted", 200, "main.tex", "dX", "d2"),
    // Fixed a chapter digest that differs from what is on disk now.
    made = build(250, { "main.tex": "d2", "ch1.tex": "c1" });
  const rows = manuscriptHistory([second, first], [made], {
    "main.tex": { version: "d2", modifiedAt: 200 },
    "ch1.tex": { version: "c2", modifiedAt: 400 },
  });
  assert.deepEqual(shape(rows), [
    ["outside", null, true],
    ["change", 2, false],
    ["outside", null, false],
    ["change", 1, false],
    ["start", 0, false],
  ]);
  assert.deepEqual(rows[0].paths, ["ch1.tex"]);
  assert.equal(rows[0].at, 400);
  assert.deepEqual(rows[2].paths, ["main.tex"]);
  // The build was made before the later outside edit, so it stays with v2.
  assert.deepEqual(rows[1].builds, [made.id]);
  assert.deepEqual(rows[0].builds, []);
});

test("a file that is gone counts as changed; a first sighting does not", () => {
  const made = build(100, { "main.tex": "d0", "fig.png": "f0" });
  assert.deepEqual(recordedPaths([], [made]).sort(), ["fig.png", "main.tex"]);
  const rows = manuscriptHistory([], [made], {
    "main.tex": { version: "d0", modifiedAt: 90 },
    "fig.png": { version: "", modifiedAt: 0 },
  });
  assert.deepEqual(shape(rows), [
    ["outside", null, true],
    ["start", 0, false],
  ]);
  assert.deepEqual(rows[0].paths, ["fig.png"]);
  assert.deepEqual(shape(manuscriptHistory([], [])), [["start", 0, true]]);
});

test("an accepted change with no recorded result makes no claim about later edits", () => {
  const first = change("accepted", 100, "main.tex", "d0", "d1");
  delete first.results;
  const rows = manuscriptHistory([first], [], {
    "main.tex": { version: "anything", modifiedAt: 500 },
  });
  assert.deepEqual(shape(rows), [
    ["change", 1, true],
    ["start", 0, false],
  ]);
});

test("a version's file is read from its own change, the next change, or the disk; never across an outside edit", () => {
  const first = change("accepted", 100, "main.tex", "d0", "d1"),
    other = change("accepted", 150, "ch1.tex", "c0", "c1"),
    second = change("accepted", 200, "main.tex", "d1", "d2"),
    open = change("proposed", 300, "main.tex", "d2");
  const changes = [open, second, other, first],
    rows = manuscriptHistory(changes, [], {
      "main.tex": { version: "d2", modifiedAt: 200 },
      "ch1.tex": { version: "cX", modifiedAt: 400 },
    });
  const at = (id: string, path: string) => textSources(rows, changes, id, path);
  // Before any change: what the first change to each file found there.
  assert.deepEqual(at("start", "main.tex"), [
    { from: "before", changeId: first.id },
  ]);
  assert.deepEqual(at("start", "ch1.tex"), [
    { from: "before", changeId: other.id },
  ]);
  // A change's own file is what it wrote; failing that, what the next one found.
  assert.deepEqual(at(first.id, "main.tex"), [
    { from: "after", changeId: first.id },
    { from: "before", changeId: second.id },
  ]);
  assert.deepEqual(at(second.id, "main.tex"), [
    { from: "after", changeId: second.id },
    { from: "disk" },
  ]);
  // ch1.tex was edited outside afterwards. Until then it read as v2 wrote it,
  // which is its text at v2 and at v3; the outside edit itself kept no copy.
  assert.deepEqual(at(other.id, "ch1.tex"), [
    { from: "after", changeId: other.id },
    { from: "none", reason: "outside" },
  ]);
  assert.deepEqual(at(second.id, "ch1.tex"), [
    { from: "after", changeId: other.id },
    { from: "none", reason: "outside" },
  ]);
  // A file no accepted change wrote before the outside edit has no copy at all.
  const drifted = manuscriptHistory([first], [], {
    "main.tex": { version: "d1", modifiedAt: 100 },
    "notes.tex": { version: "n1", modifiedAt: 90 },
  });
  assert.deepEqual(textSources(drifted, [first], first.id, "notes.tex"), [
    { from: "disk" },
  ]);
  assert.deepEqual(at(first.id, "ch1.tex"), [
    { from: "before", changeId: other.id },
  ]);
  // An untouched file is simply the file.
  assert.deepEqual(at(first.id, "refs.bib"), [{ from: "disk" }]);
  assert.deepEqual(at(open.id, "main.tex"), [
    { from: "proposal", changeId: open.id },
  ]);
  assert.deepEqual(at(open.id, "ch1.tex"), [{ from: "disk" }]);
  assert.throws(() => at("nowhere", "main.tex"), /not in the history/);

  // Each row is compared with the state before it; a proposal with the text on disk.
  const before = (id: string) => rowBefore(rows, id)?.id ?? null,
    outside = rows.find((r) => r.kind === "outside")!;
  assert.equal(outside.current, true);
  assert.equal(before(outside.id), second.id);
  assert.equal(before(second.id), other.id);
  assert.equal(before(first.id), "start");
  assert.equal(before("start"), null);
  assert.equal(before(open.id), outside.id);
});

