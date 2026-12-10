import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Journal } from "../../packages/engine/kernel/journal.ts";
import { atomicJson, digest, readJson, replaceChecked } from "../../packages/engine/kernel/files.ts";

async function tmp() {
  return fs.mkdtemp(path.join(os.tmpdir(), "scholay-journal-"));
}

test("a multi-file write applies whole, and refuses when a file changed since it was read", async () => {
  const root = await tmp();
  try {
    const j = new Journal(path.join(root, "journal"));
    const a = path.join(root, "a.txt"), b = path.join(root, "sub", "b.txt");
    await fs.writeFile(a, "one");
    await j.apply("first", [
      { file: a, content: "two", expected: digest("one") },
      { file: b, content: "new", expected: null },
    ]);
    assert.equal(await fs.readFile(a, "utf8"), "two");
    assert.equal(await fs.readFile(b, "utf8"), "new");
    await assert.rejects(
      j.apply("stale", [
        { file: a, content: "three", expected: digest("one") },
        { file: b, content: "newer", expected: digest("new") },
      ]),
      /changed since it was read/,
    );
    assert.equal(await fs.readFile(a, "utf8"), "two");
    assert.equal(await fs.readFile(b, "utf8"), "new");
    assert.deepEqual((await fs.readdir(path.join(root, "journal"))).length, 0);
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("an entry interrupted while applying is rolled back on recovery", async () => {
  const root = await tmp();
  try {
    const dir = path.join(root, "journal");
    const a = path.join(root, "a.txt"), b = path.join(root, "b.txt");
    await fs.writeFile(a, "old a");
    // Simulate a crash after the first rename: a holds the new bytes, b was never written.
    const id = "1-crash";
    await fs.mkdir(path.join(dir, id), { recursive: true });
    await fs.copyFile(a, path.join(dir, id, "0"));
    await fs.writeFile(a, "new a");
    await fs.writeFile(`${b}.${id}.staged`, "new b");
    await atomicJson(path.join(dir, id + ".json"), {
      id,
      label: "crash",
      state: "applying",
      at: 0,
      steps: [
        { file: a, staged: `${a}.${id}.staged`, backup: path.join(dir, id, "0"), before: digest("old a"), after: digest("new a") },
        { file: b, staged: `${b}.${id}.staged`, backup: null, before: null, after: digest("new b") },
      ],
    });
    const report = await new Journal(dir).recover();
    assert.deepEqual(report.rolledBack, [id]);
    assert.equal(await fs.readFile(a, "utf8"), "old a");
    await assert.rejects(fs.stat(b));
    await assert.rejects(fs.stat(`${b}.${id}.staged`));
    assert.deepEqual(await fs.readdir(dir), []);
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("a checked replace refuses when the file is not what the caller saw", async () => {
  const root = await tmp();
  try {
    const f = path.join(root, "x.json");
    await replaceChecked(f, "1", null);
    await assert.rejects(replaceChecked(f, "2", null), /changed since/);
    await replaceChecked(f, "2", digest("1"));
    assert.equal(await fs.readFile(f, "utf8"), "2");
    await atomicJson(f, { a: 1 });
    assert.deepEqual(await readJson(f), { a: 1 });
    assert.equal((await fs.readdir(root)).length, 1);
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});
