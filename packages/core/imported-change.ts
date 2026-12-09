// Brought from the earlier code base (desktop/workbench/imported-change.ts at pre-rewrite).
import type { ChangeInput } from "./manuscript.ts";

/** Recognise reviewable JSON; the host validates its schema, paths and versions. */
export function importedChange(text: string): ChangeInput | null {
  try {
    const parsed = JSON.parse(text);
    const value = parsed?.payload ?? parsed;
    if (
      !value ||
      typeof value !== "object" ||
      typeof value.reason !== "string" ||
      !Array.isArray(value.evidence) ||
      !value.evidence.every((e: unknown) => typeof e === "string") ||
      !Array.isArray(value.edits) ||
      !value.edits.length ||
      !value.edits.every(
        (e: any) =>
          e &&
          ["path", "version", "before", "after"].every(
            (key) => typeof e[key] === "string",
          ),
      )
    )
      return null;
    return value as ChangeInput;
  } catch {
    return null;
  }
}
