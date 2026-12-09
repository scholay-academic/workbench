// The engine's command line for the served door: its options parsed and checked as `engine.serve` checks them, and
// a `--serve` given while an engine already runs refused aloud rather than dropped.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseEngineArgs } from "../../packages/engine/args.ts";
import { Engine } from "../../packages/engine/engine.ts";
import { startServer } from "../../packages/engine/doors/rpc/server.ts";

test("--serve, --port, --static and --origin are parsed; a bad port or origin is refused", () => {
  assert.deepEqual(parseEngineArgs(["/tmp/d"]), { dataDir: "/tmp/d", serve: undefined });
  assert.deepEqual(parseEngineArgs(["/tmp/d", "--serve"]), { dataDir: "/tmp/d", serve: {} });
  assert.deepEqual(
    parseEngineArgs(["--port", "4317", "/tmp/d", "--static", "/tmp/p", "--origin", "vscode-webview://a", "--origin", "http://127.0.0.1:5173"]),
    { dataDir: "/tmp/d", serve: { port: 4317, staticDir: "/tmp/p", origins: ["vscode-webview://a", "http://127.0.0.1:5173"] } },
  );
  for (const port of ["abc", "80", "1023", "65536", "4317.5", "-1", ""]) assert.throws(() => parseEngineArgs(["--port", port]), /--port/, port);
  assert.throws(() => parseEngineArgs(["--port"]), /needs a value/);
  assert.throws(() => parseEngineArgs(["--static", "--serve"]), /needs a value/);
  assert.throws(() => parseEngineArgs(["--origin", "vscode-webview://a/path"]), /--origin/);
  assert.throws(() => parseEngineArgs(["--what"]), /Unknown option/);
  assert.throws(() => parseEngineArgs(["/a", "/b"]), /One data folder/);
});

test("the engine command with --serve exits with an error when an engine already runs for the data folder", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-served-args-"));
  const dataDir = path.join(root, "data");
  const engine = await Engine.open({ dataDir, autoExtract: false, autoEdition: false });
  const server = await startServer(engine, { dataDir });
  try {
    const main = path.resolve("packages/engine/main.ts");
    const run = (args: string[]) =>
      spawnSync(process.execPath, ["--experimental-sqlite", "--no-warnings", "--import", "tsx", main, dataDir, ...args], { encoding: "utf8" });
    const served = run(["--serve"]);
    assert.equal(served.status, 1, served.stderr);
    assert.match(served.stderr, /served door was not opened/);
    assert.equal(JSON.parse(served.stdout).served, "not opened");
    const plain = run([]);
    assert.equal(plain.status, 0, plain.stderr);
    assert.equal(JSON.parse(plain.stdout).state, "running");
    const bad = run(["--port", "abc"]);
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /--port takes a whole number/);
    assert.equal(server.served().listening, false);
  } finally {
    await server.close();
    engine.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});
