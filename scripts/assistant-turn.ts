/**
 * One assistant turn from the command line, on a trial data folder: the
 * engine opens with door 1, a conversation is started (or continued), the turn
 * is sent with its scope, the stream is printed as it arrives, and then the
 * job, its ledger and the gate. For trials on copies only.
 *
 *   npm run assistant:turn -- <data folder> <project name or id> <agent id> <read|propose|apply> <text>
 *   SCHOLAY_CONVERSATION=<id> to continue a conversation; SCHOLAY_ANSWER=yes|no to answer what a turn asks;
 *   SCHOLAY_TASK=<task id> to give the turn a task (peer-review, paper-writing, …);
 *   SCHOLAY_SAVE_AGENT='{"id":…,"name":…,"command":…}' to add or change an agent first.
 */
import { Engine, isLiveData } from "../packages/engine/engine.ts";
import { startServer } from "../packages/engine/doors/rpc/server.ts";
import type { TurnScope } from "../packages/core/assistant.ts";

const [dataDir, projectArg, agentId, scope, ...words] = process.argv.slice(2);
if (!dataDir || !projectArg || !agentId || !scope || !words.length) {
  console.error("usage: assistant-turn <data folder> <project> <agent> <read|propose|apply> <text>");
  process.exit(2);
}
if (isLiveData(dataDir)) throw new Error("This is the earlier app's live data; trials run on copies");

const engine = await Engine.open({ dataDir, autoExtract: false });
const server = await startServer(engine, { dataDir });
const ctx = { engine, host: { has: () => false, request: async () => null } as any, caller: "test" as const };
const call = (name: string, input: unknown) => engine.catalogue.call(name, input, ctx) as Promise<any>;

try {
  if (process.env.SCHOLAY_SAVE_AGENT) await call("assistant.saveAgent", JSON.parse(process.env.SCHOLAY_SAVE_AGENT));
  const project = engine.projects.list().find((p) => p.id === projectArg || p.name === projectArg) ?? engine.projects.list().find((p) => p.name.includes(projectArg));
  if (!project) throw new Error(`No project ${projectArg}`);
  const conversation = process.env.SCHOLAY_CONVERSATION
    ? engine.assistant.conversation(process.env.SCHOLAY_CONVERSATION)
    : await call("assistant.start", { projectId: project.id, agentId });
  console.log(`conversation ${conversation.id} · project ${project.name} · agent ${agentId} · scope ${scope}`);

  let chunk = "";
  const flush = () => {
    if (chunk) console.log(`  agent: ${chunk.replace(/\s+/g, " ").slice(0, 1200)}`);
    chunk = "";
  };
  engine.events.on((e: any) => {
    if (e.type === "assistant/changed" && e.ask) {
      const a = engine.assistant.pending(conversation.id).find((x) => x.id === e.ask);
      flush();
      console.log(`  ASK ${a?.tool}.${a?.action} (${a?.operation}) → answering ${process.env.SCHOLAY_ANSWER ?? "no"}`);
      void call("assistant.answer", { askId: e.ask, yes: process.env.SCHOLAY_ANSWER === "yes" });
    }
    if (e.type !== "assistant/line" || e.conversationId !== conversation.id) return;
    const l = e.line;
    if (l.kind === "update") {
      const u = l.update;
      if (u.sessionUpdate === "agent_message_chunk") chunk += u.content?.text ?? "";
      else if (u.sessionUpdate === "tool_call") {
        flush();
        console.log(`  tool: ${u.title} [${u.kind ?? ""}]`);
      } else if (u.sessionUpdate === "tool_call_update" && u.status === "failed") {
        flush();
        console.log(`  tool failed: ${u.toolCallId}`);
      }
    } else if (l.kind !== "user") {
      flush();
      console.log(`  ${l.kind}: ${l.text ?? `${l.title ?? l.method} ${l.path ?? ""} → ${l.decision}`}`);
    }
  });

  const job = await call("assistant.send", { conversationId: conversation.id, text: words.join(" "), scope: scope as TurnScope, ...(process.env.SCHOLAY_TASK ? { task: process.env.SCHOLAY_TASK } : {}) });
  let j = engine.assistant.job(job.id);
  while (["queued", "starting", "running"].includes(j.state)) {
    await new Promise((r) => setTimeout(r, 250));
    j = engine.assistant.job(job.id);
  }
  flush();
  console.log(`\njob ${j.id}: ${j.state}${j.stopReason ? ` (${j.stopReason})` : ""}${j.error ? ` — ${j.error}` : ""}`);
  console.log(`gate: held ${JSON.stringify(j.gate?.held ?? [])}, adopted ${j.gate?.adopted ?? "none"}`);
  console.log("ledger:");
  for (const e of engine.assistant.ledger(j.id))
    console.log(`  ${e.tool}.${e.action} → ${e.operation} · ${e.decision} · ${e.ok ? "ok" : `failed: ${e.error}`}${e.effects.length ? ` · ${e.effects.map((x) => `${x.kind} ${x.id}`).join(", ")}` : ""}`);
  console.log("agent settings:", JSON.stringify(engine.assistant.config(conversation.id).map((o) => [o.category, o.current])));
} finally {
  await server.close();
  engine.close();
}
