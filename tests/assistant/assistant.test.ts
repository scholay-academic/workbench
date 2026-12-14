// The assistant: policy, door 3's tools, and whole turns through door 2 with
// a model-free stand-in agent that starts the real shim. Real turns with real
// agents are run separately, in Obsidian on a copy (milestone R4).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { decide, type TurnScope } from "../../packages/core/assistant.ts";
import { agentTools } from "../../packages/engine/assistant/tools.ts";
import { startServer } from "../../packages/engine/doors/rpc/server.ts";
import { Engine } from "../../packages/engine/engine.ts";
import { engineFixture } from "../helpers.ts";

const standIn = fileURLToPath(new URL("./stand-in-agent.mjs", import.meta.url));
// A request for a tool of the agent's own waits on the person; in these tests nobody answers unless a test does.
process.env.SCHOLAY_OWN_ASK_MS ??= "300";

test("with full access nothing is asked but a delivery, and what is never an assistant's stays refused; no task starts in it", async () => {
  const { taskTemplates } = await import("../../packages/core/guides.ts");
  const table = (op: any) => [decide(op, "full"), decide(op, "full", true)];
  assert.deepEqual(table({ name: "manuscript.accept", class: "edit", policy: "confirm" }), ["allow", "allow"]);
  assert.deepEqual(table({ name: "changes.accept", class: "edit", policy: "confirm" }), ["allow", "allow"]);
  assert.deepEqual(table({ name: "scope.remove", class: "edit", policy: "confirm" }), ["allow", "allow"]);
  assert.deepEqual(table({ name: "library.importProjectFiles", class: "edit", policy: "confirm" }), ["allow", "allow"]);
  assert.deepEqual(table({ name: "slices.make", class: "edit", policy: "free" }), ["allow", "allow"]);
  assert.deepEqual(table({ name: "deliveries.make", class: "act", policy: "confirm" }), ["ask", "ask"]);
  assert.deepEqual(table({ name: "deliveries.publish", class: "act", policy: "confirm" }), ["ask", "ask"]);
  assert.deepEqual(table({ name: "marks.check", class: "edit", policy: "never" }), ["refuse", "refuse"]);
  assert.deepEqual(table({ name: "gate.keep", class: "edit", policy: "never" }), ["refuse", "refuse"]);
  assert.ok(taskTemplates.every((t) => t.scope !== "full"));
});

test("one rule decides every tool call by operation and the turn's scope", () => {
  const q = { name: "manuscript.chapter", class: "query", policy: "free" } as const;
  const propose = { name: "manuscript.propose", class: "edit", policy: "free" } as const;
  const accept = { name: "manuscript.accept", class: "edit", policy: "confirm" } as const;
  const slice = { name: "slices.make", class: "edit", policy: "free" } as const;
  const remove = { name: "scope.remove", class: "edit", policy: "confirm" } as const;
  const check = { name: "marks.check", class: "edit", policy: "never" } as const;
  const table = (op: any) => (["read", "propose", "apply"] as TurnScope[]).map((s) => decide(op, s));
  assert.deepEqual(table(q), ["allow", "allow", "allow"]);
  assert.deepEqual(table(propose), ["allow", "allow", "allow"]);
  assert.deepEqual(table(accept), ["refuse", "ask", "allow"]);
  assert.deepEqual(table(slice), ["refuse", "allow", "allow"]);
  assert.deepEqual(table(remove), ["refuse", "ask", "ask"]);
  assert.deepEqual(table(check), ["refuse", "refuse", "refuse"]);
});

test("the tools are grouped, hide the project, and offer nothing an assistant may never do", async () => {
  const f = await engineFixture("scholay-tools-");
  try {
    const tools = agentTools(f.engine.catalogue);
    const names = tools.map((t) => t.name);
    assert.ok(names.includes("manuscript_propose") && names.includes("manuscript_accept") && names.includes("sources"));
    for (const t of tools) {
      assert.ok(!("projectId" in t.inputSchema.properties), t.name);
      for (const op of Object.values(t.actions)) {
        assert.notEqual(op.policy, "never", op.name);
        assert.equal(op.host.length, 0, op.name);
      }
    }
    const all = tools.flatMap((t) => Object.values(t.actions).map((o) => o.name));
    for (const never of ["marks.check", "marks.hide", "gate.keep", "gate.undo", "library.remove", "assistant.send"]) assert.ok(!all.includes(never), never);
    assert.match(tools.find((t) => t.name === "manuscript_propose")!.description, /edits: \{path: string, version: string, before: string, after: string/);
  } finally {
    await f.close();
  }
});

/** An engine with door 1 open, a project, and the stand-in agent configured. */
async function served(mode = "agent") {
  const f = await engineFixture("scholay-assistant-");
  const server = await startServer(f.engine, { dataDir: path.join(f.root, "data") });
  process.env.STAND_IN_MODE = mode;
  await f.call("assistant.saveAgent", { id: "stand-in", name: "Stand-in", command: process.execPath, args: [standIn], askingMode: "read-only" });
  const project = await f.call("projects.create", { name: "Turns", folder: path.join(f.root, "projects", "Turns") });
  const rel = "manuscript/chapters/01-introduction.md";
  const file = path.join(project.root, rel);
  await fs.writeFile(file, "# Introduction\n\nThe houses stand on posts.\n\nA second paragraph.\n");
  const conversation = await f.call("assistant.start", { projectId: project.id, agentId: "stand-in" });
  const ended = async (jobId: string) => {
    for (let i = 0; i < 400; i++) {
      const j = f.engine.assistant.job(jobId);
      if (!["queued", "starting", "running"].includes(j.state)) return j;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error("the job did not end");
  };
  const turn = async (scope: TurnScope, script: unknown[], text = "Do it.") => {
    const job = await f.call("assistant.send", { conversationId: conversation.id, scope, text: `${text}\nSCRIPT: ${JSON.stringify(script)}` });
    return ended(job.id);
  };
  const results = async () => {
    const lines = await f.call("assistant.transcript", { conversationId: conversation.id });
    const last = lines.filter((l: any) => l.kind === "update" && /^RESULTS: /.test(l.update?.content?.text ?? "")).at(-1);
    return JSON.parse(last.update.content.text.slice(9));
  };
  return {
    ...f,
    project,
    rel,
    file,
    conversation,
    turn,
    ended,
    results,
    server,
    close: async () => {
      await server.close();
      await f.close();
    },
  };
}

const editScript = (rel: string, accept = true, at = 0) => [
  { tool: "manuscript", args: { action: "chapter", path: rel } },
  {
    tool: "manuscript_propose",
    args: {
      action: "propose",
      change: { reason: "The user asked", evidence: [], edits: [{ path: rel, version: "$" + at + ".version", before: "The houses stand on posts.", after: "The houses stand on wooden posts." }] },
    },
  },
  ...(accept ? [{ tool: "manuscript_accept", args: { action: "accept", changeId: "$" + (at + 1) + ".id" } }] : []),
];

test("in apply scope a turn proposes and applies a change, recorded in the ledger as the assistant's", async () => {
  const s = await served("agent");
  try {
    const job = await s.turn("apply", editScript(s.rel));
    assert.equal(job.state, "completed", job.error);
    assert.equal(job.stopReason, "end_turn");
    assert.match(await fs.readFile(s.file, "utf8"), /wooden posts/);
    const ledger = await s.call("assistant.ledger", { jobId: job.id });
    assert.deepEqual(ledger.map((e: any) => [e.operation, e.decision, e.ok]), [
      ["manuscript.chapter", "allowed", true],
      ["manuscript.propose", "allowed", true],
      ["manuscript.accept", "allowed", true],
    ]);
    assert.equal(ledger[1].effects[0].kind, "proposal");
    assert.equal(ledger[2].effects[0].kind, "version");
    const history = await s.call("manuscript.history", { projectId: s.project.id });
    const v = history.find((r: any) => r.change?.acceptedVia === "assistant");
    assert.equal(v.change.source, "ai");
    assert.deepEqual(job.gate, { held: [], adopted: null });
    // The transcript says the mode was set, and holds the user's turn and the agent's stream.
    const lines = await s.call("assistant.transcript", { conversationId: s.conversation.id });
    assert.ok(lines.some((l: any) => l.kind === "system" && /mode is set to read-only, as set for it in Scholay/.test(l.text)));
    assert.equal(lines.filter((l: any) => l.kind === "user").length, 1);
    assert.ok(lines.some((l: any) => l.kind === "update" && l.update.sessionUpdate === "tool_call"));
    assert.equal(s.engine.projects.jobOf(s.project.id), null);
    // The conversation took its title from the first turn.
    assert.equal((await s.call("assistant.conversations", { projectId: s.project.id }))[0].title, `Do it. SCRIPT: ${JSON.stringify(editScript(s.rel))}`.slice(0, 40));
  } finally {
    await s.close();
  }
});

test("in read scope the same request is refused the acceptance; in propose scope it is put to the user", async () => {
  const s = await served("agent");
  try {
    const before = await fs.readFile(s.file, "utf8");
    const read = await s.turn("read", editScript(s.rel));
    assert.equal(read.state, "completed");
    assert.equal(await fs.readFile(s.file, "utf8"), before);
    const r = await s.results();
    assert.match(r[2].error, /scope is read/);
    const ledger = await s.call("assistant.ledger", { jobId: read.id });
    assert.deepEqual(ledger.map((e: any) => [e.operation, e.decision]).at(-1), ["manuscript.accept", "refused"]);
    // Propose scope: the acceptance asks; the user says yes and it is applied.
    const off = s.engine.events.on((e: any) => {
      if (e.type === "assistant/changed" && e.ask) void s.call("assistant.answer", { askId: e.ask, yes: true });
    });
    const proposed = await s.turn("propose", editScript(s.rel));
    off();
    assert.equal(proposed.state, "completed");
    assert.match(await fs.readFile(s.file, "utf8"), /wooden posts/);
    assert.equal((await s.call("assistant.ledger", { jobId: proposed.id })).at(-1).decision, "asked-yes");
  } finally {
    await s.close();
  }
});

test("a direct write by the agent is caught at the gate; in its asking mode its own writes are refused", async () => {
  const s = await served("agent");
  try {
    await s.call("manuscript.record", { projectId: s.project.id });
    // Written straight to disk without asking, as Codex does in its default mode.
    const job = await s.turn("apply", [{ write: s.rel, content: "# Introduction\n\nRewritten by the agent's shell.\n", noAsk: true }]);
    assert.equal(job.state, "completed");
    assert.deepEqual(job.gate?.held, [s.rel]);
    const o = await s.call("manuscript.overview", { projectId: s.project.id });
    assert.equal(o.held.length, 1);
    assert.equal(o.held[0].jobId, job.id);
    const lines = await s.call("assistant.transcript", { conversationId: s.conversation.id });
    assert.ok(lines.some((l: any) => l.kind === "system" && /Held at the gate/.test(l.text)));
    // While held, the agent's acceptance waits too.
    const next = await s.turn("apply", editScript(s.rel));
    assert.equal(next.state, "completed");
    assert.ok((await s.results()).some((x: any) => x?.error));
    await s.call("gate.undo", { projectId: s.project.id, heldId: o.held[0].id });
    assert.match(await fs.readFile(s.file, "utf8"), /houses stand on posts/);
    // Within one turn: the watcher holds the write as it happens, so the acceptance that follows is refused.
    const within = await s.turn("apply", [
      { write: "manuscript/chapters/01-introduction.md", content: "# Introduction\n\nThe houses stand on posts.\n\nA second paragraph, changed by the shell.\n", noAsk: true },
      { sleep: 800 },
      ...editScript(s.rel, true, 2),
    ]);
    const w = await s.results();
    assert.ok(w[3]?.id, "the proposal is made on the text as it now stands");
    assert.match(w[4]?.error ?? "", /waiting for your decision/);
    assert.match(await fs.readFile(s.file, "utf8"), /changed by the shell/);
    assert.doesNotMatch(await fs.readFile(s.file, "utf8"), /wooden/);
    assert.deepEqual(within.gate?.held, [s.rel]);
    const told = (await s.call("assistant.transcript", { conversationId: s.conversation.id })).filter((l: any) => l.jobId === within.id && /Held at the gate/.test(l.text ?? ""));
    assert.equal(told.length, 1);
  } finally {
    await s.close();
  }
  // With the agent in its asking mode, a write of its own asks and is refused; the file is untouched.
  const t = await served("read-only");
  try {
    const before = await fs.readFile(t.file, "utf8");
    const job = await t.turn("apply", [{ write: t.rel, content: "x" }, { write: "notes/own.md", content: "x" }, ...editScript(t.rel, true, 2)]);
    assert.equal(job.state, "completed");
    const r = await t.results();
    assert.deepEqual([r[0], r[1]], [{ written: false }, { written: false }]);
    assert.notEqual(await fs.readFile(t.file, "utf8"), before);
    assert.match(await fs.readFile(t.file, "utf8"), /wooden posts/);
    const lines = await t.call("assistant.transcript", { conversationId: t.conversation.id });
    // Both were put to the person, who did not answer: a no.
    assert.equal(lines.filter((l: any) => l.kind === "permission" && /^asked-no: a tool of the agent's own; the person did not answer in time/.test(l.decision)).length, 2);
    assert.equal(lines.filter((l: any) => l.kind === "permission" && /Scholay tool/.test(l.decision)).length, 3);
    // The scope full is refused until the person allows it for the project.
    await assert.rejects(t.call("assistant.send", { conversationId: t.conversation.id, scope: "full", text: "x" }), /Full access is not allowed in this project/);
    await assert.rejects(t.call("assistant.openOutside", { projectId: t.project.id, scope: "full" }), /Full access is not allowed in this project/);
    await t.call("assistant.setFullAccess", { projectId: t.project.id, allowed: true });
    assert.equal((await t.call("assistant.fullAccess", { projectId: t.project.id })).allowed, true);
    // In any other scope its own write is still put to the person.
    const asked = await t.turn("apply", [{ write: "notes/apply.md", content: "x" }]);
    assert.deepEqual(await t.results(), [{ written: false }]);
    assert.equal(asked.state, "completed");
    // With full access its own write runs without an ask, and what it wrote to the manuscript past Scholay is kept as a version, not held.
    const own = await t.turn("full", [{ write: t.rel, content: "# Introduction\n\nOwn write.\n" }, { write: "notes/own.md", content: "kept as it is\n" }]);
    assert.deepEqual(await t.results(), [{ written: true }, { written: true }]);
    assert.deepEqual(own.gate?.held, []);
    assert.equal(await fs.readFile(t.file, "utf8"), "# Introduction\n\nOwn write.\n");
    assert.deepEqual((await t.call("manuscript.record", { projectId: t.project.id })).waiting, []);
    const fullLines = (await t.call("assistant.transcript", { conversationId: t.conversation.id })).filter((l: any) => l.jobId === own.id);
    assert.equal(fullLines.filter((l: any) => l.kind === "permission" && /^allowed: a tool of the agent's own, in a turn with full access/.test(l.decision)).length, 2);
    assert.ok(fullLines.some((l: any) => l.kind === "system" && /^Kept as a version: manuscript\/chapters\/01-introduction\.md/.test(l.text)));
    assert.deepEqual(await t.call("assistant.pending", { conversationId: t.conversation.id }), []);
    // A protected file is refused in full as in any scope; a full turn's own proposal is applied when it ends.
    const refusedEdit = await t.turn("full", [{ write: "scholay.project.json", named: true, content: "{}" }]);
    assert.equal(refusedEdit.state, "completed", refusedEdit.error);
    assert.deepEqual(await t.results(), [{ written: false }]);
    const more = await t.turn("full", [
      { tool: "manuscript", args: { action: "chapter", path: t.rel } },
      { tool: "manuscript_propose", args: { action: "propose", change: { reason: "The user asked", evidence: [], edits: [{ path: t.rel, version: "$0.version", before: "Own write.", after: "Own write, proposed on." }] } } },
    ]);
    assert.equal(more.state, "completed", more.error);
    assert.match(await fs.readFile(t.file, "utf8"), /Own write, proposed on\./);
    // Turned off again, full is refused again.
    await t.call("assistant.setFullAccess", { projectId: t.project.id, allowed: false });
    await assert.rejects(t.call("assistant.send", { conversationId: t.conversation.id, scope: "full", text: "x" }), /Full access is not allowed/);
  } finally {
    await t.close();
  }
});

test("the client's file methods: inside the project only; a write goes into the turn's changes, and reads show it", async () => {
  const s = await served("agent");
  try {
    const before = await fs.readFile(s.file, "utf8");
    const job = await s.turn("propose", [
      { fsWrite: s.rel, content: "# Introduction\n\nThe houses stand on wooden posts.\n\nA second paragraph.\n" },
      { fsWrite: "scholay.project.json", content: "{}" },
      { fsWrite: "notes/plan.md", content: "- a plan\n" },
      { fsRead: "notes/plan.md" },
      { fsRead: s.rel },
      { fsRead: "/etc/hosts" },
      { fsWrite: "figures/a.png", content: "x" },
    ]);
    assert.equal(job.state, "completed");
    const r = await s.results();
    assert.deepEqual(r[0], { written: true });
    assert.match(r[1].error, /protected/);
    assert.deepEqual(r[2], { written: true });
    // The agent reads its own changes back.
    assert.equal(r[3].content, "- a plan\n");
    assert.match(r[4].content, /wooden posts/);
    assert.match(r[5].error, /inside the project/);
    assert.match(r[6].error, /text files/);
    // Nothing reached the project.
    assert.equal(await fs.readFile(s.file, "utf8"), before);
    await assert.rejects(fs.stat(path.join(s.project.root, "notes/plan.md")));
    // The turn's change set holds both files, each by hunk.
    assert.ok(job.changes);
    const review = await s.call("changes.review", { projectId: s.project.id, changeId: job.changes });
    assert.deepEqual(review.files.map((f: any) => [f.path, f.create, f.hunks.length]), [[s.rel, false, 1], ["notes/plan.md", true, 1]]);
    // The chapter accepted, the note rejected: one version written, nothing else, and the set settled.
    const accepted = await s.call("changes.accept", { projectId: s.project.id, changeId: job.changes, files: [{ path: s.rel }] });
    assert.ok(accepted.accepted);
    assert.match(await fs.readFile(s.file, "utf8"), /wooden posts/);
    assert.equal((await s.call("changes.reject", { projectId: s.project.id, changeId: job.changes })).left, null);
    await assert.rejects(fs.stat(path.join(s.project.root, "notes/plan.md")));
    const history = await s.call("manuscript.history", { projectId: s.project.id });
    assert.ok(history.some((h: any) => h.change?.status === "accepted" && h.change.source === "ai" && h.change.paths.includes(s.rel)));
  } finally {
    await s.close();
  }
});

test("an edit of the agent's own that names its file is allowed, kept out of the project, and in the turn's changes", async () => {
  const s = await served("read-only");
  try {
    const before = await fs.readFile(s.file, "utf8");
    const job = await s.turn("propose", [
      { write: s.rel, named: true, content: "# Introduction\n\nThe houses stand on wooden posts.\n\nA second paragraph.\n" },
      // While the turn runs, the agent finds its own edit where it wrote it.
      { fsRead: s.rel },
      { write: "notes/own.md", named: true, content: "- noted\n" },
      { write: "scholay.project.json", named: true, content: "{}" },
      { write: "notes/shell.md", content: "x" },
    ]);
    assert.equal(job.state, "completed");
    const r = await s.results();
    assert.deepEqual([r[0], r[2], r[3], r[4]], [{ written: true }, { written: true }, { written: false }, { written: false }]);
    assert.match(r[1].content, /wooden posts/);
    // When it ends, the project is as it was, nothing is held at the gate, and the changes wait for review.
    assert.equal(await fs.readFile(s.file, "utf8"), before);
    await assert.rejects(fs.stat(path.join(s.project.root, "notes/own.md")));
    assert.deepEqual(job.gate?.held, []);
    const review = await s.call("changes.review", { projectId: s.project.id, changeId: job.changes });
    assert.deepEqual(review.files.map((f: any) => f.path).sort(), [s.rel, "notes/own.md"]);
    const lines = await s.call("assistant.transcript", { conversationId: s.conversation.id });
    assert.equal(lines.filter((l: any) => l.kind === "file" && /^held: written by the agent's own tool/.test(l.decision)).length, 2);
    assert.ok(lines.some((l: any) => l.kind === "permission" && /^refused: scholay\.project\.json is protected/.test(l.decision)));
    // A write that names no file is a tool of the agent's own like any other: asked, and here not answered.
    assert.ok(lines.some((l: any) => l.kind === "permission" && /^printf/.test(l.title) && /^asked-no/.test(l.decision)));
    // A protected file is refused without an ask.
    assert.ok(!lines.some((l: any) => l.kind === "permission" && /scholay\.project\.json/.test(l.title) && /^asked/.test(l.decision)));
    // In scope apply, what the turn gathered is applied when it ends.
    const applied = await s.turn("apply", [{ write: "notes/applied.md", named: true, content: "- applied\n" }]);
    assert.equal(applied.state, "completed");
    assert.equal(await fs.readFile(path.join(s.project.root, "notes/applied.md"), "utf8"), "- applied\n");
  } finally {
    await s.close();
  }
});

test("one job at a time per project; stop cancels; a lost agent leaves the job uncertain until the user ends it", async () => {
  const s = await served("agent");
  try {
    const c = s.conversation.id;
    const long = await s.call("assistant.send", { conversationId: c, scope: "read", text: `SCRIPT: ${JSON.stringify([{ say: "begun" }, { sleep: 3000 }, { say: "late" }])}` });
    const queued = await s.call("assistant.send", { conversationId: c, scope: "read", text: `SCRIPT: ${JSON.stringify([{ say: "second" }])}` });
    for (let i = 0; i < 100 && s.engine.assistant.job(long.id).state !== "running"; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(s.engine.assistant.job(long.id).state, "running");
    assert.equal(s.engine.assistant.job(queued.id).state, "queued");
    // Stop once the agent has the turn and has begun it, so the stop goes through the agent.
    const begun = async () => (await s.engine.assistant.transcript(c)).some((l: any) => l.jobId === long.id && l.kind !== "user" && /begun/.test(JSON.stringify(l)));
    for (let i = 0; i < 200 && !(await begun()); i++) await new Promise((r) => setTimeout(r, 20));
    assert.ok(await begun());
    await s.call("assistant.stop", { jobId: long.id });
    const stopped = await s.ended(long.id);
    assert.equal(stopped.state, "interrupted");
    assert.equal(stopped.stopReason, "cancelled");
    assert.equal((await s.ended(queued.id)).state, "completed");
    // The agent goes away during a turn: uncertain, never resent; the next send waits until the user ends it.
    const lost = await s.turn("apply", [{ exit: true }]);
    assert.equal(lost.state, "uncertain");
    await assert.rejects(s.call("assistant.send", { conversationId: c, scope: "read", text: "again" }), /uncertain/);
    assert.equal((await s.call("assistant.settle", { jobId: lost.id })).state, "interrupted");
    const after = await s.turn("read", [{ say: "back" }]);
    assert.equal(after.state, "completed");
  } finally {
    await s.close();
  }
});

test("a stop asked while a turn is being prepared holds: the prompt is not sent", async () => {
  const s = await served("agent");
  try {
    const c = s.conversation.id;
    const job = await s.call("assistant.send", { conversationId: c, scope: "read", text: `SCRIPT: ${JSON.stringify([{ say: "never said" }])}` });
    // The earliest moment the job is no longer queued: it is being prepared, or has just become running.
    while (s.engine.assistant.job(job.id).state === "queued") await new Promise((r) => setImmediate(r));
    await s.call("assistant.stop", { jobId: job.id });
    const stopped = await s.ended(job.id);
    assert.equal(stopped.state, "interrupted");
    assert.equal(stopped.stopReason, "cancelled");
    const lines = (await s.engine.assistant.transcript(c)).filter((l: any) => l.jobId === job.id);
    assert.ok(!lines.some((l: any) => /never said/.test(JSON.stringify(l)) && l.kind !== "user"), "the agent was never given the turn");
    // The conversation goes on.
    assert.equal((await s.turn("read", [{ say: "next" }])).state, "completed");
  } finally {
    await s.close();
  }
});

test("on restart, queued jobs were not run and running jobs are uncertain", async () => {
  const s = await served("agent");
  const dataDir = path.join(s.root, "data");
  const c = s.conversation.id;
  const running = await s.call("assistant.send", { conversationId: c, scope: "read", text: `SCRIPT: ${JSON.stringify([{ sleep: 5000 }])}` });
  const waiting = await s.call("assistant.send", { conversationId: c, scope: "read", text: "SCRIPT: []" });
  for (let i = 0; i < 100 && s.engine.assistant.job(running.id).state !== "running"; i++) await new Promise((r) => setTimeout(r, 20));
  await s.server.close();
  s.engine.close();
  const again = await Engine.open({ dataDir });
  try {
    assert.equal(again.assistant.job(running.id).state, "uncertain");
    assert.equal(again.assistant.job(waiting.id).state, "interrupted");
  } finally {
    again.close();
    await fs.rm(s.root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("an outside session the engine's stop cut off holds the project's turns until it is ended, and is listed for every conversation", async () => {
  const s = await served("agent");
  const dataDir = path.join(s.root, "data");
  const { job, conversation: outside } = await s.call("assistant.openOutside", { projectId: s.project.id, scope: "apply", until: "closed" });
  await s.server.close();
  s.engine.close();
  const again = await Engine.open({ dataDir, autoEdition: false });
  const door = await startServer(again, { dataDir });
  try {
    assert.deepEqual(again.assistant.uncertain(s.project.id), [{ jobId: job.id, conversationId: outside.id, kind: "outside" }]);
    // A turn sent in the project's other conversation waits; no session opens, and the refusal names what holds the project.
    const waiting = await again.assistant.send(s.conversation.id, "SCRIPT: []", "read");
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(again.assistant.job(waiting.id).state, "queued");
    await assert.rejects(again.assistant.openOutside(s.project.id, "propose", "idle"), /is uncertain: the engine or its agent stopped during it/);
    // Ended by the person, it holds nothing: the waiting turn runs.
    again.assistant.settle(job.id);
    assert.deepEqual(again.assistant.uncertain(s.project.id), []);
    let state = "";
    for (let i = 0; i < 400; i++) {
      state = again.assistant.job(waiting.id).state;
      if (!["queued", "starting", "running"].includes(state)) break;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.equal(state, "completed");
  } finally {
    await door.close();
    again.close();
    await fs.rm(s.root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("a permission request is for a Scholay tool only when its whole title names one", async () => {
  const { scholayTitleName: name } = await import("../../packages/engine/assistant/assistant.ts");
  assert.equal(name("mcp.scholay.manuscript_propose"), "manuscript_propose");
  assert.equal(name("Run mcp_scholay_manuscript_accept"), "manuscript_accept");
  assert.equal(name("mcp__scholay__sources"), "sources");
  assert.equal(name("printf x > manuscript/a.md # mcp.scholay.manuscript"), null);
  assert.equal(name("mcp.scholay.manuscript; rm -rf x"), null);
  assert.equal(name("cat scholay.project.json"), null);
  // Cursor names the server's tool, then the tool: both must be the same name, and nothing else.
  assert.equal(name("scholay-manuscript_propose: manuscript_propose"), "manuscript_propose");
  assert.equal(name("scholay-manuscript: sources"), null);
  assert.equal(name("scholay-manuscript: manuscript; rm -rf x"), null);
  assert.equal(name("`echo scholay-manuscript: manuscript`"), null);
});

test("a Scholay tool reached through an agent's one dispatching tool is told by the adapter's word and the tool its input names", async () => {
  const { scholayToolOf, statedToolName } = await import("../../packages/engine/assistant/assistant.ts");
  const dispatch = { "x/tool": { name: "use_tool", kind: "use_tool" } };
  // As an agent sent it: the title is the dispatching tool, the input names the server's tool.
  assert.equal(scholayToolOf("use_tool", { _meta: dispatch, rawInput: { tool_name: "scholay__project", tool_input: { action: "state" } } }), "project");
  assert.equal(statedToolName({ _meta: dispatch, rawInput: { tool_name: "scholay__manuscript_propose" } }), "mcp__scholay__manuscript_propose");
  // The permission request may carry only the id and a bare title: the name stated with the call counts.
  assert.equal(scholayToolOf("scholay__project", undefined, "mcp__scholay__project"), "project");
  // A bare title alone is nobody's word, and neither is an input shaped like a dispatch without the adapter saying so.
  assert.equal(scholayToolOf("scholay__project", undefined), null);
  assert.equal(scholayToolOf("scholay__project", { rawInput: { tool_name: "scholay__project" } } as any), null);
  assert.equal(scholayToolOf("scholay__project", { _meta: { "x/tool": { name: "run_command", kind: "shell" } }, rawInput: { tool_name: "scholay__project" } }), null);
  // A dispatch to another server's tool, or to no server's tool, is not Scholay's, whatever the title.
  assert.equal(scholayToolOf("mcp__scholay__project", { _meta: dispatch, rawInput: { tool_name: "other__project" } }), null);
  assert.equal(scholayToolOf("mcp__scholay__project", { _meta: dispatch, rawInput: { tool_name: "scholay__project; rm -rf x" } }), null);
});

test("a Scholay tool called through a dispatching tool runs in the agent's asking mode; a turn the agent ends on a refusal says so", async () => {
  const s = await served("read-only");
  try {
    const job = await s.turn("read", [{ tool: "project", dispatch: true, args: { action: "state" } }]);
    assert.equal(job.state, "completed");
    const [state] = await s.results();
    assert.ok(state && !state.refusedPermission && !state.error, JSON.stringify(state));
    const lines = await s.call("assistant.transcript", { conversationId: s.conversation.id });
    assert.ok(lines.some((l: any) => l.kind === "permission" && l.title === "scholay__project" && /^allowed: a Scholay tool/.test(l.decision)));
    // A write of its own is refused, and the agent ends the turn as cancelled: not a stop, and the refused tool is named.
    const gave = await s.turn("read", [{ write: "notes/own.md", content: "x" }, { giveUp: true }, { say: "never said" }]);
    // The call's id was the dispatched call's before: the name stated then is not taken for this one.
    assert.ok((await s.call("assistant.transcript", { conversationId: s.conversation.id })).some((l: any) => l.jobId === gave.id && l.kind === "permission" && /^asked-no/.test(l.decision)));
    assert.equal(gave.state, "interrupted");
    assert.equal(gave.stopReason, "refused");
    assert.match(gave.refused ?? "", /notes\/own\.md/);
    const after = await s.call("assistant.transcript", { conversationId: s.conversation.id });
    assert.ok(after.some((l: any) => l.jobId === gave.id && l.kind === "system" && /ended the turn after a tool of its own was refused/.test(l.text)));
  } finally {
    await s.close();
  }
});

test("a tool of the agent's own is put to the person: allowed once, allowed for the turn, declined, or not answered", async () => {
  const s = await served("read-only");
  const before = process.env.SCHOLAY_OWN_ASK_MS;
  process.env.SCHOLAY_OWN_ASK_MS = "20000";
  try {
    const c = s.conversation.id;
    const asked = async () => {
      for (let i = 0; i < 400; i++) {
        const [a] = await s.call("assistant.pending", { conversationId: c });
        if (a) return a;
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error("nothing was asked");
    };
    const send = (script: unknown[]) => s.call("assistant.send", { conversationId: c, scope: "read", text: `SCRIPT: ${JSON.stringify(script)}` });
    // Allowed once: the write goes through, and the next one is asked again.
    let job = await send([{ write: "notes/once.md", content: "x" }]);
    let a = await asked();
    assert.equal(a.operation, "agent.ownTool");
    assert.match(a.said.text, /asks to use a tool of its own/);
    assert.match(a.said.vars.tool, /notes\/once\.md/);
    assert.equal((await s.call("assistant.waiting", { projectId: s.project.id })).length, 1);
    await s.call("assistant.answer", { askId: a.id, yes: true });
    assert.equal((await s.ended(job.id)).state, "completed");
    assert.deepEqual(await s.results(), [{ written: true }]);
    assert.equal((await s.call("assistant.fullAccess", { projectId: s.project.id })).allowed, false);
    // Declined: nothing is written.
    job = await send([{ write: "notes/no.md", content: "x" }]);
    a = await asked();
    await s.call("assistant.answer", { askId: a.id, yes: false });
    await s.ended(job.id);
    assert.deepEqual(await s.results(), [{ written: false }]);
    await assert.rejects(fs.stat(path.join(s.project.root, "notes/no.md")));
    // Allowed for this conversation: the turn's later requests are not asked; the project's setting stays off, and the next turn asks again.
    job = await send([{ write: "notes/first.md", content: "x" }, { write: "notes/second.md", content: "x" }]);
    a = await asked();
    await s.call("assistant.answer", { askId: a.id, yes: true, always: true });
    await s.ended(job.id);
    assert.deepEqual(await s.results(), [{ written: true }, { written: true }]);
    assert.equal((await s.call("assistant.fullAccess", { projectId: s.project.id })).allowed, false);
    // A stop while the person is asked: the ask goes, and the request is a no.
    job = await send([{ write: "notes/stopped.md", content: "x" }]);
    await asked();
    await s.call("assistant.stop", { jobId: job.id });
    await s.ended(job.id);
    assert.deepEqual(await s.call("assistant.pending", { conversationId: c }), []);
    await assert.rejects(fs.stat(path.join(s.project.root, "notes/stopped.md")));
    const lines = await s.call("assistant.transcript", { conversationId: c });
    assert.equal(lines.filter((l: any) => l.kind === "permission" && /^asked-yes: a tool of the agent's own/.test(l.decision)).length, 3);
    assert.equal(lines.filter((l: any) => l.kind === "permission" && /^asked-no: a tool of the agent's own/.test(l.decision)).length, 2);
  } finally {
    process.env.SCHOLAY_OWN_ASK_MS = before;
    await s.close();
  }
});

test("files of the project go with a turn as links, an image as itself; a file outside the project does not", async () => {
  const s = await served("agent");
  try {
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
    await fs.writeFile(path.join(s.project.root, "figures/plan.png"), png);
    const job = await s.call("assistant.send", { conversationId: s.conversation.id, scope: "read", text: `Look.\nSCRIPT: ${JSON.stringify([{ blocks: true }])}`, files: ["figures/plan.png", s.rel] });
    assert.deepEqual((await s.ended(job.id)).files, ["figures/plan.png", s.rel]);
    const [blocks] = await s.results();
    assert.deepEqual(blocks.map((b: any) => [b.type, b.name ?? null, b.mimeType]), [
      ["resource_link", "figures/plan.png", "image/png"],
      ["image", null, "image/png"],
      ["resource_link", s.rel, "text/markdown"],
    ]);
    assert.equal(blocks[1].bytes, png.length);
    await assert.rejects(s.call("assistant.send", { conversationId: s.conversation.id, scope: "read", text: "x", files: ["../outside.txt"] }), /no such file in the project/);
    await assert.rejects(s.call("assistant.send", { conversationId: s.conversation.id, scope: "read", text: "x", files: ["figures/none.png"] }), /no such file in the project/);
  } finally {
    await s.close();
  }
});

test("ask_user: a question waits in the conversation, the person answers, and the answer is the tool's result", async () => {
  const s = await served("agent");
  try {
    const options = [
      { id: "a", label: "The undercroft" },
      { id: "b", label: "The kitchen", image: "figures/kitchen.jpg" },
      { id: "c", label: "Escape", image: "../outside.jpg" },
    ];
    const job = await s.call("assistant.send", {
      conversationId: s.conversation.id,
      scope: "read",
      text: `Ask me.\nSCRIPT: ${JSON.stringify([{ tool: "ask_user", args: { action: "ask", question: "Which photo goes in 4.1.1?", options } }])}`,
    });
    let pending: any[] = [];
    for (let i = 0; i < 400 && !pending.length; i++) {
      pending = await s.call("assistant.questions", { conversationId: s.conversation.id });
      if (!pending.length) await new Promise((r) => setTimeout(r, 25));
    }
    assert.equal(pending.length, 1);
    const q = pending[0];
    assert.equal(q.question, "Which photo goes in 4.1.1?");
    // A picture is a project path; one that leaves the project is dropped.
    assert.equal(q.options[1].image, "figures/kitchen.jpg");
    assert.equal(q.options[2].image, undefined);
    // Still open: a wait says so and keeps it open.
    const waited = await s.engine.assistant.awaitAnswer(q.id, 10, s.conversation.id);
    assert.equal(waited.pending, true);
    await assert.rejects(s.call("assistant.reply", { questionId: q.id, answer: { choices: ["a", "b"] } }), /Choose one/);
    await s.call("assistant.reply", { questionId: q.id, answer: { choices: ["b"] } });
    const done = await s.ended(job.id);
    assert.equal(done.state, "completed", done.error);
    const [result] = await s.results();
    assert.equal(result.answered, true);
    assert.deepEqual(result.answer.choices, ["b"]);
    assert.equal(result.text, "The kitchen");
    const lines = await s.call("assistant.transcript", { conversationId: s.conversation.id });
    assert.ok(lines.some((l: any) => l.kind === "question" && l.answer === "The kitchen"));
    const ledger = await s.call("assistant.ledger", { jobId: job.id });
    assert.deepEqual(ledger.map((e: any) => [e.operation, e.decision, e.ok]), [["assistant.question", "allowed", true]]);
    assert.deepEqual(await s.call("assistant.questions", { conversationId: s.conversation.id }), []);
  } finally {
    await s.close();
  }
});

test("a stopped turn closes its open question unanswered", async () => {
  const s = await served("agent");
  try {
    const job = await s.call("assistant.send", {
      conversationId: s.conversation.id,
      scope: "read",
      text: `Ask me.\nSCRIPT: ${JSON.stringify([{ tool: "ask_user", args: { action: "ask", question: "Go on?", fields: [{ id: "why", label: "Why", required: true }] } }])}`,
    });
    let pending: any[] = [];
    for (let i = 0; i < 400 && !pending.length; i++) {
      pending = await s.call("assistant.questions", { conversationId: s.conversation.id });
      if (!pending.length) await new Promise((r) => setTimeout(r, 25));
    }
    await assert.rejects(s.call("assistant.reply", { questionId: pending[0].id, answer: { values: { why: "  " } } }), /Fill in/);
    await s.call("assistant.stop", { jobId: job.id });
    await s.ended(job.id);
    assert.deepEqual(await s.call("assistant.questions", { conversationId: s.conversation.id }), []);
    const lines = await s.call("assistant.transcript", { conversationId: s.conversation.id });
    assert.ok(lines.some((l: any) => l.kind === "question" && l.answer === "No answer"));
  } finally {
    await s.close();
  }
});

test("what the agent's own tools reach outside the project is said once in the transcript", async () => {
  const s = await served("agent");
  try {
    const inside = path.join(s.project.root, s.rel);
    const update = (status: string) => ({ sessionUpdate: status === "pending" ? "tool_call" : "tool_call_update", toolCallId: "own-read", title: "Read", kind: "read", status, locations: [{ path: "/etc/hosts" }, { path: inside }] });
    const job = await s.turn("read", [{ update: update("pending") }, { update: update("completed") }]);
    assert.equal(job.state, "completed", job.error);
    const lines = await s.call("assistant.transcript", { conversationId: s.conversation.id });
    const told = lines.filter((l: any) => l.kind === "system" && /outside the project/.test(l.text));
    assert.equal(told.length, 1);
    assert.match(told[0].text, /\/etc\/hosts$/);
  } finally {
    await s.close();
  }
});

test("an agent that keeps its own login (as Cursor does) has it taken up when it starts; without that it is refused a session", async () => {
  process.env.STAND_IN_AUTH = "kept_login";
  const s = await served("agent");
  try {
    const failed = await s.turn("read", []);
    assert.equal(failed.state, "failed");
    assert.match(failed.error ?? "", /Authentication required/);
    // Named as the agent's sign-in, the method is called when the agent starts, and the turn runs.
    const agent = (await s.call("assistant.agents", {})).find((a: any) => a.id === "stand-in");
    await s.call("assistant.saveAgent", { ...agent, signIn: "kept_login" });
    const job = await s.turn("read", []);
    assert.equal(job.state, "completed", job.error);
  } finally {
    delete process.env.STAND_IN_AUTH;
    await s.close();
  }
});

test("an agent stopped for a changed setting, exiting after the next one has started, leaves that one in the engine's hands", async () => {
  const s = await served("agent");
  try {
    assert.equal((await s.turn("read", [])).state, "completed");
    const a = s.engine.assistant as any;
    const old = await a.links.get("stand-in");
    const gone = new Promise((r) => old.conn.onExit(r));
    const agent = s.engine.assistant.agents().find((x) => x.id === "stand-in")!;
    s.engine.assistant.saveAgent(agent);
    // The old one has been told to stop and has not exited yet (its exit is reported in a later turn of the loop).
    for (let i = 0; i < 100 && a.links.has("stand-in"); i++) await Promise.resolve();
    assert.equal(a.links.has("stand-in"), false);
    const next = a.connect(agent);
    await gone;
    // The engine still holds the new one, so the next turn uses it and the engine's close stops it.
    assert.equal(a.links.get("stand-in"), next);
    assert.equal((await s.turn("read", [])).state, "completed");
    assert.equal(await a.links.get("stand-in"), await next, "no second agent was started beside it");
  } finally {
    await s.close();
  }
});

test("Cursor is offered through its ACP command, taking up the login it keeps", async () => {
  const { defaultAgents } = await import("../../packages/core/assistant.ts");
  const cursor = defaultAgents.find((a) => a.id === "cursor");
  assert.deepEqual([cursor?.command, cursor?.args, cursor?.signIn], ["cursor-agent", ["acp"], "cursor_login"]);
});

test("an agent's models are known before a conversation's first turn, and a model chosen then is set when its session opens", async () => {
  const s = await served("agent");
  try {
    // Nothing is known until the agent has answered once.
    assert.deepEqual(await s.call("assistant.agentConfig", { agentId: "stand-in" }), []);
    const st = await s.call("assistant.agentStatus", { id: "stand-in" });
    assert.equal(st.ok, true);
    let offered: any[] = [];
    for (let i = 0; i < 200 && !offered.length; i++) {
      await new Promise((r) => setTimeout(r, 25));
      offered = await s.call("assistant.agentConfig", { agentId: "stand-in" });
    }
    // Its models, as it reported them; its mode is Scholay's to set and is not offered.
    const model = offered.find((o) => o.category === "model");
    assert.deepEqual(model.values.map((v: any) => v.value), ["stand-in-1", "stand-in-2"]);
    assert.equal(model.current, "stand-in-1");
    assert.ok(!offered.some((o) => o.category === "mode"));

    // Chosen in a conversation with no session yet: kept, shown as current, and set when the session opens.
    const before = await s.call("assistant.setConfig", { conversationId: s.conversation.id, configId: "model", value: "stand-in-2" });
    assert.equal(before.find((o: any) => o.id === "model").current, "stand-in-2");
    await assert.rejects(s.call("assistant.setConfig", { conversationId: s.conversation.id, configId: "model", value: "no-such-model" }));
    await assert.rejects(s.call("assistant.setConfig", { conversationId: s.conversation.id, configId: "mode", value: "agent" }));
    const job = await s.turn("read", []);
    assert.equal(job.state, "completed", job.error);
    const live = await s.call("assistant.config", { conversationId: s.conversation.id });
    assert.equal(live.find((o: any) => o.id === "model").current, "stand-in-2");
    // Its mode stays the one Scholay sets.
    assert.equal(live.find((o: any) => o.category === "mode").current, "read-only");

    // With no conversation: a choice for the agent's next sessions.
    const chosen = await s.call("assistant.chooseConfig", { agentId: "stand-in", configId: "model", value: "stand-in-1" });
    assert.equal(chosen.find((o: any) => o.id === "model").current, "stand-in-1");
  } finally {
    await s.close();
  }
});
