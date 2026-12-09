// A staging folder and a project of their own for one probe of the sandbox (tests/outputs/probes*.test.ts).
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/** Outside every temporary folder, as a real project is (the repository's own cache folder). */
export const outsideRoot = path.join(import.meta.dirname, "../../node_modules/.cache");

/** A staging folder and a project of their own for one probe, removed after it. */
export async function place(name: string) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), `scholay-probe-${name}-`));
  await fs.mkdir(outsideRoot, { recursive: true });
  const projectRoot = await fs.mkdtemp(path.join(outsideRoot, `scholay-probe-${name}-`));
  const project = path.join(projectRoot, "project");
  const stage = path.join(root, "staging", "b1");
  await fs.mkdir(project, { recursive: true });
  await fs.mkdir(stage, { recursive: true });
  const log = path.join(stage, "log.txt");
  await fs.writeFile(log, "");
  const cleanups: Array<() => Promise<unknown>> = [];
  return {
    root,
    project,
    stage,
    log,
    cleanups,
    async close() {
      for (const c of cleanups.reverse()) await c().catch(() => undefined);
      await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
      await fs.rm(projectRoot, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    },
  };
}

