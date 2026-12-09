/**
 * A file's change as hunks of lines (design, 4): what a reviewer of the
 * assistant's changes accepts or rejects one by one. A hunk is a run of lines
 * removed and lines added, at a line of the base, with a few unchanged lines
 * around it that place it again in a text that has changed since. Lines are
 * split on "\n" and joined the same way, so a text comes back exactly.
 */

export type Hunk = {
  index: number;
  /** The first base line it replaces; for an insertion, the line it goes before. */
  start: number;
  removed: string[];
  added: string[];
  /** Unchanged lines just before and after it, not reaching into another hunk. */
  before: string[];
  after: string[];
};

/** How far a diff searches before it gives the whole changed middle as one hunk. */
const MAX_COST = 16_000_000;
const CONTEXT = 3;

/** The lines both texts keep, as pairs of line numbers (Myers' shortest edit), or null when it would cost too much. */
function common(a: string[], b: string[]): [number, number][] | null {
  const n = a.length, m = b.length, max = n + m;
  const off = max;
  const v = new Int32Array(2 * max + 2);
  const trace: Int32Array[] = [];
  for (let d = 0; d <= max; d++) {
    if ((d + 1) * (2 * max + 2) > MAX_COST) return null;
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[off + k] = x;
      if (x >= n && y >= m) {
        // Back from the end: the diagonal steps are the lines kept.
        const kept: [number, number][] = [];
        let cx = n, cy = m;
        for (let e = d; e >= 0; e--) {
          const w = trace[e];
          const ck = cx - cy;
          const pk = ck === -e || (ck !== e && w[off + ck - 1] < w[off + ck + 1]) ? ck + 1 : ck - 1;
          const px = w[off + pk], py = px - pk;
          while (cx > px && cy > py) {
            cx--;
            cy--;
            kept.push([cx, cy]);
          }
          cx = px;
          cy = py;
        }
        return kept.reverse();
      }
    }
  }
  return null;
}

/** The hunks that turn `base` into `proposed`. */
export function lineHunks(base: string, proposed: string): Hunk[] {
  if (base === proposed) return [];
  const a = base.split("\n"), b = proposed.split("\n");
  // The common head and tail first: an assistant's change is usually small in a long text.
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const ma = a.slice(head, a.length - tail), mb = b.slice(head, b.length - tail);
  const kept = common(ma, mb) ?? [];
  // Runs between kept lines are the changes.
  const runs: { start: number; removed: string[]; added: string[] }[] = [];
  let i = 0, j = 0;
  for (const [ki, kj] of [...kept, [ma.length, mb.length] as [number, number]]) {
    if (ki > i || kj > j) runs.push({ start: head + i, removed: ma.slice(i, ki), added: mb.slice(j, kj) });
    i = ki + 1;
    j = kj + 1;
  }
  return runs.map((r, index) => {
    const prevEnd = index ? runs[index - 1].start + runs[index - 1].removed.length : 0;
    const nextStart = index < runs.length - 1 ? runs[index + 1].start : a.length;
    const end = r.start + r.removed.length;
    return {
      index,
      start: r.start,
      removed: r.removed,
      added: r.added,
      before: a.slice(Math.max(prevEnd, r.start - CONTEXT), r.start),
      after: a.slice(end, Math.min(nextStart, end + CONTEXT)),
    };
  });
}

/** `base` with the hunks `keep` chooses applied, and the rest left as they were. */
export function applyHunks(base: string, hunks: Hunk[], keep: (h: Hunk) => boolean): string {
  const lines = base.split("\n");
  const out: string[] = [];
  let at = 0;
  for (const h of [...hunks].sort((x, y) => x.start - y.start)) {
    out.push(...lines.slice(at, h.start), ...(keep(h) ? h.added : h.removed));
    at = h.start + h.removed.length;
  }
  out.push(...lines.slice(at));
  return out.join("\n");
}

/** Where a run of lines stands in `lines` from `from` on: every place. */
function places(lines: string[], run: string[], from: number) {
  const out: number[] = [];
  for (let i = from; i + run.length <= lines.length; i++) {
    let k = 0;
    while (k < run.length && lines[i + k] === run[k]) k++;
    if (k === run.length) out.push(i);
  }
  return out;
}

/**
 * The hunks applied to a text that has changed since their base: each found
 * by its removed lines and as few unchanged lines around them as place it
 * once, in order. Null when one of them no longer finds a single place.
 */
export function applyHunksTo(text: string, hunks: Hunk[]): string | null {
  const lines = text.split("\n");
  let from = 0;
  for (const h of [...hunks].sort((x, y) => x.start - y.start)) {
    let placed = -1;
    // An insertion has no lines of its own to be found by: it needs at least one line around it.
    const most = Math.min(CONTEXT, Math.max(h.before.length, h.after.length));
    for (let c = h.removed.length ? 0 : 1; c <= Math.max(most, h.removed.length ? 0 : 1); c++) {
      const before = h.before.slice(Math.max(0, h.before.length - c)), after = h.after.slice(0, c);
      const run = [...before, ...h.removed, ...after];
      if (!run.length) break;
      const found = places(lines, run, from);
      if (found.length === 1) {
        placed = found[0] + before.length;
        break;
      }
      // Not there at all: more lines around it will not be found either.
      if (!found.length) break;
    }
    if (placed < 0) return null;
    lines.splice(placed, h.removed.length, ...h.added);
    from = placed + h.added.length;
  }
  return lines.join("\n");
}

/** Lines removed and added in all. */
export function hunkCounts(hunks: Hunk[]) {
  return { removed: hunks.reduce((n, h) => n + h.removed.length, 0), added: hunks.reduce((n, h) => n + h.added.length, 0) };
}
