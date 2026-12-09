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
import type { EngineLock } from "../../packages/protocol/wire.ts";
import { nodeCandidatesOf, systemOf } from "../../packages/core/platform.ts";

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

  constructor(
    private readonly enginePath: string,
    private settings: () => LinkSettings,
    private readonly host: HostHandlers,
  ) {}

  onEvent(fn: (event: any) => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** What to do each time a connection is made: an engine that restarted has forgotten what it held in memory. */
  private connected = new Set<() => void>();
  onConnected(fn: () => void) {
    this.connected.add(fn);
    return () => this.connected.delete(fn);
  }

  private async start(): Promise<EngineLock> {
    const { nodePath, dataDir } = this.settings();
    fs.mkdirSync(dataDir, { recursive: true });
    const child = spawn(
      findNode(nodePath),
      ["--experimental-sqlite", "--no-warnings=ExperimentalWarning", this.enginePath, dataDir],
      { detached: true, stdio: ["ignore", "pipe", "pipe"] },
    );
    let errors = "";
    child.stderr?.on("data", (d) => (errors += String(d)));
    return await new Promise<EngineLock>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(errors || "The engine did not start within 15 seconds")), 15_000);
      let out = "";
      child.stdout?.on("data", (d) => {
        out += String(d);
        if (!out.includes("\n")) return;
        clearTimeout(timer);
        const lock = readLock(dataDir);
        if (lock) {
          child.unref();
          resolve(lock);
        } else reject(new Error(errors || out));
      });
      child.on("exit", (code) => {
        clearTimeout(timer);
        const lock = readLock(dataDir);
        if (lock) resolve(lock);
        else reject(new Error(errors.trim() || `The engine exited with code ${code}`));
      });
      child.on("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
    });
  }

  private async connect(): Promise<EngineClient> {
    const { dataDir } = this.settings();
    const lock = readLock(dataDir) ?? (await this.start());
    const { client, engine } = await EngineClient.connect(lock.port, lock.token, this.host, "obsidian");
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
