// The engine bundle a plugin installed without it downloads: checked, then put beside the plugin.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { writeTar, type TarEntry } from "../../packages/core/tar.ts";
import { bundleState, bundleUrl, expectedBundle, installBundle, type BundleInfo } from "../../apps/obsidian/engine-bundle.ts";

const bytes = (s: string) => new TextEncoder().encode(s);

function bundleOf(entries: TarEntry[], version = "0.1.0") {
  const gz = gzipSync(writeTar(entries));
  const info: BundleInfo = { name: `scholay-workbench-engine-${version}.tar.gz`, version, sha256: createHash("sha256").update(gz).digest("hex"), bytes: gz.length };
  return { gz, info };
}

function pluginFolder() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scholay-plugin-"));
  for (const f of ["main.js", "manifest.json", "styles.css", "data.json"]) fs.writeFileSync(path.join(dir, f), f);
  return dir;
}

const engineEntries: TarEntry[] = [
  { path: "engine.mjs", type: "file", mode: 0o644, data: bytes("// engine 0.1.0") },
  { path: "engine-bundle.json", type: "file", mode: 0o644, data: bytes(JSON.stringify({ version: "0.1.0" })) },
  { path: "templates", type: "dir", mode: 0o755 },
  { path: "templates/a.tex", type: "file", mode: 0o644, data: bytes("tex") },
  { path: "bin", type: "dir", mode: 0o755 },
  { path: "bin/scholay-engine.mjs", type: "file", mode: 0o755, data: bytes("#!") },
];

test("a build from source expects no bundle", () => {
  assert.equal(expectedBundle(), null);
  const dir = pluginFolder();
  try {
    assert.equal(bundleState(dir, null), "missing");
    fs.writeFileSync(path.join(dir, "engine.mjs"), "");
    assert.equal(bundleState(dir, null), "present");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("a bundle whose digest holds is put beside the plugin, which keeps its own files", () => {
  const dir = pluginFolder();
  try {
    const { gz, info } = bundleOf(engineEntries);
    assert.equal(bundleUrl("https://example.org/releases", info), `https://example.org/releases/download/0.1.0/${info.name}`);
    assert.equal(bundleState(dir, info), "missing");
    assert.deepEqual(installBundle(dir, info, gz), { files: 4 });
    assert.equal(fs.readFileSync(path.join(dir, "engine.mjs"), "utf8"), "// engine 0.1.0");
    assert.equal(fs.readFileSync(path.join(dir, "templates/a.tex"), "utf8"), "tex");
    // The engine's start script keeps its execute bit; Windows has none, and starts it through Node by name.
    if (process.platform !== "win32") assert.ok(fs.statSync(path.join(dir, "bin/scholay-engine.mjs")).mode & 0o100);
    for (const f of ["main.js", "manifest.json", "styles.css", "data.json"]) assert.equal(fs.readFileSync(path.join(dir, f), "utf8"), f);
    assert.equal(bundleState(dir, info), "present");
    assert.ok(!fs.readdirSync(dir).some((n) => n.endsWith(".partial")));

    // An update that replaced main.js only expects another bundle; the earlier engine is moved aside when it comes.
    const next = bundleOf([
      { path: "engine.mjs", type: "file", mode: 0o644, data: bytes("// engine 0.1.1") },
      { path: "engine-bundle.json", type: "file", mode: 0o644, data: bytes(JSON.stringify({ version: "0.1.1" })) },
    ], "0.1.1");
    assert.equal(bundleState(dir, next.info), "other");
    installBundle(dir, next.info, next.gz);
    assert.equal(fs.readFileSync(path.join(dir, "engine.mjs"), "utf8"), "// engine 0.1.1");
    assert.equal(fs.readFileSync(path.join(dir, ".engine-previous/engine.mjs"), "utf8"), "// engine 0.1.0");
    assert.equal(bundleState(dir, next.info), "present");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("an engine unpacked from the release's zip is taken as present by its stated version", () => {
  const dir = pluginFolder();
  try {
    const { info } = bundleOf(engineEntries);
    fs.writeFileSync(path.join(dir, "engine.mjs"), "");
    fs.writeFileSync(path.join(dir, "engine-bundle.json"), JSON.stringify({ version: "0.1.0" }));
    assert.equal(bundleState(dir, info), "present");
    fs.writeFileSync(path.join(dir, "engine-bundle.json"), JSON.stringify({ version: "0.0.9" }));
    assert.equal(bundleState(dir, info), "other");
    fs.rmSync(path.join(dir, "engine-bundle.json"));
    assert.equal(bundleState(dir, info), "other");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("the zip of a later release unpacked over a downloaded engine is taken as present, whatever the earlier download's mark says", () => {
  const dir = pluginFolder();
  try {
    const { gz, info } = bundleOf(engineEntries);
    installBundle(dir, info, gz);
    assert.ok(fs.existsSync(path.join(dir, "engine-installed.json")));
    // Unzipping 0.2.0 over the folder writes its engine and engine-bundle.json and leaves the mark of 0.1.0.
    fs.writeFileSync(path.join(dir, "engine.mjs"), "// engine 0.2.0");
    fs.writeFileSync(path.join(dir, "engine-bundle.json"), JSON.stringify({ version: "0.2.0" }));
    const later: BundleInfo = { ...info, version: "0.2.0", sha256: "f".repeat(64) };
    assert.equal(bundleState(dir, later), "present");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("bytes whose digest differs, or a bundle that names the plugin's own files, write nothing", () => {
  const dir = pluginFolder();
  try {
    const { gz, info } = bundleOf(engineEntries);
    const tampered = gz.slice();
    tampered[tampered.length - 9] ^= 1;
    assert.throws(() => installBundle(dir, info, tampered), /SHA-256/);
    const hostile = bundleOf([...engineEntries, { path: "main.js", type: "file", mode: 0o644, data: bytes("replaced") }]);
    assert.throws(() => installBundle(dir, hostile.info, hostile.gz), /does not put beside itself/);
    assert.deepEqual(fs.readdirSync(dir).sort(), ["data.json", "main.js", "manifest.json", "styles.css"]);
    assert.equal(fs.readFileSync(path.join(dir, "main.js"), "utf8"), "main.js");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("a move that fails halfway puts the earlier engine back whole and keeps the last .engine-previous", () => {
  const dir = pluginFolder();
  try {
    const first = bundleOf(engineEntries);
    installBundle(dir, first.info, first.gz);
    const second = bundleOf([
      { path: "engine.mjs", type: "file", mode: 0o644, data: bytes("// engine 0.1.1") },
      { path: "engine-bundle.json", type: "file", mode: 0o644, data: bytes(JSON.stringify({ version: "0.1.1" })) },
    ], "0.1.1");
    installBundle(dir, second.info, second.gz);
    assert.equal(fs.readFileSync(path.join(dir, ".engine-previous/engine.mjs"), "utf8"), "// engine 0.1.0");

    const third = bundleOf([
      { path: "engine.mjs", type: "file", mode: 0o644, data: bytes("// engine 0.1.2") },
      { path: "engine-bundle.json", type: "file", mode: 0o644, data: bytes(JSON.stringify({ version: "0.1.2" })) },
      { path: "templates", type: "dir", mode: 0o755 },
      { path: "templates/b.tex", type: "file", mode: 0o644, data: bytes("tex 0.1.2") },
    ], "0.1.2");
    // The second name's move into place fails, as a file in use would on Windows.
    let moves = 0;
    const failing = (from: string, to: string) => {
      if (from.startsWith(path.join(dir, ".engine-0.1.2.partial")) && ++moves === 2) throw new Error("EBUSY: resource busy or locked");
      fs.renameSync(from, to);
    };
    assert.throws(() => installBundle(dir, third.info, third.gz, failing), /earlier engine was put back/);
    assert.equal(fs.readFileSync(path.join(dir, "engine.mjs"), "utf8"), "// engine 0.1.1");
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "engine-bundle.json"), "utf8")).version, "0.1.1");
    assert.equal(fs.readFileSync(path.join(dir, "templates/a.tex"), "utf8"), "tex");
    assert.ok(!fs.existsSync(path.join(dir, "templates/b.tex")));
    assert.equal(bundleState(dir, second.info), "present");
    assert.equal(fs.readFileSync(path.join(dir, ".engine-previous/engine.mjs"), "utf8"), "// engine 0.1.0");
    assert.ok(!fs.existsSync(path.join(dir, ".engine-previous.partial")));
    for (const f of ["main.js", "manifest.json", "styles.css", "data.json"]) assert.equal(fs.readFileSync(path.join(dir, f), "utf8"), f);

    // The same download, once the file is free, goes in.
    installBundle(dir, third.info, third.gz);
    assert.equal(fs.readFileSync(path.join(dir, "engine.mjs"), "utf8"), "// engine 0.1.2");
    assert.equal(fs.readFileSync(path.join(dir, ".engine-previous/engine.mjs"), "utf8"), "// engine 0.1.1");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});
