// A change summed up without its texts (packages/core/manuscript.ts): what proposing,
// accepting and discarding answer, through every door.
import test from "node:test";
import assert from "node:assert/strict";
import { NEW_FILE, summarizeChange, type ChangeSet } from "../../packages/core/manuscript.ts";
import { digest } from "../../packages/engine/kernel/files.ts";

const text = "The houses stand on posts.\n\nThe roof is thatched.\n";

test("a proposal of its own: each file's edits counted, the characters without the text around them, the version it was made against", () => {
  const change: ChangeSet = {
    id: "c1",
    createdAt: 1,
    status: "proposed",
    source: "ai",
    reason: "The person asked",
    evidence: [],
    edits: [
      { path: "a.md", version: digest(text), before: "The houses stand on posts.", after: "The houses stand on wooden posts." },
      { path: "a.md", version: digest(text), before: "The roof is thatched.", after: "The roof is thatched with grass." },
      { path: "notes/new.md", version: NEW_FILE, before: "", after: "- a plan\n", create: true },
    ],
    files: [{ path: "figures/plan.svg", candidate: "artifact-x", file: "plan.svg", version: "f".repeat(64), size: 100 }],
  };
  assert.deepEqual(summarizeChange(change, digest), {
    id: "c1",
    status: "proposed",
    turn: null,
    files: [
      // "wooden " and " with grass": 7 and 11 characters added, none removed.
      { path: "a.md", version: digest(text), edits: 2, chars: 18 },
      { path: "notes/new.md", version: NEW_FILE, create: true, edits: 1, chars: 9 },
    ],
    brings: [{ path: "figures/plan.svg", version: "f".repeat(64), size: 100 }],
  });

  // Accepted: each file's version is the one written. Not written: why, in its words.
  const written = text.replace("posts.", "wooden posts.").replace("thatched.", "thatched with grass.");
  const accepted = summarizeChange({ ...change, status: "accepted", results: { "a.md": digest(written), "notes/new.md": digest("- a plan\n") } }, digest);
  assert.deepEqual(accepted.files.map((f) => f.version), [digest(written), digest("- a plan\n")]);
  const why = "The source changed: a.md. Re-read it and create the proposal again.";
  const conflict = summarizeChange({ ...change, status: "conflict", error: why }, digest);
  assert.deepEqual([conflict.status, conflict.error], ["conflict", why]);
});

test("a turn's change set: its hunks counted, the version as the turn has the file; once discarded, as it was", () => {
  const base = "# One\n\nFirst paragraph.\n\nSecond paragraph.\n\nThird paragraph.\n";
  const after = base.replace("First", "The first").replace("Third paragraph.\n", "Third paragraph.\n\nA fourth paragraph.\n");
  const set: ChangeSet = {
    id: "t1",
    createdAt: 1,
    status: "proposed",
    source: "ai",
    reason: "",
    evidence: [],
    turn: "job-1",
    edits: [
      { path: "one.md", version: digest(base), before: base, after, whole: true },
      { path: "notes/plan.md", version: NEW_FILE, before: "", after: "- a plan\n", create: true },
    ],
  };
  assert.deepEqual(summarizeChange(set, digest), {
    id: "t1",
    status: "proposed",
    turn: "job-1",
    files: [
      // "F" becomes "The f" (1 removed, 5 added); a paragraph and its blank line come in (21 added).
      { path: "one.md", version: digest(after), edits: 2, chars: 27 },
      { path: "notes/plan.md", version: digest("- a plan\n"), create: true, edits: 1, chars: 9 },
    ],
  });
  const discarded = summarizeChange(set, digest, true);
  assert.equal(discarded.status, "discarded");
  assert.deepEqual(discarded.files.map((f) => f.version), [digest(base), NEW_FILE]);
});

test("a change to eight long chapters is summed up in under two thousand characters", () => {
  const chapter = (n: number) =>
    Array.from({ length: 200 }, (_, k) => `Paragraph ${k} of chapter ${n}: 徽州古城的高脚屋立在木柱上，楼下存放农具。The houses stand on posts.`).join("\n\n") + "\n";
  const edits = Array.from({ length: 8 }, (_, i) => {
    const before = chapter(i + 1);
    return { path: `manuscript/chapters/0${i + 1}.md`, version: digest(before), before, after: before.replace(`Paragraph 10 of chapter ${i + 1}:`, `Paragraph 10 of chapter ${i + 1} (revised):`), whole: true };
  });
  const set: ChangeSet = { id: "t2", createdAt: 1, status: "proposed", source: "ai", reason: "", evidence: [], turn: "job-2", edits };
  const summary = JSON.stringify(summarizeChange(set, digest), null, 1);
  assert.ok(JSON.stringify(set).length > 200_000);
  assert.ok(summary.length < 2_000, `${summary.length} characters`);
  assert.deepEqual(JSON.parse(summary).files.map((f: any) => [f.edits, f.chars]), Array(8).fill([1, 10]));
});
