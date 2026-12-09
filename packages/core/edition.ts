/**
 * The edition (design, 3a, "The edition"): a source read as one Markdown file.
 *
 * What is not part of the text is taken out: running heads and feet, page
 * numbers, stamps and the debris a recogniser reads from pictures. Lines are
 * joined into paragraphs, and a paragraph cut by a page break is joined again.
 * Headings, footnotes and captions are marked; figures are set in with their
 * captions; a marker at every page break carries the PDF page, so a citation
 * by source and page still finds its place.
 *
 * A page is read in one of two ways. With line boxes and a layout model's
 * regions, each line goes to the region it sits in, and the region says what
 * it is. With text alone (the text read by the earlier app has no boxes), the
 * finder's rules divide it, and the rules below clean it.
 *
 * Pure rules: the engine gives the pages, the regions and the figures it cut out.
 */
import type { Box } from "./sources.ts";
import {
  headingDepth,
  listMarker,
  offChainHeadings,
  pageNumber,
  runningKey,
  runningLines,
  spansOf,
  terminal,
  type FinderPage,
} from "./finder.ts";

/** Changes whenever these rules change, so every edition built by older rules is built again. */
export const editionVersion = 16;

export const regionKinds = [
  "text",
  "title",
  "heading",
  "footnote",
  "aside",
  "caption",
  "figure",
  "table",
  "header",
  "footer",
  "number",
  "reference",
  "formula",
] as const;
export type RegionKind = (typeof regionKinds)[number];
/**
 * A region of a page, as a layout model found it; boxes are fractions of the page.
 * `label` is the model's own name for it, where the model gave one.
 */
export type Region = { kind: RegionKind; box: Box; score?: number; label?: string };

export type EditionPage = {
  page: number;
  text: string;
  readable: boolean;
  lines?: { start: number; end: number; box: Box }[];
  regions?: Region[];
  /**
   * Where the text came from: "pdf", the PDF's own text layer, whose words are the words set; otherwise
   * a recogniser's reading. Only the PDF's own text is kept where it lies in a table.
   */
  textFrom?: "pdf" | "recognised";
};

/** A figure, plate or table the engine cut out of its page; `file` is relative to the edition. */
export type EditionFigure = { page: number; box: Box; kind: "figure" | "table"; file: string };

export type EditionInput = {
  pages: EditionPage[];
  figures?: EditionFigure[];
  /** The PDF's page is the printed page plus this number. */
  pageOffset?: number;
};

export type EditionStats = {
  pages: number;
  /** Pages with readable text. */
  textPages: number;
  /** Pages read from their line boxes and regions; the rest were read from their text alone. */
  laidOut: number;
  headings: number;
  paragraphs: number;
  /** Paragraphs joined across a page break. */
  crossPage: number;
  footnotes: number;
  figures: number;
  captions: number;
  dropped: { running: number; numbers: number; debris: number; inFigures: number };
};

export type EditionPageReport = {
  page: number;
  /** "text": read; "none": no readable text, only its image and figures. */
  text: "text" | "none";
  figures: number;
  footnotes: number;
};

export type EditionResult = {
  markdown: string;
  stats: EditionStats;
  pages: EditionPageReport[];
  /** The script most of the text is in. */
  script: Script;
  /** Why the text read may not be good enough, from measures of it; empty when nothing is in doubt. */
  doubts: string[];
};

export type Script = "han" | "thai" | "lao" | "latin" | "none";

type Segment = { page: number; text: string };
type Block =
  /** `inferred`: the heading's level is not written in it (no number, no chapter word); it nests under the heading before. */
  | { kind: "heading"; page: number; depth: number; text: string; inferred?: boolean }
  | { kind: "paragraph"; page: number; segments: Segment[]; lines?: number }
  | { kind: "footnote"; page: number; text: string }
  | { kind: "caption"; page: number; text: string; box?: Box }
  /** Where a figure or table stands in the page's reading order; `rows`, a table's own text, line by line. */
  | { kind: "figure"; page: number; box: Box; rows?: string[] };

// ── Text ─────────────────────────────────────────────────────────────────

/** Characters set without spaces between words: no space is put where a line break joins two of them. */
const unspaced = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}　-〿＀-￯]/u;
// Chinese characters, Japanese kana (with the prolonged sound mark and middle dot) and full-width marks: none is spaced.
const hanOrMark = "[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\u30fc\\u30fb\\u3000-\\u303f\\uff00-\\uffef]";
const hanGap = new RegExp(`(?<=${hanOrMark})[ \\t]+(?=${hanOrMark})`, "gu");
const thaiGap = /(?<=\p{Script=Thai}) (?=\p{Script=Thai})/gu;
const laoGap = /(?<=\p{Script=Lao}) (?=\p{Script=Lao})/gu;

/**
 * One line as it is kept: normalised, runs of spaces made one, and where a
 * recogniser spaced out the Han characters of the line, those spaces taken out.
 * A single space a writer set (after "第二章") stays.
 */
export function tidyLine(line: string) {
  let s = line
    .normalize("NFC")
    // A Kangxi radical a font set in place of the character it looks like (⼉ for 儿): the character.
    .replace(/[\u2f00-\u2fd5]/gu, (c) => c.normalize("NFKC"))
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/gu, "")
    .replace(/[ \t\u00a0]+/gu, " ")
    .trim()
    // A bar a recogniser read from a column rule or a picture's edge: at either end of the line,
    // or between letters of a script that has no bars.
    .replace(/^[|¦│‖]+\s*/u, "")
    .replace(/\s*[|¦│‖]+$/u, "")
    .replace(/(?<=[\p{Script=Thai}\p{Script=Lao}\p{Script=Han}])\s*[|¦│]\s*(?=[\p{Script=Thai}\p{Script=Lao}\p{Script=Han}])/gu, " ");
  const han = (s.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu) ?? []).length;
  const gaps = (s.match(hanGap) ?? []).length;
  if (han >= 4 && gaps / han > 0.3) s = s.replace(hanGap, "");
  // Full-width punctuation takes no space beside it.
  s = s.replace(/[ \t]+(?=[，。、；：！？）》」』〉】”’])/gu, "").replace(/(?<=[，。、；：！？（《「『〈【“‘])[ \t]+/gu, "")
    .replace(/(?<=\p{Script=Han})[ \t]+(?=[（《「『〈【“‘])/gu, "");
  // Thai and Lao space only between phrases; a recogniser that spaced most letters apart has lost
  // where those are, and its spaces all go.
  for (const [script, gap] of [["Thai", thaiGap], ["Lao", laoGap]] as const) {
    const n = (s.match(new RegExp(`\\p{Script=${script}}`, "gu")) ?? []).length;
    const g = (s.match(gap) ?? []).length;
    if (n >= 8 && g / n > 0.2) s = s.replace(gap, "");
  }
  return s;
}

/** Lines joined into running text: no space where the script uses none, a word broken by a hyphen made whole. */
export function joinLines(lines: string[]) {
  let out = "";
  for (const raw of lines) {
    const line = tidyLine(raw);
    if (!line) continue;
    if (!out) {
      out = line;
      continue;
    }
    if (/\p{Script=Latin}[-\u2010\u00ad]$/u.test(out) && /^\p{Ll}/u.test(line)) out = out.slice(0, -1) + line;
    else if (unspaced.test(out.at(-1)!) || unspaced.test(line[0])) out += line;
    else out += " " + line;
  }
  return out;
}

/** How two pieces of one paragraph are joined across a page break. */
function joiner(before: string, after: string) {
  if (/\p{Script=Latin}[-\u2010\u00ad]$/u.test(before) && /^\p{Ll}/u.test(after)) return "hyphen";
  return unspaced.test(before.at(-1) ?? "") || unspaced.test(after[0] ?? "") ? "" : " ";
}

export function scriptOf(text: string): Script {
  const n = { han: 0, thai: 0, lao: 0, latin: 0 };
  for (const ch of text) {
    const o = ch.codePointAt(0)!;
    if (o >= 0x0e80 && o <= 0x0eff) n.lao++;
    else if (o >= 0x0e00 && o <= 0x0e7f) n.thai++;
    else if ((o >= 0x4e00 && o <= 0x9fff) || (o >= 0x3400 && o <= 0x4dbf)) n.han++;
    else if (/\p{Script=Latin}/u.test(ch)) n.latin++;
  }
  const best = (Object.entries(n) as [Script, number][]).sort((a, b) => b[1] - a[1])[0];
  return best[1] ? best[0] : "none";
}

/**
 * A line that is not text: stray marks and digits, or on a page in another
 * script, a few Latin letters the recogniser read from a picture or a stain.
 */
export function isDebris(line: string, script: Script) {
  const s = line.trim();
  if (!s) return true;
  const letters = (s.match(/\p{L}/gu) ?? []).length;
  if (letters === 0 && s.length <= 6) return true;
  if (letters <= 2 && s.length <= 8) return true;
  const marks = (s.match(/[^\p{L}\p{N}\p{M}\s]/gu) ?? []).length;
  if (s.length <= 24 && marks / s.length > 0.5) return true;
  if (script !== "latin" && script !== "none" && letters <= 8 && /^[\p{Script=Latin}\d\s.,:;'’"()-]+$/u.test(s)) return true;
  return false;
}

/** A caption's first line: a figure, plate, map, photograph or table and its number, in the library's languages. */
export const captionStart =
  /^(?:图|圖|表|插图|照片|Fig(?:ure)?\.?|Plate|Photo(?:graph)?|Map|Plan|Table|Tab\.|Carte|Figure|Tableau|Planche|รูป(?:ที่)?|ภาพ(?:ที่)?|แผนผัง|ตาราง|ຮູບ(?:ທີ)?|ຮູບພາບ|ແຜນຜັງ|ຕາຕະລາງ)\s*[\d໐-໙๐-๙IVX一二三四五六七八九十]+/iu;
/** A line naming where a picture came from, kept with its caption. */
const sourceLine = /^(?:引自|来源|資料來源|资料来源|图片来源|Source|Sources|Photo(?:graph)?\s+by|Drawn by|ที่มา|ແຫຼ່ງທີ່ມາ|ທີ່ມາ)\s*[:：]?/iu;
/** A note's mark at the start of its line: circled or raised figures, an asterisk, a number in brackets. */
const strongNoteMark = /^(?:[①-⑳㉑-㉟]|[¹²³⁴⁵⁶⁷⁸⁹⁰]+|\*{1,3}|\[\d{1,3}\]|[(（]\d{1,3}[)）])\s*\S/u;
const plainNoteMark = /^\d{1,3}[.)）]?\s+\S/u;

// ── Markdown ─────────────────────────────────────────────────────────────

/**
 * Text as Markdown that reads as itself: nothing in it becomes a heading, a
 * list, a link, a tag, emphasis, a table, a formula or a comment.
 */
export function escapeMarkdown(text: string) {
  let s = text
    .replace(/\\/g, "\\\\")
    .replace(/([*_`[\]<>|$~#^])/g, "\\$1")
    .replace(/==/g, "=\\=")
    .replace(/%%/g, "%\\%");
  // What only means something at the start of a block.
  s = s.replace(/^(\s*)([-+=])(?=\s|$)/u, "$1\\$2").replace(/^(\s*\d{1,9})([.)])(?=\s|$)/u, "$1\\$2");
  return s;
}

const marker = (page: number, offset?: number) =>
  `<span class="scholay-page" data-page="${page}"${offset !== undefined && page - offset >= 1 ? ` data-printed="${page - offset}"` : ""}></span>`;

/** A caption made safe as an image's text: one line, no brackets. */
const altText = (s: string) => s.replace(/[\r\n]+/g, " ").replace(/[[\]]/g, "").trim();

// ── Pages ────────────────────────────────────────────────────────────────

type PageWork = { blocks: Block[]; dropped: EditionStats["dropped"]; laidOut: boolean };

const centreIn = (b: Box, r: Box) => {
  const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
  return cx >= r.x && cx <= r.x + r.w && cy >= r.y && cy <= r.y + r.h;
};

/** How much of a line's width a region spans. */
const widthIn = (b: Box, r: Box) => (b.w > 0 ? Math.max(0, Math.min(b.x + b.w, r.x + r.w) - Math.max(b.x, r.x)) / b.w : 1);

/**
 * The region a line belongs to: the smallest that holds its centre and most of its width. A region
 * smaller than the line, such as a formula set inside a sentence, does not take the line from the
 * paragraph or table around it; nor does a formula inside a paragraph or a table (a symbol in a
 * table's cell). Only where no region holds most of the line does the smallest holding its centre take it.
 */
export function regionOfLine(box: Box, regions: Region[]): Region | null {
  const holding = regions.filter((r) => centreIn(box, r.box)).sort((a, b) => a.box.w * a.box.h - b.box.w * b.box.h);
  const most = holding.filter((r) => widthIn(box, r.box) >= 0.5);
  const around = most.find((r) => r.kind !== "formula");
  return (around && most[0]?.kind === "formula" ? around : most[0]) ?? holding[0] ?? null;
}

/** What a region is read as: a note the model set under a figure or table is text unless it is a caption. */
const readAs = (region: Region | null, text: string): RegionKind => {
  const kind = region?.kind ?? "text";
  if (kind === "caption" && region?.label === "vision_footnote" && !captionStart.test(text)) return "text";
  if ((kind === "heading" || kind === "title") && captionStart.test(text)) return "caption";
  return kind;
};

const sameBox = (a: Box, b: Box) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y) + Math.abs(a.w - b.w) + Math.abs(a.h - b.h) < 1e-4;

/** A page read from its line boxes: each line goes to the region it belongs to. */
function fromLayout(p: EditionPage, script: Script, running: Set<string>): PageWork {
  const dropped = { running: 0, numbers: 0, debris: 0, inFigures: 0 };
  const regions = p.regions ?? [];
  const groups: { region: Region | null; lines: string[]; top: number }[] = [];
  for (const l of p.lines ?? []) {
    const text = p.text.slice(l.start, l.end).trim();
    if (!text) continue;
    const region = regionOfLine(l.box, regions);
    const last = groups.at(-1);
    if (last && last.region === region) last.lines.push(text);
    else groups.push({ region, lines: [text], top: l.box.y });
  }
  const blocks: Block[] = [];
  // Where each block starts on the page, to set a figure with no text in it before the text below it.
  const tops: number[] = [];
  const placed = new Set<Region>(groups.map((g) => g.region).filter((r): r is Region => !!r));
  for (const g of groups) {
    const push = (b: Block) => (blocks.push(b), tops.push(g.top));
    const kind = readAs(g.region, joinLines(g.lines));
    if (kind === "header" || kind === "footer") {
      dropped.running += g.lines.length;
      continue;
    }
    if (kind === "number") {
      dropped.numbers += g.lines.length;
      continue;
    }
    if (kind === "figure" || kind === "table") {
      // A table's words in the PDF's own text are the table's text, and stay with it; a recogniser's
      // reading of a table, and the labels of a picture, are not kept.
      const rows = kind === "table" && p.textFrom === "pdf" ? g.lines.map(tidyLine).filter(Boolean) : [];
      dropped.inFigures += g.lines.length - rows.length;
      push({ kind: "figure", page: p.page, box: g.region!.box, ...(rows.length ? { rows } : {}) });
      continue;
    }
    if (kind === "formula" && p.textFrom !== "pdf") {
      dropped.inFigures += g.lines.length;
      continue;
    }
    let lines = g.lines;
    if (!g.region) {
      // A line outside every region is checked like text read without boxes.
      lines = lines.filter((l) => {
        if (pageNumber.test(l)) return (dropped.numbers++, false);
        if (running.has(runningKey(l))) return (dropped.running++, false);
        if (isDebris(l, script)) return (dropped.debris++, false);
        return true;
      });
      if (!lines.length) continue;
    }
    const text = joinLines(lines);
    if (!text) continue;
    if (kind === "footnote" || kind === "aside") push({ kind: "footnote", page: p.page, text });
    else if (kind === "caption") {
      // A caption set over two regions: the second, with no number of its own, goes on the first.
      const last = blocks.at(-1);
      if (last?.kind === "caption" && !captionStart.test(text) && captionStart.test(last.text) && last.box) {
        const b = g.region!.box, a = last.box;
        const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
        blocks[blocks.length - 1] = { ...last, text: joinLines([last.text, text]), box: { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y } };
      } else push({ kind: "caption", page: p.page, text, box: g.region!.box });
    }
    else if ((kind === "heading" || kind === "title") && text.length <= 150)
      push({ kind: "heading", page: p.page, depth: headingDepth(text) ?? (kind === "title" ? 1 : 2), text, inferred: headingDepth(text) === null && kind !== "title" });
    else push({ kind: "paragraph", page: p.page, segments: [{ page: p.page, text }] });
  }
  // A figure or table with no line of text in it goes before the first block that starts below its top.
  for (const r of regions) {
    if ((r.kind !== "figure" && r.kind !== "table") || placed.has(r)) continue;
    const i = tops.findIndex((t) => t > r.box.y);
    const at = i >= 0 ? i : blocks.length;
    blocks.splice(at, 0, { kind: "figure", page: p.page, box: r.box });
    tops.splice(at, 0, r.box.y);
  }
  return { blocks, dropped, laidOut: true };
}

/** A page read from its text alone. */
function fromText(p: EditionPage, script: Script, running: Set<string>, notHeadings: Set<string>): PageWork {
  const dropped = { running: 0, numbers: 0, debris: 0, inFigures: 0 };
  const fp: FinderPage = { page: p.page, text: p.text, readable: true };
  const found = spansOf(fp, running, notHeadings);
  const spans = found?.spans ?? [{ page: p.page, start: 0, end: p.text.length, basis: "page" }];
  const hasNoteRegion = (p.regions ?? []).some((r) => r.kind === "footnote");
  // How much of the page the layout model saw as pictures, and as text.
  const area = (kinds: RegionKind[]) =>
    Math.min(1, (p.regions ?? []).filter((r) => kinds.includes(r.kind)).reduce((a, r) => a + r.box.w * r.box.h, 0));
  const pictureArea = area(["figure", "table"]);
  const textArea = area(["text", "heading", "title", "footnote", "reference", "aside"]);
  // A page that is a picture with a few words of text: its words are the picture's labels.
  const pictureOnly = !!p.regions?.length && pictureArea >= 0.4 && textArea < 0.12;
  const blocks: Block[] = [];
  // The usual length of a line on this page: a shorter line that ends a sentence ends its paragraph.
  const allLines = p.text.split("\n").map((l) => l.trim()).filter(Boolean);
  // What is set aside is counted over the whole page: the finder already leaves most of it outside its spans.
  for (const l of allLines) {
    if (pageNumber.test(l)) dropped.numbers++;
    else if (running.has(runningKey(l))) dropped.running++;
  }
  const lengths = allLines.map((l) => [...l].length).sort((a, b) => a - b);
  const usual = lengths[Math.floor(lengths.length * 0.6)] ?? 0;
  for (const s of spans) {
    const raw = p.text.slice(s.start, s.end);
    if (s.heading) {
      const text = joinLines(raw.split("\n"));
      if (text) blocks.push({ kind: "heading", page: p.page, depth: s.heading, text: text.replace(/^#{1,6}\s*/u, "") });
      continue;
    }
    const lines: string[] = [];
    for (const l of raw.split("\n").map((x) => x.trim()))
      if (l && !pageNumber.test(l) && !running.has(runningKey(l))) lines.push(l);
    let para: string[] = [];
    const flush = () => {
      const text = joinLines(para);
      if (text) blocks.push({ kind: "paragraph", page: p.page, segments: [{ page: p.page, text }], lines: para.length });
      para = [];
    };
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (captionStart.test(l)) {
        flush();
        const caption = [l];
        while (i + 1 < lines.length && sourceLine.test(lines[i + 1])) caption.push(lines[++i]);
        blocks.push({ kind: "caption", page: p.page, text: caption.map(tidyLine).join(" ") });
        continue;
      }
      if (isDebris(l, script)) {
        dropped.debris++;
        continue;
      }
      if (pictureOnly) {
        dropped.inFigures++;
        continue;
      }
      // A list item starts its own paragraph; so does a line at the foot of the page that starts with a note's mark.
      // (A mark after a full stop inside a line is the note's reference in the text, and stays there.)
      if (para.length && (listMarker.test(l) || (strongNoteMark.test(l) && i >= lines.length - 8))) flush();
      para.push(l);
      const len = [...l].length;
      if (usual >= 12 && len < usual * 0.75 && terminal.test(l) && i + 1 < lines.length) flush();
    }
    flush();
  }
  // A short line standing alone, not ending a sentence: a heading when a paragraph follows it,
  // a picture's label when the page has pictures, otherwise left as it is.
  for (let j = 0; j < blocks.length; j++) {
    const b = blocks[j];
    if (b.kind !== "paragraph" || b.lines !== 1) continue;
    const text = b.segments[0].text;
    const len = [...text].length;
    if (len >= Math.max(10, usual * 0.5) || terminal.test(text) || strongNoteMark.test(text)) continue;
    const next = blocks[j + 1];
    if (next?.kind === "paragraph" && ((next.lines ?? 1) >= 2 || [...next.segments[0].text].length >= usual)) {
      blocks[j] = { kind: "heading", page: p.page, depth: 3, text, inferred: true };
    } else if (pictureArea >= 0.08) {
      blocks.splice(j--, 1);
      dropped.inFigures++;
    }
  }
  // Footnotes: at the foot of the page, paragraphs that start with a note's mark.
  // A plain number counts only where the layout model saw a footnote on the page.
  const isNote = (b: Block) =>
    b.kind === "paragraph" && (strongNoteMark.test(b.segments[0].text) || (hasNoteRegion && plainNoteMark.test(b.segments[0].text)));
  let k = blocks.length;
  while (k > 0 && (isNote(blocks[k - 1]) || (blocks[k - 1].kind === "caption" && k < blocks.length))) k--;
  for (let j = k; j < blocks.length; j++) {
    const b = blocks[j];
    if (b.kind === "paragraph") blocks[j] = { kind: "footnote", page: p.page, text: b.segments.map((x) => x.text).join(" ") };
  }
  return { blocks, dropped, laidOut: false };
}

// ── The edition ──────────────────────────────────────────────────────────

/** Measures of the text that put it in doubt: unreadable pages, broken words, stray Latin, spaced characters. */
/**
 * Whether a PDF's own text is garbled throughout, so its pages are better recognised anew: Chinese
 * that an English recogniser read (runs of capitals: "RERE KES BISESRRENROS", in a work whose title is
 * not in Latin letters), or Thai set in a
 * legacy font whose letters come out as accented Latin ("ĉââćèïøø"). Judged over the document: an
 * all-capitals page is common in real text, most pages of one is not.
 */
export function garbledText(texts: string[], titleScript?: Script): "capitals" | "legacy-encoding" | null {
  let capitals = 0, legacy = 0, withText = 0;
  for (const t of texts) {
    const letters = (t.match(/\p{L}/gu) ?? []).length;
    if (letters < 100) continue;
    withText++;
    const latin = t.match(/[A-Za-z]/g) ?? [];
    const other = (t.match(/[\p{Script=Han}\p{Script=Thai}\p{Script=Lao}]/gu) ?? []).length;
    if (latin.length >= 150 && other < latin.length && latin.filter((c) => c <= "Z").length / latin.length > 0.6) capitals++;
    if ((t.match(/[Ā-ɏ]/gu) ?? []).length / letters > 0.3) legacy++;
  }
  const enough = (n: number) => n >= 3 && n / Math.max(1, withText) >= 0.3;
  // Capitals are garbage only in a work whose title is not in Latin letters: plates and lists of a French
  // or English work can be set in capitals throughout.
  const foreign = titleScript !== undefined && titleScript !== "latin" && titleScript !== "none";
  return enough(legacy) ? "legacy-encoding" : foreign && enough(capitals) ? "capitals" : null;
}

export function doubtsOf(pages: EditionPage[], script: Script) {
  const out: string[] = [];
  const unreadable = pages.filter((p) => !p.readable).length;
  if (pages.length && unreadable / pages.length > 0.2) out.push(`${unreadable} of ${pages.length} pages without readable text`);
  // Measured on the text as the edition tidies it, so what tidying mends is not in doubt.
  const text = pages.filter((p) => p.readable).map((p) => p.text.split("\n").map(tidyLine).join("\n")).join("\n");
  const letters = (text.match(/\p{L}/gu) ?? []).length;
  if (!letters) return out;
  if (script === "latin") {
    const words = text.match(/\S*\p{Script=Latin}\S*/gu) ?? [];
    const singles = words.filter((w) => /^\p{Script=Latin}$/u.test(w) && !/^[aAIyàoe]$/u.test(w)).length;
    if (words.length && singles / words.length > 0.06) out.push(`words broken into letters (${Math.round((singles / words.length) * 100)}%)`);
    const mixed = words.filter((w) => /\p{Script=Latin}[\d_|]|[\d_|]\p{Script=Latin}/u.test(w)).length;
    if (words.length && mixed / words.length > 0.03) out.push(`letters mixed with digits (${Math.round((mixed / words.length) * 100)}%)`);
  } else if (script !== "none") {
    const latin = (text.match(/\p{Script=Latin}/gu) ?? []).length;
    if (latin / letters > 0.25) out.push(`Latin letters in ${script} text (${Math.round((latin / letters) * 100)}%)`);
    const main = { han: "\\p{Script=Han}", thai: "\\p{Script=Thai}", lao: "\\p{Script=Lao}" }[script];
    const gaps = (text.match(new RegExp(`(?<=${main}) (?=${main})`, "gu")) ?? []).length;
    const mainCount = (text.match(new RegExp(main, "gu")) ?? []).length;
    if (mainCount && gaps / mainCount > 0.25) out.push(`spaces between characters (${Math.round((gaps / mainCount) * 100)}%)`);
  }
  return out;
}

export function buildEdition(input: EditionInput): EditionResult {
  const pages = [...input.pages].sort((a, b) => a.page - b.page);
  const script = scriptOf(pages.filter((p) => p.readable).map((p) => p.text).join("\n"));
  const finderPages: FinderPage[] = pages.map((p) => ({ page: p.page, text: p.text, readable: p.readable }));
  const running = runningLines(finderPages);
  const notHeadings = offChainHeadings(finderPages, running);
  const stats: EditionStats = {
    pages: pages.length,
    textPages: 0,
    laidOut: 0,
    headings: 0,
    paragraphs: 0,
    crossPage: 0,
    footnotes: 0,
    figures: 0,
    captions: 0,
    dropped: { running: 0, numbers: 0, debris: 0, inFigures: 0 },
  };
  const figuresOf = new Map<number, EditionFigure[]>();
  for (const f of input.figures ?? []) figuresOf.set(f.page, [...(figuresOf.get(f.page) ?? []), f]);
  const reports: EditionPageReport[] = [];
  const out: string[] = [];
  // What waits for a paragraph cut by a page break to end: that page's notes and figures.
  // (Typed by a cast: it is changed inside closures, which narrowing does not follow.)
  let open = null as { kind: "paragraph"; page: number; segments: Segment[] } | null;
  let waiting: string[] = [];
  let lastDepth = null as number | null;

  const paragraphMarkdown = (b: { segments: Segment[] }) => {
    let md = "";
    b.segments.forEach((s, i) => {
      const text = escapeMarkdown(s.text);
      if (i === 0) md = text;
      else {
        const j = joiner(b.segments[i - 1].text, s.text);
        md = (j === "hyphen" ? md.replace(/[-\u2010\u00ad]$/u, "") : md + j) + marker(s.page, input.pageOffset) + text;
      }
    });
    return md;
  };
  const closeOpen = () => {
    if (open) out.push(paragraphMarkdown(open));
    open = null;
    out.push(...waiting);
    waiting = [];
  };

  for (const p of pages) {
    const figures = (figuresOf.get(p.page) ?? []).sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
    const work: PageWork = !p.readable
      ? { blocks: [], dropped: { running: 0, numbers: 0, debris: 0, inFigures: 0 }, laidOut: false }
      : p.lines?.length && p.regions?.length
        ? fromLayout(p, script, running)
        : fromText(p, script, running, notHeadings);
    if (p.readable) stats.textPages++;
    if (work.laidOut) stats.laidOut++;
    for (const k of Object.keys(stats.dropped) as (keyof EditionStats["dropped"])[]) stats.dropped[k] += work.dropped[k];

    // Captions go with figures: first a caption next to a figure's place in the reading order; then by
    // nearness where both have boxes, otherwise in reading order.
    const captions = work.blocks.filter((b): b is Extract<Block, { kind: "caption" }> => b.kind === "caption");
    const captionOf = new Map<EditionFigure, string>();
    const free = [...captions];
    const dist = (c: (typeof free)[number], f: EditionFigure) =>
      c.box ? Math.min(Math.abs(c.box.y - (f.box.y + f.box.h)), Math.abs(c.box.y + c.box.h - f.box.y)) + Math.abs(c.box.x + c.box.w / 2 - (f.box.x + f.box.w / 2)) * 0.5 : 1;
    work.blocks.forEach((c, i) => {
      if (c.kind !== "caption") return;
      const beside = [work.blocks[i - 1], work.blocks[i + 1]]
        .map((b) => (b?.kind === "figure" ? figures.find((f) => !captionOf.has(f) && sameBox(f.box, b.box)) : undefined))
        .filter((f): f is EditionFigure => !!f)
        .sort((a, b) => dist(c, a) - dist(c, b));
      if (!beside.length) return;
      captionOf.set(beside[0], c.text);
      free.splice(free.indexOf(c), 1);
    });
    for (const f of figures) {
      if (!free.length) break;
      if (captionOf.has(f)) continue;
      let pick = 0;
      if (free.some((c) => c.box)) pick = free.map((c, i) => [dist(c, f), i] as const).sort((a, b) => a[0] - b[0])[0][1];
      captionOf.set(f, free[pick].text);
      free.splice(pick, 1);
    }
    const body = work.blocks.filter((b) => b.kind !== "caption");
    const notes = body.filter((b): b is Extract<Block, { kind: "footnote" }> => b.kind === "footnote");
    const flow = body.filter((b) => b.kind !== "footnote");

    const figureMarkdown = (f: EditionFigure) => {
      const caption = captionOf.get(f);
      return `![${escapeMarkdown(altText(caption ?? ""))}](${f.file})` + (caption ? `\n\n*${escapeMarkdown(caption)}*` : "");
    };
    // Figures set where they stand in the reading order; the rest come after the page's text.
    const slotted = new Set<EditionFigure>();
    // What a figure's place holds: its picture and caption, and a table's own text under them.
    const slotMarkdown = (b: Extract<Block, { kind: "figure" }>) => {
      const md: string[] = [];
      const f = figures.find((x) => !slotted.has(x) && sameBox(x.box, b.box));
      if (f) {
        slotted.add(f);
        md.push(figureMarkdown(f));
      }
      if (b.rows) md.push(b.rows.map(escapeMarkdown).join("\n"));
      return md;
    };

    // A paragraph cut by the page break runs on: the page's first paragraph, if it does not start anew.
    // A figure at the top of the page waits for it, as the page's notes do.
    const lead = flow.findIndex((b) => b.kind !== "figure");
    const first = lead >= 0 ? flow[lead] : undefined;
    let markerPlaced = false;
    if (open && first?.kind === "paragraph" && !terminal.test(open.segments.at(-1)!.text) && !listMarker.test(first.segments[0].text) && !strongNoteMark.test(first.segments[0].text)) {
      open.segments.push(...first.segments);
      flow.splice(lead, 1);
      stats.crossPage++;
      markerPlaced = true;
    }
    if (!markerPlaced) {
      closeOpen();
      out.push(marker(p.page, input.pageOffset));
    }
    if (!p.readable) out.push(`<!-- page ${p.page}: no readable text -->`);

    flow.forEach((b, i) => {
      const lastOfPage = i === flow.length - 1;
      if (b.kind === "heading") {
        if (open) closeOpen();
        stats.headings++;
        // A heading whose level is written in it sets the level; one without nests under it.
        const depth = b.inferred ? Math.min(6, (lastDepth ?? 1) + 1) : Math.min(6, Math.max(1, b.depth));
        if (!b.inferred) lastDepth = depth;
        out.push(`${"#".repeat(depth)} ${escapeMarkdown(b.text)}`);
      } else if (b.kind === "paragraph") {
        if (open) closeOpen();
        stats.paragraphs++;
        if (lastOfPage && !terminal.test(b.segments.at(-1)!.text)) open = { kind: "paragraph", page: b.page, segments: [...b.segments] };
        else out.push(paragraphMarkdown(b));
      } else if (b.kind === "figure") {
        // Inside a paragraph that runs on from the page before, it waits for that paragraph to end.
        (open ? waiting : out).push(...slotMarkdown(b));
      }
    });

    // The page's notes, figures and any caption without a figure come after its text,
    // or after the paragraph that runs on, when one does.
    const after: string[] = [];
    for (const n of notes) after.push(`> ${escapeMarkdown(n.text)}`);
    for (const f of figures) if (!slotted.has(f)) after.push(figureMarkdown(f));
    for (const c of free) after.push(`*${escapeMarkdown(c.text)}*`);
    stats.footnotes += notes.length;
    stats.figures += figures.length;
    stats.captions += captions.length;
    if (open) waiting.push(...after);
    else out.push(...after);
    reports.push({ page: p.page, text: p.readable ? "text" : "none", figures: figures.length, footnotes: notes.length });
  }
  closeOpen();
  const markdown = out.filter((x) => x !== "").join("\n\n") + "\n";
  return { markdown, stats, pages: reports, script, doubts: doubtsOf(pages, script) };
}
