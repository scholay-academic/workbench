/**
 * Door 1's transport: the loopback socket of a running engine, one message per line. Node only. The port and
 * the engine token are in the engine's lock (`engine.lock` in the data folder).
 */
import net from "node:net";
import { EngineConnection, type HostHandlers, type Transport } from "./core.ts";

export function socketTransport(socket: net.Socket): Transport {
  const listeners: ((text: string) => void)[] = [];
  let buffer = "";
  socket.setEncoding("utf8");
  socket.on("data", (chunk: string) => {
    buffer += chunk;
    let at: number;
    while ((at = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, at).trim();
      buffer = buffer.slice(at + 1);
      if (line) for (const l of listeners) l(line);
    }
  });
  return {
    send: (text) => {
      if (!socket.destroyed) socket.write(text + "\n");
    },
    onMessage: (l) => void listeners.push(l),
    onClose: (l) => void socket.on("close", l),
    close: () => {
      socket.end();
      socket.destroy();
    },
  };
}

/** A client of door 1: the plugin uses it, and so do the door's contract tests. */
export class EngineClient extends EngineConnection {
  static async connect(port: number, token: string, host: HostHandlers = {}, name = "client") {
    const socket = await new Promise<net.Socket>((resolve, reject) => {
      const s = net.connect({ port, host: "127.0.0.1" }, () => resolve(s));
      s.once("error", reject);
    });
    const client = new EngineClient(socketTransport(socket), host);
    try {
      const init = await client.initialize({ token, name });
      return { client, engine: init.engine, protocol: init.protocol, connection: init.connection, key: init.key };
    } catch (e) {
      client.close();
      throw e;
    }
  }
}

/**
 * Whether a door takes a connection on the loopback. A refusal is final; anything else (a timeout, another error)
 * counts as an answer, so a slow engine is never taken for a gone one. The wait is long enough for a Windows that
 * tries a refused loopback connection again before it reports the refusal (a second or two on some versions).
 */
export function doorAnswers(port: number, waitMs = 5000) {
  return new Promise<boolean>((resolve) => {
    const socket = net.connect({ port, host: "127.0.0.1" });
    const done = (answers: boolean) => {
      socket.destroy();
      resolve(answers);
    };
    socket.setTimeout(waitMs, () => done(true));
    socket.once("connect", () => done(true));
    socket.once("error", (e: NodeJS.ErrnoException) => done(e.code !== "ECONNREFUSED"));
  });
}
