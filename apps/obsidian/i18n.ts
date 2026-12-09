import { getLanguage } from "obsidian";
import { translate, translateCount, type Locale, type MessageVars } from "../../packages/core/i18n.ts";

/** Obsidian's own interface language decides Scholay's. */
export function locale(): Locale {
  const lang = (getLanguage?.() ?? "en").toLowerCase();
  if (lang.startsWith("zh")) return "zh";
  if (lang.startsWith("ja")) return "ja";
  return "en";
}

/** An interface message, written in English and translated by the catalogues. */
export const t = (text: string, vars?: MessageVars) => translate(locale(), text, vars);

/** A count with its noun: `tc(n, "{count} work", "{count} works")`. */
export const tc = (count: number, one: string, many: string, vars?: MessageVars) =>
  translateCount(locale(), count, one, many, vars);

/** An error from the engine: its message is English, and translated when the catalogue has it. */
export const tError = (e: unknown) => {
  const detail = (e as { detail?: unknown })?.detail;
  const vars: MessageVars = {};
  if (detail && typeof detail === "object")
    for (const [k, v] of Object.entries(detail)) vars[k] = Array.isArray(v) ? v.join(", ") : typeof v === "number" ? v : String(v);
  return t(e instanceof Error ? e.message : String(e), vars);
};
