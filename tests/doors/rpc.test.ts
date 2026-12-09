// Door 1's contract: what any client of the engine can rely on.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Engine } from "../../packages/engine/engine.ts";
import { lockPath, readLock, startServer } from "../../packages/engine/doors/rpc/server.ts";
import { EngineClient } from "../../packages/protocol/client.ts";

async function served() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-rpc-"));
  const dataDir = path.join(root, "data");
  const engine = await Engine.open({ dataDir });
  const server = await startServer(engine, { dataDir });
  return {
    root,
    dataDir,
    engine,
    server,
    close: async () => {
      await server.close();
      engine.close();
      await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    },
  };
}

test("a client needs the token from the lock; then calls operations by name", async () => {
  const s = await served();
  try {
    const lock = readLock(s.dataDir)!;
    assert.equal(lock.port, s.server.port);
    assert.equal(lock.pid, process.pid);
    await assert.rejects(EngineClient.connect(lock.port, "wrong"), /Wrong engine token/);
    const { client, engine } = await EngineClient.connect(lock.port, lock.token);
    assert.equal(engine.schema, 3);
    const tag = await client.call("tags.save", { name: "Sites" });
    assert.equal(tag.name, "Sites");
    await assert.rejects(client.call("tags.save", { name: "" }), (e: any) => e.code === "invalid_input");
    await assert.rejects(client.call("no.such"), /no operation/);
    const ops = await client.call("catalogue.describe");
    const save = ops.find((o: any) => o.name === "library.save");
    assert.equal(save.class, "edit");
    assert.equal(save.input.type, "object");
    assert.ok(ops.every((o: any) => o.input && o.output && Array.isArray(o.effects)));
    client.close();
  } finally {
    await s.close();
  }
  await assert.rejects(fs.stat(lockPath(s.dataDir)));
});

test("a host function goes back to the client that made the call, and events reach every client", async () => {
  const s = await served();
  try {
    const target = path.join(s.root, "refs.bib");
    const asked: any[] = [];
    const { client } = await EngineClient.connect(s.server.port, s.server.token, {
      pickSavePath: (p) => {
        asked.push(p);
        return target;
      },
    });
    const other = await EngineClient.connect(s.server.port, s.server.token);
    const seen: any[] = [];
    other.client.onEvent((e) => seen.push(e));
    const { item } = await client.call("library.save", {
      item: { title: "T", authors: "", doi: "", keywords: "", annotation: "", metadata: {} },
    });
    const out = await client.call("library.exportBibtex", { ids: [item.id] });
    assert.deepEqual(out, { path: target, entries: 1 });
    assert.equal(asked[0].defaultName, "library.bib");
    assert.match(await fs.readFile(target, "utf8"), /title=\{T\}/);
    // A client that cannot pick a path is told so; nothing is written.
    await assert.rejects(other.client.call("library.exportBibtex", { ids: [item.id] }), /cannot pickSavePath/);
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(seen.some((e) => e.type === "library/changed"));
    client.close();
    other.client.close();
  } finally {
    await s.close();
  }
});

test("a second engine for the same data folder is refused while the first runs", async () => {
  const s = await served();
  try {
    await assert.rejects(startServer(s.engine, { dataDir: s.dataDir }), /already runs/);
  } finally {
    await s.close();
  }
});

test("the engine refuses the earlier app's data folder, and the live library to a data folder without the cutover", async () => {
  await assert.rejects(
    Engine.open({ dataDir: path.join(os.homedir(), "Library", "Application Support", "Scholay Desktop") }),
    /kept as the archive since cutover/,
  );
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-live-"));
  try {
    await assert.rejects(
      Engine.open({ dataDir: path.join(root, "d"), libraryRoot: path.join(os.homedir(), "Documents", "Scholay", "Library") }),
      /only the data folder that took the cutover opens/,
    );
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("a connection with the engine token is recorded, and the other clients hear of it", async () => {
  const s = await served();
  try {
    const lock = readLock(s.dataDir)!;
    const first = await EngineClient.connect(lock.port, lock.token, {}, "obsidian");
    const heard: any[] = [];
    first.client.onEvent((e: any) => e?.type === "engine/connected" && heard.push(e));
    const second = await EngineClient.connect(lock.port, lock.token, {}, "a script");
    await second.client.call("engine.info", {});
    await second.client.call("tags.save", { name: "Sites" });
    await second.client.call("tags.save", { name: "People" });
    await assert.rejects(second.client.call("tags.save", { name: "" }));
    const open = await first.client.call<any[]>("engine.connections", {});
    assert.deepEqual(open.map((c) => c.name), ["a script", "obsidian"]);
    assert.equal(open[0].id, second.connection);
    assert.equal(open[0].calls, 4);
    assert.deepEqual(open[0].changes, { "tags.save": 2 });
    assert.equal(open[0].closedAt, undefined);
    // Only the client that was already there is told, and it is told who came.
    assert.deepEqual(heard.map((e) => [e.id, e.name]), [[second.connection, "a script"]]);
    second.client.close();
    await new Promise((r) => setTimeout(r, 50));
    const after = await first.client.call<any[]>("engine.connections", {});
    assert.equal(typeof after[0].closedAt, "number");
    // A wrong token leaves no record, and a name is cut to what fits a line.
    await assert.rejects(EngineClient.connect(lock.port, "wrong", {}, "intruder"), /Wrong engine token/);
    const long = await EngineClient.connect(lock.port, lock.token, {}, "x".repeat(500));
    const last = await first.client.call<any[]>("engine.connections", {});
    assert.equal(last[0].name.length, 64);
    assert.ok(!last.some((c) => c.name === "intruder"));
    long.client.close();
    first.client.close();
  } finally {
    await s.close();
  }
});
