// The command `scholay`, run as a program against an engine it starts on a fresh data folder.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { EngineClient } from "../../packages/protocol/client.ts";
import { findProgram } from "../../packages/engine/kernel/platform.ts";
import { engineLogPath, readLock } from "../../apps/cli/engine.ts";
import { run } from "../../apps/cli/commands.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const main = path.join(root, "apps", "cli", "main.ts");

type Ran = { code: number | null; out: string; err: string };

/** Run the command as a person or a script would: its own process, stdin not a terminal. */
function scholay(dataDir: string, args: string[], options: { stdin?: string; env?: Record<string, string> } = {}): Promise<Ran> {
  return new Promise((resolve, reject) => {
    const env: Record<string, string | undefined> = { ...process.env, LANG: "en_US.UTF-8", LC_ALL: "", LC_MESSAGES: "", SCHOLAY_LANG: "", ...options.env };
    const child = spawn(process.execPath, ["--import", "tsx", main, "--data", dataDir, ...args], { cwd: root, env, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, out, err }));
    child.stdin.end(options.stdin ?? "");
  });
}

const json = (r: Ran) => {
  assert.equal(r.code, 0, r.err || r.out);
  return JSON.parse(r.out);
};

async function folder() {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-cli-"));
  const dataDir = path.join(base, "data");
  return {
    base,
    dataDir,
    async close() {
      // Stopped as a person stops it, through the engine's own operation: a signal is no stop on Windows, where
      // it ends the process at once and leaves its files to be let go of afterwards.
      if (readLock(dataDir)) await scholay(dataDir, ["engine", "stop"]);
      const lock = readLock(dataDir);
      if (lock) {
        try {
          process.kill(lock.pid, "SIGTERM");
        } catch {
          // Already gone.
        }
        for (let i = 0; i < 100 && readLock(dataDir); i++) await new Promise((r) => setTimeout(r, 50));
      }
      await fs.rm(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
      await fs.rm(engineLogPath(dataDir), { force: true });
    },
  };
}

test("a lock whose door refuses, its process number in use again, gives way to a new engine", async () => {
  // An engine ended by the system leaves its lock; Windows soon gives its number to another process (here this one).
  const f = await folder();
  try {
    await fs.mkdir(f.dataDir, { recursive: true });
    const port = await new Promise<number>((resolve) => {
      const probe = net.createServer().listen(0, "127.0.0.1", () => {
        const p = (probe.address() as net.AddressInfo).port;
        probe.close(() => resolve(p));
      });
    });
    await fs.writeFile(path.join(f.dataDir, "engine.lock"), JSON.stringify({ pid: process.pid, port, token: "left-behind", version: "0", protocol: "0", startedAt: 0 }));
    await fs.writeFile(path.join(f.dataDir, "engine.claim"), JSON.stringify({ pid: process.pid, nonce: "left-behind", at: 0 }));
    const started = json(await scholay(f.dataDir, ["engine", "start", "--json", "--idle", "120"]));
    assert.equal(started.state, "started");
    assert.notEqual(started.pid, process.pid);
    assert.notEqual(readLock(f.dataDir)?.token, "left-behind");
  } finally {
    // The planted lock names this process: it must never be signalled by the folder's cleanup.
    if (readLock(f.dataDir)?.pid === process.pid) await fs.rm(path.join(f.dataDir, "engine.lock"), { force: true });
    await f.close();
  }
});

test("a lock whose door refused for a moment only is the running engine's: the start says it runs", async () => {
  const f = await folder();
  let door: net.Server | undefined;
  try {
    await fs.mkdir(f.dataDir, { recursive: true });
    const port = await new Promise<number>((resolve) => {
      const probe = net.createServer().listen(0, "127.0.0.1", () => {
        const p = (probe.address() as net.AddressInfo).port;
        probe.close(() => resolve(p));
      });
    });
    await fs.writeFile(path.join(f.dataDir, "engine.lock"), JSON.stringify({ pid: process.pid, port, token: "running", version: "0", protocol: "0", startedAt: 0 }));
    const starting = scholay(f.dataDir, ["engine", "start", "--json", "--idle", "120"]);
    // The command has found the door refusing and started an engine, which watches the door for some seconds.
    for (let i = 0; i < 200 && !(await fs.stat(path.join(f.dataDir, "engine.claim")).catch(() => null)); i++) await new Promise((r) => setTimeout(r, 50));
    door = net.createServer((s) => s.on("error", () => undefined)).listen(port, "127.0.0.1");
    const said = await starting;
    assert.equal(said.code, 0, said.err);
    assert.deepEqual([json(said).state, json(said).pid], ["running", process.pid]);
    assert.equal(readLock(f.dataDir)?.token, "running", "no engine took the running one's place");
  } finally {
    door?.close();
    if (readLock(f.dataDir)?.pid === process.pid) await fs.rm(path.join(f.dataDir, "engine.lock"), { force: true });
    await f.close();
  }
});

test("two starts at once over a lock left behind make one engine: the other waits for its claim and finds it", async () => {
  // As VS Code and Obsidian opening together after a crash: each starts an engine over the same leftover lock.
  const f = await folder();
  try {
    await fs.mkdir(f.dataDir, { recursive: true });
    const port = await new Promise<number>((resolve) => {
      const probe = net.createServer().listen(0, "127.0.0.1", () => {
        const p = (probe.address() as net.AddressInfo).port;
        probe.close(() => resolve(p));
      });
    });
    await fs.writeFile(path.join(f.dataDir, "engine.lock"), JSON.stringify({ pid: process.pid, port, token: "left-behind", version: "0", protocol: "0", startedAt: 0 }));
    const both = (await Promise.all([1, 2, 3].map(() => scholay(f.dataDir, ["engine", "start", "--json", "--idle", "120"])))).map(json);
    assert.equal(both.filter((b) => b.state === "started").length, 1, JSON.stringify(both));
    assert.equal(new Set(both.map((b) => b.pid)).size, 1, "every start names the same engine");
    assert.equal(readLock(f.dataDir)?.pid, both[0].pid);
    // No engine got as far as its door: that one had opened the store and recovered its journal beside the other.
    assert.doesNotMatch(await fs.readFile(engineLogPath(f.dataDir), "utf8"), /already runs for this data folder/);
  } finally {
    if (readLock(f.dataDir)?.pid === process.pid) await fs.rm(path.join(f.dataDir, "engine.lock"), { force: true });
    await f.close();
  }
});

test("engine start, status and stop follow the lock: one engine per data folder", async () => {
  const f = await folder();
  try {
    const none = await scholay(f.dataDir, ["engine", "status"]);
    assert.equal(none.code, 3);
    assert.match(none.out, /No engine runs for/);

    const started = json(await scholay(f.dataDir, ["engine", "start", "--json", "--idle", "120"]));
    assert.equal(started.state, "started");
    // The engine's log is the person's own file: mode 0600, or on Windows (no modes) in the account's own
    // temporary folder, inside the profile, whose access list admits the account alone besides the system.
    if (process.platform !== "win32") assert.equal((await fs.stat(engineLogPath(f.dataDir))).mode & 0o777, 0o600);
    else {
      const log = await fs.realpath(engineLogPath(f.dataDir));
      assert.ok(!path.relative(await fs.realpath(os.homedir()), log).startsWith(".."), log);
    }
    const lock = readLock(f.dataDir)!;
    assert.equal(lock.pid, started.pid);
    assert.equal(lock.port, started.port);
    assert.ok(!JSON.stringify(started).includes(lock.token), "the token is never printed");

    // A second start attaches to the same engine.
    const again = json(await scholay(f.dataDir, ["engine", "start", "--json"]));
    assert.deepEqual([again.state, again.pid], ["running", started.pid]);

    const status = json(await scholay(f.dataDir, ["engine", "status", "--json"]));
    assert.equal(status.state, "running");
    assert.equal(status.dataDir, f.dataDir);
    assert.deepEqual(status.clients, []);

    // Another client is connected: a script is refused without --yes, and the engine keeps running.
    const other = await EngineClient.connect(lock.port, lock.token, {}, "another shell");
    try {
      const refused = await scholay(f.dataDir, ["engine", "stop"]);
      assert.equal(refused.code, 1);
      assert.match(refused.err, /not stopped: .*person's confirmation/);
      assert.match(refused.err, /--yes/);
      assert.ok(readLock(f.dataDir));
      const stopped = await scholay(f.dataDir, ["engine", "stop", "--yes"]);
      assert.equal(stopped.code, 0, stopped.err);
      assert.match(stopped.out, /Engine stopped/);
    } finally {
      other.client.close();
    }
    assert.equal(readLock(f.dataDir), null);
    await assert.rejects(fs.stat(path.join(f.dataDir, "engine.lock")));
    const stopAgain = await scholay(f.dataDir, ["engine", "stop"]);
    assert.equal(stopAgain.code, 0);
    assert.match(stopAgain.out, /No engine runs/);

    // --no-start does not start one.
    const not = await scholay(f.dataDir, ["projects", "--no-start"]);
    assert.equal(not.code, 1);
    assert.match(not.err, /No engine runs/);
    assert.equal(readLock(f.dataDir), null);
  } finally {
    await f.close();
  }
});

test("ops lists the catalogue, call reaches any operation, and the named forms print what the operations return", async () => {
  const f = await folder();
  try {
    // Any command starts the engine when none runs, as the plugin does.
    const ops = json(await scholay(f.dataDir, ["ops", "--json"]));
    assert.ok(readLock(f.dataDir));
    const names = ops.map((o: any) => o.name);
    for (const n of ["projects.list", "citations.check", "outputs.build", "deliveries.list", "deliveries.export"]) assert.ok(names.includes(n), n);
    const one = await scholay(f.dataDir, ["ops", "citations.check"]);
    assert.match(one.out, /citations\.check {2}\(query\)/);
    assert.match(one.out, /"projectId"/);
    const listed = await scholay(f.dataDir, ["ops"]);
    assert.match(listed.out, new RegExp(`${ops.length} operations`));

    const created = json(
      await scholay(f.dataDir, ["call", "projects.create", JSON.stringify({ name: "Trial paper", folder: path.join(f.base, "paper"), genre: "paper" })]),
    );
    assert.equal(created.name, "Trial paper");
    // Parameters from stdin.
    const viaStdin = json(await scholay(f.dataDir, ["call", "project.summary", "-"], { stdin: JSON.stringify({ projectId: created.id }) }));
    assert.ok(viaStdin);

    const projects = json(await scholay(f.dataDir, ["projects", "--json"]));
    assert.deepEqual(projects.map((p: any) => p.id), [created.id]);
    assert.match((await scholay(f.dataDir, ["projects"])).out, /Trial paper/);

    // A project by id, by name or by its folder.
    for (const given of [created.id, "Trial paper", path.join(f.base, "paper")]) {
      const check = json(await scholay(f.dataDir, ["citations", given, "--json"]));
      assert.deepEqual([check.cited, check.missing, check.uncited], [[], [], []]);
    }
    const nope = await scholay(f.dataDir, ["citations", "No such project"]);
    assert.equal(nope.code, 2);
    assert.match(nope.err, /There is no project No such project/);

    const purposes = json(await scholay(f.dataDir, ["purposes", "Trial paper", "--json"]));
    assert.ok(purposes.purposes.some((p: any) => p.id === "web-page"));
    const deliveries = json(await scholay(f.dataDir, ["deliveries", "Trial paper", "--json"]));
    assert.deepEqual(deliveries.deliveries, []);

    // Errors: the engine's own, and the command's.
    const bad = await scholay(f.dataDir, ["call", "no.such"]);
    assert.equal(bad.code, 1);
    assert.match(bad.err, /There is no operation no\.such/);
    const invalid = await scholay(f.dataDir, ["call", "tags.save", "{}"]);
    assert.equal(invalid.code, 1);
    const notJson = await scholay(f.dataDir, ["call", "tags.save", "{name"]);
    assert.equal(notJson.code, 2);
    assert.match(notJson.err, /not JSON/);
    assert.equal((await scholay(f.dataDir, ["frobnicate"])).code, 2);
    assert.equal((await scholay(f.dataDir, ["--frobnicate", "projects"])).code, 2);

    // The interface language.
    const zh = await scholay(f.dataDir, ["projects", "--lang", "zh"]);
    assert.match(zh.out, /1 个项目/);
    const ja = await scholay(f.dataDir, ["engine", "status"], { env: { LANG: "ja_JP.UTF-8" } });
    assert.match(ja.out, /エンジン/);
  } finally {
    await f.close();
  }
});

test("a confirmation: refused for a script, given with --yes, asked on a terminal", async () => {
  const f = await folder();
  try {
    const project = json(await scholay(f.dataDir, ["call", "projects.create", JSON.stringify({ name: "P", folder: path.join(f.base, "p") })]));
    const item = (id: string) => ({ title: `Work ${id}`, doi: "", authors: "", keywords: "", annotation: "", metadata: {} });
    const saved: string[] = [];
    for (const id of ["a", "b", "c"]) saved.push(json(await scholay(f.dataDir, ["call", "library.save", JSON.stringify({ item: item(id) })])).item.id);
    json(await scholay(f.dataDir, ["call", "scope.add", JSON.stringify({ projectId: project.id, ids: saved })]));

    // Not a terminal and no --yes: the command does not offer a confirmation, and the engine refuses in its words.
    const refused = await scholay(f.dataDir, ["call", "library.remove", JSON.stringify({ ids: [saved[0]] })]);
    assert.equal(refused.code, 1);
    assert.match(refused.err, /used by a project; confirm first/);
    assert.match(refused.err, /--yes/);

    const yes = await scholay(f.dataDir, ["call", "library.remove", JSON.stringify({ ids: [saved[0]] }), "--yes"]);
    assert.equal(yes.code, 0, yes.err);
    assert.equal(JSON.parse(yes.out).removed, 1);

    // On a terminal the question is asked, and the answer typed once it is shown is read.
    const typed = async (answer: string) => {
      const input = new PassThrough();
      const output = new PassThrough();
      let asked = "";
      output.on("data", (d) => {
        asked += d;
        if (/\[y\/N\]/.test(asked)) input.write(answer + "\n");
      });
      const out: string[] = [];
      const err: string[] = [];
      const code = await run(["--data", f.dataDir, "call", "library.remove", JSON.stringify({ ids: [answer === "y" ? saved[1] : saved[2]] })], {
        out: (s) => out.push(s),
        err: (s) => err.push(s),
        env: { LANG: "en_US.UTF-8" },
        interactive: true,
        readStdin: async () => "",
        input,
        output,
      });
      return { code, out: out.join("\n"), err: err.join("\n"), asked };
    };
    const agreed = await typed("y");
    assert.equal(agreed.code, 0, agreed.err);
    assert.match(agreed.asked, /Remove from the library\?/);
    assert.match(agreed.asked, /Used in: P/);
    assert.equal(JSON.parse(agreed.out).removed, 1);
    // A no is not reported as success.
    const declined = await typed("n");
    assert.equal(declined.code, 1, declined.err);
    assert.equal(JSON.parse(declined.out), null);
    assert.match(declined.err, /Not done: the confirmation was declined/);
    const snapshot = json(await scholay(f.dataDir, ["call", "library.snapshot"]));
    const kept = (snapshot.items ?? []).filter((i: any) => saved.includes(i.id) && !i.removed).map((i: any) => i.id);
    assert.deepEqual(kept, [saved[2]]);
  } finally {
    await f.close();
  }
});

const canBuild = process.platform === "darwin" && !!findProgram("pandoc");

test("build a purpose and wait for it, then deliver it and export the delivery; reveal prints the folder", { skip: canBuild ? false : "needs macOS and Pandoc" }, async () => {
  const f = await folder();
  try {
    const project = json(await scholay(f.dataDir, ["call", "projects.create", JSON.stringify({ name: "Built", folder: path.join(f.base, "built"), genre: "paper" })]));
    const unknown = await scholay(f.dataDir, ["build", "Built", "no-such-purpose"]);
    assert.equal(unknown.code, 1);

    const built = await scholay(f.dataDir, ["build", "Built", "web-page", "--wait", "--json"]);
    assert.equal(built.code, 0, built.err);
    const build = JSON.parse(built.out);
    assert.equal(build.status, "candidate");
    assert.match(built.err, /started for web-page/);
    assert.ok(build.outputs.some((o: any) => o.path.endsWith(".html")));
    const listed = await scholay(f.dataDir, ["builds", "Built"]);
    assert.match(listed.out, new RegExp(`${build.id} {2}candidate`));

    // A person's review and the delivery are operations like any other; the command reaches them by name.
    // A refusal that no confirmation would lift does not suggest --yes.
    const unreviewed = await scholay(f.dataDir, ["call", "deliveries.make", JSON.stringify({ projectId: project.id, buildIds: [build.id], title: "Too early" })]);
    assert.equal(unreviewed.code, 1);
    assert.doesNotMatch(unreviewed.err, /--yes/);
    json(await scholay(f.dataDir, ["call", "outputs.review", JSON.stringify({ projectId: project.id, buildId: build.id, format: "html", note: "Checked in a test" })]));
    const delivery = json(await scholay(f.dataDir, ["call", "deliveries.make", JSON.stringify({ projectId: project.id, buildIds: [build.id], title: "Trial delivery" })]));
    const listedDeliveries = await scholay(f.dataDir, ["deliveries", "Built"]);
    assert.match(listedDeliveries.out, /Trial delivery/);

    const exported = await scholay(f.dataDir, ["export", "Built", delivery.id]);
    assert.equal(exported.code, 0, exported.err);
    const shown = /Shown: (.+)/.exec(exported.out)![1].trim();
    const files = await fs.readdir(shown);
    assert.ok(files.length > 0);
    const asJson = json(await scholay(f.dataDir, ["export", "Built", delivery.id, "--json"]));
    // What was shown is the folder with every link followed (the open guard sends the path it checked).
    assert.equal(await fs.realpath(asJson.folder), shown);
  } finally {
    await f.close();
  }
});

test("a lock whose process does not answer as the engine: nothing is signalled or stopped, and a command that needs an engine starts its own", async () => {
  const f = await folder();
  // A program of the person's that now has the number a cut-off engine had.
  const bystander = spawn(process.execPath, ["-e", "setTimeout(() => {}, 120000)"], { stdio: "ignore" });
  try {
    await new Promise((r) => bystander.once("spawn", r));
    // A port nothing listens on: take one and let it go.
    const net = await import("node:net");
    const port = await new Promise<number>((resolve) => {
      const s = net.createServer().listen(0, "127.0.0.1", () => {
        const p = (s.address() as any).port;
        s.close(() => resolve(p));
      });
    });
    await fs.mkdir(f.dataDir, { recursive: true });
    await fs.writeFile(path.join(f.dataDir, "engine.lock"), JSON.stringify({ pid: bystander.pid, port, token: "0".repeat(64), version: "0", startedAt: Date.now() }));

    for (const args of [["engine", "stop", "--yes"], ["engine", "status"]]) {
      const r = await scholay(f.dataDir, args);
      assert.equal(r.code, 1, `${args.join(" ")}: ${r.out}`);
      assert.match(r.err, new RegExp(`names process ${bystander.pid}, which does not answer as its engine`), args.join(" "));
      assert.doesNotMatch(r.out, /Engine stopped/);
    }
    // The lock's door refuses, so it was left behind: a command that needs an engine starts one, as the engine
    // itself would start over such a lock.
    const r = await scholay(f.dataDir, ["projects"]);
    assert.equal(r.code, 0, r.err || r.out);
    assert.notEqual(readLock(f.dataDir)?.pid, bystander.pid);
    assert.equal(bystander.exitCode, null);
    assert.doesNotThrow(() => process.kill(bystander.pid!, 0), "the other program is still running");
  } finally {
    bystander.kill();
    if (readLock(f.dataDir)?.pid === bystander.pid) await fs.rm(path.join(f.dataDir, "engine.lock"), { force: true });
    await f.close();
  }
});

test("from the repository's source, the system's data folder is never opened by default", async () => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-cli-home-"));
  try {
    const env: Record<string, string | undefined> = { ...process.env, HOME: home, XDG_DATA_HOME: path.join(home, ".local", "share"), APPDATA: home, LANG: "en_US.UTF-8", LC_ALL: "", LC_MESSAGES: "" };
    delete env.SCHOLAY_DATA_DIR;
    const r = await new Promise<Ran>((resolve, reject) => {
      const child = spawn(process.execPath, ["--import", "tsx", main, "projects"], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
      let out = "";
      let err = "";
      child.stdout.on("data", (d) => (out += d));
      child.stderr.on("data", (d) => (err += d));
      child.on("error", reject);
      child.on("close", (code) => resolve({ code, out, err }));
    });
    assert.equal(r.code, 2, r.err);
    assert.match(r.err, /does not open the system's data folder/);
    assert.deepEqual(await fs.readdir(home), [], "nothing was written under the home folder");
  } finally {
    await fs.rm(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});
