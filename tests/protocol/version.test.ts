// Door 1's version and the ranges a client states.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PROTOCOL_VERSION, parseVersion, satisfies, unmetNeeds } from "../../packages/protocol/version.ts";
import { Engine } from "../../packages/engine/engine.ts";
import { readLock, startServer } from "../../packages/engine/doors/rpc/server.ts";
import { EngineClient } from "../../packages/protocol/client.ts";
import { pluginNeeds } from "../../apps/obsidian/needs.ts";

const pkg = JSON.parse(await fs.readFile("package.json", "utf8"));

test("versions read as three numbers, with an optional v and suffix", () => {
  assert.deepEqual(parseVersion("1.2.3"), [1, 2, 3]);
  assert.deepEqual(parseVersion("v0.1.0-rc.1"), [0, 1, 0]);
  assert.equal(parseVersion("1.2"), null);
  assert.equal(parseVersion("one"), null);
  assert.ok(parseVersion(PROTOCOL_VERSION));
});

test("a range holds by its comparators", () => {
  assert.ok(satisfies("1.4.0", "^1.2.0"));
  assert.ok(!satisfies("2.0.0", "^1.2.0"));
  assert.ok(!satisfies("1.1.9", "^1.2.0"));
  assert.ok(satisfies("0.1.7", "^0.1.0"));
  assert.ok(!satisfies("0.2.0", "^0.1.0"));
  assert.ok(satisfies("0.0.3", "^0.0.3") && !satisfies("0.0.4", "^0.0.3"));
  assert.ok(satisfies("1.2.9", "~1.2.0") && !satisfies("1.3.0", "~1.2.0"));
  assert.ok(satisfies("1.5.0", ">=1.2.0 <2.0.0") && !satisfies("2.0.0", ">=1.2.0 <2.0.0"));
  assert.ok(satisfies("3.0.0", "^1.0.0 || ^3.0.0"));
  assert.ok(satisfies("1.2.3", "1.2.3") && satisfies("1.2.3", "=1.2.3") && !satisfies("1.2.4", "1.2.3"));
  assert.ok(!satisfies("1.2.3", "") && !satisfies("1.2.3", ">=x") && !satisfies("x", ">=1.0.0"));
});

test("unmet needs name what does not hold", () => {
  const needs = { engine: "^0.1.0", protocol: "^1.0.0" };
  assert.deepEqual(unmetNeeds(needs, { engine: "0.1.4", protocol: "1.3.0" }), []);
  assert.deepEqual(unmetNeeds(needs, { engine: "0.2.0", protocol: "2.0.0" }), ["engine", "protocol"]);
});

test("the engine answers system.version with its package's version and the protocol's; the plugin's needs hold for it", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-version-"));
  const dataDir = path.join(root, "data");
  const engine = await Engine.open({ dataDir });
  const server = await startServer(engine, { dataDir });
  try {
    const lock = readLock(dataDir)!;
    assert.equal(lock.version, pkg.version);
    assert.equal(lock.protocol, PROTOCOL_VERSION);
    const { client, protocol } = await EngineClient.connect(lock.port, lock.token);
    assert.equal(protocol, PROTOCOL_VERSION);
    const v = await client.call("system.version", {});
    assert.equal(v.engine, pkg.version);
    assert.equal(v.protocol, PROTOCOL_VERSION);
    assert.equal(v.node, process.version);
    assert.equal(engine.catalogue.get("system.version").class, "query");
    assert.deepEqual(unmetNeeds(pluginNeeds, v), []);
    client.close();
  } finally {
    await server.close();
    engine.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("the plugin's manifest has the package's version", async () => {
  const manifest = JSON.parse(await fs.readFile("apps/obsidian/manifest.json", "utf8"));
  assert.equal(manifest.version, pkg.version);
});
