# Scholay workspace: a new design

Written 2026-11-24. Its decisions (section 10) were settled by the user the same day, and the plan, `rewrite-architecture-plan.md`, has been rewritten to match the changes listed in section 9 ("the plan" below). It rests on a read-only study of the earlier application's data, made the same day ("the research"; its findings F1 to F8 are cited by number, and the figures this document uses are given where they are cited; the study itself is not published), and on the measurements in sections 1 and 3a below. Nothing in it is built.

The workspace is to become the user's main writing tool. So this design starts from what a writer does every day, takes from the old design only what survives that test, and states its guarantees first, so that each later choice can be checked against them.

---

## 1. What the old design got wrong, measured

Measured on 2026-11-24, read-only, over the five projects the old app registered.

| # | Problem | Evidence | What it cost |
| --- | --- | --- | --- |
| 1 | **The page was the only level of slice.** A batch cut every source into one text card and one image card per page, whatever its structure, and wrote each as a note. | Thesis: 23,344 of 25,130 indexed slice cards cover a single page, and 23,070 carry machine-made markers. The two papers: every one of their 5,964 cards is a single page, machine-made. | 30,000 files in the vault; a passage that runs across a page break is cut in two; a chapter or a paragraph cannot be named as a unit. |
| 2 | **Many status fields for few facts.** | The thesis's slices carry 15 status fields: `citability`, `quote_ready`, `quote_exact`, `verification_status`, `visual_status`, `description_status`, `source_text_quality`, `ocr_status`, `translation_status`, `rights_status`, `coverage_status`, `ingest_status`, `selected`, … | The same fact is said in several places, and machine-set values read like judgments: 1,159 thesis slices are `citable_now`, while 30 have been checked by a person and 9 quotes marked exact. In the papers, none. |
| 3 | **A copy per project.** | 2,061 of one short paper's slices and 2,510 of another's are copies of the thesis's; a fifth to a quarter of the originals have changed since (research, F3). | Drift, and three places to correct one OCR error. |
| 4 | **Records written into notes.** | Source cards hold their audit history as nested JSON in front matter: a median of about 33 KB per card in the papers, at most 136 KB; absolute paths into the old data folder (research, F4, F7). | Obsidian cannot show or edit them; moving any folder breaks them. |
| 5 | **Several representations of one thing.** | `slices.csv` against the cards (24,594 rows, 32,389 cards); library ids in the cards but not in `sources.csv`; generated graph notes; a Markdown mirror of the manuscript (research, F6, F8). | No one can say which is right without investigating. |
| 6 | **The project folder held everything.** | The thesis folder: 111,126 files, 35 GB, with raw archives, page images, OCR output, an agent system, an old app layer, scripts and `tmp/` beside the manuscript. | A vault that is slow and noisy to work in, and no line between the writer's work and machinery. |
| 7 | **The promised chain from sentence to slice does not exist in the text.** | The thesis cites 510 times with `\pagescite{key}{page}` and 89 times with `\cite`; slice ids appear twice. The papers cite 7 times between them. | What scholarship actually records is source and page. The slice was never the unit of citation. |
| 8 | **Writing in LaTeX inside Obsidian.** | Obsidian cannot edit LaTeX as prose. The thesis grew a Markdown mirror so that it could be read and changed in Obsidian, with an agent carrying changes back to `.tex` (research, F8). | A second way of changing the manuscript, outside versions. |

What survives untouched from the old design: the rules P1 to P11 of the distillation (the study of the earlier application's rules that the plan starts from), the proposal and accept transaction, versions derived from records, fixed-input builds, the sandboxed compile, the native Word exporter, the citation matching rules, the job state machine and the never-resend rule.

---

## 2. Guarantees

These come first. Every operation, file and view must keep them, and each is enforced by the engine and tested from the first commit, not promised in prose.

| # | Guarantee | Enforced by | Tested by |
| --- | --- | --- | --- |
| G1 | **Nothing the writer wrote is lost.** Every accepted state of the manuscript can be shown again; every multi-file write applies whole or not at all; nothing is overwritten without its earlier bytes being recoverable. | Versions, the transaction journal, digest-checked atomic replace, a backup before every migration of the store. | Crash tests at every step of a write; recovery on restart. |
| G2 | **One home for each thing.** A fact is stored in exactly one place; everything else is derived from it, can be rebuilt, and is kept where it cannot be mistaken for the original. | The table of section 3; caches only under the engine's data folder or `.scholay/cache/`; no generated notes in a vault. | A rebuild from the authoritative stores gives the same indexes, compared by digest. |
| G3 | **Every quotation leads to a page of a known file.** A citation names a source and a locator; the source names its file by digest; the page can be opened as image and text. If the file changes, everything resting on the old version says so. | Citation resolution in the engine; text, slices and checks keyed by file version. | A changed original marks its pages, slices and checks as being of the old version. |
| G4 | **A state means one thing, and machine work never claims a person's check.** Each state answers one question. "Checked" is only ever set by a person, against an exact version, and is void when that version changes. | The two marks of section 6; the catalogue gives no agent an operation that records a check. | Machine operations cannot reach a checked state, by type and by test. |
| G5 | **The writer's work is readable without Scholay.** Manuscript, notes, figures and data are plain files in open formats; the library's files are kept as they came, beside readable text. | File formats of section 3. | The project opens and builds in plain Pandoc and LaTeX from the files alone. |
| G6 | **The formal text changes only by a recorded version, whoever is writing.** The writer's own edits become versions without ceremony; an assistant can only propose; any other change is caught. | Proposals, the gate (plan, section 6). | A direct write during an assistant turn is held at the gate. |
| G7 | **What is delivered meets the required format, checked, before it is sealed.** | Fixed-input builds, format checks, a person's layout review per format on record before a seal. | The checks of `AGENTS.md`, run on every candidate. |
| G8 | **The vault stays the size of the writing.** Obsidian reads only what the writer reads and writes. | The vault skeleton of section 4; sources, pages and slices outside it. | File count and Markdown count of each vault, reported by the Overview. |

---

## 3. The model: few objects, one home each

| Object | What it is | Home |
| --- | --- | --- |
| **Source** | A work: a book, article, thesis, archive, fieldwork set. Each metadata field has a value and its provenance (from the file, a catalogue, a `.bib`, the user) and, where a person has checked it, the check. | Library database |
| **File** | One file of a source, named by its SHA-256. Kept as it came. | Library folder |
| **Page** | A physical page of a file version: its image (rendered from the PDF on request, never stored) and its text layers, each line with its box on the page (`extracted`, `ocr` with engine and languages, `corrected` by a person or an assistant). The ground every slice and citation stands on. | Library folder, per file version |
| **Slice** | A unit of a source's content at one of four levels: **section**, **paragraph**, **page** (the fallback) or **region** (part of a page image). Every slice carries its page span, so it can always be cited by source and page. Slices are found by the engine (section 3a) or made by a person. | Library database |
| **Check** | A person's statement that something was compared with the original: a page's text, a slice, a translation, a metadata field. What, which version, who, when. | Library database, beside what it checks |
| **Project** | A piece of writing and everything that is its own. | A folder, which is an Obsidian vault |
| **Scope** | Which sources a project draws on, in which role. | Library database (links) |
| **Manuscript** | The chapter files, in reading order, and their versions. | Vault (`manuscript/`), versions in `.scholay/` |
| **Citation** | A place in the text that cites a source with a locator: `[@key, p. 22]`. It may also name the slice it rests on. | In the text; resolved by the engine |
| **Comment** | A remark on a place in the text or on an object: the writer's, a supervisor's, an assistant's. Review rounds from a supervisor are comments with a round and a disposition. | `.scholay/comments` |
| **Note** | The writer's own notes, free form. | Vault (`notes/`) |
| **Dataset** | A table frozen by digest: fieldwork answers, cases, survey results. | Vault (`data/`) as the writer's file; frozen copy in `.scholay/datasets/` |
| **Build, release** | Outputs from fixed inputs; a release is a sealed build with its inputs. | Candidates in the engine's data folder; releases in the vault (`releases/`) |
| **Conversation, job, ledger** | The assistant's turns, what each did, and the transcript. | Engine database and data folder |

Three things the old design had are deliberately absent:

- **No per-project copy of a source or its slices.** A project sees a source through scope.
- **No CSV index of sources or slices.** The engine's index is the index; a CSV is only ever a dataset the writer owns, or an export.
- **No adapter that knows one project's layout.** What the thesis's six-layer adapter supplied becomes general objects: its fieldwork tables are datasets; its supervisor response tables are comments with rounds; its earlier drafts are imported versions.
- **No slice as a note.** Slices are rows in the library database, shown by the plugin, never files in a vault.

---

## 3a. Slices: finer than a page, with the page as the fallback

**Levels.** A source is divided as finely as its structure allows:

| Level | What it is | Spans pages? | Found from |
| --- | --- | --- | --- |
| Section | A chapter, section or subsection under its heading; sections nest (chapter › 2.1 › 2.1.1) | Yes | PDF bookmarks; headings in the OCR layout; numbered heading lines in the text |
| Paragraph | One paragraph of body text, inside its section | Yes, across a page break | OCR layout blocks; blank lines or first-line indent in the text |
| Page | The whole page, as image and text | No | Always available: the fallback |
| Region | A rectangle of a page image: a photo, plan, table, figure, caption | No | OCR layout blocks of type image, table, caption; or drawn by a person |

The page level is used where no finer structure can be found, or where the page's text cannot be trusted. Every slice, at every level, records its first and last page (and its place on them), so a slice is always citable as `[@key, p. 18–19]` and always opens on its page image.

**What the existing material allows,** measured on the thesis library, read-only:

| Measure | Value |
| --- | --- |
| PDFs with a text layer (more than 500 characters in the first five pages) | 48 of 98 |
| PDFs with bookmarks, giving sections directly | 17 of 98 |
| OCR page texts (two OCR runs over about 7,700 pages) | 10,812 |
| … with paragraphs separated by blank lines | 5,281 (49%) |
| … with Markdown headings | 413 (4%) |
| … with typed layout blocks and boxes (`text`, `sub_title`, `title`, `image`, `image_caption`) | 64 (under 1%) |
| … lines only, no paragraph marks | 1,706 (16%) |
| … degenerate: the OCR model repeated one token (`deg deg deg…`, `1 1 1…`, `0.05, 0.01, 0.001…`) | 2,577 (24%) |
| … nearly empty | 771 (7%) |

So for about half the pages, paragraphs can be found from the text as it is; headings in the form `ບົດທີ 2` and `2.1 …` are visible in the Lao sources; a modern layout OCR gives paragraphs and regions with boxes directly. A quarter of the old OCR is unusable and must not be offered as text at all: those pages fall back to the page level, image only, until they are OCR'd again or corrected.

**Found slices are derived, made slices are records.** The engine's division of a text version into sections and paragraphs is an index (G2): it is rebuilt when the text changes (a correction, a new OCR run) and stored nowhere as fact. It becomes a record only when a person acts on it: checks it, notes it, translates it, adjusts its bounds, or makes a slice of their own. Such a slice is pinned to the text and file version it was made on; if either changes, it says so (G3) and is offered for re-matching, never silently moved.

**What is stored (decided 2026-11-25).** A source is kept as two things: the original file, once, as it came, and the text in use of each page with where each line sits on the page. Page images, crops of regions and previews of images are rendered on request and never stored. A made slice records its boxes on the PDF page, so that the page number and the box find it again on the original whatever text is read later. OCR runs that later runs or corrections have replaced are removed, and unreadable text is not kept, only why.

**The edition (decided 2026-11-30).** Every PDF in the library is also kept as an edition: the work read as one Markdown file, with what is not part of the text taken out (running heads and feet, page numbers, stamps, debris from pictures), lines joined into paragraphs and across page breaks, headings and footnotes marked, and each figure, plate and table cut out of its page as an image file of its own, cleaned (paper tone whitened, contrast evened) and set in the text with its caption. A marker at every page break carries the PDF page, so a citation by source and page still finds its place, and the original is never needed to read. The edition is derived: from the text in use (the text already read is its base and is not read again), a layout model's regions of each page, and Tesseract for pages with no readable text and for every page of a PDF whose own text is garbled throughout (a Chinese work read by an English recogniser, Thai set in a legacy font). It is rebuilt when they or its rules change, and kept in the library folder beside the text layers. The PDF stays the evidence. Slicing on the edition, and a reading view for it, come after this decision; until then slices stay as section 3a says.

**Citation.** A citation names source and page (`[@key, p. 22]`), as scholarship records it and as the thesis already does 510 times. The engine resolves it to the page and to the slices on that page; a quotation in the text is matched against them. Nothing in the manuscript has to name a slice.

---

## 4. The vault: what the writer sees

Every project has the same small skeleton:

```
<project>/
  manuscript/
    chapters/        one file per chapter, in the order manuscript.yaml gives
    manuscript.yaml  title, authors, chapter order, citation style, template choice
  notes/             the writer's notes, any structure
  figures/
  data/              datasets as the writer keeps them
  releases/          sealed releases, protected
  scholay.project.json
  .scholay/          records: versions, transactions, anchors, comments, datasets, builds
```

Templates (the school's LaTeX class, the Word reference, the CSL style) are named in `manuscript.yaml` and kept once, in Scholay's data folder, versioned, so that a template change is a recorded change and two projects can share one template.

**What Obsidian does, unchanged:** editing, outline, word count, footnotes, search and backlinks over the writer's own notes and chapters, tabs, themes.

**What the plugin adds:**

- **Sources** (right sidebar): the project's scope; for one source, its outline of sections, its paragraphs and regions, each page as image and text side by side, its metadata with checks. This is where reading, checking and slicing happen.
- **Citation in the editor:** typing `[@` offers sources in scope; a citation shows the source and page on hover, with the page image and text; a citation that does not resolve is marked.
- **Versions** (right sidebar): the history, each version's change, the text at any version.
- **Assistant** (first tab): conversations, proposals shown as a difference to accept or decline.
- **Output** (right sidebar): build, the checks, the review records, seal.
- **Overview:** progress derived from the records: words per chapter, citations, sources cited against in scope, open comments, last build and whether the text changed since.

A slice is never a note in the vault. In a note or a chapter, a slice is reached through the citation that rests on it, or through a Scholay link the plugin renders.

**The workbench layout (decided 2026-12-01; replaces the sidebar places above).** It follows Obsidian's own structure:

- **Ribbon:** actions, few (the projects' home, the whole text, a new chapter, a build, the assistant shown or hidden); which ones, and whether they can be chosen, is left for later.
- **Left sidebar, its tab bar:** the pages of the sidebar. *Project*: the current project with a switcher, and its entry points in three groups (manuscript: whole text, chapters, versions, comments; materials: citations, data; outputs: output); before a project is entered, every project's card. *Library*: the list to find, take in and cite from. Obsidian's files and search stay.
- **Main area, its tabs:** the pages: whole text, a chapter, a source (original or edition), a record, and the tools that were sidebar panels (citations, versions, comments, output).
- **Right sidebar:** the assistant, alone (decided by the user, 2026-12-03; until then the outline of the page in front was a second tab beside it).
- **Inside a page, its own two columns** (decided by the user, 2026-12-03): on the left, the page's outline; on the right, the works it cites. Both belong to the page they sit in, so they need not follow the tab in front, and two pages side by side each show their own. Each is opened and closed from the page's header (a chapter: its tab's actions). They float above the page and never narrow its text (decided by the user, 2026-12-03): where the margin beside the text is wide enough, a column rests in it and stays as it was left; where it is not, it opens over the text on demand, with a shadow, one at a time, and closes when something in it is chosen. The outline is the page's headings, the one being read marked as it scrolls. The references are the works cited, numbered in the order first cited in the whole manuscript, each with how often it is cited here and folded open to each citation: its sentence and its page, the sentence going to the citation in the text and the page opening the source there. A work with no record, no file, or a page outside its file says so; pairing and roles stay in Citations. A chapter shows its own works or the whole manuscript's; the whole text shows all. Nothing is written (`citations.list`; which record a key stands for is the one rule in `packages/engine/manuscript/citations.ts`). An edition, being a source, has only the outline.

How they move together: the tab in front decides; the left sidebar's highlight and the assistant's "looking at" follow it. An entry point only opens a page, or brings forward the tab that has it. The left sidebar's tab bar changes only what the left shows. The assistant proposes; what one turn writes is one change set, reviewed in the sidebar or in versions, and becomes a version only when accepted. Switching projects closes every tab and keeps them for the project left: a project entered for the first time opens its whole text, one entered again shows the tabs it had, a file since removed left out; the assistant shows the new project's conversations, which are kept as records.

**The left sidebar's Project page (designed 2026-12-01).** At its top, the current project (kind, name, manuscript title), which opens the switcher: the other projects, all projects, a new project. Below, the three groups of entry points, each with a number beside it: grey for size (words, chapters, versions, works cited, data files, the date of the last output), orange for what asks for the owner (open proposals, unresolved comments, citations without a record, an output older than the text). Chapters open in place, in the manuscript's order, with their words, a mark for a change not yet recorded, and a new chapter at the end. Renaming, reordering, adding or removing a chapter is a change to the manuscript like any other: proposed, and recorded as a version when accepted (decided by the user, 2026-12-01). Data stands for everything of the project that is not the manuscript: registered datasets, and for now notes, figures and any other file kept in the project; a kind of file gets an entry of its own only when it proves to matter (decided by the user, 2026-12-01). Running tasks (a build, a recognition) sit at the bottom with progress and Stop. The structure is the same in an empty project, where the numbers are zero and a short note says where to begin; without the engine, the page says so and keeps its last state greyed out. The card's four numbers are not repeated here.

**Built 2026-12-01.** The layout above is in the plugin: the Project page (`project.summary`), the library in the left sidebar, Scholay's pages as tabs under one header (versions with three lists and proposals opened in place with the difference inline; a source as one tab switched between original and edition; the whole text and an edition with an Outline button in place of a contents column; data), the assistant in the right sidebar, told what the person is looking at (`looking` on `assistant.send`), with the outline beside it (the page's headings, the one being read marked as it scrolls), new chapters as one recorded version (`manuscript.addChapter`), and the ribbon's two quick actions. A proposal that can no longer be applied as it stands (the reading accepting does, writing nothing) is listed as outdated with its reason and is not counted as waiting. Obsidian's own panels in the right sidebar stay, behind the assistant; which ones to keep is left for later.

**The whole text, for reading (built 2026-12-01).** The whole text opens in *Reading*: the raw LaTeX a converted manuscript keeps becomes what it stands for. The abstract's macros become a heading and a keywords line; a figure becomes its images, from the project's files, with its caption; a table becomes a table under its caption, and a note fenced in Pandoc's way (`::: {.note}`) is set as a note; `\par` becomes a paragraph break; a page break becomes nothing. A diagram drawn in TikZ shows its caption with its LaTeX folded beneath, since only a typeset output can draw it. Each citation becomes a mark with the number of the work it cites: works are numbered in the order they are first cited, and listed once each, at the end of the whole text, under References (decided by the user, 2026-12-01: a list after every chapter repeated the same works). An entry names the work in a few words, from the library's record, or from the bibliography entry where no record matches. It is not the school's citation style, which only the typeset outputs carry. A work without a record is marked. Clicking a mark shows the work and the page cited there, and from there opens the source at that page; a matched entry at the end opens the source. *Source text* is the manuscript as written. In either mode, a double-click opens the passage in its chapter, where writing happens and is recorded. Nothing is written (`manuscript.reading`; the rules are `packages/core/reading.ts` and `packages/core/notes.ts`). A manuscript kept in LaTeX has only its source text.

**The assistant's changes (decided by the user, 2026-12-01; built the same day).** The assistant may change any text file of the project: a chapter, manuscript.yaml, notes, the template's LaTeX, a bibliography. Nothing it writes reaches the project during its turn. Every write goes into the turn's change set, one proposal per turn (`turn` on its record), whose files are whole-file edits from the text each file had when the turn first wrote it; the agent's reads show its own changes. It writes through the client (`fs/write_text_file`), with Scholay's files tool, or with an edit tool of its own that names the files it writes. Such a tool that writes the file itself is followed: the file is kept as it was when the tool asks, and at the end of the turn what the agent left is taken into the change set and the file put back, unless someone changed it after the agent's last edit. An edit that names no file, a shell command that writes, and a protected path are refused. When the turn ends, the person reviews the set in the sidebar, or in versions, by file and by hunk, and accepts or rejects any part. Before deciding, the person may rewrite a hunk's added lines in place (`changes.revise`, added 2026-12-02): the set's text for that file is rebuilt, nothing reaches the project, it is refused while the turn runs and against a text other than the one reviewed, and the version it becomes records that it was edited before acceptance (`amendedVia`). What is accepted is written through the journal as a version, placed in the file as it stands now where the file changed since; what is left stays open. In scope apply, the set is accepted when the turn ends. A change held at the gate whose file is back as recorded is no longer waiting. Editors that let an agent write first and review afterwards (VS Code, Zed, Cursor) review by hunk the same way, but their files hold unreviewed text and their review state is easily lost; here the project holds only what was accepted, and the review is a record (`files.read`, `files.write`, `files.edit`, `changes.review`, `changes.revise`, `changes.accept`, `changes.reject`; rules in `packages/core/hunks.ts`). Tried with real agents on a copy (2026-12-01): Codex wrote with Scholay's files tool and manuscript_propose; Claude Code (`claude-agent-acp`) asked for its own Edit and Write, wrote the files itself, and both were taken into the change set and put back at the end of the turn. Cursor (`cursor-agent acp`, tried 2026-12-02) needs its kept login taken up once per start (`signIn` on its agent entry, `cursor_login`); it asks before each of Scholay's tools, titled `scholay-<tool>: <tool>`, and those asks are let through to Scholay's own policy. In its agent mode it wrote with manuscript_propose into the change set; its plan and ask modes write nothing, not even through Scholay's tools, so no asking mode is set for it, and an edit with its own tool, which does not ask first, is held at the gate.

**Project cards (built 2026-12-01).** Each project shows its kind (thesis, paper or analysis, chosen by its owner; a paper when not chosen), its name, its manuscript's title when that differs, and four numbers: when a version was last recorded, the works the manuscript cites, the data files registered and the versions, with open proposals beside them when there are any (`projects.cards`, `projects.setKind`).

---

## 5. The manuscript is Markdown

**Proposed:** chapters are written in Pandoc Markdown. LaTeX stays as the typesetting layer: the school's class and the template turn the Markdown into the PDF; the native exporter and Pandoc make the Word file.

Why:

- It is the only way the main writing happens in Obsidian's own editor, with outline, footnotes, word count and links, without a mirror (section 1, row 8).
- Pandoc's citation syntax carries a locator (`[@key, p. 22]`), and with a note style (GB/T 7714 note form, or the school's) it gives page-bottom footnotes, which the format requirements ask for.
- Language spans keep the source language: `[ສະຖາປັດຕະຍະກຳ]{lang=lo}` in place of the thesis's `\bttlaotext{…}`.
- What Markdown cannot say stays LaTeX, in a fenced raw block: TikZ figures, the thesis's few complex tables. One of the papers is already Pandoc output (`\tightlist`, `\hypertarget`), so the route is in use.

What it costs, for the existing thesis (196,000 characters in 11 files): 510 `\pagescite` and 89 `\cite` become citations; 696 `\bttlaotext` become language spans; 15 tables, 4 TikZ figures and 11 figures are converted or kept as raw blocks; the custom caption and note macros (`\bttfigurecaption`, `\btttablecaption`, `\bttnote`) become Pandoc attributes the template reads. The conversion is done once, at cutover, on a copy, and accepted only when the PDF and Word built from the Markdown match the last old build under the independent checks of `AGENTS.md`: note references and text, page restarts, fonts, line spacing, indentation, captions, headers and footers, page breaks, contents. Until then the thesis is written in the old app, as now.

The engine reads LaTeX chapters too (anchors, citations, versions), so an imported LaTeX paper can be opened before it is converted; but the editor, the citation tools and new projects are Markdown.

---

## 6. States: two marks, both a person's

The old slice carried 15 status fields. The new model has **two states in all, and only a person sets either:**

| Mark | Means | On | Set by | Void when |
| --- | --- | --- | --- | --- |
| **Checked** | "I compared this with the original and it is right." Who, when, against which text and file version. | A page's text, a slice, a translation, a description, a metadata field | A person, in the plugin. No operation in the catalogue lets an agent set it (G4). | The text or the file it was checked against changes |
| **Hidden** | "Leave this out of my lists." | A source in a scope, a slice | A person | Never; it is undone by the person |

Everything else is either **provenance**, a fact recorded once and never a judgment (which engine made this text, with which languages; who made this slice; where a metadata value came from), or **derived**, computed when shown and stored nowhere:

| Shown | Derived from |
| --- | --- |
| Unreadable text | The degenerate-text test of section 3a, run on the text |
| Out of date | A check whose text or file digest no longer matches |
| Ready to quote | A slice or page text with a check that is not out of date |
| Cited | The manuscript's citations |
| Machine translation, reviewed translation | The translation's provenance, and whether it is checked |

There is no field that says "citable", "quality", "stage" or "selected".

How the old fields map (the importer's table): `verification_status: checked`, `quote_exact: true`, `independent_human_review: true`, `translation_status: reviewed`, a description by a person → **checked**, kept with its date and, where known, who; `ingest_status: excluded`, `_excluded/` → **hidden**, listed in the report; `ocr_status`, `extraction_engine`, `extraction_confidence`, `translation_engine` → provenance of the text or translation; `rights_status` → a field of the source; `citability`, `quote_ready`, `quality`, `quality_tier`, `selected`, `source_text_quality`, `coverage_status`, `visual_status`, `description_status`, `ingest_status` (other values) → dropped, because they were machine-set or derived.

---

## 7. The writer's day, end to end

| Step | In Obsidian | Records made | Guarantee |
| --- | --- | --- | --- |
| Collect | Drop a PDF or a folder on Sources; or ask the assistant to fetch by DOI | Source, file, metadata with provenance | G2, G3 |
| Prepare | Text layers appear in the background; OCR in the chosen languages for scans; the source's sections and paragraphs are found; unreadable pages are marked; correct a page's text beside its image | Page text layers, corrections, checks | G3, G4 |
| Read and choose | Read by section and paragraph; check a paragraph against the page image; adjust a slice's bounds, or select a passage or a region of your own; add a note or a working translation | Slices made or pinned, checks | G2, G4 |
| Think | Notes in `notes/`, citing `[@key, p. n]` as in the chapters | Nothing beyond the file | G5 |
| Write | Write in a chapter; insert citations from scope | Adopted as a version at the next fixed point | G1, G6 |
| Revise with the assistant | Ask in the Assistant tab with a scope (read, propose, apply); review its proposal as a difference | Proposal, version, ledger | G6 |
| Take review | Enter a supervisor's comments against the text; mark each handled with the change that handled it | Comments with round and disposition | G1 |
| Check | Citation check, format check, evidence readiness of what is cited | Check records | G4, G7 |
| Deliver | Build PDF and Word; review layout per format; seal | Build, review records, release | G7 |

---

## 8. Existing data is imported, not inherited

The old folders are not adopted as new vaults. Each project is imported into a new folder with the skeleton of section 4, and the old folder is kept untouched as an archive (P2, P7). This is what lets the new design hold its guarantees from the first day instead of inheriting row 6 of section 1.

| Old | New |
| --- | --- |
| Library records and files | Sources and files, ids kept; metadata provenance taken from `bibliographic_field_reviews` where present |
| Source card audit structures | The source's audit history, kept verbatim, with absolute paths resolved through a map of old roots |
| `processing-batches/` in the old data folder | Kept, as evidence that the audit history cites |
| Machine page slices (about 29,000 in all) | Page text layers and page images of their file version, with engine; the engine then finds sections and paragraphs afresh. Degenerate OCR is not kept. |
| The remaining slices (about 2,000 in the thesis: photos, fieldwork photos, plans, multi-page passages) | Slices at the region or paragraph level, pinned, with `import` as their maker |
| 30 checked slices, 9 exact quotes, 29 reviewed translations, 124 described images, the 19 excluded | **Checked** or **hidden** (section 6), each listed in the import report by id |
| Copies in the papers | Collapsed into the one slice or page; the paper sees it through scope |
| Fieldwork tables, supervisor response tables, claim tables | Datasets; review rounds as comments |
| Manuscript history (`.scholay/changes`, `transactions`, `builds`) | Kept as it is, so the history shows unchanged |
| The 117 open thesis proposals | Not converted; the user decides before cutover |
| LaTeX chapters | Imported as LaTeX; converted to Markdown at cutover (section 5) |
| `_obsidian_graph/`, `obsidian_manuscript/`, `05_ai_agent_system/`, `06_app_layer/`, scripts, `tmp/` | Stay in the archive; not imported |

Every import ends with a report of counts compared against the old app (records, files, links by role, pages, slices, checks), and runs on copies until the user approves it for real data.

---

## 9. What this changes in the plan

| Plan | Change |
| --- | --- |
| 2.2 Sources | Pages are the physical ground; slices at four levels (section 3a), page as the fallback; found slices derived, made slices recorded, all in the library database (choice 1 settled). Review is the two marks of section 6. |
| 2.2 Review (and distillation 5.4) | The 1 to 5 readiness score is no longer shown; "ready to quote" (section 6) takes its place, derived in the same way from checks. |
| 2.3 Project | A fixed vault skeleton; a project folder is created by import, not adopted. Adapters go: the general model covers the thesis's tables (choice 3 changed). |
| 2.4 Manuscript | Markdown chapters; LaTeX chapters read for imported projects. |
| 2.5 Outputs | Templates kept once in the data folder, versioned. Candidates stay in the data folder; releases in the vault. |
| 3 Where data lives | No sources, pages or slices in a vault; no generated notes; caches only in the data folder or `.scholay/cache/`. |
| 7 Plugin | Citation insertion and hover in the editor; Sources shows pages and slices; no Markdown mirror. |
| 9 Existing data | Import into new folders; the old folders become archives. |
| 10 Milestones | R2 makes pages, finds sections and paragraphs, and records slices and the two marks; R3 includes Markdown chapters and the citation tools; R7's cutover includes the thesis conversion with its format checks. |

---

## 10. Decisions

| # | Decision | Status |
| --- | --- | --- |
| 1 | **Slices have levels: section, paragraph, page, region.** The page is the fallback where no finer structure is found or the text cannot be trusted. | Decided by the user, 2026-11-24 (replacing the earlier proposal that pages are not slices) |
| 2 | **The manuscript is Markdown**, with LaTeX as the typesetting layer; the thesis is converted at cutover and accepted only after the format checks. | Accepted, 2026-11-24 |
| 3 | **Import into new folders**, keeping the old folders as archives. | Accepted, 2026-11-24 |
| 4 | **A citation is source and page.** Slices on that page are found by the engine; the text need not name one. | Accepted, 2026-11-24 |
| 5 | **No project-specific adapter.** The thesis's tables become datasets and comments. | Accepted, 2026-11-24 |
| 6 | **States are as few as possible:** two marks, checked and hidden, both set only by a person; everything else is provenance or derived. | Decided by the user, 2026-11-24; the two marks are this design's reading of it |
| 7 | **Every source is read as a Markdown edition**, with figures cut out and cleaned as images of their own and page markers kept (section 3a, "The edition"). The text already read is its base; pages without text are recognised; it changes what is stored (2026-11-25) by adding the edition and its figures. | Decided by the user, 2026-11-30 |
| 9 | **Scholay has several shells over one engine:** the Obsidian plugin, and later Scholay's own app, a local web page (a companion to an agent chat such as Claude Code) and possibly a VS Code extension. The Obsidian plugin comes first and is where the style and the interaction are settled; the other shells follow it. So what a person is shown or asked is decided by the engine and the catalogue (an ask's wording, what groups together, what needs a person), never by one shell, and each shell only draws it. | Decided by the user, 2026-12-03 |
| 8 | **The workbench is three columns on Obsidian's own structure:** actions on the ribbon, entry points in the left sidebar's tab bar, pages as tabs in the main area, each with its outline and its works cited in columns of its own, the assistant alone in the right sidebar (section 4). Switching projects closes every tab; coming back to a project shows the tabs it had. | Decided by the user, 2026-12-01; the page's columns, 2026-12-03 |
| 10 | **The writing model** (`writing-model.md`): a project draws on four collections, manuscripts, literature, data and works; it may hold several manuscripts (a main one and companions anchored to its versions), each made of parts; a version is the project's; outputs are named by purpose, each purpose carrying its template; a delivery replaces the release and hangs on an occasion of the project's timeline; a project's genre is a profile file, not code; the main view is contents, works and progress for every genre. The library holds only published works. Where this design and `writing-model.md` differ about projects, manuscripts, outputs or releases, `writing-model.md` wins. | Decided by the user, 2026-12-04 |

When 3 and 5 are settled, the plan is rewritten to match, and R1 starts.

## 11. Verification status

| Layer | Status |
| --- | --- |
| Data | Counts in sections 1 and 3a measured read-only on 2026-11-24 by scripts over the project folders and the thesis's normalized PDFs. The structure measures in 3a are heuristic (blank lines, `#` headings, layout tags, one token over 30% of a page's words); no section or paragraph finder has been built or tried. |
| Manuscript | Commands counted over the files each entry inputs, comments removed. No conversion tried. |
| Source, engine, plugin, real-model execution, packaging | None. |
