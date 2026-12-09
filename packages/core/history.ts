/**
 * Brought from the earlier code base (desktop/workbench/history.ts at pre-rewrite),
 * unchanged but for its imports: the history is read from the records.
 */
import type { BuildRun, ChangeSet, HistoryRow } from "./manuscript.ts";

/** What a file looks like on disk now; an empty version means it is gone. */
export type HeadFile = { version: string; modifiedAt: number };

/** Every file whose digest the records know, so the caller can read them now. */
export function recordedPaths(changes: ChangeSet[], builds: BuildRun[]) {
  const paths = new Set<string>();
  for (const c of changes)
    if (c.status === "accepted") for (const e of c.edits) paths.add(e.path);
  for (const b of builds) for (const p of Object.keys(b.inputs)) paths.add(p);
  return [...paths];
}

/**
 * The digest the records last gave each file, read in the history's order: a
 * build's inputs, an accepted change's results. A file a change took out has none.
 * (Added in the rewrite, beside the brought code: a file gone from the disk is
 * compared with this when it is taken in.)
 */
export function recordedDigests(changes: ChangeSet[], builds: BuildRun[]) {
  const steps = [
    ...changes.filter((c) => c.status === "accepted").map((c) => ({ at: c.acceptedAt ?? c.createdAt, c, b: null as BuildRun | null })),
    ...builds.map((b) => ({ at: b.createdAt, c: null as ChangeSet | null, b })),
  ].sort((x, y) => x.at - y.at);
  const known = new Map<string, string>();
  for (const { c, b } of steps) {
    if (b) for (const [p, v] of Object.entries(b.inputs)) known.set(p, v);
    if (c)
      for (const e of c.edits)
        if (c.results?.[e.path]) known.set(e.path, c.results[e.path]);
        else known.delete(e.path);
  }
  return known;
}

/**
 * Reads the change and build records as one history of the manuscript.
 *
 * Accepted changes are numbered in the order they were accepted. A build
 * belongs to the text it fixed, which is the newest state at the time it
 * started. Records carry file digests, so a digest that no accepted change
 * produced shows the file was edited outside Scholay; that is listed as its
 * own unnumbered state rather than passed off as the version before it.
 */
export function manuscriptHistory(
  changes: ChangeSet[],
  builds: BuildRun[],
  head: Record<string, HeadFile> = {},
): HistoryRow[] {
  const acceptedAt = (c: ChangeSet) => c.acceptedAt ?? c.createdAt;
  const steps = [
    ...changes
      .filter((c) => c.status === "accepted")
      .map((change) => ({ at: acceptedAt(change), change, build: null })),
    ...builds.map((build) => ({ at: build.createdAt, change: null, build })),
  ].sort((a, b) => a.at - b.at);

  const known = new Map<string, string>();
  const states: HistoryRow[] = [
    {
      id: "start",
      kind: "start",
      version: 0,
      at: 0,
      builds: [],
      current: false,
    },
  ];
  const moved = (seen: [string, string][]) => [
    ...new Set(
      seen
        .filter(([p, v]) => known.has(p) && known.get(p) !== v)
        .map(([p]) => p),
    ),
  ];
  const outside = (at: number, paths: string[]) => {
    if (paths.length)
      states.push({
        id: `outside:${states.length}`,
        kind: "outside",
        version: null,
        at,
        paths,
        builds: [],
        current: false,
      });
  };
  let version = 0;
  for (const { at, change, build } of steps) {
    if (build) {
      const seen = Object.entries(build.inputs);
      outside(at, moved(seen));
      for (const [p, v] of seen) known.set(p, v);
      states.at(-1)!.builds.unshift(build.id);
      continue;
    }
    // A proposal is only accepted while each file still has the digest it was
    // written against, so that digest is what the file held just before.
    outside(at, moved(change.edits.map((e) => [e.path, e.version])));
    for (const e of change.edits)
      if (change.results?.[e.path]) known.set(e.path, change.results[e.path]);
      else known.delete(e.path);
    states.push({
      id: change.id,
      kind: "change",
      version: ++version,
      at,
      changeId: change.id,
      builds: [],
      current: false,
    });
  }
  const drifted = moved(Object.entries(head).map(([p, f]) => [p, f.version]));
  outside(
    Math.max(states.at(-1)!.at, ...drifted.map((p) => head[p].modifiedAt)),
    drifted,
  );
  states.at(-1)!.current = true;

  // A proposal still waiting is on top. One that was turned down is not kept.
  const open = changes
    .filter((c) => c.status !== "accepted")
    .sort((a, b) => b.createdAt - a.createdAt)
    .map(
      (c): HistoryRow => ({
        id: c.id,
        kind: "change",
        version: null,
        at: c.createdAt,
        changeId: c.id,
        builds: [],
        current: false,
      }),
    );
  return [...open, ...states.reverse()];
}

export type TextSource =
  | { from: "disk" }
  | { from: "after" | "before" | "proposal"; changeId: string }
  | { from: "none"; reason: "outside" };

/**
 * Where a file can be read as it stood at one row, in order of preference.
 *
 * An accepted change keeps each file it wrote, whole, before and after. So a
 * version's file is what its own change wrote, or else what the file held just
 * before the next change that edited it, or else the file as it is now. An
 * edit made outside Scholay in between left no copy, and then there is none.
 */
export function textSources(
  rows: HistoryRow[],
  changes: ChangeSet[],
  rowId: string,
  path: string,
): TextSource[] {
  const index = rows.findIndex((r) => r.id === rowId);
  if (index < 0) throw new Error("This version is not in the history");
  const row = rows[index],
    byId = new Map(changes.map((c) => [c.id, c]));
  const edits = (r: HistoryRow) =>
    !!byId.get(r.changeId ?? "")?.edits.some((e) => e.path === path);
  if (row.kind === "change" && row.version === null)
    return edits(row)
      ? [{ from: "proposal", changeId: row.changeId! }]
      : [{ from: "disk" }];
  const sources: TextSource[] =
    row.kind === "change" && edits(row)
      ? [{ from: "after", changeId: row.changeId! }]
      : [];
  for (let i = index - 1; i >= 0; i--) {
    const later = rows[i];
    if (later.kind === "outside" && later.paths?.includes(path)) {
      // The edit came after this row, so the file still read as the last
      // accepted change before the row had left it.
      for (let j = index; !sources.length && j < rows.length; j++) {
        const earlier = rows[j];
        if (earlier.kind === "outside" && earlier.paths?.includes(path)) break;
        if (earlier.kind === "start" || earlier.kind === "snapshot") break;
        if (earlier.version !== null && edits(earlier))
          sources.push({ from: "after", changeId: earlier.changeId! });
      }
      return [...sources, { from: "none", reason: "outside" }];
    }
    if (later.kind === "change" && later.version !== null && edits(later))
      return [...sources, { from: "before", changeId: later.changeId! }];
  }
  return [...sources, { from: "disk" }];
}

/**
 * The row a row's text is compared with: the state just before it. An open
 * proposal is compared with the text on disk, which it would change; a
 * snapshot is compared with the snapshot before it.
 */
export function rowBefore(
  rows: HistoryRow[],
  rowId: string,
): HistoryRow | null {
  const index = rows.findIndex((r) => r.id === rowId),
    row = rows[index];
  if (!row) return null;
  if (row.kind === "change" && row.version === null)
    return rows.find((r) => r.current) ?? null;
  return (
    rows
      .slice(index + 1)
      .find((r) => r.kind !== "change" || r.version !== null) ?? null
  );
}
