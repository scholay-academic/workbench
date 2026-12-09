/**
 * The search key, brought from the earlier code base (desktop/library-text.ts at
 * pre-rewrite): searchKey and snippet only.
 */
/**
 * Search key: NFKC, lower case, line-end hyphenation joined, whitespace
 * removed. pdf.js often emits CJK glyphs with spaces between them, so
 * whitespace cannot be trusted as a word boundary. `map[i]` is the index in
 * `text` that produced `key[i]`, used to cut snippets from the original.
 */
export function searchKey(text: string) {
  const chars = Array.from(text);
  let key = "";
  const map: number[] = [];
  let offset = 0;
  for (let i = 0; i < chars.length; offset += chars[i].length, i++) {
    const c = chars[i];
    if (/\s/u.test(c)) continue;
    if (
      c === "-" &&
      /\p{L}/u.test(chars[i - 1] ?? "") &&
      /\s/u.test(chars[i + 1] ?? "")
    ) {
      let next = i + 1;
      while (next < chars.length && /\s/u.test(chars[next])) next++;
      if (/\p{L}/u.test(chars[next] ?? "")) continue;
    }
    const normalized = c.normalize("NFKC").toLowerCase();
    key += normalized;
    for (let n = 0; n < normalized.length; n++) map.push(offset);
  }
  return { key, map };
}

export function snippet(text: string, query: string, radius = 48) {
  const { key, map } = searchKey(text);
  const needle = searchKey(query).key;
  const at = needle ? key.indexOf(needle) : -1;
  if (at < 0) return "";
  const start = map[at];
  const end = map[at + needle.length - 1] + 1;
  const from = Math.max(0, start - radius);
  const to = Math.min(text.length, end + radius);
  const clean = (s: string) => s.replace(/\s+/gu, " ");
  return (
    (from > 0 ? "…" : "") +
    clean(text.slice(from, to)).trim() +
    (to < text.length ? "…" : "")
  );
}
