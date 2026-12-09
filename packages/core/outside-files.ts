/**
 * Data outside the vault (writing-model, 3.4): a file or folder registered by
 * its path and the digests of its files, never copied. These are the pure
 * rules: which files are left out, the digest of a whole listing, and how a
 * listing read now compares with the one registered.
 */

/** One file of a registered file or folder, by its path inside it ("" for a single file). */
export type OutsideEntry = { rel: string; size: number; mtimeMs: number; sha256: string };

/**
 * Names that are never part of a listing: Finder's own files, which change
 * when a folder is only looked at, and a Git repository's internals, whose
 * working files are listed anyway and whose history is Git's.
 */
const leftOut = new Set([".DS_Store", ".git", ".localized", "Icon\r"]);
export const isLeftOut = (name: string) => leftOut.has(name) || name.startsWith("._");

/** The digest of a listing is the SHA-256 of its sorted lines `path<TAB>size<TAB>sha256`; times are not part of it. */
export function listingLines(entries: OutsideEntry[]) {
  return [...entries]
    .sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))
    .map((e) => `${e.rel}\t${e.size}\t${e.sha256}`)
    .join("\n");
}

export type ListingComparison = {
  same: boolean;
  changed: string[];
  added: string[];
  removed: string[];
};

/** Compare a listing read now with the registered one, by path, size and digest. */
export function compareListings(registered: OutsideEntry[], now: OutsideEntry[]): ListingComparison {
  const before = new Map(registered.map((e) => [e.rel, e]));
  const after = new Map(now.map((e) => [e.rel, e]));
  const changed: string[] = [];
  const added: string[] = [];
  const removed: string[] = [];
  for (const [rel, e] of after) {
    const b = before.get(rel);
    if (!b) added.push(rel);
    else if (b.size !== e.size || b.sha256 !== e.sha256) changed.push(rel);
  }
  for (const rel of before.keys()) if (!after.has(rel)) removed.push(rel);
  const sort = (l: string[]) => l.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return { same: !changed.length && !added.length && !removed.length, changed: sort(changed), added: sort(added), removed: sort(removed) };
}

/**
 * Whether a file must be read again in a quick check: a file of another size
 * has changed without reading it; one with the same size and time is taken as
 * unchanged; one with the same size and another time is read to decide.
 */
export function needsReading(registered: OutsideEntry | undefined, now: { size: number; mtimeMs: number }): "same" | "changed" | "read" {
  if (!registered) return "read";
  if (registered.size !== now.size) return "changed";
  return Math.abs(registered.mtimeMs - now.mtimeMs) < 1 ? "same" : "read";
}
