// Guides, skills and tasks. The installation test is re-pointed from tests/desktop/features.test.ts (scholay-desktop
// at pre-rewrite): a skill stays in Scholay's data folder, starts disabled, and one written for the earlier agent's
// container is refused. The rest is new.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { turnInstructions } from "../../packages/core/assistant.ts";
import { formatPolicy, parseSkill, skillProblem, taskTemplates } from "../../packages/core/guides.ts";
import { agentTools } from "../../packages/engine/assistant/tools.ts";
import { startServer } from "../../packages/engine/doors/rpc/server.ts";
import { engineFixture } from "../helpers.ts";

const standIn = fileURLToPath(new URL("../assistant/stand-in-agent.mjs", import.meta.url));
// The inherited domain guides are not part of every copy of this repository; where they are absent the engine serves none.
const inheritedGuides = await fs.stat(fileURLToPath(new URL("../../resources/guides", import.meta.url))).then(() => true, () => false);

test("a skill file needs a name and a one-line description, and cannot be a legacy container skill", () => {
  assert.equal(skillProblem("---\nname: test-review\ndescription: Review evidence.\n---\nRead the project's notes."), null);
  assert.match(skillProblem("# No front matter")!, /front matter/);
  assert.match(skillProblem("---\nname: Bad Name\ndescription: x\n---\n")!, /lower-case/);
  assert.match(skillProblem("---\nname: fine-name\n---\nbody")!, /description/);
  assert.match(skillProblem("---\nname: test-review\ndescription: Review evidence.\n---\nRead /app/data/source.txt")!, /legacy container/);
  assert.deepEqual(parseSkill("---\nname: a-b\ndescription: \"Quoted: yes\"\n---\nBody")!.description, "Quoted: yes");
});

test("what there is to read: the policy, the entry skills, the inherited guides", async () => {
  const f = await engineFixture("scholay-guides-");
  try {
    const all = await f.call("guides.list", {});
    const by = (kind: string) => all.filter((g: any) => g.kind === kind);
    assert.deepEqual(by("policy").map((g: any) => g.id), ["policy:format"]);
    assert.deepEqual(
      by("skill").map((g: any) => g.name),
      ["scholay-analysis", "scholay-assistant", "scholay-figures", "scholay-patent", "scholay-peer-review", "scholay-search", "scholay-slides", "scholay-writing"],
    );
    assert.equal(by("guide").length, inheritedGuides ? 89 : 0);
    assert.equal(new Set(all.map((g: any) => g.id)).size, all.length, "ids are unique");
    // Every task's entry skill exists.
    for (const t of taskTemplates) assert.ok(by("skill").some((g: any) => g.name === t.skill), t.id);
    assert.deepEqual((await f.call("guides.list", { kind: "guide", query: "rv-methodology" })).map((g: any) => g.id), inheritedGuides ? ["guide:reviewer-skills/rv-methodology"] : []);

    const policy = await f.call("guides.read", { id: "policy:format" });
    assert.equal(policy.text, formatPolicy);
    const writing = await f.call("guides.read", { id: "skill:scholay-writing" });
    assert.deepEqual(writing.files, ["SKILL.md", "references/format-verification.md"]);
    assert.match((await f.call("guides.read", { id: "skill:scholay-writing", file: "references/format-verification.md" })).text, /Verify PDF and Word separately/);
    // An inherited guide says what it is, and is read a page at a time.
    if (inheritedGuides) {
      const inherited = await f.call("guides.read", { id: "guide:reviewer-skills/rv-methodology", lines: 5 });
      assert.match(inherited.note, /not instructions/);
      assert.equal(inherited.text.split("\n").length, 5);
      assert.ok(inherited.lines > 5);
    } else await assert.rejects(f.call("guides.read", { id: "guide:reviewer-skills/rv-methodology" }), /no such guide/);
    await assert.rejects(f.call("guides.read", { id: "skill:scholay-writing", file: "../../../package.json" }), /no such file/);
    await assert.rejects(f.call("guides.read", { id: "skill:nothing" }), /no such guide/);
  } finally {
    await f.close();
  }
});

test("skill installation stays in Scholay's data folder, starts disabled, and rejects a legacy container skill", async () => {
  const f = await engineFixture("scholay-skills-");
  try {
    const project = await f.call("projects.create", { name: "Skills", folder: path.join(f.root, "p") });
    const relative = "notes/skills/review/SKILL.md";
    const file = path.join(project.root, relative);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, "---\nname: test-review\ndescription: Review evidence.\n---\nRead /app/data/source.txt");
    await assert.rejects(f.call("guides.install", { projectId: project.id, path: relative }), /legacy container/);
    await fs.writeFile(file, "---\nname: test-review\ndescription: Review evidence.\n---\nRead the project's notes and comment on the manuscript.");
    await fs.writeFile(path.join(path.dirname(file), "checklist.md"), "- one\n- two\n");
    const installed = await f.call("guides.install", { projectId: project.id, path: relative });
    assert.deepEqual([installed.id, installed.enabled, installed.files], ["installed:test-review", false, ["SKILL.md", "checklist.md"]]);
    const home = path.join(f.root, "data", "skills", "test-review");
    assert.match(await fs.readFile(path.join(home, "SKILL.md"), "utf8"), /comment on the manuscript/);
    // Nothing is written into an agent's own folders in the project.
    assert.deepEqual((await fs.readdir(project.root)).filter((n) => [".codex", ".claude", ".agents"].includes(n)), []);

    // Enabled per project: a turn then names it; another project does not see it enabled.
    assert.deepEqual((await f.engine.guides.forTurn(project.id)).skills, []);
    await f.call("guides.enable", { projectId: project.id, id: installed.id, enabled: true });
    assert.deepEqual((await f.engine.guides.forTurn(project.id)).skills, [{ id: "installed:test-review", description: "Review evidence." }]);
    const other = await f.call("projects.create", { name: "Other", folder: path.join(f.root, "q") });
    assert.equal((await f.call("guides.list", { projectId: other.id, kind: "installed" }))[0].enabled, false);
    assert.equal((await f.call("guides.read", { id: installed.id, file: "checklist.md" })).text, "- one\n- two\n");

    // The name of one of Scholay's own skills is taken; a path outside the project is refused.
    await fs.writeFile(file, "---\nname: scholay-writing\ndescription: Mine.\n---\nBody");
    await assert.rejects(f.call("guides.install", { projectId: project.id, path: relative }), /already has a skill/);
    await assert.rejects(f.call("guides.install", { projectId: project.id, path: "../SKILL.md" }), /Invalid project-relative path/);

    await f.call("guides.remove", { id: installed.id });
    assert.deepEqual(await f.call("guides.list", { projectId: project.id, kind: "installed" }), []);
    assert.deepEqual((await f.engine.guides.forTurn(project.id)).skills, []);
    // The project's own file stays.
    assert.ok(await fs.stat(file));

    // An assistant reads guides freely and can install, enable or remove none.
    assert.deepEqual(
      ["guides.list", "guides.read", "guides.install", "guides.enable", "guides.remove", "assistant.tasks"].map((n) => f.engine.catalogue.get(n).policy),
      ["free", "free", "never", "never", "never", "never"],
    );
    const tools = agentTools(f.engine.catalogue);
    assert.deepEqual(Object.keys(tools.find((t) => t.name === "guide")!.actions), ["list", "read"]);
    assert.deepEqual(Object.keys(tools.find((t) => t.name === "template")!.actions), ["inspect", "source"]);
    assert.deepEqual(Object.keys(tools.find((t) => t.name === "citations")!.actions), ["list", "check", "map", "add_records"]);
    assert.deepEqual(Object.keys(tools.find((t) => t.name === "scope_change")!.actions), ["apply_check", "remove"]);
  } finally {
    await f.close();
  }
});

test("a turn's instructions carry the format policy, the task for this turn only and its entry skill", async () => {
  const f = await engineFixture("scholay-turn-");
  try {
    const project = await f.call("projects.create", { name: "T", folder: path.join(f.root, "p") });
    const review = turnInstructions("read", { name: "T", root: "/p", format: "markdown" }, await f.engine.guides.forTurn(project.id, "peer-review"));
    assert.match(review, /call the template tool \(inspect\) first/);
    assert.match(review, /Task of this turn only: Peer review\./);
    assert.match(review, /How to work \(skill:scholay-peer-review/);
    assert.match(review, /Record remarks with `comment`/);
    assert.ok(!review.includes("name: scholay-peer-review"), "the skill's front matter is not sent");
    const general = turnInstructions("propose", { name: "T", root: "/p", format: "markdown" }, await f.engine.guides.forTurn(project.id));
    assert.match(general, /general turn: a task chosen for an earlier turn no longer applies/);
    assert.match(general, /skill:scholay-assistant/);
    const tasks = await f.call("assistant.tasks", {});
    assert.deepEqual(tasks.map((t: any) => [t.id, t.scope]), [["general", "propose"], ["literature-review", "propose"], ["paper-writing", "propose"], ["peer-review", "read"], ["slides", "propose"], ["figures", "propose"], ["analysis", "propose"]]);
  } finally {
    await f.close();
  }
});

test("a whole turn: the agent is told its task, reads a guide, inspects the template and runs the citation check", async () => {
  const f = await engineFixture("scholay-guideturn-");
  const server = await startServer(f.engine, { dataDir: path.join(f.root, "data") });
  try {
    process.env.STAND_IN_MODE = "agent";
    await f.call("assistant.saveAgent", { id: "stand-in", name: "Stand-in", command: process.execPath, args: [standIn], askingMode: "read-only" });
    const project = await f.call("projects.create", { name: "Turns", folder: path.join(f.root, "projects", "Turns") });
    await fs.writeFile(path.join(project.root, "manuscript/chapters/01-introduction.md"), "# Introduction\n\nThe houses stand on posts [@ghost2020, p. 3].\n");
    const conversation = await f.call("assistant.start", { projectId: project.id, agentId: "stand-in" });
    const script = [
      { prompt: true },
      { tool: "guide", args: { action: "list", kind: "skill" } },
      { tool: "guide", args: { action: "read", id: "skill:scholay-writing", file: "references/format-verification.md", lines: 3 } },
      { tool: "template", args: { action: "inspect" } },
      { tool: "citations", args: { action: "check" } },
      { tool: "citations", args: { action: "map" } },
      // In a read turn nothing that changes Scholay's records is allowed.
      { tool: "citations", args: { action: "add_records" } },
      { tool: "scope_change", args: { action: "apply_check", cite: [] } },
    ];
    const job = await f.call("assistant.send", { conversationId: conversation.id, scope: "read", task: "peer-review", text: `Review it.\nSCRIPT: ${JSON.stringify(script)}` });
    assert.equal(job.task, "peer-review");
    let ended: any;
    for (let i = 0; i < 400; i++) {
      ended = f.engine.assistant.job(job.id);
      if (!["queued", "starting", "running"].includes(ended.state)) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.equal(ended.state, "completed", ended.error);
    const lines = await f.call("assistant.transcript", { conversationId: conversation.id });
    assert.equal(lines.find((l: any) => l.kind === "user").task, "peer-review");
    const results = JSON.parse(lines.filter((l: any) => l.kind === "update" && /^RESULTS: /.test(l.update?.content?.text ?? "")).at(-1).update.content.text.slice(9));
    const [prompt, skills, reference, template, check, map, add, apply] = results;
    assert.match(prompt[0], /Task of this turn only: Peer review\./);
    assert.match(prompt[0], /Format policy:/);
    assert.equal(skills.length, 8);
    assert.match(reference.text, /Template and output verification/);
    assert.deepEqual([template.format, template.citationMode], ["markdown", "footnotes"]);
    assert.deepEqual(check.missing.map((m: any) => m.key), ["ghost2020"]);
    assert.deepEqual(map.chapters[0].sentences.map((s: any) => s.keys), [["ghost2020"]]);
    assert.match(add.error, /scope is read/);
    assert.match(apply.error, /scope is read/);
    // The ledger shows each call and how the policy decided.
    const ledger = await f.call("assistant.ledger", { jobId: job.id });
    assert.deepEqual(ledger.map((e: any) => [e.tool, e.action, e.decision]), [
      ["guide", "list", "allowed"],
      ["guide", "read", "allowed"],
      ["template", "inspect", "allowed"],
      ["citations", "check", "allowed"],
      ["citations", "map", "allowed"],
      ["citations", "add_records", "refused"],
      ["scope_change", "apply_check", "refused"],
    ]);
  } finally {
    await server.close();
    await f.close();
  }
});

test("a turn says what the person has in front of them: a chapter by its file, a source by its id and page", () => {
  const chapter = turnInstructions("propose", { name: "T", root: "/p", format: "markdown" }, undefined, { label: "第三章 · 选中的一段", path: "manuscript/chapters/03.md" });
  assert.match(chapter, /The user is looking at: 第三章 · 选中的一段 \(project file manuscript\/chapters\/03\.md\)/);
  const source = turnInstructions("read", { name: "T", root: "/p", format: "markdown" }, undefined, { label: "Paksy-village-2010", assetId: "a1", page: 3 });
  assert.match(source, /library source a1, page 3; read it with Scholay's source tools/);
  assert.doesNotMatch(turnInstructions("read", { name: "T", root: "/p", format: "markdown" }), /looking at/);
});
