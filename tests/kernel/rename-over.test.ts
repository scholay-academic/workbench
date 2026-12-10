import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { atomicJson, currentDigest, readJson, readReplaced, readWhileReplaced, renameOver, renameOverSync, replaceBegins, statReplaced } from "../../packages/engine/kernel/files.ts";

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("a record replaced again and again is never read as missing, by any of the engine's readers, on any system", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-rename-"));
  try {
    const file = path.join(dir, "build.json");
    await atomicJson(file, { n: 0 });
    const missing = Symbol("missing");
    let reading = true;
    const seen = { json: 0, text: 0, digest: 0, stat: 0, held: 0 };
    // Each failure of an engine reader is kept with when it began and ended, against when each replace ran.
    const failures: { kind: string; error: string; from: number; to: number }[] = [];
    const writes: [number, number][] = [];
    const reader = (kind: keyof typeof seen, read: () => Promise<void>) =>
      (async () => {
        while (reading) {
          const from = performance.now();
          try {
            await read();
            seen[kind]++;
          } catch (e: any) {
            failures.push({ kind, error: e?.code ?? e?.message ?? String(e), from, to: performance.now() });
            if (failures.length > 20) return;
          }
        }
      })();
    const readers = [
      // readJson with a fallback must never give the fallback for a record that exists.
      reader("json", async () => { const r = await readJson<any>(file, missing as any); assert.notEqual(r, missing, "readJson gave its fallback for a record that exists"); assert.equal(typeof r.n, "number"); }),
      reader("text", async () => { assert.equal(typeof JSON.parse(await readReplaced(file, "utf8")).n, "number"); }),
      reader("digest", async () => { assert.notEqual(await currentDigest(file), null, "currentDigest said a record that exists is absent"); }),
      reader("stat", async () => { assert.ok((await statReplaced(file)).size > 0); }),
      // A reader that keeps the file open a moment (Windows' timers make that about 15 ms there).
      reader("held", () => readWhileReplaced(file, async () => { const h = await fs.open(file, "r"); try { await h.readFile(); await pause(1); } finally { await h.close(); } })),
    ];
    // A reader in another process, as a virus scanner or an indexer: the engine's replaces must still go through.
    const other = spawn(process.execPath, ["-e", `const fs=require("fs");const t={};process.stdin.on("data",()=>{console.log(JSON.stringify(t));process.exit(0)});(function loop(){try{fs.readFileSync(${JSON.stringify(file)});t.ok=(t.ok||0)+1}catch(e){t[e.code]=(t[e.code]||0)+1}setTimeout(loop,1)})()`], { stdio: ["pipe", "pipe", "inherit"] });
    let otherSaw = "";
    other.stdout.on("data", (d) => (otherSaw += d));
    await pause(200);
    try {
      for (let n = 1; n <= 200; n++) {
        const from = performance.now();
        await atomicJson(file, { n });
        writes.push([from, performance.now()]);
      }
    } finally {
      reading = false;
      other.stdin.end("stop\n");
    }
    await new Promise((r) => other.on("close", r));
    await Promise.all(readers);
    for (const f of failures.slice(0, 10)) {
      const during = writes.filter(([a, b]) => a < f.to && b > f.from).length;
      const before = writes.filter(([, b]) => b <= f.from).at(-1);
      const after = writes.find(([a]) => a >= f.to);
      t.diagnostic(`${f.kind} failed with ${f.error} after ${(f.to - f.from).toFixed(1)} ms; replaces overlapping it ${during}; last replace ended ${before ? (f.from - before[1]).toFixed(1) : "-"} ms before it began; next began ${after ? (after[0] - f.to).toFixed(1) : "-"} ms after it failed`);
    }
    t.diagnostic(`${process.platform}: engine readers ${JSON.stringify(seen)}; another process's readFileSync ${otherSaw.trim()}`);
    assert.deepEqual(failures.map((f) => `${f.kind}: ${f.error}`), [], "an engine reader failed while the record was replaced");
    for (const [k, v] of Object.entries(seen)) assert.ok(v > 0, `the ${k} reader never read`);
    const others = JSON.parse(otherSaw);
    for (const code of Object.keys(others)) assert.ok(["ok", "ENOENT", "EPERM"].includes(code), `the other process met ${code}`);
    // Only Windows may show a reader that cannot see the replaces a failure; elsewhere a rename is atomic for every reader.
    if (process.platform !== "win32") assert.deepEqual(Object.keys(others), ["ok"]);
    assert.deepEqual(await readJson(file), { n: 200 });
    assert.deepEqual((await fs.readdir(dir)).filter((f) => f.endsWith(".tmp")), []);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 10 });
  }
});

const enoent = () => Object.assign(new Error("ENOENT: no such file or directory"), { code: "ENOENT" });

test("on Windows a read of a file being replaced waits for the replace to end, so the engine never holds off its own writer", async () => {
  const file = path.join(os.tmpdir(), "waits-for-replace.json");
  const done = replaceBegins(file);
  let calls = 0;
  const read = readWhileReplaced(file, async () => { calls++; return "new"; }, "win32");
  await pause(20);
  assert.equal(calls, 0, "it read while the replace was under way");
  done();
  assert.equal(await read, "new");
  assert.equal(calls, 1);
});

test("on Windows a read that fails because a replace began while it read waits for the replace and reads again", async () => {
  const file = path.join(os.tmpdir(), "replace-began.json");
  let calls = 0;
  let end = () => {};
  const read = readWhileReplaced(file, async () => {
    if (++calls === 1) { end = replaceBegins(file); throw enoent(); }
    return "new";
  }, "win32");
  await pause(20);
  assert.equal(calls, 1, "it read again before the replace ended");
  end();
  assert.equal(await read, "new");
  assert.equal(calls, 2);
});

test("on Windows a read that fails just after its file's replace ended is tried again", async () => {
  const file = path.join(os.tmpdir(), "replace-ended.json");
  let calls = 0;
  const value = await readWhileReplaced(file, async () => {
    if (++calls === 1) { replaceBegins(file)(); throw enoent(); }
    return "new";
  }, "win32");
  assert.equal(value, "new");
});

test("a file that is really absent is reported at once, with no waiting, on every system", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-absent-"));
  try {
    const file = path.join(dir, "absent.json");
    for (const platform of ["win32", "linux", "darwin"] as const) {
      let calls = 0;
      await assert.rejects(readWhileReplaced(file, async () => { calls++; throw enoent(); }, platform), { code: "ENOENT" });
      assert.equal(calls, 1, `${platform}: an absent file was read again`);
    }
    // EPERM that no replace explains (a file refused by its permissions) is the answer too.
    await assert.rejects(readWhileReplaced(file, async () => { throw Object.assign(new Error("EPERM"), { code: "EPERM" }); }, "win32"), { code: "EPERM" });
    // What finding a file absent costs through readJson, against fs.readFile itself.
    const n = 500;
    let s = performance.now();
    for (let i = 0; i < n; i++) await fs.readFile(file).catch(() => null);
    const plain = (performance.now() - s) / n;
    s = performance.now();
    for (let i = 0; i < n; i++) assert.equal(await readJson(file, null), null);
    const through = (performance.now() - s) / n;
    t.diagnostic(`absent file: fs.readFile ${plain.toFixed(3)} ms, readJson ${through.toFixed(3)} ms`);
    assert.ok(through < plain * 3 + 0.5, `readJson took ${through.toFixed(3)} ms for an absent file, fs.readFile ${plain.toFixed(3)} ms`);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("renameOverSync replaces a file whole", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-rename-sync-"));
  try {
    const file = path.join(dir, "s.json");
    await fs.writeFile(file, "old");
    await fs.writeFile(file + ".tmp", "new");
    renameOverSync(file + ".tmp", file);
    assert.equal(await fs.readFile(file, "utf8"), "new");
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("on Windows a replace waits for the engine's reads of the name already under way, and no longer than three seconds", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-read-first-"));
  try {
    const file = path.join(dir, "r.json");
    await fs.writeFile(file, "old");
    let open = () => {};
    const gate = new Promise<void>((r) => (open = r));
    const read = readWhileReplaced(file, async () => { await gate; return fs.readFile(file, "utf8"); }, "win32");
    await fs.writeFile(file + ".tmp", "new");
    let renamed = false;
    const replace = renameOver(file + ".tmp", file, "win32").then(() => (renamed = true));
    await pause(50);
    assert.equal(renamed, false, "the replace went ahead of a read under way");
    open();
    assert.equal(await read, "old");
    await replace;
    assert.equal(await fs.readFile(file, "utf8"), "new");
    // A read that does not end holds a replace off for three seconds at most.
    let never = () => {};
    const stuck = readWhileReplaced(file, () => new Promise<void>((r) => (never = r)), "win32");
    await fs.writeFile(file + ".tmp", "newer");
    const from = performance.now();
    await renameOver(file + ".tmp", file, "win32");
    const took = performance.now() - from;
    assert.ok(took >= 2900 && took < 6000, `the replace waited ${took.toFixed(0)} ms`);
    never();
    await stuck;
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
