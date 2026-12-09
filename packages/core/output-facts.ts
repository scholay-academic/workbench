/**
 * The measured facts of a PDF or Word output, and two outputs compared fact by fact (roadmap D3): what a
 * person's review of a layout rests on, read from the file itself and not from the build that made it. Pure:
 * the engine reads the file and runs the programs (`engine/outputs/inspect.ts`) and hands their text here.
 *
 * Nothing here judges a layout against a school's or a publisher's requirements. It says what is in the file,
 * and for two files what is the same and what differs; whether that meets the approved format is a person's
 * review. Labels and messages are English, marked for the catalogues; values are data (numbers, names, text
 * of the file) and are shown as they are.
 */
import { z } from "zod/v4";

export const outputKinds = ["pdf", "word"] as const;
export type OutputKind = (typeof outputKinds)[number];

/** What an item of a fact is, so that the places where two files differ can be named. */
export const factUnits = ["page", "paragraph", "note", "section", "part", "image", "caption", "file", "style"] as const;

export const FactSchema = z.object({
  /** Stable across files: `pdf.pages`, `word.notes`, `word.paginated.pdf.pages`. */
  id: z.string(),
  /** English, translated by the interface. */
  label: z.string(),
  /** The fact in short, as data: a count, names, a list of counts. */
  value: z.string(),
  /** One entry per page, note, paragraph…, compared position by position; long text is given by its digest. */
  items: z.array(z.string()).optional(),
  unit: z.enum(factUnits).optional(),
  /** The program that laid the file out before it was measured, when not the file's own (Word paginated by LibreOffice). */
  via: z.string().optional(),
});
export type Fact = z.infer<typeof FactSchema>;

/** A message for a person: English with its values, translated by the interface. */
export const NoteSchema = z.object({ text: z.string(), vars: z.record(z.string(), z.union([z.string(), z.number()])).optional() });
export type Note = z.infer<typeof NoteSchema>;

/** What was not measured, and why: the facts (labels) left out and the reason. */
export const UnmeasuredSchema = z.object({ facts: z.array(z.string()), why: NoteSchema });
export type Unmeasured = z.infer<typeof UnmeasuredSchema>;

export const InspectionSchema = z.object({
  kind: z.enum(outputKinds),
  facts: z.array(FactSchema),
  measured: z.array(NoteSchema),
  notMeasured: z.array(UnmeasuredSchema),
});
export type Inspection = z.infer<typeof InspectionSchema>;

export const RowSchema = z.object({
  id: z.string(),
  label: z.string(),
  via: z.string().optional(),
  unit: z.enum(factUnits).optional(),
  same: z.boolean(),
  /** The value in each file; empty when the fact was measured in one file only. */
  reference: z.string(),
  candidate: z.string(),
  /** Measured in both files. */
  both: z.boolean(),
  /** Positions (from 1) of the items that differ, the first 40; and how many differ in all, counting items one file lacks. */
  differ: z.array(z.number()).optional(),
  differCount: z.number().optional(),
});
export type Row = z.infer<typeof RowSchema>;

type Hash = (text: string) => string;

const cut = (s: string, n = 160) => (s.length > n ? `${s.slice(0, n)}…` : s);
const counts = (xs: string[]) => {
  const m = new Map<string, number>();
  for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1);
  return [...m.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, n]) => `${k}: ${n}`).join("; ");
};
const unique = (xs: string[]) => [...new Set(xs)].sort();

// PDF ----------------------------------------------------------------------------------------------------------

/** pdfinfo's "Key: value" lines. */
export function parsePdfInfo(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const at = line.indexOf(":");
    if (at > 0) out[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  return out;
}

/** pdftotext's pages, split at form feeds, the empty one after the last dropped. */
export function pdfPages(text: string): string[] {
  const pages = text.split("\f");
  if (pages.length > 1 && pages.at(-1)!.trim() === "") pages.pop();
  return pages;
}

/** pdffonts' table: each font's name (its subset prefix dropped) and whether it is embedded. */
export function parsePdfFonts(text: string): { name: string; embedded: boolean }[] {
  return text
    .split("\n")
    .slice(2)
    .filter((l) => l.trim())
    .map((l) => {
      const c = l.trim().split(/\s+/);
      // The columns end with: emb sub uni object-id generation.
      return { name: c[0].replace(/^[A-Z]{6}\+/, ""), embedded: c.at(-5) === "yes" };
    });
}

/** pdfimages -list: each image's page, size and colour. */
export function parsePdfImages(text: string): string[] {
  return text
    .split("\n")
    .slice(2)
    .filter((l) => l.trim())
    .map((l) => {
      const c = l.trim().split(/\s+/);
      return `p${c[0]} ${c[3]}x${c[4]} ${c[5]}`;
    });
}

const romans: Record<string, number> = { i: 1, v: 5, x: 10, l: 50, c: 100, d: 500, m: 1000 };
/** A Roman numeral's value, or null when the letters do not make one in the usual form. */
export function romanValue(s: string): number | null {
  const t = s.toLowerCase();
  if (!/^m{0,3}(cm|cd|d?c{0,3})(xc|xl|l?x{0,3})(ix|iv|v?i{0,3})$/.test(t) || !t) return null;
  let n = 0;
  for (let i = 0; i < t.length; i++) {
    const v = romans[t[i]];
    n += v < (romans[t[i + 1]] ?? 0) ? -v : v;
  }
  return n;
}

type Printed = { text: string; style: "arabic" | "roman"; n: number };
const numberAlone = /^[\s\-–—]*([0-9]{1,5}|[ivxlcdmIVXLCDM]{1,8})[\s\-–—]*$/;
const numberWords = /^(?:Page|page|第)\s*([0-9]{1,5})\s*(?:页)?(?:\s*(?:of|\/|共)\s*[0-9]{1,5}\s*页?)?$/;
const asPrinted = (token: string): Printed | null => {
  const t = token.trim();
  const m = numberAlone.exec(t) ?? numberWords.exec(t);
  if (!m) return null;
  if (/^[0-9]+$/.test(m[1])) return { text: m[1], style: "arabic", n: Number(m[1]) };
  const n = romanValue(m[1]);
  return n ? { text: m[1], style: "roman", n } : null;
};

/**
 * The page number printed on a page, read from its text in layout order: the last line, or the first, when it
 * is a number by itself ("12", "- 12 -", "xii", "Page 12"); else a number set apart at either end of that line
 * by a wide gap, as a running header with its number. Null when none is found: a page without a number, or one
 * this reading cannot tell.
 */
export function printedNumber(lines: string[]): Printed | null {
  const first = lines[0] ?? "";
  const last = lines.at(-1) ?? "";
  for (const l of [last, first]) {
    const p = asPrinted(l);
    if (p) return p;
  }
  for (const l of [last, first]) {
    const parts = l.trim().split(/\s{4,}/);
    if (parts.length < 2) continue;
    for (const end of [parts.at(-1)!, parts[0]]) {
      const p = asPrinted(end);
      if (p && /^[0-9]+$|^[ivxlcdm]+$/i.test(p.text)) return p;
    }
  }
  return null;
}

/**
 * Runs of printed page numbers: pages whose number goes up by one in the same style. A new run starts where
 * the style changes, the count goes back (a restart) or jumps, or a page has no number.
 */
export function numberRuns(printed: (Printed | null)[]): string[] {
  const runs: string[] = [];
  let start = -1;
  const close = (end: number) => {
    if (start < 0) return;
    const a = printed[start]!, b = printed[end]!;
    runs.push(start === end ? `p${start + 1}: ${a.text}` : `p${start + 1}–${end + 1}: ${a.text}–${b.text}`);
    start = -1;
  };
  printed.forEach((p, i) => {
    const prev = i > 0 ? printed[i - 1] : null;
    if (!p) return close(i - 1);
    if (start >= 0 && prev && (prev.style !== p.style || p.n !== prev.n + 1)) close(i - 1);
    if (start < 0) start = i;
  });
  close(printed.length - 1);
  return runs;
}

export type PdfRead = {
  info?: string;
  text?: string;
  fonts?: string;
  images?: string;
  /** The digest of each page drawn at 72 dpi. */
  pixels?: string[];
};

export const pdfLabels = {
  pages: /* i18n */ "Pages",
  pageSize: /* i18n */ "Page size",
  text: /* i18n */ "Text of each page, in layout order",
  blank: /* i18n */ "Pages without text",
  firstLines: /* i18n */ "First line of each page (running headers)",
  lastLines: /* i18n */ "Last line of each page",
  pageNumbers: /* i18n */ "Page numbers printed, in runs (a new run is a restart or a change of style)",
  fonts: /* i18n */ "Fonts",
  fontsNotEmbedded: /* i18n */ "Fonts not embedded",
  images: /* i18n */ "Images: page, size and colour of each",
  pixels: /* i18n */ "Each page drawn at 72 dpi in grey, pixel for pixel",
};

/** The facts of a PDF from what the programs printed; a piece that was not read gives no fact. */
export function pdfFacts(read: PdfRead, hash: Hash): Fact[] {
  const out: Fact[] = [];
  if (read.info !== undefined) {
    const info = parsePdfInfo(read.info);
    out.push({ id: "pdf.pages", label: pdfLabels.pages, value: info.Pages ?? "" });
    out.push({ id: "pdf.pageSize", label: pdfLabels.pageSize, value: info["Page size"] ?? "" });
  }
  if (read.text !== undefined) {
    const pages = pdfPages(read.text);
    const lines = pages.map((p) => p.split("\n").map((l) => l.trimEnd()).filter((l) => l.trim()));
    out.push({ id: "pdf.text", label: pdfLabels.text, value: String(pages.length), items: pages.map(hash), unit: "page" });
    out.push({ id: "pdf.blank", label: pdfLabels.blank, value: lines.flatMap((l, i) => (l.length ? [] : [String(i + 1)])).join(", ") });
    const first = lines.map((l) => cut(l[0]?.trim() ?? "", 120));
    out.push({ id: "pdf.firstLines", label: pdfLabels.firstLines, value: String(new Set(first).size), items: first, unit: "page" });
    out.push({ id: "pdf.lastLines", label: pdfLabels.lastLines, value: String(new Set(lines.map((l) => l.at(-1)?.trim() ?? "")).size), items: lines.map((l) => cut(l.at(-1)?.trim() ?? "", 120)), unit: "page" });
    const printed = lines.map(printedNumber);
    out.push({ id: "pdf.pageNumbers", label: pdfLabels.pageNumbers, value: numberRuns(printed).join("; "), items: printed.map((p) => p?.text ?? ""), unit: "page" });
  }
  if (read.fonts !== undefined) {
    const fonts = parsePdfFonts(read.fonts);
    out.push({ id: "pdf.fonts", label: pdfLabels.fonts, value: unique(fonts.map((f) => f.name)).join(", ") });
    out.push({ id: "pdf.fontsNotEmbedded", label: pdfLabels.fontsNotEmbedded, value: unique(fonts.filter((f) => !f.embedded).map((f) => f.name)).join(", ") });
  }
  if (read.images !== undefined) {
    const images = parsePdfImages(read.images);
    out.push({ id: "pdf.images", label: pdfLabels.images, value: String(images.length), items: images, unit: "image" });
  }
  if (read.pixels) out.push({ id: "pdf.pixels", label: pdfLabels.pixels, value: String(read.pixels.length), items: read.pixels, unit: "page" });
  return out;
}

// Word ---------------------------------------------------------------------------------------------------------

const attr = (xml: string, tag: string, name: string) => [...xml.matchAll(new RegExp(`<${tag}\\b[^>]*\\b${name}="([^"]*)"`, "g"))].map((m) => m[1]);
const runText = (xml: string) => [...xml.matchAll(/<w:t\b[^>]*>([^<]*)<\/w:t>/g)].map((t) => t[1]).join("");
const paragraphXml = (xml: string) => [...xml.matchAll(/<w:p\b[\s\S]*?<\/w:p>/g)].map((m) => m[0]);
const unescape = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

/** Word's parts as read from the file: the XML of each, and the digest of each picture file. */
export type WordParts = {
  document: string;
  footnotes?: string;
  styles?: string;
  settings?: string;
  /** Every `word/header*.xml` and `word/footer*.xml`, by name. */
  headersFooters: { name: string; xml: string }[];
  media: string[];
};

export const wordLabels = {
  paragraphs: /* i18n */ "Paragraphs of the body, in order",
  markers: /* i18n */ "Footnote markers in the text",
  notes: /* i18n */ "Footnotes, their text in order",
  noteRestart: /* i18n */ "Footnote numbering restart",
  sections: /* i18n */ "Sections: page size, margins, page-number format and start, title page, headers and footers",
  headersFooters: /* i18n */ "Text of headers and footers",
  styles: /* i18n */ "Styles defined",
  paragraphStyles: /* i18n */ "Paragraph styles used, by count",
  fontsLatin: /* i18n */ "Fonts named (Latin)",
  fontsEastAsian: /* i18n */ "Fonts named (East Asian)",
  sizes: /* i18n */ "Font sizes used, by count (half-points)",
  lineSpacing: /* i18n */ "Line spacing used, by count",
  indents: /* i18n */ "Indentation used, by count",
  alignments: /* i18n */ "Alignment used, by count",
  captions: /* i18n */ "Captions, their text in order",
  headings: /* i18n */ "Headings",
  tables: /* i18n */ "Tables",
  pictures: /* i18n */ "Pictures placed",
  media: /* i18n */ "Picture files",
  contents: /* i18n */ "Contents: bookmarks, page references and entries",
  fields: /* i18n */ "Fields Word is asked to update when it opens the file",
  languages: /* i18n */ "Language marks, by count",
};

/** Word's footnote elements that are not notes: the separator lines Word draws above them. */
const noteSeparator = /w:type="(?:separator|continuationSeparator|continuationNotice)"/;

/** A Word file's footnotes as written: the markers in its text, and the notes themselves with their XML. */
export function wordFootnotes(document: string, footnotes = "") {
  const markers = [...document.matchAll(/<w:footnoteReference\b/g)].length;
  // An empty note may be written as one element (<w:footnote w:id="3"/>): it is still a note.
  const notes = [...footnotes.matchAll(/<w:footnote\b([^>]*?)(?:\/>|>([\s\S]*?)<\/w:footnote>)/g)].filter((m) => !noteSeparator.test(m[1])).map((m) => m[2] ?? "");
  return { markers, notes };
}

/** The facts of a Word file from its own parts, as declared in its XML: not as any program lays it out. */
export function wordFacts(parts: WordParts, hash: Hash): Fact[] {
  const doc = parts.document;
  const styles = parts.styles ?? "";
  const settings = parts.settings ?? "";
  const paraXml = paragraphXml(doc);
  const paras = paraXml.map((p) => unescape(runText(p)));
  const written = wordFootnotes(doc, parts.footnotes);
  const notes = written.notes.map((x) => unescape(runText(x)));
  const sections = [...doc.matchAll(/<w:sectPr\b[\s\S]*?<\/w:sectPr>/g)].map((m) =>
    [
      `${attr(m[0], "w:pgSz", "w:w")[0] ?? ""}x${attr(m[0], "w:pgSz", "w:h")[0] ?? ""}`,
      `margins ${["top", "bottom", "left", "right", "header", "footer", "gutter"].map((k) => attr(m[0], "w:pgMar", `w:${k}`)[0] ?? "").join("/")}`,
      `numbering ${attr(m[0], "w:pgNumType", "w:fmt")[0] ?? "decimal"} start=${attr(m[0], "w:pgNumType", "w:start")[0] ?? "continue"}`,
      /<w:titlePg\b(?![^>]*w:val="(?:0|false)")/.test(m[0]) ? "title page" : "",
      `headers ${attr(m[0], "w:headerReference", "w:type").sort().join(",")}`,
      `footers ${attr(m[0], "w:footerReference", "w:type").sort().join(",")}`,
    ]
      .filter(Boolean)
      .join("; "),
  );
  const captions = paras.filter((p) => /^(图|表|Figure|Table|Fig\.)\s*[\d一二三四五六七八九十]/.test(p.trim())).map((p) => cut(p.trim(), 200));
  const headings = paraXml.filter((p) => /<w:pStyle w:val="(?:Heading|heading|标题|\d)/.test(p) || /<w:outlineLvl\b/.test(p)).length;
  const instructions = [...doc.matchAll(/<w:instrText\b[^>]*>([^<]*)<\/w:instrText>/g)].map((m) => m[1]).concat(attr(doc, "w:fldSimple", "w:instr"));
  const dirty = [...doc.matchAll(/<w:(?:fldChar|fldSimple)\b[^>]*w:dirty="(?:true|1|on)"/g)].length;
  const update = /<w:updateFields\b(?![^>]*w:val="(?:false|0|off)")/.test(settings);
  const fieldKinds = counts(instructions.map((i) => i.trim().split(/\s+/)[0]?.toUpperCase() ?? "").filter(Boolean));
  const headerFooter = [...parts.headersFooters].sort((a, b) => a.name.localeCompare(b.name)).map((p) => `${p.name.replace(/^word\//, "")}: ${cut(paragraphXml(p.xml).map((x) => unescape(runText(x))).filter(Boolean).join(" | "), 200)}`);
  const spacing = [...doc.matchAll(/<w:spacing\b([^>]*)\/>/g)].map((m) => `line=${/w:line="([^"]*)"/.exec(m[1])?.[1] ?? ""} rule=${/w:lineRule="([^"]*)"/.exec(m[1])?.[1] ?? ""}`);
  return [
    { id: "word.paragraphs", label: wordLabels.paragraphs, value: String(paras.length), items: paras.map(hash), unit: "paragraph" },
    { id: "word.markers", label: wordLabels.markers, value: String(written.markers) },
    { id: "word.notes", label: wordLabels.notes, value: String(notes.length), items: notes.map(hash), unit: "note" },
    { id: "word.noteRestart", label: wordLabels.noteRestart, value: unique(attr(settings + doc, "w:numRestart", "w:val")).join(", ") },
    { id: "word.sections", label: wordLabels.sections, value: String(sections.length), items: sections, unit: "section" },
    { id: "word.headersFooters", label: wordLabels.headersFooters, value: String(headerFooter.length), items: headerFooter, unit: "part" },
    { id: "word.styles", label: wordLabels.styles, value: String(unique(attr(styles, "w:style", "w:styleId")).length), items: unique(attr(styles, "w:style", "w:styleId")), unit: "style" },
    { id: "word.paragraphStyles", label: wordLabels.paragraphStyles, value: counts(attr(doc, "w:pStyle", "w:val")) },
    { id: "word.fontsLatin", label: wordLabels.fontsLatin, value: counts(attr(doc + styles, "w:rFonts", "w:ascii")) },
    { id: "word.fontsEastAsian", label: wordLabels.fontsEastAsian, value: counts(attr(doc + styles, "w:rFonts", "w:eastAsia")) },
    { id: "word.sizes", label: wordLabels.sizes, value: counts(attr(doc, "w:sz", "w:val")) },
    { id: "word.lineSpacing", label: wordLabels.lineSpacing, value: counts(spacing) },
    { id: "word.indents", label: wordLabels.indents, value: counts([...doc.matchAll(/<w:ind\b([^>]*)\/>/g)].map((m) => m[1].trim())) },
    { id: "word.alignments", label: wordLabels.alignments, value: counts(attr(doc, "w:jc", "w:val")) },
    { id: "word.captions", label: wordLabels.captions, value: String(captions.length), items: captions, unit: "caption" },
    { id: "word.headings", label: wordLabels.headings, value: String(headings) },
    { id: "word.tables", label: wordLabels.tables, value: String([...doc.matchAll(/<w:tbl\b/g)].length) },
    { id: "word.pictures", label: wordLabels.pictures, value: String([...doc.matchAll(/<w:drawing\b/g)].length) },
    { id: "word.media", label: wordLabels.media, value: String(parts.media.length), items: [...parts.media].sort(), unit: "file" },
    {
      id: "word.contents",
      label: wordLabels.contents,
      value: `bookmarks ${[...doc.matchAll(/<w:bookmarkStart\b/g)].length}; PAGEREF ${instructions.filter((i) => /^\s*PAGEREF\b/i.test(i)).length}; TOC ${instructions.filter((i) => /^\s*TOC\b/i.test(i)).length}; entries ${paras.filter((p) => /\t\s*[0-9ivxlcdm]+$|\.{5,}\s*[0-9ivxlcdm]+$/i.test(p)).length}`,
    },
    { id: "word.fields", label: wordLabels.fields, value: `updateFields=${update}; dirty=${dirty}${fieldKinds ? `; ${fieldKinds}` : ""}` },
    { id: "word.languages", label: wordLabels.languages, value: counts(attr(doc + styles, "w:lang", "w:val").concat(attr(doc + styles, "w:lang", "w:eastAsia").map((l) => `eastAsia ${l}`))) },
  ];
}

// What was measured --------------------------------------------------------------------------------------------

export const measuredNotes = {
  pdf: { text: /* i18n */ "Read from the PDF with Poppler's programs: page count and size, the text of each page in layout order, its first and last lines, the page numbers printed and where they restart, the fonts and their embedding, and each image." },
  pixels: { text: /* i18n */ "Every page drawn at 72 dpi in grey and compared pixel for pixel: equal pixels mean the pages are drawn the same." },
  word: { text: /* i18n */ "Read from the Word file's own parts: the text, footnotes, sections, headers and footers, declared styles, fonts, sizes, spacing, indentation, captions, tables, pictures, the contents' fields and language marks." },
  paginated: { text: /* i18n */ "The Word file was laid out by LibreOffice into a PDF, and that PDF measured as a PDF is." },
};

export const unmeasuredNotes = {
  layout: /* i18n */ "Whether the layout meets the approved format requirements",
  layoutWhy: /* i18n */ "That is a person's review; nothing here judges a layout",
  wordPages: /* i18n */ "How Microsoft Word itself breaks the pages and draws them",
  wordPagesWhy: /* i18n */ "Scholay does not run Microsoft Word; LibreOffice may break pages differently",
  wordFields: /* i18n */ "Contents and page references as Word would update them",
  wordFieldsWhy: /* i18n */ "Fields are read as stored in the file; Scholay does not update Word's fields",
  noProgram: /* i18n */ "{program} was not found on this computer",
  failed: /* i18n */ "{program} could not read the file",
  noSandbox: /* i18n */ "This system has no sandbox to run the reading programs in",
  noOffice: /* i18n */ "LibreOffice was not found on this computer, so the Word file was not laid out into pages",
  officeFailed: /* i18n */ "LibreOffice could not lay the Word file out into pages",
};

/** The labels of the facts each program gives, for saying what was not measured. */
export const pdfProgramFacts: Record<string, string[]> = {
  pdfinfo: [pdfLabels.pages, pdfLabels.pageSize],
  pdftotext: [pdfLabels.text, pdfLabels.blank, pdfLabels.firstLines, pdfLabels.lastLines, pdfLabels.pageNumbers],
  pdffonts: [pdfLabels.fonts, pdfLabels.fontsNotEmbedded],
  pdfimages: [pdfLabels.images],
  pdftoppm: [pdfLabels.pixels],
};

/** The facts of a PDF that LibreOffice laid out from a Word file: ids under `word.paginated.`. */
export const paginated = (facts: Fact[], via: string): Fact[] => facts.map((f) => ({ ...f, id: `word.paginated.${f.id}`, via }));

// Comparing ----------------------------------------------------------------------------------------------------

/** Positions (from 1) where two lists of items differ, a position one list lacks counting as different. */
export function differingPositions(a: string[], b: string[]) {
  const out: number[] = [];
  for (let i = 0; i < Math.max(a.length, b.length); i++) if (a[i] !== b[i]) out.push(i + 1);
  return out;
}

/**
 * Two files' facts, row by row, in the reference's order and then any fact only the candidate has. A fact is
 * the same when its value and every item are; where items differ, their positions say which pages, notes or
 * paragraphs. A fact measured in one file only is not the same, and says so (`both`: false).
 */
export function compareFacts(reference: Fact[], candidate: Fact[]): Row[] {
  const byId = new Map(candidate.map((f) => [f.id, f]));
  const ids = [...reference.map((f) => f.id), ...candidate.filter((f) => !reference.some((r) => r.id === f.id)).map((f) => f.id)];
  const ref = new Map(reference.map((f) => [f.id, f]));
  return ids.map((id) => {
    const a = ref.get(id), b = byId.get(id);
    const f = (a ?? b)!;
    const row: Row = { id, label: f.label, ...(f.via ? { via: f.via } : {}), ...(f.unit ? { unit: f.unit } : {}), same: false, reference: a?.value ?? "", candidate: b?.value ?? "", both: !!a && !!b };
    if (!a || !b) return row;
    const off = a.items || b.items ? differingPositions(a.items ?? [], b.items ?? []) : [];
    row.same = a.value === b.value && !off.length;
    if (off.length) Object.assign(row, { differ: off.slice(0, 40), differCount: off.length });
    return row;
  });
}

/** Notes said once each, in the order first said. */
export function uniqueNotes<T>(xs: T[]): T[] {
  const seen = new Set<string>();
  return xs.filter((x) => {
    const k = JSON.stringify(x);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
