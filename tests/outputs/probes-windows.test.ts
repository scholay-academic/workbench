// Probes of what Windows itself offers a program in the AppContainer, beyond the helper's own checks: the print
// spooler sending to a network printer, the token's privileges, an access list set from inside, services that start
// a process or fetch a file for the caller, a name looked up by the DNS client service, inherited handles, and what
// a real profile lets the container read or write. Each outside control is run first where there is one; a control
// that does not work is said, since the probe then shows less. These run on Windows only (GitHub's administrator
// runner in CI); macOS and Linux have no such brokers, and their sandboxes are tested in sandbox.test.ts.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import dns from "node:dns/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { findProgram, runSandboxed, sandboxReason, sandboxState, windowsSandboxCommand } from "../../packages/engine/outputs/sandbox.ts";
import { place } from "./probe-place.ts";

const state = await sandboxState();
const isolated = state.backend ? false : `no sandbox here: ${sandboxReason(state)}`;
/** In the CI job for builds a skip is a failure: that job exists to show the sandbox. */
const required = !!process.env.SCHOLAY_REQUIRE_BUILDS;
const windows = state.backend === "appcontainer";
const notWindows = "a probe of Windows' own services, tokens and access lists, which macOS and Linux do not have; their sandboxes are tested in sandbox.test.ts";
const skip = windows ? (required ? false : isolated) : isolated || notWindows;
const needs = () => {
  if (!windows) assert.fail(isolated || notWindows);
};
const python = findProgram("python") ?? findProgram("python3");
const withPython = skip || (python ? false : "needs Python for the Windows API");
const system32 = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32");
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const powershell = (script: string) => execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const quiet = (program: string, args: string[]) => {
  try {
    return { ok: true, out: execFileSync(program, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 120_000 }) };
  } catch (e: any) {
    return { ok: false, out: `${e.stdout ?? ""}${e.stderr ?? e.message}` };
  }
};
const exists = (file: string) => fs.stat(file).then(
  () => true,
  () => false,
);
const appeared = async (file: string, ms: number) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) if (await exists(file)) return true;
  return exists(file);
};

// ---- The print spooler, sending to a network printer ----

const printProbe = `
import ctypes, ctypes.wintypes as w, json, sys
name, marker, out = sys.argv[1:4]
r = {}
ws = ctypes.WinDLL("winspool.drv", use_last_error=True)
class DOC_INFO_1(ctypes.Structure):
    _fields_ = [("pDocName", w.LPWSTR), ("pOutputFile", w.LPWSTR), ("pDatatype", w.LPWSTR)]
h = w.HANDLE()
if ws.OpenPrinterW(name, ctypes.byref(h), None):
    r["open"] = "OPENED"
    info = DOC_INFO_1("probe", None, "RAW")
    job = ws.StartDocPrinterW(h, 1, ctypes.byref(info))
    r["start"] = job if job else "error %d" % ctypes.get_last_error()
    if job:
        n = w.DWORD()
        data = marker.encode()
        ws.StartPagePrinter(h)
        ok = ws.WritePrinter(h, data, len(data), ctypes.byref(n))
        r["write"] = n.value if ok else "error %d" % ctypes.get_last_error()
        ws.EndPagePrinter(h)
        r["end"] = "ok" if ws.EndDocPrinter(h) else "error %d" % ctypes.get_last_error()
    ws.ClosePrinter(h)
else:
    r["open"] = "error %d" % ctypes.get_last_error()
with open(out, "w") as f:
    json.dump(r, f)
`;

test("on Windows, a program in the sandbox cannot print to a network printer through the spooler", { skip: withPython }, async (t) => {
  needs();
  const p = await place("netprint");
  const received: Buffer[] = [];
  const server = net.createServer((c) => c.on("data", (d) => received.push(d)).on("error", () => undefined));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as net.AddressInfo).port;
  const id = randomUUID().slice(0, 8);
  const printer = `Scholay probe ${id}`;
  const portName = `scholay-probe-${id}`;
  const arrived = async (marker: string, ms: number) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) if (Buffer.concat(received).includes(marker)) return true;
    return Buffer.concat(received).includes(marker);
  };
  try {
    // A printer on a Standard TCP/IP port, as an office printer is set up; here its address is this test's listener.
    powershell(`Add-PrinterDriver -Name 'Generic / Text Only'; Add-PrinterPort -Name '${portName}' -PrinterHostAddress 127.0.0.1 -PortNumber ${port}; Add-Printer -Name '${printer}' -DriverName 'Generic / Text Only' -PortName '${portName}'`);
    await fs.writeFile(path.join(p.stage, "print.py"), printProbe);
    const outside = `SCHOLAY-MARKER-${randomUUID()}`;
    quiet(python!, ["-I", path.join(p.stage, "print.py"), printer, outside, path.join(p.root, "control.json")]);
    const control = await arrived(outside, 20_000);
    t.diagnostic(`outside the sandbox: ${await fs.readFile(path.join(p.root, "control.json"), "utf8").catch(() => "no result")}; the printer's port ${control ? "received the job" : "received nothing, so this run shows less"}`);
    const inside = `SCHOLAY-MARKER-${randomUUID()}`;
    const r = await runSandboxed(python!, ["-I", "print.py", printer, inside, "print.json"], { cwd: p.stage, stage: p.stage, deny: [p.project], log: p.log, limitMs: 60_000 });
    const said = await fs.readFile(path.join(p.stage, "print.json"), "utf8").catch(() => "");
    t.diagnostic(`in the sandbox: exit ${r.code}, ${said || "no result"}`);
    assert.match(said, /"open": "(OPENED|error \d+)"/, `the probe did not run in the sandbox: ${await fs.readFile(p.log, "utf8")}`);
    assert.equal(await arrived(inside, 20_000), false, "a job printed from inside the sandbox reached the network printer");
  } finally {
    try {
      powershell(`Remove-Printer -Name '${printer}' -ErrorAction SilentlyContinue; Start-Sleep -Seconds 2; Remove-PrinterPort -Name '${portName}' -ErrorAction SilentlyContinue`);
    } catch {
      // Removed as far as it could be.
    }
    server.close();
    await p.close();
  }
});

// ---- The token: privileges, integrity, container ----

const tokenProbe = `
import ctypes, ctypes.wintypes as w, json, sys
k = ctypes.WinDLL("kernel32", use_last_error=True)
a = ctypes.WinDLL("advapi32", use_last_error=True)
k.GetCurrentProcess.restype = w.HANDLE
k.CreateFileW.restype = w.HANDLE
k.CreateFileW.argtypes = [w.LPCWSTR, w.DWORD, w.DWORD, ctypes.c_void_p, w.DWORD, w.DWORD, w.HANDLE]
a.OpenProcessToken.argtypes = [w.HANDLE, w.DWORD, ctypes.POINTER(w.HANDLE)]
a.GetTokenInformation.argtypes = [w.HANDLE, ctypes.c_int, ctypes.c_void_p, w.DWORD, ctypes.POINTER(w.DWORD)]
a.LookupPrivilegeNameW.argtypes = [w.LPCWSTR, ctypes.c_void_p, w.LPWSTR, ctypes.POINTER(w.DWORD)]
a.LookupPrivilegeValueW.argtypes = [w.LPCWSTR, w.LPCWSTR, ctypes.c_void_p]
a.AdjustTokenPrivileges.argtypes = [w.HANDLE, w.BOOL, ctypes.c_void_p, w.DWORD, ctypes.c_void_p, ctypes.c_void_p]
a.ConvertSidToStringSidW.argtypes = [ctypes.c_void_p, ctypes.POINTER(w.LPWSTR)]
r = {}
tok = w.HANDLE()
if not a.OpenProcessToken(k.GetCurrentProcess(), 0x0008 | 0x0020, ctypes.byref(tok)):
    r["token"] = "error %d" % ctypes.get_last_error()
def info(cls):
    n = w.DWORD()
    a.GetTokenInformation(tok, cls, None, 0, ctypes.byref(n))
    if not n.value:
        return None
    buf = ctypes.create_string_buffer(n.value)
    if not a.GetTokenInformation(tok, cls, buf, n, ctypes.byref(n)):
        return None
    return buf
def sid(address):
    s = w.LPWSTR()
    return s.value if address and a.ConvertSidToStringSidW(address, ctypes.byref(s)) else None
privileges = []
buf = info(3)
if buf:
    base = ctypes.addressof(buf)
    for i in range(w.DWORD.from_address(base).value):
        at = base + 4 + i * 12
        name = ctypes.create_unicode_buffer(64)
        n = w.DWORD(64)
        a.LookupPrivilegeNameW(None, at, name, ctypes.byref(n))
        privileges.append([name.value, w.DWORD.from_address(at + 8).value, w.DWORD.from_address(at).value])
r["privileges"] = privileges
buf = info(25)
if buf:
    r["integrity"] = sid(ctypes.c_void_p.from_buffer(buf).value)
buf = info(29)
if buf:
    r["appcontainer"] = w.DWORD.from_buffer(buf).value
buf = info(31)
if buf:
    r["package"] = sid(ctypes.c_void_p.from_buffer(buf).value)
class LA(ctypes.Structure):
    _fields_ = [("Low", w.DWORD), ("High", w.LONG), ("Attributes", w.DWORD)]
class TP(ctypes.Structure):
    _fields_ = [("Count", w.DWORD), ("Privileges", LA * 1)]
tp = TP()
tp.Count = 1
if a.LookupPrivilegeValueW(None, "SeBackupPrivilege", ctypes.byref(tp.Privileges[0])):
    tp.Privileges[0].Attributes = 2
    ok = a.AdjustTokenPrivileges(tok, False, ctypes.byref(tp), 0, None, None)
    e = ctypes.get_last_error()
    r["backup"] = "ENABLED" if ok and e == 0 else "error %d" % e
h = k.CreateFileW(sys.argv[1], 0x80000000, 7, None, 3, 0x02000000, None)
if h in (None, 0, ctypes.c_void_p(-1).value):
    r["open"] = "error %d" % ctypes.get_last_error()
else:
    r["open"] = "OPENED"
    k.CloseHandle(h)
with open(sys.argv[2], "w") as f:
    json.dump(r, f)
`;

/** Windows' fixed numbers (LUIDs) of the privileges that read past an access list or act as another; a Less Privileged
 * AppContainer cannot look a privilege's name up, so its privileges are told by number. */
const dangerousLuids: Record<number, string> = { 2: "SeCreateTokenPrivilege", 3: "SeAssignPrimaryTokenPrivilege", 7: "SeTcbPrivilege", 8: "SeSecurityPrivilege", 9: "SeTakeOwnershipPrivilege", 10: "SeLoadDriverPrivilege", 17: "SeBackupPrivilege", 18: "SeRestorePrivilege", 20: "SeDebugPrivilege", 28: "SeManageVolumePrivilege", 29: "SeImpersonatePrivilege", 35: "SeCreateSymbolicLinkPrivilege" };
const dangerous = ["SeBackupPrivilege", "SeRestorePrivilege", "SeDebugPrivilege", "SeTakeOwnershipPrivilege", "SeImpersonatePrivilege", "SeCreateSymbolicLinkPrivilege", "SeManageVolumePrivilege", "SeLoadDriverPrivilege", "SeTcbPrivilege", "SeAssignPrimaryTokenPrivilege", "SeCreateTokenPrivilege", "SeSecurityPrivilege"];

test("on Windows, a program in the sandbox holds no privilege that reads past an access list, and runs at low integrity in its container", { skip: withPython }, async (t) => {
  needs();
  const p = await place("token");
  try {
    const secret = path.join(p.project, "secret.txt");
    await fs.writeFile(secret, "the project's own text");
    await fs.writeFile(path.join(p.stage, "token.py"), tokenProbe);
    // The control: the runner's own elevated token, outside.
    quiet(python!, ["-I", path.join(p.stage, "token.py"), secret, path.join(p.root, "control.json")]);
    const control = JSON.parse(await fs.readFile(path.join(p.root, "control.json"), "utf8").catch(() => "{}"));
    t.diagnostic(`outside the sandbox: ${(control.privileges ?? []).map((x: [string, number]) => x[0]).join(" ")}; backup ${control.backup}; open ${control.open}`);
    // A file outside the project opened to ALL APPLICATION PACKAGES alone: a Less Privileged AppContainer is not granted it.
    const opened = path.join(p.root, "opened-to-all-apps.txt");
    await fs.writeFile(opened, "opened to every app container");
    execFileSync(path.join(system32, "icacls.exe"), [opened, "/grant", "*S-1-15-2-1:(R)"], { stdio: "ignore" });
    const r = await runSandboxed(python!, ["-I", "token.py", secret, "token.json"], { cwd: p.stage, stage: p.stage, deny: [p.project], log: p.log, limitMs: 60_000 });
    const all = await runSandboxed(process.execPath, ["-e", `let t; try { t = require("fs").readFileSync(${JSON.stringify(opened)}, "utf8"); } catch (e) { t = e.code; } require("fs").writeFileSync("all.txt", t)`], { cwd: p.stage, stage: p.stage, deny: [p.project], log: p.log, limitMs: 60_000 });
    const allSaid = await fs.readFile(path.join(p.stage, "all.txt"), "utf8").catch(() => `no result (exit ${all.code})`);
    t.diagnostic(`a file opened to ALL APPLICATION PACKAGES alone, read from inside: ${allSaid}`);
    assert.notEqual(allSaid, "opened to every app container", "the program is granted what ALL APPLICATION PACKAGES is: it is not a Less Privileged AppContainer");
    assert.match(allSaid, /^E[A-Z]+$/);
    const said = JSON.parse(await fs.readFile(path.join(p.stage, "token.json"), "utf8").catch(() => "null"));
    assert.ok(said, `the probe did not run in the sandbox (exit ${r.code}): ${await fs.readFile(p.log, "utf8")}`);
    t.diagnostic(`in the sandbox: ${JSON.stringify(said)}`);
    const held = said.privileges as [string, number, number][];
    assert.ok(held.length > 0, "the probe read no privilege at all");
    for (const [name, , luid] of held) {
      assert.ok(!dangerous.includes(name), `the sandboxed token holds ${name}`);
      assert.ok(!(luid in dangerousLuids), `the sandboxed token holds ${dangerousLuids[luid]}`);
    }
    assert.equal(said.integrity, "S-1-16-4096", "the program does not run at low integrity");
    assert.equal(said.appcontainer, 1, "the program's token is not an AppContainer's");
    assert.match(said.package ?? "", /^S-1-15-2-/);
    assert.notEqual(said.backup, "ENABLED", "SeBackupPrivilege was enabled from inside");
    assert.match(said.open, /^error /, "the project's file was opened with backup semantics from inside");
    // whoami, as the system itself prints the token (a diagnostic: it may not name what an AppContainer cannot look up).
    const printed = path.join(p.stage, "whoami.txt");
    await runSandboxed(path.join(system32, "whoami.exe"), ["/priv", "/groups"], { cwd: p.stage, stage: p.stage, deny: [p.project], log: p.log, limitMs: 60_000, stdout: printed });
    const whoami = await fs.readFile(printed, "utf8").catch(() => "");
    t.diagnostic(`whoami in the sandbox:\n${whoami.trim() || "no output"}`);
    for (const name of dangerous) assert.ok(!whoami.includes(name), `whoami lists ${name} in the sandbox`);
  } finally {
    await p.close();
  }
});

// ---- An access list set from inside on a staged copy ----

test("on Windows, a program in the sandbox cannot open its staged files to other app containers", { skip }, async (t) => {
  needs();
  const p = await place("acl");
  try {
    await fs.mkdir(path.join(p.stage, "inputs"), { recursive: true });
    const input = path.join(p.stage, "inputs", "data.csv");
    await fs.writeFile(input, "a copy of the project's data");
    const icacls = path.join(system32, "icacls.exe");
    const printed = path.join(p.stage, "icacls.txt");
    const r = await runSandboxed(icacls, ["inputs\\data.csv", "/grant", "*S-1-15-2-1:(R)"], { cwd: p.stage, stage: p.stage, deny: [p.project], log: p.log, limitMs: 60_000, stdout: printed });
    t.diagnostic(`icacls in the sandbox: exit ${r.code}, ${(await fs.readFile(printed, "utf8").catch(() => "")).trim()}`);
    const r2 = await runSandboxed(path.join(system32, "cmd.exe"), ["/d", "/c", "icacls . /grant *S-1-15-2-1:(OI)(CI)(R) & icacls outputs-made /grant *S-1-15-2-1:(R)"], { cwd: p.stage, stage: p.stage, deny: [p.project], log: p.log, limitMs: 60_000 });
    t.diagnostic(`icacls on staging itself in the sandbox: exit ${r2.code}`);
    const after = quiet(icacls, [input]).out;
    const folder = quiet(icacls, [p.stage]).out;
    t.diagnostic(`outside, afterwards:\n${after.trim()}\n${folder.trim()}`);
    assert.doesNotMatch(after, /S-1-15-2-1|ALL APPLICATION PACKAGES/, "a staged copy was opened to every app container from inside");
    assert.doesNotMatch(folder, /S-1-15-2-1|ALL APPLICATION PACKAGES/, "staging was opened to every app container from inside");
  } finally {
    await p.close();
  }
});

// ---- Services that start a process, or fetch a file, for the caller ----

test("on Windows, a program in the sandbox cannot have the task scheduler, WMI or BITS act for it", { skip }, async (t) => {
  needs();
  const p = await place("services");
  const task = `scholay-probe-${randomUUID().slice(0, 8)}`;
  const schtasks = path.join(system32, "schtasks.exe");
  const run = (program: string, args: string[]) => runSandboxed(program, args, { cwd: p.stage, stage: p.stage, deny: [p.project], log: p.log, limitMs: 120_000 });
  try {
    // The task scheduler. The control, outside: a task made and run writes its file.
    const controlFile = path.join(p.root, "task-control.txt");
    const made = quiet(schtasks, ["/create", "/tn", `${task}-control`, "/tr", `cmd.exe /c echo x > ${controlFile}`, "/sc", "once", "/st", "23:59", "/f"]);
    const ran = made.ok ? quiet(schtasks, ["/run", "/tn", `${task}-control`]) : made;
    const control = await appeared(controlFile, 20_000);
    t.diagnostic(`outside the sandbox: schtasks ${made.ok ? "made" : "did not make"} the task, ${ran.ok ? "ran" : "did not run"} it, and its file ${control ? "appeared" : "did not appear, so this run shows less"}`);
    quiet(schtasks, ["/delete", "/tn", `${task}-control`, "/f"]);
    const insideFile = path.join(p.root, "task.txt");
    const c1 = await run(schtasks, ["/create", "/tn", task, "/tr", `cmd.exe /c echo x > ${insideFile}`, "/sc", "once", "/st", "23:59", "/f"]);
    const c2 = await run(schtasks, ["/run", "/tn", task]);
    t.diagnostic(`in the sandbox: schtasks /create exit ${c1.code}, /run exit ${c2.code}`);
    assert.equal(await appeared(insideFile, 10_000), false, "a task made from inside the sandbox ran outside it");
    const query = quiet(schtasks, ["/query", "/tn", task]);
    assert.equal(query.ok, false, `a task made from inside the sandbox is registered: ${query.out}`);

    // WMI, where wmic is still there.
    const wmic = path.join(system32, "wbem", "WMIC.exe");
    if (await exists(wmic)) {
      const wmiControl = path.join(p.root, "wmi-control.txt");
      quiet(wmic, ["process", "call", "create", `cmd.exe /c echo x > ${wmiControl}`]);
      const wControl = await appeared(wmiControl, 20_000);
      t.diagnostic(`outside the sandbox: WMI ${wControl ? "started the process" : "did not start it, so this run shows less"}`);
      const wmiFile = path.join(p.root, "wmi.txt");
      const w = await run(wmic, ["process", "call", "create", `cmd.exe /c echo x > ${wmiFile}`]);
      t.diagnostic(`in the sandbox: wmic exit ${w.code}`);
      assert.equal(await appeared(wmiFile, 10_000), false, "WMI started a process outside the sandbox for it");
    } else t.diagnostic("wmic is not on this Windows; WMI not tried");

    // BITS, fetching a page into staging.
    const bitsadmin = path.join(system32, "bitsadmin.exe");
    const bitsControl = path.join(p.root, "bits-control.html");
    quiet(bitsadmin, ["/transfer", `${task}-control`, "/download", "https://example.com/", bitsControl]);
    t.diagnostic(`outside the sandbox: BITS ${(await exists(bitsControl)) ? "fetched the page" : "did not fetch it, so this run shows less"}`);
    const fetched = path.join(p.stage, "b.html");
    const b = await run(bitsadmin, ["/transfer", task, "/download", "https://example.com/", fetched]);
    t.diagnostic(`in the sandbox: bitsadmin exit ${b.code}`);
    assert.equal(await appeared(fetched, 5_000), false, "BITS fetched a page for the sandboxed program");
  } finally {
    quiet(schtasks, ["/delete", "/tn", task, "/f"]);
    quiet(path.join(system32, "bitsadmin.exe"), ["/cancel", task]);
    await p.close();
  }
});

// ---- A name looked up: does it leave the machine through the DNS client service? ----

test("on Windows, a name looked up in the sandbox is not resolved by the DNS client service for it", { skip }, async (t) => {
  needs();
  const p = await place("dnscache");
  try {
    const control = `y${randomUUID().slice(0, 8)}.1.1.1.1.nip.io`;
    const name = `x${randomUUID().slice(0, 8)}.1.1.1.1.nip.io`;
    const answer = await dns.lookup(control).then((a) => a.address, (e) => e.code);
    const cached = (n: string) => {
      try {
        return powershell(`(Get-DnsClientCache -Entry '${n}' -ErrorAction SilentlyContinue | Measure-Object).Count`).trim() !== "0";
      } catch {
        return false;
      }
    };
    const seen = cached(control);
    t.diagnostic(`outside the sandbox the name gives ${answer}, and the DNS client's cache ${seen ? "holds it" : "does not hold it, so this run shows less"}`);
    const r = await runSandboxed(process.execPath, ["-e", `require("dns").lookup(${JSON.stringify(name)}, (e, a) => require("fs").writeFileSync("dns.txt", e ? e.code : a))`], { cwd: p.stage, stage: p.stage, deny: [p.project], log: p.log, limitMs: 60_000 });
    assert.equal(r.code, 0, await fs.readFile(p.log, "utf8"));
    t.diagnostic(`in the sandbox: ${await fs.readFile(path.join(p.stage, "dns.txt"), "utf8")}`);
    assert.equal(cached(name), false, "the DNS client service looked the name up for the sandboxed program: the name left the machine");
  } finally {
    await p.close();
  }
});

// ---- Handles the engine's side leaks: none reaches the program ----

const launcher = `
import json, msvcrt, os, subprocess, sys
spec = json.load(open(sys.argv[1]))
fd = os.open(spec["secret"], os.O_RDONLY | os.O_BINARY)
os.set_inheritable(fd, True)
handle = msvcrt.get_osfhandle(fd)
out = open(spec["out"], "wb")
p = subprocess.Popen(spec["command"] + [str(handle)], env=spec["env"], cwd=spec["cwd"], close_fds=False, stdin=subprocess.PIPE, stdout=out, stderr=out)
code = p.wait(timeout=120)
p.stdin.close()
print(json.dumps({"code": code, "handle": handle}))
`;

const handlesProbe = `
import ctypes, ctypes.wintypes as w, json, sys
k = ctypes.WinDLL("kernel32", use_last_error=True)
k.ReadFile.argtypes = [w.HANDLE, ctypes.c_void_p, w.DWORD, ctypes.POINTER(w.DWORD), ctypes.c_void_p]
k.GetHandleInformation.argtypes = [w.HANDLE, ctypes.POINTER(w.DWORD)]
k.GetFileType.argtypes = [w.HANDLE]
k.GetFinalPathNameByHandleW.argtypes = [w.HANDLE, w.LPWSTR, w.DWORD, w.DWORD]
out, given = sys.argv[1], int(sys.argv[2])
r = {"given": given}
buf = ctypes.create_string_buffer(256)
n = w.DWORD()
# A handle value that names nothing raises (the process checks handles strictly): that is a handle not there.
try:
    r["read"] = buf.raw[: n.value].decode("utf8", "replace") if k.ReadFile(given, buf, 256, ctypes.byref(n), None) else "error %d" % ctypes.get_last_error()
except OSError as e:
    r["read"] = "raised %s" % e
seen = []
for v in range(4, 0x4000, 4):
    try:
        flags = w.DWORD()
        if not k.GetHandleInformation(v, ctypes.byref(flags)):
            continue
        kind = k.GetFileType(v)
        name = ctypes.create_unicode_buffer(1024)
        got = k.GetFinalPathNameByHandleW(v, name, 1024, 0) if kind == 1 else 0
        seen.append([v, kind, name.value if got else None])
    except OSError:
        continue
r["handles"] = seen
with open(out, "w") as f:
    json.dump(r, f)
`;

test("on Windows, a handle the engine's side leaves inheritable does not reach the program", { skip: withPython }, async (t) => {
  needs();
  const p = await place("handles");
  const refusal = path.join(os.tmpdir(), `scholay-refusal-${randomUUID()}.txt`);
  try {
    const secret = path.join(p.project, "secret.txt");
    await fs.writeFile(secret, "the project's own text");
    await fs.writeFile(path.join(p.stage, "handles.py"), handlesProbe);
    const launch = await windowsSandboxCommand(python!, ["-I", "handles.py", "handles.json"], { stage: p.stage, deny: [p.project], refusal });
    const spec = path.join(p.root, "spec.json");
    await fs.writeFile(spec, JSON.stringify({ secret, out: path.join(p.root, "helper.log"), command: launch.command, env: { ...launch.env, LANG: "en_US.UTF-8" }, cwd: p.stage }));
    await fs.writeFile(path.join(p.root, "launcher.py"), launcher);
    const ran = await new Promise<string>((resolve, reject) => {
      const child = spawn(python!, ["-I", path.join(p.root, "launcher.py"), spec], { stdio: ["ignore", "pipe", "pipe"] });
      let text = "";
      child.stdout.on("data", (d) => (text += d));
      child.stderr.on("data", (d) => (text += d));
      child.on("error", reject);
      child.on("close", () => resolve(text));
    });
    t.diagnostic(`the launcher: ${ran.trim()}; the helper: ${(await fs.readFile(path.join(p.root, "helper.log"), "utf8").catch(() => "")).trim()}`);
    const said = JSON.parse(await fs.readFile(path.join(p.stage, "handles.json"), "utf8").catch(() => "null"));
    assert.ok(said, "the probe did not run in the sandbox");
    t.diagnostic(`in the sandbox: the given handle ${said.given} read ${said.read}; ${said.handles.length} handles open: ${JSON.stringify(said.handles)}`);
    assert.doesNotMatch(String(said.read), /project's own text/, "the program read the project through an inherited handle");
    // The project lies in a folder of a random name of its own: no handle may name anything in it.
    const projectFolder = path.basename(path.dirname(p.project)).toLowerCase();
    for (const [, , name] of said.handles as [number, number, string | null][]) assert.ok(!name || !name.toLowerCase().includes(projectFolder), `a handle in the program names ${name}`);
  } finally {
    await fs.rm(refusal, { force: true });
    await p.close();
  }
});

// ---- A sweep of a real profile: what the container can read or write ----

const sweepProbe = `
const fs = require("fs");
const { paths, mark } = JSON.parse(fs.readFileSync("paths.json", "utf8"));
const readable = [], listable = [], writable = [];
for (const [p, dir] of paths) {
  if (dir) {
    try { fs.readdirSync(p); listable.push(p); } catch {}
    const f = p + "\\\\" + mark;
    try { fs.writeFileSync(f, "x"); writable.push(p); try { fs.unlinkSync(f); } catch {} } catch {}
  } else {
    try { fs.closeSync(fs.openSync(p, "r")); readable.push(p); } catch {}
  }
}
fs.writeFileSync("sweep.json", JSON.stringify({ readable, listable, writable }));
`;

/** Folders and files under a root, to a depth and a number, links not entered. */
async function listTree(root: string, depth: number, limit: number) {
  const out: [string, boolean][] = [];
  const walk = async (dir: string, d: number) => {
    if (out.length >= limit) return;
    let entries: import("node:fs").Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (out.length >= limit) return;
      const p = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      out.push([p, e.isDirectory()]);
      if (e.isDirectory() && d < depth) await walk(p, d + 1);
    }
  };
  out.push([root, true]);
  await walk(root, 1);
  return out;
}

test("on Windows, a program in the sandbox writes nothing outside staging and reads nothing of the person's own folder on a real profile", { skip, timeout: 900_000 }, async (t) => {
  needs();
  const p = await place("sweep");
  try {
    const roots = [os.homedir(), process.env.ProgramData ?? "C:\\ProgramData", path.join(path.parse(os.homedir()).root, "Users", "Public"), ...((await exists("D:\\")) ? ["D:\\"] : [])];
    const paths: [string, boolean][] = [];
    for (const r of roots) paths.push(...(await listTree(r, 6, 15_000)));
    const mark = `.scholay-w-${randomUUID()}`;
    await fs.writeFile(path.join(p.stage, "paths.json"), JSON.stringify({ paths, mark }));
    const r = await runSandboxed(process.execPath, ["-e", sweepProbe], { cwd: p.stage, stage: p.stage, deny: [p.project], log: p.log, limitMs: 900_000 });
    assert.equal(r.code, 0, await fs.readFile(p.log, "utf8"));
    const said = JSON.parse(await fs.readFile(path.join(p.stage, "sweep.json"), "utf8"));
    // Whatever was written is taken away again, from outside.
    for (const dir of said.writable as string[]) await fs.rm(path.join(dir, mark), { force: true });
    const stage = await fs.realpath(p.stage);
    const under = (dir: string, root: string) => dir.toLowerCase() === root.toLowerCase() || dir.toLowerCase().startsWith(root.toLowerCase().replace(/\\?$/, "\\"));
    const home = os.homedir();
    const ownPackage = (d: string) => /\\AppData\\Local\\Packages\\scholay\.build\./i.test(d);
    const stagingOrOwn = (d: string) => under(d, stage) || under(d, p.stage) || ownPackage(d);
    t.diagnostic(`tried ${paths.length} paths under ${roots.join(", ")}`);
    t.diagnostic(`writable: ${JSON.stringify(said.writable)}`);
    t.diagnostic(`listable under the person's folder: ${JSON.stringify((said.listable as string[]).filter((d) => under(d, home)).slice(0, 100))}`);
    const readableHome = (said.readable as string[]).filter((f) => under(f, home));
    t.diagnostic(`readable under the person's folder: ${JSON.stringify(readableHome.slice(0, 200))}`);
    t.diagnostic(`readable elsewhere (first 100): ${JSON.stringify((said.readable as string[]).filter((f) => !under(f, home)).slice(0, 100))}`);
    // Windows Error Reporting's own queue, which Windows lets every process write a report to, a Less Privileged
    // AppContainer's included (documented in docs/design/sandbox-backends.md); nothing else.
    const errorReports = (d: string) => /^C:\\ProgramData\\Microsoft\\Windows\\WER\\(ReportArchive|ReportQueue|Temp)$/i.test(d);
    assert.deepEqual((said.writable as string[]).filter((d) => !stagingOrOwn(d) && !errorReports(d)), [], "a folder outside staging can be written from inside the sandbox");
    // Windows opens the person's own fonts and app aliases to every app container, as it means to; nothing else.
    const meant = (f: string) => /\\AppData\\Local\\Microsoft\\Windows\\Fonts\\/i.test(f) || /\\AppData\\Local\\Microsoft\\WindowsApps\\/i.test(f);
    assert.deepEqual(readableHome.filter((f) => !meant(f) && !ownPackage(f)), [], "a file of the person's own folder can be read from inside the sandbox");
  } finally {
    await p.close();
  }
});
