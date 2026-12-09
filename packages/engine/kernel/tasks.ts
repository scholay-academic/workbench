/**
 * Background tasks (plan, 2.2): extraction, OCR, rendering and index refresh.
 * Each has a key made of its kind, the file version and its parameters; a key
 * that is queued, running or done is never run again. Tasks survive a restart:
 * one that was running when the engine stopped is queued again. They are not
 * assistant jobs and do not make a project busy.
 */
import { randomUUID } from "node:crypto";
import type { Task } from "../../core/sources.ts";
import type { Store } from "../store/store.ts";
import type { EventBus } from "./events.ts";

export type TaskContext = {
  signal: AbortSignal;
  progress: (done: number, total: number) => void;
};
export type Runner = (params: Record<string, unknown>, ctx: TaskContext) => Promise<unknown>;

export class Tasks {
  private runners = new Map<string, Runner>();
  private running = new Map<string, AbortController>();
  private stopped = false;
  private idleWaiters: (() => void)[] = [];

  constructor(
    private readonly store: Store,
    private readonly events: EventBus,
    private readonly concurrency = 1,
  ) {}

  register(kind: string, runner: Runner) {
    this.runners.set(kind, runner);
  }

  /** Put back what a stopped engine left running, then start working. */
  start() {
    for (const t of this.store.rows<Task>("tasks", "WHERE state = 'running'"))
      this.save({ ...t, state: "queued", startedAt: undefined });
    this.pump();
  }

  stop() {
    this.stopped = true;
    for (const c of this.running.values()) c.abort();
  }

  private save(t: Task) {
    this.store.put("tasks", { id: t.id, key: t.key, state: t.state }, t);
    this.events.emit({ type: "tasks/changed", task: t });
  }

  get(id: string) {
    return this.store.row<Task>("tasks", id);
  }

  list(state?: Task["state"]) {
    return state
      ? this.store.rows<Task>("tasks", "WHERE state = ? ORDER BY rowid", state)
      : this.store.rows<Task>("tasks", "ORDER BY rowid");
  }

  /** Queue a task, unless the same key is already queued, running or done. */
  enqueue(kind: string, key: string, params: Record<string, unknown>): Task {
    if (!this.runners.has(kind)) throw new Error(`No runner for ${kind}`);
    const same = this.store
      .rows<Task>("tasks", "WHERE key = ? ORDER BY rowid DESC", key)
      .find((t) => t.state === "queued" || t.state === "running" || t.state === "done");
    if (same) return same;
    const task: Task = { id: randomUUID(), kind, key, params, state: "queued", createdAt: Date.now() };
    this.save(task);
    this.pump();
    return task;
  }

  cancel(id: string) {
    const t = this.get(id);
    if (!t) return null;
    if (t.state === "queued") this.save({ ...t, state: "cancelled", endedAt: Date.now() });
    else if (t.state === "running") this.running.get(id)?.abort();
    return this.get(id);
  }

  /** Resolves when nothing is queued or running. */
  idle() {
    if (!this.busy()) return Promise.resolve();
    return new Promise<void>((r) => this.idleWaiters.push(r));
  }

  busy() {
    return this.running.size > 0 || this.list("queued").length > 0;
  }

  private pump() {
    if (this.stopped) return;
    while (this.running.size < this.concurrency) {
      const next = this.list("queued")[0];
      if (!next) break;
      void this.run(next);
    }
    if (!this.busy()) {
      const waiters = this.idleWaiters.splice(0);
      for (const w of waiters) w();
    }
  }

  private async run(task: Task) {
    const controller = new AbortController();
    this.running.set(task.id, controller);
    let current: Task = { ...task, state: "running", startedAt: Date.now() };
    this.save(current);
    let lastSaved = 0;
    try {
      const result = await this.runners.get(task.kind)!(task.params, {
        signal: controller.signal,
        progress: (done, total) => {
          current = { ...current, progress: { done, total } };
          if (Date.now() - lastSaved > 500 || done === total) {
            lastSaved = Date.now();
            this.save(current);
          }
        },
      });
      current = { ...current, state: controller.signal.aborted ? "cancelled" : "done", result, endedAt: Date.now() };
    } catch (e: any) {
      current = {
        ...current,
        state: controller.signal.aborted ? "cancelled" : "failed",
        error: e?.message ?? String(e),
        endedAt: Date.now(),
      };
    } finally {
      this.running.delete(task.id);
    }
    if (!this.stopped) this.save(current);
    else {
      // The engine is closing: the task is put back as queued on the next start.
      try {
        if (current.state !== "cancelled") this.save(current);
      } catch {
        // The store is already closed.
      }
    }
    this.pump();
  }
}
