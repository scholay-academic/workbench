# A fourth scope: full access

Status: **design accepted, 2026-12-08, with the seven choices of section 8 taken as proposed (the user's answer in chat). Choice 8.5 was changed on 2026-12-08: the engine token stays where it is, and what connects with it is stated and recorded. Steps 0 to 5 of section 6 are built; section 6a says what was checked.**

## 1. The need

Codex has "full access" and Claude Code has "bypass permissions": the person says once that the agent may act, and is not asked again. People now expect this of any tool an agent works in. Scholay has no such setting. Its widest scope, `apply`, still stops in four places:

1. **Eight of the 79 agent actions ask every time** (`decide` in `packages/core/assistant.ts`, measured on main `ee86309`):

   | Agent action | Operation | In a turn, `apply` | In an outside session, `apply` |
   | --- | --- | --- | --- |
   | `manuscript_accept.accept` | `manuscript.accept` | allowed | asks |
   | `library_intake.fetch_by_doi` | `library.fetchByDoi` | asks | asks |
   | `library_intake.import_files` | `library.importProjectFiles` | asks | asks |
   | `citations.add_records` | `citations.addRecords` | asks | asks |
   | `scope_change.apply_check` | `citations.apply` | asks | asks |
   | `scope_change.remove` | `scope.remove` | asks | asks |
   | `deliver.deliver` | `deliveries.make` | asks | asks |
   | `deliver.publish` | `deliveries.publish` | asks | asks |

2. **An outside session never applies.** Its changes are held for review in every scope (`outside-agent-sessions.md`, choice 7.2).
3. **The agent's own tools are refused in a project** unless the person turned on "Allow the agent's own tools in this project", and the refusal is silent: on 2026-12-08 a command of the agent's own command-line tool was refused twice with nothing shown to the person, who answered "allow" in the conversation to no effect.
4. **A write the agent makes with its own tools to a manuscript file is held at the gate** until the person chooses Keep as a version or Undo; meanwhile acceptances, builds and seals are refused in that project (plan, 6.3).

Each of these is right for a person who wants to review. None is a guarantee. The guarantees (`workspace-design.md`, section 2) are about what is recorded and what can be recovered, not about being asked.

## 2. What full access may never loosen

| Kept | Why it is not an ask |
| --- | --- |
| Every change to the formal text is a recorded version, and the text before it can be shown again (G1, G6). | Full access changes who decides, not whether a version is recorded. |
| Every tool call is in the ledger with its effects (plan, 5.4). | Unchanged. |
| An operation that is `never` for an assistant stays out of the tool list: a check (`marks.check`), a hidden mark, a layout review (`outputs.review`), the gate's own keep and undo, and whatever needs the interface's file picker (G4, G7). | `decide` returns `refuse` for `never` before it looks at the scope. |
| A removal returns an undo token and deletes no file. | A property of the operations. |
| A delivery needs builds that passed their checks, with every format reviewed by a person (G7). | `deliveries.make` refuses without them, whoever calls it. |
| Protected paths: `releases/`, `.scholay/`, `.obsidian/`, `scholay.project.json`, the library's originals and text layers. A write to one is refused or held, as now. | They are the records themselves. |
| An agent reaches only the conversation's project. | The engine fills the project in. |
| A build's programs run in the engine's sandbox on staged inputs. | Unchanged. |

Rule for the rest of this design: **full access removes asks and holds; it adds no operation and removes no record.**

## 3. The design

### 3.1 One more value of the scope

`turnScopes` becomes `read`, `propose`, `apply`, `full`. It stays one field on the job, chosen where the scope is chosen today: the scope selector of a turn, and the dialog that opens an outside session. `decide` stays the one rule:

| Operation | `read` | `propose` | `apply` | `full` |
| --- | --- | --- | --- | --- |
| `free`, class query | allow | allow | allow | allow |
| `free`, class edit or act | refuse, except comments and proposals | allow | allow | allow |
| accepting (`manuscript.accept`, `changes.accept`) | refuse | ask | allow in a turn, ask outside | **allow** |
| `confirm` | refuse | ask | ask | **allow** except deliveries, which ask (8.2) |
| `never` | refuse | refuse | refuse | refuse |

In `full` the `outside` argument of `decide` no longer matters: an outside session is treated as a turn is.

### 3.2 What a job in `full` does at its end

- **A turn:** as in `apply`, what the turn gathered is accepted as one version.
- **An outside session:** the same, when it closes. This is the change to choice 7.2 of `outside-agent-sessions.md`, and only for `full`; `apply` outside keeps holding for review.
- **Writes held at the gate with this job's mark:** a manuscript source the agent wrote with its own tools is kept as a version, recorded as an outside edit made during that job, by what the person's "Keep as a version" does today (`gate.keep`). The engine does it at the job's end; `gate.keep` stays `never` for an agent, so an agent cannot keep a write of another job or of the person. A write to a protected path stays held. An agent with no asking mode (the one started as `cursor` on 2026-12-08 asks before no shell command) therefore leaves the project unblocked after a `full` job, where today it leaves it blocked.

The version is attributed to the job, and the job to the agent and the scope, so History says "applied in full access by <agent>" and the earlier text is one click away.

### 3.3 The agent's own tools

In a `full` job, a permission request for a tool of the agent's own is answered "allow". Two things stay as they are:

- **Scholay keeps the agent in its asking mode** (`askingMode`) where it has one. This is the opposite of what the name suggests, and it is the better arrangement: an agent that asks lets the engine see each edit and its files, so the edit goes into the job's change set and is read back by the agent (`ownEdit`, `takeOwnEdits`). An agent switched to its own bypass mode would write straight to disk, and its edits would arrive as gate findings instead. The person is not asked either way.
- **An edit to a protected path is refused** (`isProtected`), as now.

Each allowed request is written to the transcript as today ("allowed: …"), so the conversation still shows every shell command the agent asked about.

What Scholay cannot promise is unchanged (plan, 5.5 point 4): an agent with no asking mode runs its commands unseen, in every scope.

### 3.4 Making `full` deliberate

`full` is never a default and never remembered across projects.

- **Per project, off by default, one switch.** The project setting "Allow the agent's own tools in this project" is replaced by "Allow full access in this project" (8.7). With it off, `full` is not offered in the selector or the dialog, and a job cannot be sent in it (the engine refuses, not only the interface). The switch says only whether `full` may be chosen: a tool of the agent's own runs without an ask in a `full` job and nowhere else. The old setting's value is not carried over.
- **Per job, visible.** The selector shows `full` with a warning colour; the outside-session panel and every turn's header say "Full access". An outside session in `full` cannot be opened "until I close it" for a day: two hours after the last tool call, at most (see 8.4).
- **Not for a task template.** A task template's default scope may be `read`, `propose` or `apply`, never `full`.
- **One sentence in the turn's instructions** tells the agent what `full` means, so it does not stop to ask the person for what it may do: it may accept its own proposals, run its tools, and need not wait for a confirmation.

### 3.5 Separately: an ask in place of the silent refusal

Outside `full`, a tool of the agent's own is not allowed in advance, but the refusal stops being silent. A permission request for such a tool is put to the person in the panel, as a `confirm` operation's ask is: **Allow**, **Allow for this conversation** (the agent's own tools for the rest of the turn) and **Decline**. Unanswered, it is a no. This fixes that case for people who do not want `full`, and it is independent of the rest: it was built first.

As first drafted the second button was "Allow in this project" and turned the project's setting on. With one switch (8.7) that button would have granted the scope `full` to the project from a card about one shell command, so it allows for the turn instead, and the switch is turned on only in the settings.

## 4. What is not changed

- `read`, `propose` and `apply`, for turns and for outside sessions.
- The tool list, the catalogue, the ledger, the gate's watching, the fixed points at a job's start and end.
- Door 1 and the plugin's privileges.
- The gap of `outside-agent-sessions.md` section 5 (the engine token readable in `engine.lock`). `full` makes it no wider, since an agent with file tools can read the file in any scope. It is not closed: hiding the token would leave the data folder's database writable by the same agent, and would cut off the scripts that change live data as a client of the one engine. It is stated where `full` is turned on, and every connection that gives the token is recorded and shown (8.5, 6a).

## 5. Risks, said plainly

| Risk | What limits it |
| --- | --- |
| The agent accepts a bad change to the thesis. | It is one version; the text before it is in History (G1). Nothing is built or delivered from it without the usual checks. |
| The agent removes records from the project's scope, or imports the wrong files. | Each returns an undo token; no file is deleted. The ledger names what was done. |
| The agent's shell command deletes or overwrites a file that Scholay does not watch (a figure, a note, a dataset). | **Nothing in Scholay.** This is the real cost of full access, the same as in Codex and Claude Code. Watched files are recovered from versions; other files are not. No snapshot is taken in the first version (8.3); the setting's description says so. |
| The agent sends something out (a network call, a message through a CLI). | Nothing in Scholay; not promised in any scope today for an agent that does not ask. In `full` it is also not asked for an agent that does. |
| The agent reads the engine token and calls the engine as the interface, or writes the data folder's database itself. | **Nothing prevents it**, in any scope, for an agent with a shell. A connection with the token is recorded (the name the client states, its calls, the operations it called that change something), said at once in Obsidian, and listed in the settings. A direct write to the database leaves no record. Scholay's guarantees hold for its own operations and the files it digests, not against a program running as the person. |
| A person leaves `full` on and forgets. | Per project, per job, shown in the panel; never a template's default. |

## 6. What is built, in order

0. **The limit stated and door 1's connections recorded** (8.5, as changed): `packages/engine/doors/rpc/server.ts` keeps the last 200 connections that gave the engine token and tells the other clients of a new one; `engine.connections` lists them; the settings show them and say what Scholay cannot prevent.
1. **The ask for the agent's own tools** (3.5): `packages/engine/assistant/assistant.ts` (`agentRequest`), the panel's ask card, translations.
2. **The scope and the rule**: `packages/core/assistant.ts` (`turnScopes`, `decide`, `refusalReason`, `turnInstructions`), the project setting, the engine's refusal of `full` where it is off.
3. **The end of a `full` job**: accepting an outside session's changes at close; keeping this job's gate findings as a version.
4. **The interface**: the selector, the outside-session dialog and panel, History's attribution, the three languages.
5. **The entry skill and the guide**: one paragraph on `full` in `resources/`, and in the Claude Code plugin's pointer.

## 6a. Built and checked, 2026-12-08

Steps 0 to 5 are built.

**Step 0, as changed (8.5).** Read before building: the engine is one detached process per data folder, serves every vault and outlives the plugin that started it, so a later client must be able to get the token; a keychain item read through `/usr/bin/security` is readable by any program running as the person; the plugin could keep the token in Obsidian's secret storage, but the scripts that change live data connect as a client with the token from `engine.lock` (AGENTS.md, "Real data"), and the database in the data folder stays writable by the same agent whatever is done with the token. So the token is left, and:

- `packages/engine/doors/rpc/server.ts` records each connection that gave the engine token (setting `door.connections`, the last 200): an id, the name the client stated (a statement, not a proof: a program can call itself `obsidian`), when it opened and closed, how many calls it made, and the operations other than queries it called. A wrong token leaves no record. The other connected clients are sent `engine/connected`.
- `engine.connections` (a query, not offered to an agent) lists them, newest first.
- `apps/obsidian/main.ts`: a notice when a client that does not call itself `obsidian` connects; in the settings, "Connections to the engine" says what cannot be prevented and lists those connections, with Obsidian's own folded below; the description of "Allow full access in this project" says the same in a sentence.
- Not covered, and said in the interface: a write to the data folder's files that does not go through the engine.

Checked for step 0: `npm run check` passes (282 tests; `tests/doors/rpc.test.ts` covers the record, the event to the other clients only, a refused call not counted as a change, the close time, a wrong token leaving no record, a long name cut). In the separate trial Obsidian, with a script connecting to the trial's engine under another name: the notice appeared, the settings listed the script with its calls and `tags.save`, Obsidian's own connections were folded below, and the heading and the switch's description were read in English and Chinese. Not checked: the Japanese interface on screen; two Obsidian windows on one engine; the Chinese wording after its last correction (the catalogue check only).

**Step 5.** One paragraph in `resources/skills/scholay-assistant/SKILL.md` and one sentence in the Claude Code plugin's skill (`integrations/claude-code/scholay/skills/scholay/SKILL.md`).

**Step 1, the ask for the agent's own tools (3.5).** `agentRequest` in `packages/engine/assistant/assistant.ts` puts the request to the person through the ask a `confirm` operation uses, under the name `agent.ownTool` (`packages/core/assistant.ts`). The agent waits on its request, so an unanswered ask is a no after ten minutes (`SCHOLAY_OWN_ASK_MS`), and a stop or the turn's end is a no at once. An edit that names a protected file is refused without an ask in every scope; an edit that names no file (a shell command that writes) is asked like any other tool of the agent's own.

**Steps 2 to 4, the scope.**

- `packages/core/assistant.ts`: `turnScopes` gains `full`; `decide` allows an acceptance and a `confirm` operation in `full`, for a turn and an outside session alike, and still asks for `deliveries.make` and `deliveries.publish`; the turn's instructions say what `full` means.
- `packages/engine/assistant/assistant.ts`: the project's switch (`fullAccess`, `setFullAccess`; operations `assistant.fullAccess` and `assistant.setFullAccess` in place of `assistant.ownTools` and `assistant.setOwnTools`); `send` and `openOutside` refuse `full` where the switch is off, and `openOutside` refuses `full` kept open until closed; a tool of the agent's own is allowed in a `full` job; at the end of a `full` turn or session what the gate holds with the job's mark in a manuscript source is kept as a version (`keepFindings`), then the job's change set is applied.
- `apps/obsidian/`: "Full access" in the scope selector, in a warning colour, and in the outside-session dialog, only where the switch is on; the dialog offers no "Until I close it" with it; "Open again" never reopens a `full` session in one click; the setting "Allow full access in this project" with its cost said.
- Found by the tests and fixed: with the old setting on, an edit of the agent's own that named a protected file (`scholay.project.json`) was allowed and only held at the gate afterwards; it is now refused in every scope.

Checks:

- Source: `npm run check` passes (281 tests). `tests/assistant/assistant.test.ts`: the policy table for `full`; `full` refused with the switch off and after it is turned off again; a `full` turn whose shell write to a chapter is kept as a version and whose proposal is applied; a protected file refused; the ask allowed once, allowed for the turn, declined, stopped, unanswered. `tests/assistant/outside.test.ts`: a `full` outside session accepts without an ask, cannot be kept open until closed, and at its close applies an open proposal and keeps a direct write.
- Obsidian with a real agent: a separate instance on an empty trial vault and data folder, Claude Code started by the engine. With the switch off: the selector offered Read, Propose, Apply; `full` was refused by the engine; a command Claude Code asks about showed the card, and Allow, Decline and (in the first build) the project button behaved as built then. With the switch on: the selector offered Full access in the warning colour; one `full` turn ran a shell command and an edit of its own with no ask, and the edit was in the chapter as a version when the turn ended; the dialog offered Full access without "Until I close it".
- Not checked: "Allow for this conversation" on the card in Obsidian (source test only; the card's second button was changed after the Obsidian check); a `full` outside session with a real agent; an agent other than Claude Code; the settings tab's toggle by hand (the operation was called); the Chinese and Japanese interface on screen; an ask left unanswered for ten minutes; packaging beyond the build installed into the trial.
- Seen on the way: Claude Code's default mode runs some commands it holds harmless (`date`) without asking; those never reach Scholay, in any scope.

## 7. Checks before it counts as done

- Source: the policy table for four scopes; `full` refused where the project setting is off; a `full` turn and a `full` outside session each end in one version; a gate finding of the job kept as a version and a protected one still held; a `never` operation refused in `full`; the ask of 3.5 allowed once, allowed for the project, refused, expired.
- Engine: the contract test over door 1 and the shim with the stand-in agent, in `full`.
- Obsidian: a trial vault in a separate instance: turning the setting on, a turn and an outside session in `full`, the header and History.
- Real model: Claude Code as an outside agent and one agent started by the engine, on a trial project: a shell command, an edit with its own tool, a proposal accepted without an ask, a record removed and brought back by its undo token.
- Packaging: the plugin and the Claude Code plugin built and installed on a trial.

## 8. Choices, each taken as proposed on 2026-12-08

The alternative after "Or" was not taken.

1. **The name.** Taken: scope `full`, shown as "Full access" (完全放行 / フルアクセス). Or "Autonomous".
2. **Deliveries.** `deliveries.make` and `deliveries.publish` record a handing-over to someone else. Taken: they keep asking in `full`; they are rare, and a delivery is the person's act. Or: allowed like the rest.
3. **A snapshot before a `full` job.** Taken: none in the first version; say plainly in the setting's description that files Scholay does not watch are not recoverable. Or: clone the project folder (`cp -c`, cheap on APFS) under `.scholay/` at the start of each `full` job and keep the last few, so any file can be brought back.
4. **How long a `full` outside session may stay open.** Taken: two hours after the last tool call, never "until I close it".
5. **The engine token.** Taken on 2026-12-08, then changed the same day by the user after the reading in 6a: the token stays in `engine.lock`; the limit is stated where `full` is turned on, and every connection that gives the token is recorded and shown. `full` may be turned on in a real project once that is installed. Not taken: moving the token out of `engine.lock` (keychain, or kept by the plugin), which closes one way in beside an open one and cuts off maintenance as a client of the engine.
6. **Gate findings in `full`.** Taken: kept as a version at the job's end (3.2). Or: held as today, so that only what went through Scholay's tools and the agent's named edits is applied.
7. **Where the switch lives.** Taken: per project, replacing "Allow the agent's own tools in this project". Confirmed again on 2026-12-08, when the card's project button was found to grant more than it said: one switch stays, and the card allows for the turn (3.5). Or: a second setting beside it, so that own tools can be allowed without the `full` scope being offered.
