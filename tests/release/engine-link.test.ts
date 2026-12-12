// The plugin's check at connection (apps/obsidian/engine-link.ts), run against a real engine in a temporary folder.
// Only the obsidian module is stood in for, by the one function the plugin's i18n reads (the interface language).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { register } from "node:module";
import os from "node:os";
import path from "node:path";

const obsidian = "export const getLanguage = () => globalThis.__scholayLanguage ?? 'en';";
const hooks = `export async function resolve(specifier, context, next) {
  if (specifier === "obsidian") return { url: "data:text/javascript," + encodeURIComponent(${JSON.stringify(obsidian)}), shortCircuit: true };
  return next(specifier, context);
}`;
register("data:text/javascript," + encodeURIComponent(hooks), import.meta.url);

const { EngineLink } = await import("../../apps/obsidian/engine-link.ts");
const { pluginNeeds } = await import("../../apps/obsidian/needs.ts");
const { Engine } = await import("../../packages/engine/engine.ts");
const { startServer } = await import("../../packages/engine/doors/rpc/server.ts");
const { PROTOCOL_VERSION } = await import("../../packages/protocol/version.ts");
const pkg = JSON.parse(await fs.readFile("package.json", "utf8"));

async function withEngine(fn: (dataDir: string, root: string, server: Awaited<ReturnType<typeof startServer>>, engine: any) => Promise<void>) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-link-"));
  const dataDir = path.join(root, "data");
  const engine = await Engine.open({ dataDir });
  const server = await startServer(engine, { dataDir });
  try {
    await fn(dataDir, root, server, engine);
  } finally {
    await server.close();
    engine.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
}

const settle = () => new Promise((r) => setTimeout(r, 100));

test("an engine the plugin works with is taken, and its version kept", async () => {
  await withEngine(async (dataDir, root) => {
    const link = new EngineLink(path.join(root, "engine.mjs"), () => ({ nodePath: "", dataDir }), {});
    const refusals: string[] = [];
    link.onRefused((said) => refusals.push(said));
    const v = await link.call("system.version", {});
    assert.equal(v.engine, pkg.version);
    assert.equal(link.version?.engine, pkg.version);
    assert.deepEqual(refusals, []);
    link.close();
  });
});

test("an engine outside the plugin's range is refused: the connection is closed and the refusal says what is needed", async () => {
  await withEngine(async (dataDir, root, server) => {
    // Another engine file than the one running: the remedy is to close the other vaults that started it.
    const other = path.join(root, "engine.mjs");
    await fs.writeFile(other, "// another build");
    const needs = { engine: "^9.0.0", protocol: pluginNeeds.protocol };
    const link = new EngineLink(other, () => ({ nodePath: "", dataDir }), {}, needs);
    const refusals: string[] = [];
    link.onRefused((said) => refusals.push(said));
    await assert.rejects(link.call("system.version", {}), /needs engine \^9\.0\.0/);
    assert.equal(refusals.length, 1);
    assert.match(refusals[0], new RegExp(`Scholay's engine ${pkg.version.replaceAll(".", "\\.")} \\(protocol 1\\.\\d+\\.\\d+\\)`));
    assert.match(refusals[0], /Close every other vault/);
    assert.doesNotMatch(refusals[0], /Download Scholay's engine/);
    await settle();
    assert.equal(server.connections(), 0);

    // The running engine is the plugin's own file (an update replaced main.js only): the remedy is the download.
    const own = new EngineLink(process.argv[1], () => ({ nodePath: "", dataDir }), {}, needs);
    const said: string[] = [];
    own.onRefused((s) => said.push(s));
    await assert.rejects(own.call("system.version", {}));
    assert.match(said[0], /Run the command “Download Scholay's engine”/);
    await settle();
    assert.equal(server.connections(), 0);

    // In Chinese, the refusal is said in Chinese.
    (globalThis as any).__scholayLanguage = "zh";
    try {
      const zh = new EngineLink(other, () => ({ nodePath: "", dataDir }), {}, needs);
      await assert.rejects(zh.call("system.version", {}), (e: Error) => /\^9\.0\.0/.test(e.message) && /[一-鿿]/.test(e.message) && !/does not work/.test(e.message));
    } finally {
      delete (globalThis as any).__scholayLanguage;
    }
  });
});

test("an engine from before system.version is read by what it said at initialize", async () => {
  await withEngine(async (dataDir, root, _server, engine) => {
    // A real engine with the operation taken out of its catalogue, as an engine built before it had one.
    (engine.catalogue as any).ops.delete("system.version");
    const link = new EngineLink(path.join(root, "engine.mjs"), () => ({ nodePath: "", dataDir }), {});
    await link.call("engine.info", {});
    assert.equal(link.version?.engine, pkg.version);
    assert.equal(link.version?.protocol, PROTOCOL_VERSION);
    link.close();

    const refused = new EngineLink(path.join(root, "engine.mjs"), () => ({ nodePath: "", dataDir }), {}, { engine: pluginNeeds.engine, protocol: "^2.0.0" });
    await assert.rejects(refused.call("engine.info", {}), /protocol \^2\.0\.0/);
  });
});

/** The engine as the plugin starts it: the repository's, through tsx, as a built engine.mjs would be started. */
async function engineFileIn(root: string) {
  const file = path.join(root, "engine.mjs");
  const tsx = import.meta.resolve("tsx/esm/api");
  await fs.writeFile(file, `const { register } = await import(${JSON.stringify(tsx)});\nregister();\nawait import(${JSON.stringify(new URL("../../packages/engine/main.ts", import.meta.url).href)});\n`);
  return file;
}

test("a lock taken for one left behind that was a running engine's after all: the plugin uses the running engine", async () => {
  // A door can refuse for a moment (Windows refuses when too many connections wait). The engine the plugin then
  // starts finds the running one and exits; the running one is the answer, not a failure to start.
  await withEngine(async (dataDir, root) => {
    const link = new EngineLink(await engineFileIn(root), () => ({ nodePath: process.execPath, dataDir }), {});
    const running = JSON.parse(await fs.readFile(path.join(dataDir, "engine.lock"), "utf8"));
    const got = await (link as any).start(running);
    assert.equal(got.token, running.token);
    assert.equal(JSON.parse(await fs.readFile(path.join(dataDir, "engine.lock"), "utf8")).token, running.token, "still one engine");
  });
});

test("a lock whose door refuses, its process number in use again, gives way to an engine the plugin starts", async () => {
  // An engine ended by the system leaves its lock; Windows soon gives its number to another process (here this one).
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-link-stale-"));
  const dataDir = path.join(root, "data");
  await fs.mkdir(dataDir, { recursive: true });
  const net = await import("node:net");
  const port = await new Promise<number>((resolve) => {
    const probe = net.createServer().listen(0, "127.0.0.1", () => {
      const p = (probe.address() as import("node:net").AddressInfo).port;
      probe.close(() => resolve(p));
    });
  });
  await fs.writeFile(path.join(dataDir, "engine.lock"), JSON.stringify({ pid: process.pid, port, token: "left-behind", version: "0", protocol: "0", startedAt: 0 }));
  await fs.writeFile(path.join(dataDir, "engine.claim"), JSON.stringify({ pid: process.pid, nonce: "left-behind", at: 0 }));
  const engineFile = await engineFileIn(root);
  const link = new EngineLink(engineFile, () => ({ nodePath: process.execPath, dataDir }), {});
  let lock: any = null;
  try {
    const v = await link.call("system.version", {});
    assert.equal(v.engine, pkg.version);
    lock = JSON.parse(await fs.readFile(path.join(dataDir, "engine.lock"), "utf8"));
    assert.notEqual(lock.token, "left-behind");
    assert.notEqual(lock.pid, process.pid);
    await link.call("engine.stop", {}).catch(() => undefined);
  } finally {
    link.close();
    for (let i = 0; i < 100; i++) {
      const now = await fs.readFile(path.join(dataDir, "engine.lock"), "utf8").catch(() => "");
      if (!now || (lock && !now.includes(lock.token))) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});
