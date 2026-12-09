/**
 * A client of the engine over any transport: it calls operations by name, hears events, and answers the host
 * requests the engine sends back with a table of handlers. It knows nothing of the operations. A transport carries
 * whole messages as text; `socket.ts` (Node) and `websocket.ts` (a browser or a webview) are the two there are.
 * Nothing here imports Node.
 */
import { rpcCodes, type EngineEvent, type RpcId, type RpcMessage, type RpcRequest } from "./wire.ts";

/** One message in each call of `send` and of the `onMessage` listener; the framing is the transport's. */
export interface Transport {
  send(text: string): void;
  onMessage(listener: (text: string) => void): void;
  onClose(listener: () => void): void;
  close(): void;
}

export class EngineCallError extends Error {
  constructor(
    message: string,
    /** The engine's code (`invalid_input`, `not_found`, `refused`, `unavailable`, ...) or, for an error of the door, `internal`. */
    readonly code: string,
    readonly detail?: unknown,
  ) {
    super(message);
  }
}

/** The host request a handler answers: the id the engine gave it on this connection, and the function's name. */
export type HostRequest = { id: RpcId; name: string };

/**
 * The host functions this client answers, by name (`confirm`, `reveal`, ...). Each answers one request and decides
 * nothing. The second argument is the request answered, for a host that checks it against `host.pending`.
 */
export type HostHandlers = Record<string, (params: any, request: HostRequest) => Promise<unknown> | unknown>;

export type Initialized = {
  /** What the engine said of itself (`engine.info`). */
  engine: any;
  /** The version of the protocol the engine speaks (version.ts); empty from an engine that predates it. */
  protocol: string;
  /** The id the engine recorded this connection under (`engine.connections`); empty when it records none. */
  connection: string;
  /**
   * The connection's key: with `connection`, it lets a host this client trusts ask which host requests wait on this
   * connection (`host.pending`). Empty from an engine before protocol 1.1. Give it to no one else.
   */
  key: string;
};

export class EngineConnection {
  private next = 1;
  private pending = new Map<RpcId, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private listeners = new Set<(event: EngineEvent) => void>();
  private closed = new Set<() => void>();
  private ended = false;

  constructor(
    protected readonly transport: Transport,
    protected readonly host: HostHandlers = {},
  ) {
    transport.onMessage((text) => {
      let m: RpcMessage;
      try {
        m = JSON.parse(text);
      } catch {
        return;
      }
      this.receive(m);
    });
    transport.onClose(() => {
      if (this.ended) return;
      this.ended = true;
      for (const p of this.pending.values()) p.reject(new EngineCallError("The engine went away", "unavailable"));
      this.pending.clear();
      for (const fn of this.closed) fn();
    });
  }

  /**
   * Say who this client is and which host functions it answers. Door 1 needs the engine token here; the served
   * door took its token when the connection opened, so `token` is left out there.
   */
  async initialize(options: { token?: string; name?: string } = {}): Promise<Initialized> {
    const init = await this.call<{ engine: any; protocol?: string; host: string[]; connection?: string; key?: string }>("initialize", {
      ...(options.token !== undefined ? { token: options.token } : {}),
      client: { name: options.name ?? "client" },
      host: Object.keys(this.host),
    });
    return { engine: init.engine, protocol: init.protocol ?? "", connection: init.connection ?? "", key: init.key ?? "" };
  }

  private receive(m: RpcMessage) {
    if ("method" in m) {
      if (m.method === "event" && !("id" in m)) {
        for (const l of this.listeners) l(m.params as EngineEvent);
        return;
      }
      if ("id" in m) void this.answerHost(m as RpcRequest);
      return;
    }
    // An error with no id is the engine refusing an answer it did not ask for; it settles none of this client's calls.
    if (m.id === null) return;
    const waiting = this.pending.get(m.id);
    if (!waiting) return;
    this.pending.delete(m.id);
    if ("error" in m) {
      const data = (m.error.data ?? {}) as { code?: string; detail?: unknown };
      waiting.reject(new EngineCallError(m.error.message, data.code ?? "internal", data.detail));
    } else waiting.resolve(m.result);
  }

  private write(message: RpcMessage) {
    if (!this.ended) this.transport.send(JSON.stringify(message));
  }

  private async answerHost(req: RpcRequest) {
    const fn = req.method.replace(/^host\//, "");
    const handler = Object.hasOwn(this.host, fn) ? this.host[fn] : undefined;
    if (!handler) {
      this.write({ jsonrpc: "2.0", id: req.id, error: { code: rpcCodes.methodNotFound, message: `No host function ${fn}` } });
      return;
    }
    try {
      const result = await handler(req.params, { id: req.id, name: fn });
      this.write({ jsonrpc: "2.0", id: req.id, result: result ?? null });
    } catch (e: any) {
      this.write({ jsonrpc: "2.0", id: req.id, error: { code: rpcCodes.operation, message: e?.message ?? String(e) } });
    }
  }

  /** Call an operation by its catalogue name. Rejects with an EngineCallError carrying the engine's code. */
  call<T = any>(method: string, params: unknown = {}): Promise<T> {
    if (this.ended) return Promise.reject(new EngineCallError("The engine went away", "unavailable"));
    const id = this.next++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.write({ jsonrpc: "2.0", id, method, params });
    });
  }

  onEvent(listener: (event: EngineEvent) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onClose(fn: () => void) {
    this.closed.add(fn);
  }

  close() {
    this.transport.close();
  }
}
