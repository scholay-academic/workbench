# Roadmap

学术工作台的路线图：现在有什么，各条线路打算做什么，先后依赖是什么。不承诺日期。

No dates are promised. This page says what exists, what each line is for, and which line waits for which. Each line's own steps are in its repository's `ROADMAP.md`.

## What exists

Working today as an engine, a command line and an Obsidian plugin, built from source. In daily use on macOS. On Linux and Windows the tests pass and a real PDF and Word are built in the sandbox on GitHub's runners, and the self-test (`npm run selftest`) was reported passing on one Windows machine, with the limits below. On each of the three the run on GitHub also walks the first-project guide in a real Obsidian, with the plugin from the release's zip, to a PDF and a Word file; no person has used the plugin on Linux or Windows yet.

- **Library.** One library of sources across every project: records, files, tags and collections; text read from PDFs, scans recognised with Tesseract, pages laid out into Markdown editions; marks and slices of a page.
- **Projects.** Four kinds (thesis, paper, patent, general), each a folder the engine makes, with its scope, datasets and occasions.
- **Manuscript.** Markdown or LaTeX chapters changed only through recorded versions: a proposal, its review, accept or decline, undo. A person's own writing is taken in as a version too.
- **Citations.** One rule for which record a key stands for; a check of cited, missing and uncited works; a map from each citing sentence to its works, pages and slices.
- **Outputs.** PDF through LaTeX and Word through a native exporter, built from fixed inputs in a sandbox with the project unreadable; slides; purposes, review and delivery.
- **Data and analysis.** Datasets registered with their digests; analysis runs in the sandbox; figures brought into the manuscript with the text that names them.
- **Assistant.** Any agent that speaks the Agent Client Protocol, started by the engine and given Scholay's tools; or an agent the person runs themself (Claude Code), in a session they open. Every capability is one entry of the operation catalogue (about two hundred), reached the same way by the plugin and by an agent.
- **Languages.** The interface in English, Chinese and Japanese.

Known limits:

- **Nothing is published.** No release, no npm package, no signed installer, and no shell on a marketplace or community list. Everything is installed from source or from a CI run's artifact.
- **The panel and the two shells that show it are built, not yet used.** The panel's pages, the desktop application and the VS Code extension pass their automated checks; no one has done real work in them, their layout has not been brought to the Obsidian version's as it now is, and their hand checklists (`docs/testing-on-windows.md`) have not been gone through.
- **Windows.** Builds are checked with TeX Live in `C:\texlive`, Pandoc and Python only. A TeX installation in a person's own folder is refused by the sandbox, so no PDF has been built on a person's Windows machine yet; MiKTeX and LibreOffice are not in the sandbox. Not tried: an account without administrator rights, a OneDrive folder, antivirus software, a Windows shown in another language.
- **Templates.** The thesis Word export follows one template family. The paper and patent templates take the first font of a list that the computer has, macOS's first; on Linux and Windows a PDF is set in other fonts, and Thai, Lao and Japanese text needs a font for it installed.

## The lines

| Line | Repository | State |
| --- | --- | --- |
| Engine, rules, protocol | [workbench](https://github.com/scholay-academic/workbench) | Working |
| Command line | [workbench](https://github.com/scholay-academic/workbench); source in `apps/cli/` | First cut, from source (B1); tested on macOS, Linux and Windows |
| Local service | [workbench](https://github.com/scholay-academic/workbench) | Working, from source (B2); the panel reaches it from a browser (headless Chromium), the desktop application's window and a VS Code webview in their checks. B3 protocol package built and copied into each shell, not published |
| Obsidian plugin | [workbench-obsidian](https://github.com/scholay-academic/workbench-obsidian); source here in `apps/obsidian/` | Working, from source; the one in real use, on macOS |
| Panel for the browser | [workbench-web](https://github.com/scholay-academic/workbench-web) | Built (W1 to W5): pages, a chapter editor, a package for hosts; its run on GitHub opens every page against a real engine in headless Chromium on macOS, Linux and Windows |
| Desktop application | [workbench-desktop](https://github.com/scholay-academic/workbench-desktop) | Built (D1 to D3): a window over the engine showing the panel, with a project's files beside it; its tests pass on macOS, Linux and Windows in its run on GitHub, and it is started and packaged, unsigned, on macOS and Windows there. No installer published (D4) |
| VS Code extension | [workbench-vscode](https://github.com/scholay-academic/workbench-vscode) | Built (V1 to V3): a side bar, the panel in a webview, chapters saved as versions, builds; integration tests on macOS, Linux and Windows. Not on a marketplace (V4) |
| Sample projects | [workbench-examples](https://github.com/scholay-academic/workbench-examples) | One sample; the three made for the purpose are not started |

The Obsidian version leads: layout, interaction and style are settled there first, and the other shells follow it. They are still being settled there, so the panel is not being brought into line page by page yet. No shell holds a rule; each calls the engine's named operations.

## Order

```
A  platform layer ──► Linux, Windows
B  command line ──► local service ──► panel (workbench-web) ──► desktop, VS Code
C  releases ──► Obsidian plugin without a build
```

A and B do not wait for each other. The panel waits for the local service; the desktop application and the VS Code extension wait for the panel. A first cut of every box exists. What is left is in three places: publishing (C1, and each shell's last step), the panel's pages following the Obsidian version once that is settled, and use by people on Linux and Windows.

## This repository

### A. Every system

- **A1. A platform layer.** Built. One module for what differs by system: the data folder, the socket or pipe the engine listens on, the search for Pandoc, TeX, LibreOffice, Tesseract and Python, and file cloning. Nothing else names a system.
- **A2. Sandbox backends.** Built on the three systems. Builds and analyses run under macOS's `sandbox-exec`, on Linux under bubblewrap, and on Windows in an AppContainer with no network capability inside a job object, started by Scholay's own helper, `scholay-sandbox.exe` (`packaging/windows-sandbox`, rebuilt from source in CI and checked by its SHA-256 before each use) (`docs/design/sandbox-backends.md`). The guarantee stays the same on each: staged copies of fixed inputs, the project unreadable, no network, writes only to staging; on Linux and Windows every process a program starts ends with it. A system without a backend, or where it fails its self-test, refuses to build; it does not build unprotected.
- **A3. Tests on each system.** Built. The run on GitHub covers macOS, Linux and Windows: `npm run check` on each, and a job that makes a real PDF and Word build in the sandbox on each (`.github/workflows/ci.yml`, job `builds`; on Windows with TeX Live, Pandoc and Python), with the sandbox's guarantees proved alongside and the attacks of `tests/outputs/probes.test.ts` tried. A tied-to-one-system test that is skipped says why. `npm run selftest` does the same round on a person's own machine and writes a report (`docs/testing-on-windows.md`).

### B. Command line and local service

- **B1. `scholay`.** A first cut is built. A command over the operation catalogue: start and stop the engine, list projects, check citations, build an output, export. What a script can do, by the same operations as everything else.
- **B2. `scholay serve`.** Built. An HTTP and WebSocket door on the loopback address, beside the socket the plugin uses, opened with a session token. An agent in a terminal (Claude Code, Codex) and the person beside it reach the same workbench at a local address.
- **B3. The protocol as a contract.** `packages/protocol` published and versioned, so a shell in another repository builds against a stated version. Built and versioned (1.1.0); not published, so each shell keeps a built copy in its `vendor/protocol`, made by its `sync:protocol` script from a stated commit here.

### C. Getting it

- **C1. Releases.** The engine as a release: an npm package and a bundle each shell can fetch, with the version each shell needs stated. Built: `npm run release` and the tag workflow, `system.version` and the protocol version, the plugin's check at connection. Not yet: a published release, and the npm package published.
- **C2. Tools.** The Python environments and the programs a build needs, set up on each system by the engine, with what is missing said plainly. Built in part: `tools.status` says which programs were found, where and in which version, and gives the command that installs a missing one on the system it runs on. The engine does not install them.

### D. Writing and outputs

- **D1. Word export beyond one template family.** The thesis exporter reads a school's words from the project's LaTeX; it still assumes the commands of one family of templates.
- **D2. A template gallery.** Paper and thesis templates a project can choose, each versioned, each with its format requirements stated and checked.
- **D3. Independent checks.** The comparison of PDF and Word outputs, and the format checks a person's review rests on, as operations. Built: `outputs.measurable`, `outputs.formatReport` and `outputs.compare`, with a section of the Output page and `npm run compare:outputs` calling the same module. PDFs are measured only where a sandbox exists (macOS for now); `check_native.py`'s checks are not yet among them.

### E. Documents

- **E1.** The design documents brought up to the layout of `packages/` and `apps/`.
- **E2.** A guide for a first project, with the sample. Written: `docs/first-project.md`.
- **E3.** How to write a shell: the protocol, the host requests, what a shell may not do. The protocol's README (`packages/protocol/README.md`) gives the doors, the messages and the host requests; the guide itself is not written.

## Sample projects

- The n-back sample's results recomputed from its published data.
- A thesis sample, a patent sample and a paper sample made for the purpose, with invented content.
