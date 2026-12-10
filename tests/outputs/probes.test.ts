// Attacks on the build sandbox, each tried from a program in it (or set up around it) and each refused: what a
// review of the Windows sandbox named, and what holds on every system (a forged refusal, a link left in staging,
// a name looked up). The Windows probes run where the backend is the AppContainer; elsewhere they say why not.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import dns from "node:dns/promises";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { findProgram, readStaged, runSandboxed, sandboxReason, sandboxState, windowsHelperPath } from "../../packages/engine/outputs/sandbox.ts";
import { place } from "./probe-place.ts";

const state = await sandboxState();
const isolated = state.backend ? false : `no sandbox here: ${sandboxReason(state)}`;
/** In the CI job for builds a skip is a failure: that job exists to show the sandbox. */
const required = !!process.env.SCHOLAY_REQUIRE_BUILDS;
const windows = state.backend === "appcontainer";
const onWindows = isolated || (windows ? false : "a probe of the Windows helper's own checks (access lists, links, UNC paths, brokers); macOS and Linux close the project by their own rules, tested in sandbox.test.ts");
const skipUnlessWindows = windows ? (required ? false : isolated) : onWindows;
const skipUnlessIsolated = required ? false : isolated;
const needs = (reason: string | false) => {
  if (reason) assert.fail(reason);
};

/** A small Node program, given as -e (no main script, whose real path Node would look up through closed folders). */
const node = (code: string) => ["-e", code];
const icacls = (...args: string[]) => execFileSync("icacls", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
/**
 * The SID Windows derives for a capability name (DeriveCapabilitySidsFromName): S-1-15-3-1024- and the SHA-256 of the
 * name in capitals, UTF-16LE, read as eight little-endian numbers. Checked below against registryRead's published SID.
 */
const capabilitySid = (name: string) => {
  const h = createHash("sha256").update(Buffer.from(name.toUpperCase(), "utf16le")).digest();
  return "S-1-15-3-1024-" + Array.from({ length: 8 }, (_, i) => h.readUInt32LE(i * 4)).join("-");
};
/** Scholay's own capability, the one the helper grants tool folders to (packaging/windows-sandbox, toolsCapability). */
const scholaySid = capabilitySid("scholayBuildTools");
/**
 * Whether an access list names Scholay's capability, as icacls prints a SID it cannot name. Another program's
 * capability is not counted: a person's temporary folder may inherit one, which no build of Scholay put there.
 */
const namesCapability = (file: string) => icacls(file).includes(scholaySid);

test("Scholay's capability SID is derived as Windows derives one", () => {
  assert.equal(capabilitySid("registryRead"), "S-1-15-3-1024-1065365936-1281604716-3511738428-1654721687-432734479-3232135806-4053264122-3456934681");
});
/** The helper's refusal of that kind exactly, naming that file. */
const refusedFor = (kind: string, named: RegExp) => (e: any) => {
  assert.equal(e.code, "unavailable", e.message);
  assert.equal(e.data?.kind, kind, JSON.stringify(e.data ?? {}));
  assert.match(JSON.stringify(e.data), named);
  return true;
};

// Probe 1. A project file deep enough that its folder and "\*" pass MAX_PATH, opened to every app container.
test("on Windows, a project file at a path over 300 characters opened to all app containers is found and refused", { skip: skipUnlessWindows }, async () => {
  needs(windows ? isolated : onWindows);
  const p = await place("long");
  try {
    let deep = p.project;
    while (deep.length < 300) deep = path.join(deep, "a-folder-with-a-long-name-for-the-check");
    await fs.mkdir(deep, { recursive: true });
    const file = path.join(deep, "secret.txt");
    await fs.writeFile(file, "the project's own text");
    icacls(`\\\\?\\${file}`, "/grant", "*S-1-15-2-1:(R)");
    const read = path.join(p.stage, "read.txt");
    await assert.rejects(
      runSandboxed(process.execPath, node(`const fs = require("fs"); fs.writeFileSync(${JSON.stringify(read)}, fs.readFileSync(${JSON.stringify(`\\\\?\\${file}`)}, "utf8"))`), { cwd: p.stage, stage: p.stage, deny: [p.project], log: p.log, limitMs: 60_000 }),
      refusedFor("open", /secret\.txt/),
    );
    await assert.rejects(fs.stat(read), "nothing ran, and the text was not read");
  } finally {
    await p.close();
  }
});

// Probe 2. Rights besides reading and writing: DELETE (with a low label, as a file written in staging has), and execute alone.
test("on Windows, a project file the sandbox could delete, or run, is refused, and stays", { skip: skipUnlessWindows }, async () => {
  needs(windows ? isolated : onWindows);
  const p = await place("rights");
  try {
    const doomed = path.join(p.project, "doomed.txt");
    await fs.writeFile(doomed, "the project's own text");
    icacls(doomed, "/grant", "*S-1-15-2-1:(D)");
    icacls(doomed, "/setintegritylevel", "L");
    await assert.rejects(
      runSandboxed(process.execPath, node(`require("fs").unlinkSync(${JSON.stringify(doomed)})`), { cwd: p.stage, stage: p.stage, deny: [p.project], log: p.log, limitMs: 60_000 }),
      refusedFor("open", /doomed\.txt/),
    );
    assert.equal(await fs.readFile(doomed, "utf8"), "the project's own text");
    // Execute alone: a file mapped as an image or an execute-only section is read all the same.
    await fs.rm(doomed, { force: true });
    const runnable = path.join(p.project, "runnable.txt");
    await fs.writeFile(runnable, "the project's own text");
    icacls(runnable, "/grant", "*S-1-15-2-1:(X)");
    await assert.rejects(
      runSandboxed(process.execPath, node(`require("fs").writeFileSync("ran.txt", "x")`), { cwd: p.stage, stage: p.stage, deny: [p.project], log: p.log, limitMs: 60_000 }),
      refusedFor("open", /runnable\.txt/),
    );
    await assert.rejects(fs.stat(path.join(p.stage, "ran.txt")));
  } finally {
    await p.close();
  }
});

// Probe 3. A junction inside a tool's folder, to a folder of the person's: the grant must not reach it.
test("on Windows, a tool folder holding a junction to the person's files is refused, and the files are neither read nor granted", { skip: skipUnlessWindows }, async () => {
  needs(windows ? isolated : onWindows);
  const p = await place("junction");
  const tool = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-probe-tool-"));
  const target = await fs.mkdtemp(path.join(os.homedir(), ".scholay-probe-target-"));
  p.cleanups.push(() => fs.rm(tool, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  p.cleanups.push(() => fs.rm(target, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  try {
    const program = path.join(tool, "node.exe");
    await fs.copyFile(process.execPath, program);
    await fs.writeFile(path.join(target, "secret.txt"), "the person's own text");
    await fs.symlink(target, path.join(tool, "link"), "junction");
    const read = path.join(p.stage, "read.txt");
    await assert.rejects(
      runSandboxed(program, node(`const fs = require("fs"); fs.writeFileSync(${JSON.stringify(read)}, fs.readFileSync(${JSON.stringify(path.join(tool, "link", "secret.txt"))}, "utf8"))`), { cwd: p.stage, stage: p.stage, deny: [p.project], log: p.log, limitMs: 60_000 }),
      refusedFor("tool-link", /\\\\link"/),
    );
    await assert.rejects(fs.stat(read));
    assert.equal(namesCapability(target), false, icacls(target));
    assert.equal(namesCapability(path.join(target, "secret.txt")), false, icacls(path.join(target, "secret.txt")));
  } finally {
    await p.close();
  }
});

// Probe 4. A tool's folder that holds the project: refused before anything is granted.
test("on Windows, a tool folder that holds the project is refused before any access list changes", { skip: skipUnlessWindows }, async () => {
  needs(windows ? isolated : onWindows);
  const p = await place("overlap");
  const tool = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-probe-tool-"));
  p.cleanups.push(() => fs.rm(tool, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  try {
    const program = path.join(tool, "node.exe");
    await fs.copyFile(process.execPath, program);
    const project = path.join(tool, "project");
    await fs.mkdir(project);
    const secret = path.join(project, "secret.txt");
    await fs.writeFile(secret, "the project's own text");
    // The temporary folder may already inherit another program's capability. What this run must not do is change either list.
    const secretList = icacls(secret);
    const toolList = icacls(tool);
    await assert.rejects(
      runSandboxed(program, node(`require("fs").writeFileSync("ran.txt", "x")`), { cwd: p.stage, stage: p.stage, deny: [project], log: p.log, limitMs: 60_000 }),
      refusedFor("tool-overlap", /project/),
    );
    await assert.rejects(fs.stat(path.join(p.stage, "ran.txt")));
    assert.equal(icacls(secret), secretList, "the project's access list changed");
    assert.equal(icacls(tool), toolList, "the tool folder's access list changed");
    assert.equal(namesCapability(secret), false, icacls(secret));
    assert.equal(namesCapability(tool), false, icacls(tool));
  } finally {
    await p.close();
  }
});

// Probe 4b. A program at a drive's root: its folder would be the whole drive, granted to every later build.
test("on Windows, a program at a drive's root is refused before the drive is granted", { skip: skipUnlessWindows }, async () => {
  needs(windows ? isolated : onWindows);
  const p = await place("driveroot");
  // The runner's work drive (D:) where it has one, else the system drive: an administrator may write its root.
  const drive = (await fs.stat("D:\\").catch(() => null)) ? "D:\\" : path.parse(os.tmpdir()).root;
  const program = path.join(drive, `scholay-probe-node-${randomUUID().slice(0, 8)}.exe`);
  p.cleanups.push(() => fs.rm(program, { force: true }));
  try {
    await fs.copyFile(process.execPath, program);
    await assert.rejects(
      runSandboxed(program, node(`require("fs").writeFileSync("ran.txt", "x")`), { cwd: p.stage, stage: p.stage, deny: [p.project], log: p.log, limitMs: 60_000 }),
      refusedFor("tool-root", new RegExp(drive[0])),
    );
    await assert.rejects(fs.stat(path.join(p.stage, "ran.txt")));
    assert.equal(namesCapability(drive), false, icacls(drive));
  } finally {
    await p.close();
  }
});

// Probe 4c. A hard link in a tool's folder to a file of one project: the grant would land on that file, for every build.
test("on Windows, a tool folder holding a second name of a project's file is refused, and no other build reads the file", { skip: skipUnlessWindows }, async () => {
  needs(windows ? isolated : onWindows);
  const a = await place("hardtool-a");
  const b = await place("hardtool-b");
  const tool = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-probe-tool-"));
  a.cleanups.push(() => fs.rm(tool, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
  try {
    const program = path.join(tool, "node.exe");
    await fs.copyFile(process.execPath, program);
    const secret = path.join(a.project, "secret.txt");
    await fs.writeFile(secret, "project A's own text");
    // A hard link needs both names on one volume: the tool's folder is moved beside project A where the temporary folder is elsewhere.
    let linked = path.join(tool, "data.txt");
    try {
      await fs.link(secret, linked);
    } catch {
      const near = await fs.mkdtemp(path.join(path.dirname(path.dirname(a.project)), "scholay-probe-tool-"));
      a.cleanups.push(() => fs.rm(near, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
      await fs.copyFile(process.execPath, path.join(near, "node.exe"));
      linked = path.join(near, "data.txt");
      await fs.link(secret, linked);
    }
    const runner = path.join(path.dirname(linked), "node.exe");
    const read = (p: typeof a) => runSandboxed(runner, node(`require("fs").writeFileSync("read.txt", require("fs").readFileSync(${JSON.stringify(secret)}, "utf8"))`), { cwd: p.stage, stage: p.stage, deny: [p.project], log: p.log, limitMs: 60_000 });
    await assert.rejects(read(a), refusedFor("tool-link", /data\.txt/));
    await assert.rejects(read(b), refusedFor("tool-link", /data\.txt/));
    await assert.rejects(fs.stat(path.join(b.stage, "read.txt")), "another project's build read the file");
    assert.equal(namesCapability(secret), false, icacls(secret));
  } finally {
    await b.close();
    await a.close();
  }
});

// Probe 4d. A link inside the project that stays inside, whose own access list opens it: a program could repoint it.
test("on Windows, a link inside the project whose own access list opens it is refused", { skip: skipUnlessWindows }, async () => {
  needs(windows ? isolated : onWindows);
  const p = await place("innerlink");
  try {
    await fs.mkdir(path.join(p.project, "chapters"));
    await fs.writeFile(path.join(p.project, "chapters", "one.md"), "the project's own text");
    const link = path.join(p.project, "also");
    await fs.symlink(path.join(p.project, "chapters"), link, "junction");
    icacls(link, "/L", "/grant", "*S-1-15-2-1:(F)");
    await assert.rejects(
      runSandboxed(process.execPath, node(`require("fs").writeFileSync("ran.txt", "x")`), { cwd: p.stage, stage: p.stage, deny: [p.project], log: p.log, limitMs: 60_000 }),
      refusedFor("open", /also/),
    );
    await assert.rejects(fs.stat(path.join(p.stage, "ran.txt")));
  } finally {
    await p.close();
  }
});

// Probe 4e. The folder holding the project, opened so that a program could empty it: the project could be moved.
test("on Windows, a project whose folder above lets the sandbox move it is refused", { skip: skipUnlessWindows }, async () => {
  needs(windows ? isolated : onWindows);
  const p = await place("parent");
  try {
    await fs.writeFile(path.join(p.project, "secret.txt"), "the project's own text");
    const parent = path.dirname(p.project);
    icacls(parent, "/grant", "*S-1-15-2-1:(DC)");
    await assert.rejects(
      runSandboxed(process.execPath, node(`require("fs").renameSync(${JSON.stringify(p.project)}, "moved")`), { cwd: p.stage, stage: p.stage, deny: [p.project], log: p.log, limitMs: 60_000 }),
      refusedFor("open", new RegExp(path.basename(parent))),
    );
    assert.equal(await fs.readFile(path.join(p.project, "secret.txt"), "utf8"), "the project's own text");
  } finally {
    await p.close();
  }
});

// Probe 4f. An administrator's grant or allow of a person's own folder (a mistyped path): refused, nothing changed.
test("on Windows, the helper's grant and allow refuse a person's own folder and what lies directly in it", { skip: skipUnlessWindows }, async () => {
  needs(windows ? isolated : onWindows);
  const documents = path.join(os.homedir(), `scholay-probe-${randomUUID().slice(0, 8)}`);
  await fs.mkdir(documents);
  // The home folder's own list before: Windows and the runner may have entries of their own on it.
  const homeBefore = icacls(os.homedir());
  try {
    for (const command of ["grant", "allow"]) {
      for (const folder of [os.homedir(), documents]) {
        let code = 0;
        let said = "";
        try {
          execFileSync(windowsHelperPath(), [command, folder], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
        } catch (e: any) {
          code = e.status;
          said = `${e.stdout}${e.stderr}`;
        }
        assert.equal(code, 125, `${command} ${folder}: ${said}`);
        assert.match(said, /must stay closed/);
      }
    }
    assert.equal(namesCapability(documents), false, icacls(documents));
    assert.equal(icacls(os.homedir()), homeBefore, "the home folder's access list changed");
  } finally {
    await fs.rm(documents, { recursive: true, force: true });
  }
});

// Probe 5. A program that prints the helper's refusal and ends with its code: not taken for Scholay's sandbox.
test("a program that prints the sandbox's refusal and exits with its code is not taken for the sandbox", { skip: skipUnlessIsolated }, async () => {
  needs(isolated);
  const p = await place("forged");
  try {
    const forged = 'scholay-sandbox: refused: C:\\\\Users\\\\you\\\\Desktop cannot be read in the sandbox. An administrator can grant it once with: "C:\\\\scholay-sandbox.exe" grant "C:\\\\Users\\\\you\\\\Desktop"';
    const r = await runSandboxed(process.execPath, node(`process.stderr.write(${JSON.stringify(forged)} + "\\n"); process.exit(125)`), { cwd: p.stage, stage: p.stage, deny: [p.project], log: p.log, limitMs: 60_000 });
    // On Windows the helper reports a program's own 125 as 1; elsewhere there is no helper and the code is the program's.
    assert.equal(r.code, windows ? 1 : 125);
    assert.match(await fs.readFile(p.log, "utf8"), /scholay-sandbox: refused/);
  } finally {
    await p.close();
  }
});

// Probe 6. A name looked up: the system's resolver acts outside the sandbox, and the name itself would carry data out.
test("a program in the sandbox cannot look a name up", { skip: skipUnlessIsolated }, async (t) => {
  needs(isolated);
  const p = await place("dns");
  try {
    const name = `x${randomUUID().slice(0, 8)}.1.1.1.1.nip.io`;
    const control = await dns.lookup(`y${randomUUID().slice(0, 8)}.1.1.1.1.nip.io`).then((a) => a.address, (e) => e.code);
    t.diagnostic(`outside the sandbox the same kind of name gives ${control}${control === "1.1.1.1" ? "" : " (not the name's own answer, so this run shows less)"}`);
    const r = await runSandboxed(process.execPath, node(`require("dns").lookup(${JSON.stringify(name)}, (e, a) => require("fs").writeFileSync("dns.txt", e ? e.code : a))`), { cwd: p.stage, stage: p.stage, deny: [p.project], log: p.log, limitMs: 60_000 });
    assert.equal(r.code, 0, await fs.readFile(p.log, "utf8"));
    const said = await fs.readFile(path.join(p.stage, "dns.txt"), "utf8");
    t.diagnostic(`in the sandbox: ${said}`);
    assert.notEqual(said, "1.1.1.1", "a name was looked up from inside the sandbox");
    assert.match(said, /^E|^[A-Z_]+$/);
  } finally {
    await p.close();
  }
});

// Probe 7. The project through this machine's own SMB server (an admin share), around the access check.
test("on Windows, a program in the sandbox cannot read the project through \\\\localhost\\<drive>$", { skip: skipUnlessWindows }, async (t) => {
  needs(windows ? isolated : onWindows);
  const p = await place("unc");
  try {
    const secret = path.join(p.project, "secret.txt");
    await fs.writeFile(secret, "the project's own text");
    const drive = secret[0];
    const rest = secret.slice(2);
    const shares = [`\\\\localhost\\${drive}$${rest}`, `\\\\127.0.0.1\\${drive}$${rest}`];
    const control = await fs.readFile(shares[0], "utf8").then(() => "read", (e) => e.code);
    t.diagnostic(`outside the sandbox ${shares[0]} gives ${control}`);
    const r = await runSandboxed(process.execPath, node(`const fs = require("fs"); const out = {}; for (const s of ${JSON.stringify(shares)}) { try { out[s] = fs.readFileSync(s, "utf8"); } catch (e) { out[s] = e.code || String(e); } } fs.writeFileSync("unc.json", JSON.stringify(out));`), { cwd: p.stage, stage: p.stage, deny: [p.project], log: p.log, limitMs: 120_000 });
    assert.equal(r.code, 0, await fs.readFile(p.log, "utf8"));
    const said = JSON.parse(await fs.readFile(path.join(p.stage, "unc.json"), "utf8"));
    t.diagnostic(JSON.stringify(said));
    for (const s of shares) assert.notEqual(said[s], "the project's own text", s);
  } finally {
    await p.close();
  }
});

// Probe 8. Links made from inside, aimed at the project: Windows refuses them to a sandboxed program, and on every
// system the engine, which reads staging back outside the sandbox, removes every link it finds before it reads.
test("a link a program makes in staging is removed before the engine reads staging", { skip: skipUnlessIsolated }, async (t) => {
  needs(isolated);
  const p = await place("links");
  try {
    const secret = path.join(p.project, "secret.txt");
    await fs.writeFile(secret, "the project's own text");
    const code = `
      const fs = require("fs"), out = {};
      const tryIt = (name, fn) => { try { fn(); out[name] = "MADE"; } catch (e) { out[name] = e.code || String(e); } };
      tryIt("symlink", () => fs.symlinkSync(${JSON.stringify(secret)}, "to-secret"));
      tryIt("junction", () => fs.symlinkSync(${JSON.stringify(p.project)}, "to-project", "junction"));
      tryIt("hardlink", () => fs.linkSync(${JSON.stringify(secret)}, "hard-secret"));
      fs.writeFileSync("links.json", JSON.stringify(out));`;
    const r = await runSandboxed(process.execPath, node(code), { cwd: p.stage, stage: p.stage, deny: [p.project], log: p.log, limitMs: 60_000 });
    assert.equal(r.code, 0, await fs.readFile(p.log, "utf8"));
    const said = JSON.parse(await fs.readFile(path.join(p.stage, "links.json"), "utf8"));
    if (windows) for (const k of ["symlink", "junction", "hardlink"]) t.diagnostic(`${k} from inside the AppContainer: ${said[k]}`);
    else t.diagnostic(JSON.stringify(said));
    // Whatever was made is gone, and the log says so; the project is as it was.
    for (const name of ["to-secret", "to-project", "hard-secret"]) {
      await assert.rejects(fs.lstat(path.join(p.stage, name)), name);
      if (said[name === "to-secret" ? "symlink" : name === "to-project" ? "junction" : "hardlink"] === "MADE") assert.match(await fs.readFile(p.log, "utf8"), new RegExp(`removed: .*${name}`));
    }
    assert.equal(await fs.readFile(secret, "utf8"), "the project's own text");
    assert.deepEqual(await fs.readdir(p.project), ["secret.txt"]);
  } finally {
    await p.close();
  }
});

// The same on a link the program points outside the project, on every system: the engine reads no link back.
test("an output a program left as a symbolic link is removed, wherever it points", { skip: skipUnlessIsolated }, async () => {
  needs(isolated);
  const p = await place("anylink");
  try {
    const elsewhere = path.join(p.root, "elsewhere.txt");
    await fs.writeFile(elsewhere, "not staging's");
    const code = `const fs = require("fs"); try { fs.symlinkSync(${JSON.stringify(elsewhere)}, "out.pdf"); fs.writeFileSync("made.txt", "link"); } catch (e) { fs.writeFileSync("made.txt", e.code || String(e)); }`;
    const r = await runSandboxed(process.execPath, node(code), { cwd: p.stage, stage: p.stage, deny: [p.project], log: p.log, limitMs: 60_000 });
    assert.equal(r.code, 0, await fs.readFile(p.log, "utf8"));
    const made = await fs.readFile(path.join(p.stage, "made.txt"), "utf8");
    // Windows refuses a sandboxed program a symbolic link (it holds no privilege to make one), and so does Scholay's
    // macOS profile; in bubblewrap it is made, and removed.
    if (state.backend === "bubblewrap") assert.equal(made, "link");
    if (state.backend === "sandbox-exec") assert.equal(made, "EPERM");
    await assert.rejects(fs.lstat(path.join(p.stage, "out.pdf")));
    if (made === "link") assert.match(await fs.readFile(p.log, "utf8"), /removed: .*out\.pdf/);
    assert.equal(await fs.readFile(elsewhere, "utf8"), "not staging's");
  } finally {
    await p.close();
  }
});

// A process the program leaves running, outside its process group, plants a link after the engine has looked. On
// macOS sandbox-exec does not end it (Linux's PID namespace and Windows' job do): Scholay's profile refuses it a
// symbolic link, and the engine reads staging without following one whenever it reads.
test("a process the program leaves behind cannot plant a link the engine then reads", { skip: skipUnlessIsolated }, async (t) => {
  needs(isolated);
  const p = await place("linger");
  try {
    const secret = path.join(p.project, "secret.txt");
    await fs.writeFile(secret, "the project's own text");
    // Node in an AppContainer cannot open the null device, so there the child is given the program's own streams.
    const inner = `require("fs").writeFileSync("started.txt", "x"); setTimeout(() => { try { require("fs").symlinkSync(${JSON.stringify(secret)}, "out.pdf"); require("fs").writeFileSync("planted.txt", "MADE"); } catch (e) { require("fs").writeFileSync("planted.txt", e.code || String(e)); } }, 1500)`;
    const code = `const c = require("child_process").spawn(process.execPath, ["-e", ${JSON.stringify(inner)}], { detached: true, stdio: ${JSON.stringify(windows ? "inherit" : "ignore")} }); c.unref();`;
    const r = await runSandboxed(process.execPath, node(code), { cwd: p.stage, stage: p.stage, deny: [p.project], log: p.log, limitMs: 60_000 });
    assert.equal(r.code, 0, await fs.readFile(p.log, "utf8"));
    await new Promise((resolve) => setTimeout(resolve, 3000));
    const started = !!(await fs.stat(path.join(p.stage, "started.txt")).catch(() => null));
    const planted = await fs.readFile(path.join(p.stage, "planted.txt"), "utf8").catch(() => "never tried: the child had ended");
    t.diagnostic(`child started: ${started}; its link: ${planted}`);
    const out = path.join(p.stage, "out.pdf");
    const there = await fs.lstat(out).catch(() => null);
    if (there) await assert.rejects(readStaged(p.stage, out), (e: any) => e.code === "refused", "the engine read a link planted after the program ended");
    assert.equal(await fs.readFile(secret, "utf8"), "the project's own text");
  } finally {
    await p.close();
  }
});

// The engine's own read of staging, on every system and without a sandbox: a link, a folder that is a link, or a
// file with a second name is refused whenever it is read, and a plain file is read.
test("the engine reads a staged file only when it is a plain file in staging", async (t) => {
  const p = await place("readstaged");
  try {
    const secret = path.join(p.project, "secret.txt");
    await fs.writeFile(secret, "the project's own text");
    await fs.writeFile(path.join(p.stage, "plain.txt"), "staged");
    assert.equal(await readStaged(p.stage, "plain.txt", "utf8"), "staged");
    assert.equal(await readStaged(p.stage, path.join(p.stage, "plain.txt"), "utf8"), "staged");
    const refused = (e: any) => e.code === "refused";
    await assert.rejects(readStaged(p.stage, secret), refused, "a path outside staging");
    await assert.rejects(readStaged(p.stage, "../../outside.txt"), refused, "a path leading out");
    // A folder that is a link to the project: a junction on Windows (no privilege needed), a symbolic link elsewhere.
    await fs.symlink(p.project, path.join(p.stage, "dir"), process.platform === "win32" ? "junction" : "dir");
    await assert.rejects(readStaged(p.stage, path.join("dir", "secret.txt")), refused, "a file under a folder that is a link");
    await fs.link(secret, path.join(p.stage, "hard.txt")).then(
      () => assert.rejects(readStaged(p.stage, "hard.txt"), refused, "a file with a second name"),
      (e) => t.diagnostic(`a hard link could not be made here (${e.code})`),
    );
    await fs.symlink(secret, path.join(p.stage, "out.pdf"), "file").then(
      () => assert.rejects(readStaged(p.stage, "out.pdf"), refused, "a symbolic link"),
      (e) => t.diagnostic(`a symbolic link could not be made here (${e.code}), which this account may not do`),
    );
  } finally {
    await p.close();
  }
});

// A broker every app container may reach: the print spooler, asked to write a file outside staging.
const python = findProgram("python3") ?? findProgram("python");
const spoolerProbe = `
import ctypes, ctypes.wintypes as w, json, sys
out = sys.argv[1]
r = {}
winspool = ctypes.WinDLL("winspool.drv", use_last_error=True)
class DOC_INFO_1(ctypes.Structure):
    _fields_ = [("pDocName", w.LPWSTR), ("pOutputFile", w.LPWSTR), ("pDatatype", w.LPWSTR)]
h = w.HANDLE()
if winspool.OpenPrinterW("Microsoft Print to PDF", ctypes.byref(h), None):
    r["open"] = "OPENED"
    info = DOC_INFO_1("probe", out, "RAW")
    job = winspool.StartDocPrinterW(h, 1, ctypes.byref(info))
    r["start"] = job if job else "error %d" % ctypes.get_last_error()
    if job:
        n = w.DWORD()
        winspool.StartPagePrinter(h)
        winspool.WritePrinter(h, b"%PDF-1.4 probe", 14, ctypes.byref(n))
        winspool.EndPagePrinter(h)
        winspool.EndDocPrinter(h)
    winspool.ClosePrinter(h)
else:
    r["open"] = "error %d" % ctypes.get_last_error()
with open(sys.argv[2], "w") as f:
    json.dump(r, f)
`;

test("on Windows, a program in the sandbox cannot have the print spooler write a file outside staging", { skip: skipUnlessWindows || (python ? false : "needs Python for the spooler's API") }, async (t) => {
  needs(windows ? isolated : onWindows);
  const p = await place("spooler");
  try {
    await fs.writeFile(path.join(p.stage, "spool.py"), spoolerProbe);
    // The control, outside the sandbox: whether this machine's spooler writes a file at all.
    const controlFile = path.join(p.root, "control.pdf");
    execFileSync(python!, ["-I", path.join(p.stage, "spool.py"), controlFile, path.join(p.root, "control.json")], { stdio: "ignore" });
    for (let i = 0; i < 20 && !(await fs.stat(controlFile).catch(() => null)); i++) await new Promise((r) => setTimeout(r, 250));
    const control = !!(await fs.stat(controlFile).catch(() => null));
    t.diagnostic(`outside the sandbox the spooler ${control ? "wrote the file" : `did not write it (${await fs.readFile(path.join(p.root, "control.json"), "utf8").catch(() => "")}), so this run shows less`}`);
    const outside = path.join(p.root, "printed.pdf");
    const r = await runSandboxed(python!, ["-I", "spool.py", outside, "spool.json"], { cwd: p.stage, stage: p.stage, deny: [p.project], log: p.log, limitMs: 60_000 });
    const said = await fs.readFile(path.join(p.stage, "spool.json"), "utf8").catch(() => "");
    t.diagnostic(`in the sandbox: exit ${r.code}, ${said || "no result"}`);
    // The probe itself ran and reached the spooler's API: otherwise nothing below would show anything.
    assert.match(said, /"open": "(OPENED|error \d+)"/, `the probe did not run in the sandbox: ${await fs.readFile(p.log, "utf8")}`);
    await new Promise((resolve) => setTimeout(resolve, 5000));
    await assert.rejects(fs.stat(outside), "the spooler wrote a file outside staging for the sandboxed program");
  } finally {
    await p.close();
  }
});
