/**
 * Citations in the editor (design, 4): typing `[@` offers the records to
 * cite; hovering a citation shows its source and page; a citation in the
 * reading view opens its page in Sources. Each is one catalogue operation.
 */
import {
  Editor,
  EditorSuggest,
  type EditorPosition,
  type EditorSuggestContext,
  type EditorSuggestTriggerInfo,
  type App,
  type TFile,
} from "obsidian";
import { hoverTooltip } from "@codemirror/view";
import { markdownCitations } from "../../packages/core/citations.ts";
import type { EngineLink } from "./engine-link.ts";
import { t, tError } from "./i18n.ts";

type Candidate = { itemId: string; citekey: string; title: string; authors: string; year: string; inScope: boolean; hasPdf: boolean };

/** The project this vault is, if it is one. */
export type ProjectOf = () => Promise<string | null>;

export class CitationSuggest extends EditorSuggest<Candidate> {
  constructor(
    app: App,
    private readonly link: EngineLink,
    private readonly project: ProjectOf,
  ) {
    super(app);
  }

  onTrigger(cursor: EditorPosition, editor: Editor, _file: TFile | null): EditorSuggestTriggerInfo | null {
    const line = editor.getLine(cursor.line).slice(0, cursor.ch);
    const m = /\[(?:[^\]]*;\s*)?-?@([^\s;\],]*)$/.exec(line);
    if (!m) return null;
    return { start: { line: cursor.line, ch: cursor.ch - m[1].length }, end: cursor, query: m[1] };
  }

  async getSuggestions(context: EditorSuggestContext): Promise<Candidate[]> {
    try {
      return await this.link.call<Candidate[]>("citations.candidates", { projectId: await this.project(), query: context.query, limit: 30 });
    } catch {
      return [];
    }
  }

  renderSuggestion(c: Candidate, el: HTMLElement) {
    el.addClass("scholay-cite-suggestion");
    el.createDiv({ cls: "scholay-title", text: c.title });
    el.createDiv({
      cls: "scholay-meta",
      text: [`@${c.citekey}`, c.authors, c.year, c.inScope ? t("in this project") : t("in the library"), c.hasPdf ? "" : t("no file")]
        .filter(Boolean)
        .join(" · "),
    });
  }

  selectSuggestion(c: Candidate) {
    const ctx = this.context;
    if (!ctx) return;
    const after = ctx.editor.getRange(ctx.end, { line: ctx.end.line, ch: ctx.end.ch + 1 });
    // Inside a bracket the key is enough; with nothing after, a page locator is begun for the writer.
    const text = after === "]" || after === ";" ? c.citekey : `${c.citekey}, p. ]`;
    ctx.editor.replaceRange(text, ctx.start, ctx.end);
    const ch = ctx.start.ch + (text.endsWith("]") ? text.length - 1 : text.length);
    ctx.editor.setCursor({ line: ctx.start.line, ch });
  }
}

/** The citation under a position of a line of text, if any. */
export function citationAt(lineText: string, ch: number) {
  return markdownCitations(lineText).find((c) => ch >= c.start && ch <= c.end) ?? null;
}

const locatorText = (c: ReturnType<typeof citationAt>) => (c?.locator ? c.locator.raw : "");

/** The hover over a citation in the editor: its record and its page as read, with the checks on that page. */
export function citationHover(link: EngineLink, project: ProjectOf, openSource: (assetId: string, page: number) => void) {
  return hoverTooltip(async (view, pos) => {
    const line = view.state.doc.lineAt(pos);
    const all = markdownCitations(line.text).filter((c) => pos - line.from >= c.start && pos - line.from <= c.end);
    if (!all.length) return null;
    const first = all[0];
    return {
      pos: line.from + first.start,
      end: line.from + first.end,
      above: true,
      create: () => {
        const dom = document.createElement("div");
        dom.addClass("scholay-cite-hover");
        void (async () => {
          for (const c of all) {
            const box = dom.createDiv({ cls: "scholay-cite-hover-item" });
            try {
              const r = await link.call<any>("citations.at", { projectId: await project(), key: c.key, locator: locatorText(c) });
              const cit = r.citation;
              if (cit.status === "no-record") {
                box.createDiv({ cls: "scholay-warning", text: t("No record has the key @{key}", { key: c.key }) });
                continue;
              }
              box.createDiv({ cls: "scholay-title", text: cit.title });
              if (cit.status === "no-file") box.createDiv({ cls: "scholay-meta", text: t("The record has no file to open") });
              if (cit.status === "no-page") box.createDiv({ cls: "scholay-warning", text: t("The file has no page {page}; check the page offset", { page: cit.pdfPage }) });
              if (r.page) {
                const p = r.page;
                box.createDiv({
                  cls: "scholay-meta",
                  text: [
                    t("PDF page {page} of {count}", { page: p.page, count: p.count }),
                    p.readable ? "" : t("no readable text"),
                    p.pageChecked ? t("page text checked ✓") : "",
                    p.made.length ? t("{checked} of {made} slices checked", { checked: p.made.filter((s: any) => s.checked).length, made: p.made.length }) : "",
                  ]
                    .filter(Boolean)
                    .join(" · "),
                });
                if (p.excerpt) box.createDiv({ cls: "scholay-cite-excerpt", text: p.excerpt.replace(/\s+/g, " ").slice(0, 320) + "…" });
                const open = box.createEl("a", { text: t("Open the page"), href: "#" });
                open.onclick = (ev) => {
                  ev.preventDefault();
                  openSource(cit.assetId, p.page);
                };
              }
            } catch (e) {
              box.createDiv({ cls: "scholay-error", text: tError(e) });
            }
          }
        })();
        return { dom };
      },
    };
  });
}
