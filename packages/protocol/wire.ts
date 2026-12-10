/**
 * The wire format every door of the engine speaks: JSON-RPC 2.0 messages. Door 1 sends one message per line over
 * a loopback socket; the served door sends one message per WebSocket text frame. The same message style as ACP and
 * MCP, on purpose (plan, 4.3). Nothing here imports Node, so a browser or a webview can use it.
 */

export type RpcId = number | string;
export type RpcRequest = { jsonrpc: "2.0"; id: RpcId; method: string; params?: unknown };
export type RpcNotification = { jsonrpc: "2.0"; method: string; params?: unknown };
export type RpcResponse =
  | { jsonrpc: "2.0"; id: RpcId; result: unknown }
  /** `id` is null only for the engine's refusal of an answer it did not ask for (a host request it did not send). */
  | { jsonrpc: "2.0"; id: RpcId | null; error: RpcError };
export type RpcError = { code: number; message: string; data?: unknown };
export type RpcMessage = RpcRequest | RpcNotification | RpcResponse;

/** JSON-RPC codes, and the engine's own error codes carried in `data.code`. */
export const rpcCodes = {
  parse: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internal: -32603,
  operation: -32000,
  unauthorised: -32001,
} as const;

/** Why an operation did not do what it was asked: carried in `error.data.code`. The code is stable; the message is English. */
export type ErrorCode = "invalid_input" | "not_found" | "conflict" | "refused" | "cancelled" | "unavailable" | "internal";

/** What the engine tells every connected client, as the params of the notification `event`. */
export type EngineEvent =
  | { type: "library/changed"; ids?: string[] }
  | { type: "projects/changed" }
  | { type: "engine/notice"; message: string }
  | { type: "engine/connected"; id: string; name: string }
  | { type: "tasks/changed"; task: unknown }
  | { type: "sources/changed"; assetId: string }
  | { type: "manuscript/changed"; projectId: string }
  | { type: "assistant/changed"; conversationId: string; jobId?: string; ask?: string }
  | { type: "assistant/line"; conversationId: string; line: unknown }
  | { type: "assistant/agent"; agentId: string }
  | { type: "outputs/changed"; projectId: string; buildId?: string }
  | { type: "project/changed"; projectId: string; what: "comments" | "datasets" | "analyses" | "citations" | "guides" | "deliveries" | "occasions" };

/** The host functions an engine may ask a client for, by the name it asks with (`host/<name>`). */
export const hostFunctionNames = ["pickFiles", "pickSavePath", "confirm", "open", "reveal", "openVault"] as const;
export type HostFunctionName = (typeof hostFunctionNames)[number];

/** What the engine writes beside its database while it runs (`engine.lock`, mode 0600). */
export type EngineLock = {
  pid: number;
  port: number;
  token: string;
  version: string;
  /** Door 1's protocol version (version.ts); absent in a lock written before it was stated. */
  protocol?: string;
  startedAt: number;
};

/** What the served door writes beside the database while it listens (`serve.json`, mode 0600). */
export type ServeLock = {
  pid: number;
  port: number;
  /** The address to open, e.g. http://127.0.0.1:41234/ */
  url: string;
  token: string;
  startedAt: number;
};

/** The WebSocket subprotocol of the served door; the token goes beside it as `scholay-token.<token>`. */
export const servedSubprotocol = "scholay-rpc";
export const tokenSubprotocolPrefix = "scholay-token.";

/** Splits a stream of text into lines, each parsed as one message. A line that is not JSON is reported, never guessed at. */
export class LineDecoder {
  private buffer = "";
  constructor(
    private readonly onMessage: (m: RpcMessage) => void,
    private readonly onBadLine: (line: string) => void = () => undefined,
  ) {}
  push(chunk: string) {
    this.buffer += chunk;
    let at: number;
    while ((at = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, at).trim();
      this.buffer = this.buffer.slice(at + 1);
      if (!line) continue;
      let message: RpcMessage;
      try {
        message = JSON.parse(line);
      } catch {
        this.onBadLine(line);
        continue;
      }
      this.onMessage(message);
    }
  }
}
