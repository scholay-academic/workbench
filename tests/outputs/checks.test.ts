// Named verification checks (plan, 2.5): a script the project names, run in isolation on digested copies.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { engineFixture } from "../helpers.ts";
import { digest } from "../../packages/engine/kernel/files.ts";
import { sandboxState } from "../../packages/engine/outputs/sandbox.ts";

const have = (p: string) => {
  try {
    execFileSync("/usr/bin/which", [p], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};
const canRun = !!(await sandboxState()).backend && have("python3");

const script = `import csv, json, sys
from pathlib import Path
ROOT = Path(__file__).resolve().parent
with (ROOT / "numbers.csv").open(newline="") as handle:
    rows = list(csv.DictReader(handle))
total = sum(int(r["n"]) for r in rows)
expected = int((ROOT / "statistics" / "total.txt").read_text().strip())
print(json.dumps({"passed": total == expected, "rows": len(rows), "total": total}))
`;

async function project(f: Awaited<ReturnType<typeof engineFixture>>) {
  const root = path.join(await fs.realpath(f.root), "projects", "checked");
  const id = "33333333-3333-4333-8333-333333333333";
  const checks = [
    { id: "paper-statistics", title: "Recompute the frozen statistics", script: "data/review/recompute.py", inputs: ["data/review/numbers.csv", "data/review/statistics/total.txt"] },
    { id: "reads-project", title: "Tries to read the project", script: "data/review/peek.py", inputs: [] },
    { id: "missing-input", title: "Names a file that is not there", script: "data/review/recompute.py", inputs: ["data/review/absent.csv"] },
  ];
  const files: Record<string, string> = {
    "scholay.project.json": JSON.stringify({ format: 2, id, name: "Checked", createdAt: 1, manuscript: { format: "markdown", file: "manuscript/manuscript.yaml" }, protectedPaths: [], checks }),
    "manuscript/manuscript.yaml": "title: Checked\nchapters:\n  - chapters/01.md\n",
    "manuscript/chapters/01.md": "# One\n\nText.\n",
    "data/review/recompute.py": script,
    "data/review/numbers.csv": "n\n2\n3\n",
    "data/review/statistics/total.txt": "5\n",
    "data/review/peek.py": `import json, sys\ntry:\n    open(${JSON.stringify(path.join(root, "scholay.project.json"))}).read()\n    print(json.dumps({"passed": False, "read": True}))\nexcept Exception as e:\n    print(json.dumps({"passed": True, "refused": type(e).__name__}))\n`,
  };
  for (const [rel, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true });
    await fs.writeFile(path.join(root, rel), text);
  }
  for (const d of ["releases", ".scholay"]) await fs.mkdir(path.join(root, d), { recursive: true });
  f.engine.projects.register({ id, name: "Checked", root, state: "new", createdAt: 1 });
  return { id, root };
}

test("a named check runs on digested copies with the project unreadable, and its run is recorded", { skip: !canRun && "needs a sandbox and python3" }, async () => {
  const f = await engineFixture("scholay-checks-");
  try {
    const p = await project(f);
    assert.deepEqual((await f.call("analysis.checks", { projectId: p.id })).map((c: any) => [c.id, c.runs.length]), [["paper-statistics", 0], ["reads-project", 0], ["missing-input", 0]]);
    const run = await f.call("analysis.check", { projectId: p.id, id: "paper-statistics" });
    assert.equal(run.status, "passed", run.report);
    assert.match(run.report, /"total": 5/);
    // The script first, then what it read, each by the digest of the copy that ran.
    assert.deepEqual(Object.entries(run.inputs), [
      ["data/review/recompute.py", digest(script)],
      ["data/review/numbers.csv", digest("n\n2\n3\n")],
      ["data/review/statistics/total.txt", digest("5\n")],
    ]);
    const record = JSON.parse(await fs.readFile(path.join(p.root, ".scholay", "checks", `${run.id}.json`), "utf8"));
    assert.deepEqual([record.checkId, record.status, record.exitCode], ["paper-statistics", "passed", 0]);

    // The numbers no longer add up: the script says so, and the check fails though the script ended normally.
    await fs.writeFile(path.join(p.root, "data/review/numbers.csv"), "n\n2\n4\n");
    const failed = await f.call("analysis.check", { projectId: p.id, id: "paper-statistics" });
    assert.deepEqual([failed.status, failed.exitCode], ["failed", 0]);
    // A script that stops with an error fails too.
    await fs.writeFile(path.join(p.root, "data/review/statistics/total.txt"), "five\n");
    assert.equal((await f.call("analysis.check", { projectId: p.id, id: "paper-statistics" })).status, "failed");

    // The project itself cannot be read from inside a check.
    const peek = await f.call("analysis.check", { projectId: p.id, id: "reads-project" });
    assert.equal(peek.status, "passed", peek.report);
    assert.match(peek.report, /"refused": "PermissionError"/);

    await assert.rejects(f.call("analysis.check", { projectId: p.id, id: "missing-input" }), /does not have/);
    await assert.rejects(f.call("analysis.check", { projectId: p.id, id: "make-all" }), /no check of that name/);
    assert.deepEqual((await f.call("analysis.checks", { projectId: p.id })).map((c: any) => [c.id, c.runs.map((r: any) => r.status)]), [
      ["paper-statistics", ["failed", "failed", "passed"]],
      ["reads-project", ["passed"]],
      ["missing-input", []],
    ]);
    // Nothing is left in staging.
    assert.deepEqual((await fs.readdir(path.join(f.root, "data", "staging")).catch(() => [])).filter((n) => n.startsWith("check-")), []);
  } finally {
    await f.close();
  }
});
