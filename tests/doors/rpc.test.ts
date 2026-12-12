// Door 1's contract: what any client of the engine can rely on.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Engine } from "../../packages/engine/engine.ts";
import { claimDataFolder, claimPath, liveLock, lockPath, readLock, startServer } from "../../packages/engine/doors/rpc/server.ts";
import net from "node:net";
import { EngineClient } from "../../packages/protocol/client.ts";
import { doorAnswers } from "../../packages/protocol/socket.ts";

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

test("a lock whose door refuses was left by an engine that is gone, even when its process number is in use again", async () => {
  // An engine ended by the system leaves its lock; Windows soon gives its number to another process (here this one).
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-rpc-stale-"));
  const dataDir = path.join(root, "data");
  const engine = await Engine.open({ dataDir });
  const port = await new Promise<number>((resolve) => {
    const probe = net.createServer().listen(0, "127.0.0.1", () => {
      const p = (probe.address() as net.AddressInfo).port;
      probe.close(() => resolve(p));
    });
  });
  await fs.writeFile(lockPath(dataDir), JSON.stringify({ pid: process.pid, port, token: "left-behind", version: "0", protocol: "0", startedAt: 0 }));
  assert.equal(readLock(dataDir)?.token, "left-behind", "the process it names is alive");
  assert.equal(await liveLock(dataDir, 200), null, "but its door refuses");
  const server = await startServer(engine, { dataDir });
  try {
    const lock = await liveLock(dataDir);
    assert.ok(lock && lock.token === server.token && lock.port === server.port, "the new engine's lock took its place");
  } finally {
    await server.close();
    engine.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("an engine that is stopping keeps its lock until its store is closed, and a new engine waits for that", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-rpc-closing-"));
  const dataDir = path.join(root, "data");
  const engine = await Engine.open({ dataDir });
  const server = await startServer(engine, { dataDir });
  try {
    await server.close({ keepLock: true });
    assert.equal(readLock(dataDir)?.token, server.token, "the lock stays while the store is open");
    const from = Date.now();
    const looking = liveLock(dataDir);
    await new Promise((r) => setTimeout(r, 300));
    engine.close();
    server.releaseLock();
    assert.equal(await looking, null, "once the lock is removed no engine runs");
    const took = Date.now() - from;
    assert.ok(took >= 300 && took < 2000, `the new engine waited ${took} ms`);
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

/** A port nothing listens on. */
function closedPort() {
  return new Promise<number>((resolve) => {
    const probe = net.createServer().listen(0, "127.0.0.1", () => {
      const p = (probe.address() as net.AddressInfo).port;
      probe.close(() => resolve(p));
    });
  });
}

/** The number of a process that has ended. */
async function goneProcess() {
  const { spawn } = await import("node:child_process");
  const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  await new Promise((r) => child.on("exit", r));
  return child.pid!;
}

test("the claim on a data folder is one engine's: a second waits until the first gives it up", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-claim-"));
  try {
    const first = await claimDataFolder(root);
    assert.ok("claim" in first);
    let second: Awaited<ReturnType<typeof claimDataFolder>> | null = null;
    const waiting = claimDataFolder(root).then((c) => (second = c));
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(second, null, "a second claim was given while the first was held");
    first.claim.release();
    await waiting;
    assert.ok(second && "claim" in second, "the claim given up was taken");
    (second as any).claim.release();
    await assert.rejects(fs.stat(claimPath(root)), { code: "ENOENT" });
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("engines claiming one data folder at once: exactly one gets it", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-claim-race-"));
  try {
    // A claim left by an engine that is gone, as two clients meeting one leftover lock would find it.
    await fs.writeFile(claimPath(root), JSON.stringify({ pid: await goneProcess(), nonce: "gone", at: 0 }));
    const held: Awaited<ReturnType<typeof claimDataFolder>>[] = [];
    const claims = Array.from({ length: 4 }, () => claimDataFolder(root, { waitMs: 60_000 }).then((c) => held.push(c)));
    const settle = () => new Promise((r) => setTimeout(r, 400));
    await settle();
    // Each gives it up in turn; the others wait for it, and only one of them takes it each time.
    for (let i = 0; i < 4; i++) {
      assert.equal(held.length, i + 1, `claims held at once after ${i} given up: ${held.length - i}`);
      const c = held[i];
      assert.ok("claim" in c);
      c.claim.release();
      if (i < 3) await settle();
    }
    await Promise.all(claims);
    const got = held.map((c) => ("claim" in c ? c.claim.nonce : "running"));
    assert.equal(new Set(got).size, 4);
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("an engine that says it is stopping is waited for past the settle time; one that does not is taken for gone", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-claim-stop-"));
  try {
    // This process stands for an engine whose door no longer listens: stopping, or gone with its number in use again.
    const port = await closedPort();
    const plant = async (nonce: string) => {
      await fs.writeFile(claimPath(root), JSON.stringify({ pid: process.pid, nonce, at: Date.now() }));
      await fs.writeFile(lockPath(root), JSON.stringify({ pid: process.pid, port, token: nonce, version: "0", protocol: "0", startedAt: 0 }));
    };
    await plant("stopping-one");
    await fs.writeFile(path.join(root, "engine.stopping"), "stopping-one");
    let done = false;
    const from = Date.now();
    const waiting = claimDataFolder(root, { settleMs: 200 }).then((c) => ((done = true), c));
    await new Promise((r) => setTimeout(r, 800));
    assert.equal(done, false, "a stopping engine's claim was taken over");
    // It has closed its store: its lock, then its claim, go.
    await fs.rm(lockPath(root));
    await fs.rm(claimPath(root));
    const c = await waiting;
    assert.ok("claim" in c);
    assert.ok(Date.now() - from >= 800);
    c.claim.release();
    await fs.rm(path.join(root, "engine.stopping"), { force: true });

    // The same, without saying it is stopping: after the settle time its claim is taken over.
    await plant("left-behind");
    const at = Date.now();
    const taken = await claimDataFolder(root, { settleMs: 200 });
    assert.ok("claim" in taken);
    const took = Date.now() - at;
    assert.ok(took >= 200 && took < 3000, `took ${took} ms`);
    taken.claim.release();

    // An engine ended by the system leaves both. Its door is watched for the settle time once, not again for the lock.
    await plant("left-behind-again");
    const again = Date.now();
    const both = await claimDataFolder(root, { settleMs: 2000 });
    assert.ok("claim" in both);
    const waited = Date.now() - again;
    // Asking the door itself may take a second or two where a refused connection is tried again (Windows).
    const asked = Date.now();
    await doorAnswers(port);
    const ask = Date.now() - asked;
    console.log(`a refusing door is reported in ${ask} ms; both left behind are taken over in ${waited} ms (settle 2000)`);
    assert.ok(waited >= 2000 && waited < 3500 + 4 * ask, `took ${waited} ms, a refusal ${ask} ms`);
    both.claim.release();
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("a claim whose process is gone is taken over at once; one held with no door for too long is too", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-claim-gone-"));
  try {
    await fs.writeFile(claimPath(root), JSON.stringify({ pid: await goneProcess(), nonce: "gone", at: 0 }));
    let from = Date.now();
    const c = await claimDataFolder(root);
    assert.ok("claim" in c);
    assert.ok(Date.now() - from < 1000);
    c.claim.release();
    // An engine that died starting, its number in use again (this process's): no lock, so waited for, up to waitMs.
    await fs.writeFile(claimPath(root), JSON.stringify({ pid: process.pid, nonce: "starting", at: 0 }));
    from = Date.now();
    const d = await claimDataFolder(root, { waitMs: 300 });
    assert.ok("claim" in d);
    assert.ok(Date.now() - from >= 300);
    d.claim.release();
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("a running engine is found through the claim: its door answers", async () => {
  const s = await served();
  try {
    const found = await claimDataFolder(s.dataDir);
    assert.ok("running" in found && found.running.token === s.server.token);
    // No claim was left by the one that found it.
    await assert.rejects(fs.stat(claimPath(s.dataDir)), { code: "ENOENT" });
  } finally {
    await s.close();
  }
});

test("a lock left half-written is read again before it is taken for none", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-rpc-half-"));
  try {
    await fs.writeFile(lockPath(root), "");
    const lock = { pid: process.pid, port: 1, token: "filled", version: "0", protocol: "0", startedAt: 0 };
    // Another process fills it a moment after readLock has begun (readLock waits on this thread).
    const { spawn } = await import("node:child_process");
    const filler = spawn(process.execPath, ["-e", `console.log("ready");setTimeout(()=>require("fs").writeFileSync(${JSON.stringify(lockPath(root))},${JSON.stringify(JSON.stringify(lock))}),150)`], { stdio: ["ignore", "pipe", "inherit"] });
    await new Promise((r) => filler.stdout.once("data", r));
    const read = readLock(root);
    await new Promise((r) => filler.on("close", r));
    assert.equal(read?.token, "filled");
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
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
