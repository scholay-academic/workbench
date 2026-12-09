/**
 * Programs a build runs (distillation, 7.1): in a macOS sandbox with no
 * network, writes confined to the staging folder and the system's temporary
 * folders, and the project folder unreadable. TeX also runs with paranoid
 * file access, so it reads nothing by absolute path outside its own trees.
 * A program has a time limit and can be stopped.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { tr } from "../../core/i18n.ts";
import { OperationError } from "../errors.ts";

export const programLimitMs = 20 * 60_000;

const real = (p: string) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};
const quote = (p: string) => `"${p.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;

/** The sandbox profile: everything readable but the denied folders, nothing writable but the allowed ones, no network. */
/** LibreOffice's own single-instance socket: the one thing it must create outside staging, since a socket's path has to be short. */
const officeSocket = String.raw`#"^(/private)?/tmp/OSL_PIPE_[0-9]+_SingleOfficeIPC_[0-9a-f]+$"`;

export function sandboxProfile(options: { write: string[]; deny: string[]; office?: boolean }) {
  const write = [...new Set(options.write.flatMap((p) => [p, real(p)]))];
  const deny = [...new Set(options.deny.flatMap((p) => [p, real(p)]))];
  return [
    "(version 1)",
    "(allow default)",
    "(deny network*)",
    "(deny file-write*)",
    `(allow file-write* ${write.map((p) => `(subpath ${quote(p)})`).join(" ")} (literal "/dev/null") (literal "/dev/tty") (regex #"^/dev/fd/") (literal "/dev/dtracehelper"))`,
    ...(options.office ? [`(allow file-write* (regex ${officeSocket}))`, `(allow network* (regex ${officeSocket}))`] : []),
    // Last, so it holds wherever the project is: it can be neither read nor written, even under a temporary folder.
    ...(deny.length ? [`(deny file-read* ${deny.map((p) => `(subpath ${quote(p)})`).join(" ")})`, `(deny file-write* ${deny.map((p) => `(subpath ${quote(p)})`).join(" ")})`] : []),
  ].join("\n");
}

/** Where command-line tools live when the engine was started from an app with a short PATH. */
export const toolPath = () =>
  [...new Set(["/Library/TeX/texbin", "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin", ...(process.env.PATH ?? "").split(path.delimiter).filter(Boolean)])].join(path.delimiter);

export function findProgram(name: string, extra: string[] = []) {
  for (const dir of [...extra, ...toolPath().split(path.delimiter)]) {
    const p = path.join(dir, name);
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return p;
    } catch {
      // Not here.
    }
  }
  return null;
}

export type RunOptions = {
  cwd: string;
  /** The staging folder: the only place the program may write, besides temporary folders. */
  stage: string;
  /** Folders the program may not read: the project. */
  deny: string[];
  env?: Record<string, string>;
  log: string;
  signal?: AbortSignal;
  limitMs?: number;
  /** Further folders the program may write (a tool's own profile folder inside staging is already covered). */
  write?: string[];
  /** The program starts LibreOffice, which needs its own local socket in /tmp. Nothing else of the network is opened. */
  office?: boolean;
};

/** Run one program in the sandbox, its output appended to the log. Resolves with the exit code. */
export async function runSandboxed(program: string, args: string[], options: RunOptions): Promise<{ code: number; stopped: boolean; timedOut: boolean }> {
  if (process.platform !== "darwin") throw new OperationError("unavailable", tr("Builds need the macOS sandbox; this system has none"));
  const profile = path.join(options.stage, ".scholay-sandbox.sb");
  const tmp = path.join(options.stage, ".tmp");
  await fsp.mkdir(tmp, { recursive: true });
  await fsp.writeFile(profile, sandboxProfile({ write: [options.stage, os.tmpdir(), "/private/var/folders", ...(options.write ?? [])], deny: options.deny, office: options.office }));
  await fsp.appendFile(options.log, `\n$ ${path.basename(program)} ${args.join(" ")}\n`);
  const out = fs.createWriteStream(options.log, { flags: "a" });
  return new Promise((resolve, reject) => {
    const child = spawn("/usr/bin/sandbox-exec", ["-f", profile, program, ...args], {
      cwd: options.cwd,
      env: {
        PATH: toolPath(),
        HOME: os.homedir(),
        LANG: "en_US.UTF-8",
        LC_ALL: "en_US.UTF-8",
        TMPDIR: tmp,
        // TeX: caches inside staging; no shell; nothing read or written by absolute path outside its trees.
        TEXMFVAR: path.join(options.stage, ".texmf-var"),
        openin_any: "p",
        openout_any: "p",
        shell_escape: "f",
        ...(options.office ? { OSL_SOCKET_PATH: "/tmp" } : {}),
        ...options.env,
      },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    let stopped = false;
    let timedOut = false;
    const kill = () => {
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, options.limitMs ?? programLimitMs);
    const onAbort = () => {
      stopped = true;
      kill();
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });
    if (options.signal?.aborted) onAbort();
    child.stdout.pipe(out, { end: false });
    child.stderr.pipe(out, { end: false });
    child.on("error", (e) => {
      clearTimeout(timer);
      out.end();
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      out.end(() => resolve({ code: code ?? 1, stopped, timedOut }));
    });
  });
}
