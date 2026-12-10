/**
 * Template inspection (distillation, 6.6): source inspection, not a TeX
 * interpreter. It lists what the template's sources declare and what its
 * documents say, each with where it stands, and never passes either off as
 * the built layout.
 *
 * The LaTeX walk is brought from the earlier code base
 * (desktop/workbench/template.ts at pre-rewrite): the entry and its local
 * packages and inputs, at most 100 files, 1 MB each, 4 MB in all; whole
 * declarations with file and line; `config/template_parameters.{yaml,yml,json}`
 * as documented parameters; `config/report.css`. Changed here: a source is
 * listed by path and digest and its text is read on request; chapters are told
 * from the preamble by where the entry inputs them, not by a folder's name;
 * the citation mode also reads biblatex and bibliography styles. New: a
 * Markdown manuscript is inspected through the Scholay template it names.
 */
import fs from "node:fs/promises";
import path from "node:path";
import yaml from "js-yaml";
import { tr } from "../../core/i18n.ts";
import { OperationError } from "../errors.ts";
import { digest, safePath, readReplaced, statReplaced } from "../kernel/files.ts";
import { readManuscriptFile, type ProjectConfig } from "../projects/config.ts";
import { defaultTemplate, type Templates } from "../outputs/templates.ts";

export type TemplateParameter = {
  /** declarations: in a source. documented: in the project's own parameter document. manuscript: in manuscript.yaml. defaults: in the template's defaults. */
  group: "declarations" | "documented" | "manuscript" | "defaults";
  name: string;
  value: string;
  source: string;
  line?: number;
};
export type TemplateSource = {
  /** Project-relative, or `template:<name>/<file>` for a file of a Scholay template. */
  path: string;
  role: "entry" | "included" | "package" | "documented" | "stylesheet" | "manuscript" | "template" | "defaults" | "citation-style" | "word-reference" | "filter";
  /** Digest of the file as inspected. */
  version: string;
  bytes: number;
};
export type TemplateOverview = {
  format: "latex" | "markdown";
  entry?: string;
  /** The Scholay template a Markdown manuscript names. */
  template?: string;
  templateVersion?: string;
  wordEngine: "native-thesis" | "pandoc";
  citationMode: "footnotes" | "numeric" | "author-date" | "unknown";
  parameters: TemplateParameter[];
  sources: TemplateSource[];
  issues: TemplateIssue[];
};
/** Something a person should look at: the English message, and its wording with the values apart so the interface can translate it. */
export type TemplateIssue = { message: string; text: string; vars?: Record<string, string> };

const issue = (text: string, vars?: Record<string, string>): TemplateIssue => ({
  message: vars ? text.replace(/\{(\w+)\}/g, (whole, name: string) => vars[name] ?? whole) : text,
  text,
  ...(vars ? { vars } : {}),
});

const MAX_FILES = 100,
  MAX_FILE = 1_000_000,
  MAX_TOTAL = 4_000_000,
  MAX_PARAMETERS = 5000;

const uncomment = (text: string) => text.replace(/(?<!\\)%[^\n]*/g, "");

// Whole declarations, including multiline bodies, rather than guessed computed values.
const DECLARATIONS =
  /\\(?:documentclass|usepackage|geometry|setlength|setcounter|linespread|setstretch|setmainfont|setCJKmainfont|setCJKsansfont|ctexset|titleformat|titlespacing|captionsetup|fancyhead|fancyfoot|newcommand|renewcommand|providecommand|DeclareRobustCommand|AtBeginDocument|BTT[A-Za-z]+)\*?/g;

/** Every layout declaration of a source, whole, with its line. */
export function declarationsIn(clean: string) {
  const out: { name: string; value: string; line: number }[] = [];
  for (const m of clean.matchAll(DECLARATIONS)) {
    let end = m.index! + m[0].length;
    while (end < clean.length) {
      const start = end;
      while (/\s/.test(clean[end] ?? "") && end < clean.length) end++;
      const open = clean[end],
        close = open === "{" ? "}" : open === "[" ? "]" : "";
      if (!close) {
        end = start;
        break;
      }
      let depth = 1;
      end++;
      while (end < clean.length && depth) {
        if (clean[end - 1] !== "\\") {
          if (clean[end] === open) depth++;
          if (clean[end] === close) depth--;
        }
        end++;
      }
    }
    out.push({ name: m[0], value: clean.slice(m.index, end), line: clean.slice(0, m.index).split("\n").length });
  }
  return out;
}

/** A document of values, flattened to dotted names. */
function flatten(value: unknown, push: (name: string, value: string) => void) {
  const walk = (v: unknown, key: string, ancestors: Set<unknown>) => {
    if (v && typeof v === "object") {
      if (ancestors.has(v)) throw new Error("Recursive parameter alias");
      const next = new Set(ancestors).add(v);
      for (const [k, x] of Object.entries(v)) walk(x, key ? `${key}.${k}` : k, next);
    } else push(key, v === null || v === undefined ? "Not set" : String(v));
  };
  walk(value, "", new Set());
}

/** How a LaTeX source says citations are set, as far as its declarations show. */
export function latexCitationMode(sources: string[], entry: string): { mode: TemplateOverview["citationMode"]; issues: TemplateIssue[] } {
  const issues: TemplateIssue[] = [];
  // A template that declares a switch for footnote citations: the entry turns it on, or it stays numeric.
  if (sources.some((s) => /\\newcommand\{\\BTTUseFootnoteCitations\}/.test(s))) {
    if (/\\BTTUseFootnoteCitations\b/.test(entry)) return { mode: "footnotes", issues };
    issues.push(issue(tr("The template supports footnote citations, but the main entry does not enable them. Check the project's approved citation requirements.")));
    return { mode: "numeric", issues };
  }
  for (const s of sources) {
    const biblatex = /\\usepackage\s*\[([^\]]*)\]\s*\{biblatex\}/.exec(s)?.[1];
    if (biblatex !== undefined) {
      const style = /(?:cite)?style\s*=\s*([\w-]+)/.exec(biblatex)?.[1] ?? "numeric";
      if (/verbose|footnote|notes|gb7714.*-?ay.*foot|oxnotes/i.test(style)) return { mode: "footnotes", issues };
      if (/authoryear|authortitle|apa|chicago-authordate|-ay$/i.test(style)) return { mode: "author-date", issues };
      return { mode: "numeric", issues };
    }
  }
  for (const s of sources) {
    const style = /\\bibliographystyle\s*\{([^}]+)\}/.exec(s)?.[1];
    if (style) return { mode: /apalike|plainnat|abbrvnat|chicago|harvard|author-?year/i.test(style) ? "author-date" : "numeric", issues };
  }
  return { mode: "unknown", issues };
}

/** How a CSL style sets citations. */
export function cslCitationMode(csl: string): TemplateOverview["citationMode"] {
  const cls = /<style\b[^>]*\bclass="([^"]+)"/.exec(csl)?.[1];
  if (cls === "note") return "footnotes";
  if (cls === "in-text") return /<citation\b[\s\S]*?variable="citation-number"[\s\S]*?<\/citation>/.test(csl) ? "numeric" : "author-date";
  return "unknown";
}

export class TemplateInspector {
  constructor(private readonly templates: Templates) {}

  async inspect(root: string, config: ProjectConfig, chapters: string[]): Promise<TemplateOverview> {
    const m = await readManuscriptFile(root, config);
    const result: TemplateOverview = {
      format: config.manuscript.format,
      entry: m.entry,
      templateVersion: m.outputs?.templateVersion,
      wordEngine: m.outputs?.word ?? "pandoc",
      citationMode: "unknown",
      parameters: [],
      sources: [],
      issues: [],
    };
    let total = 0;
    const texts = new Map<string, string>();
    const read = async (rel: string, role: TemplateSource["role"], file?: string) => {
      const full = file ?? (await safePath(root, rel));
      const stat = await statReplaced(full);
      if (!stat.isFile() || stat.size > MAX_FILE || total + stat.size > MAX_TOTAL) throw new Error("over the size limit of template inspection");
      total += stat.size;
      const text = await readReplaced(full, "utf8");
      result.sources.push({ path: rel, role, version: digest(text), bytes: stat.size });
      texts.set(rel, text);
      return text;
    };
    const parameter = (group: TemplateParameter["group"], name: string, value: string, source: string, line?: number) => {
      if (result.parameters.length > MAX_PARAMETERS) throw new Error("Parameter count limit exceeded");
      result.parameters.push({ group, name, value, source, ...(line ? { line } : {}) });
    };
    const documented = async (rel: string, group: TemplateParameter["group"], role: TemplateSource["role"], file?: string) => {
      const text = await read(rel, role, file);
      const values = /\.json$/i.test(rel) ? JSON.parse(text) : yaml.load(text, { schema: yaml.JSON_SCHEMA });
      flatten(values, (name, value) => parameter(group, name, value, rel));
    };
    const missing = (e: any) => e?.code === "ENOENT";

    // Markdown chapters set in the manuscript's own LaTeX: the template is still that LaTeX, read from its entry.
    const typeset = config.manuscript.format === "markdown" && m.typesetting?.entry ? m.typesetting : undefined;
    if (config.manuscript.format === "latex" || typeset) {
      const entry = typeset?.entry ?? m.entry;
      if (!entry) throw new OperationError("invalid_input", tr("This manuscript names no entry file."));
      result.entry = entry;
      const base = path.posix.dirname(entry);
      const chapterSet = new Set(chapters);
      // The LaTeX files a build writes the Markdown chapters back to: what lies there now is not the text.
      const written = new Set(Object.values(typeset?.inputs ?? {}));
      if (typeset) {
        try {
          await documented(config.manuscript.file, "manuscript", "manuscript");
        } catch (error: any) {
          result.issues.push(issue(tr("{path} could not be inspected: {message}"), { path: config.manuscript.file, message: error.message }));
        }
      }
      const seen = new Set<string>();
      const queue: { rel: string; role: TemplateSource["role"]; preamble: boolean }[] = [{ rel: entry, role: "entry", preamble: true }];
      while (queue.length) {
        if (seen.size >= MAX_FILES) {
          result.issues.push(issue(tr("Source inspection stopped at 100 files. Review the remaining includes separately.")));
          break;
        }
        const { rel, role, preamble } = queue.shift()!;
        if (seen.has(rel) || written.has(rel)) continue;
        seen.add(rel);
        let text: string;
        try {
          text = await read(rel, role);
        } catch (error) {
          result.issues.push(issue(tr("{path} could not be inspected: {message}"), { path: rel, message: error instanceof Error ? error.message : String(error) }));
          continue;
        }
        const clean = uncomment(text);
        // What the entry inputs after \begin{document} is the text; before it, the template.
        const body = rel === entry ? clean.indexOf("\\begin{document}") : -1;
        for (const x of clean.matchAll(/\\(usepackage|documentclass)(?:\[[^\]]*\])?\s*\{([^{}]+)\}/g)) {
          for (const name of x[2].split(",")) {
            const local = path.posix.join(base, name.trim() + (x[1] === "usepackage" ? ".sty" : ".cls"));
            try {
              if ((await statReplaced(await safePath(root, local))).isFile()) queue.push({ rel: local, role: "package", preamble: true });
            } catch (error: any) {
              if (!missing(error)) result.issues.push(issue(tr("{path} could not be inspected: {message}"), { path: local, message: error.message }));
            }
          }
        }
        for (const x of clean.matchAll(/\\(?:input|include)\s*\{([^{}]+)\}/g)) {
          if (/[\\#]/.test(x[1])) {
            result.issues.push(issue(tr("Dynamic include needs manual review in {path}: {name}"), { path: rel, name: x[1] }));
            continue;
          }
          const inPreamble = preamble && (body < 0 || x.index! < body);
          queue.push({ rel: path.posix.join(base, path.posix.extname(x[1]) ? x[1] : x[1] + ".tex"), role: "included", preamble: inPreamble });
        }
        // Chapters are not scanned for declarations.
        if (!preamble && chapterSet.has(rel)) continue;
        for (const d of declarationsIn(clean)) parameter("declarations", d.name, d.value, rel, d.line);
      }
      for (const extension of ["yaml", "yml", "json"]) {
        const rel = path.posix.join(base, "config", `template_parameters.${extension}`);
        try {
          await documented(rel, "documented", "documented");
        } catch (error: any) {
          if (!missing(error)) result.issues.push(issue(tr("{path} could not be inspected: {message}"), { path: rel, message: error.message }));
        }
      }
      const stylesheet = path.posix.join(base, "config/report.css");
      try {
        await read(stylesheet, "stylesheet");
        parameter("documented", "HTML stylesheet", stylesheet, stylesheet);
      } catch (error: any) {
        if (!missing(error)) result.issues.push(issue(tr("{path} could not be inspected: {message}"), { path: stylesheet, message: error.message }));
      }
      const all = result.sources.filter((s) => ["entry", "included", "package"].includes(s.role)).map((s) => texts.get(s.path)!);
      const mode = latexCitationMode(all, uncomment(texts.get(entry) ?? ""));
      result.citationMode = mode.mode;
      result.issues.push(...mode.issues);
      if (all.some((s) => /\\renewcommand\{\\pagescite\}\[2\]\[\]\s*\{[^}]*\\cite\{#2\}/s.test(s)))
        result.issues.push(issue(tr("The pagescite definition discards the supplied page locator in numeric mode.")));
      if (typeset) result.issues.push(issue(tr("The chapters are Markdown. A build writes them back as the LaTeX files the entry inputs; those files are not inspected here.")));
      result.issues.push(
        issue(tr("Documented parameters are reference values, not proof of the compiled layout. LaTeX declarations may contain conditional or local overrides. Inspect PDF and Word independently.")),
      );
      return result;
    }

    // Markdown: the manuscript's own settings, then the Scholay template it names.
    try {
      await documented(config.manuscript.file, "manuscript", "manuscript");
    } catch (error: any) {
      result.issues.push(issue(tr("{path} could not be inspected: {message}"), { path: config.manuscript.file, message: error.message }));
    }
    const name = m.template ?? defaultTemplate;
    result.template = name;
    try {
      const t = await this.templates.get(name);
      const at = (f: string) => `template:${name}/${f}`;
      for (const f of t.files) {
        const file = path.join(t.dir, f);
        if (f === t.defaults) await documented(at(f), "defaults", "defaults", file);
        else if (f === t.csl) result.citationMode = cslCitationMode(await read(at(f), "citation-style", file));
        else if (f === t.word) {
          const bytes = await readReplaced(file);
          result.sources.push({ path: at(f), role: "word-reference", version: digest(bytes), bytes: bytes.length });
        } else if (/\.lua$/i.test(f)) await read(at(f), "filter", file);
        else {
          const text = await read(at(f), "template", file);
          for (const d of declarationsIn(uncomment(text))) parameter("declarations", d.name, d.value, at(f), d.line);
        }
      }
    } catch (error: any) {
      result.issues.push(issue(tr("{path} could not be inspected: {message}"), { path: name, message: error.message }));
    }
    if (m.citationStyle) result.issues.push(issue(tr("The manuscript names its own citation style ({style}); the template's style is what a build uses."), { style: m.citationStyle }));
    result.issues.push(
      issue(tr("Template defaults and declarations are reference values, not proof of the built layout: Pandoc's template applies them through conditions, and the Word reference document's styles are not read here. Inspect PDF and Word independently.")),
    );
    return result;
  }

  /** The text of one inspected source, by the path the inspection gave, a page of lines at a time. */
  async source(root: string, config: ProjectConfig, chapters: string[], rel: string, from = 1, lines = 400) {
    const overview = await this.inspect(root, config, chapters);
    const listed = overview.sources.find((s) => s.path === rel);
    if (!listed) throw new OperationError("not_found", tr("That file is not among the template's inspected sources"));
    if (listed.role === "word-reference") throw new OperationError("refused", tr("A Word reference document is not text; open it in Word to see its styles"));
    let file: string;
    const t = /^template:([^/]+)\/(.+)$/.exec(rel);
    if (t) file = path.join((await this.templates.get(t[1])).dir, t[2]);
    else file = await safePath(root, rel);
    const all = (await readReplaced(file, "utf8")).split("\n");
    const start = Math.max(1, from);
    return { path: rel, version: listed.version, from: start, lines: all.length, text: all.slice(start - 1, start - 1 + Math.min(lines, 2000)).join("\n") };
  }
}
