/**
 * Citations in the manuscript (design, 3a and 5): a citation names a source
 * and a locator. Markdown uses Pandoc's syntax, `[@key, p. 22]`; an imported
 * LaTeX manuscript uses `\cite`-family commands and the thesis's
 * `\pagescite{key}{page}`.
 */
import { isCrossReferenceKey } from "./table-blocks.ts";

/** A page locator names a printed page, or (`pdf`) a page of the PDF itself, which no offset applies to. */
export type Locator = { label: "page"; from: number; to?: number; raw: string; pdf?: true } | { label: "other"; raw: string };
export type Citation = {
  key: string;
  locator: Locator | null;
  /** Where the citation sits in the text: the whole bracket or command. */
  start: number;
  end: number;
  /** Author suppressed (`-@key`). */
  suppress?: boolean;
};

const pageRe = /^(?:p|pp|pg|page|pages|S|s|頁|页|หน้า|ໜ້າ)?\.?\s*(\d+)(?:\s*(?:--|[-–—~])\s*(\d+))?\s*(?:頁|页)?$/u;
/** "第22页", "第22–25页", "第3、9页", "PDF第12页": the first page named is where it opens. */
const ordinalRe = /^(PDF)?\s*第\s*(\d+)(?:\s*(?:--|[-–—~])\s*(\d+))?(?:\s*、\s*\d+(?:\s*(?:--|[-–—~])\s*\d+)?)*\s*[页頁]$/iu;

/** Read a locator: "p. 22", "pp. 22–25", "22", "页 22". Anything else is kept as it was written. */
export function parseLocator(raw: string): Locator | null {
  const s = raw.trim().replace(/^,\s*/, "").replace(/~/g, " ");
  if (!s) return null;
  const m = pageRe.exec(s);
  if (m) return { label: "page", from: Number(m[1]), ...(m[2] ? { to: Number(m[2]) } : {}), raw: s };
  // A list of pages ("664、671", "3, 9"): the first is where it opens.
  const list = /^(?:p|pp|S)?\.?\s*(\d+)(?:\s*(?:--|[-–])\s*(\d+))?(?:\s*[、,，]\s*\d+(?:\s*(?:--|[-–])\s*\d+)?)+$/u.exec(s);
  if (list) return { label: "page", from: Number(list[1]), ...(list[2] ? { to: Number(list[2]) } : {}), raw: s };
  // A page followed by what is on it ("第3页，图2", "22，表3", "PDF第12页，图卡1-2-3"): the page is what comes first.
  const head = s.split(/[，,;；]/)[0].trim();
  const o = ordinalRe.exec(head);
  if (o) return { label: "page", from: Number(o[2]), ...(o[3] ? { to: Number(o[3]) } : {}), raw: s, ...(o[1] ? { pdf: true as const } : {}) };
  if (head !== s) {
    const h = pageRe.exec(head) ?? /^(\d+)(?:\s*(?:--|[-–—~])\s*(\d+))?(?:\s*、\s*\d+(?:\s*(?:--|[-–—~])\s*\d+)?)*$/u.exec(head);
    if (h) return { label: "page", from: Number(h[1]), ...(h[2] ? { to: Number(h[2]) } : {}), raw: s };
  }
  return { label: "other", raw: s };
}

const keyChars = String.raw`[\p{L}\p{N}_][\p{L}\p{N}_:.#$%&\-+?<>~/]*[\p{L}\p{N}_]|[\p{L}\p{N}_]`;

/** Raw LaTeX in Markdown: fenced blocks and code spans marked `{=latex}`, each with where its content starts. */
export function rawLatexIn(text: string): { start: number; content: string; span?: [number, number] }[] {
  const out: { start: number; content: string; span?: [number, number] }[] = [];
  for (const m of text.matchAll(/^(`{3,}|~{3,})[ \t]*\{=(?:latex|tex)\}[ \t]*\n([\s\S]*?)\n\1[ \t]*$/gm)) out.push({ start: m.index! + m[0].indexOf("\n") + 1, content: m[2] });
  for (const m of text.matchAll(/(`+)([^`\n]+)\1\{=(?:latex|tex)\}/g)) out.push({ start: m.index! + m[1].length, content: m[2], span: [m.index!, m.index! + m[0].length] });
  return out;
}

/**
 * Pandoc citations in Markdown: bracketed groups and in-text `@key [p. 3]`.
 * What Markdown cannot say stays LaTeX in a raw block or span, and a
 * citation command in there is a citation as well.
 */
export function markdownCitations(text: string): Citation[] {
  const out: Citation[] = [];
  for (const raw of rawLatexIn(text))
    for (const c of latexCitations(raw.content)) {
      // A raw span that is one citation command is that citation, wrapper and all.
      const whole = raw.span && c.start === 0 && c.end === raw.content.length;
      out.push({ ...c, start: whole ? raw.span![0] : c.start + raw.start, end: whole ? raw.span![1] : c.end + raw.start });
    }
  const masked = text.replace(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1[ \t]*$/gm, (m) => " ".repeat(m.length)).replace(/`+[^`\n]*`+/g, (m) => " ".repeat(m.length));
  const group = new RegExp(String.raw`\[([^\[\]]*?-?@(?:${keyChars})[^\[\]]*)\]`, "gu");
  const taken: [number, number][] = [];
  for (const m of masked.matchAll(group)) {
    const start = m.index!, end = start + m[0].length;
    taken.push([start, end]);
    for (const part of m[1].split(";")) {
      const c = new RegExp(String.raw`(-?)@(${keyChars})(.*)$`, "u").exec(part.trim());
      if (!c) continue;
      out.push({ key: c[2], locator: parseLocator(c[3]), start, end, ...(c[1] ? { suppress: true } : {}) });
    }
  }
  const inText = new RegExp(String.raw`(^|[^\w@\]])@(${keyChars})(?:\s*\[([^\]]*)\])?`, "gmu");
  for (const m of masked.matchAll(inText)) {
    const start = m.index! + m[1].length;
    if (taken.some(([a, b]) => start >= a && start < b)) continue;
    // An e-mail address is not a citation.
    if (/[\w.]$/.test(masked.slice(0, start))) continue;
    out.push({ key: m[2], locator: m[3] !== undefined ? parseLocator(m[3]) : null, start, end: m.index! + m[0].length });
  }
  // `@tbl:id` and `@fig:id` refer to a table or figure of the manuscript, not to a record.
  return out.filter((c) => !isCrossReferenceKey(c.key)).sort((a, b) => a.start - b.start);
}

/** LaTeX citations: `\cite[pre][post]{a,b}` and its family, and `\pagescite{key}{page}`. */
export function latexCitations(text: string): Citation[] {
  const out: Citation[] = [];
  const masked = text.replace(/(^|[^\\])%.*$/gm, (m, p) => p + " ".repeat(m.length - p.length));
  // The thesis's \pagescite[page]{key}; also \pagescite{key}{page}.
  for (const m of masked.matchAll(/\\pagescite\*?(?:\[([^\]]*)\])?\{([^}]+)\}(?:\{([^}]*)\})?/g))
    for (const key of m[2].split(",").map((k) => k.trim()).filter(Boolean))
      out.push({ key, locator: parseLocator(m[1] ?? m[3] ?? ""), start: m.index!, end: m.index! + m[0].length });
  for (const m of masked.matchAll(/\\(?:[a-zA-Z]*cite[a-zA-Z]*)\*?(?:\[([^\]]*)\])?(?:\[([^\]]*)\])?\{([^}]+)\}/g)) {
    if (m[0].startsWith("\\pagescite")) continue;
    if (/^\\nocite/.test(m[0])) continue;
    const post = m[2] ?? m[1] ?? "";
    for (const key of m[3].split(",").map((k) => k.trim()).filter(Boolean))
      out.push({ key, locator: parseLocator(post), start: m.index!, end: m.index! + m[0].length });
  }
  return out.sort((a, b) => a.start - b.start);
}

/**
 * The footnotes a thesis in footnote-citation mode prints for these citations: a run
 * of citation commands with nothing between them ("\\cite{a,b}", or
 * "\\pagescite[..]{a}\\pagescite[..]{b}", from "[@a; @b]") is one note; every other
 * citation is a note of its own (reviewer comment 39; the template and the Word
 * exporter both merge runs).
 */
export function latexFootnoteNotes(citations: Citation[]): number {
  let notes = 0;
  let end = -1;
  let start = -1;
  for (const c of citations) {
    if (c.start === start) continue; // another key of the same command
    if (c.start !== end) notes++;
    start = c.start;
    end = c.end;
  }
  return notes;
}

export const citationsIn = (text: string, path: string) =>
  /\.(md|markdown)$/i.test(path) ? markdownCitations(text) : latexCitations(text);

const fold = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
const stop = new Set(["the", "a", "an", "of", "on", "in", "and", "for", "to", "le", "la", "les", "de", "des", "du"]);

/** A readable citation key: first author's family name, year, first word of the title, all in Latin letters where there are any. */
export function citekeyFor(item: { title: string; authors: string; metadata: Record<string, unknown> }) {
  const first = item.authors.split(/\s*;\s*|\s+and\s+/)[0] ?? "";
  const family = first.includes(",") ? first.split(",")[0] : first.split(/\s+/).at(-1) ?? "";
  const englishTitle = String(item.metadata.titleEnglish ?? "");
  const name = fold(family) || fold(String(item.metadata.authorsEnglish ?? "").split(/[;,]/)[0] ?? "") || "src";
  const year = /\d{4}/.exec(String(item.metadata.year ?? ""))?.[0] ?? "nd";
  const word = [item.title, englishTitle]
    .flatMap((t) => t.split(/\s+/))
    .map(fold)
    .find((w) => w.length > 2 && !stop.has(w)) ?? "";
  return `${name}${year}${word}`.slice(0, 40);
}
