# Scholay Workbench

Scholay's research-writing workbench: one library of sources, projects that draw on it, a manuscript changed only through recorded versions, and outputs built from fixed inputs. These are the rules for working in this repository, for people and for coding agents.

## How it is built

- Read `docs/design/rewrite-architecture-plan.md` before any work. `docs/design/workspace-design.md` holds the guarantees and wins where the plan differs.
- The interface here is an Obsidian plugin, the first shell; the other shells (the panel, the desktop application, the VS Code extension) have their own repositories and follow it (`ROADMAP.md`). The engine is a separate process, and no shell holds a rule.
- An assistant is any agent that speaks the Agent Client Protocol. The engine is its client and serves Scholay's own tools to it. Do not write an agent loop, and do not make any operation, record or message depend on which agent is connected.
- Every capability is declared once, in the operation catalogue (`packages/engine/operations/`), and reached through it by the plugin and by an agent alike.

## Working here

- `npm run check` runs the type check, the i18n check and the tests; run it before reporting work as done. `npm run build` builds the engine and the plugin into `dist/plugin`, the Claude Code plugin into `dist/claude-code`, and the command `scholay` with its own engine into `dist/cli`.
- Pure rules go in `packages/core/` (no I/O). The engine's modules go in `packages/engine/`; a capability becomes reachable only by an entry in `packages/engine/operations/`. The plugin in `apps/obsidian/` holds no rule.
- A multi-file write goes through the journal (`packages/engine/kernel/journal.ts`); a file is replaced only by a digest-checked write; removal returns an undo token and never deletes a file.
- A build's programs (latexmk, Pandoc, the Word exporter, an analysis) run only through the engine's sandbox, on staged copies of fixed inputs, with the project unreadable. Do not run them on a project folder directly.
- One rule says which record a citation key stands for (`packages/engine/manuscript/citations.ts`); do not match references anywhere else.
- What an assistant reads is in `resources/`. A skill is never written into an agent's own folders.
- `npm run scholay -- <command>` runs the command line (`apps/cli/`), a shell like the plugin: it calls operations by name and holds no rule. Give it `--data` with a folder made for the test; from source it refuses to open the person's own data folder by default.
- An agent the engine did not start reaches Scholay's tools only in a session the person opens in Obsidian (`docs/design/outside-agent-sessions.md`). Its shim reads that session's token, never the engine's. The command line is not such a way in: it acts with the person's authority (every operation, `--yes` for every confirmation), as any program with the engine token can. An agent does not run it on a person's data folder to do what its session's policy would put to the person.
- To check the plugin in Obsidian, start a separate Obsidian instance with its own `--user-data-dir` and a vault made for the test. Do not install into, or drive, a person's own Obsidian and vaults.

## Rules

- Plugin code calls named engine operations and answers the engine's host requests. Only the engine touches the shell. Never read an agent's credentials. The one exception is the plugin downloading the engine bundle of its own version when no engine is beside it (`apps/obsidian/engine-bundle.ts`, plan section 7): it is not a precedent for anything else.
- Never copy `.env`, `auth.json`, user databases, conversation records or other credentials into version control.
- Never let a mock pass for a working capability.
- The project is written in English: source strings, prompts, code comments, documentation and commit messages. The interface is shown in English, Chinese or Japanese: write interface text in English through `t()` (plugin) or `tr()` (engine) and add its translations to the catalogues under `locales/`. Chinese is otherwise allowed only as data.
- State the verification status of source, engine, plugin launch in Obsidian, real-model execution and packaging separately. A change is not done on source alone.
- Scholay's guarantees are enforced where the engine can see them: in its own operations and in file digests. Nothing may rely on an agent's sandbox, settings or good behaviour.
- A person's library, projects and manuscripts are real work. New code runs on a copy until its check has passed there; a change to real data is made after a backup, through the one engine that runs for that data folder.
- No school's name, wording or rule is written into the code. A project's own template and configuration carry them.

## Manuscript templates and format verification

- Before manuscript revisions or exports, inspect the current template and read the approved format requirements. Keep documented settings, executable declarations and rendered results distinct.
- Preserve approved footnotes, citation locators and source languages across revisions. Citation superscripts and a bibliography do not replace page-bottom footnotes.
- Verify PDF and Word independently: note references and text, page restarts, fonts, line spacing, indentation, captions, headers and footers, page breaks and refreshed contents. Build success is not layout acceptance.
- `outputs.formatReport` measures one PDF or Word output from the file itself and `outputs.compare` compares two, independently of the build's own checks (`npm run compare:outputs -- <reference> <candidate>` runs the same comparison on two files). They say what is the same, what differs and what was not measured; they judge no layout, which stays a person's review. `outputs.measurable` lists the outputs whose files are still kept. The reading programs run only in the sandbox on a staged copy, so on a system without one (Linux and Windows until A2) a PDF is not measured and a Word file only by its own parts; the result and the script say so. The build's own font and footnote checks use the same rules (`packages/core/output-facts.ts`); `tools/writing/check_native.py` is not reached through these operations. None has been timed on a thesis-length file.
- Report unresolved requirements and exporter limitations explicitly.
