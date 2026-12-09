/**
 * The engine process: one per data folder. It opens the store, recovers any
 * unfinished write, starts door 1 and exits once no client has been connected
 * for a while. Started by the plugin, or by hand with `npm run engine`.
 */
import { Engine, defaultDataDir } from "./engine.ts";
import { readLock, startServer } from "./doors/rpc/server.ts";

async function main() {
  const dataDir = process.argv[2] || defaultDataDir();
  const running = readLock(dataDir);
  if (running) {
    console.log(JSON.stringify({ state: "running", port: running.port, pid: running.pid }));
    return;
  }
  const engine = await Engine.open({ dataDir, libraryRoot: process.env.SCHOLAY_LIBRARY_ROOT });
  const idleMs = Number(process.env.SCHOLAY_IDLE_MS ?? 60_000);
  const server = await startServer(engine, {
    dataDir,
    idleMs,
    onIdle: () => void stop("idle"),
  });
  let stopping = false;
  async function stop(why: string) {
    if (stopping) return;
    stopping = true;
    await server.close();
    engine.close();
    console.error(`engine stopped: ${why}`);
    process.exit(0);
  }
  process.on("SIGTERM", () => void stop("SIGTERM"));
  process.on("SIGINT", () => void stop("SIGINT"));
  console.log(JSON.stringify({ state: "started", port: server.port, pid: process.pid, dataDir }));
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
