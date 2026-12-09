import { TextFileView, type WorkspaceLeaf } from "obsidian";
import type { EngineLink } from "../engine-link.ts";
import { t } from "../i18n.ts";
import { projectPathOf } from "../current-project.ts";

export const TEX_VIEW = "scholay-tex";
export const texExtensions = ["tex", "bib", "sty", "cls"];

/**
 * A plain editor for the LaTeX a manuscript is typeset in (plan, 7): the
 * entry, the style, the bibliography, and the chapters of a manuscript not
 * yet converted. Saving is an ordinary save; versions come from the gate. A
 * protected file opens to read only.
 */
export class TexView extends TextFileView {
  private area!: HTMLTextAreaElement;
  private note!: HTMLElement;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly link: EngineLink,
    private readonly project: () => Promise<string | null>,
  ) {
    super(leaf);
  }
  getViewType() {
    return TEX_VIEW;
  }
  override getDisplayText() {
    return this.file?.name ?? "LaTeX";
  }
  override getIcon() {
    return "file-code";
  }
  override async onOpen() {
    this.contentEl.addClass("scholay-tex");
    this.note = this.contentEl.createDiv({ cls: "scholay-meta" });
    this.area = this.contentEl.createEl("textarea", { cls: "scholay-tex-area", attr: { spellcheck: "false" } });
    this.area.oninput = () => this.requestSave();
  }
  getViewData() {
    return this.area.value;
  }
  setViewData(data: string) {
    this.area.value = data;
    void this.protect();
  }
  clear() {
    this.area.value = "";
  }
  private async protect() {
    const projectId = await this.project();
    const rel = this.file ? projectPathOf(this.file.path) : null;
    if (!projectId || !rel) return;
    const r = await this.link.call<{ writable: boolean }>("project.writable", { projectId, path: rel }).catch(() => ({ writable: true }));
    this.area.readOnly = !r.writable;
    this.note.setText(r.writable ? "" : t("This file is protected: it is shown to read and is not changed here."));
  }
}
