import os from "node:os";
import path from "node:path";
import { FileSystemAdapter, FuzzySuggestModal, MarkdownView, Modal, Notice, Plugin, PluginSettingTab, Setting, TFile, setIcon, type App, type WorkspaceLeaf } from "obsidian";
import { partRoleNames } from "../../packages/core/genres.ts";
import type { Looking } from "../../packages/core/assistant.ts";
import { EngineLink, findNode } from "./engine-link.ts";
import { hostFunctions, openWithSystem } from "./host.ts";
import { offerEngine } from "./engine-download.ts";
import { t, tError } from "./i18n.ts";
import { LIBRARY_VIEW, LibraryView } from "./views/library.ts";
import { PROJECTS_VIEW, ProjectsView, newProject, type PageKind } from "./views/projects.ts";
import { DATA_VIEW, DataView } from "./views/data.ts";
import { SOURCE_VIEW, SourceView } from "./views/source.ts";
import { MANUSCRIPT_VIEW, ManuscriptView } from "./views/manuscript.ts";
import { ASSISTANT_VIEW, AssistantView } from "./views/assistant.ts";
import { OUTPUT_VIEW, OutputView } from "./views/output.ts";
import { PROGRESS_VIEW, ProgressView } from "./views/progress.ts";
import { COMMENTS_VIEW, CommentsView } from "./views/comments.ts";
import { CITATIONS_VIEW, CitationsView } from "./views/citations.ts";
import { TEMPLATE_VIEW, TemplateView } from "./views/template.ts";
import { FULLTEXT_VIEW, FullTextView } from "./views/fulltext.ts";
import { EDITION_VIEW, EditionView } from "./views/edition.ts";
import { ChapterColumns } from "./chapter-columns.ts";
import { TEX_VIEW, TexView, texExtensions } from "./views/tex.ts";
import { CitationSuggest, citationAt, citationHover } from "./citations.ts";
import { markdownCitations } from "../../packages/core/citations.ts";
import { registerTableBlocks } from "./table-blocks.ts";
import { askText } from "./host.ts";
import { projectPathOf, vaultPathOf, where, type ProjectRow } from "./current-project.ts";
import { projectAtVaultPath, toVaultPath } from "../../packages/core/vault-paths.ts";
import { projectFolderName } from "../../packages/core/project-folder.ts";
import { dataDirOf, systemOf } from "../../packages/core/platform.ts";

/** The tabs a project's main area had when it was left: each tab's view state, and which one was in front. */
type SavedTabs = { tabs: { type: string; state?: Record<string, unknown> }[]; front: number };
type Settings = { nodePath: string; dataDir: string; currentProject?: string; tabs?: Record<string, SavedTabs> };
const defaults = (): Settings => ({
  nodePath: "",
  dataDir: dataDirOf({ system: systemOf(process.platform), home: os.homedir(), env: process.env }),
});

/** Something an agent waits on the person for: a call the policy asks about, or a question the agent put. */
type Waiting = {
  kind: "ask" | "question";
  id: string;
  projectId: string;
  conversationId: string;
  at: number;
  said?: { text: string; vars?: Record<string, string | number> };
  operation?: string;
  question?: string;
};

export default class ScholayPlugin extends Plugin {
  override settings: Settings = defaults();
  link!: EngineLink;
  /** What agents wait on the person for, oldest first, in every project (assistant.waiting), and its mark in the status bar. */
  private waiting: Waiting[] = [];
  private waitingEl: HTMLElement | null = null;
  private waitingTurn = 0;
  private waitingKey = "";
  /** Asks and questions just put, not yet said in a notice. */
  private waitingPut = new Set<string>();
  private projectId: Promise<string | null> | null = null;

  /** Whether this vault is the Scholay Workbench vault, whose folders are projects, rather than one project's own vault. */
  workbench = false;

  /**
   * The project the views show: the project this vault is, or in the
   * Workbench vault the one entered from the sidebar, else the one holding the
   * open file. Asked of the engine once, again after a change of project.
   */
  project = () => {
    this.projectId ??= this.resolveProject().catch(() => {
      this.projectId = null;
      return null;
    });
    return this.projectId;
  };

  vaultRoot() {
    return (this.app.vault.adapter as FileSystemAdapter).getBasePath();
  }

  private async resolveProject(): Promise<string | null> {
    const vaultRoot = (where.vaultRoot = this.vaultRoot());
    const own = await this.link.call<ProjectRow | null>("projects.at", { root: vaultRoot });
    if (own) {
      this.workbench = false;
      where.root = own.root;
      return own.id;
    }
    this.workbench = true;
    const inVault = (await this.link.call<ProjectRow[]>("projects.list")).filter((p) => p.state !== "archive" && toVaultPath(vaultRoot, p.root, "") !== null);
    const active = this.app.workspace.getActiveFile();
    const p = inVault.find((x) => x.id === this.settings.currentProject) ?? (active ? projectAtVaultPath(vaultRoot, inVault, active.path) : null);
    where.root = p?.root ?? null;
    return p?.id ?? null;
  }

  /**
   * In the Workbench vault: make a project the current one and show it in
   * every view. Entered from the Project page, the main area changes with it:
   * the tabs of the project left are kept, and the project entered shows the
   * tabs it had when it was left, or its whole text the first time (design, 4).
   * Entered by opening one of its files, the tabs stay.
   */
  async enterProject(projectId: string, fresh = true) {
    const was = this.settings.currentProject;
    if (was && was !== projectId) this.keepTabs(was);
    this.settings.currentProject = projectId;
    void this.saveData(this.settings);
    this.projectId = null;
    const id = await this.project();
    if (!id) return;
    // While the views change project the main area is dimmed, not emptied: its first tab is
    // taken over by the project's first page, so there is no blank frame between the two.
    const body = document.body;
    body.addClass("scholay-switching");
    try {
      if (fresh && was !== projectId) {
        await this.closeMainTabs(true);
        if (!(await this.restoreTabs(id))) await this.showWholeText();
      } else if (fresh) await this.showWholeText();
      // A tab kept for the next page and not taken by one is emptied after all.
      const kept = this.reusable;
      this.reusable = null;
      if (kept && this.lastMain !== kept && kept.view?.getViewType() !== FULLTEXT_VIEW) await kept.setViewState({ type: "empty" });
      // Shown again once the views have read the project, or after a second at most.
      await Promise.race([this.refreshViews(), new Promise((r) => window.setTimeout(r, 1000))]);
    } finally {
      body.removeClass("scholay-switching");
    }
    void this.link.call("manuscript.record", { projectId: id }).catch(() => undefined);
  }

  /** Back to every project's card: no project is current, and the main area is emptied. */
  async leaveProject() {
    if (this.settings.currentProject) this.keepTabs(this.settings.currentProject);
    this.settings.currentProject = undefined;
    await this.saveData(this.settings);
    this.projectId = Promise.resolve(null);
    where.root = null;
    await this.closeMainTabs();
    this.refreshViews();
  }

  /** Every Scholay view shows the current project again. */
  private refreshViews(): Promise<unknown> {
    const done: unknown[] = [];
    for (const type of [MANUSCRIPT_VIEW, ASSISTANT_VIEW, OUTPUT_VIEW, PROGRESS_VIEW, COMMENTS_VIEW, CITATIONS_VIEW, TEMPLATE_VIEW, FULLTEXT_VIEW, LIBRARY_VIEW, PROJECTS_VIEW, DATA_VIEW])
      for (const leaf of this.app.workspace.getLeavesOfType(type)) done.push(Promise.resolve((leaf.view as any).refresh?.()).catch(() => undefined));
    return Promise.all(done);
  }

  /**
   * The main area's tabs, kept for the project being left, so that coming
   * back shows them again (design, 4). Empty tabs are not kept; a project
   * left with none comes back to its whole text.
   */
  private keepTabs(projectId: string) {
    const ws = this.app.workspace;
    const tabs: SavedTabs["tabs"] = [];
    let front = 0;
    ws.iterateRootLeaves((leaf) => {
      const v = leaf.getViewState();
      if (!v.type || v.type === "empty") return;
      // A file of another project, opened as the switch began, is not this project's tab.
      const file = typeof v.state?.file === "string" ? v.state.file : null;
      if (file && where.root && projectPathOf(file) === null) return;
      if (leaf === this.lastMain) front = tabs.length;
      tabs.push({ type: v.type, ...(v.state ? { state: v.state as Record<string, unknown> } : {}) });
    });
    const all = { ...(this.settings.tabs ?? {}) };
    if (tabs.length) all[projectId] = { tabs: tabs.slice(0, 30), front };
    else delete all[projectId];
    this.settings.tabs = all;
  }

  /** The tabs a project had when it was left, opened again; a file since gone, or a view no longer known, is skipped. Says whether any opened. */
  private async restoreTabs(projectId: string): Promise<boolean> {
    const saved = this.settings.tabs?.[projectId];
    if (!saved?.tabs.length) return false;
    const opened: WorkspaceLeaf[] = [];
    let front: WorkspaceLeaf | null = null;
    for (const [i, tab] of saved.tabs.entries()) {
      const file = typeof tab.state?.file === "string" ? tab.state.file : null;
      if (file && !(this.app.vault.getAbstractFileByPath(file) instanceof TFile)) continue;
      const leaf = opened.length ? this.app.workspace.getLeaf("tab") : this.newTab();
      try {
        await leaf.setViewState({ type: tab.type, active: false, ...(tab.state ? { state: tab.state } : {}) });
      } catch {
        if (opened.length) leaf.detach();
        continue;
      }
      if (leaf.view?.getViewType() !== tab.type) {
        if (opened.length) leaf.detach();
        continue;
      }
      opened.push(leaf);
      if (i === saved.front) front = leaf;
    }
    if (!opened.length) return false;
    await this.bringForward(front ?? opened[0]);
    return true;
  }

  /** A tab of the main area kept by `closeMainTabs` for the next page to open in, instead of emptying it first. */
  private reusable: WorkspaceLeaf | null = null;

  /**
   * Closes every tab of the main area but one; the sidebars stay as they are.
   * The one left is emptied, or, with `reuse`, kept as it is for the next page
   * to replace (`newTab`), so that nothing blank shows in between.
   */
  private async closeMainTabs(reuse = false) {
    const ws = this.app.workspace;
    const tabs: WorkspaceLeaf[] = [];
    ws.iterateRootLeaves((leaf) => {
      tabs.push(leaf);
    });
    // Obsidian keeps a tab group only while a tab is in it: the first stays, and the next page opens in it.
    for (const leaf of tabs.slice(1)) leaf.detach();
    this.reusable = reuse ? (tabs[0] ?? null) : null;
    if (tabs[0] && !reuse) await tabs[0].setViewState({ type: "empty" });
    this.lastMain = null;
  }

  /** A tab for a new page: an empty one of the main area if there is one, else a new tab. */
  newTab(): WorkspaceLeaf {
    const ws = this.app.workspace;
    const kept = this.reusable;
    if (kept) {
      this.reusable = null;
      if (kept.getRoot() === ws.rootSplit) return kept;
    }
    const empty: WorkspaceLeaf[] = [];
    ws.iterateRootLeaves((leaf) => {
      if (leaf.view?.getViewType() === "empty") empty.push(leaf);
    });
    return empty[0] ?? ws.getLeaf("tab");
  }

  /** The folder a new or imported project gets in the Workbench vault: Projects/ and its name. */
  projectFolder(name: string) {
    return this.workbench ? path.join(this.vaultRoot(), "Projects", projectFolderName(name)) : undefined;
  }

  /** The project now shown, as the Project page marks it. */
  currentProject() {
    return this.settings.currentProject ?? null;
  }

  /** The tab last in front in the main area: what the Project page marks and the assistant is looking at. */
  private lastMain: WorkspaceLeaf | null = null;
  private chapterColumns!: ChapterColumns;

  /** The page an entry point opens, in the main area; brought forward when it is open. */
  async openPage(kind: PageKind, state?: Record<string, unknown>) {
    if (kind === "whole") return this.showWholeText();
    const type = { versions: MANUSCRIPT_VIEW, comments: COMMENTS_VIEW, citations: CITATIONS_VIEW, data: DATA_VIEW, output: OUTPUT_VIEW, progress: PROGRESS_VIEW }[kind];
    await this.openMain(type, state);
  }

  /** A view of Scholay's as a tab of the main area: the open one brought forward, or a new tab. One in a sidebar is moved. */
  async openMain(type: string, state?: Record<string, unknown>) {
    const ws = this.app.workspace;
    let leaf: WorkspaceLeaf | null = null;
    for (const l of ws.getLeavesOfType(type)) {
      if (l.getRoot() === ws.rootSplit && !leaf) leaf = l;
      else if (l.getRoot() !== ws.rootSplit) l.detach();
    }
    if (!leaf) {
      leaf = this.newTab();
      await leaf.setViewState({ type, active: true, ...(state ? { state } : {}) });
    } else if (state) await leaf.setViewState({ type, active: true, state });
    await this.bringForward(leaf);
  }

  /**
   * A tab of the main area shown and made the one in front, so that the left
   * sidebar's highlight and the assistant's "looking at" follow it: shown
   * alone, an open tab would stay behind the one that was active.
   */
  private async bringForward(leaf: WorkspaceLeaf) {
    // A tab of the main area is made active as the tab bar does it: Obsidian's revealLeaf flashes the tab, and the flash
    // colours the tab but not its rounded corners. Elsewhere (a sidebar, another window) it is revealed.
    if (leaf.getRoot() === this.app.workspace.rootSplit) await (leaf as any).loadIfDeferred?.();
    else await this.app.workspace.revealLeaf(leaf);
    this.app.workspace.setActiveLeaf(leaf, { focus: true });
    // A tab that was already the active one, though hidden, announces no change: say it here.
    if (this.lastMain !== leaf) this.frontChanged(leaf);
  }

  /** The tab in front of the main area: what the Project page marks and what the assistant is looking at; a chapter gets its record action. */
  private frontChanged(leaf: WorkspaceLeaf) {
    this.lastMain = leaf;
    this.chapterActions(leaf);
    for (const l of this.app.workspace.getLeavesOfType(PROJECTS_VIEW)) (l.view as any).mark?.();
    for (const l of this.app.workspace.getLeavesOfType(ASSISTANT_VIEW)) (l.view as any).lookingChanged?.();
  }

  /** A chapter in the editor, in its own tab; brought forward when it is open. */
  async openChapter(rel: string) {
    const file = this.app.vault.getAbstractFileByPath(vaultPathOf(rel));
    if (!(file instanceof TFile)) return void new Notice(t("The file is missing"));
    const ws = this.app.workspace;
    const found: WorkspaceLeaf[] = [];
    ws.iterateRootLeaves((leaf) => {
      if (leaf.view instanceof MarkdownView && leaf.view.file?.path === file.path) found.push(leaf);
    });
    const leaf = found[0] ?? this.newTab();
    if (!found.length) await leaf.openFile(file, { active: true });
    await this.bringForward(leaf);
  }

  /** A new chapter at the end of the manuscript, as one recorded version, opened to write. */
  async newChapter() {
    const projectId = await this.project();
    if (!projectId) return void new Notice(t("Enter a project first"));
    const title = await askText(this.app, t("New chapter"), t("Chapter title"));
    if (!title) return;
    try {
      const r = await this.link.call<{ path: string }>("manuscript.addChapter", { projectId, title });
      await this.openChapter(r.path);
    } catch (e) {
      new Notice(tError(e), 8000);
    }
  }

  /** A new part of a manuscript, of a role its genre has (asked when there are several), as one recorded version, opened to write. */
  async newPart(manuscriptId: string, roles: string[]) {
    const projectId = await this.project();
    if (!projectId) return void new Notice(t("Enter a project first"));
    const asked = await askPart(this.app, roles);
    if (!asked) return;
    try {
      const r = await this.link.call<{ path: string }>("manuscript.addChapter", { projectId, title: asked.title, manuscriptId, ...(roles.length > 1 ? { role: asked.role } : {}) });
      await this.openChapter(r.path);
    } catch (e) {
      new Notice(tError(e), 8000);
    }
  }

  /**
   * A file of the project: Markdown in its tab, the LaTeX editor for TeX, anything else in the system's application,
   * after the same open check a host request gets (open-check.ts).
   */
  async openFile(rel: string) {
    const file = this.app.vault.getAbstractFileByPath(vaultPathOf(rel));
    if (!(file instanceof TFile)) return void new Notice(t("The file is missing"));
    if (file.extension === "md" || texExtensions.includes(file.extension)) return this.openChapter(rel);
    try {
      await openWithSystem((this.app.vault.adapter as FileSystemAdapter).getFullPath(file.path));
    } catch (e) {
      new Notice(tError(e), 8000);
    }
  }

  async openLibrary() {
    await this.show(LIBRARY_VIEW, "left");
  }

  /** What the tab in front is, as an entry point of the Project page names it. */
  activeKey(): string | null {
    const view = this.lastMain?.view as any;
    if (!view) return null;
    const type = view.getViewType?.();
    if (type === FULLTEXT_VIEW) return "whole";
    if (type === MANUSCRIPT_VIEW) return "versions";
    if (type === COMMENTS_VIEW) return "comments";
    if (type === CITATIONS_VIEW) return "citations";
    if (type === DATA_VIEW) return "data";
    if (type === OUTPUT_VIEW || type === TEMPLATE_VIEW) return "output";
    if (type === PROGRESS_VIEW) return "progress";
    if (view instanceof MarkdownView && view.file) {
      const rel = projectPathOf(view.file.path);
      return rel ? `chapter:${rel}` : null;
    }
    return null;
  }

  /** What the person has in front of them, for the assistant: a chapter by its file, a source at its page, or a page of Scholay's. */
  looking(): Looking | null {
    const view = this.lastMain?.view as any;
    if (!view) return null;
    if (view instanceof MarkdownView && view.file) {
      const rel = projectPathOf(view.file.path);
      const selected = view.editor?.getSelection?.() ?? "";
      const label = `${view.file.basename}${selected.trim() ? ` · ${t("the selected passage")}` : ""}`;
      return rel ? { label, path: rel } : { label };
    }
    const type = view.getViewType?.();
    if (type === SOURCE_VIEW || type === EDITION_VIEW) {
      const st = view.getState?.() ?? {};
      const page = Number(st.page) || undefined;
      return { label: `${view.getDisplayText?.() ?? ""}${page ? ` · ${t("page {page}", { page })}` : ""}`, assetId: st.assetId, ...(page ? { page } : {}) };
    }
    const label = view.getDisplayText?.();
    return label ? { label } : null;
  }

  override async onload() {
    this.settings = { ...defaults(), ...((await this.loadData()) ?? {}) };
    const adapter = this.app.vault.adapter as FileSystemAdapter;
    const enginePath = path.join(adapter.getBasePath(), this.manifest.dir ?? "", "engine.mjs");
    this.link = new EngineLink(enginePath, () => this.settings, hostFunctions(this.app));
    // A plugin installed from its release's three files fetches the engine of its version, when the person agrees.
    const pluginDir = path.dirname(enginePath);
    this.app.workspace.onLayoutReady(() => void offerEngine(this.app, pluginDir));
    this.addCommand({ id: "download-engine", name: t("Download Scholay's engine"), callback: () => void offerEngine(this.app, pluginDir, true) });
    // An engine of a version this plugin does not work with is refused, and said once.
    let refusedSaid = "";
    this.register(
      this.link.onRefused((said) => {
        if (said === refusedSaid) return;
        refusedSaid = said;
        new Notice(said, 0);
      }),
    );

    this.registerView(PROJECTS_VIEW, (leaf) => new ProjectsView(leaf, this.link, this));
    this.registerView(LIBRARY_VIEW, (leaf) => new LibraryView(leaf, this.link, (assetId, page) => void this.openSource(assetId, page), this.project));
    this.registerEvent(
      this.app.workspace.on("active-leaf-change", (leaf) => {
        if (leaf && leaf.getRoot() === this.app.workspace.rootSplit) this.frontChanged(leaf);
      }),
    );
    // The LaTeX a manuscript is typeset in opens in a plain editor of its own.
    this.registerView(TEX_VIEW, (leaf) => new TexView(leaf, this.link, this.project));
    try {
      this.registerExtensions(texExtensions, TEX_VIEW);
    } catch {
      // Another plugin already opens these files.
    }
    // What an agent waits on is said in the status bar until it is answered, whichever view is open.
    this.waitingEl = this.addStatusBarItem();
    this.waitingEl.addClass("scholay-waiting", "mod-clickable", "is-hidden");
    this.waitingEl.onclick = () => void this.goToWaiting();
    this.register(
      this.link.onEvent((e) => {
        if (e?.type !== "assistant/changed" || e.jobId) return;
        const put = typeof e.ask === "string" ? e.ask : typeof e.question === "string" ? e.question : null;
        if (put) this.waitingPut.add(put);
        void this.refreshWaiting();
      }),
    );
    // Something other than Obsidian that connects with the engine's token is said at once.
    this.register(
      this.link.onEvent((e) => {
        if (e?.type !== "engine/connected" || e.name === "obsidian") return;
        new Notice(t("Another program connected to Scholay's engine: {name}. Settings lists what it does.", { name: String(e.name) }), 15000);
      }),
    );
    // The research sign-in is kept by Obsidian; an engine that restarted is given it again.
    this.link.onConnected(() => {
      void this.refreshWaiting();
      const token = this.researchToken();
      if (token) void this.link.call("catalogues.useToken", { token }).catch(() => undefined);
      // One engine serves every vault of a data folder and keeps running while any is open.
      if (this.link.otherBuild)
        new Notice(t("Scholay's engine is already running from another build than this plugin's. Close the other Scholay vaults, wait a minute, then reload this one."), 15000);
      // A page that could not reach the engine shows its content again as soon as it can.
      window.setTimeout(() => this.refreshViews(), 0);
    });
    // A source is one tab: its original or its edition, switched in place at the same page.
    const switchSource = (leaf: WorkspaceLeaf, mode: "original" | "edition", assetId: string, page: number) =>
      void leaf.setViewState({ type: mode === "edition" ? EDITION_VIEW : SOURCE_VIEW, active: true, state: { assetId, page } });
    this.registerView(SOURCE_VIEW, (leaf) => new SourceView(leaf, this.link, (mode, assetId, page) => switchSource(leaf, mode, assetId, page), (itemId) => void this.openRecord(itemId)));
    this.registerView(EDITION_VIEW, (leaf) => new EditionView(leaf, this.link, (mode, assetId, page) => switchSource(leaf, mode, assetId, page), (itemId) => void this.openRecord(itemId)));
    this.registerView(DATA_VIEW, (leaf) => new DataView(leaf, this.link, this.project));
    this.registerView(MANUSCRIPT_VIEW, (leaf) => new ManuscriptView(leaf, this.link, this.project));
    this.registerView(ASSISTANT_VIEW, (leaf) => new AssistantView(leaf, this.link, this.project, () => this.looking()));
    // A chapter's own columns, its outline and the works it cites, beside Obsidian's editor in its tab.
    this.chapterColumns = new ChapterColumns(this.app, this.link, this.project, (key, locator) => void this.openCited(key, locator), (rel) => this.openChapter(rel));
    this.registerEvent(this.app.workspace.on("layout-change", () => this.chapterColumns.sync()));
    this.registerEvent(this.app.workspace.on("file-open", () => this.chapterColumns.sync()));
    this.registerEvent(this.app.metadataCache.on("changed", (file) => this.chapterColumns.headingsChanged(file)));
    this.registerEvent(this.app.vault.on("modify", (file) => this.chapterColumns.saved(file)));
    this.registerView(OUTPUT_VIEW, (leaf) => new OutputView(leaf, this.link, this.project, () => void this.openMain(TEMPLATE_VIEW)));
    this.registerView(PROGRESS_VIEW, (leaf) => new ProgressView(leaf, this.link, this.project));
    this.registerView(COMMENTS_VIEW, (leaf) => new CommentsView(leaf, this.link, this.project));
    this.registerView(CITATIONS_VIEW, (leaf) => new CitationsView(leaf, this.link, this.project, (key) => void this.openCited(key, "")));
    this.registerView(TEMPLATE_VIEW, (leaf) => new TemplateView(leaf, this.link, this.project));
    this.registerView(FULLTEXT_VIEW, (leaf) => new FullTextView(leaf, this.link, this.project, (key, locator) => void this.openCited(key, locator)));
    this.registerEditorSuggest(new CitationSuggest(this.app, this.link, this.project));
    this.registerEditorExtension(citationHover(this.link, this.project, (assetId, page) => void this.openSource(assetId, page)));
    registerTableBlocks(this, this.link, this.project);
    // In the reading view a citation opens its page.
    this.registerMarkdownPostProcessor((el) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const hits: Text[] = [];
      while (walker.nextNode()) if (/@/.test(walker.currentNode.nodeValue ?? "")) hits.push(walker.currentNode as Text);
      for (const node of hits) {
        const text = node.nodeValue ?? "";
        const cites = markdownCitations(text);
        if (!cites.length) continue;
        const frag = document.createDocumentFragment();
        let at = 0;
        for (const c of cites) {
          if (c.start < at) continue;
          frag.appendText(text.slice(at, c.start));
          const a = frag.createEl("a", { cls: "scholay-cite", text: text.slice(c.start, c.end), href: "#" });
          a.onclick = (ev) => {
            ev.preventDefault();
            void this.openCited(c.key, c.locator?.raw ?? "");
          };
          at = c.end;
        }
        frag.appendText(text.slice(at));
        node.replaceWith(frag);
      }
    });
    this.addCommand({
      id: "open-cited-page",
      name: t("Open the cited page"),
      editorCallback: (editor) => {
        const cur = editor.getCursor();
        const c = citationAt(editor.getLine(cur.line), cur.ch);
        if (!c) return void new Notice(t("Put the cursor on a citation"));
        void this.openCited(c.key, c.locator?.raw ?? "");
      },
    });
    this.addRibbonIcon("file-plus", t("New chapter"), () => void this.newChapter());
    this.addRibbonIcon("file-output", t("Make an output"), () => void this.openPage("output"));
    // In the Workbench vault, opening a file of another project makes that project the current one.
    this.registerEvent(
      this.app.workspace.on("file-open", (file) => {
        if (!file || !this.workbench || projectPathOf(file.path) !== null) return;
        void this.link
          .call<ProjectRow[]>("projects.list")
          .then((all) => {
            const p = projectAtVaultPath(this.vaultRoot(), all.filter((x) => x.state !== "archive"), file.path);
            if (p && p.id !== this.settings.currentProject) return this.enterProject(p.id, false);
          })
          .catch(() => undefined);
      }),
    );
    this.addCommand({ id: "open-assistant", name: t("Open the assistant"), callback: () => void this.showAssistant() });
    this.addCommand({ id: "go-to-waiting", name: t("Go to what waits for me"), callback: () => void this.goToWaiting() });
    this.addCommand({
      id: "open-outside-session",
      name: t("Open a session for an outside agent"),
      callback: async () => {
        await this.showAssistant();
        const view = this.app.workspace.getLeavesOfType(ASSISTANT_VIEW)[0]?.view;
        if (view instanceof AssistantView) view.pickOutside(null);
      },
    });
    this.addCommand({ id: "open-outline", name: t("Show or hide the outline"), callback: () => this.toggleColumn("outline") });
    this.addCommand({ id: "open-references", name: t("Show or hide the works cited"), callback: () => this.toggleColumn("references") });
    this.addCommand({ id: "open-comments", name: t("Open comments"), callback: () => void this.openPage("comments") });
    this.addCommand({ id: "open-citations", name: t("Open the citation check"), callback: () => void this.openPage("citations") });
    this.addCommand({ id: "open-template", name: t("Open the template inspection"), callback: () => void this.openMain(TEMPLATE_VIEW) });
    this.addCommand({ id: "open-output", name: t("Open the output panel"), callback: () => void this.openPage("output") });
    this.addCommand({ id: "open-manuscript", name: t("Open versions"), callback: () => void this.openPage("versions") });
    this.addCommand({ id: "open-data", name: t("Open the project's data"), callback: () => void this.openPage("data") });
    this.addCommand({ id: "open-whole-text", name: t("Read the whole text"), callback: () => void this.showWholeText() });
    this.addCommand({
      id: "record-version",
      name: t("Record a version now"),
      callback: async () => {
        const projectId = await this.project();
        if (!projectId) return void new Notice(t("This vault is not a Scholay project."));
        try {
          const r = await this.link.call<any>("manuscript.record", { projectId });
          new Notice(r.adopted ? t("Your writing is recorded as a version") : r.held.length ? t("A change made during a job is held; decide below") : t("Nothing has changed since the last version"));
        } catch (e) {
          new Notice(tError(e));
        }
      },
    });
    this.addCommand({
      id: "new-project",
      name: t("New project…"),
      callback: () => void newProject(this.app, this.link, this),
    });
    this.addCommand({ id: "open-library", name: t("Open the library"), callback: () => void this.openLibrary() });
    this.addCommand({ id: "new-chapter", name: t("New chapter"), callback: () => void this.newChapter() });
    this.addCommand({ id: "open-projects", name: t("Open projects"), callback: () => void this.show(PROJECTS_VIEW, "left") });
    this.addCommand({
      id: "check-library-files",
      name: t("Check library files against their records"),
      callback: async () => {
        try {
          const r = await this.link.call("library.checkFiles");
          new (await import("obsidian")).Notice(
            t("{checked} files checked: {changed} changed, {missing} missing", {
              checked: r.checked,
              changed: r.changed.length,
              missing: r.missing.length,
            }),
          );
        } catch (e) {
          new (await import("obsidian")).Notice(tError(e));
        }
      },
    });
    this.addSettingTab(new ScholaySettings(this.app, this));
    this.app.workspace.onLayoutReady(async () => {
      const ws = this.app.workspace;
      // Layouts saved by earlier builds: the tools that were side panels open as tabs now; the library moves left; the assistant moves right.
      for (const type of [MANUSCRIPT_VIEW, OUTPUT_VIEW, COMMENTS_VIEW, CITATIONS_VIEW, TEMPLATE_VIEW, DATA_VIEW])
        for (const leaf of ws.getLeavesOfType(type)) if (leaf.getRoot() !== ws.rootSplit) leaf.detach();
      for (const leaf of ws.getLeavesOfType(LIBRARY_VIEW)) if (leaf.getRoot() !== ws.leftSplit) leaf.detach();
      for (const leaf of ws.getLeavesOfType(ASSISTANT_VIEW)) if (leaf.getRoot() !== ws.rightSplit) leaf.detach();
      // The outline was a tab of the right sidebar until 2026-12-03; it is a column of each page now.
      const outlines: WorkspaceLeaf[] = [];
      ws.iterateAllLeaves((leaf) => {
        if (leaf.getViewState().type === "scholay-outline") outlines.push(leaf);
      });
      for (const leaf of outlines) leaf.detach();
      this.chapterColumns.sync();
      const projectId = await this.project();
      await this.show(LIBRARY_VIEW, "left", false);
      await this.show(PROJECTS_VIEW, "left", true);
      // The assistant is the right sidebar's page in front; Obsidian's own panels there stay behind it.
      await this.showAssistant(true);
      const front = ws.getMostRecentLeaf(ws.rootSplit);
      if (front) this.frontChanged(front);
      // A project's vault: record what was written while Scholay was away.
      if (projectId) void this.link.call("manuscript.record", { projectId }).catch(() => undefined);
    });
  }

  /** In a chapter's tab, the action that records a version now. */
  private withActions = new WeakSet<object>();
  /** The record actions put in tabs, taken away when the plugin unloads so a reload does not add them twice. */
  private recordActions: HTMLElement[] = [];
  private chapterActions(leaf: WorkspaceLeaf) {
    const view = leaf.view;
    if (!(view instanceof MarkdownView) || !view.file || this.withActions.has(view)) return;
    const rel = projectPathOf(view.file.path);
    if (!rel?.startsWith("manuscript/")) return;
    this.withActions.add(view);
    this.recordActions.push(view.addAction("history", t("Record a version now"), () => void (this.app as any).commands.executeCommandById("scholay-workbench:record-version")));
  }

  override onunload() {
    this.chapterColumns?.destroy();
    for (const a of this.recordActions) a.remove();
    this.link?.close();
  }

  async show(type: string, side: "left" | "right", reveal = true) {
    const ws = this.app.workspace;
    let leaf: WorkspaceLeaf | null = ws.getLeavesOfType(type)[0] ?? null;
    if (!leaf) {
      leaf = side === "left" ? ws.getLeftLeaf(false) : ws.getRightLeaf(false);
      if (!leaf) return;
      await leaf.setViewState({ type, active: reveal });
    }
    if (reveal) await ws.revealLeaf(leaf);
  }

  /** The whole text: a tab of the editor area, reused when one is open. */
  async showWholeText() {
    // Where the parts have no reading order (a patent's claims, description and abstract) there is no whole text: the first part opens.
    const projectId = await this.project();
    if (projectId) {
      const main = (await this.link.call<{ role: string; ordered?: boolean }[]>("manuscripts.list", { projectId }).catch(() => [])).find((m) => m.role === "main");
      if (main?.ordered === false) {
        // A form (a patent's request, YAML data) is not a page to read: the first part of text opens.
        const parts = (await this.link.call<{ chapters: { path: string }[] }>("manuscript.overview", { projectId }).catch(() => null))?.chapters ?? [];
        const first = parts.find((c) => !/\.ya?ml$/i.test(c.path)) ?? parts[0];
        if (first) return this.openChapter(first.path);
      }
    }
    const ws = this.app.workspace;
    let leaf = ws.getLeavesOfType(FULLTEXT_VIEW)[0] ?? null;
    if (!leaf) {
      leaf = this.newTab();
      await leaf.setViewState({ type: FULLTEXT_VIEW, active: true });
    }
    await this.bringForward(leaf);
  }

  /** A column of the page in front, opened or closed: its outline or the works it cites (design, 4). */
  toggleColumn(side: "outline" | "references") {
    const view = this.lastMain?.view;
    if (view instanceof MarkdownView) this.chapterColumns.toggle(view, side);
    else (view as any)?.toggleColumn?.(side);
  }

  /** The sentence of something an agent waits on: what the engine says of it, or the question itself. */
  private waitingText(w: Waiting) {
    return w.kind === "question" ? (w.question ?? "") : w.said ? t(w.said.text, w.said.vars) : t("The assistant asks to run {operation}.", { operation: w.operation ?? "" });
  }
  /**
   * Read what agents wait on, in every project, and say it in the status bar.
   * An ask or question just put (`waitingPut`) is also said in a notice, unless
   * the person has its conversation in front of them. Events come in bursts:
   * a read overtaken by a later one leaves the notice to it.
   */
  private async refreshWaiting() {
    const el = this.waitingEl;
    if (!el) return;
    const turn = ++this.waitingTurn;
    const list = await this.link.call<Waiting[]>("assistant.waiting", {}).catch(() => null);
    if (turn !== this.waitingTurn) return;
    this.waiting = list ?? [];
    // The sidebar's mark for the project follows the same list: it is read again when the list changed.
    const key = this.waiting.map((w) => w.id).join(" ");
    if (key !== this.waitingKey) {
      this.waitingKey = key;
      for (const leaf of this.app.workspace.getLeavesOfType(PROJECTS_VIEW)) if (leaf.view instanceof ProjectsView) void leaf.view.refresh();
    }
    el.empty();
    el.toggleClass("is-hidden", !this.waiting.length);
    if (this.waiting.length) {
      setIcon(el.createSpan({ cls: "scholay-waiting-icon" }), "shield-question");
      el.createSpan({ text: t("{count} waiting for you", { count: this.waiting.length }) });
      el.setAttr("aria-label", this.waitingText(this.waiting[0]));
    }
    if (!list) return;
    const view = this.app.workspace.getLeavesOfType(ASSISTANT_VIEW)[0]?.view;
    for (const id of [...this.waitingPut]) {
      this.waitingPut.delete(id);
      const put = this.waiting.find((w) => w.id === id);
      if (!put || (view instanceof AssistantView && view.isShowing(put.conversationId))) continue;
      const notice = new Notice(t("The assistant waits for your answer: {what}", { what: this.waitingText(put) }), 10_000);
      notice.noticeEl.addClass("mod-clickable");
      notice.noticeEl.onclick = () => void this.goToWaiting(put.id);
    }
  }
  /** Open the Assistant on something an agent waits on (the oldest, unless one is named), entering its project first. */
  async goToWaiting(id?: string) {
    await this.refreshWaiting();
    const w = (id && this.waiting.find((x) => x.id === id)) || this.waiting[0];
    if (!w) return void new Notice(t("Nothing waits for you"));
    try {
      if ((await this.project()) !== w.projectId) await this.enterProject(w.projectId, false);
      await this.showAssistant();
      const view = this.app.workspace.getLeavesOfType(ASSISTANT_VIEW)[0]?.view;
      if (view instanceof AssistantView) await view.showWaiting(w.conversationId, w.id);
    } catch (e) {
      new Notice(tError(e), 8000);
    }
  }

  /** The assistant: the right sidebar's page, alone (design, 4). */
  async showAssistant(reveal = true) {
    const ws = this.app.workspace;
    for (const leaf of ws.getLeavesOfType(ASSISTANT_VIEW)) if (leaf.getRoot() !== ws.rightSplit) leaf.detach();
    let leaf: WorkspaceLeaf | null = ws.getLeavesOfType(ASSISTANT_VIEW)[0] ?? null;
    if (!leaf) {
      leaf = ws.getRightLeaf(false);
      if (!leaf) return;
      await leaf.setViewState({ type: ASSISTANT_VIEW, active: reveal });
    }
    if (reveal) await ws.revealLeaf(leaf);
  }

  /**
   * A source in the main area, in its own tab, at a page: its edition, or its
   * original where it has none (the edition view says so and switches). The
   * tab already showing it is brought forward.
   */
  async openSource(assetId: string, page = 1, mode: "original" | "edition" = "edition") {
    const ws = this.app.workspace;
    const open = [...ws.getLeavesOfType(SOURCE_VIEW), ...ws.getLeavesOfType(EDITION_VIEW)].find((l) => (l.view as any).getState?.().assetId === assetId);
    const leaf = open ?? this.newTab();
    await leaf.setViewState({ type: mode === "edition" ? EDITION_VIEW : SOURCE_VIEW, active: true, state: { assetId, page } });
    await this.bringForward(leaf);
  }

  /** A source's record, to read and complete. */
  async openRecord(itemId: string) {
    try {
      const snapshot = await this.link.call<any>("library.snapshot");
      const item = snapshot.items.find((i: any) => i.id === itemId);
      if (!item) return void new Notice(t("There is no such record"));
      const { RecordModal } = await import("./views/record.ts");
      new RecordModal(this.app, this.link, item, snapshot, await this.project(), () => this.refreshViews()).open();
    } catch (e) {
      new Notice(tError(e));
    }
  }

  /** Open the page a citation points to. */
  async openCited(key: string, locator: string) {
    try {
      const r = await this.link.call<any>("citations.at", { projectId: await this.project(), key, locator });
      const c = r.citation;
      if (c.status === "no-record") return void new Notice(t("No record has the key @{key}", { key }));
      if (!c.assetId) return void new Notice(t("The record has no file to open"));
      await this.openSource(c.assetId, c.pdfPage ?? 1);
    } catch (e) {
      new Notice(tError(e));
    }
  }

  /** The research token, where Obsidian keeps secrets; for this session only where it has no such place. */
  private sessionToken = "";
  researchToken() {
    const store = (this.app as any).secretStorage;
    return (store?.getSecret?.("scholay-research-token") as string | null | undefined) || this.sessionToken;
  }
  setResearchToken(token: string) {
    this.sessionToken = token;
    const store = (this.app as any).secretStorage;
    store?.setSecret?.("scholay-research-token", token);
    return !!store?.setSecret;
  }

  async saveSettings() {
    await this.saveData(this.settings);
    this.link.close();
  }
}

class ScholaySettings extends PluginSettingTab {
  constructor(
    app: App,
    private readonly plugin: ScholayPlugin,
  ) {
    super(app, plugin);
  }
  override display() {
    const { containerEl: el } = this;
    el.empty();
    new Setting(el)
      .setName(t("Node"))
      .setDesc(t("The Node program that runs the engine. Empty: found automatically ({found}).", { found: findNode("") }))
      .addText((x) =>
        x.setValue(this.plugin.settings.nodePath).onChange(async (v) => {
          this.plugin.settings.nodePath = v.trim();
          await this.plugin.saveSettings();
        }),
      );
    new Setting(el)
      .setName(t("Data folder"))
      .setDesc(t("Where the engine keeps its database. Changing it starts another engine."))
      .addText((x) =>
        x.setValue(this.plugin.settings.dataDir).onChange(async (v) => {
          this.plugin.settings.dataDir = v.trim();
          await this.plugin.saveSettings();
        }),
      );
    void this.agents(el.createDiv());
    void this.guides(el.createDiv());
    void this.online(el.createDiv());
    void this.connections(el.createDiv());
    void this.tools(el.createDiv());
    const info = new Setting(el).setName(t("Engine")).setDesc(t("Not connected"));
    void this.plugin.link
      .call("engine.info")
      // Braces matter: since Obsidian 1.15 a Setting has a then(), so returning one from a promise callback never settles.
      .then((i) => {
        info.setDesc(t("Version {version}, schema {schema}. Library folder: {root}", { version: i.version, schema: i.schema, root: i.libraryRoot }));
      })
      .catch((e) => {
        info.setDesc(tError(e));
      });
  }

  /** What connected to the engine as the interface does: Obsidian's windows, and anything else that read the engine token. */
  private async connections(el: HTMLElement) {
    el.empty();
    new Setting(el)
      .setName(t("Connections to the engine"))
      .setDesc(
        t(
          "The engine's token is a file in Scholay's data folder, so a program running as you (an agent's shell command included) can read it and call the engine as Obsidian does, without being asked. Scholay cannot prevent that; it records each such connection here, with the name the program gave itself and what it changed. The same program could also change the data folder's files directly, which nothing records.",
        ),
      )
      .setHeading();
    type Row = { id: string; name: string; openedAt: number; closedAt?: number; calls: number; changes: Record<string, number> };
    const rows = await this.plugin.link.call<Row[]>("engine.connections", {}).catch(() => [] as Row[]);
    const at = (n: number) => new Date(n).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
    const others = rows.filter((r) => r.name !== "obsidian");
    const row = (into: HTMLElement, r: Row) => {
      const changed = Object.entries(r.changes).map(([name, n]) => (n > 1 ? `${name} × ${n}` : name)).join(", ");
      new Setting(into)
        .setName(r.name === "obsidian" ? t("Obsidian") : r.name)
        .setDesc(
          `${r.closedAt ? t("{from} to {to}", { from: at(r.openedAt), to: at(r.closedAt) }) : t("Open since {from}", { from: at(r.openedAt) })} · ${t("{n} calls", { n: r.calls })}` +
            (changed ? ` · ${t("changed through: {operations}", { operations: changed })}` : ""),
        )
        .settingEl.toggleClass("scholay-connection-other", r.name !== "obsidian");
    };
    if (!others.length) new Setting(el).setDesc(t("Nothing but Obsidian has connected among the last {n} connections.", { n: rows.length }));
    for (const r of others.slice(0, 20)) row(el, r);
    const own = rows.filter((r) => r.name === "obsidian");
    if (own.length) {
      const more = el.createEl("details");
      more.createEl("summary", { text: t("Obsidian's own connections ({n})", { n: own.length }) });
      const inner = more.createDiv();
      for (const r of own.slice(0, 20)) row(inner, r);
    }
  }

  /** Offline mode and the research sign-in: what goes to the network, and with whose name. */
  private async online(el: HTMLElement) {
    el.empty();
    new Setting(el).setName(t("Network")).setHeading();
    const link = this.plugin.link;
    const info = await link.call<{ offline: boolean }>("engine.info", {}).catch(() => ({ offline: false }));
    new Setting(el)
      .setName(t("Offline"))
      .setDesc(t("Nothing is asked of the network and no turn is sent to an agent. Reading, writing and builds on this computer go on. Nothing is sent again when you go back online."))
      .addToggle((x) =>
        x.setValue(info.offline).onChange(async (v) => {
          try {
            await link.call("engine.setOffline", { offline: v });
          } catch (e) {
            new Notice(tError(e));
          }
          void this.online(el);
        }),
      );
    const status = await link.call<{ signedIn: boolean }>("catalogues.status", {}).catch(() => ({ signedIn: false }));
    const draft = { email: "", password: "", token: "" };
    const row = new Setting(el)
      .setName(t("Research sign-in"))
      .setDesc(
        status.signedIn
          ? t("Signed in to Scholay's research data service. This is Scholay's own sign-in, apart from any agent's.")
          : t("Scholay's online catalogues answer most questions without it. Sign in for what needs it; the password is sent to Scholay once and not kept, and the token is kept by Obsidian."),
      );
    if (status.signedIn)
      row.addButton((b) =>
        b.setButtonText(t("Sign out")).onClick(async () => {
          await link.call("catalogues.signOut", {}).catch(() => undefined);
          this.plugin.setResearchToken("");
          void this.online(el);
        }),
      );
    else {
      row.addText((x) => x.setPlaceholder(t("Email")).onChange((v) => (draft.email = v)));
      row.addText((x) => {
        x.inputEl.type = "password";
        x.setPlaceholder(t("Password")).onChange((v) => (draft.password = v));
      });
      row.addButton((b) =>
        b.setButtonText(t("Sign in")).onClick(async () => {
          try {
            const r = await link.call<{ token: string }>("catalogues.signIn", { email: draft.email.trim(), password: draft.password });
            if (!this.plugin.setResearchToken(r.token)) new Notice(t("Signed in for this session; this Obsidian has no place to keep the token."));
          } catch (e) {
            new Notice(tError(e), 8000);
          }
          void this.online(el);
        }),
      );
      new Setting(el)
        .setName(t("Or a data access token"))
        .setDesc(t("From the Scholay website, when signing in needs a verification code or a human check."))
        .addText((x) => {
          x.inputEl.type = "password";
          x.onChange((v) => (draft.token = v));
        })
        .addButton((b) =>
          b.setButtonText(t("Use")).onClick(async () => {
            if (!draft.token.trim()) return;
            await link.call("catalogues.useToken", { token: draft.token.trim() }).catch((e) => new Notice(tError(e)));
            this.plugin.setResearchToken(draft.token.trim());
            void this.online(el);
          }),
        );
    }
  }

  /** The programs Scholay uses and does not ship: what is there, and how what is missing is installed. */
  private async tools(el: HTMLElement) {
    el.empty();
    new Setting(el).setName(t("Tools")).setHeading();
    const link = this.plugin.link;
    let tools: any[] = [];
    try {
      tools = await link.call<any[]>("tools.status", {});
    } catch (e) {
      el.createEl("p", { cls: "scholay-error", text: tError(e) });
      return;
    }
    for (const tool of tools) {
      const row = new Setting(el).setName(tool.id).setDesc([t(tool.purpose), tool.found ? t("Found: {path}", { path: tool.found }) : t("Not found"), tool.detail ? t(tool.detail, tool.vars) : ""].filter(Boolean).join(" · "));
      if (tool.found && tool.install !== "scholay") continue;
      if (tool.install === "manual") {
        if (tool.command) row.descEl.createDiv({ cls: "scholay-meta", text: t("Install it yourself: {command}", { command: tool.command ?? "" }) });
        continue;
      }
      row.addButton((b) =>
        b.setButtonText(tool.found ? t("Install again") : t("Install…")).onClick(async () => {
          b.setDisabled(true);
          b.setButtonText(t("Installing…"));
          try {
            await link.call("tools.install", { id: tool.id });
            new Notice(t("Installed: {name}", { name: tool.id }));
          } catch (e) {
            new Notice(tError(e), 10000);
          }
          void this.tools(el);
        }),
      );
    }
  }

  /**
   * Guides: what an assistant can read. Scholay's own skills and the inherited
   * domain guides are listed; a skill of the person's is installed from a file
   * of this project into Scholay's data folder and enabled per project.
   */
  private async guides(el: HTMLElement) {
    el.empty();
    new Setting(el).setName(t("Guides")).setHeading();
    el.createEl("p", {
      cls: "setting-item-description",
      text: t("What an assistant can read through its guide tool. A skill you install is copied into Scholay's data folder, never into an agent's own folders, and is used only in the projects where you enable it."),
    });
    const link = this.plugin.link;
    const projectId = await this.plugin.project();
    let all: any[] = [];
    try {
      all = await link.call<any[]>("guides.list", projectId ? { projectId } : {});
    } catch (e) {
      el.createEl("p", { cls: "scholay-error", text: tError(e) });
      return;
    }
    const own = all.filter((g) => g.kind === "skill");
    const inherited = all.filter((g) => g.kind === "guide");
    const built = new Setting(el).setName(t("Scholay's skills")).setDesc(t("{count} entry skills, one per task, and the format policy every turn carries.", { count: own.length }));
    const list = built.descEl.createEl("details");
    list.createEl("summary", { text: t("Show them") });
    for (const g of own) list.createDiv({ cls: "scholay-meta", text: `${g.name} — ${g.description}` });
    const sets = new Map<string, number>();
    for (const g of inherited) sets.set(g.set, (sets.get(g.set) ?? 0) + 1);
    new Setting(el)
      .setName(t("Inherited domain guides"))
      .setDesc(
        t("{count} reference documents from the earlier product, in {sets}. They are served as reference: tool names and paths in them are not instructions.", {
          count: inherited.length,
          sets: [...sets].map(([k, n]) => `${k} (${n})`).join(", "),
        }),
      );
    for (const g of all.filter((x) => x.kind === "installed")) {
      const row = new Setting(el).setName(g.name).setDesc(g.description);
      if (projectId)
        row.addToggle((x) =>
          x
            .setTooltip(t("Enabled in this project"))
            .setValue(!!g.enabled)
            .onChange(async (v) => {
              await link.call("guides.enable", { projectId, id: g.id, enabled: v }).catch((e) => new Notice(tError(e)));
            }),
        );
      row.addExtraButton((b) =>
        b
          .setIcon("trash")
          .setTooltip(t("Remove"))
          .onClick(async () => {
            await link.call("guides.remove", { id: g.id }).catch((e) => new Notice(tError(e)));
            void this.guides(el);
          }),
      );
    }
    if (projectId)
      new Setting(el)
        .setName(t("Install a skill from this project"))
        .setDesc(t("Choose the skill's SKILL.md; the files beside it come with it. It is installed disabled."))
        .addButton((b) =>
          b.setButtonText(t("Choose…")).onClick(() =>
            new SkillPicker(this.app, async (file) => {
              try {
                const g = await link.call<any>("guides.install", { projectId, path: projectPathOf(file.path) ?? file.path });
                new Notice(t("Installed {name}. Enable it for this project to use it.", { name: g.name }));
              } catch (e) {
                new Notice(tError(e), 8000);
              }
              void this.guides(el);
            }).open(),
          ),
        );
  }

  /** Agents: how each is started, the mode Scholay sets, and a check that it answers. Scholay stores no sign-in. */
  private async agents(el: HTMLElement) {
    el.empty();
    new Setting(el).setName(t("Agents")).setHeading();
    el.createEl("p", {
      cls: "setting-item-description",
      text: t("Any agent that speaks the Agent Client Protocol. Sign in with the agent itself; Scholay stores no sign-in and does not read the agent's credentials."),
    });
    const link = this.plugin.link;
    let agents: any[] = [];
    try {
      agents = await link.call<any[]>("assistant.agents", {});
    } catch (e) {
      el.createEl("p", { cls: "scholay-error", text: tError(e) });
      return;
    }
    for (const a of agents) {
      const row = new Setting(el)
        .setName(a.name)
        .setDesc([`${a.command} ${a.args.join(" ")}`.trim(), a.askingMode ? t("Mode set by Scholay: {mode}", { mode: a.askingMode }) : t("No mode is set; the gate is the only check")].join(" · "));
      if (a.recommended) row.descEl.createDiv({ cls: "scholay-meta", text: t(a.recommended) });
      if (a.install) row.descEl.createDiv({ cls: "scholay-meta", text: t("Installed with: {command}", { command: a.install }) });
      const status = row.descEl.createDiv({ cls: "scholay-meta" });
      row.addButton((b) =>
        b.setButtonText(t("Check")).onClick(async () => {
          status.setText(t("Starting the agent…"));
          const r = await link.call<any>("assistant.agentStatus", { id: a.id }).catch((e) => ({ ok: false, error: tError(e) }));
          status.setText(
            r.ok
              ? t("Answers: {name} {version}", { name: r.info?.agentInfo?.title ?? r.info?.agentInfo?.name ?? a.name, version: r.info?.agentInfo?.version ?? "" })
              : t("Does not answer: {error}", { error: `${r.error}${r.stderr ? ` — ${r.stderr}` : ""}` }),
          );
        }),
      );
      row.addExtraButton((b) =>
        b
          .setIcon("trash")
          .setTooltip(t("Remove"))
          .onClick(async () => {
            await link.call("assistant.removeAgent", { id: a.id }).catch((e) => new Notice(tError(e)));
            void this.agents(el);
          }),
      );
    }
    const draft = { id: "", name: "", command: "", args: "", askingMode: "" };
    const add = new Setting(el).setName(t("Add an agent")).setDesc(t("Name, command, arguments, and the agent's own mode in which its writes ask first, if it has one."));
    // Its four fields in two columns under the description, the button after them: in one row they ran past the card.
    add.settingEl.addClass("scholay-agent-add");
    add.addText((x) => x.setPlaceholder(t("Name")).onChange((v) => (draft.name = v)));
    add.addText((x) => x.setPlaceholder(t("Command")).onChange((v) => (draft.command = v)));
    add.addText((x) => x.setPlaceholder(t("Arguments")).onChange((v) => (draft.args = v)));
    add.addText((x) => x.setPlaceholder(t("Asking mode")).onChange((v) => (draft.askingMode = v)));
    add.addButton((b) =>
      b.setButtonText(t("Add")).onClick(async () => {
        const id = draft.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "agent";
        try {
          await link.call("assistant.saveAgent", {
            id,
            name: draft.name.trim() || id,
            command: draft.command.trim(),
            args: draft.args.split(/\s+/).filter(Boolean),
            ...(draft.askingMode.trim() ? { askingMode: draft.askingMode.trim() } : {}),
          });
          void this.agents(el);
        } catch (e) {
          new Notice(tError(e));
        }
      }),
    );
    const projectId = await this.plugin.project();
    if (projectId) {
      const own = await link.call<{ allowed: boolean }>("assistant.fullAccess", { projectId }).catch(() => ({ allowed: false }));
      new Setting(el)
        .setName(t("Allow full access in this project"))
        .setDesc(
          t(
            "Off: the scope Full access is not offered, and a tool of the agent's own (a shell command) is put to you each time. On: a turn or an outside session may be given Full access; it then asks you nothing but a delivery, runs the agent's own tools, and applies its changes when it ends. Every change to the manuscript is still a version you can go back to. A file Scholay does not watch (a figure, a note, a dataset) that a command deletes or overwrites cannot be brought back. An agent that runs commands runs them as you: it can reach Scholay's data folder and its engine too. Scholay records connections to the engine (below) but cannot prevent them.",
          ),
        )
        .addToggle((x) =>
          x.setValue(own.allowed).onChange(async (v) => {
            await link.call("assistant.setFullAccess", { projectId, allowed: v }).catch((e) => new Notice(tError(e)));
            // The Assistant offers or withdraws the scope at once.
            for (const leaf of this.app.workspace.getLeavesOfType("scholay-assistant")) void (leaf.view as { refresh?: () => Promise<void> }).refresh?.();
          }),
        );
    }
  }
}

/** Choose a SKILL.md of this vault. */
class SkillPicker extends FuzzySuggestModal<TFile> {
  constructor(
    app: App,
    private readonly chosen: (file: TFile) => void,
  ) {
    super(app);
    this.setPlaceholder(t("A SKILL.md of this project"));
  }
  getItems() {
    return this.app.vault.getFiles().filter((f) => f.name === "SKILL.md" && projectPathOf(f.path) !== null);
  }
  getItemText(f: TFile) {
    return f.path;
  }
  onChooseItem(f: TFile) {
    this.chosen(f);
  }
}

/** A new part's title, and its role where the manuscript's genre offers several. */
function askPart(app: App, roles: string[]): Promise<{ title: string; role: string } | null> {
  return new Promise((resolve) => {
    const v = { title: "", role: roles[0] ?? "chapter" };
    let done = false;
    const finish = (m: Modal) => {
      if (!v.title.trim()) return;
      done = true;
      resolve({ title: v.title.trim(), role: v.role });
      m.close();
    };
    const modal = new (class extends Modal {
      override onOpen() {
        const several = roles.length > 1;
        this.setTitle(several ? t("New part") : t("New chapter"));
        if (several)
          new Setting(this.contentEl).setName(t("Kind of part")).addDropdown((d) => {
            for (const r of roles) d.addOption(r, partRoleNames[r] ? t(partRoleNames[r]) : r);
            d.setValue(v.role).onChange((x) => (v.role = x));
          });
        new Setting(this.contentEl).setName(several ? t("Title") : t("Chapter title")).addText((x) => {
          x.onChange((s) => (v.title = s));
          window.setTimeout(() => x.inputEl.focus(), 0);
          x.inputEl.addEventListener("keydown", (ev) => {
            if (ev.key === "Enter") finish(this);
          });
        });
        new Setting(this.contentEl).addButton((b) => b.setButtonText(t("Add")).setCta().onClick(() => finish(this)));
      }
      override onClose() {
        if (!done) resolve(null);
        this.contentEl.empty();
      }
    })(app);
    modal.open();
  });
}
