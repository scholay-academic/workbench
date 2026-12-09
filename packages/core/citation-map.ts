/**
 * The citation map's rules (distillation, 6.5): which sentence cites which
 * work. A sentence ends at a CJK stop anywhere or at a Latin stop before a
 * space; a citation placed straight after a stop belongs to the sentence
 * before it.
 *
 * `readable` and the LaTeX `citingSentences` are brought from the earlier code
 * base (desktop/project-writing.ts at pre-rewrite), unchanged. The Markdown
 * reader is new: the same rule over Pandoc citations.
 */
import { markdownCitations } from "./citations.ts";

const CITE = /\\([a-zA-Z]*cite[a-zA-Z]*)\*?(?:\s*\[[^\]]*\])*\s*\{([^}]*)\}/g;
/** Where a sentence ends: CJK stops anywhere, a Latin stop before a space or the end. */
const STOP = /[。！？!?]|\.(?=\s|$)/g;

/** LaTeX reduced to the words a reader sees, for showing a sentence outside the manuscript. */
export const readable = (tex: string) =>
  tex
    .replace(CITE, "")
    .replace(/\\(?:label|ref|eqref|footnote|index)\s*\{[^}]*\}/g, "")
    .replace(/\\[a-zA-Z]+\*?(?:\s*\[[^\]]*\])*\s*\{([^{}]*)\}/g, "$1")
    .replace(/\\[a-zA-Z]+\*?/g, "")
    .replace(/[{}~]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/ ([.,;:!?。，；：！？])/g, "$1")
    .trim();

export type CitingSentence = { text: string; keys: string[] };

/**
 * The sentences of a LaTeX file that cite something, in order, each with the
 * keys it cites.
 */
export function citingSentences(source: string): CitingSentence[] {
  const out: CitingSentence[] = [];
  const tex = source.replace(/(?<!\\)%.*$/gm, "");
  for (const paragraph of tex.split(/\n[ \t]*\n/)) {
    const stops = [...paragraph.matchAll(STOP)].map((m) => m.index! + 1);
    const found = new Map<number, { end: number; keys: string[] }>();
    for (const m of paragraph.matchAll(CITE)) {
      if (m[1] === "nocite") continue;
      const keys = m[2]
        .split(",")
        .map((k) => k.trim())
        .filter((k) => k && k !== "*" && !k.includes("#"));
      if (!keys.length) continue;
      const at = m.index!,
        after = at + m[0].length;
      let last = stops.filter((s) => s <= at).length - 1;
      // "…ends here.\cite{a}": nothing but space since the stop.
      if (last >= 0 && !paragraph.slice(stops[last], at).trim()) last--;
      const start = last >= 0 ? stops[last] : 0,
        end = stops.find((s) => s >= after) ?? paragraph.length;
      const sentence = found.get(start) ?? { end, keys: [] };
      sentence.end = Math.max(sentence.end, end);
      for (const k of keys)
        if (!sentence.keys.includes(k)) sentence.keys.push(k);
      found.set(start, sentence);
    }
    for (const [start, { end, keys }] of [...found].sort(
      (a, b) => a[0] - b[0],
    )) {
      const text = readable(paragraph.slice(start, end));
      if (text) out.push({ text: text.slice(0, 600), keys });
    }
  }
  return out;
}

/** Markdown reduced to the words a reader sees. */
export const readableMarkdown = (md: string) =>
  md
    .replace(/^:::.*$/gm, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/(`+)([^`\n]+)\1\{=(?:latex|tex)\}/g, (whole, ticks: string, tex: string) => readable(tex))
    .replace(/\\([\\`*_[\]<>#|@^~$&{}])/g, "$1")
    .replace(/\[\^[^\]]+\]/g, "")
    .replace(/!\[[^\]]*\]\([^)]*\)(\{[^}]*\})?/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\{[^}]*\}/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/(\*\*|__|\*|_|`)/g, "")
    .replace(/\s+/g, " ")
    .replace(/ ([.,;:!?。，；：！？])/g, "$1")
    .trim();

/** A Markdown text cut at blank lines, a fenced block kept whole; each piece with where it starts. */
function markdownBlocks(source: string) {
  const out: { from: number; text: string }[] = [];
  let at = 0;
  let start = -1;
  let fence: string | null = null;
  const flush = (end: number) => {
    if (start >= 0) out.push({ from: start, text: source.slice(start, end).replace(/\n+$/, "") });
    start = -1;
  };
  for (const line of source.split("\n")) {
    const open = /^(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (open && open[1].startsWith(fence) && !line.slice(open[1].length).trim()) fence = null;
    } else if (open) {
      if (start < 0) start = at;
      fence = open[1];
    } else if (!line.trim()) flush(at);
    else if (start < 0) start = at;
    at += line.length + 1;
  }
  flush(source.length);
  return out;
}

/** The sentences of a Markdown file that cite something, in order, each with the keys it cites. */
export function markdownCitingSentences(source: string): CitingSentence[] {
  const out: CitingSentence[] = [];
  const all = markdownCitations(source);
  for (const { from, text: paragraph } of markdownBlocks(source)) {
    // A raw LaTeX block is LaTeX: its sentences are read by the LaTeX rule.
    const rawBlock = /^(`{3,}|~{3,})[ \t]*\{=(?:latex|tex)\}[ \t]*\n([\s\S]*)\n\1[ \t]*$/.exec(paragraph);
    if (rawBlock) {
      out.push(...citingSentences(rawBlock[2]));
      continue;
    }
    // Citations of this paragraph, as places in it; a group's keys together.
    const groups = new Map<number, { end: number; keys: string[] }>();
    for (const c of all) {
      if (c.start < from || c.end > from + paragraph.length) continue;
      const g = groups.get(c.start - from) ?? { end: c.end - from, keys: [] };
      if (!g.keys.includes(c.key)) g.keys.push(c.key);
      groups.set(c.start - from, g);
    }
    if (!groups.size) continue;
    // A locator such as "p. 3" is not the end of a sentence: stops are looked for outside the citations.
    let masked = paragraph;
    for (const [at, g] of groups) masked = masked.slice(0, at) + " ".repeat(g.end - at) + masked.slice(g.end);
    const stops = [...masked.matchAll(STOP)].map((m) => m.index! + 1);
    const found = new Map<number, { end: number; keys: string[] }>();
    for (const [at, g] of [...groups].sort((a, b) => a[0] - b[0])) {
      let last = stops.filter((s) => s <= at).length - 1;
      if (last >= 0 && !masked.slice(stops[last], at).trim()) last--;
      const start = last >= 0 ? stops[last] : 0,
        end = stops.find((s) => s >= g.end) ?? paragraph.length;
      const sentence = found.get(start) ?? { end, keys: [] };
      sentence.end = Math.max(sentence.end, end);
      for (const k of g.keys) if (!sentence.keys.includes(k)) sentence.keys.push(k);
      found.set(start, sentence);
    }
    for (const [start, { end, keys }] of [...found].sort((a, b) => a[0] - b[0])) {
      // The words without their citations.
      let text = "";
      let i = start;
      for (const [at, g] of [...groups].sort((a, b) => a[0] - b[0])) {
        if (at < start || at >= end) continue;
        text += paragraph.slice(i, at);
        i = g.end;
      }
      text = readableMarkdown(text + paragraph.slice(i, end));
      if (text) out.push({ text: text.slice(0, 600), keys });
    }
  }
  return out;
}

export const citingSentencesIn = (text: string, path: string) =>
  /\.(md|markdown)$/i.test(path) ? markdownCitingSentences(text) : citingSentences(text);

/** The citation map of one moment of a manuscript (distillation, 6.5). */
export type CitationMap = {
  manuscript: string | null;
  basis: "citations" | "reference-list";
  note?: string;
  /** The row of the history mapped; absent for the text on disk. */
  rowId?: string;
  chapters: {
    path: string;
    title: string;
    /** False when this version's text of the chapter was not kept. */
    kept: boolean;
    sentences: { id: string; text: string; keys: string[]; fresh?: boolean }[];
  }[];
  sources: {
    key: string;
    title: string;
    reference: string;
    itemId: string | null;
    /** In the project, in the library only, or unknown to the library (no itemId). */
    inScope: boolean;
    confident: boolean;
    uses: number;
    fresh?: boolean;
  }[];
  uncited: { itemId: string; title: string }[];
  /** Compared with the row before: works no longer cited. */
  since?: { rowId: string; dropped: { key: string; title: string }[] };
};

/**
 * The sentence one citation sits in, by the same rule as the map: read from
 * the paragraph around it, without the citations, for showing beside a list
 * of works. `start` and `end` are the citation's place in the whole text.
 */
export function citingSentenceAt(source: string, path: string, start: number, end: number): string {
  const markdown = /\.(md|markdown)$/i.test(path);
  // The paragraph: between the blank lines around the citation.
  const before = source.slice(0, start);
  const gap = /\n[ \t]*\n/g;
  let from = 0;
  for (const m of before.matchAll(gap)) from = m.index! + m[0].length;
  gap.lastIndex = end;
  const next = gap.exec(source);
  const to = next ? next.index : source.length;
  const paragraph = source.slice(from, to);
  const at = start - from,
    after = end - from;
  // Citations of the paragraph, as places in it: no stop is looked for inside one.
  const cites: [number, number][] = markdown
    ? markdownCitations(paragraph).map((c) => [c.start, c.end] as [number, number])
    : [...paragraph.matchAll(CITE)].map((m) => [m.index!, m.index! + m[0].length] as [number, number]);
  let masked = paragraph;
  for (const [s, e] of cites) masked = masked.slice(0, s) + " ".repeat(e - s) + masked.slice(e);
  const stops = [...masked.matchAll(STOP)].map((m) => m.index! + 1);
  let last = stops.filter((s) => s <= at).length - 1;
  // "…ends here.[@a]": a citation straight after a stop belongs to the sentence before it.
  if (last >= 0 && !masked.slice(stops[last], at).trim()) last--;
  const s0 = last >= 0 ? stops[last] : 0,
    s1 = stops.find((s) => s >= after) ?? paragraph.length;
  if (!markdown) return readable(paragraph.slice(s0, s1)).slice(0, 600);
  let text = "";
  let i = s0;
  for (const [s, e] of [...cites].sort((a, b) => a[0] - b[0])) {
    if (s < s0 || s >= s1) continue;
    text += paragraph.slice(i, s);
    i = e;
  }
  return readableMarkdown(text + paragraph.slice(i, s1)).slice(0, 600);
}
