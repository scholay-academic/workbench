# Outside-agent sessions: Scholay's tools for an agent the engine did not start

Status: **built, 2026-12-03,** with the four choices of section 7 taken as proposed (the user's go-ahead in chat). Section 8 says what was built and checked.

## 1. The need

A person working in a terminal with Claude Code (or Codex, or any agent that speaks MCP over stdio) wants Scholay's tools in that session: search the library, read sources, propose a manuscript change, check citations. Today the tools reach an agent only through the Assistant: the engine starts the agent over ACP (door 2), opens a job and hands the agent the MCP shim (door 3) with a token bound to that conversation (`packages/engine/assistant/assistant.ts`, `mcpServer`). An agent the person started themselves has no token, so the shim cannot connect.

The goal is a way in for such an agent that keeps every promise of plan section 5.5:

1. A recorded change happens only through a Scholay operation, under the policy.
2. Any other change to a watched file is held at the gate.
3. A build, a seal and an acceptance never include a change that passed neither.

And it must keep the rule of `AGENTS.md`: nothing in the engine depends on which agent is connected. The Claude Code plugin is one way of packaging this, not the thing itself.

## 2. What the engine already ties together, and why a job is needed

Everything an agent does through door 3 hangs on the job running in the project:

| Piece | Keyed on | Where |
| --- | --- | --- |
| Tool calls allowed at all | a running job of the conversation (`callTool` refuses otherwise) | `packages/engine/assistant/assistant.ts`, `callTool` |
| Policy | the job's turn scope (`read`, `propose`, `apply`) | `decide(op, r.scope)` |
| Ledger | the job id | `ledger` store |
| Questions and confirmations | the job and its conversation, answered in Obsidian | `ask`, `question` |
| Changes held for review | the job (`turnChange`) | `manuscripts.turnChange` |
| Gate attribution | the project's job mark (`projects.startJob` / `endJob`) and fixed points at start and end | `run` |
| One job per project | the `running` map | `pump` |

So an outside agent gets a **job without a turn**: the same record, opened and closed by the person instead of by `session/prompt`. Nothing about the policy, the ledger or the gate changes; only the way the job starts and ends is new.

## 3. The design

### 3.1 The person opens the session in Obsidian

A new command and button in the Assistant view: **Open a session for an outside agent.** The person chooses the project (the one in view), the scope, and how long the session stays open (section 3.4). The engine:

1. makes a conversation with the agent `outside` (a reserved agent id that has no command and is never started), or reuses the project's open one;
2. takes a fixed point and marks the project's job, as `run` does at a turn's start;
3. creates a job in state `running` with `kind: "outside"`, the scope, and `until`, the person's choice of what ends it (section 3.4);
4. issues a fresh agent token bound to that conversation, as `mcpServer` does;
5. writes the token for the shim (section 3.2).

The person opening it is the consent. No program on the person's machine opens a session by itself, and the launcher in the plugin never sees the engine token.

While the session is open, the project is busy, as during a turn: the Assistant cannot start a turn there, and the view shows the open outside session with its ledger, open questions and **Close**.

### 3.2 How the shim finds its token

The shim gains a second way to start. Today it reads `SCHOLAY_ENGINE_PORT` and `SCHOLAY_AGENT_TOKEN` from its environment, set by the engine. Started by an outside agent it has neither, so it:

1. reads the data folder (`SCHOLAY_DATA_DIR`, or the default of `packages/engine/engine.ts`) and the port from `engine.lock`;
2. reads `outside-sessions.json` in the data folder, written by the engine with mode `0600`: one entry per open session, `{ jobId, projectId, root, token, scope, openedAt }`;
3. picks the session whose project root contains the agent's working folder (the shim's `cwd`), or the only open one when there is just one;
4. connects with `initialize { agentToken }`, exactly as now.

With no open session, the shim connects to door 1 in a list-only mode (`initialize { outside: true }`, no token), which answers `agent/tools` and nothing else, so `tools/list` still answers; every `tools/call` returns one plain sentence: open a session for an outside agent in this project in Obsidian. With no engine running, `tools/list` answers an empty list, and the shim tells the agent with `notifications/tools/list_changed` once the engine is there. An outside agent's shim lets go of its connection after a minute without a call, so the engine can stop when nothing else needs it.

The engine token in `engine.lock` is never read by the shim.

### 3.3 During the session

Identical to a turn, except for what the engine cannot see:

- Tool calls: policy by scope, ledger, confirmations and `ask_user` questions shown in Obsidian. A confirmation that nobody answers expires as today (`askMs`) and counts as no. An outside agent streams nothing to Scholay, so each call is also written to the conversation from the ledger, as a tool call the panel draws.
- The agent's own file edits: in a turn, ACP lets the engine see an edit tool's call and its files (`takeOwnEdits`). An outside agent tells the engine nothing, so a write it makes with its own tools to a watched file is found only by the watcher and the gate, and is held with the job's attribution. That is promise 2, unchanged. For ordinary files the engine sees nothing, as plan 5.5 point 4 already says.
- Scope `apply`: at the end of a turn in `apply`, the gathered changes are accepted as one version. For an outside session they are **held for review** in every scope (choice 7.2). The person was not necessarily watching each call, as they are in the Assistant view. For the same reason an acceptance the agent asks for (`manuscript.accept`, `changes.accept`) is put to the person in `apply` too: `decide(op, scope, outside)` in `packages/core/assistant.ts`.

### 3.4 How the session ends

Whichever comes first:

- the person presses **Close** in Obsidian;
- the agent calls a new action `session.close` (free in every scope), when it says it is done;
- the end the person chose when opening it is reached (choice 7.3, 2026-12-06):
  - `until: "idle"`, the default: 2 hours after the last tool call (`SCHOLAY_OUTSIDE_IDLE_MS`);
  - `until: "closed"`: no idle end; the session stays open until one of the other ends, and at the latest a day after it was opened (`SCHOLAY_OUTSIDE_MAX_MS`), however busy the agent is;
- the engine stops.

`assistant.outsideSessions` gives each open session's `until` and `endsAt`, the time it ends at the latest unless it is closed before; the panel says it. For `idle`, `endsAt` moves with each call; for `closed`, it is fixed at the opening.

Why `closed` has an upper bound. The engine does not stop on its own while a job is running (`busy()` in the door's idle check), and an open outside session is a running job. So "until closed, or until the engine stops" would in practice be "until closed": a session forgotten on Friday, with Obsidian quit, would keep the project busy for the Assistant and its token in `outside-sessions.json` until the machine restarts, and any agent started in that project's folder in the meantime would find the token and work under a scope the person chose for other work. The day's bound keeps the person's consent to one sitting's work. For the same reason an open session is shown in every conversation of its project, not only in the outside agent's own, with the time it ends at the latest and a button to show it.

On closing, the engine does what `run` does after a turn: gathers the turn's changes (`turnChange`), takes the end fixed point so a direct write is held, removes the token from memory and from `outside-sessions.json`, and ends the job mark. The job ends `completed`. A session cut off by the engine stopping is recovered as `uncertain` and settled from the ledger and the gate, as an Assistant job is.

The shim's own connection closing does not end the session: an agent restarts its MCP servers freely, and the person may restart Claude Code in the same folder.

### 3.5 What stays with the engine and with the plugin

| Engine (agent-agnostic) | Claude Code plugin (one packaging) |
| --- | --- |
| `assistant.openOutside`, `assistant.closeOutside`, `assistant.outsideSessions` in the catalogue, interface only (`agent: never`) | `.mcp.json` naming the shim, copied into the plugin at build time, with no token |
| The job kind `outside`, the token, `outside-sessions.json`, the end rules | A short entry skill that says: Scholay's tools are here, read `guide` first, the manuscript changes only through `manuscript_propose` (choice 7.1) |
| `session.close` as an agent action (`assistant.endOutside`, offered only to an outside agent) | No hook. A `PreToolUse` hook refusing Edit on watched files would need the list of watched files, which is the engine's; it is left out, and the gate holds such a write |
| Obsidian: the command, the open session in the Assistant view, Close | Nothing else. No rule, no copy of Scholay's skills |

A second packaging (Codex, another editor) is the same `.mcp.json` line and nothing more.

## 4. What is not changed

- Door 1, its engine token, and the Obsidian plugin's privileges.
- The policy table and the tool list: an outside agent gets exactly the tools an Assistant agent gets.
- The Assistant's own turns.

## 5. An existing gap this does not close

`engine.lock` holds the engine token in plain text in the data folder. Any agent with its own file tools, inside the Assistant or outside, can read it and call door 1 as if it were the interface, bypassing the policy for operations that the gate does not watch (deleting a record, for one). This is true today. This design does not widen it (the shim never reads the token), but it does not close it either. Closing it needs the engine token kept from agents: in the macOS keychain, or handed to the Obsidian plugin through the process that starts the engine instead of a file. That is separate work, worth doing before outside sessions are used on the main thesis.

Decided on 2026-12-08 (`full-access-scope.md`, 8.5 and 6a): the token is not hidden. An agent with a shell can also write the data folder's database directly, so hiding the token would not give the protection it suggests, and it would cut off the scripts that change live data as a client of the engine. Instead each connection that gives the engine token is recorded (`engine.connections`), said in Obsidian when it is not Obsidian's own, and listed in the settings.

The command line (roadmap B1, `apps/cli/`, 2026-12-09) is such a client, made for people: it reads the token from the lock, `call` reaches every operation, those with the policy `never` included, and `--yes` answers every confirmation. It opens no new way past the policy, but it makes that way one line in a terminal, where an agent with a shell can type it. It connects as `scholay-cli`, so its connections are recorded and said in Obsidian like any other. Not decided: whether the engine should treat a door-1 client that can confirm differently from the interface (for example, refuse `never` operations and confirmations to a client that is not on a terminal); the command cannot decide it for itself, since any program with the token can state any name.

## 6. Checks before it counts as done

- Source: tests for open, close, expiry, token removal, refusal with no session, the folder match, `apply` held for review, a direct write held at the gate with the outside job's attribution.
- Engine: a contract test over door 1 and the shim, with the stand-in agent started outside the engine.
- Obsidian: open and close a session in a trial vault, in a separate instance.
- Real model: Claude Code in a terminal, in a trial project folder, proposes a change through `manuscript_propose`; a direct edit of a chapter by its own Edit tool is held.
- Packaging: the plugin installed from its folder into a Claude Code with no other Scholay setting.

## 7. Choices for the user

1. **The entry skill.** `AGENTS.md` says a skill is never written into an agent's own folders. A Claude Code plugin's skill is installed into Claude Code. Proposed: the plugin carries a three-line pointer that is not one of Scholay's skills (it only says to call `guide`); Scholay's own skills stay in `resources/` and are read through `guide`. Or: no skill at all, and the shim's MCP `instructions` say the same.
2. **Scope `apply`.** Proposed: an outside session never applies on its own; its changes wait for review in Obsidian. Or: behave as a turn does.
3. **How long a session stays open.** Proposed: until closed, or 2 hours after the last tool call. Taken on 2026-12-03 as the 2-hour rule. Changed on 2026-12-06, on the user's request during a long thesis revision: the person chooses when opening, between the 2-hour rule (still the default) and until closed, which ends at the latest a day after the opening (section 3.4 says why). Everything else about a session, its consent, scope, review and token file, is unchanged.
4. **Where the plugin lives.** Proposed: in this repository, `packaging/claude-code/` (since 2026-12-09 `integrations/claude-code/`), built with the engine. As built, the shim is copied into the plugin rather than named at the engine's installed path: it is plain JavaScript with no dependency, and the plugin then works wherever Claude Code installs it.

## 8. What was built and checked, 2026-12-03

- Engine: `packages/engine/assistant/assistant.ts` (`openOutside`, `closeOutside`, `closeOutsideOf`, `outsideSessions`, the token file, the idle end), `packages/engine/doors/rpc/server.ts` (the list-only connection), `packages/engine/doors/mcp/shim.mjs` (finding the session), `packages/core/assistant.ts` (the job kind, the rule for acceptances). Operations in `packages/engine/operations/assistant.ts`; the `session` tool in `packages/engine/assistant/tools.ts`.
- Obsidian: More → Open a session for an outside agent, the command of the same name, the panel in place of the composer with Close, translations in `locales/`.
- Claude Code plugin: `integrations/claude-code/`, built by `npm run build:claude-code` (and `npm run build`) into `dist/claude-code`.
- Source: `tests/assistant/outside.test.ts`, run in `npm run check` (219 tests pass).
- Obsidian: a separate trial instance, a trial data folder and project: opened from the command, the panel shown, `outside-sessions.json` mode `0600` without the engine token, closed by the agent, the panel back to "no session", the change waiting for review, the calls drawn in the conversation.
- Real model: Claude Code 2.1.330 started in the trial project's folder with `--plugin-dir dist/claude-code/scholay` called `guide`, `manuscript`, `manuscript_propose` and `session close`; the chapter was untouched and the change waited for review. A direct write by a real model was not tried; it is held at the gate in the source test.
- Not checked: installing the plugin through `/plugin marketplace add`; an agent other than Claude Code; Windows or Linux (the shim's default data folder is macOS's, as the engine's is).

## 9. Files of the project into the library, 2026-12-03

An agent had no way to bring a file into the library: `library.import` needs the interface's file picker, so it is not offered to an agent. `library.importProjectFiles` takes files named by their paths in the conversation's project, as new records or attached to one (`itemId`), and draws the records into the project. Its policy is `confirm`: the person is asked each time, in the Assistant and in an outside session alike, and a `read` turn is refused. A path that leaves the project, by `..`, as an absolute path or through a link whose real file lies outside the project's real folder, is refused, so an agent cannot take in a file the person did not put in the project. With `citations.add_records` first (a record from the bibliography entry, without a file), a cited work the library lacks becomes a record with its file and its own citation key. The agent tool is `library_intake`, action `import_files`. Source: `tests/library/project-files.test.ts`.

Checked on 2026-12-03: `npm run check` (222 tests pass); in a separate trial Obsidian on a trial data folder, real Claude Code with `--plugin-dir dist/claude-code/scholay`, in a `propose` session, called `citations check`, `citations add_records`, `project files` and `library_intake import_files` twice, each put to the person in the panel ("The assistant asks to run library.importProjectFiles" with the paths and record) and allowed there; both citations then resolved to their PDFs, the records kept their bibliography keys and fields, the project's files stayed, and the agent closed the session. Not checked: a declined ask with a real model; the Chinese and Japanese interface.

## 10. How long a session stays open, 2026-12-06

The person chooses, when opening a session, between the 2-hour rule (the default) and until closed, with a day as its upper bound (section 3.4, choice 7.3). The choice is `until` in `assistant.openOutside` and on the job; the engine enforces it in `keepOpen`. One dialog (scope and how long) replaces the scope menu and the command's picker; the panel's scope buttons open it with their scope chosen. The panel says when the session ends, and every other conversation of the project shows the open session with **Show the session**.

Checked on 2026-12-06: `npm run check` (255 tests pass), with tests for the default's idle end, no idle end for until closed, its end fixed at opening, its day's bound, and close by the person, by the agent and by the engine stopping, each removing the token file. In a separate trial Obsidian on a trial data folder: both choices opened from the dialog (English and Chinese), the panel's end line, the notice in another conversation and its button, a tool call through the installed shim in an until-closed session, Close removing `outside-sessions.json`. Not checked: a real model in an until-closed session; the day's bound on a real clock (tested with a shortened bound); Japanese on screen (the catalogue check covers its messages).
