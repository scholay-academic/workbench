/**
 * Door 1's framing: JSON-RPC 2.0, one message per line, over a loopback
 * socket. The same message style as ACP and MCP, on purpose (plan, 4.3).
 */
import type { Socket } from "node:net";

export type RpcId = number | string;
export type RpcRequest = { jsonrpc: "2.0"; id: RpcId; method: string; params?: unknown };
export type RpcNotification = { jsonrpc: "2.0"; method: string; params?: unknown };
export type RpcResponse =
  | { jsonrpc: "2.0"; id: RpcId; result: unknown }
  | { jsonrpc: "2.0"; id: RpcId; error: RpcError };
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

/** Lines from a socket, each parsed as one message. A line that is not JSON is reported, never guessed at. */
export function readMessages(
  socket: Socket,
  onMessage: (m: RpcMessage) => void,
  onBadLine: (line: string) => void,
) {
  let buffer = "";
  socket.setEncoding("utf8");
  socket.on("data", (chunk: string) => {
    buffer += chunk;
    let at: number;
    while ((at = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, at).trim();
      buffer = buffer.slice(at + 1);
      if (!line) continue;
      let message: RpcMessage;
      try {
        message = JSON.parse(line);
      } catch {
        onBadLine(line);
        continue;
      }
      onMessage(message);
    }
  });
}

export function send(socket: Socket, message: RpcMessage) {
  if (!socket.destroyed) socket.write(JSON.stringify(message) + "\n");
}

/** What the engine writes beside its database while it runs. */
export type EngineLock = {
  pid: number;
  port: number;
  token: string;
  version: string;
  startedAt: number;
};
