import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Store } from "../../packages/engine/store/store.ts";
import { EventBus } from "../../packages/engine/kernel/events.ts";
import { Tasks } from "../../packages/engine/kernel/tasks.ts";

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-tasks-"));
  const store = new Store(path.join(root, "s.sqlite"));
  return { root, store, close: async () => { store.close(); await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); } };
}

test("the same key is never run twice; a failed one can be run again", async () => {
  const f = await fixture();
  try {
    const tasks = new Tasks(f.store, new EventBus());
    let runs = 0;
    tasks.register("count", async (p) => { runs++; if (p.fail) throw new Error("no"); return { n: runs }; });
    tasks.start();
    const a = tasks.enqueue("count", "k1", {});
    const b = tasks.enqueue("count", "k1", {});
    assert.equal(a.id, b.id);
    await tasks.idle();
    assert.equal(tasks.enqueue("count", "k1", {}).state, "done");
    assert.equal(runs, 1);
    const bad = tasks.enqueue("count", "k2", { fail: true });
    await tasks.idle();
    assert.equal(tasks.get(bad.id)?.state, "failed");
    assert.equal(tasks.get(bad.id)?.error, "no");
    const again = tasks.enqueue("count", "k2", {});
    assert.notEqual(again.id, bad.id);
    await tasks.idle();
    assert.equal(tasks.get(again.id)?.state, "done");
  } finally {
    await f.close();
  }
});

test("a task running when the engine stopped is queued again and finishes on the next start", async () => {
  const f = await fixture();
  try {
    const first = new Tasks(f.store, new EventBus());
    first.register("slow", (_p, ctx) => new Promise((resolve, reject) => {
      ctx.signal.addEventListener("abort", () => reject(new Error("stopped")));
      setTimeout(resolve, 10_000);
    }));
    first.start();
    const t = first.enqueue("slow", "k", {});
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(first.get(t.id)?.state, "running");
    first.stop();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(f.store.row<any>("tasks", t.id)?.state, "running", "a stopped engine leaves it as it was");
    const second = new Tasks(f.store, new EventBus());
    second.register("slow", async () => "ok");
    second.start();
    await second.idle();
    assert.equal(second.get(t.id)?.state, "done");
    assert.equal(second.get(t.id)?.result, "ok");
  } finally {
    await f.close();
  }
});

test("cancelling stops a queued or a running task", async () => {
  const f = await fixture();
  try {
    const tasks = new Tasks(f.store, new EventBus());
    tasks.register("wait", (_p, ctx) => new Promise((_r, reject) => ctx.signal.addEventListener("abort", () => reject(new Error("aborted")))));
    tasks.start();
    const a = tasks.enqueue("wait", "a", {});
    const b = tasks.enqueue("wait", "b", {});
    assert.equal(tasks.cancel(b.id)?.state, "cancelled");
    tasks.cancel(a.id);
    await tasks.idle();
    assert.equal(tasks.get(a.id)?.state, "cancelled");
  } finally {
    await f.close();
  }
});
