// What waits on the person, and the project's last outside session (waiting-marks-and-session-reopening.md).
// An ask or a question an agent waits on is listed for every shell with the sentence to show, in one project
// or in all, counted in the project's summary, and gone once it is answered or its session ends. The last
// outside session says the scope and the end the person chose and what ended it, so the next one can be
// opened as it was. Driven through door 1's operations and the real shim.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { startServer } from "../../packages/engine/doors/rpc/server.ts";
import { Engine } from "../../packages/engine/engine.ts";
import { digest } from "../../packages/engine/kernel/files.ts";
import { engineFixture, scriptedHost } from "../helpers.ts";

const shim = fileURLToPath(new URL("../../packages/engine/doors/mcp/shim.mjs", import.meta.url));
const accepting = "Write this proposal into the manuscript as a version: {title}";
const chapter = "manuscript/chapters/01-introduction.md";
const body = "# Introduction\n\nThe houses stand on posts.\n";

/** An engine with door 1 open and two projects, the first with a recorded chapter. */
async function served() {
  const f = await engineFixture("scholay-waiting-");
  const dataDir = path.join(f.root, "data");
  const server = await startServer(f.engine, { dataDir });
  const project = await f.call("projects.create", { name: "Waiting", folder: path.join(f.root, "projects", "Waiting") });
  const other = await f.call("projects.create", { name: "Other", folder: path.join(f.root, "projects", "Other") });
  await fs.writeFile(path.join(project.root, chapter), body);
  await f.call("manuscript.record", { projectId: project.id });
  return { ...f, dataDir, server, project, other };
}

/** The shim as an outside agent starts it: no port, no token, in a folder. */
function outsideShim(dataDir: string, cwd: string) {
  const env: NodeJS.ProcessEnv = { ...process.env, SCHOLAY_DATA_DIR: dataDir };
  delete env.SCHOLAY_AGENT_TOKEN;
  delete env.SCHOLAY_ENGINE_PORT;
  delete env.SCHOLAY_PROJECT_DIR;
  const child: ChildProcess = spawn(process.execPath, [shim], { cwd, env, stdio: ["pipe", "pipe", "inherit"] });
  const waiting = new Map<number, (m: any) => void>();
  readline.createInterface({ input: child.stdout! }).on("line", (l) => {
    const m = JSON.parse(l);
    if (m.id !== undefined && waiting.has(m.id)) {
      waiting.get(m.id)!(m);
      waiting.delete(m.id);
    }
  });
  let id = 1;
  const request = (method: string, params: unknown = {}) =>
    new Promise<any>((resolve) => {
      const n = id++;
      waiting.set(n, resolve);
      child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id: n, method, params }) + "\n");
    });
  const call = async (name: string, args: Record<string, unknown>) => (await request("tools/call", { name, arguments: args })).result;
  return { request, call, stop: () => child.kill() };
}
const text = (r: any) => r.content.map((c: any) => c.text).join("\n");

/** Wait until a job has left the running state. */
async function ended(engine: Engine, jobId: string) {
  for (let i = 0; i < 200 && engine.assistant.job(jobId).state === "running"; i++) await new Promise((r) => setTimeout(r, 25));
  return engine.assistant.job(jobId);
}

test("an ask and a question an agent waits on are listed with their sentences, by project, and go when answered or when the session ends", { timeout: 30_000 }, async () => {
  const before = process.env.SCHOLAY_ASK_MS;
  process.env.SCHOLAY_ASK_MS = "200";
  const s = await served();
  const agent = outsideShim(s.dataDir, s.project.root);
  const events: any[] = [];
  const off = s.engine.events.on((e: any) => e.type === "assistant/changed" && events.push(e));
  try {
    await agent.request("initialize", {});
    assert.deepEqual(await s.call("assistant.waiting", {}), []);
    assert.equal((await s.call("project.summary", { projectId: s.project.id })).waiting, 0);

    const { job, conversation } = await s.call("assistant.openOutside", { projectId: s.project.id, scope: "propose" });
    const proposal = await s.call("manuscript.propose", {
      projectId: s.project.id,
      change: { title: "Posts of teak", reason: "The person's own wording", evidence: [], edits: [{ path: chapter, version: digest(body), before: "on posts", after: "on teak posts" }] },
    });

    // The agent's acceptance is put to the person; the agent stops waiting, the ask stays.
    const first = await agent.call("manuscript_accept", { action: "accept", changeId: proposal.id });
    assert.match(text(first), /not answered yet/);
    const all = await s.call("assistant.waiting", {});
    assert.equal(all.length, 1);
    assert.equal(all[0].kind, "ask");
    assert.equal(all[0].projectId, s.project.id);
    assert.equal(all[0].conversationId, conversation.id);
    assert.equal(all[0].jobId, job.id);
    assert.equal(all[0].said.text, accepting);
    assert.deepEqual(all[0].said.vars, { title: "Posts of teak" });
    assert.equal(all[0].operation, "manuscript.accept");
    // The event that says an ask was put names it, without a job: what the status bar listens for.
    assert.ok(events.some((e) => e.ask === all[0].id && !e.jobId));
    // By project: this one has it, the other has nothing.
    assert.equal((await s.call("assistant.waiting", { projectId: s.project.id })).length, 1);
    assert.deepEqual(await s.call("assistant.waiting", { projectId: s.other.id }), []);
    assert.equal((await s.call("project.summary", { projectId: s.project.id })).waiting, 1);
    assert.equal((await s.call("project.summary", { projectId: s.other.id })).waiting, 0);

    // A question the agent puts joins it, after the ask: oldest first.
    const asked = await s.engine.assistant.question(conversation.id, { question: "Which house comes first?" }, 20);
    assert.equal(asked.pending, true);
    const both = await s.call("assistant.waiting", {});
    assert.deepEqual(both.map((w: any) => w.kind), ["ask", "question"]);
    assert.equal(both[1].question, "Which house comes first?");
    assert.equal(both[1].id, asked.questionId);
    assert.equal((await s.call("project.summary", { projectId: s.project.id })).waiting, 2);

    // Answered after the agent stopped waiting: the ask is no longer waiting on the person, and an event says so.
    const seen = events.length;
    await s.call("assistant.answer", { askId: all[0].id, yes: true });
    assert.deepEqual((await s.call("assistant.waiting", {})).map((w: any) => w.kind), ["question"]);
    assert.ok(events.slice(seen).some((e) => e.conversationId === conversation.id && !e.jobId));

    // The session closes with the question open: nothing waits any more.
    await s.call("assistant.closeOutside", { jobId: job.id });
    assert.deepEqual(await s.call("assistant.waiting", {}), []);
    assert.equal((await s.call("project.summary", { projectId: s.project.id })).waiting, 0);
  } finally {
    off();
    agent.stop();
    await s.server.close();
    await s.close();
    if (before === undefined) delete process.env.SCHOLAY_ASK_MS;
    else process.env.SCHOLAY_ASK_MS = before;
  }
});

test("the last outside session says its scope, the end the person chose and what ended it: the person, the agent, the idle end, the limit", { timeout: 30_000 }, async () => {
  const s = await served();
  const agent = outsideShim(s.dataDir, s.project.root);
  const last = () => s.call("assistant.lastOutside", { projectId: s.project.id });
  try {
    await agent.request("initialize", {});
    // A project that never had one.
    assert.equal(await last(), null);

    // Open: nothing ended it yet.
    const first = (await s.call("assistant.openOutside", { projectId: s.project.id, scope: "propose", until: "closed" })).job;
    let l = await last();
    assert.deepEqual([l.jobId, l.scope, l.until, l.open, l.endedBy, l.endedAt, l.held], [first.id, "propose", "closed", true, null, null, 0]);

    // The person closes it.
    await s.call("assistant.closeOutside", { jobId: first.id });
    l = await last();
    assert.deepEqual([l.jobId, l.scope, l.until, l.open, l.endedBy], [first.id, "propose", "closed", false, "person"]);
    assert.ok(l.endedAt >= first.startedAt);
    // Another project is not told of it.
    assert.equal(await s.call("assistant.lastOutside", { projectId: s.other.id }), null);

    // The agent closes its own.
    const second = (await s.call("assistant.openOutside", { projectId: s.project.id, scope: "read" })).job;
    const closed = await agent.call("session", { action: "close" });
    assert.ok(!closed.isError, text(closed));
    await ended(s.engine, second.id);
    l = await last();
    assert.deepEqual([l.jobId, l.scope, l.until, l.endedBy], [second.id, "read", "idle", "agent"]);

    // A quiet session ends by itself.
    s.engine.assistant.outsideIdleMs = 100;
    const third = (await s.call("assistant.openOutside", { projectId: s.project.id, scope: "apply" })).job;
    await new Promise((r) => setTimeout(r, 400));
    await ended(s.engine, third.id);
    l = await last();
    assert.deepEqual([l.jobId, l.scope, l.until, l.endedBy], [third.id, "apply", "idle", "expired"]);

    // One kept open until closed ends at its limit.
    s.engine.assistant.outsideMaxMs = 100;
    const fourth = (await s.call("assistant.openOutside", { projectId: s.project.id, scope: "propose", until: "closed" })).job;
    await new Promise((r) => setTimeout(r, 400));
    await ended(s.engine, fourth.id);
    l = await last();
    assert.deepEqual([l.jobId, l.scope, l.until, l.endedBy], [fourth.id, "propose", "closed", "limit"]);
  } finally {
    agent.stop();
    await s.server.close();
    await s.close();
  }
});

test("a session the engine's stop cut off is named as such on the next start, stays so once it is ended, and the next opens as it was", async () => {
  const s = await served();
  const { job } = await s.call("assistant.openOutside", { projectId: s.project.id, scope: "propose", until: "closed" });
  await s.server.close();
  s.engine.close();
  const again = await Engine.open({ dataDir: s.dataDir, autoEdition: false });
  const door = await startServer(again, { dataDir: s.dataDir });
  try {
    let l = (await again.assistant.lastOutside(s.project.id))!;
    assert.deepEqual([l.jobId, l.scope, l.until, l.open, l.state, l.endedBy, l.held], [job.id, "propose", "closed", false, "uncertain", "engine", 0]);
    // No other session opens while it stands, and the refusal says why; ended by the person, it is still what the engine's stop ended.
    assert.deepEqual(await again.catalogue.call("assistant.uncertain", { projectId: s.project.id }, { engine: again, host: scriptedHost().host, caller: "test" }), [{ jobId: job.id, conversationId: l.conversationId, kind: "outside" }]);
    await assert.rejects(again.assistant.openOutside(s.project.id, l.scope, l.until), /is uncertain: the engine or its agent stopped during it\. End it in the Assistant panel/);
    again.assistant.settle(job.id);
    assert.deepEqual(again.assistant.uncertain(s.project.id), []);
    l = (await again.assistant.lastOutside(s.project.id))!;
    assert.deepEqual([l.jobId, l.state, l.endedBy], [job.id, "interrupted", "engine"]);
    // Opened again as before: the same scope and the same end.
    const next = (await again.assistant.openOutside(s.project.id, l.scope, l.until)).job;
    l = (await again.assistant.lastOutside(s.project.id))!;
    assert.deepEqual([l.jobId, l.scope, l.until, l.open], [next.id, "propose", "closed", true]);
  } finally {
    await door.close();
    again.close();
    await fs.rm(s.root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});
