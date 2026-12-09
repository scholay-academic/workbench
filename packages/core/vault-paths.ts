/**
 * Where a project's files are in the Obsidian vault it is shown in. A project
 * is either a vault of its own (the vault's folder is the project's folder) or
 * one folder of the Scholay Workbench vault, which holds every project. The
 * engine speaks of a project's files relative to the project's folder; Obsidian
 * speaks of them relative to the vault. These rules turn one into the other,
 * on absolute POSIX paths, without touching the file system.
 */

/** An absolute path with single slashes and no trailing slash, "." and ".." resolved. */
export function normalizeAbsolute(p: string) {
  const parts: string[] = [];
  for (const part of p.replace(/\\/g, "/").split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return "/" + parts.join("/");
}

/** The path of `inner` relative to `outer`, or null when `inner` is not `outer` or inside it. "" when they are the same. */
export function relativeInside(outer: string, inner: string): string | null {
  const o = normalizeAbsolute(outer);
  const i = normalizeAbsolute(inner);
  if (i === o) return "";
  const prefix = o === "/" ? "/" : o + "/";
  return i.startsWith(prefix) ? i.slice(prefix.length) : null;
}

/** A project-relative path as a vault path, or null when the project's folder is not in the vault. */
export function toVaultPath(vaultRoot: string, projectRoot: string, projectRelative: string): string | null {
  const base = relativeInside(vaultRoot, projectRoot);
  if (base === null) return null;
  const rel = projectRelative.replace(/\\/g, "/").replace(/^\/+/, "");
  if (rel.split("/").includes("..")) return null;
  return base ? (rel ? `${base}/${rel}` : base) : rel;
}

/** A vault path as a project-relative path, or null when it is not inside the project's folder. */
export function toProjectPath(vaultRoot: string, projectRoot: string, vaultPath: string): string | null {
  const rel = vaultPath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (rel.split("/").includes("..")) return null;
  return relativeInside(projectRoot, `${normalizeAbsolute(vaultRoot)}/${rel}`);
}

/** The project whose folder holds a vault path; the deepest folder wins when folders nest. */
export function projectAtVaultPath<P extends { root: string }>(vaultRoot: string, projects: P[], vaultPath: string): P | null {
  let best: P | null = null;
  let depth = -1;
  for (const p of projects) {
    if (toProjectPath(vaultRoot, p.root, vaultPath) === null) continue;
    const d = normalizeAbsolute(p.root).split("/").length;
    if (d > depth) {
      best = p;
      depth = d;
    }
  }
  return best;
}
