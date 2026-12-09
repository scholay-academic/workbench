import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import {
  agentDirsOf,
  dataDirOf,
  folderSyncOf,
  installCommandOf,
  nodeCandidatesOf,
  officeDirsOf,
  pathDirsOf,
  programNamesOf,
  pythonNamesOf,
  sandboxOf,
  systemOf,
  toolDirsOf,
  venvPythonOf,
  type Place,
} from "../../packages/core/platform.ts";

const mac: Place = { system: "darwin", home: "/Users/ada", env: { PATH: "/usr/bin:/bin" } };
const linux: Place = { system: "linux", home: "/home/ada", env: { PATH: "/usr/bin:/bin" } };
const windows: Place = {
  system: "win32",
  home: "C:\\Users\\ada",
  env: { APPDATA: "C:\\Users\\ada\\AppData\\Roaming", LOCALAPPDATA: "C:\\Users\\ada\\AppData\\Local", ProgramFiles: "C:\\Program Files", Path: "C:\\Windows\\System32;C:\\Tools", PATHEXT: ".COM;.EXE;.BAT;.CMD" },
};

test("the data folder is where each system keeps an application's data, and a named one wins everywhere", () => {
  assert.equal(dataDirOf(mac), "/Users/ada/Library/Application Support/Scholay Workbench");
  assert.equal(dataDirOf(linux), "/home/ada/.local/share/scholay-workbench");
  assert.equal(dataDirOf({ ...linux, env: { XDG_DATA_HOME: "/data/ada" } }), "/data/ada/scholay-workbench");
  assert.equal(dataDirOf({ ...linux, env: { XDG_DATA_HOME: "relative" } }), "/home/ada/.local/share/scholay-workbench", "a value that is not a full path is not used");
  assert.equal(dataDirOf(windows), "C:\\Users\\ada\\AppData\\Roaming\\Scholay Workbench");
  assert.equal(dataDirOf({ ...windows, env: {} }), "C:\\Users\\ada\\AppData\\Roaming\\Scholay Workbench");
  for (const place of [mac, linux, windows]) assert.equal(dataDirOf({ ...place, env: { ...place.env, SCHOLAY_DATA_DIR: "/somewhere" } }), "/somewhere");
});

test("the tool shim finds the data folder by the same rule, written out in its own file", () => {
  const shim = fs.readFileSync(fileURLToPath(new URL("../../packages/engine/doors/mcp/shim.mjs", import.meta.url)), "utf8");
  const source = /function dataDirOf\(system, home, env\) \{[\s\S]*?\n\}/.exec(shim)?.[0];
  assert.ok(source, "the shim has its dataDirOf");
  const shimDataDir = new Function(`${source}; return dataDirOf;`)() as (system: string, home: string, env: Record<string, string | undefined>) => string;
  const places = [mac, linux, windows, { ...linux, env: { XDG_DATA_HOME: "/data/ada" } }, { ...linux, env: { XDG_DATA_HOME: "relative" } }, { ...windows, env: {} }, { ...mac, env: { SCHOLAY_DATA_DIR: "/somewhere" } }];
  for (const place of places) assert.equal(shimDataDir(place.system, place.home, place.env), dataDirOf(place));
});

test("a system is one of three; another Unix is taken as Linux", () => {
  assert.deepEqual(["darwin", "win32", "linux", "freebsd"].map(systemOf), ["darwin", "win32", "linux", "linux"]);
});

test("a program has one name on Unix, and on Windows each of the extensions the system runs", () => {
  assert.deepEqual(programNamesOf("pandoc", mac), ["pandoc"]);
  assert.deepEqual(programNamesOf("pandoc", windows), ["pandoc.com", "pandoc.exe", "pandoc.bat", "pandoc.cmd"]);
  assert.deepEqual(programNamesOf("python.exe", windows), ["python.exe"]);
  assert.deepEqual(programNamesOf("node", { ...windows, env: {} }), ["node.com", "node.exe", "node.bat", "node.cmd"]);
});

test("PATH is read with each system's separator and name", () => {
  assert.deepEqual(pathDirsOf(mac), ["/usr/bin", "/bin"]);
  assert.deepEqual(pathDirsOf(windows), ["C:\\Windows\\System32", "C:\\Tools"]);
  assert.deepEqual(pathDirsOf({ ...linux, env: {} }), []);
});

test("the folders searched besides PATH are the system's own, as full paths", () => {
  assert.ok(toolDirsOf(mac).includes("/opt/homebrew/bin") && toolDirsOf(mac).includes("/Library/TeX/texbin"));
  assert.ok(toolDirsOf(linux).includes("/usr/bin") && toolDirsOf(linux).includes("/home/ada/.local/bin"));
  assert.ok(!toolDirsOf(linux).some((d) => d.includes("homebrew") || d.includes("/Library/")));
  assert.ok(toolDirsOf(windows).includes("C:\\Program Files\\Pandoc") && toolDirsOf(windows).includes("C:\\Users\\ada\\AppData\\Local\\Pandoc"));
  for (const d of [...toolDirsOf(windows), ...officeDirsOf(windows), ...agentDirsOf(windows), ...nodeCandidatesOf(windows)]) assert.match(d, /^C:\\/, d);
  for (const place of [mac, linux]) for (const d of [...toolDirsOf(place), ...officeDirsOf(place), ...agentDirsOf(place), ...nodeCandidatesOf(place)]) assert.match(d, /^\//, d);
  assert.deepEqual(officeDirsOf(mac), ["/Applications/LibreOffice.app/Contents/MacOS"]);
  assert.deepEqual(agentDirsOf(windows), ["C:\\Users\\ada\\AppData\\Roaming\\npm"]);
});

test("a Python environment keeps its interpreter where the system puts it", () => {
  assert.deepEqual(venvPythonOf("darwin"), ["bin", "python"]);
  assert.deepEqual(venvPythonOf("linux"), ["bin", "python"]);
  assert.deepEqual(venvPythonOf("win32"), ["Scripts", "python.exe"]);
  assert.ok(pythonNamesOf("win32").includes("python") && !pythonNamesOf("linux").includes("python"));
});

test("an install command is the system's own, and only macOS has a sandbox so far", () => {
  assert.match(installCommandOf("pandoc", "darwin"), /^brew /);
  assert.match(installCommandOf("pandoc", "linux"), /apt install pandoc/);
  assert.match(installCommandOf("pandoc", "win32"), /^winget install /);
  assert.deepEqual([sandboxOf("darwin"), sandboxOf("linux"), sandboxOf("win32")], ["sandbox-exec", null, null]);
  assert.deepEqual([folderSyncOf("darwin"), folderSyncOf("linux"), folderSyncOf("win32")], [true, true, false]);
});
