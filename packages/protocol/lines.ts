/** Door 1's framing on a Node socket: one JSON-RPC message per line. Used by the engine's door and the socket client. */
import type { Socket } from "node:net";
import { LineDecoder, type RpcMessage } from "./wire.ts";

export function readMessages(socket: Socket, onMessage: (m: RpcMessage) => void, onBadLine: (line: string) => void) {
  const decoder = new LineDecoder(onMessage, onBadLine);
  socket.setEncoding("utf8");
  socket.on("data", (chunk: string) => decoder.push(chunk));
}

export function send(socket: Socket, message: RpcMessage) {
  if (!socket.destroyed) socket.write(JSON.stringify(message) + "\n");
}
