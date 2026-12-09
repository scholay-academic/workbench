/**
 * The difference between two passages as a reader sees it: what stays, what
 * goes and what comes, in one line of text. Chinese, Japanese, Thai and Lao
 * are compared character by character, other scripts word by word.
 */
export type DiffPart = { kind: "same" | "del" | "ins"; text: string };

const unspaced = "\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Thai}\\p{Script=Lao}";
const token = new RegExp(`[${unspaced}]|[^\\s${unspaced}]+|\\s+`, "gu");
/** Past this many cells the middle is shown as taken out and put in, not compared token by token. */
const budget = 4_000_000;

function tokens(s: string) {
  return s.match(token) ?? [];
}

function push(out: DiffPart[], kind: DiffPart["kind"], text: string) {
  if (!text) return;
  const last = out.at(-1);
  if (last?.kind === kind) last.text += text;
  else out.push({ kind, text });
}

export function inlineDiff(before: string, after: string): DiffPart[] {
  const a = tokens(before), b = tokens(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length, endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) endA--, endB--;
  const out: DiffPart[] = [];
  push(out, "same", a.slice(0, start).join(""));
  const midA = a.slice(start, endA), midB = b.slice(start, endB);
  if (midA.length * midB.length > budget) {
    push(out, "del", midA.join(""));
    push(out, "ins", midB.join(""));
  } else {
    // Longest common subsequence over the middle, then walked from the start.
    const n = midA.length, m = midB.length;
    const lcs: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--) lcs[i][j] = midA[i] === midB[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (midA[i] === midB[j]) push(out, "same", midA[i++]), j++;
      else if (lcs[i + 1][j] >= lcs[i][j + 1]) push(out, "del", midA[i++]);
      else push(out, "ins", midB[j++]);
    }
    while (i < n) push(out, "del", midA[i++]);
    while (j < m) push(out, "ins", midB[j++]);
  }
  push(out, "same", a.slice(endA).join(""));
  return out;
}
