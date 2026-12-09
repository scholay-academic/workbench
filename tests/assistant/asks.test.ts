// What a person is asked before an agent's call runs (the catalogue's `ask`) is said from the call as it
// runs: the conversation's project filled in and the fields checked against the operation's schema, with
// their defaults. The agent's own fields are not enough: an ask that reads the project, such as an
// acceptance's, failed on them, and the person was asked without being told what the call would do.
// The ask names every file the call writes, a figure the proposal brings included; it is read once for a
// call however often the agent repeats it; and nothing is put to the person once the turn or session ended.
// Driven through the real shim, by an Assistant agent and by an outside agent.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { startServer } from "../../packages/engine/doors/rpc/server.ts";
import { digest } from "../../packages/engine/kernel/files.ts";
import { blankItem, engineFixture } from "../helpers.ts";

const standIn = fileURLToPath(new URL("./stand-in-agent.mjs", import.meta.url));
const shim = fileURLToPath(new URL("../../packages/engine/doors/mcp/shim.mjs", import.meta.url));

/** The acceptance's ask, as the catalogue says it. */
const accepting = "Write this proposal into the manuscript as a version: {title}";

/** An engine with door 1 open and a project with a chapter and a note, both recorded. */
async function served() {
  const f = await engineFixture("scholay-asks-");
  const dataDir = path.join(f.root, "data");
  const server = await startServer(f.engine, { dataDir });
  const project = await f.call("projects.create", { name: "Asks", folder: path.join(f.root, "projects", "Asks") });
  const chapter = "manuscript/chapters/01-introduction.md";
  const note = "notes/plan.md";
  const texts: Record<string, string> = { [chapter]: "# Introduction\n\nThe houses stand on posts.\n\nA second paragraph.\n", [note]: "- a plan\n" };
  await fs.mkdir(path.join(project.root, "notes"), { recursive: true });
  for (const [rel, text] of Object.entries(texts)) await fs.writeFile(path.join(project.root, rel), text);
  await f.call("manuscript.record", { projectId: project.id });
  /** The person's own proposal over both files, with a title, as the interface makes one. */
  const titled = () =>
    f.call("manuscript.propose", {
      projectId: project.id,
      change: {
        title: "Posts of teak",
        reason: "The person's own wording",
        evidence: [],
        edits: [
          { path: chapter, version: digest(texts[chapter]), before: "The houses stand on posts.", after: "The houses stand on teak posts." },
          { path: note, version: digest(texts[note]), before: "- a plan", after: "- a plan in teak" },
        ],
      },
    });
  const read = (rel: string) => fs.readFile(path.join(project.root, rel), "utf8");
  return {
    ...f,
    dataDir,
    project,
    chapter,
    note,
    texts,
    titled,
    read,
    close: async () => {
      await server.close();
      await f.close();
    },
  };
}
type Served = Awaited<ReturnType<typeof served>>;

/** The person in the panel: each ask read as the panel reads it (assistant.pending), then answered. */
function person(s: Served, yes: boolean) {
  const seen: any[] = [];
  const off = s.engine.events.on((e: any) => {
    if (e.type !== "assistant/changed" || !e.ask) return;
    void s.call("assistant.pending", { conversationId: e.conversationId }).then((open: any[]) => {
      seen.push(open.find((a) => a.id === e.ask));
      return s.call("assistant.answer", { askId: e.ask, yes });
    });
  });
  return { seen, off };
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

test("an Assistant agent's acceptance says the proposal's title and its files, and keeps the call as the agent made it", async () => {
  const s = await served();
  process.env.STAND_IN_MODE = "agent";
  const answers = person(s, true);
  try {
    await s.call("assistant.saveAgent", { id: "stand-in", name: "Stand-in", command: process.execPath, args: [standIn], askingMode: "read-only" });
    const conversation = await s.call("assistant.start", { projectId: s.project.id, agentId: "stand-in" });
    const titled = await s.titled();
    // In propose scope an acceptance is put to the person.
    const script = [{ tool: "manuscript_accept", args: { action: "accept", changeId: titled.id } }];
    const sent = await s.call("assistant.send", { conversationId: conversation.id, scope: "propose", text: `Accept it.\nSCRIPT: ${JSON.stringify(script)}` });
    let job = s.engine.assistant.job(sent.id);
    for (let i = 0; i < 400 && ["queued", "starting", "running"].includes(job.state); i++) {
      await new Promise((r) => setTimeout(r, 25));
      job = s.engine.assistant.job(sent.id);
    }
    assert.equal(job.state, "completed", job.error);

    assert.equal(answers.seen.length, 1);
    const [asked] = answers.seen;
    assert.equal(asked.operation, "manuscript.accept");
    assert.equal(asked.said?.text, accepting);
    assert.deepEqual(asked.said?.vars, { title: "Posts of teak" });
    assert.deepEqual(asked.said?.items, [s.chapter, s.note]);
    // The call as the agent made it: the panel finds the proposal by its changeId, and no project is filled in.
    assert.deepEqual(asked.input, { changeId: titled.id });

    assert.match(await s.read(s.chapter), /teak posts/);
    assert.equal(await s.read(s.note), "- a plan in teak\n");
    const ledger = await s.call("assistant.ledger", { jobId: job.id });
    assert.deepEqual(ledger.map((e: any) => [e.operation, e.decision, e.ok]), [["manuscript.accept", "asked-yes", true]]);
  } finally {
    answers.off();
    await s.close();
  }
});

test("an outside agent's acceptance says what it writes, from the session's project, whatever projectId the agent sends", async () => {
  const s = await served();
  const agent = outsideShim(s.dataDir, s.project.root);
  const answers = person(s, true);
  try {
    await agent.request("initialize", {});
    // An outside agent's acceptance is put to the person even in apply scope.
    const { job } = await s.call("assistant.openOutside", { projectId: s.project.id, scope: "apply" });

    // The person's proposal: its title and its two files.
    const titled = await s.titled();
    const first = await agent.call("manuscript_accept", { action: "accept", changeId: titled.id });
    assert.ok(!first.isError, text(first));
    assert.equal(JSON.parse(text(first)).status, "accepted");
    assert.equal(answers.seen[0]?.said?.text, accepting);
    assert.deepEqual(answers.seen[0]?.said?.vars, { title: "Posts of teak" });
    assert.deepEqual(answers.seen[0]?.said?.items, [s.chapter, s.note]);
    assert.deepEqual(answers.seen[0]?.input, { changeId: titled.id });

    // The agent's own proposal goes into the session's change set, which has no title or reason: the ask names it
    // by its id. A projectId the agent sends is neither the project the ask reads nor the one written.
    const version = JSON.parse(text(await agent.call("manuscript", { action: "chapter", path: s.chapter }))).version;
    const proposed = await agent.call("manuscript_propose", {
      action: "propose",
      change: { reason: "The person asked", evidence: [], edits: [{ path: s.chapter, version, before: "teak posts", after: "old teak posts" }] },
    });
    assert.ok(!proposed.isError, text(proposed));
    const own = JSON.parse(text(proposed)).id;
    const second = await agent.call("manuscript_accept", { action: "accept", changeId: own, projectId: "elsewhere" });
    assert.ok(!second.isError, text(second));
    assert.equal(answers.seen[1]?.said?.text, accepting);
    assert.deepEqual(answers.seen[1]?.said?.vars, { title: own });
    assert.deepEqual(answers.seen[1]?.said?.items, [s.chapter]);
    assert.deepEqual(answers.seen[1]?.input, { changeId: own, projectId: "elsewhere" });
    assert.match(await s.read(s.chapter), /old teak posts/);

    const ledger = await s.call("assistant.ledger", { jobId: job.id });
    assert.deepEqual(
      ledger.map((e: any) => [e.operation, e.decision, e.ok]),
      [
        ["manuscript.accept", "asked-yes", true],
        ["manuscript.chapter", "allowed", true],
        ["manuscript.propose", "allowed", true],
        ["manuscript.accept", "asked-yes", true],
      ],
    );
    await s.call("assistant.closeOutside", { jobId: job.id });
  } finally {
    answers.off();
    agent.stop();
    await s.close();
  }
});

test("an ask gets the fields' defaults: applying the citation check with cite alone says what it will do, then runs", async () => {
  const s = await served();
  const agent = outsideShim(s.dataDir, s.project.root);
  const answers = person(s, true);
  try {
    await agent.request("initialize", {});
    const { item } = await s.call("library.save", { item: blankItem("Houses on Posts", { form: "publication" }) });
    const { job } = await s.call("assistant.openOutside", { projectId: s.project.id, scope: "propose" });
    // consulted, toCite and release are left out; their schema gives each an empty list.
    const applied = await agent.call("scope_change", { action: "apply_check", cite: [item.id] });
    assert.ok(!applied.isError, text(applied));
    assert.equal(JSON.parse(text(applied)).cited, 1);
    assert.equal(answers.seen.length, 1);
    assert.equal(answers.seen[0]?.said?.text, "Apply choices from the citation check to this project's scope");
    assert.deepEqual(answers.seen[0]?.said?.items, ["cited: Houses on Posts"]);
    const role = s.store.linksOf(s.project.id).find((l: any) => l.itemId === item.id)?.role;
    assert.equal(role, "cited");
    const ledger = await s.call("assistant.ledger", { jobId: job.id });
    assert.deepEqual(ledger.map((e: any) => [e.operation, e.decision, e.ok]), [["citations.apply", "asked-yes", true]]);
    await s.call("assistant.closeOutside", { jobId: job.id });
  } finally {
    answers.off();
    agent.stop();
    await s.close();
  }
});

const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>\n';

test("an acceptance that brings a figure names the figure among what it writes, before anything is written", async () => {
  const s = await served();
  const agent = outsideShim(s.dataDir, s.project.root);
  const figure = "figures/plan.svg";
  const there = () => fs.stat(path.join(s.project.root, figure)).then(() => true, () => false);
  const seen: { ask: any; figureThere: boolean }[] = [];
  const off = s.engine.events.on((e: any) => {
    if (e.type !== "assistant/changed" || !e.ask) return;
    void s.call("assistant.pending", { conversationId: e.conversationId }).then(async (open: any[]) => {
      seen.push({ ask: open.find((a) => a.id === e.ask), figureThere: await there() });
      return s.call("assistant.answer", { askId: e.ask, yes: true });
    });
  });
  try {
    await agent.request("initialize", {});
    const { job } = await s.call("assistant.openOutside", { projectId: s.project.id, scope: "apply" });
    // The figure comes from a candidate of the project, and the paragraph that shows it comes with it.
    const made = await agent.call("artefacts", { action: "create", title: "Plan", files: [{ name: "plan.svg", content: svg }] });
    assert.ok(!made.isError, text(made));
    const folder = JSON.parse(text(made)).folder;
    const proposed = await agent.call("manuscript_propose", {
      action: "propose",
      change: {
        title: "Plan figure",
        reason: "Show the plan",
        evidence: [],
        edits: [{ path: s.chapter, version: digest(s.texts[s.chapter]), before: "The houses stand on posts.", after: "The houses stand on posts (figure 1).\n\n![Plan](../../figures/plan.svg)" }],
        files: [{ path: figure, candidate: folder, file: "plan.svg" }],
      },
    });
    assert.ok(!proposed.isError, text(proposed));
    const changeId = JSON.parse(text(proposed)).id;
    const accepted = await agent.call("manuscript_accept", { action: "accept", changeId });
    assert.ok(!accepted.isError, text(accepted));

    // Asked before anything was written: the chapter and the figure.
    assert.equal(seen.length, 1);
    assert.equal(seen[0].figureThere, false);
    assert.equal(seen[0].ask.said.text, accepting);
    assert.deepEqual(seen[0].ask.said.vars, { title: "Plan figure" });
    assert.deepEqual(seen[0].ask.said.items, [s.chapter, figure]);
    // What the panel's card reads to draw, beside the difference, each file the proposal brings and where from.
    const change = await s.call("manuscript.proposal", { projectId: s.project.id, changeId });
    assert.deepEqual(change.files.map((f: any) => [f.path, f.candidate, f.file]), [[figure, folder, "plan.svg"]]);
    // Allowed: both written.
    assert.equal(await s.read(figure), svg);
    assert.match(await s.read(s.chapter), /\(figure 1\)/);
    await s.call("assistant.closeOutside", { jobId: job.id });
  } finally {
    off();
    agent.stop();
    await s.close();
  }
});

test("a call whose ask cannot be said is still put to the person, with the general text: fields that fail the schema, a proposal that is not there", async () => {
  const s = await served();
  const agent = outsideShim(s.dataDir, s.project.root);
  const answers = person(s, true);
  try {
    await agent.request("initialize", {});
    const { job } = await s.call("assistant.openOutside", { projectId: s.project.id, scope: "propose" });
    const unnamed = await agent.call("manuscript_accept", { action: "accept" });
    assert.equal(unnamed.isError, true);
    assert.match(text(unnamed), /changeId/);
    // A well-formed id that names no proposal: the ask's read fails, and so does the call once allowed.
    const absent = "00000000-0000-4000-8000-000000000000";
    const missing = await agent.call("manuscript_accept", { action: "accept", changeId: absent });
    assert.equal(missing.isError, true);
    // The panel then says which operation asks, and shows the fields as the agent sent them.
    assert.deepEqual(
      answers.seen.map((a) => [a.operation, a.said, a.input]),
      [
        ["manuscript.accept", undefined, {}],
        ["manuscript.accept", undefined, { changeId: absent }],
      ],
    );
    const ledger = await s.call("assistant.ledger", { jobId: job.id });
    assert.deepEqual(ledger.map((e: any) => [e.operation, e.decision, e.ok]), [
      ["manuscript.accept", "asked-yes", false],
      ["manuscript.accept", "asked-yes", false],
    ]);
    await s.call("assistant.closeOutside", { jobId: job.id });
  } finally {
    answers.off();
    agent.stop();
    await s.close();
  }
});

test("a session closed while its ask is read puts nothing to the person, and the agent hears so", { timeout: 30_000 }, async () => {
  const s = await served();
  const agent = outsideShim(s.dataDir, s.project.root);
  const answers = person(s, true);
  const manuscripts = s.engine.manuscripts;
  const proposal = manuscripts.proposal.bind(manuscripts);
  try {
    await agent.request("initialize", {});
    const titled = await s.titled();
    const { job, conversation } = await s.call("assistant.openOutside", { projectId: s.project.id, scope: "propose" });
    // The ask's read of the proposal is held until the session is closed.
    let reading!: () => void;
    const read = new Promise<void>((r) => (reading = r));
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    manuscripts.proposal = async (...args: Parameters<typeof proposal>) => {
      if (args[1] === titled.id) {
        reading();
        await held;
      }
      return proposal(...args);
    };
    const call = agent.call("manuscript_accept", { action: "accept", changeId: titled.id });
    await read;
    await s.call("assistant.closeOutside", { jobId: job.id });
    release();
    const r = await call;
    assert.equal(r.isError, true);
    assert.match(text(r), /closed before the person was asked; nothing was done/);
    assert.equal(answers.seen.length, 0);
    assert.deepEqual(await s.call("assistant.pending", { conversationId: conversation.id }), []);
    assert.doesNotMatch(await s.read(s.chapter), /teak/);
    const last = (await s.call("assistant.ledger", { jobId: job.id })).at(-1);
    assert.deepEqual([last.operation, last.decision, last.ok, last.error], ["manuscript.accept", "refused", false, "the turn or session ended before the person was asked"]);
  } finally {
    delete (manuscripts as any).proposal;
    answers.off();
    agent.stop();
    await s.close();
  }
});

test("the same call again waits on the open ask, whose text is read once", async () => {
  const s = await served();
  const agent = outsideShim(s.dataDir, s.project.root);
  const before = process.env.SCHOLAY_ASK_MS;
  process.env.SCHOLAY_ASK_MS = "300";
  const manuscripts = s.engine.manuscripts;
  const proposal = manuscripts.proposal.bind(manuscripts);
  try {
    await agent.request("initialize", {});
    const titled = await s.titled();
    let reads = 0;
    manuscripts.proposal = async (...args: Parameters<typeof proposal>) => {
      if (args[1] === titled.id) reads++;
      return proposal(...args);
    };
    const { job, conversation } = await s.call("assistant.openOutside", { projectId: s.project.id, scope: "propose" });
    // Nobody answers in time, twice: the second call waits on the same ask.
    for (let i = 0; i < 2; i++) assert.match(text(await agent.call("manuscript_accept", { action: "accept", changeId: titled.id })), /has not answered yet/);
    const open = await s.call("assistant.pending", { conversationId: conversation.id });
    assert.equal(open.length, 1);
    assert.deepEqual(open[0].said.vars, { title: "Posts of teak" });
    assert.equal(reads, 1);
    // Answered later: the next same call takes the answer, and nothing is read again.
    await s.call("assistant.answer", { askId: open[0].id, yes: true });
    const taken = await agent.call("manuscript_accept", { action: "accept", changeId: titled.id });
    assert.ok(!taken.isError, text(taken));
    assert.equal(reads, 1);
    assert.match(await s.read(s.chapter), /teak posts/);
    const decisions = (await s.call("assistant.ledger", { jobId: job.id })).map((e: any) => e.decision);
    assert.deepEqual(decisions, ["waiting", "waiting", "asked-yes"]);
    await s.call("assistant.closeOutside", { jobId: job.id });
  } finally {
    if (before === undefined) delete process.env.SCHOLAY_ASK_MS;
    else process.env.SCHOLAY_ASK_MS = before;
    delete (manuscripts as any).proposal;
    agent.stop();
    await s.close();
  }
});
