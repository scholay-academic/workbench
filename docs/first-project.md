# A first project

This guide takes you from the source code to a first project: Scholay installed into a vault made for the purpose, a paper project made from the n-back sample, its data registered, its cleaning step run, a first citation and a first build. It assumes you have used Obsidian and a terminal before, and nothing about Scholay.

The steps are the same on macOS, Linux and Windows. Builds and analyses run in a sandbox on each system: `sandbox-exec` on macOS, bubblewrap on Linux, Scholay's own helper on Windows; where no sandbox can run, the engine refuses to build and says why.

The commands are written for a POSIX shell. On Windows, run them in Git Bash, which comes with Git for Windows.

## 1. What you need

- Node 23.3 or later (`node --version`). The engine uses `node:sqlite`.
- Obsidian 1.10 or later, desktop.
- Git, to fetch the source and the sample.
- For the cleaning step: Python 3 (`python3`). The sample's script uses the standard library only.
- For the first build: Pandoc, and `latexmk` with XeLaTeX (TeX Live or MacTeX). On Linux also bubblewrap (`bwrap`). On Windows, TeX Live in the folder its installer suggests (`C:\texlive`): a TeX kept in your own folder, as MiKTeX is, cannot run in the sandbox. The Output page says which of them it did not find. The paper template loads the `xeCJK` package and, where the computer has no Times font, takes TeX Gyre Termes from TeX Live: a full TeX Live or MacTeX has both; on Debian or Ubuntu install `texlive-lang-chinese` and `texlive-fonts-recommended`; on a small TeX Live, `tlmgr install xecjk tex-gyre`. Chinese text needs a Chinese font on the computer: macOS and Windows have one, and on Linux a Noto CJK font or the Fandol fonts that `texlive-lang-chinese` brings will do (`tlmgr` has no `fandol` package to install).
- For reading PDFs into the library later: Poppler, and Tesseract with the OCR languages you want. This guide does not need them.

## 2. Install from source

```bash
git clone https://github.com/scholay-academic/workbench.git
cd workbench
npm ci
npm run build
```

`npm run build` writes the engine and the plugin into `dist/plugin`.

## 3. A vault made for the purpose

Make a new, empty folder for Scholay, for example `~/Documents/Scholay Trial`, and open it in Obsidian as a vault (*Open folder as vault*). Do not use a vault you already keep notes in: Scholay puts its projects in it and takes over its sidebars.

Close Obsidian, then install the plugin into that vault:

```bash
node scripts/install-plugin.mjs "$HOME/Documents/Scholay Trial"
```

The script copies `dist/plugin` into the vault's `.obsidian/plugins/scholay-workbench/` and turns the plugin on. Open the vault again. Obsidian runs a vault's community plugins only once its restricted mode is off: if *Scholay Workbench* is not running, turn restricted mode off for this vault under Settings → Community plugins, and check that the plugin is on.

## 4. The engine's data folder

The plugin starts the engine, a separate Node process, when the vault opens, and stops it a minute after the last window has gone. The engine keeps its records (the library's records, projects, conversations, builds) in one data folder:

| System | Data folder |
| --- | --- |
| macOS | `~/Library/Application Support/Scholay Workbench` |
| Linux | `$XDG_DATA_HOME/scholay-workbench`, or `~/.local/share/scholay-workbench` |
| Windows | `%APPDATA%\Scholay Workbench` |

`SCHOLAY_DATA_DIR` names another one on every system. A new data folder keeps the library's files in its own `Library/` folder.

To try Scholay without touching that folder, give the install script a second argument; the plugin then starts its engine on that folder instead:

```bash
node scripts/install-plugin.mjs "$HOME/Documents/Scholay Trial" "$HOME/Documents/Scholay Trial data"
```

The folder is shown, and can be changed, under Settings → Scholay Workbench → *Data folder*; *Engine* below it says the engine's version and where its library folder is. If the engine does not start, set *Node* to the full path of your Node 23 (Obsidian started from the Dock does not always see the `PATH` of your shell).

## 5. Where the pages are

| Place | Page | What it is for |
| --- | --- | --- |
| Left sidebar | **Project** | The projects, or, inside one, its contents (chapters and the whole text), versions, citations, data, works and progress. Each entry opens its page. *New project…* is here. |
| Left sidebar | **Library** | One library for every project: search, *Import files…*, *Add a work by its DOI…*, tags, BibTeX export. |
| Right sidebar | **Assistant** | Conversations with an agent, its proposals and what it waits for you to answer. |
| Main area | A chapter | Obsidian's own editor. Typing `[@` offers works to cite; hovering a citation shows its source. |
| Main area | **Whole text** | The manuscript read as one text. |
| Main area | **Versions** | The recorded versions of the manuscript, the proposals waiting for a decision, and any change held at the gate. |
| Main area | **Citations** | The citation check: works cited, cited without a record, and in the project but not cited. |
| Main area | **Data** | The datasets registered, the files of `data/`, `notes/` and `figures/`, and data outside the vault. |
| Main area | **Output** | The purposes (PDF, editable copy, web page, slides) with *Make it*, the builds and their checks, your layout review, deliveries; datasets (*Register a CSV…*) and analysis runs. |
| Main area | **Progress**, **Comments**, **Template** | Occasions and deadlines; remarks on the text; the template a build uses. |
| Settings | Scholay Workbench | Node, the data folder, agents, guides, the research sign-in, tools. |

Each page can also be opened from the command palette: *Open the library*, *Open versions*, *Open the citation check*, *Open the output panel*, *Open the project's data*, *Read the whole text*, *Open the assistant*.

## 6. Make a paper project

On the Project page in the left sidebar choose *New project…*. Name it `n-back`, choose the genre *Paper*, and create it.

Scholay makes the project's folder in the vault's `Projects/` folder, with a fixed skeleton. The folder's name is the project's name after `Scholay：` (with a full-width colon), so that Scholay's projects can be told from your own folders:

```
Projects/Scholay：n-back/
  manuscript/          manuscript.yaml and the chapters
  notes/  figures/  data/  releases/
  scholay.project.json
  .scholay/            Scholay's records for this project: versions, datasets, builds
```

A paper starts with one chapter, `manuscript/chapters/01-introduction.md`, and four purposes: *PDF*, *Editable copy* (Word), *Web page* and *Slides*.

## 7. Take the n-back sample

[workbench-examples](https://github.com/scholay-academic/workbench-examples) holds one sample: a journal article in progress on an n-back task and ADHD symptoms in school-age children, with its data and its cleaning step. Read its [README](https://github.com/scholay-academic/workbench-examples/blob/main/adhd-nback/README.md) first: it says where the data came from, what they may be used for, and why the values in its results chapter will not be reproduced exactly by a run on these files.

```bash
git clone https://github.com/scholay-academic/workbench-examples.git
cp -R workbench-examples/adhd-nback/manuscript workbench-examples/adhd-nback/data workbench-examples/adhd-nback/analysis \
  "$HOME/Documents/Scholay Trial/Projects/Scholay：n-back/"
```

This replaces the project's `manuscript.yaml` and its first chapter with the sample's, and adds its six chapters, three data files and the cleaning script. Nothing is lost: what the project held is in its first version.

Scholay takes what was written outside it in as one recorded version the next time the project is at rest (a turn, a build or an acceptance starts, or the project is opened). To record it at once, run *Record a version now* from the command palette. The Versions page then shows a version written by hand, and the Project page lists the six chapters, Abstract to Conclusion, about 3,800 words.

## 8. Register the data

On the Output page, under *Datasets*, choose *Register a CSV…* and pick `data/participants_roster.csv`; then the same for `data/nback_trials_july.csv` and `data/nback_trials_june.csv`.

Registering freezes a file's exact bytes under the project's `.scholay/datasets/`, named by its SHA-256 digest. The roster gives 196 rows, the July trials 21,120 and the June trials 3,040, and the digests begin `255755b1aadccd17`, `3493094e49c689fe` and `d646c3980c4bfb65`, as the sample's README says. The Data page lists them. A later change to a file is registered as a newer version; the one before stays.

## 9. Run the cleaning step

The cleaning step is `analysis/structured_cleaning.py`. It reads the three files from `inputs/data/`, flags rows without changing them, and writes what it found to `outputs/`.

Scholay runs an analysis in isolation: the files it reads are copied and digested into a staging folder, the script runs in the sandbox with no network and with the project unreadable, for five minutes at most, and the code, inputs, outputs and a manifest are kept as a candidate in the data folder. The manuscript is never written.

An analysis is started by the assistant. With an agent set up (see *An assistant* in the [README](../README.md)), ask it in the Assistant:

> Run analysis/structured_cleaning.py as it is, on data/participants_roster.csv, data/nback_trials_july.csv and data/nback_trials_june.csv.

The run appears on the Output page under *Analysis runs*; its folder holds `outputs/checks.md` (both structural checks pass: 151 children with one batch of 8 conditions × 20 trials, and no trial whose correctness disagrees with its keys), `outputs/sample_flow.json` (who was excluded at each step, and why), `outputs/participants.csv` and `outputs/trials_clean.csv`.

Without an agent, the same operation can be called from a script (section 12).

## 10. A first citation

The sample's chapters cite as plain author–year text: none of the works is a library record yet. Make one a citation.

1. On the Library page choose *Add a work by its DOI…* and enter `10.1126/science.1736359` (Baddeley, "Working memory", *Science*, 1992). Only the DOI is sent, to the DOI's registration agency. The work becomes a record without a file, drawn into the open project. Its citation key is `baddeley1992working`.
2. In `01-introduction.md`, replace `(Baddeley, 1992)` with a citation: type `[@`, then `baddeley`, and choose the work. The text now reads `… comprehension [@baddeley1992working].`
3. Open the Citations page. It lists one work cited, none cited without a record, and none in the project but not cited. The edit becomes a version as in section 7.

A citation can carry a page: `[@baddeley1992working, p. 556]`. The paper's template prints citations as page-bottom footnotes, with a bibliography at the end.

## 11. A first build

On the Output page the *PDF* card has *Make it*. The build reads the manuscript's files by digest, copies them outside the project, and runs Pandoc and XeLaTeX in the sandbox. A paper's build takes a few seconds; the card then says when it ended. The paper template takes, for each kind of text, the first font of a list that the computer has: Times New Roman and Songti on macOS, Times New Roman and SimSun on Windows, Liberation Serif or TeX Gyre Termes on Linux. The same text is therefore set in other fonts on another system, and its pages may break elsewhere.

The build is a candidate, not a release. Its card lists its automatic checks: no undefined reference or citation in the TeX log, a glyph for every character, every font embedded. In the PDF the citation of section 10 is a footnote and an entry of the bibliography. *Editable copy* builds the Word file the same way, through Pandoc, and checks that every citation became a footnote.

Whether the layout is right is a person's judgement: after reading the PDF, record it with *I reviewed the layout…*, saying what you checked. Only a candidate whose every format a person has reviewed can be delivered.

Candidates are kept in the data folder, under `candidates/<project>/<build>/`; *Open* and *Show in the file manager* on the card reach them.

## 12. The same steps without Obsidian

Every step above is an operation of the engine's catalogue (`packages/engine/operations/`), and the plugin does nothing but call them. A script can call them too, through door 1 and the client in `packages/protocol/`. Start an engine on a data folder of its own:

```bash
npm run engine -- /tmp/scholay-try/data
```

It prints the port it listens on and writes it, with a token, to `engine.lock` in that folder. Then, from the repository's folder, a script saved as `try.mts`:

```ts
import fs from "node:fs";
import path from "node:path";
import { EngineClient } from "./packages/protocol/client.ts";

const data = process.argv[2];
const lock = JSON.parse(fs.readFileSync(path.join(data, "engine.lock"), "utf8"));
// `confirm` answers the engine's request to confirm an operation, as the plugin's dialog would.
const { client } = await EngineClient.connect(lock.port, lock.token, { confirm: () => true }, "try");
const call = (name: string, input: unknown = {}) => client.call<any>(name, input);

const p = await call("projects.create", { name: "n-back", genre: "paper", folder: path.join(path.dirname(data), "vault", "Projects", "n-back") });
console.log(p.root);
client.close();
```

```bash
node --import tsx try.mts /tmp/scholay-try/data
```

The steps of this guide, as operations:

| Step | Operation and input |
| --- | --- |
| 6. Make the project | `projects.create` `{ name, genre: "paper", folder }` |
| 7. Record the sample as a version | `manuscript.record` `{ projectId }`; `manuscript.overview` `{ projectId }` lists the chapters |
| 8. Register the data | `datasets.register` `{ projectId, path: "data/participants_roster.csv" }`, and the same for the two trial files |
| 9. Run the cleaning step | `analysis.run` `{ projectId, title, code: <the script's text>, inputs: ["data/participants_roster.csv", "data/nback_trials_july.csv", "data/nback_trials_june.csv"] }` |
| 10. Add the work | `library.fetchByDoi` `{ doi: "10.1126/science.1736359", projectId }`; `citations.candidates` `{ projectId, query: "Baddeley" }` gives its key |
| 10. Check the citations | after the chapter is edited, `manuscript.record`, then `citations.check` `{ projectId }` |
| 11. Build | `purposes.list` `{ projectId }`; `outputs.build` `{ projectId, purpose: "review-copy" }` (or `"editable-copy"`); `outputs.builds` `{ projectId }` until its status is no longer `running`; `outputs.log` for what each program printed |

## Next

- Bring your own sources into the library (*Import files…*): PDFs are read, scans recognised, and each gets a Markdown edition with its pages.
- Set up an agent and ask the assistant to propose a change; it arrives as a proposal on the Versions page, and nothing changes until you accept it.
- `docs/design/rewrite-architecture-plan.md` says how Scholay is built; `docs/design/workspace-design.md` says what it guarantees.
