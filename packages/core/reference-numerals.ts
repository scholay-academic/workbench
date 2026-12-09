/**
 * Reference numerals in Scholay Markdown (docs/design/scholay-markdown.md,
 * section 2): a part of the invention named with its numeral as a span,
 * `[磁吸模块]{ref=12}`, the same span syntax as a source language. A figure
 * of the drawings says which numerals it shows: `![图1](drawings/1.png){refs="10 12 14"}`.
 * The checks: one numeral one name, one name one numeral; every numeral the
 * text uses is in a figure, every numeral a figure shows is named in the
 * description; a numeral of the claims is one of the description's. Pure.
 */
import { masked } from "./obsidian-syntax.ts";

export type NumeralUse = { ref: string; name: string; path: string; role: string; line: number };
export type FigureNumerals = { caption: string; file: string; path: string; line: number; refs: string[] };
export type NumeralProblem = { ref: string; path: string; line: number; message: string; values?: Record<string, string | number> };

const span = /\[([^\[\]\n]+)\]\{ref=([0-9]+[A-Za-z']*)\}/g;
const figure = /!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?\s*\)\{([^}]*)\}/g;

const lineOf = (text: string, i: number) => text.slice(0, i).split("\n").length;
const normName = (s: string) => s.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();

/** The numerals a text names, in order. */
export function numeralUses(text: string, where: { path: string; role: string }): NumeralUse[] {
  // Code and fenced blocks are not read, except a claims block: claims name numerals too.
  const read = claimsVisible(text, masked(text));
  const out: NumeralUse[] = [];
  for (const m of read.matchAll(span)) out.push({ ref: m[2], name: m[1].trim(), path: where.path, role: where.role, line: lineOf(read, m.index!) });
  return out;
}

/** The masked text with the bodies of claims blocks put back, since claims name numerals too. */
function claimsVisible(text: string, maskedText: string) {
  let out = maskedText;
  for (const m of text.matchAll(/^(```+|~~~+)[ \t]*\{?\.?claims\}?[ \t]*\n([\s\S]*?)^\1[ \t]*$/gm)) {
    const bodyStart = m.index! + m[0].indexOf("\n") + 1;
    out = out.slice(0, bodyStart) + m[2] + out.slice(bodyStart + m[2].length);
  }
  return out;
}

/** The figures of a text that say which numerals they show. */
export function figureNumerals(text: string, path: string): FigureNumerals[] {
  const src = masked(text);
  const out: FigureNumerals[] = [];
  for (const m of src.matchAll(figure)) {
    const attr = /(?:^|\s)refs=(?:"([^"]*)"|'([^']*)'|(\S+))/.exec(m[3]);
    if (!attr) continue;
    const refs = (attr[1] ?? attr[2] ?? attr[3] ?? "").split(/[\s,，、]+/).filter(Boolean);
    out.push({ caption: m[1].trim(), file: m[2], path, line: lineOf(src, m.index!), refs });
  }
  return out;
}

export type NumeralCheck = {
  numerals: { ref: string; name: string; uses: number; figures: string[] }[];
  figures: FigureNumerals[];
  problems: NumeralProblem[];
};

/**
 * The reference numerals of a patent's parts, checked across them: the description and claims name them, the
 * drawings show them. A part is known by its role: `description`, `claims`, `drawings`, `abstract`.
 */
export function checkNumerals(parts: { path: string; role: string; text: string }[]): NumeralCheck {
  const uses = parts.filter((p) => p.role !== "drawings" && p.role !== "abstract-drawing").flatMap((p) => numeralUses(p.text, p));
  const figures = parts.filter((p) => p.role === "drawings" || p.role === "abstract-drawing").flatMap((p) => figureNumerals(p.text, p.path));
  const problems: NumeralProblem[] = [];
  const names = new Map<string, NumeralUse[]>();
  for (const u of uses) names.set(u.ref, [...(names.get(u.ref) ?? []), u]);
  const refsOfName = new Map<string, Set<string>>();
  for (const u of uses) {
    const k = normName(u.name);
    refsOfName.set(k, (refsOfName.get(k) ?? new Set()).add(u.ref));
  }
  for (const [ref, list] of names) {
    const distinct = [...new Set(list.map((u) => normName(u.name)))];
    if (distinct.length > 1) {
      const second = list.find((u) => normName(u.name) !== normName(list[0].name))!;
      problems.push({ ref, path: second.path, line: second.line, message: /*i18n*/ "Numeral {ref} names two parts: {first} and {second}", values: { ref, first: list[0].name, second: second.name } });
    }
  }
  for (const [name, refs] of refsOfName)
    if (refs.size > 1) {
      const u = uses.find((x) => normName(x.name) === name && x.ref === [...refs][1])!;
      problems.push({ ref: u.ref, path: u.path, line: u.line, message: /*i18n*/ "{name} has two numerals: {refs}", values: { name: u.name, refs: [...refs].join(", ") } });
    }
  const shown = new Map<string, FigureNumerals[]>();
  for (const f of figures) for (const r of f.refs) shown.set(r, [...(shown.get(r) ?? []), f]);
  const described = new Set(uses.filter((u) => u.role === "description").map((u) => u.ref));
  const hasDrawings = parts.some((p) => p.role === "drawings");
  if (hasDrawings && uses.length && !figures.length)
    problems.push({ ref: "", path: parts.find((p) => p.role === "drawings")!.path, line: 1, message: /*i18n*/ "The drawings say no numerals: give each figure the numerals it shows, as {example}", values: { example: '{refs="10 12"}' } });
  else if (figures.length)
    for (const [ref, list] of names)
      if (!shown.has(ref)) problems.push({ ref, path: list[0].path, line: list[0].line, message: /*i18n*/ "Numeral {ref} ({name}) is in no figure of the drawings", values: { ref, name: list[0].name } });
  for (const [ref, list] of shown)
    if (!described.has(ref)) problems.push({ ref, path: list[0].path, line: list[0].line, message: /*i18n*/ "Numeral {ref} of {figure} is not named in the description", values: { ref, figure: list[0].caption || list[0].file } });
  // Once per numeral: a claim may use it several times.
  const reported = new Set<string>();
  for (const u of uses)
    if (u.role === "claims" && !described.has(u.ref) && !reported.has(u.ref))
      reported.add(u.ref) && problems.push({ ref: u.ref, path: u.path, line: u.line, message: /*i18n*/ "Numeral {ref} ({name}) of the claims is not in the description", values: { ref: u.ref, name: u.name } });
  const numerals = [...names.entries()]
    .map(([ref, list]) => ({ ref, name: list[0].name, uses: list.length, figures: (shown.get(ref) ?? []).map((f) => f.caption || f.file) }))
    .sort((a, b) => a.ref.localeCompare(b.ref, "en", { numeric: true }));
  return { numerals, figures, problems };
}

/**
 * Reference numerals as they are printed: after the name in the description ("磁吸模块12", "magnetic module 12"),
 * in brackets in the claims ("磁吸模块（12）", "magnetic module (12)"). The `refs` of a figure are left to Pandoc,
 * which keeps an attribute it does not know.
 */
export function numeralsForPandoc(text: string, opts: { lang: string; claims: boolean }) {
  const cjk = /^(zh|ja)/i.test(opts.lang);
  return text.replace(span, (_w, name: string, ref: string) => (opts.claims ? (cjk ? `${name}（${ref}）` : `${name} (${ref})`) : cjk ? `${name}${ref}` : `${name} ${ref}`));
}
