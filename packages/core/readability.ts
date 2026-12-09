/**
 * The unreadable-text test (plan, 2.2; design, 3a). A page text that is
 * degenerate or nearly empty is kept as provenance but never offered for
 * search, slicing or quotation; the page falls back to its image.
 *
 * Degenerate is what OCR models produce when they loop: one token, or one
 * line, repeated over most of the page (`deg deg deg…`, `1 1 1…`,
 * `0.05, 0.01, 0.001…`). A quarter of the earlier OCR is of this kind.
 */
export type Readability =
  | { readable: true }
  | { readable: false; why: "empty" | "repeated-token" | "repeated-line" | "repeated-pattern" | "broken-marks" };

const letters = (s: string) => (s.match(/[\p{L}\p{N}]/gu) ?? []).length;

export function readability(text: string): Readability {
  if (letters(text) < 10) return { readable: false, why: "empty" };
  const tokens = text.split(/\s+/u).filter(Boolean);
  if (tokens.length > 40) {
    const counts = new Map<string, number>();
    for (const t of tokens) counts.set(t, (counts.get(t) ?? 0) + 1);
    const top = Math.max(...counts.values());
    if (top / tokens.length > 0.3) return { readable: false, why: "repeated-token" };
    // A numeric run that only grows or shrinks, such as 0.05, 0.01, 0.001, …
    const numeric = tokens.filter((t) => /^[\d.,:;()<>-]+$/u.test(t)).length;
    if (numeric / tokens.length > 0.85) return { readable: false, why: "repeated-pattern" };
  }
  // A text layer whose combining marks have come loose from their letters (some
  // Lao PDFs): many words begin with a mark, which no word in these scripts does.
  const words = text.split(/\s+/u).filter((w) => /\p{L}|\p{M}/u.test(w));
  if (words.length >= 20 && words.filter((w) => /^\p{M}/u.test(w)).length / words.length > 0.08)
    return { readable: false, why: "broken-marks" };
  // Two Lao tone marks in a row never occur in writing; a text layer that has many has lost its marks' places.
  const lao = (text.match(/[\u0E80-\u0EFF]/gu) ?? []).length;
  const doubled = (text.match(/[\u0EC8-\u0ECB][\u0EC8-\u0ECB\u0EB1\u0EB4-\u0EB9\u0ECD]/gu) ?? []).length;
  if (lao >= 200 && doubled / lao > 0.008) return { readable: false, why: "broken-marks" };
  // Lines with words; a page of code fences or rules is not a repeated line.
  const lines = text.split(/\n/u).map((l) => l.trim()).filter((l) => letters(l) >= 3);
  if (lines.length >= 8) {
    const counts = new Map<string, number>();
    for (const l of lines) counts.set(l, (counts.get(l) ?? 0) + 1);
    if (Math.max(...counts.values()) / lines.length > 0.5) return { readable: false, why: "repeated-line" };
  }
  // A long run with no spaces made of one short unit repeated (unspaced scripts loop too).
  const compact = text.replace(/\s+/gu, "");
  if (compact.length >= 200) {
    for (const size of [1, 2, 3, 4, 5, 6]) {
      const unit = compact.slice(0, size);
      const repeated = unit.repeat(Math.ceil(compact.length / size)).slice(0, compact.length);
      let same = 0;
      for (let i = 0; i < compact.length; i++) if (compact[i] === repeated[i]) same++;
      if (same / compact.length > 0.8) return { readable: false, why: "repeated-pattern" };
    }
  }
  return { readable: true };
}
