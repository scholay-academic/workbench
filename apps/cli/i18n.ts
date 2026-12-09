/**
 * The command's language: `--lang`, then `SCHOLAY_LANG`, then the system's locale variables. The messages are
 * the same catalogues the plugin uses; English is the key.
 */
import { resolveLocale, translate, translateCount, type LanguagePreference, type Locale, type MessageVars } from "../../packages/core/i18n.ts";

let current: Locale = "en";

/** What the environment says of the person's language, in the order the C library reads it. */
export function systemLanguages(env: Record<string, string | undefined>) {
  return [env.LC_ALL, env.LC_MESSAGES, env.LANG, ...(env.LANGUAGE ?? "").split(":")].filter((x): x is string => !!x && x !== "C" && x !== "POSIX");
}

export function setLocale(preference: string | undefined, env: Record<string, string | undefined>) {
  const pref = (["en", "zh", "ja"].includes(preference ?? "") ? preference : "system") as LanguagePreference;
  current = resolveLocale(pref, systemLanguages(env));
}

export const locale = () => current;

/** An interface message, written in English and translated by the catalogues. */
export const t = (text: string, vars?: MessageVars) => translate(current, text, vars);

/** A count with its noun: `tc(n, "{count} work", "{count} works")`. */
export const tc = (count: number, one: string, many: string, vars?: MessageVars) => translateCount(current, count, one, many, vars);

/** An error from the engine: its message is English, and translated when the catalogue has it. */
export const tError = (e: unknown) => {
  const detail = (e as { detail?: unknown })?.detail;
  const vars: MessageVars = {};
  if (detail && typeof detail === "object")
    for (const [k, v] of Object.entries(detail)) vars[k] = Array.isArray(v) ? v.join(", ") : typeof v === "number" ? v : String(v);
  return t(e instanceof Error ? e.message : String(e), vars);
};
