import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Store, schemaVersion } from "../../packages/engine/store/store.ts";

test("the store migrates a new database and keeps records as JSON with their keys", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-store-"));
  try {
    const file = path.join(root, "s.sqlite");
    const s = new Store(file);
    assert.equal(s.version, schemaVersion);
    s.putTag({ id: "t", name: "Sites" });
    assert.throws(() => s.transaction(() => { s.putTag({ id: "u", name: "Gone" }); throw new Error("stop"); }), /stop/);
    assert.deepEqual(s.tags().map((t) => t.id), ["t"]);
    const backup = s.snapshot("test");
    s.close();
    const copy = new Store(backup);
    assert.deepEqual(copy.tags(), [{ id: "t", name: "Sites" }]);
    copy.close();
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("a database from a newer engine is refused, not migrated down", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-store-"));
  try {
    const file = path.join(root, "s.sqlite");
    const s = new Store(file);
    s.db.exec(`PRAGMA user_version = ${schemaVersion + 1}`);
    s.close();
    assert.throws(() => new Store(file), /newer Scholay/);
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});
