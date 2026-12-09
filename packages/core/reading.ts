/**
 * A chapter as a reader of the whole text sees it (design, 4): the raw LaTeX a
 * converted manuscript keeps becomes what it stands for, and each citation a
 * mark with the number of the work it cites. Works are numbered in the order
 * they are first cited, across every chapter read with the same numbering, so
 * that a number in the text is an entry of the one list of works cited at the
 * end. A figure becomes its images, caption and source; a list a list; the
 * abstract's macros a heading and a keywords line; \par a paragraph break; a
 * page break nothing. A citation inside raw LaTeX is a mark where that LaTeX
 * is shown (a caption, a figure's source, a table's note or cell, an item),
 * numbered in the order a reader meets it. What is not known stays, quietly,
 * as the LaTeX it is.
 *
 * The result is Markdown with a few elements of HTML, rendered by the
 * interface: `<sup class="scholay-note" data-i data-n data-key>` for a
 * citation (`data-i` its place among the chapter's citations, `data-n` the
 * work's number), `<img data-scholay-src>` for a figure's image (a
 * project-relative path, the interface gives it its address),
 * `<pre class="scholay-raw">` for LaTeX kept. Each element stands on one line:
 * Markdown ends an HTML block at a blank line and reads what follows as
 * Markdown, so a blank line in the LaTeX would break the element open.
 */
import { latexCitations, markdownCitations, type Locator } from "./citations.ts";

/** A citation in a chapter: the number of the work it cites, its key, and the page it names. */
export type ReadingNote = { n: number; key: string; locator: Locator | null };
export type ReadingChapter = { markdown: string; notes: ReadingNote[]; figures: number };

/** Text as HTML, on one line: a line break is written as the reference that stands for it, so the page shows the same text and a blank line in it cannot end the element. */
const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/\r\n?|\n/g, "&#10;");

/** The argument of `\name{…}` (after any `[…]`), braces balanced; null when the command is not there. */
function argument(text: string, name: string) {
  const at = new RegExp(String.raw`\\${name}\*?(?:\[[^\]]*\])*\s*\{`).exec(text);
  if (!at) return null;
  let depth = 1, out = "";
  for (let i = at.index + at[0].length; i < text.length; i++) {
    const c = text[i];
    if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return out;
    out += c;
  }
  return out;
}

/** LaTeX run into plain text: spacing commands as spaces, formatting commands as their text, the rest dropped. */
export function plainLatex(s: string) {
  return s
    .replace(/(^|[^\\])%.*$/gm, "$1")
    .replace(/\\([_%&#$])/g, "$1")
    .replace(/\\(quad|qquad)\b\s*/g, "　")
    .replace(/\\\\/g, " ")
    .replace(/~/g, " ")
    .replace(/\\textasciitilde\s*(?:\{\})?/g, "\u007e")
    .replace(/\\(?:textbf|textit|emph|mbox|text|textrm|textsf|underline|bttlaotext|bttthaitext|bttjapanesetext)\s*\{([^{}]*)\}/g, "$1")
    .replace(/\\[a-zA-Z@]+\*?(\[[^\]]*\])?/g, "")
    .replace(/[{}]/g, "")
    .replace(/[ \t]+/g, " ")
    .trim();
}

/** Removes `\\begin{env}` with its column layout (a braced group that may hold braces), and `\\end{env}`. */
function unwrap(latex: string, env: string) {
  const at = new RegExp(String.raw`\\begin\{${env}\}(?:\[[^\]]*\])?`).exec(latex);
  if (!at) return latex;
  let i = at.index + at[0].length;
  while (latex[i] === " " || latex[i] === "\n") i++;
  // tabularx takes its width first; the layout follows.
  for (let groups = env === "tabularx" ? 2 : 1; groups > 0 && latex[i] === "{"; groups--) {
    let depth = 0;
    for (; i < latex.length; i++) {
      if (latex[i] === "{") depth++;
      else if (latex[i] === "}" && --depth === 0) {
        i++;
        break;
      }
    }
  }
  return latex.slice(0, at.index) + latex.slice(i).replace(new RegExp(String.raw`\\end\{${env}\}`), "");
}

/** A path inside the project as a vault reads it: `a/b/../c` as `a/c`, `./` dropped. */
function joinPath(base: string, p: string) {
  const out: string[] = [];
  for (const part of `${base ? `${base}/` : ""}${p}`.split("/")) {
    if (!part || part === ".") continue;
    if (part === ".." && out.length && out.at(-1) !== "..") out.pop();
    else out.push(part);
  }
  return out.join("/");
}

/** A run of LaTeX as HTML, its citations as marks: how a caption, a source, a note, a cell or an item is given. In Markdown, `|`, `_` and `*` are escaped. */
type Inline = (latex: string, markdown?: boolean) => string;

/** A LaTeX table's rows as a Markdown table: cells by `&`, rows by `\\`, rules and heads dropped. */
function table(latex: string, inline: Inline) {
  const env = /\\begin\{(longtable|tabular\*?|tabularx)\}/.exec(latex)?.[1] ?? "tabular";
  const body = unwrap(latex, env.replace("*", "\\*"));
  const rows = body
    .split(/\\\\(?:\[[^\]]*\])?/)
    .map((r) => r.replace(/\\(?:toprule|midrule|bottomrule|hline|endhead|endfirsthead|endfoot|endlastfoot)\b/g, "").trim())
    .filter((r) => r && !/^\\(?:caption|label)\b/.test(r))
    .map((r) => r.split(/(?<!\\)&/).map((c) => inline(c, true)));
  if (!rows.length) return "";
  const width = Math.max(...rows.map((r) => r.length));
  const line = (r: string[]) => `| ${Array.from({ length: width }, (_, i) => r[i] ?? "").join(" | ")} |`;
  return [line(rows[0]), `|${" --- |".repeat(width)}`, ...rows.slice(1).map(line)].join("\n");
}

type Abstract = { heading: string; keywords: string };
const abstracts: Record<string, Abstract> = {
  BTTChineseAbstract: { heading: "摘要", keywords: "关键词：" },
  BTTEnglishAbstract: { heading: "Abstract", keywords: "Keywords:" },
};

/**
 * A fenced block of raw LaTeX, for reading. `open` is the abstract a block
 * began and a later block closes (`}{keywords}`).
 */
function block(latex: string, figureBase: string, state: { open: Abstract | null; figures: number }, inline: Inline) {
  // A line added to the table of contents says nothing to a reader.
  const body = latex.replace(/\\addcontentsline\s*\{[^}]*\}\s*\{[^}]*\}\s*\{[^}]*\}/g, "").trim();
  if (!body) return "";
  for (const [macro, a] of Object.entries(abstracts))
    if (new RegExp(String.raw`^\\${macro}\s*\{`).test(body)) {
      state.open = a;
      return `<h2 class="scholay-reading-abstract">${esc(a.heading)}</h2>`;
    }
  const close = /^\}\s*\{([\s\S]*)\}\s*$/.exec(body);
  if (close && state.open) {
    const a = state.open;
    state.open = null;
    return `<p class="scholay-reading-keywords"><b>${esc(a.keywords)}</b>${inline(close[1])}</p>`;
  }
  // A diagram drawn in LaTeX itself: only the typeset output can show it; its caption says what it is.
  if (/\\begin\{tikzpicture\}/.test(body)) {
    const caption = argument(body, "bttfigurecaption") ?? argument(body, "caption") ?? "";
    state.figures++;
    return `<div class="scholay-reading-figure is-drawn"><details class="scholay-raw"><summary>TikZ</summary><pre>${esc(body)}</pre></details>${caption ? `<div class="scholay-reading-caption">${inline(caption)}</div>` : ""}</div>`;
  }
  // A figure: its images, its caption, and where it comes from.
  if (/\\includegraphics/.test(body)) {
    const images = [...body.matchAll(/\\includegraphics\s*(?:\[[^\]]*\])?\s*\{([^}]+)\}/g)].map((m) => m[1].trim());
    const caption = argument(body, "bttfigurecaption") ?? argument(body, "caption") ?? "";
    const source = argument(body, "figsource") ?? argument(body, "source");
    state.figures++;
    const imgs = images.map((p) => `<img class="scholay-reading-image" data-scholay-src="${esc(joinPath(figureBase, p))}" alt="${esc(plainLatex(caption))}">`).join("");
    return `<div class="scholay-reading-figure">${imgs}${caption ? `<div class="scholay-reading-caption">${inline(caption)}</div>` : ""}${source !== null ? `<div class="scholay-reading-source">${inline(source)}</div>` : ""}</div>`;
  }
  // A page break or a paragraph's indent says nothing to a reader.
  if (/^(?:\\(?:clearpage|newpage|cleardoublepage|noindent|par|bigskip|medskip|smallskip|vspace\*?\{[^}]*\}|vfill)\s*)+$/.test(body)) return "";
  // A list: its items.
  const list = /^\\begin\{(enumerate|itemize)\}(?:\[[^\]]*\])?([\s\S]*)\\end\{\1\}$/.exec(body);
  if (list) {
    const tag = list[1] === "enumerate" ? "ol" : "ul";
    const items = list[2].split(/\\item\b\s*(?:\[[^\]]*\])?/).slice(1).map((i) => i.trim()).filter(Boolean);
    return `<${tag} class="scholay-reading-list">${items.map((i) => `<li>${inline(i)}</li>`).join("")}</${tag}>`;
  }
  const note = argument(body, "bttnote");
  if (note !== null || /\\begin\{(?:longtable|tabular)/.test(body)) {
    const parts: string[] = [];
    const caption = argument(body, "btttablecaption") ?? argument(body, "caption");
    if (caption) parts.push(`<div class="scholay-reading-caption is-table">${inline(caption)}</div>`);
    if (note !== null) parts.push(`<p class="scholay-reading-note">${inline(note)}</p>`);
    const t = /\\begin\{(longtable|tabular\*?|tabularx)\}[\s\S]*?\\end\{\1\}/.exec(body);
    if (t) parts.push(table(t[0], inline));
    return parts.join("\n\n");
  }
  return `<pre class="scholay-raw">${esc(body)}</pre>`;
}

/**
 * One chapter's Markdown, for reading: raw LaTeX turned into what it stands
 * for, and citations into marks numbered by work. `numbers` carries the works'
 * numbers from chapter to chapter; a work not yet in it takes the next number.
 */
export function readingChapter(text: string, figureBase = "", numbers = new Map<string, number>()): ReadingChapter {
  const state = { open: null as Abstract | null, figures: 0 };
  const notes: ReadingNote[] = [];
  // The works a citation names, each a mark with its number; works cited together kept apart, so that 1 and 2 do not read as 12.
  const mark = (keys: { key: string; locator: Locator | null }[]) =>
    keys
      .map((k) => {
        let n = numbers.get(k.key);
        if (n === undefined) numbers.set(k.key, (n = numbers.size + 1));
        const i = notes.push({ n, key: k.key, locator: k.locator }) - 1;
        return `<sup class="scholay-note" data-i="${i}" data-n="${n}" data-key="${esc(k.key)}">${n}</sup>`;
      })
      .join(`<sup class="scholay-note-sep">,</sup>`);
  const inline: Inline = (latex, markdown = false) => {
    const runs: string[] = [];
    const cites = latexCitations(latex);
    let s = "", at = 0;
    for (let i = 0; i < cites.length; ) {
      // One command may name several works: they share its place.
      const { start, end } = cites[i];
      const keys: { key: string; locator: Locator | null }[] = [];
      for (; i < cites.length && cites[i].start === start; i++) keys.push({ key: cites[i].key, locator: cites[i].locator });
      if (start < at) continue;
      s += `${latex.slice(at, start)}\u0001${runs.length}\u0001`;
      runs.push(mark(keys));
      at = end;
    }
    s += latex.slice(at);
    let html = esc(plainLatex(s));
    if (markdown) html = html.replace(/([|_*])/g, "\\$1");
    return html.replace(/\u0001(\d+)\u0001/g, (_, i: string) => runs[Number(i)]);
  };

  // What is read, in the order it stands, so that works are numbered as a reader meets them:
  // blocks and spans of raw LaTeX (with the citations inside them), citations in the text, and the fences of a div.
  type Piece = { start: number; end: number; render: () => string };
  const pieces: Piece[] = [];
  for (const m of text.matchAll(/^(`{3,}|~{3,})[ \t]*\{=(?:latex|tex)\}[ \t]*\n([\s\S]*?)\n\1[ \t]*$/gm))
    pieces.push({ start: m.index!, end: m.index! + m[0].length, render: () => block(m[2], figureBase, state, inline) });
  const within = (i: number) => pieces.some((p) => i >= p.start && i < p.end);
  // Inline raw LaTeX: \par a paragraph break, anything else its text, with its citations.
  for (const m of text.matchAll(/(`+)([^`\n]+)\1\{=(?:latex|tex)\}/g)) {
    if (within(m.index!)) continue;
    pieces.push({ start: m.index!, end: m.index! + m[0].length, render: () => (/^\s*\\par\s*$/.test(m[2]) ? "\n\n" : inline(m[2])) });
  }
  // Citations in the text itself; those inside raw LaTeX are read with it.
  const groups = new Map<string, { start: number; end: number; keys: { key: string; locator: Locator | null }[] }>();
  for (const c of markdownCitations(text)) {
    if (within(c.start)) continue;
    const id = `${c.start}:${c.end}`;
    const g = groups.get(id) ?? { start: c.start, end: c.end, keys: [] };
    g.keys.push({ key: c.key, locator: c.locator });
    groups.set(id, g);
  }
  for (const g of groups.values()) pieces.push({ start: g.start, end: g.end, render: () => mark(g.keys) });
  // A Pandoc fenced div (`::: {.note}` … `:::`): its fences go, and a note of one paragraph is set as a note.
  for (const m of text.matchAll(/^:{3,}[ \t]*(\{[^}\n]*\}|[\w-]+)?[ \t]*:*[ \t]*\n([\s\S]*?)\n:{3,}[ \t]*$/gm)) {
    if (within(m.index!)) continue;
    const note = /^\{?\.?note\b/.test(m[1] ?? "") && !/\n[ \t]*\n/.test(m[2].trim());
    const open = m[0].indexOf("\n") + 1;
    const close = m[0].lastIndexOf("\n") + 1;
    pieces.push({ start: m.index!, end: m.index! + open, render: () => (note ? `<p class="scholay-reading-note">` : "") });
    pieces.push({ start: m.index! + close, end: m.index! + m[0].length, render: () => (note ? "</p>" : "") });
  }

  // A Pandoc table caption (`: Table 1 · …` on its own line after a table) is set as a table's caption.
  for (const m of text.matchAll(/^\|.*\|[ \t]*\n[ \t]*\n(:[ \t]+([^\n]+))$/gm)) {
    const start = m.index! + m[0].length - m[1].length;
    if (within(start)) continue;
    pieces.push({ start, end: start + m[1].length, render: () => `<div class="scholay-reading-caption is-table">${esc(m[2].trim())}</div>` });
  }

  let out = "", at = 0;
  for (const p of pieces.sort((a, b) => a.start - b.start)) {
    if (p.start < at) continue;
    out += text.slice(at, p.start) + p.render();
    at = p.end;
  }
  out += text.slice(at);
  return { markdown: out.replace(/\n{3,}/g, "\n\n"), notes, figures: state.figures };
}

/**
 * Where a passage read in Reading stands in its chapter's source: found by its
 * first characters, whatever whitespace, emphasis marks, citations or kept
 * LaTeX stand between them there. Null when it is not found.
 */
export function findPassage(source: string, passage: string): number | null {
  const chars = [...passage.replace(/\s+/g, "")].slice(0, 16);
  if (chars.length < 4) return null;
  const gap = "(?:\\s|[*_~]|\\[[^\\]\\n]*@[^\\]\\n]*\\]|`[^`\\n]*`\\{=(?:latex|tex)\\})*";
  const re = new RegExp(chars.map((c) => c.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")).join(gap), "u");
  return re.exec(source)?.index ?? null;
}
