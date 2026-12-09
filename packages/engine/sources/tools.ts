/**
 * The local tools sources are read with: Poppler for page counts, text,
 * bookmarks and page images; Tesseract for OCR. Each is called as a program,
 * never through a shell, and stops when its task is cancelled.
 */
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Box, PageText } from "../../core/sources.ts";
import type { OutlineEntry } from "../../core/finder.ts";

const searchPath = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"];
let resolved: Record<string, string> = {};
async function which(name: string) {
  if (resolved[name]) return resolved[name];
  for (const dir of [...(process.env.PATH ?? "").split(":"), ...searchPath]) {
    const p = path.join(dir, name);
    try {
      await fs.access(p, fs.constants.X_OK);
      return (resolved[name] = p);
    } catch {
      // try the next folder
    }
  }
  throw new Error(`${name} is not installed`);
}

export function run(name: string, args: string[], signal?: AbortSignal, maxBuffer = 256 * 1024 * 1024) {
  return which(name).then(
    (bin) =>
      new Promise<string>((resolve, reject) => {
        execFile(bin, args, { signal, maxBuffer, encoding: "utf8" }, (err, stdout, stderr) => {
          if (err) reject(new Error(`${name}: ${stderr?.trim() || err.message}`));
          else resolve(stdout);
        });
      }),
  );
}

export async function toolVersions() {
  const out: Record<string, string> = {};
  try {
    out.poppler = (await run("pdfinfo", ["-v"]).catch((e) => String(e.message))).match(/\d+\.\d+\.\d+/)?.[0] ?? "";
  } catch {
    out.poppler = "";
  }
  try {
    out.tesseract = (await run("tesseract", ["--version"])).match(/tesseract\s+(\S+)/)?.[1] ?? "";
  } catch {
    out.tesseract = "";
  }
  return out;
}

export async function pdfInfo(file: string, signal?: AbortSignal) {
  const out = await run("pdfinfo", [file], signal);
  const pages = Number(/^Pages:\s+(\d+)/m.exec(out)?.[1] ?? 0);
  const size = /^Page size:\s+([\d.]+) x ([\d.]+)/m.exec(out);
  return { pages, width: Number(size?.[1] ?? 0), height: Number(size?.[2] ?? 0) };
}

/** The PDF's bookmarks, as a flat list with depths. Empty when it has none. */
export async function pdfOutline(file: string, signal?: AbortSignal): Promise<OutlineEntry[]> {
  const xml = await run("pdftohtml", ["-xml", "-i", "-stdout", "-q", "-l", "1", file], signal).catch(() => "");
  const at = xml.indexOf("<outline");
  if (at < 0) return [];
  const out: OutlineEntry[] = [];
  let depth = 0;
  const re = /<outline>|<\/outline>|<item page="(\d+)">([\s\S]*?)<\/item>/g;
  re.lastIndex = at;
  for (let m: RegExpExecArray | null; (m = re.exec(xml)); ) {
    if (m[0] === "<outline>") depth++;
    else if (m[0] === "</outline>") {
      depth--;
      if (depth === 0) break;
    } else out.push({ page: Number(m[1]), depth, title: decode(m[2].replace(/<[^>]+>/g, "")).trim() });
  }
  return out.filter((o) => o.title && o.page > 0);
}

const decode = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, "&");

/** Changes whenever the way a page's layout is rebuilt changes, so text is read again. */
export const layoutVersion = 15;

type Line = { x0: number; y0: number; x1: number; y1: number; words: string[]; xs?: number[] };

/** Join word texts: no space between two Han characters, none before a combining mark, a space otherwise. */
function joinWords(words: string[]) {
  let out = "";
  for (const w of words) {
    if (out && !(/\p{Script=Han}$/u.test(out) && /^\p{Script=Han}/u.test(w)) && !/^\p{M}/u.test(w)) out += " ";
    out += w;
  }
  return out;
}

/** A line of nothing but combining marks: Lao and Thai tone and vowel marks set above or below their line. */
const marksOnly = (l: Line) => l.words.every((w) => /^[\p{M}\s]+$/u.test(w));

/**
 * Put marks that a PDF placed as lines of their own back into the line they
 * belong to, each at its horizontal place among that line's words.
 */
function attachMarks(lines: Line[]): Line[] {
  const body = lines.filter((l) => !marksOnly(l));
  if (body.length === lines.length || !body.length) return lines;
  for (const m of lines.filter(marksOnly)) {
    const mid = (m.y0 + m.y1) / 2;
    const near = body
      .filter((b) => m.x1 >= b.x0 - 2 && m.x0 <= b.x1 + 2)
      .sort((a, b) => Math.abs((a.y0 + a.y1) / 2 - mid) - Math.abs((b.y0 + b.y1) / 2 - mid))[0];
    if (!near || Math.abs((near.y0 + near.y1) / 2 - mid) > (near.y1 - near.y0) * 1.5) continue;
    const words = near.words.map((w, i) => ({ w, x: near.xs?.[i] ?? near.x0 + i }));
    m.words.forEach((w, i) => words.push({ w, x: (m.xs?.[i] ?? m.x0) + 0.01 }));
    words.sort((a, b) => a.x - b.x);
    near.words = words.map((x) => x.w);
    near.xs = words.map((x) => x.x);
  }
  return body;
}

/**
 * The left edges of the page's columns: an x where several lines start and
 * which the lines to its left do not cross. A first-line indent is crossed by
 * every other line of its column, so it is not taken for a column.
 */
function columnEdges(lines: Line[], width: number) {
  // About 4 points on a letter page, whatever unit the coordinates are in.
  const tol = width * 0.006;
  const candidates: number[] = [];
  for (const x of lines.map((l) => l.x0).sort((a, b) => a - b)) {
    const n = lines.filter((l) => Math.abs(l.x0 - x) <= tol).length;
    // A column's margin starts a good share of the lines, not three by chance.
    if (n >= Math.max(3, lines.length * 0.1) && !candidates.some((e) => Math.abs(e - x) <= tol)) candidates.push(x);
  }
  candidates.sort((a, b) => a - b);
  const edges: number[] = [];
  for (const e of candidates) {
    if (!edges.length) {
      edges.push(e);
      continue;
    }
    const before = lines.filter((l) => l.x0 < e - tol);
    const crossing = before.filter((l) => l.x1 > e + tol).length;
    if (before.length && crossing / before.length < 0.2) edges.push(e);
  }
  return { edges, tol };
}

/**
 * Pieces a PDF set on the same baseline (justified words, a heading number
 * and its title) become one line, in left-to-right order; pieces further
 * apart than a column gap stay separate lines.
 */
function joinRows(lines: Line[], width: number): Line[][] {
  if (!lines.length) return [];
  const heights = lines.map((l) => l.y1 - l.y0).sort((a, b) => a - b);
  const h = heights[Math.floor(heights.length / 2)] || 10;
  const rows: Line[][] = [];
  for (const l of [...lines].sort((a, b) => (a.y0 + a.y1) / 2 - (b.y0 + b.y1) / 2)) {
    const mid = (l.y0 + l.y1) / 2;
    const row = rows.find((r) => Math.abs((r[0].y0 + r[0].y1) / 2 - mid) < h * 0.45);
    if (row) row.push(l);
    else rows.push([l]);
  }
  return rows.map((row) => {
    row.sort((a, b) => a.x0 - b.x0);
    const pieces: Line[] = [];
    for (const l of row) {
      const cur = pieces[pieces.length - 1];
      if (cur && l.x0 - cur.x1 < width * 0.012) mergeInto(cur, l);
      else pieces.push({ ...l, words: [...l.words], xs: l.xs ? [...l.xs] : l.words.map((_, i) => l.x0 + i) });
    }
    return pieces;
  });
}

function mergeInto(cur: Line, l: Line) {
  cur.words.push(...l.words);
  cur.xs = [...(cur.xs ?? []), ...(l.xs ?? l.words.map((_, i) => l.x0 + i))];
  cur.x1 = Math.max(cur.x1, l.x1);
  cur.y0 = Math.min(cur.y0, l.y0);
  cur.y1 = Math.max(cur.y1, l.y1);
}

/**
 * Rebuild a page's text from its lines: a line indented past the body's left
 * edge starts with spaces, and a gap wider than the usual line spacing
 * becomes a blank line, so the finder sees the page's paragraph marks.
 */
export function layoutText(given: Line[], width: number, height: number): Pick<PageText, "text" | "lines"> {
  // A page number alone in the top or bottom margin is not text of the page.
  const kept = given.filter(
    (l) => !(/^[\d\s\-–—()ivxlc]{1,8}$/iu.test(l.words.join(" ")) && (l.y1 < height * 0.08 || l.y0 > height * 0.9)),
  );
  const rowPieces = joinRows(attachMarks(kept), width);
  if (!rowPieces.length) return { text: "", lines: [] };
  // Columns are found from the pieces; then the pieces of one row in one column are one line.
  const { edges, tol } = columnEdges(rowPieces.flat(), width);
  const columnOf = (x: number) => Math.max(0, edges.findLastIndex((e) => e <= x + tol));
  const rows: Line[] = [];
  // What sits wholly in the left margin, well apart from the body (a journal's running head, a line number), is its own line.
  const inMargin = (a: Line, b: Line) => a.x1 < edges[0] - tol && b.x0 >= edges[0] - tol && b.x0 - a.x1 > width * 0.05;
  for (const row of rowPieces) {
    let cur: Line | null = null;
    for (const piece of row) {
      if (cur && columnOf(piece.x0) === columnOf(cur.x0) && !inMargin(cur, piece)) mergeInto(cur, piece);
      else rows.push((cur = piece));
    }
  }
  // Reading order: what sits in the top margin, then column by column, top to
  // bottom within each, then what sits in the bottom margin. Running heads and
  // feet stay at the page's ends, where they are recognised as such.
  const band = (l: Line) => (l.y1 < height * 0.1 ? 0 : l.y0 > height * 0.9 ? 2 : 1);
  const merged = rows
    .map((l) => ({ l, b: band(l), c: columnOf(l.x0) }))
    .sort((a, b) => a.b - b.b || (a.b === 1 ? a.c - b.c : 0) || a.l.y0 - b.l.y0 || a.l.x0 - b.l.x0)
    .map((x) => x.l);
  const heights = merged.map((l) => l.y1 - l.y0).sort((a, b) => a - b);
  const lineHeight = heights[Math.floor(heights.length / 2)] || 10;
  const gaps = merged.slice(1).map((l, i) => l.y0 - merged[i].y1).filter((g) => g > -lineHeight).sort((a, b) => a - b);
  const usualGap = gaps.length ? gaps[Math.floor(gaps.length / 2)] : lineHeight * 0.3;
  // Indents are measured from the margin of the line's own column.
  const lefts = merged.map((l) => l.x0).sort((a, b) => a - b);
  const fallback = lefts[Math.floor(lefts.length / 4)];
  const marginOf = (x: number) => [...edges].reverse().find((e) => e <= x + tol) ?? fallback;
  let text = "";
  const out: NonNullable<PageText["lines"]> = [];
  merged.forEach((l, i) => {
    const words = joinWords(l.words);
    const charWidth = Math.max(2, (l.x1 - l.x0) / Math.max(1, [...words].length));
    const indent = Math.max(0, Math.round((l.x0 - marginOf(l.x0)) / charWidth));
    if (i > 0) {
      const gap = l.y0 - merged[i - 1].y1;
      const newColumn = columnOf(l.x0) !== columnOf(merged[i - 1].x0);
      text += !newColumn && (gap > usualGap + lineHeight * 0.6 || gap < -lineHeight * 2) ? "\n\n" : "\n";
    }
    const pad = " ".repeat(Math.min(indent, 40));
    const start = text.length + pad.length;
    text += pad + words;
    const box: Box = {
      x: clamp(l.x0 / width),
      y: clamp(l.y0 / height),
      w: clamp((l.x1 - l.x0) / width),
      h: clamp((l.y1 - l.y0) / height),
    };
    out.push({ start, end: text.length, box });
  });
  return { text, lines: out };
}
/**
 * Whether a word's box [x0, y0, x1, y1] is a copy of another with the same text: on nearly the same
 * baseline and less than its own width along, or on a baseline shifted a little and a few widths along.
 * The same word written twice in a line is at least its width and a space apart, on the same baseline.
 */
function nearCopy(a: number[], b: number[]) {
  const h = Math.max(1, Math.min(a[3] - a[1], b[3] - b[1]));
  const w = Math.max(1, Math.min(a[2] - a[0], b[2] - b[0]));
  const dy = Math.abs(a[1] - b[1]), dx = Math.abs(a[0] - b[0]);
  if (dy >= h * 0.6) return false;
  // A copy set apart by a shifted baseline may drift further; words of one line share their baseline exactly.
  return dx < w * 0.8 || (dy > h * 0.08 && dx < w * 4);
}
const clamp = (v: number) => Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0));

/** The PDF's own text layer, page by page, with where each line sits. */
export async function extractPages(file: string, signal?: AbortSignal, onPage?: (n: number, of: number) => void) {
  const xml = await run("pdftotext", ["-bbox-layout", "-enc", "UTF-8", file, "-"], signal);
  const pages: PageText[] = [];
  const pageRe = /<page width="([\d.]+)" height="([\d.]+)">([\s\S]*?)<\/page>/g;
  const lineRe = /<line xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([\s\S]*?)<\/line>/g;
  const wordRe = /<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="([\d.]+)" yMax="([\d.]+)">([\s\S]*?)<\/word>/g;
  const total = (xml.match(/<page /g) ?? []).length;
  let n = 0;
  for (let pm: RegExpExecArray | null; (pm = pageRe.exec(xml)); ) {
    n++;
    const lines: Line[] = [];
    const seen = new Map<string, number[][]>();
    for (let lm: RegExpExecArray | null; (lm = lineRe.exec(pm[3])); ) {
      // Some PDFs draw their text twice, the copy a point or two off; reading both would interleave them.
      const ws = [...lm[5].matchAll(wordRe)].filter((w) => {
        const box = [1, 2, 3, 4].map((i) => Number(w[i]));
        const same = seen.get(w[5]) ?? [];
        if (same.some((o) => nearCopy(o, box))) return false;
        seen.set(w[5], [...same, box]);
        return true;
      });
      const words = ws.map((w) => decode(w[5]));
      const xs = ws.map((w) => Number(w[1]));
      if (words.length)
        lines.push({ x0: Number(lm[1]), y0: Number(lm[2]), x1: Number(lm[3]), y1: Number(lm[4]), words, xs });
    }
    pages.push({ page: n, ...layoutText(lines, Number(pm[1]), Number(pm[2])) });
    onPage?.(n, total);
  }
  // pdftotext omits nothing, but say so if a page went missing.
  if (n !== total) throw new Error(`Read ${n} of ${total} pages`);
  return pages;
}

/** Render one page as PNG; returns the file. */
export async function renderPage(file: string, page: number, dpi: number, out: string, signal?: AbortSignal) {
  await fs.mkdir(path.dirname(out), { recursive: true });
  const stem = out.replace(/\.png$/, "");
  await run("pdftoppm", ["-f", String(page), "-l", String(page), "-r", String(dpi), "-png", "-singlefile", file, stem], signal);
  return stem + ".png";
}

/**
 * Render a page, or a rectangle of it, to PNG bytes in memory. Nothing is
 * kept: the PDF, a page number and a box are enough to show any place again.
 */
export async function renderToBytes(file: string, page: number, dpi: number, box?: Box, signal?: AbortSignal) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-render-"));
  try {
    const args = ["-f", String(page), "-l", String(page), "-r", String(dpi), "-png", "-singlefile"];
    if (box) {
      const info = await pdfInfoPage(file, page, signal);
      const scale = dpi / 72;
      const W = info.width * scale, H = info.height * scale;
      args.push("-x", String(Math.floor(box.x * W)), "-y", String(Math.floor(box.y * H)), "-W", String(Math.max(1, Math.ceil(box.w * W))), "-H", String(Math.max(1, Math.ceil(box.h * H))));
    }
    await run("pdftoppm", [...args, file, path.join(dir, "out")], signal);
    return await fs.readFile(path.join(dir, "out.png"));
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

/** The size of one page in points, rotation applied. */
async function pdfInfoPage(file: string, page: number, signal?: AbortSignal) {
  const out = await run("pdfinfo", ["-f", String(page), "-l", String(page), file], signal);
  const m = new RegExp(`^Page\\s+${page} size:\\s+([\\d.]+) x ([\\d.]+)`, "m").exec(out);
  const rot = Number(new RegExp(`^Page\\s+${page} rot:\\s+(\\d+)`, "m").exec(out)?.[1] ?? 0);
  const w = Number(m?.[1] ?? 612), h = Number(m?.[2] ?? 792);
  return rot % 180 ? { width: h, height: w } : { width: w, height: h };
}

export async function ocrLanguages() {
  try {
    const out = await run("tesseract", ["--list-langs"]);
    return out
      .split("\n")
      .slice(1)
      .map((l) => l.trim())
      .filter((l) => l && l !== "osd" && l !== "equ");
  } catch {
    return [];
  }
}

/**
 * OCR one page: render it, run Tesseract with the chosen languages, and read
 * its TSV, which gives blocks, paragraphs, lines and words with boxes and
 * confidences. Paragraphs become blocks of the page text.
 */
export async function ocrPage(file: string, page: number, languages: string[], dpi: number, signal?: AbortSignal): Promise<PageText> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-ocr-"));
  try {
    const png = await renderPage(file, page, dpi, path.join(dir, "page.png"), signal);
    const tsv = await run("tesseract", [png, "stdout", "-l", languages.join("+"), "--psm", "3", "tsv"], signal);
    return parseTsv(tsv, page);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

/**
 * Read Tesseract's TSV. Its own paragraph grouping is unreliable on scans
 * (stray marks become paragraphs, paragraphs are cut at them), so the page is
 * rebuilt from its lines, as for a PDF's text layer, and the finder reads the
 * indents and gaps. Lines that are mostly marks, with low confidence, are left out.
 */
export function parseTsv(tsv: string, page: number): PageText {
  const rows = tsv
    .split("\n")
    .slice(1)
    .map((l) => l.split("\t"))
    .filter((r) => r.length >= 12);
  const pageRow = rows.find((r) => r[0] === "1");
  const W = Number(pageRow?.[8] ?? 1),
    H = Number(pageRow?.[9] ?? 1);
  const byLine = new Map<string, { words: string[]; xs: number[]; confs: number[]; x0: number; y0: number; x1: number; y1: number }>();
  const allConfs: number[] = [];
  for (const r of rows) {
    if (r[0] !== "5" || !r[11].trim()) continue;
    const id = `${r[2]}.${r[3]}.${r[4]}`;
    const l = Number(r[6]), t = Number(r[7]), w = Number(r[8]), h = Number(r[9]), conf = Number(r[10]);
    const line = byLine.get(id) ?? { words: [], xs: [], confs: [], x0: l, y0: t, x1: l + w, y1: t + h };
    line.words.push(r[11]);
    line.xs.push(l);
    if (conf >= 0) { line.confs.push(conf); allConfs.push(conf); }
    line.x0 = Math.min(line.x0, l); line.y0 = Math.min(line.y0, t);
    line.x1 = Math.max(line.x1, l + w); line.y1 = Math.max(line.y1, t + h);
    byLine.set(id, line);
  }
  // The page's main script: a Latin line on a Lao, Thai or Chinese page with
  // low confidence is the English model reading a stamp or a picture.
  const all = [...byLine.values()].map((l) => l.words.join(" ")).join(" ");
  const latin = (all.match(/\p{Script=Latin}/gu) ?? []).length;
  const lettersAll = (all.match(/\p{L}/gu) ?? []).length;
  const latinPage = lettersAll === 0 || latin / lettersAll > 0.5;
  const lines: Line[] = [];
  for (const l of byLine.values()) {
    const text = l.words.join(" ");
    const letters = (text.match(/\p{L}/gu) ?? []).length;
    const latinShare = letters ? (text.match(/\p{Script=Latin}/gu) ?? []).length / letters : 0;
    const conf = l.confs.length ? l.confs.reduce((a, b) => a + b, 0) / l.confs.length : 0;
    if (letters < 2 || (conf < 45 && letters < 8) || (conf < 60 && letters < 4)) continue;
    if (!latinPage && latinShare > 0.8 && conf < 75) continue;
    lines.push({ x0: l.x0, y0: l.y0, x1: l.x1, y1: l.y1, words: l.words, xs: l.xs });
  }
  // Tesseract lists lines in reading order, column by column; that order is kept.
  return {
    page,
    ...layoutText(lines, W, H),
    confidence: allConfs.length ? Math.round(allConfs.reduce((a, b) => a + b, 0) / allConfs.length) : undefined,
  };
}
