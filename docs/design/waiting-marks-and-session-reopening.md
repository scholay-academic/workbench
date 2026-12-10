# What waits for the person, and opening an outside session again

Status: proposed on 2026-12-07, its four choices decided the same day (section 6), built and checked the same day (section 8). Read against `main` at f17a982.

## 1. The need

Between 2026-12-05 and 2026-12-07 the thesis was revised from an outside-agent session (Claude Code in a terminal). The person's replies in that conversation show where the plugin left work to the chat:

- "Session is open", about 15 times. Each one answered a request, made in the chat, to open a session in Obsidian.
- "Allowed", 6 times. Each one answered a request, made in the chat, to go to the Assistant panel and answer a card.
- Obsidian restarted 3 times for a new engine. Each restart ended the open session, and on 2026-12-07 the session had to be opened twice in two minutes.

Two things are missing in the plugin:

1. **Nothing that stays on screen says a card is waiting.** The only signal is a notice shown for 10 seconds. It is raised by the Assistant view (`onOpen` in `apps/obsidian/views/assistant.ts`), so with that view closed there is none.
2. **A session that ended is opened again from nothing.** The dialog starts from its defaults each time (scope Propose, two hours). When the engine stopped, the panel says only "No session for an outside agent is open in this project", not why.

This note covers those two. Section 7 lists what was found beside them and is left for later.

## 2. A mark for what waits

### 2.1 What counts as waiting

One list, made by the engine, of what a person must answer before an agent can go on:

- an ask: a tool call the policy puts to the person (`assistant.pending` today);
- a question an agent put with `ask_user` (`assistant.question` today).

Change sets to review are not in it. They are counted already (Versions, "1 to decide"), and no agent waits on them.

### 2.2 Engine

- A new query, `assistant.waiting`, with `projectId` optional. For each item: its kind (ask or question), project, conversation, job, when it was put, and the sentence to show (`said`, as the catalogue gives it; the operation's name where there is none). Without `projectId` it answers for every project of the data folder.
- `project.summary` gains `waiting`, the count for that project, so the sidebar needs no second call.
- The event `assistant/changed` already says an ask was put. It is also emitted when an ask or a question is answered or ends, so the mark clears at once.

The list and its wording are the engine's, so another shell draws the same mark.

### 2.3 Plugin

- **The listener moves to `apps/obsidian/main.ts`.** The notice is raised whether or not the Assistant view is open, and the sidebar's mark is read again from there when the list changes.
- **Status bar.** One item, shown only while something waits: "1 waiting" (or the count). It stays until the list is empty. A click opens the Assistant panel on the conversation of the oldest item and scrolls to its card.
- **Projects sidebar.** The project's row shows the count as a mark, as Versions shows "to decide".
- **A command**, "Go to what waits for me", does what the status bar click does.
- **The notice** keeps its 10 seconds and gains the sentence itself ("Write this proposal into the manuscript as a version: …"), so the person knows what is asked before going there.

### 2.4 An answer given by accident

On 2026-12-07 a card in a trial window was answered Allow seven seconds after a script brought the window forward. Nothing was clicked by script; what answered it is not known.

Proposed: Allow is never the focused control when a card is drawn, and the card's buttons take no answer in the first second after the card appears or the window comes forward. Enter and Space then cannot answer a card the person has not looked at.

## 3. Opening a session again

### 3.1 What stays as it is

The person opens every session, by a click in Obsidian (`outside-agent-sessions.md`, 3.1). An agent cannot open one, cannot ask for one through Scholay, and no session opens by itself after a restart. The two ends and the day's bound (3.4) are unchanged. What follows only shortens the person's own step.

### 3.2 Engine

- A new query, `assistant.lastOutside`, for one project: the scope and `until` of its last outside session, when it ended, what ended it (the person, the agent, the idle end, the day's bound, or the engine stopping), and how many changes are held at the project's gate. The last job's record holds all of it already: the scope, `until`, and `stopReason`; a session the engine's stop cut off is the one left uncertain, or interrupted once the person ended it.
- Nothing new is stored about the person's choice: the last session's record is the memory.

### 3.3 Plugin

When no session is open, the outside panel shows, in this order:

1. **Why the last one ended**, in a line: "The last session ended when the engine stopped" (no time: the record holds when the engine started again), "The agent closed the last session at 15:52", "The session ended two hours after its last tool call".
2. **Open again as before**, the main button, naming what it will open: "Open again: Propose, until I close it". One click, no dialog.
3. **Open with other choices…**, which opens the dialog. The dialog starts from the last session's scope and `until` instead of the defaults.

A project that never had a session shows the dialog's button alone, as now.

The command "Open a session for an outside agent" keeps opening the dialog, filled the same way.

### 3.4 A session the engine's stop cut off

Such a session comes back as an uncertain job (3.4 of the sessions design), and no new session opens while it stands. Today it is ended with `assistant.settle`, after the person has seen its ledger and the gate.

Built: the uncertain job's card stays as it is, with its own End button. Below it the outside panel's main button reads "End it and open again: Propose, until I close it" when nothing is held at the project's gate. It calls `assistant.settle`, then `assistant.openOutside`. When a change is held, the button is not offered and the panel says to decide it under Versions first.

Changed on 2026-12-08, after a cut-off session in scope Apply held a project for a day: turns sent from its other conversation stayed queued with nothing said, and opening a session from the command was refused with "A job is running or waiting in this project". With Apply or Full access the panel offers no one-click reopening, so the card was the only way to end it, and it spoke of a turn.

- The card names a cut-off outside session as a session ("This session was cut off when the engine stopped…", button "End the session"). A turn's card is unchanged.
- Every other conversation of the project shows each uncertain job of the project, outside session or turn, with a button to show it. It reads them from `assistant.uncertain` (interface only).
- `assistant.openOutside` refuses with a message that says a turn or session is uncertain and to end it in the Assistant panel, in place of the generic one.

Not closed by this: the project's job mark is kept in memory, so after the engine stopped, a file the outside agent wrote directly during the cut-off session is no longer tied to that session. At the next fixed point it is treated as any other change found then. This was so before; it is read from the code, not tested here.

### 3.5 Scope Apply

"Open again as before" repeats the last scope, Apply included. Section 6 asks whether Apply should be left out of the one-click button.

## 4. What is not changed

- Who may open a session, what a scope allows, and that an acceptance is asked each time.
- The token file, its mode, and when it is removed.
- The Assistant panel's cards, apart from the focus rule of 2.4.
- Build records, change records, the ledger.

## 5. Checks before it counts as done

- **Source:** `npm run check`. Tests for `assistant.waiting` (an ask and a question in two conversations of two projects; cleared on answer, on Stop, on the session closing), for the `waiting` count in `project.summary`, and for `assistant.lastOutside` after each of the five ends.
- **Engine:** through the real shim on a trial copy: an ask put with the Assistant view closed is in `assistant.waiting`; a session ended by stopping the engine is named as such after the restart.
- **Obsidian,** in a separate instance on a trial vault, in English and Chinese: the status bar item appears and clears; its click lands on the card; the sidebar mark; "Open again as before" after each end; the uncertain job's button with and without a held write; no answer taken in the first second. No trial window is brought forward while a card waits.
- **Real model:** one Claude Code session on the trial: propose, accept through the card reached from the status bar, close, open again as before.
- **Packaging:** `npm run build`.

## 6. Choices for the user

Decided by the user on 2026-12-07: the proposal is taken in all four.

1. **Where the mark sits.** Proposed: status bar and the project's sidebar row. Or: the status bar alone.
2. **The first second.** Proposed: no answer taken in the first second after a card appears or the window comes forward. Or: only keep Allow unfocused.
3. **One click for Apply.** Proposed: "Open again as before" is offered for Read and Propose; after an Apply session the main button is "Open with other choices…", with Apply chosen in the dialog. Or: one click for every scope.
4. **The default of `until`.** With the dialog filled from the last session, the two-hour default matters only for a project's first session. Proposed: leave it.

## 7. Found beside these, left for later

- **Accepting has three ways in, and a card does not say which one works now.** On 2026-12-06 one change took five rounds: Accept while the session was open wrote nothing, the agent's acceptance was refused for a conflict, and the panel's Accept all wrote it. Not reproduced on `main` yet; reproduce on a trial before wording anything. The ask and proposal cards also draw whole before and after texts where the review card draws hunks.
- **Where the latest build is.** A Works row opens the Output page, not the file. A delivered row shows no date. The sidebar has no word for a stopped or interrupted build; the Output page has.
- **Figures in the text.** Chapter tabs show figures as code; the Whole text view folds TikZ into a box. Drawing TikZ there is ruled out by `workspace-design.md`; a link from the box to the figure in the latest PDF is not.
- **A new engine build.** The notice says to close the other vaults and wait a minute. It has no button and does not name an outside agent's shim as what keeps the old engine alive.
- **The outside panel's start command** names `claude`. It should name no agent, or the one the person chose.

## 8. What was built and checked, 2026-12-07

Built as sections 2 and 3 say, with the four choices of section 6. Where the building differed from the proposal:

- The first second (2.4) is kept by disabling an ask's buttons, so the card shows it; a question's card is not held.
- The line for a session the engine's stop cut off gives no time: its record holds when the engine started again.
- `assistant.lastOutside` also gives the count of changes held at the gate, so the panel needs no second read.

Checked:

- **Source:** `npm run check` passes on the Mac: the type check, the i18n check (1,404 messages in zh and ja) and 276 tests (273 before). `tests/assistant/waiting.test.ts` is new: the list by project with its sentences, the count in `project.summary`, clearing on answer and on close; `assistant.lastOutside` after each of the five ends; a cut-off session ended and opened again as it was.
- **Engine:** through the built engine and the installed shim on a `trial:copy`, with a stand-in agent that proposes a one-line edit and asks to accept it.
- **Obsidian:** a separate instance (own `--user-data-dir`) on that trial, read from the page and in one screenshot; the window was not brought forward while a card waited.
  - With the Assistant view closed: the status bar's "1 waiting for you", the notice with the sentence, the sidebar's row. All three again after a plugin reload with the ask still open.
  - A click on the status bar's mark opens the Assistant on the card, in view.
  - The card's buttons are disabled when drawn and after a window focus event, and enabled a second later. A click in that second wrote nothing.
  - After Allow, the mark and the row go.
  - After Close: the line saying who closed it and when, "Open again: Propose, until I close it", "Open with other choices…". One click opened a session with the same scope and end. The dialog started from Propose and Until I close it.
  - After the trial's engine was stopped: "The last session ended when the engine stopped" and "End it and open again: …", which ended the uncertain job and opened the next.
  - After an Apply session: only "Open with other choices…".
  - In English and in Chinese. Japanese by the catalogue check only.
- **Real model:** not run.
- **Packaging:** `npm run build` passes. The Claude Code plugin did not change.

Not checked: the notice's click; an ask of another project than the one in view (the project is entered first, by code); the line for a held change with a cut-off session; the card's hold when the real window comes forward (a focus event was sent instead).
