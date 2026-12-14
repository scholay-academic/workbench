import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { hostFunctions, type Host, type HostFunction } from "../../catalogue.ts";
import { OperationError } from "../../errors.ts";
import { tr } from "../../../core/i18n.ts";
import { engineVersion, isLiveData, type Engine, type ServedState } from "../../engine.ts";
import { rpcCodes, type EngineLock, type RpcId, type RpcMessage, type RpcRequest, type RpcResponse } from "../../../protocol/wire.ts";
import { readMessages, send } from "../../../protocol/lines.ts";
import { doorAnswers } from "../../../protocol/socket.ts";
import { startServed, type ServedOptions } from "../served/server.ts";
import { PROTOCOL_VERSION } from "../../../protocol/version.ts";
import { writePrivateFileSync } from "../../kernel/platform.ts";

export const lockPath = (dataDir: string) => path.join(dataDir, "engine.lock");

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e: any) {
    return e.code === "EPERM";
  }
}

/**
 * Read the lock of a running engine, or null when none runs for this data folder. An engine creates its lock and
 * then fills it (on Windows its access list is closed in between), so a lock that does not parse is read again for
 * up to a second before it is taken for one left half-written. Only a lock that is not there is no lock: another
 * failure to read it (on Windows EPERM or EBUSY while it is being removed or scanned) is tried again for the same
 * second and then thrown.
 */
export function readLock(dataDir: string): EngineLock | null {
  for (let attempt = 0; ; attempt++) {
    try {
      // fs-direct: the lock is created with wx, never replaced
      const lock = JSON.parse(fs.readFileSync(lockPath(dataDir), "utf8")) as EngineLock;
      return alive(lock.pid) ? lock : null;
    } catch (e: any) {
      if (e?.code === "ENOENT") return null;
      if (attempt >= 40) {
        if (e instanceof SyntaxError) return null;
        throw e;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
}

/**
 * The lock of an engine that runs for this data folder: its process alive and its door taking connections. An
 * engine writes its lock only once its door listens, so a lock whose door refuses was left by an engine that is gone
 * (one ended by the system removes nothing; on Windows any signal ends it so) and whose process number another
 * process now has: Windows gives numbers out again soon. Such a lock does not keep a new engine from starting.
 *
 * An engine that is stopping also refuses at its door, from when it stops listening until it has closed its store
 * and removed its lock (main.ts). So a refusing door is watched for `settleMs`: a lock removed meanwhile was that
 * engine's, now closed; a lock that stays was left behind. `settled` is the token of a lock already watched that long
 * (claimDataFolder), which is asked once more and not watched again.
 */
export async function liveLock(dataDir: string, settleMs = 5000, settled: string | null = null): Promise<EngineLock | null> {
  const until = Date.now() + settleMs;
  for (let lock = readLock(dataDir); lock; lock = readLock(dataDir)) {
    if (await doorAnswers(lock.port)) return lock;
    if (Date.now() >= until || lock.token === settled) return null;
    await new Promise((r) => setTimeout(r, 100));
  }
  return null;
}

/*
 * The claim on a data folder. An engine takes it, by creating engine.claim exclusively, before it opens the store,
 * and gives it up only once the store is closed; so two engines started at once (two clients meeting one leftover
 * lock, say) cannot both open the store and recover its journal, and an engine that is stopping is waited for however
 * long closing its store takes. The lock (engine.lock) still says where a running engine listens; the claim only says
 * whose the store is.
 *
 * A claim is taken over when the process it names is gone, when it does not parse after a second, when the process
 * named holds a lock whose door has refused for `settleMs` and has not said it is stopping (engine.stopping, with
 * the claim's nonce: its number is another process's now, as Windows soon gives numbers out again), or when it has
 * been held for `waitMs` with no door answering (an engine that died starting, its number in use again). A take-over
 * renames the claim aside and puts it back if it was not the one judged, so two engines taking over one claim
 * cannot both win. An engine from before claims took none: a door that answers is a running engine whatever the claim
 * says, and an engine that has its claim still looks for such a lock (liveLock) before it opens the store.
 */
export const claimPath = (dataDir: string) => path.join(dataDir, "engine.claim");
const stoppingPath = (dataDir: string) => path.join(dataDir, "engine.stopping");
type Claim = { pid: number; nonce: string; at: number };

/** The claim this engine holds: `stopping` says it is closing its store, `release` gives the claim up. */
export type DataFolderClaim = { nonce: string; stopping(): void; release(): void };

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The claim as it stands: "absent", "busy" (Windows refused the read for now), "unreadable" after a second, or the claim. */
async function readClaim(file: string): Promise<Claim | "absent" | "busy" | "unreadable"> {
  for (let attempt = 0; ; attempt++) {
    try {
      // fs-direct: the claim is created with wx and never replaced
      return JSON.parse(fs.readFileSync(file, "utf8")) as Claim;
    } catch (e: any) {
      if (e?.code === "ENOENT") return "absent";
      if (!(e instanceof SyntaxError)) return "busy";
      if (attempt >= 40) return "unreadable";
      await pause(25);
    }
  }
}

/** Takes away the claim judged left behind (`judged`: its nonce, or "unreadable"), and nothing else. */
function takeOver(file: string, judged: string, nonce: string) {
  const aside = `${file}.${nonce}.old`;
  try {
    fs.renameSync(file, aside); // fs-direct: the claim, renamed aside only here
  } catch {
    return;
  }
  let was = "unreadable";
  try {
    was = (JSON.parse(fs.readFileSync(aside, "utf8")) as Claim).nonce ?? "unreadable"; // fs-direct: renamed aside above
  } catch {
    // Stays "unreadable".
  }
  if (was !== judged) {
    // Another engine's fresh claim: it goes back, unless a third has made one meanwhile.
    try {
      fs.linkSync(aside, file);
    } catch {
      // Then that third one's stands.
    }
  }
  fs.rmSync(aside, { force: true });
}

/**
 * Takes the claim on `dataDir` for this process, or finds the engine that runs for it. Waits while another engine
 * starts or stops (see above).
 */
export async function claimDataFolder(
  dataDir: string,
  o: { settleMs?: number; waitMs?: number } = {},
): Promise<{ claim: DataFolderClaim } | { running: EngineLock }> {
  const settleMs = o.settleMs ?? 5000;
  const waitMs = o.waitMs ?? 60_000;
  if (isLiveData(path.resolve(dataDir)))
    throw new Error("This data folder is the earlier Scholay Desktop app's, kept as the archive since cutover. Open a copy of it instead.");
  fs.mkdirSync(dataDir, { recursive: true });
  const file = claimPath(dataDir);
  const nonce = randomUUID();
  const claim: DataFolderClaim = {
    nonce,
    stopping() {
      writePrivateFileSync(stoppingPath(dataDir), nonce);
    },
    release() {
      try {
        // fs-direct: the claim is created with wx and never replaced
        if ((JSON.parse(fs.readFileSync(file, "utf8")) as Claim).nonce === nonce) fs.rmSync(file, { force: true });
      } catch {
        // Already gone.
      }
      try {
        // fs-direct: written only by the engine that holds the claim
        if (fs.readFileSync(stoppingPath(dataDir), "utf8") === nonce) fs.rmSync(stoppingPath(dataDir), { force: true });
      } catch {
        // Already gone.
      }
    },
  };
  let watched = null as { key: string; since: number; refusedSince?: number } | null;
  let refusedSince: number | null = null;
  // The lock of the engine whose claim was taken over, its door watched for `settleMs` by then.
  let settled: string | null = null;
  for (;;) {
    try {
      writePrivateFileSync(file, JSON.stringify({ pid: process.pid, nonce, at: Date.now() } satisfies Claim), { exclusive: true });
      const running = await liveLock(dataDir, settleMs, settled);
      if (running) {
        claim.release();
        return { running };
      }
      return { claim };
    } catch (e: any) {
      // On Windows a claim being removed refuses a new one for a moment; anything that lasts is thrown.
      if (e?.code !== "EEXIST") {
        if (!["EPERM", "EACCES", "EBUSY"].includes(e?.code)) throw e;
        refusedSince ??= Date.now();
        if (Date.now() - refusedSince > 5000) throw e;
      }
    }
    const lock = readLock(dataDir);
    if (lock && (await doorAnswers(lock.port))) return { running: lock };
    const held = await readClaim(file);
    if (held === "absent") continue;
    if (held === "busy") {
      await pause(25);
      continue;
    }
    const key = held === "unreadable" ? held : held.nonce;
    if (watched?.key !== key) watched = { key, since: Date.now() };
    let gone = held === "unreadable" || !alive(held.pid);
    if (!gone && held !== "unreadable") {
      if (lock && lock.pid === held.pid) {
        watched.refusedSince ??= Date.now();
        let stopping = false;
        try {
          // fs-direct: written only by the engine that holds the claim
          stopping = fs.readFileSync(stoppingPath(dataDir), "utf8") === held.nonce;
        } catch {
          // Not stopping.
        }
        if (!stopping && Date.now() - watched.refusedSince >= settleMs) {
          gone = true;
          settled = lock.token;
        }
      } else watched.refusedSince = undefined;
      if (Date.now() - watched.since >= waitMs) gone = true;
    }
    if (gone) {
      takeOver(file, key, nonce);
      watched = null;
      await pause(10);
      continue;
    }
    await pause(100);
  }
}

/** How a message reaches one client: a line on door 1's socket, or a frame on the served door's WebSocket. */
export type Link = { send(m: RpcMessage): void; close(): void };

/**
 * Which door a connection came through. Door 1's socket takes the engine token in `initialize`, and the tool
 * shim's agent token. The served door took its own token before the connection opened; it serves the interface's
 * calls only, never an agent's tools. Its HTTP calls share one connection, which answers no host function.
 */
export type DoorKind = "socket" | "served" | "http";

/** A host request the engine sent on a connection and that has not been answered. */
export type PendingHostRequest = { id: string; name: HostFunction; params: Record<string, unknown>; connection: string; sentAt: number };

class Connection implements Host {
  private next = 1;
  private pending = new Map<RpcId, { resolve: (v: any) => void; reject: (e: Error) => void; name: HostFunction; params: Record<string, unknown>; sentAt: number }>();
  /**
   * The connection's key, told to it alone in `initialize`'s result: whoever holds it may ask which host requests
   * wait on this connection (`host.pending`), as the host that answers for a page does.
   */
  readonly key = randomBytes(32).toString("hex");
  authorised = false;
  /** For a connection from the tool shim: the conversation its token is bound to. It may only list and call tools. */
  conversation: string | null = null;
  /** A shim started by an outside agent before any session is open: it may only list the tools (outside-agent-sessions.md, 3.2). */
  listOnly = false;
  functions = new Set<HostFunction>();
  /** What is kept of a connection that gave the engine token (door 1). */
  record: DoorConnection | null = null;
  constructor(
    readonly link: Link,
    readonly door: DoorKind,
  ) {}

  get connection() {
    return this.record?.id;
  }

  has(fn: HostFunction) {
    return this.functions.has(fn);
  }

  request<T>(fn: HostFunction, params: Record<string, unknown>): Promise<T> {
    if (!this.has(fn))
      return Promise.reject(new OperationError("unavailable", `The interface cannot ${fn}`));
    const id = `engine-${this.next++}`;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject, name: fn, params, sentAt: Date.now() });
      this.link.send({ jsonrpc: "2.0", id, method: `host/${fn}`, params });
    });
  }

  /** Take an answer to a host request. False when the engine sent no request of that id on this connection, or it was answered. */
  answer(response: RpcResponse): boolean {
    const waiting = response.id === null ? undefined : this.pending.get(response.id);
    if (!waiting) return false;
    this.pending.delete(response.id!);
    if ("error" in response) waiting.reject(new OperationError("unavailable", response.error.message));
    else waiting.resolve(response.result);
    return true;
  }

  /** The host requests sent on this connection and not yet answered, oldest first. */
  waiting(): PendingHostRequest[] {
    return [...this.pending].map(([id, w]) => ({ id: String(id), name: w.name, params: w.params, connection: this.record?.id ?? "", sentAt: w.sentAt }));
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

/**
 * A folder of static files is never the data folder, the library, the projects' folder or a project's folder, nor
 * inside or around one of them: the door would hand out the store, serve.json or a chapter to anyone with the token.
 */
function refuseKeptFolders(engine: Engine, staticDir: string) {
  const real = (p: string) => {
    try {
      return fs.realpathSync.native(path.resolve(p));
    } catch {
      return path.resolve(p);
    }
  };
  const within = (inner: string, outer: string) => inner === outer || inner.startsWith(outer.endsWith(path.sep) ? outer : outer + path.sep);
  const dir = real(staticDir);
  const kept = [engine.dataDir, engine.library.root, engine.projects.root(), ...engine.projects.list().map((p) => p.root)].map(real);
  if (kept.some((k) => within(dir, k) || within(k, dir)))
    throw new OperationError("refused", tr("The folder of static files cannot be or hold Scholay's data, library or projects"));
}

export const doorConnectionsKey = "door.connections";
const keptConnections = 200;

export type ServerOptions = {
  dataDir: string;
  /** Start the served door with door 1 (`scholay serve`). It can also be started later by `engine.serve`. */
  serve?: ServedOptions;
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
  // main.ts has already waited out an engine that was stopping (liveLock); this only refuses a second door.
  if (await liveLock(options.dataDir, 0)) throw new Error("An engine already runs for this data folder");
  const token = randomBytes(32).toString("hex");
  const connections = new Set<Connection>();
  let running = 0;
  let idleTimer: NodeJS.Timeout | null = null;
  let served: Awaited<ReturnType<typeof startServed>> | null = null;

  /** Write what is known of a connection among the last ones kept. */
  const keep = (r: DoorConnection) => {
    const all = engine.store.setting<DoorConnection[]>(doorConnectionsKey, []).filter((x) => x.id !== r.id);
    all.push(r);
    engine.store.setSetting(doorConnectionsKey, all.slice(-keptConnections));
  };

  const checkIdle = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = null;
    // While the served door listens the engine stays: it is stopped by `engine.serveStop` or a signal.
    if (options.idleMs === undefined || connections.size || running || served) return;
    idleTimer = setTimeout(() => {
      // A turn or a build keeps running when the interface goes away; the engine waits for it.
      if (engine.assistant.busy() || engine.outputs.busy()) checkIdle();
      else options.onIdle?.();
    }, options.idleMs);
  };

  const unsubscribe = engine.events.on((event) => {
    for (const c of connections)
      if (c.authorised && !c.conversation && !c.listOnly) c.link.send({ jsonrpc: "2.0", method: "event", params: event });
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
    if (c.door !== "socket" && req.method === "initialize") {
      const p = (req.params ?? {}) as { agentToken?: unknown; outside?: unknown };
      if (c.door === "http")
        return { jsonrpc: "2.0", id: req.id, error: { code: rpcCodes.invalidRequest, message: "An HTTP call needs no initialize; open a WebSocket to answer host requests and hear events" } };
      if (p.agentToken !== undefined || p.outside === true)
        return { jsonrpc: "2.0", id: req.id, error: { code: rpcCodes.unauthorised, message: "An agent's tools connect through door 1, not the served door" } };
    }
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
      // The served door checked its own token before the connection opened.
      if (c.door === "socket") {
        const given = Buffer.from(String(p.token ?? ""));
        const expected = Buffer.from(token);
        if (given.length !== expected.length || !timingSafeEqual(given, expected))
          return { jsonrpc: "2.0", id: req.id, error: { code: rpcCodes.unauthorised, message: "Wrong engine token" } };
      }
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
            o.link.send({ jsonrpc: "2.0", method: "event", params: { type: "engine/connected", id: c.record.id, name: c.record.name } });
      }
      return { jsonrpc: "2.0", id: req.id, result: { engine: engine.info(), protocol: PROTOCOL_VERSION, host: [...c.functions], connection: c.record.id, key: c.key } };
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

  /** Take a client in through either door: its messages are answered, and what it was is kept when it goes. */
  function accept(link: Link, door: Exclude<DoorKind, "http">) {
    const c = new Connection(link, door);
    connections.add(c);
    checkIdle();
    let left = false;
    return {
      receive(m: RpcMessage) {
        if ("method" in m && "id" in m) {
          void handle(c, m as RpcRequest).then((r) => link.send(r));
        } else if (!("method" in m) && "id" in m) {
          // An answer to a request the engine did not send on this connection, or already had answered, is refused:
          // it settles nothing. The refusal carries no id, so a client never takes it for the answer to a call of its own.
          if (!c.answer(m as RpcResponse))
            link.send({
              jsonrpc: "2.0",
              id: null,
              error: {
                code: rpcCodes.invalidRequest,
                message: "The engine sent no host request with this id on this connection, or it was answered",
                data: { code: "refused", detail: { id: (m as RpcResponse).id } },
              },
            });
        }
        // Notifications from a client carry nothing the engine acts on yet.
      },
      notJson() {
        link.send({ jsonrpc: "2.0", id: 0, error: { code: rpcCodes.parse, message: "Not JSON" } });
      },
      gone() {
        if (left) return;
        left = true;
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
      },
    };
  }

  /**
   * The served door's HTTP calls: one connection for all of them while the door listens, recorded once under the
   * name "http". It answers no host function and hears no event.
   */
  let httpConnection: Connection | null = null;
  function httpCall(req: RpcRequest) {
    if (!httpConnection) {
      httpConnection = new Connection({ send: () => undefined, close: () => undefined }, "http");
      httpConnection.authorised = true;
      httpConnection.record = { id: randomUUID(), name: "http", openedAt: Date.now(), calls: 0, changes: {} };
      keep(httpConnection.record);
    }
    return handle(httpConnection, req);
  }
  function endHttp() {
    if (httpConnection?.record) {
      httpConnection.record.closedAt = Date.now();
      try {
        keep(httpConnection.record);
      } catch {
        // The engine is closing and its store is shut.
      }
    }
    httpConnection = null;
  }

  const server = net.createServer((socket) => {
    const a = accept({ send: (m) => send(socket, m), close: () => socket.destroy() }, "socket");
    readMessages(socket, (m) => a.receive(m), () => a.notJson());
    socket.on("close", () => a.gone());
    socket.on("error", () => a.gone());
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const port = (server.address() as net.AddressInfo).port;
  engine.assistant.setDoor(port);
  /**
   * The host requests waiting on the caller's own connection, or on another one whose id and key the caller gives.
   * A wrong key and an unknown id are refused alike, so the answer says nothing of other connections.
   */
  engine.hostRequests = (caller, target) => {
    const all = [...connections, ...(httpConnection ? [httpConnection] : [])];
    if (!target?.connection || (target.connection === caller && target.key === undefined)) {
      const own = all.find((c) => c.record && c.record.id === caller);
      return own ? own.waiting() : [];
    }
    const c = all.find((x) => x.record?.id === target.connection);
    const given = Buffer.from(String(target.key ?? ""));
    const expected = Buffer.from(c?.key ?? "");
    if (!c || given.length !== expected.length || !timingSafeEqual(given, expected))
      throw new OperationError("refused", tr("No connection has that id and key"));
    return c.waiting();
  };
  engine.openConnections = () =>
    [...connections, ...(httpConnection ? [httpConnection] : [])].flatMap((c) => (c.record ? [{ ...c.record, held: c.door !== "http" }] : []));
  const lock: EngineLock = { pid: process.pid, port, token, version: engineVersion, protocol: PROTOCOL_VERSION, startedAt: Date.now() };
  const file = lockPath(options.dataDir);
  fs.rmSync(file, { force: true });
  writePrivateFileSync(file, JSON.stringify(lock), { exclusive: true });

  /** Remove the lock, if it is still this engine's own. */
  function releaseLock() {
    try {
      // fs-direct: the lock is created with wx, never replaced
      const now = JSON.parse(fs.readFileSync(file, "utf8")) as EngineLock;
      if (now.pid === process.pid && now.token === token) fs.rmSync(file, { force: true });
    } catch {
      // Already gone.
    }
  }

  const servedState = (): ServedState => (served ? { listening: true, ...served.state() } : { listening: false });
  async function serve(o: ServedOptions = {}) {
    if (served) throw new OperationError("refused", tr("The served door already listens; stop it first"));
    if (o.staticDir) refuseKeptFolders(engine, o.staticDir);
    served = await startServed({ dataDir: options.dataDir, accept, httpCall, ...o });
    checkIdle();
    return servedState();
  }
  /** Close the served door. From `engine.serveStop` the caller's own WebSocket still gets the answer first. */
  async function stopServing(o: { answerFirst?: boolean } = {}) {
    const s = served;
    served = null;
    if (s) {
      const closed = s.close(o);
      if (!o.answerFirst) await closed;
    }
    endHttp();
    checkIdle();
    return servedState();
  }
  engine.served = { start: serve, stop: () => stopServing({ answerFirst: true }), state: servedState };
  if (options.serve) {
    try {
      await serve(options.serve);
    } catch (e) {
      await new Promise<void>((r) => server.close(() => r()));
      fs.rmSync(file, { force: true });
      throw e;
    }
  }
  checkIdle();

  return {
    port,
    token,
    lock,
    connections: () => connections.size,
    served: servedState,
    /**
     * Stop listening and cut every connection. The lock is removed too unless `keepLock`: the engine's process then
     * removes it with `releaseLock` once its store is closed, so no new engine opens the store before that.
     */
    async close(o: { keepLock?: boolean } = {}) {
      unsubscribe();
      if (idleTimer) clearTimeout(idleTimer);
      if (served) await stopServing();
      engine.served = null;
      engine.hostRequests = null;
      for (const c of connections) c.link.close();
      await new Promise<void>((r) => server.close(() => r()));
      if (!o.keepLock) releaseLock();
    },
    releaseLock,
  };
}
