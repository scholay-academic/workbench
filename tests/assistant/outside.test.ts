// Outside-agent sessions (docs/design/outside-agent-sessions.md): a job without a turn, opened by the
// person, reached by a shim that an agent the engine did not start runs in the project's folder.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { decide, type TurnScope } from "../../packages/core/assistant.ts";
import { startServer } from "../../packages/engine/doors/rpc/server.ts";
import { Engine } from "../../packages/engine/engine.ts";
import { digest } from "../../packages/engine/kernel/files.ts";
import { assertOwnerOnly, engineFixture } from "../helpers.ts";

const shim = fileURLToPath(new URL("../../packages/engine/doors/mcp/shim.mjs", import.meta.url));

/** The shim as an outside agent starts it: no port, no token, in a folder. */
function outsideShim(dataDir: string, cwd: string) {
  const env: NodeJS.ProcessEnv = { ...process.env, SCHOLAY_DATA_DIR: dataDir };
  delete env.SCHOLAY_AGENT_TOKEN;
  delete env.SCHOLAY_ENGINE_PORT;
  delete env.SCHOLAY_PROJECT_DIR;
  const child: ChildProcess = spawn(process.execPath, [shim], { cwd, env, stdio: ["pipe", "pipe", "inherit"] });
  const waiting = new Map<number, (m: any) => void>();
  const notes: any[] = [];
  readline.createInterface({ input: child.stdout! }).on("line", (l) => {
    const m = JSON.parse(l);
    if (m.id !== undefined && waiting.has(m.id)) {
      waiting.get(m.id)!(m);
      waiting.delete(m.id);
    } else notes.push(m);
  });
  let id = 1;
  const request = (method: string, params: unknown = {}) =>
    new Promise<any>((resolve) => {
      const n = id++;
      waiting.set(n, resolve);
      child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id: n, method, params }) + "\n");
    });
  const call = async (name: string, args: Record<string, unknown>) => (await request("tools/call", { name, arguments: args })).result;
  return { request, call, notes, stop: () => child.kill() };
}

async function served() {
  const f = await engineFixture("scholay-outside-");
  const dataDir = path.join(f.root, "data");
  const server = await startServer(f.engine, { dataDir });
  const project = await f.call("projects.create", { name: "Outside", folder: path.join(f.root, "projects", "Outside") });
  const rel = "manuscript/chapters/01-introduction.md";
  const file = path.join(project.root, rel);
  await fs.writeFile(file, "# Introduction\n\nThe houses stand on posts.\n\nA second paragraph.\n");
  await f.call("manuscript.record", { projectId: project.id });
  const sessionsFile = path.join(dataDir, "outside-sessions.json");
  return {
    ...f,
    dataDir,
    project,
    rel,
    file,
    sessionsFile,
    server,
    close: async () => {
      await server.close();
      await f.close();
    },
  };
}

const text = (r: any) => r.content.map((c: any) => c.text).join("\n");

test("an outside agent's acceptance is put to the person in every scope that allows one", () => {
  const accept = { name: "manuscript.accept", class: "edit", policy: "confirm" } as const;
  const close = { name: "assistant.endOutside", class: "act", policy: "free" } as const;
  const table = (op: any, outside: boolean) => (["read", "propose", "apply"] as TurnScope[]).map((s) => decide(op, s, outside));
  assert.deepEqual(table(accept, false), ["refuse", "ask", "allow"]);
  assert.deepEqual(table(accept, true), ["refuse", "ask", "ask"]);
  assert.deepEqual(table(close, true), ["allow", "allow", "allow"]);
});

test("before a session is open the tools are listed and every call says how to open one", async () => {
  const s = await served();
  const agent = outsideShim(s.dataDir, s.project.root);
  try {
    const init = await agent.request("initialize", { protocolVersion: "2025-06-18" });
    assert.deepEqual(init.result.capabilities.tools, { listChanged: true });
    const { tools } = (await agent.request("tools/list")).result;
    const names = tools.map((t: any) => t.name);
    assert.ok(names.includes("manuscript_propose") && names.includes("session"), names.join(","));
    const r = await agent.call("manuscript", { action: "overview" });
    assert.equal(r.isError, true);
    assert.match(text(r), /No Scholay session is open/);
    // An Assistant agent is not offered the session tool.
    const conv = await s.call("assistant.saveAgent", { id: "x", name: "X", command: process.execPath, args: [] }).then(() => s.call("assistant.start", { projectId: s.project.id, agentId: "x" }));
    assert.ok(!s.engine.assistant.listTools(conv.id).tools.some((t) => t.name === "session"));
  } finally {
    agent.stop();
    await s.close();
  }
});

test("a session the person opens: the shim in the project's folder works under the scope; a direct write is held; closing ends it", async () => {
  const s = await served();
  const agent = outsideShim(s.dataDir, path.join(s.project.root, "manuscript"));
  try {
    await agent.request("initialize", {});
    const { job, conversation } = await s.call("assistant.openOutside", { projectId: s.project.id, scope: "propose" });
    assert.equal(job.state, "running");
    assert.equal(job.kind, "outside");
    assert.equal(s.engine.projects.jobOf(s.project.id), job.id);
    // The shim's file: the session's own token, readable by the person only, and never the engine's token.
    assertOwnerOnly(s.sessionsFile);
    const written = await fs.readFile(s.sessionsFile, "utf8");
    assert.ok(!written.includes(s.server.token));
    const entry = JSON.parse(written).sessions[0];
    assert.equal(entry.jobId, job.id);
    assert.equal(entry.scope, "propose");
    // One job per project: another session, or an Assistant turn, waits for this one.
    await assert.rejects(s.call("assistant.openOutside", { projectId: s.project.id, scope: "read" }), /running or waiting/);

    const chapter = await agent.call("manuscript", { action: "chapter", path: s.rel });
    assert.ok(!chapter.isError, text(chapter));
    const version = JSON.parse(text(chapter)).version;
    const proposed = await agent.call("manuscript_propose", {
      action: "propose",
      change: { reason: "The person asked", evidence: [], edits: [{ path: s.rel, version, before: "The houses stand on posts.", after: "The houses stand on wooden posts." }] },
    });
    assert.ok(!proposed.isError, text(proposed));
    const changeId = JSON.parse(text(proposed)).id;
    // The acceptance is put to the person, who says no.
    const off = s.engine.events.on((e: any) => {
      if (e.type === "assistant/changed" && e.ask) void s.call("assistant.answer", { askId: e.ask, yes: false });
    });
    const accepted = await agent.call("manuscript_accept", { action: "accept", changeId });
    off();
    assert.equal(accepted.isError, true);
    assert.doesNotMatch(await fs.readFile(s.file, "utf8"), /wooden/);

    // A write the agent makes with its own file tools is held at the gate.
    await fs.writeFile(s.file, "# Introduction\n\nRewritten by the agent's own Edit tool.\n");
    await new Promise((r) => setTimeout(r, 600));
    const ended = await s.call("assistant.closeOutside", { jobId: job.id });
    assert.equal(ended.state, "completed");
    assert.equal(ended.stopReason, "person");
    assert.deepEqual(ended.gate?.held, [s.rel]);
    assert.equal(s.engine.projects.jobOf(s.project.id), null);
    await assert.rejects(fs.stat(s.sessionsFile));

    const ledger = await s.call("assistant.ledger", { jobId: job.id });
    assert.deepEqual(
      ledger.map((e: any) => [e.operation, e.decision, e.ok]),
      [
        ["manuscript.chapter", "allowed", true],
        ["manuscript.propose", "allowed", true],
        ["manuscript.accept", "asked-no", false],
      ],
    );
    const lines = await s.call("assistant.transcript", { conversationId: conversation.id });
    assert.ok(lines.some((l: any) => l.kind === "system" && /Held at the gate/.test(l.text)));
    assert.ok(lines.some((l: any) => l.kind === "system" && /closed by the person/.test(l.text)));
    // Each call is shown in the conversation, from the ledger.
    const shown = lines.filter((l: any) => l.kind === "update" && l.update.sessionUpdate === "tool_call").map((l: any) => [l.update.title, l.update.status]);
    assert.deepEqual(shown, [
      ["mcp__scholay__manuscript", "completed"],
      ["mcp__scholay__manuscript_propose", "completed"],
      ["mcp__scholay__manuscript_accept", "failed"],
    ]);

    // Closed: the shim's next call says to open a session again.
    const after = await agent.call("manuscript", { action: "overview" });
    assert.equal(after.isError, true);
    assert.match(text(after), /No Scholay session is open/);
    // A message cannot be sent to an outside agent from Scholay.
    await assert.rejects(s.call("assistant.send", { conversationId: conversation.id, text: "hi", scope: "read" }), /its own terminal/);
  } finally {
    agent.stop();
    await s.close();
  }
});

test("the agent closes its session; a quiet session closes itself; changes wait for review even in apply", async () => {
  const s = await served();
  const agent = outsideShim(s.dataDir, s.project.root);
  try {
    await agent.request("initialize", {});
    const { job } = await s.call("assistant.openOutside", { projectId: s.project.id, scope: "apply" });
    const chapter = JSON.parse(text(await agent.call("manuscript", { action: "chapter", path: s.rel })));
    const proposed = await agent.call("manuscript_propose", {
      action: "propose",
      change: { reason: "The person asked", evidence: [], edits: [{ path: s.rel, version: chapter.version, before: "The houses stand on posts.", after: "The houses stand on wooden posts." }] },
    });
    assert.ok(!proposed.isError, text(proposed));
    const closed = await agent.call("session", { action: "close" });
    assert.ok(!closed.isError, text(closed));
    let j = s.engine.assistant.job(job.id);
    for (let i = 0; i < 200 && j.state === "running"; i++) {
      await new Promise((r) => setTimeout(r, 25));
      j = s.engine.assistant.job(job.id);
    }
    assert.equal(j.state, "completed");
    assert.equal(j.stopReason, "agent");
    // Nothing was applied on its own, though the scope was apply.
    assert.doesNotMatch(await fs.readFile(s.file, "utf8"), /wooden/);
    assert.equal((await s.call("assistant.ledger", { jobId: job.id })).at(-1).operation, "assistant.endOutside");

    // A quiet session closes itself: the default, when the person chooses nothing.
    s.engine.assistant.outsideIdleMs = 150;
    const quiet = (await s.call("assistant.openOutside", { projectId: s.project.id, scope: "read" })).job;
    assert.equal(quiet.until, "idle");
    await new Promise((r) => setTimeout(r, 600));
    const q = s.engine.assistant.job(quiet.id);
    assert.equal(q.state, "completed");
    assert.equal(q.stopReason, "expired");
    assert.deepEqual(await s.call("assistant.outsideSessions", { projectId: s.project.id }), []);
  } finally {
    agent.stop();
    await s.close();
  }
});

test("a change to eight long chapters: proposing and accepting answer in a few lines with the id and status; the texts are read a file at a time", async () => {
  const s = await served();
  const agent = outsideShim(s.dataDir, s.project.root);
  // Tool results an agent is sent are cut at this many characters (resultChars in packages/engine/assistant/assistant.ts).
  const cut = 100_000;
  try {
    await agent.request("initialize", {});
    // Eight chapters of about 20,000 characters each, as a thesis has them.
    const chapter = (n: number) =>
      `# Chapter ${n}\n\n` + Array.from({ length: 200 }, (_, k) => `Paragraph ${k} of chapter ${n}: 徽州古城的高脚屋立在木柱上，楼下存放农具。The houses stand on posts.`).join("\n\n") + "\n";
    const rels = Array.from({ length: 8 }, (_, i) => `manuscript/chapters/0${i + 2}-part.md`);
    const texts = rels.map((_, i) => chapter(i + 2));
    const revised = texts.map((t, i) => t.replace(`Paragraph 10 of chapter ${i + 2}:`, `Paragraph 10 of chapter ${i + 2} (revised):`).replace(`Paragraph 150 of chapter ${i + 2}:`, `Paragraph 150 of chapter ${i + 2} (revised):`));
    for (const [i, rel] of rels.entries()) await fs.writeFile(path.join(s.project.root, rel), texts[i]);
    await fs.mkdir(path.join(s.project.root, "notes"), { recursive: true });
    await fs.writeFile(path.join(s.project.root, "notes/plan.md"), "- a plan\n");
    const { job } = await s.call("assistant.openOutside", { projectId: s.project.id, scope: "apply" });

    const edits = rels.flatMap((rel, i) =>
      [10, 150].map((k) => ({ path: rel, version: digest(texts[i]), before: `Paragraph ${k} of chapter ${i + 2}:`, after: `Paragraph ${k} of chapter ${i + 2} (revised):` })),
    );
    const proposed = await agent.call("manuscript_propose", { action: "propose", change: { reason: "The person asked", evidence: [], edits } });
    assert.ok(!proposed.isError, text(proposed));
    assert.ok(text(proposed).length < 3_000, `${text(proposed).length} characters`);
    const summary = JSON.parse(text(proposed));
    assert.match(summary.id, /^[\da-f-]{36}$/);
    assert.deepEqual([summary.status, summary.turn], ["proposed", job.id]);
    // Each file: the version a further edit names (the text as the turn has it), its two places, " (revised)" twice.
    assert.deepEqual(summary.files, rels.map((rel, i) => ({ path: rel, version: digest(revised[i]), edits: 2, chars: 20 })));
    // The change itself holds every file whole, before and after: more than twice the cut, which is what an agent used to be sent.
    const recorded = JSON.stringify(await s.call("manuscript.proposal", { projectId: s.project.id, changeId: summary.id }), null, 1);
    assert.ok(recorded.length > 2 * cut, `${recorded.length} characters`);

    // The texts, a file at a time.
    const one = await agent.call("manuscript_propose", { action: "proposal", changeId: summary.id, path: rels[0] });
    assert.ok(!one.isError && text(one).length < cut, `${text(one).length} characters`);
    assert.deepEqual(JSON.parse(text(one)).edits.map((e: any) => [e.path, e.before, e.after]), [[rels[0], texts[0], revised[0]]]);
    const preview = await agent.call("manuscript_propose", { action: "preview", changeId: summary.id, path: rels[1] });
    assert.deepEqual(JSON.parse(text(preview)), [{ path: rels[1], after: revised[1] }]);
    const untouched = await agent.call("manuscript_propose", { action: "proposal", changeId: summary.id, path: s.rel });
    assert.equal(untouched.isError, true);
    assert.match(text(untouched), new RegExp(`does not change ${s.rel}`));

    // Accepting is put to the person, who says yes: written, with each file's version as written.
    const off = s.engine.events.on((e: any) => {
      if (e.type === "assistant/changed" && e.ask) void s.call("assistant.answer", { askId: e.ask, yes: true });
    });
    const accepted = await agent.call("manuscript_accept", { action: "accept", changeId: summary.id });
    assert.ok(!accepted.isError, text(accepted));
    assert.ok(text(accepted).length < 3_000, `${text(accepted).length} characters`);
    const written = JSON.parse(text(accepted));
    assert.deepEqual([written.id, written.status, written.turn], [summary.id, "accepted", job.id]);
    assert.deepEqual(written.files.map((f: any) => f.version), revised.map((t) => digest(t)));
    for (const [i, rel] of rels.entries()) assert.equal(await fs.readFile(path.join(s.project.root, rel), "utf8"), revised[i]);

    // A file that changed before the acceptance: nothing is written, and the answer says why.
    const note = await agent.call("manuscript_propose", {
      action: "propose",
      change: { reason: "The person asked", evidence: [], edits: [{ path: "notes/plan.md", version: digest("- a plan\n"), before: "- a plan", after: "- a better plan" }] },
    });
    const noteId = JSON.parse(text(note)).id;
    await fs.writeFile(path.join(s.project.root, "notes/plan.md"), "- a plan, by hand\n");
    const conflict = JSON.parse(text(await agent.call("manuscript_accept", { action: "accept", changeId: noteId })));
    off();
    assert.deepEqual([conflict.id, conflict.status], [noteId, "conflict"]);
    assert.match(conflict.error, /The source changed: notes\/plan\.md/);
    assert.equal(await fs.readFile(path.join(s.project.root, "notes/plan.md"), "utf8"), "- a plan, by hand\n");
    const discarded = JSON.parse(text(await agent.call("manuscript_accept", { action: "discard", changeId: noteId })));
    assert.deepEqual([discarded.id, discarded.status], [noteId, "discarded"]);
    await s.call("assistant.closeOutside", { jobId: job.id });
  } finally {
    agent.stop();
    await s.close();
  }
});

/** Wait until the job is no longer running. */
async function ended(s: Awaited<ReturnType<typeof served>>, jobId: string) {
  let j = s.engine.assistant.job(jobId);
  for (let i = 0; i < 200 && j.state === "running"; i++) {
    await new Promise((r) => setTimeout(r, 25));
    j = s.engine.assistant.job(jobId);
  }
  return j;
}

test("an outside session with full access: allowed per project, never kept open until closed, accepts without an ask, and its changes are applied when it closes", async () => {
  const s = await served();
  const agent = outsideShim(s.dataDir, s.project.root);
  try {
    await agent.request("initialize", {});
    await assert.rejects(s.call("assistant.openOutside", { projectId: s.project.id, scope: "full" }), /Full access is not allowed in this project/);
    await s.call("assistant.setFullAccess", { projectId: s.project.id, allowed: true });
    await assert.rejects(s.call("assistant.openOutside", { projectId: s.project.id, scope: "full", until: "closed" }), /closes two hours after its last tool call/);
    const { job } = await s.call("assistant.openOutside", { projectId: s.project.id, scope: "full" });
    assert.equal(job.until, "idle");
    const propose = async (before: string, after: string) => {
      const chapter = JSON.parse(text(await agent.call("manuscript", { action: "chapter", path: s.rel })));
      const r = await agent.call("manuscript_propose", { action: "propose", change: { reason: "The person asked", evidence: [], edits: [{ path: s.rel, version: chapter.version, before, after }] } });
      assert.ok(!r.isError, text(r));
      return JSON.parse(text(r));
    };
    // An acceptance the agent asks for is not put to the person.
    const first = await propose("The houses stand on posts.", "The houses stand on wooden posts.");
    const accepted = await agent.call("manuscript_accept", { action: "accept", changeId: first.id });
    assert.ok(!accepted.isError, text(accepted));
    assert.deepEqual(await s.call("assistant.pending", { conversationId: job.conversationId }), []);
    assert.match(await fs.readFile(s.file, "utf8"), /wooden posts/);
    // A direct write to the chapter, past Scholay's tools, and a proposal left open: both are in the manuscript once the session closes.
    await fs.writeFile(s.file, (await fs.readFile(s.file, "utf8")).replace("A second paragraph.", "A second paragraph, written directly."));
    await new Promise((r) => setTimeout(r, 600));
    await propose("The houses stand on wooden posts.", "The houses stand on tall wooden posts.");
    await agent.call("session", { action: "close" });
    const j = await ended(s, job.id);
    assert.equal(j.state, "completed");
    assert.deepEqual(j.gate?.held, []);
    const now = await fs.readFile(s.file, "utf8");
    assert.match(now, /tall wooden posts/);
    assert.match(now, /written directly/);
    assert.deepEqual((await s.call("manuscript.record", { projectId: s.project.id })).waiting, []);
    const lines = await s.call("assistant.transcript", { conversationId: job.conversationId });
    assert.ok(lines.some((l: any) => l.kind === "system" && /Its changes were applied: the session had full access/.test(l.text)));
    assert.ok(lines.some((l: any) => l.kind === "system" && /^Kept as a version: manuscript\/chapters\/01-introduction\.md/.test(l.text)));
    assert.ok((await s.call("assistant.ledger", { jobId: job.id })).every((e: any) => e.decision === "allowed"));
  } finally {
    agent.stop();
    await s.close();
  }
});

test("a session kept open until closed: no idle end, its end fixed at opening, and the person or the agent still close it", async () => {
  const s = await served();
  const agent = outsideShim(s.dataDir, s.project.root);
  try {
    await agent.request("initialize", {});
    s.engine.assistant.outsideIdleMs = 100;
    s.engine.assistant.outsideMaxMs = 60 * 60_000;

    // The default says when it ends, and each call moves that end.
    const idle = (await s.call("assistant.openOutside", { projectId: s.project.id, scope: "read" })).job;
    const [shown] = await s.call("assistant.outsideSessions", { projectId: s.project.id });
    assert.equal(shown.until, "idle");
    assert.ok(shown.endsAt >= shown.openedAt + 100 && shown.endsAt <= Date.now() + 100, JSON.stringify({ ...shown, now: Date.now() }));
    await s.call("assistant.closeOutside", { jobId: idle.id });

    const { job, conversation } = await s.call("assistant.openOutside", { projectId: s.project.id, scope: "propose", until: "closed" });
    assert.equal(job.until, "closed");
    const [open] = await s.call("assistant.outsideSessions", { projectId: s.project.id });
    assert.equal(open.until, "closed");
    assert.equal(open.endsAt, open.openedAt + 60 * 60_000);
    const said = await s.call("assistant.transcript", { conversationId: conversation.id });
    assert.ok(said.some((l: any) => l.kind === "system" && /stays open until it is closed, for an hour at the most/.test(l.text)), JSON.stringify(said));

    // Long past the idle time, and after a call, it is still open, with the same end.
    await new Promise((r) => setTimeout(r, 400));
    const overview = await agent.call("manuscript", { action: "overview" });
    assert.ok(!overview.isError, text(overview));
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(s.engine.assistant.job(job.id).state, "running");
    const [still] = await s.call("assistant.outsideSessions", { projectId: s.project.id });
    assert.equal(still.endsAt, open.endsAt);
    assert.equal(JSON.parse(await fs.readFile(s.sessionsFile, "utf8")).sessions[0].jobId, job.id);

    // The person closes it: the token is gone from memory and from the shim's file.
    const closed = await s.call("assistant.closeOutside", { jobId: job.id });
    assert.equal(closed.state, "completed");
    assert.equal(closed.stopReason, "person");
    await assert.rejects(fs.stat(s.sessionsFile));
    assert.match(text(await agent.call("manuscript", { action: "overview" })), /No Scholay session is open/);

    // The agent closes another.
    const second = (await s.call("assistant.openOutside", { projectId: s.project.id, scope: "read", until: "closed" })).job;
    const closing = await agent.call("session", { action: "close" });
    assert.ok(!closing.isError, text(closing));
    const j = await ended(s, second.id);
    assert.equal(j.state, "completed");
    assert.equal(j.stopReason, "agent");
    await assert.rejects(fs.stat(s.sessionsFile));
    assert.equal(s.engine.projects.jobOf(s.project.id), null);
  } finally {
    agent.stop();
    await s.close();
  }
});

test("a session kept open until closed ends at its limit, however busy the agent is", async () => {
  const s = await served();
  const agent = outsideShim(s.dataDir, s.project.root);
  try {
    await agent.request("initialize", {});
    s.engine.assistant.outsideMaxMs = 500;
    const { job, conversation } = await s.call("assistant.openOutside", { projectId: s.project.id, scope: "read", until: "closed" });
    for (let i = 0; i < 3; i++) {
      await agent.call("manuscript", { action: "overview" });
      await new Promise((r) => setTimeout(r, 100));
    }
    const j = await ended(s, job.id);
    assert.equal(j.state, "completed");
    assert.equal(j.stopReason, "limit");
    await assert.rejects(fs.stat(s.sessionsFile));
    assert.deepEqual(await s.call("assistant.outsideSessions", { projectId: s.project.id }), []);
    const lines = await s.call("assistant.transcript", { conversationId: conversation.id });
    assert.ok(lines.some((l: any) => l.kind === "system" && /after it was opened, the longest a session kept open until closed lasts/.test(l.text)));
  } finally {
    agent.stop();
    await s.close();
  }
});

test("a session kept open until closed ends when the engine stops: its token file goes, and it is uncertain on the next start", async () => {
  const s = await served();
  const { job } = await s.call("assistant.openOutside", { projectId: s.project.id, scope: "read", until: "closed" });
  await fs.stat(s.sessionsFile);
  await s.server.close();
  s.engine.close();
  await assert.rejects(fs.stat(s.sessionsFile));
  const again = await Engine.open({ dataDir: s.dataDir, autoEdition: false });
  try {
    assert.equal(again.assistant.job(job.id).state, "uncertain");
    assert.deepEqual(again.assistant.outsideSessions(), []);
  } finally {
    again.close();
    await fs.rm(s.root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("an outside session the engine stopped during is uncertain on the next start, and a stale file is removed", async () => {
  const s = await served();
  const { job } = await s.call("assistant.openOutside", { projectId: s.project.id, scope: "read" });
  await fs.stat(s.sessionsFile);
  await s.server.close();
  s.engine.close();
  // As if the engine had been killed before it could remove the file.
  await fs.writeFile(s.sessionsFile, JSON.stringify({ sessions: [{ token: "stale" }] }));
  const again = await Engine.open({ dataDir: s.dataDir, autoEdition: false });
  try {
    await assert.rejects(fs.stat(s.sessionsFile));
    assert.equal(again.assistant.job(job.id).state, "uncertain");
  } finally {
    again.close();
    await fs.rm(s.root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("an ask says what the call will do, waits without counting as a no, and can be allowed for the rest of the session", async () => {
  const s = await served();
  const agent = outsideShim(s.dataDir, s.project.root);
  const before = process.env.SCHOLAY_ASK_MS;
  process.env.SCHOLAY_ASK_MS = "300";
  try {
    await agent.request("initialize", {});
    await fs.mkdir(path.join(s.project.root, "data"), { recursive: true });
    await fs.writeFile(path.join(s.project.root, "data/a.csv"), "x\n1\n");
    await fs.writeFile(path.join(s.project.root, "data/b.csv"), "y\n2\n");
    const { job, conversation } = await s.call("assistant.openOutside", { projectId: s.project.id, scope: "propose" });

    // Nobody answers in time: the agent hears that the request is still open, and nothing was done.
    const first = await agent.call("library_intake", { action: "import_files", paths: ["data/a.csv"] });
    assert.equal(first.isError, true);
    assert.match(text(first), /has not answered yet; nothing was done/);
    assert.equal(s.store.items().length, 0);
    const [open] = await s.call("assistant.pending", { conversationId: conversation.id });
    assert.equal(open.said.text, "Add files of this project to the library as new records");
    assert.deepEqual(open.said.items, ["data/a.csv"]);

    // The person answers later, for the rest of the session; the agent's same call takes that answer without a new ask.
    await s.call("assistant.answer", { askId: open.id, yes: true, always: true });
    assert.deepEqual(await s.call("assistant.pending", { conversationId: conversation.id }), []);
    const again = await agent.call("library_intake", { action: "import_files", paths: ["data/a.csv"] });
    assert.ok(!again.isError, text(again));
    // Another call of the same operation is not asked again.
    const other = await agent.call("library_intake", { action: "import_files", paths: ["data/b.csv"] });
    assert.ok(!other.isError, text(other));
    assert.equal(s.store.items().length, 2);
    const decisions = (await s.call("assistant.ledger", { jobId: job.id })).map((e: any) => e.decision);
    assert.deepEqual(decisions, ["waiting", "asked-yes", "asked-yes"]);
    await s.call("assistant.closeOutside", { jobId: job.id });
  } finally {
    if (before === undefined) delete process.env.SCHOLAY_ASK_MS;
    else process.env.SCHOLAY_ASK_MS = before;
    agent.stop();
    await s.close();
  }
});

test("every operation an agent can be asked about says, in the person's words, what it will do", async () => {
  const f = await engineFixture("scholay-asks-");
  try {
    const { agentTools } = await import("../../packages/engine/assistant/tools.ts");
    const asked = agentTools(f.engine.catalogue).flatMap((t) => Object.values(t.actions)).filter((op) => op.policy === "confirm");
    assert.ok(asked.length >= 7);
    assert.deepEqual(asked.filter((op) => !op.ask).map((op) => op.name), []);
  } finally {
    await f.close();
  }
});
