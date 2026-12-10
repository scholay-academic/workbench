import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { FileFingerprints } from "../../packages/engine/kernel/fingerprints.ts";
test("hash cache notices same-length edits even when mtime is restored", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-hash-"));
  try {
    const file = path.join(root, "paper.pdf"),
      hashes = new FileFingerprints();
    await fs.writeFile(file, "aaaa");
    const first = await hashes.read(file),
      before = await fs.stat(file);
    assert.equal(await hashes.read(file), first);
    await fs.writeFile(file, "bbbb");
    await fs.utimes(file, before.atime, before.mtime);
    const changed = await hashes.read(file);
    assert.notEqual(first.version, changed.version);
    assert.equal(await hashes.read(file), changed);
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});
