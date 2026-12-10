// Which files run something when they are opened, on each system (core/program-files.ts).
import test from "node:test";
import assert from "node:assert/strict";
import { documentTypes, extensionOf, extensionsOf, programReason, programTypes, type OpenTarget } from "../../packages/core/program-files.ts";
import type { System } from "../../packages/core/platform.ts";

const file = (name: string, more: Partial<OpenTarget> = {}): OpenTarget => ({ name, realName: name, directory: false, executable: false, ...more });
const folder = (name: string, more: Partial<OpenTarget> = {}): OpenTarget => ({ name, realName: name, directory: true, executable: false, ...more });
const systems: System[] = ["darwin", "win32", "linux"];

test("every type on each system's list is refused, in any case", () => {
  for (const system of systems) {
    for (const ext of programTypes[system].files) {
      for (const name of [`run.${ext}`, `Run.${ext.toUpperCase()}`, `notes.pdf.${ext}`]) {
        const r = programReason(file(name), system);
        assert.equal(r?.kind, "type", `${system}: ${name}`);
        assert.equal(r?.kind === "type" && r.extension, ext);
      }
    }
    for (const ext of programTypes[system].folders) assert.equal(programReason(folder(`Tool.${ext}`), system)?.kind, "type", `${system}: folder .${ext}`);
  }
});

test("each system's own list holds what the system runs", () => {
  const has = (system: System, kind: "files" | "folders", ...exts: string[]) => {
    for (const e of exts) assert.ok(programTypes[system][kind].includes(e), `${system} ${kind}: ${e}`);
  };
  has("darwin", "folders", "app", "workflow", "pkg", "sparsebundle");
  has("darwin", "files", "command", "tool", "terminal", "pkg", "dmg", "sh", "py", "pyw", "iso", "img", "sparseimage");
  has("win32", "files", "exe", "bat", "cmd", "com", "ps1", "vbs", "js", "lnk", "msi", "scr", "py", "pyw", "pl", "rb");
  has("win32", "files", "iso", "img", "vhd", "vhdx", "ws", "wsc", "chm", "settingcontent-ms", "library-ms", "search-ms", "diagcab", "inf", "xll", "mde", "shb", "shs", "ps1xml", "psc1", "msh", "msh1", "jnlp");
  has("win32", "files", "msu", "mst", "appinstaller", "wsb", "msixbundle", "appxbundle");
  has("linux", "files", "desktop", "sh");
  // Where Wine or CrossOver is installed, opening a Windows program on macOS or Linux runs it.
  for (const system of ["darwin", "linux"] as System[]) has(system, "files", "exe", "msi", "bat", "cmd", "com", "lnk", "scr");
  // No type is both a document opened by its type and a program.
  for (const system of systems) for (const e of programTypes[system].files) assert.ok(!documentTypes.includes(e), `${system}: ${e}`);
});

test("ordinary documents and folders are opened", () => {
  for (const system of systems) {
    for (const name of ["thesis.pdf", "Chapter 1.docx", "figure.PNG", "data.csv", "notes.md", "README", ".hidden"])
      assert.equal(programReason(file(name), system), null, `${system}: ${name}`);
    assert.equal(programReason(folder("outputs"), system), null);
    assert.equal(programReason(folder("release.v2"), system), null);
  }
  // A Windows script type is a document on macOS and Linux, and a macOS bundle is a folder elsewhere.
  assert.equal(programReason(file("chart.js"), "darwin"), null);
  assert.equal(programReason(file("chart.js"), "linux"), null);
  assert.equal(programReason(folder("Viewer.app"), "linux"), null);
});

test("a file marked executable is refused on macOS and Linux unless it is a document opened by its type", () => {
  for (const system of ["darwin", "linux"] as System[]) {
    assert.deepEqual(programReason(file("analysis", { executable: true }), system), { kind: "executable", name: "analysis" });
    assert.deepEqual(programReason(file("table.xyz", { executable: true }), system), { kind: "executable", name: "table.xyz" });
    // A PDF copied from a FAT drive keeps mode 0777; the system opens it in a viewer by its type.
    assert.equal(programReason(file("report.pdf", { executable: true }), system), null, system);
    assert.equal(programReason(file("Data.CSV", { executable: true }), system), null, system);
    // A document's name that leads to a file of no known type is judged by both.
    assert.equal(programReason(file("report.pdf", { realName: "payload", executable: true }), system)?.kind, "executable");
  }
  assert.equal(programReason(file("analysis", { executable: true }), "win32"), null);
  // A folder's execute bit lets it be entered; it runs nothing.
  assert.equal(programReason(folder("outputs", { executable: true }), "darwin"), null);
});

test("a link is judged by its own name and by what it leads to", () => {
  assert.equal(programReason(file("report.pdf", { realName: "start.command" }), "darwin")?.kind, "type");
  assert.equal(programReason(file("start.command", { realName: "report.pdf" }), "darwin")?.kind, "type");
  assert.equal(programReason(folder("figures", { realName: "Viewer.app" }), "darwin")?.kind, "type");
  assert.equal(programReason(folder("Shortcut.lnk", { realName: "outputs" }), "win32")?.kind, "type");
  assert.equal(programReason(file("report.pdf", { realName: "report-2.pdf" }), "darwin"), null);
});

test("an extension is read as Windows reads a name: trailing dots and spaces dropped, a stream cut off", () => {
  assert.equal(extensionOf("setup.exe. . "), "exe");
  assert.equal(extensionOf("setup.EXE::$DATA"), "exe");
  assert.equal(extensionOf("archive.tar.gz"), "gz");
  // A name that is only an extension has that extension on Windows: ".bat" is a batch file there.
  assert.equal(extensionOf(".profile"), "profile");
  assert.equal(extensionOf("."), "");
  assert.equal(extensionOf("Makefile"), "");
  assert.equal(programReason(file("setup.exe. "), "win32")?.kind, "type");
});

test("a colon is part of a name on macOS and Linux: the extension after it still counts", () => {
  // macOS shows "Evil:x.app" as "Evil/x.app" and LaunchServices reads the extension that follows.
  assert.equal(programReason(folder("Evil:x.app"), "darwin")?.kind, "type");
  assert.equal(programReason(file("notes:x.command"), "darwin")?.kind, "type");
  assert.equal(programReason(file("a:b.desktop"), "linux")?.kind, "type");
  assert.equal(programReason(file("a:b.sh"), "linux")?.kind, "type");
  assert.equal(programReason(file("report.pdf", { realName: "Evil:x.command" }), "darwin")?.kind, "type");
  assert.equal(programReason(folder("figures", { realName: "Evil:x.app" }), "darwin")?.kind, "type");
  // Each colon-separated part's extension counts on macOS, where Finder shows the part as a folder.
  assert.equal(programReason(folder("x.app:notes"), "darwin")?.kind, "type");
  assert.deepEqual(extensionsOf("Evil:x.app", "darwin"), ["app"]);
  assert.deepEqual(extensionsOf("a.app:b.pdf", "darwin"), ["pdf", "app"]);
  assert.deepEqual(extensionsOf("a:b.desktop", "linux"), ["desktop"]);
  // On Windows what follows a colon is a stream: the name before it decides.
  assert.deepEqual(extensionsOf("a.txt:b.exe", "win32"), ["txt"]);
  assert.equal(programReason(file("ok.pdf:x.exe"), "win32"), null);
  // An ordinary document with a colon in its name is opened.
  assert.equal(programReason(file("Chapter 1: Rivers.pdf"), "darwin"), null);
  assert.equal(programReason(file("Chapter 1: Rivers.pdf"), "linux"), null);
});

test("analysis code and disk images are refused where the system runs or mounts them", () => {
  for (const system of ["darwin", "win32"] as System[]) {
    assert.equal(programReason(file("analysis.py"), system)?.kind, "type", system);
    assert.equal(programReason(file("Archive.ISO"), system)?.kind, "type", system);
  }
  // Linux runs a script only when it is marked executable.
  assert.equal(programReason(file("analysis.py"), "linux"), null);
  assert.equal(programReason(file("analysis.py", { executable: true }), "linux")?.kind, "executable");
  assert.equal(programReason(folder("Backup.sparsebundle"), "darwin")?.kind, "type");
});

test("a name that is only an extension is that type on Windows and Linux, and a hidden file on macOS", () => {
  for (const name of [".bat", ".EXE", ".lnk", ".cmd"]) assert.equal(programReason(file(name), "win32")?.kind, "type", name);
  assert.equal(programReason(file(".desktop"), "linux")?.kind, "type");
  assert.equal(programReason(file(".sh"), "linux")?.kind, "type");
  // On macOS ".command" is plain data (mdls gives public.data), so it is judged by its execute bit alone.
  assert.equal(programReason(file(".command"), "darwin"), null);
  assert.equal(programReason(file(".command", { executable: true }), "darwin")?.kind, "executable");
  assert.deepEqual(extensionsOf(".command", "darwin"), []);
});

test("a Finder alias is refused on macOS whatever its name, and means nothing elsewhere", () => {
  assert.deepEqual(programReason(file("notes.pdf", { alias: true }), "darwin"), { kind: "alias", name: "notes.pdf" });
  assert.deepEqual(programReason(folder("figures", { alias: true }), "darwin"), { kind: "alias", name: "figures" });
  assert.equal(programReason(file("notes.pdf", { alias: false }), "darwin"), null);
  assert.equal(programReason(file("notes.pdf", { alias: true }), "linux"), null);
});

test("on macOS a per-file Open With binding is refused whatever the type, and an application's file type even on a document", () => {
  // The binding overrides the type: a script named as a PDF bound to Terminal, or a folder bound to anything.
  assert.deepEqual(programReason(file("ow.pdf", { executable: true, openWith: true }), "darwin"), { kind: "bound", name: "ow.pdf" });
  assert.deepEqual(programReason(file("results", { openWith: true }), "darwin"), { kind: "bound", name: "results" });
  assert.deepEqual(programReason(folder("figures", { openWith: true }), "darwin"), { kind: "bound", name: "figures" });
  assert.equal(programReason(file("ow.pdf", { executable: true, openWith: false }), "darwin"), null);
  // Finder information that gives a file an application's type makes it a program, document extension or not.
  assert.deepEqual(programReason(file("typed", { application: true }), "darwin"), { kind: "executable", name: "typed" });
  assert.deepEqual(programReason(file("chart.png", { application: true }), "darwin"), { kind: "executable", name: "chart.png" });
  // Neither mark means anything on another system.
  assert.equal(programReason(file("ow.pdf", { openWith: true, application: true }), "linux"), null);
  assert.equal(programReason(file("ow.pdf", { openWith: true, application: true }), "win32"), null);
});
