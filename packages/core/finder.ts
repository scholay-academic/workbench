/**
 * The finder (plan, 2.2; design, 3a): divides a text version of a source into
 * sections, paragraphs and regions, and falls back to the page where it finds
 * nothing finer or the text is unreadable. What it returns is an index,
 * rebuilt whenever the text changes; nothing here is a record.
 *
 * Rules, in order of trust: PDF bookmarks for sections; recogniser blocks for
 * paragraphs and regions; then headings, blank lines and first-line indents in
 * the text. Each slice says which rule found it (`basis`).
 */
import type { Block, Box, Slice } from "./sources.ts";
import { searchKey } from "./search-key.ts";

/** Changes whenever the finder's rules change, so every index built by an older finder is rebuilt. */
export const finderVersion = 8;

export type FinderPage = { page: number; text: string; readable: boolean; blocks?: Block[] };
export type OutlineEntry = { title: string; page: number; depth: number };
export type FinderInput = {
  itemId: string;
  assetId: string;
  version: string;
  pages: FinderPage[];
  outline?: OutlineEntry[];
  pageDigests: Record<string, string>;
};

/** A stable id for a found slice: the same text gives the same ids. */
function hash(s: string) {
  let h1 = 0x811c9dc5,
    h2 = 0x01000193;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x5bd1e995) >>> 0;
  }
  return h1.toString(36) + h2.toString(36);
}

const chapterWord =
  /^(?:#{1,6}\s*)?(?:ບົດທີ|ພາກທີ|ພາກ|บทที่|ภาคที่|Chapter|CHAPTER|Part|PART|Section|SECTION)\s*[\dIVXLCivxlc໐-໙๐-๙]+\b/u;
const chineseChapter = /^第[一二三四五六七八九十百零〇\d]+[章编篇部]/u;
const chineseSection = /^第[一二三四五六七八九十百零〇\d]+节/u;
const chineseEnum = /^[一二三四五六七八九十]+、/u;
const numbered = /^(\d{1,2}(?:\.\d{1,2}){0,4})(\.?)(?:\s+|(?=\p{Script=Han}))\S/u;
export const listMarker = /^\s*(?:\(?\d{1,2}[).]|\(?[a-z][).]|[•·▪◦●■\-–])\s+\S/u;
export const terminal = /[.!?。！？:;"”’»)\]]\s*$/u;
export const pageNumber = /^\s*[-–—(]?\s*[\divxlc໐-໙๐-๙]{1,4}\s*[-–—)]?\s*$/iu;
export const letterCount = (s: string) => (s.match(/[\p{L}\p{N}]/gu) ?? []).length;

/** Whether one line reads as a heading, and how deep. */
export function headingDepth(line: string): number | null {
  // Full-width digits and stops (１．) read as plain ones.
  const s = line.normalize("NFKC").trim();
  if (!s || s.length > 100 || letterCount(s) < 2) return null;
  if (/https?:|www\.|doi\.org|@\w/iu.test(s)) return null;
  // The words after a number must be words: "84.4 27.3–99.9" is a table row.
  const words = s.replace(/^(?:#{1,6}\s*)?[\d.]+\s*/u, "");
  const letters = (words.match(/\p{L}/gu) ?? []).length;
  if (letters < 2 || letters / Math.max(1, words.replace(/\s+/gu, "").length) < 0.5) return null;
  const md = /^(#{1,6})\s+\S/u.exec(s);
  if (md) return md[1].length;
  if (chapterWord.test(s) || chineseChapter.test(s)) return 1;
  if (chineseSection.test(s)) return 2;
  if (/^[(（][一二三四五六七八九十]+[)）]/u.test(s) && s.length <= 40) return 3;
  if (/^(?:[IVX]{1,5}|[ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩ])[.、．]\s*\S/u.test(s) && s.length <= 70 && !terminal.test(s)) return 1;
  if (chineseEnum.test(s) && s.length <= 40) return 2;
  if (/^\d{1,2}\s+[\p{Lu}\p{Script=Han}\p{Script=Lao}\p{Script=Thai}]/u.test(s) && s.length <= 60 && !terminal.test(s)) return 1;
  const n = numbered.exec(s);
  if (n && s.length <= 80 && !/[.。;；,，]\s*$/u.test(s)) {
    const parts = n[1].split(".").length;
    if (parts > 1 || n[2] === ".") return parts;
  }
  return null;
}

const digitsOf = (s: string) => s.replace(/[໐-໙]/gu, (d) => String(d.charCodeAt(0) - 0x0ed0)).replace(/[๐-๙]/gu, (d) => String(d.charCodeAt(0) - 0x0e50));

/** The numbers a heading is numbered with: "2.3.1 Title" → [2, 3, 1]; a chapter word with a number → [n]; otherwise null. */
export function headingNumbers(line: string): number[] | null {
  const s = digitsOf(line.normalize("NFKC").trim().replace(/^#{1,6}\s*/u, ""));
  const n = /^(\d{1,2}(?:\.\d{1,2}){0,4})\.?(?:\s|(?=\p{Script=Han}))/u.exec(s);
  if (n) return n[1].split(".").map(Number);
  const c = /^(?:ບົດທີ|ພາກທີ|ພາກ|บทที่|ภาคที่|Chapter|CHAPTER|Part|PART|Section|SECTION|第)\s*(\d+)/u.exec(s);
  return c ? [Number(c[1])] : null;
}

/**
 * Whether a numbered heading can follow the last one: the next at some level
 * (one or two on, for a heading the reader missed), or the first below it.
 * "2. Air layer" after "2.4" is a list item, not a section.
 */
export function followsNumbering(last: number[] | null, next: number[]) {
  if (!last) return true;
  let j = 0;
  while (j < last.length && j < next.length && last[j] === next[j]) j++;
  const rest = next.slice(j + 1);
  if (j === next.length) return false; // the same number again, or a parent of the last
  if (j === last.length) return next.slice(j).every((x) => x <= 2); // a deeper level begins
  return (next[j] === last[j] + 1 || next[j] === last[j] + 2) && rest.every((x) => x <= 2);
}

export type Span = { page: number; start: number; end: number; box?: Box; heading?: number; basis: string };

/** Trim a span to its first and last non-space character. */
function trim(text: string, start: number, end: number) {
  while (start < end && /\s/u.test(text[start])) start++;
  while (end > start && /\s/u.test(text[end - 1])) end--;
  return { start, end };
}

/** The paragraph and heading spans of one readable page, or null when the page shows no paragraph marks. */
export function spansOf(
  p: FinderPage,
  running: Set<string> = new Set(),
  notHeadings: Set<string> = new Set(),
): { spans: Span[]; regions: Span[] } | null {
  const text = p.text;
  const regions: Span[] = [];
  let raw: Span[] = [];
  const textBlocks = (p.blocks ?? []).filter((b) => b.kind === "paragraph" || b.kind === "heading");
  for (const b of p.blocks ?? [])
    if ((b.kind === "image" || b.kind === "table" || b.kind === "caption") && b.box)
      regions.push({ page: p.page, start: b.start, end: b.end, box: b.box, basis: "blocks" });
  if (textBlocks.length) {
    raw = textBlocks.map((b) => ({
      page: p.page,
      start: b.start,
      end: b.end,
      box: b.box,
      heading: b.kind === "heading" ? 2 : undefined,
      basis: "blocks",
    }));
  } else {
    // Paragraph marks in the text: a blank line, or a first line indented past
    // the page's body. Consecutive indented lines (a quotation) start one paragraph.
    const lines: { start: number; end: number; indent: number; afterBlank: boolean }[] = [];
    let at = 0;
    let blank = false;
    for (const line of text.split("\n")) {
      // A running head or foot is set aside line by line, like a blank line.
      if (line.trim() && !running.has(runningKey(line))) {
        lines.push({ start: at, end: at + line.length, indent: line.length - line.trimStart().length, afterBlank: blank });
        blank = false;
      } else if (lines.length) blank = true;
      at += line.length + 1;
    }
    if (!lines.length) return null;
    const indents = lines.map((l) => l.indent).sort((a, b) => a - b);
    const base = indents[Math.floor(indents.length / 4)];
    const starts: { start: number; basis: string }[] = [];
    let inList = false;
    lines.forEach((l, i) => {
      const isItem = listMarker.test(text.slice(l.start, l.end));
      if (i === 0 || l.afterBlank) {
        starts.push({ start: l.start, basis: "blank lines" });
        inList = isItem;
      } else if (isItem) {
        // A list item starts its own paragraph, however it is indented.
        starts.push({ start: l.start, basis: "list" });
        inList = true;
      } else if (inList && l.indent > lines[i - 1].indent - 1) {
        // The run-on lines of a list item, set in under its marker.
      } else if (l.indent >= base + 2 && lines[i - 1].indent < base + 2) {
        starts.push({ start: l.start, basis: "indentation" });
        inList = false;
      } else if (inList && l.indent < lines[i - 1].indent) inList = false;
    });
    // No paragraph marks at all: neither a second start, nor a first line set in, nor a heading.
    const firstSetIn = lines.length > 1 && lines[0].indent >= base + 2 && lines[1].indent < base + 2;
    if (starts.length < 2 && !firstSetIn && lines.length > 1 && !lines.some((l) => headingDepth(text.slice(l.start, l.end)) !== null)) return null;
    const lastEnd = lines[lines.length - 1].end;
    starts.forEach((s, i) => raw.push({ page: p.page, start: s.start, end: starts[i + 1]?.start ?? lastEnd, basis: s.basis }));
  }
  // Split each span at its heading lines. A bare "Chapter 2" takes the short
  // title line that follows it, even when that line was laid out as its own block.
  const bare = /^(?:#{1,6}\s*)?(?:ບົດທີ|ພາກທີ|บทที่|Chapter|CHAPTER|Part|PART|第.{1,4}[章编篇部])\s*[\dIVXLCivxlc໐-໙๐-๙]*\s*$/u;
  const spans: Span[] = [];
  let pendingBare: Span | null = null;
  const pushBody = (r: Span, start: number, end: number) => {
    const t = trim(text, start, end);
    if (t.start >= t.end) return;
    const body = text.slice(t.start, t.end);
    if (letterCount(body) < 2 || pageNumber.test(body) || running.has(runningKey(body))) return;
    if (body.split("\n").every((l) => !l.trim() || running.has(runningKey(l)))) return;
    spans.push({ ...r, start: t.start, end: t.end, heading: undefined });
  };
  for (const r of raw) {
    const { start, end } = trim(text, r.start, r.end);
    if (start >= end) continue;
    if (r.heading) {
      spans.push({ ...r, start, end });
      pendingBare = null;
      continue;
    }
    let bodyStart = start;
    let at = start;
    while (at < end) {
      const nl = text.indexOf("\n", at);
      const lineEnd = nl < 0 || nl > end ? end : nl;
      const { start: ls, end: le } = trim(text, at, lineEnd);
      const line = text.slice(ls, le);
      if (ls < le) {
        if (pendingBare && ls === trim(text, bodyStart, end).start && le - ls <= 60 && headingDepth(line) === null) {
          pendingBare.end = le;
          pendingBare = null;
          bodyStart = lineEnd;
        } else {
          pendingBare = null;
          const depth = notHeadings.has(`${p.page}:${ls}`) ? null : headingDepth(line);
          if (depth !== null) {
            pushBody(r, bodyStart, ls);
            const h: Span = { page: p.page, start: ls, end: le, heading: depth, basis: "headings" };
            spans.push(h);
            if (bare.test(line)) pendingBare = h;
            bodyStart = lineEnd;
            // A heading that wraps: what is left of its block is one short line, with no full stop before it.
            const rest = trim(text, lineEnd, end);
            const restText = text.slice(rest.start, rest.end);
            if (!pendingBare && rest.start < rest.end && !restText.includes("\n") && restText.length <= 70 && !terminal.test(line) && headingDepth(restText) === null) {
              h.end = rest.end;
              bodyStart = end;
              at = end;
              break;
            }
          }
        }
      }
      at = lineEnd + 1;
    }
    pushBody(r, bodyStart, end);
  }
  if (!spans.some((s) => !s.heading) && !spans.some((s) => s.heading)) return null;
  return { spans, regions };
}

/** A line as it repeats from page to page: digits and spacing ignored. */
export const runningKey = (line: string) => line.replace(/[\d໐-໙๐-๙]+/gu, "#").replace(/\s+/gu, " ").trim().toLowerCase();

/** Running headers and footers: a first or last line that recurs on many pages. */
export function runningLines(pages: FinderPage[]) {
  const counts = new Map<string, number>();
  const readable = pages.filter((p) => p.readable);
  for (const p of readable) {
    const lines = p.text.split("\n").map((l) => l.trim()).filter(Boolean);
    const edge = new Set([...lines.slice(0, 2), ...lines.slice(-2)].map(runningKey));
    for (const k of edge) if (k.length >= 4) counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const min = Math.max(3, Math.ceil(readable.length * 0.3));
  return new Set([...counts].filter(([, n]) => n >= min).map(([k]) => k));
}

/**
 * The numbered heading lines that are body text after all, as "page:offset".
 * The numbered headings are taken in reading order and the longest chain whose
 * numbering runs on is kept; a numbered line off that chain is body text.
 */
export function offChainHeadings(pages: FinderPage[], running: Set<string>) {
  const numbered: { key: string; nums: number[] }[] = [];
  for (const p of pages) {
    if (!p.readable) continue;
    for (const s of spansOf(p, running)?.spans ?? []) {
      if (!s.heading) continue;
      const nums = headingNumbers(p.text.slice(s.start, s.end));
      if (nums) numbered.push({ key: `${p.page}:${s.start}`, nums });
    }
  }
  const notHeadings = new Set(numbered.map((h) => h.key));
  const best = new Array<number>(numbered.length).fill(1);
  const prev = new Array<number>(numbered.length).fill(-1);
  for (let j = 0; j < numbered.length; j++)
    for (let i = Math.max(0, j - 400); i < j; i++)
      if (best[i] + 1 > best[j] && followsNumbering(numbered[i].nums, numbered[j].nums)) {
        best[j] = best[i] + 1;
        prev[j] = i;
      }
  let end = -1;
  for (let j = 0; j < numbered.length; j++) if (end < 0 || best[j] > best[end]) end = j;
  for (let j = end; j >= 0; j = prev[j]) notHeadings.delete(numbered[j].key);
  return notHeadings;
}

export type FinderResult = { slices: Slice[]; stats: FinderStats };
export type FinderStats = {
  pages: number;
  unreadable: number;
  pageFallback: number;
  paragraphs: number;
  crossPage: number;
  sections: number;
  regions: number;
  basis: Record<string, number>;
};

export function findSlices(input: FinderInput, now = Date.now()): FinderResult {
  const out: Slice[] = [];
  const stats: FinderStats = {
    pages: input.pages.length,
    unreadable: 0,
    pageFallback: 0,
    paragraphs: 0,
    crossPage: 0,
    sections: 0,
    regions: 0,
    basis: {},
  };
  const byPage = new Map(input.pages.map((p) => [p.page, p]));
  const digestsFor = (pages: number[]) =>
    Object.fromEntries(pages.map((p) => [String(p), input.pageDigests[String(p)] ?? ""]));
  const base = (level: Slice["level"], start: Slice["start"], end: Slice["end"], extra: Partial<Slice>): Slice => {
    const pages: number[] = [];
    for (let p = start.page; p <= end.page; p++) pages.push(p);
    return {
      id: "f" + hash(`${input.version}|${level}|${start.page}:${start.offset}|${end.page}:${end.offset}|${extra.region ? JSON.stringify(extra.region.box) : ""}`),
      itemId: input.itemId,
      assetId: input.assetId,
      version: input.version,
      level,
      start,
      end,
      text: "",
      pageDigests: digestsFor(pages),
      maker: "finder",
      createdAt: now,
      updatedAt: now,
      ...extra,
    } as Slice;
  };

  // Paragraphs and headings, page by page, joined across page breaks.
  type Para = Span & { endPage: number; endOffset: number; text: string };
  const paragraphs: Para[] = [];
  const headings: { depth: number; title: string; page: number; offset: number }[] = [];
  let last: Para | null = null;
  let lastPage = -1;
  const running = runningLines(input.pages);
  const notHeadings = offChainHeadings(input.pages, running);

  for (const p of input.pages) {
    if (!p.readable) {
      stats.unreadable++;
      stats.pageFallback++;
      out.push(base("page", { page: p.page, offset: 0 }, { page: p.page, offset: p.text.length }, { unreadable: true, basis: "unreadable" }));
      last = null;
      continue;
    }
    const found = spansOf(p, running, notHeadings);
    if (!found || !found.spans.some((s) => !s.heading)) {
      stats.pageFallback++;
      out.push(base("page", { page: p.page, offset: 0 }, { page: p.page, offset: p.text.length }, { text: p.text.trim(), basis: "page" }));
      for (const h of found?.spans.filter((s) => s.heading) ?? [])
        headings.push({ depth: h.heading!, title: p.text.slice(h.start, h.end).replace(/^#+\s*/u, "").replace(/\s+/gu, " "), page: p.page, offset: h.start });
      last = null;
      continue;
    }
    for (const r of found.regions) {
      stats.regions++;
      out.push(
        base("region", { page: p.page, offset: r.start }, { page: p.page, offset: r.end }, {
          region: { page: p.page, box: r.box! },
          text: p.text.slice(r.start, r.end).trim(),
          basis: r.basis,
        }),
      );
    }
    found.spans.forEach((s, i) => {
      const text = p.text.slice(s.start, s.end);
      if (s.heading) {
        headings.push({ depth: s.heading, title: text.replace(/^#+\s*/u, "").replace(/\s+/gu, " "), page: p.page, offset: s.start });
        last = null;
        return;
      }
      const first = i === found.spans.findIndex((x) => !x.heading) && found.spans.slice(0, i).every((x) => !x.heading);
      const rawLineStart = p.text.lastIndexOf("\n", s.start - 1) + 1;
      const indented = s.start - rawLineStart >= 2 && s.basis === "indentation";
      if (first && last && lastPage === p.page - 1 && !terminal.test(last.text) && !indented && !/^[-•·*]\s/u.test(text)) {
        const sep = /[\p{Script=Han}\p{Script=Thai}\p{Script=Lao}]$/u.test(last.text) ? "" : " ";
        last.text = last.text + sep + text;
        last.endPage = p.page;
        last.endOffset = s.end;
        stats.crossPage++;
        return;
      }
      const para: Para = { ...s, endPage: p.page, endOffset: s.end, text };
      paragraphs.push(para);
      last = para;
    });
    // Only the page's last paragraph can run on to the next page.
    const tail = found.spans[found.spans.length - 1];
    if (tail?.heading) last = null;
    lastPage = p.page;
  }
  for (const para of paragraphs) {
    stats.paragraphs++;
    stats.basis[para.basis] = (stats.basis[para.basis] ?? 0) + 1;
    out.push(
      base("paragraph", { page: para.page, offset: para.start }, { page: para.endPage, offset: para.endOffset }, {
        text: para.text.replace(/[ \t]*\n[ \t]*/gu, "\n").trim(),
        basis: para.basis,
        ...(para.box && para.endPage === para.page ? { region: { page: para.page, box: para.box } } : {}),
      }),
    );
  }

  // Sections: from the bookmarks when the PDF has them, otherwise from the headings.
  type Head = { depth: number; title: string; page: number; offset: number; basis: string };
  let heads: Head[];
  // Bookmarks that only number slides or pages say nothing about sections.
  const outlineUsable =
    !!input.outline?.length &&
    input.outline.filter((o) => /^(?:slide|page|幻灯片|第)\s*\d+\s*页?$/iu.test(o.title.trim()) || /^\d+$/u.test(o.title.trim())).length <
      input.outline.length / 2;
  if (outlineUsable) {
    heads = input.outline!.map((o) => {
      const page = byPage.get(o.page);
      let offset = 0;
      if (page) {
        const { key, map } = searchKey(page.text);
        const at = key.indexOf(searchKey(o.title).key);
        if (at >= 0) offset = map[at];
      }
      return { depth: o.depth, title: o.title.trim(), page: o.page, offset, basis: "outline" };
    });
  } else heads = headings.map((h) => ({ ...h, basis: "headings" }));
  const lastP = input.pages[input.pages.length - 1];
  heads.forEach((h, i) => {
    const next = heads.slice(i + 1).find((x) => x.depth <= h.depth);
    const end = next ? { page: next.page, offset: next.offset } : { page: lastP?.page ?? h.page, offset: lastP?.text.length ?? 0 };
    if (end.page < h.page || (end.page === h.page && end.offset < h.offset)) return;
    stats.sections++;
    stats.basis[`section:${h.basis}`] = (stats.basis[`section:${h.basis}`] ?? 0) + 1;
    out.push(base("section", { page: h.page, offset: h.offset }, end, { title: h.title, depth: h.depth, basis: h.basis }));
  });

  out.sort((a, b) => a.start.page - b.start.page || a.start.offset - b.start.offset || (a.level === "section" ? -1 : 1));
  return { slices: out, stats };
}
