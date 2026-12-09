/**
 * The folder a project's vault lives in. Obsidian shows a vault by its folder's
 * name, so every folder the Workbench makes for a project starts with
 * "Scholay：" and then the project's name: the user's own vaults and Scholay's
 * projects can be told apart in the vault switcher.
 */
export const projectFolderPrefix = "Scholay：";

/** A project name made safe as one folder name: no path separators or characters a file system refuses; full-width punctuation is kept as written. */
export function projectFolderStem(name: string) {
  return (
    name
      .normalize("NFC")
      .trim()
      .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 80)
      .trim() || "Project"
  );
}

/** The folder name for a project: the prefix, then its name. A name that already carries the prefix is not prefixed twice. */
export function projectFolderName(name: string) {
  const stem = projectFolderStem(name.trim().replace(/^Scholay\s*[:：﹕︓]\s*/i, ""));
  return projectFolderPrefix + stem;
}
