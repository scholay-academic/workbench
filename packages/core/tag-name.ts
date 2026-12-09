import { tr } from "./i18n.ts";
/**
 * What a tag may be called, shared by the main process and the interface so
 * the same rule is enforced where a name is typed and where it is stored.
 *
 * A name is at most ten width units: a Chinese character counts two, any other
 * character one, so about five Chinese characters or ten Latin ones. Names are
 * unique ignoring case and surrounding space, so shortening a name for display
 * can never make two tags look the same.
 */
export const TAG_WIDTH_LIMIT = 10;
/** The colours a tag can be given; a tag has none until it is. */
export const tagTones = ["red", "green", "amber", "blue", "ink"] as const;
export type TagTone = (typeof tagTones)[number];
export const isTagTone = (v: unknown): v is TagTone =>
  typeof v === "string" && (tagTones as readonly string[]).includes(v);

const wide = /[⺀-鿿豈-﫿＀-￯]/;
export const tagWidth = (name: string) =>
  [...name.trim()].reduce((n, ch) => n + (wide.test(ch) ? 2 : 1), 0);
/** What two names are compared by. */
export const tagKey = (name: string) => name.trim().toLocaleLowerCase();
/** A name cut to the limit, ending in an ellipsis when it was longer. */
export function shortTagName(name: string) {
  let used = 0,
    out = "";
  for (const ch of [...name.trim()]) {
    used += wide.test(ch) ? 2 : 1;
    if (used > TAG_WIDTH_LIMIT) return out + "…";
    out += ch;
  }
  return out;
}
/** Why a name cannot be used, or null when it can. */
export function tagNameProblem(name: string): string | null {
  if (!name.trim()) return tr("Enter a tag name");
  if (tagWidth(name) > TAG_WIDTH_LIMIT)
    return tr("Keep a tag to about five Chinese characters or ten letters");
  return null;
}
