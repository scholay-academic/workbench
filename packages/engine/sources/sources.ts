/**
 * Sources (plan, 2.2): a work's pages, their text layers, the finder's index
 * of sections, paragraphs and regions, the slices a person or an assistant
 * made, and the two marks.
 *
 * Text layers are files in the library folder, `text/<version>/<layer>.jsonl`,
 * first line the layer's provenance, then one page per line. Corrections, made
 * slices and marks are records in the database. The page text in use, the
 * search keys and the finder's index are derived and rebuilt when the text
 * changes (G2).
 */
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { finderVersion, findSlices, type FinderStats, type OutlineEntry } from "../../core/finder.ts";
import { readability } from "../../core/readability.ts";
import { recordIncomplete } from "../../core/records.ts";
import { searchKey, snippet } from "../../core/search-key.ts";
import { tr } from "../../core/i18n.ts";
import {
  PageTextSchema,
  type Box,
  type LayerMeta,
  type Mark,
  type MarkTarget,
  type PageText,
  type Place,
  type Slice,
  type TextLayer,
} from "../../core/sources.ts";
import { OperationError } from "../errors.ts";
import { digest, replaceChecked, readReplaced } from "../kernel/files.ts";
import type { EventBus } from "../kernel/events.ts";
import type { Tasks } from "../kernel/tasks.ts";
import type { Library } from "../library/library.ts";
import type { Store } from "../store/store.ts";
import { extractPages, layoutVersion, ocrLanguages, ocrPage, pdfInfo, pdfOutline, renderToBytes, toolVersions } from "./tools.ts";

type LayerRecord = {
  id: string;
  assetId: string;
  version: string;
  layer: TextLayer;
  meta: LayerMeta & { pageCount?: number; outline?: OutlineEntry[]; layout?: number };
  file: string;
  pages: number[];
};

type Correction = {
  id: string;
  assetId: string;
  version: string;
  page: number;
  text: string;
  corrects: { layer: TextLayer | null; digest: string | null };
  by: "person" | "assistant";
  at: number;
};

/** One page as it is read now: the layer in use and the others beside it. */
export type PageView = {
  page: number;
  inUse: TextLayer | null;
  text: string;
  digest: string;
  readable: boolean;
  why?: string;
  lines?: PageText["lines"];
  layers: {
    layer: TextLayer;
    engine: string;
    languages?: string[];
    readable: boolean;
    why?: string;
    confidence?: number;
    text: string;
    /** Where each line of this layer sits, when the layer records it. */
    lines?: PageText["lines"];
    at: number;
  }[];
};

export type Who = "person" | "assistant";

const order: TextLayer[] = ["corrected", "ocr", "extracted"];

export class Sources {
  constructor(
    private readonly store: Store,
    private readonly library: Library,
    private readonly tasks: Tasks,
    private readonly events: EventBus,
  ) {
    tasks.register("extract", (p, ctx) => this.runExtract(p as any, ctx));
    tasks.register("ocr", (p, ctx) => this.runOcr(p as any, ctx));
  }

  // ── Files and layers ─────────────────────────────────────────────────

  private asset(assetId: string) {
    const asset = this.store.asset(assetId);
    if (!asset) throw new OperationError("not_found", tr("There is no such file"));
    return asset;
  }

  private async pdf(assetId: string) {
    const asset = this.asset(assetId);
    if (!/\.pdf$/i.test(asset.name)) throw new OperationError("refused", tr("Only a PDF has pages"));
    return { asset, file: await this.library.resolve(assetId) };
  }

  /** An image file is a source of one page with no text of its own: a photograph, a plan. */
  isImage(assetId: string) {
    return /\.(jpe?g|png|webp|tiff?|heic|gif|bmp)$/i.test(this.asset(assetId).name);
  }

  private layers(assetId: string, version: string) {
    return this.store
      .rows<LayerRecord>("layers", "WHERE asset_id = ? AND version = ? ORDER BY rowid", assetId, version);
  }

  private async readLayer(rec: LayerRecord): Promise<Map<number, PageText>> {
    const raw = await readReplaced(path.join(this.library.root, rec.file), "utf8");
    const out = new Map<number, PageText>();
    for (const line of raw.split("\n").slice(1)) {
      if (!line.trim()) continue;
      const p = PageTextSchema.parse(JSON.parse(line));
      out.set(p.page, p);
    }
    return out;
  }

  /**
   * Write a layer. Unreadable text is not kept, only why it failed (the
   * storage rule: the original file and the text in use are what is kept).
   */
  private async writeLayer(assetId: string, version: string, name: string, meta: LayerRecord["meta"], given: PageText[]) {
    const pages = given.map((p): PageText => {
      const r = readability(p.text);
      return r.readable ? p : { page: p.page, text: "", failed: r.why, ...(p.confidence !== undefined ? { confidence: p.confidence } : {}) };
    });
    const rel = path.join("text", version, name);
    const body = [JSON.stringify(meta), ...pages.map((p) => JSON.stringify(p))].join("\n") + "\n";
    await replaceChecked(path.join(this.library.root, rel), body, null);
    const rec: LayerRecord = { id: randomUUID(), assetId, version, layer: meta.layer, meta, file: rel, pages: pages.map((p) => p.page) };
    this.store.put("layers", { id: rec.id, asset_id: assetId, version }, rec);
    return rec;
  }

  /**
   * Bring in a text layer made elsewhere (the earlier app's OCR). It is kept
   * like any layer of its kind, with its provenance; unreadable pages keep
   * only why. Returns null when this file version already has such a layer.
   */
  async importLayer(assetId: string, pages: PageText[], meta: Omit<LayerMeta, "at"> & { at?: number; importedFrom: string }) {
    const asset = this.asset(assetId);
    if (this.layers(asset.id, asset.version).some((l) => (l.meta as any).importedFrom === meta.importedFrom)) return null;
    const count = await this.pageCount(assetId).catch(() => undefined);
    const rec = await this.writeLayer(asset.id, asset.version, `import-${randomUUID()}.jsonl`, { ...meta, at: meta.at ?? Date.now(), pageCount: count, layout: layoutVersion } as any, pages);
    await this.refresh(asset.id);
    return rec;
  }

  /** Store a slice made elsewhere, pinned to the page texts as they read now. */
  async importSlice(slice: Omit<Slice, "pageDigests" | "boxes"> & { boxes?: Slice["boxes"] }) {
    const pages = await this.pages(slice.assetId);
    const pageDigests: Record<string, string> = {};
    for (let n = slice.start.page; n <= slice.end.page; n++) {
      const p = pages.find((x) => x.page === n);
      if (p) pageDigests[String(n)] = p.digest;
    }
    const full: Slice = { ...slice, pageDigests, boxes: slice.boxes ?? (slice.region ? [{ page: slice.region.page, box: slice.region.box }] : undefined) };
    this.store.put("slices", { id: full.id, asset_id: full.assetId }, full);
    return full;
  }

  /** Record a mark carried over from the earlier app, against what it marks now. */
  async importMark(kind: "checked" | "hidden", target: MarkTarget, at: number) {
    const m: Mark = { id: randomUUID(), kind, target, by: "person", at, ...(kind === "checked" ? { against: await this.current(target) } : {}) };
    this.store.put("marks", { id: m.id, target: this.targetKey(target) }, m);
    return m;
  }

  /**
   * Remove OCR runs nothing reads any more: every page a run covers is served
   * by a later run or a correction. Checks made on their text keep the digest
   * they were made against and say they no longer hold.
   */
  async pruneSuperseded(assetId: string) {
    const asset = this.asset(assetId);
    const recs = this.layers(asset.id, asset.version);
    const corrected = new Set(this.corrections(asset.id, asset.version).map((c) => c.page));
    let removed = 0;
    recs.forEach((rec, i) => {
      if (rec.layer !== "ocr") return;
      const later = recs.slice(i + 1).filter((r) => r.layer === "ocr");
      const superseded = rec.pages.every((p) => corrected.has(p) || later.some((r) => r.pages.includes(p)));
      if (!superseded) return;
      this.store.remove("layers", rec.id);
      void fs.rm(path.join(this.library.root, rec.file), { force: true });
      removed++;
    });
    return removed;
  }

  /** Queue extraction of a PDF's own text layer, once per file version. */
  queueExtract(assetId: string) {
    const asset = this.asset(assetId);
    if (!/\.pdf$/i.test(asset.name)) return null;
    return this.tasks.enqueue("extract", `extract:${layoutVersion}:${asset.version}`, { assetId, version: asset.version });
  }

  /** Every PDF without an extracted layer for its current version. */
  queueMissingExtractions() {
    let n = 0;
    for (const a of this.store.assets()) {
      if (!/\.pdf$/i.test(a.name) || a.missing) continue;
      if (this.layers(a.id, a.version).some((l) => l.layer === "extracted" && l.meta.layout === layoutVersion)) continue;
      this.queueExtract(a.id);
      n++;
    }
    return n;
  }

  private async runExtract(p: { assetId: string; version: string }, ctx: { signal: AbortSignal; progress: (d: number, t: number) => void }) {
    const { asset, file } = await this.pdf(p.assetId);
    if (asset.version !== p.version) throw new Error("The file has changed since the task was queued");
    const before = this.layers(asset.id, asset.version).filter((l) => l.layer === "extracted");
    if (before.some((l) => l.meta.layout === layoutVersion)) return { pages: 0, skipped: true };
    const info = await pdfInfo(file, ctx.signal);
    const pages = await extractPages(file, ctx.signal, (n, of) => ctx.progress(n, of));
    const outline = await pdfOutline(file, ctx.signal);
    const tools = await toolVersions();
    await this.writeLayer(asset.id, asset.version, `extracted-${layoutVersion}.jsonl`, {
      layer: "extracted",
      engine: `poppler ${tools.poppler}`.trim(),
      at: Date.now(),
      pageCount: info.pages,
      outline,
      layout: layoutVersion,
    }, pages);
    // A text layer read by an older layout rebuild is replaced: it can always be read again from the original.
    for (const old of before) {
      this.store.remove("layers", old.id);
      await fs.rm(path.join(this.library.root, old.file), { force: true });
    }
    await this.refresh(asset.id);
    const readable = pages.filter((pg) => readability(pg.text).readable).length;
    return { pages: pages.length, readable };
  }

  /** Queue OCR of some or all pages, in the chosen languages. */
  async queueOcr(assetId: string, languages: string[], pages?: number[], dpi = 300) {
    const { asset } = await this.pdf(assetId);
    const installed = await ocrLanguages();
    const missing = languages.filter((l) => !installed.includes(l));
    if (!languages.length) throw new OperationError("invalid_input", tr("Choose at least one language"));
    if (missing.length)
      throw new OperationError("invalid_input", tr("These OCR languages are not installed: {languages}"), { languages: missing });
    const list = pages?.length ? [...new Set(pages)].sort((a, b) => a - b) : undefined;
    const key = `ocr:${asset.version}:${languages.join("+")}:${dpi}:${list ? list.join(",") : "all"}`;
    return this.tasks.enqueue("ocr", key, { assetId, version: asset.version, languages, pages: list, dpi });
  }

  private async runOcr(
    p: { assetId: string; version: string; languages: string[]; pages?: number[]; dpi: number },
    ctx: { signal: AbortSignal; progress: (d: number, t: number) => void },
  ) {
    const { asset } = await this.pdf(p.assetId);
    if (asset.version !== p.version) throw new Error("The file has changed since the task was queued");
    return this.recognise(p.assetId, p.languages, p.pages, p.dpi, ctx);
  }

  /**
   * Recognise pages now, inside a task that is already running, and keep
   * them as an OCR layer of the current file version. All pages when none are named.
   */
  async recognise(
    assetId: string,
    languages: string[],
    pages: number[] | undefined,
    dpi: number,
    ctx: { signal: AbortSignal; progress: (d: number, t: number) => void },
  ) {
    const { asset, file } = await this.pdf(assetId);
    const info = await pdfInfo(file, ctx.signal);
    const wanted = (pages ?? Array.from({ length: info.pages }, (_, i) => i + 1)).filter((n) => n >= 1 && n <= info.pages);
    const done: PageText[] = [];
    for (const [i, n] of wanted.entries()) {
      if (ctx.signal.aborted) throw new Error("Cancelled");
      done.push(await ocrPage(file, n, languages, dpi, ctx.signal));
      ctx.progress(i + 1, wanted.length);
    }
    const tools = await toolVersions();
    await this.writeLayer(asset.id, asset.version, `ocr-${randomUUID()}.jsonl`, {
      layer: "ocr",
      engine: `tesseract ${tools.tesseract}`.trim(),
      languages,
      dpi,
      at: Date.now(),
      pageCount: info.pages,
      layout: layoutVersion,
    }, done);
    const pruned = await this.pruneSuperseded(asset.id);
    await this.refresh(asset.id);
    return { pages: done.length, readable: done.filter((pg) => readability(pg.text).readable).length, pruned };
  }

  // ── Pages ────────────────────────────────────────────────────────────

  private corrections(assetId: string, version: string) {
    return this.store.rows<Correction>("corrections", "WHERE asset_id = ? AND version = ? ORDER BY rowid", assetId, version);
  }

  async pageCount(assetId: string) {
    if (this.isImage(assetId)) return 1;
    const asset = this.asset(assetId);
    const known = this.layers(asset.id, asset.version).find((l) => l.meta.pageCount)?.meta.pageCount;
    if (known) return known;
    const { file } = await this.pdf(assetId);
    return (await pdfInfo(file)).pages;
  }

  private cache = new Map<string, { signature: string; pages: PageView[] }>();

  /** Every page of the current file version as it is read now: the best readable layer, page by page. */
  async pages(assetId: string): Promise<PageView[]> {
    const asset = this.asset(assetId);
    // Layers in the order they were made, not the order they were recorded: an imported earlier OCR is older than this engine's.
    const recs = this.layers(asset.id, asset.version).sort((a, b) => a.meta.at - b.meta.at);
    const signature = [asset.version, ...recs.map((r) => r.id), this.corrections(asset.id, asset.version).length].join("|");
    const hit = this.cache.get(assetId);
    if (hit?.signature === signature) return hit.pages;
    const pages = await this.readPages(assetId, recs);
    this.cache.set(assetId, { signature, pages });
    return pages;
  }

  private async readPages(assetId: string, recs: LayerRecord[]): Promise<PageView[]> {
    const asset = this.asset(assetId);
    const count = await this.pageCount(assetId);
    const loaded = await Promise.all(recs.map(async (r) => ({ rec: r, pages: await this.readLayer(r) })));
    const corrections = this.corrections(asset.id, asset.version);
    const out: PageView[] = [];
    for (let n = 1; n <= count; n++) {
      const layers: PageView["layers"] = [];
      const lineBoxes: Partial<Record<TextLayer, PageText["lines"]>> = {};
      // The latest correction; the latest OCR run that covers the page; the extracted text.
      const corr = corrections.filter((c) => c.page === n).at(-1);
      if (corr) {
        const r = readability(corr.text);
        layers.push({ layer: "corrected", engine: corr.by, readable: r.readable, why: r.readable ? undefined : r.why, text: corr.text, at: corr.at });
      }
      for (const kind of ["ocr", "extracted"] as const) {
        const hit = loaded.filter((l) => l.rec.layer === kind && l.pages.has(n)).at(-1);
        if (!hit) continue;
        const pg = hit.pages.get(n)!;
        const r = pg.failed ? ({ readable: false, why: pg.failed } as const) : readability(pg.text);
        layers.push({
          layer: kind,
          engine: hit.rec.meta.engine,
          languages: hit.rec.meta.languages,
          readable: r.readable,
          why: r.readable ? undefined : (r as { why: string }).why,
          confidence: pg.confidence,
          text: pg.text,
          lines: pg.lines,
          at: hit.rec.meta.at,
        });
        lineBoxes[kind] = pg.lines;
      }
      layers.sort((a, b) => order.indexOf(a.layer) - order.indexOf(b.layer));
      const use = layers.find((l) => l.readable);
      out.push({
        page: n,
        inUse: use?.layer ?? null,
        text: use?.text ?? "",
        digest: digest(use?.text ?? ""),
        readable: !!use,
        why: use ? undefined : (layers[0]?.why ?? "no text"),
        lines: use ? lineBoxes[use.layer] : undefined,
        layers,
      });
    }
    return out;
  }

  async page(assetId: string, n: number) {
    const all = await this.pages(assetId);
    const p = all.find((x) => x.page === n);
    if (!p) throw new OperationError("not_found", tr("There is no such page"));
    return p;
  }

  /** A person's or an assistant's corrected text for one page, made against the text in use. */
  async correctPage(assetId: string, n: number, text: string, basedOn: string, by: Who) {
    const asset = this.asset(assetId);
    const now = await this.page(assetId, n);
    if (now.digest !== basedOn) throw new OperationError("conflict", tr("The page text has changed since it was opened"));
    const c: Correction = {
      id: randomUUID(),
      assetId,
      version: asset.version,
      page: n,
      text,
      corrects: { layer: now.inUse, digest: now.inUse ? now.digest : null },
      by,
      at: Date.now(),
    };
    this.store.put("corrections", { id: c.id, asset_id: assetId, version: asset.version, page: n }, c);
    await this.pruneSuperseded(assetId);
    await this.refresh(assetId);
    return this.page(assetId, n);
  }

  /** Render a page image, cached by file version and resolution, and return it as a data URL. */
  private renders = new Map<string, Buffer>();

  /**
   * A page, or a box on it, as an image. Rendered from the PDF on request and
   * kept only in memory for a while: no page or crop is stored as a file.
   */
  async pageImage(assetId: string, n: number, dpi = 110, box?: Box) {
    if (this.isImage(assetId)) {
      const p = await this.library.preview(assetId, 1600);
      return { dataUrl: p.dataUrl, width: 0, height: 0 };
    }
    const { asset, file } = await this.pdf(assetId);
    const key = `${asset.version}|${n}|${dpi}|${box ? JSON.stringify(box) : ""}`;
    let bytes = this.renders.get(key);
    if (!bytes) {
      bytes = await renderToBytes(file, n, dpi, box);
      this.renders.set(key, bytes);
      while (this.renders.size > 24) this.renders.delete(this.renders.keys().next().value!);
    }
    const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
    return { dataUrl: `data:image/png;base64,${bytes.toString("base64")}`, width, height };
  }

  /** The image of a made slice's place: its region, or the boxes of its lines on its first page. */
  async sliceImage(id: string, dpi = 150) {
    const s = this.slice(id);
    const place = s.boxes?.[0];
    if (!place) throw new OperationError("refused", tr("This slice has no place on a page image"));
    const onPage = s.boxes!.filter((b) => b.page === place.page).map((b) => b.box);
    const x0 = Math.min(...onPage.map((b) => b.x)), y0 = Math.min(...onPage.map((b) => b.y));
    const x1 = Math.max(...onPage.map((b) => b.x + b.w)), y1 = Math.max(...onPage.map((b) => b.y + b.h));
    const pad = 0.01;
    const box = { x: Math.max(0, x0 - pad), y: Math.max(0, y0 - pad), w: Math.min(1, x1 - x0 + 2 * pad), h: Math.min(1, y1 - y0 + 2 * pad) };
    return { page: place.page, ...(await this.pageImage(s.assetId, place.page, dpi, box)) };
  }

  /** Where a span of the text in use sits on each page, from the line boxes of the layer it was read from. */
  private placeOf(pages: PageView[], start: Place, end: Place) {
    const out: { page: number; box: Box }[] = [];
    for (let n = start.page; n <= end.page; n++) {
      const p = pages.find((x) => x.page === n);
      if (!p?.lines) continue;
      const from = n === start.page ? start.offset : 0;
      const to = n === end.page ? end.offset : Number.MAX_SAFE_INTEGER;
      for (const l of p.lines) if (l.end > from && l.start < to) out.push({ page: n, box: l.box });
    }
    return out;
  }

  // ── The derived index ────────────────────────────────────────────────

  /** Rebuild what is derived from the text: the search rows and the finder's index. */
  async refresh(assetId: string) {
    const asset = this.asset(assetId);
    const pages = await this.pages(assetId);
    this.store.transaction(() => {
      this.store.db.prepare("DELETE FROM page_text WHERE asset_id = ?").run(assetId);
      const ins = this.store.db.prepare(
        "INSERT INTO page_text(asset_id, page, version, layer, readable, digest, key) VALUES (?, ?, ?, ?, ?, ?, ?)",
      );
      for (const p of pages)
        ins.run(assetId, p.page, asset.version, p.inUse ?? "", p.readable ? 1 : 0, p.digest, p.readable ? searchKey(p.text).key : "");
    });
    await this.found(assetId, true);
    this.events.emit({ type: "sources/changed", assetId });
  }

  /** The finder's index for the current text, rebuilt when the text has changed. */
  async found(assetId: string, rebuild = false): Promise<{ slices: Slice[]; stats: FinderStats }> {
    const asset = this.asset(assetId);
    const pages = await this.pages(assetId);
    const signature = digest(`finder ${finderVersion}|` + pages.map((p) => `${p.page}:${p.readable ? p.digest : "-"}`).join("|"));
    if (!rebuild) {
      const row = this.store.db
        .prepare("SELECT signature, data FROM found WHERE asset_id = ? AND version = ?")
        .get(assetId, asset.version) as { signature: string; data: string } | undefined;
      if (row?.signature === signature) return JSON.parse(row.data);
    }
    const outline = this.layers(asset.id, asset.version).filter((l) => l.layer === "extracted").at(-1)?.meta.outline;
    const result = findSlices({
      itemId: asset.itemId,
      assetId,
      version: asset.version,
      pages: pages.map((p) => ({ page: p.page, text: p.text, readable: p.readable })),
      outline,
      pageDigests: Object.fromEntries(pages.map((p) => [String(p.page), p.digest])),
    });
    this.store.db
      .prepare("INSERT OR REPLACE INTO found(asset_id, version, signature, data) VALUES (?, ?, ?, ?)")
      .run(assetId, asset.version, signature, JSON.stringify(result));
    return result;
  }

  // ── Slices ───────────────────────────────────────────────────────────

  made(assetId: string) {
    return this.store.rows<Slice>("slices", "WHERE asset_id = ?", assetId);
  }

  private slice(id: string) {
    const s = this.store.row<Slice>("slices", id);
    if (!s) throw new OperationError("not_found", tr("There is no such slice"));
    return s;
  }

  /** The text between two places, from the pages as read now. */
  private cut(pages: PageView[], start: Place, end: Place) {
    const parts: string[] = [];
    for (let n = start.page; n <= end.page; n++) {
      const p = pages.find((x) => x.page === n);
      if (!p) throw new OperationError("invalid_input", tr("There is no such page"));
      const from = n === start.page ? start.offset : 0;
      const to = n === end.page ? end.offset : p.text.length;
      if (from < 0 || to > p.text.length || from > to)
        throw new OperationError("invalid_input", tr("The place is outside the page text"));
      parts.push(p.text.slice(from, to));
    }
    return parts.join("\n").replace(/[ \t]*\n[ \t]*/gu, "\n").trim();
  }

  /**
   * Make a slice a record: from a found slice, from a range of the text, or a
   * region of a page image. It is pinned to the file version and to the page
   * texts it was cut from.
   */
  async makeSlice(
    input: {
      assetId: string;
      foundId?: string;
      level?: Slice["level"];
      start?: Place;
      end?: Place;
      region?: { page: number; box: Box };
      note?: string;
    },
    by: Who,
  ) {
    const asset = this.asset(input.assetId);
    const pages = await this.pages(input.assetId);
    const now = Date.now();
    let base: Slice;
    if (input.foundId) {
      const existing = this.made(input.assetId).find((s) => s.foundFrom === input.foundId && s.version === asset.version);
      if (existing) return existing;
      const f = (await this.found(input.assetId)).slices.find((s) => s.id === input.foundId);
      if (!f) throw new OperationError("not_found", tr("The finder no longer has that slice; the text has changed"));
      base = { ...f, text: f.level === "section" ? f.title ?? "" : f.text, foundFrom: f.id };
    } else if (input.region) {
      const p = pages.find((x) => x.page === input.region!.page);
      if (!p) throw new OperationError("invalid_input", tr("There is no such page"));
      base = {
        id: "",
        itemId: asset.itemId,
        assetId: asset.id,
        version: asset.version,
        level: "region",
        start: { page: p.page, offset: 0 },
        end: { page: p.page, offset: 0 },
        region: input.region,
        text: "",
        pageDigests: { [String(p.page)]: p.digest },
        maker: "finder",
        createdAt: now,
        updatedAt: now,
      };
    } else {
      if (!input.start || !input.end) throw new OperationError("invalid_input", tr("Give a found slice, a range or a region"));
      const text = this.cut(pages, input.start, input.end);
      const digests: Record<string, string> = {};
      for (let n = input.start.page; n <= input.end.page; n++) digests[String(n)] = pages.find((x) => x.page === n)!.digest;
      base = {
        id: "",
        itemId: asset.itemId,
        assetId: asset.id,
        version: asset.version,
        level: input.level ?? "paragraph",
        start: input.start,
        end: input.end,
        text,
        pageDigests: digests,
        maker: "finder",
        createdAt: now,
        updatedAt: now,
      };
    }
    const slice: Slice = {
      ...base,
      // Where it is on the PDF's pages: this, with the page number, is how it is found again.
      boxes: base.region ? [{ page: base.region.page, box: base.region.box }] : this.placeOf(pages, base.start, base.end),
      id: randomUUID(),
      maker: by,
      note: input.note ?? base.note,
      basis: undefined,
      createdAt: now,
      updatedAt: now,
    };
    this.store.put("slices", { id: slice.id, asset_id: slice.assetId }, slice);
    this.events.emit({ type: "sources/changed", assetId: slice.assetId });
    return slice;
  }

  /** Change a made slice's bounds or region. Its check, if any, no longer matches and says so. */
  async adjustSlice(id: string, change: { start?: Place; end?: Place; region?: { page: number; box: Box } }) {
    const s = this.slice(id);
    const asset = this.asset(s.assetId);
    if (asset.version !== s.version)
      throw new OperationError("refused", tr("The file has changed since this slice was made; make it again on the new version"));
    const pages = await this.pages(s.assetId);
    const start = change.start ?? s.start, end = change.end ?? s.end;
    const region = change.region ?? s.region;
    const next: Slice = {
      ...s,
      start,
      end,
      region,
      boxes: s.level === "region" && region ? [{ page: region.page, box: region.box }] : this.placeOf(pages, start, end),
      updatedAt: Date.now(),
    };
    if (s.level !== "region" || change.start || change.end) {
      next.text = s.level === "section" ? s.text : this.cut(pages, start, end);
      next.pageDigests = {};
      for (let n = start.page; n <= end.page; n++) next.pageDigests[String(n)] = pages.find((x) => x.page === n)!.digest;
    }
    this.store.put("slices", { id: next.id, asset_id: next.assetId }, next);
    this.events.emit({ type: "sources/changed", assetId: next.assetId });
    return next;
  }

  noteSlice(id: string, note: string) {
    const s = { ...this.slice(id), note, updatedAt: Date.now() };
    this.store.put("slices", { id: s.id, asset_id: s.assetId }, s);
    this.events.emit({ type: "sources/changed", assetId: s.assetId });
    return s;
  }

  translateSlice(id: string, text: string, by: "person" | "assistant" | "machine", engine?: string) {
    const s: Slice = { ...this.slice(id), translation: { text, by, ...(engine ? { engine } : {}) }, updatedAt: Date.now() };
    this.store.put("slices", { id: s.id, asset_id: s.assetId }, s);
    this.events.emit({ type: "sources/changed", assetId: s.assetId });
    return s;
  }

  /** Whether a made slice still stands on the file version and page texts it was cut from. */
  async sliceCurrent(s: Slice, pages?: PageView[]) {
    const asset = this.store.asset(s.assetId);
    if (!asset || asset.version !== s.version) return false;
    // A region stands on the page image, which only a new file version changes.
    if (s.level === "region") return true;
    const ps = pages ?? (await this.pages(s.assetId));
    return Object.entries(s.pageDigests).every(([n, d]) => ps.find((p) => p.page === Number(n))?.digest === d);
  }

  // ── Marks ────────────────────────────────────────────────────────────

  private targetKey(t: MarkTarget) {
    switch (t.kind) {
      case "pageText":
        return `pageText:${t.assetId}:${t.page}`;
      case "slice":
      case "translation":
        return `${t.kind}:${t.sliceId}`;
      case "metadata":
        return `metadata:${t.itemId}:${t.field}`;
      case "link":
        return `link:${t.linkId}`;
    }
  }

  marksOn(t: MarkTarget) {
    return this.store.rows<Mark>("marks", "WHERE target = ? ORDER BY rowid", this.targetKey(t));
  }

  marksOf(assetId: string) {
    const ids = new Set(this.made(assetId).map((s) => s.id));
    return this.store
      .rows<Mark>("marks", "WHERE target LIKE ? OR target LIKE 'slice:%' OR target LIKE 'translation:%'", `pageText:${assetId}:%`)
      .filter((m) => m.target.kind === "pageText" || ("sliceId" in m.target && ids.has(m.target.sliceId)));
  }

  /** What a check of this target is made against now. */
  private async current(t: MarkTarget): Promise<{ fileVersion?: string; textDigest: string }> {
    if (t.kind === "pageText") {
      const asset = this.asset(t.assetId);
      const p = await this.page(t.assetId, t.page);
      if (!p.readable) throw new OperationError("refused", tr("This page has no readable text to check"));
      return { fileVersion: asset.version, textDigest: p.digest };
    }
    if (t.kind === "slice" || t.kind === "translation") {
      const s = this.slice(t.sliceId);
      if (!(await this.sliceCurrent(s)))
        throw new OperationError("refused", tr("The text has changed since this slice was made; adjust it first"));
      if (t.kind === "translation" && !s.translation) throw new OperationError("refused", tr("This slice has no translation"));
      const text = t.kind === "slice" ? `${s.text}|${JSON.stringify(s.region ?? null)}` : s.translation!.text;
      return { fileVersion: s.version, textDigest: digest(text) };
    }
    if (t.kind === "metadata") {
      const item = this.store.item(t.itemId);
      if (!item) throw new OperationError("not_found", tr("There is no such record"));
      const value = t.field.startsWith("metadata.") ? item.metadata[t.field.slice(9)] : (item as any)[t.field];
      return { textDigest: digest(JSON.stringify(value ?? null)) };
    }
    throw new OperationError("invalid_input", tr("Only pages, slices, translations and fields are checked"));
  }

  /** A person's check. Only the interface reaches this; the catalogue gives no agent an operation that records one (G4). */
  async check(t: MarkTarget) {
    const against = await this.current(t);
    const m: Mark = { id: randomUUID(), kind: "checked", target: t, against, by: "person", at: Date.now() };
    this.store.put("marks", { id: m.id, target: this.targetKey(t) }, m);
    this.emitFor(t);
    return m;
  }

  /** Whether a check still holds: the file version and the text are what it was made against. */
  async holds(m: Mark) {
    if (m.kind !== "checked" || !m.against) return false;
    try {
      const now = await this.current(m.target);
      return now.textDigest === m.against.textDigest && now.fileVersion === m.against.fileVersion;
    } catch {
      return false;
    }
  }

  hide(t: MarkTarget) {
    const existing = this.marksOn(t).find((m) => m.kind === "hidden");
    if (existing) return existing;
    const m: Mark = { id: randomUUID(), kind: "hidden", target: t, by: "person", at: Date.now() };
    this.store.put("marks", { id: m.id, target: this.targetKey(t) }, m);
    this.emitFor(t);
    return m;
  }

  /** Take a mark back. Returns the mark, so the caller can offer undo. */
  removeMark(id: string) {
    const m = this.store.row<Mark>("marks", id);
    if (!m) throw new OperationError("not_found", tr("There is no such mark"));
    this.store.remove("marks", id);
    this.emitFor(m.target);
    return m;
  }

  restoreMark(m: Mark) {
    this.store.put("marks", { id: m.id, target: this.targetKey(m.target) }, m);
    this.emitFor(m.target);
  }

  private emitFor(t: MarkTarget) {
    if (t.kind === "pageText") this.events.emit({ type: "sources/changed", assetId: t.assetId });
    else if (t.kind === "slice" || t.kind === "translation") {
      const s = this.store.row<Slice>("slices", t.sliceId);
      if (s) this.events.emit({ type: "sources/changed", assetId: s.assetId });
    } else this.events.emit({ type: "library/changed" });
  }

  // ── Reading a source ─────────────────────────────────────────────────

  /** One page with everything on it: its text layers, the found and made slices that touch it, and their marks (a made slice's checks, and its hidden mark or null). */
  async pageDetail(assetId: string, n: number) {
    const pages = await this.pages(assetId);
    const p = pages.find((x) => x.page === n);
    if (!p) throw new OperationError("not_found", tr("There is no such page"));
    const touches = (s: Slice) => s.start.page <= n && s.end.page >= n;
    const found = (await this.found(assetId)).slices.filter((s) => touches(s) && s.level !== "section");
    const made = [];
    for (const s of this.made(assetId).filter(touches)) {
      const marks = this.marksOn({ kind: "slice", sliceId: s.id });
      const checks = [];
      for (const m of marks.filter((x) => x.kind === "checked")) checks.push({ ...m, holds: await this.holds(m) });
      made.push({ ...s, current: await this.sliceCurrent(s, pages), checks, hidden: marks.find((m) => m.kind === "hidden") ?? null });
    }
    const pageChecks = [];
    for (const m of this.marksOn({ kind: "pageText", assetId, page: n }).filter((x) => x.kind === "checked"))
      pageChecks.push({ ...m, holds: await this.holds(m) });
    return { page: p, count: pages.length, found, made, checks: pageChecks };
  }

  /** The source at a glance: pages, how they read, the outline, and what has been made and checked. */
  async overview(assetId: string) {
    const asset = this.asset(assetId);
    const pages = await this.pages(assetId);
    const { slices, stats } = await this.found(assetId);
    const tasks = this.tasks
      .list()
      .filter((t) => (t.params as any).assetId === assetId)
      .slice(-5);
    const made = this.made(assetId);
    const marks = this.marksOf(assetId);
    let holding = 0;
    for (const m of marks.filter((x) => x.kind === "checked")) if (await this.holds(m)) holding++;
    const item = this.store.item(asset.itemId);
    return {
      assetId,
      itemId: asset.itemId,
      name: asset.name,
      title: item?.title ?? "",
      incomplete: item ? recordIncomplete(item, asset.name) : true,
      version: asset.version,
      pages: pages.map((p) => ({ page: p.page, inUse: p.inUse, readable: p.readable, why: p.why })),
      outline: slices.filter((s) => s.level === "section").map((s) => ({ id: s.id, title: s.title ?? "", depth: s.depth ?? 1, page: s.start.page, endPage: s.end.page, basis: s.basis })),
      stats,
      made: made.length,
      checks: marks.filter((m) => m.kind === "checked").length,
      checksHolding: holding,
      tasks,
    };
  }

  /** Search the text in use, readable pages only: one hit per file, with the first page and a snippet. */
  async search(query: string, limit = 50) {
    const needle = searchKey(query).key;
    if (!needle) return [];
    const rows = this.store.db
      .prepare("SELECT asset_id, page FROM page_text WHERE readable = 1 AND instr(key, ?) > 0 ORDER BY asset_id, page")
      .all(needle) as { asset_id: string; page: number }[];
    const byAsset = new Map<string, number[]>();
    for (const r of rows) byAsset.set(r.asset_id, [...(byAsset.get(r.asset_id) ?? []), r.page]);
    const hits = [];
    for (const [assetId, pagesHit] of [...byAsset].slice(0, limit)) {
      const asset = this.store.asset(assetId);
      if (!asset) continue;
      const p = await this.page(assetId, pagesHit[0]);
      hits.push({ itemId: asset.itemId, assetId, page: pagesHit[0], pages: pagesHit.length, snippet: snippet(p.text, query) });
    }
    return hits;
  }

  languages() {
    return ocrLanguages();
  }
}
