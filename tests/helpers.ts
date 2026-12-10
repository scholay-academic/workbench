import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Engine } from "../packages/engine/engine.ts";
import type { Host, HostFunction } from "../packages/engine/catalogue.ts";

/** A host that answers each function from a script, and records what it was asked. */
export function scriptedHost(answers: Partial<Record<HostFunction, (p: any) => unknown>> = {}) {
  const asked: { fn: HostFunction; params: any }[] = [];
  const host: Host = {
    has: (fn) => fn in answers,
    request: async (fn, params) => {
      asked.push({ fn, params });
      const answer = answers[fn];
      if (!answer) throw new Error(`The host cannot ${fn}`);
      return answer(params) as any;
    },
  };
  return { host, asked };
}

/** An engine on a fresh data folder. Editions are not built at intake unless a test asks for them. */
export async function engineFixture(prefix = "scholay-test-", options: { autoEdition?: boolean } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  const engine = await Engine.open({ dataDir: path.join(root, "data"), autoEdition: options.autoEdition ?? false });
  const { host } = scriptedHost();
  const call = (name: string, input: unknown = {}, h: Host = host) =>
    engine.catalogue.call(name, input, { engine, host: h, caller: "test" }) as Promise<any>;
  const file = async (name: string, content: string | Uint8Array) => {
    const p = path.join(root, name);
    await fs.mkdir(path.dirname(p), { recursive: true });
    await fs.writeFile(p, content);
    return p;
  };
  return {
    root,
    engine,
    store: engine.store,
    library: engine.library,
    call,
    file,
    close: async () => {
      // A background task (an extraction the engine queued on its own) may still be writing into the library;
      // removing the folder under it fails with ENOTEMPTY. Let it finish first, for a few seconds at most.
      await Promise.race([engine.tasks.idle(), new Promise((r) => setTimeout(r, 5000).unref())]);
      engine.close();
      // Engine.close aborts background tasks without waiting for them, so a text-layer read can still be writing
      // under data/Library for a moment (ENOTEMPTY); removing is tried again rather than failing the test.
      await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  };
}

export const blankItem = (title: string, more: Record<string, unknown> = {}) => ({
  title,
  doi: "",
  authors: "",
  keywords: "",
  annotation: "",
  metadata: {},
  ...more,
});
