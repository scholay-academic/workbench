// Data outside the vault (writing-model 3.4, docs/milestones/r15.md): a file or folder registered by path and the
// digest of every file in it, never copied or written; checked quickly or in full; found again when it moved only
// if every file is the same; registered again as a newer version when it changed.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { engineFixture, scriptedHost } from "../helpers.ts";
import { compareListings, isLeftOut, listingLines, needsReading } from "../../packages/core/outside-files.ts";
import { digest } from "../../packages/engine/kernel/files.ts";

test("listings: their digest ignores times and order; comparison by path, size and digest; what a quick check reads", () => {
  const a = [
    { rel: "b/2.step", size: 3, mtimeMs: 1, sha256: "x" },
    { rel: "a.kicad_pcb", size: 5, mtimeMs: 2, sha256: "y" },
  ];
  const b = [
    { rel: "a.kicad_pcb", size: 5, mtimeMs: 99, sha256: "y" },
    { rel: "b/2.step", size: 3, mtimeMs: 98, sha256: "x" },
  ];
  assert.equal(listingLines(a), "a.kicad_pcb\t5\ty\nb/2.step\t3\tx");
  assert.equal(digest(listingLines(a)), digest(listingLines(b)));
  assert.deepEqual(compareListings(a, b), { same: true, changed: [], added: [], removed: [] });
  assert.deepEqual(compareListings(a, [{ rel: "a.kicad_pcb", size: 5, mtimeMs: 2, sha256: "z" }, { rel: "c.bin", size: 1, mtimeMs: 1, sha256: "q" }]), {
    same: false,
    changed: ["a.kicad_pcb"],
    added: ["c.bin"],
    removed: ["b/2.step"],
  });
  assert.equal(needsReading(a[0], { size: 3, mtimeMs: 1 }), "same");
  assert.equal(needsReading(a[0], { size: 4, mtimeMs: 1 }), "changed");
  assert.equal(needsReading(a[0], { size: 3, mtimeMs: 7 }), "read");
  assert.equal(needsReading(undefined, { size: 3, mtimeMs: 7 }), "read");
  assert.ok(isLeftOut(".DS_Store") && isLeftOut(".git") && isLeftOut("._model.step"));
  assert.ok(!isLeftOut(".gitignore") && !isLeftOut("model.step"));
});

test("a folder outside the vault is registered by digest, checked, found again when moved, and registered again when changed", async () => {
  const f = await engineFixture("scholay-outside-");
  try {
    const p = await f.call("projects.create", { name: "Keyboard", folder: path.join(f.root, "projects", "k"), genre: "patent", kind: "utility" });
    const eng = path.join(f.root, "engineering");
    await f.file("engineering/cad/case.step", "ISO-10303-21;\n");
    await f.file("engineering/pcb/main.kicad_pcb", "(kicad_pcb)\n");
    await f.file("engineering/firmware/build/app.bin", new Uint8Array([0, 1, 2, 3, 255]));
    await f.file("engineering/.DS_Store", "finder");
    await f.file("engineering/.git/HEAD", "ref: refs/heads/main\n");
    await fs.symlink(path.join(eng, "cad"), path.join(eng, "cad-link"));
    const untouched = async () => (await fs.readdir(eng, { recursive: true })).sort().join(",");
    const before = await untouched();

    // Registration reads every file once; nothing is copied into the project or written outside it.
    const { record: r, created } = await f.call("outside.register", { projectId: p.id, path: eng, title: "Engineering" });
    assert.equal(created, true);
    assert.equal(r.kind, "folder");
    assert.equal(r.files, 3);
    assert.equal(r.bytes, 14 + 12 + 5);
    assert.deepEqual(r.skipped, ["cad-link"]);
    assert.equal(r.path, await fs.realpath(eng));
    assert.equal(r.lastCheck.state, "same");
    assert.equal(await untouched(), before);
    const projectFiles = await fs.readdir(p.root, { recursive: true });
    assert.ok(!projectFiles.some((x) => String(x).endsWith(".step") || String(x).endsWith(".bin")));
    const listing = JSON.parse(await fs.readFile(path.join(p.root, ".scholay/outside", `${r.digest}.json`), "utf8"));
    assert.deepEqual(listing.map((e: any) => e.rel).sort(), ["cad/case.step", "firmware/build/app.bin", "pcb/main.kicad_pcb"]);
    // The same place read the same again is the same registration.
    assert.equal((await f.call("outside.register", { projectId: p.id, path: eng })).created, false);
    const files = await f.call("outside.files", { projectId: p.id, id: r.id, under: "pcb" });
    assert.deepEqual(files.files, [{ path: "pcb/main.kicad_pcb", size: 12 }]);
    const card = (await f.call("projects.cards")).find((c: any) => c.id === p.id);
    assert.equal(card.datasets, 1);

    // A quick check takes a file of the same size and time as unchanged; Finder's file and a touch change nothing.
    await f.file("engineering/.DS_Store", "finder moved an icon");
    const now = new Date();
    await fs.utimes(path.join(eng, "cad/case.step"), now, now);
    assert.equal((await f.call("outside.check", { projectId: p.id, id: r.id })).lastCheck.state, "same");
    // An edit of the same size: the quick check reads it because its time moved; a full check reads everything.
    await fs.writeFile(path.join(eng, "pcb/main.kicad_pcb"), "(kicad_pcX)\n");
    await f.file("engineering/notes.txt", "rev B");
    let c = (await f.call("outside.check", { projectId: p.id, id: r.id })).lastCheck;
    assert.deepEqual([c.state, c.full, c.changed, c.added, c.removed], ["changed", false, 1, 1, 0]);
    assert.deepEqual(c.examples, { changed: ["pcb/main.kicad_pcb"], added: ["notes.txt"], removed: [] });
    c = (await f.call("outside.check", { projectId: p.id, id: r.id, full: true })).lastCheck;
    assert.deepEqual([c.state, c.full, c.changed, c.added], ["changed", true, 1, 1]);

    // A changed folder cannot be "found again"; it is registered as a newer version, and the earlier stays.
    const moved = path.join(f.root, "elsewhere", "engineering");
    await fs.mkdir(path.dirname(moved), { recursive: true });
    await fs.rename(eng, moved);
    c = (await f.call("outside.check", { projectId: p.id, id: r.id })).lastCheck;
    assert.equal(c.state, "missing");
    await assert.rejects(f.call("outside.relocate", { projectId: p.id, id: r.id, path: moved }), (e: any) => /not the ones registered/.test(e.message) && JSON.stringify(e.data) === JSON.stringify({ changed: "1", added: "1", removed: "0" }));
    // Put back as registered, the moved folder is found again; its earlier path is kept.
    await fs.writeFile(path.join(moved, "pcb/main.kicad_pcb"), "(kicad_pcb)\n");
    await fs.rm(path.join(moved, "notes.txt"));
    const found = await f.call("outside.relocate", { projectId: p.id, id: r.id, path: moved });
    assert.equal(found.path, await fs.realpath(moved));
    assert.deepEqual(found.movedFrom.map((m: any) => m.path), [r.path]);
    assert.equal(found.lastCheck.state, "same");
    assert.equal(found.digest, r.digest);
    await f.file("elsewhere/engineering/firmware/build/app.bin", "rebuilt firmware");
    const next = await f.call("outside.register", { projectId: p.id, path: moved, replaces: r.id });
    assert.equal(next.created, true);
    assert.equal(next.record.supersedes, r.id);
    assert.equal(next.record.title, "Engineering");
    let list = await f.call("outside.list", { projectId: p.id });
    assert.deepEqual(list.records.map((x: any) => x.id), [next.record.id]);
    assert.equal((await f.call("outside.list", { projectId: p.id, all: true })).records.length, 2);
    // The earlier version's listing stays and is still checked by its digest.
    const old = await f.call("outside.files", { projectId: p.id, id: r.id });
    assert.equal(old.total, 3);
    await fs.writeFile(path.join(p.root, ".scholay/outside", `${r.digest}.json`), "[]");
    await assert.rejects(f.call("outside.files", { projectId: p.id, id: r.id }), /digest check/);

    // Stop listing, and list again: nothing is removed.
    await f.call("outside.forget", { projectId: p.id, id: next.record.id });
    assert.equal((await f.call("outside.list", { projectId: p.id })).records.length, 0);
    await f.call("outside.forget", { projectId: p.id, id: next.record.id, forget: false });
    list = await f.call("outside.list", { projectId: p.id });
    assert.equal(list.records.length, 1);

    // A single file can be registered too.
    const one = await f.file("models/enclosure.f3d", "fusion");
    const single = await f.call("outside.register", { projectId: p.id, path: one });
    assert.deepEqual([single.record.kind, single.record.files], ["file", 1]);
    await fs.writeFile(one, "fusion, rev 2");
    assert.equal((await f.call("outside.check", { projectId: p.id, id: single.record.id })).lastCheck.changed, 1);

    // Refused: inside the project, holding the project, Scholay's data, a relative path, nothing there.
    await f.file("projects/k/data/big.bin", "x");
    await assert.rejects(f.call("outside.register", { projectId: p.id, path: path.join(p.root, "data") }), /inside the project/);
    await assert.rejects(f.call("outside.register", { projectId: p.id, path: path.join(f.root, "projects") }), /holds the project/);
    await assert.rejects(f.call("outside.register", { projectId: p.id, path: f.engine.dataDir }), /Scholay's own data/);
    await assert.rejects(f.call("outside.register", { projectId: p.id, path: "engineering" }), /full path/);
    await assert.rejects(f.call("outside.register", { projectId: p.id, path: path.join(f.root, "nothing") }), /Nothing is at that path/);

    // The person picks the folder through the host; cancelling registers nothing.
    const { host, asked } = scriptedHost({ pickFiles: () => null });
    assert.equal(await f.call("outside.register", { projectId: p.id }, host), null);
    assert.deepEqual(asked[0].params, { multiple: false, folders: true });

    // An assistant lists, pages and checks; it cannot register, move or stop listing.
    const agent = { engine: f.engine, host: { has: () => false, request: async () => null } as any, caller: "agent" as const };
    assert.equal((await f.engine.catalogue.call("outside.list", { projectId: p.id }, agent) as any).records.length, 2);
    await f.engine.catalogue.call("outside.check", { projectId: p.id, id: next.record.id }, agent);
    for (const [name, input] of [
      ["outside.register", { projectId: p.id, path: moved }],
      ["outside.relocate", { projectId: p.id, id: next.record.id, path: moved }],
      ["outside.forget", { projectId: p.id, id: next.record.id }],
      ["outside.reveal", { projectId: p.id, id: next.record.id }],
    ] as const)
      await assert.rejects(f.engine.catalogue.call(name, input, agent), /not available to an assistant/);
  } finally {
    await f.close();
  }
});
