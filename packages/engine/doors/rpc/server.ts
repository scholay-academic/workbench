import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { hostFunctions, type Host, type HostFunction } from "../../catalogue.ts";
import { OperationError } from "../../errors.ts";
import { engineVersion, type Engine } from "../../engine.ts";
import {
  readMessages,
  rpcCodes,
  send,
  type EngineLock,
  type RpcId,
  type RpcRequest,
  type RpcResponse,
} from "../../../protocol/wire.ts";

export const lockPath = (dataDir: string) => path.join(dataDir, "engine.lock");

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e: any) {
    return e.code === "EPERM";
  }
}

/** Read the lock of a running engine, or null when none runs for this data folder. */
export function readLock(dataDir: string): EngineLock | null {
  try {
    const lock = JSON.parse(fs.readFileSync(lockPath(dataDir), "utf8")) as EngineLock;
    return alive(lock.pid) ? lock : null;
  } catch {
    return null;
  }
}

class Connection implements Host {
  private next = 1;
  private pending = new Map<RpcId, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  authorised = false;
  /** For a connection from the tool shim: the conversation its token is bound to. It may only list and call tools. */
  conversation: string | null = null;
  /** A shim started by an outside agent before any session is open: it may only list the tools (outside-agent-sessions.md, 3.2). */
  listOnly = false;
  functions = new Set<HostFunction>();
  /** What is kept of a connection that gave the engine token (door 1). */
  record: DoorConnection | null = null;
  constructor(readonly socket: net.Socket) {}

  has(fn: HostFunction) {
    return this.functions.has(fn);
  }

  request<T>(fn: HostFunction, params: Record<string, unknown>): Promise<T> {
    if (!this.has(fn))
      return Promise.reject(new OperationError("unavailable", `The interface cannot ${fn}`));
    const id = `engine-${this.next++}`;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      send(this.socket, { jsonrpc: "2.0", id, method: `host/${fn}`, params });
    });
  }

  answer(response: RpcResponse) {
    const waiting = this.pending.get(response.id);
    if (!waiting) return;
    this.pending.delete(response.id);
    if ("error" in response) waiting.reject(new OperationError("unavailable", response.error.message));
    else waiting.resolve(response.result);
  }

  close() {
    for (const w of this.pending.values()) w.reject(new OperationError("cancelled", "The interface went away"));
    this.pending.clear();
  }
}

/**
 * One connection that gave the engine token. The name is what the client said of itself, so it is a
 * statement and not a proof; what the engine counted (the calls, the operations that change something) is its own.
 */
export type DoorConnection = {
  id: string;
  name: string;
  openedAt: number;
  closedAt?: number;
  calls: number;
  /** The operations other than queries it called, with how often. */
  changes: Record<string, number>;
};

export const doorConnectionsKey = "door.connections";
const keptConnections = 200;

export type ServerOptions = {
  dataDir: string;
  /** Exit after this long with no client connected and no call running. */
  idleMs?: number;
  onIdle?: () => void;
};

/**
 * Door 1. Listens on a loopback port, writes the lock with a fresh token, and
 * answers calls by name from the catalogue. A host function an operation asks
 * for is sent back as a request to the client that made the call.
 */
export async function startServer(engine: Engine, options: ServerOptions) {
  if (readLock(options.dataDir)) throw new Error("An engine already runs for this data folder");
  const token = randomBytes(32).toString("hex");
  const connections = new Set<Connection>();
  let running = 0;
  let idleTimer: NodeJS.Timeout | null = null;

  /** Write what is known of a connection among the last ones kept. */
  const keep = (r: DoorConnection) => {
    const all = engine.store.setting<DoorConnection[]>(doorConnectionsKey, []).filter((x) => x.id !== r.id);
    all.push(r);
    engine.store.setSetting(doorConnectionsKey, all.slice(-keptConnections));
  };

  const checkIdle = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = null;
    if (options.idleMs === undefined || connections.size || running) return;
    idleTimer = setTimeout(() => {
      // A turn or a build keeps running when the interface goes away; the engine waits for it.
      if (engine.assistant.busy() || engine.outputs.busy()) checkIdle();
      else options.onIdle?.();
    }, options.idleMs);
  };

  const unsubscribe = engine.events.on((event) => {
    for (const c of connections)
      if (c.authorised && !c.conversation && !c.listOnly) send(c.socket, { jsonrpc: "2.0", method: "event", params: event });
  });

  const fail = (id: RpcId, e: unknown): RpcResponse => {
    if (e instanceof OperationError)
      return {
        jsonrpc: "2.0",
        id,
        error: { code: rpcCodes.operation, message: e.message, data: { code: e.code, detail: e.data } },
      };
    return {
      jsonrpc: "2.0",
      id,
      error: { code: rpcCodes.internal, message: e instanceof Error ? e.message : String(e), data: { code: "internal" } },
    };
  };

  async function handle(c: Connection, req: RpcRequest): Promise<RpcResponse> {
    if (req.method === "initialize" && (req.params as any)?.outside === true && (req.params as any)?.agentToken === undefined) {
      c.listOnly = true;
      return { jsonrpc: "2.0", id: req.id, result: { conversation: null } };
    }
    if (c.listOnly) {
      if (req.method === "agent/tools") return { jsonrpc: "2.0", id: req.id, result: engine.assistant.listTools(null) };
      return { jsonrpc: "2.0", id: req.id, error: { code: rpcCodes.unauthorised, message: "No outside session is open for this agent" } };
    }
    if (req.method === "initialize" && (req.params as any)?.agentToken !== undefined) {
      const conversation = engine.assistant.bind(String((req.params as any).agentToken));
      if (!conversation)
        return { jsonrpc: "2.0", id: req.id, error: { code: rpcCodes.unauthorised, message: "Wrong agent token" } };
      c.conversation = conversation;
      return { jsonrpc: "2.0", id: req.id, result: { conversation } };
    }
    if (c.conversation) {
      // Door 3, forwarded by the shim: only Scholay's tools, as the agent, under the policy.
      try {
        if (req.method === "agent/tools") return { jsonrpc: "2.0", id: req.id, result: engine.assistant.listTools(c.conversation) };
        if (req.method === "agent/call") {
          running++;
          try {
            return { jsonrpc: "2.0", id: req.id, result: await engine.assistant.callTool(c.conversation, (req.params ?? {}) as any) };
          } finally {
            running--;
            checkIdle();
          }
        }
        return { jsonrpc: "2.0", id: req.id, error: { code: rpcCodes.methodNotFound, message: `An agent's connection cannot call ${req.method}` } };
      } catch (e) {
        return fail(req.id, e);
      }
    }
    if (req.method === "initialize") {
      const p = (req.params ?? {}) as { token?: string; host?: string[]; client?: { name?: unknown } };
      const given = Buffer.from(String(p.token ?? ""));
      const expected = Buffer.from(token);
      if (given.length !== expected.length || !timingSafeEqual(given, expected))
        return { jsonrpc: "2.0", id: req.id, error: { code: rpcCodes.unauthorised, message: "Wrong engine token" } };
      c.authorised = true;
      c.functions = new Set(
        (p.host ?? []).filter((f): f is HostFunction => (hostFunctions as readonly string[]).includes(f)),
      );
      if (!c.record) {
        const stated = typeof p.client?.name === "string" ? p.client.name.trim().slice(0, 64) : "";
        c.record = { id: randomUUID(), name: stated || "unnamed", openedAt: Date.now(), calls: 0, changes: {} };
        keep(c.record);
        // Every other client hears of it; the one that connected knows.
        for (const o of connections)
          if (o !== c && o.authorised && !o.conversation && !o.listOnly)
            send(o.socket, { jsonrpc: "2.0", method: "event", params: { type: "engine/connected", id: c.record.id, name: c.record.name } });
      }
      return { jsonrpc: "2.0", id: req.id, result: { engine: engine.info(), host: [...c.functions], connection: c.record.id } };
    }
    if (!c.authorised)
      return { jsonrpc: "2.0", id: req.id, error: { code: rpcCodes.unauthorised, message: "Initialize first" } };
    if (req.method === "catalogue.describe")
      return { jsonrpc: "2.0", id: req.id, result: engine.catalogue.describe() };
    if (!engine.catalogue.has(req.method))
      return { jsonrpc: "2.0", id: req.id, error: { code: rpcCodes.methodNotFound, message: `There is no operation ${req.method}` } };
    running++;
    if (c.record) c.record.calls++;
    try {
      const result = await engine.catalogue.call(req.method, req.params, { engine, host: c, caller: "interface" });
      // Only a call that went through is counted as a change; a refused one changed nothing.
      if (c.record && engine.catalogue.get(req.method).class !== "query") {
        c.record.changes[req.method] = (c.record.changes[req.method] ?? 0) + 1;
        keep(c.record);
      }
      return { jsonrpc: "2.0", id: req.id, result };
    } catch (e) {
      return fail(req.id, e);
    } finally {
      running--;
      checkIdle();
    }
  }

  const server = net.createServer((socket) => {
    const c = new Connection(socket);
    connections.add(c);
    checkIdle();
    readMessages(
      socket,
      (m) => {
        if ("method" in m && "id" in m) {
          void handle(c, m as RpcRequest).then((r) => send(socket, r));
        } else if (!("method" in m) && "id" in m) {
          c.answer(m as RpcResponse);
        }
        // Notifications from a client carry nothing the engine acts on yet.
      },
      () => send(socket, { jsonrpc: "2.0", id: 0, error: { code: rpcCodes.parse, message: "Not JSON" } }),
    );
    const gone = () => {
      if (c.record && !c.record.closedAt) {
        c.record.closedAt = Date.now();
        try {
          keep(c.record);
        } catch {
          // The engine is closing and its store is shut.
        }
      }
      c.close();
      connections.delete(c);
      checkIdle();
    };
    socket.on("close", gone);
    socket.on("error", gone);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const port = (server.address() as net.AddressInfo).port;
  engine.assistant.setDoor(port);
  engine.openConnections = () => [...connections].flatMap((c) => (c.record ? [c.record] : []));
  const lock: EngineLock = { pid: process.pid, port, token, version: engineVersion, startedAt: Date.now() };
  const file = lockPath(options.dataDir);
  fs.rmSync(file, { force: true });
  fs.writeFileSync(file, JSON.stringify(lock), { flag: "wx", mode: 0o600 });
  checkIdle();

  return {
    port,
    token,
    lock,
    connections: () => connections.size,
    async close() {
      unsubscribe();
      if (idleTimer) clearTimeout(idleTimer);
      for (const c of connections) c.socket.destroy();
      await new Promise<void>((r) => server.close(() => r()));
      try {
        const now = JSON.parse(fs.readFileSync(file, "utf8")) as EngineLock;
        if (now.pid === process.pid && now.token === token) fs.rmSync(file, { force: true });
      } catch {
        // Already gone.
      }
    },
  };
}
