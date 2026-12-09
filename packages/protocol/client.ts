/**
 * A client of door 1: the plugin uses it, and so do the door's contract tests.
 * It knows nothing of the operations; it calls them by name and answers the
 * host requests the engine sends back.
 */
import net from "node:net";
import { readMessages, send, type RpcId, type RpcMessage, type RpcRequest } from "./wire.ts";

export class EngineCallError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly detail?: unknown,
  ) {
    super(message);
  }
}

export type HostHandlers = Record<string, (params: any) => Promise<unknown> | unknown>;

export class EngineClient {
  private next = 1;
  private pending = new Map<RpcId, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private listeners = new Set<(event: any) => void>();
  private closed = new Set<() => void>();
  private constructor(
    private readonly socket: net.Socket,
    private readonly host: HostHandlers,
  ) {
    readMessages(
      socket,
      (m) => this.receive(m),
      () => undefined,
    );
    socket.on("close", () => {
      for (const p of this.pending.values()) p.reject(new EngineCallError("The engine went away", "unavailable"));
      this.pending.clear();
      for (const fn of this.closed) fn();
    });
  }

  static async connect(port: number, token: string, host: HostHandlers = {}, name = "client") {
    const socket = await new Promise<net.Socket>((resolve, reject) => {
      const s = net.connect({ port, host: "127.0.0.1" }, () => resolve(s));
      s.once("error", reject);
    });
    const client = new EngineClient(socket, host);
    const init = await client.call<{ engine: any; host: string[]; connection?: string }>("initialize", {
      token,
      client: { name },
      host: Object.keys(host),
    });
    return { client, engine: init.engine, connection: init.connection ?? "" };
  }

  private receive(m: RpcMessage) {
    if ("method" in m) {
      if (m.method === "event" && !("id" in m)) {
        for (const l of this.listeners) l(m.params);
        return;
      }
      if ("id" in m) void this.answerHost(m as RpcRequest);
      return;
    }
    const waiting = this.pending.get(m.id);
    if (!waiting) return;
    this.pending.delete(m.id);
    if ("error" in m) {
      const data = (m.error.data ?? {}) as { code?: string; detail?: unknown };
      waiting.reject(new EngineCallError(m.error.message, data.code ?? "internal", data.detail));
    } else waiting.resolve(m.result);
  }

  private async answerHost(req: RpcRequest) {
    const fn = req.method.replace(/^host\//, "");
    const handler = this.host[fn];
    if (!handler) {
      send(this.socket, { jsonrpc: "2.0", id: req.id, error: { code: -32601, message: `No host function ${fn}` } });
      return;
    }
    try {
      const result = await handler(req.params);
      send(this.socket, { jsonrpc: "2.0", id: req.id, result: result ?? null });
    } catch (e: any) {
      send(this.socket, { jsonrpc: "2.0", id: req.id, error: { code: -32000, message: e?.message ?? String(e) } });
    }
  }

  call<T = any>(method: string, params: unknown = {}): Promise<T> {
    const id = this.next++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      send(this.socket, { jsonrpc: "2.0", id, method, params });
    });
  }

  onEvent(listener: (event: any) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onClose(fn: () => void) {
    this.closed.add(fn);
  }

  close() {
    this.socket.end();
    this.socket.destroy();
  }
}
