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
    join(system, programs, "MiKTeX", "miktex", "bin", "x64"),
    join(system, local, "Programs", "MiKTeX", "miktex", "bin", "x64"),
    join(system, programs, "nodejs"),
  ];
}

/** Where LibreOffice keeps `soffice` when it is installed as an application and not on `PATH`. */
export function officeDirsOf(place: Place): string[] {
  const { system, env } = place;
  if (system === "darwin") return ["/Applications/LibreOffice.app/Contents/MacOS"];
  if (system === "win32") return [join(system, folder(system, env.ProgramFiles) ?? "C:\\Program Files", "LibreOffice", "program")];
  return ["/usr/lib/libreoffice/program", "/opt/libreoffice/program"];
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
    tex: "winget install MiKTeX.MiKTeX",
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

/** Whether builds and analyses can be isolated on this system yet (the sandbox backends are per system). */
export const sandboxOf = (system: System): "sandbox-exec" | null => (system === "darwin" ? "sandbox-exec" : null);
