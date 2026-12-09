/**
 * Obsidian's own syntax in a manuscript (docs/design/scholay-markdown.md,
 * section 3): wikilinks, embeds of notes, callouts, block references and
 * comments are read by no build, so a manuscript should hold none of them.
 * They are free in notes. An embed of an image (`![[figure.png]]`) is
 * Scholay Markdown: a build turns it into a figure. Code, fenced blocks and
 * raw LaTeX environments are not looked into. Pure.
 */

export type ObsidianKind = "wikilink" | "embed" | "callout" | "block-ref" | "comment";
export type ObsidianMark = { kind: ObsidianKind; line: number; text: string };

/** What a build turns into a figure when embedded: the extensions `markdownImages` serves. */
const figure = /\.(png|jpe?g|gif|svg|webp|bmp|tiff?|pdf)$/i;

/** The text with what is not looked into (code, fenced blocks, raw LaTeX environments) blanked, so that offsets and line numbers stay. */
export function masked(text: string) {
  const blank = (s: string) => s.replace(/[^\n]/g, " ");
  return text
    .replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[ \t]*$/gm, blank)
    .replace(/\\begin\{([A-Za-z*]+)\}[\s\S]*?\\end\{\1\}/g, blank)
    .replace(/`[^`\n]*`/g, blank);
}

/** Every place a manuscript's text uses Obsidian's own syntax, in the order of the text. */
export function obsidianSyntax(text: string): ObsidianMark[] {
  const src = masked(text);
  const lineAt = (i: number) => src.slice(0, i).split("\n").length;
  const out: (ObsidianMark & { at: number })[] = [];
  const add = (kind: ObsidianKind, at: number, s: string) => out.push({ kind, line: lineAt(at), text: s.trim().slice(0, 80), at });
  for (const m of src.matchAll(/(!?)\[\[([^\]\n]+)\]\]/g)) {
    const name = m[2].split(/[|#]/)[0].trim();
    if (m[1] && figure.test(name)) continue;
    add(m[1] ? "embed" : "wikilink", m.index!, m[0]);
  }
  for (const m of src.matchAll(/^[ \t]*>[ \t]*\[![A-Za-z][\w-]*\][^\n]*/gm)) add("callout", m.index!, m[0]);
  for (const m of src.matchAll(/(^|[ \t])\^([A-Za-z0-9-]+)[ \t]*$/gm)) add("block-ref", m.index! + m[1].length, `^${m[2]}`);
  // A comment runs from %% to the next %%; one left open runs to the end, as Obsidian reads it.
  for (const m of src.matchAll(/%%[\s\S]*?(?:%%|$)/g)) add("comment", m.index!, m[0].split("\n")[0]);
  return out.sort((a, b) => a.at - b.at).map(({ at: _a, ...mark }) => mark);
}
