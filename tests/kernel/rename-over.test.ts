import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { atomicJson, readJson } from "../../packages/engine/kernel/files.ts";

test("a record is replaced while it is being read, again and again, without an error on any system", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-rename-"));
  try {
    const file = path.join(dir, "build.json");
    await atomicJson(file, { n: 0 });
    let reading = true;
    const reader = (async () => { while (reading) { const h = await fs.open(file, "r"); await h.readFile(); await new Promise((r) => setTimeout(r, 1)); await h.close(); } })();
    for (let n = 1; n <= 60; n++) await atomicJson(file, { n });
    reading = false;
    await reader;
    assert.deepEqual(await readJson(file), { n: 60 });
    assert.deepEqual((await fs.readdir(dir)).filter((f) => f.endsWith(".tmp")), []);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 10 });
  }
});
