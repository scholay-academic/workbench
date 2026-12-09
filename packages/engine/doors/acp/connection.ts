/**
 * Door 2 (plan, 4.4): the engine is an ACP client. One connection per agent,
 * a subprocess speaking JSON-RPC 2.0, one message per line, over stdio. This
 * module knows the protocol's framing and its requests; it knows nothing of
 * jobs or policy, which the assistant supplies as handlers.
 */
import { spawn, type ChildProcess } from "node:child_process";
import readline from "node:readline";

export const protocolVersion = 1;

export type AgentRequestHandler = (method: string, params: any) => Promise<unknown>;
export type AgentNotificationHandler = (method: string, params: any) => void;

export class AcpError extends Error {
  constructor(
    message: string,
    readonly code: number | string,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

export type AgentInfo = {
  protocolVersion: number;
  agentInfo?: { name?: string; title?: string; version?: string };
  agentCapabilities?: {
    loadSession?: boolean;
    promptCapabilities?: { image?: boolean; audio?: boolean; embeddedContext?: boolean };
    mcpCapabilities?: Record<string, unknown>;
    sessionCapabilities?: Record<string, unknown>;
  };
  authMethods?: { id: string; name: string; description?: string }[];
};

export type ConfigOption = {
  id: string;
  name?: string;
  category?: string;
  type?: string;
  currentValue?: string;
  current?: string;
  /** Values, or groups of values (`{ name, options }`). */
  options?: { value?: string; name?: string; options?: { value: string; name?: string }[] }[];
  values?: string[];
};

export type McpServer = { name: string; command: string; args: string[]; env: { name: string; value: string }[] };

/** The agent's error output, kept short, to show when it fails to start or to sign in. */
class Tail {
  private text = "";
  add(chunk: string) {
    this.text = (this.text + chunk).slice(-4000);
  }
  toString() {
    return this.text.trim();
  }
}

export class AcpConnection {
  private next = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer?: NodeJS.Timeout }>();
  private exitListeners = new Set<(why: string) => void>();
  readonly stderr = new Tail();
  info: AgentInfo | null = null;
  exited: string | null = null;

  private constructor(
    private readonly child: ChildProcess,
    private readonly onRequest: AgentRequestHandler,
    private readonly onNotification: AgentNotificationHandler,
  ) {
    child.stderr!.setEncoding("utf8");
    child.stderr!.on("data", (c: string) => this.stderr.add(c));
    if (process.env.SCHOLAY_TRACE_ACP) child.stderr!.on("data", (c: string) => console.error(`TEMP-DIAG ${Date.now()} agent stderr: ${c}`)); // TEMP-DIAG
    readline.createInterface({ input: child.stdout! }).on("line", (line) => this.receive(line));
    const gone = (why: string) => {
      if (this.exited) return;
      this.exited = why;
      for (const p of this.pending.values()) {
        if (p.timer) clearTimeout(p.timer);
        p.reject(new AcpError(`The agent stopped (${why})`, "exited", this.stderr.toString()));
      }
      this.pending.clear();
      for (const l of this.exitListeners) l(why);
    };
    child.on("exit", (code, signal) => gone(signal ? `signal ${signal}` : `exit ${code}`));
    if (process.env.SCHOLAY_TRACE_ACP) child.on("exit", (code, signal) => console.error(`TEMP-DIAG ${Date.now()} agent exit ${code} ${signal}`)); // TEMP-DIAG
    child.on("error", (e) => gone(e.message));
  }

  /** Start the agent and initialize, with a time limit: an agent whose sign-in is broken may never answer. */
  static async start(options: {
    command: string;
    args: string[];
    cwd: string;
    env?: NodeJS.ProcessEnv;
    onRequest: AgentRequestHandler;
    onNotification: AgentNotificationHandler;
    initializeMs?: number;
    clientInfo?: { name: string; version: string };
  }) {
    const child = spawn(options.command, options.args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const c = new AcpConnection(child, options.onRequest, options.onNotification);
    try {
      c.info = await c.request<AgentInfo>(
        "initialize",
        {
          protocolVersion,
          clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: false },
          clientInfo: options.clientInfo ?? { name: "scholay-workbench", version: "0" },
        },
        options.initializeMs ?? 30_000,
      );
    } catch (e) {
      c.stop();
      const err = e instanceof Error ? e.message : String(e);
      throw new AcpError(err, "initialize", c.stderr.toString());
    }
    return c;
  }

  onExit(fn: (why: string) => void) {
    this.exitListeners.add(fn);
    return () => this.exitListeners.delete(fn);
  }

  private write(message: object) {
    if (this.exited || !this.child.stdin!.writable) return false;
    if (process.env.SCHOLAY_TRACE_ACP) console.error(`TEMP-DIAG ${Date.now()} to agent: ${JSON.stringify(message).slice(0, 300)}`); // TEMP-DIAG
    this.child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
    return true;
  }

  request<T = any>(method: string, params: unknown, timeoutMs?: number): Promise<T> {
    if (this.exited) return Promise.reject(new AcpError(`The agent stopped (${this.exited})`, "exited"));
    const id = this.next++;
    return new Promise<T>((resolve, reject) => {
      const entry: { resolve: (v: any) => void; reject: (e: Error) => void; timer?: NodeJS.Timeout } = { resolve, reject };
      if (timeoutMs)
        entry.timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new AcpError(`The agent did not answer ${method} within ${Math.round(timeoutMs / 1000)} s`, "timeout"));
        }, timeoutMs);
      this.pending.set(id, entry);
      this.write({ id, method, params });
    });
  }

  notify(method: string, params: unknown) {
    this.write({ method, params });
  }

  private receive(line: string) {
    if (process.env.SCHOLAY_TRACE_ACP) console.error(`TEMP-DIAG ${Date.now()} from agent: ${line.slice(0, 300)}`); // TEMP-DIAG
    let m: any;
    try {
      m = JSON.parse(line);
    } catch {
      this.stderr.add(`[not JSON on stdout] ${line.slice(0, 200)}\n`);
      return;
    }
    if (m.method && m.id !== undefined) {
      void this.onRequest(m.method, m.params ?? {}).then(
        (result) => this.write({ id: m.id, result: result ?? null }),
        (e: any) =>
          this.write({
            id: m.id,
            error: { code: typeof e?.code === "number" ? e.code : -32000, message: e?.message ?? String(e) },
          }),
      );
      return;
    }
    if (m.method) {
      try {
        this.onNotification(m.method, m.params ?? {});
      } catch {
        // A handler that fails must not stop the stream.
      }
      return;
    }
    const waiting = this.pending.get(m.id);
    if (!waiting) return;
    this.pending.delete(m.id);
    if (waiting.timer) clearTimeout(waiting.timer);
    if (m.error) waiting.reject(new AcpError(m.error.message ?? "Agent error", m.error.code ?? "agent", m.error.data));
    else waiting.resolve(m.result);
  }

  stop() {
    if (!this.exited) this.child.kill();
  }
}

/** The option of a category in an agent's `configOptions` ("mode", "model", "thought_level"). */
export const optionOf = (options: ConfigOption[] | undefined, category: string) =>
  options?.find((o) => o.category === category || o.id === category);

/** The values an option offers, in either of the shapes agents send. */
export const valuesOf = (o: ConfigOption): { value: string; name: string }[] =>
  o.options?.flatMap((v) => (v.options ? v.options : v.value ? [v as { value: string; name?: string }] : [])).map((v) => ({ value: v.value, name: v.name ?? v.value })) ??
  (o.values ?? []).map((v) => ({ value: v, name: v }));
export const currentOf = (o: ConfigOption) => o.currentValue ?? o.current ?? null;
