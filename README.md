# Scholay Workbench

[![CI](https://github.com/scholay-academic/workbench/actions/workflows/ci.yml/badge.svg)](https://github.com/scholay-academic/workbench/actions/workflows/ci.yml)

A local workbench for research writing, inside Obsidian. A researcher keeps one library of sources, opens projects that draw on it, and writes a manuscript with an assistant that can read the sources and propose changes. Every change to the manuscript is a recorded version, and every output is built from fixed inputs.

学术工作台（Scholay Workbench）：面向研究写作的本地工作台，运行在 Obsidian 里：一个资料库，多个取用它的项目；稿件的每次改动都是一条可回退的版本记录，PDF 和 Word 从固定的输入构建。助手可以是任何支持 Agent Client Protocol 的智能体。界面有英文、中文和日文。

- **Interface:** an Obsidian plugin, the first of several shells. A shell holds no rule; it calls the engine's named operations.
- **Engine:** a separate Node process that holds every rule and every record, in a data folder on your machine.
- **Assistant:** any agent that speaks the [Agent Client Protocol](https://agentclientprotocol.com). The engine is its client and serves Scholay's tools to it. Scholay never reads an agent's credentials; you sign in with the agent itself.

## State

This is early software, written for daily use by its author and published as it is.

- **Builds on macOS, Linux and Windows.** PDF and Word are built in a sandbox: `sandbox-exec` on macOS, bubblewrap on Linux, Scholay's own helper (an AppContainer in a job object) on Windows (`docs/design/sandbox-backends.md`). Where no sandbox can run (a Linux machine without bubblewrap or with user namespaces blocked, a Windows TeX kept in a person's own folder) the engine refuses to build and says why. Daily use has been on macOS. On Linux and Windows the run on GitHub walks [A first project](docs/first-project.md) in a real Obsidian, with the plugin from the release's zip, on a machine that has never had Scholay; no person has used it there yet. The paper and patent templates take the first font of a list that the computer has (macOS's first, then Windows's and Linux's), so a PDF is set in other fonts on another system; Thai, Lao and Japanese text needs a font for it installed.
- **Installed from source or from a release build.** `npm run release` makes the release files (below); none has been published yet, and the plugin is not in Obsidian's community list.
- **Thesis Word export follows one template family.** The native Word exporter reads a LaTeX thesis whose style declares the `\BTT…` commands; what a school words itself (the header, the declaration page) is read from the project's own style. Papers and patents use the templates under `templates/` through Pandoc.
- The interface is shown in English, Chinese or Japanese. Materials and manuscripts are never translated.

## Requirements

- Node 23.3 or later (the engine uses `node:sqlite`).
- Obsidian 1.10 or later, desktop.
- Poppler and Tesseract, with the OCR languages you want, for reading sources.
- For builds: `latexmk` and XeLaTeX (TeX Live), Pandoc, and LibreOffice for the thesis's Word file; on Linux also bubblewrap (`bwrap`). The Output page says which of them it did not find.
- Python 3 for the tool environments Scholay installs from the pinned lists in `tools/requirements/` (Word export, source layout, analysis).

## Install into a vault

```bash
npm install
```

```bash
npm run build
```

```bash
node scripts/install-plugin.mjs "<your vault>"
```

Use a vault made for the purpose. The engine keeps its records in `~/Library/Application Support/Scholay Workbench`; a second argument to the install script names another data folder.

[A first project](docs/first-project.md) goes through it step by step: the install, the data folder, a paper project made from the n-back sample, its data and cleaning step, a first citation and a first build, and where each page of the plugin is.

To give Claude Code Scholay's tools in a session you open from Obsidian, see `integrations/claude-code/README.md`.

## Releases and versions

```bash
npm run release
```

builds, then writes `release/<version>/` with the package's version:

| File | What it is |
| --- | --- |
| `scholay-workbench-engine-<version>.tar.gz` | The engine bundle: `engine.mjs`, `shim.mjs` and what the engine reads at run time (templates, profiles, the exporters' programs, resources, the pinned Python lists), laid out as an npm package |
| `scholay-workbench-engine-<version>.tgz` | The same folder packed by `npm pack` as `@scholay-workbench/engine` (not published) |
| `main.js`, `manifest.json`, `styles.css` | The Obsidian plugin; `main.js` carries the name, size and SHA-256 of the engine bundle of its version |
| `scholay-workbench-<version>.zip` | The plugin with its engine, the folder a vault holds under `.obsidian/plugins/` |
| `SHA256SUMS` | The digest of each file, as `sha256sum` writes them |

The same files give the same tar.gz and the same zip. The release's plugin is built straight into the release folder; `dist/plugin` keeps the plugin built from source, which carries no digest and never downloads an engine, so `node scripts/install-plugin.mjs` after a release still installs the engine built from source.

A pushed tag `v<version>` runs the same build on GitHub (`.github/workflows/release.yml`), after the check, and attaches the files to a draft release. The plugin's releases are made from these files in [workbench-obsidian](https://github.com/scholay-academic/workbench-obsidian).

The engine's version is the package's. Door 1's protocol has its own (`packages/protocol/version.ts`): its major number changes when a client built against the earlier one would misread or fail. The operation `system.version` answers both, and the plugin states the range of each it needs (`apps/obsidian/needs.ts`) and refuses an engine outside them, saying which it needs and how to get it.

## An assistant

Install an agent that speaks ACP and sign in with it: Codex through `codex-acp`, Claude Code through `claude-agent-acp`, Cursor through `cursor-agent`, Antigravity through `agy`. Scholay's Assistant page lists the ones it finds. No operation, record or message depends on which agent is connected.

## A sample project

[workbench-examples](https://github.com/scholay-academic/workbench-examples) holds a real article in progress with its data, published by its author: Markdown chapters, three data files and a recorded cleaning step. Its README says where the data came from and what it may be used for; [A first project](docs/first-project.md) says how to load it.

## Layout

```
packages/
  core/      pure rules, no I/O
  engine/    the engine: kernel (files, journal, events, undo, tasks), store, library, sources, projects, manuscript, citations, outputs, assistant, the operation catalogue, and its doors (rpc for a shell, served for HTTP and WebSocket, acp for an agent it starts, mcp for the tool shim)
  protocol/  what a shell needs to talk to the engine: the wire format and a client over the socket or a WebSocket (its own README)
apps/
  obsidian/  the Obsidian plugin
  cli/       the command `scholay`
integrations/
  claude-code/  the Claude Code plugin
profiles/    the genre profiles: thesis, paper, patent, general
templates/   the versioned paper and patent templates
resources/   what an assistant reads: Scholay's entry skills
tools/       the Word exporter's programs, the layout model's runner, the pinned Python package lists
locales/     zh.json, ja.json
scripts/     build, install and command-line helpers
tests/       the tests
```

The Obsidian plugin is the first shell, and the one the others follow. The command `scholay` is a second, for scripts and terminals. The local service is the served door: `npm run engine -- <data folder> --serve [--static <folder>]`, or the operation `engine.serve` from a running engine's client, opens HTTP and WebSocket on `127.0.0.1` beside the plugin's socket, with a session token in `serve.json` in the data folder; `packages/protocol/README.md` describes it. It has been tried from Node clients and plain HTTP requests only, not yet from a real browser or webview. The panel for the browser, the desktop application and the VS Code extension have their own repositories ([workbench-web](https://github.com/scholay-academic/workbench-web), [workbench-desktop](https://github.com/scholay-academic/workbench-desktop), [workbench-vscode](https://github.com/scholay-academic/workbench-vscode)), and the plugin's releases will be in [workbench-obsidian](https://github.com/scholay-academic/workbench-obsidian). [ROADMAP.md](ROADMAP.md) says what exists, what is planned and in what order.

Every capability is declared once, in `packages/engine/operations/`, and reached through it by the plugin and by an agent alike.

## The command line

`scholay` is a shell like the plugin: it calls the engine's operations by name over the same door and prints what they return, as text or, with `--json`, as JSON. It starts the engine for a data folder when none runs, or attaches to the one that does, by the same lock the plugin reads.

```bash
npm run build:cli
```

```bash
dist/cli/scholay.mjs --help
```

From the repository without a build, `npm run scholay -- <command>`. The examples below write `scholay` for either.

```bash
scholay engine start --data /tmp/trial-data    # or status, stop
scholay --data /tmp/trial-data ops             # the operation catalogue; ops <name> describes one
scholay --data /tmp/trial-data projects
scholay --data /tmp/trial-data citations "My paper"         # a project by id, name or folder; exits 1 when a cited work is missing
scholay --data /tmp/trial-data build "My paper" review-copy --wait
scholay --data /tmp/trial-data deliveries "My paper"
scholay --data /tmp/trial-data export "My paper" <delivery id>
scholay --data /tmp/trial-data call tags.save '{"name":"Sites"}'   # any operation; - reads the parameters from stdin
```

What the engine asks of its interface, the command answers as a terminal can: a confirmation is asked on a terminal, or given in advance with `--yes`; a script without `--yes` is not offered one, and the engine refuses what needs it. A confirmation answered no exits 1. A folder to show is printed. File pickers are not offered, so an operation that needs one says so. Messages are in English, Chinese or Japanese, by `--lang` or the system's locale.

The data folder. Without `--data` or `SCHOLAY_DATA_DIR`, the built command opens the system's data folder, as the plugin does, and says which on stderr; run from the repository's source, it refuses to, so that new code is tried on a copy first.

The engine. A command starts one when none runs (`--no-start` turns that off); an engine started this way, or by `engine start` without `--idle`, stops itself 60 seconds after its last client has gone and no turn or build is running. `engine stop` asks the engine through the catalogue (`engine.stop`): while a turn or a build runs, or another client such as the plugin is connected, a person confirms first. No signal is sent to the process a lock names, so a lock left by an engine that was cut off is reported, not acted on.

Exit codes: 0 done; 1 refused, failed or declined (and `citations` when a cited work is missing from the library, `build --wait` when the build did not end as a candidate); 2 a mistake in how the command was called; 3 `engine status` when no engine runs.

What it can do. The command connects with the engine token from the data folder's lock, as the plugin does, so it acts with the person's authority: `call` reaches every operation, those an assistant is never offered included, and `--yes` answers every confirmation. Any program running as the person can read that token, so this is not a new opening, but the command makes it one line in a terminal, where an agent with a shell can type it too. The engine records each such connection under the name the client states (`scholay-cli`) and the plugin says when one connects. An agent's work on a project belongs in a session the person opens in Obsidian, under that session's policy and review.

## Development

```bash
npm run check
```

`check` runs the type check, the i18n check and the tests. The tests need Poppler; those that need a sandbox (macOS, or Linux with bubblewrap), Pandoc, XeLaTeX, Tesseract or ImageMagick are skipped where it is missing, and say why. The Word exporter's own tests run in a Python environment with the packages of `tools/requirements/writing.txt`:

```bash
npm run test:writing
```

`docs/design/` holds the design: start with `rewrite-architecture-plan.md` and `workspace-design.md`. `AGENTS.md` holds the rules for working in this repository, for people and for coding agents.

Source, comments, documentation and commit messages are in English. Interface text is written in English through `t()` (plugin) or `tr()` (engine), with its translations in `locales/`.

## 友链

- [<img src=".github/readme/friends/linux-do.png" width="20" height="20" alt="" align="absmiddle"> Linux.do](https://linux.do/)
- [<img src=".github/readme/friends/enterscholar.svg" width="20" height="20" alt="" align="absmiddle"> 恩特学术](https://enterscholar.com/)
- [<img src=".github/readme/friends/scholay.svg" width="20" height="20" alt="" align="absmiddle"> Scholay 学术](https://www.scholay.com/)

学术分站（由 [RSSD](https://github.com/scholay-rssd/rssd) 发布）：

- [<img src=".github/readme/friends/today.png" width="20" height="20" alt="" align="absmiddle"> Today](https://today.scholay.com) — 日拱一卒，不疾而速
- [<img src=".github/readme/friends/pm.png" width="20" height="20" alt="" align="absmiddle"> 学术海](https://pm.scholay.com) — 学海无涯，以道驭术
- [<img src=".github/readme/friends/metho.png" width="20" height="20" alt="" align="absmiddle"> 研究方法](https://metho.scholay.com) — 仪式可以模仿，理解无法伪装
- [<img src=".github/readme/friends/enter.png" width="20" height="20" alt="" align="absmiddle"> 学术之门](https://enter.scholay.com) — 学者的智能时代生活指南
- [<img src=".github/readme/friends/study.png" width="20" height="20" alt="" align="absmiddle"> 智能学堂](https://study.scholay.com) — 你的智能时代专属学堂
- [<img src=".github/readme/friends/help.png" width="20" height="20" alt="" align="absmiddle"> Scholay 帮助中心](https://help.scholay.com) — 跟着步骤，完成研究任务
- [<img src=".github/readme/friends/journals.png" width="20" height="20" alt="" align="absmiddle"> 期刊指南](https://journals.scholay.com) — 选对期刊，好研究被看见
- [<img src=".github/readme/friends/univ.png" width="20" height="20" alt="" align="absmiddle"> 全球研究生院](https://univ.scholay.com) — 读研之前，先看清一所学校
- [<img src=".github/readme/friends/mba.png" width="20" height="20" alt="" align="absmiddle"> 学者商学院](https://mba.scholay.com) — 管理是实践，也是学问
- [<img src=".github/readme/friends/med.png" width="20" height="20" alt="" align="absmiddle"> 学者医学](https://med.scholay.com) — 讲证据的医学

## Licence

[MIT](LICENSE). What Scholay uses and does not include is listed in [THIRD_PARTY.md](THIRD_PARTY.md).
