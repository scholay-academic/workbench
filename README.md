# Scholay Workbench

[![CI](https://github.com/scholay-workbench/workbench/actions/workflows/ci.yml/badge.svg)](https://github.com/scholay-workbench/workbench/actions/workflows/ci.yml)

A local workbench for research writing, inside Obsidian. A researcher keeps one library of sources, opens projects that draw on it, and writes a manuscript with an assistant that can read the sources and propose changes. Every change to the manuscript is a recorded version, and every output is built from fixed inputs.

学术工作台（Scholay Workbench）：面向研究写作的本地工作台，运行在 Obsidian 里：一个资料库，多个取用它的项目；稿件的每次改动都是一条可回退的版本记录，PDF 和 Word 从固定的输入构建。助手可以是任何支持 Agent Client Protocol 的智能体。界面有英文、中文和日文。

- **Interface:** an Obsidian plugin, the first of several shells. A shell holds no rule; it calls the engine's named operations.
- **Engine:** a separate Node process that holds every rule and every record, in a data folder on your machine.
- **Assistant:** any agent that speaks the [Agent Client Protocol](https://agentclientprotocol.com). The engine is its client and serves Scholay's tools to it. Scholay never reads an agent's credentials; you sign in with the agent itself.

## State

This is early software, written for daily use by its author and published as it is.

- **macOS only for builds.** PDF and Word are built in the macOS sandbox (`sandbox-exec`); on other systems the engine refuses to build. The rest has been run on macOS only.
- **Installed from source.** There is no release package and no entry in Obsidian's community plugin list yet.
- **Thesis Word export follows one template family.** The native Word exporter reads a LaTeX thesis whose style declares the `\BTT…` commands; what a school words itself (the header, the declaration page) is read from the project's own style. Papers and patents use the templates under `templates/` through Pandoc.
- The interface is shown in English, Chinese or Japanese. Materials and manuscripts are never translated.

## Requirements

- Node 23.3 or later (the engine uses `node:sqlite`).
- Obsidian 1.10 or later, desktop.
- Poppler and Tesseract, with the OCR languages you want, for reading sources.
- For builds: `latexmk` and XeLaTeX (TeX Live), Pandoc, and LibreOffice for the thesis's Word file. The Output page says which of them it did not find.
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

To give Claude Code Scholay's tools in a session you open from Obsidian, see `integrations/claude-code/README.md`.

## An assistant

Install an agent that speaks ACP and sign in with it: Codex through `codex-acp`, Claude Code through `claude-agent-acp`, Cursor through `cursor-agent`, Antigravity through `agy`. Scholay's Assistant page lists the ones it finds. No operation, record or message depends on which agent is connected.

## A sample project

[workbench-examples](https://github.com/scholay-workbench/workbench-examples) holds a real article in progress with its data, published by its author: Markdown chapters, three data files and a recorded cleaning step. Its README says where the data came from and how to try it.

## Layout

```
packages/
  core/      pure rules, no I/O
  engine/    the engine: kernel (files, journal, events, undo, tasks), store, library, sources, projects, manuscript, citations, outputs, assistant, the operation catalogue, and its doors (rpc for a shell, acp for an agent it starts, mcp for the tool shim)
  protocol/  what a shell needs to talk to the engine: the wire format and the client
apps/
  obsidian/  the Obsidian plugin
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

The Obsidian plugin is the first shell, and the one the others follow. A command line and a local service are planned here; the panel for the browser, the desktop application and the VS Code extension have their own repositories ([workbench-web](https://github.com/scholay-workbench/workbench-web), [workbench-desktop](https://github.com/scholay-workbench/workbench-desktop), [workbench-vscode](https://github.com/scholay-workbench/workbench-vscode)), and the plugin's releases will be in [workbench-obsidian](https://github.com/scholay-workbench/workbench-obsidian). [ROADMAP.md](ROADMAP.md) says what exists, what is planned and in what order.

Every capability is declared once, in `packages/engine/operations/`, and reached through it by the plugin and by an agent alike.

## Development

```bash
npm run check
```

`check` runs the type check, the i18n check and the tests. The tests need Poppler and macOS; those that need Pandoc, XeLaTeX, Tesseract or ImageMagick are skipped where the program is missing. The Word exporter's own tests run in a Python environment with the packages of `tools/requirements/writing.txt`:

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
