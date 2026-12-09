import { MarkdownView, TFile, type App, type TAbstractFile } from "obsidian";
import type { EngineLink } from "./engine-link.ts";
import { projectPathOf } from "./current-project.ts";
import { t } from "./i18n.ts";
import { OutlinePane, PageColumns, ReferencesPane, chapterOutline, revealInEditor, type CitationUse } from "./views/page-columns.ts";

/** A chapter is a Markdown file of the manuscript; a LaTeX chapter opens in its own view. */
const chapterOf = (view: MarkdownView) => {
  const rel = view.file ? projectPathOf(view.file.path) : null;
  return rel?.startsWith("manuscript/") && /\.(md|markdown)$/i.test(rel) ? rel : null;
};

type Dressed = { rel: string; columns: PageColumns; outline: OutlinePane; refs: ReferencesPane; actions: HTMLElement[] };

/**
 * A chapter's own two columns in Obsidian's editor (design, 4): its outline
 * on the left, the works it cites on the right, opened and closed from the
 * tab's actions. Obsidian's editor is kept as it is; the columns are put
 * beside it in the tab, and taken away when the tab shows another file.
 */
export class ChapterColumns {
  private dressed = new Map<MarkdownView, Dressed>();

  constructor(
    private readonly app: App,
    private readonly link: EngineLink,
    private readonly project: () => Promise<string | null>,
    private readonly openCited: (key: string, locator: string) => void,
    private readonly openChapter: (rel: string) => Promise<void>,
  ) {}

  /** Every chapter tab dressed, every other undressed: after a tab opens, closes, or shows another file. */
  sync() {
    const views = new Set<MarkdownView>();
    this.app.workspace.iterateRootLeaves((leaf) => {
      if (leaf.view instanceof MarkdownView) views.add(leaf.view);
    });
    for (const [view, d] of this.dressed) if (!views.has(view) || chapterOf(view) !== d.rel) this.undress(view);
    for (const view of views) {
      const rel = chapterOf(view);
      if (rel && !this.dressed.has(view)) this.dress(view, rel);
    }
    // A switch between editing and reading changes what the outline follows.
    for (const [view, d] of this.dressed) {
      d.outline.show(chapterOutline(this.app, view));
      d.columns.measure();
    }
  }

  /** A chapter's headings changed: its outline is drawn again. */
  headingsChanged(file: TFile) {
    for (const [view, d] of this.dressed) if (view.file?.path === file.path) d.outline.show(chapterOutline(this.app, view));
  }

  /** A chapter was saved: its works are read again after a pause. */
  saved(file: TAbstractFile) {
    for (const [view, d] of this.dressed) if (view.file?.path === file.path) d.refs.schedule(1500);
  }

  /** The column whose button was pressed, in the chapter in front. */
  toggle(view: MarkdownView | null, side: "outline" | "references") {
    if (view) this.dressed.get(view)?.columns.toggle(side);
  }

  destroy() {
    for (const view of [...this.dressed.keys()]) this.undress(view);
  }

  private dress(view: MarkdownView, rel: string) {
    // The words: CodeMirror's sizer while editing, the preview's sizer while reading; each with its own scroller.
    const editing = () => view.getMode() === "source";
    const columns = new PageColumns(this.app, view.contentEl, { outline: true, references: true }, {
      text: () => view.contentEl.querySelector<HTMLElement>(editing() ? ".markdown-source-view .cm-sizer" : ".markdown-reading-view .markdown-preview-sizer"),
      scroller: () => view.contentEl.querySelector<HTMLElement>(editing() ? ".markdown-source-view .cm-scroller" : ".markdown-reading-view .markdown-preview-view"),
    });
    const outline = new OutlinePane(() => columns.chosen());
    const refs = new ReferencesPane(this.link, this.project, {
      scope: () => rel,
      reveal: (use) => void this.reveal(view, rel, use),
      openCited: this.openCited,
      chosen: () => columns.chosen(),
    });
    columns.left!.appendChild(outline.el);
    columns.right!.appendChild(refs.el);
    // The tab's actions are drawn right to left: References, then Outline.
    const actions = [view.addAction("quote", t("References"), () => columns.toggle("references")), view.addAction("list-tree", t("Outline"), () => columns.toggle("outline"))];
    columns.bind("references", actions[0]);
    columns.bind("outline", actions[1]);
    this.dressed.set(view, { rel, columns, outline, refs, actions });
    outline.show(chapterOutline(this.app, view));
    void refs.refresh();
  }

  private undress(view: MarkdownView) {
    const d = this.dressed.get(view);
    if (!d) return;
    this.dressed.delete(view);
    for (const a of d.actions) a.remove();
    d.outline.destroy();
    d.refs.destroy();
    d.columns.destroy();
  }

  /** One citation: in this chapter, found in the editor; in another, that chapter opened at it. */
  private async reveal(view: MarkdownView, rel: string, use: CitationUse) {
    if (use.path === rel) return revealInEditor(view, use);
    await this.openChapter(use.path);
    const other = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (other && chapterOf(other) === use.path) revealInEditor(other, use);
  }
}
