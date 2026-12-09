/**
 * A patent application's parts (writing model, 4.2 and 13): the request is a
 * form, YAML data; a design's views are a list of pictures, each named by its
 * view; its brief description is numbered statements. The rules here are
 * those of the form the Chinese patent office checks on filing (Implementing
 * Regulations, rules 17 to 31; Guidelines, part I, chapters 1 to 3), and the
 * office's own files: for a design `130001.xml` (the views) and `130002.xml`
 * (the brief description); for an invention or a utility model `100001.xml`
 * to `100004.xml` (claims, description, drawings, abstract), as its electronic
 * filing takes them. Pure.
 */
import { z } from "zod/v4";
import { masked } from "./obsidian-syntax.ts";
import { numeralsForPandoc } from "./reference-numerals.ts";

export const patentKinds = ["invention", "utility", "design"] as const;
export type PatentKind = (typeof patentKinds)[number];

/** The request, a form: `request.yaml`, a part of the main manuscript with the role `request`. */
export const RequestSchema = z.object({
  /** The name of the invention, or of the product a design is used in. */
  title: z.string().trim().min(1).max(200),
  applicants: z.array(z.string().trim().min(1)).default([]),
  /** Inventors, or a design's designers. */
  inventors: z.array(z.string().trim().min(1)).default([]),
  /** The applicant's own number for the case; it names the files of a filing package (`D01_130001_0001.jpg`). */
  case: z.string().regex(/^[A-Za-z0-9-]{1,32}$/).optional(),
  /** A design: whether colour is claimed. */
  colorClaim: z.boolean().optional(),
  /** A design: the view published with the grant. */
  announcementView: z.string().trim().min(1).optional(),
  /** A design: how many pages its brief description has, as the views file declares. */
  briefDescriptionPages: z.number().int().min(1).max(20).default(1),
  /** Once filed: as the office writes it. */
  applicationNumber: z.string().trim().min(1).optional(),
  filedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});
export type Request = z.infer<typeof RequestSchema>;

export type PatentProblem = { part: string; line: number; message: string; values?: Record<string, string | number> };

// Views -----------------------------------------------------------------------

/** The names of a design's views (Guidelines, part I, chapter 3, 4.2). A name may be preceded by what it shows: "组合状态 主视图", "组件1 立体图". */
export const viewNames = ["主视图", "后视图", "左视图", "右视图", "俯视图", "仰视图", "立体图", "使用状态参考图", "展开图", "剖视图", "剖面图", "局部放大图", "变化状态图", "参考图"];

export type View = { name: string; file: string; line: number };

/** The views of a design's views part: each picture, named by its caption, in order. */
export function designViews(text: string): View[] {
  const src = masked(text);
  const out: View[] = [];
  for (const m of src.matchAll(/!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?\s*\)/g)) out.push({ name: m[1].trim(), file: decodeURI(m[2]), line: src.slice(0, m.index!).split("\n").length });
  for (const m of src.matchAll(/!\[\[([^\]|#]+)\|([^\]]*)\]\]/g)) out.push({ name: m[2].trim(), file: m[1].trim(), line: src.slice(0, m.index!).split("\n").length });
  return out.sort((a, b) => a.line - b.line);
}

/** Whether a caption is a view's name: one of the names, after what it shows. */
export const isViewName = (name: string) => viewNames.some((v) => name === v || name.endsWith(` ${v}`) || name.endsWith(v));

// Brief description -----------------------------------------------------------

/** A brief description's statements, as the office's file holds them: one a line, without the heading. */
export function briefDescriptionText(markdown: string) {
  const body = markdown
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/^---\n[\s\S]*?\n---\n/, "")
    .split("\n")
    .filter((l) => !/^#{1,6}\s/.test(l));
  const items: string[] = [];
  let cur: string[] = [];
  const flush = () => {
    if (cur.length) items.push(cur.join("").trim());
    cur = [];
  };
  for (const l of body) {
    if (!l.trim()) flush();
    else if (/^\s*\d{1,2}[.．、]\s*/.test(l)) {
      flush();
      cur.push(l.trim());
    } else cur.push(l.trim());
  }
  flush();
  return items.filter(Boolean).join("\n");
}

const statement = (text: string, label: RegExp) => {
  for (const line of text.split("\n")) {
    const m = label.exec(line);
    if (m) return line.slice(m.index + m[0].length).replace(/[。.]\s*$/, "").trim();
  }
  return null;
};

// Checks ----------------------------------------------------------------------

/** A design application: request, views and brief description checked together. */
export function checkDesign(input: { request: Request | null; requestPath: string; views: View[]; viewsPath: string; brief: string | null; briefPath: string }): PatentProblem[] {
  const out: PatentProblem[] = [];
  const { request, views } = input;
  if (!request) out.push({ part: input.requestPath, line: 1, message: /*i18n*/ "The application has no request: add a request part (request.yaml) with the product's name" });
  if (!views.length) out.push({ part: input.viewsPath, line: 1, message: /*i18n*/ "The design has no views" });
  const seen = new Set<string>();
  for (const v of views) {
    if (!v.name) out.push({ part: input.viewsPath, line: v.line, message: /*i18n*/ "A view has no name: give the picture its view as caption, as {example}", values: { example: "![主视图](views/01.jpg)" } });
    else if (!isViewName(v.name)) out.push({ part: input.viewsPath, line: v.line, message: /*i18n*/ "{name} is not the name of a view ({names})", values: { name: v.name, names: viewNames.slice(0, 7).join("、") } });
    if (v.name && seen.has(v.name)) out.push({ part: input.viewsPath, line: v.line, message: /*i18n*/ "Two views are called {name}", values: { name: v.name } });
    seen.add(v.name);
    if (!/\.jpe?g$/i.test(v.file)) out.push({ part: input.viewsPath, line: v.line, message: /*i18n*/ "{name} is not a JPEG picture: the office takes views as JPEG", values: { name: v.name || v.file } });
  }
  if (request?.announcementView && views.length && !views.some((v) => v.name === request.announcementView))
    out.push({ part: input.requestPath, line: 1, message: /*i18n*/ "The view to publish, {name}, is not among the views", values: { name: request.announcementView } });
  if (input.brief === null) out.push({ part: input.briefPath, line: 1, message: /*i18n*/ "The design has no brief description" });
  else {
    const name = statement(input.brief, /名称[：:]/);
    const use = statement(input.brief, /用途[：:]/);
    const points = statement(input.brief, /设计要点[：:]/);
    const best = statement(input.brief, /最能表明设计要点的图片或照片[：:]/);
    if (!name) out.push({ part: input.briefPath, line: 1, message: /*i18n*/ "The brief description does not give the product's name" });
    else if (request && name !== request.title) out.push({ part: input.briefPath, line: 1, message: /*i18n*/ "The brief description names the product {name}; the request names it {title}", values: { name, title: request.title } });
    if (!use) out.push({ part: input.briefPath, line: 1, message: /*i18n*/ "The brief description does not say what the product is used for" });
    if (!points) out.push({ part: input.briefPath, line: 1, message: /*i18n*/ "The brief description does not say where the design's points lie" });
    if (!best) out.push({ part: input.briefPath, line: 1, message: /*i18n*/ "The brief description does not name the view that best shows the design" });
    else if (views.length && !views.some((v) => v.name === best)) out.push({ part: input.briefPath, line: 1, message: /*i18n*/ "The brief description names {name} as the view that best shows the design, which is not among the views", values: { name: best } });
    const refuses = /不请求保护色彩/.test(input.brief);
    const claims = !refuses && /请求保护色彩/.test(input.brief);
    if (request?.colorClaim === true && !claims) out.push({ part: input.briefPath, line: 1, message: /*i18n*/ "The request claims colour; the brief description does not say so" });
    if (request?.colorClaim === false && claims) out.push({ part: input.briefPath, line: 1, message: /*i18n*/ "The brief description claims colour; the request does not" });
  }
  return out;
}

/** An invention or utility application's form, part by part (rules 17, 23 and 26; Guidelines, part I, chapter 1). */
export function checkInvention(input: { kind: "invention" | "utility"; request: Request | null; requestPath: string; description: { path: string; text: string } | null; abstract: { path: string; text: string } | null; hasClaims: boolean; claimsPath: string; hasDrawings: boolean }): PatentProblem[] {
  const out: PatentProblem[] = [];
  if (!input.request) out.push({ part: input.requestPath, line: 1, message: /*i18n*/ "The application has no request: add a request part (request.yaml) with the invention's name" });
  else if ([...input.request.title].length > 25) out.push({ part: input.requestPath, line: 1, message: /*i18n*/ "The name of the invention has {n} characters; the office asks for no more than 25", values: { n: [...input.request.title].length } });
  if (!input.hasClaims) out.push({ part: input.claimsPath, line: 1, message: /*i18n*/ "The claims part has no claims block" });
  if (input.kind === "utility" && !input.hasDrawings) out.push({ part: input.requestPath, line: 1, message: /*i18n*/ "A utility model needs drawings" });
  if (input.description) {
    const headings = [...input.description.text.matchAll(/^#{1,6}\s+(.+)$/gm)].map((m) => m[1].trim());
    const sections: [RegExp, string][] = [
      [/技术领域|technical field/i, "技术领域 / Technical field"],
      [/背景技术|background/i, "背景技术 / Background"],
      [/(发明|实用新型)内容|summary/i, `${input.kind === "utility" ? "实用新型内容" : "发明内容"} / Summary`],
      ...(input.hasDrawings ? ([[/附图说明|drawings/i, "附图说明 / Description of the drawings"]] as [RegExp, string][]) : []),
      [/具体实施方式|detailed description|embodiments?/i, "具体实施方式 / Detailed description"],
    ];
    for (const [re, name] of sections)
      if (!headings.some((h) => re.test(h))) out.push({ part: input.description.path, line: 1, message: /*i18n*/ "The description has no section {name}", values: { name } });
  }
  if (input.abstract) {
    const text = input.abstract.text.split("\n").filter((l) => !/^#{1,6}\s/.test(l)).join("").replace(/\s+/g, "");
    const n = [...text.replace(/\[([^\]]+)\]\{ref=([^}]+)\}/g, "$1$2")].length;
    if (n > 300) out.push({ part: input.abstract.path, line: 1, message: /*i18n*/ "The abstract has {n} characters; the office allows 300", values: { n } });
  }
  return out;
}

// The office's files ------------------------------------------------------------

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The name a view takes in a filing package: `D01_130001_0005.jpg`, by its place among the views. */
export const viewFileName = (caseId: string | undefined, index: number) => `${caseId ?? "views"}_130001_${String(index).padStart(4, "0")}.jpg`;

/**
 * `130001.xml`, a design's pictures, as the office's filing takes it: the brief description's pages, the
 * product's name, and each view by its index, name and file. `views` carry the index they have in the
 * application, so that replacement pages keep the index of the view they replace.
 */
export function designViewsXml(input: { title: string; pages: number; views: { index: number; name: string; file: string }[] }) {
  const lines = [
    "<?xml version='1.0' encoding='UTF-8'?>",
    '<!DOCTYPE 外观设计图或照片 SYSTEM "130001.dtd">',
    "<外观设计图或照片>",
    "  <声明>",
    `    <外观设计简要说明的页数>${input.pages}</外观设计简要说明的页数>`,
    `    <使用该外观设计的产品名称>${esc(input.title)}</使用该外观设计的产品名称>`,
    "  </声明>",
    "  <图或照片>",
    ...input.views.flatMap((v) => [`    <图照片 Index="${v.index}">`, `      <视图名称>${esc(v.name)}</视图名称>`, `      <视图>${esc(v.file)}</视图>`, "    </图照片>"]),
    "  </图或照片>",
    "</外观设计图或照片>",
  ];
  return `${lines.join("\n")}\n`;
}

/** `130002.xml`, a design's brief description: its statements, one a line. */
export function briefDescriptionXml(text: string) {
  return `<?xml version='1.0' encoding='UTF-8'?>\n<!DOCTYPE 外观设计简要说明 SYSTEM "130002.dtd">\n<外观设计简要说明>${esc(text)}</外观设计简要说明>\n`;
}

/**
 * A description's paragraphs numbered as the office prints them, "[0001]", at build time: numbers are never
 * written by hand. Headings, lists, tables, pictures, fenced and raw blocks are not paragraphs.
 */
export function numberParagraphs(text: string, from = 1) {
  let n = from;
  const blocks = text.split(/\n{2,}/);
  let fenced: string | null = null;
  return blocks
    .map((b) => {
      const t = b.trim();
      const open = /^(```+|~~~+)/.exec(t);
      if (fenced) {
        if (t.includes(fenced)) fenced = null;
        return b;
      }
      if (open) {
        if (!t.slice(open[1].length).includes(open[1])) fenced = open[1];
        return b;
      }
      if (!t || /^(#{1,6}\s|[-*+]\s|\d+[.)]\s|\||!\[|<|\\begin|>)/.test(t)) return b;
      return `[${String(n++).padStart(4, "0")}] ${b.replace(/^\s+/, "")}`;
    })
    .join("\n\n");
}

// An invention's or a utility model's office files (R14) --------------------------

const attr = (s: string) => esc(s).replace(/"/g, "&quot;");
const cjkChar = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef\u3000-\u303f]/;

/**
 * Scholay Markdown as the office's plain text: reference numerals printed as the office reads them (名12 in the
 * description, 名（12）in the claims), other spans, emphasis, code and links reduced to their words, and soft line
 * breaks joined, with no space between Chinese or Japanese characters.
 */
export function filingText(markdown: string, opts: { claims: boolean; lang?: string }) {
  let t = numeralsForPandoc(markdown, { lang: opts.lang ?? "zh", claims: opts.claims });
  t = t
    .replace(/\[([^\[\]\n]+)\]\{[^}\n]*\}/g, "$1")
    .replace(/!?\[([^\[\]\n]*)\]\([^)\n]*\)/g, "$1")
    .replace(/\*\*([^*\n]+)\*\*/g, "$1")
    .replace(/\*([^*\n]+)\*/g, "$1")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/\\([\\`*_{}\[\]()#+\-.!~^|])/g, "$1");
  const lines = t.split("\n").map((l) => l.trim()).filter(Boolean);
  let out = "";
  for (const l of lines) {
    if (!out) out = l;
    else out += cjkChar.test(out.at(-1)!) || cjkChar.test(l[0]) ? l : ` ${l}`;
  }
  return out;
}

export type DescriptionBlock = { kind: "heading"; level: number; text: string; line: number } | { kind: "p"; text: string; line: number } | { kind: "other"; text: string; line: number };

/**
 * A description's blocks as the office's file holds them: the part's own title (a first level-1 heading) is left
 * out, `##` is a heading of level 1 and `###` of level 2, and every other paragraph of text is a numbered
 * paragraph. Lists, tables, pictures, fenced and raw blocks are "other": the office's file has no place for them
 * here yet, and a filing package refuses them.
 */
export function descriptionBlocks(markdown: string): DescriptionBlock[] {
  const out: DescriptionBlock[] = [];
  const lines = markdown.split("\n");
  let i = 0;
  let titled = false;
  while (i < lines.length) {
    if (!lines[i].trim()) {
      i++;
      continue;
    }
    const start = i;
    const fence = /^\s*(```+|~~~+)/.exec(lines[i]);
    if (fence) {
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence[1])) i++;
      i++;
      out.push({ kind: "other", text: lines.slice(start, i).join("\n"), line: start + 1 });
      continue;
    }
    const h = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(lines[i]);
    if (h) {
      i++;
      if (h[1].length === 1 && !titled && !out.length) {
        titled = true;
        continue;
      }
      out.push({ kind: "heading", level: Math.max(1, h[1].length - 1), text: filingText(h[2], { claims: false }), line: start + 1 });
      continue;
    }
    while (i < lines.length && lines[i].trim() && !/^#{1,6}\s/.test(lines[i])) i++;
    const text = lines.slice(start, i).join("\n");
    if (/^\s*([-*+]\s|\d+[.)]\s|\||!\[|<|\\begin|>|\$\$)/.test(text)) out.push({ kind: "other", text, line: start + 1 });
    else out.push({ kind: "p", text: filingText(text, { claims: false }), line: start + 1 });
  }
  return out;
}

const bodyOpen = (code: string) => [`<?xml version='1.0' encoding='UTF-8'?>`, `<!DOCTYPE cn-application-body SYSTEM "${code}.dtd">`, `<cn-application-body lang="zh" country="CN" dtd-version="1.0">`];
const bodyFile = (code: string, inner: string[]) => `${[...bodyOpen(code), ...inner, "</cn-application-body>"].join("\n")}\n`;

/** `100001.xml`, the claims: each claim by its number, its text as the office reads it. */
export function claimsXml(claims: { n: number; text: string }[]) {
  return bodyFile("100001", [
    "  <cn-claims>",
    ...claims.flatMap((c) => [`    <claim num="${c.n}" id="c${String(c.n).padStart(4, "0")}">`, `      <claim-text>${esc(c.text)}</claim-text>`, "    </claim>"]),
    "  </cn-claims>",
  ]);
}

/** `100002.xml`, the description: the invention's name, its headings and its paragraphs numbered from 0001. */
export function descriptionXml(title: string, blocks: DescriptionBlock[]) {
  let n = 0;
  const inner = blocks.flatMap((b) =>
    b.kind === "heading" ? [`    <heading level="${b.level}">${esc(b.text)}</heading>`] : b.kind === "p" ? [`    <p num="${String(++n).padStart(4, "0")}" Italic="0">${esc(b.text)}</p>`] : [],
  );
  return bodyFile("100002", ["  <description>", `    <invention-title>${esc(title)}</invention-title>`, ...inner, "  </description>"]);
}

/** The name a figure of the drawings takes in a filing package: `U01_100003_0002.jpg`, by its number. */
export const drawingFileName = (caseId: string | undefined, index: number) => `${caseId ?? "drawings"}_100003_${String(index).padStart(4, "0")}.jpg`;

/** A JPEG's size in pixels and its resolution in dots per inch, from its frame and JFIF headers. */
export function jpegSize(bytes: Uint8Array): { width: number; height: number; dpiX: number | null; dpiY: number | null } | null {
  if (!(bytes[0] === 0xff && bytes[1] === 0xd8)) return null;
  let i = 2;
  let dpiX: number | null = null;
  let dpiY: number | null = null;
  while (i + 4 <= bytes.length) {
    if (bytes[i] !== 0xff) return null;
    const marker = bytes[i + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    const len = (bytes[i + 2] << 8) | bytes[i + 3];
    if (marker === 0xe0 && String.fromCharCode(...bytes.subarray(i + 4, i + 8)) === "JFIF") {
      const unit = bytes[i + 11];
      const x = (bytes[i + 12] << 8) | bytes[i + 13];
      const y = (bytes[i + 14] << 8) | bytes[i + 15];
      if (unit === 1) [dpiX, dpiY] = [x, y];
      else if (unit === 2) [dpiX, dpiY] = [x * 2.54, y * 2.54];
    }
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc)
      return { height: (bytes[i + 5] << 8) | bytes[i + 6], width: (bytes[i + 7] << 8) | bytes[i + 8], dpiX, dpiY };
    i += 2 + len;
  }
  return null;
}

/** A length in pixels at a resolution, in millimetres as the office's file gives a figure's size. */
export const millimetres = (px: number, dpi: number) => ((px / dpi) * 25.4).toFixed(3);

/** `100003.xml`, the drawings: each figure by its number, its label 图N, its file and its size in millimetres. */
export function drawingsXml(figures: { num: number; file: string; wi: string; he: string }[]) {
  return bodyFile("100003", [
    "  <cn-drawings>",
    ...figures.flatMap((f) => [
      `    <figure num="${f.num}" id="f${String(f.num).padStart(4, "0")}" figure-labels="图${f.num}">`,
      `      <img file="${attr(f.file)}" wi="${f.wi}" he="${f.he}" img-format="jpg" img-content="drawing"/>`,
      "    </figure>",
    ]),
    "  </cn-drawings>",
  ]);
}

/** `100004.xml`, the abstract: its paragraphs numbered from 1. */
export function abstractXml(paragraphs: string[]) {
  return bodyFile("100004", ["  <cn-abstract>", ...paragraphs.map((p, i) => `    <p num="${i + 1}" Italic="0">${esc(p)}</p>`), "  </cn-abstract>"]);
}
