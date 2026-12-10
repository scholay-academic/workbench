# The writing model: four collections, genres, purposes and deliveries

Status: **decided by the user, 2026-12-04,** with the six choices of section 14 taken as proposed. Drawn from a discussion with the user on 2026-12-03 and 12-04 about bringing the patent applications into Scholay and about reports. What the user said in that discussion is marked *(user)*; the rest was the proposal, accepted as a whole. Nothing here is built yet: the steps of section 13 are milestones R9 to R13 of `rewrite-architecture-plan.md`. Where this document and `workspace-design.md` differ about projects, manuscripts, outputs or releases, this document wins (decision 10 there).

## 1. The need

Scholay was built around one case: a thesis or a paper, written as one manuscript of ordered chapters, typeset with one template, built as PDF and Word, sealed as a release. Three things showed that this is too narrow.

- **Patents.** A set of patent applications (inventions and one design, filed and now in examination) lives in a separate vault (R8). An application has no single reading order: request, claims, description, drawings and abstract are separate parts, filed as separate documents. A design application is almost all pictures. After filing, the work is corrections and replies to the patent office, each tied to the filed text.
- **Reports.** A commissioned or business report answers someone else's question, and is often delivered as a full report, a one-page summary and a slide deck at once.
- **What a thesis really produces.** Over its life a thesis project hands out far more than the thesis: a proposal and its slides, group-meeting slides again and again, a mid-term report, a copy for the supervisor, a blind-review copy, a plagiarism-check copy, defence slides, a list of revisions, the final copies *(user: a thesis project will also carry the group-meeting slides of the matching version)*.

The same people write all of these *(user: those who write patents and those who write papers are the same group)*. What they share is one shape: **a claim, backed by evidence, put to a reviewer in a required form, through rounds of response.** What differs is the reviewer, what the claim is compared against, the kinds of evidence, and the form.

The current code assumes, in particular:

- one manuscript per project (`ProjectConfigSchema.manuscript`, singular, in `packages/engine/projects/config.ts`);
- the template on the manuscript (`ManuscriptFileSchema.template`, `.outputs.word`, `.outputs.templateVersion`);
- builds by format (`outputs.build` with PDF, Word, HTML or slides), layout reviewed per format, sealed into `releases/`;
- a library that holds everything: item forms include `manuscript`, `dataset` and `output`, origins include `own` and `generated`, link roles include `own`, `output` and `input` (`packages/core/records.ts`), carried over from the earlier app.

## 2. Use cases

### A thesis

| Occasion | Handed out | Received |
|---|---|---|
| Proposal | proposal report, proposal slides | the panel's comments |
| Group meeting, many times | slides, sometimes the current chapters | the supervisor's comments, things to do |
| Mid-term check | mid-term report, slides | comments |
| Supervisor's reading | the whole text, a review package | annotations |
| Plagiarism check, blind review | a check copy, a blind copy without the author | a check report, reviewers' comments |
| Pre-defence, defence | defence slides, the whole text | comments, required revisions |
| After the defence | the revised text, a list of revisions | — |
| Submission | final copies for the school and the library | a receipt |

The group-meeting slides are not generated from the thesis: they select, condense, and add what the thesis does not hold (what was done since the last meeting, where it is stuck, what to ask). They depend on the thesis as it stood that day.

### A patent application

Prior-art search (published patents and papers to avoid), the application's parts, the filed package (the five documents and their XML; for a design, the views and the brief description), the office's notices, corrections and replies with replacement pages, fees and deadlines. Once published, the application is itself prior art for the next one: the keyboard's seven applications stand in that relation to one another.

### A journal paper

Anonymised submission, cover letter, separate figures; reviewers' comments; the revised paper with changes marked and a response to reviewers; camera-ready. A paper drawn from a thesis chapter is its own project, linked to the thesis, as the user's two short papers already are.

### A report

Full report, one-page summary, slides; a client version and an internal version with the raw data.

## 3. The four collections

A project draws on four collections *(user: keep manuscripts, literature and data; add a collection of works)*.

| Collection | What it holds | The test |
|---|---|---|
| **Manuscripts** | What the person writes and has not published | Mine, still changing, and meant to be handed to someone |
| **Literature** | What has been published, by others or by the person | Public, fixed; cited or not |
| **Data** | Working files and the data the writing needs | Used in the writing, not handed out |
| **Works** | What is produced to be handed out: PDF, HTML, slides, packages, whatever made them | Handed out, or made to be |

*(user)* Literature is not only what a thesis cites: it shapes the writing and is read while writing. A patent's final text may cite nothing, yet the documents it must not resemble are publications and belong to literature. Whether a work is cited is not fixed; it may be waiting to be cited. Data is the miscellany: working files, and data the writing needs. Works matter little while writing and most at the end: they are where a delivery lives.

### 3.1 Literature is one library

There stays one library, shared by all projects. A project's literature is its selection from it (today's scope), each work with a role:

- **cited**: cited in a manuscript (set by the citation check, as now);
- **to cite**: chosen, not yet in the text;
- **consulted**: read, not cited (today's `background`);
- **prior art**: compared against, as a patent's documents to avoid;
- **own**: the person's own published work.

A patent document becomes an item form of its own, with application number, publication number, classification and publication date.

The library holds only published things. The items and roles that stand for manuscripts, data and outputs today (`manuscript`, `dataset`, `output`; `own`/`generated` origins; `own`, `output`, `input` roles) are moved to the collections they belong to, after a backup and a count against the project's records.

### 3.2 From works to literature

A delivery can be marked **published** (a paper appears; a patent application is published). Marking it makes a library item for the published work, the person as author, linked back to the project, the delivery and the manuscript version. The thesis may then cite its own paper; the next patent must avoid the last one. This is the one flow by which something leaves the person's own collections.

### 3.3 Notes

Notes, drafts and excerpts are written by the person but are not handed out: they are **data**. The line between manuscripts and data is whether it will be handed to someone (proposed; section 14).

### 3.4 Engineering and other large files

Data may be a file outside the vault, registered by path and digest, not copied: a patent vault's models, circuits and firmware, several gigabytes of them, stay where they are. *(Built in R15.)*

## 4. Manuscripts

### 4.1 Several manuscripts in a project

A project holds one or more manuscripts. Each has:

- a **role**: the main manuscript, or a companion (proposal report, group-meeting slides, response to reviewers, reply to an office action);
- a **kind**: Markdown, LaTeX, or a file (a PPTX made in PowerPoint, a set of design views), the last versioned by digest;
- for a companion, an **anchor**: the version of the main manuscript it was written against, and which passages, figures and numbers it took from it.

The anchor lets Scholay say that a companion is out of date ("slide 5 gives n = 312; the thesis now says 298"), and gives the change between two meetings as the difference between their anchors.

A companion is versioned like the main manuscript and fixed when it is delivered. What the person writes in any manuscript becomes a version at the next fixed point, as now; what the assistant writes goes into its turn's change set for review in every manuscript, companions included, since that is a guarantee (corrected 2026-12-04 in R9).

### 4.2 Parts

A manuscript is made of **parts**, each with a role. A genre says which parts there are, which are required, and whether they have a reading order.

- Thesis: abstracts, chapters, appendix, in order. "Read the whole text" exists.
- Invention or utility patent: request data, claims, description, drawings, abstract, abstract drawing. No reading order; no whole text.
- Design patent: views and a brief description.
- Report: body, data appendix, one-page summary.

Today's chapters are parts of a manuscript with a reading order; nothing in them changes.

### 4.3 Versions are the project's

A version records the state of all manuscripts of a project at once, not of one part or one manuscript. Rules that cross parts (every claim supported by the description; every reference numeral in a drawing) can only be checked on one consistent state.

### 4.4 Syntax

The main syntax stays Markdown: Pandoc's, with Scholay's own conventions, already in use (`workspace-design.md` section 5). This proposal names it **Scholay Markdown** and asks for one written specification, read by one parser in `packages/core/`:

| What | Written as |
|---|---|
| Citation with locator | `[@key, p. 22]` |
| Footnote | `^[…]` |
| Source language | `[…]{lang=lo}` |
| Table | a fenced `table` block (`packages/core/table-blocks.ts`) |
| Cross-reference | `@tbl:id`, `@fig:id` |
| What Markdown cannot say | a raw LaTeX block |
| Claims (new) | a fenced `claims` block, numbered, dependencies read by the engine |
| Reference numerals (new) | a marked numeral, checked against the drawings |
| Chart (new) | a fenced `chart` block (`table-and-chart-blocks.md`) |

Forms (a patent's request) are YAML data, not Markdown. Obsidian's own syntax (wikilinks, embeds, callouts) is kept out of manuscripts and allowed in notes. LaTeX and Word templates are a layer of a purpose (section 5), not something an author writes in.

## 5. Purposes

### 5.1 Outputs are named by purpose

*(user)* Outputs are labelled by what they are for, not by file type: in a thesis the PDF and the Word file are "PDF" and "editable copy" in the plain sense, not technical formats; a patent's outputs are "claims", "description", "internal review copy", "filing package".

A **purpose** is one declaration:

- its name, shown to the person;
- its source: which manuscript (the main one, or a companion), which parts, in which order;
- its treatment: remove the author, carry annotations, mark changes;
- its template, and its format or formats;
- its refresh policy (5.3);
- the checks it must pass, and whether its layout needs a person's review.

The format is a small mark beside the name. A purpose may give several files (a filing package).

Examples. Thesis: review copy (PDF), editable copy (Word), blind-review copy, group-meeting slides. Journal: anonymised submission, cover letter, camera-ready, response to reviewers. Patent: claims, description with drawings, internal review copy, filing package. Report: full report, one-page summary, slides, client and internal versions.

### 5.2 The template belongs to the purpose

The template moves from the manuscript to the purpose. A paper rejected by one journal and sent to another is a second purpose with a second template, not a copy of the manuscript. Templates stay versioned and installed once (`packages/engine/outputs/templates.ts`); a purpose names the version it uses, and changing it is a recorded change.

### 5.3 Refresh policy

- **Kept current**: rebuilt after each recorded version; normally one preview purpose (a thesis's whole PDF; a patent's claims beside the description).
- **On demand**: built when asked, normally before a delivery.

What has been delivered never changes (section 6).

### 5.4 Purposes of two versions

Some purposes take two versions as input: a list of revisions after review, a revised paper with changes marked, a patent's replacement pages and its table of amendments. They are one kind of purpose. The first patent rule they serve is that an amendment must not go beyond what was filed: the amended version compared with the filed one.

## 6. Deliveries and occasions

### 6.1 Delivery

A **delivery** is one handing-over: the purposes built from one version of the manuscripts, given to someone on an occasion, fixed at that moment. It replaces today's seal: sealing happens when a delivery is made. It records the occasion, the recipient or recipients (one blind-review copy to three experts is one delivery), the version, the purposes and their files, and later whether it was published (3.2).

### 6.2 Occasion

An **occasion** is a dated event of the project with a counterpart: a group meeting, a proposal defence, a submission, a filing, an office notice, a correction. It holds what was delivered, what came back (comments, required changes), deadlines and things to do. A comment received is anchored to the passage it concerns, with today's comment mechanism, so the next version can be checked against it. A genre declares the kinds of occasion it has. Fees are recorded, never paid by Scholay.

The occasions of a project are its timeline.

## 7. Genres

### 7.1 A genre is data

A project has a genre, chosen when it is created. A genre is a **profile file**, not code. It declares the manuscripts a project starts with and their parts, the default purposes and their templates, the literature roles in use, the kinds of occasion, and the checks of the genre.

The code holds one fixed set of building blocks: collections, manuscripts and parts, purposes, deliveries and occasions, checks in `packages/core/`. A new genre that needs only a profile, a template or a new check in `packages/core/` is added. A genre that needs a new building block is a design decision taken on its own. This keeps genres from becoming branches in code *(user's concern: types help the eye and the hand, but development may not converge)*.

A **general** profile declares nothing: every page works without a genre.

First profiles: thesis, paper, patent (invention, utility, design). A report uses the paper profile with its own templates until it proves to need more.

### 7.2 A project does not change genre

A chapter of a thesis sent to a journal becomes a new paper project derived from the thesis: it refers to the thesis's parts and literature, and keeps its own versions.

## 8. The project's main view

The main view is the same for every genre *(user: one way of looking at theses, reports and patents, or a type is needed after all)*. It is organised by where the project stands, not by the structure of its documents:

- **Contents**: the manuscripts and their parts, with words and changes not yet recorded. "Read the whole text" where the genre gives a reading order.
- **Works**: each purpose's latest output, marked when it is older than the text; the deliveries.
- **Progress**: the occasions, what is out, what came back, the next deadline.

The genre changes the names and the defaults in these three, never the frame. A patent's claims beside its description is a purpose with an HTML preview, not a special view. The Project page designed on 2026-12-01 (entry points in three groups with numbers) is reworked into these three.

## 9. Storage

Measured 2026-12-04: the thesis project is 2.6 GB, of which `releases/` is 435 MB (mostly four review packages of 2026-09-21) and `.scholay` 110 MB; the five other projects are under 100 MB each.

| | Size | Kept |
|---|---|---|
| Versions of the text | small | all, always; tracing back rests on them |
| Builds | large, can be made again | the latest per purpose; older ones are cleared |
| Deliveries | large | in full, always: what was handed over cannot be promised to build again byte for byte |

Every build records the digests of its inputs, the template version and the tools' versions. An old version whose recorded template and tools are still at hand is marked **can be rebuilt**; otherwise **text only**: its text is there, its layout not promised. Deliveries are stored by content, so a figure in four packages is kept once, and never both as a ZIP and unpacked.

## 10. Terms

| Concept | English | Chinese | Japanese |
|---|---|---|---|
| The state of the text at a moment | version | 版本 | 版 |
| One handing-over | delivery | 交付 | 提出 |
| What an output is for | purpose | 用途 | 用途 |
| Making an output | generate | 生成 | 生成 |
| Manuscripts / literature / data / works | manuscripts / literature / data / works | 稿件集 / 文献集 / 数据集 / 作品集 | 原稿 / 文献 / データ / 成果物 |

"Release", "build" and "seal" leave the interface. A release is like a delivery in GitHub's sense (a tag, its assets for each platform), but "publish" is wrong for a thesis sent to a supervisor or a patent filed with an office.

## 11. Against today's code

| Area | Today | Change | New |
|---|---|---|---|
| Genre | `projects.setKind`: a label | kind becomes a profile | profile schema and loader; thesis, paper, patent, general |
| Manuscripts | one per project; chapters in `manuscript.yaml`; one gate | `manuscripts[]` with role, kind, anchor; parts with roles and optional order; gate per manuscript; versions per project | file manuscripts by digest; Scholay Markdown specification; claims, numerals, chart blocks; a check for Obsidian syntax |
| Literature | one library; forms and roles mixing all four collections | the library holds published works only; roles cited, to cite, consulted, prior art, own; existing items moved, after a backup and a count | patent documents; published deliveries become items |
| Data | `datasets.*`, `analysis.*`, `notes.*`, `data/` | — | files outside the vault by path and digest |
| Works | builds by format; layout review per format; seal into `releases/`; `artefacts.deck` | builds by purpose; template and Word exporter on the purpose; review per purpose; latest build per purpose kept; `artefacts.deck` becomes a purpose | two-version purposes; deliveries with content-addressed storage and tool versions |
| Progress | comments anchored to text | — | occasions, deadlines, feedback anchored through comments |
| Main view | Project page in three groups; cards; whole text; chapter tabs | contents, works, progress; parts list; whole text only with a reading order | — |
| Throughout | — | operations take a manuscript or a purpose; `scholay-writing` and the other skills assume one manuscript | `profiles.*`, `manuscripts.*`, `purposes.*`, `deliveries.*`, `occasions.*`; a patent skill; translations of the terms |

## 12. Existing projects

Each of the six projects gets a profile from its present kind, its manuscript becomes the main manuscript, its template and Word exporter become its default purposes, and its `releases/` become deliveries. The migration changes no content: it is done on a copy first and checked file by file by digest, and the thesis's 435 MB of review packages are the test of storage by content. The real projects are migrated only after that check, with a backup, on the user's go-ahead.

## 13. Steps

1. **Model.** Profiles, several manuscripts, parts, purposes; the six projects migrated with nothing changed; the interface renamed only.
2. **Works.** Builds by purpose, the latest kept, deliveries and occasions.
3. **Literature.** Forms and roles cleaned, patent documents, published deliveries into the library.
4. **Main view.** Contents, works, progress.
5. **Patent.** The patent profile, tried on a copy with D01: the filed version as a delivery, the correction of 2026-11-30 as a second version and a delivery of replacement pages.

The changes now in the working tree (page columns, table blocks, outside-agent sessions) are settled and committed before step 1.

## 14. Choices

Decided by the user, 2026-12-04, as proposed.

1. **Versions are the project's** (4.3), not one manuscript's.
2. **Notes are data** (3.3): the line between manuscripts and data is whether it is handed out.
3. **"To cite"** is a role of literature: chosen and not yet in the text (3.1).
4. **Published deliveries** become library items only when the person confirms, not by themselves (3.2).
5. **Purposes** come from the profile, and the person may add their own ("one page for investors").
6. **A report** is the paper profile with its own templates, not a genre of its own (7.1).

## 15. Unchanged

The engine's guarantees stay as they are: every capability in the operation catalogue; multi-file writes through the journal; digest-checked replacement; no deletion without an undo token; builds only in the sandbox on staged copies of fixed inputs; layout accepted by a person, not by a build's success; one rule for which record a citation key stands for. Nothing in this model depends on which agent is connected.
