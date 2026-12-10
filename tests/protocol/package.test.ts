// packages/protocol as a package another repository builds against: its entries, a browser build of the
// transport-agnostic core and the WebSocket transport, and its own declarations.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as esbuild from "esbuild";
import { hostFunctions } from "../../packages/engine/catalogue.ts";
import { hostFunctionNames } from "../../packages/protocol/wire.ts";
import { PROTOCOL_VERSION } from "../../packages/protocol/version.ts";

const dir = "packages/protocol";
const manifest = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));

test("the package names its entries: the core, the socket, the WebSocket and the open check", () => {
  assert.equal(manifest.name, "@scholay-workbench/protocol");
  assert.equal(manifest.type, "module");
  assert.deepEqual(Object.keys(manifest.exports).sort(), [".", "./open-check", "./open-check/node", "./package.json", "./socket", "./websocket", "./wire"]);
  for (const [entry, source] of [[".", "index"], ["./socket", "socket"], ["./websocket", "websocket"], ["./wire", "wire"], ["./open-check", "open-check"], ["./open-check/node", "open-check-node"]]) {
    assert.equal(manifest.exports[entry].types, `./dist/${source}.d.ts`);
    assert.ok(fs.existsSync(path.join(dir, `${source}.ts`)), source);
  }
  assert.ok(fs.existsSync(path.join(dir, "README.md")));
  assert.equal(hostFunctions, hostFunctionNames);
});

test("the package's version is the protocol's", () => {
  assert.equal(manifest.version, PROTOCOL_VERSION);
});

test("the core, the WebSocket entry and the open check's rule build for a browser, with nothing of Node", async () => {
  for (const entry of ["index.ts", "websocket.ts", "open-check.ts"]) {
    const out = await esbuild.build({
      entryPoints: [path.join(dir, entry)],
      bundle: true,
      platform: "browser",
      format: "esm",
      write: false,
      logLevel: "silent",
    });
    assert.equal(out.errors.length, 0);
    assert.doesNotMatch(out.outputFiles[0].text, /node:/);
  }
  // The socket entry needs Node, and says so by failing a browser build.
  for (const entry of ["socket.ts", "open-check-node.ts"])
    await assert.rejects(
      esbuild.build({ entryPoints: [path.join(dir, entry)], bundle: true, platform: "browser", write: false, logLevel: "silent" }),
    );
});

test("the package compiles to JavaScript and declarations on its own", () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "scholay-protocol-"));
  try {
    execFileSync(process.execPath, ["node_modules/typescript/bin/tsc", "-p", path.join(dir, "tsconfig.json"), "--outDir", out], { stdio: "pipe" });
    for (const f of ["index", "wire", "core", "socket", "websocket", "version", "open-check", "open-check-node"]) {
      assert.ok(fs.existsSync(path.join(out, `${f}.js`)), f);
      assert.ok(fs.existsSync(path.join(out, `${f}.d.ts`)), f);
    }
    assert.match(fs.readFileSync(path.join(out, "websocket.js"), "utf8"), /from "\.\/core\.js"/);
    assert.match(fs.readFileSync(path.join(out, "open-check-node.js"), "utf8"), /from "\.\/open-check\.js"/);
  } finally {
    fs.rmSync(out, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});
