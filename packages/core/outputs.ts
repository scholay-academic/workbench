/**
 * Outputs (distillation, 7; plan, 2.5): what a build's fixed inputs are, the
 * build record with its three review records, and the bibliography a
 * Markdown manuscript is built with. Pure: the engine reads the files.
 */
import { z } from "zod/v4";
import type { Purpose } from "./genres.ts";
import type { Item } from "./records.ts";

/** `filing`: a patent application's package in the office's own structure, as a ZIP (R13). */
export const buildFormats = ["pdf", "word", "html", "ppt", "filing"] as const;
export type BuildFormat = (typeof buildFormats)[number];
export const formatExtension: Record<BuildFormat, string> = { pdf: "pdf", word: "docx", html: "html", ppt: "pptx", filing: "zip" };

export const StepSchema = z.object({
  name: z.string(),
  status: z.enum(["pending", "running", "passed", "failed", "skipped"]),
  startedAt: z.number().optional(),
  endedAt: z.number().optional(),
  detail: z.string().optional(),
});
export type Step = z.infer<typeof StepSchema>;

/** One automatic check on a candidate, with what it found. */
export const CheckSchema = z.object({ id: z.string(), format: z.string().optional(), ok: z.boolean(), detail: z.string() });
export type Check = z.infer<typeof CheckSchema>;

/**
 * A build's review is three records (plan, 2.5; audit gap W7): it was built
 * (the steps); it was structurally checked (the automatic checks); and its
 * layout was reviewed by a person, per format. Sealing reads the third.
 */
export const ReviewSchema = z.object({
  structural: z.object({ at: z.number(), ok: z.boolean(), checks: z.array(CheckSchema) }).optional(),
  layout: z.record(z.string(), z.object({ at: z.number(), note: z.string() })).default({}),
});

export const BuildSchema = z.object({
  id: z.string(),
  createdAt: z.number(),
  endedAt: z.number().optional(),
  status: z.enum(["running", "candidate", "failed", "cancelled", "interrupted", "sealed"]),
  formats: z.array(z.string()).default([]),
  /** The purpose it was built for (writing model, 5), and that purpose's name as it was then. Absent: a build by formats. */
  purpose: z.string().optional(),
  purposeName: z.string().optional(),
  /** The manuscript it was built from, when not the main one. */
  manuscript: z.string().optional(),
  /** Project files the build read, by digest. Nothing else of the project reaches the build. */
  inputs: z.record(z.string(), z.string()),
  /** Files the engine made for the build (the bibliography, the metadata) and the template's, by digest. */
  generated: z.record(z.string(), z.string()).optional(),
  steps: z.array(StepSchema).default([]),
  outputs: z.array(z.object({ path: z.string(), version: z.string(), size: z.number(), format: z.string().optional() })).default([]),
  /** "data": outputs are in the engine's candidates folder. Absent: an earlier build, with paths inside the project. */
  outputRoot: z.enum(["data"]).optional(),
  error: z.string().optional(),
  template: z.string().optional(),
  templateVersion: z.string().optional(),
  tools: z.record(z.string(), z.string()).optional(),
  /** What each tool said its version was, by the tool's name (writing model, 9). */
  toolVersions: z.record(z.string(), z.string()).optional(),
  review: ReviewSchema.optional(),
  /** An earlier build's single review text, kept as it was. */
  manualReview: z.string().optional(),
  release: z.string().optional(),
  /** A purpose of two versions: the delivery it was built against (what was filed) and that delivery's version. */
  against: z.object({ delivery: z.string(), title: z.string(), version: z.object({ row: z.string(), at: z.number() }).optional() }).optional(),
  /** The delivery it went into; its files are kept with the delivery and never cleared. */
  delivery: z.string().optional(),
  /** When its files were cleared from the candidates folder, a newer build of its purpose having ended. */
  cleared: z.number().optional(),
});
export type Build = z.infer<typeof BuildSchema>;

/** What builds are grouped by when only the latest is kept: the purpose, or for a build by formats, its formats. */
export const buildGroup = (b: Pick<Build, "purpose" | "formats" | "manuscript">) =>
  b.purpose ? `purpose:${b.purpose}` : `formats:${b.manuscript ?? ""}:${[...b.formats].sort().join(",")}`;

/**
 * Whether a build made a purpose's output, so that it can stand as that purpose's latest build (writing model, 8,
 * Works). A build of a purpose made that purpose's output and no other. A build by formats made the main
 * manuscript whole, from its chapters, in the manuscript's own template and Word exporter; that is the output of
 * a purpose that names no manuscript other than the main one and nothing beyond its formats. A purpose that names
 * parts, a template, a Word exporter, a school's formatting or a second version makes something else, even where
 * it restates the manuscript's own; so does every purpose of a main manuscript that lists parts with roles, since
 * a build by formats reads its chapters and does not print parts by their roles.
 *
 * The build must have made every format of the purpose, and ended as a candidate or been delivered. A failed build
 * counts only if it made the purpose's formats and no others: it failed on that output, and the Works list shows it
 * as failed; one of more formats may have failed on another. A stopped or interrupted build by formats counts for
 * no purpose: it made nothing to show, the Works list would show it as a plain date with no warning, and an
 * interrupted build's end is the time the engine started again. A build of a purpose is matched by its purpose
 * alone, whatever its status, as before this rule.
 */
export function madeForPurpose(
  b: Pick<Build, "purpose" | "manuscript" | "formats" | "status">,
  p: Pick<Purpose, "id" | "manuscript" | "parts" | "formats" | "template" | "word" | "templateVersion" | "against">,
  main: { id: string; partsWithRoles: boolean },
) {
  if (b.purpose) return b.purpose === p.id;
  if (b.manuscript || main.partsWithRoles) return false;
  if ((p.manuscript && p.manuscript !== main.id) || p.parts?.length || p.template || p.word || p.templateVersion || p.against) return false;
  const made = new Set(b.formats);
  const wanted = new Set<string>(p.formats);
  if (![...wanted].every((f) => made.has(f))) return false;
  if (b.status === "candidate" || b.status === "sealed") return true;
  return b.status === "failed" && made.size === wanted.size;
}

/**
 * Builds whose files may be cleared once `latest` has ended: earlier builds of its group that ended, were not
 * delivered or sealed, and still have their files. A build that is running is never cleared.
 */
export function supersededBuilds(builds: Build[], latest: Build) {
  const group = buildGroup(latest);
  return builds.filter(
    (b) =>
      b.id !== latest.id &&
      b.createdAt < latest.createdAt &&
      buildGroup(b) === group &&
      !b.delivery &&
      !b.release &&
      !b.cleared &&
      b.outputRoot === "data" &&
      ["candidate", "failed", "cancelled", "interrupted"].includes(b.status),
  );
}

// LaTeX --------------------------------------------------------------------

export type LatexReference = { kind: "input" | "bib" | "graphics" | "package"; target: string; line: number };

/** Commands a build refuses to compile: they reach the shell or rewrite the reader. */
const forbidden: [RegExp, string][] = [
  [/\\write18\b/, "\\write18"],
  [/\\openout\b/, "\\openout"],
  [/\\catcode\b/, "\\catcode"],
];

const stripComments = (text: string) => text.replace(/(^|[^\\])%.*$/gm, "$1");

/**
 * What a LaTeX file names: its inputs and includes, bibliography files,
 * graphics and local packages. A target that holds a macro or a parameter
 * cannot be followed and is reported as unresolved, unless it stands in a
 * definition (`#1`), which names nothing by itself.
 */
export function latexReferences(text: string): { references: LatexReference[]; forbidden: string[]; unresolved: LatexReference[]; graphicsPaths: string[] } {
  const clean = stripComments(text);
  const lineOf = (index: number) => clean.slice(0, index).split("\n").length;
  const references: LatexReference[] = [];
  const unresolved: LatexReference[] = [];
  const add = (kind: LatexReference["kind"], raw: string, index: number) => {
    for (const target of raw.split(",").map((t) => t.trim()).filter(Boolean)) {
      if (/#\d/.test(target)) continue;
      if (/[\\{}]/.test(target)) unresolved.push({ kind, target, line: lineOf(index) });
      else references.push({ kind, target, line: lineOf(index) });
    }
  };
  for (const m of clean.matchAll(/\\(?:input|include|subfile)\s*\{([^}]*)\}/g)) add("input", m[1], m.index!);
  for (const m of clean.matchAll(/\\(?:addbibresource|bibliography)\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/g)) add("bib", m[1], m.index!);
  for (const m of clean.matchAll(/\\includegraphics\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/g)) add("graphics", m[1], m.index!);
  for (const m of clean.matchAll(/\\(?:usepackage|RequirePackage|documentclass|LoadClass)\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/g)) add("package", m[1], m.index!);
  const graphicsPaths = [...clean.matchAll(/\\graphicspath\s*\{((?:\s*\{[^}]*\}\s*)+)\}/g)].flatMap((m) => [...m[1].matchAll(/\{([^}]*)\}/g)].map((x) => x[1]));
  return { references, forbidden: forbidden.filter(([re]) => re.test(clean)).map(([, name]) => name), unresolved, graphicsPaths };
}

/**
 * Macro values that can be known without running TeX: a macro defined as a
 * plain text (`\\newcommand{\\Logo}{figures/logo.png}`), and one set through a
 * one-argument setter (`\\newcommand{\\LogoPath}[1]{\\renewcommand{\\Logo}{#1}}`
 * with `\\LogoPath{figures/logo.png}`). The last plain value wins; an empty one
 * names nothing.
 */
export function latexMacroValues(texts: string[]): Map<string, string> {
  const clean = texts.map(stripComments);
  const values = new Map<string, string>();
  const setters = new Map<string, string>();
  const plain = (v: string) => !/[\\#{}]/.test(v);
  for (const text of clean) {
    for (const m of text.matchAll(/\\(?:re)?newcommand\*?\s*\{?\\([A-Za-z@]+)\}?\s*\[1\]\s*\{\s*\\(?:re)?newcommand\*?\s*\{?\\([A-Za-z@]+)\}?\s*\{\s*#1\s*\}\s*\}/g)) setters.set(m[1], m[2]);
    for (const m of text.matchAll(/\\(?:(?:re|provide)?newcommand|providecommand)\*?\s*\{?\\([A-Za-z@]+)\}?\s*\{([^{}]*)\}/g)) if (plain(m[2]) && m[2].trim()) values.set(m[1], m[2].trim());
    for (const m of text.matchAll(/\\def\s*\\([A-Za-z@]+)\s*\{([^{}]*)\}/g)) if (plain(m[2]) && m[2].trim()) values.set(m[1], m[2].trim());
  }
  for (const text of clean)
    for (const [setter, target] of setters)
      for (const m of text.matchAll(new RegExp(String.raw`\\${setter}\s*\{([^{}]*)\}`, "g"))) if (plain(m[1]) && m[1].trim()) values.set(target, m[1].trim());
  return values;
}

/** A target that is one macro and nothing else: `\\LogoPathValue`. */
export const soleMacro = (target: string) => /^\\([A-Za-z@]+)$/.exec(target.trim())?.[1] ?? null;

/** The file names a reference may stand for, most likely first, relative to the folder TeX runs in. */
export function latexCandidates(ref: LatexReference, graphicsPaths: string[] = []): string[] {
  const t = ref.target;
  const has = (re: RegExp) => re.test(t);
  if (ref.kind === "input") return has(/\.[A-Za-z0-9]+$/) ? [t] : [`${t}.tex`, t];
  if (ref.kind === "bib") return has(/\.bib$/i) ? [t] : [`${t}.bib`];
  if (ref.kind === "package") return [`${t}.sty`, `${t}.cls`];
  const names = has(/\.[A-Za-z0-9]+$/) ? [t] : [t, ...["pdf", "png", "jpg", "jpeg"].map((e) => `${t}.${e}`)];
  return ["", ...graphicsPaths].flatMap((dir) => names.map((n) => (dir ? `${dir.replace(/\/?$/, "/")}${n}` : n)));
}

/** Whether the entry turns on citations as page-bottom footnotes (the thesis's switch). */
export const latexUsesFootnoteCitations = (entry: string) => /\\BTTUseFootnoteCitations\b/.test(stripComments(entry));

/** Undefined references and citations a TeX log reports. */
export function texLogProblems(log: string) {
  const undefinedRefs = [...log.matchAll(/LaTeX Warning: (?:Reference|Citation) [`']([^']+)' .*undefined/g)].map((m) => m[1]);
  const general = /There were undefined references|Please \(re\)run Biber|undefined citations/.test(log);
  return { undefined: [...new Set(undefinedRefs)], general };
}

// Markdown -----------------------------------------------------------------

/** Local images a Markdown chapter shows: `![alt](path)` and Obsidian's `![[file]]`. */
export function markdownImages(text: string): string[] {
  const masked = text.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[ \t]*$/gm, "").replace(/`[^`\n]*`/g, "");
  const out: string[] = [];
  for (const m of masked.matchAll(/!\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) if (!/^[a-z][a-z0-9+.-]*:/i.test(m[1])) out.push(decodeURI(m[1]));
  for (const m of masked.matchAll(/!\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/g)) out.push(m[1].trim());
  return [...new Set(out)];
}

/** Obsidian's `![[file|caption]]` as Pandoc's `![caption](file)`, so one source serves both. */
export const obsidianEmbedsToPandoc = (text: string, resolve: (name: string) => string) =>
  text.replace(/!\[\[([^\]|#]+)(?:\|([^\]]*))?\]\]/g, (_, name: string, caption?: string) => `![${caption ?? ""}](${encodeURI(resolve(name.trim()))})`);

/** Footnotes written by hand in Markdown: `[^id]` references (not their definitions) and inline `^[…]`. */
export function markdownFootnotes(text: string) {
  const masked = text.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[ \t]*$/gm, "").replace(/`[^`\n]*`/g, "");
  const refs = [...masked.matchAll(/\[\^([^\]\s]+)\](?!:)/g)].length;
  const inline = [...masked.matchAll(/\^\[[^\]]+\]/g)].length;
  return refs + inline;
}

/**
 * The hand-written footnotes of a LaTeX text, `\footnote{text}`, as the Word exporter sets
 * them: one note each. A note whose text holds a macro parameter (`#1`) or an internal
 * `@` name is template code defining a command, not a note, as a citation key holding
 * `#` or `\` is not a citation.
 */
export function latexFootnotes(text: string) {
  const clean = stripComments(text);
  let count = 0;
  for (const m of clean.matchAll(/\\footnote(?![A-Za-z@])\{/g)) {
    let depth = 1;
    let i = m.index! + m[0].length;
    const start = i;
    while (i < clean.length && depth) {
      if (clean[i] === "\\") i++;
      else if (clean[i] === "{") depth++;
      else if (clean[i] === "}") depth--;
      i++;
    }
    const body = clean.slice(start, i - 1);
    if (!/#|\\[A-Za-z]*@/.test(body)) count++;
  }
  return count;
}

/** Spans that name a language: `[ข้อความ]{lang=th}`. */
export const markdownLanguageSpans = (text: string) =>
  [...text.matchAll(/\[([^\]]+)\]\{[^}]*\blang=["']?([A-Za-z-]+)["']?[^}]*\}/g)].map((m) => ({ text: m[1], lang: m[2] }));

// The bibliography of a Markdown manuscript --------------------------------

const cjk = /[぀-ヿ㐀-鿿豈-﫿]/;

/** "Family, Given" or "Given Family" to a CSL name; a name in Chinese, Japanese, Thai or Lao is kept whole. */
export function cslName(raw: string) {
  const name = raw.trim();
  if (!name) return null;
  if (cjk.test(name) || /[฀-໿]/.test(name) || !/\s|,/.test(name)) return { literal: name };
  if (name.includes(",")) {
    const [family, ...given] = name.split(",");
    return { family: family.trim(), given: given.join(",").trim() };
  }
  const parts = name.split(/\s+/);
  return { family: parts.at(-1)!, given: parts.slice(0, -1).join(" ") };
}

const str = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v).trim() : "");

/** A library record as a CSL item, cited by its citation key. */
export function cslItem(item: Item, key = item.citekey ?? item.id) {
  const m = item.metadata;
  const journal = str(m.journal) || str(m.venue);
  const declared = str(m.type).toLowerCase();
  const type = /thesis|dissertation|学位/.test(declared)
    ? "thesis"
    : /chapter|incollection/.test(declared)
      ? "chapter"
      : journal
        ? "article-journal"
        : /book|专著/.test(declared) || str(m.publisher)
          ? "book"
          : /report/.test(declared)
            ? "report"
            : /web/.test(declared)
              ? "webpage"
              : "document";
  const year = /\d{4}/.exec(str(m.year))?.[0];
  const out: Record<string, unknown> = {
    id: key,
    type,
    title: item.title,
    author: item.authors.split(/\s*;\s*|\s+and\s+/).map(cslName).filter(Boolean),
    ...(year ? { issued: { "date-parts": [[Number(year)]] } } : {}),
    ...(journal ? { "container-title": journal } : str(m.booktitle) ? { "container-title": str(m.booktitle) } : {}),
    ...(str(m.volume) ? { volume: str(m.volume) } : {}),
    ...(str(m.issue) || str(m.number) ? { issue: str(m.issue) || str(m.number) } : {}),
    ...(str(m.pages) ? { page: str(m.pages) } : {}),
    ...(str(m.publisher) ? { publisher: str(m.publisher) } : {}),
    ...(str(m.address) || str(m.place) ? { "publisher-place": str(m.address) || str(m.place) } : {}),
    ...(item.doi ? { DOI: item.doi } : {}),
    ...(str(m.url) || str(m.sourceUrl) ? { URL: str(m.url) || str(m.sourceUrl) } : {}),
    ...(str(m.language) ? { language: str(m.language) } : {}),
  };
  return out;
}

/** A template, as a manuscript names it: `scholay-paper@1`. */
export function parseTemplateName(name: string) {
  const m = /^([a-z0-9][a-z0-9-]*)@(\d+)$/.exec(name.trim());
  return m ? { id: m[1], version: Number(m[2]) } : null;
}
