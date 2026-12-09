// The build: a plugin that carries an engine bundle's digest is never written into dist/plugin, which the install
// script copies with the engine built from source; and a bundle holds the package's version, not the rest of package.json.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const bundle = { name: "scholay-workbench-engine-0.0.0.tar.gz", version: "0.0.0", sha256: "ab".repeat(32), bytes: 1 };
const build = (env: Record<string, string>) =>
  spawnSync(process.execPath, ["scripts/build.mjs", "plugin"], { encoding: "utf8", env: { ...process.env, SCHOLAY_ENGINE_BUNDLE: JSON.stringify(bundle), ...env } });

test("a plugin carrying a bundle's digest is refused in dist/plugin and built into its own folder", () => {
  const before = fs.existsSync("dist/plugin/main.js") ? fs.readFileSync("dist/plugin/main.js") : null;
  const refused = build({});
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /SCHOLAY_PLUGIN_OUT/);
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "scholay-release-plugin-"));
  try {
    const made = build({ SCHOLAY_PLUGIN_OUT: out });
    assert.equal(made.status, 0, made.stderr);
    const main = fs.readFileSync(path.join(out, "main.js"), "utf8");
    assert.ok(main.includes(bundle.sha256));
    const version = JSON.parse(fs.readFileSync("package.json", "utf8")).version;
    assert.equal(JSON.parse(fs.readFileSync(path.join(out, "manifest.json"), "utf8")).version, version);
    assert.ok(main.includes(`packageVersion = ${JSON.stringify(version)}`));
    for (const field of ["devDependencies", "\"scripts\"", "typecheck"]) assert.ok(!main.includes(field), `main.js holds ${field}`);
    const after = fs.existsSync("dist/plugin/main.js") ? fs.readFileSync("dist/plugin/main.js") : null;
    assert.deepEqual(after, before);
    if (after) assert.ok(!after.toString("utf8").includes(bundle.sha256));
  } finally {
    fs.rmSync(out, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});
