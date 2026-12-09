import { ItemView, Modal, Notice, setIcon, type App, type WorkspaceLeaf } from "obsidian";
import type { EngineLink } from "../engine-link.ts";
import { t, tc, tError } from "../i18n.ts";
import { pageHead } from "./page-head.ts";

export const TEMPLATE_VIEW = "scholay-template";

type Overview = {
  format: "latex" | "markdown";
  entry?: string;
  template?: string;
  templateVersion?: string;
  wordEngine: "native-thesis" | "pandoc";
  citationMode: "footnotes" | "numeric" | "author-date" | "unknown";
  parameters: { group: "declarations" | "documented" | "manuscript" | "defaults"; name: string; value: string; source: string; line?: number }[];
  sources: { path: string; role: string; version: string; bytes: number }[];
  issues: { message: string; text: string; vars?: Record<string, string> }[];
};

const modeLabel = (m: Overview["citationMode"]) =>
  m === "footnotes" ? t("page-bottom footnotes") : m === "numeric" ? t("numbered references") : m === "author-date" ? t("author and date in the text") : t("not determined from the sources");
const groupLabel = (g: string) =>
  g === "documented" ? t("Documented parameters") : g === "manuscript" ? t("The manuscript's settings") : g === "defaults" ? t("The template's defaults") : t("Declarations in the sources");
const roleLabel = (r: string) =>
  ({
    entry: t("main entry"),
    included: t("included source"),
    package: t("local package"),
    documented: t("documented parameters"),
    stylesheet: t("HTML stylesheet"),
    manuscript: t("manuscript settings"),
    template: t("template source"),
    defaults: t("template defaults"),
    "citation-style": t("citation style"),
    "word-reference": t("Word reference document"),
    filter: t("filter"),
  })[r] ?? r;

/** A dotted or underscored name (or a path), set so that a narrow column breaks it after a dot, an underscore or a slash rather than inside a word. */
function breakable(el: HTMLElement, name: string, after = /(?<=[._])/) {
  for (const part of name.split(after)) {
    el.appendText(part);
    el.createEl("wbr");
  }
  el.lastChild?.remove();
  return el;
}

/** Where a path or a value may break: after a slash, a dot or an underscore. */
const path = /(?<=[/._])/;

/** One inspected source, read from the engine a page at a time. */
class SourceModal extends Modal {
  constructor(
    app: App,
    private readonly link: EngineLink,
    private readonly projectId: string,
    private readonly path: string,
    private readonly line?: number,
  ) {
    super(app);
  }
  override async onOpen() {
    this.modalEl.addClass("scholay-wide-modal");
    this.titleEl.setText(this.path);
    const from = Math.max(1, (this.line ?? 1) - 8);
    try {
      const r = await this.link.call<{ from: number; lines: number; text: string; version: string }>("template.source", { projectId: this.projectId, path: this.path, from, lines: 400 });
      this.contentEl.createDiv({ cls: "scholay-meta", text: t("Lines {from} to {to} of {lines} · digest {version}", { from: r.from, to: Math.min(r.lines, r.from + 399), lines: r.lines, version: r.version.slice(0, 12) }) });
      const pre = this.contentEl.createEl("pre", { cls: "scholay-version-text" });
      r.text.split("\n").forEach((text, i) => {
        const n = r.from + i;
        pre.createDiv({ cls: n === this.line ? "scholay-source-line is-here" : "scholay-source-line", text: `${String(n).padStart(5)}  ${text}` });
      });
    } catch (e) {
      this.contentEl.createEl("p", { cls: "scholay-error", text: tError(e) });
    }
  }
  override onClose() {
    this.contentEl.empty();
  }
}

/**
 * The template, inspected by its sources (distillation, 6.6): what is
 * declared and what is documented, each with where it stands. It is the same
 * inspection an assistant gets, and it never says what the built pages look like.
 */
export class TemplateView extends ItemView {
  private off: (() => void) | null = null;
  private filter = "";

  constructor(
    leaf: WorkspaceLeaf,
    private readonly link: EngineLink,
    private readonly project: () => Promise<string | null>,
  ) {
    super(leaf);
  }
  getViewType() {
    return TEMPLATE_VIEW;
  }
  getDisplayText() {
    return t("Template");
  }
  override getIcon() {
    return "ruler";
  }
  override async onOpen() {
    this.contentEl.addClass("scholay-page", "scholay-template");
    this.off = this.link.onEvent((e) => {
      if (e?.type === "manuscript/changed") void this.refresh();
    });
    await this.refresh();
  }
  override async onClose() {
    this.off?.();
  }

  async refresh() {
    const root = this.contentEl;
    const projectId = await this.project();
    if (!projectId) {
      root.empty();
      pageHead(root, "ruler", t("Template"));
      root.createEl("p", { cls: "scholay-empty", text: t("No project is open. Choose one under Projects, on the left.") });
      return;
    }
    let r: Overview;
    try {
      r = await this.link.call<Overview>("template.inspect", { projectId });
    } catch (e) {
      root.empty();
      pageHead(root, "ruler", t("Template"));
      root.createEl("p", { cls: "scholay-error", text: tError(e) });
      return;
    }
    const scroll = root.querySelector<HTMLElement>(".scholay-page-body")?.scrollTop ?? 0;
    root.empty();
    const open = (path: string, line?: number) => new SourceModal(this.app, this.link, projectId, path, line).open();

    // The header: what is inspected, and inspecting it again.
    const title = r.format === "latex" ? r.entry || t("Template") : r.template ? t("Template {name}", { name: r.template }) : t("Template");
    const actions = pageHead(root, "ruler", title);
    actions.createEl("button", { text: t("Inspect again") }).onclick = () => void this.refresh();

    const body = root.createDiv({ cls: "scholay-page-body scholay-template-body" });
    // What the template does, as marks; then what the inspection cannot say.
    const facts = body.createDiv({ cls: "scholay-template-facts" });
    for (const text of [
      t("Citations: {mode}", { mode: modeLabel(r.citationMode) }),
      r.wordEngine === "native-thesis" ? t("Word by the native thesis exporter") : t("Word through Pandoc"),
      r.templateVersion ? t("school formatting {version}", { version: r.templateVersion }) : "",
    ])
      if (text) facts.createSpan({ cls: "scholay-fact", text });
    if (r.issues.length) {
      const notes = body.createDiv({ cls: "scholay-template-notes" });
      setIcon(notes.createSpan({ cls: "scholay-template-notes-icon" }), "info");
      const list = notes.createEl("ul");
      for (const i of r.issues) list.createEl("li", { text: t(i.text, i.vars) });
    }

    const search = body.createEl("input", { cls: "scholay-template-filter", type: "search", attr: { placeholder: t("Filter by name, value or file") } });
    search.value = this.filter;
    const lists = body.createDiv({ cls: "scholay-template-lists" });
    const render = () => {
      lists.empty();
      const q = this.filter.trim().toLocaleLowerCase();
      const shown = r.parameters.filter((p) => !q || `${p.name} ${p.value} ${p.source}`.toLocaleLowerCase().includes(q));
      for (const group of ["documented", "manuscript", "defaults", "declarations"] as const) {
        const of = shown.filter((p) => p.group === group);
        if (!of.length) continue;
        const d = lists.createEl("details", { cls: "scholay-param-group", attr: group !== "declarations" || q ? { open: "" } : {} });
        d.createEl("summary", { cls: "scholay-section-head", text: `${groupLabel(group)} (${of.length})` });
        // One box per file: its name once, then its entries.
        const byFile = new Map<string, Overview["parameters"]>();
        for (const p of of.slice(0, 400)) byFile.set(p.source, [...(byFile.get(p.source) ?? []), p]);
        for (const [source, params] of byFile) {
          const file = d.createDiv({ cls: "scholay-param-file" });
          const head = file.createDiv({ cls: "scholay-param-file-head" });
          setIcon(head.createSpan({ cls: "scholay-param-file-icon" }), "file-text");
          const a = head.createEl("a", { text: source, href: "#" });
          a.onclick = (ev) => {
            ev.preventDefault();
            open(source);
          };
          head.createSpan({ cls: "scholay-meta", text: String(params.length) });
          if (group === "declarations") {
            for (const p of params) {
              const row = this.row(file, () => open(p.source, p.line), "is-declaration");
              row.createSpan({ cls: "scholay-param-line is-shown", text: p.line ? `${p.line}` : "" });
              row.createEl("pre", { cls: "scholay-param-code", text: p.value.length > 600 ? p.value.slice(0, 600) + " …" : p.value });
            }
            continue;
          }
          // Dotted names are set out under their first part (document., page.), where a file has more than one.
          const prefixOf = (name: string) => (name.includes(".") ? name.slice(0, name.indexOf(".")) : "");
          const prefixes = new Set(params.map((p) => prefixOf(p.name)));
          const split = prefixes.size > 1 || (prefixes.size === 1 && !prefixes.has("") && params.length > 1);
          let last: string | null = null;
          for (const p of split ? [...params].sort((a, b) => [...prefixes].indexOf(prefixOf(a.name)) - [...prefixes].indexOf(prefixOf(b.name))) : params) {
            const prefix = prefixOf(p.name);
            if (split && prefix !== last) {
              file.createDiv({ cls: "scholay-param-prefix", text: prefix ? `${prefix}.` : "" });
              last = prefix;
            }
            const row = this.row(file, () => open(p.source, p.line));
            breakable(row.createSpan({ cls: "scholay-param-key", attr: { title: p.name } }), split && prefix ? p.name.slice(prefix.length + 1) : p.name);
            breakable(row.createSpan({ cls: "scholay-param-value" + (p.value.trim() ? "" : " is-empty") }), p.value.trim() ? p.value : "—", path);
            row.createSpan({ cls: "scholay-param-line", text: p.line ? `${p.line}` : "" });
          }
        }
        if (of.length > 400) d.createDiv({ cls: "scholay-meta", text: t("Showing the first 400 of {count}", { count: of.length }) });
      }
      if (!shown.length) lists.createEl("p", { cls: "scholay-empty", text: t("Nothing matches.") });
    };
    search.oninput = () => {
      this.filter = search.value;
      render();
    };
    render();

    const sources = body.createEl("details", { cls: "scholay-param-group" });
    sources.createEl("summary", { cls: "scholay-section-head", text: t("Inspected sources ({count})", { count: r.sources.length }) });
    const files = sources.createDiv({ cls: "scholay-param-file" });
    for (const s of r.sources) {
      const row = this.row(files, () => {
        if (s.role === "word-reference") new Notice(t("A Word reference document is not text; open it in Word to see its styles"));
        else open(s.path);
      }, "is-source");
      breakable(row.createSpan({ cls: "scholay-param-value" }), s.path, path);
      row.createSpan({ cls: "scholay-fact", text: roleLabel(s.role) });
      row.createSpan({ cls: "scholay-meta", text: [tc(s.bytes, "{count} byte", "{count} bytes"), s.version.slice(0, 12)].join(" · ") });
    }
    body.scrollTop = scroll;
  }

  /** A row of the inspection that opens its source where it stands, by click or by the keyboard. */
  private row(parent: HTMLElement, go: () => void, cls = "") {
    const row = parent.createDiv({ cls: `scholay-param-row ${cls}`.trim(), attr: { role: "button", tabindex: "0" } });
    row.onclick = (ev) => {
      if ((ev.target as HTMLElement).closest("a")) return;
      go();
    };
    row.onkeydown = (ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        go();
      }
    };
    return row;
  }
}
