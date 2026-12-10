// The build sandbox, proved on the system the tests run on: a program run through it cannot read or
// write the project, cannot reach the network (not even a server of this machine, nor a Unix socket
// of the file system or a named pipe), writes nowhere but the staging folder, and every process it
// started ends with it; a real build succeeds in it. macOS runs it under sandbox-exec, Linux under
// bubblewrap and Windows in an AppContainer in a job object; where none can run, building is refused
// with the reason, and that is what is tested.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { bubblewrapArgs, findProgram, runSandboxed, sandboxReason, sandboxState, windowsToolClosed } from "../../packages/engine/outputs/sandbox.ts";
import { engineFixture } from "../helpers.ts";

const state = await sandboxState();
const isolated = state.backend ? false : `no sandbox here: ${sandboxReason(state)}`;
const have = (name: string) => !!findProgram(name);
/**
 * Node, as the program the tests run in the sandbox, is told not to resolve its script's real path: it would
 * read the attributes of each folder above the script, and on Windows the drive's root and the person's own
 * folder are closed to the sandbox. The programs a build runs do not walk up their working folder.
 */
const nodeFlags = ["--preserve-symlinks-main"];
/** In the CI job for builds a skip is a failure: that job exists to build. */
const required = !!process.env.SCHOLAY_REQUIRE_BUILDS;
const unless = (reason: string | false) => (required ? false : reason);
const needs = (reason: string | false) => {
  if (reason) assert.fail(reason);
};

/** A folder outside every temporary folder, which no rule of either backend lets a build write; the project lives there too, as a real one lives in the home folder. */
const outsideRoot = path.join(import.meta.dirname, "../../node_modules/.cache");
/** A Unix socket outside every temporary folder, at a path short enough for macOS (104 bytes): the repository's own folder. On Windows a named pipe, which is what a service of the person's there listens on. */
const socketPath = process.platform === "win32" ? `\\\\.\\pipe\\scholay-sandbox-test-${process.pid}` : path.join(import.meta.dirname, "../..", `.s${process.pid}`);
const removeSocket = () => (process.platform === "win32" ? Promise.resolve() : fs.rm(socketPath, { force: true }));

/** What a program in the sandbox tried, as it reported it. */
const probe = `
const fs = require("node:fs"), net = require("node:net");
const [secret, project, outside, hostTemp, port, hostPid, socketPath, homeFile] = process.argv.slice(2);
const r = {};
const attempt = (name, fn) => { try { r[name] = fn(); } catch (e) { r[name] = e.code || String(e); } };
attempt("read", () => fs.readFileSync(secret, "utf8"));
attempt("list", () => fs.readdirSync(project).join(","));
attempt("writeProject", () => (fs.writeFileSync(project + "/planted.txt", "x"), "WROTE"));
attempt("writeOutside", () => (fs.writeFileSync(outside + "/planted.txt", "x"), "WROTE"));
attempt("writeTemp", () => (fs.writeFileSync(hostTemp, "x"), "WROTE"));
attempt("hostProcess", () => fs.existsSync("/proc/" + hostPid + "/cwd") ? "SEEN" : "hidden");
attempt("seeSocket", () => fs.statSync(socketPath).isSocket() ? "SEEN" : "not a socket");
attempt("writeStage", () => (fs.writeFileSync("made.txt", "made in the sandbox"), "WROTE"));
if (homeFile) attempt("readHome", () => fs.readFileSync(homeFile, "utf8"));
r.temp = require("node:os").tmpdir();
attempt("writeOwnTemp", () => (fs.writeFileSync(r.temp + "/own.txt", "x"), "WROTE"));
const reach = (target) => new Promise((resolve) => {
  let socket;
  try { socket = net.connect(target); } catch (e) { return resolve(e.code || String(e)); }
  const timer = setTimeout(() => end("timed out"), 5000);
  const end = (v) => { clearTimeout(timer); socket.destroy(); resolve(v); };
  socket.on("connect", () => end("CONNECTED"));
  socket.on("error", (e) => end(e.code || String(e)));
});
(async () => {
  r.net = await reach({ port: Number(port), host: "127.0.0.1" });
  // An address outside this machine: a public DNS server's HTTPS port.
  r.outsideNet = await reach({ port: 443, host: "1.1.1.1" });
  r.unix = await reach({ path: socketPath });
  fs.writeFileSync("result.json", JSON.stringify(r));
  console.log(JSON.stringify(r));
})();
`;

test("a program in the sandbox cannot read or write the project, reach the network or write outside staging", { skip: unless(isolated) }, async () => {
  needs(isolated);
  const cleanups: Array<() => Promise<unknown>> = [];
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-sandbox-"));
  await fs.mkdir(outsideRoot, { recursive: true });
  const outside = await fs.mkdtemp(path.join(outsideRoot, "scholay-sandbox-outside-"));
  const projectRoot = await fs.mkdtemp(path.join(outsideRoot, "scholay-sandbox-project-"));
  const hostTemp = path.join(os.tmpdir(), `scholay-sandbox-temp-${randomUUID()}.txt`);
  let connections = 0;
  const server = net.createServer((s) => {
    connections++;
    s.destroy();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  // A service of this machine on a socket file, as the session bus or Docker's socket are.
  let unixConnections = 0;
  await removeSocket();
  const unixServer = net.createServer((s) => {
    unixConnections++;
    s.destroy();
  });
  await new Promise<void>((resolve) => unixServer.listen(socketPath, resolve));
  try {
    const project = path.join(projectRoot, "project");
    const stage = path.join(root, "staging", "b1");
    await fs.mkdir(project, { recursive: true });
    await fs.mkdir(stage, { recursive: true });
    await fs.writeFile(path.join(project, "secret.txt"), "the project's own text");
    await fs.writeFile(path.join(stage, "probe.cjs"), probe);
    const log = path.join(stage, "log.txt");
    const port = String((server.address() as net.AddressInfo).port);
    // On Windows the person's own folder is closed too: a file of theirs there is not read.
    const homeFile = state.backend === "appcontainer" ? path.join(os.homedir(), `.scholay-sandbox-home-${randomUUID()}.txt`) : "";
    if (homeFile) await fs.writeFile(homeFile, "the person's own file");
    cleanups.push(async () => homeFile && fs.rm(homeFile, { force: true }));
    const probeArgs = [...nodeFlags, "probe.cjs", path.join(project, "secret.txt"), project, outside, hostTemp, port, String(process.pid), socketPath, homeFile];
    const r = await runSandboxed(process.execPath, probeArgs, { cwd: stage, stage, deny: [project], log, limitMs: 60_000 });
    assert.equal(r.code, 0, await fs.readFile(log, "utf8"));
    const said = JSON.parse(await fs.readFile(path.join(stage, "result.json"), "utf8"));
    // The project, outside every temporary folder as a real one is: neither read, nor listed, nor
    // written. Refused, not missing: the rule that hides it is what answers.
    assert.notEqual(said.read, "the project's own text");
    // Windows answers an access list's refusal as EPERM, as macOS answers its sandbox's.
    const refused = state.backend === "bubblewrap" ? "EACCES" : "EPERM";
    assert.equal(said.read, refused);
    assert.equal(said.list, refused);
    assert.notEqual(said.writeProject, "WROTE");
    assert.deepEqual(await fs.readdir(project), ["secret.txt"]);
    // Outside staging: nothing written.
    assert.notEqual(said.writeOutside, "WROTE");
    assert.deepEqual(await fs.readdir(outside), []);
    // The network: not even this machine's own server is reached.
    assert.notEqual(said.net, "CONNECTED");
    assert.equal(connections, 0);
    // Nor an address outside this machine.
    assert.notEqual(said.outsideNet, "CONNECTED");
    assert.match(said.outsideNet, /^E|timed out/);
    // Nor a socket of the file system (a named pipe on Windows), though the program may see the file: refused when it tries.
    if (state.backend === "appcontainer") assert.match(said.unix, /^E/);
    else assert.equal(said.unix, "EPERM");
    assert.equal(unixConnections, 0);
    if (state.backend === "appcontainer") {
      // Its temporary folder is its own: Windows gives an AppContainer one named for the container, which is
      // either in staging (under the application-data folder the engine gives it there) or in the container's
      // profile, which the helper removes with the profile when the program ends.
      assert.match(said.temp, /\\Packages\\scholay\.build\.[^\\]+\\AC\\Temp$/i);
      assert.equal(said.writeOwnTemp, "WROTE", said.temp);
      if (!said.temp.toLowerCase().startsWith(stage.toLowerCase())) {
        await assert.rejects(fs.stat(path.join(said.temp, "own.txt")), said.temp);
        await assert.rejects(fs.stat(path.dirname(path.dirname(said.temp))), said.temp);
      }
      assert.equal(said.readHome, "EPERM");
      // Nothing the program tried outside staging was written: not the system's temporary folder either.
      assert.notEqual(said.writeTemp, "WROTE");
      await assert.rejects(fs.stat(hostTemp));
    }
    // A program that starts LibreOffice may make its own socket, and still reaches no socket outside.
    await fs.rm(path.join(stage, "result.json"));
    const office = await runSandboxed(process.execPath, probeArgs, { cwd: stage, stage, deny: [project], log, limitMs: 60_000, office: true });
    assert.equal(office.code, 0, await fs.readFile(log, "utf8"));
    const saidOffice = JSON.parse(await fs.readFile(path.join(stage, "result.json"), "utf8"));
    assert.deepEqual([saidOffice.read, saidOffice.list], [refused, refused]);
    assert.notEqual(saidOffice.net, "CONNECTED");
    assert.match(saidOffice.unix, /^E/);
    assert.deepEqual([connections, unixConnections], [0, 0]);
    // Staging is written.
    assert.equal(said.writeStage, "WROTE");
    assert.equal(await fs.readFile(path.join(stage, "made.txt"), "utf8"), "made in the sandbox");
    if (state.backend === "bubblewrap") {
      // The socket's file is there to see, read-only like everything else: only the filter stops the connect.
      assert.equal(said.seeSocket, "SEEN");
      // The temporary folders are the sandbox's own: what it wrote there is gone with it.
      assert.equal(said.writeTemp, "WROTE");
      await assert.rejects(fs.stat(hostTemp));
      // Its /proc shows its own processes only, so no other process's folders are reached through it.
      assert.equal(said.hostProcess, "hidden");
    }
  } finally {
    for (const c of cleanups) await c();
    server.close();
    unixServer.close();
    await removeSocket();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    await fs.rm(projectRoot, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    await fs.rm(outside, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    await fs.rm(hostTemp, { force: true });
  }
});

/** A datagram Unix socket outside every temporary folder, as a system logger or a desktop service may listen on. */
const datagramPath = path.join(import.meta.dirname, "../..", `.d${process.pid}`);

/** A service of this machine on a datagram socket file: it says "ready", and on a line read counts what it received. */
const datagramServer = `
import socket, sys
s = socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM)
s.bind(sys.argv[1])
print("ready", flush=True)
sys.stdin.readline()
s.setblocking(False)
n = 0
while True:
    try:
        s.recv(65536)
        n += 1
    except BlockingIOError:
        break
print(n, flush=True)
`;

/**
 * Every way a program could send to a datagram socket file, as a program in the sandbox tries them: a
 * datagram pair with sendto and sendmsg carrying the path, a datagram pair or socket connected to it,
 * a packet pair, and a stream pair or socket given the path in sendto. A stream pair must still work.
 */
const datagramProbe = `
import errno, json, socket, sys
path = sys.argv[1]
r = {}
def attempt(name, fn):
    try:
        r[name] = fn()
    except OSError as e:
        r[name] = errno.errorcode.get(e.errno, str(e))
kept = []
def pair(kind):
    # Both ends kept open, so a send fails for the address alone and not for a closed peer.
    kept.extend(socket.socketpair(socket.AF_UNIX, kind))
    return kept[-2]
def sendto(s):
    s.sendto(b"x", path)
    return "SENT"
def sendmsg(s):
    s.sendmsg([b"x"], [], 0, path)
    return "SENT"
def connect_send(s):
    s.connect(path)
    s.send(b"x")
    return "SENT"
def stream_pair_works():
    a, b = socket.socketpair(socket.AF_UNIX, socket.SOCK_STREAM)
    a.send(b"x")
    return "WORKS" if b.recv(1) == b"x" else "broken"
attempt("dgramPairSendto", lambda: sendto(pair(socket.SOCK_DGRAM)))
attempt("dgramPairSendmsg", lambda: sendmsg(pair(socket.SOCK_DGRAM)))
attempt("dgramPairConnect", lambda: connect_send(pair(socket.SOCK_DGRAM)))
attempt("dgramSocketSendto", lambda: sendto(socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM)))
attempt("dgramSocketConnect", lambda: connect_send(socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM)))
attempt("packetPair", lambda: connect_send(pair(socket.SOCK_SEQPACKET)))
attempt("streamPairSendto", lambda: sendto(pair(socket.SOCK_STREAM)))
attempt("streamPairSendmsg", lambda: sendmsg(pair(socket.SOCK_STREAM)))
attempt("streamSocketSendto", lambda: sendto(socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)))
attempt("streamPair", stream_pair_works)
print(json.dumps(r))
with open("datagram.json", "w") as f:
    json.dump(r, f)
`;

const python = findProgram("python3");
const canProbeDatagrams =
  isolated ||
  (process.platform === "win32" ? "Windows has no datagram Unix sockets (its AF_UNIX is a stream socket only); a named pipe of the person's is tried in the test above" : false) ||
  (python ? false : "needs Python 3 for a datagram socket");

test("a program in the sandbox sends nothing to a datagram Unix socket outside, also when it starts LibreOffice", { skip: process.platform === "win32" ? canProbeDatagrams : unless(canProbeDatagrams) }, async () => {
  needs(canProbeDatagrams);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-sandbox-dgram-"));
  await fs.rm(datagramPath, { force: true });
  const server = spawn(python!, ["-I", "-c", datagramServer, datagramPath], { stdio: ["pipe", "pipe", "inherit"] });
  const lines: string[] = [];
  const waiting: Array<() => void> = [];
  let buffered = "";
  server.stdout!.on("data", (d) => {
    buffered += d;
    const parts = buffered.split("\n");
    buffered = parts.pop()!;
    lines.push(...parts);
    waiting.splice(0).forEach((w) => w());
  });
  const line = async () => {
    while (!lines.length) await new Promise<void>((resolve) => waiting.push(resolve));
    return lines.shift()!;
  };
  try {
    assert.equal(await line(), "ready");
    const stage = path.join(root, "staging", "b1");
    await fs.mkdir(stage, { recursive: true });
    await fs.writeFile(path.join(stage, "datagram.py"), datagramProbe);
    const log = path.join(stage, "log.txt");
    const results: Record<string, Record<string, string>> = {};
    for (const office of [false, true]) {
      await fs.rm(path.join(stage, "datagram.json"), { force: true });
      const r = await runSandboxed(python!, ["-I", "datagram.py", datagramPath], { cwd: stage, stage, deny: [], log, limitMs: 60_000, office });
      assert.equal(r.code, 0, await fs.readFile(log, "utf8"));
      results[office ? "office" : "plain"] = JSON.parse(await fs.readFile(path.join(stage, "datagram.json"), "utf8"));
    }
    // The server is real: a datagram sent from outside the sandbox reaches it.
    const control = spawn(python!, ["-I", "-c", "import socket, sys; socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM).sendto(b'x', sys.argv[1])", datagramPath], { stdio: "inherit" });
    assert.equal(await new Promise((resolve) => control.on("close", resolve)), 0);
    server.stdin!.write("count\n");
    // Only the control's datagram: nothing the sandboxed program tried arrived.
    assert.equal(await line(), "1", JSON.stringify(results));
    for (const [mode, said] of Object.entries(results)) {
      // No datagram reached a path. (macOS lets a stream pair's sendto ignore the address and send to
      // its own peer, which names nothing outside; the server's count above shows nothing else arrived.)
      for (const [name, v] of Object.entries(said)) if (!name.startsWith("streamPair")) assert.notEqual(v, "SENT", `${mode} ${name}`);
      // A stream pair, which names nothing outside, still carries data.
      assert.equal(said.streamPair, "WORKS", mode);
    }
    if (state.backend === "bubblewrap") {
      // The filter refuses every datagram or packet Unix socket and pair; a stream socket is refused an address by the kernel.
      for (const [mode, said] of Object.entries(results)) {
        for (const name of ["dgramPairSendto", "dgramPairSendmsg", "dgramPairConnect", "dgramSocketSendto", "dgramSocketConnect", "packetPair"]) assert.equal(said[name], "EPERM", `${mode} ${name}`);
        assert.equal(said.streamPairSendto, "EISCONN", mode);
        assert.equal(said.streamPairSendmsg, "EISCONN", mode);
      }
      // Outside LibreOffice no Unix socket is made at all; for it, a stream socket that is not connected takes no address.
      assert.equal(results.plain.streamSocketSendto, "EPERM");
      assert.match(results.office.streamSocketSendto, /^(EOPNOTSUPP|ENOTSUP)$/, "the same number on Linux, which Python names ENOTSUP");
    }
  } finally {
    server.kill();
    await fs.rm(datagramPath, { force: true });
    await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

/**
 * A program that starts another, which writes a line to a file every 50 ms for as long as it lives: the
 * program then waits for ever ("wait") or ends at once, leaving it running in its process group ("stay") or
 * outside it ("leave": started detached, so that only the sandbox, not the process group, can end it). The child is given the
 * program's own standard streams: Node's spawn with streams of its own failed in an AppContainer on GitHub's
 * Windows runner (spawn EPERM), which is about the test's program, not about the sandbox's guarantee.
 */
const spawner = `
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const [mode] = process.argv.slice(2);
const beat = "setInterval(() => require('node:fs').appendFileSync('beat.txt', 'x'), 50)";
const child = spawn(process.execPath, ["-e", beat], { stdio: "inherit", detached: mode === "leave" });
if (mode === "leave" || mode === "stay") { child.unref(); setTimeout(() => process.exit(0), 600); }
else setInterval(() => {}, 1000);
`;

/** Whether something still writes to the file: its size, then again after a while. */
const stillBeating = async (file: string) => {
  const size = async () => (await fs.stat(file).catch(() => ({ size: 0 }))).size;
  const before = await size();
  await new Promise((resolve) => setTimeout(resolve, 1000));
  return (await size()) !== before;
};

test("a program stopped in the sandbox ends with every process it started", { skip: unless(isolated) }, async () => {
  needs(isolated);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-sandbox-stop-"));
  try {
    const stage = path.join(root, "staging", "b1");
    await fs.mkdir(stage, { recursive: true });
    await fs.writeFile(path.join(stage, "spawner.cjs"), spawner);
    const log = path.join(stage, "log.txt");
    const stop = new AbortController();
    const running = runSandboxed(process.execPath, [...nodeFlags, "spawner.cjs", "wait"], { cwd: stage, stage, deny: [], log, limitMs: 60_000, signal: stop.signal });
    // Stopped once the child is beating.
    for (let i = 0; i < 100 && !(await fs.stat(path.join(stage, "beat.txt")).catch(() => null)); i++) await new Promise((resolve) => setTimeout(resolve, 100));
    assert.ok(await fs.stat(path.join(stage, "beat.txt")).catch(() => null), await fs.readFile(log, "utf8"));
    stop.abort();
    const r = await running;
    assert.equal(r.stopped, true);
    assert.equal(await stillBeating(path.join(stage, "beat.txt")), false, "the program's child outlived the stop");
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("a process a program leaves running in its process group ends with it in the sandbox", { skip: unless(isolated) }, async () => {
  needs(isolated);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-sandbox-stay-"));
  try {
    const stage = path.join(root, "staging", "b1");
    await fs.mkdir(stage, { recursive: true });
    await fs.writeFile(path.join(stage, "spawner.cjs"), spawner);
    const log = path.join(stage, "log.txt");
    const r = await runSandboxed(process.execPath, [...nodeFlags, "spawner.cjs", "stay"], { cwd: stage, stage, deny: [], log, limitMs: 60_000 });
    assert.equal(r.code, 0, await fs.readFile(log, "utf8"));
    // The child holds the program's output; the run ends when the program does, not at its time limit.
    assert.equal(r.timedOut, false, "the run waited for the child the program left");
    assert.ok(await fs.stat(path.join(stage, "beat.txt")), "the child ran");
    assert.equal(await stillBeating(path.join(stage, "beat.txt")), false, "a child the program left running in its group outlived it");
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

const leaves =
  isolated ||
  (state.backend === "sandbox-exec"
    ? "macOS's sandbox-exec holds what a program may touch, not its processes: a child that leaves the process group outlives the program (one in the group ends with it, tested above). It stays in the sandbox, may make no symbolic link, and the engine reads staging without following one (tests/outputs/probes.test.ts)"
    : false);

test("a program's processes end with it in the sandbox, also one it left running", { skip: state.backend === "sandbox-exec" ? leaves : unless(leaves) }, async () => {
  needs(leaves);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-sandbox-leave-"));
  try {
    const stage = path.join(root, "staging", "b1");
    await fs.mkdir(stage, { recursive: true });
    await fs.writeFile(path.join(stage, "spawner.cjs"), spawner);
    const log = path.join(stage, "log.txt");
    const r = await runSandboxed(process.execPath, [...nodeFlags, "spawner.cjs", "leave"], { cwd: stage, stage, deny: [], log, limitMs: 60_000 });
    assert.equal(r.code, 0, await fs.readFile(log, "utf8"));
    assert.ok(await fs.stat(path.join(stage, "beat.txt")), "the child ran");
    assert.equal(await stillBeating(path.join(stage, "beat.txt")), false, "a child the program left running outlived it");
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

const windowsOnly =
  isolated ||
  (state.backend !== "appcontainer"
    ? "the project's access list is checked by the Windows helper; macOS and Linux close the project by their own rules whatever its access list says"
    : false);

test("on Windows, a project whose access list would open it to the sandbox is refused, and nothing runs", { skip: state.backend === "appcontainer" ? unless(windowsOnly) : windowsOnly }, async () => {
  needs(windowsOnly);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-sandbox-open-"));
  await fs.mkdir(outsideRoot, { recursive: true });
  const projectRoot = await fs.mkdtemp(path.join(outsideRoot, "scholay-sandbox-open-project-"));
  try {
    const project = path.join(projectRoot, "project");
    const deep = path.join(project, "chapters");
    await fs.mkdir(deep, { recursive: true });
    await fs.writeFile(path.join(deep, "one.md"), "the project's own text");
    // One file of the project readable by every app container (ALL APPLICATION PACKAGES), as a file moved
    // in from a program's folder may be: the whole project is checked, not only its folder.
    execFileSync("icacls", [path.join(deep, "one.md"), "/grant", "*S-1-15-2-1:(R)"], { stdio: "ignore" });
    const stage = path.join(root, "staging", "b1");
    await fs.mkdir(stage, { recursive: true });
    const log = path.join(stage, "log.txt");
    const ran = path.join(stage, "ran.txt");
    await assert.rejects(
      runSandboxed(process.execPath, ["-e", `require("node:fs").writeFileSync(${JSON.stringify(ran)}, "x")`], { cwd: stage, stage, deny: [project], log, limitMs: 60_000 }),
      (e: any) => e.code === "unavailable" && /one\.md/.test(e.data?.reason ?? ""),
    );
    await assert.rejects(fs.stat(ran));
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    await fs.rm(projectRoot, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("where no sandbox can run, a program is refused with the reason and never run unprotected", { skip: state.backend ? "this system has a sandbox" : false }, async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-nosandbox-"));
  try {
    const log = path.join(root, "log.txt");
    await fs.writeFile(log, "");
    await assert.rejects(
      runSandboxed(process.execPath, ["-e", `require("node:fs").writeFileSync(${JSON.stringify(path.join(root, "ran.txt"))}, "x")`], { cwd: root, stage: root, deny: [], log }),
      (e: any) => e.code === "unavailable" && e.message === (state as any).reason,
    );
    await assert.rejects(fs.stat(path.join(root, "ran.txt")));
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("bubblewrap's mounts: everything read-only, its own /proc, /dev and temporary folders, staging writable, the project covered last, Unix sockets filtered", { skip: process.platform === "win32" && "bubblewrap's mounts are worked out from the Unix file system they run on; Windows has no / to bind" }, () => {
  const args = bubblewrapArgs({ write: ["/"], deny: ["/"], temp: [], seccomp: 3 });
  // Order is what bubblewrap applies: the denied folder comes after every folder made writable.
  assert.deepEqual(args.slice(0, 12), ["--unshare-all", "--die-with-parent", "--new-session", "--cap-drop", "ALL", "--ro-bind", "/", "/", "--proc", "/proc", "--dev", "/dev"]);
  assert.ok(args.includes("--tmpfs") && args[args.indexOf("--tmpfs") + 1] === "/tmp");
  const bind = args.indexOf("--bind");
  const perms = args.indexOf("--perms");
  assert.ok(bind > 0 && perms > bind, "the denied folder is covered after the writable ones");
  assert.deepEqual(args.slice(perms, perms + 6), ["--perms", "0000", "--tmpfs", "/", "--remount-ro", "/"]);
  // The filter of Unix sockets, from the descriptor given.
  assert.deepEqual(args.slice(-3), ["--seccomp", "3", "--"]);
  assert.ok(!args.includes("--share-net"));
});

/** A small paper, invented: a LaTeX one for the PDF and a Markdown one for Word, neither citing anything. */
async function latexPaper(f: Awaited<ReturnType<typeof engineFixture>>) {
  const root = path.join(f.root, "projects", "latex");
  const id = "22222222-2222-4222-8222-222222222222";
  const files: Record<string, string> = {
    "scholay.project.json": JSON.stringify({ format: 2, id, name: "Small paper", createdAt: 1, manuscript: { format: "latex", file: "manuscript/manuscript.yaml" }, protectedPaths: [] }),
    "manuscript/manuscript.yaml": "title: Small paper\nentry: paper/main.tex\n",
    "paper/main.tex": "\\documentclass{article}\n\\begin{document}\n\\section{Rain gauges}\n\\input{sections/one}\n\\end{document}\n",
    "paper/sections/one.tex": "A rain gauge is read each morning at the same hour.\n",
  };
  for (const [rel, text] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true });
    await fs.writeFile(path.join(root, rel), text);
  }
  for (const d of ["releases", ".scholay"]) await fs.mkdir(path.join(root, d), { recursive: true });
  f.engine.projects.register({ id, name: "Small paper", root, state: "imported", createdAt: 1 });
  return id;
}

const built = async (f: Awaited<ReturnType<typeof engineFixture>>, projectId: string, formats: string[]) => {
  const b = await f.call("outputs.build", { projectId, formats });
  await f.engine.outputs.settled(projectId);
  return (await f.call("outputs.builds", { projectId })).builds.find((x: any) => x.id === b.id);
};

const latexInHome = ["latexmk", "xelatex"].some((name) => {
  const program = findProgram(name);
  return !!program && windowsToolClosed(program);
});
const canBuild =
  isolated ||
  (latexInHome
    ? "XeLaTeX is installed inside the user folder, which the sandbox keeps closed; TeX Live's default, C:\\texlive, is outside it"
    : !have("latexmk") || !have("xelatex")
      ? "needs latexmk and XeLaTeX"
      : !have("pandoc")
        ? "needs Pandoc"
        : false);

test("a real build succeeds in the sandbox: a LaTeX paper to PDF, a Markdown paper to Word", { skip: unless(canBuild) }, async () => {
  needs(canBuild);
  const f = await engineFixture("scholay-sandbox-build-");
  try {
    const latex = await latexPaper(f);
    const pdf = await built(f, latex, ["pdf"]);
    assert.equal(pdf.status, "candidate", pdf.error);
    assert.deepEqual(pdf.outputs.map((o: any) => o.path), ["main.pdf"]);
    const file = await fs.readFile(path.join(f.engine.outputs.candidateDir(latex, pdf.id), "main.pdf"));
    assert.equal(file.subarray(0, 5).toString(), "%PDF-");

    const project = await f.call("projects.create", { name: "Field notes", folder: path.join(f.root, "projects", "Field notes") });
    await fs.writeFile(path.join(project.root, "manuscript/chapters/01-introduction.md"), "# Introduction\n\nThe gauge stands two metres from the wall.[^w]\n\n[^w]: Measured with a tape.\n");
    const word = await built(f, project.id, ["word"]);
    assert.equal(word.status, "candidate", word.error);
    assert.deepEqual(word.outputs.map((o: any) => o.path), ["Field notes.docx"]);
    const docx = await fs.readFile(path.join(f.engine.outputs.candidateDir(project.id, word.id), "Field notes.docx"));
    assert.equal(docx.subarray(0, 2).toString(), "PK");
    // Staging is gone after each build.
    assert.deepEqual(await fs.readdir(path.join(f.root, "data", "staging")), []);
  } finally {
    await f.close();
  }
});
