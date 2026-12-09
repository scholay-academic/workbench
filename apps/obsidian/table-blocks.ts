import { MarkdownRenderChild, MarkdownRenderer, TFile, debounce, type Plugin } from "obsidian";
import type { EngineLink } from "./engine-link.ts";
import { t } from "./i18n.ts";
import { captionLine, crossReferences, numberTables, parseTableBlock, shownCell, tableLabel, type TableBlock } from "../../packages/core/table-blocks.ts";

type Overview = { chapters: { path: string; missing?: boolean }[] };
type Chapter = { path: string; text: string };

/** A caption or reference drawn on screen, kept so a new numbering can relabel it without drawing the table again. */
type Label = { el: HTMLElement; id: string; render: (n: number | undefined) => string };

const cjk = /[぀-ヿ㐀-鿿]/;
const langOf = (s: string) => (cjk.test(s) ? "zh" : "en");
const inlineMarkdown = /[[*_`$\\<]|\]\(/;

/**
 * Draws ```table blocks in the editor's preview, the reading view and the
 * whole text, at once and without the engine: the block holds everything the
 * table needs. Numbers come from the manuscript's chapters, kept current as
 * chapters change, and are written into captions already on screen.
 */
export function registerTableBlocks(plugin: Plugin, link: EngineLink, project: () => Promise<string | null>) {
  let numbers = new Map<string, number>();
  const labels = new Set<Label>();
  let projectId: string | null = null;
  let chapterPaths = new Set<string>();

  const relabel = () => {
    for (const l of labels) {
      if (!l.el.isConnected) {
        labels.delete(l);
        continue;
      }
      l.el.setText(l.render(numbers.get(l.id)));
    }
  };

  const renumber = async () => {
    projectId = await project();
    if (!projectId) return;
    try {
      const overview = await link.call<Overview>("manuscript.overview", { projectId });
      const chapters = await Promise.all(
        overview.chapters.filter((c) => !c.missing).map((c) => link.call<Chapter>("manuscript.chapter", { projectId, path: c.path }).catch(() => null)),
      );
      const list = chapters.filter((c): c is Chapter => !!c);
      chapterPaths = new Set(list.map((c) => c.path));
      numbers = numberTables(list).numbers;
      relabel();
    } catch {
      // No engine yet: captions keep "?" until the next change.
    }
  };
  const soon = debounce(() => void renumber(), 400, true);
  plugin.app.workspace.onLayoutReady(() => void renumber());
  plugin.registerEvent(plugin.app.vault.on("modify", (f) => {
    if (f instanceof TFile && f.extension === "md" && (!chapterPaths.size || [...chapterPaths].some((p) => f.path.endsWith(p)))) soon();
  }));

  plugin.registerMarkdownCodeBlockProcessor("table", (source, el, ctx) => {
    el.addClass("scholay-table-block");
    let block: TableBlock;
    try {
      block = parseTableBlock(source);
    } catch (e) {
      el.addClass("is-invalid");
      el.createDiv({ cls: "scholay-table-problem", text: `${t("This table cannot be drawn")}: ${(e as Error).message}` });
      el.createEl("pre", { text: source });
      return;
    }
    const lang = langOf(block.caption);
    const child = new MarkdownRenderChild(el);
    ctx.addChild(child);
    const cap = el.createDiv({ cls: "scholay-table-caption" });
    cap.dataset.tableId = block.id;
    const label: Label = { el: cap, id: block.id, render: (n) => captionLine(block, n, lang) };
    cap.setText(label.render(numbers.get(block.id)));
    labels.add(label);
    const scroll = el.createDiv({ cls: "scholay-table-scroll" });
    const table = scroll.createEl("table");
    const cell = (parent: HTMLElement, tag: "th" | "td", text: string, align: string) => {
      const c = parent.createEl(tag, { cls: `is-${align}` });
      if (inlineMarkdown.test(text)) void MarkdownRenderer.render(plugin.app, text, c, ctx.sourcePath, child).then(() => {
        const p = c.querySelector(":scope > p");
        if (p && c.childElementCount === 1) p.replaceWith(...Array.from(p.childNodes));
      });
      else c.setText(text);
    };
    const hr = table.createEl("thead").createEl("tr");
    block.header.forEach((h, i) => cell(hr, "th", h, block.align[i]));
    const body = table.createEl("tbody");
    for (const r of block.rows) {
      const tr = body.createEl("tr");
      r.forEach((v, i) => cell(tr, "td", shownCell(block, i, v), block.align[i]));
    }
    if (block.note) {
      const note = el.createDiv({ cls: "scholay-table-note" });
      void MarkdownRenderer.render(plugin.app, `${lang === "en" ? "Note: " : "注："}${block.note}`, note, ctx.sourcePath, child);
    }
    if (!numbers.has(block.id)) soon();
  });

  // `@tbl:id` in rendered text becomes the table's number, linked to the table when it is on the same page.
  plugin.registerMarkdownPostProcessor((el) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const hits: Text[] = [];
    while (walker.nextNode()) if ((walker.currentNode.nodeValue ?? "").includes("@tbl:")) hits.push(walker.currentNode as Text);
    for (const node of hits) {
      if (node.parentElement?.closest("code, pre")) continue;
      const text = node.nodeValue ?? "";
      const refs = crossReferences(text).filter((r) => r.kind === "tbl");
      if (!refs.length) continue;
      const lang = langOf(text);
      const frag = document.createDocumentFragment();
      let at = 0;
      for (const r of refs) {
        frag.appendText(text.slice(at, r.start));
        const a = frag.createEl("a", { cls: "scholay-table-ref", href: "#" });
        a.title = `@tbl:${r.id}`;
        const label: Label = { el: a, id: r.id, render: (n) => tableLabel(n, lang) };
        a.setText(label.render(numbers.get(r.id)));
        labels.add(label);
        a.onclick = (ev) => {
          ev.preventDefault();
          const target = a.closest(".markdown-preview-view, .scholay-reading, .view-content")?.querySelector<HTMLElement>(`.scholay-table-caption[data-table-id="${r.id}"]`);
          target?.scrollIntoView({ block: "start", behavior: "smooth" });
        };
        at = r.end;
      }
      frag.appendText(text.slice(at));
      node.replaceWith(frag);
    }
  });
}
