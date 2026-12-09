/**
 * The citation check's rules (distillation, 6.5): what a manuscript cites, and
 * which library record each reference names.
 *
 * Brought from the earlier code base (desktop/citation-check.ts at
 * pre-rewrite): the readers and the matching are unchanged. Changed here: the
 * BibTeX reader keeps every field (a record can be made from an entry), a
 * match says by which rule it was found, a record's own citation key counts as
 * the key it was registered with, Markdown is read by its Pandoc citations,
 * and a cited key that no bibliography describes is matched by DOI and key
 * only. The Word reader is not carried: a manuscript is Markdown or LaTeX.
 */
import { markdownCitations } from "./citations.ts";

/**
 * Headings that open a reference list in a manuscript, lower-cased. Manuscripts
 * are the user's data and are written in several languages; read, never written.
 */
export const referenceHeadings = [
  "references",
  "reference list",
  "bibliography",
  "works cited",
  "literature cited",
  "参考文献",
  "參考文獻",
  "引用文献",
  "ເອກະສານອ້າງອີງ",
  "เอกสารอ้างอิง",
  "บรรณานุกรม",
];

export const normalize = (text: string) =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, "");
export const doiKey = (doi: string) =>
  doi
    .trim()
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "")
    .replace(/^doi:\s*/i, "")
    .replace(/[.,;]+$/, "")
    .toLowerCase();
/** Dice coefficient over character pairs: 1 for the same text, 0 for nothing shared. */
export const similarity = (a: string, b: string) => {
  if (a === b) return a ? 1 : 0;
  if (a.length < 2 || b.length < 2) return 0;
  const pairs = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i++) {
    const pair = a.slice(i, i + 2);
    pairs.set(pair, (pairs.get(pair) ?? 0) + 1);
  }
  let shared = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const pair = b.slice(i, i + 2),
      n = pairs.get(pair) ?? 0;
    if (n) {
      pairs.set(pair, n - 1);
      shared++;
    }
  }
  return (2 * shared) / (a.length + b.length - 2);
};

/** Share of `part`'s character pairs that also occur in `whole`. */
const coverage = (part: string, whole: string) => {
  const pairs = new Set<string>();
  for (let i = 0; i < whole.length - 1; i++) pairs.add(whole.slice(i, i + 2));
  let shared = 0;
  for (let i = 0; i < part.length - 1; i++)
    if (pairs.has(part.slice(i, i + 2))) shared++;
  return shared / Math.max(1, part.length - 1);
};

const braces = (value: string) =>
  value
    .replace(/\\[a-zA-Z]+\s*/g, "")
    .replace(/[{}]/g, "")
    .replace(/\s+/g, " ")
    .trim();

export type BibEntry = {
  type: string;
  title: string;
  doi: string;
  year: string;
  author: string;
  /** The authors (or editors) one by one, as BibTeX splits them; `body` for a name wholly in braces, a body's name to be given whole. */
  names: { name: string; body: boolean }[];
  /** Every field of the entry, lower-cased names, braces and commands removed. */
  fields: Record<string, string>;
};

/** A BibTeX name list split where BibTeX splits it: at an "and" outside braces. */
function nameList(raw: string) {
  const parts: string[] = [];
  let depth = 0,
    from = 0;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c === "{") depth++;
    else if (c === "}") depth--;
    else if (!depth && /\s/.test(c)) {
      const and = /^\s+and\s+/i.exec(raw.slice(i));
      if (and) {
        parts.push(raw.slice(from, i));
        from = i + and[0].length;
        i = from - 1;
      }
    }
  }
  parts.push(raw.slice(from));
  return parts
    .map((part) => {
      const t = part.trim();
      // Wholly in one pair of braces: {Department of Museums and Archaeology}.
      let depth = 0,
        whole = t.startsWith("{") && t.endsWith("}");
      for (let i = 0; whole && i < t.length - 1; i++) {
        if (t[i] === "{") depth++;
        else if (t[i] === "}" && --depth === 0) whole = false;
      }
      return { name: braces(t), body: whole };
    })
    .filter((n) => n.name);
}

/** Entries of a BibTeX file by key, with their fields. */
export function bibEntries(source: string) {
  const entries = new Map<string, BibEntry>();
  const starts = [...source.matchAll(/^[ \t]*@(\w+)\s*\{\s*([^,\s]+)\s*,/gm)];
  starts.forEach((m, index) => {
    if (/^(comment|string|preamble)$/i.test(m[1])) return;
    const body = source.slice(
      m.index! + m[0].length,
      starts[index + 1]?.index ?? source.length,
    );
    const value = (from: number, raw = false) => {
      let i = from;
      const open = body[i];
      if (open !== "{" && open !== '"') {
        const bare = /^[^,\n]*/.exec(body.slice(i))![0];
        return raw ? bare : braces(bare);
      }
      let depth = 0,
        out = "";
      for (i++; i < body.length; i++) {
        const c = body[i];
        if (c === "{") depth++;
        else if (c === "}") {
          if (!depth && open === "{") break;
          depth--;
        } else if (c === '"' && open === '"' && !depth) break;
        out += c;
      }
      return raw ? out : braces(out);
    };
    const field = (name: string, raw = false) => {
      const start = new RegExp(`(?:^|[,\\s])${name}\\s*=\\s*`, "i").exec(body);
      return start ? value(start.index + start[0].length, raw) : "";
    };
    const fields: Record<string, string> = {};
    // Field names at the start of a line, or after a comma: a name inside a value is not one.
    for (const f of body.matchAll(/(?:^|[,\n])[ \t]*([a-zA-Z][\w-]*)\s*=\s*/g)) {
      const name = f[1].toLowerCase();
      if (!(name in fields)) fields[name] = field(f[1]);
    }
    entries.set(m[2], {
      type: m[1].toLowerCase(),
      title: field("title"),
      doi: field("doi"),
      year: field("year") || field("date").slice(0, 4),
      author: field("author") || field("editor"),
      names: nameList(field("author", true) || field("editor", true)),
      fields,
    });
  });
  return entries;
}

export type CitedReference = {
  /** The citation key; for a plain reference line, its normalised text. */
  key: string;
  /** The reference as a reader would see it. */
  text: string;
  title?: string;
  doi?: string;
  /** How often the text cites it; 0 for `\nocite`. Absent for a listed reference. */
  uses?: number;
  /** The bibliography entry behind the key, where there is one. */
  entry?: BibEntry;
};

const uncomment = (tex: string) => tex.replace(/(?<!\\)%.*$/gm, "");
const posix = {
  dirname: (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "."),
  join: (...parts: string[]) => {
    const out: string[] = [];
    for (const part of parts.join("/").split("/")) {
      if (!part || part === ".") continue;
      if (part === ".." && out.length && out.at(-1) !== "..") out.pop();
      else out.push(part);
    }
    return out.join("/");
  },
};

const describe = (key: string, e: BibEntry | undefined) =>
  e
    ? [e.author, e.year && `(${e.year})`, e.title].filter(Boolean).join(" ")
    : `${key} (not in the bibliography file)`;

/**
 * What a LaTeX manuscript cites: every `\cite`-family key in the entry file and
 * the files it inputs, described from the bibliography files it names. `also`
 * names files to read whether or not the entry file inputs them.
 */
export async function texCitations(
  entry: string,
  read: (relative: string) => Promise<string | null>,
  also: string[] = [],
  /** Keys to describe from the bibliography even where the text does not cite them, with no use. */
  listed: string[] = [],
): Promise<CitedReference[]> {
  const base = posix.dirname(entry);
  const uses = new Map<string, number>();
  for (const key of listed) uses.set(key, 0);
  const bibs = new Set<string>();
  const seen = new Set<string>();
  const visit = async (relative: string, depth: number) => {
    if (seen.has(relative) || depth > 8 || seen.size > 400) return;
    seen.add(relative);
    const source = await read(relative);
    if (source === null) return;
    const tex = uncomment(source);
    for (const m of tex.matchAll(
      /\\([a-zA-Z]*cite[a-zA-Z]*)\*?(?:\s*\[[^\]]*\])*\s*\{([^}]*)\}/g,
    ))
      for (const key of m[2].split(",")) {
        const k = key.trim();
        // "#1" is a macro parameter in a style file, not a key.
        if (!k || k === "*" || k.includes("#")) continue;
        // \nocite lists a work in the bibliography without citing it in the text.
        uses.set(k, (uses.get(k) ?? 0) + (m[1] === "nocite" ? 0 : 1));
      }
    for (const m of tex.matchAll(
      /\\(?:addbibresource|bibliography)\s*\{([^}]*)\}/g,
    ))
      for (const name of m[1].split(","))
        if (name.trim())
          bibs.add(
            /\.bib$/i.test(name.trim()) ? name.trim() : name.trim() + ".bib",
          );
    for (const m of tex.matchAll(
      /\\(?:input|include|subfile)\s*\{([^}]*)\}/g,
    )) {
      const name = m[1].trim();
      if (!name) continue;
      await visit(
        posix.join(base, /\.[a-z]+$/i.test(name) ? name : name + ".tex"),
        depth + 1,
      );
    }
  };
  await visit(entry, 0);
  for (const relative of also) await visit(relative, 1);
  const entries: ReturnType<typeof bibEntries> = new Map();
  for (const bib of bibs) {
    const source = await read(posix.join(base, bib));
    if (source !== null)
      for (const [k, v] of bibEntries(source)) entries.set(k, v);
  }
  return [...uses].map(([key, count]) => {
    const e = entries.get(key);
    return {
      key,
      uses: count,
      title: e?.title || undefined,
      doi: e?.doi || undefined,
      text: describe(key, e),
      entry: e,
    };
  });
}

/**
 * What a Markdown manuscript cites: every Pandoc citation key of its chapters,
 * in the order first cited, described from the bibliography files it names
 * and otherwise by `known`, which says what a key stands for in the library.
 * A key the typesetting only lists counts as listed, with no use, as `\nocite`
 * does in a LaTeX manuscript.
 */
export function markdownReferences(
  chapters: string[],
  bibliographies: string[],
  known: (key: string) => { title: string; doi: string; text: string } | null,
  /** Keys the typesetting lists in the bibliography without a citation in the text (`\nocite` in its entry). */
  listed: string[] = [],
): CitedReference[] {
  const uses = new Map<string, number>();
  // The entry's own keys come first, as they do when the LaTeX manuscript is read from its entry.
  for (const key of listed) uses.set(key, 0);
  for (const text of chapters)
    for (const c of markdownCitations(text)) uses.set(c.key, (uses.get(c.key) ?? 0) + 1);
  const entries: ReturnType<typeof bibEntries> = new Map();
  for (const source of bibliographies)
    for (const [k, v] of bibEntries(source)) entries.set(k, v);
  return [...uses].map(([key, count]) => {
    const e = entries.get(key);
    const own = e ? null : known(key);
    return {
      key,
      uses: count,
      title: e?.title || own?.title || undefined,
      doi: e?.doi || own?.doi || undefined,
      text: e ? describe(key, e) : (own?.text ?? `${key} (no record has this citation key)`),
      entry: e,
    };
  });
}

/** The keys a LaTeX file lists by `\nocite` (not `\nocite{*}`), in order. Its inputs are not followed. */
export function nociteKeys(tex: string) {
  const keys: string[] = [];
  for (const m of uncomment(tex).matchAll(/\\nocite\s*\{([^}]*)\}/g))
    for (const key of m[1].split(",")) {
      const k = key.trim();
      if (k && k !== "*" && !k.includes("#") && !keys.includes(k)) keys.push(k);
    }
  return keys;
}

/** Index of the last reference-list heading among a manuscript's paragraphs, or -1. */
export function referenceListStart(paragraphs: string[]) {
  const heading = (p: string) =>
    referenceHeadings.includes(
      p
        .replace(/^[#\s\d.、．)）]+/, "")
        .replace(/[\s:：*#]+$/, "")
        .trim()
        .toLowerCase(),
    );
  let start = -1;
  paragraphs.forEach((p, i) => {
    if (p.length < 60 && heading(p)) start = i;
  });
  return start;
}
/**
 * How many citations the running text makes: numbered markers such as [3] or
 * [2-4], and author-year parentheses. A bare year range is not a citation.
 */
export function inTextCitations(paragraphs: string[]) {
  const start = referenceListStart(paragraphs);
  const body = (start < 0 ? paragraphs : paragraphs.slice(0, start)).join("\n");
  return (
    (body.match(/\[\d+(?:\s*[-–,，]\s*\d+)*\]/g)?.length ?? 0) +
    (body.match(
      /[（(][^（()）\n]*\p{L}{2}[^（()）\n]*?[,，\s](?:19|20)\d{2}[a-z]?[^（()）\n]{0,14}[)）]/gu,
    )?.length ?? 0)
  );
}
/** The entries under the last reference-list heading of a manuscript's paragraphs. */
export function listedReferences(
  paragraphs: string[],
): CitedReference[] | null {
  const start = referenceListStart(paragraphs);
  if (start < 0) return null;
  const out: CitedReference[] = [];
  const seen = new Set<string>();
  for (const raw of paragraphs.slice(start + 1)) {
    if (/^#{1,6}\s/.test(raw)) break; // The next Markdown heading ends the list.
    const text = raw
      .replace(/^\s*(?:[-*+]\s+|\[\d+\]\s*|\(?\d+[.)、．）]\s*)/, "")
      .replace(/\s+/g, " ")
      .trim();
    const key = normalize(text).slice(0, 160);
    if (key.length < 8 || seen.has(key)) continue;
    seen.add(key);
    const doi = /\b10\.\d{4,9}\/[^\s"<>]+/.exec(text)?.[0];
    out.push({ key, text, doi });
  }
  return out;
}

export type Candidate = {
  id: string;
  title: string;
  doi: string;
  citekey?: string;
  metadata?: Record<string, unknown>;
};
/** The citation keys a record was imported or registered with, and its own. */
const recordKeys = (item: Candidate) => {
  const m = item.metadata ?? {};
  const imported = (m.importedFields ?? {}) as Record<string, unknown>;
  return [m.citationKey ?? m.citekey ?? imported["Citation key"], item.citekey]
    .filter((k): k is string => typeof k === "string")
    .map((k) => k.trim())
    .filter(Boolean);
};

export type Match = {
  itemId: string;
  confidence: "sure" | "likely";
  /** The rule that found it: the DOI, the key, the title, or a title inside a reference line. */
  by: "doi" | "key" | "title" | "line";
};

/**
 * Whether another title (given normalised) is a whole part of this one: its
 * opening, up to a mark that starts a subtitle or a translation (a colon, a
 * stop, a dash, a bracket), or all that one pair of brackets holds, as a
 * translation given after a title in its own language.
 */
function titlePart(longer: string, shorter: string) {
  for (const m of longer.matchAll(
    /[:：.。!?！？;；,，|/\\(（[【《「]|\s[-–—]|[–—]/g,
  ))
    if (normalize(longer.slice(0, m.index)) === shorter) return true;
  for (const m of longer.matchAll(
    /[(（[【《「]([^()（）[\]【】《》「」]*)[)）\]】》」]/g,
  ))
    if (normalize(m[1]) === shorter) return true;
  return false;
}

/** The library record a reference most plausibly names, or null. */
export function matchReference(
  reference: CitedReference,
  items: Candidate[],
): Match | null {
  if (reference.doi) {
    const doi = doiKey(reference.doi);
    const hit = items.find((i) => i.doi && doiKey(i.doi) === doi);
    if (hit) return { itemId: hit.id, confidence: "sure", by: "doi" };
  }
  if (reference.uses !== undefined) {
    // A bibliography key that a record was registered under is as good as a DOI.
    const keyed = items.find((i) => recordKeys(i).includes(reference.key));
    if (keyed) return { itemId: keyed.id, confidence: "sure", by: "key" };
    // A cited key the bibliography does not describe has no title to go by; the
    // words that say so are not a reference line. (The earlier check read them as one.)
    if (!reference.title) return null;
  }
  if (reference.title) {
    const title = normalize(reference.title);
    let sure: Candidate | undefined,
      sureScore = 0,
      likely: Candidate | undefined,
      likelyScore = 0;
    for (const item of items) {
      const own = normalize(item.title);
      const s = similarity(title, own);
      // A bibliography title may add a translation or subtitle to the record's
      // title, or leave the record's subtitle out: sure. One title found anywhere
      // else inside the other may name another work about it: only likely.
      // (Lefebvre's "The Production of Space" is inside "Tourism and the
      // Production of Space in Riverton".) Among sure ones the most similar
      // title wins, so a record with the bibliography's own title is never
      // passed over for one whose title it merely contains.
      const contained =
        own.length >= 12 &&
        title.length >= 12 &&
        (title.includes(own) || own.includes(title));
      if (
        s >= 0.85 ||
        (contained &&
          (titlePart(reference.title, own) || titlePart(item.title, title)))
      ) {
        if (s > sureScore) [sure, sureScore] = [item, s];
      } else if (contained && s > likelyScore) [likely, likelyScore] = [item, s];
    }
    if (sure) return { itemId: sure.id, confidence: "sure", by: "title" };
    return likely
      ? { itemId: likely.id, confidence: "likely", by: "title" }
      : null;
  }
  // A plain reference line: look for a record's title, or a long part of one, inside it.
  const text = normalize(reference.text);
  let whole: Candidate | undefined,
    wholeLength = 0,
    part: Candidate | undefined,
    partLength = 0;
  for (const item of items) {
    const title = normalize(item.title);
    if (title.length >= 6 && title.length > wholeLength && text.includes(title))
      [whole, wholeLength] = [item, title.length];
    for (const piece of item.title.split(
      /[,，;；:：|/\\()（）[\]【】《》_—–-]+/,
    )) {
      const p = normalize(piece);
      if (p.length >= 8 && p.length > partLength && text.includes(p))
        [part, partLength] = [item, p.length];
    }
  }
  if (whole) return { itemId: whole.id, confidence: "sure", by: "line" };
  if (part) return { itemId: part.id, confidence: "likely", by: "line" };
  // Titles are often retyped with small differences: most of the title's character pairs appear.
  let near: Candidate | undefined,
    score = 0;
  for (const item of items) {
    const title = normalize(item.title);
    if (title.length < 10) continue;
    const s = coverage(title, text);
    if (s > score) [near, score] = [item, s];
  }
  return near && score >= 0.85
    ? { itemId: near.id, confidence: "likely", by: "line" }
    : null;
}

/** What the check reports (distillation, 6.5): three lists. */
export type CitationReport = {
  /** "citations": keys the text cites. "reference-list": entries listed under a heading, which says what is listed, not what is cited. */
  basis: "citations" | "reference-list";
  manuscript: string | null;
  format: "markdown" | "latex" | null;
  /** In-text citation marks counted, for a reference list. */
  inText?: number;
  note?: string;
  /** Cited and found. */
  cited: {
    key: string;
    text: string;
    uses?: number;
    itemId: string;
    title: string;
    role: string | null;
    inScope: boolean;
    confidence: "sure" | "likely" | "chosen";
    by: Match["by"] | "choice" | "project";
    /** The record holds no file: a reference only. */
    noFile: boolean;
  }[];
  /** Cited with no record. */
  missing: { key: string; text: string; uses?: number; hasEntry: boolean }[];
  /** In scope but uncited. */
  uncited: { itemId: string; title: string; role: string | null; holdsFile: boolean }[];
};
