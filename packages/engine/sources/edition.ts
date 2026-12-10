/**
 * Editions (design, 3a, "The edition"; plan, 2.2): each PDF read as one
 * Markdown file, with its figures cut out and cleaned.
 *
 * Building one is a background task: pages with no readable text are
 * recognised with Tesseract (once; the text already read is kept as it is),
 * and so is every page of a PDF whose own text is garbled throughout;
 * the layout model gives each page's regions; figures and tables are cut out
 * of the page and cleaned; the rules of `core/edition.ts` make the Markdown.
 *
 * An edition is derived and can always be built again. It is written into a
 * new folder beside the file version's text layers, `text/<version>/edition-<id>/`
 * (`edition.md`, `manifest.json`, `layout.jsonl`, `figures/`), and becomes the
 * current one only when `text/<version>/edition.json` is replaced to name it:
 * one digest-checked write, so a stopped build leaves the earlier edition in
 * place. The folder of the edition it replaces is removed.
 */
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { buildEdition, editionVersion, garbledText, scriptOf, type EditionFigure, type EditionResult, type Region } from "../../core/edition.ts";
import { tr } from "../../core/i18n.ts";
import { OperationError } from "../errors.ts";
import { currentDigest, digest, readJson, replaceChecked, readReplaced } from "../kernel/files.ts";
import type { EventBus } from "../kernel/events.ts";
import type { TaskContext, Tasks } from "../kernel/tasks.ts";
import type { Library } from "../library/library.ts";
import { resourceDir } from "../outputs/templates.ts";
import type { Store } from "../store/store.ts";
import { chooseFigures, cleanFigure, padded, type Cleaned } from "./figures.ts";
import type { Sources } from "./sources.ts";
import { ocrLanguages, renderToBytes } from "./tools.ts";

/** Where the layout model's Python and its weights are, when they are installed. */
export type LayoutTool = { python: string | null; model: string | null };

type Pointer = { dir: string; editionVersion: number; at: number; markdown: string };

export type EditionManifest = {
  editionVersion: number;
  builtAt: number;
  file: { name: string; version: string };
  /** The regions came from this model, or the layout was not available and the text was read alone. */
  layout: { model: string | null; dpi: number };
  /** Pages recognised for this edition because they had no readable text, or because the PDF's own text was garbled. */
  recognised: { pages: number[]; languages: string[] };
  /** How the PDF's own text was garbled, when it was. */
  garbled: ReturnType<typeof garbledText>;
  /** Pages read from the PDF's own text layer with its line boxes, in place of the earlier app's copy of it. */
  fromPdfText: number;
  script: EditionResult["script"];
  doubts: string[];
  stats: EditionResult["stats"];
  pages: EditionResult["pages"];
  figures: (EditionFigure & { cleaned: Cleaned })[];
};

const layoutDpi = 150;
/** An earlier app's text layer that is only its copy of the PDF's own text (no recogniser, no normalising). */
const earlierPdfText = /^earlier app: (?:poppler|library text layer \(poppler\))$/u;
const figureDpi = 200;
const figureFile = /^figures\/p\d{4}-\d+\.jpg$/u;

export class Editions {
  /** Files just taken into the library: their edition is queued once their text has been read. */
  private afterExtract = new Set<string>();
  /** Whether a file taken in has its edition built (the engine's option; tests of other things leave it off). */
  atIntake = true;

  constructor(
    private readonly store: Store,
    private readonly library: Library,
    private readonly sources: Sources,
    private readonly tasks: Tasks,
    private readonly events: EventBus,
    private readonly layoutTool: () => LayoutTool,
  ) {
    tasks.register("edition", (p, ctx) => this.run(p as any, ctx));
    events.on((e) => {
      if (e.type !== "tasks/changed") return;
      const t = e.task as { kind?: string; state?: string; params?: { assetId?: string } };
      const id = t.params?.assetId;
      if (t.kind === "extract" && t.state === "done" && id && this.afterExtract.delete(id)) this.queue(id);
      // A recognition run a person asked for changes the text an edition is made from: one that exists is made again.
      if (t.kind === "ocr" && t.state === "done" && id) void this.pointer(this.store.asset(id)?.version ?? "").then((p) => p && this.queue(id, true));
    });
  }

  /** Intake: the edition of a newly taken in file is built after its text has been read. */
  whenRead(assetId: string) {
    if (this.atIntake) this.afterExtract.add(assetId);
  }

  private base(version: string) {
    return path.join(this.library.root, "text", version);
  }

  private async pointer(version: string): Promise<Pointer | null> {
    return readJson<Pointer | null>(path.join(this.base(version), "edition.json"), null).catch(() => null);
  }

  /** Queue the edition of one PDF, once per file version, rules and layout; or again, when its text has changed. */
  queue(assetId: string, again = false) {
    const asset = this.store.asset(assetId);
    if (!asset || asset.missing || !/\.pdf$/i.test(asset.name)) return null;
    const layout = this.layoutTool().model ? "layout" : "text";
    const key = `edition:${editionVersion}:${layout}:${asset.version}`;
    const running = this.tasks.list("queued").concat(this.tasks.list("running")).find((t) => t.key.startsWith(key));
    if (again && running) return running;
    return this.tasks.enqueue("edition", again ? `${key}:again-${Date.now()}` : key, { assetId, version: asset.version });
  }

  /** Queue the edition of every PDF in the library that has none from the current rules. */
  async queueAll() {
    let n = 0;
    for (const a of this.store.assets()) {
      if (a.missing || !/\.pdf$/i.test(a.name)) continue;
      const p = await this.pointer(a.version);
      if (p?.editionVersion === editionVersion) continue;
      if (this.queue(a.id)) n++;
    }
    return n;
  }

  /** The current edition of a file: its manifest and its Markdown, or null when none has been built. */
  async read(assetId: string) {
    const asset = this.store.asset(assetId);
    if (!asset) throw new OperationError("not_found", tr("There is no such file"));
    const p = await this.pointer(asset.version);
    if (!p) return null;
    const dir = path.join(this.base(asset.version), p.dir);
    const manifest = await readJson<EditionManifest>(path.join(dir, "manifest.json"));
    const markdown = await readReplaced(path.join(dir, "edition.md"), "utf8");
    return { manifest, markdown, current: p.editionVersion === editionVersion };
  }

  /** One figure of the current edition, as a data URL. */
  async figure(assetId: string, file: string) {
    if (!figureFile.test(file)) throw new OperationError("invalid_input", tr("There is no such figure"));
    const asset = this.store.asset(assetId);
    if (!asset) throw new OperationError("not_found", tr("There is no such file"));
    const p = await this.pointer(asset.version);
    if (!p) throw new OperationError("not_found", tr("There is no such figure"));
    const bytes = await readReplaced(path.join(this.base(asset.version), p.dir, file)).catch(() => null);
    if (!bytes) throw new OperationError("not_found", tr("There is no such figure"));
    return { dataUrl: `data:image/jpeg;base64,${bytes.toString("base64")}` };
  }

  /** The languages to recognise a file's text-less pages in: from the text it has, or else its title. */
  private async languagesFor(itemId: string, name: string, known: string) {
    const installed = await ocrLanguages();
    const item = this.store.item(itemId);
    const sample = known.trim() ? known : item?.title || name;
    const script = scriptOf(sample);
    // Kana is written only in Japanese.
    const wanted = /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(sample)
      ? ["jpn", "eng"]
      : script === "han"
        ? /[國蘭與們說會從這個灣歷學傳統築屬實聯廣]/u.test(sample)
          ? ["chi_tra", "chi_sim", "eng"]
          : ["chi_sim", "eng"]
        : script === "thai"
          ? ["tha", "eng"]
          : script === "lao"
            ? ["lao", "eng"]
            : ["eng", "fra"];
    return wanted.filter((l) => installed.includes(l));
  }

  /** Run the layout model over a PDF; its regions, page by page. */
  private runLayout(tool: Required<{ [K in keyof LayoutTool]: string }>, file: string, out: string, ctx: TaskContext, step: (d: number, t: number) => void) {
    const script = path.join(resourceDir("sources", "../../../tools/sources"), "layout.py");
    return new Promise<void>((resolve, reject) => {
      const child = spawn(tool.python, ["-I", script, file, out, "--model", tool.model, "--dpi", String(layoutDpi)], {
        signal: ctx.signal,
        env: { ...process.env, MINERU_TELEMETRY_DISABLED: "1", HF_HUB_OFFLINE: "1", TRANSFORMERS_OFFLINE: "1", PYTHONDONTWRITEBYTECODE: "1" },
        stdio: ["ignore", "ignore", "pipe"],
      });
      let tail = "";
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => {
        tail = (tail + chunk).slice(-4000);
        for (const m of chunk.matchAll(/progress (\d+) (\d+)/g)) step(Number(m[1]), Number(m[2]));
      });
      child.on("error", reject);
      child.on("close", (code) => {
        if (code === 0) resolve();
        else reject(new Error(`The layout model stopped: ${tail.trim().split("\n").slice(-3).join(" ")}`));
      });
    });
  }

  private async run(p: { assetId: string; version: string }, ctx: TaskContext) {
    const asset = this.store.asset(p.assetId);
    if (!asset) throw new Error("There is no such file");
    if (asset.version !== p.version) throw new Error("The file has changed since the task was queued");
    const file = await this.library.resolve(asset.id);
    let pages = await this.sources.pages(asset.id);
    const base = this.base(asset.version);
    const tool = this.layoutTool();
    const previous = await this.pointer(asset.version);

    // Progress over the whole build: recognition, layout, figures.
    let total = pages.length * 2 + 1;
    let done = 0;
    const report = () => ctx.progress(Math.min(done, total), total);

    // 1. Pages with no readable text are recognised, once in each choice of languages: a page this engine has
    // already read in the languages it would choose now is not read again. Where the text read is garbled
    // throughout, every page is, in the languages of the title.
    const item = this.store.item(asset.itemId);
    const garbled = garbledText(
      pages.filter((pg) => pg.readable).map((pg) => pg.text),
      scriptOf(item?.title || asset.name),
    );
    const known = garbled ? "" : pages.filter((pg) => pg.readable).map((pg) => pg.text).join("\n").slice(0, 20000);
    const languages = await this.languagesFor(asset.itemId, asset.name, known);
    const tried = (pg: (typeof pages)[number]) =>
      pg.layers.some((l) => l.layer === "ocr" && /^tesseract/u.test(l.engine) && (l.languages ?? []).join("+") === languages.join("+"));
    const missing = pages.filter((pg) => (garbled || !pg.readable) && !tried(pg)).map((pg) => pg.page);
    const recognised = { pages: [] as number[], languages: [] as string[] };
    if (missing.length) {
      if (languages.length) {
        total += missing.length;
        const start = done;
        await this.sources.recognise(asset.id, languages, missing, 300, {
          signal: ctx.signal,
          progress: (d) => {
            done = start + d;
            report();
          },
        });
        recognised.pages = missing;
        recognised.languages = languages;
        pages = await this.sources.pages(asset.id);
      }
    }

    const work = path.join(base, `edition-${randomUUID()}`);
    await fs.mkdir(path.join(work, "figures"), { recursive: true });
    try {
      // 2. Regions: the model's, kept with the edition and used again when only the rules change.
      let regions: Map<number, Region[]> | null = null;
      let model: string | null = null;
      // The edition this one replaces: its regions and figures are taken over when the model is the same.
      const old = previous ? path.join(base, previous.dir) : null;
      const oldManifest = old ? await readJson<EditionManifest | null>(path.join(old, "manifest.json"), null).catch(() => null) : null;
      if (tool.python && tool.model) {
        model = "PP-DocLayoutV2";
        const out = path.join(work, "layout.jsonl");
        if (old && oldManifest?.layout.model === model && fsSync.existsSync(path.join(old, "layout.jsonl"))) { // fs-direct: an earlier edition's folder, never written again
          await fs.copyFile(path.join(old, "layout.jsonl"), out); // fs-direct: an earlier edition's folder, never written again
          done += pages.length;
        } else {
          const start = done;
          await this.runLayout({ python: tool.python, model: tool.model }, file, out, ctx, (d) => {
            done = start + d;
            report();
          });
        }
        regions = new Map();
        for (const line of (await readReplaced(out, "utf8")).split("\n")) {
          if (!line.trim()) continue;
          const pg = JSON.parse(line) as { page: number; regions: Region[] };
          regions.set(pg.page, pg.regions);
        }
      }
      report();

      // 3. Figures and tables, cut out of their page and cleaned.
      const chosen = regions ? chooseFigures([...regions].map(([page, rs]) => ({ page, regions: rs }))) : [];
      total += chosen.length - pages.length;
      const figures: EditionManifest["figures"] = [];
      const count = new Map<number, number>();
      const key = (f: { page: number; box: unknown }) => `${f.page}|${JSON.stringify(f.box)}`;
      const earlier = new Map<string, { file: string; cleaned: Cleaned }>();
      if (old && oldManifest && oldManifest.layout.model === model)
        for (const f of oldManifest.figures) earlier.set(key(f), { file: path.join(old, f.file), cleaned: f.cleaned });
      for (const f of chosen) {
        if (ctx.signal.aborted) throw new Error("Cancelled");
        const k = (count.get(f.page) ?? 0) + 1;
        count.set(f.page, k);
        const name = `figures/p${String(f.page).padStart(4, "0")}-${k}.jpg`;
        // A figure cut out before from the same box of the same page is taken over as it is.
        const prior = earlier.get(key(f));
        let cleaned: Cleaned;
        if (prior && fsSync.existsSync(prior.file)) { // fs-direct: an earlier edition's figure, never written again
          await fs.copyFile(prior.file, path.join(work, name)); // fs-direct: an earlier edition's figure, never written again
          cleaned = prior.cleaned;
        } else {
          const png = await renderToBytes(file, f.page, figureDpi, padded(f.box), ctx.signal);
          cleaned = await cleanFigure(png, path.join(work, name), ctx.signal);
        }
        figures.push({ ...f, file: name, cleaned });
        done++;
        report();
      }

      // 4. The Markdown. Where the text in use is the earlier app's copy of the PDF's own text layer, which
      // has no line boxes, the same text as this engine read it, with its boxes, is used instead.
      let fromPdfText = 0;
      let readAnew = 0;
      const editionPages = pages.map((pg) => {
        // A garbled PDF is read from its pages as recognised in the languages chosen, whatever text is in use.
        const anew = garbled
          ? pg.layers.find((l) => l.layer === "ocr" && /^tesseract/u.test(l.engine) && (l.languages ?? []).join("+") === languages.join("+") && l.readable)
          : undefined;
        if (anew) readAnew++;
        if (anew) return { page: pg.page, text: anew.text, readable: true, lines: anew.lines, regions: regions?.get(pg.page), textFrom: "recognised" as const };
        const use = pg.layers.find((l) => l.layer === pg.inUse);
        const own = pg.layers.find((l) => l.layer === "extracted");
        if (use && earlierPdfText.test(use.engine) && own?.readable && own.lines?.length) {
          fromPdfText++;
          return { page: pg.page, text: own.text, readable: true, lines: own.lines, regions: regions?.get(pg.page), textFrom: "pdf" as const };
        }
        // The PDF's own text layer as this engine read it; a recognition or a correction is not the words set.
        const textFrom = pg.inUse === "extracted" && use && !earlierPdfText.test(use.engine) ? ("pdf" as const) : ("recognised" as const);
        return { page: pg.page, text: pg.text, readable: pg.readable, lines: pg.lines, regions: regions?.get(pg.page), textFrom };
      });
      const result = buildEdition({
        pages: editionPages,
        figures,
        pageOffset: asset.pageOffset,
      });
      const manifest: EditionManifest = {
        editionVersion,
        builtAt: Date.now(),
        file: { name: asset.name, version: asset.version },
        layout: { model, dpi: layoutDpi },
        recognised,
        garbled,
        fromPdfText,
        script: result.script,
        doubts: garbled
          ? [readAnew ? `the PDF's own text is garbled (${garbled}); ${readAnew} pages are read as recognised in ${languages.join("+")}` : `the PDF's own text is garbled (${garbled})`, ...result.doubts]
          : result.doubts,
        stats: result.stats,
        pages: result.pages,
        figures,
      };
      await fs.writeFile(path.join(work, "edition.md"), result.markdown, { flag: "wx" });
      await fs.writeFile(path.join(work, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", { flag: "wx" });

      // 5. The new edition becomes the current one in one write; the one it replaces is removed.
      const pointerFile = path.join(base, "edition.json");
      const pointer: Pointer = { dir: path.basename(work), editionVersion, at: manifest.builtAt, markdown: digest(result.markdown) };
      await replaceChecked(pointerFile, JSON.stringify(pointer, null, 2) + "\n", await currentDigest(pointerFile));
      for (const d of await fs.readdir(base))
        if (d.startsWith("edition-") && d !== pointer.dir) await fs.rm(path.join(base, d), { recursive: true, force: true });
      this.events.emit({ type: "sources/changed", assetId: asset.id });
      done = total;
      report();
      return { pages: pages.length, figures: figures.length, recognised: recognised.pages.length, laidOut: result.stats.laidOut, doubts: manifest.doubts };
    } catch (e) {
      await fs.rm(work, { recursive: true, force: true });
      throw e;
    }
  }
}
