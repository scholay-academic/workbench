/**
 * The engine process: one per data folder. It opens the store, recovers any
 * unfinished write, starts door 1 and exits once no client has been connected
 * for a while, or when a client asks through `engine.stop`. Started by the plugin, or by hand with `npm run engine`.
 *
 * `npm run engine -- [data folder] --serve [--port N] [--static <folder>] [--origin <origin>]...` also opens the
 * served door (HTTP and WebSocket on 127.0.0.1, token in serve.json); the engine then stays until stopped.
 */
import { Engine, defaultDataDir } from "./engine.ts";
import { liveLock, startServer } from "./doors/rpc/server.ts";
import { parseEngineArgs } from "./args.ts";

async function main() {
  const args = parseEngineArgs(process.argv.slice(2));
  const dataDir = args.dataDir ?? defaultDataDir();
  const serve = args.serve;
  const running = await liveLock(dataDir);
  if (running) {
    console.log(JSON.stringify({ state: "running", port: running.port, pid: running.pid, ...(serve ? { served: "not opened" } : {}) }));
    if (serve) {
      // This process is not the engine; the served door of a running engine is opened by a client of it.
      console.error(`An engine already runs for this data folder (pid ${running.pid}); the served door was not opened. Open it as a client of that engine with engine.serve.`);
      process.exit(1);
    }
    return;
  }
  const engine = await Engine.open({ dataDir, libraryRoot: process.env.SCHOLAY_LIBRARY_ROOT });
  const idleMs = Number(process.env.SCHOLAY_IDLE_MS ?? 60_000);
  const server = await startServer(engine, {
    dataDir,
    idleMs,
    onIdle: () => void stop("idle"),
    serve,
  });
  let stopping = false;
  async function stop(why: string) {
    if (stopping) return;
    stopping = true;
    // The lock stays until the store is closed, so a new engine waits for this one (liveLock) rather than opening
    // the store beside it.
    await server.close({ keepLock: true });
    try {
      engine.close();
    } finally {
      server.releaseLock();
    }
    console.error(`engine stopped: ${why}`);
    process.exit(0);
  }
  // After the answer to engine.stop has gone out: closing the door cuts every connection.
  engine.requestStop = (why) => void setTimeout(() => void stop(why), 100);
  process.on("SIGTERM", () => void stop("SIGTERM"));
  process.on("SIGINT", () => void stop("SIGINT"));
  const served = server.served();
  console.log(JSON.stringify({ state: "started", port: server.port, pid: process.pid, dataDir, ...(served.listening ? { served: served.url, tokenFile: served.tokenFile } : {}) }));
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
