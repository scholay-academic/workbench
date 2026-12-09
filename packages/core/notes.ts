/**
 * A citation as a reader of the whole text sees it (design, 4): a note that
 * names the work in a few words, with the page cited. Made from the library's
 * record of the work, or from the manuscript's bibliography entry where the
 * library has none. Short and readable, not the school's citation style,
 * which only the typeset outputs carry.
 */
import type { BibEntry } from "./citation-check.ts";
import type { Locator } from "./citations.ts";

export type NoteSource = { names: string[]; title: string; container: string; year: string };

const unspaced = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}]/u;
/** Chinese, Japanese or Korean: what a note in Chinese puts in book quotes. Thai and Lao, also written without spaces, are not. */
const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
/** A word that makes a name a body's: a ministry, a department, a house of heritage. */
const bodyWord = /(?<!\p{L})(department|ministry|minist[eè]re|d[ée]partement|institute|institut|university|universit[ée]|office|bureau|unesco|committee|comit[ée]|council|centre|center|agency|commission|association|organi[sz]ation|society|foundation|government|maison)(?!\p{L})/iu;

/** A family name from one author as written: "Family, Given", "Given Family", or a body named whole. */
function family(name: string) {
  const n = name.trim();
  if (!n) return "";
  if (bodyWord.test(n)) return n;
  if (n.includes(",")) return n.split(",")[0].trim();
  if (unspaced.test(n) || !n.includes(" ")) return n;
  // A lowercase word (of, du, van) marks a body's name, or a family name with its particle: either is given whole.
  if (/(?:^|\s)\p{Ll}+(?=\s)/u.test(n)) return n;
  return n.split(/\s+/).at(-1)!;
}

/** From a record of the library: its authors ("A B; C D"), title, venue and year. */
export function noteFromRecord(item: { title: string; authors: string; metadata?: Record<string, unknown> }): NoteSource {
  const m = item.metadata ?? {};
  const pick = (...keys: string[]) => keys.map((k) => m[k]).find((v) => typeof v === "string" || typeof v === "number");
  return {
    names: item.authors.split(/\s*;\s*/).map(family).filter(Boolean),
    title: item.title,
    container: String(pick("venue", "journal", "booktitle", "publisher") ?? ""),
    year: String(pick("year") ?? ""),
  };
}

/** From a bibliography entry: its authors ("A, B and C, D"), title, journal or publisher, and year. */
export function noteFromBib(e: BibEntry): NoteSource {
  const f = e.fields;
  return {
    names: e.names.map((n) => (n.body ? n.name : family(n.name))).filter(Boolean),
    title: e.title,
    container: f.journaltitle || f.journal || f.booktitle || f.institution || f.school || f.publisher || "",
    year: e.year,
  };
}

/** The note's words: names (three at most), title, where it appeared, year. */
export function noteText(s: NoteSource) {
  const names = s.names.length > 3 ? `${s.names[0]}${cjk.test(s.title) ? " 等" : " et al."}` : s.names.join(", ");
  const quote = (t: string) => (cjk.test(t) ? `《${t}》` : `“${t}”`);
  // A journal or a book is named in book quotes; a school, a publisher or a ministry is not, its place in brackets after it or not.
  const body = /(大学|学院|研究所|研究院|出版社|委员会|部|局|University|Institute|Ministry|Press|Department)$/i.test(s.container.trim().replace(/\s*[（(][^（）()]*[）)]$/, ""));
  // Where an author's name already holds it (a ministry's report published by the ministry), it is not said twice.
  const said = s.names.some((n) => n.includes(s.container.trim()));
  const container = s.container && !said ? (cjk.test(s.container) && !body ? `《${s.container}》` : s.container) : "";
  // A LaTeX escape kept in a record (Mapping \& Heritage) is read as the character it stands for.
  return [names, s.title ? quote(s.title) : "", container, s.year].filter(Boolean).join(", ").replace(/\\([&%$#_{}])/g, "$1");
}

/** The page a citation names, as a note says it: printed pages as such, a page of the PDF as that, anything else as written. */
export function locatorText(l: Locator | null) {
  if (!l) return "";
  if (l.label === "other") return l.raw.trim();
  const pages = l.to && l.to !== l.from ? `${l.from}–${l.to}` : String(l.from);
  return l.pdf ? `PDF p. ${pages}` : `p. ${pages}`;
}
