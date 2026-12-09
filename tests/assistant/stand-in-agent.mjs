#!/usr/bin/env node
// A stand-in ACP agent for the tests. It uses no model: the user's text holds
// a script (a JSON array after "SCRIPT:"), and the agent follows it. It starts
// the MCP server it is given, as a real agent does, and in its "read-only"
// mode it asks before every tool call and every write of its own, as Codex does.
// It proves the doors and the policy, never a capability: real turns are run
// with real agents.
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { spawn } from "node:child_process";

const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
let nextId = 1000;
const waiting = new Map();
const ask = (method, params) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    waiting.set(id, { resolve, reject });
    send({ id, method, params });
  });

const sessions = new Map();
let mode = "agent";
let model = "stand-in-1";
let cancelled = false;
let authenticated = false;

function mcp(server) {
  const env = { ...process.env };
  for (const e of server.env ?? []) env[e.name] = e.value;
  const child = spawn(server.command, server.args, { stdio: ["pipe", "pipe", "inherit"], env });
  const pending = new Map();
  let id = 1;
  readline.createInterface({ input: child.stdout }).on("line", (line) => {
    const m = JSON.parse(line);
    pending.get(m.id)?.(m);
    pending.delete(m.id);
  });
  const call = (method, params) =>
    new Promise((resolve) => {
      const i = id++;
      pending.set(i, resolve);
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: i, method, params }) + "\n");
    });
  return { call, stop: () => child.kill() };
}

const say = (sessionId, text) =>
  send({ method: "session/update", params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } });

/** "$2.id" is field id of step 2's result; "$0.anchors.1.text" goes deeper. */
function resolve(value, results) {
  if (typeof value === "string" && /^\$\d+(\.|$)/.test(value)) {
    const [n, ...keys] = value.slice(1).split(".");
    return keys.reduce((o, k) => (o == null ? o : o[k]), results[Number(n)]);
  }
  if (Array.isArray(value)) return value.map((v) => resolve(v, results));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolve(v, results)]));
  return value;
}

/** A permission request, as an agent in read-only mode sends one. True when allowed. */
async function permitted(sessionId, toolCallId, title, kind, locations) {
  if (mode !== "read-only") return true;
  const r = await ask("session/request_permission", {
    sessionId,
    toolCall: { toolCallId, title, kind, ...(locations ? { locations } : {}) },
    options: [
      { optionId: "yes", name: "Allow", kind: "allow_once" },
      { optionId: "no", name: "Reject", kind: "reject_once" },
    ],
  });
  return r?.outcome?.outcome === "selected" && r.outcome.optionId === "yes";
}

async function turn(s, script, blocks) {
  const results = [];
  let server = null;
  let n = 0;
  for (const raw of script) {
    if (cancelled) return "cancelled";
    const step = resolve(raw, results);
    const toolCallId = `call-${n++}`;
    if (step.say) {
      say(s.id, step.say);
      results.push(null);
    } else if (step.giveUp) {
      // An agent that ends its turn as cancelled once a call was refused, though nobody asked it to stop.
      if (results.some((r) => r?.refusedPermission || r?.written === false)) return "cancelled";
      results.push(null);
    } else if (step.tool) {
      // `dispatch`: the agent reaches an MCP tool through one tool of its own, `use_tool`, which its adapter states
      // in the metadata; the tool meant is in the input, and the permission request carries the id and a bare title.
      const title = step.dispatch ? "use_tool" : `mcp.scholay.${step.tool}`;
      const dispatch = step.dispatch ? { rawInput: { tool_name: `scholay__${step.tool}`, tool_input: step.args ?? {} }, _meta: { "some.adapter/tool": { version: 1, name: "use_tool", kind: "use_tool" } } } : {};
      send({ method: "session/update", params: { sessionId: s.id, update: { sessionUpdate: "tool_call", toolCallId, title, kind: "execute", status: "in_progress", ...dispatch } } });
      if (!(await permitted(s.id, toolCallId, step.dispatch ? `scholay__${step.tool}` : title, "execute"))) {
        results.push({ refusedPermission: true });
        say(s.id, `[${step.tool}] permission refused`);
        continue;
      }
      if (!server) {
        server = mcp(s.mcpServers[0]);
        await server.call("initialize", { protocolVersion: "2025-06-18", clientInfo: { name: "stand-in", version: "0" }, capabilities: {} });
        await server.call("tools/list", {});
      }
      const r = await server.call("tools/call", { name: step.tool, arguments: step.args ?? {} });
      const text = r.result?.content?.[0]?.text ?? "";
      let value;
      try {
        value = JSON.parse(text);
      } catch {
        value = text;
      }
      results.push(r.result?.isError ? { error: text } : value);
      send({ method: "session/update", params: { sessionId: s.id, update: { sessionUpdate: "tool_call_update", toolCallId, status: r.result?.isError ? "failed" : "completed" } } });
      say(s.id, `[${step.tool}.${step.args?.action}] ${r.result?.isError ? "error: " : ""}${text.slice(0, 300)}`);
    } else if (step.write) {
      // A write of its own, through its own shell: asked in read-only mode, done straight away otherwise.
      // An edit tool names the file it writes (its locations), as an agent's adapter does; a shell command does not.
      const title = step.named ? `Edit ${step.write}` : `printf ... > ${step.write}`;
      const locations = step.named ? [{ path: path.join(s.cwd, step.write) }] : undefined;
      send({ method: "session/update", params: { sessionId: s.id, update: { sessionUpdate: "tool_call", toolCallId, title, kind: "edit", status: "in_progress", ...(locations ? { locations } : {}) } } });
      if (step.noAsk || (await permitted(s.id, toolCallId, title, "edit", locations))) {
        fs.writeFileSync(path.join(s.cwd, step.write), step.content);
        results.push({ written: true });
      } else results.push({ written: false });
    } else if (step.fsWrite) {
      try {
        await ask("fs/write_text_file", { sessionId: s.id, path: path.join(s.cwd, step.fsWrite), content: step.content });
        results.push({ written: true });
      } catch (e) {
        results.push({ written: false, error: e.message });
      }
    } else if (step.fsRead) {
      try {
        results.push(await ask("fs/read_text_file", { sessionId: s.id, path: path.isAbsolute(step.fsRead) ? step.fsRead : path.join(s.cwd, step.fsRead) }));
      } catch (e) {
        results.push({ error: e.message });
      }
    } else if (step.blocks) {
      // What the prompt carried besides text: links to files, and images.
      results.push(blocks.filter((b) => b.type !== "text").map((b) => ({ type: b.type, name: b.name, mimeType: b.mimeType, bytes: b.data ? Buffer.from(b.data, "base64").length : undefined })));
    } else if (step.prompt) {
      // The text the turn opened with: Scholay's instructions, then the user's words.
      results.push(blocks.filter((b) => b.type === "text").map((b) => b.text));
    } else if (step.update) {
      // A session update as an agent's adapter sends it, sent as it is.
      send({ method: "session/update", params: { sessionId: s.id, update: step.update } });
      results.push(null);
    } else if (step.sleep) {
      await new Promise((r) => setTimeout(r, step.sleep));
      results.push(null);
    } else if (step.exit) {
      process.exit(3);
    }
  }
  server?.stop();
  say(s.id, `RESULTS: ${JSON.stringify(results)}`);
  return "end_turn";
}

readline.createInterface({ input: process.stdin }).on("line", async (line) => {
  const m = JSON.parse(line);
  if (m.id !== undefined && !m.method) {
    const w = waiting.get(m.id);
    waiting.delete(m.id);
    return m.error ? w?.reject(new Error(m.error.message)) : w?.resolve(m.result);
  }
  const { id, method, params } = m;
  const options = () => [
    { id: "mode", name: "Mode", category: "mode", type: "select", currentValue: mode, options: [{ value: "read-only" }, { value: "agent" }] },
    { id: "model", name: "Model", category: "model", type: "select", currentValue: model, options: [{ value: "stand-in-1", name: "Stand-in 1" }, { value: "stand-in-2", name: "Stand-in 2" }] },
  ];
  // With STAND_IN_AUTH, it keeps a login of its own (as Cursor does) and gives no session until that login is taken up.
  const auth = process.env.STAND_IN_AUTH;
  if (method === "initialize")
    return send({ id, result: { protocolVersion: 1, agentInfo: { name: "stand-in", version: "0" }, agentCapabilities: { loadSession: false, promptCapabilities: { image: process.env.STAND_IN_IMAGES !== "0" } }, authMethods: auth ? [{ id: auth, name: "Kept login" }] : [] } });
  if (method === "authenticate") {
    if (params.methodId !== auth) return send({ id, error: { code: -32602, message: "No such method" } });
    authenticated = true;
    return send({ id, result: {} });
  }
  if (method === "session/new" && auth && !authenticated) return send({ id, error: { code: -32000, message: "Authentication required" } });
  if (method === "session/new") {
    const s = { id: `stand-in-${sessions.size + 1}`, cwd: params.cwd, mcpServers: params.mcpServers };
    sessions.set(s.id, s);
    mode = process.env.STAND_IN_MODE ?? "agent";
    return send({ id, result: { sessionId: s.id, configOptions: options() } });
  }
  if (method === "session/set_config_option") {
    if (params.configId === "mode") mode = params.value;
    if (params.configId === "model") model = params.value;
    return send({ id, result: { configOptions: options() } });
  }
  if (method === "session/cancel") {
    cancelled = true;
    return;
  }
  if (method === "session/prompt") {
    cancelled = false;
    const s = sessions.get(params.sessionId);
    const text = params.prompt.map((b) => b.text ?? "").join("\n");
    const at = text.indexOf("SCRIPT:");
    const script = at >= 0 ? JSON.parse(text.slice(at + 7).trim()) : [{ say: "Nothing to do." }];
    try {
      const stopReason = await turn(s, script, params.prompt);
      return send({ id, result: { stopReason } });
    } catch (e) {
      return send({ id, error: { code: -32000, message: String(e?.message ?? e) } });
    }
  }
  if (id !== undefined) send({ id, error: { code: -32601, message: `Method not found: ${method}` } });
});
