/**
 * The assistant's records (plan, 5): agents, conversations, jobs and the
 * ledger. A conversation belongs to a project; a job is one turn; one job
 * runs at a time per project; nothing is ever sent twice on its own.
 */
import { z } from "zod/v4";

/** An agent that speaks the Agent Client Protocol: how to start it. Scholay stores no sign-in of its own. */
export const AgentSchema = z.object({
  id: z.string(),
  name: z.string(),
  command: z.string(),
  args: z.array(z.string()).default([]),
  /** The agent's own mode in which writes ask for permission, set for every session when it has one. */
  askingMode: z.string().optional(),
  /** What Scholay recommends for this agent's own settings, shown to the user, never applied by Scholay. */
  recommended: z.string().optional(),
  /** How the agent's ACP command is installed, shown when it cannot be started. */
  install: z.string().optional(),
  /**
   * A sign-in method of the agent's own that only takes up a login the agent
   * already keeps (Cursor's cursor_login), called each time the agent is
   * started, when it offers it. Scholay passes no credential; one that would
   * open a sign-in of its own is never named here, and is left to the person.
   */
  signIn: z.string().optional(),
});
export type Agent = z.infer<typeof AgentSchema>;

/**
 * The scope of a turn (plan, 5.2): `read` answers and reviews; `propose`
 * suggests changes and applies none; `apply` may apply what the user asked
 * for; `full` (full-access-scope.md) asks the person nothing more, and is
 * offered only in a project where the person allowed it.
 */
export const turnScopes = ["read", "propose", "apply", "full"] as const;
export type TurnScope = (typeof turnScopes)[number];

export const ConversationSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  title: z.string(),
  agentId: z.string(),
  /** The agent's session, while it lasts; a new one is made when the agent cannot load it. */
  sessionId: z.string().optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
  archived: z.boolean().optional(),
});
export type Conversation = z.infer<typeof ConversationSchema>;

/** The agent of a conversation that holds outside-agent sessions: never started, it has no command. */
export const outsideAgentId = "outside";
/**
 * What ends an outside session besides Close, the agent's own close and the
 * engine stopping (outside-agent-sessions.md, 3.4): `idle`, two hours after its
 * last tool call; `closed`, nothing until the person closes it, and at the
 * latest a day after it was opened. The person chooses when opening it.
 */
export const outsideUntil = ["idle", "closed"] as const;
export type OutsideUntil = (typeof outsideUntil)[number];

export const jobStates = ["queued", "starting", "running", "completed", "failed", "interrupted", "uncertain"] as const;
/** The page in front of the person: a project file (a chapter), a library source at a page, or a page of Scholay's own. */
export const LookingSchema = z.object({
  label: z.string().max(300),
  path: z.string().max(4096).optional(),
  assetId: z.string().max(100).optional(),
  page: z.number().int().min(1).optional(),
});
export type Looking = z.infer<typeof LookingSchema>;

export const JobSchema = z.object({
  id: z.string(),
  conversationId: z.string(),
  projectId: z.string(),
  agentId: z.string(),
  scope: z.enum(turnScopes),
  text: z.string(),
  /** Project files sent with the turn: each as a link, and an image as itself where the agent takes images. */
  files: z.array(z.string()).optional(),
  /** The task template chosen for this turn only (distillation, 8.5); absent for a general turn. */
  task: z.string().optional(),
  /** The page the person had in front when they sent the turn (design, 4). */
  looking: z.lazy(() => LookingSchema).optional(),
  state: z.enum(jobStates),
  stopReason: z.string().optional(),
  /** The tool of the agent's own whose refusal the agent ended the turn on (`stopReason: "refused"`), by its title. */
  refused: z.string().optional(),
  error: z.string().optional(),
  createdAt: z.number(),
  startedAt: z.number().optional(),
  endedAt: z.number().optional(),
  /** What the gate found when the turn ended: changes taken in or held. */
  gate: z.object({ held: z.array(z.string()), adopted: z.string().nullable() }).optional(),
  /** The change set the turn gathered its writes in, left for review (design, 4). */
  changes: z.string().optional(),
  /**
   * `outside`: a session for an agent the engine did not start, opened and
   * closed by the person (outside-agent-sessions.md). Absent for a turn.
   */
  kind: z.enum(["turn", "outside"]).optional(),
  /** For an outside session: what ends it besides Close (outsideUntil). Absent for a turn, and for a session opened before the choice existed. */
  until: z.enum(outsideUntil).optional(),
});
export type Job = z.infer<typeof JobSchema>;

/** One tool call an agent made, with what it did (plan, 5.4). */
export const LedgerEntrySchema = z.object({
  id: z.string(),
  jobId: z.string(),
  conversationId: z.string(),
  at: z.number(),
  tool: z.string(),
  action: z.string(),
  operation: z.string().nullable(),
  inputDigest: z.string(),
  decision: z.enum(["allowed", "asked-yes", "asked-no", "waiting", "refused"]),
  ok: z.boolean(),
  error: z.string().optional(),
  /** Records the call created or changed: proposal, version, slice, comment… with their ids. */
  effects: z.array(z.object({ kind: z.string(), id: z.string() })),
});
export type LedgerEntry = z.infer<typeof LedgerEntrySchema>;

/** One line of a conversation's transcript, as Scholay received or sent it. */
export type TranscriptLine =
  | { at: number; jobId: string; kind: "user"; text: string; scope: TurnScope; files?: string[]; task?: string }
  | { at: number; jobId: string; kind: "update"; update: Record<string, unknown> }
  | { at: number; jobId: string; kind: "permission"; title: string; decision: string }
  | { at: number; jobId: string; kind: "file"; method: string; path: string; decision: string }
  | { at: number; jobId: string; kind: "system"; text: string }
  | { at: number; jobId: string; kind: "question"; question: string; answer: string };

/**
 * A question an agent puts to the person during a turn (the ask_user tool):
 * choices to click, each with an optional picture from the project, several at
 * once when `multiple`, short fields to fill, or free text. The answer is the
 * tool call's result.
 */
export const QuestionOptionSchema = z.object({
  id: z.string().min(1).max(80),
  label: z.string().min(1).max(200),
  description: z.string().max(500).optional(),
  /** A project file to show with the choice, relative to the project's folder. */
  image: z.string().max(500).optional(),
});
export const QuestionFieldSchema = z.object({
  id: z.string().min(1).max(80),
  label: z.string().min(1).max(200),
  type: z.enum(["text", "number", "choice"]).default("text"),
  options: z.array(z.string().max(200)).max(20).optional(),
  required: z.boolean().optional(),
});
export const QuestionSchema = z.object({
  question: z.string().min(1).max(1000),
  options: z.array(QuestionOptionSchema).max(12).optional(),
  multiple: z.boolean().optional(),
  fields: z.array(QuestionFieldSchema).max(8).optional(),
  /** Whether the person may also answer in their own words. Always so when there are neither options nor fields. */
  allowText: z.boolean().optional(),
});
export type QuestionInput = z.infer<typeof QuestionSchema>;
export const AnswerSchema = z.object({
  choices: z.array(z.string()).max(12).optional(),
  values: z.record(z.string(), z.string().max(2000)).optional(),
  text: z.string().max(4000).optional(),
});
export type Answer = z.infer<typeof AnswerSchema>;

/** An answer in words, for the transcript: the labels chosen, the fields filled, the text. */
export function answerText(q: QuestionInput, a: Answer | null): string {
  if (!a) return "No answer";
  const parts: string[] = [];
  const chosen = (a.choices ?? []).map((id) => q.options?.find((o) => o.id === id)?.label ?? id);
  if (chosen.length) parts.push(chosen.join(", "));
  for (const [id, v] of Object.entries(a.values ?? {})) if (v.trim()) parts.push(`${q.fields?.find((f) => f.id === id)?.label ?? id}: ${v.trim()}`);
  if (a.text?.trim()) parts.push(a.text.trim());
  return parts.join("; ") || "No answer";
}

export const defaultAgents: Agent[] = [
  {
    id: "codex",
    name: "Codex",
    command: "codex-acp",
    args: [],
    askingMode: "read-only",
    recommended: /* i18n */ "Scholay sets Codex's read-only mode in a project: its own writes ask first and are refused, and changes go through Scholay's proposals. Sign in with Codex itself (codex login); Scholay stores nothing.",
    install: "npm install -g @agentclientprotocol/codex-acp",
  },
  {
    id: "claude-code",
    name: "Claude Code",
    command: "claude-agent-acp",
    args: [],
    askingMode: "default",
    recommended: /* i18n */ "Scholay keeps Claude Code in its default mode, which asks before edits and commands; in a project its commands are put to you, and changes go through Scholay's proposals. Sign in with Claude Code itself (claude, then /login); Scholay stores nothing.",
    install: "npm install -g @agentclientprotocol/claude-agent-acp",
  },
  {
    id: "cursor",
    name: "Cursor",
    command: "cursor-agent",
    args: ["acp"],
    // No asking mode: Cursor's agent mode does not ask before its own edits, and its plan and ask modes write nothing,
    // not even through Scholay's tools. Its default agent mode writes through Scholay's tools; the gate holds the rest.
    signIn: "cursor_login",
    recommended: /* i18n */ "Scholay starts Cursor's agent through its ACP command, in its own agent mode, and takes up the login Cursor keeps. Its writes go through Scholay's tools into the turn's changes for review; an edit with Cursor's own tool, which does not ask first, is held at the gate. Sign in with Cursor itself (cursor-agent login); Scholay stores nothing.",
    install: "curl https://cursor.com/install -fsS | bash",
  },
  {
    id: "antigravity",
    name: "Antigravity",
    command: "agy",
    args: ["acp"],
    askingMode: "default",
    recommended: /* i18n */ "Scholay keeps Antigravity in its default mode, which asks before edits and commands; in a project its commands are put to you. Sign in with Antigravity itself; Scholay stores nothing.",
  },
];

/**
 * The name an ask carries when it is for a tool of the agent's own (a shell
 * command, a tool of another server) rather than for an operation of
 * Scholay's: no operation of the catalogue, only what the person is asked.
 */
export const ownToolAsk = "agent.ownTool";

/** What the policy needs to know about an operation. */
export type PolicyOperation = { name: string; class: "query" | "edit" | "act"; policy: "free" | "confirm" | "never" };
export type Decision = "allow" | "ask" | "refuse";

/** Operations of class edit or act that a `read` turn may still use: comments and proposals change no text. */
const allowedInRead = new Set(["comments.add", "manuscript.propose", "files.write", "files.edit", "assistant.endOutside"]);
/** Operations that write what was proposed: allowed in apply, put to the user in propose, refused in read. */
export const acceptingOps: ReadonlySet<string> = new Set(["manuscript.accept", "changes.accept"]);
const accepting = acceptingOps;
/** Operations that record a handing-over to someone else: put to the person even in `full` (full-access-scope.md, 8.2). */
const askedInFull: ReadonlySet<string> = new Set(["deliveries.make", "deliveries.publish"]);

/**
 * The one rule for every tool call an agent makes (plan, 5.3):
 * (operation, turn scope) → allow, ask the user, or refuse. An outside agent
 * (outside-agent-sessions.md, 3.3) is not watched turn by turn, so whatever it
 * would accept is put to the person in every scope that allows it at all,
 * except `full`: there neither a turn nor an outside session is asked,
 * but for a delivery.
 */
export function decide(op: PolicyOperation, scope: TurnScope, outside = false): Decision {
  if (op.policy === "never") return "refuse";
  if (accepting.has(op.name)) return scope === "read" ? "refuse" : scope === "full" || (scope === "apply" && !outside) ? "allow" : "ask";
  if (scope === "read" && op.class !== "query" && !allowedInRead.has(op.name)) return "refuse";
  if (op.policy === "confirm") return scope === "full" && !askedInFull.has(op.name) ? "allow" : "ask";
  return "allow";
}

/** Why a call was refused, in words an agent can act on. */
export function refusalReason(op: PolicyOperation, scope: TurnScope) {
  if (op.policy === "never") return `${op.name} is not available to an assistant.`;
  if (accepting.has(op.name) && scope === "read")
    return "This turn's scope is read: nothing may be applied. Leave the proposal for the user to decide.";
  if (scope === "read") return `This turn's scope is read: ${op.name} would change Scholay's records. Answer, review or comment instead.`;
  return `${op.name} was refused.`;
}

/** The instructions every turn carries before the user's text (distillation, 8.2; plan, 5.2). */
export type TurnReading = {
  /** The format policy (distillation, 6.6). */
  policy: string;
  task: { id: string; name: string; requirements: string; general: boolean };
  /** The task's entry skill, as text. */
  entry: { id: string; text: string } | null;
  /** Skills the person enabled for this project, by id. */
  skills: { id: string; description: string }[];
};

/** One line saying what the person has in front of them, so that "this chapter" or "this page" can be understood. */
export function lookingLine(l: Looking) {
  const where = l.path ? ` (project file ${l.path})` : l.assetId ? ` (library source ${l.assetId}${l.page ? `, page ${l.page}` : ""}; read it with Scholay's source tools)` : "";
  return `The user is looking at: ${l.label}${where}. Read it before answering a question about "this" page, chapter or passage.`;
}

export function turnInstructions(scope: TurnScope, project: { name: string; root: string; format: string }, reading?: TurnReading, looking?: Looking) {
  const lines = [
    `You are a research assistant working in the Scholay project "${project.name}" (folder: ${project.root}; manuscript format: ${project.format}).`,
    "Scholay's tools are served to you by the MCP server named scholay. Use them for the manuscript, the library and the sources.",
    "To change any text file of the project (a chapter, manuscript.yaml, notes, the template's LaTeX, a bibliography), edit it with your own file tools or with Scholay's files tool. Nothing reaches the project during your turn: every write goes into this turn's change set, and your reads show your own changes. When the turn ends, the person reviews the changes file by file and accepts or rejects them. Name the file in every edit; an edit that names no file, a shell command that writes, and anything under scholay.project.json, .scholay/, .obsidian/ or releases/ are refused.",
    "Name only real sources from the library or the project. Never fabricate a citation, a quotation or a page. Do not start subagents unless asked.",
  ];
  if (looking) lines.push(lookingLine(looking));
  if (scope === "read")
    lines.push("Scope of this turn: read. Answer, review and comment. Do not apply any change; a proposal is allowed only if the user asks for one, and nothing may be accepted.");
  if (scope === "propose")
    lines.push("Scope of this turn: propose. Make the changes; they are left in this turn's change set for the user to review. Do not accept them.");
  if (scope === "apply")
    lines.push("Scope of this turn: apply. The user asked for this change: make it, and this turn's change set is applied when the turn ends. Say what changed.");
  if (scope === "full")
    lines.push(
      "Scope of this turn: full access. The user allowed everything in advance: your own tools run without being put to them, Scholay's operations that otherwise ask for a confirmation run at once (a delivery still asks), and this turn's change set is applied when the turn ends, without a review: do not tell the user to accept or review anything. Do not stop to ask for permission. Protected files stay unwritable, and nothing you do outside Scholay's tools and your named edits can be undone by Scholay, so take care with shell commands that delete or overwrite. Say what changed.",
    );
  if (reading) {
    lines.push("", "Format policy:", reading.policy, "");
    // The task holds for this turn only.
    if (reading.task.general) lines.push("This is a general turn: a task chosen for an earlier turn no longer applies.");
    else lines.push(`Task of this turn only: ${reading.task.name}. ${reading.task.requirements}`);
    if (reading.entry) lines.push("", `How to work (${reading.entry.id}; its other files are read with the guide tool):`, reading.entry.text);
    lines.push(
      "",
      "The guide tool lists and reads Scholay's skills, the domain guides and this policy." +
        (reading.skills.length ? ` Skills enabled for this project, to read before work they cover: ${reading.skills.map((s) => `${s.id} (${s.description})`).join("; ")}.` : ""),
    );
  }
  return lines.join("\n");
}
