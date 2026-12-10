// Host requests waiting on a connection (host.pending), and answers the engine did not ask for.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { Engine } from "../../packages/engine/engine.ts";
import { startServer } from "../../packages/engine/doors/rpc/server.ts";
import { EngineClient } from "../../packages/protocol/client.ts";
import { LineDecoder, type RpcMessage } from "../../packages/protocol/wire.ts";

/** A client that writes and reads raw messages, as a page with a script of its own could. */
async function raw(port: number) {
  const socket = await new Promise<net.Socket>((resolve, reject) => {
    const s = net.connect({ port, host: "127.0.0.1" }, () => resolve(s));
    s.once("error", reject);
  });
  const inbox: RpcMessage[] = [];
  const waiters: (() => void)[] = [];
  const decoder = new LineDecoder((m) => {
    inbox.push(m);
    for (const w of waiters.splice(0)) w();
  });
  socket.setEncoding("utf8");
  socket.on("data", (c: string) => decoder.push(c));
  const next = async (match: (m: any) => boolean) => {
    for (;;) {
      const at = inbox.findIndex(match);
      if (at >= 0) return inbox.splice(at, 1)[0] as any;
      await new Promise<void>((r) => waiters.push(r));
    }
  };
  return { send: (m: unknown) => socket.write(JSON.stringify(m) + "\n"), next, close: () => socket.destroy() };
}

async function served() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-pending-"));
  const dataDir = path.join(root, "data");
  const engine = await Engine.open({ dataDir });
  const server = await startServer(engine, { dataDir });
  return {
    root,
    engine,
    server,
    close: async () => {
      await server.close();
      engine.close();
      await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    },
  };
}

test("a host sees the requests waiting on a page's connection with its key, and carries out the engine's params", async () => {
  const s = await served();
  const page = await raw(s.server.port);
  try {
    page.send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { token: s.server.token, client: { name: "page" }, host: ["pickFiles"] } });
    const init = (await page.next((m) => m.id === 1)).result;
    assert.match(init.key, /^[0-9a-f]{64}$/);
    assert.ok(init.connection);

    const { client: host, connection: hostConnection } = await EngineClient.connect(s.server.port, s.server.token, {}, "desktop main process");
    assert.deepEqual(await host.call("host.pending", { connection: init.connection, key: init.key }), []);

    // The page starts an import; the engine asks the page to pick files.
    page.send({ jsonrpc: "2.0", id: 2, method: "library.import", params: {} });
    const asked = await page.next((m) => m.method === "host/pickFiles");
    const pending = await host.call("host.pending", { connection: init.connection, key: init.key });
    assert.equal(pending.length, 1);
    assert.deepEqual({ ...pending[0], sentAt: 0 }, { id: asked.id, name: "pickFiles", params: { multiple: true }, connection: init.connection, sentAt: 0 });

    // The page sees its own; the host's own connection has none waiting.
    page.send({ jsonrpc: "2.0", id: 3, method: "host.pending", params: {} });
    assert.deepEqual((await page.next((m) => m.id === 3)).result.map((p: any) => p.id), [asked.id]);
    assert.deepEqual(await host.call("host.pending", {}), []);
    assert.deepEqual(await host.call("host.pending", { connection: hostConnection }), []);

    // A wrong key and an unknown connection are refused alike.
    for (const target of [{ connection: init.connection, key: "0".repeat(64) }, { connection: init.connection, key: "short" }, { connection: "no-such-connection", key: init.key }])
      await assert.rejects(host.call("host.pending", target), (e: any) => e.code === "refused" && /No connection has that id and key/.test(e.message));
    await assert.rejects(host.call("host.pending", { key: init.key }), (e: any) => e.code === "invalid_input");

    // Another connection cannot answer the page's request: refused, with no id, and the request still waits.
    const intruder = await raw(s.server.port);
    intruder.send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { token: s.server.token, client: { name: "intruder" }, host: ["pickFiles"] } });
    await intruder.next((m) => m.id === 1);
    intruder.send({ jsonrpc: "2.0", id: asked.id, result: ["/elsewhere/file.pdf"] });
    const refused = await intruder.next((m) => m.error && m.id === null);
    assert.equal(refused.error.data.code, "refused");
    assert.equal(refused.error.data.detail.id, asked.id);
    assert.equal((await host.call("host.pending", { connection: init.connection, key: init.key })).length, 1);
    intruder.close();

    // The page answers (the person picked nothing); the request no longer waits, and a second answer is refused.
    page.send({ jsonrpc: "2.0", id: asked.id, result: null });
    assert.equal((await page.next((m) => m.id === 2)).result, null);
    assert.deepEqual(await host.call("host.pending", { connection: init.connection, key: init.key }), []);
    page.send({ jsonrpc: "2.0", id: asked.id, result: null });
    assert.equal((await page.next((m) => m.error && m.id === null)).error.data.detail.id, asked.id);
    page.send({ jsonrpc: "2.0", id: "engine-99", result: true });
    assert.equal((await page.next((m) => m.error && m.id === null)).error.data.detail.id, "engine-99");
    host.close();
  } finally {
    page.close();
    await s.close();
  }
});

test("the client is told the request it answers, and its key", async () => {
  const s = await served();
  try {
    const seen: unknown[] = [];
    const { client, connection, key } = await EngineClient.connect(s.server.port, s.server.token, {
      pickFiles: async (_params, request) => {
        seen.push(request);
        const waiting = await client.call("host.pending", { connection, key });
        seen.push(waiting.map((w: any) => w.id));
        return null;
      },
    });
    assert.equal(await client.call("library.import", {}), null);
    assert.equal(seen.length, 2);
    const request = seen[0] as { id: string; name: string };
    assert.equal(request.name, "pickFiles");
    assert.deepEqual(seen[1], [request.id]);
    client.close();
  } finally {
    await s.close();
  }
});

test("an assistant cannot ask which host requests wait, and an engine with no door sends none", async () => {
  const s = await served();
  try {
    const noHost = { has: () => false, request: async () => null as any };
    await assert.rejects(s.engine.catalogue.call("host.pending", {}, { engine: s.engine, host: noHost, caller: "agent" }), /not available to an assistant/);
    assert.equal(s.engine.catalogue.describe().find((o) => o.name === "host.pending")!.policy, "never");
  } finally {
    await s.close();
  }
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-pending-none-"));
  const engine = await Engine.open({ dataDir: path.join(root, "data") });
  try {
    await assert.rejects(engine.catalogue.call("host.pending", {}, { engine, host: { has: () => false, request: async () => null as any }, caller: "interface" }), (e: any) => e.code === "unavailable");
  } finally {
    engine.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});
