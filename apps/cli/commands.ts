/**
 * The command `scholay`: a shell over the operation catalogue. Each command calls named operations over door 1
 * and prints what they return, as text for a person or as JSON with --json. It holds no rule.
 */
import fs from "node:fs";
import path from "node:path";
import { EngineCallError, type EngineClient, type HostHandlers } from "../../packages/protocol/client.ts";
import { connect, defaultDataDir, engineLogPath, fromSource, readLock, StaleLock, startEngine, waitForStop } from "./engine.ts";
import { hostFunctions } from "./host.ts";
import { setLocale, t, tc, tError } from "./i18n.ts";

export type Io = {
  out: (text: string) => void;
  err: (text: string) => void;
  env: Record<string, string | undefined>;
  interactive: boolean;
  readStdin: () => Promise<string>;
  /** Where a confirmation is read from and asked on; the process's stdin and stderr when not given. */
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
};

/** A mistake in how the command was called: exit code 2. */
class UsageError extends Error {}

type Flags = {
  data: string;
  /** Whether the data folder was named (--data or SCHOLAY_DATA_DIR) rather than taken from the system's place. */
  dataNamed: boolean;
  json: boolean;
  yes: boolean;
  start: boolean;
  wait: boolean;
  idle?: number;
  lang?: string;
  help: boolean;
};

const valued = new Set(["--data", "--lang", "--idle"]);

export function parse(argv: string[], env: Record<string, string | undefined>) {
  const words: string[] = [];
  const given: Record<string, string> = {};
  const switches = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") {
      words.push(...argv.slice(i + 1));
      break;
    }
    const [name, inline] = a.startsWith("--") && a.includes("=") ? [a.slice(0, a.indexOf("=")), a.slice(a.indexOf("=") + 1)] : [a, undefined];
    if (valued.has(name)) {
      const value = inline ?? argv[++i];
      if (value === undefined) throw new UsageError(t("{flag} needs a value", { flag: name }));
      given[name] = value;
    } else if (a === "-y") switches.add("--yes");
    else if (a === "-h") switches.add("--help");
    else if (a.startsWith("--") && a.length > 2) switches.add(a);
    else words.push(a);
  }
  const known = new Set(["--json", "--yes", "--no-start", "--wait", "--help"]);
  for (const s of switches) if (!known.has(s)) throw new UsageError(t("Unknown option {flag}", { flag: s }));
  let idle: number | undefined;
  if (given["--idle"] !== undefined) {
    idle = Number(given["--idle"]);
    // A timer in Node holds at most 2^31-1 milliseconds.
    if (!Number.isFinite(idle) || idle <= 0 || idle > 2_147_483) throw new UsageError(t("--idle takes a number of seconds from 1 to 2147483"));
  }
  const flags: Flags = {
    data: path.resolve(given["--data"] ?? env.SCHOLAY_DATA_DIR ?? defaultDataDir()),
    dataNamed: given["--data"] !== undefined || !!env.SCHOLAY_DATA_DIR,
    json: switches.has("--json"),
    yes: switches.has("--yes"),
    start: !switches.has("--no-start"),
    wait: switches.has("--wait"),
    idle,
    lang: given["--lang"],
    help: switches.has("--help"),
  };
  return { words, flags };
}

const usage = () =>
  [
    t("Usage: scholay <command> [options]"),
    "",
    t("Commands:"),
    "  engine start|stop|status   " + t("Start, stop or look at the engine for a data folder"),
    "  ops [name]                 " + t("List the operation catalogue, or describe one operation"),
    "  call <operation> [json|-]  " + t("Call an operation with its parameters as JSON (- reads them from stdin)"),
    "  projects                   " + t("List the projects"),
    "  purposes <project>         " + t("List a project's purposes and their latest builds"),
    "  build <project> <purpose>  " + t("Build a purpose of a project (--wait to wait for it)"),
    "  builds <project>           " + t("List a project's builds"),
    "  citations <project>        " + t("Check a project's citations"),
    "  deliveries <project>       " + t("List a project's deliveries"),
    "  export <project> <delivery> " + t("Write a delivery's files to a folder and print it"),
    "",
    t("Options:"),
    "  --data <folder>   " + t("The data folder (default: SCHOLAY_DATA_DIR, then the system's place)"),
    "  --json            " + t("Print results as JSON"),
    "  --yes, -y         " + t("Confirm what the engine asks to confirm"),
    "  --no-start        " + t("Do not start an engine when none runs"),
    "  --idle <seconds>  " + t("With engine start: stop after this long with no client"),
    "  --lang <en|zh|ja> " + t("The language of the messages"),
    "",
    t("A project is named by its id, its name or its folder."),
  ].join("\n");

/** A moment in local time, as YYYY-MM-DD HH:MM. */
const when = (ms: number) => {
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
};

export async function run(argv: string[], io: Io): Promise<number> {
  let flags: Flags;
  let words: string[];
  try {
    setLocale(argv.find((_, i) => argv[i - 1] === "--lang") ?? argv.find((a) => a.startsWith("--lang="))?.slice(7) ?? io.env.SCHOLAY_LANG, io.env);
    ({ flags, words } = parse(argv, io.env));
    setLocale(flags.lang ?? io.env.SCHOLAY_LANG, io.env);
  } catch (e) {
    io.err(e instanceof Error ? e.message : String(e));
    io.err(t("Run scholay --help for the commands."));
    return 2;
  }
  const [command, ...rest] = words;
  if (flags.help || !command || command === "help") {
    io.out(usage());
    return command || flags.help ? 0 : 2;
  }
  const print = (value: unknown, text: () => string | string[]) => {
    if (flags.json) io.out(JSON.stringify(value, null, 2));
    else {
      const lines = text();
      io.out(Array.isArray(lines) ? lines.join("\n") : lines);
    }
  };
  // Messages for the person go to stderr when stdout carries JSON (with --json, and always for call).
  const say = (line: string) => (flags.json || command === "call" ? io.err(line) : io.out(line));
  let declined = false;
  const host = hostFunctions({ yes: flags.yes, interactive: io.interactive, say, input: io.input, output: io.output, answered: (yes) => (declined ||= !yes) });

  // The system's data folder is the person's own work. From the repository's source it is never taken by default
  // (new code runs on a trial copy first); from a build it is, as the plugin does, and said.
  if (!flags.dataNamed) {
    if (fromSource()) {
      io.err(t("From the repository's source the command does not open the system's data folder ({dataDir}): name one with --data or SCHOLAY_DATA_DIR.", { dataDir: flags.data }));
      return 2;
    }
    io.err(t("Data folder: {dataDir}", { dataDir: flags.data }));
  }

  let link: Awaited<ReturnType<typeof connect>> = null;
  const engine = async (): Promise<EngineClient> => {
    if (!link) {
      link = await connect(flags.data, host, { start: flags.start });
      if (!link) throw new EngineCallError(t("No engine runs for {dataDir}", { dataDir: flags.data }), "unavailable");
    }
    return link.client;
  };
  let lastOp: string | null = null;
  const call = async <T = any>(name: string, params: unknown = {}) => {
    const client = await engine();
    lastOp = name;
    return client.call<T>(name, params);
  };

  const needs = (n: number, what: string) => {
    if (rest.length < n) throw new UsageError(t("Missing {what}", { what }));
  };
  /** A project by id, by name, or by its folder, as the engine lists them. */
  const project = async (given: string) => {
    const all = await call<{ id: string; name: string; root: string }[]>("projects.list");
    const byId = all.find((p) => p.id === given);
    if (byId) return byId;
    const named = all.filter((p) => p.name === given);
    if (named.length === 1) return named[0];
    if (named.length > 1) throw new UsageError(t("Several projects are called {name}; name one by its id", { name: given }));
    if (fs.existsSync(given)) {
      const at = await call<{ id: string; name: string; root: string } | null>("projects.at", { root: path.resolve(given) });
      if (at) return at;
    }
    throw new UsageError(t("There is no project {project}", { project: given }));
  };

  try {
    switch (command) {
      case "engine":
        return await engineCommand(rest[0], flags, io, host, print, say);
      case "ops": {
        const ops = await call<any[]>("catalogue.describe");
        const one = rest[0] ? ops.find((o) => o.name === rest[0]) : undefined;
        if (one) {
          print(one, () => [
            `${one.name}  (${one.class})`,
            "",
            one.summary,
            "",
            t("Agent policy: {policy}", { policy: one.policy }),
            ...(one.host.length ? [t("Asks the interface for: {functions}", { functions: one.host.join(", ") })] : []),
            ...(one.effects.length ? [t("Changes: {effects}", { effects: one.effects.join(", ") })] : []),
            "",
            t("Input:"),
            JSON.stringify(one.input, null, 2),
          ]);
          return 0;
        }
        const shown = rest[0] ? ops.filter((o) => o.name.startsWith(rest[0])) : ops;
        if (rest[0] && !shown.length) throw new UsageError(t("There is no operation {name}", { name: rest[0] }));
        const width = Math.max(...shown.map((o) => o.name.length));
        print(
          shown.map((o) => ({ name: o.name, class: o.class, summary: o.summary })),
          () => [...shown.map((o) => `${o.name.padEnd(width)}  ${o.class.padEnd(5)}  ${firstSentence(o.summary)}`), "", tc(shown.length, "{count} operation", "{count} operations")],
        );
        return 0;
      }
      case "call": {
        needs(1, t("the operation's name"));
        const raw = rest[1] === "-" ? await io.readStdin() : (rest[1] ?? "{}");
        let params: unknown;
        try {
          params = JSON.parse(raw);
        } catch {
          throw new UsageError(t("The parameters are not JSON"));
        }
        const result = await call(rest[0], params);
        io.out(JSON.stringify(result ?? null, null, 2));
        // A confirmation answered no: the operation may still return, but what was asked was not done.
        if (declined) {
          io.err(t("Not done: the confirmation was declined"));
          return 1;
        }
        return 0;
      }
      case "projects": {
        const all = await call<any[]>("projects.list");
        print(all, () =>
          all.length
            ? [...all.map((p) => `${p.id}  ${p.name}\n    ${p.root}  ${tc(p.links, "{count} record", "{count} records")}`), "", tc(all.length, "{count} project", "{count} projects")]
            : t("No projects yet"),
        );
        return 0;
      }
      case "purposes": {
        needs(1, t("a project"));
        const p = await project(rest[0]);
        const r = await call<{ genre: string; purposes: any[] }>("purposes.list", { projectId: p.id });
        print(r, () =>
          r.purposes.map((x) => {
            const latest = x.latest ? t("latest build {id}: {status}, {at}", { id: x.latest.buildId, status: x.latest.status, at: when(x.latest.at) }) + (x.latest.olderThanText ? ` (${t("older than the text")})` : "") : t("not built");
            return `${x.id}  ${t(x.name)}  [${x.formats.join(", ")}]\n    ${latest}`;
          }),
        );
        return 0;
      }
      case "build": {
        needs(2, t("a project and a purpose"));
        const p = await project(rest[0]);
        let build = await call<any>("outputs.build", { projectId: p.id, purpose: rest[1] });
        say(t("Build {id} started for {purpose}", { id: build.id, purpose: rest[1] }));
        if (flags.wait) {
          while (build.status === "running") {
            await new Promise((r) => setTimeout(r, 1000));
            const { builds } = await call<{ builds: any[] }>("outputs.builds", { projectId: p.id, limit: 20 });
            build = builds.find((b) => b.id === build.id) ?? build;
          }
        }
        print(build, () => describeBuild(build));
        return build.status === "running" || build.status === "candidate" ? 0 : 1;
      }
      case "builds": {
        needs(1, t("a project"));
        const p = await project(rest[0]);
        const r = await call<{ builds: any[]; running: string | null; total: number }>("outputs.builds", { projectId: p.id });
        print(r, () =>
          r.builds.length
            ? r.builds.map((b) => `${b.id}  ${b.status}  ${when(b.createdAt)}  ${b.purposeName ? t(b.purposeName) : b.formats.join(", ")}`)
            : t("No builds yet"),
        );
        return 0;
      }
      case "citations": {
        needs(1, t("a project"));
        const p = await project(rest[0]);
        const r = await call<any>("citations.check", { projectId: p.id });
        print(r, () => [
          t("Cited: {cited}. Missing from the library: {missing}. In scope but not cited: {uncited}.", { cited: r.cited.length, missing: r.missing.length, uncited: r.uncited.length }),
          ...(r.note ? [t(r.note)] : []),
          ...(r.missing.length ? ["", t("Missing:"), ...r.missing.map((m: any) => `  ${m.key}  ${m.text}`)] : []),
          ...(r.cited.length ? ["", t("Cited:"), ...r.cited.map((c: any) => `  ${c.key}  ${c.title}${c.inScope ? "" : `  (${t("not in scope")})`}${c.noFile ? `  (${t("no file")})` : ""}`)] : []),
          ...(r.uncited.length ? ["", t("Not cited:"), ...r.uncited.map((u: any) => `  ${u.title}`)] : []),
        ]);
        return r.missing.length ? 1 : 0;
      }
      case "deliveries": {
        needs(1, t("a project"));
        const p = await project(rest[0]);
        const r = await call<{ deliveries: any[]; pendingReleases: string[] }>("deliveries.list", { projectId: p.id });
        print(r, () => [
          ...(r.deliveries.length
            ? r.deliveries.map((d) => `${d.id}  ${when(d.createdAt)}  ${d.title}  ${tc(d.files.length, "{count} file", "{count} files")}`)
            : [t("No deliveries yet")]),
          ...(r.pendingReleases.length ? ["", t("Not yet taken in from releases/: {entries}", { entries: r.pendingReleases.join(", ") })] : []),
        ]);
        return 0;
      }
      case "export": {
        needs(2, t("a project and a delivery"));
        const p = await project(rest[0]);
        const r = await call<{ folder: string }>("deliveries.export", { projectId: p.id, deliveryId: rest[1] });
        if (flags.json) io.out(JSON.stringify(r, null, 2));
        return 0;
      }
      default:
        throw new UsageError(t("Unknown command {command}", { command }));
    }
  } catch (e) {
    if (e instanceof UsageError) {
      io.err(e.message);
      io.err(t("Run scholay --help for the commands."));
      return 2;
    }
    io.err(e instanceof StaleLock ? e.message : tError(e));
    // The hint is for an operation that asks for a confirmation; any other refusal is not helped by --yes.
    if (e instanceof EngineCallError && e.code === "refused" && !flags.yes && !io.interactive && lastOp && link) {
      const asks = await (link as NonNullable<typeof link>).client
        .call<{ name: string; host: string[] }[]>("catalogue.describe")
        .then((ops) => ops.find((o) => o.name === lastOp)?.host.includes("confirm") ?? false)
        .catch(() => false);
      if (asks) io.err(t("This asks for a person's confirmation: run it again from a terminal, or with --yes."));
    }
    return 1;
  } finally {
    (link as Awaited<ReturnType<typeof connect>>)?.client.close();
  }
}

const firstSentence = (s: string) => {
  const m = /^(.*?[.!?])(\s|$)/.exec(s);
  const one = m ? m[1] : s;
  return one.length > 110 ? one.slice(0, 107) + "..." : one;
};

function describeBuild(b: any): string[] {
  return [
    t("Build {id}: {status}", { id: b.id, status: b.status }),
    ...(b.steps ?? []).map((s: any) => `  ${s.status.padEnd(7)}  ${s.name}${s.detail && s.status === "failed" ? `: ${s.detail}` : ""}`),
    ...(b.outputs ?? []).map((o: any) => `  ${t("output")}  ${o.path}`),
    ...(b.error ? [t(b.error)] : []),
  ];
}

async function engineCommand(
  action: string | undefined,
  flags: Flags,
  io: Io,
  host: HostHandlers,
  print: (value: unknown, text: () => string | string[]) => void,
  say: (line: string) => void,
): Promise<number> {
  const dataDir = flags.data;
  if (action === "start") {
    const { lock, started } = await startEngine(dataDir, { idleSeconds: flags.idle });
    if (!started && flags.idle !== undefined) say(t("An engine already runs; --idle was not applied"));
    print({ state: started ? "started" : "running", pid: lock.pid, port: lock.port, version: lock.version, dataDir }, () =>
      started
        ? t("Engine started for {dataDir} (process {pid}, port {port})", { dataDir, pid: String(lock.pid), port: String(lock.port) })
        : t("An engine already runs for {dataDir} (process {pid}, port {port})", { dataDir, pid: String(lock.pid), port: String(lock.port) }),
    );
    return 0;
  }
  if (action === "status") {
    const lock = readLock(dataDir);
    const link = lock ? await connect(dataDir, {}, { start: false }) : null;
    if (!lock || !link) {
      print({ state: "stopped", dataDir }, () => t("No engine runs for {dataDir}", { dataDir }));
      return 3;
    }
    try {
      const info = await link.client.call<any>("engine.info");
      const open = (await link.client.call<any[]>("engine.connections")).filter((c) => !c.closedAt && c.id !== link.connection);
      const value = { state: "running", pid: lock.pid, port: lock.port, startedAt: lock.startedAt, ...info, clients: open.map((c) => ({ name: c.name, openedAt: c.openedAt, calls: c.calls })), log: engineLogPath(dataDir) };
      print(value, () => [
        t("An engine runs for {dataDir} (process {pid}, port {port})", { dataDir, pid: String(lock.pid), port: String(lock.port) }),
        t("Version {version}, build {build}, started {at}", { version: info.version, build: info.build, at: when(lock.startedAt) }),
        t("Library: {folder}", { folder: info.libraryRoot }),
        ...(info.offline ? [t("Offline")] : []),
        open.length ? t("Other clients connected: {names}", { names: open.map((c) => c.name).join(", ") }) : t("No other client is connected"),
      ]);
      return 0;
    } finally {
      link.client.close();
    }
  }
  if (action === "stop") {
    const lock = readLock(dataDir);
    if (!lock) {
      print({ state: "stopped", dataDir }, () => t("No engine runs for {dataDir}", { dataDir }));
      return 0;
    }
    // The engine stops itself through its catalogue, which asks first while work runs or other clients are
    // connected. The command sends no signal: a process is reached only through a door that answered with the
    // lock's token, so a stale lock never costs another program.
    const link = await connect(dataDir, host, { start: false });
    if (!link) {
      print({ state: "stopped", dataDir }, () => t("No engine runs for {dataDir}", { dataDir }));
      return 0;
    }
    try {
      await link.client.call("engine.stop");
    } catch (e) {
      if (!(e instanceof EngineCallError && e.code === "refused") || flags.yes || io.interactive) throw e;
      io.err(tError(e));
      io.err(t("This asks for a person's confirmation: run it again from a terminal, or with --yes."));
      return 1;
    } finally {
      link.client.close();
    }
    if (!(await waitForStop(dataDir, lock))) {
      io.err(t("The engine (process {pid}) did not stop within 15 seconds", { pid: String(lock.pid) }));
      return 1;
    }
    print({ state: "stopped", pid: lock.pid, dataDir }, () => t("Engine stopped for {dataDir}", { dataDir }));
    return 0;
  }
  throw new UsageError(t("engine takes start, stop or status"));
}
