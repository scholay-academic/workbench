#!/usr/bin/env node
// Door 3 (plan, 4.5): Scholay's tools, as an MCP server over stdio that an
// agent starts. It holds no data and opens no database: it connects back to
// the engine with a token bound to one conversation and forwards each call.
// Plain JavaScript with no dependency, so any Node can run it as it is.
//
// Started by the engine for an Assistant turn, it is given the port and the
// token in its environment. Started by an agent the engine did not start (an
// outside agent, docs/design/outside-agent-sessions.md), it has neither: it
// reads the port from the engine's lock and the token of the session the
// person opened for the agent's folder from `outside-sessions.json`, both in
// the data folder. It never reads the engine's own token.
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";

const given = process.env.SCHOLAY_AGENT_TOKEN;
const outside = given === undefined;
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");

/**
 * The data folder, as the engine finds it. This file is copied as it is and imports nothing of Scholay's, so the
 * rule of core/platform.ts (dataDirOf) is written out again here; tests/core/platform.test.ts holds the two together.
 */
function dataDirOf(system, home, env) {
  const abs = (v) => (v && (system === "win32" ? /^[A-Za-z]:[\\/]|^\\\\/.test(v) : v.startsWith("/")) ? v : null);
  const j = (...parts) => parts.join(system === "win32" ? "\\" : "/");
  if (env.SCHOLAY_DATA_DIR) return env.SCHOLAY_DATA_DIR;
  if (system === "darwin") return j(home, "Library", "Application Support", "Scholay Workbench");
  if (system === "win32") return j(abs(env.APPDATA) ?? j(home, "AppData", "Roaming"), "Scholay Workbench");
  return j(abs(env.XDG_DATA_HOME) ?? j(home, ".local", "share"), "scholay-workbench");
}
const dataDir = dataDirOf(process.platform === "darwin" || process.platform === "win32" ? process.platform : "linux", os.homedir(), process.env);
const real = (p) => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
};
/** The agent's folder: where it was started, unless named. */
const folder = real(process.env.SCHOLAY_PROJECT_DIR || process.cwd());
const inside = (root, p) => {
  const rel = path.relative(real(root), p);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};
/**
 * A file of the engine's, or null. On Windows the engine replacing the file by rename can make it look absent
 * (ENOENT) or refused (EPERM) for a moment (docs/design/replacing-files.md; packages/engine/kernel/files.ts, "Reading a file while it is
 * replaced"); this process cannot see the engine's replaces, so such a failure is tried again a few times, for
 * up to about 40 ms, before the file counts as absent. Only a missing session or engine waits that long. On every
 * system the engine creates its lock and then fills it (on Windows closing its access list in between), so a file
 * that does not parse is read again too, for up to about a second, before it counts as absent.
 */
const readJson = (file) => {
  for (let attempt = 0, unparsed = 0; ; attempt++) {
    let text;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch (e) {
      if (process.platform !== "win32" || attempt >= 4 || !["ENOENT", "EPERM", "EACCES", "EBUSY"].includes(e?.code)) return null;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 4 * (attempt + 1));
      continue;
    }
    try {
      return JSON.parse(text);
    } catch {
      if (++unparsed > 40) return null;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
};

/** Where to connect, and as what: the engine's port and the session's token, or null for a list-only connection. */
function target() {
  if (!outside) return { port: Number(process.env.SCHOLAY_ENGINE_PORT), token: given };
  const lock = readJson(path.join(dataDir, "engine.lock"));
  const port = Number(lock?.port);
  if (!port) return null;
  const sessions = readJson(path.join(dataDir, "outside-sessions.json"))?.sessions ?? [];
  const mine = sessions.filter((s) => s && typeof s.root === "string" && inside(s.root, folder));
  // The session for the agent's folder; failing that, the only one open.
  const s = mine.sort((a, b) => b.root.length - a.root.length)[0] ?? (sessions.length === 1 ? sessions[0] : null);
  return { port, token: s?.token ?? null };
}

const noSession =
  "No Scholay session is open for this agent. Ask the person to open one: in Obsidian, Scholay's Assistant panel, More → Open a session for an outside agent, in this project. Then call the tool again.";
const noEngine = "Scholay's engine is not running. Ask the person to open Obsidian with the Scholay Workbench plugin, then open a session for an outside agent in this project.";

let engine = null; // { key, call, socket }
let nextId = 1;
let idle = null;

function connect(t) {
  const key = `${t.port}|${t.token ?? ""}`;
  if (engine && engine.key === key) return engine.ready;
  engine?.socket.destroy();
  const socket = net.connect({ port: t.port, host: "127.0.0.1" });
  // Each connection answers its own calls: a connection let go of when the session changed may close after the
  // next one has sent its first call (on Windows it often does), and must not take that call with it.
  const waiting = new Map();
  const mine = { key, socket, ready: null };
  engine = mine;
  mine.ready = new Promise((resolve, reject) => {
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => {
      buffer += chunk;
      let at;
      while ((at = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, at).trim();
        buffer = buffer.slice(at + 1);
        if (!line) continue;
        let m;
        try {
          m = JSON.parse(line);
        } catch {
          continue;
        }
        if (m.method) continue; // the engine sends an agent's connection nothing else
        const w = waiting.get(m.id);
        if (!w) continue;
        waiting.delete(m.id);
        if (m.error) w.reject(new Error(m.error.message));
        else w.resolve(m.result);
      }
    });
    const gone = () => {
      for (const w of waiting.values()) w.reject(new Error("Scholay's engine is not reachable"));
      waiting.clear();
      if (engine === mine) engine = null;
    };
    socket.on("close", gone);
    socket.on("error", (e) => {
      gone();
      reject(e);
    });
    socket.on("connect", () => {
      const call = (method, params) =>
        new Promise((res, rej) => {
          const id = nextId++;
          waiting.set(id, { resolve: res, reject: rej });
          socket.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
        });
      const hello = t.token ? { agentToken: t.token, client: { name: "scholay-mcp-shim" } } : { outside: true, client: { name: "scholay-mcp-shim" } };
      call("initialize", hello).then(() => resolve(call), reject);
    });
  });
  mine.ready.catch(() => undefined);
  return mine.ready;
}

/** An outside agent's shim lets go of the engine when unused, so the engine can stop when nothing else needs it. */
function rest() {
  if (!outside) return;
  if (idle) clearTimeout(idle);
  idle = setTimeout(() => {
    engine?.socket.destroy();
    engine = null;
  }, 60_000);
  idle.unref();
}

async function forward(method, params, t = target()) {
  if (!t) throw new Error(noEngine);
  const call = await connect(t).catch(() => {
    throw new Error(noEngine);
  });
  try {
    return await call(method, params);
  } finally {
    rest();
  }
}

// An outside agent asked for the tools before the engine ran: told when they can be listed.
let watching = null;
function watchForEngine() {
  if (watching) return;
  watching = setInterval(() => {
    if (!target()) return;
    clearInterval(watching);
    watching = null;
    send({ method: "notifications/tools/list_changed" });
  }, 5_000);
  watching.unref();
}

async function listTools() {
  try {
    return await forward("agent/tools", {});
  } catch (e) {
    if (!outside) throw e;
    watchForEngine();
    return { tools: [] };
  }
}

async function callTool(params) {
  if (!outside) return forward("agent/call", params);
  const t = target();
  if (!t) return { content: [{ type: "text", text: noEngine }], isError: true };
  if (!t.token) return { content: [{ type: "text", text: noSession }], isError: true };
  try {
    return await forward("agent/call", params, t);
  } catch (e) {
    // A session closed and another opened since: read the file again once.
    if (!/Wrong agent token|not reachable/.test(String(e?.message))) throw e;
    const again = target();
    if (!again?.token) return { content: [{ type: "text", text: noSession }], isError: true };
    return forward("agent/call", params, again);
  }
}

readline.createInterface({ input: process.stdin }).on("line", async (line) => {
  if (!line.trim()) return;
  let m;
  try {
    m = JSON.parse(line);
  } catch {
    send({ id: null, error: { code: -32700, message: "Not JSON" } });
    return;
  }
  const { id, method, params } = m;
  if (id === undefined) return; // notifications: initialized, cancelled
  try {
    if (method === "initialize") {
      send({
        id,
        result: {
          protocolVersion: params?.protocolVersion ?? "2025-06-18",
          capabilities: { tools: outside ? { listChanged: true } : {} },
          serverInfo: { name: "scholay", version: "0.1.0" },
          instructions: outside
            ? "Scholay's tools for the project the person opened a session for. Read guide first. The manuscript changes only through manuscript_propose (or files.write and files.edit, which go into the session's changes); never edit a chapter with your own file tools: Scholay holds such a write at its gate. Scholay records every call. When the work is done, call session with action close; the person reviews the changes in Scholay."
            : "Scholay's tools for this project. The manuscript changes only through manuscript_propose and manuscript_accept; Scholay records every call.",
        },
      });
    } else if (method === "ping") send({ id, result: {} });
    else if (method === "tools/list") send({ id, result: await listTools() });
    else if (method === "tools/call") send({ id, result: await callTool(params ?? {}) });
    else if (method === "resources/list") send({ id, result: { resources: [] } });
    else if (method === "prompts/list") send({ id, result: { prompts: [] } });
    else send({ id, error: { code: -32601, message: `Method not found: ${method}` } });
  } catch (e) {
    if (method === "tools/call") send({ id, result: { content: [{ type: "text", text: String(e?.message ?? e) }], isError: true } });
    else send({ id, error: { code: -32000, message: String(e?.message ?? e) } });
  }
});
