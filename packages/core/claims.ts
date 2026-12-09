/**
 * Claims in Scholay Markdown (docs/design/scholay-markdown.md, section 2): a
 * fenced `claims` block, one claim a numbered item. Which claims a claim
 * depends on is read from its own words, as an examiner reads them: "根据权利要求1所述的",
 * "如权利要求1至3中任一项所述", "the keyboard of claim 1", "as claimed in claim 1 or 2".
 * The checks are the ones the patent office applies to the form of a set of
 * claims (China's Implementing Regulations, rules 22 to 25): numbering, which
 * claims a claim may refer to, and how a multiple dependent claim refers.
 * Whether a claim is new, inventive or supported is a person's judgement. Pure.
 */

export type Claim = {
  n: number;
  /** The line of the text where it starts, from 1. */
  line: number;
  text: string;
  /** The claims it refers to, in ascending order; none for an independent claim. */
  refs: number[];
  independent: boolean;
  /** It refers to more than one claim. */
  multiple: boolean;
  /** For a multiple dependent claim: it refers in the alternative ("或", "任一项", "or", "any one of"). */
  alternative: boolean;
};

export type ClaimProblem = { n: number | null; line: number; message: string; values?: Record<string, string | number> };

const fence = /^(```+|~~~+)[ \t]*\{?\.?claims\}?[ \t]*\n([\s\S]*?)^\1[ \t]*$/gm;

/** The fenced claims blocks of a text: where each starts (the fence line, from 1) and its body. */
export function claimsBlocks(text: string): { line: number; body: string; start: number; end: number }[] {
  const out = [];
  for (const m of text.matchAll(fence)) out.push({ line: text.slice(0, m.index!).split("\n").length, body: m[2], start: m.index!, end: m.index! + m[0].length });
  return out;
}

const item = /^[ \t]*(\d{1,3})[.．、][ \t]*/;

// A claim reference: 权利要求 or claim(s), then numbers joined by ranges and lists.
const zhRef = /权利要求\s*(\d+(?:\s*(?:至|到|-|–|—|~|～|、|,|，|或|和|及|以及)\s*(?:权利要求)?\s*\d+)*)/g;
const enRef = /\bclaims?\s+(\d+(?:\s*(?:to|-|–|—|through|,|or|and)\s*(?:claims?\s+)?\d+)*)/gi;

function readNumbers(expr: string) {
  const nums: number[] = [];
  const tokens = expr.match(/\d+|至|到|-|–|—|~|～|through|to|、|,|，|或|or|和|及|以及|and/gi) ?? [];
  const joins: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (/^\d+$/.test(t)) {
      const prev = tokens[i - 1];
      if (prev && /^(至|到|-|–|—|~|～|through|to)$/i.test(prev) && nums.length) {
        const from = nums[nums.length - 1];
        const to = Number(t);
        for (let k = from + 1; k <= Math.min(to, from + 200); k++) nums.push(k);
        joins.push("range");
      } else nums.push(Number(t));
    } else if (!/^(至|到|-|–|—|~|～|through|to)$/i.test(t)) joins.push(t.toLowerCase());
  }
  return { nums, joins };
}

/** The claims a claim's words refer to, and whether a reference to several is in the alternative. */
export function claimReferences(text: string) {
  const nums = new Set<number>();
  const joins: string[] = [];
  for (const re of [zhRef, enRef])
    for (const m of text.matchAll(re)) {
      const r = readNumbers(m[1]);
      r.nums.forEach((n) => nums.add(n));
      joins.push(...r.joins);
    }
  const refs = [...nums].sort((a, b) => a - b);
  const conjunctive = joins.some((j) => ["和", "及", "以及", "and"].includes(j));
  const alternativeWords = /任一|任意一|或|any one of|any of|\bor\b|either/i.test(text);
  return { refs, alternative: refs.length > 1 && !conjunctive && alternativeWords };
}

/** The claims of a text: every claims block, each numbered item a claim. */
export function parseClaims(text: string): Claim[] {
  const out: Claim[] = [];
  for (const block of claimsBlocks(text)) {
    const lines = block.body.split("\n");
    let current: { n: number; line: number; lines: string[] } | null = null;
    const close = () => {
      if (!current) return;
      const body = current.lines.join("\n").trim();
      const { refs, alternative } = claimReferences(body);
      out.push({ n: current.n, line: current.line, text: body, refs, independent: refs.length === 0, multiple: refs.length > 1, alternative });
      current = null;
    };
    lines.forEach((l, i) => {
      const m = item.exec(l);
      if (m) {
        close();
        current = { n: Number(m[1]), line: block.line + 1 + i, lines: [l.slice(m[0].length)] };
      } else if (current) current.lines.push(l);
    });
    close();
  }
  return out;
}

/** What is wrong with the form of a set of claims, in words a person can act on. */
export function checkClaims(claims: Claim[]): ClaimProblem[] {
  const out: ClaimProblem[] = [];
  const byN = new Map(claims.map((c) => [c.n, c]));
  claims.forEach((c, i) => {
    if (c.n !== i + 1) out.push({ n: c.n, line: c.line, message: /*i18n*/ "Claim {n} should be numbered {expected}: claims are numbered 1, 2, 3 in order", values: { n: c.n, expected: i + 1 } });
    if (!c.text) out.push({ n: c.n, line: c.line, message: /*i18n*/ "Claim {n} has no text", values: { n: c.n } });
    else if (!/[。.]$/.test(c.text.replace(/\s+$/, ""))) out.push({ n: c.n, line: c.line, message: /*i18n*/ "Claim {n} does not end with a full stop: a claim is one sentence", values: { n: c.n } });
    for (const r of c.refs) {
      if (r === c.n) out.push({ n: c.n, line: c.line, message: /*i18n*/ "Claim {n} refers to itself", values: { n: c.n } });
      else if (r > c.n) out.push({ n: c.n, line: c.line, message: /*i18n*/ "Claim {n} refers to claim {ref}, which comes after it: a dependent claim refers only to claims before it", values: { n: c.n, ref: r } });
      else if (!byN.has(r)) out.push({ n: c.n, line: c.line, message: /*i18n*/ "Claim {n} refers to claim {ref}, which does not exist", values: { n: c.n, ref: r } });
    }
    if (c.multiple && !c.alternative) out.push({ n: c.n, line: c.line, message: /*i18n*/ "Claim {n} refers to several claims, but not in the alternative (“or”, “any one of”)", values: { n: c.n } });
    if (c.multiple)
      for (const r of c.refs) {
        const base = byN.get(r);
        if (base?.multiple && r < c.n) out.push({ n: c.n, line: c.line, message: /*i18n*/ "Claim {n} refers to several claims and to claim {ref}, which itself refers to several: a multiple dependent claim may not be the basis of another", values: { n: c.n, ref: r } });
      }
  });
  if (claims.length && !claims[0].independent) out.push({ n: 1, line: claims[0].line, message: /*i18n*/ "Claim 1 refers to another claim: the first claim is independent", values: {} });
  return out;
}

/** A claims block as Pandoc reads it: each claim a paragraph that keeps its number as written. */
export function claimsForPandoc(text: string) {
  return text.replace(fence, (_whole, _f: string, body: string) => {
    const paras: string[] = [];
    let cur: string[] | null = null;
    for (const l of body.split("\n")) {
      const m = item.exec(l);
      if (m) {
        if (cur) paras.push(cur.join(" ").trim());
        cur = [`${m[1]}\\. ${l.slice(m[0].length).trim()}`];
      } else if (cur && l.trim()) cur.push(l.trim());
    }
    if (cur) paras.push(cur.join(" ").trim());
    return paras.join("\n\n");
  });
}
