// A trial copy names only its own clones: no project folder, library folder or cutover record of the live data.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { engineFixture } from "../helpers.ts";

const script = path.resolve(import.meta.dirname, "../../scripts/trial-copy.ts");

test("npm run trial:copy points the copy at cloned projects and library, and drops the cutover record", async () => {
  const f = await engineFixture("scholay-trialcopy-");
  const before = process.env.SCHOLAY_PROJECTS_ROOT;
  process.env.SCHOLAY_PROJECTS_ROOT = path.join(f.root, "live");
  try {
    const live = await f.call("projects.create", { name: "Thesis", folder: path.join(f.root, "live", "Scholay：Thesis") });
    assert.equal(live.root, path.join(f.root, "live", "Scholay：Thesis"));
    await fs.writeFile(path.join(live.root, "notes.md"), "live notes\n");
    f.store.setSetting("cutover.takenAt", Date.now());
    const liveLibrary = f.library.root;
    f.engine.close();

    const trial = path.join(f.root, "trial");
    execFileSync(process.execPath, ["--experimental-sqlite", "--no-warnings=ExperimentalWarning", "--import", "tsx", script, trial, "--from", path.join(f.root, "data")], { stdio: "pipe" });

    const db = new DatabaseSync(path.join(trial, "data", "scholay.sqlite"), { readOnly: true });
    const roots = (db.prepare("SELECT data FROM projects").all() as { data: string }[]).map((r) => JSON.parse(r.data).root as string);
    const settings = db.prepare("SELECT key, value FROM settings").all() as { key: string; value: string }[];
    db.close();

    assert.deepEqual(roots, [path.join(trial, "Projects", "Scholay：Thesis")]);
    assert.equal(await fs.readFile(path.join(roots[0], "notes.md"), "utf8"), "live notes\n");
    const library = settings.find((s) => s.key === "library.root");
    assert.equal(JSON.parse(library!.value), path.join(trial, "Library"));
    assert.ok(!settings.some((s) => s.key === "cutover.takenAt"));
    for (const s of settings) {
      assert.ok(!s.value.includes(live.root), `setting ${s.key} names the live project`);
      assert.ok(!s.value.includes(liveLibrary), `setting ${s.key} names the live library`);
    }
    assert.equal(await fs.readFile(path.join(live.root, "notes.md"), "utf8"), "live notes\n");
  } finally {
    if (before === undefined) delete process.env.SCHOLAY_PROJECTS_ROOT;
    else process.env.SCHOLAY_PROJECTS_ROOT = before;
    await fs.rm(f.root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});
