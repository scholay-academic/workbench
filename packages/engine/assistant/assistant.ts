/**
 * The assistant (plan, 5): conversations, jobs, the transcript, the ledger and
 * the policy, around door 2 (the agent, over ACP) and door 3 (Scholay's tools,
 * reached through the shim the agent starts).
 *
 * One job runs at a time per project, oldest first. A job is a turn: a fixed
 * point, the project marked as running a job (so the gate holds any write
 * that is not a Scholay operation), the prompt, and a fixed point again at the
 * end. Nothing is ever sent twice on its own.
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { AgentSchema, acceptingOps, ownToolAsk, decide, defaultAgents, outsideAgentId, type OutsideUntil, refusalReason, turnInstructions, type Agent, type Conversation, type Decision, type Job, type LedgerEntry, type TranscriptLine, type TurnScope, answerText, type Answer, type QuestionInput, type Looking } from "../../core/assistant.ts";
import { tr, translate, type MessageVars } from "../../core/i18n.ts";
import { agentPath, writePrivateFileSync } from "../kernel/platform.ts";
import { AcpConnection, AcpError, currentOf, optionOf, valuesOf, type ConfigOption, type McpServer } from "../doors/acp/connection.ts";
import type { Host, Operation, Said } from "../catalogue.ts";
import { OperationError } from "../errors.ts";
import { engineVersion, type Engine } from "../engine.ts";
import { digest, readReplaced, renameOver, renameOverSync, statReplaced } from "../kernel/files.ts";
import { projectPath } from "../projects/config.ts";
import { datasetVersions } from "../projects/datasets.ts";
import { agentTools, type AgentTool } from "./tools.ts";

const noHost: Host = {
  has: () => false,
  request: () => Promise.reject(new OperationError("unavailable", "An assistant has no interface")),
};

/** How long a tool call waits for the user's answer before it is told no answer came. */
/** How long an agent's call waits on the person before it is told the request is still open (read each time, for tests). */
const askMs = () => Number(process.env.SCHOLAY_ASK_MS ?? 50_000);
/** How long an agent's request for a tool of its own waits on the person before it counts as a no. */
const ownAskMs = () => Number(process.env.SCHOLAY_OWN_ASK_MS ?? 10 * 60_000);
/** How long a question to the person waits for an answer. */
const questionMs = Number(process.env.SCHOLAY_QUESTION_MS ?? 30 * 60_000);
/** How long one tool call waits for that answer: under the minute some agents give a tool call. */
const questionWaitMs = Number(process.env.SCHOLAY_QUESTION_WAIT_MS ?? 45_000);
/** How long an outside agent's session stays open after its last tool call (outside-agent-sessions.md, 3.4). */
const outsideIdleMs = Number(process.env.SCHOLAY_OUTSIDE_IDLE_MS ?? 2 * 60 * 60_000);
/**
 * The longest a session kept open until closed stays open, counted from its
 * opening: a forgotten one keeps neither the project busy nor its token on disk
 * past a day (3.4, choice 7.3). The engine does not stop while a session is
 * open, so without it nothing would end such a session once Obsidian is closed.
 */
const outsideMaxMs = Number(process.env.SCHOLAY_OUTSIDE_MAX_MS ?? 24 * 60 * 60_000);
/** The file the shim of an outside agent reads its token from, in the data folder. */
export const outsideSessionsFile = "outside-sessions.json";
/** One open outside session, as the shim reads it. */
export type OutsideEntry = { jobId: string; projectId: string; root: string; token: string; scope: TurnScope; openedAt: number };

/** The most of one tool result sent back to an agent. */
const resultChars = 100_000;

const digestOf = (v: unknown) => createHash("sha256").update(JSON.stringify(v ?? null)).digest("hex");
/** A span as the transcript says it: "2 hours", "a day"; a short one, set in tests, in seconds. */
const hours = (ms: number) => {
  if (ms === 24 * 3_600_000) return "a day";
  if (ms < 3_600_000) return `${Math.round(ms / 1000)} seconds`;
  const h = +(ms / 3_600_000).toFixed(1);
  return h === 1 ? "an hour" : `${h} hours`;
};

/** Where the MCP shim is: beside the bundled engine, or in the source tree. */
function shimPath() {
  const candidates = [
    path.join(path.dirname(process.argv[1] ?? ""), "shim.mjs"),
    fileURLToPath(new URL("../doors/mcp/shim.mjs", import.meta.url)),
    fileURLToPath(new URL("./shim.mjs", import.meta.url)),
  ];
  return candidates.find((p) => fs.existsSync(p)) ?? candidates[1]; // fs-direct: a file shipped with the engine
}

/** An agent started from Obsidian inherits a short PATH; add the usual places for command-line tools. */
function agentEnv(): NodeJS.ProcessEnv {
  return { ...process.env, PATH: agentPath() };
}

/**
 * A Scholay tool call as an agent titles it: `mcp.scholay.manuscript` (Codex),
 * `Run mcp_scholay_manuscript` (Antigravity), `mcp__scholay__manuscript`, or
 * `scholay-manuscript: manuscript` (Cursor, which names the tool twice). The
 * whole title must be the tool's name, so a shell command never passes for one.
 */
export const scholayTitle = /^\s*(?:(?:Run\s+)?mcp(?:\.|__|_|:)scholay(?:\.|__|_|:)([a-z_]+)|scholay-([a-z_]+):\s*\2)\s*$/i;

/** The Scholay tool a title names, or null. */
export function scholayTitleName(title: string): string | null {
  const m = scholayTitle.exec(title);
  return m ? (m[1] ?? m[2] ?? null) : null;
}

/**
 * The tool name an agent's adapter states for a tool call in its own metadata,
 * `_meta.<adapter>.toolName`, whichever the adapter. The model cannot set it.
 * An adapter whose agent reaches every MCP tool through one tool of its own
 * states that tool (`use_tool`); the tool meant is then the one the call's
 * input names, see `dispatchedToolName`.
 */
export function statedToolName(toolCall: { _meta?: unknown; rawInput?: unknown } | undefined): string | undefined {
  const meta = toolCall?._meta;
  if (!meta || typeof meta !== "object") return undefined;
  for (const v of Object.values(meta as Record<string, unknown>)) if (v && typeof v === "object" && typeof (v as any).toolName === "string") return (v as any).toolName;
  return dispatchedToolName(toolCall);
}

/**
 * The tool a dispatching call is for. Some agents call an MCP tool through
 * one tool of their own: the adapter's metadata says the call is `use_tool`,
 * and its input names the server and the tool (`tool_name: "scholay__project"`).
 * Only the adapter's word makes a call a dispatch, so a shell command whose
 * input or title is shaped the same way never passes; a dispatch can reach an
 * MCP tool and nothing else, and what a Scholay tool does is decided by the
 * policy when it runs. Stated as `mcp__<server>__<tool>`; undefined when the
 * call is not a dispatch or names no tool.
 */
export function dispatchedToolName(toolCall: { _meta?: unknown; rawInput?: unknown } | undefined): string | undefined {
  const meta = toolCall?._meta;
  if (!meta || typeof meta !== "object") return undefined;
  const dispatch = Object.values(meta as Record<string, unknown>).some((v) => v && typeof v === "object" && ((v as any).kind === "use_tool" || (v as any).name === "use_tool"));
  const named = (toolCall?.rawInput as { tool_name?: unknown } | undefined)?.tool_name;
  if (!dispatch || typeof named !== "string") return undefined;
  const m = /^([a-z0-9-]+)__([a-z_]+)$/i.exec(named.trim());
  // A name that is not a server's tool is stated as it is: it names no Scholay tool, and the title is not trusted in its place.
  return m ? `mcp__${m[1]}__${m[2]}` : named;
}

/**
 * The Scholay tool a tool call names, or null. Some agents title an MCP call
 * for people (`scholay: manuscript`), a form a shell command could also take,
 * so such a title is not trusted. When an adapter states the tool's name in
 * its metadata, only that name counts; otherwise the title must be the tool's
 * whole name. The same rule for every agent.
 */
export function scholayToolOf(title: string, toolCall: { _meta?: unknown; rawInput?: unknown } | undefined, knownName?: string): string | null {
  const stated = statedToolName(toolCall) ?? knownName;
  const name = typeof stated === "string" ? stated : title;
  return scholayTitleName(name);
}

type Link = {
  agent: Agent;
  conn: AcpConnection;
  /** Session → conversation. */
  sessions: Map<string, string>;
  /** Sessions whose history is being replayed by session/load; their updates are not written again. */
  replaying: Set<string>;
  /** Tool call titles by id, for permission requests that carry only the id. */
  titles: Map<string, string>;
  /** Tool names an agent's adapter stated for its tool calls, by id. */
  toolNames: Map<string, string>;
  /** Files outside the project that the agent's own tools reached, already told: tool call id and path. */
  outside: Set<string>;
};

/** A file an edit tool of the agent's own named: its text before the agent touched it, and the digest its last finished edit left. */
type Touched = { original: string | null; agent: string | null };
type Running = {
  jobId: string;
  /** Stops watching the project's files for this turn. */
  unwatch?: () => void;
  conversationId: string;
  sessionId?: string;
  link?: Link;
  scope: TurnScope;
  told: Set<string>;
  stopAsked?: boolean;
  /** The last tool of the agent's own that was refused in this turn, by its title. */
  refused?: string;
  sent?: boolean;
  /** Files the agent's own edit tools named, by project path (design, 4). */
  touched: Map<string, Touched>;
  /** The files each of those tool calls named. */
  editCalls: Map<string, string[]>;
  /** Operations the person allowed for the rest of this conversation's turn or session. */
  allowed?: Set<string>;
  /** Set when the turn ends, a stop is asked or the session closes, as its open asks are answered no: no ask is put after it. */
  ended?: boolean;
  /** For an outside agent's session: what ends it, and its token. */
  outside?: { token: string; root: string; until: OutsideUntil; endsAt: number; timer: NodeJS.Timeout | null; unwatch: () => void; closing?: Promise<Job> };
};
type QuestionResult = { questionId: string; answered: boolean; pending: boolean; answer: Answer | null; text: string };
type PendingQuestion = QuestionInput & { id: string; jobId: string; conversationId: string; at: number; resolve: (a: Answer | null) => void };
type Ask = {
  id: string;
  jobId: string;
  conversationId: string;
  tool: string;
  action: string;
  operation: string;
  input: Record<string, unknown>;
  /** What the operation will do, in the person's words (the catalogue's `ask`). */
  said?: Said;
  /** The call it answers: the same operation with the same fields asks no second time. */
  key: string;
  at: number;
  /** Set when the person answered after the agent stopped waiting; the agent's next same call takes it. */
  answer?: boolean;
  resolve: (yes: boolean) => void;
};

/** A transcript line without its time, which is stamped when it is written. */
type LineInput = TranscriptLine extends infer T ? (T extends TranscriptLine ? Omit<T, "at"> & { at?: number } : never) : never;

export type ConfigView = { id: string; name: string; category: string; current: string | null; values: { value: string; name: string }[] };

const viewOf = (o: ConfigOption): ConfigView => ({ id: o.id, name: o.name ?? o.id, category: o.category ?? "", current: currentOf(o), values: valuesOf(o) });

export class Assistant {
  private links = new Map<string, Promise<Link>>();
  private tokens = new Map<string, string>(); // token → conversation
  private tokenOf = new Map<string, string>(); // conversation → token
  private running = new Map<string, Running>(); // project → the job running
  private asks = new Map<string, Ask>();
  private questions = new Map<string, PendingQuestion>();
  private answers = new Map<string, { jobId: string; conversationId: string; final: Promise<QuestionResult> }>();
  private configs = new Map<string, ConfigOption[]>(); // conversation → the agent's options for its session
  private door: { port: number } | null = null;
  private toolList: AgentTool[] | null = null;
  private pumping = new Set<string>();
  private closed = false;
  /** How long an outside session stays open after its last tool call; tests shorten it. */
  outsideIdleMs = outsideIdleMs;
  /** The longest a session kept open until closed stays open; tests shorten it. */
  outsideMaxMs = outsideMaxMs;

  constructor(private readonly engine: Engine) {}

  private get store() {
    return this.engine.store;
  }
  private emit(conversationId: string, extra: Record<string, unknown> = {}) {
    this.engine.events.emit({ type: "assistant/changed", conversationId, ...extra });
  }

  /** Whether a job is queued or running anywhere. */
  busy() {
    return this.running.size > 0 || this.store.rows<Job>("jobs", "WHERE state IN ('queued','starting','running')").length > 0;
  }

  /** Door 1's port, which the shim connects back to. Set once the server listens. */
  setDoor(port: number) {
    this.door = { port };
  }

  // Agents -----------------------------------------------------------------

  agents(): Agent[] {
    const saved = this.store.setting<Agent[] | null>("assistant.agents", null);
    // An agent Scholay added later appears in a saved list too, unless the user removed it.
    const removed = this.store.setting<string[]>("assistant.removedAgents", []);
    const list = saved ? [...saved, ...defaultAgents.filter((d) => !saved.some((a) => a.id === d.id) && !removed.includes(d.id))] : defaultAgents;
    // Scholay's recommendation and install line for a known agent are Scholay's, so they follow the current text.
    return list.map((a) => {
      const known = defaultAgents.find((d) => d.id === a.id && d.command === a.command);
      return AgentSchema.parse(known ? { ...a, recommended: known.recommended ?? a.recommended, install: known.install ?? a.install, signIn: known.signIn ?? a.signIn } : a);
    });
  }
  agent(id: string) {
    const a = this.agents().find((x) => x.id === id);
    if (!a) throw new OperationError("not_found", tr("There is no such agent"));
    return a;
  }
  saveAgent(input: Agent) {
    const a = AgentSchema.parse(input);
    if (!/^[a-z0-9][a-z0-9-]*$/.test(a.id)) throw new OperationError("invalid_input", tr("An agent's id is lower-case letters, digits and hyphens"));
    const all = this.agents().filter((x) => x.id !== a.id);
    this.store.setSetting("assistant.agents", [...all, a]);
    const removed = this.store.setting<string[]>("assistant.removedAgents", []);
    if (removed.includes(a.id)) this.store.setSetting("assistant.removedAgents", removed.filter((x) => x !== a.id));
    // A changed command takes effect on the next connection.
    void this.disconnect(a.id);
    return a;
  }
  removeAgent(id: string) {
    const all = this.agents();
    if (!all.some((a) => a.id === id)) throw new OperationError("not_found", tr("There is no such agent"));
    this.store.setSetting("assistant.agents", all.filter((a) => a.id !== id));
    const removed = this.store.setting<string[]>("assistant.removedAgents", []);
    if (!removed.includes(id)) this.store.setSetting("assistant.removedAgents", [...removed, id]);
    void this.disconnect(id);
  }
  /**
   * Whether a turn or an outside session may be given the scope `full` in a project (full-access-scope.md). Off by
   * default. In such a job the agent's own tools run without an ask; in any other they are put to the person.
   */
  fullAccess(projectId: string) {
    return this.store.setting<boolean>(`assistant.fullAccess.${projectId}`, false);
  }
  setFullAccess(projectId: string, allowed: boolean) {
    this.engine.projects.get(projectId);
    this.store.setSetting(`assistant.fullAccess.${projectId}`, allowed);
  }
  /** The scope `full` is taken only where the person allowed it for the project; the engine says no, not only the interface. */
  private mayUse(projectId: string, scope: TurnScope) {
    if (scope === "full" && !this.fullAccess(projectId)) throw new OperationError("refused", tr("Full access is not allowed in this project; allow it in Scholay's settings first"));
  }

  /** Connect to an agent, or say why it cannot be reached. Once it answers, what it offers (its models) is asked for in the background. */
  async status(agentId: string, refresh = false) {
    const agent = this.agent(agentId);
    try {
      const link = await this.connect(agent);
      void this.probe(link, refresh);
      return { ok: true as const, info: link.conn.info, stderr: link.conn.stderr.toString().slice(-1000) };
    } catch (e: any) {
      return { ok: false as const, error: e?.message ?? String(e), stderr: String(e?.data ?? "").slice(-2000) };
    }
  }

  /** What an agent last reported it offers for a session (models, effort and the rest), kept so that a choice can be made before a session opens. */
  private agentOptions(agentId: string) {
    return this.store.setting<ConfigOption[] | null>(`assistant.options.${agentId}`, null);
  }
  private rememberOptions(agentId: string, options: ConfigOption[] | undefined) {
    if (!options?.length) return;
    this.store.setSetting(`assistant.optionsAt.${agentId}`, Date.now());
    if (JSON.stringify(options) === JSON.stringify(this.agentOptions(agentId))) return;
    this.store.setSetting(`assistant.options.${agentId}`, options);
    this.engine.events.emit({ type: "assistant/agent", agentId });
  }
  /** The person's choices among an agent's settings (its model, its effort), applied to every session it opens. Never its mode. */
  private choices(agentId: string) {
    return this.store.setting<Record<string, string>>(`assistant.choices.${agentId}`, {});
  }
  private probing = new Set<string>();
  /**
   * Ask an agent what it offers by opening a session of its own in an empty folder of Scholay's data,
   * with no tools: at most once a day, or when the person checks the agent again. ACP says what a session
   * offers only when one opens; this is how the models are known before a conversation's first turn.
   */
  private async probe(link: Link, refresh = false) {
    const id = link.agent.id;
    if (this.probing.has(id)) return;
    if (!refresh && this.agentOptions(id) && Date.now() - this.store.setting<number>(`assistant.optionsAt.${id}`, 0) < 86_400_000) return;
    this.probing.add(id);
    try {
      const cwd = path.join(this.engine.dataDir, "agent-probe");
      await fsp.mkdir(cwd, { recursive: true });
      const made = await link.conn.request<{ sessionId: string; configOptions?: ConfigOption[] }>("session/new", { cwd, mcpServers: [] }, 60_000);
      this.rememberOptions(id, made?.configOptions);
    } catch {
      // Not signed in, or the agent reports nothing: its settings are known from its first session instead.
    } finally {
      this.probing.delete(id);
    }
  }
  /** Set the person's choices on a session that has just opened, where the agent offers them and they differ. */
  private async applyChoices(link: Link, sessionId: string, options: ConfigOption[] | undefined) {
    for (const [configId, value] of Object.entries(this.choices(link.agent.id))) {
      const o = options?.find((x) => x.id === configId);
      if (!o || o.category === "mode" || currentOf(o) === value || !valuesOf(o).some((v) => v.value === value)) continue;
      const r = await link.conn.request<{ configOptions?: ConfigOption[] }>("session/set_config_option", { sessionId, configId, value }, 30_000).catch(() => null);
      if (r?.configOptions) options = r.configOptions;
    }
    return options;
  }

  private connect(agent: Agent): Promise<Link> {
    const existing = this.links.get(agent.id);
    if (existing) return existing;
    const made = (async () => {
      const link: Link = { agent, conn: null as unknown as AcpConnection, sessions: new Map(), replaying: new Set(), titles: new Map(), toolNames: new Map(), outside: new Set() };
      link.conn = await AcpConnection.start({
        command: agent.command,
        args: agent.args,
        cwd: this.engine.dataDir,
        env: agentEnv(),
        clientInfo: { name: "scholay-workbench", version: engineVersion },
        onRequest: (method, params) => this.agentRequest(link, method, params),
        onNotification: (method, params) => this.agentNotification(link, method, params),
      });
      // An agent that wants its kept login taken up before a session (Cursor) is asked to, once per start.
      // Not signed in, it refuses the session and the person is offered its sign-in, as for any agent.
      if (agent.signIn && (link.conn.info?.authMethods ?? []).some((m) => m.id === agent.signIn))
        await link.conn.request("authenticate", { methodId: agent.signIn }, 20_000).catch(() => undefined);
      link.conn.onExit((why) => {
        forget();
        for (const conversationId of link.sessions.values())
          this.line(conversationId, { kind: "system", jobId: this.runningIn(conversationId)?.jobId ?? "", text: `The agent stopped (${why}).` });
      });
      return link;
    })();
    // Only its own entry: an agent stopped for a changed setting may exit after the next one has been started, and
    // taking that one's entry out would leave it running with nothing to stop it (and a second one started beside it).
    const forget = () => {
      if (this.links.get(agent.id) === made) this.links.delete(agent.id);
    };
    this.links.set(agent.id, made);
    made.catch(forget);
    return made;
  }

  private async disconnect(agentId: string) {
    const made = this.links.get(agentId);
    const link = await made?.catch(() => null);
    if (this.links.get(agentId) === made) this.links.delete(agentId);
    link?.conn.stop();
  }

  /** Stop every agent that is running: going offline, nothing stays connected. */
  disconnectAll() {
    for (const p of this.links.values()) void p.then((l) => l.conn.stop(), () => undefined);
    this.links.clear();
  }

  close() {
    this.closed = true;
    // An open outside session stays open in the records and is uncertain on the next start; its watchers and timer end here.
    for (const r of this.running.values()) {
      // A turn still running stops watching the project's files: they may be removed once the engine has closed.
      r.unwatch?.();
      if (r.outside) {
        if (r.outside.timer) clearTimeout(r.outside.timer);
        r.outside.unwatch();
      }
    }
    try {
      fs.rmSync(path.join(this.engine.dataDir, outsideSessionsFile), { force: true });
    } catch {
      // The data folder may already be gone.
    }
    for (const p of this.links.values()) void p.then((l) => l.conn.stop(), () => undefined);
    this.links.clear();
    for (const a of this.asks.values()) a.resolve(false);
    for (const q of this.questions.values()) q.resolve(null);
  }

  // Conversations ----------------------------------------------------------

  conversations(projectId: string): Conversation[] {
    return this.store
      .rows<Conversation>("conversations", "WHERE project_id = ?", projectId)
      .filter((c) => !c.archived)
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }
  conversation(id: string): Conversation {
    const c = this.store.row<Conversation>("conversations", id);
    if (!c) throw new OperationError("not_found", tr("There is no such conversation"));
    return c;
  }
  private putConversation(c: Conversation) {
    this.store.put("conversations", { id: c.id, project_id: c.projectId }, c);
  }
  startConversation(projectId: string, agentId: string, title?: string) {
    this.engine.projects.get(projectId);
    this.agent(agentId);
    const now = Date.now();
    const c: Conversation = { id: randomUUID(), projectId, agentId, title: title?.trim() || "", createdAt: now, updatedAt: now };
    this.putConversation(c);
    this.emit(c.id);
    return c;
  }
  renameConversation(id: string, title: string) {
    const c = { ...this.conversation(id), title: title.trim().slice(0, 200) };
    this.putConversation(c);
    this.emit(id);
    return c;
  }
  archiveConversation(id: string) {
    const c = this.conversation(id);
    if (this.jobs(id).some((j) => ["queued", "starting", "running", "uncertain"].includes(j.state)))
      throw new OperationError("refused", tr("This conversation has a job that has not ended"));
    this.putConversation({ ...c, archived: true });
    this.emit(id);
  }
  /** Change the conversation's agent. Scholay's transcript stays; the new agent starts without memory of it. */
  setAgent(id: string, agentId: string) {
    const c = this.conversation(id);
    this.agent(agentId);
    if (c.agentId === outsideAgentId) throw new OperationError("refused", tr("An outside agent's conversation keeps its agent"));
    if (this.runningIn(id)) throw new OperationError("refused", tr("A job is running in this project"));
    if (c.agentId === agentId) return c;
    const next = { ...c, agentId, sessionId: undefined, updatedAt: Date.now() };
    this.putConversation(next);
    this.configs.delete(id);
    this.line(id, { kind: "system", jobId: "", text: `The conversation continues with ${this.agent(agentId).name}, which starts without memory of it.` });
    return next;
  }

  // The transcript ---------------------------------------------------------

  private transcriptFile(conversationId: string) {
    return path.join(this.engine.dataDir, "conversations", `${conversationId}.jsonl`);
  }
  /** Append one line, as received or sent, and tell the interface. */
  private line(conversationId: string, l: LineInput) {
    if (this.closed) return;
    const full = { at: Date.now(), ...l } as TranscriptLine;
    const file = this.transcriptFile(conversationId);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify(full) + "\n");
    this.engine.events.emit({ type: "assistant/line", conversationId, line: full });
  }
  async transcript(conversationId: string): Promise<TranscriptLine[]> {
    this.conversation(conversationId);
    const text = await readReplaced(this.transcriptFile(conversationId), "utf8").catch(() => "");
    const out: TranscriptLine[] = [];
    for (const l of text.split("\n")) {
      if (!l.trim()) continue;
      try {
        out.push(JSON.parse(l));
      } catch {
        // A line cut short by a stop is skipped, never guessed at.
      }
    }
    return out;
  }

  // Jobs -------------------------------------------------------------------

  jobs(conversationId: string): Job[] {
    return this.store.rows<Job>("jobs", "WHERE conversation_id = ?", conversationId).sort((a, b) => a.createdAt - b.createdAt);
  }
  job(id: string): Job {
    const j = this.store.row<Job>("jobs", id);
    if (!j) throw new OperationError("not_found", tr("There is no such job"));
    return j;
  }
  private putJob(j: Job) {
    if (this.closed) return;
    this.store.put("jobs", { id: j.id, project_id: j.projectId, conversation_id: j.conversationId, state: j.state }, j);
    this.emit(j.conversationId, { jobId: j.id });
  }
  private projectJobs(projectId: string) {
    return this.store.rows<Job>("jobs", "WHERE project_id = ? AND state IN ('queued','starting','running','uncertain')", projectId).sort((a, b) => a.createdAt - b.createdAt);
  }
  private runningIn(conversationId: string) {
    return [...this.running.values()].find((r) => r.conversationId === conversationId) ?? null;
  }

  /** On open: jobs that were queued were not run; jobs that were starting or running are uncertain. */
  recover() {
    // Outside sessions end with the engine: their tokens are gone, so the shim's file goes too.
    fs.rmSync(path.join(this.engine.dataDir, outsideSessionsFile), { force: true });
    for (const j of this.store.rows<Job>("jobs", "WHERE state IN ('queued','starting','running')")) {
      const state = j.state === "queued" ? "interrupted" : "uncertain";
      this.putJob({ ...j, state, endedAt: Date.now(), error: j.state === "queued" ? "Not run: the engine stopped first" : "The engine stopped while this turn ran" });
    }
  }

  /** Send a turn. It is queued; it runs when no other job runs in the project. */
  async send(conversationId: string, text: string, scope: TurnScope, files: string[] = [], task?: string, looking?: Looking) {
    const c = this.conversation(conversationId);
    if (c.archived) throw new OperationError("refused", tr("This conversation is archived"));
    if (c.agentId === outsideAgentId) throw new OperationError("refused", tr("An outside agent is written to in its own terminal, not from here"));
    // Offline, no turn is sent, and none is kept to be sent later.
    if (this.engine.offline()) throw new OperationError("unavailable", tr("Scholay is offline: no turn is sent to an agent. Go online to use the assistant."));
    if (!text.trim()) throw new OperationError("invalid_input", tr("Write something to send"));
    this.mayUse(c.projectId, scope);
    if (this.jobs(conversationId).some((j) => j.state === "uncertain"))
      throw new OperationError("refused", tr("A turn of this conversation is uncertain; end it before sending another"));
    // Files sent with the turn are the project's own, named by their path in it.
    const attached = [...new Set(files)];
    if (attached.length > 10) throw new OperationError("invalid_input", tr("At most 10 files go with a turn"));
    const { project } = await this.engine.projects.open(c.projectId);
    for (const rel of attached) {
      const full = this.relative(project.root, path.join(project.root, rel)) === rel ? path.join(project.root, rel) : null;
      if (!full || !(await statReplaced(full).catch(() => null))?.isFile()) throw new OperationError("not_found", tr("There is no such file in the project"));
    }
    const now = Date.now();
    // A task holds for the turn it is chosen for; a general turn names none.
    const chosen = task && task !== "general" ? this.engine.guides.tasks().find((t) => t.id === task) : undefined;
    if (task && task !== "general" && !chosen) throw new OperationError("invalid_input", tr("There is no such task"));
    const job: Job = { id: randomUUID(), conversationId, projectId: c.projectId, agentId: c.agentId, scope, text, ...(attached.length ? { files: attached } : {}), ...(chosen ? { task: chosen.id } : {}), ...(looking ? { looking } : {}), state: "queued", createdAt: now };
    this.putJob(job);
    this.putConversation({ ...c, title: c.title || text.trim().replace(/\s+/g, " ").slice(0, 40), updatedAt: now });
    this.line(conversationId, { kind: "user", jobId: job.id, text, scope, ...(attached.length ? { files: attached } : {}), ...(chosen ? { task: chosen.id } : {}) });
    void this.pump(c.projectId);
    return job;
  }

  /** Run the project's oldest queued job, if none runs and none is uncertain. */
  private async pump(projectId: string) {
    if (this.closed || this.pumping.has(projectId) || this.running.has(projectId)) return;
    this.pumping.add(projectId);
    try {
      const open = this.projectJobs(projectId);
      if (open.some((j) => j.state === "uncertain" || j.state === "starting" || j.state === "running")) return;
      const next = open.find((j) => j.state === "queued");
      if (!next) return;
      const r: Running = { jobId: next.id, conversationId: next.conversationId, scope: next.scope, told: new Set(), touched: new Map(), editCalls: new Map() };
      this.running.set(projectId, r);
      void this.run(next, r).finally(() => {
        this.running.delete(projectId);
        void this.pump(projectId);
      });
    } finally {
      this.pumping.delete(projectId);
    }
  }

  private async run(queued: Job, r: Running) {
    let job: Job = { ...queued, state: "starting", startedAt: Date.now() };
    this.putJob(job);
    const projectId = job.projectId;
    let marked = false;
    let unwatch = () => {};
    try {
      const { project, config } = await this.engine.projects.open(projectId);
      // A fixed point first: what the person wrote by hand becomes a version before the agent sees the text.
      await this.engine.manuscripts.fixedPoint(projectId);
      await this.engine.manuscripts.startJob(projectId, job.id);
      marked = true;
      unwatch = r.unwatch = await this.watch(projectId, project.root, job.conversationId, job.id, r.told);
      const conversation = this.conversation(job.conversationId);
      const agent = this.agent(conversation.agentId);
      const link = await this.connect(agent);
      r.link = link;
      const sessionId = await this.session(link, conversation, project.root, job.id);
      r.sessionId = sessionId;
      job = { ...job, state: "running" };
      this.putJob(job);
      // A turn carries the dataset versions used for writing: id, title, rows and digest (distillation, 8.2).
      const datasets = (await datasetVersions(project.root).catch(() => [])).filter((v) => v.selectedForWriting);
      const instructions =
        turnInstructions(job.scope, { name: config.name, root: project.root, format: config.manuscript.format }, await this.engine.guides.forTurn(project.id, job.task), job.looking) +
        (datasets.length
          ? `\nDataset versions used for writing (read them with the datasets tool; a version is frozen bytes, and using it verifies no value): ${datasets.map((v) => `${v.title} (${v.rows} rows, id ${v.id})`).join("; ")}.`
          : "");
      const prompt = [
        { type: "text", text: instructions },
        { type: "text", text: job.text },
        ...(await this.attachments(project.root, job.files ?? [], !!link.conn.info?.agentCapabilities?.promptCapabilities?.image)),
      ];
      // A stop asked while the turn was being prepared holds: the prompt is not sent. From here on the prompt goes
      // out in the same step as this check, so a later stop reaches the agent after it.
      const result = r.stopAsked ? { stopReason: "cancelled" } : await ((r.sent = true), link.conn.request<{ stopReason: string }>("session/prompt", { sessionId, prompt }));
      const stopReason = result?.stopReason ?? "end_turn";
      // An agent that ends its turn as cancelled when nobody asked for a stop gave up after a refusal: said as that, not as a stop.
      const gaveUp = stopReason === "cancelled" && !r.stopAsked && r.refused !== undefined;
      job = { ...job, state: stopReason === "cancelled" ? "interrupted" : "completed", stopReason: gaveUp ? "refused" : stopReason, ...(gaveUp ? { refused: r.refused } : {}) };
      if (gaveUp) this.line(job.conversationId, { kind: "system", jobId: job.id, text: `The agent ended the turn after a tool of its own was refused: ${r.refused}. Nobody stopped it.` });
    } catch (e: any) {
      const message = e?.message ?? String(e);
      // Lost before the prompt's response: the agent may have done part of the turn. Settled from the ledger and the gate.
      const lost = e instanceof AcpError && e.code === "exited" && job.state === "running";
      job = { ...job, state: lost ? "uncertain" : "failed", error: message };
      this.line(job.conversationId, { kind: "system", jobId: job.id, text: lost ? `The connection to the agent was lost during the turn: ${message}` : `The turn failed: ${message}` });
      if (e instanceof AcpError && e.data) this.line(job.conversationId, { kind: "system", jobId: job.id, text: `The agent's own output: ${String(e.data).slice(-1500)}` });
    } finally {
      r.ended = true;
      for (const a of this.asks.values()) if (a.jobId === job.id) a.resolve(false);
      this.endQuestions(job.id);
      unwatch();
      if (marked && !this.closed) {
        // What the agent's own edit tools wrote goes into the turn's change set, and the files are put back.
        await this.takeOwnEdits(r, projectId, job.conversationId).catch((e: any) =>
          this.line(job.conversationId, { kind: "system", jobId: job.id, text: `The agent's own edits could not be taken into this turn's changes: ${e?.message ?? e}` }),
        );
        // With full access, what the agent wrote past Scholay is kept as a version first, so that it does not stand in the way of applying the turn's changes.
        const keptFirst = job.scope === "full" && job.state === "completed" ? await this.keepFindingsNow(projectId, job.id, job.conversationId) : new Set<string>();
        const changeId = await this.engine.manuscripts.turnChange(projectId, job.id).catch(() => null);
        if (changeId) {
          job = { ...job, changes: changeId };
          // In scope apply the person asked for the change: what the turn gathered is applied as one version.
          if ((job.scope === "apply" || job.scope === "full") && job.state === "completed")
            await this.engine.manuscripts
              .settle(projectId, changeId, "accept", undefined, "assistant")
              .then(() => this.line(job.conversationId, { kind: "system", jobId: job.id, text: job.scope === "full" ? "This turn's changes were applied: the turn had full access." : "This turn's changes were applied, as the scope apply asks." }))
              .catch((e: any) => this.line(job.conversationId, { kind: "system", jobId: job.id, text: `This turn's changes could not be applied: ${e?.message ?? e}. They wait for review.` }));
        }
        // A fixed point at the end, while the job is still marked: a write the agent made itself is held here.
        try {
          const g = await this.engine.manuscripts.fixedPoint(projectId);
          const kept = job.scope === "full" && job.state === "completed" ? await this.keepFindings(projectId, job.id, job.conversationId, g.waiting) : new Set<string>();
          for (const id of keptFirst) kept.add(id);
          const heldNow = g.waiting.filter((h) => h.jobId === job.id && !kept.has(h.id)).map((h) => h.path);
          job = { ...job, gate: { held: heldNow, adopted: g.adopted?.id ?? null } };
          const fresh = heldNow.filter((p) => !r.told.has(p));
          if (fresh.length)
            this.line(job.conversationId, {
              kind: "system",
              jobId: job.id,
              text: `Held at the gate: ${fresh.join(", ")} changed outside Scholay during this turn.`,
            });
        } catch (e: any) {
          this.line(job.conversationId, { kind: "system", jobId: job.id, text: `The gate could not be checked: ${e?.message ?? e}` });
        }
        this.engine.projects.endJob(projectId);
      }
      job = { ...job, endedAt: Date.now() };
      this.putJob(job);
      if (!this.closed) this.engine.events.emit({ type: "manuscript/changed", projectId });
    }
  }

  /** The files of a turn as prompt blocks: a link to each, and an image as itself (up to 5 MB) where the agent takes images. */
  private async attachments(root: string, files: string[], images: boolean) {
    const types: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", pdf: "application/pdf", md: "text/markdown", tex: "text/x-tex", csv: "text/csv", json: "application/json", txt: "text/plain" };
    const blocks: Record<string, unknown>[] = [];
    for (const rel of files) {
      const full = path.join(root, rel);
      const mimeType = types[path.extname(rel).slice(1).toLowerCase()] ?? "application/octet-stream";
      const stat = await statReplaced(full).catch(() => null);
      if (!stat?.isFile()) continue;
      blocks.push({ type: "resource_link", uri: `file://${full.split(path.sep).map(encodeURIComponent).join("/")}`, name: rel, mimeType, size: stat.size });
      if (images && mimeType.startsWith("image/") && stat.size <= 5_000_000) blocks.push({ type: "image", mimeType, data: (await readReplaced(full)).toString("base64") });
    }
    return blocks;
  }

  /**
   * At the end of a job with full access (full-access-scope.md, 3.2): what the gate holds with this job's mark in a
   * manuscript source is kept as a version, recorded as made outside Scholay during the job, as the person's "Keep
   * as a version" does. A protected file stays held. Returns the ids kept.
   */
  private async keepFindingsNow(projectId: string, jobId: string, conversationId: string) {
    const g = await this.engine.manuscripts.fixedPoint(projectId).catch(() => null);
    return g ? this.keepFindings(projectId, jobId, conversationId, g.waiting) : new Set<string>();
  }
  private async keepFindings(projectId: string, jobId: string, conversationId: string, waiting: { id: string; path: string; jobId?: string; protected?: boolean }[]) {
    const kept = new Set<string>();
    for (const h of waiting) {
      if (h.jobId !== jobId || h.protected) continue;
      try {
        await this.engine.manuscripts.keepHeld(projectId, h.id);
        kept.add(h.id);
        this.line(conversationId, { kind: "system", jobId, text: `Kept as a version: ${h.path}, written outside Scholay's tools during this job, which had full access.` });
      } catch (e: any) {
        this.line(conversationId, { kind: "system", jobId, text: `${h.path} could not be kept as a version: ${e?.message ?? e}. It is held at the gate.` });
      }
    }
    return kept;
  }

  /**
   * While a job runs, a change to a manuscript source is checked when the file
   * watcher reports it (plan, 6.2), so a write the agent made itself is held
   * at once and the agent's later acceptance waits.
   */
  private async watch(projectId: string, root: string, conversationId: string, jobId: string, told: Set<string>) {
    const watchers: fs.FSWatcher[] = [];
    let timer: NodeJS.Timeout | null = null;
    const check = () => {
      timer = null;
      if (this.closed) return;
      void this.engine.manuscripts
        .fixedPoint(projectId)
        .then((g) => {
          const fresh = g.held.map((h) => h.path).filter((p) => !told.has(p));
          if (!fresh.length) return;
          for (const p of fresh) told.add(p);
          this.line(conversationId, { kind: "system", jobId, text: `Held at the gate: ${fresh.join(", ")} changed outside Scholay during this turn.` });
        })
        .catch(() => undefined);
    };
    for (const rel of await this.engine.manuscripts.sources(projectId).catch(() => [] as string[])) {
      try {
        const changed = () => {
          if (timer) clearTimeout(timer);
          timer = setTimeout(check, 300);
        };
        const w = fs.watch(projectPath(root, rel), changed);
        // A watcher whose file or folder is taken away fails (on Windows with EPERM): it is closed, and what changed
        // is found by the fixed point, now and at the end of the turn.
        w.on("error", () => {
          w.close();
          changed();
        });
        watchers.push(w);
      } catch {
        // A missing file is found by the fixed point at the end.
      }
    }
    return () => {
      if (timer) clearTimeout(timer);
      for (const w of watchers) w.close();
    };
  }

  /** The conversation's session with the agent: loaded when the agent can, otherwise new. */
  private async session(link: Link, c: Conversation, cwd: string, jobId: string) {
    const mcpServers = [this.mcpServer(c.id)];
    const known = [...link.sessions.entries()].find(([, conv]) => conv === c.id)?.[0];
    if (known) return known;
    let sessionId: string | null = null;
    let options: ConfigOption[] | undefined;
    if (c.sessionId && link.conn.info?.agentCapabilities?.loadSession) {
      link.replaying.add(c.sessionId);
      link.sessions.set(c.sessionId, c.id);
      try {
        const loaded = await link.conn.request<{ configOptions?: ConfigOption[] }>("session/load", { sessionId: c.sessionId, cwd, mcpServers }, 120_000);
        sessionId = c.sessionId;
        options = loaded?.configOptions;
      } catch {
        link.sessions.delete(c.sessionId);
      } finally {
        link.replaying.delete(c.sessionId);
      }
    }
    if (!sessionId) {
      const made = await link.conn.request<{ sessionId: string; configOptions?: ConfigOption[] }>("session/new", { cwd, mcpServers }, 120_000);
      sessionId = made.sessionId;
      options = made.configOptions;
      link.sessions.set(sessionId, c.id);
      if (c.sessionId)
        this.line(c.id, { kind: "system", jobId, text: "The agent could not restore its own memory of this conversation; it continues in a new session." });
      this.putConversation({ ...this.conversation(c.id), sessionId, updatedAt: Date.now() });
    }
    options = await this.setAskingMode(link, sessionId, options, c.id, jobId);
    options = await this.applyChoices(link, sessionId, options);
    if (options) this.configs.set(c.id, options);
    this.rememberOptions(link.agent.id, options);
    return sessionId;
  }

  /** Where the agent has a mode in which its own writes ask first (Codex's read-only), set it (plan, 5.3). */
  private async setAskingMode(link: Link, sessionId: string, options: ConfigOption[] | undefined, conversationId: string, jobId: string) {
    const want = link.agent.askingMode;
    const mode = optionOf(options, "mode");
    if (!want || !mode) {
      this.line(conversationId, {
        kind: "system",
        jobId,
        text: "This agent reports no mode in which its own writes ask first. Scholay cannot verify its settings; the gate still holds any change made outside Scholay's tools.",
      });
      return options;
    }
    if (currentOf(mode) === want) {
      this.line(conversationId, { kind: "system", jobId, text: `The agent's mode is ${want}, as set for it in Scholay. An edit of its own that names its files is held in this turn's changes for review; other tools of its own that it asks about are put to the person; the gate holds any it does not ask about.` });
      return options;
    }
    if (!valuesOf(mode).some((v) => v.value === want)) {
      this.line(conversationId, { kind: "system", jobId, text: `The agent has no mode ${want}; its mode stays ${currentOf(mode)}. The gate still applies.` });
      return options;
    }
    const r = await link.conn.request<{ configOptions?: ConfigOption[] }>("session/set_config_option", { sessionId, configId: mode.id, value: want }, 30_000);
    this.line(conversationId, { kind: "system", jobId, text: `The agent's mode is set to ${want}, as set for it in Scholay. An edit of its own that names its files is held in this turn's changes for review; other tools of its own that it asks about are put to the person; the gate holds any it does not ask about.` });
    return r?.configOptions ?? options;
  }

  /**
   * The agent's settings for a conversation (model, reasoning, mode), as its session reported them; before
   * the session opens, what the agent last reported it offers, with the person's choices as current.
   */
  config(conversationId: string): ConfigView[] {
    const live = this.configs.get(conversationId);
    if (live) return live.map(viewOf);
    return this.agentConfig(this.conversation(conversationId).agentId);
  }
  /** What an agent offers for a new session, with the person's choices as current; its mode is Scholay's to set and is left out. */
  agentConfig(agentId: string): ConfigView[] {
    const chosen = this.choices(agentId);
    return (this.agentOptions(agentId) ?? [])
      .filter((o) => o.category !== "mode")
      .map(viewOf)
      .map((v) => (chosen[v.id] && v.values.some((x) => x.value === chosen[v.id]) ? { ...v, current: chosen[v.id] } : v));
  }
  /** Choose one of an agent's settings for its sessions to come; a conversation's open session takes it now. */
  async setConfig(conversationId: string, configId: string, value: string) {
    const c = this.conversation(conversationId);
    const live = this.configs.get(conversationId);
    this.choose(c.agentId, live, configId, value);
    const link = live ? await this.links.get(c.agentId)?.catch(() => null) : null;
    const sessionId = link ? [...link.sessions.entries()].find(([, conv]) => conv === conversationId)?.[0] : undefined;
    if (link && sessionId) {
      const r = await link.conn.request<{ configOptions?: ConfigOption[] }>("session/set_config_option", { sessionId, configId, value }, 30_000);
      if (r?.configOptions) this.configs.set(conversationId, r.configOptions);
    } else this.configs.delete(conversationId);
    this.emit(conversationId);
    return this.config(conversationId);
  }
  /** Choose one of an agent's settings with no conversation yet: kept for its next session. */
  chooseConfig(agentId: string, configId: string, value: string) {
    this.agent(agentId);
    this.choose(agentId, undefined, configId, value);
    this.engine.events.emit({ type: "assistant/agent", agentId });
    return this.agentConfig(agentId);
  }
  private choose(agentId: string, live: ConfigOption[] | undefined, configId: string, value: string) {
    const o = (live ?? this.agentOptions(agentId) ?? []).find((x) => x.id === configId);
    if (!o) throw new OperationError("not_found", tr("The agent has no such setting"));
    if (o.category === "mode") throw new OperationError("refused", tr("Scholay sets the agent's mode for the project"));
    if (!valuesOf(o).some((v) => v.value === value)) throw new OperationError("not_found", tr("The agent offers no such value"));
    this.store.setSetting(`assistant.choices.${agentId}`, { ...this.choices(agentId), [configId]: value });
  }

  /** Stop: a queued job is not run; a running one is cancelled through the agent. */
  async stop(jobId: string) {
    const j = this.job(jobId);
    if (j.state === "queued") {
      this.putJob({ ...j, state: "interrupted", endedAt: Date.now(), error: "Not run: stopped before it started" });
      return this.job(jobId);
    }
    const r = this.running.get(j.projectId);
    if (!r || r.jobId !== jobId) return j;
    if (r.outside) return this.closeOutside(jobId, "person");
    r.ended = true;
    for (const a of this.asks.values()) if (a.jobId === jobId) a.resolve(false);
    this.endQuestions(jobId);
    r.stopAsked = true;
    if (r.sent && r.link && r.sessionId) r.link.conn.notify("session/cancel", { sessionId: r.sessionId });
    this.line(j.conversationId, { kind: "system", jobId, text: "Stop was asked." });
    return j;
  }

  /**
   * The project's uncertain jobs, in any of its conversations: a turn whose
   * agent went away, or a turn or an outside session the engine's stop cut off.
   * No other job runs in the project, and no session opens, until the person
   * ends them; the interface names them in every conversation of the project.
   */
  uncertain(projectId: string) {
    return this.store
      .rows<Job>("jobs", "WHERE project_id = ? AND state = 'uncertain'", projectId)
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((j) => ({ jobId: j.id, conversationId: j.conversationId, kind: j.kind === "outside" ? ("outside" as const) : ("turn" as const) }));
  }

  /** End an uncertain job, once the user has seen its ledger and the gate. It is never sent again. */
  settle(jobId: string) {
    const j = this.job(jobId);
    if (j.state !== "uncertain") throw new OperationError("refused", tr("Only an uncertain job is ended this way"));
    this.putJob({ ...j, state: "interrupted", endedAt: j.endedAt ?? Date.now(), error: `${j.error ?? ""} Ended by the user.`.trim() });
    this.line(j.conversationId, { kind: "system", jobId, text: "The uncertain turn was ended by the user; it is not sent again." });
    void this.pump(j.projectId);
    return this.job(jobId);
  }

  // Outside agents (outside-agent-sessions.md) -----------------------------

  /** The project's outside conversation: the open one, or a new one. */
  private outsideConversation(projectId: string) {
    const found = this.conversations(projectId).find((c) => c.agentId === outsideAgentId);
    if (found) return found;
    const now = Date.now();
    const c: Conversation = { id: randomUUID(), projectId, agentId: outsideAgentId, title: "Outside agent", createdAt: now, updatedAt: now };
    this.putConversation(c);
    return c;
  }

  /** The open outside sessions, as the interface shows them. */
  outsideSessions(projectId?: string) {
    return [...this.running.values()]
      .filter((r) => r.outside && (!projectId || this.job(r.jobId).projectId === projectId))
      .map((r) => {
        const j = this.job(r.jobId);
        const o = r.outside!;
        return { jobId: j.id, conversationId: j.conversationId, projectId: j.projectId, root: o.root, scope: j.scope, openedAt: j.startedAt ?? j.createdAt, until: o.until, endsAt: o.endsAt };
      });
  }

  /**
   * The project's last outside session, open or ended: the scope and the end
   * the person chose for it, and what ended it. The interface opens the next
   * one from it; nothing else is kept of the person's choice. `held` counts
   * the changes waiting at the project's gate: while any waits, the person
   * decides it before a session cut off by the engine's stop is opened again.
   */
  async lastOutside(projectId: string) {
    const j = this.store
      .rows<Job>("jobs", "WHERE project_id = ?", projectId)
      .filter((x) => x.kind === "outside")
      .sort((a, b) => b.createdAt - a.createdAt)[0];
    if (!j) return null;
    const open = this.running.get(projectId)?.jobId === j.id;
    // A session the engine's stop cut off is uncertain, and interrupted once the person ended it.
    const endedBy = open
      ? null
      : j.state === "completed" && ["person", "agent", "expired", "limit"].includes(j.stopReason ?? "")
        ? (j.stopReason as "person" | "agent" | "expired" | "limit")
        : j.state === "uncertain" || j.state === "interrupted"
          ? ("engine" as const)
          : ("failed" as const);
    const { project } = await this.engine.projects.open(projectId);
    const held = (await this.engine.manuscripts.gate.held(project.root)).length;
    return { jobId: j.id, conversationId: j.conversationId, scope: j.scope, until: j.until ?? ("idle" as OutsideUntil), state: j.state, open, endedAt: open ? null : (j.endedAt ?? null), endedBy, held };
  }

  /**
   * Open a session for an agent the engine did not start (outside-agent-sessions.md, 3.1).
   * Opened by the person in the interface: a job without a turn, with the
   * fixed point and job mark a turn has, and a token the shim reads from the
   * data folder. It ends when closed, when the agent says it is done, when
   * the engine stops, and, as the person chose: two hours after its last tool
   * call (`idle`), or only at the latest a day after it was opened (`closed`).
   */
  async openOutside(projectId: string, scope: TurnScope, until: OutsideUntil = "idle") {
    if (this.closed) throw new OperationError("unavailable", tr("The engine is stopping"));
    if (!this.door) throw new OperationError("unavailable", tr("The engine's door is not open; Scholay's tools cannot be offered"));
    // An uncertain job holds the project until the person ends it: say so, not only that a job waits.
    if (this.uncertain(projectId).length)
      throw new OperationError("refused", tr("A turn or session in this project is uncertain: the engine or its agent stopped during it. End it in the Assistant panel, then open a session."));
    if (this.running.has(projectId) || this.projectJobs(projectId).length)
      throw new OperationError("refused", tr("A job is running or waiting in this project"));
    this.mayUse(projectId, scope);
    // A session with full access is not left open for a day (full-access-scope.md, 8.4).
    if (scope === "full" && until === "closed") throw new OperationError("refused", tr("A session with full access closes two hours after its last tool call; it cannot be kept open until closed"));
    const { project } = await this.engine.projects.open(projectId);
    if (this.running.has(projectId)) throw new OperationError("refused", tr("A job is running or waiting in this project"));
    const c = this.outsideConversation(projectId);
    const now = Date.now();
    const token = randomBytes(24).toString("hex");
    let job: Job = { id: randomUUID(), conversationId: c.id, projectId, agentId: outsideAgentId, scope, text: "", kind: "outside", until, state: "starting", createdAt: now, startedAt: now };
    const r: Running = { jobId: job.id, conversationId: c.id, scope, told: new Set(), touched: new Map(), editCalls: new Map(), outside: { token, root: project.root, until, endsAt: until === "closed" ? now + this.outsideMaxMs : now, timer: null, unwatch: () => {} } };
    this.running.set(projectId, r);
    let marked = false;
    try {
      this.putJob(job);
      // A fixed point first: what the person wrote by hand becomes a version before the agent sees the text.
      await this.engine.manuscripts.fixedPoint(projectId);
      await this.engine.manuscripts.startJob(projectId, job.id);
      marked = true;
      r.outside!.unwatch = await this.watch(projectId, project.root, c.id, job.id, r.told);
      this.tokens.set(token, c.id);
      job = { ...job, state: "running" };
      this.putJob(job);
      this.putConversation({ ...this.conversation(c.id), updatedAt: now });
      this.writeOutsideFile();
      this.keepOpen(r);
      const lasts = until === "closed" ? `It stays open until it is closed, for ${hours(this.outsideMaxMs)} at the most.` : `It closes ${hours(this.outsideIdleMs)} after the agent's last tool call.`;
      this.line(c.id, { kind: "system", jobId: job.id, text: `A session for an outside agent was opened, in scope ${scope}. ${lasts} Its tool calls are recorded here; its changes wait for review when it closes.` });
      return { job, conversation: this.conversation(c.id) };
    } catch (e: any) {
      r.outside!.unwatch();
      if (marked) this.engine.projects.endJob(projectId);
      this.running.delete(projectId);
      this.tokens.delete(token);
      this.putJob({ ...job, state: "failed", endedAt: Date.now(), error: e?.message ?? String(e) });
      this.writeOutsideFile();
      throw e;
    }
  }

  /**
   * Called at opening and on each tool call. A session the person keeps open
   * until closed has one end, fixed at its opening; any other stays open for a
   * while after each tool call.
   */
  private keepOpen(r: Running) {
    const o = r.outside;
    if (!o || o.closing) return;
    if (o.until === "closed") {
      if (o.timer) return;
      o.timer = setTimeout(() => void this.closeOutside(r.jobId, "limit").catch(() => undefined), Math.max(0, o.endsAt - Date.now()));
    } else {
      if (o.timer) clearTimeout(o.timer);
      o.endsAt = Date.now() + this.outsideIdleMs;
      o.timer = setTimeout(() => void this.closeOutside(r.jobId, "expired").catch(() => undefined), this.outsideIdleMs);
    }
    o.timer.unref?.();
  }

  /** Close the outside session of a conversation: the agent's own `session.close`. */
  closeOutsideOf(conversationId: string) {
    const r = this.runningIn(conversationId);
    if (!r?.outside) throw new OperationError("refused", tr("Only an outside agent's session is closed this way"));
    // The call that closes the session is itself recorded first; the session ends just after it.
    setTimeout(() => void this.closeOutside(r.jobId, "agent").catch(() => undefined), 0);
    return { closing: true, jobId: r.jobId };
  }

  /**
   * End an outside session (3.4): its changes are gathered for review in every
   * scope, the end fixed point holds a direct write, and the token is removed.
   */
  closeOutside(jobId: string, by: "person" | "agent" | "expired" | "limit"): Promise<Job> {
    const j = this.job(jobId);
    const r = this.running.get(j.projectId);
    if (!r || r.jobId !== jobId || !r.outside) return Promise.resolve(j);
    const o = r.outside;
    if (o.closing) return o.closing;
    o.closing = (async () => {
      if (o.timer) clearTimeout(o.timer);
      this.tokens.delete(o.token);
      this.writeOutsideFile();
      r.ended = true;
      for (const a of this.asks.values()) if (a.jobId === jobId) a.resolve(false);
      this.endQuestions(jobId);
      o.unwatch();
      let job: Job = { ...this.job(jobId) };
      let applied = false;
      try {
        const changeId = await this.engine.manuscripts.turnChange(j.projectId, jobId).catch(() => null);
        if (changeId) job = { ...job, changes: changeId };
        // With full access the session's changes are applied as a turn's are; in any other scope they wait for review.
        const full = job.scope === "full" && !this.closed;
        if (full) await this.keepFindingsNow(j.projectId, jobId, j.conversationId);
        if (changeId && full)
          applied = await this.engine.manuscripts.settle(j.projectId, changeId, "accept", undefined, "assistant").then(
            () => true,
            (e: any) => (this.line(j.conversationId, { kind: "system", jobId, text: `This session's changes could not be applied: ${e?.message ?? e}. They wait for review.` }), false),
          );
        try {
          const g = await this.engine.manuscripts.fixedPoint(j.projectId);
          const kept = full ? await this.keepFindings(j.projectId, jobId, j.conversationId, g.waiting) : new Set<string>();
          const heldNow = g.waiting.filter((h) => h.jobId === jobId && !kept.has(h.id)).map((h) => h.path);
          job = { ...job, gate: { held: heldNow, adopted: g.adopted?.id ?? null } };
          const fresh = heldNow.filter((p) => !r.told.has(p));
          if (fresh.length) this.line(j.conversationId, { kind: "system", jobId, text: `Held at the gate: ${fresh.join(", ")} changed outside Scholay during this session.` });
        } catch (e: any) {
          this.line(j.conversationId, { kind: "system", jobId, text: `The gate could not be checked: ${e?.message ?? e}` });
        }
      } finally {
        this.engine.projects.endJob(j.projectId);
        this.running.delete(j.projectId);
        const why =
          by === "person"
            ? "closed by the person"
            : by === "agent"
              ? "closed by the agent"
              : by === "limit"
                ? `closed ${hours(this.outsideMaxMs)} after it was opened, the longest a session kept open until closed lasts`
                : "closed after a while without a tool call";
        job = { ...job, state: "completed", stopReason: by, endedAt: Date.now() };
        this.putJob(job);
        this.line(j.conversationId, { kind: "system", jobId, text: `The outside agent's session was ${why}.${applied ? " Its changes were applied: the session had full access." : job.changes ? " Its changes wait for review." : ""}` });
        if (!this.closed) this.engine.events.emit({ type: "manuscript/changed", projectId: j.projectId });
        void this.pump(j.projectId);
      }
      return this.job(jobId);
    })();
    return o.closing;
  }

  /** What the shim of an outside agent reads: the open sessions, with their tokens, readable by the person only. */
  private writeOutsideFile() {
    if (this.closed) return;
    const file = path.join(this.engine.dataDir, outsideSessionsFile);
    const entries: OutsideEntry[] = [];
    for (const r of this.running.values()) {
      if (!r.outside || r.outside.closing || !this.tokens.has(r.outside.token)) continue;
      const j = this.job(r.jobId);
      entries.push({ jobId: j.id, projectId: j.projectId, root: r.outside.root, token: r.outside.token, scope: j.scope, openedAt: j.startedAt ?? j.createdAt });
    }
    if (!entries.length) {
      fs.rmSync(file, { force: true });
      return;
    }
    const tmp = `${file}.${process.pid}.tmp`;
    fs.rmSync(tmp, { force: true });
    writePrivateFileSync(tmp, JSON.stringify({ port: this.door?.port ?? null, sessions: entries }, null, 1), { exclusive: true });
    renameOverSync(tmp, file);
  }

  // Asking the user --------------------------------------------------------

  pending(conversationId: string) {
    return [...this.asks.values()]
      .filter((a) => a.conversationId === conversationId && a.answer === undefined)
      .map(({ resolve: _r, key: _k, ...a }) => a);
  }
  /**
   * What waits on the person before an agent can go on, oldest first: the asks
   * of the policy and the questions an agent put, in one project or in all of
   * them. Each comes with the sentence to show, so every shell says the same.
   */
  waiting(projectId?: string) {
    const items: {
      kind: "ask" | "question";
      id: string;
      projectId: string;
      conversationId: string;
      jobId: string;
      at: number;
      /** For an ask: what the call will do, as the catalogue says it; absent where it says nothing. */
      said?: Said;
      /** For an ask: the operation, shown where nothing is said. */
      operation?: string;
      /** For a question: its text. */
      question?: string;
    }[] = [];
    const projectOf = (jobId: string) => this.store.row<Job>("jobs", jobId)?.projectId ?? null;
    for (const a of this.asks.values()) {
      if (a.answer !== undefined) continue;
      const p = projectOf(a.jobId);
      if (!p || (projectId && p !== projectId)) continue;
      items.push({ kind: "ask", id: a.id, projectId: p, conversationId: a.conversationId, jobId: a.jobId, at: a.at, ...(a.said ? { said: a.said } : {}), operation: a.operation });
    }
    for (const q of this.questions.values()) {
      const p = projectOf(q.jobId);
      if (!p || (projectId && p !== projectId)) continue;
      items.push({ kind: "question", id: q.id, projectId: p, conversationId: q.conversationId, jobId: q.jobId, at: q.at, question: q.question });
    }
    return items.sort((a, b) => a.at - b.at);
  }
  /**
   * The person's answer. With `always`, a yes also covers the same operation
   * for the rest of this turn or session (for a tool of the agent's own: any
   * such tool); an acceptance is asked each time.
   */
  answer(askId: string, yes: boolean, always = false) {
    const a = this.asks.get(askId);
    if (!a) throw new OperationError("not_found", tr("That question is no longer open"));
    if (yes && always && !acceptingOps.has(a.operation))
      for (const r of this.running.values()) if (r.jobId === a.jobId) (r.allowed ??= new Set()).add(a.operation);
    a.resolve(yes);
    return { ok: true };
  }
  /** The ask a job has open for a call: the same operation with the same fields. */
  private openAsk(jobId: string, key: string) {
    return [...this.asks.values()].find((x) => x.jobId === jobId && x.key === key);
  }
  /**
   * Put a call to the person and wait. An agent's tool call may be cut off
   * after about a minute, so after `askMs` the agent is told the request is
   * still open, and nothing is taken as a no: the ask stays in the panel, and
   * the agent's next call of the same operation with the same fields waits on
   * it again, or takes the answer given meanwhile. It goes only when it is
   * answered and taken, or when the job ends.
   */
  private ask(a: Omit<Ask, "id" | "at" | "resolve">): Promise<"yes" | "no" | "waiting"> {
    const open = this.openAsk(a.jobId, a.key);
    if (open && open.answer !== undefined) {
      this.asks.delete(open.id);
      this.emit(a.conversationId);
      return Promise.resolve(open.answer ? "yes" : "no");
    }
    return new Promise((resolve) => {
      const id = open?.id ?? randomUUID();
      const timer = setTimeout(() => {
        // The agent stops waiting; the ask stays, and an answer given later is kept for its next call.
        const x = this.asks.get(id);
        if (x) x.resolve = (yes) => {
          x.answer = yes;
          this.emit(a.conversationId);
        };
        resolve("waiting");
      }, askMs());
      const done = (yes: boolean) => {
        if (!this.asks.has(id)) return;
        clearTimeout(timer);
        this.asks.delete(id);
        this.emit(a.conversationId);
        resolve(yes ? "yes" : "no");
      };
      this.asks.set(id, { ...(open ?? { ...a, id, at: Date.now() }), resolve: done });
      if (!open) this.emit(a.conversationId, { ask: id });
    });
  }

  // Questions an agent puts to the person (the ask_user tool) --------------

  /**
   * Put a question in the conversation and wait for the answer, at most
   * `waitMs`: an agent's tool call may be cut off after a minute, so a question
   * that is not answered yet says so, and `awaitAnswer` keeps waiting.
   */
  async question(conversationId: string, input: QuestionInput, waitMs = questionWaitMs): Promise<QuestionResult> {
    const r = this.runningIn(conversationId);
    if (!r) throw new OperationError("refused", tr("A question is put to the person only during a turn of this conversation"));
    const options = input.options?.map((o) => ({ ...o, image: o.image && !o.image.split(/[\\/]/).includes("..") && !path.isAbsolute(o.image) ? o.image : undefined }));
    const q: QuestionInput = { ...input, ...(options ? { options } : {}) };
    const id = randomUUID();
    const final = new Promise<QuestionResult>((resolve) => {
      const timer = setTimeout(() => done(null), questionMs);
      const done = (a: Answer | null) => {
        if (!this.questions.has(id)) return;
        clearTimeout(timer);
        this.questions.delete(id);
        const text = answerText(q, a);
        this.line(conversationId, { kind: "question", jobId: r.jobId, question: q.question, answer: text });
        this.emit(conversationId);
        resolve({ questionId: id, answered: a !== null, pending: false, answer: a, text });
      };
      this.questions.set(id, { ...q, id, jobId: r.jobId, conversationId, at: Date.now(), resolve: done });
    });
    this.answers.set(id, { jobId: r.jobId, conversationId, final });
    this.emit(conversationId, { question: id });
    return this.awaitAnswer(id, waitMs);
  }
  /** Wait for the answer to a question, at most `waitMs`; says so when it is still open. */
  async awaitAnswer(questionId: string, waitMs = questionWaitMs, conversationId?: string): Promise<QuestionResult> {
    const a = this.answers.get(questionId);
    if (!a || (conversationId && a.conversationId !== conversationId)) throw new OperationError("not_found", tr("There is no such question in this turn"));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const later = new Promise<QuestionResult>((resolve) => {
      timer = setTimeout(
        () => resolve({ questionId, answered: false, pending: true, answer: null, text: "Not answered yet. Call ask_user with action wait and this questionId to keep waiting." }),
        Math.max(0, Math.min(waitMs, questionWaitMs)),
      );
    });
    try {
      return await Promise.race([a.final, later]);
    } finally {
      clearTimeout(timer);
    }
  }
  /** A turn ended or was stopped: its open questions close unanswered, and their answers are let go. */
  private endQuestions(jobId: string) {
    for (const q of this.questions.values()) if (q.jobId === jobId) q.resolve(null);
    for (const [id, a] of this.answers) if (a.jobId === jobId) this.answers.delete(id);
  }
  pendingQuestions(conversationId: string) {
    return [...this.questions.values()].filter((q) => q.conversationId === conversationId).map(({ resolve: _r, ...q }) => q);
  }
  reply(questionId: string, answer: Answer | null) {
    const q = this.questions.get(questionId);
    if (!q) throw new OperationError("not_found", tr("That question is no longer open"));
    if (answer) {
      const known = new Set((q.options ?? []).map((o) => o.id));
      const choices = (answer.choices ?? []).filter((c) => known.has(c));
      if (!q.multiple && choices.length > 1) throw new OperationError("invalid_input", tr("Choose one"));
      const missing = (q.fields ?? []).filter((f) => f.required && !answer.values?.[f.id]?.trim());
      if (missing.length) throw new OperationError("invalid_input", tr("Fill in: {fields}"), { fields: missing.map((f) => f.label).join(", ") });
      q.resolve({ ...answer, choices });
    } else q.resolve(null);
    return { ok: true };
  }

  /** Sign in to an agent by one of the methods it offers; the agent runs its own sign-in and keeps it. Scholay sees no credential. */
  async authenticate(agentId: string, methodId: string) {
    const link = await this.connect(this.agent(agentId));
    if (!(link.conn.info?.authMethods ?? []).some((m) => m.id === methodId)) throw new OperationError("invalid_input", tr("The agent has no such sign-in method"));
    await link.conn.request("authenticate", { methodId }, 15 * 60_000);
    return { ok: true };
  }

  // Door 3: the tools, through the shim ------------------------------------

  private mcpServer(conversationId: string): McpServer {
    if (!this.door) throw new OperationError("unavailable", tr("The engine's door is not open; Scholay's tools cannot be offered"));
    let token = this.tokenOf.get(conversationId);
    if (!token) {
      token = randomBytes(24).toString("hex");
      this.tokenOf.set(conversationId, token);
      this.tokens.set(token, conversationId);
    }
    return {
      name: "scholay",
      command: process.execPath,
      args: [shimPath()],
      env: [
        { name: "SCHOLAY_ENGINE_PORT", value: String(this.door.port) },
        { name: "SCHOLAY_AGENT_TOKEN", value: token },
      ],
    };
  }

  /** The conversation a shim's token is bound to, or null. */
  bind(token: string) {
    return this.tokens.get(token) ?? null;
  }

  tools() {
    this.toolList ??= agentTools(this.engine.catalogue);
    return this.toolList;
  }
  /** The tools a conversation's agent is offered; `session` (closing an outside session) only to an outside agent. */
  listTools(conversationId?: string | null) {
    const outside = conversationId === null || (!!conversationId && this.conversation(conversationId).agentId === outsideAgentId);
    return { tools: this.tools().filter((t) => outside || t.name !== "session").map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) };
  }

  /** One tool call from an agent: decided by the policy, run as the agent, written to the ledger. */
  async callTool(conversationId: string, params: { name?: string; arguments?: Record<string, unknown> }) {
    const fail = (text: string) => ({ content: [{ type: "text", text }], isError: true });
    const c = this.conversation(conversationId);
    const r = this.running.get(c.projectId);
    if (!r || r.conversationId !== conversationId)
      return fail(
        c.agentId === outsideAgentId
          ? "This outside session is closed. Ask the person to open a session for an outside agent in Scholay, in Obsidian's Assistant panel."
          : "No turn of this conversation is running; Scholay's tools work only during a turn.",
      );
    if (r.outside) this.keepOpen(r);
    const tool = this.tools().find((t) => t.name === params.name);
    const { action, ...rest } = (params.arguments ?? {}) as Record<string, unknown>;
    const op = tool?.actions[String(action)];
    const entry: LedgerEntry = {
      id: randomUUID(),
      jobId: r.jobId,
      conversationId,
      at: Date.now(),
      tool: String(params.name ?? ""),
      action: String(action ?? ""),
      operation: op?.name ?? null,
      inputDigest: digestOf(params.arguments),
      decision: "refused",
      ok: false,
      effects: [],
    };
    const record = (e: LedgerEntry) => {
      if (this.closed) return;
      this.store.put("ledger", { id: e.id, job_id: e.jobId }, e);
      // An outside agent streams nothing to Scholay: each call it makes is shown in the conversation from the ledger.
      if (r.outside)
        this.line(conversationId, {
          kind: "update",
          jobId: e.jobId,
          update: { sessionUpdate: "tool_call", toolCallId: e.id, title: `mcp__scholay__${e.tool}`, kind: "other", status: e.ok ? "completed" : "failed", rawInput: params.arguments ?? {}, ...(e.error ? { content: [{ type: "content", content: { type: "text", text: e.error } }] } : {}) },
        });
      this.emit(conversationId, { jobId: e.jobId });
    };
    if (!tool || !op) {
      record({ ...entry, error: "unknown tool or action" });
      return fail(tool ? `${tool.name} has no action ${String(action)}. Actions: ${Object.keys(tool.actions).join(", ")}.` : `There is no tool ${String(params.name)}.`);
    }
    const decision: Decision = decide(op, r.scope, !!r.outside);
    if (decision === "refuse") {
      const why = refusalReason(op, r.scope);
      record({ ...entry, error: why });
      this.line(conversationId, { kind: "system", jobId: r.jobId, text: `Refused ${tool.name}.${action}: ${why}` });
      return fail(why);
    }
    // The call as it runs: the agent's fields, with the conversation's project and the conversation filled in.
    const shape = (op.input as any).shape ?? {};
    const input = { ...rest, ...("projectId" in shape ? { projectId: c.projectId } : {}), ...("conversationId" in shape ? { conversationId } : {}) };
    let decided: LedgerEntry["decision"] = "allowed";
    if (decision === "ask" && r.allowed?.has(op.name) && !acceptingOps.has(op.name)) decided = "asked-yes";
    else if (decision === "ask") {
      // The panel shows the call as the agent made it; what it will do is said from the call as it runs, once:
      // the same call again waits on the ask already open.
      const key = `${op.name} ${digestOf(rest)}`;
      const said = this.openAsk(r.jobId, key) ? undefined : await this.saidOf(op, input);
      // The turn may have ended, been stopped or the session closed while the ask was read: nothing is put to the person then.
      if (r.ended || this.running.get(c.projectId) !== r) {
        record({ ...entry, error: "the turn or session ended before the person was asked" });
        return fail(r.outside ? "This outside session was closed before the person was asked; nothing was done." : "This turn was stopped or ended before the person was asked; nothing was done.");
      }
      const answer = await this.ask({ jobId: r.jobId, conversationId, tool: tool.name, action: String(action), operation: op.name, input: rest, said, key });
      if (answer === "waiting") {
        record({ ...entry, decision: "waiting", error: "the person has not answered yet" });
        return fail(
          "The person has not answered yet; nothing was done. The request stays open in Scholay's panel. Call the same action with the same fields again to wait for the answer, or tell the person what you are waiting for.",
        );
      }
      const yes = answer === "yes";
      decided = yes ? "asked-yes" : "asked-no";
      this.line(conversationId, { kind: "permission", jobId: r.jobId, title: `${tool.name}.${String(action)}`, decision: decided });
      if (!yes) {
        record({ ...entry, decision: decided, error: "the user did not agree" });
        return fail("The person declined. It was not done; do not ask again for the same thing unless they say so.");
      }
    }
    try {
      const out = await this.engine.catalogue.call(op.name, input, { engine: this.engine, host: noHost, caller: "agent" });
      record({ ...entry, decision: decided, ok: true, effects: effectsOf(op.effects, out) });
      let text = JSON.stringify(out, null, 1);
      if (text.length > resultChars) text = text.slice(0, resultChars) + `\n… cut at ${resultChars} characters; ask for less.`;
      return { content: [{ type: "text", text }] };
    } catch (e: any) {
      record({ ...entry, decision: decided, error: said(e) });
      return fail(said(e));
    }
  }

  /**
   * What a call put to the person will do (the catalogue's `ask`), from the call
   * as it runs: checked against the operation's schema, so that the ask gets
   * the conversation's project and the fields' defaults. A call whose fields do
   * not pass, or an ask that fails, is put to the person without it.
   */
  private async saidOf(op: Operation<Engine>, input: Record<string, unknown>): Promise<Said | undefined> {
    if (!op.ask) return undefined;
    const parsed = op.input.safeParse(input);
    if (!parsed.success) return undefined;
    try {
      return await op.ask(this.engine, parsed.data);
    } catch {
      return undefined;
    }
  }

  ledger(jobId: string): LedgerEntry[] {
    return this.store.rows<LedgerEntry>("ledger", "WHERE job_id = ?", jobId).sort((a, b) => a.at - b.at);
  }

  // Door 2: what the agent asks of the client ------------------------------

  private async agentRequest(link: Link, method: string, params: any): Promise<unknown> {
    const conversationId = link.sessions.get(params?.sessionId);
    if (!conversationId) throw Object.assign(new Error("Unknown session"), { code: -32602 });
    const c = this.conversation(conversationId);
    const r = this.running.get(c.projectId);
    const jobId = r?.conversationId === conversationId ? r.jobId : "";
    const { project } = await this.engine.projects.open(c.projectId);

    if (method === "session/request_permission") {
      const tc = params.toolCall ?? {};
      const title: string = tc.title ?? link.titles.get(tc.toolCallId) ?? "";
      const tool = scholayToolOf(title, tc, link.toolNames.get(tc.toolCallId));
      const own = tool === null || !this.tools().some((t) => t.name === tool);
      // In a job of scope full the person allowed the agent's own tools in advance.
      const full = r?.conversationId === conversationId && r.scope === "full";
      let allow = !own || full;
      let askable = true;
      let decision = allow ? (own ? "allowed: a tool of the agent's own, in a turn with full access" : "allowed: a Scholay tool, decided by the policy when it runs") : "refused: a tool of the agent's own";
      // An edit of its own that names the files it writes: allowed, because its writes are taken into this turn's changes.
      if (own && tc.kind === "edit" && r?.conversationId === conversationId) {
        const why = await this.ownEdit(r, project.root, c.projectId, tc);
        if (why === null) {
          allow = true;
          decision = full ? "allowed: an edit of its own; what it writes is in this turn's changes, applied when the turn ends" : "allowed: an edit of its own; what it writes is held in this turn's changes for review";
        } else if (!allow) decision = `refused: ${why}`;
        // Otherwise the turn has full access: the edit runs, and what it writes to the manuscript is found at the gate.
        // An edit that names a file it may not write (a protected one) is refused in every scope, full included, and the person is not asked.
        if (why !== null && this.editPaths(project.root, tc) !== null) {
          askable = false;
          allow = false;
          decision = `refused: ${why}`;
        }
      }
      // A tool of the agent's own, not allowed in this project: put to the person, who allows it once, allows the
      // agent's own tools for the rest of this turn, or declines. The agent waits for as long as the turn runs.
      if (own && !allow && askable && r?.conversationId === conversationId && r.allowed?.has(ownToolAsk)) {
        allow = true;
        decision = "asked-yes: a tool of the agent's own, allowed by the person for this turn";
      } else if (own && !allow && askable && r?.conversationId === conversationId && !r.ended) {
        const shown = title || tc.kind || "a tool of the agent's own";
        const command = (tc.rawInput as { command?: unknown } | undefined)?.command;
        const ask = {
          jobId: r.jobId,
          conversationId,
          tool: "own",
          action: String(tc.kind ?? ""),
          operation: ownToolAsk,
          input: { title: shown, ...(tc.kind ? { kind: tc.kind } : {}), ...(tc.rawInput && typeof tc.rawInput === "object" ? { input: tc.rawInput } : {}) },
          said: { text: /* i18n */ "The agent asks to use a tool of its own, which Scholay does not record: {tool}", vars: { tool: shown }, ...(typeof command === "string" && command.trim() !== shown.trim() ? { items: [command.slice(0, 2000)] } : {}) },
          key: `${ownToolAsk} ${tc.toolCallId ?? digestOf({ title: shown, input: tc.rawInput ?? null })}`,
        };
        // The agent waits on its request, so the ask is not left open for ever: unanswered, it is a no.
        let expired = false;
        let timer: NodeJS.Timeout | undefined;
        const limit = new Promise<"expired">((resolve) => {
          timer = setTimeout(() => resolve("expired"), ownAskMs());
          timer.unref?.();
        });
        const answered = (async () => {
          let a = await this.ask(ask);
          while (a === "waiting" && !expired) a = await this.ask(ask);
          return a;
        })();
        const answer = await Promise.race([answered, limit]);
        clearTimeout(timer);
        if (answer === "expired") {
          expired = true;
          const open = this.openAsk(r.jobId, ask.key);
          if (open) {
            open.resolve(false);
            this.asks.delete(open.id);
            this.emit(conversationId);
          }
        }
        allow = answer === "yes";
        decision = allow
          ? "asked-yes: a tool of the agent's own, allowed by the person"
          : answer === "expired"
            ? "asked-no: a tool of the agent's own; the person did not answer in time"
            : "asked-no: a tool of the agent's own, declined by the person, or the turn ended first";
      }
      const options: { optionId: string; kind: string }[] = params.options ?? [];
      const pick = (kinds: string[]) => options.find((o) => kinds.includes(o.kind));
      const chosen = allow ? pick(["allow_once"]) ?? pick(["allow_always"]) : pick(["reject_once"]) ?? pick(["reject_always"]);
      const shown = title || tc.kind || "a tool of the agent's own";
      this.line(conversationId, { kind: "permission", jobId, title: shown, decision });
      if (!allow && r?.conversationId === conversationId) r.refused = shown;
      if (!chosen) return { outcome: { outcome: "cancelled" } };
      return { outcome: { outcome: "selected", optionId: chosen.optionId } };
    }

    if (method === "fs/read_text_file") {
      const rel = this.relative(project.root, params.path);
      if (rel === null) {
        this.line(conversationId, { kind: "file", jobId, method, path: String(params.path), decision: "refused: outside the project" });
        throw new Error("Scholay reads files inside the project only.");
      }
      // The agent reads its own edits back: the turn's change set first, then the file as it stands.
      const text = (await this.engine.manuscripts.staged(c.projectId, rel).catch(() => null)) ?? (await readReplaced(path.join(project.root, rel), "utf8"));
      if (!params.line && !params.limit) return { content: text };
      const lines = text.split("\n");
      const from = Math.max(1, Number(params.line ?? 1));
      return { content: lines.slice(from - 1, params.limit ? from - 1 + Number(params.limit) : undefined).join("\n") };
    }

    if (method === "fs/write_text_file") {
      const rel = this.relative(project.root, params.path);
      const refuse = (why: string) => {
        this.line(conversationId, { kind: "file", jobId, method, path: String(params.path), decision: `refused: ${why}` });
        throw new Error(why);
      };
      if (rel === null) return refuse("Scholay writes files inside the project only.");
      if (await this.isProtected(c.projectId, rel)) return refuse(`${rel} is protected in this project; it is not written.`);
      if (r?.conversationId !== conversationId) return refuse("No turn of this conversation is running; a write is gathered in a turn's changes.");
      try {
        await this.engine.manuscripts.stage(c.projectId, rel, String(params.content ?? ""));
      } catch (e: any) {
        return refuse(said(e));
      }
      this.line(conversationId, { kind: "file", jobId, method, path: rel, decision: "held: in this turn's changes, for the person to review; the project is not written" });
      return null;
    }

    throw Object.assign(new Error(`Scholay does not offer ${method}`), { code: -32601 });
  }

  /** A path Scholay never lets the agent write: its own records, Obsidian's, the project's file, and what the project protects. */
  private async isProtected(projectId: string, rel: string) {
    return rel.startsWith(".scholay/") || rel.startsWith(".obsidian/") || rel === "scholay.project.json" || !(await this.engine.manuscripts.writable(projectId, rel));
  }

  /** The project files an edit tool of the agent's own names (its locations, its diffs, its input), or null when it names none or one outside. */
  private editPaths(root: string, tc: any): string[] | null {
    const named = [
      ...(Array.isArray(tc?.locations) ? tc.locations.map((l: any) => l?.path) : []),
      ...(Array.isArray(tc?.content) ? tc.content.filter((x: any) => x?.type === "diff").map((x: any) => x.path) : []),
      tc?.rawInput?.file_path,
      tc?.rawInput?.path,
      tc?.rawInput?.notebook_path,
    ].filter((p): p is string => typeof p === "string" && !!p);
    if (!named.length) return null;
    const rels = [...new Set(named.map((p) => this.relative(root, p)))];
    return rels.some((x) => x === null) ? null : (rels as string[]);
  }

  /**
   * An edit tool of the agent's own: allowed when it names the text files of
   * the project it writes, none of them protected. Each file is kept as it
   * was, so that what the agent writes is taken into the turn's changes at the
   * end and the file put back. Returns why it is refused, or null.
   */
  private async ownEdit(r: Running, root: string, projectId: string, tc: any): Promise<string | null> {
    const rels = this.editPaths(root, tc);
    if (!rels) return "an edit of its own that names no file of the project; Scholay's files tool writes into this turn's changes";
    for (const rel of rels) {
      if (await this.isProtected(projectId, rel)) return `${rel} is protected in this project`;
      try {
        await this.engine.manuscripts.changes.check(root, rel);
      } catch (e: any) {
        return `${rel}: ${e?.message ?? e}`;
      }
    }
    await this.keepAsWas(r, root, rels);
    if (tc?.toolCallId) r.editCalls.set(tc.toolCallId, rels);
    return null;
  }

  /** Files an edit of the agent's own will write, kept as they are now, once per turn. */
  private async keepAsWas(r: Running, root: string, rels: string[]) {
    for (const rel of rels) {
      if (r.touched.has(rel)) continue;
      const original = await readReplaced(projectPath(root, rel), "utf8").catch((e) => (e?.code === "ENOENT" ? null : Promise.reject(e)));
      r.touched.set(rel, { original, agent: null });
      // The gate's word for it during the turn is not needed: it is taken into the turn's changes at the end.
      r.told.add(rel);
    }
  }

  /** An edit tool of the agent's own, as it announces and finishes: its files kept as they were, then what it left noted. */
  private async followEdit(r: Running, conversationId: string, update: any) {
    const root = this.engine.projects.get(this.conversation(conversationId).projectId).root;
    if (update.sessionUpdate === "tool_call" && update.kind === "edit" && !r.editCalls.has(update.toolCallId)) {
      const rels = this.editPaths(root, update);
      if (!rels) return;
      const ok: string[] = [];
      for (const rel of rels)
        if (!(await this.isProtected(this.conversation(conversationId).projectId, rel)) && (await this.engine.manuscripts.changes.check(root, rel).then(() => true, () => false))) ok.push(rel);
      await this.keepAsWas(r, root, ok);
      r.editCalls.set(update.toolCallId, ok);
      return;
    }
    if (update.sessionUpdate === "tool_call_update" && (update.status === "completed" || update.status === "failed"))
      for (const rel of r.editCalls.get(update.toolCallId) ?? []) {
        const t = r.touched.get(rel);
        const now = await readReplaced(projectPath(root, rel)).catch(() => null);
        if (t) t.agent = now ? digest(now) : "";
      }
  }

  /**
   * At the end of a turn: each file the agent's own edit tools wrote is taken
   * into the turn's change set, with the text it had before as its base, and
   * put back as it was. A file changed again after the agent's last edit is
   * left as it is, and said: that change is someone else's.
   */
  private async takeOwnEdits(r: Running, projectId: string, conversationId: string) {
    const root = this.engine.projects.get(projectId).root;
    for (const [rel, t] of r.touched) {
      const full = projectPath(root, rel);
      const now = await readReplaced(full, "utf8").catch((e) => (e?.code === "ENOENT" ? null : Promise.reject(e)));
      if (now === t.original) continue;
      if (t.agent !== null && (now === null ? "" : digest(now)) !== t.agent) {
        this.line(conversationId, { kind: "system", jobId: r.jobId, text: `${rel} changed after the agent's last edit; it is left as it is.` });
        continue;
      }
      if (now === null) {
        // Removing a file is not offered: it is put back.
        if (t.original !== null) await atomicText(full, t.original);
        this.line(conversationId, { kind: "file", jobId: r.jobId, method: "own edit", path: rel, decision: "put back: the agent removed it, and removing files is not offered" });
        continue;
      }
      await this.engine.manuscripts.stage(projectId, rel, now, t.original);
      // Put back only what the agent left: a write since then stays.
      const still = await readReplaced(full, "utf8").catch(() => null);
      if (still === now) {
        if (t.original === null) await fsp.rm(full, { force: true });
        else await atomicText(full, t.original);
      }
      this.line(conversationId, { kind: "file", jobId: r.jobId, method: "own edit", path: rel, decision: "held: written by the agent's own tool, put back, and in this turn's changes for review" });
    }
  }

  private relative(root: string, p: unknown) {
    if (typeof p !== "string" || !p) return null;
    const full = path.resolve(root, p);
    const rel = path.relative(root, full);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
    return rel.split(path.sep).join("/");
  }

  private agentNotification(link: Link, method: string, params: any) {
    if (method !== "session/update") return;
    const sessionId = params?.sessionId;
    const conversationId = link.sessions.get(sessionId);
    if (!conversationId || link.replaying.has(sessionId)) return;
    const update = params.update ?? {};
    if (update.sessionUpdate === "tool_call" && update.toolCallId && update.title) link.titles.set(update.toolCallId, update.title);
    const stated = statedToolName(update);
    // A new call starts without a name: one an earlier call of the same id stated is never taken for it.
    if (update.sessionUpdate === "tool_call" && update.toolCallId) link.toolNames.delete(update.toolCallId);
    if (update.toolCallId && stated) link.toolNames.set(update.toolCallId, stated);
    if (update.sessionUpdate === "config_option_update" && Array.isArray(update.configOptions)) this.configs.set(conversationId, update.configOptions);
    const r = this.runningIn(conversationId);
    this.line(conversationId, { kind: "update", jobId: r?.jobId ?? "", update });
    if (r && update.toolCallId && (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update")) void this.followEdit(r, conversationId, update).catch(() => undefined);
    // What the agent's own tools reach outside the project is said in the transcript; Scholay's guarantees cover writes, not an agent's own reads.
    if (Array.isArray(update.locations) && update.toolCallId) {
      const root = this.engine.projects.get(this.conversation(conversationId).projectId).root;
      for (const loc of update.locations) {
        const p = typeof loc?.path === "string" ? loc.path : null;
        if (!p || !path.isAbsolute(p) || this.relative(root, p) !== null) continue;
        const key = `${update.toolCallId}|${p}`;
        if (link.outside.has(key)) continue;
        link.outside.add(key);
        this.line(conversationId, { kind: "system", jobId: r?.jobId ?? "", text: `The agent's own tool reached a file outside the project: ${p}` });
      }
    }
  }
}

/** An error as the agent reads it: in English, with its values in place. */
function said(e: any): string {
  const message = e?.message ?? String(e);
  return e instanceof OperationError && e.data && typeof e.data === "object" ? translate("en", message, e.data as MessageVars) : message;
}

/** A text written whole and at once, so a file is never seen half written. */
async function atomicText(full: string, text: string) {
  const tmp = `${full}.scholay-${process.pid}-${Date.now()}.tmp`;
  await fsp.writeFile(tmp, text);
  await renameOver(tmp, full);
}

/** The records a call created or changed, from its result: an id, or a list of things with ids. */
function effectsOf(kinds: string[], out: unknown): LedgerEntry["effects"] {
  if (!kinds.length || !out || typeof out !== "object") return [];
  const kind = kinds[0];
  const o = out as Record<string, unknown>;
  if (typeof o.id === "string") return [{ kind, id: o.id }];
  if (Array.isArray(out)) return out.filter((x) => x && typeof x.id === "string").map((x) => ({ kind, id: x.id }));
  if (o.adopted && typeof (o.adopted as any).id === "string") return [{ kind, id: (o.adopted as any).id }];
  return [];
}
