/**
 * Independent checks of an output (roadmap D3): a PDF or Word file measured from the file itself, with other
 * programs than the build used (Poppler's pdfinfo, pdftotext, pdffonts, pdfimages and pdftoppm; Word's own
 * parts read in the engine; LibreOffice to lay a Word file out into pages), and two files compared fact by fact.
 * The rules of what is measured and how two files are compared are in `core/output-facts.ts`.
 *
 * The file is copied into a staging folder first, and every program runs in the sandbox on that copy, with the
 * project unreadable and nothing written outside the staging folder, which is removed afterwards. A system
 * without a sandbox measures what the engine reads itself (Word's parts) and says what it did not measure.
 *
 * Nothing here judges a layout: the result says what was measured, what was not and why.
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { copyReplaced, digest, isWithin, readReplaced, statReplaced, withOpenReplaced } from "../kernel/files.ts";
import { fontDirs, officeDirs } from "../kernel/platform.ts";
import { zipItems, type ZipItem } from "../kernel/zip.ts";
import { tr } from "../../core/i18n.ts";
import {
  compareFacts,
  measuredNotes,
  paginated,
  pdfFacts,
  pdfProgramFacts,
  uniqueNotes,
  unmeasuredNotes,
  wordFacts,
  type Fact,
  type Inspection,
  type Note,
  type OutputKind,
  type PdfRead,
  type Row,
  type Unmeasured,
} from "../../core/output-facts.ts";
import { OperationError } from "../errors.ts";
import { findProgram, readStaged, runSandboxed, sandboxState } from "./sandbox.ts";

const readers = ["pdfinfo", "pdftotext", "pdffonts", "pdfimages", "pdftoppm"] as const;
export type InspectTools = Record<(typeof readers)[number] | "soffice", string | null>;

/** The programs that read an output, where they were found, or null. */
export const inspectTools = (): InspectTools => ({
  ...(Object.fromEntries(readers.map((r) => [r, findProgram(r)])) as Record<(typeof readers)[number], string | null>),
  soffice: findProgram("soffice", officeDirs()),
});

export type InspectOptions = {
  /** A new folder the engine may write and remove: the copies, the programs' output and LibreOffice's profile. */
  stage: string;
  /** Folders the programs may not read: the project. */
  deny: string[];
  tools?: InspectTools;
  /** Draw every page and compare pixels (a comparison only). */
  pixels?: boolean;
  /** Lay a Word file out into pages with LibreOffice and measure that PDF too. */
  paginate?: boolean;
  signal?: AbortSignal;
};

const hash = (s: string) => digest(s).slice(0, 16);
const programLimit = 5 * 60_000;
const officeLimit = 10 * 60_000;

/**
 * How much of a Word file the engine reads itself, in its one process: the file, each part inflated, and all
 * parts together. A larger file, or an archive that inflates beyond these (a "zip bomb"), is refused rather
 * than read. A thesis with its pictures is far below them.
 */
const wordLimits = { file: 1024 ** 3, part: 256 * 1024 ** 2, total: 1024 ** 3 };

async function wordBytes(file: string) {
  if ((await statReplaced(file)).size > wordLimits.file) throw new OperationError("invalid_input", tr("The Word file is too large to read here"));
  return readReplaced(file);
}

/** Word's parts, each inflated when it is read and only up to the limits; media one at a time, by digest. */
function wordParts(items: ZipItem[]) {
  let total = 0;
  const read = (item: ZipItem) => {
    if (item.size > wordLimits.part || total + item.size > wordLimits.total) throw new OperationError("invalid_input", tr("The Word file is too large to read here"));
    let bytes: Buffer;
    try {
      bytes = item.read(Math.min(wordLimits.part, wordLimits.total - total));
    } catch {
      throw new OperationError("invalid_input", tr("The Word file is too large to read here"));
    }
    total += bytes.length;
    return bytes;
  };
  const text = (name: string) => {
    const item = items.find((e) => e.name === name);
    return item ? read(item).toString("utf8") : undefined;
  };
  return { read, text };
}

/** A PDF or a Word file, told by its bytes rather than its name. */
export async function outputKind(file: string): Promise<OutputKind> {
  const head = await withOpenReplaced(file, "r", async (handle) => {
    const bytes = Buffer.alloc(5);
    await handle.read(bytes, 0, 5, 0);
    return bytes;
  }).catch(() => null);
  if (!head) throw new OperationError("not_found", tr("There is no such file: {path}"), { path: path.basename(file) });
  {
    if (head.toString("latin1") === "%PDF-") return "pdf";
    if (head.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) {
      // The archive's directory only: nothing is inflated to tell what it is.
      const bytes = await wordBytes(file);
      const names = (() => {
        try {
          return zipItems(bytes).map((e) => e.name);
        } catch {
          return [];
        }
      })();
      if (names.includes("word/document.xml")) return "word";
    }
  }
  throw new OperationError("invalid_input", tr("Only a PDF or a Word file can be measured"));
}

/** Runs the reading programs in the sandbox, each on a staged copy, and keeps what each printed. */
class Reader {
  readonly notMeasured: Unmeasured[] = [];
  private n = 0;
  constructor(private readonly o: InspectOptions & { tools: InspectTools }) {}

  private miss(facts: string[], why: Note) {
    this.notMeasured.push({ facts, why });
  }

  /**
   * What a program printed (or wrote to `writes`, for one that writes a file), or undefined when it could not run
   * here or failed; the reason is noted against the facts it would have given.
   */
  async read(program: keyof InspectTools, args: string[], facts: string[], writes?: string): Promise<string | undefined> {
    const file = this.o.tools[program];
    if (!file) return void this.miss(facts, { text: unmeasuredNotes.noProgram, vars: { program } });
    if (!(await sandboxState()).backend) return void this.miss(facts, { text: unmeasuredNotes.noSandbox });
    const printed = path.join(this.o.stage, `printed-${++this.n}.txt`);
    const r = await runSandboxed(file, args, { cwd: this.o.stage, stage: this.o.stage, deny: this.o.deny, log: path.join(this.o.stage, "log.txt"), signal: this.o.signal, limitMs: programLimit, stdout: printed }).catch(() => null);
    const out = writes ?? printed;
    if (!r || r.code !== 0 || !fs.existsSync(out)) return void this.miss(facts, { text: unmeasuredNotes.failed, vars: { program } }); // fs-direct: the call's own staging folder
    return readStaged(this.o.stage, out, "utf8");
  }

  /** The facts of a staged PDF: whatever each program could read. */
  async pdf(file: string, pixels: boolean): Promise<Fact[]> {
    const read: PdfRead = {};
    read.info = await this.read("pdfinfo", [file], pdfProgramFacts.pdfinfo);
    const text = path.join(this.o.stage, `text-${++this.n}.txt`);
    read.text = await this.read("pdftotext", ["-layout", "-enc", "UTF-8", file, text], pdfProgramFacts.pdftotext, text);
    read.fonts = await this.read("pdffonts", [file], pdfProgramFacts.pdffonts);
    read.images = await this.read("pdfimages", ["-list", file], pdfProgramFacts.pdfimages);
    if (pixels) {
      const dir = path.join(this.o.stage, `pixels-${++this.n}`);
      await fsp.mkdir(dir, { recursive: true });
      if ((await this.read("pdftoppm", ["-r", "72", "-gray", file, path.join(dir, "p")], pdfProgramFacts.pdftoppm)) !== undefined) {
        const pages = (await fsp.readdir(dir)).sort((a, b) => a.length - b.length || a.localeCompare(b));
        read.pixels = await Promise.all(pages.map(async (p) => digest(await readStaged(this.o.stage, path.join(dir, p))).slice(0, 16)));
      }
    }
    return pdfFacts(read, hash);
  }

  /** A staged Word file laid out by LibreOffice into a PDF in the staging folder, or null with the reason noted. */
  async layOut(file: string, facts: string[]): Promise<string | null> {
    const soffice = this.o.tools.soffice;
    if (!soffice) return this.miss(facts, { text: unmeasuredNotes.noOffice }), null;
    if (!(await sandboxState()).backend) return this.miss(facts, { text: unmeasuredNotes.noSandbox }), null;
    const dir = path.join(this.o.stage, `laid-out-${++this.n}`);
    await fsp.mkdir(dir, { recursive: true });
    // The usual names of the Chinese fonts, which Word on Windows has and LibreOffice may not, given as the
    // system's own: the same aliases the Word exporter gives LibreOffice when it updates the contents.
    const alias = (from: string, to: string[]) => `<alias><family>${from}</family><prefer>${to.map((t) => `<family>${t}</family>`).join("")}</prefer></alias>`;
    const aliases: [string, string[]][] = [["宋体", ["Songti SC"]], ["SimSun", ["Songti SC"]], ["黑体", ["Heiti SC"]], ["SimHei", ["Heiti SC"]], ["楷体", ["Kaiti SC"]], ["华文新魏", ["STXinwei", "Songti SC"]]];
    const conf = path.join(this.o.stage, "fonts.conf");
    await fsp.writeFile(conf, `<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig>${fontDirs().map((d) => `<dir>${d}</dir>`).join("")}<cachedir>${path.join(this.o.stage, "fontcache")}</cachedir>${aliases.map(([a, b]) => alias(a, b)).join("")}</fontconfig>`);
    const r = await runSandboxed(soffice, [`-env:UserInstallation=file://${path.join(this.o.stage, "office-profile")}`, "--headless", "--convert-to", "pdf", "--outdir", dir, file], {
      cwd: this.o.stage,
      stage: this.o.stage,
      deny: this.o.deny,
      log: path.join(this.o.stage, "log.txt"),
      signal: this.o.signal,
      limitMs: officeLimit,
      office: true,
      env: { FONTCONFIG_FILE: conf },
    }).catch(() => null);
    const pdf = path.join(dir, path.basename(file).replace(/\.[^.]*$/, "") + ".pdf");
    if (!r || r.code !== 0 || !fs.existsSync(pdf)) return this.miss(facts, { text: unmeasuredNotes.officeFailed }), null; // fs-direct: the call's own staging folder
    return pdf;
  }
}

/** The labels of every fact a PDF gives: what a Word file laid out by LibreOffice would have added. */
const allPdfFacts = Object.values(pdfProgramFacts).flat();

/** Measure one staged copy of an output. */
async function inspectStaged(file: string, kind: OutputKind, o: InspectOptions & { tools: InspectTools }): Promise<Inspection> {
  const reader = new Reader(o);
  const measured: Note[] = [];
  let facts: Fact[];
  if (kind === "pdf") {
    facts = await reader.pdf(file, !!o.pixels);
    if (facts.length) measured.push(measuredNotes.pdf);
    if (facts.some((f) => f.id === "pdf.pixels")) measured.push(measuredNotes.pixels);
  } else {
    const items = zipItems(await wordBytes(file));
    const parts = wordParts(items);
    facts = wordFacts(
      {
        document: parts.text("word/document.xml") ?? "",
        footnotes: parts.text("word/footnotes.xml"),
        styles: parts.text("word/styles.xml"),
        settings: parts.text("word/settings.xml"),
        headersFooters: items.filter((e) => /^word\/(header|footer)\d*\.xml$/.test(e.name)).map((e) => ({ name: e.name, xml: parts.read(e).toString("utf8") })),
        media: items.filter((e) => e.name.startsWith("word/media/")).map((e) => digest(parts.read(e)).slice(0, 16)),
      },
      hash,
    );
    measured.push(measuredNotes.word);
    if (o.paginate !== false) {
      const pdf = await reader.layOut(file, allPdfFacts);
      if (pdf) {
        const laid = await reader.pdf(pdf, !!o.pixels);
        facts.push(...paginated(laid, "LibreOffice"));
        measured.push(measuredNotes.paginated);
        if (laid.some((f) => f.id === "pdf.pixels")) measured.push(measuredNotes.pixels);
      }
    }
    reader.notMeasured.push(
      { facts: [unmeasuredNotes.wordPages], why: { text: unmeasuredNotes.wordPagesWhy } },
      { facts: [unmeasuredNotes.wordFields], why: { text: unmeasuredNotes.wordFieldsWhy } },
    );
  }
  reader.notMeasured.push({ facts: [unmeasuredNotes.layout], why: { text: unmeasuredNotes.layoutWhy } });
  return { kind, facts, measured: uniqueNotes(measured), notMeasured: uniqueNotes(reader.notMeasured) };
}

/** Copy a file into the staging folder under a plain name, so that no program sees where it came from. */
async function stageCopy(file: string, stage: string, name: string, kind: OutputKind) {
  const to = path.join(stage, `${name}.${kind === "pdf" ? "pdf" : "docx"}`);
  await copyReplaced(file, to);
  return to;
}

async function withStage<T>(o: InspectOptions, fn: (o: InspectOptions & { tools: InspectTools }) => Promise<T>) {
  await fsp.mkdir(o.stage, { recursive: true });
  try {
    return await fn({ ...o, tools: o.tools ?? inspectTools() });
  } finally {
    await fsp.rm(o.stage, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** The measured facts of one output, with what was measured and what was not. */
export async function inspectOutput(file: string, o: InspectOptions): Promise<Inspection> {
  const kind = await outputKind(file);
  return withStage(o, async (s) => inspectStaged(await stageCopy(file, s.stage, "output", kind), kind, { ...s, stage: s.stage }));
}

export type Comparison = {
  kind: OutputKind;
  rows: Row[];
  same: number;
  total: number;
  measured: Note[];
  notMeasured: Unmeasured[];
};

/** Two outputs of one kind measured alike and compared fact by fact. */
export async function compareOutputs(reference: string, candidate: string, o: InspectOptions): Promise<Comparison> {
  const [ka, kb] = [await outputKind(reference), await outputKind(candidate)];
  if (ka !== kb) throw new OperationError("invalid_input", tr("Compare a PDF with a PDF, or a Word file with a Word file"));
  return withStage(o, async (s) => {
    const side = async (file: string, name: string) => {
      const dir = path.join(s.stage, name);
      await fsp.mkdir(dir, { recursive: true });
      return inspectStaged(await stageCopy(file, dir, name, ka), ka, { ...s, stage: dir });
    };
    // One after the other: LibreOffice runs one instance at a time.
    const a = await side(reference, "reference");
    const b = await side(candidate, "candidate");
    const rows = compareFacts(a.facts, b.facts);
    return { kind: ka, rows, same: rows.filter((r) => r.same).length, total: rows.length, measured: uniqueNotes([...a.measured, ...b.measured]), notMeasured: uniqueNotes([...a.notMeasured, ...b.notMeasured]) };
  });
}

// Which file ------------------------------------------------------------------------------------------------------

/** An output named by where it is: a build's output, a delivery's file, or a file the person names. */
export type OutputSource = { build: string; path: string } | { delivery: string; path: string } | { file: string };

type Owner = {
  projectRoot: string;
  /** A file of the project by its relative path, resolved through links and refused if it leaves the project. */
  projectFile: (rel: string) => Promise<string>;
  /** A build's output, and the folder it must stay in: the build's own candidates folder, or the project. */
  buildFile: (buildId: string, rel: string) => Promise<{ file: string; root: string }>;
  /** A delivery's file, kept in the project's store. */
  deliveryFile: (deliveryId: string, rel: string) => Promise<string>;
};

/**
 * The file a source names, and how to call it. A file is a path in the project, or, when a person names it in
 * the interface, a file anywhere they chose (a reference handed to them). An assistant names files in the
 * project only: it cannot have a file outside it read, by its path or through a link. A build's output is read
 * from that build's own folder, never from elsewhere in the engine's data, since the build record that names it
 * is a file of the project. The file returned is the real one, links resolved, so that what is copied is what
 * was checked.
 */
export async function sourceFile(owner: Owner, source: OutputSource, person: boolean) {
  const refused = () => new OperationError("refused", tr("An assistant names a file in the project only"));
  /** For an assistant, an engine's refusal is said as the one refusal. */
  const asRefused = (e: unknown) => {
    throw e instanceof OperationError && e.code === "refused" && !person ? refused() : e;
  };
  /** The real file; for an assistant, it must be inside the folder named. */
  const kept = async (file: string, root: string) => {
    const real = await fsp.realpath(file).catch(() => null);
    if (!real) throw new OperationError("not_found", tr("There is no such file: {path}"), { path: path.basename(file) });
    if (person) return real;
    const inside = await fsp.realpath(root).catch(() => null);
    if (!inside || !isWithin(inside, real)) throw refused();
    return real;
  };
  if ("build" in source) {
    const { file, root } = await owner.buildFile(source.build, source.path).catch(asRefused);
    return { file: await kept(file, root), label: path.basename(source.path) };
  }
  if ("delivery" in source) return { file: await kept(await owner.deliveryFile(source.delivery, source.path), owner.projectRoot), label: path.basename(source.path) };
  const given = source.file;
  if (!given || given.includes("\0")) throw new OperationError("invalid_input", tr("Name a file"));
  let full: string;
  if (person && path.isAbsolute(given)) {
    full = await kept(path.resolve(given), owner.projectRoot);
  } else {
    // A path in the project, relative or absolute: the project's own rule resolves it, links included.
    const rel = path.isAbsolute(given) ? path.relative(owner.projectRoot, path.resolve(given)) : given;
    if (path.isAbsolute(rel) || rel.split(/[\\/]/).includes("..")) throw refused();
    full = await owner.projectFile(rel).catch(asRefused);
  }
  const stat = await statReplaced(full).catch(() => null);
  if (!stat?.isFile()) throw new OperationError("not_found", tr("There is no such file: {path}"), { path: given });
  return { file: full, label: path.basename(full) };
}

/** A fresh staging folder in the engine's data, for one measurement. */
export const inspectStage = (dataDir: string) => path.join(dataDir, "staging", `inspect-${randomUUID()}`);
