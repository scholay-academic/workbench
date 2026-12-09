/**
 * The plugin's own check before it opens or shows a path (packages/protocol/README.md, "A host checks again"): the
 * protocol's `checkBeforeOpening`, read here and now, and the refusal in the person's words. A caller awaits
 * `checkedPath` as its last step before handing a path to the system, with nothing awaited in between, and opens only
 * the path it answers.
 */
import { checkBeforeOpening, type OpenCheck } from "../../packages/protocol/open-check-node.ts";
import { t } from "./i18n.ts";

/** Why a path is not opened, in the engine's own words for the same refusal (packages/engine/kernel/open-guard.ts). */
export function refusalMessage(check: Exclude<OpenCheck, { ok: true }>): string {
  if (check.missing) return t("There is nothing to open at {path}", { path: check.path });
  const r = check.reason;
  if (r.kind === "type")
    return t(
      "Scholay does not open or show {name}: a file of type .{extension} runs a program when it is opened. If you mean to run it, open it yourself in the file manager.",
      { name: r.name, extension: r.extension },
    );
  if (r.kind === "alias")
    return t(
      "Scholay does not open or show {name}: it is a Finder alias, and opening it would open whatever it points at, which may be a program. If you mean to open it, open it yourself in the Finder.",
      { name: r.name },
    );
  if (r.kind === "bound")
    return t(
      "Scholay does not open or show {name}: it is set to open in an application chosen for this one file, which may run it. If you mean to open it, open it yourself in the Finder.",
      { name: r.name },
    );
  return t(
    "Scholay does not open or show {name}: it is marked as a program that can run, and opening it would run it. If you mean to run it, open it yourself in the file manager.",
    { name: r.name },
  );
}

/** A path the check refused; its message is already in the person's language. */
export class OpenRefused extends Error {
  constructor(readonly check: Exclude<OpenCheck, { ok: true }>) {
    super(refusalMessage(check));
    this.name = "OpenRefused";
  }
}

/**
 * The path to open: `target` with every link followed, when the check lets it be opened or shown. Otherwise throws an
 * `OpenRefused`, which a host handler lets through so that the host request is answered with that error. `check` is
 * for tests.
 */
export async function checkedPath(target: string, check: (target: string) => Promise<OpenCheck> = checkBeforeOpening): Promise<string> {
  const found = await check(target);
  if (!found.ok) throw new OpenRefused(found);
  return found.path;
}
