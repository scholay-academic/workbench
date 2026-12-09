import { toProjectPath, toVaultPath } from "../../packages/core/vault-paths.ts";

export type ProjectRow = { id: string; name: string; root: string; state: string; hidden?: boolean; links: number };

/**
 * Which project the views show, and where its folder is in this vault. A
 * vault is either one project's folder, or the Scholay Workbench vault whose
 * folders are projects; then the project is the one entered from the sidebar
 * or the one holding the file last opened. Set by the plugin only.
 */
export const where: { vaultRoot: string; root: string | null } = { vaultRoot: "", root: null };

/** A path of the current project as a path of this vault; unchanged when no project is current. */
export function vaultPathOf(projectRelative: string) {
  return (where.root && toVaultPath(where.vaultRoot, where.root, projectRelative)) ?? projectRelative;
}

/** A path of this vault as a path of the current project, or null when it lies outside the project. */
export function projectPathOf(vaultPath: string) {
  return where.root ? toProjectPath(where.vaultRoot, where.root, vaultPath) : null;
}
