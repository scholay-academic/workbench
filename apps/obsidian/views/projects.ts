import { ItemView, Menu, Modal, Notice, Setting, getIconIds, getLanguage, setIcon, type App, type WorkspaceLeaf } from "obsidian";
import type { EngineLink } from "../engine-link.ts";
import { t, tc, tError } from "../i18n.ts";
import type { ProjectRow } from "../current-project.ts";
import { relativeInside } from "../../../packages/core/vault-paths.ts";
import { partRoleNames } from "../../../packages/core/genres.ts";
import { addOccasion, kindLabel } from "./progress.ts";
import { AmendmentsModal, PatentChecksModal } from "./patent.ts";

export const PROJECTS_VIEW = "scholay-projects";

/** The pages a project's entry points open in the main area. */
export type PageKind = "whole" | "versions" | "comments" | "citations" | "data" | "output" | "progress";

/**
 * A new project, from the Projects page or the command: its name, genre and kind asked, and in a workbench vault
 * made in the vault's Projects folder and entered.
 */
export async function newProject(app: App, link: EngineLink, host: ProjectHost) {
  const asked = await new NewProjectModal(app).ask();
  if (!asked) return;
  try {
    const folder = host.projectFolder(asked.name);
    const p = await link.call<{ id: string }>("projects.create", { name: asked.name, genre: asked.genre, ...(asked.kind ? { kind: asked.kind } : {}), ...(folder ? { folder } : {}) });
    if (folder) await host.enterProject(p.id);
    else await link.call("projects.open", { projectId: p.id });
  } catch (e) {
    new Notice(tError(e));
  }
}

/** What the Project page needs of the plugin: which vault this is, the current project, and the pages it opens. */
export type ProjectHost = {
  workbench: boolean;
  project(): Promise<string | null>;
  enterProject(projectId: string): Promise<void>;
  /** Open the Assistant on the oldest thing an agent waits on, in whichever project it is. */
  goToWaiting(): Promise<void>;
  leaveProject(): Promise<void>;
  projectFolder(name: string): string | undefined;
  currentProject(): string | null;
  vaultRoot(): string;
  openPage(kind: PageKind, state?: Record<string, unknown>): Promise<void>;
  openChapter(path: string): Promise<void>;
  newChapter(): Promise<void>;
  /** A new part of a manuscript, of one of these roles (the first when only one). */
  newPart(manuscriptId: string, roles: string[]): Promise<void>;
  /** A file of the project opened where it can be: a Markdown file in its tab, another in the system's application. */
  openFile(path: string): Promise<void>;
  openLibrary(): Promise<void>;
  /** What the tab in front is, as an entry point names it: a page kind, or `chapter:<path>`. */
  activeKey(): string | null;
};

type Kind = "thesis" | "paper" | "analysis";
type Genre = "thesis" | "paper" | "patent" | "general";
type Card = ProjectRow & {
  kind?: Kind;
  genre?: Genre | null;
  title: string | null;
  lastChangedAt: number | null;
  cited: number | null;
  missing: number | null;
  datasets: number | null;
  versions: number | null;
  proposals: number | null;
};
type Part = { path: string; role: string; title: string; words: number; missing: boolean; changed: boolean; obsidian: number };
type ManuscriptRow = {
  id: string;
  role: "main" | "companion";
  format: "markdown" | "latex" | "file";
  title: string;
  file: string;
  missing: boolean;
  outdated: { versions: number; since: number } | null;
  ordered: boolean;
  roles: string[];
  words: number;
  parts: Part[];
};
type PurposeRow = { id: string; name: string; formats: string[]; latest: { status: string; at: number; olderThanText: boolean; delivery?: string } | null };
type OccasionRow = { id: string; kind: string; title: string; date: string; deadline?: string; delivered: number; cameBack: number; todos: { open: number; total: number } };
type PatentRow = {
  kind: "invention" | "utility" | "design" | null;
  claims: number;
  independent: number;
  numerals: number;
  views: number;
  problems: { check: string; part: string; line: number; message: string }[];
  filed: { id: string; title: string; at: number } | null;
  amendments: { changed: number; certain: number; judge: number } | null;
  error: string | null;
};
type Summary = Card & {
  genre: Genre;
  patent: PatentRow | null;
  words: number;
  chapters: { path: string; title: string; words: number; missing: boolean; changed: boolean }[];
  manuscripts: ManuscriptRow[];
  wholeText: boolean;
  obsidian: number;
  staleProposals: number;
  comments: { total: number; open: number };
  purposes: PurposeRow[];
  purposesError: string | null;
  deliveries: { count: number; last: { title: string; at: number } | null; published: number; pendingReleases: number };
  occasions: OccasionRow[];
  next: (OccasionRow & { due: string; days: number }) | null;
  held: number;
  /** Asks and questions an agent waits on in this project. */
  waiting?: number;
  job: string | null;
};
type Task = { id: string; kind: string; state: string; progress?: { done: number; total: number }; params?: { assetId?: string } };

const kinds: { kind: Kind; icon: string[]; label: string }[] = [
  { kind: "thesis", icon: ["graduation-cap"], label: /*i18n*/ "Thesis" },
  { kind: "paper", icon: ["file-text"], label: /*i18n*/ "Paper" },
  { kind: "analysis", icon: ["chart-column", "bar-chart-3", "bar-chart-2"], label: /*i18n*/ "Analysis" },
];
/** The first of some icon names this Obsidian has. */
const icon = (names: string[]) => names.find((n) => getIconIds().includes(n) || getIconIds().includes(`lucide-${n}`)) ?? names[0];
const genreIcons: Record<string, string[]> = { patent: ["scroll-text", "file-badge", "file-text"], general: ["folder", "folder-open"] };
const patentKinds: [string, string][] = [
  ["invention", /*i18n*/ "Invention"],
  ["utility", /*i18n*/ "Utility model"],
  ["design", /*i18n*/ "Design"],
];
const genreNames: Record<Genre, string> = { thesis: /*i18n*/ "Thesis", paper: /*i18n*/ "Paper", patent: /*i18n*/ "Patent", general: /*i18n*/ "General" };
/** How a project shows its kind: a patent or a general project by its genre, the others by the kind chosen on its card. */
const kindOf = (p: { kind?: Kind; genre?: Genre | null }) =>
  p.genre === "patent" || (p.genre === "general" && !p.kind)
    ? { kind: p.genre, icon: genreIcons[p.genre], label: genreNames[p.genre] }
    : kinds.find((k) => k.kind === (p.kind ?? "paper"))!;
/** A part's role as the interface names it. */
const roleName = (role: string) => (partRoleNames[role] ? t(partRoleNames[role]) : role);
const formatMark = (f: string) => (f === "pdf" ? "PDF" : f === "word" ? "Word" : f === "html" ? "HTML" : f === "ppt" ? t("Slides") : f === "filing" ? "ZIP" : f);
export const formatIcon = (formats: string[]) => (formats.includes("filing") ? "package" : formats.includes("ppt") ? "presentation" : formats.includes("html") ? "globe" : formats.includes("word") && !formats.includes("pdf") ? "file-pen-line" : "file-text");

/**
 * A project picked in the switcher, as its card already tells it: its name,
 * kind and counts; what only its summary knows (manuscripts and parts, words,
 * purposes, occasions) waits, and the page shows it as not yet read.
 */
function pending(card: Card): Summary & { pending: true } {
  return {
    ...card,
    genre: card.genre ?? "general",
    patent: null,
    words: 0,
    chapters: [],
    manuscripts: [],
    wholeText: false,
    obsidian: 0,
    staleProposals: 0,
    comments: { total: 0, open: 0 },
    purposes: [],
    purposesError: null,
    deliveries: { count: 0, last: null, published: 0, pendingReleases: 0 },
    occasions: [],
    next: null,
    held: 0,
    job: null,
    pending: true,
  };
}

/** A date as the page shows it: the time today, the day this year, the full date before. */
export function when(at: number) {
  const d = new Date(at), now = new Date();
  const two = (n: number) => String(n).padStart(2, "0");
  if (d.toDateString() === now.toDateString()) return `${two(d.getHours())}:${two(d.getMinutes())}`;
  if (d.getFullYear() === now.getFullYear()) return `${two(d.getMonth() + 1)}-${two(d.getDate())}`;
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

/** Words as the page shows them: short, in the interface's own way of counting (106K, 10.6万). */
function words(n: number) {
  const lang = (getLanguage?.() ?? "en").toLowerCase();
  const count = n >= 10000 ? new Intl.NumberFormat(lang, { notation: "compact", maximumFractionDigits: 1 }).format(n) : n.toLocaleString(lang);
  return t("{count} words", { count });
}

/**
 * The left sidebar's Project page (design, 4). Before a project is entered:
 * every project's card, the way in. Inside a project: the project with its
 * switcher, and its entry points in three groups, each with a number beside it:
 * grey for its size, orange for what asks for its owner. An entry point opens
 * its page in the main area, or brings its tab forward; the entry of the tab in
 * front is marked. Running tasks sit at the bottom.
 */
export class ProjectsView extends ItemView {
  private off: (() => void) | null = null;
  private timer: number | null = null;
  private turn = 0;
  /** Which manuscripts show their parts: the main one unless closed, a companion when opened. */
  private unfolded = new Map<string, boolean>();
  private switcherOpen = false;
  /** What was last read from the engine: the page is drawn again from it when only its own state changes (the switcher, the chapters). */
  private last: { summary: Summary | null; cards: Card[]; tasks: Task[] } | null = null;
  /** A project picked in the switcher, shown at once from its card until its summary arrives. */
  private picked: Card | null = null;
  /** A read in flight, and whether another was asked for while it ran: asked together, they are read once more, not once each. */
  private reading: Promise<void> | null = null;
  private again = false;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly link: EngineLink,
    private readonly host: ProjectHost,
  ) {
    super(leaf);
  }
  getViewType() {
    return PROJECTS_VIEW;
  }
  getDisplayText() {
    return t("Project");
  }
  override getIcon() {
    return "folders";
  }

  override async onOpen() {
    this.contentEl.addClass("scholay-projects");
    this.off = this.link.onEvent((e) => {
      if (["projects/changed", "library/changed", "manuscript/changed", "outputs/changed", "project/changed", "tasks/changed", "sources/changed"].includes(e?.type)) this.schedule();
    });
    await this.refresh();
  }
  override async onClose() {
    this.off?.();
    if (this.timer) window.clearTimeout(this.timer);
  }
  private schedule() {
    if (this.timer) window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.refresh(), 300);
  }

  /** The entry of the tab in front is marked, when the plugin says the tab in front changed; nothing is asked of the engine for it. */
  mark() {
    const key = this.host.activeKey();
    for (const el of Array.from(this.contentEl.querySelectorAll<HTMLElement>("[data-entry]"))) el.toggleClass("is-active", el.dataset.entry === key);
  }

  /** The page read again from the engine; asks that come while a read runs are taken together into one more read. */
  refresh(): Promise<void> {
    if (this.reading) {
      this.again = true;
      return this.reading;
    }
    this.reading = (async () => {
      do {
        this.again = false;
        await this.read();
      } while (this.again);
    })().finally(() => (this.reading = null));
    return this.reading;
  }

  private async read() {
    const turn = ++this.turn;
    const current = () => turn === this.turn;
    const projectId = this.host.workbench ? this.host.currentProject() : await this.host.project();
    let cards: Card[] = [];
    let summary: Summary | null = null;
    let tasks: Task[] = [];
    try {
      cards = await this.link.call<Card[]>("projects.cards");
      if (projectId && cards.some((c) => c.id === projectId && c.state !== "archive")) {
        [summary, tasks] = await Promise.all([
          this.link.call<Summary>("project.summary", { projectId }),
          this.link.call<Task[]>("tasks.list", {}).then((all) => all.filter((x) => x.state === "queued" || x.state === "running")).catch(() => []),
        ]);
      }
    } catch (e) {
      if (current()) this.renderDown(tError(e));
      return;
    }
    if (!current()) return;
    // A summary of another project than the one picked is not shown over it.
    if (this.picked && summary?.id !== this.picked.id) return;
    this.picked = null;
    this.last = { summary, cards, tasks };
    this.draw();
  }

  /**
   * The page drawn from what was last read, built apart and put in place in
   * one step, so that it is never seen half built or empty.
   */
  private draw() {
    if (!this.last) return;
    const { cards, tasks } = this.last;
    const summary = this.picked ? pending(this.picked) : this.last.summary;
    const root = this.contentEl;
    const next = createDiv();
    if (summary) this.renderProject(next, summary, cards, tasks);
    else this.renderCards(next, cards);
    root.removeClass("is-down");
    root.toggleClass("is-pending", !!this.picked);
    root.replaceChildren(...Array.from(next.childNodes));
    this.mark();
  }

  // ── Without the engine ───────────────────────────────────────────────

  /** The page says what cannot be read now and keeps what it showed, greyed out. */
  private renderDown(reason: string) {
    const root = this.contentEl;
    const last = root.querySelector(".scholay-project-nav, .scholay-project-cards");
    const box = createDiv({ cls: "scholay-down" });
    const title = box.createDiv({ cls: "scholay-down-title" });
    setIcon(title.createSpan(), "plug-zap");
    title.createSpan({ text: t("Scholay's engine cannot be reached") });
    box.createDiv({ text: t("Projects, sources and versions cannot be read now. The files in Obsidian can still be edited as usual.") });
    box.createDiv({ cls: "scholay-meta", text: reason });
    const again = box.createEl("button", { text: t("Connect again") });
    again.onclick = () => void this.refresh();
    root.empty();
    root.addClass("is-down");
    root.appendChild(box);
    if (last) {
      last.addClass("is-stale");
      root.appendChild(last);
    }
  }

  // ── Before a project is entered: every project's card ────────────────

  private renderCards(root: HTMLElement, projects: Card[]) {
    const wrap = root.createDiv({ cls: "scholay-project-cards" });
    const bar = wrap.createDiv({ cls: "scholay-projects-head" });
    setIcon(bar.createSpan({ cls: "scholay-projects-head-icon" }), "folders");
    bar.createSpan({ cls: "scholay-projects-head-title", text: t("Projects") });
    const create = bar.createEl("button", { cls: "scholay-projects-new" });
    setIcon(create.createSpan(), "plus");
    create.createSpan({ text: t("New") });
    create.onclick = () => void this.newProject();
    if (!projects.length) {
      wrap.createEl("p", { cls: "scholay-empty", text: t("No projects yet.") });
      return;
    }
    const vaultRoot = this.host.vaultRoot();
    const inVault = (p: ProjectRow) => this.host.workbench && p.state !== "archive" && relativeInside(vaultRoot, p.root) !== null;
    const order = (p: Card) => (p.hidden ? 1 : 0);
    for (const p of [...projects].sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name))) this.card(wrap, p, inVault(p));
  }

  private newProject() {
    return newProject(this.app, this.link, this.host);
  }

  private card(root: HTMLElement, p: Card, here: boolean) {
    const card = root.createDiv({ cls: "scholay-project-card" + (p.hidden ? " is-removed" : "") + (here ? " is-clickable" : "") });
    const kind = kindOf(p);
    setIcon(card.createDiv({ cls: "scholay-project-kind", attr: { "aria-label": t(kind.label) } }), icon(p.state === "archive" ? ["archive"] : kind.icon));
    const body = card.createDiv({ cls: "scholay-project-body" });
    const top = body.createDiv({ cls: "scholay-project-top" });
    top.createDiv({ cls: "scholay-project-name", text: p.name });
    if (p.hidden) top.createSpan({ cls: "scholay-project-chip is-muted", text: t("Hidden") });
    const more = top.createEl("button", { cls: "clickable-icon scholay-project-more", attr: { "aria-label": t("More") } });
    setIcon(more, "more-horizontal");
    more.onclick = (ev) => {
      ev.stopPropagation();
      this.menu(p).showAtMouseEvent(ev);
    };
    card.oncontextmenu = (ev) => {
      ev.preventDefault();
      this.menu(p).showAtMouseEvent(ev);
    };
    // The manuscript's title says something only when it is not the project's name.
    if (p.title && p.title.trim() !== p.name.trim()) body.createDiv({ cls: "scholay-project-title", text: p.title });

    if (p.state === "archive") {
      body.createDiv({ cls: "scholay-project-note", text: t("Earlier folder, kept as an archive") });
      return;
    }

    const facts = body.createDiv({ cls: "scholay-project-facts" });
    const fact = (ic: string, label: string, value: string | null, unit?: string, zero = false) => {
      const f = facts.createSpan({ cls: "scholay-project-fact" + (zero || value === null ? " is-zero" : ""), attr: { "aria-label": label } });
      setIcon(f.createSpan({ cls: "scholay-project-fact-icon" }), ic);
      f.createSpan({ cls: "scholay-project-fact-value", text: value ?? "–" });
      if (unit) f.createSpan({ text: unit });
    };
    fact("clock", t("Last version"), p.lastChangedAt ? when(p.lastChangedAt) : null);
    fact("quote", t("Works cited"), p.cited === null ? null : String(p.cited), t("works cited"), p.cited === 0);
    fact("database", t("Data files"), p.datasets === null ? null : String(p.datasets), t("data"), p.datasets === 0);
    fact("history", t("Versions of the manuscript"), p.versions === null ? null : String(p.versions), p.versions === 1 ? t("version") : t("versions"), p.versions === 0);
    if (p.proposals) {
      const f = facts.createSpan({ cls: "scholay-project-fact is-warning", attr: { "aria-label": t("Proposals that can still be applied") } });
      setIcon(f.createSpan({ cls: "scholay-project-fact-icon" }), "git-pull-request");
      f.createSpan({ cls: "scholay-project-fact-value", text: String(p.proposals) });
      f.createSpan({ text: t("open") });
    }

    if (here) card.onclick = () => void this.host.enterProject(p.id).catch((e) => new Notice(tError(e)));
    else {
      body.createDiv({ cls: "scholay-path", text: p.root });
      const open = body.createEl("button", { text: t("Open") });
      open.onclick = async (ev) => {
        ev.stopPropagation();
        try {
          await this.link.call("projects.open", { projectId: p.id });
        } catch (e) {
          new Notice(tError(e));
        }
      };
    }
  }

  /** What can be done with a project from its card: say what kind of work it is, hide or show it. */
  private menu(p: Card) {
    const menu = new Menu();
    // A patent stays a patent (writing model, 7.2): its kind is not chosen here.
    if (p.genre !== "patent")
      for (const k of kinds)
      menu.addItem((item) =>
        item
          .setTitle(t(k.label))
          .setIcon(icon(k.icon))
          .setChecked((p.kind ?? "paper") === k.kind)
          .setSection("kind")
          .onClick(() => void this.link.call("projects.setKind", { projectId: p.id, kind: k.kind }).catch((e) => new Notice(tError(e)))),
      );
    menu.addItem((item) =>
      item
        .setTitle(p.hidden ? t("Show in the list") : t("Hide from the list"))
        .setIcon(p.hidden ? "eye" : "eye-off")
        .setSection("list")
        .onClick(() => void this.link.call("projects.hide", { projectId: p.id, hidden: !p.hidden }).catch((e) => new Notice(tError(e)))),
    );
    return menu;
  }

  // ── Inside a project ─────────────────────────────────────────────────

  private renderProject(root: HTMLElement, s: Summary & { pending?: boolean }, cards: Card[], tasks: Task[]) {
    const nav = root.createDiv({ cls: "scholay-project-nav" });
    // Not yet read: what only the summary knows shows as a dash, and nothing invites a first chapter.
    const wait = s.pending ? "…" : null;

    // The project, which opens the switcher.
    const head = nav.createEl("button", { cls: "scholay-nav-head" + (this.switcherOpen ? " is-open" : "") });
    const kind = kindOf(s);
    setIcon(head.createSpan({ cls: "scholay-nav-kind" + (s.words || s.pending ? "" : " is-empty") }), icon(kind.icon));
    const names = head.createSpan({ cls: "scholay-nav-names" });
    names.createSpan({ cls: "scholay-nav-name", text: s.name });
    names.createSpan({ cls: "scholay-nav-sub", text: s.title && s.title.trim() !== s.name.trim() ? s.title : t(kind.label) });
    setIcon(head.createSpan({ cls: "scholay-nav-switch" }), this.switcherOpen ? "chevron-up" : "chevrons-up-down");
    head.setAttr("aria-label", t("Switch project"));
    // The switcher opens and closes from what the page already has: nothing is read for it.
    head.onclick = () => {
      if (this.picked) return;
      this.switcherOpen = !this.switcherOpen;
      this.draw();
    };
    if (this.switcherOpen) {
      const list = nav.createDiv({ cls: "scholay-nav-switcher" });
      for (const p of cards.filter((c) => c.id !== s.id && c.state !== "archive" && !c.hidden)) {
        const row = this.entry(list, icon(kindOf(p).icon), p.name, "", null);
        row.onclick = () => {
          // The project picked is shown at once from its card; its summary follows when the engine has it.
          this.switcherOpen = false;
          this.picked = p;
          this.turn++;
          this.draw();
          void this.host.enterProject(p.id).then(
            // Entered, or not entered without an error: what the engine says now is shown, not the card.
            () => {
              if (!this.picked) return;
              this.picked = null;
              void this.refresh();
            },
            (e) => {
              this.picked = null;
              this.draw();
              new Notice(tError(e));
            },
          );
        };
      }
      list.createDiv({ cls: "scholay-nav-rule" });
      this.entry(list, "layout-grid", t("All projects"), "", null).onclick = () => {
        this.switcherOpen = false;
        this.draw();
        void this.host.leaveProject();
      };
      this.entry(list, "plus", t("New project…"), "", null).onclick = () => {
        this.switcherOpen = false;
        this.draw();
        void this.newProject();
      };
      return;
    }

    this.contents(nav, s, wait);
    this.works(nav, s, wait);
    this.progress(nav, s, wait);

    // Where an empty project begins.
    const main = s.manuscripts.find((m) => m.role === "main");
    if (main && !main.parts.length && !s.pending) {
      const start = nav.createDiv({ cls: "scholay-nav-start" });
      start.createDiv({ cls: "scholay-nav-start-title", text: t("Start writing") });
      start.createDiv({ text: t("Add the first chapter, or bring sources into this project from the library.") });
      const bar = start.createDiv({ cls: "scholay-toolbar" });
      bar.createEl("button", { text: t("New chapter") }).onclick = () => void this.host.newPart(main.id, main.roles);
      bar.createEl("button", { text: t("Open the library") }).onclick = () => void this.host.openLibrary();
    }

    // What runs now.
    if (!s.pending && (tasks.length || s.job)) {
      const box = nav.createDiv({ cls: "scholay-nav-tasks" });
      if (s.job) {
        const job = box.createDiv({ cls: "scholay-nav-task scholay-nav-job" });
        setIcon(job.createSpan({ cls: "scholay-nav-job-icon" }), "loader");
        job.createSpan({ text: t("A job is running in this project") });
      }
      for (const task of tasks) {
        const row = box.createDiv({ cls: "scholay-nav-task" });
        const line = row.createDiv({ cls: "scholay-nav-task-line" });
        line.createSpan({
          text: t(task.kind === "ocr" ? /*i18n*/ "Recognising text" : task.kind === "edition" ? /*i18n*/ "Building an edition" : /*i18n*/ "Reading a text layer"),
        });
        line.createSpan({ cls: "scholay-meta", text: task.progress ? `${task.progress.done} / ${task.progress.total}` : task.state === "queued" ? t("waiting") : "…" });
        const stop = line.createEl("a", { text: t("Stop"), href: "#" });
        stop.onclick = (ev) => {
          ev.preventDefault();
          void this.link.call("tasks.cancel", { id: task.id }).catch((e) => new Notice(tError(e)));
        };
        if (task.progress?.total) {
          const bar = row.createDiv({ cls: "scholay-nav-bar" });
          bar.createDiv().style.width = `${Math.round((100 * task.progress.done) / task.progress.total)}%`;
        }
      }
    }
  }

  // ── Contents: the manuscripts and their parts ───────────────────────

  private contents(nav: HTMLElement, s: Summary & { pending?: boolean }, wait: string | null) {
    this.section(nav, t("Contents"));
    const main = s.manuscripts.find((m) => m.role === "main");
    // The whole text only where the parts are read in order (writing model, 4.2).
    if (s.wholeText || s.pending) this.entry(nav, "book-open-text", t("Whole text"), wait ?? words(s.words), "whole").onclick = () => void this.host.openPage("whole");
    if (main) this.manuscript(nav, main, s.manuscripts.length > 1);
    for (const m of s.manuscripts.filter((x) => x.role === "companion")) this.manuscript(nav, m, true);
    if (!s.pending) {
      const add = this.entry(nav, "plus", t("Add a companion…"), "", null, { quiet: true });
      add.setAttr("title", t("Slides for a meeting, a proposal report, a reply to reviewers: written against the main manuscript, shown out of date when it moves on"));
      add.onclick = () => void new CompanionModal(this.app, this.link, s.id).open();
    }
    if (s.patent) this.application(nav, s.id, s.patent);
    if (s.obsidian) {
      const note = nav.createDiv({ cls: "scholay-nav-note is-warning" });
      note.setText(tc(s.obsidian, "{count} place in the manuscripts uses Obsidian syntax that no output reads: links, embedded notes, callouts, block references or comments.", "{count} places in the manuscripts use Obsidian syntax that no output reads: links, embedded notes, callouts, block references or comments."));
    }
    // What an agent waits on comes first: nothing else moves until it is answered.
    if (s.waiting)
      this.entry(nav, "shield-question", t("Assistant"), t("{count} waiting for you", { count: s.waiting }), null, { warn: true }).onclick = () => void this.host.goToWaiting();
    this.entry(nav, "history", t("Versions"), s.proposals ? t("{count} to decide", { count: s.proposals }) : String(s.versions ?? 0), "versions", { warn: !!s.proposals || !!s.held }).onclick = () => void this.host.openPage("versions");
    this.entry(nav, "quote", t("Citations"), s.missing ? t("{count} without a record", { count: s.missing }) : s.cited === null ? "–" : String(s.cited), "citations", { warn: !!s.missing }).onclick = () => void this.host.openPage("citations");
    this.entry(nav, "database", t("Data"), s.datasets === null ? "–" : String(s.datasets), "data").onclick = () => void this.host.openPage("data");
  }

  /**
   * One manuscript: the main one's parts under a row that folds them; a companion with its title, out of date when
   * the main manuscript moved on since it was written, its parts folded until opened. A file manuscript opens.
   */
  private manuscript(nav: HTMLElement, m: ManuscriptRow, titled: boolean) {
    const isMain = m.role === "main";
    const open = this.unfolded.get(m.id) ?? isMain;
    const allChapters = m.parts.every((p) => p.role === "chapter");
    if (m.format === "file") {
      const row = this.entry(nav, "file-box", m.title, m.missing ? t("missing") : m.outdated ? t("{count} behind", { count: m.outdated.versions }) : "", null, { warn: m.missing || !!m.outdated });
      row.setAttr("title", m.file);
      row.onclick = () => void this.host.openFile(m.file);
      row.oncontextmenu = (ev) => this.companionMenu(ev, m);
      return;
    }
    const label = isMain && !titled ? (allChapters ? t("Chapters") : t("Parts")) : m.title;
    const number = m.outdated ? t("{count} behind", { count: m.outdated.versions }) : String(m.parts.length);
    const head = this.entry(nav, open ? "chevron-down" : "chevron-right", label, number, null, { warn: !!m.outdated });
    if (m.outdated) head.setAttr("title", tc(m.outdated.versions, "Out of date: {count} version of the main manuscript since it was written", "Out of date: {count} versions of the main manuscript since it was written"));
    head.onclick = () => {
      this.unfolded.set(m.id, !open);
      this.draw();
    };
    if (!isMain) head.oncontextmenu = (ev) => this.companionMenu(ev, m);
    if (!open) return;
    if (!m.parts.length) nav.createDiv({ cls: "scholay-nav-note", text: allChapters ? t("No chapters yet") : t("No parts yet") });
    // A part's role is named where the parts are not all chapters (a patent's claims, an appendix).
    const named = !allChapters;
    for (const p of m.parts) {
      // A form (a patent's request, YAML data) has fields, not words.
      const number = p.missing ? t("missing") : p.obsidian ? tc(p.obsidian, "{count} Obsidian mark", "{count} Obsidian marks") : /\.ya?ml$/i.test(p.path) ? t("form") : words(p.words);
      const row = this.entry(nav, null, p.title, number, `chapter:${p.path}`, { indent: true, warn: p.missing || !!p.obsidian });
      if (p.obsidian) row.setAttr("title", t("Obsidian syntax that no output reads: links, embedded notes, callouts, block references or comments"));
      if (named && roleName(p.role) !== p.title.trim()) row.querySelector(".scholay-nav-label")?.prepend(createSpan({ cls: "scholay-nav-role", text: roleName(p.role) }));
      if (p.changed) row.prepend(createSpan({ cls: "scholay-nav-dot", attr: { "aria-label": t("Changed since the last version") } }));
      row.onclick = () => void this.host.openFile(p.path);
    }
    if (m.roles.length) {
      const add = this.entry(nav, "plus", allChapters && m.roles.length === 1 && isMain ? t("New chapter") : t("New part"), "", null, { indent: true, quiet: true });
      add.onclick = () => void this.host.newPart(m.id, m.roles);
    }
  }

  /**
   * A patent application's state under its parts (R13): its claims or views, the checks of its form, and once
   * filed, its amendments since. Each opens the list it counts.
   */
  private application(nav: HTMLElement, projectId: string, p: PatentRow) {
    const open = (path: string) => this.host.openFile(path);
    if (p.error) {
      nav.createDiv({ cls: "scholay-nav-note is-warning", text: p.error });
      return;
    }
    const checks = () => void new PatentChecksModal(this.app, this.link, projectId, open).open();
    if (p.kind === "design") this.entry(nav, "image", t("Views"), String(p.views), null).onclick = checks;
    else {
      const claims = this.entry(nav, "scale", t("Claims"), p.claims ? t("{count}, {independent} independent", { count: p.claims, independent: p.independent }) : "0", null);
      claims.onclick = checks;
      this.entry(nav, "hash", t("Reference numerals"), String(p.numerals), null).onclick = checks;
    }
    const problems = this.entry(nav, "list-checks", t("Checks of the form"), p.problems.length ? t("{count} to look at", { count: p.problems.length }) : t("in order"), null, { warn: !!p.problems.length });
    problems.onclick = checks;
    if (p.filed) {
      const a = p.amendments;
      const since = this.entry(nav, "git-compare", t("Since filing"), !a ? "–" : a.changed ? tc(a.changed, "{count} change", "{count} changes") : t("unchanged"), null, { warn: !!a?.certain });
      since.setAttr("title", a?.certain ? t("{count} amendments go beyond what was filed", { count: a.certain }) : t("Compared with {title}", { title: p.filed.title }));
      since.onclick = () => void new AmendmentsModal(this.app, this.link, projectId, open).open();
    }
  }

  private companionMenu(ev: MouseEvent, m: ManuscriptRow) {
    ev.preventDefault();
    const menu = new Menu();
    menu.addItem((i) => i.setTitle(t("Open")).setIcon("file").onClick(() => void this.host.openFile(m.format === "file" ? m.file : (m.parts[0]?.path ?? m.file))));
    if (m.outdated)
      menu.addItem((i) =>
        i
          .setTitle(t("Mark it up to date"))
          .setIcon("check")
          .onClick(() => void this.link.call("manuscripts.anchor", { projectId: this.last?.summary?.id, manuscriptId: m.id }).catch((e) => new Notice(tError(e)))),
      );
    menu.showAtMouseEvent(ev);
  }

  // ── Works: each purpose's latest output, the deliveries ─────────────

  private works(nav: HTMLElement, s: Summary & { pending?: boolean }, wait: string | null) {
    // The rows of the works all open the Output page: with it in front, the group is marked, not each row in full.
    this.section(nav, t("Works"), "output");
    if (s.pending) {
      this.entry(nav, "file-output", t("Output"), wait ?? "", "output").onclick = () => void this.host.openPage("output");
      return;
    }
    if (s.purposesError) this.entry(nav, "alert-triangle", t("The purposes cannot be read"), "", "output", { warn: true }).setAttr("title", s.purposesError);
    for (const p of s.purposes) {
      const l = p.latest;
      const number = !l ? t("not built") : l.status === "failed" ? t("failed") : l.status === "running" ? "…" : l.olderThanText ? t("older than the text") : l.delivery ? t("delivered") : when(l.at);
      const row = this.entry(nav, formatIcon(p.formats), t(p.name), number, null, { warn: !!l && (l.olderThanText || l.status === "failed"), quietNumber: !l });
      row.dataset.entry = "output";
      row.dataset.group = "";
      // The file type is a mark beside the name, where the name does not already say it.
      const label = row.querySelector(".scholay-nav-label");
      for (const f of p.formats) if (formatMark(f) !== t(p.name)) label?.appendChild(createSpan({ cls: "scholay-nav-mark", text: formatMark(f) }));
      if (l) row.setAttr("title", t("Latest build: {when}", { when: new Date(l.at).toLocaleString() }));
      row.onclick = () => void this.host.openPage("output");
    }
    const d = s.deliveries;
    const dn = d.count ? (d.last ? `${d.count} · ${when(d.last.at)}` : String(d.count)) : d.pendingReleases ? t("{count} to take in", { count: d.pendingReleases }) : t("none yet");
    const del = this.entry(nav, "package", t("Deliveries"), dn, null, { warn: !d.count && !!d.pendingReleases });
    del.dataset.entry = "output";
    del.dataset.group = "";
    if (d.last) del.setAttr("title", d.last.title);
    del.onclick = () => void this.host.openPage("output");
  }

  // ── Progress: the timeline ──────────────────────────────────────────

  private progress(nav: HTMLElement, s: Summary & { pending?: boolean }, wait: string | null) {
    this.section(nav, t("Progress"), "progress");
    if (s.next) {
      const n = s.next;
      const box = nav.createEl("a", { cls: "scholay-nav-next" + (n.days <= 7 ? " is-soon" : ""), href: "#" });
      box.dataset.entry = "progress";
      box.dataset.group = "";
      box.createDiv({ cls: "scholay-nav-next-when", text: n.days === 0 ? t("Due today") : tc(n.days, "Due in {count} day", "Due in {count} days") });
      box.createDiv({ cls: "scholay-nav-next-title", text: n.title });
      box.createDiv({ cls: "scholay-nav-next-meta", text: [kindLabel(n.kind), n.due].join(" · ") });
      box.onclick = (ev) => {
        ev.preventDefault();
        void this.host.openPage("progress", { occasion: n.id });
      };
    }
    // The timeline: what is past, faintly, and what is ahead; at most the last three past.
    const now = todayString();
    const past = s.occasions.filter((o) => (o.deadline ?? o.date) < now);
    // The next thing due is in the box above; the timeline lists the others.
    const ahead = s.occasions.filter((o) => (o.deadline ?? o.date) >= now && o.id !== s.next?.id);
    for (const o of [...past.slice(-3), ...ahead.slice(0, 6)]) {
      const isPast = past.includes(o);
      const number = o.todos.open ? t("{count} to do", { count: o.todos.open }) : o.cameBack ? t("{count} came back", { count: o.cameBack }) : o.delivered ? t("delivered") : "";
      const row = this.entry(nav, isPast ? "circle-check" : "circle", `${o.date.slice(5)} ${o.title}`, number, null, { warn: !isPast && !!o.todos.open, past: isPast });
      row.dataset.entry = "progress";
      row.dataset.group = "";
      row.setAttr("title", [kindLabel(o.kind), o.date, o.deadline ? t("due {date}", { date: o.deadline }) : ""].filter(Boolean).join(" · "));
      row.onclick = () => void this.host.openPage("progress", { occasion: o.id });
    }
    if (!s.occasions.length && !s.pending) nav.createDiv({ cls: "scholay-nav-note", text: t("No occasion yet"), attr: { title: t("No occasion yet: a meeting, a review, a submission or a filing.") } });
    if (s.occasions.length > past.slice(-3).length + ahead.slice(0, 6).length + (s.next ? 1 : 0)) this.entry(nav, "calendar-clock", t("Whole timeline"), String(s.occasions.length), "progress").onclick = () => void this.host.openPage("progress");
    this.entry(nav, "message-square", t("Comments"), wait ? wait : s.comments.open ? t("{count} not recorded", { count: s.comments.open }) : String(s.comments.total), "comments", { warn: !!s.comments.open }).onclick = () => void this.host.openPage("comments");
    if (!s.pending) this.entry(nav, "plus", t("Add an occasion…"), "", null, { quiet: true }).onclick = () => void addOccasion(this.app, this.link, s.id);
  }

  /** A section's head; one whose rows all open the same page is marked with them. */
  private section(root: HTMLElement, label: string, key?: string) {
    const head = root.createDiv({ cls: "scholay-nav-section", text: label });
    if (key) head.dataset.entry = key;
  }

  /** One entry point: its icon, its label and its number; marked when its page is the tab in front. */
  private entry(root: HTMLElement, ic: string | null, label: string, number: string, key: string | null, opts: { indent?: boolean; warn?: boolean; quiet?: boolean; quietNumber?: boolean; past?: boolean } = {}) {
    const row = root.createEl("a", { cls: "scholay-nav-entry" + (opts.indent ? " is-indented" : "") + (opts.quiet ? " is-quiet" : "") + (opts.past ? " is-past" : ""), href: "#" });
    if (key) row.dataset.entry = key;
    if (ic) setIcon(row.createSpan({ cls: "scholay-nav-icon" }), ic);
    row.createSpan({ cls: "scholay-nav-label", text: label });
    if (number) row.createSpan({ cls: "scholay-nav-number" + (opts.warn ? " is-warning" : "") + (opts.quietNumber ? " is-quiet" : ""), text: number });
    row.addEventListener("click", (ev) => ev.preventDefault());
    return row;
  }
}

/** Today as YYYY-MM-DD, in local time. */
function todayString() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** A new project: its name, and its genre, which decides its parts and its outputs and is not changed later. */
class NewProjectModal extends Modal {
  private value = { name: "", genre: "general" as Genre, kind: "invention" };
  private resolve: (v: { name: string; genre: Genre; kind?: string } | null) => void = () => {};
  private done = false;

  constructor(app: App) {
    super(app);
  }
  ask() {
    return new Promise<{ name: string; genre: Genre; kind?: string } | null>((resolve) => {
      this.resolve = resolve;
      this.open();
    });
  }
  override onOpen() {
    this.setTitle(t("New project"));
    new Setting(this.contentEl).setName(t("Project name")).addText((x) => {
      x.onChange((v) => (this.value.name = v));
      window.setTimeout(() => x.inputEl.focus(), 0);
      x.inputEl.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter") this.finish();
      });
    });
    new Setting(this.contentEl)
      .setName(t("Genre"))
      .setDesc(t("Decides the manuscript's parts and the outputs it starts with; a project keeps its genre."))
      .addDropdown((d) => {
        for (const g of ["thesis", "paper", "patent", "general"] as Genre[]) d.addOption(g, t(genreNames[g]));
        d.setValue(this.value.genre).onChange((v) => {
          this.value.genre = v as Genre;
          kindRow.settingEl.toggle(v === "patent");
        });
      });
    // A patent is an invention, a utility model or a design: its parts and outputs differ, and it keeps its kind.
    const kindRow = new Setting(this.contentEl)
      .setName(t("Kind of patent"))
      .setDesc(t("An invention or a utility model has claims, a description and drawings; a design has views and a brief description."))
      .addDropdown((d) => {
        for (const [k, name] of patentKinds) d.addOption(k, t(name));
        d.setValue(this.value.kind).onChange((v) => (this.value.kind = v));
      });
    kindRow.settingEl.hide();
    new Setting(this.contentEl).addButton((b) => b.setButtonText(t("Create")).setCta().onClick(() => this.finish()));
  }
  private finish() {
    const name = this.value.name.trim();
    if (!name) return;
    this.done = true;
    this.resolve({ name, genre: this.value.genre, ...(this.value.genre === "patent" ? { kind: this.value.kind } : {}) });
    this.close();
  }
  override onClose() {
    if (!this.done) this.resolve(null);
    this.contentEl.empty();
  }
}

/** A companion manuscript: a new Markdown manuscript, or a file already in the project (a PPTX made in PowerPoint). */
class CompanionModal extends Modal {
  constructor(
    app: App,
    private readonly link: EngineLink,
    private readonly projectId: string,
  ) {
    super(app);
  }
  override onOpen() {
    this.setTitle(t("Add a companion"));
    this.contentEl.createDiv({ cls: "scholay-meta", text: t("Written against the project's latest version; shown out of date when the main manuscript moves on.") });
    const v = { title: "", format: "markdown" as "markdown" | "file", file: "" };
    let fileRow: Setting | null = null;
    new Setting(this.contentEl).setName(t("Title")).addText((x) => x.onChange((s) => (v.title = s)));
    new Setting(this.contentEl).setName(t("Kind")).addDropdown((d) => {
      d.addOption("markdown", t("A new Markdown manuscript"));
      d.addOption("file", t("A file already in the project"));
      d.setValue(v.format).onChange((x) => {
        v.format = x as "markdown" | "file";
        fileRow?.settingEl.toggle(v.format === "file");
      });
    });
    fileRow = new Setting(this.contentEl)
      .setName(t("File"))
      .setDesc(t("Its path in the project, such as slides/group-meeting.pptx"))
      .addText((x) => x.onChange((s) => (v.file = s)));
    fileRow.settingEl.hide();
    new Setting(this.contentEl).addButton((b) =>
      b
        .setButtonText(t("Add"))
        .setCta()
        .onClick(async () => {
          if (!v.title.trim()) return;
          try {
            await this.link.call("manuscripts.add", { projectId: this.projectId, title: v.title, format: v.format, ...(v.format === "file" ? { file: v.file.trim() } : {}) });
            this.close();
          } catch (e) {
            new Notice(tError(e), 8000);
          }
        }),
    );
  }
  override onClose() {
    this.contentEl.empty();
  }
}
