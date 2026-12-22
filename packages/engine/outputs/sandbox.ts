/**
 * Programs a build runs (distillation, 7.1): in a sandbox with no network, writes confined to the
 * staging folder and temporary folders, and the project folder unreadable. TeX also runs with paranoid
 * file access, so it reads nothing by absolute path outside its own trees. A program has a time limit
 * and can be stopped.
 *
 * Three backends keep the same guarantee: macOS's `sandbox-exec` with a profile, bubblewrap on Linux
 * with the same rules as mounts, namespaces and a seccomp filter, and on Windows an AppContainer with no
 * network capability in a job object, started by Scholay's own helper (`packaging/windows-sandbox`). A
 * system with none, a Linux machine where bubblewrap is missing or cannot make its namespaces, or a
 * Windows machine where the helper is missing, altered or fails its self-test, refuses to build and
 * says why; nothing is ever run unprotected.
 */
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import { findProgram, here, toolPath } from "../kernel/platform.ts";
import {
  appContainerArgs,
  appContainerChecksOf,
  appContainerRefusalOf,
  namespaceRefusalIn,
  sandboxInstallOf,
  sandboxOf,
  sandboxProgramOf,
  unixSocketFilterOf,
  userNamespaceBlockOf,
  windowsSandboxSha256,
  type SandboxBackend,
} from "../../core/platform.ts";
import { resourceDir } from "./templates.ts";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { tr } from "../../core/i18n.ts";
import { OperationError } from "../errors.ts";

export const programLimitMs = 20 * 60_000;

/** A folder's real path, or where it is not there the path made absolute, and otherwise as given. */
const real = (p: string) => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.isAbsolute(p) ? p : path.resolve(p);
  }
};
const quote = (p: string) => `"${p.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;

/** LibreOffice's own single-instance socket: the one thing it must create outside staging, since a socket's path has to be short. */
const officeSocket = String.raw`#"^(/private)?/tmp/OSL_PIPE_[0-9]+_SingleOfficeIPC_[0-9a-f]+$"`;

/** The macOS profile: everything readable but the denied folders, nothing writable but the allowed ones, no network. */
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
    // No symbolic link can be made: the engine reads staging back outside the sandbox, and a process the program
    // leaves running (one that left its process group, which sandbox-exec does not end) could otherwise plant one
    // after the engine looked. A hard link to a file the program cannot write is refused by the rules above.
    "(deny file-write-create (vnode-type SYMLINK))",
    // Last, so it holds wherever the project is: it can be neither read nor written, even under a temporary folder.
    ...(deny.length ? [`(deny file-read* ${deny.map((p) => `(subpath ${quote(p)})`).join(" ")})`, `(deny file-write* ${deny.map((p) => `(subpath ${quote(p)})`).join(" ")})`] : []),
  ].join("\n");
}

/**
 * bubblewrap's arguments for the same rules as the macOS profile, in the order bubblewrap applies them:
 *
 * - everything readable: the whole file system bound read-only (`allow default`, `deny file-write*`);
 * - no network: a network namespace of its own, with only its own loopback, and a seccomp filter
 *   (`unixSocketFilterOf`, loaded from the descriptor `seccomp`) that leaves no way to a socket file
 *   (`deny network*`, which on macOS covers a socket file too: a network namespace does not, and a
 *   read-only mount stops neither a connect nor a datagram sent to its path, so the session bus or
 *   Docker's socket would otherwise be reached). It refuses `socket(AF_UNIX, …)` and every
 *   `socketpair` but a stream one, which is connected to itself and names nothing outside, so no Unix
 *   socket can connect or send to a path. For LibreOffice the filter lets it make a stream socket and
 *   listen on it in the sandbox's /tmp, and refuses every connect, where macOS allows its
 *   `/tmp/OSL_PIPE_…` file alone;
 * - writes only to the staging folder and the folders named, bound writable; the temporary folders are
 *   the sandbox's own, empty and dropped when it ends (macOS lets a program write the system's; here
 *   nothing it writes there outlives it). What must stay readable and lies in a temporary folder (the
 *   folder above the program's, a Python environment in a data folder made with mktemp) is bound back
 *   read-only;
 * - its own /proc for its own processes only, so no other process's open folder or root is reachable
 *   through /proc; a /dev of its own with the null, zero, random and terminal devices;
 * - last, so it holds wherever the project is: each denied folder covered by an empty folder no one may
 *   list, read or write, mounted read-only;
 * - no capabilities, a session of its own (no typing into the engine's terminal), and it ends with the engine.
 */
export function bubblewrapArgs(options: { write: string[]; deny: string[]; temp: string[]; read?: string[]; seccomp: number }) {
  const write = [...new Set(options.write.map(real))].filter((p) => fs.existsSync(p));
  const deny = [...new Set(options.deny.map(real))].filter((p) => fs.existsSync(p));
  const temp = [...new Set(["/tmp", "/var/tmp", ...options.temp.map(real)])].filter((p) => p !== "/" && fs.existsSync(p));
  const within = (p: string, dir: string) => p === dir || p.startsWith(dir.endsWith("/") ? dir : `${dir}/`);
  const read = [...new Set((options.read ?? []).map(real))].filter((p) => fs.existsSync(p) && !temp.includes(p) && temp.some((t) => within(p, t)));
  return [
    "--unshare-all",
    "--die-with-parent",
    "--new-session",
    "--cap-drop",
    "ALL",
    "--ro-bind",
    "/",
    "/",
    "--proc",
    "/proc",
    "--dev",
    "/dev",
    ...temp.flatMap((p) => ["--tmpfs", p]),
    ...read.flatMap((p) => ["--ro-bind", p, p]),
    ...write.flatMap((p) => ["--bind", p, p]),
    ...deny.flatMap((p) => ["--perms", "0000", "--tmpfs", p, "--remount-ro", p]),
    "--seccomp",
    String(options.seccomp),
    "--",
  ];
}

export type SandboxState = { backend: SandboxBackend; program: string } | { backend: null; reason: string; vars?: Record<string, string> };

/** The kernel settings that may refuse a user namespace, as they read on this machine. */
const kernelSetting = (file: string) => {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
};

let probed: { at: number; state: Promise<SandboxState> } | null = null;

/**
 * Whether builds can be isolated on this machine, and how. On Linux bubblewrap is tried once, with the
 * mounts and the filter a build uses, before it is trusted; a failure is tried again after a minute,
 * so installing bubblewrap or allowing its namespaces takes effect without restarting the engine. The
 * try runs as a child process the engine waits on without blocking: every caller in the meantime
 * shares it.
 */
export function sandboxState(): Promise<SandboxState> {
  if (probed && Date.now() - probed.at < 60_000) return probed.state;
  const previous = probed;
  const state = (async () => {
    const before = previous && (await previous.state);
    return before && before.backend ? before : probe();
  })();
  probed = { at: Date.now(), state };
  return state;
}

/** bubblewrap's filter, written to a file and opened, for its `--seccomp` descriptor; null where this processor has none. */
async function openFilter(dir: string, office = false) {
  const filter = unixSocketFilterOf(process.arch, { office });
  if (!filter) return null;
  const file = path.join(dir, ".scholay-sandbox.bpf");
  await fsp.writeFile(file, filter);
  return fsp.open(file, "r");
}

/** Run bubblewrap with its arguments and the filter on descriptor 3; resolves with the exit code and what it said on stderr. */
function bubblewrap(program: string, args: string[], filter: fsp.FileHandle, limitMs: number) {
  return new Promise<{ code: number | null; said: string }>((resolve) => {
    const child = spawn(program, args, { stdio: ["ignore", "ignore", "pipe", filter.fd], env: { PATH: toolPath() } });
    let said = "";
    child.stderr!.on("data", (d) => (said += d));
    const timer = setTimeout(() => child.kill("SIGKILL"), limitMs);
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ code: null, said: e.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, said });
    });
  });
}

async function probe(): Promise<SandboxState> {
  const backend = sandboxOf(here().system);
  if (!backend) return { backend: null, reason: tr("Builds need a sandbox, and Scholay has none for this system yet; nothing is built unprotected") };
  const name = sandboxProgramOf(backend);
  if (backend === "appcontainer") return probeAppContainer();
  if (backend === "sandbox-exec") return fs.existsSync(name) ? { backend, program: name } : { backend: null, reason: tr("Builds need the macOS sandbox; this system has none") };
  const program = findProgram(name);
  if (!program) return { backend: null, reason: tr("Builds need bubblewrap to isolate them, and it was not found. Install it: {command}"), vars: { command: sandboxInstallOf(backend) ?? "" } };
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "scholay-sandbox-probe-"));
  const filter = await openFilter(dir);
  try {
    if (!filter) return { backend: null, reason: tr("Builds need bubblewrap with a filter of Unix sockets, and Scholay has none for this processor ({arch}); nothing is built unprotected"), vars: { arch: process.arch } };
    const r = await bubblewrap(program, [...bubblewrapArgs({ write: [dir], deny: [dir], temp: [], seccomp: 3 }), "true"], filter, 15_000);
    if (r.code === 0) return { backend, program };
    const said = r.said.trim().split("\n").slice(-1)[0] || `exit ${r.code ?? "killed"}`;
    const block = namespaceRefusalIn(said)
      ? userNamespaceBlockOf({
          apparmorRestrict: kernelSetting("/proc/sys/kernel/apparmor_restrict_unprivileged_userns"),
          unprivilegedClone: kernelSetting("/proc/sys/kernel/unprivileged_userns_clone"),
          maxUserNamespaces: kernelSetting("/proc/sys/user/max_user_namespaces"),
        })
      : null;
    if (block)
      return {
        backend: null,
        reason: tr("Builds need bubblewrap, and it cannot make its namespaces here: this system blocks unprivileged user namespaces ({setting} = {value}). An AppArmor profile that allows bwrap, or {setting} set to {allow}, lets builds run. bubblewrap said: {error}"),
        vars: { ...block, error: said },
      };
    return { backend: null, reason: tr("Builds need bubblewrap, and it failed when tried: {error}"), vars: { error: said } };
  } finally {
    await filter?.close();
    await fsp.rm(dir, { recursive: true, force: true });
  }
}

/** Where the Windows helper is: beside the bundled engine, or in the source tree. */
export const windowsHelperPath = () => path.join(resourceDir("windows-sandbox", "../../../packaging/windows-sandbox"), sandboxProgramOf("appcontainer"));

/** The helper as it is on disk, if it is the one this engine was built with; otherwise why not. */
async function checkedHelper(): Promise<{ program: string } | { reason: string; vars: Record<string, string> }> {
  const program = windowsHelperPath();
  const bytes = await fsp.readFile(program).catch(() => null);
  if (!bytes) return { reason: tr("Builds need Scholay's sandbox helper, and it is not beside the engine: {path}"), vars: { path: program } };
  const found = createHash("sha256").update(bytes).digest("hex");
  if (found !== windowsSandboxSha256) return { reason: tr("Scholay's sandbox helper is not the one this engine was built with (SHA-256 {found}); nothing is built with it"), vars: { found } };
  return { program };
}

/** A file for the helper's refusal, in the engine's temporary folder, which no program in the sandbox can write. */
const refusalFile = () => path.join(os.tmpdir(), `scholay-refusal-${randomUUID()}.txt`);

/**
 * The helper's refusal, read from its refusal file where it ended with 125 (a program's own 125 the helper reports
 * as 1), and the file removed; null where it ran the program. What the program printed is never taken for it.
 */
function refusalIn(file: string, code: number | null) {
  let text: string | null = null;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    text = null;
  }
  fs.rmSync(file, { force: true });
  return code === 125 && text !== null ? appContainerRefusalOf(text) : null;
}

/** A refusal of the Windows helper in the person's language: the words for its kind, with the values it gave. */
function refusalMessage(r: { kind: string; text: string; values: Record<string, string> }, program: string): { message: string; vars: Record<string, string> } {
  const vars = { ...r.values, program, reason: r.text, kind: r.kind };
  const message =
    r.kind === "allow"
      ? tr("Scholay's sandbox needs {folder} to be listable for the programs under it, and this account may not allow it (error {error}). An administrator can allow it once, for that folder alone, with: {command}")
      : r.kind === "grant"
        ? tr("Scholay's sandbox cannot read {folder}, and this account may not grant it (error {error}). An administrator can grant it once with: {command}")
        : r.kind === "inside-closed"
          ? tr("{tool} is installed inside {folder}, which must stay closed to Scholay's sandbox. Install it outside your own folder: TeX Live's default, C:\\texlive, is outside it")
          : r.kind === "open"
            ? tr("{path} would be open to programs in Scholay's sandbox (access {access}), and nothing of the project or of your own folder may be; nothing was run")
            : r.kind === "link"
              ? tr("{path} is a link inside the project, which Scholay's sandbox does not check through; nothing was run")
              : r.kind === "unlisted"
                ? tr("{path} could not be listed to check what is in it (error {error}); nothing was run")
                : r.kind === "unreadable"
                  ? tr("The access list of {path} could not be read (error {error}); nothing was run")
                  : r.kind === "too-long"
                    ? tr("{path} has a path too long for Scholay's sandbox to check; nothing was run")
                    : r.kind === "tool-link"
                      ? tr("{tool} holds a link, {path}, and Scholay's sandbox grants nothing a link leads to; nothing was changed or run")
                      : r.kind === "tool-root"
                        ? tr("{tool} is a drive's root, and Scholay's sandbox would open the whole drive to read it; nothing was changed or run. Install the program in a folder of its own")
                        : r.kind === "tool-overlap"
                        ? tr("{tool} would be opened to Scholay's sandbox, and it is, holds or lies directly in {folder}, which must stay closed; nothing was changed or run. Install the program in a folder of its own")
                        : r.kind === "old-windows"
                          ? tr("Builds need Scholay's sandbox, which needs Windows 10, version 1607, or later")
                          : tr("Scholay's sandbox refused to run {program}: {reason}");
  return { message, vars };
}

/** Run the helper; resolves with its exit code and what it printed. Its standard input stays open until it ends: closing it stops the program. */
function helper(program: string, args: string[], limitMs: number, cwd?: string) {
  return new Promise<{ code: number | null; out: string; said: string }>((resolve) => {
    const child = spawn(program, args, { cwd, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, env: { ...windowsEnv(), ...(cwd ? ownFolders(cwd) : {}), PATH: toolPath() } });
    let out = "";
    let said = "";
    child.stdout!.on("data", (d) => (out += d));
    child.stderr!.on("data", (d) => (said += d));
    const timer = setTimeout(() => child.kill(), limitMs);
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ code: null, out, said: e.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, out, said });
    });
  });
}

/**
 * Whether the Windows sandbox holds on this machine: the helper is the one built with this engine, and in a
 * self-test run as a build is (a staging folder, a folder of the person's to be closed, a server of this
 * machine), the helper's own check, run inside the AppContainer, writes staging and is refused the folder,
 * the server and a write outside.
 */
async function probeAppContainer(): Promise<SandboxState> {
  const checked = await checkedHelper();
  if ("reason" in checked) return { backend: null, reason: checked.reason, vars: checked.vars };
  const { program } = checked;
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "scholay-sandbox-probe-"));
  const stage = path.join(root, "stage");
  const closed = path.join(root, "closed");
  await fsp.mkdir(stage);
  await fsp.mkdir(closed);
  await makeOwnFolders(stage);
  await fsp.writeFile(path.join(closed, "secret.txt"), "not for the sandbox");
  let reached = 0;
  const server = net.createServer((s) => {
    reached++;
    s.destroy();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const port = (server.address() as net.AddressInfo).port;
    // Profiles left by runs whose helper was killed (with the engine, or by its fallback kill) are removed first.
    await helper(program, ["sweep"], 30_000);
    const refusal = refusalFile();
    const args = appContainerArgs({ write: [real(stage)], read: [real(path.dirname(program))], deny: [real(closed)], denyTop: [os.homedir()], refusal });
    // An address of this machine, one outside it (no answer is the expected result, after at most 5 s), and a write
    // outside staging, all refused; staging written.
    const tries = ["--connect", `127.0.0.1:${port}`, "--connect", "1.1.1.1:443", "--read", path.join(real(closed), "secret.txt"), "--write", path.join(real(closed), "planted.txt"), "--write", path.join(real(stage), "made.txt")];
    const r = await helper(program, [...args, program, "check", ...tries], 60_000, stage);
    const refused = refusalIn(refusal, r.code);
    if (refused) {
      const { message, vars } = refusalMessage(refused, path.basename(program));
      return { backend: null, reason: message, vars };
    }
    if (r.code !== 0) return { backend: null, reason: tr("Builds need Scholay's sandbox, and it failed when tried: {error}"), vars: { error: r.said.trim().split("\n").slice(-1)[0] || `exit ${r.code ?? "killed"}` } };
    const tried = appContainerChecksOf(r.out);
    const open = tried.filter((t) => t.allowed && !t.target.startsWith(real(stage))).map((t) => `${t.what} ${t.target}`);
    if (reached) open.push(`connect 127.0.0.1:${port}`);
    const wrote = tried.some((t) => t.what === "write" && t.target.startsWith(real(stage)) && t.allowed);
    if (open.length || tried.length < tries.length / 2) return { backend: null, reason: tr("Scholay's sandbox did not hold on this machine, so nothing is built: {open}"), vars: { open: open.join("; ") || r.out.trim() } };
    if (!wrote) return { backend: null, reason: tr("Scholay's sandbox did not let a program write its staging folder here: {error}"), vars: { error: r.out.trim() } };
    return { backend: "appcontainer", program };
  } finally {
    server.close();
    await fsp.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

/** A Windows program's own home, temporary and application-data folders, in its staging folder (made by the caller). */
const ownFolders = (stage: string) => {
  const own = path.join(stage, ".home");
  const tmp = path.join(stage, ".tmp");
  return { TEMP: tmp, TMP: tmp, USERPROFILE: own, APPDATA: path.join(own, "AppData", "Roaming"), LOCALAPPDATA: path.join(own, "AppData", "Local") };
};
const makeOwnFolders = async (stage: string) => {
  for (const d of Object.values(ownFolders(stage))) await fsp.mkdir(d, { recursive: true });
};

/**
 * The PATH a program in the Windows sandbox is given: the engine's, less the folders of MSYS2 and Cygwin
 * programs (Git for Windows' usr\bin among them), whose runtime cannot start in an AppContainer: a TeX
 * that finds Git's Perl there before its own would fail with it.
 */
const sandboxPath = () =>
  toolPath()
    .split(path.delimiter)
    .filter((d) => !["msys-2.0.dll", "cygwin1.dll"].some((f) => fs.existsSync(path.join(d, f))))
    .join(path.delimiter);

/** What a Windows program needs of the environment to start at all, from the engine's own. */
function windowsEnv(): Record<string, string> {
  if (here().system !== "win32") return {};
  const keep = ["SystemRoot", "windir", "ComSpec", "PATHEXT", "SystemDrive", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "PROCESSOR_IDENTIFIER", "OS", "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432", "CommonProgramFiles", "ProgramData"];
  const out: Record<string, string> = {};
  for (const k of keep) {
    const v = process.env[k];
    if (v) out[k] = v;
  }
  return out;
}

/**
 * The program a Chocolatey shim stands for: a shim in Chocolatey's bin folder starts the program of the same
 * name from its package folder, as a process of its own; the sandbox runs that program itself. Null where
 * the program is no shim or its program is not found.
 */
export function chocolateyTarget(program: string): string | null {
  const dir = path.dirname(program);
  const choco = path.dirname(dir);
  if (path.basename(dir).toLowerCase() !== "bin" || !fs.existsSync(path.join(choco, "choco.exe"))) return null;
  const name = path.basename(program).toLowerCase();
  const search = (d: string, depth: number): string | null => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return null;
    }
    for (const e of entries) if (e.isFile() && e.name.toLowerCase() === name) return path.join(d, e.name);
    if (depth === 0) return null;
    for (const e of entries) if (e.isDirectory()) {
      const found = search(path.join(d, e.name), depth - 1);
      if (found) return found;
    }
    return null;
  };
  return search(path.join(choco, "lib"), 6);
}

/**
 * The folders a program on Windows must read besides staging: its own installation (for TeX, the
 * distribution's root above its bin folder, where its trees are; for a Python environment, the environment
 * and the Python it was made from; otherwise the program's own folder).
 */
export function windowsReadRoots(program: string): { read: string[]; readListed: string[] } {
  const dir = path.dirname(real(program));
  let up = dir;
  for (let i = 0; i < 4; i++) {
    // TeX finds its own long path (kpathsea stops where it cannot), which needs the folders above it listed.
    if (fs.existsSync(path.join(up, "texmf-dist")) || (fs.existsSync(path.join(up, "miktex")) && fs.existsSync(path.join(up, "tex")))) return { read: [], readListed: [up] };
    const parent = path.dirname(up);
    if (parent === up) break;
    up = parent;
  }
  const venv = path.dirname(dir);
  const cfg = (() => {
    try {
      return fs.readFileSync(path.join(venv, "pyvenv.cfg"), "utf8");
    } catch {
      return null;
    }
  })();
  if (cfg === null) return { read: [dir], readListed: [] };
  const home = /^\s*home\s*=\s*(.+?)\s*$/m.exec(cfg)?.[1];
  return { read: [...new Set([venv, ...(home ? [real(home)] : [])])], readListed: [] };
}

/**
 * Whether the sandbox will refuse this program before granting it: its trees must be listed, and that
 * installation lies inside the person's own folder (the folders above it include that folder). TeX Live's
 * default, C:\texlive, is outside it. A Chocolatey shim is followed, as a build follows it.
 */
export function windowsToolClosed(program: string): boolean {
  if (process.platform !== "win32") return false;
  const home = real(os.homedir());
  const inside = (root: string) => {
    const rel = path.relative(home, real(root));
    return rel === "" || (!!rel && !rel.startsWith("..") && !path.isAbsolute(rel));
  };
  return windowsReadRoots(chocolateyTarget(program) ?? program).readListed.some(inside);
}

/**
 * The links in folders a program wrote, which the engine would follow when it reads them back: symbolic links and
 * junctions, and files with more than one name (a hard link names a file elsewhere too). Not followed themselves.
 */
export async function linksIn(dirs: string[]): Promise<string[]> {
  const found: string[] = [];
  const walk = async (dir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      const st = await fsp.lstat(p).catch(() => null);
      if (!st) continue;
      if (st.isSymbolicLink()) found.push(p);
      else if (st.isDirectory()) await walk(p);
      else if (st.isFile() && st.nlink > 1) found.push(p);
    }
  };
  for (const d of dirs) {
    const st = await fsp.lstat(d).catch(() => null);
    if (st?.isSymbolicLink()) found.push(d);
    else if (st?.isDirectory()) await walk(d);
  }
  return found;
}

const insideOf = (root: string, p: string) => {
  const rel = path.relative(root, p);
  return rel === "" || (!!rel && !rel.startsWith("..") && !path.isAbsolute(rel));
};

const notStaged = (stage: string, file: string) =>
  new OperationError("refused", tr("{path}, left in staging by a program in the sandbox, is a link or lies outside staging, and is not read"), {
    path: path.relative(stage, path.resolve(stage, file)) || file,
  });

/**
 * A file a program in the sandbox could have written, opened for the engine to read without following a link,
 * whenever it is read: a process the program left running (on macOS, one that left its process group) could
 * replace it, or a folder above it, after the program ended. Every folder from staging down is a real folder, the
 * file is opened without following a last link, and what was opened is a plain file with no second name, the
 * same file the path names when it is looked at again, in a folder whose real path is inside staging.
 * Anything else is refused.
 */
export async function openStaged(stage: string, file: string): Promise<fsp.FileHandle> {
  const base = path.resolve(stage);
  const abs = path.resolve(base, file);
  if (abs === base || !insideOf(base, abs)) throw notStaged(stage, file);
  const root = await fsp.realpath(base);
  const folders = async () => {
    let p = base;
    for (const part of path.relative(base, path.dirname(abs)).split(path.sep).filter(Boolean)) {
      p = path.join(p, part);
      if (!(await fsp.lstat(p)).isDirectory()) throw notStaged(stage, file);
    }
  };
  await folders();
  const handle = await fsp.open(abs, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0)).catch((e) => {
    // A last link not followed: ELOOP (EMLINK on FreeBSD).
    throw e?.code === "ELOOP" || e?.code === "EMLINK" ? notStaged(stage, file) : e;
  });
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.nlink !== 1) throw notStaged(stage, file);
    const named = await fsp.lstat(abs);
    // Windows gives a different volume number for a file looked at by path and by handle; its file number is the same.
    if (!named.isFile() || named.ino !== opened.ino || (process.platform !== "win32" && named.dev !== opened.dev)) throw notStaged(stage, file);
    await folders();
    if (!insideOf(root, await fsp.realpath(path.dirname(abs)))) throw notStaged(stage, file);
    return handle;
  } catch (e) {
    await handle.close();
    throw e;
  }
}

/** A staged file's bytes, read as `openStaged` opens it. */
export async function readStaged(stage: string, file: string): Promise<Buffer>;
export async function readStaged(stage: string, file: string, encoding: BufferEncoding): Promise<string>;
export async function readStaged(stage: string, file: string, encoding?: BufferEncoding): Promise<Buffer | string> {
  const handle = await openStaged(stage, file);
  try {
    const bytes = await handle.readFile();
    return encoding ? bytes.toString(encoding) : bytes;
  } finally {
    await handle.close();
  }
}

/** A staged file copied out of staging, read as `openStaged` opens it; the copy is a new file. Returns its bytes. */
export async function copyStaged(stage: string, file: string, target: string): Promise<Buffer> {
  const bytes = await readStaged(stage, file);
  await fsp.writeFile(target, bytes);
  return bytes;
}

/** The backend to run a build's programs with; a refusal that says why where there is none. */
export async function requireSandbox(): Promise<{ backend: SandboxBackend; program: string }> {
  const state = await sandboxState();
  if (state.backend) return state;
  throw new OperationError("unavailable", state.reason, state.vars);
}

/** A refusal's text with its values filled in, in English, for a log or a detail line. */
export const sandboxReason = (state: SandboxState) =>
  state.backend ? "" : state.reason.replace(/\{(\w+)\}/g, (whole, name: string) => state.vars?.[name] ?? whole);

export { findProgram, toolPath };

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
  /** A file the program's standard output is written to, instead of the log: for a program that prints what it reads. */
  stdout?: string;
};

/**
 * The Windows helper's command line for a program, after the helper's file is checked: the program a Chocolatey
 * shim stands for, the folders to write, read and keep closed, and the program's own home, temporary and
 * application-data folders made in staging (the person's own are closed to it). Exported for the probes, which
 * start the helper from a parent of their own.
 */
export async function windowsSandboxCommand(program: string, programArgs: string[], options: { stage: string; write?: string[]; deny: string[]; refusal: string }) {
  // The helper is checked again before each use: a file changed since the engine tried it builds nothing.
  const checked = await checkedHelper();
  if ("reason" in checked) throw new OperationError("unavailable", checked.reason, checked.vars);
  program = chocolateyTarget(program) ?? program;
  const helperArgs = appContainerArgs({
    write: [options.stage, ...(options.write ?? [])].map(real),
    ...windowsReadRoots(program),
    deny: options.deny.map(real),
    denyTop: [os.homedir()],
    refusal: options.refusal,
  });
  await makeOwnFolders(options.stage);
  return { program, command: [checked.program, ...helperArgs, real(program), ...programArgs], env: { ...windowsEnv(), ...ownFolders(options.stage), PATH: sandboxPath(), HOME: ownFolders(options.stage).USERPROFILE } };
}

/** Run one program in the sandbox, its output appended to the log. Resolves with the exit code. */
export async function runSandboxed(program: string, programArgs: string[], options: RunOptions): Promise<{ code: number; stopped: boolean; timedOut: boolean }> {
  const args = programArgs;
  const sandbox = await requireSandbox();
  const windows = sandbox.backend === "appcontainer";
  const refusal = windows ? refusalFile() : null;
  const tmp = path.join(options.stage, ".tmp");
  await fsp.mkdir(tmp, { recursive: true });
  let command: string[];
  let filter: fsp.FileHandle | null = null;
  if (sandbox.backend === "sandbox-exec") {
    const profile = path.join(options.stage, ".scholay-sandbox.sb");
    await fsp.writeFile(profile, sandboxProfile({ write: [options.stage, os.tmpdir(), "/private/var/folders", ...(options.write ?? [])], deny: options.deny, office: options.office }));
    command = [sandbox.program, "-f", profile, program, ...args];
  } else if (sandbox.backend === "appcontainer") {
    const launch = await windowsSandboxCommand(program, programArgs, { ...options, refusal: refusal! });
    program = launch.program;
    command = launch.command;
  } else {
    // The folder above the program's (a Python environment's, say) stays readable wherever it is.
    const read = [path.dirname(path.dirname(path.resolve(program)))];
    filter = await openFilter(options.stage, options.office);
    if (!filter) throw new OperationError("unavailable", tr("Builds need bubblewrap with a filter of Unix sockets, and Scholay has none for this processor ({arch}); nothing is built unprotected"), { arch: process.arch });
    command = [sandbox.program, ...bubblewrapArgs({ write: [options.stage, ...(options.write ?? [])], deny: options.deny, temp: [os.tmpdir()], read, seccomp: 3 }), program, ...args];
  }
  await fsp.appendFile(options.log, `\n$ ${path.basename(program)} ${args.join(" ")}\n`);
  const out = fs.createWriteStream(options.log, { flags: "a" });
  const printed = options.stdout ? fs.createWriteStream(options.stdout) : null;
  return new Promise((resolve, reject) => {
    const child = spawn(command[0], command.slice(1), {
      cwd: options.cwd,
      env: {
        ...windowsEnv(),
        ...(windows ? ownFolders(options.stage) : {}),
        PATH: windows ? sandboxPath() : toolPath(),
        HOME: windows ? ownFolders(options.stage).USERPROFILE : os.homedir(),
        LANG: "en_US.UTF-8",
        LC_ALL: "en_US.UTF-8",
        TMPDIR: tmp,
        // TeX: caches inside staging; no shell; nothing read or written by absolute path outside its trees.
        TEXMFVAR: path.join(options.stage, ".texmf-var"),
        openin_any: "p",
        openout_any: "p",
        shell_escape: "f",
        // No font is made during a build: asked for a font the computer has not got (a template tries a list
        // of them), kpathsea would otherwise start METAFONT for each name, which is slow and can wait for input.
        MKTEXTFM: "0",
        MKTEXMF: "0",
        MKTEXPK: "0",
        ...(options.office ? { OSL_SOCKET_PATH: "/tmp" } : {}),
        ...options.env,
      },
      // bubblewrap reads its filter from descriptor 3 and closes it before the program starts. The Windows
      // helper stops the program, and every process it started, when its standard input is closed.
      stdio: filter ? ["ignore", "pipe", "pipe", filter.fd] : windows ? ["pipe", "pipe", "pipe"] : ["ignore", "pipe", "pipe"],
      detached: !windows,
      windowsHide: true,
    });
    void filter?.close();
    let stopped = false;
    let timedOut = false;
    const kill = () => {
      if (windows) {
        child.stdin?.end();
        // Should the helper not end, ending it closes its job, which kills every process in it.
        setTimeout(() => child.exitCode === null && child.kill(), 10_000).unref();
        return;
      }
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
    // A file the output goes to that cannot be written (a full disk, a folder removed) fails the run: the
    // program's output is then drained, and the call settles when the program ends, never waits for the file.
    let printedError: Error | null = null;
    if (printed) {
      printed.on("error", (e) => {
        printedError ??= e;
        child.stdout!.unpipe(printed);
        child.stdout!.resume();
      });
      child.stdout!.pipe(printed);
    } else child.stdout!.pipe(out, { end: false });
    child.stderr!.pipe(out, { end: false });
    child.on("error", (e) => {
      clearTimeout(timer);
      printed?.destroy();
      out.end();
      reject(e);
    });
    // Whatever the program left running in its process group ends with it, as soon as it ends: a process left holding
    // its output would otherwise keep the run open. Linux's PID namespace and Windows' job end every process anyway;
    // on macOS one that left the group can outlive it, which is why the profile refuses symbolic links and the engine
    // reads staging with readStaged.
    const endGroup = () => {
      if (windows) return;
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {
        // The group is already gone.
      }
    };
    child.on("exit", endGroup);
    child.on("close", (code) => {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      endGroup();
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        const refused = refusal ? refusalIn(refusal, code) : null;
        out.end(async () => {
          if (printedError) return reject(printedError);
          if (refused) {
            const { message, vars } = refusalMessage(refused, path.basename(program));
            return reject(new OperationError("unavailable", message, vars));
          }
          // What the program left in staging is read back by the engine, outside the sandbox: every link it made there
          // (to the project, say) is removed, whatever it points to, so that the engine never follows one. An output
          // that was a link is then missing. (Font caches are linked to one another, so a link is not refused as such.)
          const links = await linksIn([options.stage, ...(options.write ?? [])]);
          if (links.length) {
            for (const l of links) await fsp.rm(l, { force: true }).catch(() => undefined);
            await fsp.appendFile(options.log, `\n${links.map((l) => `a link made in the sandbox, removed: ${l}`).join("\n")}\n`).catch(() => undefined);
          }
          resolve({ code: code ?? 1, stopped, timedOut });
        });
      };
      if (printed && !printed.writableFinished && !printedError) {
        printed.once("finish", done);
        printed.once("error", done);
        printed.once("close", done);
      } else done();
    });
  });
}
