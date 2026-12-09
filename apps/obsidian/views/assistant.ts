import { FuzzySuggestModal, ItemView, MarkdownRenderer, Menu, Modal, Notice, Setting, setIcon, TFile, type App, type WorkspaceLeaf } from "obsidian";
import type { EngineLink } from "../engine-link.ts";
import { locale, t, tError } from "../i18n.ts";
import { projectPathOf, vaultPathOf, where } from "../current-project.ts";
import { askText } from "../host.ts";
import type { Looking } from "../../../packages/core/assistant.ts";
import { relativeInside } from "../../../packages/core/vault-paths.ts";
import { drawAgentMark } from "../agent-marks.ts";
import { ComposerSuggest, renderToolBody, type Suggestion, type ToolCall } from "./assistant-parts.ts";
import { renderChangeReview } from "./change-review.ts";

/** How long a turn worked, in the interface's language: "12 sec", "3 hr, 54 min", "3小时54分钟". */
const duration = (seconds: number) => {
  const parts = seconds >= 3600 ? { hours: Math.floor(seconds / 3600), minutes: Math.floor((seconds % 3600) / 60) } : seconds >= 60 ? { minutes: Math.floor(seconds / 60), seconds: seconds % 60 } : { seconds };
  const DurationFormat = (Intl as any).DurationFormat;
  if (DurationFormat) return new DurationFormat(locale(), { style: "short" }).format(parts) as string;
  return Object.entries(parts).map(([unit, n]) => `${n}${unit[0]}`).join(" ");
};

export const ASSISTANT_VIEW = "scholay-assistant";

type Scope = "read" | "propose" | "apply" | "full";
type Conversation = { id: string; projectId: string; title: string; agentId: string; updatedAt: number };
type Agent = { id: string; name: string; command?: string; recommended?: string; install?: string };
type Job = {
  id: string;
  state: string;
  scope: Scope;
  stopReason?: string;
  refused?: string;
  error?: string;
  /** "outside" for an outside agent's session; a turn has none. */
  kind?: string;
  createdAt: number;
  startedAt?: number;
  endedAt?: number;
  gate?: { held: string[]; adopted: string | null };
  /** The change set the turn gathered its writes in. */
  changes?: string;
};
type Line = { at: number; jobId: string; kind: string; [k: string]: any };
type Ask = { id: string; jobId: string; tool: string; action: string; operation: string; input: Record<string, unknown>; said?: { text: string; vars?: Record<string, string | number>; items?: string[] } };
type Entry = { id: string; tool: string; action: string; operation: string | null; decision: string; ok: boolean; error?: string; effects: { kind: string; id: string }[] };
type Config = { id: string; name: string; category: string; current: string | null; values: { value: string; name: string }[] };
type AuthMethod = { id: string; name: string; description?: string };
type Status = { ok: boolean; error?: string; stderr?: string; name?: string; version?: string; authMethods?: AuthMethod[] };
type Question = {
  id: string;
  jobId: string;
  question: string;
  options?: { id: string; label: string; description?: string; image?: string }[];
  multiple?: boolean;
  fields?: { id: string; label: string; type: "text" | "number" | "choice"; options?: string[]; required?: boolean }[];
  allowText?: boolean;
};
type Command = { name: string; description?: string; input?: { hint?: string } | null };
type Build = { id: string; status: string; formats: string[]; steps: { name: string; status: string; detail?: string }[]; outputs: { path: string; format?: string; size: number }[]; error?: string; review?: unknown };
/** A failed turn that the agent refused for want of a sign-in. */
const needsSignIn = (text: string | undefined) => !!text && /auth(entication|orization)? required|not (logged|signed) in|log ?in|sign ?in|unauthori[sz]ed|\b401\b|credential|api key/i.test(text);

const scopes: Scope[] = ["read", "propose", "apply"];
type Task = { id: string; name: string; summary: string; scope: Scope };
const scopeLabel = (s: Scope) => (s === "read" ? t("Read") : s === "propose" ? t("Propose") : s === "full" ? t("Full access") : t("Apply"));
const scopeHelp = (s: Scope) =>
  s === "read"
    ? t("Answer, review and comment; nothing is applied")
    : s === "propose"
      ? t("Suggest changes as proposals for you to decide")
      : s === "full"
        ? t("Nothing is asked of you but a delivery: the agent's own tools run, and the changes are applied when it ends. Every change is a version; files Scholay does not watch cannot be brought back")
        : t("You asked for the change: it may be proposed and applied");
const open = (state: string) => ["queued", "starting", "running"].includes(state);
/** How long an ask takes no answer after its card appears or the window comes forward. */
const answerDelayMs = 1000;
/** The agent of a conversation that holds outside-agent sessions (outside-agent-sessions.md). */
const OUTSIDE = "outside";
/** What ends an outside session besides Close: two hours after the agent's last tool call, or nothing until closed (a day at the most). The engine enforces it. */
type Until = "idle" | "closed";
/** The project's last outside session, open or ended (assistant.lastOutside). */
type LastOutside = { jobId: string; scope: Scope; until: Until; state: string; open: boolean; endedAt: number | null; endedBy: "person" | "agent" | "expired" | "limit" | "engine" | "failed" | null; held: number };
type OutsideSession = { jobId: string; conversationId: string; projectId: string; root: string; scope: Scope; openedAt: number; until: Until; endsAt: number };
/** An uncertain job of the project (assistant.uncertain): it holds every other job of the project until the person ends it. */
type Uncertain = { jobId: string; conversationId: string; kind: "turn" | "outside" };
/** A time the panel names: the clock today, with the date on another day. */
const when = (at: number) =>
  new Date(at).toDateString() === new Date().toDateString()
    ? clock(at)
    : new Date(at).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
/** How long ago, as Cursor writes it under a reply: now, 5m ago, 3h ago, 8d ago. */
const ago = (at: number) => {
  const m = Math.floor((Date.now() - at) / 60000);
  if (m < 1) return t("now");
  if (m < 60) return t("{n}m ago", { n: m });
  const h = Math.floor(m / 60);
  if (h < 24) return t("{n}h ago", { n: h });
  return t("{n}d ago", { n: Math.floor(h / 24) });
};
const clock = (at?: number) => (at ? new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "");
/** The icon of a tool call, by the kind the agent gives it. */
const toolIcon = (kind?: string) =>
  ({ read: "file-text", edit: "pencil", delete: "trash", move: "move", search: "search", execute: "terminal", think: "brain", fetch: "globe", switch_mode: "toggle-left" })[kind ?? ""] ?? "wrench";
/** Suggestions offered in an empty conversation: what a turn in this project is usually for. */
const suggestions: { text: () => string; scope: Scope }[] = [
  { text: () => t("Summarise the argument of the chapter I have open"), scope: "read" },
  { text: () => t("Check the citations of this chapter: which have no page, no record or no file?"), scope: "read" },
  { text: () => t("Suggest a clearer wording for the paragraph I point to, as a proposal"), scope: "propose" },
  { text: () => t("Which figures and tables does the manuscript have, and where are they referred to?"), scope: "read" },
];

/**
 * The Assistant (plan, 5; design, 4): a project's conversations with an
 * agent, shown from Scholay's own transcript, laid out as a chat: a header
 * with the conversation and the agent, the turns as messages with their tool
 * calls, and a composer. A turn carries a scope; what it did is read from the
 * ledger; a proposal is shown as a difference to accept or discard; a question
 * the policy puts to the user is answered here.
 */
export class AssistantView extends ItemView {
  private off: (() => void) | null = null;
  private timer: number | null = null;
  private conversationId: string | null = null;
  /** Tabs taken off the strip, with when: the conversation stays, and its tab comes back when it has news (`renderHeader`). */
  private closedTabs = new Map<string, number>();
  /** When each open ask was first drawn, and when the window last came forward (see `settle`). */
  private seen = new Map<string, number>();
  private settling = new Map<string, () => void>();
  private frontAt = 0;
  private turnScope: Scope = "propose";
  /** Whether the project in front allows the scope full (its setting); the engine decides, this only hides the choice. */
  private fullAllowed = false;
  private offered(): Scope[] {
    return this.fullAllowed ? [...scopes, "full"] : scopes;
  }
  /** The task of the next turn only; it goes back to General once a turn is sent. */
  private task = "general";
  private tasks: Task[] | null = null;
  private draft = "";
  private attached: string[] = [];
  private projectId: string | null = null;
  private logEl: HTMLElement | null = null;
  private inputEl: HTMLTextAreaElement | null = null;
  /** Whether each agent answered when last asked; asked once per agent while the view is open, or on Retry. */
  private status = new Map<string, Status | "checking">();
  /** Turns that have ended, kept rendered; a turn is drawn again only when what it shows has changed. */
  private turns = new Map<string, { key: string; el: HTMLElement }>();
  /** Running turns whose earlier steps the reader chose to see. */
  private unfolded = new Set<string>();
  /** Counts changes to the manuscript, which can change how a turn's proposals read. */
  private manuscriptTick = 0;
  /** Counts changes to builds and candidates, which change a turn's result cards. */
  private outputsTick = 0;
  /** The slash commands the agent offers in this conversation, from its last announcement. */
  private commands: Command[] = [];
  /** This render's builds of the project, read once when a turn shows one. */
  private builds: Promise<Build[]> | null = null;
  /** The chapters of the current project, for `@`; read once per project. */
  private chapters: { projectId: string; list: Promise<{ path: string; title: string }[]> } | null = null;
  /** Answers being written to a question: choices and fields, kept across renders. */
  private drafts = new Map<string, { choices: Set<string>; values: Record<string, string>; text: string }>();
  private refreshing: Promise<void> | null = null;
  private again = false;
  /**
   * The head and the box, kept on screen while what they show is unchanged: drawn again on each streamed
   * chunk, they would close a picker the person has open and break text being typed through an input method.
   */
  private kept = new Map<string, { key: string; el: HTMLElement }>();
  /** Folds the person opened or closed (a tool call, a thought, the steps), kept across renders. */
  private folds = new Map<string, boolean>();
  /** The person's messages unfolded in full; a long one shows its first lines. */
  private expanded = new Set<string>();
  private grow: (() => void) | null = null;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly link: EngineLink,
    private readonly project: () => Promise<string | null>,
    /** The page in front of the person, sent with each turn so that "this chapter" is understood (design, 4). */
    private readonly looking: () => Looking | null = () => null,
  ) {
    super(leaf);
  }

  private lookingEl: HTMLElement | null = null;

  /** The tab in front changed: say what the assistant is looking at now. Nothing is asked of the engine. */
  lookingChanged() {
    this.paintLooking();
  }

  private paintLooking() {
    const el = this.lookingEl;
    if (!el) return;
    el.empty();
    const l = this.looking();
    el.toggleClass("is-hidden", !l);
    if (!l) return;
    setIcon(el.createSpan({ cls: "scholay-chat-looking-icon" }), l.path ? "pencil" : l.assetId ? "file-text" : "eye");
    el.createSpan({ cls: "scholay-chat-looking-text", text: t("Looking at: {what}", { what: l.label }), attr: { title: l.label } });
  }
  getViewType() {
    return ASSISTANT_VIEW;
  }
  getDisplayText() {
    return t("Assistant");
  }
  override getIcon() {
    return "bot";
  }
  override getState() {
    return { conversationId: this.conversationId, scope: this.turnScope, closedTabs: [...this.closedTabs].slice(-200) };
  }
  override async setState(state: any, result: any) {
    if (state?.conversationId) this.conversationId = state.conversationId;
    if (Array.isArray(state?.closedTabs))
      this.closedTabs = new Map(state.closedTabs.filter((x: unknown) => Array.isArray(x) && typeof x[0] === "string" && typeof x[1] === "number"));
    if (scopes.includes(state?.scope)) this.turnScope = state.scope;
    await super.setState(state, result);
    await this.refresh();
  }

  override async onOpen() {
    this.contentEl.addClass("scholay-assistant", "scholay-chat");
    this.registerEvent((this.app.workspace as any).on("scholay:looking-changed", () => this.paintLooking()));
    // Obsidian's status bar floats over the window's bottom right corner; the box keeps clear of it.
    const clear = () => this.clearStatusBar();
    this.registerEvent(this.app.workspace.on("layout-change", clear));
    this.registerEvent(this.app.workspace.on("resize", clear));
    const bar = document.body.querySelector(".status-bar");
    if (bar) {
      const watch = new ResizeObserver(clear);
      watch.observe(bar);
      this.register(() => watch.disconnect());
    }
    window.requestAnimationFrame(clear);
    this.registerDomEvent(window, "focus", () => this.cameForward());
    this.registerDomEvent(document, "visibilitychange", () => {
      if (document.visibilityState === "visible") this.cameForward();
    });
    this.off = this.link.onEvent((e) => {
      if (e?.type === "manuscript/changed" && e.projectId === this.projectId) {
        this.manuscriptTick++;
        this.chapters = null;
        this.schedule();
      }
      if ((e?.type === "outputs/changed" || (e?.type === "project/changed" && e.what === "analyses")) && e.projectId === this.projectId) {
        this.outputsTick++;
        this.schedule();
      }
      // What an agent offers (its models) became known or a choice was made.
      if (e?.type === "assistant/agent") this.schedule();
      if (!this.conversationId) {
        if (e?.type === "assistant/changed") this.schedule();
        return;
      }
      if ((e?.type === "assistant/line" || e?.type === "assistant/changed") && e.conversationId === this.conversationId) this.schedule();
    });
    await this.refresh();
  }
  /** How far Obsidian's status bar reaches into this view's bottom edge, as --scholay-status-bar. */
  private clearStatusBar() {
    const bar = document.body.querySelector(".status-bar") as HTMLElement | null;
    const me = this.contentEl.getBoundingClientRect();
    const b = bar?.getBoundingClientRect();
    const over = !!b && b.width > 0 && b.height > 0 && b.left < me.right && b.right > me.left && b.top < me.bottom && b.bottom >= me.bottom - 1;
    this.contentEl.style.setProperty("--scholay-status-bar", over ? `${Math.ceil(me.bottom - b!.top)}px` : "0px");
  }

  override async onClose() {
    this.off?.();
    if (this.timer) window.clearTimeout(this.timer);
  }
  private schedule() {
    if (this.timer) window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.refresh(), 120);
  }

  /** Whether the person has this conversation in front of them: the window is theirs, and the panel shows it. */
  isShowing(conversationId: string) {
    return document.hasFocus() && this.conversationId === conversationId && this.containerEl.isShown();
  }
  /** Show a conversation and bring the card of what waits in it (an ask or a question) into view. */
  async showWaiting(conversationId: string, id: string) {
    this.conversationId = conversationId;
    await this.refresh();
    // A refresh asked during another returns the one in flight: the card may come with the next.
    for (let i = 0; i < 20; i++) {
      const card = this.contentEl.querySelector<HTMLElement>(`[data-waiting-id="${CSS.escape(id)}"]`);
      if (card) return void card.scrollIntoView({ block: "center" });
      await new Promise((r) => window.setTimeout(r, 100));
    }
  }

  /**
   * An ask takes no answer in the first second after its card appears or the
   * window comes forward: a click or a key meant for something else then
   * cannot answer a card the person has not looked at.
   */
  private settle(box: HTMLElement, id: string) {
    if (!this.seen.has(id)) this.seen.set(id, Date.now());
    // The card is drawn before it is put on screen, so it is held from the start, not once it is seen there.
    const apply = () => {
      const wait = answerDelayMs - (Date.now() - Math.max(this.seen.get(id) ?? 0, this.frontAt));
      const hold = wait > 0;
      for (const b of Array.from(box.querySelectorAll<HTMLButtonElement>(".scholay-toolbar button"))) b.disabled = hold;
      box.toggleClass("is-settling", hold);
      if (hold) window.setTimeout(apply, wait + 20);
    };
    // One card an ask: drawn again, it takes the place of the one before.
    this.settling.set(id, apply);
    apply();
  }
  /** The window came forward: every ask shown waits its second again. */
  private cameForward() {
    this.frontAt = Date.now();
    for (const [id, apply] of [...this.settling]) {
      if (this.seen.has(id)) apply();
      else this.settling.delete(id);
    }
  }
  private async run<T>(fn: () => Promise<T>) {
    try {
      return await fn();
    } catch (e) {
      new Notice(tError(e));
      return undefined;
    }
  }

  /** Draw a part of the panel, or keep the one on screen when its key is unchanged (see `kept`). */
  private async part(root: HTMLElement, spots: Map<Node, HTMLElement>, name: string, key: string, draw: () => void | Promise<void>) {
    const old = this.kept.get(name);
    if (old && old.key === key && old.el.parentElement === this.contentEl) {
      spots.set(root.createDiv(), old.el);
      return;
    }
    const before = root.lastElementChild;
    await draw();
    const el = root.lastElementChild as HTMLElement | null;
    if (el && el !== before) this.kept.set(name, { key, el });
    else this.kept.delete(name);
  }
  /** Keep a fold as the person left it; only their own clicks count, not the default a render sets. */
  private keepFold(d: HTMLElement, key: string) {
    const known = this.folds.get(key);
    if (known !== undefined) d.toggleAttribute("open", known);
    // On the fold itself, since a tool call's summary is drawn again as the call goes on.
    d.addEventListener("click", (ev) => {
      if ((ev.target as Element | null)?.closest("summary")?.parentElement === d) window.setTimeout(() => this.folds.set(key, d.hasAttribute("open")));
    });
  }

  /** One render at a time; a refresh asked during one runs once it ends. */
  async refresh() {
    if (this.refreshing) {
      this.again = true;
      return this.refreshing;
    }
    this.refreshing = this.render().finally(() => {
      this.refreshing = null;
      if (this.again) {
        this.again = false;
        void this.refresh();
      }
    });
    return this.refreshing;
  }

  /** Ask an agent whether it answers, once; the header shows the result. */
  private checkAgent(agent: Agent, force = false) {
    if (!force && this.status.has(agent.id)) return;
    this.status.set(agent.id, "checking");
    void this.link
      .call<any>("assistant.agentStatus", { id: agent.id, refresh: force })
      .then(
        (r) =>
          r.ok
            ? { ok: true, name: r.info?.agentInfo?.title ?? r.info?.agentInfo?.name, version: r.info?.agentInfo?.version, authMethods: r.info?.authMethods ?? [] }
            : { ok: false, error: r.error, stderr: r.stderr },
        (e) => ({ ok: false, error: tError(e) }),
      )
      .then((s: Status) => {
        this.status.set(agent.id, s);
        void this.refresh();
      });
  }

  private async render() {
    let root = this.contentEl;
    const projectId = (this.projectId = await this.project());
    if (!projectId) {
      root.empty();
      root.createEl("p", { cls: "scholay-empty", text: t("No project is open. Choose one under Projects, on the left.") });
      return;
    }
    let conversations: Conversation[], agents: Agent[];
    try {
      [conversations, agents] = await Promise.all([
        this.link.call<Conversation[]>("assistant.conversations", { projectId }),
        this.link.call<Agent[]>("assistant.agents", {}),
      ]);
    } catch (e) {
      root.empty();
      root.createEl("p", { cls: "scholay-error", text: tError(e) });
      return;
    }
    if (this.conversationId && !conversations.some((c) => c.id === this.conversationId)) this.conversationId = null;
    // A closed tab comes back when its conversation has news, or when it is put in front (from the list, a notice, an ask).
    for (const [id, at] of [...this.closedTabs]) {
      const x = conversations.find((c) => c.id === id);
      if (!x || x.updatedAt > at || id === this.conversationId) this.closedTabs.delete(id);
    }
    this.conversationId ??= conversations.find((x) => !this.closedTabs.has(x.id))?.id ?? null;
    const c = conversations.find((x) => x.id === this.conversationId) ?? null;
    let [lines, jobs, asks, config, questions] = c
      ? await Promise.all([
          this.link.call<Line[]>("assistant.transcript", { conversationId: c.id }),
          this.link.call<Job[]>("assistant.jobs", { conversationId: c.id }),
          this.link.call<Ask[]>("assistant.pending", { conversationId: c.id }),
          this.link.call<Config[]>("assistant.config", { conversationId: c.id }),
          this.link.call<Question[]>("assistant.questions", { conversationId: c.id }).catch(() => [] as Question[]),
        ]).catch((e) => {
          new Notice(tError(e));
          return [[], [], [], [], []] as [Line[], Job[], Ask[], Config[], Question[]];
        })
      : [[], [], [], [], []];
    // The agent announces its slash commands as a session update; the last one holds.
    const announced = [...lines].reverse().find((l) => l.kind === "update" && l.update?.sessionUpdate === "available_commands_update");
    this.commands = Array.isArray(announced?.update?.availableCommands) ? announced!.update.availableCommands : [];
    this.builds = null;
    if (this.chapters && this.chapters.projectId !== projectId) this.chapters = null;
    this.tasks ??= await this.link.call<Task[]>("assistant.tasks", {}).catch(() => null);
    // The scope full is offered only where the person allowed it for the project; the engine refuses it elsewhere.
    this.fullAllowed = projectId ? await this.link.call<{ allowed: boolean }>("assistant.fullAccess", { projectId }).then((x) => x.allowed, () => false) : false;
    if (!this.fullAllowed && this.turnScope === "full") this.turnScope = "apply";
    const offline = await this.link.call<{ offline: boolean }>("engine.info", {}).then((i) => i.offline, () => false);

    // The panel is built off screen and put in place whole: drawn piece by piece, with Markdown and
    // engine calls awaited between, it flickers on every streamed chunk.
    const shown = root;
    const oldLog = this.logEl;
    const oldInput = this.inputEl;
    root = createDiv();
    const reuse: [HTMLElement, HTMLElement][] = [];

    const outside = c?.agentId === OUTSIDE;
    const agentId = c && !outside ? c.agentId : this.pickedAgent(agents);
    const agent = agents.find((a) => a.id === agentId) ?? null;
    // With no conversation yet, the box offers what the agent chosen for one reported it offers.
    if (!c && agent) config = await this.link.call<Config[]>("assistant.agentConfig", { agentId: agent.id }).catch(() => [] as Config[]);
    if (agent && !offline && !outside) this.checkAgent(agent);

    const spots = new Map<Node, HTMLElement>();
    const order = [...conversations].sort((a, b) => b.updatedAt - a.updatedAt).map((x) => [x.id, x.title, x.agentId]);
    // The tabs closed are part of what the head shows: closing one that is not in front changes nothing else in the key.
    const closed = conversations.filter((x) => this.closedTabs.has(x.id)).map((x) => x.id);
    await this.part(root, spots, "head", JSON.stringify([projectId, order, closed, c?.id, agent?.id, agent ? this.statusKey(agent) : ""]), () =>
      this.renderHeader(root, projectId, conversations, c, agent),
    );
    const banner = outside ? false : this.renderAgentBanner(root, agent, offline);

    // The conversation.
    const body = root.createDiv({ cls: "scholay-chat-body" });
    const log = (this.logEl = body.createDiv({ cls: "scholay-assistant-log" }));
    const toBottom = body.createEl("button", { cls: "scholay-chat-to-bottom clickable-icon", attr: { "aria-label": t("Scroll to the latest message") } });
    setIcon(toBottom, "arrow-down");
    toBottom.onclick = () => log.scrollTo({ top: log.scrollHeight, behavior: "smooth" });
    log.onscroll = () => toBottom.toggleClass("is-shown", log.scrollHeight - log.scrollTop - log.clientHeight > 120);

    if (!lines.length) this.renderWelcome(log, agent);
    const byJob = new Map(jobs.map((j) => [j.id, j]));
    // One block per turn. A message sent while the last turn still ran is written before that turn's
    // later lines, so a line goes to its own turn's block, wherever it falls in the record.
    const groups: { jobId: string; lines: Line[] }[] = [];
    const groupOf = new Map<string, { jobId: string; lines: Line[] }>();
    for (const l of lines) {
      const mine = l.jobId ? groupOf.get(l.jobId) : undefined;
      if (mine) {
        mine.lines.push(l);
        continue;
      }
      const last = groups.at(-1);
      if (l.kind === "user" || !last || (l.jobId && last.jobId !== l.jobId)) {
        const g = { jobId: l.jobId, lines: [l] };
        groups.push(g);
        if (l.jobId) groupOf.set(l.jobId, g);
      } else last.lines.push(l);
    }
    const live = new Set<string>();
    for (const g of groups) {
      const job = byJob.get(g.jobId) ?? null;
      const cached = g.jobId ? this.turns.get(g.jobId) : undefined;
      // A turn with result cards is drawn again when builds or candidates change.
      const key = `${g.lines.length}|${job?.state ?? ""}|${this.manuscriptTick}${cached?.el.dataset.outputs ? `|${this.outputsTick}` : ""}`;
      if (cached && cached.key === key && job && !open(job.state)) {
        // Still on screen in the panel shown now; it moves over when the new one goes in.
        reuse.push([log.createDiv(), cached.el]);
      } else {
        const el = log.createDiv({ cls: "scholay-turn" });
        await this.renderTurn(el, g.lines, job, projectId, agent, c?.id ?? null);
        if (g.jobId && job && !open(job.state)) this.turns.set(g.jobId, { key: `${g.lines.length}|${job.state}|${this.manuscriptTick}${el.dataset.outputs ? `|${this.outputsTick}` : ""}`, el });
      }
      if (g.jobId) live.add(g.jobId);
    }
    for (const id of [...this.turns.keys()]) if (!live.has(id)) this.turns.delete(id);
    for (const id of [...this.seen.keys()]) if (!asks.some((a) => a.id === id)) this.seen.delete(id);
    for (const a of asks) await this.renderAsk(log, a, projectId);
    for (const q of questions) this.renderQuestion(log, q);
    for (const id of [...this.drafts.keys()]) if (!questions.some((q) => q.id === id)) this.drafts.delete(id);

    // What blocks the conversation.
    const uncertain = jobs.find((j) => j.state === "uncertain");
    if (uncertain) {
      const box = log.createDiv({ cls: "scholay-chat-callout is-warning" });
      const session = uncertain.kind === "outside";
      box.createDiv({
        text: session
          ? t("This session was cut off when the engine stopped. See its tool calls above, then end it. Until it is ended, no session opens and no turn runs in this project.")
          : t("The last turn is uncertain: the agent went away before it answered. See what it did above, then end it. It is never sent again."),
      });
      const end = box.createEl("button", { text: session ? t("End the session") : t("End this turn"), cls: "mod-warning" });
      end.onclick = () => void this.run(() => this.link.call("assistant.settle", { jobId: uncertain.id }));
    }

    // An uncertain job in another conversation holds this one too: say which, and show it.
    const elsewhereUncertain = await this.link.call<Uncertain[]>("assistant.uncertain", { projectId }).catch(() => [] as Uncertain[]);
    for (const u of elsewhereUncertain) {
      if (u.conversationId === c?.id) continue;
      const box = log.createDiv({ cls: "scholay-chat-callout is-warning" });
      box.createDiv({
        text:
          u.kind === "outside"
            ? t("An outside agent's session in this project was cut off when the engine stopped. Until it is ended, no session opens and no turn runs here.")
            : t("A turn in another conversation of this project is uncertain. Until it is ended, no session opens and no turn runs here."),
      });
      const show = box.createEl("button", { text: u.kind === "outside" ? t("Show the session") : t("Show the conversation") });
      show.onclick = () => {
        this.conversationId = u.conversationId;
        this.app.workspace.requestSaveLayout();
        void this.refresh();
      };
    }

    // An outside session open in this project is shown from every conversation of it: it keeps the project busy.
    if (!outside) {
      const elsewhere = await this.link.call<OutsideSession[]>("assistant.outsideSessions", { projectId }).catch(() => [] as OutsideSession[]);
      for (const o of elsewhere) {
        const box = log.createDiv({ cls: "scholay-chat-callout" });
        box.createDiv({
          text:
            o.until === "closed"
              ? t("An outside agent's session is open in this project until it is closed, at the latest until {time}. Turns here wait until it ends.", { time: when(o.endsAt) })
              : t("An outside agent's session is open in this project. Turns here wait until it ends."),
        });
        const show = box.createEl("button", { text: t("Show the session") });
        show.onclick = () => {
          this.conversationId = o.conversationId;
          this.app.workspace.requestSaveLayout();
          void this.refresh();
        };
      }
    }

    const running = jobs.find((j) => open(j.state)) ?? null;
    if (outside) await this.renderOutside(root, projectId, running, uncertain ?? null);
    else
      await this.part(
        root,
        spots,
        "composer",
        JSON.stringify([projectId, c?.id, agents.map((a) => a.id), agent?.id, agent ? this.statusKey(agent) : "", config, running?.id, running?.state, !!uncertain, offline, banner, this.attached, this.task, this.turnScope, this.fullAllowed, this.tasks?.length ?? 0]),
        () => this.renderComposer(root, projectId, agents, agent, running, !!uncertain, offline, banner, c, config),
      );

    // Read the panel shown now at the last moment, then swap.
    const wasNearBottom = !oldLog || !oldLog.isConnected || oldLog.scrollHeight - oldLog.scrollTop - oldLog.clientHeight < 60;
    const keepScroll = oldLog?.scrollTop ?? 0;
    const hadFocus = !!oldInput && document.activeElement === oldInput;
    const caret = oldInput?.selectionStart ?? null;
    const caretEnd = oldInput?.selectionEnd ?? caret;
    for (const [spot, el] of reuse) spot.replaceWith(el);
    // Swap everything but the parts kept on screen, which never leave the document.
    const keep = new Set(spots.values());
    const wanted = Array.from(root.childNodes).map((n) => spots.get(n) ?? n);
    for (const n of Array.from(shown.childNodes)) if (!keep.has(n as HTMLElement)) n.remove();
    let prev: Node | null = null;
    for (const n of wanted) {
      if (!keep.has(n as HTMLElement)) shown.insertBefore(n, prev ? prev.nextSibling : shown.firstChild);
      prev = n;
    }
    if (this.inputEl && this.inputEl.value !== this.draft) {
      this.inputEl.value = this.draft;
      this.grow?.();
    }
    if (hadFocus && this.inputEl && document.activeElement !== this.inputEl) {
      this.inputEl.focus();
      if (caret !== null) this.inputEl.setSelectionRange(caret, caretEnd ?? caret);
    }
    // Follow the stream unless the reader has scrolled up.
    log.scrollTop = wasNearBottom ? log.scrollHeight : keepScroll;
    toBottom.toggleClass("is-shown", !wasNearBottom);
  }

  private statusKey(agent: Agent) {
    const s = this.status.get(agent.id);
    return s === undefined || s === "checking" ? String(s) : s.ok ? "ok" : `down:${s.error ?? ""}`;
  }

  /** The agent a new conversation would use: the one last chosen here, or the first. */
  private pickedAgent(agents: Agent[]) {
    let chosen: string | null = null;
    try {
      chosen = window.localStorage.getItem("scholay-assistant-agent");
    } catch {
      chosen = null;
    }
    return agents.find((a) => a.id === chosen)?.id ?? agents[0]?.id ?? "";
  }
  private rememberAgent(id: string) {
    try {
      window.localStorage.setItem("scholay-assistant-agent", id);
    } catch {
      /* a convenience only */
    }
  }

  /** Header: the conversation and its menu, then the agent with its status and its own settings. */
  /**
   * The head, as Cursor's chat has it: the conversations as tabs, the one
   * shown in front; then New, History (every conversation) and More. The
   * agent and its settings are chosen in the box below.
   */
  private renderHeader(root: HTMLElement, projectId: string, conversations: Conversation[], c: Conversation | null, agent: Agent | null) {
    const head = root.createDiv({ cls: "scholay-chat-head" });
    const tabs = head.createDiv({ cls: "scholay-chat-tabs", attr: { role: "tablist", "aria-label": t("Conversations") } });
    const show = (id: string) => {
      this.conversationId = id;
      this.app.workspace.requestSaveLayout();
      void this.refresh();
    };
    // The most recent first, as many as the strip shows, less those closed; the one in front is always among them.
    const listed = [...conversations].filter((x) => !this.closedTabs.has(x.id)).sort((a, b) => b.updatedAt - a.updatedAt);
    const recent = listed.slice(0, 8);
    if (c && !recent.includes(c)) recent.push(c);
    /**
     * Closing a tab takes it off the strip only: the conversation, its session and its turns go on, the list
     * of conversations still has it, and it comes back when it has news. The tab in front gives way to the
     * next one, or to a new conversation.
     */
    const close = (x: Conversation) => {
      this.closedTabs.set(x.id, Date.now());
      if (x === c) {
        const i = listed.indexOf(x);
        this.conversationId = (listed[i + 1] ?? listed[i - 1])?.id ?? null;
      }
      this.app.workspace.requestSaveLayout();
      void this.refresh();
    };
    for (const x of recent) {
      const name = x.agentId === OUTSIDE ? t("Outside agent") : x.title || t("New conversation");
      const tab = tabs.createDiv({ cls: "scholay-chat-tab", attr: { role: "tab", title: name, "aria-selected": String(x === c) } });
      drawAgentMark(tab.createSpan({ cls: "scholay-chat-tab-mark" }), x.agentId, (el) => setIcon(el, x.agentId === OUTSIDE ? "terminal" : "bot"));
      tab.createSpan({ cls: "scholay-chat-tab-name", text: name });
      const shut = tab.createSpan({ cls: "scholay-chat-tab-close", attr: { role: "button", "aria-label": t("Close this tab") } });
      setIcon(shut, "x");
      shut.onclick = (ev) => {
        ev.stopPropagation();
        close(x);
      };
      tab.toggleClass("is-active", x === c);
      tab.onclick = () => show(x.id);
      // The middle button closes a tab, as in Obsidian's own tab bar.
      tab.addEventListener("auxclick", (ev) => {
        if (ev.button !== 1) return;
        ev.preventDefault();
        close(x);
      });
    }
    if (!c) tabs.createDiv({ cls: "scholay-chat-tab is-active", text: t("New conversation") });
    // The tabs keep a short name each and the strip scrolls; a mouse wheel turned up or down scrolls it sideways.
    tabs.addEventListener(
      "wheel",
      (ev) => {
        if (Math.abs(ev.deltaY) <= Math.abs(ev.deltaX) || tabs.scrollWidth <= tabs.clientWidth) return;
        tabs.scrollLeft += ev.deltaY;
        ev.preventDefault();
      },
      { passive: false },
    );
    window.requestAnimationFrame(() => tabs.querySelector(".is-active")?.scrollIntoView({ block: "nearest", inline: "nearest" }));

    const add = head.createEl("button", { cls: "clickable-icon scholay-chat-head-icon", attr: { "aria-label": t("New conversation") } });
    setIcon(add, "plus");
    add.onclick = async () => {
      if (!agent) return;
      const made = await this.run(() => this.link.call<Conversation>("assistant.start", { projectId, agentId: agent.id }));
      if (made) {
        this.conversationId = made.id;
        this.app.workspace.requestSaveLayout();
        await this.refresh();
        this.inputEl?.focus();
      }
    };
    const history = head.createEl("button", { cls: "clickable-icon scholay-chat-head-icon", attr: { "aria-label": t("Conversations") } });
    setIcon(history, "history");
    history.onclick = (ev) => {
      const menu = new Menu();
      for (const x of [...conversations].sort((a, b) => b.updatedAt - a.updatedAt))
        menu.addItem((i) => i.setTitle(x.agentId === OUTSIDE ? t("Outside agent") : x.title || t("New conversation")).setChecked(x === c).onClick(() => show(x.id)));
      if (!conversations.length) menu.addItem((i) => i.setTitle(t("No conversation yet")).setDisabled(true));
      menu.showAtMouseEvent(ev);
    };
    const more = head.createEl("button", { cls: "clickable-icon scholay-chat-head-icon", attr: { "aria-label": t("More") } });
    setIcon(more, "more-horizontal");
    more.onclick = (ev) => {
      const menu = new Menu();
      if (c) {
        menu.addItem((i) =>
          i
            .setTitle(t("Rename this conversation"))
            .setIcon("pencil")
            .onClick(async () => {
              const title = await askText(this.app, t("Rename this conversation"), c.title);
              if (title?.trim()) await this.run(() => this.link.call("assistant.rename", { conversationId: c.id, title }));
              await this.refresh();
            }),
        );
        menu.addItem((i) =>
          i
            .setTitle(t("Archive this conversation"))
            .setIcon("archive")
            .onClick(() => void this.run(() => this.link.call("assistant.archive", { conversationId: c.id })).then(() => this.refresh())),
        );
        menu.addSeparator();
      }
      menu.addItem((i) =>
        i
          .setTitle(t("Open a session for an outside agent"))
          .setIcon("terminal")
          .onClick(() => this.pickOutside(projectId)),
      );
      menu.addSeparator();
      if (agent && c?.agentId !== OUTSIDE) {
        menu.addItem((i) =>
          i
            .setTitle(t("Check {agent} again", { agent: agent.name }))
            .setIcon("refresh-cw")
            .onClick(() => this.checkAgent(agent, true)),
        );
        const st = this.status.get(agent.id);
        for (const m of st && st !== "checking" ? (st.authMethods ?? []) : [])
          menu.addItem((i) => i.setTitle(t("Sign in: {method}", { method: m.name })).setIcon("log-in").onClick(() => void this.signIn(agent, m)));
        if (agent.recommended) menu.addItem((i) => i.setTitle(t("About {agent}", { agent: agent.name })).setIcon("info").onClick(() => new Notice(t(agent.recommended!), 12000)));
      }
      menu.showAtMouseEvent(ev);
    };
  }

  /** The agent of the conversation and its settings (model, effort; its mode shown), as the box's own pickers. */
  private renderAgentPickers(bar: HTMLElement, c: Conversation | null, agents: Agent[], agent: Agent | null, config: Config[]) {
    const pill = bar.createDiv({ cls: "scholay-chat-pick is-pill" });
    // The maker's mark, with the agent's state as a dot on its corner.
    const mark = pill.createSpan({ cls: "scholay-chat-pick-mark" });
    drawAgentMark(mark, agent?.id, (el) => setIcon(el, "bot"));
    const dot = mark.createSpan({ cls: "scholay-chat-dot" });
    const s = agent ? this.status.get(agent.id) : undefined;
    dot.addClass(s === "checking" || s === undefined ? "is-checking" : s.ok ? "is-ok" : "is-down");
    dot.setAttr(
      "aria-label",
      s === "checking" || s === undefined ? t("Starting the agent…") : s.ok ? t("Answers: {name} {version}", { name: s.name ?? agent?.name ?? "", version: s.version ?? "" }) : t("Does not answer"),
    );
    const agentPick = pill.createEl("select", { attr: { "aria-label": t("Agent") } });
    for (const a of agents) agentPick.createEl("option", { value: a.id, text: a.name });
    agentPick.value = agent?.id ?? "";
    agentPick.onchange = () => {
      this.rememberAgent(agentPick.value);
      if (!c) return void this.refresh();
      void this.run(() => this.link.call("assistant.setAgent", { conversationId: c.id, agentId: agentPick.value })).then(() => this.refresh());
    };
    setIcon(pill.createSpan({ cls: "scholay-chat-chevron" }), "chevron-down");
    for (const o of config) {
      if (o.category === "mode") {
        bar.createSpan({ cls: "scholay-chat-pick is-label", text: o.values.find((v) => v.value === o.current)?.name ?? o.current ?? "", attr: { title: t("Mode: {mode}", { mode: o.values.find((v) => v.value === o.current)?.name ?? o.current ?? "" }) } });
        continue;
      }
      if (!["model", "thought_level"].includes(o.category) || o.values.length < 2) continue;
      const wrap = bar.createDiv({ cls: "scholay-chat-pick" });
      const sel = wrap.createEl("select", { attr: { "aria-label": o.name } });
      for (const v of o.values) sel.createEl("option", { value: v.value, text: v.name });
      sel.value = o.current ?? "";
      sel.title = `${o.name}: ${o.values.find((v) => v.value === sel.value)?.name ?? sel.value}`;
      sel.onchange = () =>
        void this.run(() =>
          c ? this.link.call("assistant.setConfig", { conversationId: c.id, configId: o.id, value: sel.value }) : agent ? this.link.call("assistant.chooseConfig", { agentId: agent.id, configId: o.id, value: sel.value }) : Promise.resolve(),
        ).then(() => this.refresh());
      setIcon(wrap.createSpan({ cls: "scholay-chat-chevron" }), "chevron-down");
    }
  }

  private renderAgentBanner(root: HTMLElement, agent: Agent | null, offline: boolean) {
    if (offline) {
      root.createDiv({ cls: "scholay-chat-callout is-warning", text: t("Scholay is offline: no turn is sent to an agent. Go online in Scholay's settings to use the assistant.") });
      return true;
    }
    if (!agent) {
      root.createDiv({ cls: "scholay-chat-callout is-warning", text: t("No agent is set up. Add one in Scholay's settings.") });
      return true;
    }
    const s = this.status.get(agent.id);
    if (!s || s === "checking" || s.ok) return false;
    const box = root.createDiv({ cls: "scholay-chat-callout is-error" });
    box.createDiv({ cls: "scholay-title", text: t("{agent} does not answer", { agent: agent.name }) });
    box.createDiv({ cls: "scholay-meta", text: `${s.error ?? ""}${s.stderr ? ` — ${s.stderr.slice(-300)}` : ""}` });
    if (agent.install) {
      box.createDiv({ text: t("Install its ACP command in a terminal, then retry:") });
      const code = box.createDiv({ cls: "scholay-chat-code" });
      code.createEl("code", { text: agent.install });
      const copy = code.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("Copy") } });
      setIcon(copy, "copy");
      copy.onclick = () => void navigator.clipboard.writeText(agent.install!).then(() => new Notice(t("Copied")));
    }
    const retry = box.createEl("button", { text: t("Retry") });
    retry.onclick = () => this.checkAgent(agent, true);
    return true;
  }

  /** An empty conversation: what the assistant can do here, and a few things to ask. */
  private renderWelcome(log: HTMLElement, agent: Agent | null) {
    const w = log.createDiv({ cls: "scholay-chat-welcome" });
    const icon = w.createDiv({ cls: "scholay-chat-welcome-icon" });
    drawAgentMark(icon, agent?.id, (el) => setIcon(el, "bot"));
    w.createDiv({ cls: "scholay-chat-welcome-title", text: agent ? t("Ask {agent} about this project", { agent: agent.name }) : t("Assistant") });
    w.createDiv({
      cls: "scholay-meta",
      text: t("It reads the manuscript, the library and the sources through Scholay's tools. Changes come back as proposals for you to accept or discard."),
    });
    const list = w.createDiv({ cls: "scholay-chat-suggestions" });
    for (const s of suggestions) {
      const b = list.createEl("button", { cls: "scholay-chat-suggestion", text: s.text() });
      b.onclick = () => {
        this.draft = s.text();
        this.turnScope = s.scope;
        void this.refresh().then(() => this.inputEl?.focus());
      };
    }
  }

  /**
   * Choose the scope of an outside agent's session and how long it stays open,
   * then open it: from the menu, the panel, or the command (projectId null: the
   * project in view).
   */
  async pickOutside(projectId: string | null, scope?: Scope) {
    // The dialog starts from the project's last session, not from the defaults.
    const id = projectId ?? (await this.project());
    const last = id ? await this.link.call<LastOutside | null>("assistant.lastOutside", { projectId: id }).catch(() => null) : null;
    const allowed = id ? await this.link.call<{ allowed: boolean }>("assistant.fullAccess", { projectId: id }).then((x) => x.allowed, () => false) : false;
    const offered: Scope[] = allowed ? [...scopes, "full"] : scopes;
    // Full access is never taken over from the last session: it is chosen each time.
    const start = scope ?? (last && last.scope !== "full" ? last.scope : "propose");
    new OutsideDialog(this.app, offered.includes(start) ? start : "propose", last?.until ?? "idle", offered, (s, until) => void this.openOutside(projectId, s, until)).open();
  }

  /** Open a session for an outside agent in a project. */
  async openOutside(projectId: string | null, scope: Scope, until: Until) {
    projectId ??= await this.project();
    if (!projectId) {
      new Notice(t("No project is open. Choose one under Projects, on the left."));
      return;
    }
    const made = await this.run(() => this.link.call<{ conversation: Conversation }>("assistant.openOutside", { projectId, scope, until }));
    if (!made) return;
    this.conversationId = made.conversation.id;
    this.app.workspace.requestSaveLayout();
    await this.refresh();
  }

  /**
   * In place of the composer, for an outside agent's conversation: the open
   * session with its scope, how to start the agent in the project's folder,
   * and Close; or, when none is open, a way to open one again.
   */
  private async renderOutside(root: HTMLElement, projectId: string, running: Job | null, uncertain: Job | null) {
    const panel = root.createDiv({ cls: "scholay-assistant-composer scholay-chat-composer scholay-outside" });
    const sessions = await this.link.call<OutsideSession[]>("assistant.outsideSessions", { projectId }).catch(() => [] as OutsideSession[]);
    const s = running ? sessions.find((x) => x.jobId === running.id) : undefined;
    if (running && s) {
      panel.createDiv({ cls: "scholay-title", text: t("An outside agent's session is open, in scope {scope}", { scope: scopeLabel(s.scope) }) });
      panel.createDiv({
        cls: "scholay-outside-ends",
        text:
          s.until === "closed"
            ? t("Open until you or the agent close it, and at the latest until {time}.", { time: when(s.endsAt) })
            : t("Closes at {time} unless the agent calls a tool before; each call keeps it open two more hours.", { time: when(s.endsAt) }),
        attr: { title: new Date(s.endsAt).toLocaleString() },
      });
      panel.createDiv({
        cls: "scholay-meta",
        text: t("Start the agent in this project's folder, with Scholay's tools added to it. Its tool calls and questions appear here; its changes wait for your review when the session closes."),
      });
      const command = `cd ${JSON.stringify(s.root)} && claude`;
      const code = panel.createDiv({ cls: "scholay-chat-code" });
      code.createEl("code", { text: command });
      const copy = code.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("Copy") } });
      setIcon(copy, "copy");
      copy.onclick = () => void navigator.clipboard.writeText(command).then(() => new Notice(t("Copied")));
      const close = panel.createEl("button", { text: t("Close the session"), cls: "mod-warning" });
      close.onclick = () => void this.run(() => this.link.call("assistant.closeOutside", { jobId: s.jobId })).then(() => this.refresh());
      return;
    }
    if (running) {
      panel.createDiv({ cls: "scholay-meta", text: t("Waiting for another job in this project to end") });
      return;
    }
    panel.createDiv({ cls: "scholay-meta", text: t("No session for an outside agent is open in this project.") });
    const last = await this.link.call<LastOutside | null>("assistant.lastOutside", { projectId }).catch(() => null);
    const row = panel.createDiv({ cls: "scholay-outside-scopes" });
    // A project that never had a session: a button for each scope, each opening the dialog.
    if (!last || last.open) {
      for (const scope of this.offered()) {
        const b = row.createEl("button", { text: t("Open in scope {scope}", { scope: scopeLabel(scope) }), attr: { title: scopeHelp(scope) } });
        b.onclick = () => void this.pickOutside(projectId, scope);
      }
      return;
    }
    // Why the last one ended, then the way to open one as it was.
    const at = last.endedAt ? when(last.endedAt) : "";
    const why =
      last.endedBy === "person"
        ? t("You closed the last session at {time}.", { time: at })
        : last.endedBy === "agent"
          ? t("The agent closed the last session at {time}.", { time: at })
          : last.endedBy === "expired"
            ? t("The last session ended at {time}, two hours after its last tool call.", { time: at })
            : last.endedBy === "limit"
              ? t("The last session ended at {time}, a day after it was opened.", { time: at })
              : last.endedBy === "engine"
                ? // Its record holds when the engine started again, not when it stopped: no time is said.
                  t("The last session ended when the engine stopped.")
                : t("The last session could not be opened.");
    row.before(createDiv({ cls: "scholay-outside-ends", text: why, attr: last.endedAt && last.endedBy !== "engine" ? { title: new Date(last.endedAt).toLocaleString() } : {} }));
    const blocked = uncertain?.id === last.jobId;
    // One click opens Read and Propose again; Apply and Full access are chosen in the dialog each time.
    if (last.scope !== "apply" && last.scope !== "full" && (!blocked || !last.held)) {
      const as = { scope: scopeLabel(last.scope), until: last.until === "closed" ? t("until I close it") : t("two hours after the last tool call") };
      const again = row.createEl("button", { cls: "mod-cta", text: blocked ? t("End it and open again: {scope}, {until}", as) : t("Open again: {scope}, {until}", as), attr: { title: scopeHelp(last.scope) } });
      again.onclick = async () => {
        again.disabled = true;
        // A session the engine's stop cut off is ended first: no other opens while it stands.
        if (blocked && !(await this.run(() => this.link.call("assistant.settle", { jobId: last.jobId })))) return void this.refresh();
        await this.openOutside(projectId, last.scope, last.until);
      };
    }
    if (blocked) {
      if (last.held) panel.createDiv({ cls: "scholay-meta", text: t("A change is held at the gate: decide it under Versions, then end the session above.") });
      return;
    }
    const other = row.createEl("button", { text: t("Open with other choices…") });
    other.onclick = () => void this.pickOutside(projectId);
  }

  /** The composer: the text, files sent with it, the task and scope of the turn, and Send or Stop. */
  private renderComposer(root: HTMLElement, projectId: string, agents: Agent[], agent: Agent | null, running: Job | null, uncertain: boolean, offline: boolean, blocked: boolean, c: Conversation | null, config: Config[]) {
    const composer = root.createDiv({ cls: "scholay-assistant-composer scholay-chat-composer" });
    const box = composer.createDiv({ cls: "scholay-chat-input" });
    // What goes with the turn: the page in front, and files sent with it.
    const chips = box.createDiv({ cls: "scholay-chat-context" });
    this.lookingEl = chips.createDiv({ cls: "scholay-chat-looking" });
    this.paintLooking();
    for (const f of this.attached) {
      const chip = chips.createSpan({ cls: "scholay-chat-file" });
      setIcon(chip.createSpan(), "paperclip");
      chip.createSpan({ text: f.split("/").pop() ?? f, attr: { title: f } });
      const x = chip.createSpan({ cls: "is-clickable", text: "×", attr: { "aria-label": t("Do not send this file") } });
      x.onclick = () => {
        this.attached = this.attached.filter((p) => p !== f);
        void this.refresh();
      };
    }
    const input = (this.inputEl = box.createEl("textarea", { attr: { rows: "1", placeholder: t("Ask the assistant… (@ to refer, / for commands, ⌘↩ for a new line)") } }));
    input.value = this.draft;
    const grow = () => {
      input.style.height = "auto";
      input.style.height = `${Math.min(input.scrollHeight, 260)}px`;
    };
    input.oninput = () => {
      this.draft = input.value;
      grow();
    };
    this.grow = grow;
    window.requestAnimationFrame(grow);
    const suggest = new ComposerSuggest(input, box, (trigger, query) => this.suggestions(trigger, query, projectId), () => {
      this.draft = input.value;
      grow();
    });

    // The pickers wrap to a second row in a narrow panel; the buttons stay together at the right of the last.
    const barRow = box.createDiv({ cls: "scholay-chat-input-bar" });
    const bar = barRow.createDiv({ cls: "scholay-chat-picks" });
    this.renderAgentPickers(bar, c, agents, agent, config);
    // The task holds for this turn only: its requirements and entry skill go with the turn, and it sets the scope the turn starts with.
    const taskWrap = bar.createDiv({ cls: "scholay-chat-pick" });
    const taskSel = taskWrap.createEl("select", { attr: { "aria-label": t("Task of this turn") } });
    for (const x of this.tasks ?? []) taskSel.createEl("option", { value: x.id, text: t(x.name), attr: { title: t(x.summary) } });
    taskSel.value = this.task;
    setIcon(taskWrap.createSpan({ cls: "scholay-chat-chevron" }), "chevron-down");
    const scopeWrap = bar.createDiv({ cls: "scholay-chat-pick" });
    const scopeSel = scopeWrap.createEl("select", { attr: { "aria-label": t("Scope of this turn") } });
    for (const s of this.offered()) scopeSel.createEl("option", { value: s, text: scopeLabel(s) });
    scopeSel.value = this.turnScope;
    scopeSel.title = scopeHelp(this.turnScope);
    scopeWrap.toggleClass("is-full", this.turnScope === "full");
    setIcon(scopeWrap.createSpan({ cls: "scholay-chat-chevron" }), "chevron-down");
    scopeSel.onchange = () => {
      this.turnScope = scopeSel.value as Scope;
      scopeSel.title = scopeHelp(this.turnScope);
      scopeWrap.toggleClass("is-full", this.turnScope === "full");
      this.app.workspace.requestSaveLayout();
    };
    taskSel.onchange = () => {
      this.task = taskSel.value;
      const chosen = this.tasks?.find((x) => x.id === this.task);
      if (chosen) {
        this.turnScope = scopeSel.value = chosen.scope;
        scopeSel.title = scopeHelp(this.turnScope);
      }
    };
    const end = barRow.createDiv({ cls: "scholay-chat-bar-end" });
    const attach = end.createEl("button", { cls: "clickable-icon scholay-chat-bar-icon", attr: { "aria-label": t("Send a file of the project with this turn") } });
    setIcon(attach, "paperclip");
    attach.onclick = () =>
      new FilePicker(this.app, (file) => {
        const rel = projectPathOf(file.path);
        if (rel && !this.attached.includes(rel) && this.attached.length < 10) this.attached.push(rel);
        void this.refresh();
      }).open();
    // Texts saved to use again: one goes into the box; the text in the box can be saved.
    const saved = end.createEl("button", { cls: "clickable-icon scholay-chat-bar-icon", attr: { "aria-label": t("Saved texts") } });
    setIcon(saved, "bookmark");
    saved.onclick = async (ev) => {
      const prompts = await this.link.call<{ id: string; title: string; text: string }[]>("prompts.list", {}).catch(() => []);
      const menu = new Menu();
      for (const p of prompts)
        menu.addItem((i) =>
          i.setTitle(p.title).onClick(() => {
            input.value = this.draft = input.value ? `${input.value}\n${p.text}` : p.text;
            grow();
            input.focus();
          }),
        );
      if (prompts.length) menu.addSeparator();
      menu.addItem((i) =>
        i
          .setTitle(t("Save the text in the box"))
          .setIcon("plus")
          .setDisabled(!input.value.trim())
          .onClick(() => void this.run(() => this.link.call("prompts.save", { title: "", text: input.value.trim() })).then(() => new Notice(t("Saved to use again")))),
      );
      for (const p of prompts) menu.addItem((i) => i.setTitle(t("Remove: {title}", { title: p.title })).setIcon("trash").onClick(() => void this.run(() => this.link.call("prompts.remove", { id: p.id }))));
      menu.showAtMouseEvent(ev);
    };
    if (running) {
      const stop = end.createEl("button", { cls: "scholay-chat-send is-stop", attr: { "aria-label": t("Stop") } });
      setIcon(stop, "square");
      stop.onclick = () => void this.run(() => this.link.call("assistant.stop", { jobId: running.id }));
    }
    const sendBtn = end.createEl("button", { cls: "scholay-chat-send", attr: { "aria-label": running ? t("Queue") : t("Send") } });
    setIcon(sendBtn, running ? "list-plus" : "arrow-up");
    const send = async () => {
      const text = input.value.trim();
      if (!text || sendBtn.disabled) return;
      let conversationId = this.conversationId;
      if (!conversationId) {
        const made = await this.run(() => this.link.call<Conversation>("assistant.start", { projectId, agentId: agent?.id ?? agents[0]?.id }));
        if (!made) return;
        conversationId = this.conversationId = made.id;
      }
      sendBtn.disabled = true;
      const job = await this.run(() =>
        this.link.call<Job>("assistant.send", { conversationId, text, scope: this.turnScope, files: this.attached, ...(this.task !== "general" ? { task: this.task } : {}), ...(this.looking() ? { looking: this.looking() } : {}) }),
      );
      if (job) {
        this.draft = "";
        this.attached = [];
        this.task = "general";
        input.value = "";
      } else sendBtn.disabled = false;
      await this.refresh();
    };
    sendBtn.onclick = () => void send();
    sendBtn.disabled = uncertain || !agents.length || offline || blocked;
    input.onkeydown = (ev) => {
      if (suggest.key(ev)) return;
      if (ev.key !== "Enter" || ev.isComposing || ev.keyCode === 229) return;
      if (ev.metaKey || ev.ctrlKey) {
        // ⌘↩ breaks the line.
        ev.preventDefault();
        input.setRangeText("\n", input.selectionStart, input.selectionEnd, "end");
        input.dispatchEvent(new Event("input"));
      } else if (!ev.shiftKey && !ev.altKey) {
        ev.preventDefault();
        void send();
      }
    };
    if (running?.state === "queued") composer.createDiv({ cls: "scholay-meta", text: t("Waiting for another job in this project to end") });
  }

  /** One turn: the user's message, the agent's stream folded into messages and tool calls, and what the turn did. */
  private async renderTurn(turn: HTMLElement, lines: Line[], job: Job | null, projectId: string, agent: Agent | null, conversationId: string | null) {
    let text = "";
    let thought = "";
    let reply: HTMLElement | null = null;
    let work: HTMLDetailsElement | null = null;
    let lastText: { el: HTMLElement; text: string } | null = null;
    // Thoughts with only tool calls between them are one "Thought"; a turn shows its latest plan only.
    let thoughtEl: HTMLElement | null = null;
    let planEl: HTMLElement | null = null;
    const tools = new Map<string, ToolCall>();
    let thoughts = 0;
    // As Cursor's chat: what the agent did on the way (thoughts, tool calls, notes, what it said meanwhile)
    // is one fold, open while the turn runs and closed when it ends; its last words stand below it.
    const workEl = () => {
      if (work) return work;
      work = turn.createEl("details", { cls: "scholay-chat-work" });
      work.createEl("summary");
      return work;
    };
    const replyEl = () => {
      if (reply && reply.parentElement === work) return reply;
      reply = workEl().createDiv({ cls: "scholay-message is-agent" });
      return reply;
    };
    const step = (label: string, detail: string, warning = false) => {
      const el = workEl().createDiv({ cls: "scholay-chat-step-line" + (warning ? " is-warning" : "") });
      el.createSpan({ cls: "scholay-chat-step-label", text: label });
      if (detail) el.createSpan({ cls: "scholay-chat-step-detail", text: ` ${detail}` });
      reply = null;
      thoughtEl = null;
      return el;
    };
    const flush = async () => {
      if (thought) {
        if (thoughtEl) thoughtEl.appendText(`\n\n${thought}`);
        else {
          const d = replyEl().createEl("details", { cls: "scholay-thought" });
          d.createEl("summary", { text: t("Thought") });
          this.keepFold(d, `${job?.id ?? ""}:thought:${++thoughts}`);
          thoughtEl = d.createDiv({ cls: "scholay-thought-text", text: thought });
        }
        thought = "";
      }
      if (text) {
        thoughtEl = null;
        const body = replyEl().createDiv({ cls: "scholay-message-text" });
        await MarkdownRenderer.render(this.app, text, body, "", this);
        lastText = { el: body, text };
        text = "";
      }
    };
    for (const l of lines) {
      if (l.kind === "user") {
        const u = turn.createDiv({ cls: "scholay-message is-user" });
        const how = [scopeLabel(l.scope), l.task ? t(this.tasks?.find((x) => x.id === l.task)?.name ?? l.task) : "", clock(l.at)].filter(Boolean).join(" · ");
        u.setAttr("title", how);
        // A long message shows its first lines, above all while it stays at the top; a click unfolds it.
        const said = u.createDiv({ cls: "scholay-message-text", text: l.text });
        const id = `${l.jobId ?? ""}:${l.at}`;
        said.toggleClass("is-expanded", this.expanded.has(id));
        said.onclick = () => {
          if (window.getSelection()?.toString()) return;
          if (this.expanded.has(id)) this.expanded.delete(id);
          else this.expanded.add(id);
          said.toggleClass("is-expanded", this.expanded.has(id));
        };
        if (Array.isArray(l.files) && l.files.length) {
          const files = u.createDiv({ cls: "scholay-tags" });
          for (const f of l.files) {
            const chip = files.createSpan({ cls: "scholay-chip scholay-chat-file", attr: { title: f } });
            setIcon(chip.createSpan(), "paperclip");
            chip.createSpan({ text: String(f).split("/").pop() ?? f });
          }
        }
        this.userActions(u, l, projectId, agent, conversationId);
        continue;
      }
      if (l.kind === "update") {
        const u = l.update ?? {};
        if (u.sessionUpdate === "agent_message_chunk" && u.content?.type === "image" && u.content.data) {
          await flush();
          thoughtEl = null;
          replyEl().createEl("img", { cls: "scholay-chat-image", attr: { src: `data:${u.content.mimeType ?? "image/png"};base64,${u.content.data}` } });
        } else if (u.sessionUpdate === "agent_message_chunk") text += u.content?.text ?? "";
        else if (u.sessionUpdate === "agent_thought_chunk") thought += u.content?.text ?? "";
        else if (u.sessionUpdate === "tool_call") {
          await flush();
          const entry: ToolCall = {
            title: u.title ?? "",
            status: u.status ?? "pending",
            kind: u.kind,
            content: Array.isArray(u.content) ? u.content : [],
            rawInput: u.rawInput,
            locations: Array.isArray(u.locations) ? u.locations.filter((x: any) => typeof x?.path === "string") : [],
          };
          entry.el = workEl().createEl("details", { cls: "scholay-tool" });
          reply = null;
          tools.set(u.toolCallId, entry);
          this.paintTool(entry);
          this.keepFold(entry.el, `${job?.id ?? ""}:tool:${u.toolCallId}`);
        } else if (u.sessionUpdate === "tool_call_update") {
          const entry = tools.get(u.toolCallId);
          if (entry) {
            if (u.status) entry.status = u.status;
            if (u.title) entry.title = u.title;
            if (u.kind) entry.kind = u.kind;
            if (Array.isArray(u.content) && u.content.length) entry.content = u.content;
            if (u.rawInput !== undefined) entry.rawInput = u.rawInput;
            if (Array.isArray(u.locations) && u.locations.length) entry.locations = u.locations.filter((x: any) => typeof x?.path === "string");
            this.paintTool(entry);
          }
        } else if (u.sessionUpdate === "plan" && Array.isArray(u.entries)) {
          await flush();
          planEl?.remove();
          const p = (planEl = workEl().createDiv({ cls: "scholay-plan" }));
          reply = null;
          thoughtEl = null;
          p.createDiv({ cls: "scholay-message-label", text: t("Plan") });
          for (const e of u.entries) {
            const row = p.createDiv({ cls: `scholay-plan-item is-${e.status ?? "pending"}` });
            setIcon(row.createSpan(), e.status === "completed" ? "check-circle-2" : e.status === "in_progress" ? "loader" : "circle");
            row.createSpan({ text: e.content });
          }
        }
        continue;
      }
      await flush();
      // An allowed call to a Scholay tool is in the transcript and the ledger; only the rest is shown here.
      if (l.kind === "permission" && !/^allowed: a Scholay tool/.test(l.decision)) step(l.title, l.decision, /^refused|^asked-no/.test(l.decision));
      else if (l.kind === "file") step(`${l.method} ${l.path}`, l.decision, /refused/.test(l.decision));
      else if (l.kind === "system") step(l.text, "", /Held at the gate|failed|lost|outside the project/.test(l.text));
      else if (l.kind === "question") {
        const qa = workEl().createDiv({ cls: "scholay-chat-qa" });
        reply = null;
        thoughtEl = null;
        setIcon(qa.createSpan({ cls: "scholay-chat-qa-icon" }), "message-circle-question");
        const body = qa.createDiv();
        body.createDiv({ cls: "scholay-meta", text: l.question });
        body.createDiv({ cls: "scholay-chat-qa-answer", text: l.answer === "No answer" ? t("No answer") : l.answer });
      }
    }
    await flush();
    const running = !!job && open(job.state);
    const seconds = job?.endedAt && (job.startedAt ?? job.createdAt) ? Math.max(1, Math.round((job.endedAt - (job.startedAt ?? job.createdAt)) / 1000)) : null;
    // The last words stand below the fold once the turn has ended.
    const final = !running ? (lastText as { el: HTMLElement; text: string } | null) : null;
    if (final) {
      const parent = final.el.parentElement;
      turn.appendChild(final.el);
      final.el.addClass("is-final");
      if (parent && !parent.childElementCount) parent.remove();
    }
    const w = work as HTMLDetailsElement | null;
    if (w) {
      const summary = w.querySelector("summary")!;
      if (w.childElementCount <= 1) w.remove();
      else if (running) {
        w.setAttr("open", "");
        this.keepFold(w, `${job?.id ?? ""}:work:running`);
        summary.setText(t("Working"));
        w.addClass("is-running");
        // While it runs, only the latest steps show; the earlier ones wait behind one line.
        const steps = Array.from(w.children).filter((x) => x.tagName !== "SUMMARY");
        const hidden = steps.length - 4;
        if (hidden > 1 && job && !this.unfolded.has(job.id)) {
          for (const x of steps.slice(0, hidden)) x.addClass("is-folded");
          const more = createEl("button", { cls: "scholay-chat-earlier", text: t("{count} earlier steps", { count: hidden }) });
          more.onclick = () => {
            this.unfolded.add(job.id);
            for (const x of steps) x.removeClass("is-folded");
            more.remove();
          };
          summary.insertAdjacentElement("afterend", more);
        }
      } else {
        summary.setText(seconds ? t("Worked for {duration}", { duration: duration(seconds) }) : t("Worked"));
        this.keepFold(w, `${job?.id ?? ""}:work`);
      }
    }
    if (!job) return;
    if (running) {
      const typing = turn.createDiv({ cls: "scholay-typing", attr: { "aria-label": job.state === "queued" ? t("Queued") : t("Running…") } });
      for (let i = 0; i < 3; i++) typing.createSpan();
      if (job.state === "queued") typing.createSpan({ cls: "scholay-meta", text: t("Queued") });
      return;
    }
    // Under the last words: copy them, how the turn ended when it did not complete, and when.
    const foot = turn.createDiv({ cls: "scholay-turn-foot" });
    if (final) {
      const copy = foot.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("Copy") } });
      setIcon(copy, "copy");
      copy.onclick = () => void navigator.clipboard.writeText(final.text).then(() => new Notice(t("Copied")));
    }
    if (job.state !== "completed") {
      const state = job.state === "interrupted" ? (job.stopReason === "cancelled" ? t("Stopped") : job.stopReason === "refused" ? t("Ended after a refusal") : t("Not run")) : job.state === "failed" ? t("Failed") : t("Uncertain");
      foot.createSpan({ cls: `scholay-chat-pill is-${job.state}`, text: state });
    }
    foot.createSpan({ cls: "scholay-turn-time", text: ago(job.endedAt ?? job.createdAt), attr: { title: new Date(job.endedAt ?? job.createdAt).toLocaleString() } });
    if (job.stopReason === "refused")
      turn.createDiv({
        cls: "scholay-chat-note is-warning",
        text: t("The agent ended this turn itself, after a tool of its own was not allowed: {tool}.", { tool: job.refused ?? "" }),
      });
    if (job.error) {
      turn.createDiv({ cls: "scholay-chat-note is-warning", text: job.error });
      const st = agent ? this.status.get(agent.id) : undefined;
      const methods = st && st !== "checking" ? (st.authMethods ?? []) : [];
      if (agent && methods.length && needsSignIn(job.error)) {
        const bar = turn.createDiv({ cls: "scholay-toolbar" });
        for (const m of methods) {
          const b = bar.createEl("button", { text: t("Sign in: {method}", { method: m.name }), attr: m.description ? { title: m.description } : {} });
          b.onclick = () => void this.signIn(agent, m);
        }
      }
    }
    // What the turn did, from the ledger: a line in the fold.
    const ledger = await this.link.call<Entry[]>("assistant.ledger", { jobId: job.id }).catch(() => [] as Entry[]);
    if (ledger.length) {
      const host = (turn.querySelector(".scholay-chat-work") as HTMLElement | null) ?? turn;
      const d = createEl("details", { cls: "scholay-ledger scholay-chat-step-line" });
      if (host === turn) turn.insertBefore(d, turn.querySelector(".is-final") ?? foot);
      else host.appendChild(d);
      const changed = ledger.filter((e) => e.ok && e.effects.length).length;
      const refused = ledger.filter((e) => e.decision === "refused" || e.decision === "asked-no").length;
      const sum = d.createEl("summary");
      this.keepFold(d, `${job.id}:ledger`);
      sum.createSpan({ cls: "scholay-chat-step-label", text: t("Scholay tools") });
      sum.createSpan({ cls: "scholay-chat-step-detail", text: ` ${t("{calls} tool calls · {changed} changed records · {refused} refused", { calls: ledger.length, changed, refused })}` });
      for (const e of ledger)
        d.createDiv({
          cls: e.ok ? "scholay-meta" : "scholay-warning",
          text: `${e.tool}.${e.action} → ${e.operation ?? "?"} · ${e.decision}${e.ok ? "" : ` · ${e.error ?? ""}`}${e.effects.map((x) => ` · ${x.kind}`).join("")}`,
        });
    }
    // What the turn changed: its change set to review, and any proposal its tools made.
    const changed = new Set(ledger.filter((e) => e.ok).flatMap((e) => e.effects.filter((x) => x.kind === "proposal" || x.kind === "version").map((x) => x.id)));
    if (job.changes) changed.add(job.changes);
    for (const id of changed) await this.renderProposal(turn, projectId, id, id === job.changes);
    await this.renderResults(turn, ledger, projectId);
    if (job.gate?.held.length)
      turn.createDiv({ cls: "scholay-chat-note is-warning", text: t("Held at the gate: {paths}. Decide in the Manuscript panel.", { paths: job.gate.held.join(", ") }) });
  }

  private paintTool(entry: ToolCall) {
    const el = entry.el!;
    const wasOpen = el.hasAttribute("open");
    el.empty();
    const outside = entry.locations.some((l) => this.isOutside(l.path));
    const summary = el.createEl("summary");
    setIcon(summary.createSpan({ cls: "scholay-tool-kind" }), toolIcon(entry.kind));
    summary.createSpan({ cls: "scholay-tool-title", text: entry.title || t("Tool call") });
    if (outside) summary.createSpan({ cls: "scholay-chat-pill is-warning", text: t("Outside the project") });
    const state = summary.createSpan({ cls: `scholay-tool-icon is-${entry.status}` });
    setIcon(state, entry.status === "completed" ? "check" : entry.status === "failed" ? "x" : "loader");
    const body = el.createDiv({ cls: "scholay-tool-body" });
    renderToolBody(body, entry, {
      open: (p, line) => void this.openPath(p, line),
      outside: (p) => this.isOutside(p),
      label: (p) => (where.root && p.startsWith("/") ? (relativeInside(where.root, p) ?? p) : p),
    });
    if (wasOpen) el.setAttr("open", "");
    el.toggleClass("is-failed", entry.status === "failed");
    el.toggleClass("is-outside", outside);
    el.toggleClass("is-empty", !body.childElementCount);
  }

  /** Whether a path the agent names lies outside the current project. */
  private isOutside(p: string) {
    if (!where.root || !p.startsWith("/")) return false;
    return relativeInside(where.root, p) === null;
  }

  /** Open a file the agent named: in the editor when it is the project's, otherwise say where it is. */
  private async openPath(p: string, line?: number) {
    const rel = p.startsWith("/") ? (where.root ? relativeInside(where.root, p) : null) : p;
    if (rel === null) return void new Notice(t("Outside the project: {path}", { path: p }));
    const file = this.app.vault.getAbstractFileByPath(vaultPathOf(rel));
    if (!(file instanceof TFile)) return void new Notice(t("The file is missing"));
    await this.app.workspace.getLeaf("tab").openFile(file, { active: true, ...(line ? { eState: { line: Math.max(0, line - 1) } } : {}) });
  }

  /** Sign in to an agent by one of its own methods; the agent runs the sign-in and keeps it. */
  private async signIn(agent: Agent, m: AuthMethod) {
    new Notice(t("Signing in to {agent}: follow its own window or browser.", { agent: agent.name }), 8000);
    const r = await this.run(() => this.link.call("assistant.authenticate", { agentId: agent.id, methodId: m.id }));
    if (r) new Notice(t("Signed in to {agent}", { agent: agent.name }));
    this.checkAgent(agent, true);
  }

  /** Under a message of the person's: send it again, put it back in the box to change, or start a new conversation from it. */
  private userActions(u: HTMLElement, l: Line, projectId: string, agent: Agent | null, conversationId: string | null) {
    const actions = u.createDiv({ cls: "scholay-message-actions is-user" });
    const again = actions.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("Send again") } });
    setIcon(again, "rotate-ccw");
    again.onclick = () => {
      if (!conversationId) return;
      void this.run(() =>
        this.link.call("assistant.send", { conversationId, text: l.text, scope: l.scope, files: Array.isArray(l.files) ? l.files : [], ...(l.task ? { task: l.task } : {}) }),
      ).then(() => this.refresh());
    };
    const edit = actions.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("Edit and send again") } });
    setIcon(edit, "pencil");
    edit.onclick = () => {
      this.reuse(l);
      void this.refresh().then(() => this.inputEl?.focus());
    };
    const branch = actions.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("New conversation from this message") } });
    setIcon(branch, "git-branch");
    branch.onclick = async () => {
      if (!agent) return;
      const made = await this.run(() => this.link.call<Conversation>("assistant.start", { projectId, agentId: agent.id }));
      if (!made) return;
      this.conversationId = made.id;
      this.reuse(l);
      new Notice(t("A new conversation starts without the earlier turns; the message is in the box to change or send."), 8000);
      this.app.workspace.requestSaveLayout();
      await this.refresh();
      this.inputEl?.focus();
    };
    const copy = actions.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("Copy") } });
    setIcon(copy, "copy");
    copy.onclick = () => void navigator.clipboard.writeText(l.text).then(() => new Notice(t("Copied")));
  }
  /** Put a sent message back in the composer, with its scope, task and files. */
  private reuse(l: Line) {
    this.draft = l.text;
    if (scopes.includes(l.scope)) this.turnScope = l.scope;
    this.task = l.task ?? "general";
    this.attached = Array.isArray(l.files) ? [...l.files] : [];
  }

  /** What the composer offers after `/` (the agent's commands) and `@` (chapters, library records, figures and files). */
  private async suggestions(trigger: "@" | "/", query: string, projectId: string): Promise<Suggestion[]> {
    const q = query.toLowerCase();
    if (trigger === "/")
      return this.commands
        .filter((c) => c.name.toLowerCase().startsWith(q))
        .map((c) => ({ icon: "square-slash", label: `/${c.name}`, detail: c.description ?? c.input?.hint ?? undefined, group: t("The agent's commands"), insert: `/${c.name} ` }));
    this.chapters ??= {
      projectId,
      list: this.link
        .call<{ chapters: { path: string; title: string; missing?: boolean }[] }>("manuscript.overview", { projectId })
        .then((o) => o.chapters.filter((c) => !c.missing).map((c) => ({ path: c.path, title: c.title })))
        .catch(() => []),
    };
    const out: Suggestion[] = [];
    for (const ch of (await this.chapters.list).filter((c) => !q || c.title.toLowerCase().includes(q) || c.path.toLowerCase().includes(q)).slice(0, 8))
      out.push({ icon: "scroll-text", label: ch.title, detail: ch.path, group: t("Chapters"), insert: `@${ch.title} `, then: () => this.attach(ch.path) });
    if (q) {
      const found = await this.link
        .call<{ citekey: string; title: string; authors: string; year: string; inScope: boolean }[]>("citations.candidates", { projectId, query, limit: 8 })
        .catch(() => []);
      for (const r of found) out.push({ icon: "book-open", label: r.title || r.citekey, detail: [`@${r.citekey}`, r.authors, r.year].filter(Boolean).join(" · "), group: t("Library"), insert: `[@${r.citekey}] ` });
    }
    const files = this.app.vault
      .getFiles()
      .map((f) => ({ f, rel: projectPathOf(f.path) }))
      .filter((x): x is { f: TFile; rel: string } => !!x.rel && !x.rel.startsWith("manuscript/chapters/") && (!q || x.rel.toLowerCase().includes(q)));
    const isImage = (f: TFile) => /^(png|jpe?g|gif|svg|webp|tiff?|bmp)$/i.test(f.extension);
    for (const x of files.filter((x) => isImage(x.f)).slice(0, 8))
      out.push({ icon: "image", label: x.f.name, detail: x.rel, group: t("Figures and images"), insert: `@${x.f.name} `, then: () => this.attach(x.rel) });
    for (const x of files.filter((x) => !isImage(x.f)).slice(0, 8))
      out.push({ icon: "file", label: x.f.name, detail: x.rel, group: t("Files"), insert: `@${x.f.name} `, then: () => this.attach(x.rel) });
    return out;
  }
  private attach(rel: string) {
    if (this.attached.includes(rel) || this.attached.length >= 10) return;
    this.attached.push(rel);
    void this.refresh();
  }

  /** A question an agent put to the person: choices (with pictures), fields, own words; answered here. */
  private renderQuestion(log: HTMLElement, q: Question) {
    const d = this.drafts.get(q.id) ?? { choices: new Set<string>(), values: {}, text: "" };
    this.drafts.set(q.id, d);
    const box = log.createDiv({ cls: "scholay-chat-card scholay-chat-question is-asking", attr: { "data-waiting-id": q.id } });
    const head = box.createDiv({ cls: "scholay-chat-card-head" });
    setIcon(head.createSpan(), "message-circle-question");
    head.createSpan({ cls: "scholay-title", text: q.question });
    const reply = (answer: { choices?: string[]; values?: Record<string, string>; text?: string } | null) =>
      void this.run(() => this.link.call("assistant.reply", { questionId: q.id, answer })).then(() => this.refresh());
    const words = !!q.allowText || (!q.options?.length && !q.fields?.length);
    const oneClick = !q.multiple && !q.fields?.length && !words;
    if (q.options?.length) {
      const grid = box.createDiv({ cls: "scholay-chat-options" + (q.options.some((o) => o.image) ? " has-images" : "") });
      for (const o of q.options) {
        const b = grid.createEl("button", { cls: "scholay-chat-option" + (d.choices.has(o.id) ? " is-chosen" : "") });
        if (o.image) {
          const file = this.app.vault.getAbstractFileByPath(vaultPathOf(o.image));
          if (file instanceof TFile) b.createEl("img", { attr: { src: this.app.vault.getResourcePath(file), alt: o.label } });
        }
        b.createDiv({ cls: "scholay-chat-option-label", text: o.label });
        if (o.description) b.createDiv({ cls: "scholay-meta", text: o.description });
        b.onclick = () => {
          if (oneClick) return reply({ choices: [o.id] });
          if (d.choices.has(o.id)) d.choices.delete(o.id);
          else {
            if (!q.multiple) d.choices.clear();
            d.choices.add(o.id);
          }
          void this.refresh();
        };
      }
    }
    for (const f of q.fields ?? []) {
      const row = box.createDiv({ cls: "scholay-chat-field" });
      row.createEl("label", { text: f.label + (f.required ? " *" : "") });
      if (f.type === "choice" && f.options?.length) {
        const sel = row.createEl("select", { cls: "dropdown" });
        sel.createEl("option", { value: "", text: "—" });
        for (const v of f.options) sel.createEl("option", { value: v, text: v });
        sel.value = d.values[f.id] ?? "";
        sel.onchange = () => (d.values[f.id] = sel.value);
      } else {
        const input = row.createEl("input", { type: f.type === "number" ? "number" : "text" });
        input.value = d.values[f.id] ?? "";
        input.oninput = () => (d.values[f.id] = input.value);
      }
    }
    if (words) {
      const area = box.createEl("textarea", { cls: "scholay-chat-answer", attr: { rows: "2", placeholder: t("Your answer") } });
      area.value = d.text;
      area.oninput = () => (d.text = area.value);
    }
    const bar = box.createDiv({ cls: "scholay-toolbar" });
    if (!oneClick) {
      const sendIt = bar.createEl("button", { text: t("Send the answer"), cls: "mod-cta" });
      sendIt.onclick = () => reply({ choices: [...d.choices], values: d.values, text: d.text });
    }
    const no = bar.createEl("button", { text: t("Decline") });
    no.onclick = () => reply(null);
  }

  /** Cards for what a turn made: a build with its outputs, a deck, artefacts or an analysis run, each with Open. */
  private async renderResults(turn: HTMLElement, ledger: Entry[], projectId: string) {
    let any = false;
    for (const e of ledger) {
      if (!e.ok) continue;
      for (const x of e.effects) {
        if (e.operation === "outputs.build" && x.kind === "build") any = (await this.renderBuildCard(turn, projectId, x.id)) || any;
        else if (e.operation === "artefacts.deck" || e.operation === "artefacts.create" || e.operation === "analysis.run") {
          const prefix = e.operation === "artefacts.deck" ? "deck" : e.operation === "analysis.run" ? "analysis" : "artifact";
          await this.renderCandidateCard(turn, projectId, `${prefix}-${x.id}`, e.operation);
          any = true;
        }
      }
    }
    if (any) turn.dataset.outputs = "1";
  }
  private async renderBuildCard(turn: HTMLElement, projectId: string, buildId: string) {
    this.builds ??= this.link.call<{ builds: Build[] }>("outputs.builds", { projectId }).then((r) => r.builds, () => []);
    const b = (await this.builds).find((x) => x.id === buildId);
    if (!b) return false;
    const card = turn.createDiv({ cls: `scholay-chat-card scholay-chat-result is-${b.status}` });
    const head = card.createDiv({ cls: "scholay-chat-card-head" });
    setIcon(head.createSpan({ cls: b.status === "running" ? "scholay-spin" : "" }), b.status === "running" ? "loader" : b.status === "failed" ? "alert-triangle" : "file-check-2");
    head.createSpan({ cls: "scholay-title", text: t("Build: {formats}", { formats: b.formats.map((f) => f.toUpperCase()).join(", ") }) });
    head.createSpan({ cls: `scholay-chat-pill is-${b.status}`, text: b.status === "candidate" ? t("Candidate") : b.status === "running" ? t("Running…") : b.status === "failed" ? t("Failed") : b.status });
    const steps = card.createDiv({ cls: "scholay-chat-steps" });
    for (const s of b.steps) {
      const row = steps.createDiv({ cls: `scholay-chat-step is-${s.status}` });
      setIcon(row.createSpan(), s.status === "passed" ? "check" : s.status === "failed" ? "x" : s.status === "running" ? "loader" : "circle");
      row.createSpan({ text: s.detail ? `${s.name} — ${s.detail.split("\n")[0]}` : s.name });
    }
    if (b.error) card.createDiv({ cls: "scholay-chat-note is-warning", text: b.error });
    for (const o of b.outputs) {
      const row = card.createDiv({ cls: "scholay-chat-file-row" });
      setIcon(row.createSpan(), /\.pdf$/i.test(o.path) ? "file-text" : /\.docx?$/i.test(o.path) ? "file-type" : "file");
      row.createSpan({ cls: "scholay-chat-file-name", text: o.path.split("/").pop() ?? o.path });
      const openIt = row.createEl("button", { text: t("Open") });
      openIt.onclick = () => void this.run(() => this.link.call("outputs.open", { projectId, buildId: b.id, path: o.path }));
      const reveal = row.createEl("button", { cls: "clickable-icon", attr: { "aria-label": t("Show in folder") } });
      setIcon(reveal, "folder-open");
      reveal.onclick = () => void this.run(() => this.link.call("outputs.reveal", { projectId, buildId: b.id, path: o.path }));
    }
    const more = card.createEl("button", { cls: "scholay-chat-link", text: t("Review in the Output panel") });
    more.onclick = () => (this.app as any).commands?.executeCommandById?.("scholay-workbench:open-output");
    return true;
  }
  private async renderCandidateCard(turn: HTMLElement, projectId: string, folder: string, operation: string) {
    const m = await this.link.call<{ title?: string; files?: { path: string; size?: number }[]; slides?: number }>("candidates.manifest", { projectId, folder }).catch(() => null);
    const card = turn.createDiv({ cls: "scholay-chat-card scholay-chat-result" });
    const head = card.createDiv({ cls: "scholay-chat-card-head" });
    setIcon(head.createSpan(), operation === "artefacts.deck" ? "presentation" : operation === "analysis.run" ? "flask-conical" : "files");
    head.createSpan({ cls: "scholay-title", text: m?.title ?? (operation === "analysis.run" ? t("Analysis run") : t("Artefacts")) });
    if (m?.slides) head.createSpan({ cls: "scholay-chat-pill", text: t("{count} slides", { count: m.slides }) });
    const files = [...(m?.files ?? [])].sort((a, b) => Number(/preview\.html$/.test(b.path)) - Number(/preview\.html$/.test(a.path)));
    for (const f of files.slice(0, 12)) {
      const row = card.createDiv({ cls: "scholay-chat-file-row" });
      setIcon(row.createSpan(), /\.pptx$/i.test(f.path) ? "presentation" : /\.html?$/i.test(f.path) ? "globe" : "file");
      row.createSpan({ cls: "scholay-chat-file-name", text: f.path });
      const openIt = row.createEl("button", { text: t("Open") });
      openIt.onclick = () => void this.run(() => this.link.call("candidates.open", { projectId, folder, path: f.path }));
    }
    const reveal = card.createEl("button", { cls: "scholay-chat-link", text: t("Show the folder") });
    reveal.onclick = () => void this.run(() => this.link.call("candidates.reveal", { projectId, folder }));
  }

  /** A proposal as a difference, with Accept and Discard while it is open. */
  private async renderProposal(turn: HTMLElement, projectId: string, changeId: string, turnSet = false) {
    const change = await this.link.call<any>("manuscript.proposal", { projectId, changeId }).catch(() => null);
    // A turn's change set that is all decided is gone from the records: said in a line.
    if (!change) {
      if (turnSet) turn.createDiv({ cls: "scholay-chat-note", text: t("These changes are settled") });
      return;
    }
    // A turn's change set: reviewed by file and by hunk.
    if (change.turn) {
      const card = turn.createDiv({ cls: "scholay-chat-card" });
      await renderChangeReview(card, { link: this.link, projectId, changeId, openFile: (rel) => void this.openPath(rel) });
      return;
    }
    const box = turn.createDiv({ cls: `scholay-proposal scholay-chat-card is-${change.status}` });
    const head = box.createDiv({ cls: "scholay-chat-card-head" });
    setIcon(head.createSpan(), change.status === "accepted" ? "check-circle-2" : change.status === "conflict" ? "alert-triangle" : "git-pull-request");
    const status = change.status === "accepted" ? t("Applied") : change.status === "conflict" ? t("No longer applies") : t("Open proposal");
    head.createSpan({ cls: "scholay-title", text: status });
    if (change.reason) box.createDiv({ cls: "scholay-meta", text: change.reason });
    for (const e of change.edits ?? []) {
      box.createDiv({ cls: "scholay-path", text: e.path });
      const diff = box.createDiv({ cls: "scholay-diff" });
      if (e.before) diff.createDiv({ cls: "is-before", text: e.before });
      diff.createDiv({ cls: "is-after", text: e.after });
    }
    renderBrought(box, change);
    if (change.status === "proposed") {
      const bar = box.createDiv({ cls: "scholay-toolbar" });
      const accept = bar.createEl("button", { text: t("Accept"), cls: "mod-cta" });
      accept.onclick = () => void this.run(() => this.link.call("manuscript.accept", { projectId, changeId })).then(() => this.refresh());
      const discard = bar.createEl("button", { text: t("Discard") });
      discard.onclick = () => void this.run(() => this.link.call("manuscript.discard", { projectId, changeId })).then(() => this.refresh());
    }
  }

  /** A question the policy put to the user during a turn; an acceptance shows its difference. */
  private async renderAsk(log: HTMLElement, a: Ask, projectId: string) {
    const box = log.createDiv({ cls: "scholay-chat-card scholay-ask is-asking", attr: { "data-waiting-id": a.id } });
    const head = box.createDiv({ cls: "scholay-chat-card-head" });
    setIcon(head.createSpan(), "shield-question");
    // The engine says what the call will do (the catalogue's `ask`); the operation's name is the fallback.
    const what = a.said ? t(a.said.text, a.said.vars) : t("The assistant asks to run {operation}.", { operation: a.operation });
    head.createSpan({ cls: "scholay-title", text: what });
    if (a.said?.items?.length) {
      const list = box.createEl("ul", { cls: "scholay-ask-items" });
      for (const item of a.said.items.slice(0, 20)) list.createEl("li", { text: item });
      if (a.said.items.length > 20) list.createEl("li", { text: t("and {count} more", { count: a.said.items.length - 20 }) });
    }
    const change = a.operation === "manuscript.accept" && typeof a.input.changeId === "string"
      ? await this.link.call<any>("manuscript.proposal", { projectId, changeId: a.input.changeId }).catch(() => null)
      : null;
    if (change) {
      if (change.reason) box.createDiv({ cls: "scholay-meta", text: change.reason });
      for (const e of change.edits ?? []) {
        box.createDiv({ cls: "scholay-path", text: e.path });
        const diff = box.createDiv({ cls: "scholay-diff" });
        if (e.before) diff.createDiv({ cls: "is-before", text: e.before });
        diff.createDiv({ cls: "is-after", text: e.after });
      }
      renderBrought(box, change);
    }
    // The call as the agent made it, for whoever wants to check it.
    const details = box.createEl("details", { cls: "scholay-ask-details" });
    details.createEl("summary", { text: t("Details") });
    details.createEl("pre", { cls: "scholay-version-text", text: `${a.operation === "agent.ownTool" ? "" : `${a.operation}\n`}${JSON.stringify(a.input, null, 1).slice(0, 2000)}` });
    const bar = box.createDiv({ cls: "scholay-toolbar" });
    const yes = bar.createEl("button", { text: t("Allow"), cls: "mod-cta" });
    yes.onclick = () => void this.run(() => this.link.call("assistant.answer", { askId: a.id, yes: true }));
    // An acceptance is asked each time; anything else may be allowed for the rest of the turn or session.
    if (a.operation !== "manuscript.accept" && a.operation !== "changes.accept") {
      const always = bar.createEl("button", { text: t("Allow for this conversation") });
      always.onclick = () => void this.run(() => this.link.call("assistant.answer", { askId: a.id, yes: true, always: true }));
    }
    const no = bar.createEl("button", { text: t("Decline") });
    no.onclick = () => void this.run(() => this.link.call("assistant.answer", { askId: a.id, yes: false }));
    this.settle(box, a.id);
  }
}

/** Files a proposal brings with its text (a figure): written together with it when it is accepted, each in a line. */
function renderBrought(box: HTMLElement, change: { files?: { path: string; size?: number; candidate: string; file: string }[] }) {
  for (const f of change.files ?? [])
    box.createDiv({ cls: "scholay-path", text: t("Brings the file {path} ({bytes} bytes), from {candidate}", { path: f.path, bytes: f.size ?? 0, candidate: `${f.candidate}/${f.file}` }) });
}

/** Open a session for an outside agent: its scope, and how long it stays open. */
class OutsideDialog extends Modal {
  constructor(
    app: App,
    private chosenScope: Scope,
    private until: Until,
    private readonly offered: Scope[],
    private readonly chosen: (s: Scope, until: Until) => void,
  ) {
    super(app);
  }
  override onOpen() {
    this.setTitle(t("Open a session for an outside agent"));
    const el = this.contentEl;
    el.empty();
    if (this.chosenScope === "full") this.until = "idle";
    const scope = new Setting(el).setName(t("Scope of the outside agent's session")).setDesc(scopeHelp(this.chosenScope));
    scope.addDropdown((d) => {
      for (const s of this.offered) d.addOption(s, scopeLabel(s));
      d.setValue(this.chosenScope).onChange((v) => {
        this.chosenScope = v as Scope;
        scope.setDesc(scopeHelp(this.chosenScope));
        // A session with full access closes two hours after its last tool call; it is not kept open until closed.
        this.onOpen();
      });
    });
    const lasts = new Setting(el).setName(t("How long it stays open"));
    const help = (u: Until) =>
      u === "closed"
        ? t("At the latest a day after it is opened. While it is open, Assistant turns in this project wait.")
        : t("It closes by itself two hours after the agent's last tool call.");
    lasts.setDesc(help(this.until));
    lasts.addDropdown((d) => {
      d.addOption("idle", t("Two hours after the last tool call"));
      if (this.chosenScope !== "full") d.addOption("closed", t("Until I close it"));
      d.setValue(this.until).onChange((v) => {
        this.until = v as Until;
        lasts.setDesc(help(this.until));
      });
    });
    el.createDiv({
      cls: "setting-item-description",
      text:
        this.chosenScope === "full"
          ? t("It also ends when you close it, when the agent closes it, or when the engine stops. Its changes are applied when it closes, without a review.")
          : t("It also ends when you close it, when the agent closes it, or when the engine stops. Its changes wait for your review."),
    });
    new Setting(el)
      .addButton((b) => b.setButtonText(t("Cancel")).onClick(() => this.close()))
      .addButton((b) =>
        b
          .setButtonText(t("Open the session"))
          .setCta()
          .onClick(() => {
            this.close();
            this.chosen(this.chosenScope, this.until);
          }),
      );
  }
  override onClose() {
    this.contentEl.empty();
  }
}

/** Choose a file of the vault to send with a turn. */
class FilePicker extends FuzzySuggestModal<TFile> {
  constructor(
    app: App,
    private readonly chosen: (file: TFile) => void,
  ) {
    super(app);
    this.setPlaceholder(t("A file of this project"));
  }
  getItems() {
    return this.app.vault.getFiles().filter((f) => projectPathOf(f.path) !== null);
  }
  getItemText(f: TFile) {
    return f.path;
  }
  onChooseItem(f: TFile) {
    this.chosen(f);
  }
}
