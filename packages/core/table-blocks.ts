/**
 * Table blocks: a table written in a chapter as a fenced `table` block, a short
 * head and its rows as CSV. One description, three renderings: the plugin draws
 * it, a build turns it into the table Pandoc reads, and LaTeX later gets it as
 * its own table. Tables are numbered in manuscript order and referred to in the
 * text as `@tbl:id`; nobody writes a table number by hand.
 *
 * ```table
 * id: mix-by-month
 * caption: 各组人数与占比
 * align: lrrr
 * format:
 *   share: "0.0%"
 * ---
 * type,n,share
 * A,12,0.153
 * ```
 */
import yaml from "js-yaml";

export type ColumnFormat = string;
export type TableBlock = {
  id: string;
  caption: string;
  note?: string;
  align: ("l" | "c" | "r")[];
  format: Record<string, ColumnFormat>;
  header: string[];
  rows: string[][];
};
export type FoundBlock = { start: number; end: number; source: string; block?: TableBlock; problem?: string };

const fence = /^(`{3,}|~{3,})[ \t]*table[ \t]*\n([\s\S]*?)\n\1[ \t]*$/gm;
const idRule = /^[a-z0-9][a-z0-9-]*$/;
/** A cross-reference: `@tbl:id`, or `@fig:id`, which a later step will number. Not a citation. */
export const crossReference = /(^|[^\w@])@(tbl|fig):([a-z0-9][a-z0-9-]*)/g;
export const isCrossReferenceKey = (key: string) => /^(tbl|fig):/.test(key);

/** RFC 4180 CSV: quoted fields may hold commas, quotes ("") and line breaks. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === "") quoted = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== "")).map((r) => r.map((c) => c.trim()));
}

export function csvCell(value: string): string {
  return /[",\n\r]|^\s|\s$/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

const numeric = /^[-+−]?(\d{1,3}(,\d{3})+|\d+)(\.\d+)?([eE][-+]?\d+)?%?$/;
const looksNumeric = (s: string) => /^[-+−]?[\d.]/.test(s) || s === "—" || s === "-" || s === "";

/**
 * A column's number format: "0", "0.00", "#,##0", "#,##0.0", "0.0%" (the value
 * is a share and is shown as a percentage), or "p" (a p value: "< .001", else
 * three decimals without the leading zero), or "g3" (three significant
 * digits, for a column whose values differ by orders of magnitude). A cell that is not a plain number
 * is shown as written.
 */
export function formatCell(value: string, format: ColumnFormat | undefined): string {
  if (!format || !numeric.test(value.trim())) return value;
  const n = Number(value.trim().replace(/,/g, "").replace("−", "-").replace(/%$/, ""));
  if (!Number.isFinite(n)) return value;
  if (format === "p") {
    if (n < 0.001) return "< .001";
    return n.toFixed(3).replace(/^0(?=\.)/, "");
  }
  const sig = /^g([1-9])$/.exec(format);
  if (sig) {
    const shown = n.toPrecision(Number(sig[1]));
    return (/e/.test(shown) ? String(Number(shown)) : shown).replace(/^-/, "−");
  }
  const m = /^(#,##)?0(?:\.(0+))?(%)?$/.exec(format);
  if (!m) return value;
  const decimals = m[2]?.length ?? 0;
  const v = m[3] && !value.trim().endsWith("%") ? n * 100 : n;
  let text = v.toFixed(decimals);
  if (m[1]) {
    const [int, frac] = text.split(".");
    text = int.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (frac ? `.${frac}` : "");
  }
  return text.replace(/^-/, "−") + (m[3] ? "%" : "");
}

export function validFormat(format: string): boolean {
  return format === "p" || /^g[1-9]$/.test(format) || /^(#,##)?0(?:\.0+)?%?$/.test(format);
}

/** Parse one block's content (between the fences). Throws an Error with an English message. */
export function parseTableBlock(content: string): TableBlock {
  const split = /^---[ \t]*$/m.exec(content);
  if (!split) throw new Error("A table block needs its head, a line '---', then the rows as CSV");
  const headText = content.slice(0, split.index);
  const body = content.slice(split.index + split[0].length).replace(/^\n/, "");
  let head: Record<string, unknown>;
  try {
    head = (yaml.load(headText) ?? {}) as Record<string, unknown>;
  } catch (e) {
    throw new Error(`The head is not valid YAML: ${(e as Error).message.split("\n")[0]}`);
  }
  if (typeof head !== "object" || Array.isArray(head)) throw new Error("The head must be keys and values");
  const id = String(head.id ?? "");
  if (!idRule.test(id)) throw new Error("The table needs an id of lower-case letters, digits and hyphens");
  const caption = String(head.caption ?? "").trim();
  if (!caption) throw new Error(`Table ${id} needs a caption`);
  const rows = parseCsv(body);
  if (rows.length < 2) throw new Error(`Table ${id} needs a header row and at least one row`);
  const [header, ...data] = rows;
  const bad = data.findIndex((r) => r.length !== header.length);
  if (bad >= 0) throw new Error(`Row ${bad + 1} of table ${id} has ${data[bad].length} cells; the header has ${header.length}`);
  const format: Record<string, string> = {};
  if (head.format !== undefined) {
    if (typeof head.format !== "object" || head.format === null) throw new Error(`The format of table ${id} must name columns`);
    for (const [col, f] of Object.entries(head.format as Record<string, unknown>)) {
      if (!header.includes(col)) throw new Error(`Table ${id} has no column ${col}`);
      if (!validFormat(String(f))) throw new Error(`Format ${String(f)} of table ${id} is not one of 0, 0.00, #,##0, 0.0%, p, g3`);
      format[col] = String(f);
    }
  }
  let align: ("l" | "c" | "r")[];
  if (head.align !== undefined) {
    const a = String(head.align);
    if (!new RegExp(`^[lcr]{${header.length}}$`).test(a)) throw new Error(`The align of table ${id} needs one of l, c, r for each of its ${header.length} columns`);
    align = [...a] as ("l" | "c" | "r")[];
  } else align = header.map((_, i) => (i > 0 && data.every((r) => looksNumeric(r[i])) ? "r" : "l"));
  const note = head.note === undefined ? undefined : String(head.note).trim() || undefined;
  return { id, caption, ...(note ? { note } : {}), align, format, header, rows: data };
}

/** Every table block in a chapter, each parsed or with its problem. */
export function findTableBlocks(text: string): FoundBlock[] {
  const out: FoundBlock[] = [];
  for (const m of text.matchAll(fence)) {
    const found: FoundBlock = { start: m.index!, end: m.index! + m[0].length, source: m[2] };
    try {
      found.block = parseTableBlock(m[2]);
    } catch (e) {
      found.problem = (e as Error).message;
    }
    out.push(found);
  }
  return out;
}

/** Table numbers in manuscript order, and every problem: a block that does not parse, an id used twice, a reference to no table. */
export function numberTables(chapters: { path: string; text: string }[]): { numbers: Map<string, number>; problems: string[] } {
  const numbers = new Map<string, number>();
  const problems: string[] = [];
  for (const c of chapters)
    for (const f of findTableBlocks(c.text)) {
      if (f.problem) problems.push(`${c.path}: ${f.problem}`);
      else if (numbers.has(f.block!.id)) problems.push(`${c.path}: the table id ${f.block!.id} is used twice`);
      else numbers.set(f.block!.id, numbers.size + 1);
    }
  for (const c of chapters)
    for (const r of crossReferences(c.text))
      if (r.kind === "tbl" && !numbers.has(r.id)) problems.push(`${c.path}: @tbl:${r.id} names no table`);
  return { numbers, problems };
}

/** Cross-references in running text, outside code. */
export function crossReferences(text: string): { kind: "tbl" | "fig"; id: string; start: number; end: number }[] {
  const masked = text.replace(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1[ \t]*$/gm, (m) => " ".repeat(m.length)).replace(/`+[^`\n]*`+/g, (m) => " ".repeat(m.length));
  return [...masked.matchAll(crossReference)].map((m) => {
    const start = m.index! + m[1].length;
    return { kind: m[2] as "tbl" | "fig", id: m[3], start, end: m.index! + m[0].length };
  });
}

const english = (lang: string) => !/^(zh|ja)/i.test(lang);
export const tableLabel = (n: number | undefined, lang: string) => (english(lang) ? `Table ${n ?? "?"}` : `表 ${n ?? "?"}`);
export const captionLine = (b: TableBlock, n: number | undefined, lang: string) => (english(lang) ? `${tableLabel(n, lang)}. ${b.caption}` : `${tableLabel(n, lang)} · ${b.caption}`);
const noteLead = (lang: string) => (english(lang) ? "Note: " : /^ja/i.test(lang) ? "注：" : "注：");

/** A cell's text as shown: formatted by its column. */
export const shownCell = (b: TableBlock, col: number, value: string) => formatCell(value, b.format[b.header[col]]);

const pipeCell = (s: string) => s.replace(/\r?\n/g, " ").replace(/\|/g, "\\|") || " ";

/** The block as Pandoc Markdown: the caption as a bold line, then a pipe table, then its note. */
export function tableToPandoc(b: TableBlock, n: number | undefined, lang: string): string {
  const rule = b.align.map((a) => (a === "r" ? "---:" : a === "c" ? ":---:" : ":---"));
  const lines = [
    `**${captionLine(b, n, lang)}**`,
    "",
    `| ${b.header.map(pipeCell).join(" | ")} |`,
    `|${rule.join("|")}|`,
    ...b.rows.map((r) => `| ${r.map((v, i) => pipeCell(shownCell(b, i, v))).join(" | ")} |`),
  ];
  if (b.note) lines.push("", `${noteLead(lang)}${b.note}`);
  return lines.join("\n");
}

/** A chapter as Pandoc reads it: each table block a table, each `@tbl:id` its number. Call after numberTables found no problem. */
export function tablesForPandoc(text: string, numbers: Map<string, number>, lang: string): string {
  let out = "";
  let at = 0;
  for (const f of findTableBlocks(text)) {
    out += text.slice(at, f.start) + (f.block ? tableToPandoc(f.block, numbers.get(f.block.id), lang) : text.slice(f.start, f.end));
    at = f.end;
  }
  out += text.slice(at);
  return replaceTableReferences(out, numbers, lang);
}

export function replaceTableReferences(text: string, numbers: Map<string, number>, lang: string): string {
  const refs = crossReferences(text).filter((r) => r.kind === "tbl");
  let out = "";
  let at = 0;
  for (const r of refs) {
    out += text.slice(at, r.start) + tableLabel(numbers.get(r.id), lang);
    at = r.end;
  }
  return out + text.slice(at);
}

/** Write a block back as text: the inverse of parseTableBlock, used to convert a pipe table. */
export function writeTableBlock(b: { id: string; caption: string; note?: string; align?: string; format?: Record<string, string>; header: string[]; rows: string[][] }): string {
  const head: Record<string, unknown> = { id: b.id, caption: b.caption };
  if (b.note) head.note = b.note;
  if (b.align) head.align = b.align;
  if (b.format && Object.keys(b.format).length) head.format = b.format;
  const headText = yaml.dump(head, { lineWidth: -1, quotingType: '"' }).trimEnd();
  const csv = [b.header, ...b.rows].map((r) => r.map(csvCell).join(",")).join("\n");
  return "```table\n" + headText + "\n---\n" + csv + "\n```";
}
