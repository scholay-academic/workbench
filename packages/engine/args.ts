/**
 * The engine's command line: `[data folder] [--serve] [--port N] [--static <folder>] [--origin <origin>]...`.
 * Any of the served door's options opens the served door; its port is checked as `engine.serve` checks it.
 */
import type { ServedOptions } from "./doors/served/server.ts";
import { servedOriginPattern, servedPorts } from "./doors/served/limits.ts";

export function parseEngineArgs(args: string[]): { dataDir: string | null; serve?: ServedOptions } {
  let dataDir: string | null = null;
  let serve: ServedOptions | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const value = () => {
      const v = args[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === "--serve") serve ??= {};
    else if (a === "--port") {
      const v = value();
      const port = /^\d+$/.test(v) ? Number(v) : NaN;
      if (!Number.isInteger(port) || port < servedPorts.min || port > servedPorts.max)
        throw new Error(`--port takes a whole number from ${servedPorts.min} to ${servedPorts.max}, not ${v}`);
      (serve ??= {}).port = port;
    } else if (a === "--static") (serve ??= {}).staticDir = value();
    else if (a === "--origin") {
      const v = value();
      if (!servedOriginPattern.test(v)) throw new Error(`--origin takes a scheme and a host, such as vscode-webview://id, not ${v}`);
      ((serve ??= {}).origins ??= []).push(v);
    }
    else if (a.startsWith("--")) throw new Error(`Unknown option ${a}`);
    else if (dataDir !== null) throw new Error(`One data folder only, not also ${a}`);
    else dataDir = a;
  }
  return { dataDir, serve };
}
