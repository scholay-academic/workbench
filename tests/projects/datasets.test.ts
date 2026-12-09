// Datasets. Re-pointed from tests/desktop/datasets.test.ts (scholay-desktop at
// pre-rewrite) at the new project; its library and research-index assertions
// have no counterpart here.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { engineFixture } from "../helpers.ts";

test("a CSV is registered as an immutable version, keeps duplicate rows and literal gates, and a newer one takes over", async () => {
  const f = await engineFixture("scholay-datasets-");
  try {
    const p = await f.call("projects.create", { name: "Dataset acceptance", folder: path.join(f.root, "projects", "d") });
    const rel = "data/survey.csv";
    const before = "answer_id,value,reading_accepted,analysis_candidate,direct_quote_candidate\nA,,False,False,False\nA,,False,False,False\n";
    await fs.writeFile(path.join(p.root, rel), before);
    const old = await f.call("datasets.register", { projectId: p.id, path: rel });
    const again = await f.call("datasets.register", { projectId: p.id, path: rel });
    assert.equal(old.id, again.id);
    assert.equal((await f.call("datasets.list", { projectId: p.id })).versions.length, 1);
    assert.equal(old.rows, 2);
    assert.equal(old.missing.value, 2);
    assert.deepEqual(old.gates.analysis_candidate, { False: 2 });
    assert.equal(old.selectedForWriting, true);
    // The frozen bytes are the file's, and the original is untouched.
    assert.equal(await fs.readFile(path.join(p.root, old.path), "utf8"), before);
    const read = await f.call("datasets.rows", { projectId: p.id, id: old.id });
    assert.deepEqual(read.rows.map((r: any) => r.answer_id), ["A", "A"]);
    assert.equal(read.nextOffset, null);
    // A newer version of the same file supersedes the first, which stays readable.
    await fs.writeFile(path.join(p.root, rel), before + "B,ok,True,True,False\n");
    const next = await f.call("datasets.register", { projectId: p.id, path: rel });
    assert.equal(next.supersedes, old.id);
    const { versions } = await f.call("datasets.list", { projectId: p.id });
    assert.deepEqual(versions.map((v: any) => [v.rows, v.selectedForWriting]), [[2, false], [3, true]]);
    assert.equal((await f.call("datasets.rows", { projectId: p.id, id: old.id })).rows.length, 2);
    // A changed snapshot fails its check instead of being read.
    await fs.writeFile(path.join(p.root, next.path), "answer_id\nX\n");
    await assert.rejects(f.call("datasets.rows", { projectId: p.id, id: next.id }), /version check/);
    await assert.rejects(f.call("datasets.select", { projectId: p.id, id: next.id, selected: true }), /version check/);
    // Not a CSV, uneven rows, or outside the project: refused.
    await fs.writeFile(path.join(p.root, "data/bad.csv"), "a,b\n1\n");
    await assert.rejects(f.call("datasets.register", { projectId: p.id, path: "data/bad.csv" }));
    await assert.rejects(f.call("datasets.register", { projectId: p.id, path: "data/notes.txt" }), /CSV/);
    await assert.rejects(f.call("datasets.register", { projectId: p.id, path: "../outside.csv" }), /leaves the project/);
    // An assistant reads versions and rows; it cannot register or select.
    const agent = { engine: f.engine, host: { has: () => false, request: async () => null } as any, caller: "agent" as const };
    await assert.rejects(f.engine.catalogue.call("datasets.register", { projectId: p.id, path: rel }, agent), /not available to an assistant/);
    await assert.rejects(f.engine.catalogue.call("datasets.select", { projectId: p.id, id: old.id, selected: true }, agent), /not available to an assistant/);
  } finally {
    await f.close();
  }
});

test("a web address is a dataset version with the version it was read at; a newer pin takes over; secrets are refused", async () => {
  const f = await engineFixture("scholay-datasets-link-");
  try {
    const p = await f.call("projects.create", { name: "Links", folder: path.join(f.root, "projects", "l") });
    const url = "https://github.com/scholay/site/blob/main/pricing.tsx";
    const first = await f.call("datasets.register", { projectId: p.id, url, pin: { kind: "commit", value: "A1B2C3D4" } });
    assert.deepEqual(first.link, { url, pin: { kind: "commit", value: "a1b2c3d4" }, openUrl: "https://github.com/scholay/site/blob/a1b2c3d4/pricing.tsx", exact: true });
    assert.equal(first.sourcePath, url);
    assert.equal(first.selectedForWriting, true);
    // The same address and pin is the same version; another pin is a newer version of the same source.
    assert.equal((await f.call("datasets.register", { projectId: p.id, url, pin: { kind: "commit", value: "a1b2c3d4" } })).id, first.id);
    const next = await f.call("datasets.register", { projectId: p.id, url, pin: { kind: "commit", value: "b2c3d4e5" } });
    assert.equal(next.supersedes, first.id);
    const page = await f.call("datasets.register", { projectId: p.id, url: "https://scholay.com/pricing", title: "Pricing page", pin: { kind: "date", value: "2026-12-03" } });
    assert.deepEqual([page.link.openUrl, page.link.exact], ["https://scholay.com/pricing", false]);
    const { versions } = await f.call("datasets.list", { projectId: p.id });
    assert.deepEqual(versions.map((v: any) => [v.title, v.selectedForWriting]), [
      ["github.com/scholay/site/blob/main/pricing.tsx", false],
      ["github.com/scholay/site/blob/main/pricing.tsx", true],
      ["Pricing page", true],
    ]);
    // A link has no rows, and can be selected without a snapshot check.
    await assert.rejects(f.call("datasets.rows", { projectId: p.id, id: page.id }), /no rows/);
    await f.call("datasets.select", { projectId: p.id, id: page.id, selected: false });
    // Refused: credentials in the address, a bad pin, a path and an address at once.
    await assert.rejects(f.call("datasets.register", { projectId: p.id, url: "https://x.com/a?token=1" }), /token or key/);
    await assert.rejects(f.call("datasets.register", { projectId: p.id, url: "https://me:pw@x.com/" }), /password/);
    await assert.rejects(f.call("datasets.register", { projectId: p.id, url: "https://x.com/a", pin: { kind: "commit", value: "main" } }), /hexadecimal/);
    await assert.rejects(f.call("datasets.register", { projectId: p.id, url: "https://x.com/a", path: "data/a.csv" }));
  } finally {
    await f.close();
  }
});
