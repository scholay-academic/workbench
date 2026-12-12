/**
 * The command's link to the engine, by the same lock rules the plugin follows: one engine per data folder,
 * found through `engine.lock` (its process alive), or started and waited for until it has written its lock.
 * It holds no rule: what an engine does is the engine's.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { EngineClient, type HostHandlers } from "../../packages/protocol/client.ts";
import { doorAnswers } from "../../packages/protocol/socket.ts";
import type { EngineLock } from "../../packages/protocol/wire.ts";
import { dataDirOf, systemOf } from "../../packages/core/platform.ts";
import { t } from "./i18n.ts";

/** The data folder when none is named: the same as the engine's own (`SCHOLAY_DATA_DIR`, then the system's place). */
export const defaultDataDir = () => dataDirOf({ system: systemOf(process.platform), home: os.homedir(), env: process.env });

/**
 * Whether the process a lock names is running. EPERM (a process of another user) counts as running, as it does
 * for the engine itself (doors/rpc/server.ts), which then refuses to start a second engine; the plugin's link
 * counts it as no engine and leaves the engine to refuse. Either way nothing is started beside it.
 */
function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e: any) {
    return e?.code === "EPERM";
  }
}

/** The lock of the engine running for a data folder, or null when none runs. */
export function readLock(dataDir: string): EngineLock | null {
  try {
    const lock = JSON.parse(fs.readFileSync(path.join(dataDir, "engine.lock"), "utf8")) as EngineLock;
    return alive(lock.pid) ? lock : null;
  } catch {
    return null;
  }
}

/**
 * How to start the engine: the bundled `engine.mjs` beside this program when it was built (dist/cli), or the
 * engine's source through tsx when it runs from the repository.
 */
export function engineCommand(): { args: string[]; cwd: string; fromSource: boolean } {
  const flags = ["--experimental-sqlite", "--no-warnings=ExperimentalWarning"];
  const bundled = fileURLToPath(new URL("./engine.mjs", import.meta.url));
  if (fs.existsSync(bundled)) return { args: [...flags, bundled], cwd: path.dirname(bundled), fromSource: false };
  const root = fileURLToPath(new URL("../../", import.meta.url));
  return { args: [...flags, "--import", "tsx", path.join(root, "packages", "engine", "main.ts")], cwd: root, fromSource: true };
}

/** Whether this program runs from the repository's source rather than from a build. */
export const fromSource = () => engineCommand().fromSource;

/** Where a started engine's own output goes: the engine's messages are not the command's. Outside the data folder. */
export const engineLogPath = (dataDir: string) =>
  path.join(os.tmpdir(), `scholay-engine-${createHash("sha256").update(path.resolve(dataDir)).digest("hex").slice(0, 12)}.log`);

/**
 * Open the log for writing, as the person's own file only: in a temporary folder shared between users (Linux's
 * /tmp) another user could have made it first, under the name they can work out.
 */
function openLog(log: string) {
  const nofollow = fs.constants.O_NOFOLLOW ?? 0;
  const fd = fs.openSync(log, fs.constants.O_WRONLY | fs.constants.O_CREAT | nofollow, 0o600);
  const stat = fs.fstatSync(fd);
  if (!stat.isFile() || (process.getuid && stat.uid !== process.getuid())) {
    fs.closeSync(fd);
    throw new Error(t("The engine's log {path} belongs to someone else; remove it or start the engine from another account", { path: log }));
  }
  fs.ftruncateSync(fd, 0);
  if (process.platform !== "win32") fs.fchmodSync(fd, 0o600);
  return fd;
}

export type StartOptions = { idleSeconds?: number };

/**
 * A lock whose process is alive but whose door refuses: the engine that wrote it is gone (ended by the system, which
 * removes nothing) and another process has its number, as Windows soon gives numbers out again. The engine itself
 * starts over such a lock (doors/rpc/server.ts, liveLock), after watching its door for some seconds; so does the
 * command. When the door answers after all (it had refused for a moment only), the engine started exits and the
 * running one is the answer.
 */
async function leftBehind(lock: EngineLock | null) {
  return !!lock && !(await doorAnswers(lock.port));
}

/** Start an engine for a data folder and wait for its lock. When another one wins the race, its lock is the answer. */
export async function startEngine(dataDir: string, options: StartOptions = {}): Promise<{ lock: EngineLock; started: boolean }> {
  const running = readLock(dataDir);
  const past = (await leftBehind(running)) ? running : null;
  if (running && !past) return { lock: running, started: false };
  const fresh = () => {
    const lock = readLock(dataDir);
    return lock && lock.token !== past?.token ? lock : null;
  };
  fs.mkdirSync(dataDir, { recursive: true });
  const { args, cwd } = engineCommand();
  const log = engineLogPath(dataDir);
  const out = openLog(log);
  const env = { ...process.env };
  if (options.idleSeconds !== undefined) env.SCHOLAY_IDLE_MS = String(Math.round(options.idleSeconds * 1000));
  const child = spawn(process.execPath, [...args, dataDir], { cwd, env, detached: true, stdio: ["ignore", out, out] });
  fs.closeSync(out);
  const said = () => {
    try {
      return fs.readFileSync(log, "utf8").trim();
    } catch {
      return "";
    }
  };
  return await new Promise((resolve, reject) => {
    let done = false;
    const finish = (fn: () => void) => {
      if (done) return;
      done = true;
      clearInterval(poll);
      clearTimeout(timer);
      fn();
    };
    const poll = setInterval(() => {
      const lock = fresh();
      if (lock)
        finish(() => {
          child.unref();
          resolve({ lock, started: lock.pid === child.pid });
        });
    }, 50);
    const timer = setTimeout(() => finish(() => reject(new Error(said() || t("The engine did not start within {seconds} seconds", { seconds: 30 })))), 30_000);
    child.on("exit", async (code) => {
      const now = readLock(dataDir);
      const lock = fresh() ?? ((await leftBehind(now)) ? null : now);
      finish(() => (lock ? resolve({ lock, started: false }) : reject(new Error(said() || t("The engine exited with code {code}", { code: String(code) })))));
    });
    child.on("error", (e) => finish(() => reject(e)));
  });
}

/** The lock names a process that does not answer on its door with the lock's token: not this data folder's engine. */
export class StaleLock extends Error {
  constructor(readonly lock: EngineLock) {
    super(t("The lock in this data folder names process {pid}, which does not answer as its engine; the engine may have been cut off and the number reused by another program. Nothing was done to that process.", { pid: String(lock.pid) }));
  }
}

/**
 * Connect with the lock's port and token. Only the engine that wrote the lock holds the token, so a connection
 * that is answered proves the engine; anything else is a stale lock.
 */
async function attach(lock: EngineLock, host: HostHandlers, waitMs = 5000) {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new StaleLock(lock)), waitMs);
  });
  const connecting = EngineClient.connect(lock.port, lock.token, host, "scholay-cli");
  try {
    const { client, engine, connection } = await Promise.race([connecting, late]);
    return { client, engine, connection, lock };
  } catch (e) {
    // A connection that is answered after the wait is let go.
    connecting.then((r) => r.client.close(), () => undefined);
    throw e instanceof StaleLock ? e : new StaleLock(lock);
  } finally {
    clearTimeout(timer);
  }
}

/** Connect to the engine of a data folder, starting it when none runs (as the plugin does) unless told not to. */
export async function connect(dataDir: string, host: HostHandlers, options: { start: boolean }) {
  let lock = readLock(dataDir);
  if ((!lock || (await leftBehind(lock))) && options.start) lock = (await startEngine(dataDir)).lock;
  if (!lock) return null;
  return await attach(lock, host);
}

/** Wait until the lock of an engine that was asked to stop is gone. */
export async function waitForStop(dataDir: string, lock: EngineLock, waitMs = 15_000) {
  const until = Date.now() + waitMs;
  while (Date.now() < until) {
    const now = readLock(dataDir);
    if (!now || now.pid !== lock.pid || now.token !== lock.token) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
}
