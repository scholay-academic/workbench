// A figure taken into the manuscript by one proposal (plan, 2.5; the writing audit's gap W3): the file and the
// paragraph that refers to it arrive together or not at all.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { engineFixture } from "../helpers.ts";
import { digest } from "../../packages/engine/kernel/files.ts";

const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>\n';

async function withCandidate() {
  const f = await engineFixture("scholay-figure-");
  const project = await f.call("projects.create", { name: "Figures", folder: path.join(f.root, "p") });
  const rel = "manuscript/chapters/01-introduction.md";
  const file = path.join(project.root, rel);
  const text = "# Introduction\n\nThe plan of the house is square.\n";
  await fs.writeFile(file, text);
  const candidate = await f.call("artefacts.create", { projectId: project.id, title: "Plan", files: [{ name: "plan.svg", content: svg }, { name: "plan.py", content: "print(1)\n" }] });
  const change = (files: unknown[], version = digest(text)) => ({
    reason: "Show the plan",
    evidence: [],
    edits: [{ path: rel, version, before: "The plan of the house is square.", after: "The plan of the house is square (figure 1).\n\n![Plan of the house](../../figures/plan.svg)" }],
    files,
  });
  return { ...f, project, rel, file, text, candidate, change };
}

test("a proposal brings a figure from a candidate, and accepting writes the file and the text together", async () => {
  const f = await withCandidate();
  try {
    const proposed = await f.call("manuscript.propose", { projectId: f.project.id, change: f.change([{ path: "figures/plan.svg", candidate: f.candidate.folder, file: "plan.svg" }]) });
    // What was proposed is fixed by digest; nothing is in the project yet. The answer sums it up; the record says where each file comes from.
    assert.deepEqual(proposed.brings, [{ path: "figures/plan.svg", version: digest(svg), size: Buffer.byteLength(svg) }]);
    assert.deepEqual(proposed.files.map((x: any) => [x.path, x.version, x.edits]), [[f.rel, digest(f.text), 1]]);
    const target = path.join(f.project.root, "figures", "plan.svg");
    assert.equal(await fs.stat(target).catch(() => null), null);
    assert.equal(await fs.readFile(f.file, "utf8"), f.text);
    assert.deepEqual((await f.call("manuscript.proposal", { projectId: f.project.id, changeId: proposed.id })).files, [
      { path: "figures/plan.svg", candidate: f.candidate.folder, file: "plan.svg", version: digest(svg), size: Buffer.byteLength(svg) },
    ]);

    // The candidate may be gone by the time the proposal is accepted: the bytes were kept with it.
    await fs.rm(await f.engine.outputs.analyses.folder(f.project.id, f.candidate.folder), { recursive: true });
    const accepted = await f.call("manuscript.accept", { projectId: f.project.id, changeId: proposed.id });
    assert.equal(accepted.status, "accepted");
    assert.equal(await fs.readFile(target, "utf8"), svg);
    assert.match(await fs.readFile(f.file, "utf8"), /!\[Plan of the house\]\(\.\.\/\.\.\/figures\/plan\.svg\)/);
    assert.equal(await fs.stat(path.join(f.project.root, ".scholay", "changes", `${proposed.id}.files`)).catch(() => null), null);
  } finally {
    await f.close();
  }
});

test("a figure is not left behind when the text is not written, and only a figure under figures/ can be brought", async () => {
  const f = await withCandidate();
  try {
    const file = (more: Record<string, unknown> = {}) => [{ path: "figures/plan.svg", candidate: f.candidate.folder, file: "plan.svg", ...more }];
    await assert.rejects(f.call("manuscript.propose", { projectId: f.project.id, change: f.change(file({ path: "manuscript/plan.svg" })) }), /under figures/);
    await assert.rejects(f.call("manuscript.propose", { projectId: f.project.id, change: f.change(file({ path: "../plan.svg" })) }), /leaves the project/);
    await assert.rejects(f.call("manuscript.propose", { projectId: f.project.id, change: f.change(file({ path: "figures/plan.py", file: "plan.py" })) }), /PNG, JPEG, SVG or PDF/);
    await assert.rejects(f.call("manuscript.propose", { projectId: f.project.id, change: f.change(file({ file: "missing.svg" })) }), /no such file/);
    await assert.rejects(f.call("manuscript.propose", { projectId: f.project.id, change: f.change(file({ file: "../manifest.json" })) }), /no such file/);
    await assert.rejects(f.call("manuscript.propose", { projectId: f.project.id, change: f.change(file({ candidate: "analysis-00000000-0000-4000-8000-000000000000" })) }), /no such candidate/);
    assert.deepEqual(await fs.readdir(path.join(f.project.root, ".scholay", "changes")).catch(() => []), []);

    // The text moves on before the proposal is accepted: it no longer applies, and the figure is not left in place.
    const proposed = await f.call("manuscript.propose", { projectId: f.project.id, change: f.change(file()) });
    await fs.writeFile(f.file, f.text + "\nA sentence written by hand.\n");
    const conflict = await f.call("manuscript.accept", { projectId: f.project.id, changeId: proposed.id });
    assert.equal(conflict.status, "conflict");
    assert.equal(await fs.stat(path.join(f.project.root, "figures", "plan.svg")).catch(() => null), null);

    // A place already taken by another file is a conflict before anything is written.
    const now = await fs.readFile(f.file, "utf8");
    const second = await f.call("manuscript.propose", { projectId: f.project.id, change: f.change(file(), digest(now)) });
    await fs.writeFile(path.join(f.project.root, "figures", "plan.svg"), "another file");
    await assert.rejects(f.call("manuscript.accept", { projectId: f.project.id, changeId: second.id }), /already exists/);
    assert.equal(await fs.readFile(path.join(f.project.root, "figures", "plan.svg"), "utf8"), "another file");
    assert.equal(await fs.readFile(f.file, "utf8"), now);

    // Discarding the proposal takes its kept bytes with it.
    await f.call("manuscript.discard", { projectId: f.project.id, changeId: second.id });
    assert.equal(await fs.stat(path.join(f.project.root, ".scholay", "changes", `${second.id}.files`)).catch(() => null), null);
  } finally {
    await f.close();
  }
});
