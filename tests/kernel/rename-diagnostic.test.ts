// Temporary diagnostic: what each system returns to a reader and to a writer while a file is replaced by rename.
// It prints counts and never fails; it is removed once the fix it informs is in.
import test from "node:test";
import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";

type Tally = Record<string, number>;
const bump = (t: Tally, k: string) => (t[k] = (t[k] ?? 0) + 1);

const readers: Record<string, (f: string) => Promise<unknown>> = {
  openHold: async (f) => { const h = await fs.open(f, "r"); try { await h.readFile(); await new Promise((r) => setTimeout(r, 1)); } finally { await h.close(); } },
  readFile: (f) => fs.readFile(f, "utf8"),
  stat: (f) => fs.stat(f),
  stream: (f) => new Promise<void>((res, rej) => { const s = createReadStream(f); s.on("data", () => {}); s.on("end", () => res()); s.on("error", rej); }),
};

async function pair(name: string, ms: number, t: any) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-diag-"));
  const file = path.join(dir, "r.json");
  await fs.writeFile(file, JSON.stringify({ n: 0 }));
  const w: Tally = {}, r: Tally = {}, gaps: number[] = [], listed: Tally = {}, lst: Tally = {};
  let stop = false, n = 0;
  const writer = (async () => {
    while (!stop) {
      const temp = `${file}.${++n}.tmp`;
      await fs.writeFile(temp, JSON.stringify({ n }));
      try { await fs.rename(temp, file); bump(w, "ok"); } catch (e: any) { bump(w, e.code ?? String(e.errno)); await fs.rm(temp, { force: true }); }
    }
  })();
  const reader = (async () => {
    let failedAt = 0;
    while (!stop) {
      try {
        await readers[name](file);
        bump(r, "ok");
        if (failedAt) { gaps.push(performance.now() - failedAt); failedAt = 0; }
      } catch (e: any) {
        bump(r, e.code ?? String(e.errno));
        if (!failedAt) failedAt = performance.now();
        const names: string[] = await fs.readdir(dir).catch(() => []);
        bump(listed, `${e.code}:${names.includes("r.json") ? "listed" : "absent"}`);
        await fs.lstat(file).then(() => bump(lst, `${e.code}:lstat-ok`), (e2: any) => bump(lst, `${e.code}:lstat-${e2.code}`));
      }
    }
  })();
  await new Promise((res) => setTimeout(res, ms));
  stop = true;
  await Promise.all([writer, reader]);
  gaps.sort((a, b) => a - b);
  const line = `${process.platform} ${os.release()} reader=${name} writer=${JSON.stringify(w)} reader=${JSON.stringify(r)} afterError=${JSON.stringify(listed)} ${JSON.stringify(lst)} gaps(n=${gaps.length}) median=${gaps[gaps.length >> 1]?.toFixed(2)} max=${gaps.at(-1)?.toFixed(2)}`;
  t.diagnostic(line);
  console.log("[rename-diag]", line);
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 10 });
}

test("diagnostic: a file replaced by rename while it is read", async (t) => {
  for (const name of Object.keys(readers)) await pair(name, 2000, t);
  // A reader in another process (a scanner, another engine's client) holding the file for 20 ms at a time.
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-diag-"));
  const file = path.join(dir, "r.json");
  await fs.writeFile(file, "{}");
  const child = spawn(process.execPath, ["-e", `const fs=require("fs");const end=Date.now()+2000;const t={};while(Date.now()<end){try{const fd=fs.openSync(${JSON.stringify(file)},"r");const s=Date.now();while(Date.now()-s<20);fs.closeSync(fd);t.ok=(t.ok||0)+1}catch(e){t[e.code]=(t[e.code]||0)+1}}console.log(JSON.stringify(t))`], { stdio: ["ignore", "pipe", "inherit"] });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  const w: Tally = {};
  const end = Date.now() + 2000;
  let n = 0;
  while (Date.now() < end) {
    const temp = `${file}.${++n}.tmp`;
    await fs.writeFile(temp, "{}");
    try { await fs.rename(temp, file); bump(w, "ok"); } catch (e: any) { bump(w, e.code); await fs.rm(temp, { force: true }); }
  }
  await new Promise((r) => child.on("close", r));
  const line = `${process.platform} other-process reader(20ms holds)=${out.trim()} writer=${JSON.stringify(w)}`;
  t.diagnostic(line);
  console.log("[rename-diag]", line);
  // What a missing file costs to find absent.
  const missing = path.join(dir, "absent.json");
  const s = performance.now();
  for (let i = 0; i < 1000; i++) await fs.readFile(missing).catch(() => {});
  const cost = `${process.platform} readFile of a missing file: ${((performance.now() - s) / 1000).toFixed(3)} ms each`;
  t.diagnostic(cost);
  console.log("[rename-diag]", cost);
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 10 });
});
