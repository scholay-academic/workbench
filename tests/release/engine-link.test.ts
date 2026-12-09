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
