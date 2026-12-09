// Interface language. English text in the source is the message key; the
// catalogs in ./locales map it to Chinese and Japanese. A key missing from a
// catalog falls back to English. Placeholders are written {name}.
import zh from "../../locales/zh.json" with { type: "json" };
import ja from "../../locales/ja.json" with { type: "json" };

export const languagePreferences = ["system", "en", "zh", "ja"] as const;
export type LanguagePreference = (typeof languagePreferences)[number];
export type Locale = Exclude<LanguagePreference, "system">;
export type MessageVars = Record<string, string | number>;

export const catalogs: Record<Exclude<Locale, "en">, Record<string, string>> = {
  zh,
  ja,
};

/** The BCP 47 tag for dates, numbers and sorting in each locale. */
const tags: Record<Locale, string> = { en: "en-US", zh: "zh-CN", ja: "ja-JP" };

/** "system" picks the first of the system's preferred languages we support. */
export function resolveLocale(
  preference: LanguagePreference,
  systemLanguages: readonly string[],
): Locale {
  if (preference !== "system") return preference;
  for (const tag of systemLanguages) {
    const base = tag.toLowerCase().split(/[-_]/)[0];
    if (base === "en" || base === "zh" || base === "ja") return base;
  }
  return "en";
}

export function translate(
  locale: Locale,
  text: string,
  vars?: MessageVars,
): string {
  const message = locale === "en" ? text : (catalogs[locale][text] ?? text);
  if (!vars) return message;
  return message.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const value = vars[name];
    if (value === undefined) return whole;
    return typeof value === "number"
      ? value.toLocaleString(tags[locale])
      : value;
  });
}

/**
 * A count with its noun. English picks `one` or `many`; the catalogs translate
 * both keys, so languages without plural forms give the same text.
 */
export function translateCount(
  locale: Locale,
  count: number,
  one: string,
  many: string,
  vars?: MessageVars,
): string {
  return translate(locale, count === 1 ? one : many, { ...vars, count });
}

/**
 * Marks an English message the engine sends to an interface. The engine has
 * no locale; the interface translates the message where it shows it, from the
 * same catalogues.
 */
export const tr = (text: string) => text;
