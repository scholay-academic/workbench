/**
 * An imported LaTeX manuscript into Pandoc Markdown (plan, 2.4; design, 5).
 *
 * The conversion is made to be undone by the build: `latex-writer.lua` turns
 * the Markdown back into LaTeX, and a chapter is converted only if what comes
 * back is the LaTeX it started from. So nothing is interpreted that cannot be
 * written again the same way:
 *
 * - prose becomes paragraphs, with the line breaks it had;
 * - sectioning commands become headings;
 * - `\cite{key}` becomes `[@key]`, a citation with a locator `[@key, locator]`,
 *   the locator kept as written;
 * - a language macro (`\bttlaotext{…}`) becomes a span (`[…]{lang=lo}`);
 * - a note macro (`\bttnote{…}`) becomes a fenced div (`::: {.note}`);
 * - a `%` comment becomes an HTML comment that starts with `%`;
 * - everything else (figures, tables, TikZ, front matter) stays LaTeX, in a
 *   raw block or a raw span, byte for byte.
 */

export type TypesettingMacros = {
  /** Language → the macro that sets text in it: `{ lo: "bttlaotext" }`. */
  spans: Record<string, string>;
  /** The macro of a source or table note, if the template has one. */
  note?: string;
  /** The citation command without a locator. */
  cite: string;
  /** The citation command that carries a locator. */
  located: string;
  /** Sectioning commands by heading level, the first for `#`. */
  headings: string[];
};

/** How Pandoc reads a chapter that is typeset in LaTeX: quotes and dashes as written, no identifiers, no macro expansion. */
export const chapterReader = "markdown-smart-auto_identifiers-latex_macros";

export const defaultMacros: TypesettingMacros = {
  spans: {},
  cite: "cite",
  located: "cite",
  headings: ["section", "subsection", "subsubsection", "paragraph", "subparagraph"],
};

export type ConversionStats = {
  headings: number;
  paragraphs: number;
  notes: number;
  comments: number;
  rawBlocks: number;
  rawInlines: number;
  citations: number;
  spans: number;
  /** Citations written with the other command than the build writes: kept as LaTeX, so they come back as they were. */
  keptCommands: string[];
};

const emSpace = " ";
const nbsp = " ";

/**
 * The macros a manuscript's LaTeX is written with, read from its preamble
 * and its chapters: a language macro by the line-break locale it sets, a
 * note macro by its name and use, the located citation command when the
 * chapters use it, and the level headings start at.
 */
export function detectMacros(preamble: string[], chapters: string[]): TypesettingMacros {
  const macros: TypesettingMacros = { ...defaultMacros, spans: {} };
  const pre = preamble.join("\n").replace(/(^|[^\\])%.*$/gm, "$1");
  const body = chapters.join("\n");
  for (const m of pre.matchAll(/\\(?:DeclareRobustCommand|newcommand|renewcommand|providecommand)\*?\{\\([A-Za-z@]+)\}\[1\]\{[^\n]*?\\XeTeXlinebreaklocale\s*"([A-Za-z-]+)"/g))
    macros.spans[m[2]] = m[1];
  const uses = (name: string, opener: string) => body.split(`\\${name}${opener}`).length - 1;
  for (const m of pre.matchAll(/\\(?:newcommand|renewcommand|providecommand)\*?\{\\([A-Za-z@]+)\}\[[12]\]/g)) {
    const name = m[1];
    if (/note$/i.test(name) && !/footnote/i.test(name) && new RegExp(String.raw`^\\${name}\{`, "m").test(body)) macros.note = name;
    if (/cite$/i.test(name) && name !== "cite" && uses(name, "[") > uses("cite", "[")) macros.located = name;
  }
  if (/^\\chapter\*?\{/m.test(body)) macros.headings = ["chapter", ...defaultMacros.headings];
  return macros;
}

/** Characters Pandoc's Markdown could read as markup, wherever they stand. */
const special = new Set("\\`*_[]<>#|@^~$&{}");

const escapeMd = (c: string) => (special.has(c) ? `\\${c}` : c);

/** Index just past the group that opens at `i` (`{` or `[`), or -1. Braces nest; a backslash escapes. */
function groupEnd(s: string, i: number) {
  const open = s[i];
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    const c = s[j];
    if (c === "\\") {
      j++;
      continue;
    }
    if (open === "[") {
      // An optional argument ends at its bracket; braces inside it are balanced first.
      if (c === "{") {
        const e = groupEnd(s, j);
        if (e < 0) return -1;
        j = e - 1;
        continue;
      }
      if (c === "]") return j + 1;
      continue;
    }
    if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return j + 1;
  }
  return -1;
}

const keyPattern = /^[\p{L}\p{N}_](?:[\p{L}\p{N}_:.#$%&\-+?<>~/]*[\p{L}\p{N}_])?$/u;
/** A locator Pandoc reads back as it was written. */
const safeLocator = (x: string) => !!x && x === x.trim() && !/[;\[\]\\`*_$@{}<>|^~&#%\n\t"']/.test(x) && !/ {2}/.test(x);

type Ctx = { macros: TypesettingMacros; stats: ConversionStats; spanOf: Map<string, string> };

const rawInline = (ctx: Ctx, text: string) => {
  // Pandoc drops the spaces a code span begins or ends with, so such a span would not come back.
  if (text.includes("`") || text.includes("\n") || text !== text.trim() || !text) return null;
  ctx.stats.rawInlines++;
  return `\`${text}\`{=latex}`;
};

/** A `%` comment as an HTML comment that keeps its text; null when the text cannot stand in one. */
const comment = (text: string) => (text.includes("--") || text.includes(">") ? null : `<!--%${text}-->`);

/**
 * Prose in LaTeX as Markdown inlines. Null when something in it cannot be
 * written back the same way; the caller then keeps the LaTeX.
 */
export function inlineToMarkdown(s: string, ctx: Ctx): string | null {
  let out = "";
  let i = 0;
  const { macros } = ctx;
  /** The citation group just written, while nothing has followed it. */
  let last: { end: number; plain: boolean; single: boolean } | null = null;
  while (i < s.length) {
    const c = s[i];
    if (c === "\n") {
      out += "\n";
      i++;
      // TeX drops the spaces a line begins with; so does Markdown, and four of them would make a code block.
      while (s[i] === " " || s[i] === "\t") i++;
      continue;
    }
    if (c === "%") {
      const end = s.indexOf("\n", i);
      const text = s.slice(i + 1, end < 0 ? s.length : end);
      const h = comment(text) ?? rawInline(ctx, `%${text}`);
      if (h === null) return null;
      out += h;
      ctx.stats.comments++;
      i = end < 0 ? s.length : end;
      continue;
    }
    if (c === "~") {
      out += "\\ ";
      i++;
      continue;
    }
    if (c === "$") {
      const end = s.indexOf("$", i + 1);
      const body = end < 0 ? "" : s.slice(i + 1, end);
      if (!body || body.includes("\n") || body !== body.trim() || /^\d/.test(s[end + 1] ?? "") || body.includes("`")) return null;
      out += `$${body}$`;
      i = end + 1;
      continue;
    }
    if (c === "{" || c === "}") return null;
    if (c === "&") return null;
    if (c === emSpace || c === nbsp) return null;
    if (c !== "\\") {
      out += escapeMd(c);
      i++;
      continue;
    }
    const next = s[i + 1] ?? "";
    if ("%&#_${}".includes(next) && next) {
      out += escapeMd(next);
      i += 2;
      continue;
    }
    if (next === "\\") return null;
    if (!/[A-Za-z@]/.test(next)) {
      // A control symbol: `\,`, `\-`. A control space takes the character after it along, since a span cannot end in a space.
      const take = next === " " && /[^\s\\{}%$~&`]/.test(s[i + 2] ?? "") ? 3 : 2;
      const r = rawInline(ctx, s.slice(i, i + take));
      if (r === null) return null;
      out += r;
      i += take;
      continue;
    }
    let j = i + 1;
    while (j < s.length && /[A-Za-z@]/.test(s[j])) j++;
    const name = s.slice(i + 1, j);
    const star = s[j] === "*";
    const group = (at: number) => (s[at] === "{" ? groupEnd(s, at) : -1);

    if (name === "quad" && s[j] === " ") {
      out += emSpace;
      i = j + 1;
      continue;
    }
    if (!star && (name === "textbf" || name === "emph") && s[j] === "{") {
      const end = group(j);
      const inner = end < 0 ? null : inlineToMarkdown(s.slice(j + 1, end - 1), ctx);
      const mark = name === "textbf" ? "**" : "*";
      if (inner && inner === inner.trim() && !inner.includes("\n\n") && !inner.startsWith("*") && !inner.endsWith("*") && !out.endsWith("*")) {
        out += `${mark}${inner}${mark}`;
        i = end;
        continue;
      }
    }
    if (!star && ctx.spanOf.has(name) && s[j] === "{") {
      const end = group(j);
      const inner = end < 0 ? null : inlineToMarkdown(s.slice(j + 1, end - 1), ctx);
      if (inner && !inner.includes("\n\n")) {
        out += `[${inner}]{lang=${ctx.spanOf.get(name)}}`;
        ctx.stats.spans++;
        i = end;
        continue;
      }
    }
    if (!star && name === "footnote" && s[j] === "{") {
      const end = group(j);
      const inner = end < 0 ? null : inlineToMarkdown(s.slice(j + 1, end - 1), ctx);
      if (inner && !inner.includes("\n") && inner === inner.trim()) {
        out += `^[${inner}]`;
        i = end;
        continue;
      }
    }
    if (!star && (name === macros.cite || name === macros.located)) {
      let k = j;
      const options: string[] = [];
      while (s[k] === "[") {
        const e = groupEnd(s, k);
        if (e < 0) break;
        options.push(s.slice(k + 1, e - 1));
        k = e;
      }
      const end = s[k] === "{" ? groupEnd(s, k) : -1;
      if (end > 0) {
        const keys = s.slice(k + 1, end - 1).split(",").map((x) => x.trim());
        const good = keys.length > 0 && keys.every((x) => keyPattern.test(x));
        let md: string | null = null;
        if (good && options.length === 0) md = `[${keys.map((x) => `@${x}`).join("; ")}]`;
        else if (good && options.length === 1 && keys.length === 1 && safeLocator(options[0])) md = `[@${keys[0]}, ${options[0]}]`;
        // What the build writes back: the plain command without a locator, the located one with. A citation
        // written with the other command stays LaTeX, so that it comes back as it was; it is still a citation.
        const back = options.length ? macros.located : macros.cite;
        if (md && back !== name) {
          md = null;
          ctx.stats.keptCommands.push(s.slice(i, end));
        }
        if (md) {
          ctx.stats.citations += keys.length;
          // `[@a, 1][@b, 2]` would read as a link, so citations that touch are one group. A group with a locator
          // in it is written back one command a key; two that have none would come back as one command, and are
          // kept apart by an empty comment instead.
          const here = { at: out.length, plain: options.length === 0, single: keys.length === 1 };
          if (last && last.end === out.length) {
            if (last.single && here.single && !(last.plain && here.plain)) {
              out = `${out.slice(0, -1)}; ${md.slice(1)}`;
              last = { end: out.length, plain: false, single: true };
              i = end;
              continue;
            }
            out += "<!---->";
          }
          out += md;
          last = { end: out.length, plain: here.plain, single: here.single };
          i = end;
          continue;
        }
      }
    }
    // Any other command stays LaTeX, with the arguments that follow it directly.
    let k = star ? j + 1 : j;
    for (;;) {
      if (s[k] !== "{" && s[k] !== "[") break;
      const e = groupEnd(s, k);
      if (e < 0) return null;
      k = e;
    }
    const r = rawInline(ctx, s.slice(i, k));
    if (r === null) return null;
    out += r;
    i = k;
  }
  return out;
}

/** A paragraph's lines, each kept from starting a list, a quotation, a heading or a rule. */
function guardLines(md: string) {
  return md
    .split("\n")
    .map((line) => {
      if (/^[-+](\s|$)/.test(line) || /^[=:]/.test(line) || /^-{3,}\s*$/.test(line)) return `\\${line}`;
      const list = /^(\(?)([0-9]+|[A-Za-z]|[ivxlcdmIVXLCDM]+)([.)])(\s|$)/.exec(line);
      if (list) return `${list[1] ? "\\(" : ""}${list[2]}\\${list[3]}${line.slice(list[0].length - list[4].length)}`;
      return line;
    })
    .join("\n");
}

const fence = (text: string) => {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const f = "`".repeat(longest + 1);
  return `${f}{=latex}\n${text}\n${f}`;
};

/** Depth of environments and braces a piece of LaTeX leaves open, comments and escapes set aside. */
function openDepth(text: string) {
  let braces = 0;
  let envs = 0;
  const clean = text.replace(/(^|[^\\])%.*$/gm, "$1");
  for (let i = 0; i < clean.length; i++) {
    const c = clean[i];
    if (c === "\\") {
      if (clean.startsWith("\\begin{", i)) envs++;
      else if (clean.startsWith("\\end{", i)) envs--;
      i++;
      continue;
    }
    if (c === "{") braces++;
    else if (c === "}") braces--;
  }
  return { braces, envs };
}

const pageBreak = /^\\(?:clearpage|cleardoublepage|newpage)$/;

/** What makes a run of lines something other than prose. */
const notProse = /\\begin\{|\\end\{|\\\\|\\item\b|\\includegraphics\b|\\caption\b|\\centering\b/;

export function latexToMarkdown(source: string, macros: TypesettingMacros = defaultMacros): { markdown: string; stats: ConversionStats } {
  const stats: ConversionStats = { headings: 0, paragraphs: 0, notes: 0, comments: 0, rawBlocks: 0, rawInlines: 0, citations: 0, spans: 0, keptCommands: [] };
  const ctx: Ctx = { macros, stats, spanOf: new Map(Object.entries(macros.spans).map(([lang, macro]) => [macro, lang])) };
  const lines = source.replace(/\r\n?/g, "\n").split("\n");

  // Runs of lines between blank lines; an environment or a brace left open carries its run across blank lines.
  const runs: string[] = [];
  let current: string[] = [];
  let depth = { braces: 0, envs: 0 };
  const flush = () => {
    if (current.length) runs.push(current.join("\n").replace(/\n+$/, ""));
    current = [];
    depth = { braces: 0, envs: 0 };
  };
  for (const line of lines) {
    if (!line.trim()) {
      if (current.length && (depth.braces > 0 || depth.envs > 0)) current.push(line);
      else flush();
      continue;
    }
    current.push(line);
    const d = openDepth(line);
    depth = { braces: depth.braces + d.braces, envs: depth.envs + d.envs };
  }
  flush();

  const blocks: string[] = [];
  const raw = (text: string) => {
    stats.rawBlocks++;
    blocks.push(fence(text));
  };
  const heading = new RegExp(String.raw`^\\(${macros.headings.join("|")})(\*?)\{`);

  const convert = (run: string): void => {
    const runLines = run.split("\n");
    // 1. Comments only.
    if (runLines.every((l) => /^\s*%/.test(l))) {
      const text = runLines.map((l) => l.replace(/^\s*%/, "")).join("\n%");
      const h = comment(text);
      if (h) {
        stats.comments++;
        blocks.push(h);
      } else raw(run);
      return;
    }
    // 1b. Comment lines that open a run stand before it; the rest is converted on its own.
    if (/^\s*%/.test(runLines[0])) {
      const n = runLines.findIndex((l) => !/^\s*%/.test(l));
      const text = runLines.slice(0, n).map((l) => l.replace(/^\s*%/, "")).join("\n%");
      const h = comment(text);
      if (h) {
        stats.comments++;
        blocks.push(h);
        convert(runLines.slice(n).join("\n"));
        return;
      }
    }
    // 1c. A page break on its own line ends what was before it; what follows is converted on its own.
    if (runLines.length > 1 && pageBreak.test(runLines[0].trim())) {
      raw(runLines[0]);
      convert(runLines.slice(1).join("\n"));
      return;
    }
    // 2. A heading on its line; what follows it in the same run is converted on its own.
    const h = heading.exec(runLines[0]);
    if (h) {
      const open = h[0].length - 1;
      const end = groupEnd(runLines[0], open);
      if (end === runLines[0].trimEnd().length) {
        const inner = inlineToMarkdown(runLines[0].slice(open + 1, end - 1), ctx);
        if (inner !== null && inner.trim() && !inner.includes("\n") && !/[#{]\s*$/.test(inner)) {
          stats.headings++;
          blocks.push(`${"#".repeat(macros.headings.indexOf(h[1]) + 1)} ${inner.trim()}${h[2] ? " {.unnumbered}" : ""}`);
          if (runLines.length > 1) convert(runLines.slice(1).join("\n"));
          return;
        }
      }
    }
    // 3. A note: the template's macro around one paragraph.
    if (macros.note && run.startsWith(`\\${macros.note}{`) && groupEnd(run, macros.note.length + 1) === run.trimEnd().length && !notProse.test(run)) {
      const inner = inlineToMarkdown(run.trimEnd().slice(macros.note.length + 2, -1), ctx);
      if (inner !== null && inner.trim() && !inner.includes("\n\n") && inner === inner.trim()) {
        stats.notes++;
        blocks.push(`::: {.note}\n${guardLines(inner)}\n:::`);
        return;
      }
    }
    // 4. A command that wraps prose: its opening line and its closing line stay LaTeX, the prose between is prose.
    if (runLines.length >= 3 && /^\\[A-Za-z@]+\*?(\[[^\]]*\])?\{%?\s*$/.test(runLines[0]) && /^\}/.test(runLines.at(-1)!)) {
      const middle = runLines.slice(1, -1).join("\n");
      const d = openDepth(middle);
      if (!d.braces && !d.envs && !notProse.test(middle) && !/^\s*\\/.test(middle)) {
        const inner = inlineToMarkdown(middle, ctx);
        if (inner !== null && inner.trim()) {
          raw(runLines[0]);
          stats.paragraphs++;
          blocks.push(guardLines(inner));
          raw(runLines.at(-1)!);
          return;
        }
      }
    }
    // 5. Prose: it begins with words, or with a command that sets words.
    const first = /^\s*\\([A-Za-z@]+)/.exec(run)?.[1];
    const inlineCommands = new Set(["textbf", "emph", "noindent", "indent", macros.cite, macros.located, ...ctx.spanOf.keys()]);
    if (!notProse.test(run) && (!first || inlineCommands.has(first))) {
      const before = { ...stats, keptCommands: [...stats.keptCommands] };
      const inner = inlineToMarkdown(run.replace(/^[ \t]+/, ""), ctx);
      // A paragraph is prose when words are left in it, not only commands.
      if (inner !== null && inner.replace(/`[^`]*`\{=latex\}|<!--[\s\S]*?-->/g, "").trim()) {
        stats.paragraphs++;
        blocks.push(guardLines(inner.replace(/[ \t]+$/gm, "")));
        return;
      }
      Object.assign(stats, before);
    }
    // 6. Anything else stays LaTeX.
    raw(run);
  };
  for (const run of runs) convert(run);
  return { markdown: `${blocks.join("\n\n")}\n`, stats };
}

/**
 * LaTeX reduced to what TeX reads: spaces at the ends of lines and runs of
 * them inside are one, blank lines in a row are one, and a blank line after a
 * heading, a page break or the comment lines that open a paragraph is none.
 * Paragraphs stay apart.
 */
export function texParagraphs(text: string, headings: string[] = defaultMacros.headings): string[] {
  const vertical = new RegExp(String.raw`^\\(?:${headings.join("|")})\*?\{.*\}$|^\\(?:clearpage|cleardoublepage|newpage)$`);
  const out: string[] = [];
  let current: string[] = [];
  const flush = () => {
    if (current.length) out.push(current.join("\n"));
    current = [];
  };
  for (const raw of text.replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.trim().replace(/[ \t]+/g, " ");
    if (!line) {
      flush();
      continue;
    }
    // Comment lines before a paragraph's first word are not part of it: a blank line after them changes nothing.
    if (!line.startsWith("%") && current.length && current.every((l) => l.startsWith("%"))) flush();
    current.push(line);
    if (vertical.test(line)) flush();
  }
  flush();
  return out;
}

/** Where two LaTeX texts differ, paragraph by paragraph, by a longest common subsequence. Empty when TeX reads them the same. */
export function texDifferences(original: string, generated: string, headings?: string[]): { original: string | null; generated: string | null }[] {
  const a = texParagraphs(original, headings), b = texParagraphs(generated, headings);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length, endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const x = a.slice(start, endA), y = b.slice(start, endB);
  if (!x.length && !y.length) return [];
  // Paragraphs are few once the equal ends are set aside; a quadratic table is small.
  if (x.length * y.length > 4_000_000) return [{ original: x.join("\n\n").slice(0, 2000), generated: y.join("\n\n").slice(0, 2000) }];
  const lcs = Array.from({ length: x.length + 1 }, () => new Uint32Array(y.length + 1));
  for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) lcs[i][j] = x[i] === y[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  const out: { original: string | null; generated: string | null }[] = [];
  let i = 0, j = 0;
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) {
      i++;
      j++;
    } else if (i < x.length && j < y.length && lcs[i + 1][j + 1] >= Math.max(lcs[i + 1][j], lcs[i][j + 1])) {
      out.push({ original: x[i++], generated: y[j++] });
    } else if (j < y.length && (i === x.length || lcs[i][j + 1] >= lcs[i + 1][j])) out.push({ original: null, generated: y[j++] });
    else out.push({ original: x[i++], generated: null });
  }
  return out;
}
