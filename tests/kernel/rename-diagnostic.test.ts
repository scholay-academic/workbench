// Temporary diagnostic: can a file be found absent on Windows when no rename of it is under way in this process?
// It prints counts and never fails; it is removed once the fix it informs is in.
import test from "node:test";
import fs from "node:fs/promises";
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";

type Tally = Record<string, number>;
const bump = (t: Tally, k: string) => (t[k] = (t[k] ?? 0) + 1);

async function run(label: string, file: string, ms: number, t: any, during?: () => { stop: () => Promise<string> }) {
  const w: Tally = {}, after: Tally = {};
  const extra = during?.();
  const end = Date.now() + ms;
  let n = 0;
  while (Date.now() < end) {
    const temp = `${file}.${++n}.tmp`;
    await fs.writeFile(temp, JSON.stringify({ n }));
    for (;;) {
      try { await fs.rename(temp, file); bump(w, "ok"); break; } catch (e: any) { bump(w, e.code); if (e.code !== "EPERM") { await fs.rm(temp, { force: true }); break; } await new Promise((r) => setImmediate(r)); }
    }
    // No rename of the file is under way in this process now.
    for (const [k, read] of [["stat", () => fs.stat(file)], ["readFile", () => fs.readFile(file)], ["open", async () => (await fs.open(file, "r")).close()]] as const) {
      try { await read(); bump(after, `${k}:ok`); } catch (e: any) { bump(after, `${k}:${e.code}`); }
    }
  }
  const other = extra ? await extra.stop() : "";
  const line = `${process.platform} ${label}: renames ${JSON.stringify(w)}; reads with no rename under way ${JSON.stringify(after)} ${other}`;
  t.diagnostic(line);
  console.log("[rename-diag]", line);
}

test("diagnostic: reads between renames", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-diag-"));
  const file = path.join(dir, "r.json");
  await fs.writeFile(file, "{}");
  await run("alone", file, 3000, t);
  await run("with another process reading", file, 3000, t, () => {
    const child = spawn(process.execPath, ["-e", `const fs=require("fs");const t={};process.stdin.on("data",()=>{console.log(JSON.stringify(t));process.exit(0)});(function loop(){try{fs.readFileSync(${JSON.stringify(file)});t.ok=(t.ok||0)+1}catch(e){t[e.code]=(t[e.code]||0)+1}setTimeout(loop,1)})()`], { stdio: ["pipe", "pipe", "inherit"] });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    return { stop: async () => { const closed = new Promise((r) => child.on("close", r)); child.stdin.end("stop\n"); await closed; return `other process ${out.trim()}`; } };
  });
  await run("with a plain in-process reader", file, 3000, t, () => {
    let on = true;
    const tally: Tally = {};
    const loop = (async () => { while (on) { await fs.readFile(file).then(() => bump(tally, "ok"), (e) => bump(tally, e.code)); } })();
    return { stop: async () => { on = false; await loop; return `in-process reader ${JSON.stringify(tally)}`; } };
  });
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 10 });
});
