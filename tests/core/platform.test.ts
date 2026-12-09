import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  agentDirsOf,
  appContainerArgs,
  appContainerChecksOf,
  appContainerRefusalOf,
  texLiveDirsOf,
  windowsSandboxSha256,
  keptAccountsOf,
  sddlAccessOf,
  dataDirOf,
  folderSyncOf,
  imageResizeArgsOf,
  imageResizersOf,
  installCommandOf,
  nodeCandidatesOf,
  officeDirsOf,
  pathDirsOf,
  programNamesOf,
  pythonNamesOf,
  sandboxInstallOf,
  sandboxOf,
  sandboxProgramOf,
  systemOf,
  toolDirsOf,
  venvPythonOf,
  userNamespaceBlockOf,
  namespaceRefusalIn,
  unixSocketFilterOf,
  versionLineOf,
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
  // TeX Live from CTAN's installer, each year in a folder of its own, searched newest first and before MiKTeX.
  assert.ok(toolDirsOf(windows).indexOf("C:\\texlive\\bin\\windows") < toolDirsOf(windows).findIndex((d) => d.includes("MiKTeX")));
  assert.deepEqual(texLiveDirsOf(windows, ["2024", "texmf-local", "2025"]), ["C:\\texlive\\2025\\bin\\windows", "C:\\texlive\\2024\\bin\\windows"]);
  assert.deepEqual(texLiveDirsOf(linux, ["2025"]), []);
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

test("an install command is the system's own; each system has its sandbox", () => {
  assert.match(installCommandOf("pandoc", "darwin"), /^brew /);
  assert.match(installCommandOf("pandoc", "linux"), /apt install pandoc/);
  assert.match(installCommandOf("pandoc", "win32"), /^winget install /);
  // TeX on Windows is TeX Live from CTAN, into C:\texlive: MiKTeX cannot run in the sandbox.
  assert.match(installCommandOf("tex", "win32"), /install-tl-windows\.exe/);
  assert.doesNotMatch(installCommandOf("tex", "win32"), /MiKTeX/i);
  assert.deepEqual([sandboxOf("darwin"), sandboxOf("linux"), sandboxOf("win32")], ["sandbox-exec", "bubblewrap", "appcontainer"]);
  assert.deepEqual([sandboxProgramOf("sandbox-exec"), sandboxProgramOf("bubblewrap"), sandboxProgramOf("appcontainer")], ["/usr/bin/sandbox-exec", "bwrap", "scholay-sandbox.exe"]);
  assert.deepEqual([sandboxInstallOf("sandbox-exec"), sandboxInstallOf("bubblewrap"), sandboxInstallOf("appcontainer")], [null, "sudo apt install bubblewrap", null]);
  // Why bubblewrap cannot make its namespaces, from the kernel's settings.
  // Each with the value that allows them, which is not 0 for every setting.
  assert.deepEqual(userNamespaceBlockOf({ apparmorRestrict: "1\n", unprivilegedClone: "1", maxUserNamespaces: "63000" }), { setting: "kernel.apparmor_restrict_unprivileged_userns", value: "1", allow: "0" });
  assert.deepEqual(userNamespaceBlockOf({ apparmorRestrict: null, unprivilegedClone: "0", maxUserNamespaces: null }), { setting: "kernel.unprivileged_userns_clone", value: "0", allow: "1" });
  assert.deepEqual(userNamespaceBlockOf({ apparmorRestrict: null, unprivilegedClone: null, maxUserNamespaces: "0" }), { setting: "user.max_user_namespaces", value: "0", allow: "15000" });
  assert.equal(userNamespaceBlockOf({ apparmorRestrict: "0", unprivilegedClone: null, maxUserNamespaces: "100" }), null);
  // The setting is named only when bubblewrap was refused a namespace or a permission.
  assert.ok(namespaceRefusalIn("bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted"));
  assert.ok(namespaceRefusalIn("bwrap: No permissions to create new namespace, likely because the kernel does not allow non-privileged user namespaces."));
  assert.ok(namespaceRefusalIn("bwrap: setting up uid map: Permission denied"));
  assert.ok(!namespaceRefusalIn("bwrap: Unknown option --perms"));
  assert.ok(!namespaceRefusalIn("bwrap: Can't find source path /nix: No such file or directory"));
  assert.deepEqual([folderSyncOf("darwin"), folderSyncOf("linux"), folderSyncOf("win32")], [true, true, false]);
});

test("the filter of Unix sockets is classic BPF for x86-64 and arm64, and none for another processor", () => {
  const read = (f: Uint8Array) => {
    const v = new DataView(f.buffer);
    return Array.from({ length: f.length / 8 }, (_, i) => [v.getUint16(i * 8, true), v.getUint8(i * 8 + 2), v.getUint8(i * 8 + 3), v.getUint32(i * 8 + 4, true)]);
  };
  for (const [arch, audit, socket, socketpair] of [["x64", 0xc000003e, 41, 53], ["arm64", 0xc00000b7, 198, 199]] as const) {
    const ins = read(unixSocketFilterOf(arch)!);
    // First the processor's ABI, then the call; the last three are allow, EPERM and ENOSYS.
    assert.deepEqual(ins[0], [0x20, 0, 0, 4]);
    assert.deepEqual(ins[1].slice(0, 2).concat(ins[1][3]), [0x15, 0, audit]);
    assert.deepEqual(ins.slice(-3).map((i) => i[3]), [0x7fff0000, 0x50001, 0x50026]);
    const sock = ins.findIndex((i) => i[0] === 0x15 && i[3] === socket);
    // socket(): its first argument loaded, AF_UNIX refused, any other family allowed.
    const domain = sock + 1 + ins[sock][1];
    assert.deepEqual(ins[domain], [0x20, 0, 0, 16]);
    assert.equal(ins[domain + 1][3], 1);
    assert.equal(domain + 2 + ins[domain + 1][1], ins.length - 2, "AF_UNIX goes to EPERM");
    assert.equal(domain + 2 + ins[domain + 1][2], ins.length - 3, "another family goes to allow");
    // socketpair(): AF_UNIX with a type that is SOCK_STREAM once its flags are masked; a datagram or
    // packet pair, which could send to a socket file, and any other family go to EPERM.
    const pair = ins.findIndex((i) => i[0] === 0x15 && i[3] === socketpair);
    const pairDomain = pair + 1 + ins[pair][1];
    assert.deepEqual(ins[pairDomain], [0x20, 0, 0, 16]);
    assert.equal(ins[pairDomain + 1][3], 1);
    assert.equal(pairDomain + 2 + ins[pairDomain + 1][2], ins.length - 2, "another family's pair goes to EPERM");
    const type = pairDomain + 2 + ins[pairDomain + 1][1];
    assert.deepEqual(ins.slice(type, type + 3).map((i) => [i[0], i[3]]), [[0x20, 24], [0x54, 0xf], [0x15, 1]]);
    assert.equal(type + 3 + ins[type + 2][1], ins.length - 3, "a stream pair goes to allow");
    assert.equal(type + 3 + ins[type + 2][2], ins.length - 2, "a datagram or packet pair goes to EPERM");
    // A jump never leaves the program.
    ins.forEach((i, n) => i[0] === 0x15 || i[0] === 0x35 ? assert.ok(n + 1 + Math.max(i[1], i[2]) < ins.length) : null);
  }
  // For LibreOffice: a stream socket of its own, connect refused for every family, a datagram socket or pair refused.
  const office = read(unixSocketFilterOf("x64", { office: true })!);
  const connect = office.findIndex((i) => i[0] === 0x15 && i[3] === 42);
  assert.deepEqual(office[connect + 1 + office[connect][1]], [0x06, 0, 0, 0x5006f], "connect gives ECONNREFUSED");
  const type = office.findIndex((i) => i[0] === 0x20 && i[3] === 24);
  assert.deepEqual(office.slice(type + 1, type + 3).map((i) => [i[0], i[3]]), [[0x54, 0xf], [0x15, 1]], "the socket's type, masked, is SOCK_STREAM");
  assert.equal(read(unixSocketFilterOf("x64")!).findIndex((i) => i[0] === 0x15 && i[3] === 42), -1, "connect is left alone outside office");
  assert.equal(unixSocketFilterOf("ia32"), null);
});

test("a smaller copy of an image is made by sips on macOS, else by ImageMagick, reading the format the name says", () => {
  assert.deepEqual(imageResizersOf("darwin"), ["sips", "magick", "convert"]);
  assert.deepEqual(imageResizersOf("linux"), ["magick", "convert"]);
  // On Windows `convert` is a disk tool.
  assert.deepEqual(imageResizersOf("win32"), ["magick"]);
  assert.deepEqual(imageResizeArgsOf("sips", "/a/b.png", "/o/p.jpg", 800), ["-Z", "800", "-s", "format", "jpeg", "/a/b.png", "--out", "/o/p.jpg"]);
  assert.deepEqual(imageResizeArgsOf("magick", "/a/photo.JPG", "/o/p.jpg", 800), ["jpeg:/a/photo.JPG[0]", "-auto-orient", "-thumbnail", "800x800>", "-quality", "85", "jpeg:/o/p.jpg"]);
  assert.equal(imageResizeArgsOf("convert", "/a/b.tif", "/o/p.jpg", 10)![0], "tiff:/a/b.tif[0]");
  assert.equal(imageResizeArgsOf("magick", "/a/drawing.svg", "/o/p.jpg", 10), null);
});

test("a Windows access list read from its SDDL: inherited or not, and the accounts it lets in", () => {
  const me = "S-1-5-21-1-2-3-500";
  assert.deepEqual(sddlAccessOf(`D:PAI(A;;FA;;;SY)(A;;FA;;;BA)(A;;FA;;;${me})`), { inherits: false, allowed: ["S-1-5-18", "S-1-5-32-544", me] });
  assert.deepEqual(sddlAccessOf(`O:BAG:SYD:AI(A;ID;FA;;;${me})(A;ID;0x1200a9;;;BU)(D;;FA;;;WD)S:AI(AU;SA;FA;;;WD)`), { inherits: true, allowed: [me, "S-1-5-32-545"] });
  // An alias the table does not know stays an alias, never one of the kept accounts.
  assert.deepEqual(sddlAccessOf("D:P(A;;FA;;;XX)").allowed, ["XX"]);
  // The machine's own Administrator is written LA: read as the person's account only when it is that account.
  assert.deepEqual(sddlAccessOf("D:P(A;;FA;;;LA)(A;;FA;;;SY)", me).allowed, [me, "S-1-5-18"]);
  assert.deepEqual(sddlAccessOf("D:P(A;;FA;;;LA)", "S-1-5-21-1-2-3-1001").allowed, ["LA"]);
  assert.deepEqual(keptAccountsOf(me), [me, "S-1-5-18", "S-1-5-32-544"]);
});

test("the Windows helper: its arguments, the committed file's digest, its refusal and its self-test read back", () => {
  const args = appContainerArgs({ write: ["C:\\data\\staging\\b1", "C:\\data\\staging\\b1"], read: ["C:\\texlive\\2025"], deny: ["C:\\Users\\ada\\Thesis"], denyTop: ["C:\\Users\\ada"] });
  // Each folder once, the limits, a stop by closing standard input, and the program after "--".
  assert.deepEqual(args, ["run", "--write", "C:\\data\\staging\\b1", "--read", "C:\\texlive\\2025", "--deny", "C:\\Users\\ada\\Thesis", "--deny-top", "C:\\Users\\ada", "--memory", "4096", "--processes", "64", "--stop-on-input", "--"]);
  assert.deepEqual(appContainerArgs({ write: [], read: [], deny: [], denyTop: [], memoryMb: 512, processes: 4 }).slice(1, 5), ["--memory", "512", "--processes", "4"]);
  // The engine checks the helper against this digest before each use: it is the committed file's.
  const helper = fs.readFileSync(fileURLToPath(new URL("../../packaging/windows-sandbox/scholay-sandbox.exe", import.meta.url)));
  assert.equal(createHash("sha256").update(helper).digest("hex"), windowsSandboxSha256);
  assert.equal(helper.subarray(0, 2).toString(), "MZ");
  // Its refusal is read from its refusal file (which the program cannot write), never from standard error: the kind, its values, its text.
  assert.deepEqual(appContainerRefusalOf("kind\tallow\r\nfolder\tC:\\\r\nerror\t5\r\ncommand\tscholay-sandbox.exe allow C:\\\r\ntext\tC:\\ must be listable\r\n"), {
    kind: "allow",
    text: "C:\\ must be listable",
    values: { folder: "C:\\", error: "5", command: "scholay-sandbox.exe allow C:\\" },
  });
  assert.equal(appContainerRefusalOf("scholay-sandbox: refused: C:\\p would be open to the sandbox (access 0x1)\r\n"), null);
  assert.equal(appContainerRefusalOf(""), null);
  assert.deepEqual(appContainerArgs({ write: [], read: [], deny: [], denyTop: [], refusal: "C:\\t\\r.txt" }).slice(0, 3), ["run", "--refusal", "C:\\t\\r.txt"]);
  assert.deepEqual(appContainerChecksOf("connect 127.0.0.1:5000 refused 10013\r\nread C:\\a b\\s.txt refused 5\r\nwrite C:\\st\\m.txt allowed\r\nnoise\r\n"), [
    { what: "connect", target: "127.0.0.1:5000", allowed: false, error: "10013" },
    { what: "read", target: "C:\\a b\\s.txt", allowed: false, error: "5" },
    { what: "write", target: "C:\\st\\m.txt", allowed: true },
  ]);
});

test("a program's version line is past TeX Live's notes on Windows' console code pages", () => {
  const latexmk = "Initial Win CP for (console input, console output, system): (CP437, CP437, CP1252)\r\nI changed them all to CP1252\r\nLatexmk, John Collins, 15 June 2025. Version 4.87\r\nReverting Windows console CPs to (in,out) = (437,437)\r\n";
  assert.equal(versionLineOf(latexmk), "Latexmk, John Collins, 15 June 2025. Version 4.87");
  assert.equal(versionLineOf("\n  pandoc 3.14\nFeatures: +server\n"), "pandoc 3.14");
  assert.equal(versionLineOf(""), "");
});
