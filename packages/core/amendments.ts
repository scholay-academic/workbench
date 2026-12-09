/**
 * An amendment compared with what was filed (writing model, 5.4): a patent's
 * amended text may not go beyond what the application disclosed when it was
 * filed (China's Patent Law, article 33). Which amendments do is a person's
 * judgement; this says, part by part, what changed, and marks what certainly
 * needs that judgement: a view added, a reference numeral or a named part the
 * filed text does not have, a sentence found nowhere in it, a claim with no
 * counterpart. Pure: the engine reads the filed version from the delivery.
 */
import { parseClaims } from "./claims.ts";
import { designViews } from "./patent-application.ts";
import { numeralUses } from "./reference-numerals.ts";

export type FiledPart = { path: string; role: string; text: string | null; digest: string };

export type ViewChange = {
  index: number;
  name: string;
  status: "same" | "replaced" | "renamed" | "added" | "removed";
  file: string;
  digest?: string;
  /** The picture as filed: its path and digest. */
  before?: string;
  beforeDigest?: string;
  filedName?: string;
};
export type PartChange = {
  path: string;
  role: string;
  status: "same" | "changed" | "added" | "removed";
  added: { line: number; text: string }[];
  removed: string[];
};
export type AmendmentFlag = { path: string; line: number; message: string; values?: Record<string, string | number>; certain: boolean };

const sentences = (text: string) =>
  text
    .replace(/<!--[\s\S]*?-->/g, "")
    .split("\n")
    .flatMap((line, i) => line.split(/(?<=[。！？；.!?;])\s*/).map((s) => ({ line: i + 1, text: s.trim() })))
    .filter((s) => s.text && !/^#{1,6}\s/.test(s.text) && !/^(```|~~~)/.test(s.text));

/** Text compared without its spacing, punctuation width or numerals' markup. */
const norm = (s: string) =>
  s
    .normalize("NFKC")
    .replace(/\[([^\]]+)\]\{ref=([^}]+)\}/g, "$1$2")
    .replace(/^\s*\d{1,3}[.．、]\s*/, "")
    .replace(/[\s　]+/g, "")
    .toLowerCase();

/**
 * The amendments of a patent's parts since filing. `filed` and `now` are the parts of the main manuscript at
 * the two versions (a part's text is null when it is not text, or was not kept); `pictures` the digests of the
 * files each version's views showed, by path.
 */
export function compareWithFiled(input: { filed: FiledPart[]; now: FiledPart[]; filedPictures: Record<string, string>; nowPictures: Record<string, string> }) {
  const parts: PartChange[] = [];
  const flags: AmendmentFlag[] = [];
  const filedAll = norm(input.filed.map((p) => p.text ?? "").join("\n"));
  const filedNumerals = new Set(input.filed.flatMap((p) => (p.text ? numeralUses(p.text, p).map((u) => u.ref) : [])));
  const filedNames = new Set(input.filed.flatMap((p) => (p.text ? numeralUses(p.text, p).map((u) => norm(u.name)) : [])));
  const key = (p: FiledPart) => `${p.role}\u0000${p.path}`;
  const filedBy = new Map(input.filed.map((p) => [key(p), p]));
  const nowBy = new Map(input.now.map((p) => [key(p), p]));
  let views: ViewChange[] = [];
  let pictured: FiledPart | null = null;

  for (const p of input.now) {
    const was = filedBy.get(key(p)) ?? input.filed.find((f) => f.role === p.role && !nowBy.has(key(f)));
    if (!was) {
      parts.push({ path: p.path, role: p.role, status: "added", added: [], removed: [] });
      flags.push({ path: p.path, line: 1, message: /*i18n*/ "A part that was not filed: {path}", values: { path: p.path }, certain: true });
      continue;
    }
    // A design's views, or an invention's drawings: each picture by its place.
    if (p.role === "views" || p.role === "drawings") {
      views = compareViews(was, p, input.filedPictures, input.nowPictures);
      pictured = p;
    }
    if (was.digest === p.digest) {
      parts.push({ path: p.path, role: p.role, status: "same", added: [], removed: [] });
      continue;
    }
    const before = new Set(sentences(was.text ?? "").map((s) => norm(s.text)));
    const after = sentences(p.text ?? "");
    const afterSet = new Set(after.map((s) => norm(s.text)));
    const added = after.filter((s) => !before.has(norm(s.text)));
    const removed = sentences(was.text ?? "").filter((s) => !afterSet.has(norm(s.text))).map((s) => s.text);
    parts.push({ path: p.path, role: p.role, status: "changed", added, removed });
    if (p.role === "views" || p.role === "drawings" || p.role === "request") continue;
    for (const s of added) {
      for (const u of numeralUses(s.text, p)) {
        if (!filedNumerals.has(u.ref)) flags.push({ path: p.path, line: s.line, message: /*i18n*/ "Numeral {ref} ({name}) was not in the filed text", values: { ref: u.ref, name: u.name }, certain: true });
        else if (!filedNames.has(norm(u.name))) flags.push({ path: p.path, line: s.line, message: /*i18n*/ "{name} was not named in the filed text", values: { name: u.name }, certain: true });
      }
      if (!filedAll.includes(norm(s.text)) && p.role !== "claims") flags.push({ path: p.path, line: s.line, message: /*i18n*/ "A sentence found nowhere in the filed text: {text}", values: { text: s.text.slice(0, 120) }, certain: false });
    }
    if (p.role === "claims") {
      const filedClaims = parseClaims(was.text ?? "").map((c) => norm(c.text));
      for (const c of parseClaims(p.text ?? ""))
        if (!filedClaims.includes(norm(c.text)) && !filedAll.includes(norm(c.text)))
          flags.push({ path: p.path, line: c.line, message: /*i18n*/ "Claim {n} is not a claim as filed: its features must all be in the filed text", values: { n: c.n }, certain: false });
    }
  }
  for (const f of input.filed)
    if (!nowBy.has(key(f)) && !input.now.some((p) => p.role === f.role && !filedBy.has(key(p)))) parts.push({ path: f.path, role: f.role, status: "removed", added: [], removed: [] });
  // A view added to a design certainly goes beyond its filed pictures; a figure added to drawings may only show
  // what the filed text says, which a person judges.
  for (const v of views)
    if (v.status === "added")
      flags.push(
        pictured!.role === "views"
          ? { path: pictured!.path, line: 1, message: /*i18n*/ "View {name} was not filed: a view added after filing goes beyond the filed pictures", values: { name: v.name }, certain: true }
          : { path: pictured!.path, line: 1, message: /*i18n*/ "Figure {name} was not filed: it may show only what the filed text and drawings disclose", values: { name: v.name }, certain: false },
      );
  return { parts, views, flags, changed: parts.some((p) => p.status !== "same") || views.some((v) => v.status !== "same") };
}

/** A design's views by their place: replaced (the picture changed), renamed, added or removed since filing. */
function compareViews(filed: FiledPart, now: FiledPart, filedPictures: Record<string, string>, nowPictures: Record<string, string>): ViewChange[] {
  const dir = (p: string) => p.split("/").slice(0, -1).join("/");
  const resolve = (part: FiledPart, file: string, pictures: Record<string, string>) => {
    const candidates = [[dir(part.path), file].filter(Boolean).join("/"), [dir(dir(part.path)), file].filter(Boolean).join("/"), file];
    const hit = candidates.find((c) => pictures[c]);
    return hit ? { path: hit, digest: pictures[hit] } : null;
  };
  const a = designViews(filed.text ?? "");
  const b = designViews(now.text ?? "");
  const out: ViewChange[] = [];
  b.forEach((v, i) => {
    const w = a[i];
    const pic = resolve(now, v.file, nowPictures);
    if (!w) return out.push({ index: i + 1, name: v.name, status: "added", file: pic?.path ?? v.file, ...(pic ? { digest: pic.digest } : {}) });
    const was = resolve(filed, w.file, filedPictures);
    const status = was?.digest !== pic?.digest ? "replaced" : w.name !== v.name ? "renamed" : "same";
    out.push({ index: i + 1, name: v.name, status, file: pic?.path ?? v.file, ...(pic ? { digest: pic.digest } : {}), ...(was ? { before: was.path, beforeDigest: was.digest } : {}), ...(w.name !== v.name ? { filedName: w.name } : {}) });
  });
  for (let i = b.length; i < a.length; i++) out.push({ index: i + 1, name: a[i].name, status: "removed", file: a[i].file });
  return out;
}
