/**
 * The engine process: one per data folder. It opens the store, recovers any
 * unfinished write, starts door 1 and exits once no client has been connected
 * for a while, or when a client asks through `engine.stop`. Started by the plugin, or by hand with `npm run engine`.
 *
 * `npm run engine -- [data folder] --serve [--port N] [--static <folder>] [--origin <origin>]...` also opens the
 * served door (HTTP and WebSocket on 127.0.0.1, token in serve.json); the engine then stays until stopped.
 */
import { Engine, defaultDataDir } from "./engine.ts";
import { claimDataFolder, startServer } from "./doors/rpc/server.ts";
import { parseEngineArgs } from "./args.ts";

async function main() {
  const args = parseEngineArgs(process.argv.slice(2));
  const dataDir = args.dataDir ?? defaultDataDir();
  const serve = args.serve;
  // The claim on the data folder comes before the store is opened and goes only once it is closed, so no two engines
  // open one store, whether started together or while another is stopping (doors/rpc/server.ts).
  const claimed = await claimDataFolder(dataDir);
  if ("running" in claimed) {
    const running = claimed.running;
    console.log(JSON.stringify({ state: "running", port: running.port, pid: running.pid, ...(serve ? { served: "not opened" } : {}) }));
    if (serve) {
      // This process is not the engine; the served door of a running engine is opened by a client of it.
      console.error(`An engine already runs for this data folder (pid ${running.pid}); the served door was not opened. Open it as a client of that engine with engine.serve.`);
      process.exit(1);
    }
    return;
  }
  const { claim } = claimed;
  let engine: Engine;
  try {
    engine = await Engine.open({ dataDir, libraryRoot: process.env.SCHOLAY_LIBRARY_ROOT });
  } catch (e) {
    claim.release();
    throw e;
  }
  const idleMs = Number(process.env.SCHOLAY_IDLE_MS ?? 60_000);
  let server: Awaited<ReturnType<typeof startServer>>;
  try {
    server = await startServer(engine, {
      dataDir,
      idleMs,
      onIdle: () => void stop("idle"),
      serve,
    });
  } catch (e) {
    try {
      engine.close();
    } finally {
      claim.release();
    }
    throw e;
  }
  let stopping = false;
  async function stop(why: string) {
    if (stopping) return;
    stopping = true;
    // The claim says this engine is stopping, so a new one waits for it however long closing the store takes; the
    // lock and then the claim go once the store is closed.
    claim.stopping();
    await server.close({ keepLock: true });
    try {
      engine.close();
    } finally {
      server.releaseLock();
      claim.release();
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
