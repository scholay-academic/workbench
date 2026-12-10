/**
 * `npm run selftest [-- --out <folder>] [-- --skip-probes]`: what a person testing Scholay on a machine runs, and
 * sends back. On a fresh temporary data folder only (never the system's data folder, a vault or a library of the
 * person's), it:
 *
 *  1. reports the system and Node;
 *  2. starts the engine with the command line (`scholay engine start`), and checks `engine status`, `ops` and `call`;
 *  3. asks the engine which programs it found (`tools.status`): where, which version, and the install command the
 *     engine suggests for each one that is missing;
 *  4. opens the served door and calls it over HTTP with the token (200) and without (401), and over WebSocket;
 *  5. makes a library record and a paper project through operations, and writes the paper's chapter as a version;
 *  6. builds the paper's Word file and PDF through the engine (in its sandbox), and checks the files' first bytes;
 *  7. asks the engine to open a program file in the library (it must refuse before the shell is asked) and a
 *     document (the shell is asked; this script records the request and opens nothing);
 *  8. stops the engine with the command line;
 *  9. runs the sandbox's guarantees and the probes of attacks on it (tests/outputs/sandbox.test.ts, probes.test.ts,
 *     probes-windows.test.ts), each test reported with its result, its time and, for a skip, its reason.
 *
 * Then it writes selftest-report.md and selftest-report.json in the folder it was run from (or --out), with each
 * step's result, time and errors. The report holds no personal data: the temporary folder is shown as <temp>, the
 * home folder as ~, and an account name in a path as <user>. The exit code is 0 only when no step failed.
 */
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { connect, engineLogPath, readLock } from "../apps/cli/engine.ts";
import { connectWebSocket } from "../packages/protocol/websocket.ts";
import type { EngineClient } from "../packages/protocol/client.ts";
import { findProgram, here, officeDirs, pythonNames } from "../packages/engine/kernel/platform.ts";
import { sandboxOf, versionLineOf } from "../packages/core/platform.ts";

const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const args = process.argv.slice(2);
// The report's folder: --out, or a bare folder name (PowerShell drops the "--" in `npm run selftest -- --out x`, and npm
// then keeps "x" alone), or the folder npm was run from.
const positional = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--out");
const outDir = path.resolve(process.env.INIT_CWD ?? process.cwd(), args.includes("--out") ? args[args.indexOf("--out") + 1] : (positional ?? "."));
const skipProbes = args.includes("--skip-probes");
const started = Date.now();

/** "limit": a known limit, not counted as a failure. The paper template names a font this system has not got, or the only TeX is inside the person's own folder, which the sandbox keeps closed. */
type Status = "passed" | "failed" | "skipped" | "info" | "limit";
type Step = { id: string; title: string; status: Status; ms: number; lines: string[]; error?: string; data?: unknown };
const steps: Step[] = [];
const notes: string[] = [];

/** A test of the probe run, as the reporter gave it. */
type TestResult = { file: string; name: string; nesting: number; result: string; ms: number; reason?: string; error?: string };

// ---------------------------------------------------------------- the temporary folder, and keeping it private

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "scholay-selftest-"));
const tempReal = fs.realpathSync(temp);
const dataDir = path.join(temp, "data");
const libraryDir = path.join(temp, "library");
const projectsDir = path.join(temp, "projects");
const filesDir = path.join(temp, "files");
for (const d of [libraryDir, projectsDir, filesDir]) fs.mkdirSync(d, { recursive: true });

const home = os.homedir();
const account = (() => {
  try {
    return os.userInfo().username;
  } catch {
    return "";
  }
})();
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A path in every spelling it may be printed in: as given, real, with either slash, and in a file URL. */
const spellings = (p: string) => {
  const out = new Set<string>();
  for (const q of [p, (() => { try { return fs.realpathSync(p); } catch { return p; } })()]) {
    out.add(q);
    out.add(q.replace(/\\/g, "/"));
    out.add(q.replace(/\//g, "\\"));
    out.add(q.replace(/\\/g, "\\\\"));
  }
  return [...out].filter((s) => s.length > 3).sort((a, b) => b.length - a.length);
};
const replacements: Array<[RegExp, string]> = [
  ...spellings(temp).map((s) => [new RegExp(escape(s), "gi"), "<temp>"] as [RegExp, string]),
  ...spellings(tempReal).map((s) => [new RegExp(escape(s), "gi"), "<temp>"] as [RegExp, string]),
  ...spellings(home).map((s) => [new RegExp(escape(s), "gi"), "~"] as [RegExp, string]),
  ...(account.length >= 2
    ? [
        [new RegExp(`([\\\\/](?:Users|home|Documents and Settings)[\\\\/]+)${escape(account)}(?=[\\\\/\\s"']|$)`, "gi"), "$1<user>"] as [RegExp, string],
        [new RegExp(`(\\b[A-Za-z0-9-]+\\\\)${escape(account)}\\b`, "g"), "$1<user>"] as [RegExp, string],
      ]
    : []),
];
const redact = (s: string) => replacements.reduce((t, [re, to]) => t.replace(re, to), s);
const redactDeep = (v: unknown): unknown =>
  typeof v === "string" ? redact(v) : Array.isArray(v) ? v.map(redactDeep) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [redact(k), redactDeep(x)])) : v;

// ---------------------------------------------------------------- running steps

const say = (line: string) => process.stdout.write(redact(line) + "\n");

async function step(id: string, title: string, fn: (lines: string[]) => Promise<void | { skip: string } | { data: unknown }>) {
  const lines: string[] = [];
  const t0 = Date.now();
  say(`\n== ${title}`);
  let s: Step;
  try {
    const r = await fn(lines);
    if (r && "skip" in r) s = { id, title, status: "skipped", ms: Date.now() - t0, lines: [...lines, `skipped: ${r.skip}`] };
    else s = { id, title, status: "passed", ms: Date.now() - t0, lines, ...(r && "data" in r ? { data: r.data } : {}) };
  } catch (e: any) {
    const message = e?.code ? `${e.code}: ${e.message}` : (e?.stack ?? e?.message ?? String(e));
    s = { id, title, status: e?.limit ? "limit" : "failed", ms: Date.now() - t0, lines, error: String(message).slice(0, 6000), ...(e?.results ? { data: e.results } : {}) };
  }
  for (const l of s.lines) say(`   ${l}`);
  say(`   -> ${s.status} (${(s.ms / 1000).toFixed(1)} s)${s.error ? `\n   ${s.error.split("\n").join("\n   ")}` : ""}`);
  steps.push(s);
  return s;
}

/** The first file under a folder that a test picks, depth first. */
async function findFile(dir: string, pick: (p: string) => boolean): Promise<string | null> {
  for (const e of await fsp.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const p = path.join(dir, e.name);
    if (e.isFile() && pick(p)) return p;
    if (e.isDirectory()) {
      const found = await findFile(p, pick);
      if (found) return found;
    }
  }
  return null;
}

function check(ok: unknown, what: string): asserts ok {
  if (!ok) throw new Error(what);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Run a program to its end; never throws. On Windows a .bat or .cmd file goes through the command interpreter. */
function runProgram(program: string, argv: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}) {
  return new Promise<{ code: number | null; stdout: string; stderr: string; error?: string; ms: number }>((resolve) => {
    const t0 = Date.now();
    const shell = process.platform === "win32" && /\.(bat|cmd)$/i.test(program);
    const quote = (a: string) => (/[\s"&|<>^]/.test(a) ? `"${a.replace(/"/g, '""')}"` : a);
    const file = shell ? [program, ...argv].map(quote).join(" ") : program;
    execFile(
      file,
      shell ? [] : argv,
      { cwd: options.cwd, env: options.env, timeout: options.timeoutMs ?? 30_000, maxBuffer: 32 << 20, windowsHide: true, shell, encoding: "utf8" },
      (error, stdout, stderr) =>
        resolve({ code: error ? (typeof (error as any).code === "number" ? (error as any).code : null) : 0, stdout: String(stdout), stderr: String(stderr), ...(error && typeof (error as any).code !== "number" ? { error: error.message } : {}), ms: Date.now() - t0 }),
    );
  });
}

/** The environment every engine and command of this run gets: the temporary data folder and library, English messages. */
const env: NodeJS.ProcessEnv = { ...process.env, SCHOLAY_LIBRARY_ROOT: libraryDir, SCHOLAY_LANG: "en", SCHOLAY_IDLE_MS: String(30 * 60_000) };
delete env.SCHOLAY_DATA_DIR;
delete env.SCHOLAY_REQUIRE_BUILDS;

/** The command line from source (`npm run scholay`), on the temporary data folder. */
const cli = (...words: string[]) =>
  runProgram(process.execPath, ["--import", "tsx", path.join(root, "apps", "cli", "main.ts"), "--data", dataDir, ...words], { cwd: root, env, timeoutMs: 120_000 });

// ---------------------------------------------------------------- the shell side: what the engine asks of this script

const asked: { fn: string; params: any }[] = [];
const hostHandlers = {
  confirm: (p: any) => {
    asked.push({ fn: "confirm", params: p });
    return true;
  },
  // Recorded, never carried out: this script opens and shows nothing.
  open: (p: any) => {
    asked.push({ fn: "open", params: p });
    return true;
  },
  reveal: (p: any) => {
    asked.push({ fn: "reveal", params: p });
    return true;
  },
};
let client: EngineClient | null = null;
const call = async <T = any>(name: string, params: unknown = {}) => {
  check(client, "not connected to the engine");
  return client.call<T>(name, params);
};

// ---------------------------------------------------------------- the steps

async function main() {
  say(`Scholay Workbench self-test. Temporary folder: ${temp}`);
  say("Nothing outside it is used for data; the report goes to " + outDir);

  await step("system", "System and Node", async (lines) => {
    const [major, minor] = process.versions.node.split(".").map(Number);
    const data = {
      platform: process.platform,
      release: os.release(),
      version: typeof os.version === "function" ? os.version() : "",
      arch: process.arch,
      cpus: os.cpus().length,
      cpuModel: os.cpus()[0]?.model ?? "",
      memoryGb: Math.round((os.totalmem() / 2 ** 30) * 10) / 10,
      node: process.versions.node,
      sqlite: process.versions.sqlite ?? "",
      locale: Intl.DateTimeFormat().resolvedOptions().locale,
      sandboxBackend: sandboxOf(here().system),
      // Whether the temporary folder's path has characters a tool may mishandle; the path itself is not reported.
      tempPathNonAscii: /[^\x00-\x7f]/.test(temp),
      tempPathSpaces: /\s/.test(temp),
      homePathNonAscii: /[^\x00-\x7f]/.test(home),
      homePathSpaces: /\s/.test(home),
      repositoryPathNonAscii: /[^\x00-\x7f]/.test(root),
      repositoryPathSpaces: /\s/.test(root),
      repositoryUnderHome: root.toLowerCase().startsWith(home.toLowerCase()),
    };
    lines.push(`${data.platform} ${data.release} (${data.version}), ${data.arch}, ${data.cpus} processors, ${data.memoryGb} GB`);
    lines.push(`Node ${data.node}, SQLite ${data.sqlite}, locale ${data.locale}, sandbox backend ${data.sandboxBackend ?? "none"}`);
    lines.push(`temp path: non-ASCII ${data.tempPathNonAscii}, spaces ${data.tempPathSpaces}; home path: non-ASCII ${data.homePathNonAscii}, spaces ${data.homePathSpaces}`);
    lines.push(`repository: under home ${data.repositoryUnderHome}, non-ASCII ${data.repositoryPathNonAscii}, spaces ${data.repositoryPathSpaces}`);
    check(major > 23 || (major === 23 && minor >= 3), `Node ${process.versions.node} is older than 23.3, which Scholay needs`);
    return { data };
  });

  const start = await step("engine-start", "Engine started with the command line (scholay engine start)", async (lines) => {
    const r = await cli("--json", "engine", "start", "--idle", "1800");
    lines.push(`exit ${r.code} in ${r.ms} ms`);
    check(r.code === 0, `scholay engine start failed: ${r.stderr || r.stdout || r.error}`);
    const said = JSON.parse(r.stdout);
    lines.push(`state ${said.state}, process ${said.pid}, port ${said.port}, version ${said.version}`);
    check(said.state === "started", `expected a new engine, got ${said.state}`);
    const link = await connect(dataDir, hostHandlers, { start: false });
    check(link, "no engine answered for the temporary data folder");
    client = link.client;
    return { data: { pid: said.pid, port: said.port, version: said.version } };
  });

  if (start.status === "passed") {
    await step("cli", "Command line: engine status, ops, call", async (lines) => {
      const status = await cli("--json", "engine", "status");
      check(status.code === 0, `engine status: exit ${status.code}: ${status.stderr}`);
      const s = JSON.parse(status.stdout);
      lines.push(`engine status: ${s.state}, version ${s.version}, build ${s.build}, ${s.clients?.length ?? 0} other clients`);
      check(s.state === "running", "engine status does not say running");
      const ops = await cli("--json", "ops");
      check(ops.code === 0, `ops: exit ${ops.code}: ${ops.stderr}`);
      const list = JSON.parse(ops.stdout) as any[];
      lines.push(`ops: ${list.length} operations`);
      check(list.length > 100, "fewer operations than expected");
      const one = await cli("ops", "outputs.build");
      check(one.code === 0 && one.stdout.includes("outputs.build"), `ops outputs.build: ${one.stderr}`);
      const info = await cli("call", "engine.info");
      check(info.code === 0, `call engine.info: exit ${info.code}: ${info.stderr}`);
      const i = JSON.parse(info.stdout);
      lines.push(`call engine.info: schema ${i.schema}, data folder ${i.dataDir}, library ${i.libraryRoot}`);
      check(path.resolve(i.dataDir) === path.resolve(dataDir), "the engine runs on another data folder than the temporary one");
      const bad = await cli("call", "no.such.operation");
      lines.push(`call of an unknown operation: exit ${bad.code} (${(bad.stderr || "").trim().split("\n")[0]})`);
      check(bad.code !== 0, "an unknown operation was not refused");
      const help = await cli("--lang", "zh", "--help");
      check(help.code === 0 && /[一-鿿]/.test(help.stdout), "the command's help in Chinese has no Chinese");
      lines.push("--lang zh --help: Chinese text shown");
    });

    await step("tools", "Programs the engine looks for (tools.status)", async (lines) => {
      const tools = await call<any[]>("tools.status");
      const versionArgs: Record<string, [string, string[]][]> = {
        pandoc: [["pandoc", ["--version"]]],
        poppler: [["pdftotext", ["-v"]]],
        tesseract: [["tesseract", ["--version"]]],
        libreoffice: [["soffice", ["--version"]]],
        imagemagick: [["magick", ["-version"]]],
        tex: [["latexmk", ["-v"]], ["xelatex", ["--version"]]],
      };
      const out: any[] = [];
      for (const t of tools) {
        const entry: any = { id: t.id, purpose: t.purpose, found: t.found, install: t.install, command: t.command, detail: t.detail ? t.detail.replace(/\{(\w+)\}/g, (_: string, k: string) => t.vars?.[k] ?? `{${k}}`) : undefined };
        if (t.found && versionArgs[t.id]) {
          entry.versions = {};
          for (const [name, a] of versionArgs[t.id]) {
            const program = name === "soffice" ? findProgram(name, officeDirs()) : findProgram(name);
            if (!program) continue;
            const r = await runProgram(program, a, { timeoutMs: 60_000 });
            entry.versions[name] = { path: program, line: versionLineOf(r.stdout + "\n" + r.stderr) || `(nothing printed, exit ${r.code}${r.error ? `, ${r.error}` : ""})` };
          }
          if (t.id === "tex") {
            const line = entry.versions.xelatex?.line ?? "";
            entry.distribution = /MiKTeX/i.test(line) ? "MiKTeX" : /TeX Live/i.test(line) ? "TeX Live" : "unknown";
          }
          if (t.id === "tesseract") {
            const r = await runProgram(t.found, ["--list-langs"], { timeoutMs: 30_000 });
            entry.languages = (r.stdout + r.stderr).split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^List of/i.test(l));
          }
        }
        out.push(entry);
        const v = entry.versions ? Object.values(entry.versions).map((x: any) => x.line).join("; ") : "";
        lines.push(
          t.found
            ? `${t.id}: found ${t.found}${v ? ` (${v})` : ""}${entry.distribution ? `, ${entry.distribution}` : ""}${entry.languages ? `, languages: ${entry.languages.join(" ")}` : ""}${entry.detail ? ` - ${entry.detail}` : ""}`
            : t.install === "scholay"
              ? `${t.id}: not installed yet (Scholay installs it into its data folder with tools.install)${entry.detail ? ` - ${entry.detail}` : ""}`
              : `${t.id}: MISSING${t.command ? `; install: ${t.command}` : ""}${entry.detail ? ` - ${entry.detail}` : ""}`,
        );
      }
      // Besides the engine's list: the Python a Scholay environment would be made from, and Git.
      for (const name of pythonNames()) {
        const p = findProgram(name);
        if (!p) continue;
        const r = await runProgram(p, ["--version"]);
        const line = (r.stdout + r.stderr).trim();
        lines.push(`python (base for Scholay's environments): ${p} (${line})`);
        out.push({ id: "python-base", found: p, versions: { [name]: { path: p, line } } });
        break;
      }
      if (!out.some((x) => x.id === "python-base")) lines.push("python (base for Scholay's environments): MISSING");
      const git = findProgram("git");
      if (git) {
        const r = await runProgram(git, ["--version"]);
        lines.push(`git: ${git} (${r.stdout.trim()})`);
        out.push({ id: "git", found: git, versions: { git: { path: git, line: r.stdout.trim() } } });
      } else lines.push("git: not found on PATH");
      return { data: out };
    });

    await step("served", "Served door: HTTP with and without the token, WebSocket", async (lines) => {
      const state = await call<any>("engine.serve", {});
      check(state.listening, "the served door did not open");
      lines.push(`listening at ${state.url}`);
      const lock = JSON.parse(await fsp.readFile(path.join(dataDir, "serve.json"), "utf8"));
      check(!JSON.stringify(state).includes(lock.token), "the token was in engine.serve's result");
      const post = (headers: Record<string, string>) =>
        new Promise<{ status: number; body: string }>((resolve, reject) => {
          const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "engine.info", params: {} });
          const req = http.request({ host: "127.0.0.1", port: lock.port, method: "POST", path: "/rpc", headers: { "Content-Type": "application/json", ...headers } }, (res) => {
            let text = "";
            res.setEncoding("utf8");
            res.on("data", (c) => (text += c));
            res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text }));
          });
          req.on("error", reject);
          req.end(body);
        });
      const ok = await post({ Authorization: `Bearer ${lock.token}` });
      lines.push(`POST /rpc with the token: ${ok.status}`);
      check(ok.status === 200 && JSON.parse(ok.body).result?.dataDir, `expected 200 with engine.info's result, got ${ok.status}: ${ok.body.slice(0, 300)}`);
      const none = await post({});
      lines.push(`POST /rpc without a token: ${none.status}`);
      check(none.status === 401, `expected 401 without a token, got ${none.status}`);
      const wrong = await post({ Authorization: `Bearer ${"0".repeat(64)}` });
      lines.push(`POST /rpc with a wrong token: ${wrong.status}`);
      check(wrong.status === 401, `expected 401 with a wrong token, got ${wrong.status}`);
      const ws = await connectWebSocket(`ws://127.0.0.1:${lock.port}/rpc`, { token: lock.token, name: "selftest" });
      try {
        const tags = await ws.client.call<any[]>("tags.list").catch(async () => ws.client.call("engine.info"));
        lines.push(`WebSocket with the token: answered (${Array.isArray(tags) ? `${tags.length} tags` : "engine.info"})`);
      } finally {
        ws.client.close();
      }
      await call("engine.serveStop");
      check(!fs.existsSync(path.join(dataDir, "serve.json")), "serve.json was left after the door closed");
      lines.push("closed; serve.json removed");
    });

    let projectId = "";
    let chapter = "";
    await step("project", "A library record and a paper project, through operations", async (lines) => {
      const { item } = await call<any>("library.save", {
        item: { title: "Morning readings of a rain gauge", form: "publication", doi: "", authors: "Okafor, Ada", keywords: "", annotation: "", metadata: { year: 2019 } },
      });
      lines.push(`library.save: record ${item.id}`);
      const project = await call<any>("projects.create", { name: "Rain gauge note", genre: "paper", folder: path.join(projectsDir, "Rain gauge note") });
      projectId = project.id;
      lines.push(`projects.create: ${project.id}, genre paper, folder ${project.root}`);
      check(path.resolve(project.root).startsWith(path.resolve(projectsDir)), "the project was made outside the temporary folder");
      const scope = await call<any>("scope.add", { projectId, ids: [item.id] });
      lines.push(`scope.add: ${scope.added} added`);
      const overview = await call<any>("manuscript.overview", { projectId });
      check(overview.chapters.length >= 1, "the new paper has no chapter");
      chapter = overview.chapters[0].path;
      const text =
        "# Introduction\n\nA rain gauge is read each morning at the same hour, and the reading is written down before anything else is done.[^1]\n\n" +
        "## Method\n\nThe gauge stands two metres from the wall, on open ground. Readings are kept in millimetres.\n\n" +
        "| Day | Rain (mm) |\n| --- | --- |\n| 1 | 4.2 |\n| 2 | 0.0 |\n\n" +
        "[^1]: Okafor (2019) describes the same routine.\n";
      const written = await call<any>("manuscript.write", { projectId, path: chapter, version: overview.chapters[0].version, text, title: "Self-test text" });
      lines.push(`manuscript.write: ${written.path}, written ${written.written}, version ${String(written.version).slice(0, 12)}`);
      check(written.written, "the chapter was not written");
      const history = await call<any>("manuscript.overview", { projectId });
      lines.push(`versions recorded: ${history.versions}`);
      const cites = await call<any>("citations.check", { projectId });
      lines.push(`citations.check: cited ${cites.cited.length}, missing ${cites.missing.length}, uncited ${cites.uncited.length}`);
      const purposes = await call<any>("purposes.list", { projectId });
      lines.push(`purposes: ${purposes.purposes.map((p: any) => `${p.id} [${p.formats.join(",")}]`).join(", ")}`);
    });

    const built: Record<string, { path: string; bytes: Buffer } | null> = {};
    for (const [purpose, format, magic] of [
      ["editable-copy", "Word", "PK"],
      ["review-copy", "PDF", "%PDF-"],
    ] as const) {
      await step(`build-${purpose}`, `Build of the paper: ${format} (${purpose}), in the sandbox`, async (lines) => {
        check(projectId, "no project was made");
        let b = await call<any>("outputs.build", { projectId, purpose });
        lines.push(`outputs.build: ${b.id}`);
        const until = Date.now() + 20 * 60_000;
        while (b.status === "running" && Date.now() < until) {
          await sleep(1000);
          const { builds } = await call<any>("outputs.builds", { projectId, limit: 20 });
          b = builds.find((x: any) => x.id === b.id) ?? b;
        }
        for (const s of b.steps ?? []) lines.push(`step ${s.status}: ${s.name}${s.detail && s.status !== "done" ? ` - ${String(s.detail).slice(0, 500)}` : ""}`);
        if (b.toolVersions) lines.push(`tool versions: ${Object.entries(b.toolVersions).map(([k, v]) => `${k} ${v}`).join("; ")}`);
        if (b.status !== "candidate") {
          const log = await call<any>("outputs.log", { projectId, buildId: b.id }).catch(() => ({ text: "" }));
          const tail = String(log.text).split(/\r?\n/).slice(-40);
          lines.push("end of the build's log:", ...tail.map((l) => `| ${l}`));
          // The paper template names fonts macOS ships; where one is missing XeLaTeX stops, a known limit (ROADMAP).
          // outputs.log gives the end of the log; the whole one is read from this run's own temporary data folder.
          const whole = await findFile(dataDir, (p) => path.basename(p) === "log.txt" && path.basename(path.dirname(p)) === b.id).then((p) => (p ? fsp.readFile(p, "utf8") : ""));
          // TeX under the person's own folder (MiKTeX usually is) needs the folders above it listed, and one of those is closed. The sandbox refuses before any grant. TeX Live's default, C:\texlive, is outside that folder.
          const said = `${b.error ?? ""}\n${whole}\n${log.text}`;
          if (purpose === "review-copy" && /must stay closed to (?:Scholay's sandbox|the sandbox)/.test(said)) {
            notes.push("Known limit: the TeX installation lies inside the person's own folder, which the sandbox keeps closed. TeX Live's default, C:\\texlive, is outside it. The probe step skips its LaTeX build for the same reason.");
            throw Object.assign(new Error("known limit: TeX is installed inside the person's own folder, which the sandbox keeps closed. TeX Live's default, C:\\texlive, is outside it"), { limit: true });
          }
          // fontspec of 2024 and later breaks its message over lines that begin "(fontspec)".
          const flat = `${whole}\n${log.text}`.replace(/\(fontspec\)/g, " ").replace(/\s+/g, " ");
          const font = /fontspec Error: The font "([^"]+)" cannot be found/.exec(flat)?.[1];
          const templateFonts = ["Times New Roman", "Songti SC", "Heiti SC", "Kaiti SC", "Thonburi", "Lao MN", "Hiragino Mincho ProN"];
          if (purpose === "review-copy" && font && templateFonts.includes(font)) {
            notes.push(`Known limit: the paper template (scholay-paper) names fonts macOS ships; "${font}" is not installed here, so XeLaTeX stopped. The LaTeX paper of the probe step is built without them.`);
            throw Object.assign(new Error(`known limit: the font "${font}" that the paper template names is not installed here (build ${b.id} ${b.status})`), { limit: true });
          }
          throw new Error(`build ${b.id} ended ${b.status}${b.error ? `: ${b.error}` : ""}`);
        }
        check(b.outputs.length > 0, "the build made no output");
        // The output, found through the engine: outputs.open asks this script to open it, and the request names the file.
        const before = asked.length;
        await call("outputs.open", { projectId, buildId: b.id, path: b.outputs[0].path });
        const request = asked.slice(before).find((a) => a.fn === "open");
        check(request, "outputs.open did not ask the shell to open the output");
        const bytes = await fsp.readFile(request.params.path);
        lines.push(`output ${b.outputs[0].path}: ${bytes.length} bytes, begins ${JSON.stringify(bytes.subarray(0, magic.length).toString("latin1"))}`);
        check(bytes.subarray(0, magic.length).toString("latin1") === magic, `the output does not begin with ${magic}`);
        built[purpose] = { path: request.params.path, bytes };
        if (purpose === "review-copy") {
          const pdfinfo = findProgram("pdfinfo");
          if (pdfinfo) {
            const info = await runProgram(pdfinfo, [request.params.path]);
            const pages = /^Pages:\s*(\d+)/m.exec(info.stdout)?.[1];
            lines.push(`pdfinfo: ${pages ?? "?"} pages${info.code ? `, exit ${info.code}` : ""}`);
            check(pages && Number(pages) >= 1, "pdfinfo found no page in the PDF");
          } else lines.push("pdfinfo is not here; pages not counted");
        }
      });
    }

    await step("open-check", "The open check: a program file is refused before the shell is asked; a document is passed", async (lines) => {
      const programs = ["setup.exe", process.platform === "win32" ? "run.bat" : process.platform === "darwin" ? "run.command" : "run.desktop"];
      const files: string[] = [];
      for (const name of programs) {
        const p = path.join(filesDir, name);
        await fsp.writeFile(p, name.endsWith(".exe") ? Buffer.concat([Buffer.from("MZ"), Buffer.alloc(126)]) : "echo the self-test\n");
        files.push(p);
      }
      const doc = path.join(filesDir, "readings.csv");
      await fsp.writeFile(doc, "day,rain\n1,4.2\n");
      const imported = await call<any>("library.import", { files: [...files, doc] });
      const snapshot = await call<any>("library.snapshot");
      const assets = snapshot.assets.filter((a: any) => imported.itemIds.includes(a.itemId) || imported.datasets?.includes(a.itemId));
      lines.push(`library.import: ${imported.itemIds.length} records, ${assets.length} files`);
      for (const name of [...programs, "readings.csv"]) {
        const asset = assets.find((a: any) => a.name === name);
        check(asset, `${name} was not found in the library after import`);
        const before = asked.length;
        let outcome: string;
        try {
          await call("library.open", { assetId: asset.id });
          outcome = "opened";
        } catch (e: any) {
          const message = String(e.message).replace(/\{(\w+)\}/g, (all: string, k: string) => { const d = e.detail ?? e.data; return d && typeof d === "object" && k in d ? String(d[k]) : all; });
          outcome = `refused (${e.code}): ${message}`;
        }
        const shellAsked = asked.slice(before).some((a) => a.fn === "open");
        lines.push(`${name}: ${outcome}; shell asked to open: ${shellAsked}`);
        if (name === "readings.csv") check(outcome === "opened" && shellAsked, "a document was not passed to the shell");
        else check(outcome.startsWith("refused (refused)") && !shellAsked, `${name} was not refused before the shell was asked`);
      }
      // The shell's own check, which a shell runs again just before it opens a path.
      const { checkBeforeOpening } = await import("../packages/protocol/open-check-node.ts");
      for (const p of [...files, doc]) {
        const r = await checkBeforeOpening(p);
        lines.push(`checkBeforeOpening(${path.basename(p)}): ${r.ok ? "may open" : r.missing ? "missing" : `refused (${r.reason.kind})`}`);
        check(path.basename(p) === "readings.csv" ? r.ok : !r.ok, `checkBeforeOpening gave the wrong answer for ${path.basename(p)}`);
      }
    });

    client?.close();
    client = null;
    await step("engine-stop", "Engine stopped with the command line (scholay engine stop)", async (lines) => {
      const r = await cli("--json", "--yes", "engine", "stop");
      lines.push(`exit ${r.code}: ${(r.stdout || r.stderr).trim().split("\n").join(" ")}`);
      check(r.code === 0, `scholay engine stop failed: ${r.stderr || r.stdout}`);
      check(!readLock(dataDir), "the engine's lock is still there");
      const status = await cli("engine", "status");
      lines.push(`engine status afterwards: exit ${status.code}`);
      check(status.code === 3, "engine status does not say stopped");
    });
  }

  await step("probes", "The sandbox's guarantees and the probes of attacks on it", async (lines) => {
    if (skipProbes) return { skip: "--skip-probes was given" };
    const files = ["tests/outputs/sandbox.test.ts", "tests/outputs/probes.test.ts", "tests/outputs/probes-windows.test.ts"];
    const reporter = path.join(root, "scripts", "selftest-reporter.mjs");
    const results: TestResult[] = [];
    const t0 = Date.now();
    const { code, stderr } = await new Promise<{ code: number | null; stderr: string }>((resolve) => {
      const child = spawn(
        process.execPath,
        ["--experimental-sqlite", "--no-warnings=ExperimentalWarning", "--import", "tsx", "--test", "--test-timeout=300000", `--test-reporter=${pathToFileURL(reporter).href}`, ...files],
        { cwd: root, env: { ...env, SCHOLAY_LANG: "en" }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true },
      );
      let buffer = "";
      let err = "";
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        buffer += chunk;
        let at: number;
        while ((at = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, at);
          buffer = buffer.slice(at + 1);
          if (!line.startsWith('{"selftest"')) continue;
          const r = JSON.parse(line) as TestResult;
          r.file = path.relative(root, r.file ?? "").replace(/\\/g, "/");
          results.push(r);
          say(`   ${r.result.padEnd(7)} ${(r.ms / 1000).toFixed(1).padStart(6)} s  ${r.name}`);
        }
      });
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (c: string) => (err += c));
      const timer = setTimeout(() => child.kill(), 45 * 60_000);
      child.on("close", (c) => {
        clearTimeout(timer);
        resolve({ code: c, stderr: err });
      });
    });
    const count = (r: string) => results.filter((x) => x.result === r).length;
    lines.push(`${results.length} tests in ${((Date.now() - t0) / 1000).toFixed(0)} s: ${count("passed")} passed, ${count("failed")} failed, ${count("skipped")} skipped; exit ${code}`);
    for (const r of results.filter((x) => x.result === "failed")) lines.push(`FAILED ${r.file}: ${r.name}: ${(r.error ?? "").split("\n")[0]}`);
    if (!results.length) throw new Error(`no test reported; the test run said: ${stderr.slice(-3000)}`);
    if (count("failed") || code !== 0) throw Object.assign(new Error(`${count("failed")} of ${results.length} tests failed${stderr.trim() ? `; the test run said: ${stderr.trim().slice(-2000)}` : ""}`), { results });
    return { data: results };
  });
}

// ---------------------------------------------------------------- the report

function report() {
  const failed = steps.filter((s) => s.status === "failed");
  const limits = steps.filter((s) => s.status === "limit");
  const tools = steps.find((s) => s.id === "tools")?.data as any[] | undefined;
  const system = steps.find((s) => s.id === "system")?.data as any;
  const summary = {
    result: failed.length ? "failed" : limits.length ? "passed with known limits" : "passed",
    startedAt: new Date(started).toISOString(),
    seconds: Math.round((Date.now() - started) / 1000),
    steps: steps.length,
    failed: failed.map((s) => s.id),
    limits: limits.map((s) => s.id),
  };
  const json = redactDeep({ format: 1, summary, system, steps, notes, tools });
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, "selftest-report.json"), JSON.stringify(json, null, 2) + "\n");

  const md: string[] = [
    "# Scholay Workbench self-test",
    "",
    `Result: **${summary.result}**${failed.length ? ` (failed: ${summary.failed.join(", ")})` : ""}${limits.length ? ` (known limits: ${summary.limits.join(", ")})` : ""}. ${summary.steps} steps in ${summary.seconds} s, started ${summary.startedAt}.`,
    "",
    "Paths: `<temp>` is this run's temporary folder, `~` the home folder, `<user>` the account's name.",
    "",
    "| Step | Result | Time |",
    "| --- | --- | --- |",
    ...steps.map((s) => `| ${s.title} | ${s.status} | ${(s.ms / 1000).toFixed(1)} s |`),
    "",
  ];
  for (const s of steps) {
    md.push(`## ${s.title}`, "", `Result: **${s.status}**, ${(s.ms / 1000).toFixed(1)} s.`, "");
    if (s.lines.length) md.push("```text", ...s.lines, "```", "");
    if (s.error) md.push(s.status === "limit" ? "Reason:" : "Error:", "", "```text", s.error, "```", "");
    if (s.id === "probes" && Array.isArray(s.data)) {
      md.push("| File | Test | Result | Time | Reason or error |", "| --- | --- | --- | --- | --- |");
      for (const r of s.data as TestResult[])
        md.push(`| ${r.file} | ${"  ".repeat(r.nesting)}${r.name.replace(/\|/g, "\\|")} | ${r.result} | ${(r.ms / 1000).toFixed(1)} s | ${(r.reason ?? r.error ?? "").replace(/\s+/g, " ").replace(/\|/g, "\\|").slice(0, 400)} |`);
      md.push("");
    }
  }
  if (notes.length) md.push("## Notes", "", ...notes.map((n) => `- ${n}`), "");
  fs.writeFileSync(path.join(outDir, "selftest-report.md"), redact(md.join("\n")));
  say(`\nReport: ${path.join(outDir, "selftest-report.md")} and selftest-report.json`);
  say(`Result: ${summary.result}`);
  return failed.length ? 1 : 0;
}

let code = 1;
try {
  await main();
} catch (e: any) {
  steps.push({ id: "selftest", title: "The self-test itself", status: "failed", ms: 0, lines: [], error: String(e?.stack ?? e) });
} finally {
  (client as EngineClient | null)?.close();
  // An engine left running (a step failed before the stop) is stopped through its catalogue, never by a signal.
  if (readLock(dataDir)) await cli("--yes", "engine", "stop").catch(() => undefined);
  // Where a step failed, the end of the engine's own log goes into the report.
  if (steps.some((s) => s.status === "failed")) {
    const log = await fsp.readFile(engineLogPath(dataDir), "utf8").catch(() => "");
    if (log.trim()) steps.push({ id: "engine-log", title: "The end of the engine's log", status: "info", ms: 0, lines: log.trim().split(/\r?\n/).slice(-60) });
  }
  await fsp.rm(engineLogPath(dataDir), { force: true }).catch(() => undefined);
  await fsp.rm(temp, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 }).catch(() => notes.push("The temporary folder could not be removed."));
  code = report();
}
process.exit(code);
