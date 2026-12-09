/**
 * What differs by operating system, as rules with no I/O: where the data folder is, which folders
 * hold command-line programs, what a program's file is called, and how a missing program is
 * installed. Everything is worked out from a `Place` (the system, the home folder, the environment),
 * so each system's answer can be checked on any other. Nothing else in Scholay names a system.
 */
export type System = "darwin" | "linux" | "win32";
export type Place = { system: System; home: string; env: Record<string, string | undefined> };

/** Node's `process.platform` as one of the three systems Scholay knows; any other Unix is treated as Linux. */
export const systemOf = (platform: string): System => (platform === "darwin" || platform === "win32" ? platform : "linux");

const sep = (system: System) => (system === "win32" ? "\\" : "/");
const join = (system: System, ...parts: string[]) =>
  parts.map((p, i) => (i ? p.replace(/^[\\/]+/, "") : p).replace(/[\\/]+$/, "")).join(sep(system));
/** An environment value that names a folder: set, and absolute. */
const folder = (system: System, value: string | undefined) =>
  value && (system === "win32" ? /^[A-Za-z]:[\\/]|^\\\\/.test(value) : value.startsWith("/")) ? value : null;

/** The data folder when none is named (`SCHOLAY_DATA_DIR` names one on every system). */
export function dataDirOf(place: Place): string {
  const { system, home, env } = place;
  if (env.SCHOLAY_DATA_DIR) return env.SCHOLAY_DATA_DIR;
  if (system === "darwin") return join(system, home, "Library", "Application Support", "Scholay Workbench");
  if (system === "win32") return join(system, folder(system, env.APPDATA) ?? join(system, home, "AppData", "Roaming"), "Scholay Workbench");
  return join(system, folder(system, env.XDG_DATA_HOME) ?? join(system, home, ".local", "share"), "scholay-workbench");
}

/**
 * Folders where command-line programs are usually installed, searched besides `PATH`: an engine
 * started from an application inherits a short `PATH`.
 */
export function toolDirsOf(place: Place): string[] {
  const { system, home, env } = place;
  if (system === "darwin") return ["/Library/TeX/texbin", "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"];
  if (system === "linux") return ["/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin", "/snap/bin", join(system, home, ".local", "bin")];
  const programs = folder(system, env.ProgramFiles) ?? "C:\\Program Files";
  const local = folder(system, env.LOCALAPPDATA) ?? join(system, home, "AppData", "Local");
  return [
    join(system, programs, "Pandoc"),
    join(system, local, "Pandoc"),
    join(system, programs, "Tesseract-OCR"),
    join(system, folder(system, env.SystemDrive ? `${env.SystemDrive}\\` : undefined) ?? "C:\\", "texlive", "bin", "windows"),
    join(system, programs, "MiKTeX", "miktex", "bin", "x64"),
    join(system, local, "Programs", "MiKTeX", "miktex", "bin", "x64"),
    join(system, programs, "nodejs"),
  ];
}

/**
 * TeX Live's program folders on Windows, from the names of the folders in `C:\texlive` (CTAN's installer puts each
 * year's TeX Live in a folder of its own): newest first.
 */
export function texLiveDirsOf(place: Place, names: string[]): string[] {
  if (place.system !== "win32") return [];
  const root = join(place.system, folder(place.system, place.env.SystemDrive ? `${place.env.SystemDrive}\\` : undefined) ?? "C:\\", "texlive");
  return names
    .filter((n) => /^\d{4}$/.test(n))
    .sort()
    .reverse()
    .map((n) => join(place.system, root, n, "bin", "windows"));
}

/** Where LibreOffice keeps `soffice` when it is installed as an application and not on `PATH`. */
export function officeDirsOf(place: Place): string[] {
  const { system, env } = place;
  if (system === "darwin") return ["/Applications/LibreOffice.app/Contents/MacOS"];
  if (system === "win32") return [join(system, folder(system, env.ProgramFiles) ?? "C:\\Program Files", "LibreOffice", "program")];
  return ["/usr/lib/libreoffice/program", "/opt/libreoffice/program"];
}

/** The system's font folders, named to LibreOffice when it lays a Word file out, so that it finds the same fonts as a person's Word would. */
export function fontDirsOf(place: Place): string[] {
  const { system, home, env } = place;
  if (system === "darwin") return ["/System/Library/Fonts", "/System/Library/Fonts/Supplemental", "/Library/Fonts", join(system, home, "Library", "Fonts")];
  if (system === "win32") return [join(system, folder(system, env.SystemRoot) ?? "C:\\Windows", "Fonts"), join(system, folder(system, env.LOCALAPPDATA) ?? join(system, home, "AppData", "Local"), "Microsoft", "Windows", "Fonts")];
  return ["/usr/share/fonts", "/usr/local/share/fonts", join(system, home, ".local", "share", "fonts"), join(system, home, ".fonts")];
}

/** Folders an agent's own command is looked for in, besides `PATH` and the tool folders. */
export function agentDirsOf(place: Place): string[] {
  const { system, home, env } = place;
  if (system === "win32") return [join(system, folder(system, env.APPDATA) ?? join(system, home, "AppData", "Roaming"), "npm")];
  return [join(system, home, ".local", "bin"), join(system, home, ".npm-global", "bin")];
}

/** `PATH` as a list of folders. */
export function pathDirsOf(place: Place): string[] {
  const value = place.system === "win32" ? (place.env.Path ?? place.env.PATH) : place.env.PATH;
  return (value ?? "").split(place.system === "win32" ? ";" : ":").filter(Boolean);
}

/** The file names a program may have in a folder: on Windows a name without an extension takes each of `PATHEXT`. */
export function programNamesOf(name: string, place: Place): string[] {
  if (place.system !== "win32" || /\.[A-Za-z0-9]+$/.test(name)) return [name];
  const extensions = (place.env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";").map((e) => e.trim().toLowerCase()).filter((e) => e.startsWith("."));
  return extensions.map((e) => name + e);
}

/** Where Node is looked for by a shell that must start the engine and was given no path. */
export function nodeCandidatesOf(place: Place): string[] {
  const { system, home, env } = place;
  if (system === "win32") return [join(system, folder(system, env.ProgramFiles) ?? "C:\\Program Files", "nodejs", "node.exe")];
  if (system === "darwin") return ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node"];
  return ["/usr/local/bin/node", "/usr/bin/node", join(system, home, ".local", "node", "bin", "node")];
}

export type ExternalTool = "pandoc" | "poppler" | "tesseract" | "libreoffice" | "imagemagick" | "tex" | "python";

const installs: Record<System, Record<ExternalTool, string>> = {
  darwin: {
    pandoc: "brew install pandoc",
    poppler: "brew install poppler",
    tesseract: "brew install tesseract tesseract-lang",
    libreoffice: "brew install --cask libreoffice",
    imagemagick: "brew install imagemagick",
    tex: "brew install --cask mactex-no-gui",
    python: "brew install python@3.12",
  },
  linux: {
    pandoc: "sudo apt install pandoc",
    poppler: "sudo apt install poppler-utils",
    tesseract: "sudo apt install tesseract-ocr",
    libreoffice: "sudo apt install libreoffice",
    imagemagick: "sudo apt install imagemagick",
    tex: "sudo apt install texlive-xetex texlive-lang-chinese latexmk biber",
    python: "sudo apt install python3.12 python3.12-venv",
  },
  win32: {
    pandoc: "winget install JohnMacFarlane.Pandoc",
    poppler: "winget install oschwartz10612.Poppler",
    tesseract: "winget install UB-Mannheim.TesseractOCR",
    libreoffice: "winget install TheDocumentFoundation.LibreOffice",
    imagemagick: "winget install ImageMagick.ImageMagick",
    // TeX Live from CTAN's own installer, which installs into C:\texlive\<year>: MiKTeX keeps its formats and
    // packages in the person's AppData and fetches packages over the network, neither of which the sandbox allows.
    tex: "Invoke-WebRequest https://mirror.ctan.org/systems/texlive/tlnet/install-tl-windows.exe -OutFile install-tl-windows.exe; .\\install-tl-windows.exe",
    python: "winget install Python.Python.3.12",
  },
};

/** The command that installs a program a build or a reading needs, as a person would type it on this system. */
export const installCommandOf = (tool: ExternalTool, system: System) => installs[system][tool];

/** Where a Python environment keeps its interpreter, as path parts under the environment's folder. */
export const venvPythonOf = (system: System) => (system === "win32" ? ["Scripts", "python.exe"] : ["bin", "python"]);

/** The names a Python new enough for the pinned wheels goes by; Windows installs it as plain `python`. */
export const pythonNamesOf = (system: System) => ["python3.12", "python3.13", "python3.11", ...(system === "win32" ? ["python"] : [])];

/** Whether a folder can be synced to disk after a rename in it. Windows refuses a sync of a folder; a rename there is the file system's own to keep. */
export const folderSyncOf = (system: System) => system !== "win32";

/**
 * The sandbox builds and analyses run in on each system: macOS's `sandbox-exec`, Linux's bubblewrap, and on
 * Windows an AppContainer with no network capability, started in a job object by Scholay's own helper,
 * `scholay-sandbox.exe` (`packaging/windows-sandbox`; `docs/design/sandbox-backends.md`). The backend named
 * here may still be unusable on a given machine (bubblewrap missing, user namespaces blocked, a Windows
 * older than 1607, the helper altered): the engine tries it before the first build and says why it cannot.
 */
export type SandboxBackend = "sandbox-exec" | "bubblewrap" | "appcontainer";
export const sandboxOf = (system: System): SandboxBackend | null => (system === "darwin" ? "sandbox-exec" : system === "linux" ? "bubblewrap" : system === "win32" ? "appcontainer" : null);

/** The program a sandbox backend runs, by name, and how a person installs it where it may be missing. */
export const sandboxProgramOf = (backend: SandboxBackend) => (backend === "sandbox-exec" ? "/usr/bin/sandbox-exec" : backend === "bubblewrap" ? "bwrap" : "scholay-sandbox.exe");
export const sandboxInstallOf = (backend: SandboxBackend) => (backend === "bubblewrap" ? "sudo apt install bubblewrap" : null);

/**
 * The SHA-256 of the Windows helper as `packaging/windows-sandbox/build.sh` makes it. The engine checks the
 * file against it before each use and builds nothing with a helper that differs; CI builds the helper again
 * from its source and compares.
 */
export const windowsSandboxSha256 = "dd59e8d83eaa62421aa845364bd7090a7c8c9fc41c24eed4a449d96e14d9cbba";

/**
 * The Windows helper's arguments for one program: the folders the program may write (granted to this run's
 * container and taken back after), the tools' folders it must read (granted once to Scholay's capability
 * where they are not readable already), the folders checked to be closed to it, each file of them (the
 * project) or the folder alone (the person's own folder), and the job's limits. The engine closes the
 * helper's standard input to stop the program.
 */
export function appContainerArgs(o: { write: string[]; read: string[]; readListed?: string[]; deny: string[]; denyTop: string[]; refusal?: string; memoryMb?: number; processes?: number }) {
  const each = (flag: string, list: string[]) => [...new Set(list)].flatMap((p) => [flag, p]);
  return [
    "run",
    ...(o.refusal ? ["--refusal", o.refusal] : []),
    ...each("--write", o.write),
    ...each("--read", o.read),
    ...each("--read-listed", o.readListed ?? []),
    ...each("--deny", o.deny),
    ...each("--deny-top", o.denyTop),
    "--memory",
    String(o.memoryMb ?? 4096),
    "--processes",
    String(o.processes ?? 64),
    "--stop-on-input",
    "--",
  ];
}

/**
 * The reason the Windows helper gave for running nothing, from its refusal file: one "key<TAB>value" per line, the
 * kind first and the English text last. Only that file, which the program cannot write, and the exit code 125 are
 * trusted: standard error is the program's too, and a program could print the helper's line there.
 */
export function appContainerRefusalOf(file: string): { kind: string; text: string; values: Record<string, string> } | null {
  const values: Record<string, string> = {};
  for (const line of file.split(/\r?\n/)) {
    const tab = line.indexOf("\t");
    if (tab > 0) values[line.slice(0, tab)] = line.slice(tab + 1);
  }
  if (!values.kind || values.text === undefined) return null;
  const { kind, text, ...rest } = values;
  return { kind, text, values: rest };
}

/** What the helper's self-test printed, one try per line: "<what> <target> allowed" or "<what> <target> refused <error>". */
export function appContainerChecksOf(printed: string) {
  const out: Array<{ what: string; target: string; allowed: boolean; error?: string }> = [];
  for (const line of printed.split(/\r?\n/)) {
    const m = /^(connect|resolve|read|list|write|stat|long) (.+?) (allowed|refused(?: (\S+))?)$/.exec(line.trim());
    if (m) out.push({ what: m[1], target: m[2], allowed: m[3] === "allowed", ...(m[4] ? { error: m[4] } : {}) });
  }
  return out;
}

/**
 * Why unprivileged user namespaces, which bubblewrap needs when it is not set-uid, are refused on a
 * Linux machine, from the values of the kernel settings that refuse them (null where a setting is
 * not there): the setting, its value here, and the value that allows them. Ubuntu 23.10 and later
 * refuse them through AppArmor unless a profile allows them; Debian can turn them off.
 */
export function userNamespaceBlockOf(settings: { apparmorRestrict: string | null; unprivilegedClone: string | null; maxUserNamespaces: string | null }): { setting: string; value: string; allow: string } | null {
  if (settings.apparmorRestrict?.trim() === "1") return { setting: "kernel.apparmor_restrict_unprivileged_userns", value: "1", allow: "0" };
  if (settings.unprivilegedClone?.trim() === "0") return { setting: "kernel.unprivileged_userns_clone", value: "0", allow: "1" };
  if (settings.maxUserNamespaces?.trim() === "0") return { setting: "user.max_user_namespaces", value: "0", allow: "15000" };
  return null;
}

/**
 * Whether bubblewrap's last words say it was refused a namespace or a permission, which is when a
 * kernel setting that blocks user namespaces is the likely cause; any other failure is reported as
 * bubblewrap gave it.
 */
export const namespaceRefusalIn = (said: string) => /operation not permitted|permission denied|user namespace|uid map|setting up uid|creating new namespace|no permissions to create/i.test(said);

/**
 * The seccomp filter bubblewrap loads (`--seccomp`) so that a program in the sandbox reaches no Unix
 * socket outside it. A network namespace cuts the network and the abstract socket names (they belong
 * to the namespace) but not a socket file: one the file system shows (the session bus in
 * `$XDG_RUNTIME_DIR`, Docker's socket) can still be connected or sent to through a read-only mount,
 * and the service behind it would act for the person. macOS's `(deny network*)` refuses those; here a
 * socket file can be reached in two ways only, and the filter closes both:
 *
 * - a stream or packet socket that `connect`s to it. `socket(AF_UNIX, …)` is refused with EPERM, as
 *   macOS does, and `socketpair` is allowed for AF_UNIX stream sockets alone: such a pair is connected
 *   to itself from the start, and `connect` on it fails (EISCONN), so it names nothing outside;
 * - a datagram socket that `sendto`s or `sendmsg`s to the file's path, or `connect`s to it and sends.
 *   No datagram (nor packet) Unix socket can be made: `socket` refuses it and `socketpair` refuses
 *   every type but SOCK_STREAM with EPERM. On a stream socket the kernel refuses an address in
 *   `sendto` or `sendmsg` (EISCONN or EOPNOTSUPP), so neither call needs filtering: seccomp could not
 *   read `sendmsg`'s address in any case, which lies in memory it does not see.
 *
 * LibreOffice (`office`) needs a socket of its own to listen on, in the sandbox's own /tmp, as macOS
 * allows it its `/tmp/OSL_PIPE_…` file: `socket(AF_UNIX, SOCK_STREAM)`, `bind`, `listen` and `accept`.
 * For it a stream socket is allowed, and `connect` is refused (ECONNREFUSED, which LibreOffice takes as
 * "no other instance runs") for every family, so the socket can be listened on but nothing outside can
 * be reached through it; a datagram socket stays refused, as above.
 *
 * io_uring, which can make a socket or connect without the system calls the filter sees, is refused
 * with ENOSYS, so a program falls back to ordinary calls. A call from another processor's ABI (32-bit,
 * whose `socketcall` carries its arguments where the filter cannot read them, and x32) is refused. Classic BPF, one 8-byte instruction
 * each (code u16, jt u8, jf u8, k u32, little-endian); null for a processor with no filter here, where
 * the sandbox must then refuse.
 */
export function unixSocketFilterOf(arch: string, options: { office?: boolean } = {}): Uint8Array | null {
  const abi: Record<string, { audit: number; socket: number; socketpair: number; connect: number; x32?: boolean }> = {
    x64: { audit: 0xc000003e, socket: 41, socketpair: 53, connect: 42, x32: true },
    arm64: { audit: 0xc00000b7, socket: 198, socketpair: 199, connect: 203 },
  };
  const a = abi[arch];
  if (!a) return null;
  const allow = 0x7fff0000;
  const errno = (n: number) => 0x00050000 | n;
  const [EPERM, ENOSYS, ECONNREFUSED] = [1, 38, 111];
  const [AF_UNIX, SOCK_STREAM] = [1, 1];
  // Each instruction; a jump names the label it goes to, resolved below.
  type Ins = { code: number; k: number; jt?: string; jf?: string; label?: string };
  const ld = (offset: number, label?: string): Ins => ({ code: 0x20, k: offset, label });
  const and = (k: number): Ins => ({ code: 0x54, k });
  const jeq = (k: number, jt: string, jf: string, label?: string): Ins => ({ code: 0x15, k, jt, jf, label });
  const jge = (k: number, jt: string, jf: string): Ins => ({ code: 0x35, k, jt, jf });
  const ret = (k: number, label?: string): Ins => ({ code: 0x06, k, label });
  const program: Ins[] = [
    ld(4), // the ABI
    jeq(a.audit, "nr", "deny"),
    ld(0, "nr"), // the call's number
    ...(a.x32 ? [jge(0x40000000, "deny", "socket")] : []),
    jeq(a.socket, "domain", "pair", "socket"),
    jeq(a.socketpair, "pairDomain", options.office ? "connect" : "uring", "pair"),
    ...(options.office ? [jeq(a.connect, "refused", "uring", "connect")] : []),
    jeq(425, "nosys", "u2", "uring"), // io_uring_setup
    jeq(426, "nosys", "u3", "u2"), // io_uring_enter
    jeq(427, "nosys", "allow", "u3"), // io_uring_register
    ld(16, "domain"), // socket's first argument, its low 32 bits: the address family
    jeq(AF_UNIX, options.office ? "type" : "deny", "allow"),
    ld(16, "pairDomain"), // socketpair's: only AF_UNIX has pairs, and only a stream pair is allowed
    jeq(AF_UNIX, "type", "deny"),
    ld(24, "type"), // the second argument: the type, its flags (non-blocking, close-on-exec) masked off
    and(0xf),
    jeq(SOCK_STREAM, "allow", "deny"),
    ret(allow, "allow"),
    ret(errno(EPERM), "deny"),
    ret(errno(ENOSYS), "nosys"),
    ...(options.office ? [ret(errno(ECONNREFUSED), "refused")] : []),
  ];
  const at = new Map(program.flatMap((ins, i) => (ins.label ? [[ins.label, i] as const] : [])));
  const out = new Uint8Array(program.length * 8);
  const view = new DataView(out.buffer);
  program.forEach((ins, i) => {
    const jump = (label?: string) => {
      if (!label) return 0;
      const offset = at.get(label)! - i - 1;
      if (!(offset >= 0 && offset <= 255)) throw new Error(`bad jump to ${label}`);
      return offset;
    };
    view.setUint16(i * 8, ins.code, true);
    view.setUint8(i * 8 + 2, jump(ins.jt));
    view.setUint8(i * 8 + 3, jump(ins.jf));
    view.setUint32(i * 8 + 4, ins.k, true);
  });
  return out;
}

/**
 * The programs a smaller copy of an image is made with, in the order they are tried: `sips` where
 * macOS has it, then ImageMagick (`magick`, or `convert` of version 6, a name Windows gives to a disk
 * tool). Where none is found the original is shown as it is.
 */
export const imageResizersOf = (system: System) => [...(system === "darwin" ? ["sips"] : []), "magick", ...(system === "win32" ? [] : ["convert"])];

/** ImageMagick's name for an image file's format, by its extension, so a file is never read as another format than its name says. */
const magickFormats: Record<string, string> = { jpg: "jpeg", jpeg: "jpeg", png: "png", gif: "gif", webp: "webp", tif: "tiff", tiff: "tiff", heic: "heic", bmp: "bmp" };

/** The arguments that make a JPEG of at most `size` pixels on its long edge from an image, for one of `imageResizersOf`; null for an image it does not read. */
export function imageResizeArgsOf(program: string, input: string, output: string, size: number): string[] | null {
  if (program === "sips") return ["-Z", String(size), "-s", "format", "jpeg", input, "--out", output];
  const format = magickFormats[input.split(".").pop()?.toLowerCase() ?? ""];
  if (!format) return null;
  // The first frame only, turned as the camera recorded it, never enlarged.
  return [`${format}:${input}[0]`, "-auto-orient", "-thumbnail", `${size}x${size}>`, "-quality", "85", `jpeg:${output}`];
}

/** The well-known accounts an SDDL names by two letters, as their security identifiers. */
const sddlAliases: Record<string, string> = {
  SY: "S-1-5-18", // the system itself
  BA: "S-1-5-32-544", // Administrators
  BU: "S-1-5-32-545", // Users
  AU: "S-1-5-11", // Authenticated Users
  WD: "S-1-1-0", // Everyone
  IU: "S-1-5-4", // interactive logons
  AN: "S-1-5-7", // anonymous
  OW: "S-1-3-4", // the owner's rights
  CO: "S-1-3-0", // the creator-owner
  CG: "S-1-3-1",
  NU: "S-1-5-2",
  SU: "S-1-5-6",
  NS: "S-1-5-20",
  LS: "S-1-5-19",
  PU: "S-1-5-32-547",
  RD: "S-1-5-32-555",
  AC: "S-1-15-2-1", // every application package
};

/**
 * What a Windows access list, as SDDL (the form `icacls /save` writes), lets in: whether it inherits from its
 * folder (no P after D:), and the accounts its allowing entries name, as security identifiers. An account the
 * SDDL names by a two-letter alias this table does not know is returned as the alias, so it is never taken
 * for one of the kept accounts. The machine's own Administrator account (the one whose identifier ends in 500)
 * is written LA; given the person's account and it is that one, LA is read as it.
 */
export function sddlAccessOf(sddl: string, account?: string): { inherits: boolean; allowed: string[] } {
  const dacl = sddl.slice(sddl.indexOf("D:") + 2).split(/[SO]:\(?/)[0];
  const flags = dacl.match(/^[A-Z]*/)?.[0] ?? "";
  const allowed = [...dacl.matchAll(/\(([A-Z]+);[^;]*;[^;]*;[^;]*;[^;]*;([^)]+)\)/g)]
    .filter((m) => m[1] === "A")
    .map((m) => (m[2] === "LA" && account && /-500$/.test(account) ? account : (sddlAliases[m[2]] ?? m[2])));
  return { inherits: !flags.includes("P"), allowed: [...new Set(allowed)] };
}

/**
 * The accounts a private file is left to on Windows: the person's own, and the two that read every file there
 * whatever its list says, as root does on macOS and Linux (the system itself and Administrators).
 */
export const keptAccountsOf = (account: string) => [account, "S-1-5-18", "S-1-5-32-544"];

/**
 * The line a program's `--version` (or `-v`) output names its version in: the first line that says something, past
 * the notes TeX Live's wrapper on Windows prints first about the console's code pages ("Initial Win CP for …").
 */
export function versionLineOf(printed: string): string {
  return (
    printed
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l && !/^(Initial Win CP for|I changed them all to CP|Reverting Windows console CPs)/.test(l)) ?? ""
  );
}
