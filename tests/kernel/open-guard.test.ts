// The engine's one refusal to open or show a program (kernel/open-guard.ts), on real files.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { assertNotProgram, guardHost, isFinderAlias } from "../../packages/engine/kernel/open-guard.ts";
import { checkBeforeOpening, finderMarks } from "../../packages/protocol/open-check-node.ts";
import { engineFixture, scriptedHost } from "../helpers.ts";
import { makePdf, paragraph } from "../pdf.ts";

const posix = process.platform !== "win32";

test("open and reveal are refused for a program before the host is asked; other functions pass", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-open-guard-"));
  try {
    const script = path.join(dir, "Start.COMMAND");
    await fs.writeFile(script, "echo hello\n");
    const bundle = path.join(dir, "Viewer.app");
    await fs.mkdir(path.join(bundle, "Contents"), { recursive: true });
    const doc = path.join(dir, "report.pdf");
    await fs.writeFile(doc, "%PDF-1.4\n");
    const { host, asked } = scriptedHost({ open: () => true, reveal: () => true, pickFiles: () => [doc] });
    const guarded = guardHost(host, "darwin");

    await assert.rejects(guarded.request("open", { path: script }), (e: any) => e.code === "refused" && /runs a program when it is opened/.test(e.message) && e.data.extension === "command" && e.data.name === "Start.COMMAND" && e.data.function === "open");
    await assert.rejects(guarded.request("reveal", { path: bundle }), (e: any) => e.code === "refused" && e.data.extension === "app");
    await assert.rejects(guarded.request("open", { path: path.join(dir, "gone.pdf") }), (e: any) => e.code === "not_found");
    assert.equal(asked.length, 0);

    assert.equal(await guarded.request("open", { path: doc }), true);
    // What the host is asked to open is the path the check resolved.
    assert.equal(asked[0].params.path, await fs.realpath(doc));
    assert.equal(await guarded.request("reveal", { path: dir }), true);
    assert.deepEqual(await guarded.request("pickFiles", { multiple: false }), [doc]);
    assert.deepEqual(asked.map((a) => a.fn), ["open", "reveal", "pickFiles"]);

    if (posix) {
      // A link named as a document that leads to a script, and a document marked executable.
      const link = path.join(dir, "summary.pdf");
      await fs.symlink(script, link);
      await assert.rejects(assertNotProgram(link, "open", "darwin"), (e: any) => e.data.extension === "command");
      const marked = path.join(dir, "table.dat");
      await fs.writeFile(marked, "a,b\n");
      await fs.chmod(marked, 0o755);
      await assert.rejects(assertNotProgram(marked, "reveal", "linux"), (e: any) => e.data.kind === "executable" && /marked as a program/.test(e.message));
      await assertNotProgram(marked, "open", "win32");
      // A PDF marked executable, as one copied from a FAT drive is, is opened by its type.
      const pdf = path.join(dir, "copied.pdf");
      await fs.writeFile(pdf, "%PDF-1.4\n");
      await fs.chmod(pdf, 0o755);
      assert.equal(await assertNotProgram(pdf, "open", "darwin"), await fs.realpath(pdf));
      assert.equal(await assertNotProgram(pdf, "open", "linux"), await fs.realpath(pdf));
      // A link to a document is sent as the document itself, so swapping the link afterwards leads nowhere new.
      const doclink = path.join(dir, "latest.pdf");
      await fs.symlink(doc, doclink);
      await guarded.request("open", { path: doclink });
      assert.equal(asked.at(-1)!.params.path, await fs.realpath(doc));
      // A colon is an ordinary character here: a bundle named with one is still a bundle.
      const colon = path.join(dir, "Evil:x.app");
      await fs.mkdir(path.join(colon, "Contents"), { recursive: true });
      await assert.rejects(guarded.request("open", { path: colon }), (e: any) => e.code === "refused" && e.data.extension === "app");
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

// Windows has no execute bits: there a file runs by its type, which the tests of program types cover. The opening is
// checked on every system, the bits where they exist.
test("a library file is stored without execute bits, and opened even if one is set later", async () => {
  const f = await engineFixture("scholay-open-library-");
  try {
    const pdf = makePdf([[...paragraph(80, ["An invented paragraph about rivers and bridges."])]]);
    const { itemIds } = await f.call("library.import", { files: [await f.file("bridges.pdf", pdf)] });
    const assetId = f.store.assetsOf(itemIds[0])[0].id;
    const { host, asked } = scriptedHost({ open: () => true });
    assert.deepEqual(await f.call("library.open", { assetId }, host), { ok: true });
    assert.equal(asked.length, 1);
    const stored = await f.engine.library.resolve(assetId);
    if (posix) assert.equal((await fs.stat(stored)).mode & 0o111, 0);
    // A PDF with every bit set is a document all the same: the system opens it in a viewer.
    await fs.chmod(stored, 0o755);
    assert.deepEqual(await f.call("library.open", { assetId }, host), { ok: true });
    assert.equal(asked.length, 2);
  } finally {
    await f.close();
  }
});

test("a library file copied from a drive with every bit set is imported without them", { skip: !posix && "Windows keeps no mode bits: a file there runs by its type, and who may write it is the library folder's access list" }, async () => {
  const f = await engineFixture("scholay-open-library-mode-");
  try {
    const source = await f.file("drive.pdf", makePdf([[...paragraph(80, ["An invented paragraph about a lighthouse."])]]));
    await fs.chmod(source, 0o777);
    const { itemIds } = await f.call("library.import", { files: [source] });
    const stored = await f.engine.library.resolve(f.store.assetsOf(itemIds[0])[0].id);
    assert.equal((await fs.stat(stored)).mode & 0o111, 0);
    // Nor writable by anyone but the person's own account.
    assert.equal((await fs.stat(stored)).mode & 0o022, 0);
  } finally {
    await f.close();
  }
});

test("candidates.open refuses an analysis's own code, which the agent wrote", async () => {
  const f = await engineFixture("scholay-open-candidate-");
  try {
    const project = await f.call("projects.create", { name: "Candidate", folder: path.join(f.root, "projects", "Candidate") });
    const folder = "analysis-00000000-0000-4000-8000-000000000001";
    const dir = path.join(f.engine.dataDir, "candidates", project.id, folder);
    await fs.mkdir(path.join(dir, "outputs"), { recursive: true });
    await fs.writeFile(path.join(dir, "analysis.py"), "print('invented')\n");
    await fs.writeFile(path.join(dir, "outputs", "chart.png"), "not really a picture");
    if (posix) await fs.chmod(path.join(dir, "analysis.py"), 0o755);
    const { host, asked } = scriptedHost({ open: () => true });
    await assert.rejects(f.call("candidates.open", { projectId: project.id, folder, path: "analysis.py" }, host), (e: any) => e.code === "refused" && e.data.name === "analysis.py");
    assert.equal(asked.length, 0);
    assert.deepEqual(await f.call("candidates.open", { projectId: project.id, folder, path: "outputs/chart.png" }, host), { ok: true });
    assert.equal(asked.length, 1);
  } finally {
    await f.close();
  }
});

test("a broken link is nothing to open, in the person's words", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-open-broken-"));
  try {
    const link = path.join(dir, "gone.pdf");
    try {
      await fs.symlink(path.join(dir, "never-there.pdf"), link, "file");
    } catch (e: any) {
      if (e.code !== "EPERM" || posix) throw e;
      return t.skip("making a symbolic link on Windows needs Developer Mode or an administrator, which this account lacks");
    }
    await assert.rejects(assertNotProgram(link, "open", "darwin"), (e: any) => e.code === "not_found" && /There is nothing to open at/.test(e.message));
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

// A real alias needs the system's own bookmark API, which Swift reaches; written only on macOS, opened never.
const swift = process.platform === "darwin" && (() => {
  try {
    execFileSync("/usr/bin/xcrun", ["--find", "swift"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

test("a Finder alias named as a document is refused on macOS, though it is no link", { skip: !swift && "needs macOS with Swift" }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-open-alias-"));
  try {
    const app = path.join(dir, "Fake.app");
    await fs.mkdir(path.join(app, "Contents"), { recursive: true });
    const alias = path.join(dir, "notes.pdf");
    const script = path.join(dir, "make-alias.swift");
    await fs.writeFile(
      script,
      [
        "import Foundation",
        "let target = URL(fileURLWithPath: CommandLine.arguments[1])",
        "let alias = URL(fileURLWithPath: CommandLine.arguments[2])",
        "let data = try target.bookmarkData(options: .suitableForBookmarkFile, includingResourceValuesForKeys: nil, relativeTo: nil)",
        "try URL.writeBookmarkData(data, to: alias)",
        "",
      ].join("\n"),
    );
    execFileSync("/usr/bin/xcrun", ["swift", script, app, alias], { stdio: "ignore", timeout: 120_000 });
    assert.equal(await isFinderAlias(alias, false), true);
    // It is a plain file to Node: realpath does not follow it.
    assert.equal(await fs.realpath(alias), path.join(await fs.realpath(dir), "notes.pdf"));
    const { host, asked } = scriptedHost({ open: () => true, reveal: () => true });
    const guarded = guardHost(host, "darwin");
    await assert.rejects(guarded.request("open", { path: alias }), (e: any) => e.code === "refused" && e.data.kind === "alias" && /Finder alias/.test(e.message));
    await assert.rejects(guarded.request("reveal", { path: alias }), (e: any) => e.data.kind === "alias");
    // A link to the alias is judged by the alias.
    const link = path.join(dir, "latest.pdf");
    await fs.symlink(alias, link);
    await assert.rejects(guarded.request("open", { path: link }), (e: any) => e.data.kind === "alias");
    // The same bytes with the Finder information stripped are still bookmark data, and still refused.
    const copy = path.join(dir, "copy.pdf");
    await fs.writeFile(copy, await fs.readFile(alias));
    assert.equal(await isFinderAlias(copy, false), true);
    // An ordinary PDF is opened.
    const pdf = path.join(dir, "real.pdf");
    await fs.writeFile(pdf, "%PDF-1.4\n");
    assert.equal(await isFinderAlias(pdf, false), false);
    assert.equal(await guarded.request("open", { path: pdf }), true);
    assert.equal(asked.length, 1);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

// The marks are written with the system's own xattr and chmod; nothing here is opened.
const darwin = process.platform === "darwin";
const openWithTerminal = (file: string) => {
  // The binding Finder's "Open with" writes for one file: a binary property list naming the application.
  const plist = execFileSync("/usr/bin/plutil", ["-convert", "binary1", "-o", "-", "-"], {
    input: '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>bundleidentifier</key><string>com.apple.Terminal</string><key>path</key><string>/System/Applications/Utilities/Terminal.app</string><key>version</key><integer>0</integer></dict></plist>',
  });
  execFileSync("/usr/bin/xattr", ["-wx", "com.apple.LaunchServices.OpenWith", plist.toString("hex"), file]);
};

test("on macOS a file bound to an application of its own, or let execute by an access control entry, is refused", { skip: !darwin && "needs macOS" }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-open-bound-"));
  try {
    const { host, asked } = scriptedHost({ open: () => true, reveal: () => true });
    const guarded = guardHost(host, "darwin");
    // A shell script named as a PDF, mode 755, bound to Terminal: the document exemption does not hold.
    const ow = path.join(dir, "ow.pdf");
    await fs.writeFile(ow, "#!/bin/sh\necho hello\n", { mode: 0o755 });
    assert.equal(await assertNotProgram(ow, "open", "darwin"), await fs.realpath(ow), "unbound, an executable .pdf is a document");
    openWithTerminal(ow);
    assert.equal((await finderMarks(ow, false)).openWith, true);
    await assert.rejects(guarded.request("open", { path: ow }), (e: any) => e.code === "refused" && e.data.kind === "bound" && /chosen for this one file/.test(e.message));
    await assert.rejects(guarded.request("reveal", { path: ow }), (e: any) => e.data.kind === "bound");
    const hostCheck = await checkBeforeOpening(ow);
    assert.ok(!hostCheck.ok && !hostCheck.missing && hostCheck.reason.kind === "bound");
    // A link named as a document that leads to the bound file is judged by the file.
    const link = path.join(dir, "latest.pdf");
    await fs.symlink(ow, link);
    await assert.rejects(guarded.request("open", { path: link }), (e: any) => e.data.kind === "bound");
    // A bound file with no execute bit at all, and a bound folder.
    const plain = path.join(dir, "notes.txt");
    await fs.writeFile(plain, "print('invented')\n", { mode: 0o644 });
    openWithTerminal(plain);
    await assert.rejects(guarded.request("open", { path: plain }), (e: any) => e.data.kind === "bound");
    const folder = path.join(dir, "figures");
    await fs.mkdir(folder);
    openWithTerminal(folder);
    await assert.rejects(guarded.request("reveal", { path: folder }), (e: any) => e.data.kind === "bound");

    // No extension, mode 644, but an access control entry lets this account execute it.
    const results = path.join(dir, "results");
    await fs.writeFile(results, "#!/bin/sh\necho hello\n", { mode: 0o644 });
    assert.equal(await assertNotProgram(results, "open", "darwin"), await fs.realpath(results));
    execFileSync("/bin/chmod", ["+a", `user:${os.userInfo().username} allow execute`, results]);
    assert.equal((await fs.stat(results)).mode & 0o111, 0, "no execute bit is set");
    await assert.rejects(assertNotProgram(results, "open", "darwin"), (e: any) => e.code === "refused" && e.data.kind === "executable");
    // And the same file bound to Terminal is refused for the binding first.
    openWithTerminal(results);
    await assert.rejects(assertNotProgram(results, "open", "darwin"), (e: any) => e.data.kind === "bound");

    // A program with mode 644 whose Finder information gives it an application's type.
    const typed = path.join(dir, "typed");
    await fs.copyFile("/usr/bin/true", typed);
    await fs.chmod(typed, 0o644);
    assert.equal(await assertNotProgram(typed, "open", "darwin"), await fs.realpath(typed));
    execFileSync("/usr/bin/xattr", ["-wx", "com.apple.FinderInfo", "4150504c3f3f3f3f" + "00".repeat(24), typed]);
    assert.deepEqual(await finderMarks(typed, false), { alias: false, application: true, openWith: false });
    await assert.rejects(assertNotProgram(typed, "open", "darwin"), (e: any) => e.data.kind === "executable");
    // An application's type on a name a viewer claims is refused all the same.
    const png = path.join(dir, "chart.png");
    await fs.writeFile(png, "not really a picture");
    execFileSync("/usr/bin/xattr", ["-wx", "com.apple.FinderInfo", "4150504c3f3f3f3f" + "00".repeat(24), png]);
    await assert.rejects(assertNotProgram(png, "open", "darwin"), (e: any) => e.data.kind === "executable");

    // An ordinary PDF carries none of these marks and is opened.
    const pdf = path.join(dir, "real.pdf");
    await fs.writeFile(pdf, "%PDF-1.4\n");
    assert.deepEqual(await finderMarks(pdf, false), { alias: false, application: false, openWith: false });
    assert.equal(await guarded.request("open", { path: pdf }), true);
    assert.equal(asked.length, 1);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("candidates.open refuses an analysis output that carries an Open With binding", { skip: !darwin && "needs macOS" }, async () => {
  const f = await engineFixture("scholay-open-candidate-bound-");
  try {
    const project = await f.call("projects.create", { name: "Candidate", folder: path.join(f.root, "projects", "Candidate") });
    const folder = "analysis-00000000-0000-4000-8000-000000000002";
    const dir = path.join(f.engine.dataDir, "candidates", project.id, folder);
    await fs.mkdir(path.join(dir, "outputs"), { recursive: true });
    const out = path.join(dir, "outputs", "table.pdf");
    await fs.writeFile(out, "#!/bin/sh\necho hello\n", { mode: 0o755 });
    openWithTerminal(out);
    const { host, asked } = scriptedHost({ open: () => true });
    await assert.rejects(f.call("candidates.open", { projectId: project.id, folder, path: "outputs/table.pdf" }, host), (e: any) => e.code === "refused" && e.data.kind === "bound");
    assert.equal(asked.length, 0);
  } finally {
    await f.close();
  }
});
