/**
 * The one place the engine refuses to have a program opened or shown (core/program-files.ts, which is
 * protocol/open-check.ts, the rule a host applies again before it opens). Every operation's
 * host is wrapped here by the catalogue, so an `open` or `reveal` host request reaches no door, and no host, for a
 * target that would run something, whichever operation asked for it.
 */
import { tr } from "../../core/i18n.ts";
import { programReason, type OpenTarget } from "../../core/program-files.ts";
import type { System } from "../../core/platform.ts";
import { isFinderAlias, readOpenTarget } from "../../protocol/open-check-node.ts";
import type { Host, HostFunction } from "../catalogue.ts";
import { OperationError } from "../errors.ts";
import { here } from "./platform.ts";

export { isFinderAlias };

/** The host functions that hand a path to the system: what they name is checked first. */
export const guardedFunctions: readonly HostFunction[] = ["open", "reveal"];

/**
 * What a path is, with its links followed, and the path it resolves to, read as a host reads it before opening
 * (packages/protocol/open-check-node.ts); nothing there is `not_found`.
 */
export async function openTarget(target: string): Promise<OpenTarget & { realPath: string }> {
  const found = await readOpenTarget(target);
  if (!found) throw new OperationError("not_found", tr("There is nothing to open at {path}"), { path: target });
  return found;
}

/**
 * Refuse a target that would run something when the system opens or shows it; otherwise answer the path it
 * resolves to, which is what was checked and what the host is to open.
 */
export async function assertNotProgram(target: string, fn: HostFunction, system: System = here().system): Promise<string> {
  const checked = await openTarget(target);
  const reason = programReason(checked, system);
  if (!reason) return checked.realPath;
  const data = { path: target, function: fn, ...reason };
  if (reason.kind === "type")
    throw new OperationError(
      "refused",
      tr("Scholay does not open or show {name}: a file of type .{extension} runs a program when it is opened. If you mean to run it, open it yourself in the file manager."),
      data,
    );
  if (reason.kind === "alias")
    throw new OperationError(
      "refused",
      tr("Scholay does not open or show {name}: it is a Finder alias, and opening it would open whatever it points at, which may be a program. If you mean to open it, open it yourself in the Finder."),
      data,
    );
  if (reason.kind === "bound")
    throw new OperationError(
      "refused",
      tr("Scholay does not open or show {name}: it is set to open in an application chosen for this one file, which may run it. If you mean to open it, open it yourself in the Finder."),
      data,
    );
  throw new OperationError(
    "refused",
    tr("Scholay does not open or show {name}: it is marked as a program that can run, and opening it would run it. If you mean to run it, open it yourself in the file manager."),
    data,
  );
}

/**
 * A host whose `open` and `reveal` are refused for a program before the request is sent. What is sent is the path
 * the check resolved, every link followed, so a link swapped in after the check cannot lead the host elsewhere; the
 * host opens exactly that path.
 */
export function guardHost(host: Host, system?: System): Host {
  return {
    get connection() {
      return host.connection;
    },
    has: (fn) => host.has(fn),
    request: async <T>(fn: HostFunction, params: Record<string, unknown>) => {
      if (guardedFunctions.includes(fn)) {
        if (typeof params.path !== "string" || !params.path) throw new OperationError("invalid_input", tr("There is nothing to open at {path}"), { path: "" });
        const resolved = await assertNotProgram(params.path, fn, system);
        return host.request<T>(fn, { ...params, path: resolved });
      }
      return host.request<T>(fn, params);
    },
  };
}
