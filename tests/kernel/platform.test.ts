import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { agentPath, defaultDataDir, findProgram, programIn, toolPath, venvPython } from "../../packages/engine/kernel/platform.ts";
import { dataDirOf, systemOf } from "../../packages/core/platform.ts";
import { unzipTo, writeZip, zipPart } from "../../packages/engine/kernel/zip.ts";

test("on this system: Node is found by name, the data folder is the rule's, and the paths hold the engine's own folders", () => {
  const node = findProgram("node", [path.dirname(process.execPath)]);
  assert.ok(node && path.isAbsolute(node), "node is found");
  assert.equal(findProgram("no-such-program-of-scholay"), null);
  assert.equal(defaultDataDir(), dataDirOf({ system: systemOf(process.platform), home: os.homedir(), env: process.env }));
  assert.ok(path.isAbsolute(defaultDataDir()));
  assert.ok(agentPath().split(path.delimiter).includes(path.dirname(process.execPath)));
  for (const dir of (process.env.PATH ?? "").split(path.delimiter).filter(Boolean)) assert.ok(toolPath().split(path.delimiter).includes(dir), dir);
  assert.ok(venvPython("/env").startsWith(path.join("/env", process.platform === "win32" ? "Scripts" : "bin")));
});

test("a folder is not taken for a program of the same name", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-platform-"));
  try {
    await fs.mkdir(path.join(dir, "a", "tool"), { recursive: true });
    await fs.mkdir(path.join(dir, "b"));
    const real = path.join(dir, "b", process.platform === "win32" ? "tool.exe" : "tool");
    await fs.writeFile(real, "", { mode: 0o755 });
    assert.equal(programIn([path.join(dir, "a"), path.join(dir, "b")], "tool"), real);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("a ZIP on disk gives one part by name, and is unpacked only inside the folder named", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-zip-"));
  try {
    const zip = path.join(dir, "a.zip");
    await fs.writeFile(zip, writeZip([{ name: "word/document.xml", bytes: Buffer.from("<w:p>文</w:p>") }, { name: "论文/图 1.png", bytes: Buffer.from([1, 2, 3]) }], new Date(2026, 0, 1)));
    assert.equal((await zipPart(zip, "word/document.xml"))?.toString("utf8"), "<w:p>文</w:p>");
    assert.equal(await zipPart(zip, "word/styles.xml"), null);
    const out = path.join(dir, "out");
    await fs.mkdir(out);
    assert.deepEqual(await unzipTo(zip, out), ["word/document.xml", "论文/图 1.png"]);
    assert.deepEqual([...(await fs.readFile(path.join(out, "论文", "图 1.png")))], [1, 2, 3]);
    const bad = path.join(dir, "bad.zip");
    await fs.writeFile(bad, writeZip([{ name: "../escaped.txt", bytes: Buffer.from("x") }], new Date(2026, 0, 1)));
    await assert.rejects(unzipTo(bad, out), /outside itself/);
    await assert.rejects(fs.stat(path.join(dir, "escaped.txt")));
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});
