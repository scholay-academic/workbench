/**
 * The plugin's link to the engine. It finds a running engine through the lock
 * in the data folder, or starts one, and connects over door 1. It holds no
 * rule: it calls operations by name and answers the engine's host requests.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EngineClient, type HostHandlers } from "../../packages/protocol/client.ts";
import { doorAnswers } from "../../packages/protocol/socket.ts";
import type { EngineLock } from "../../packages/protocol/wire.ts";
import { nodeCandidatesOf, systemOf } from "../../packages/core/platform.ts";
import { unmetNeeds, type EngineVersion, type Needs } from "../../packages/protocol/version.ts";
import { pluginNeeds, pluginVersion, releasesPage } from "./needs.ts";
import { t } from "./i18n.ts";

export type LinkSettings = { nodePath: string; dataDir: string };

const nodeCandidates = () => nodeCandidatesOf({ system: systemOf(process.platform), home: os.homedir(), env: process.env });

export function findNode(configured: string) {
  if (configured) return configured;
  return nodeCandidates().find((p) => fs.existsSync(p)) ?? "node";
}

function readLock(dataDir: string): EngineLock | null {
  try {
    const lock = JSON.parse(fs.readFileSync(path.join(dataDir, "engine.lock"), "utf8")) as EngineLock;
    process.kill(lock.pid, 0);
    return lock;
  } catch {
    return null;
  }
}

export class EngineLink {
  private client: EngineClient | null = null;
  private connecting: Promise<EngineClient> | null = null;
  private listeners = new Set<(event: any) => void>();
  info: any = null;
  lastError = "";
  /** The engine answering is another build than the engine file this plugin ships: it was started by another vault's plugin, or before an update. */
  otherBuild = false;
  /** What the engine that answered said of its version. */
  version: EngineVersion | null = null;

  constructor(
    private readonly enginePath: string,
    private settings: () => LinkSettings,
    private readonly host: HostHandlers,
    /** What this plugin needs of the engine; stated once in needs.ts, given here only by a test. */
    private readonly needs: Needs = pluginNeeds,
  ) {}

  onEvent(fn: (event: any) => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** What to do each time a connection is made: an engine that restarted has forgotten what it held in memory. */
  private connected = new Set<() => void>();
  /** Told when the engine that answered is not one this plugin works with, with the words to show. */
  private refused = new Set<(said: string) => void>();
  onRefused(fn: (said: string) => void) {
    this.refused.add(fn);
    return () => this.refused.delete(fn);
  }
  onConnected(fn: () => void) {
    this.connected.add(fn);
    return () => this.connected.delete(fn);
  }

  /**
   * Start an engine and wait for its lock. `past` is a lock left behind by an engine that is gone (its door refuses
   * though its process number is in use again, as Windows soon gives numbers out again): the lock to wait for is a
   * new one. The engine itself starts over such a lock (doors/rpc/server.ts, liveLock), after watching its door for
   * some seconds; when that door answers after all (it had refused for a moment only), the engine started says one
   * runs and exits, and the running engine's lock is the answer.
   */
  private async start(past: EngineLock | null = null): Promise<EngineLock> {
    const { nodePath, dataDir } = this.settings();
    const fresh = () => {
      const lock = readLock(dataDir);
      return lock && lock.token !== past?.token ? lock : null;
    };
    const answering = async () => {
      const lock = fresh() ?? readLock(dataDir);
      return lock && (lock.token !== past?.token || (await doorAnswers(lock.port))) ? lock : null;
    };
    if (!fs.existsSync(this.enginePath))
      throw new Error(t("Scholay's engine is not beside the plugin. Run the command “Download Scholay's engine”, or install the release {version} with its engine from {page}.", { version: pluginVersion, page: releasesPage }));
    fs.mkdirSync(dataDir, { recursive: true });
    const child = spawn(
      findNode(nodePath),
      ["--experimental-sqlite", "--no-warnings=ExperimentalWarning", this.enginePath, dataDir],
      { detached: true, stdio: ["ignore", "pipe", "pipe"] },
    );
    let errors = "";
    child.stderr?.on("data", (d) => (errors += String(d)));
    return await new Promise<EngineLock>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(errors || "The engine did not start within 30 seconds")), 30_000);
      let out = "";
      child.stdout?.on("data", (d) => {
        out += String(d);
        if (!out.includes("\n")) return;
        clearTimeout(timer);
        void answering().then((lock) => {
          if (lock) {
            child.unref();
            resolve(lock);
          } else reject(new Error(errors || out));
        });
      });
      child.on("exit", (code) => {
        clearTimeout(timer);
        void answering().then((lock) => (lock ? resolve(lock) : reject(new Error(errors.trim() || `The engine exited with code ${code}`))));
      });
      child.on("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
    });
  }

  private async connect(): Promise<EngineClient> {
    const { dataDir } = this.settings();
    const found = readLock(dataDir);
    const lock = found && (await doorAnswers(found.port)) ? found : await this.start(found);
    const { client, engine, protocol } = await EngineClient.connect(lock.port, lock.token, this.host, "obsidian");
    // The engine's version and protocol, checked against what this plugin needs before anything else is asked of it.
    let running: EngineVersion;
    try {
      running = await client.call<EngineVersion>("system.version", {});
    } catch {
      // An engine from before the protocol was stated speaks its first version.
      running = { engine: String(engine?.version ?? ""), protocol: protocol || "1.0.0", build: String(engine?.build ?? ""), node: "" };
    }
    this.version = running;
    const unmet = unmetNeeds(this.needs, running);
    if (unmet.length) {
      client.close();
      const refusal = this.mismatch(running);
      for (const fn of this.refused) fn(refusal);
      throw new Error(refusal);
    }
    this.info = engine;
    client.onEvent((e) => {
      for (const l of this.listeners) l(e);
    });
    client.onClose(() => {
      if (this.client === client) this.client = null;
    });
    this.client = client;
    this.lastError = "";
    try {
      const own = createHash("sha256").update(fs.readFileSync(this.enginePath)).digest("hex").slice(0, 12);
      const running = (await client.call<{ build?: string }>("engine.info", {})).build ?? "";
      this.otherBuild = running !== own;
    } catch {
      this.otherBuild = false;
    }
    for (const fn of this.connected) queueMicrotask(fn);
    return client;
  }

  /** Why this plugin will not work with the engine that answered, and how to get the one it needs. */
  private mismatch(running: EngineVersion) {
    const said = t("Scholay's engine {running} (protocol {protocol}) does not work with this plugin, which needs engine {engine} and protocol {needed}.", {
      running: running.engine || "?",
      protocol: running.protocol || "?",
      engine: this.needs.engine,
      needed: this.needs.protocol,
    });
    let own = "";
    try {
      own = createHash("sha256").update(fs.readFileSync(this.enginePath)).digest("hex").slice(0, 12);
    } catch {
      // No engine file beside the plugin.
    }
    // The engine beside the plugin is itself the wrong one (an update replaced main.js only), or another one is running.
    const how =
      running.build && running.build === own
        ? t("Run the command “Download Scholay's engine” to put engine {version} beside the plugin, or install the release {version} with its engine from {page}.", { version: pluginVersion, page: releasesPage })
        : t("An engine started by another vault or an earlier plugin is still running. Close every other vault that uses Scholay, wait a minute, then reload this one; it then starts the engine beside this plugin.");
    return t("{said} {how}", { said, how });
  }

  async call<T = any>(method: string, params: unknown = {}): Promise<T> {
    if (!this.client) {
      this.connecting ??= this.connect().finally(() => (this.connecting = null));
      try {
        await this.connecting;
      } catch (e: any) {
        this.lastError = e?.message ?? String(e);
        throw e;
      }
    }
    return this.client!.call<T>(method, params);
  }

  close() {
    this.client?.close();
    this.client = null;
  }
}
