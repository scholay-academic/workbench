// Works and progress (docs/milestones/r10.md): the earlier releases taken in
// as deliveries kept by content, occasions and what came back on them, and a
// companion shown out of date once the main manuscript has moved on.
import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import path from "node:path";
import { engineFixture } from "../helpers.ts";
import { inputsDisagree, sameFiles } from "../../packages/core/deliveries.ts";
import { supersededBuilds, BuildSchema } from "../../packages/core/outputs.ts";
import { digest } from "../../packages/engine/kernel/files.ts";

const exec = promisify(execFile);
const mac = process.platform === "darwin";

test("builds of one delivery read one version; a ZIP and a folder are the same files by digest", () => {
  assert.deepEqual(inputsDisagree([{ inputs: { a: "1", b: "2" } }, { inputs: { a: "1", c: "3" } }]), []);
  assert.deepEqual(inputsDisagree([{ inputs: { a: "1" } }, { inputs: { a: "9" } }]), ["a"]);
  assert.ok(sameFiles(["x", "y", "x"], ["x", "x", "y"]));
  assert.ok(!sameFiles(["x", "y"], ["x", "x"]));
});

test("only the latest build of a group is kept: a delivered, sealed, running or newer build is not cleared", () => {
  const b = (id: string, at: number, extra: Record<string, unknown> = {}) => BuildSchema.parse({ id, createdAt: at, status: "candidate", formats: ["pdf"], inputs: {}, outputRoot: "data", purpose: "review-copy", ...extra });
  const latest = b("z", 10);
  const builds = [latest, b("a", 1), b("d", 2, { delivery: "x", status: "sealed" }), b("r", 3, { status: "running" }), b("o", 4, { purpose: "editable-copy" }), b("c", 5, { cleared: 6 }), b("f", 6, { status: "failed" }), b("n", 11)];
  assert.deepEqual(supersededBuilds(builds, latest).map((x) => x.id), ["a", "f"]);
});

test("the releases folder is taken in as deliveries: a ZIP of a folder's files is that delivery's packaging, each file kept once", { skip: mac ? false : "needs ditto" }, async () => {
  const f = await engineFixture("scholay-releases-");
  try {
    const p = await f.call("projects.create", { name: "Thesis", folder: path.join(f.root, "projects", "Thesis") });
    const rel = path.join(p.root, "releases");
    const write = async (file: string, text: string) => {
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, text);
    };
    // Two review packages sharing most files, a ZIP of the second, a sealed release and a stray file.
    for (const [name, pdf] of [["2026-09-21-review", "pdf one"], ["2026-09-21-review-r2", "pdf two"]]) {
      await write(path.join(rel, name, "thesis.pdf"), pdf);
      await write(path.join(rel, name, "统计依据", "table.csv"), "a,b\n1,2\n");
      await write(path.join(rel, name, "README.md"), "Read me.\n");
    }
    await exec("/usr/bin/ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", path.join(rel, "2026-09-21-review-r2"), path.join(rel, "package_R2.zip")]);
    await write(path.join(rel, "scholay-2026-10-12-abc", "main.pdf"), "sealed pdf");
    await write(path.join(rel, "scholay-2026-10-12-abc", "inputs", "manuscript", "a.md"), "text");
    await write(path.join(rel, "scholay-2026-10-12-abc", "manifest.json"), JSON.stringify({ release: "scholay-2026-10-12-abc", sealedAt: 1760000000000, build: { id: "b1", formats: ["pdf"], outputs: [{ path: "main.pdf" }], endedAt: 1760000000000 } }));
    await write(path.join(rel, "notes.txt"), "loose");
    const before = new Map<string, string>();
    const walk = async (dir: string): Promise<string[]> => (await fs.readdir(dir, { withFileTypes: true })).flatMap((e) => (e.isDirectory() ? [] : [path.join(dir, e.name)])).concat(...(await Promise.all((await fs.readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => walk(path.join(dir, e.name))))));
    for (const file of await walk(rel)) before.set(file, digest(await fs.readFile(file)));

    const report = await f.call("deliveries.importReleases", { projectId: p.id });
    const by = Object.fromEntries(report.entries.map((e: any) => [e.entry, e]));
    assert.equal(by["package_R2.zip"].packagedIn, "2026-09-21-review-r2");
    assert.ok(report.entries.every((e: any) => e.kept));
    const { deliveries } = await f.call("deliveries.list", { projectId: p.id });
    assert.equal(deliveries.length, 4, "three folders and the loose file; the ZIP is the second folder's packaging");
    const r2 = deliveries.find((d: any) => d.from.release === "2026-09-21-review-r2");
    assert.equal(r2.from.packaged.file, "package_R2.zip");
    const sealed = deliveries.find((d: any) => d.from.release === "scholay-2026-10-12-abc");
    assert.deepEqual(sealed.files.map((x: any) => [x.path, x.role]).sort(), [["inputs/manuscript/a.md", "input"], ["main.pdf", "output"], ["manifest.json", "file"]]);
    assert.deepEqual(sealed.purposes.map((x: any) => x.buildId), ["b1"]);
    // Shared files are kept once: the two packages' table and README are one file each in the store.
    assert.equal(report.storage.distinct, report.storage.files - 2);
    // Nothing in releases/ changed, and nothing is held at the gate.
    for (const [file, d] of before) assert.equal(digest(await fs.readFile(file)), d, file);
    const r = await f.call("manuscript.record", { projectId: p.id });
    assert.equal(r.held.length, 0);
    // Taking it in again adds nothing.
    const again = await f.call("deliveries.importReleases", { projectId: p.id });
    assert.ok(again.entries.every((e: any) => e.skipped));
    assert.equal((await f.call("deliveries.list", { projectId: p.id })).deliveries.length, 4);
    const { folder } = await f.call("deliveries.export", { projectId: p.id, deliveryId: r2.id });
    assert.equal(await fs.readFile(path.join(folder, "统计依据", "table.csv"), "utf8"), "a,b\n1,2\n");
  } finally {
    await f.close();
  }
});

test("an occasion holds its deliveries, things to do and the comments that came back on it", async () => {
  const f = await engineFixture("scholay-occasions-");
  try {
    const p = await f.call("projects.create", { name: "Thesis", folder: path.join(f.root, "projects", "Thesis"), genre: "thesis" });
    const list = await f.call("occasions.list", { projectId: p.id });
    assert.ok(list.kinds.includes("group-meeting") && list.kinds.includes("other"));
    await assert.rejects(f.call("occasions.add", { projectId: p.id, kind: "filing", title: "x", date: "2026-12-04" }), /no occasion of the kind/);
    const o = await f.call("occasions.add", { projectId: p.id, kind: "group-meeting", title: "Group meeting", date: "2026-12-04", counterpart: "Supervisor", deadline: "2026-12-11" });
    const withTodo = await f.call("occasions.update", { projectId: p.id, id: o.id, addTodo: "Recount the observations" });
    await f.call("occasions.update", { projectId: p.id, id: o.id, todo: { id: withTodo.todos[0].id, done: true } });
    await f.call("comments.add", { projectId: p.id, text: "Say where the 18 records come from.", author: "supervisor", occasion: o.id, target: { location: "3.2" } });
    await assert.rejects(f.call("comments.add", { projectId: p.id, text: "x", occasion: "nope" }), /no such occasion/);
    const after = await f.call("occasions.list", { projectId: p.id });
    assert.deepEqual([after.occasions[0].todos[0].done, after.occasions[0].comments, after.occasions[0].deadline], [true, 1, "2026-12-11"]);
  } finally {
    await f.close();
  }
});

test("a companion is shown out of date once the main manuscript has a newer version, until it is anchored again", async () => {
  const f = await engineFixture("scholay-outdated-");
  try {
    const p = await f.call("projects.create", { name: "Thesis", folder: path.join(f.root, "projects", "Thesis"), genre: "thesis" });
    await f.call("manuscript.record", { projectId: p.id });
    const deck = await f.call("manuscripts.add", { projectId: p.id, title: "Group meeting", format: "markdown" });
    const listed = async () => (await f.call("manuscripts.list", { projectId: p.id })).find((m: any) => m.id === deck.id);
    assert.equal((await listed()).outdated, null);
    // The companion's own writing does not put it behind.
    const part = path.join(p.root, "manuscript/companions/group-meeting/01-group-meeting.md");
    await fs.writeFile(part, "# Group meeting\n\nn = 312\n");
    await f.call("manuscript.record", { projectId: p.id });
    assert.equal((await listed()).outdated, null);
    // The thesis changes: the deck is behind by one version.
    const chapter = path.join(p.root, "manuscript/chapters", (await fs.readdir(path.join(p.root, "manuscript/chapters")))[0]);
    await fs.writeFile(chapter, (await fs.readFile(chapter, "utf8")) + "\nThe count is now 298.\n");
    await f.call("manuscript.record", { projectId: p.id });
    const behind = await listed();
    assert.equal(behind.outdated.versions, 1);
    // Brought up to date and anchored again: no longer behind, and the configuration's write is not held.
    await fs.writeFile(part, "# Group meeting\n\nn = 298\n");
    await f.call("manuscript.record", { projectId: p.id });
    await f.call("manuscripts.anchor", { projectId: p.id, manuscriptId: deck.id });
    assert.equal((await listed()).outdated, null);
    const r = await f.call("manuscript.record", { projectId: p.id });
    assert.equal(r.held.length, 0);
    await assert.rejects(f.call("manuscripts.anchor", { projectId: p.id, manuscriptId: "main" }), /Only a companion/);
  } finally {
    await f.close();
  }
});
