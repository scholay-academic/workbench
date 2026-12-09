/**
 * The version of door 1's protocol, and how a client says which versions it
 * works with. The protocol is the method names, their inputs and outputs, the
 * events and the host requests. Its major number changes when a client built
 * against the earlier one would misread or fail; its minor number when
 * something is added that an earlier client can ignore.
 */
export const PROTOCOL_VERSION = "1.0.0";

type Version = [number, number, number];

/** "1.2.3" (a leading "v" and a pre-release or build suffix are allowed) as numbers, or null. */
export function parseVersion(text: string): Version | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(text.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function compare(a: Version, b: Version) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return 0;
}

/**
 * Whether a version lies in a range. A range is one or more comparators joined
 * by spaces, all of which must hold: "=1.2.3" or "1.2.3", ">=1.2.0", ">1.2.0",
 * "<2.0.0", "<=2.0.0", "^1.2.0" (same major; for 0.x, same minor) and "~1.2.0"
 * (same minor). "||" joins ranges of which one must hold. A version or range
 * that does not read is not satisfied.
 */
export function satisfies(version: string, range: string): boolean {
  const v = parseVersion(version);
  if (!v) return false;
  return range.split("||").some((part) => {
    const comparators = part.trim().split(/\s+/).filter(Boolean);
    return comparators.length > 0 && comparators.every((c) => holds(v, c));
  });
}

function holds(v: Version, comparator: string): boolean {
  const m = /^(\^|~|>=|<=|>|<|=)?(.+)$/.exec(comparator);
  const base = m && parseVersion(m[2]);
  if (!m || !base) return false;
  const c = compare(v, base);
  switch (m[1] ?? "=") {
    case "=":
      return c === 0;
    case ">=":
      return c >= 0;
    case ">":
      return c > 0;
    case "<=":
      return c <= 0;
    case "<":
      return c < 0;
    case "~":
      return c >= 0 && v[0] === base[0] && v[1] === base[1];
    case "^":
      if (c < 0) return false;
      if (base[0] > 0) return v[0] === base[0];
      if (base[1] > 0) return v[0] === 0 && v[1] === base[1];
      return v[0] === 0 && v[1] === 0 && v[2] === base[2];
  }
  return false;
}

/** What a client needs of the engine it connects to. */
export type Needs = { engine: string; protocol: string };

/** What an engine says of itself (operation system.version). */
export type EngineVersion = { engine: string; protocol: string; build: string; node: string };

/** Which of a client's needs an engine does not meet; empty when it meets them all. */
export function unmetNeeds(needs: Needs, running: Pick<EngineVersion, "engine" | "protocol">): ("engine" | "protocol")[] {
  const unmet: ("engine" | "protocol")[] = [];
  if (!satisfies(running.engine, needs.engine)) unmet.push("engine");
  if (!satisfies(running.protocol, needs.protocol)) unmet.push("protocol");
  return unmet;
}
