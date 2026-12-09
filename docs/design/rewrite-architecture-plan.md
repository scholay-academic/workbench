# Scholay rewrite: architecture and overall plan

Written 2026-11-24. Step two of the rewrite. Step one was a distillation of the rules the earlier application keeps, written by reading its source (called "the distillation" here; its rules P1 to P11 and section numbers are referred to as they stand there). The distillation, the measurements of R0 and the milestone notes that record what each milestone built and checked are kept with the project's own notes and are not published; where this plan relies on them, it says what they found.

This was written as a plan, before anything was built. Where it chose between options the choice was marked **Proposed** and collected in section 11, so each could be changed before work started.

Status, 2026-12-05: R0 to R15 are built (section 10), and cutover was taken on 2026-11-26. Each milestone's note records what it built and checked. Section 11 says where each proposed choice was built; sections 9 and 12 describe the time before building, each with a note of what has changed since.

Decided so far (2026-11-24):

- Obsidian first; the Electron app is not carried over.
- No Codex dependency. Scholay is the client of an agent that speaks the Agent Client Protocol (ACP), and the server of its own tools.
- A new repository, started empty beside the old one. The old one, `../scholay-desktop` at the tag `pre-rewrite`, is kept whole as a reference so that its content does not leak into the new work. Files are brought in later, one module at a time, when a milestone needs them.
- The library, the preparation of sources and the management of writing projects are part of the architecture from the start, not an add-on to an assistant.

Decided later the same day, from `workspace-design.md` ("the design"; its guarantees G1 to G8 and section numbers are referred to as they stand there). Where this plan and the design differ, the design wins:

- Slices have four levels, section, paragraph, page and region; the page is the fallback. Slices found by the engine are derived; slices a person acts on are records (design, 3a).
- Storage (2026-11-25): a source is kept as its original file and the text in use with its line boxes; page images, crops and previews are rendered on request and not stored; a made slice records its boxes on the PDF page (section 2.2).
- Two states in all, checked and hidden, both set only by a person (design, 6).
- The manuscript is Pandoc Markdown, with LaTeX as the typesetting layer (design, 5).
- A citation is source and page (design, 3a).
- Existing projects are imported into new folders with a fixed skeleton; the old folders stay as archives (design, 4, 8).
- No adapter knows one project's layout (design, 3).

---

## 1. The shape

```
 Obsidian window (one per project vault)        Agent (any ACP agent, a subprocess)
 ┌───────────────────────────────┐              ┌──────────────────────────────┐
 │ plugin: views, commands       │              │ model loop, its own sign-in  │
 │ host: pickers, Trash, confirm │              │ its own tools, if any        │
 └──────────────┬────────────────┘              └───────┬───────────────▲──────┘
      door 1    │ JSON-RPC, loopback socket      door 2 │ ACP           │ door 3
      operations│ + events + host requests    sessions, │ (stdio)       │ MCP tools
                ▼                              prompts  ▼               │ (stdio shim)
 ┌───────────────────────────────────────────────────────────────────────┴──────┐
 │ Engine: one process per data folder                                         │
 │                                                                              │
 │  Operation catalogue ── every capability defined once: name, schema,        │
 │                         class (query / edit / act), policy, host needs       │
 │                                                                              │
 │  Library ─▶ Sources ─▶ Project ─▶ Manuscript ─▶ Outputs        Assistant     │
 │  records    text,       scope,     proposals,    builds,       conversations,│
 │  files      OCR,        index,     versions,     checks,       jobs,         │
 │  tags       pages,      datasets,  citations,    releases      transcript,   │
 │  notes      slices,     comments   template                    ledger        │
 │             checks                                                           │
 │                                                                              │
 │  Kernel: path safety · digests · atomic writes · transaction journal ·      │
 │          background tasks · events · store                                   │
 └──────────────────────────────────────────────────────────────────────────────┘
        │ files                              │ database                │ tools
   project vaults, library folder      relations, jobs, indexes   LaTeX, Python,
                                                                  Poppler, Tesseract
```

Three statements carry the design:

1. **One catalogue, three doors.** A capability is written once in the engine. The plugin reaches it by name (door 1). An agent reaches the part of it the policy allows, as tools (door 3). The engine drives the agent (door 2). No capability exists for one door only. Before, the engine had about 160 operations and the assistant had fourteen tools written separately (distillation, section 10).
2. **Scholay's guarantees do not depend on the agent.** Every rule is enforced where the engine can see it: in its own operations and in the files' digests. Nothing relies on an agent's sandbox, settings or good manners.
3. **The backbone is the research chain, not the chat.** Library, sources, project, manuscript and outputs form one chain of records. The assistant is one more user of that chain, with a policy.

Rules P1 to P11 stand. Two are reworded and one is added:

| # | Rule |
| --- | --- |
| P4 | The formal manuscript changes only through a recorded version. A change that arrives any other way is detected and held at a gate until it is adopted as a version or undone (section 6.3). |
| P10 | Credentials and the shell stay behind the engine. An agent's sign-in is the agent's; Scholay never reads it. |
| P12 (new) | **Agent-neutral.** No operation, record or message depends on which agent is connected. What one agent cannot do is reported as that agent's limit, not worked around in the domain. |

---

## 2. The research chain

This is the part the product is for. Each link is a module with its own records, and each record points back along the chain.

```
file ─▶ record ─▶ page ─▶ text ─▶ slice ─▶ check ─▶ in scope ─▶ cited by source and page ─▶ in a version ─▶ in a build
      Library     Sources  Sources Sources  Sources   Project     Manuscript                  Manuscript      Outputs
```

### 2.1 Library

Kept as distilled (section 4): one library, a record with its files, identity by content digest and DOI, in-place registration, tags library-wide, notes per file, page and version, removal that never deletes a file, undo.

Changes:

- **A reference without a file is a record.** A work cited from a `.bib` entry or a reference list can be a metadata-only record. This closes the open question of 2026-10-07 and lets the citation check name every cited work. **Proposed.**
- **Metadata has provenance.** Each field knows whether it came from the file, an online catalogue, the `.bib` entry or the user. The user's value wins (P9).
- **Intake is one operation for every door.** Import a file, register in place, import a batch and fetch by DOI are the same intake with different sources, so the assistant can do it under policy (gap W4 of the writing audit of 2026-11-11).

### 2.2 Sources: preparing a work for use

Today this is the thinnest link: the app extracts a text layer and can run one fixed OCR, and everything after that happens in one project's own pipeline (distillation, 4.5, 5.4, 13). The rewrite makes it a module of its own, the same for every project.

**Pages.** A page of a file version is the physical ground every slice and citation stands on: its image, rendered from the PDF on request and never stored, for the Sources view and as a tool result, so a page can be compared with its text by a person or by the assistant; and its text layers, each line with its box on the page.

**What is stored (decided 2026-11-25).** A source is kept as two things: its original file, once, as it came, and the text in use for each page with its line boxes (the overlay). Everything else is rendered or derived on request and not stored: page images, crops of regions, previews of images. A quotation is found again by the PDF, a page number and a box. An OCR run whose every page a later run or a correction has replaced is removed; text that is unreadable is not kept, only why.

**The edition (decided 2026-11-30; design, 3a).** Beside the original and its text layers, each PDF has an edition: one Markdown file with page markers, headings, paragraphs and footnotes, and its figures as cleaned images with captions. It is derived from the text in use, a layout model's regions and Tesseract for pages without text (and every page of a PDF whose own text is garbled), and kept in the library folder (`text/<version>/edition.json` names the current edition's folder). Building it is a background task, queued when a file has been read; the whole library is built on request.

**Text layers.** A page has up to three layers of text, each kept with how it was made (provenance, not a state):

| Layer | Made by | Kept with |
| --- | --- | --- |
| `extracted` | The PDF's own text layer, read locally | file version |
| `ocr` | A recogniser | recogniser, languages, layout blocks where the recogniser gives them, file version |
| `corrected` | A person's or an assistant's correction | what it corrects, who, when |

The layer in use is the best one present (`corrected`, then `ocr`, then `extracted`), page by page, and every layer keeps every original page. Search and reading use the layer in use and can say which it was.

- **OCR languages are chosen per source**, from what is installed. Lao and Thai are expected among the sources. The recogniser is a port: Tesseract first, a layout recogniser that gives typed blocks with boxes later, without touching the rest.
- **Unreadable text is detected and not kept.** Text that is degenerate (one token or line repeated over most of the page), nearly empty, or a text layer whose Lao marks have come loose from their letters is not stored; the layer records only why, and the page falls back to its image until it is recognised again. A quarter of the old OCR is of this kind (design, 3a).
- **A page's layout is rebuilt from its lines** before the finder reads it: pieces on one baseline are joined in left-to-right order, marks set as lines of their own go back into their line, columns are found by margins the lines to their left do not cross, and running heads, feet and margin page numbers are set aside. The rebuild has a version; a new version reads the text again (R2).

**Slices.** A slice is a unit of a source's content at one of four levels (design, 3a): **section** (nesting, may span pages), **paragraph** (may cross a page break), **page** (the fallback) and **region** (a rectangle of a page image). Every slice records its first and last page and its place on them, so it is always citable by source and page and always opens on its page image.

- **Found slices are derived.** The engine divides each text version into sections and paragraphs, from PDF bookmarks, OCR layout blocks, headings and paragraph marks in the text, and regions from typed image, table and caption blocks. Where it finds nothing finer, or the text is unreadable, the page is the slice. This division is an index: rebuilt when the text changes, stored as no fact. The finder is a port with its own tests on real pages, so a better one can replace it.
- **Made slices are records.** A slice becomes a record when a person acts on it: checks it, notes it, translates it, adjusts its bounds, hides it, or makes one of their own. An assistant can make slices too, recorded as made by the assistant with its job. A record is pinned to the text and file version it was made on; when either changes it says so and is offered for re-matching, never moved silently (G3).
- **Slices belong to the source, in the library, not to a project.** Any project that draws the work sees them through its scope. This removes per-project copies, borrowing and its failure when the lending project moves (distillation, 5.5 and the last gap of 13).
- **A project keeps what is its own:** which works are in scope and in what role, comments, and its manuscript, whose citations say where each source and page is used.

**Review: two marks.** The 15 status fields of the old slice cards and the 1 to 5 readiness score give way to two marks, both set only by a person (design, 6):

- **Checked:** compared with the original and right. Who, when, against which text and file version; void when either changes. On a page's text, a slice, a translation, a description or a metadata field. The assistant can prepare a check for a person to confirm; it cannot record one (P8, G4).
- **Hidden:** left out of the person's lists. On a source in a scope or on a slice.

Everything else is provenance or derived when shown: unreadable, out of date, ready to quote (checked and not out of date), cited.

**Background tasks.** Extraction, OCR, rendering and index refresh are engine tasks with their own small state machine (`queued → running → done | failed | cancelled`), keyed by file version and parameters, never run twice for the same input, resumable after a restart. They are not assistant jobs and do not make a project busy.

### 2.3 Project

A project is a folder, and in Obsidian a vault. Kept as distilled (section 5): relocation, hiding, confirmed deletion, path safety, frozen dataset versions, the busy rule.

Changes:

- **Every project has the same skeleton** (design, 4): `manuscript/` (chapters and `manuscript.yaml`), `notes/`, `figures/`, `data/`, `releases/`, `scholay.project.json` and `.scholay/`. A project is created by Scholay or by import (section 9); an existing folder is not adopted. There is no unmanaged mode and no detected configuration.
- **The vault stays the size of the writing** (G8). Sources, pages and slices are in the library, not the vault; no note is generated in a vault; caches live in the engine's data folder or `.scholay/cache/`.
- **The project knows how far it is.** Derived, not declared: words of accepted body text per chapter, figures and tables, citations, works cited against works in scope, how many cited pages are ready to quote, open comments, the last build per format and whether the text has changed since. This is the Overview, and one query for the assistant (audit gap W5).
- **No adapter knows one project's layout.** What the thesis's six-layer adapter supplied becomes general objects: its fieldwork and case tables are datasets, its supervisor response tables are comments with a round and a disposition, its earlier drafts are imported versions. The old configuration module depended on the six-layer layout (found in R0); it is therefore not carried over at all.
- **Comments are a record of their own:** a remark on a place in the text or on an object, by the writer, a supervisor or an assistant, with an optional review round and disposition (the change that handled it). Kept in `.scholay/comments`.

### 2.4 Manuscript

Kept as distilled (section 6): anchors, proposals against exact digests, the accept transaction with its journal and recovery, history derived from records, the citation rule, matching, check and map, template inspection, the format policy, imported drafts.

Changes:

- **Chapters are Pandoc Markdown** (design, 5), one file per chapter in the order `manuscript.yaml` gives. Citations are `[@key, p. 22]`; a CSL note style gives page-bottom footnotes; source languages are spans (`[…]{lang=lo}`); what Markdown cannot say (TikZ, complex tables) is a raw LaTeX block. Anchors, proposals and versions work on Markdown as they did on LaTeX.
- **LaTeX chapters are still read** (anchors, citations, versions), so an imported LaTeX project can be opened, built and checked before it is converted. New projects, the editor tools and the citation tools are Markdown.
- **The thesis is converted once, at cutover,** on a copy, and accepted only when PDF and Word built from the Markdown pass the independent format checks of `AGENTS.md` against the last old build (R7).
- **Citations resolve to pages.** The engine resolves each citation to its source, its page and the slices on that page, and matches a quotation in the text against them. The text never has to name a slice.
- The gate of section 6.3; a metadata-only record can be a match (2.1); a job's ledger links each version to the turn that made it (section 5.4).

### 2.5 Outputs

Kept as distilled (section 7): fixed inputs by digest, staging outside the project, the sandboxed compile, Word from the native thesis exporter or Pandoc, HTML and slides, format checks, candidates, isolated analysis, artefacts.

Changes:

- **A build's review is three records, not one text field:** built; structurally checked (the automatic checks); layout reviewed by a person, per format. This is the audit's gap W7, and it is what sealing reads.
- **Markdown goes to PDF through Pandoc and the school's LaTeX class,** and to Word through the native exporter or Pandoc with a reference document. LaTeX chapters of an imported project build as before.
- **Templates are kept once,** in Scholay's data folder, versioned: the LaTeX class, the Word reference, the CSL style. `manuscript.yaml` names them, so a template change is a recorded change and two projects can share one.
- **A figure from an analysis can be taken into the manuscript** by a proposal that adds the file and its reference together (gap W3).
- **Sealing stays an engine operation** that needs the person's layout review on record. The interface shows no status, as decided on 2026-10-13. The assistant may seal only with a confirmation in the conversation. **Proposed.**
- **Candidates stay in the data folder; releases go to the vault's `releases/`,** protected.
- The native Word exporter is carried over as it is, as a tool a template can name. **Proposed.**
- **Independent checks** (roadmap D3): `outputs.formatReport` measures one PDF or Word output from the file itself, `outputs.compare` compares two fact by fact, and `outputs.measurable` lists the outputs whose files are kept. Their rules are in `packages/core/output-facts.ts`, their reading in `packages/engine/outputs/inspect.ts`: the file is staged and read by Poppler and LibreOffice in the sandbox, with the project unreadable. They say what was measured and what was not, and give no verdict; the layout stays a person's review. An assistant names files in the project only, resolved through links.

---

## 3. Where data lives

One rule: **files hold content, the database holds relations, and an index is always rebuildable.**

| Place | Holds | Kind |
| --- | --- | --- |
| **Project vault** | The skeleton of section 2.3: chapters, `manuscript.yaml`, notes, figures, the writer's data, releases; `scholay.project.json`; `.scholay/` with changes, transactions, anchors, comments, builds, checks, analyses, frozen datasets (the manuscript record formats unchanged from today, so history carries over) | Content, authoritative |
| **Library folder** `~/Documents/Scholay/Library/` | Per record and file: the original, as it came; `text/<version>/<layer>.jsonl`, one line per page, with each line's box on the page | Content, authoritative (text layers can be read again from the original) |
| **Database** (SQLite, in the engine's data folder) | Records and their metadata with provenance, files, links with roles (scope), tags, note index, made slices, checks and hidden marks, projects, conversations, jobs, the tool ledger, settings | Relations, authoritative, snapshotted before every schema change |
| **Indexes** (same database, separate tables) | Text search, found slices (sections, paragraphs, regions), citation index, file index | Rebuildable from the folders and the authoritative tables |
| **Templates** (data folder) | LaTeX classes, Word references, CSL styles, each versioned | Content, authoritative |
| **Transcripts** (data folder, one append-only file per conversation) | The stream of each turn as Scholay received it | Authoritative for what was shown; never in a project folder, so it cannot reach version control |
| **Tools** (data folder) | Python, LaTeX, Pandoc, OCR data, the exporter's environment | Reinstallable |

No sources, pages or slices are kept in a vault, and no note is generated there (G2, G8). There is no CSV index of sources or slices; a CSV is only a dataset the writer owns, or an export.

Not taken: making every library record or slice a file as well. It would make the library readable without Scholay, at the cost of multi-file transactions for every tag, scope and check, and of a file per paragraph. The library's originals and text layers are files and readable without Scholay (G5); records, slices and marks are rows because they are relations onto them.

---

## 4. The engine and its three doors

### 4.1 Kernel

Small, pure where it can be, and the first thing built: path safety on real paths; SHA-256 digests; exclusive create and digest-checked atomic replace; **one transaction journal for every multi-file write** (the manuscript accept of today, generalised to tag merges, slice and check batches and imports); background tasks; an event bus; the store with numbered migrations and a snapshot before each.

### 4.2 The operation catalogue

Each operation is declared once:

```
name        manuscript.propose
class       edit                      query | edit | act
input       schema                    one schema, used by all doors
output      schema
effects     [proposal]                what kind of record it can create or change
policy      agent: free               free | confirm | never  (section 5.3)
host        []                        which host functions it may ask for
busy        blocks: no, blocked: no   its relation to the project's busy rule
```

From the declarations come: the method table of door 1, the tool list of door 3 with its JSON schemas, the policy check, the ledger entry, and the reference documentation. An operation that is not in the catalogue cannot be reached from anywhere.

### 4.3 Door 1: the interface

JSON-RPC 2.0, one message per line, over a loopback socket guarded by a token from the lock file, as the engine process works today. Methods are catalogue names. Events are notifications. What needs the interface (a file picker, a confirmation, the Trash, opening a file) is a request from the engine to the client that made the call, answered by the plugin's host. Capabilities are exchanged at connection, so a host that lacks one (a command line later) is told apart from one that has it.

This is the same message style as ACP and MCP, on purpose: one framing, one way of declaring capabilities, across all three doors.

As built (2026-12-09), door 1 has a second listener, the served door (`packages/engine/doors/served/`, `scholay serve`): HTTP and WebSocket on `127.0.0.1`, opened by `engine.serve` or the engine's `--serve` option, for a shell in a browser or a webview and for a script. It is not a second engine: its messages go to door 1's dispatcher, so its operations, events and host requests are door 1's, one JSON-RPC message per WebSocket frame, or one request per HTTP `POST /rpc` (no events or host requests there). Its own session token, fresh at each start, is in `serve.json` in the data folder (mode 0600) and is given in a header or a WebSocket subprotocol, never in an address and never in a cookie (a browser sends a cookie for `127.0.0.1` to every port there); the cookie set when a person gives the token to `/session` holds a page key of its own that opens the static files only, and the sign-in page leaves the token in the page's session storage for the panel to give; a request from another site (Origin) or under another host name (Host) is refused. It may serve a built panel's static files behind the same token, from a folder that is not and does not hold the data folder, the library or a project. Origins it is told to take (a webview's) reach the WebSocket and, with CORS, `POST /rpc`. It never takes an agent's token: the tool shim stays on door 1. While it listens the engine does not stop for idleness. The client side, with a transport for the socket and one for a WebSocket, is `packages/protocol` (its README states the wire format, the host requests, the events and the error codes). Checked so far: contract tests over WebSocket and HTTP (`tests/doors/served.test.ts`) on macOS and on Linux, and the built engine with Node clients; not yet a real browser, a webview origin or the sign-in page in a browser.

### 4.4 Door 2: the agent

The engine is an ACP client. It starts the configured agent as a subprocess, one connection per agent, a session per conversation.

| Step | What the engine does |
| --- | --- |
| Connect | `initialize`, with a time limit, since an agent whose sign-in is broken may never answer; its error output is shown. Record the agent's capabilities (`loadSession`, `sessionCapabilities`, `promptCapabilities`, `mcpCapabilities`) and `authMethods` |
| Sign in | Only what the agent advertises: `authenticate`, or its terminal method started by the user. Scholay stores nothing |
| Session | `session/new` with `cwd` = the project root and `mcpServers` = Scholay's tools for this conversation |
| Model and mode | Shown from the agent's `configOptions` (`model`, `thought_level`, `mode`) and set with `session/set_config_option`. ACP reports the options only when a session opens; so that a model can be chosen before a conversation's first turn, the engine opens an empty `session/new` with no tools in `<data folder>/agent-probe`, at most once a day or when the person checks the agent again. That session stays, empty, in the agent's own history. A choice made before the conversation's session exists is kept and set when the session opens. Where the agent has a mode in which writes ask for permission (Codex's `read-only`), Scholay sets it for the project. Scholay has no model list of its own and no "Auto". Built in R4; the choice before the first turn, 2026-12-05. |
| Turn | `session/prompt` with text, `resource_link`s to project files, and images where `promptCapabilities.image` allows |
| Stream | `session/update`: message chunks, tool calls, plan, mode and config changes. Written to the transcript as received, then shown |
| Permission | `session/request_permission` answered by policy (section 5.3), or by the user in the conversation |
| Files | `fs/read_text_file` answered inside the project; `fs/write_text_file` answered for ordinary files and refused, with a pointer to `manuscript.propose`, for manuscript sources and protected paths. Terminals are not offered |
| End | The `stopReason` of the prompt response ends the job |
| Stop | `session/cancel` |

### 4.5 Door 3: the tools

The agent gets Scholay's tools as an MCP server named in `session/new`. Every agent must support MCP over stdio, so the server is a small program the agent starts, which does nothing but connect back to the engine with a token bound to one conversation and forward calls. It holds no data and opens no database. This replaces the second process with its own store (distillation, section 9, rows 9 and 10).

Tools are grouped by the chain, not listed one per operation: about twenty tools, each with a few actions. First cut, with policy:

| Tool | Actions | Policy |
| --- | --- | --- |
| `project` | state, progress, files (one directory page), read file | free |
| `library` | search records, one record, tags | free |
| `library_intake` | add a file, register in place, fetch by DOI, set metadata, assign tags | free, with undo; a download from the network confirms. As built: fetch by DOI, and files that lie in the project's own folder (`library.importProjectFiles`, 2026-12-03); both confirm. A record for a cited work comes from `citations.add_records` |
| `scope` | list, add | free |
| `scope_change` | set role from the citation check, remove from project | confirm |
| `sources` | search text, outline, read pages, page image, slices, the slices a citation resolves to | free |
| `sources_prepare` | run OCR with languages, propose corrected text, make or adjust slices, prepare a check for a person | free; recorded as made by the assistant |
| `research_index` | query, groups, one object | free |
| `datasets` | versions, rows (a version is a frozen CSV or, since 2026-12-03, a web address with the version read) | free |
| `manuscript` | overview, chapter with anchors, a file at a version, history, proposals | free |
| `manuscript_propose` | propose, preview | free |
| `manuscript_accept` | accept, discard | by the turn's scope (section 5.3) |
| `citations` | check, map | free |
| `template` | inspect | free |
| `comment` | list, add to an object or an anchor | free |
| `outputs` | builds, log | free |
| `build` | build formats, stop | free: it makes candidates only |
| `seal` | seal a candidate | confirm |
| `analysis` | run isolated analysis, run a named check | free |
| `artefacts` | create artefacts, create a deck | free |
| `catalogues` | Scholay's online catalogues | free |
| `guide` | read a skill, a domain guide or the format policy | free |

Never given to an agent: deleting records or projects, the Trash, recording a check or a hidden mark, relocating, importing or migrating a project, archiving materials, installing tools, settings.

Left to the interface for now, and opened later if a use appears: tag administration (rename, merge, delete), notes on a file, selecting a dataset version, saved prompts, installing guides, BibTeX export.

**Skills are Scholay's, not the agent's.** A skill is not a protocol idea and each agent treats instruction files differently. The entry instructions of a turn go in as text; the rest is read through `guide` when the agent wants it. The `SKILL.md` format stays as the file format.

---

## 5. The assistant

### 5.1 Conversations, jobs, transcript

Kept as distilled (8.1): a conversation belongs to a project; one job at a time per project; the states `queued → starting → running → completed | failed | interrupted` and `uncertain`; nothing is ever sent twice on its own.

Changes forced by the protocol (distillation, 9.1):

- **Scholay keeps the transcript.** The stream is written as it arrives. A conversation therefore survives a change of agent and a restart, and is shown from Scholay's copy. When the agent supports `session/load` or `session/resume`, its own context is restored as well (Codex does both, tried in R0); when it does not, the conversation continues in a new session and the interface says that the agent starts without memory of it. **Proposed.**
- **Uncertain jobs are settled from Scholay's records.** A job is uncertain when the connection is lost before the prompt's response. What it did to Scholay's data is in the ledger (5.4); what it did to files is found by the gate (6.3). The user ends it after seeing both.
- **No steering.** A message written while a turn runs is held and sent when the turn ends; Stop cancels. **Proposed.**

### 5.2 What a turn carries

As distilled (8.2), with one structural change: the **scope of a turn** is a field, not prose. It is one of `read` (audit, review, questions), `propose` (suggest changes, apply none), `apply` (the user asked for the change) or, since 2026-12-08 and only where the person allowed it for the project, `full` (nothing more is asked; `full-access-scope.md`). The task template sets a default and the user can change it per turn. This is the audit's gap W6.

### 5.3 Policy

One function decides every agent tool call: `(operation, turn scope, project) → allow | ask the user | refuse`.

- `free` operations are allowed in every scope, except that anything of class `edit` or `act` beyond comments and proposals is refused in `read`.
- `manuscript_accept` is allowed in `apply`, asks in `propose`, and is refused in `read`.
- `confirm` operations ask the user in the conversation, naming what will change.
- `never` operations are not in the tool list at all.
- A permission request from the agent for its **own** tools (a shell command, a file edit of its own) is put to the person in the conversation by default (`full-access-scope.md`, 3.5; until 2026-12-08 it was refused without a word): allowed once, allowed for the rest of the turn, or declined; unanswered, it is a no. An edit that names a protected file is refused without an ask. The agent's own tools run without an ask only in a job of scope `full`, which the user allows per project, knowing the gate still applies.
- This only bites when the agent asks. R0 showed Codex asking for nothing in its default mode and for every write and every tool call in `read-only`. So the policy sets the asking mode where an agent has one, allows Scholay's own tools when they are asked about, and relies on the gate where an agent has no such mode.

### 5.4 The ledger

Every tool call an agent makes is recorded with the job: the operation, its input digest, the records it created or changed (proposal, version, slice, comment, build, record, link), and the result. A job's ledger is the answer to "what did this turn do", which today needs an investigation (audit gap W2), and it is how an uncertain job is settled.

### 5.5 What Scholay can and cannot promise about an agent

Research protection (distillation, 8.4) was a promise about Codex's sandbox. It becomes three promises Scholay can keep and one it says it cannot:

1. A recorded change happens only through a Scholay operation, under the policy.
2. Any other change to a manuscript source, a protected path or a library file is detected by digest and held at the gate.
3. A build, a seal and an acceptance never include a change that passed neither 1 nor the gate.
4. Not promised: that the agent did not read, run or send something on its own. That depends on the agent's own settings. For an agent that reports its mode in `configOptions`, Scholay reads and sets it, and shows it. For any other it shows the settings it recommends and says plainly that it cannot verify them. An agent also brings its own memory and instructions from outside the project, which Scholay does not see.

---

## 6. Enforcement without a sandbox

### 6.1 What is watched

Manuscript sources (the chapters `manuscript.yaml` lists, and for an imported LaTeX project the entry and everything it inputs), `manuscript.yaml`, protected paths (`releases/` among them), `scholay.project.json`, the `.scholay/` records, and the library's originals and text layers. Each has a last known digest from a recorded operation. For manuscript sources the engine also keeps the text of the last recorded state, by digest, under `.scholay/`, so an outside edit can be shown as a difference and undone; today a file no version has touched is known by its digest only. For the other watched files only the digest is kept.

### 6.2 When it is checked

At the start and the end of every turn; before an acceptance, a build and a seal; when the file watcher reports a change; when a project is opened.

### 6.3 The gate

A watched file whose digest no recorded operation produced is an **outside edit**.

- **Made while no job runs in the project, in a manuscript source:** it is the user's own writing in Obsidian. It is collected and adopted as one version, recorded as made by hand, when a fixed text is next needed (a turn starts, a build starts, a proposal is accepted) or when the user asks. No prompt. **Proposed.**
- **Made while a job runs, or in a protected path at any time:** held. Acceptances, builds and seals for that project are refused, and the user chooses between *Keep as a version* (recorded as an outside edit made during that job) and *Undo* (the file is put back from the last recorded text; the outside text is saved beside the records first, so nothing is lost). The choice is shown with the difference. For a protected path there is no stored text: the change is reported, the project stays held, and putting the file back is the user's to do.
- **In the library's originals:** the record is marked changed, its text layers, made slices and checks of the old version stay with the old version and say so, and nothing is re-derived silently.

Attribution by time is a heuristic and is recorded as such. It never decides whether a change is detected, only who is asked.

---

## 7. The Obsidian plugin

The arrangement settled on 2026-11-16 stands: Projects in the left sidebar; the Assistant as the first, pinned tab of the editor area; Overview, Manuscript, Output, Sources and Library as tabs of the right sidebar; one vault per project and one engine for all windows; style from RSSD, native elements and theme variables.

Changes:

- **No React.** The chat was the desktop app's React conversation, embedded, and it rendered Codex's items. It is rebuilt on Obsidian's own elements against ACP's updates, with Obsidian's Markdown renderer for messages and a small diff view for proposals. The plugin then has one way of building views and no Tailwind or Radix scoping. **Proposed.**
- **Writing happens in Obsidian's own Markdown editor,** with its outline, footnotes, word count and links. There is no Markdown mirror of the manuscript. A `.tex` view (CodeMirror, LaTeX mode) is registered only to read and edit an imported LaTeX project before conversion; a protected file opens read-only. Saving is an ordinary save; versions come from the gate (6.3), so there is no "Save as a new version" button.
- **Citation in the editor:** typing `[@` offers the sources in scope and their pages; a citation shows source, page image and text on hover; a citation that does not resolve is marked.
- **Sources gets the work it lacked:** for one source, its outline of sections, its paragraphs and regions, each page as image and text side by side, unreadable pages marked, OCR with a language choice, correcting text beside the image, adjusting or drawing a slice, and the two marks.
- **Versions, Assistant, Output and Overview** as in the design, section 4.
- **Settings:** agents (name, command, arguments, the recommended settings note), the research sign-in, tools, guides, language following Obsidian.

The plugin holds no rule. It calls catalogue operations and answers host requests. A second interface later (a command line, another editor) is another client of door 1.

**One exception, and not a precedent (2026-12-09, roadmap C1 and O1).** A plugin installed from a release's `main.js`, `manifest.json` and `styles.css` alone has no engine, so there is no engine to ask. For that case only, the plugin itself downloads the engine bundle of its own version from its release, after the person chooses Download in a dialog naming the file, size, address, folder and digest; checks the SHA-256 built into `main.js` before writing; unpacks only the bundle's own names into its own folder; and keeps the earlier engine in `.engine-previous` (`apps/obsidian/engine-bundle.ts`, `engine-download.ts`). Nothing else may be done by the plugin without an engine operation: once an engine answers, everything goes through the catalogue. Obsidian's developer policies forbid a plugin installing its dependencies, so this may have to go before the plugin is listed (the plugin repository's ROADMAP, O1 and O4).

---

## 8. Repository

As planned on 2026-11-24 the source had five top-level folders: `core` for the pure rules, `engine` for the kernel, store and modules, `doors` for the three doors, `obsidian` for the plugin, and `resources`. `core` began empty, and a module of the earlier code base was brought in only when its milestone started, with its tests.

As it is now (since 2026-12-09) the same parts are laid out as packages, so that another shell can build against the engine's protocol without the plugin:

```
packages/
  core/          pure rules, no I/O: identity, classify, anchors, changes, history, citations,
                 segmentation, marks, tag names, search key, policy, the platform rules
  engine/        the engine process (main.ts, engine.ts)
    kernel/      paths, digests, atomic writes, the journal, tasks, events, undo, the platform layer
    store/       the database and its numbered migrations
    library/ sources/ projects/ manuscript/ outputs/ patent/ assistant/ research/ guides/ tools/
                 the modules of section 2 and the assistant of section 5
    catalogue.ts the shape of an operation (section 4.2)
    operations/  the catalogue: every operation, by area
    doors/
      rpc/       door 1: socket server, lock, host requests
      acp/       door 2: the ACP client connection (sessions, transcript and jobs are in assistant/)
      mcp/       door 3: the stdio shim
  protocol/      what a shell needs to talk to door 1: the wire format (wire.ts), the protocol's version
                 (version.ts) and a client over the socket or a WebSocket; a package of its own (its README)
apps/
  obsidian/      the plugin
  cli/           the command `scholay`
integrations/
  claude-code/   the Claude Code plugin for an outside session (outside-agent-sessions.md)
profiles/        the genre profiles: thesis, paper, patent, general
templates/       the versioned paper and patent templates
resources/       what an assistant reads: Scholay's entry skills
tools/           the Word exporter, the layout model's runner, the pinned Python package lists
locales/         zh.json, ja.json
scripts/         build, install and command-line helpers
tests/           the tests, by area, with door contract tests in tests/doors/
docs/design/     this plan and the other design documents
```

**The platform layer.** What differs by operating system is said in one place: `packages/core/platform.ts` holds it as rules with no I/O (the data folder, the folders that hold command-line programs, what a program's file is called, how a missing program is installed), worked out from the system, the home folder and the environment, so each system's answer can be tested on any other; `packages/engine/kernel/platform.ts` asks those rules of the system the engine runs on. Nothing else names a system. Which sandbox a build runs in is one of those rules (`sandboxOf`): `sandbox-exec` on macOS and bubblewrap on Linux, run by `packages/engine/outputs/sandbox.ts` (`sandbox-backends.md`); on any other system, or where the backend cannot run, the engine refuses to build and says why.

TypeScript throughout; Node for the engine (SQLite through `node:sqlite`, as today; the flag it needs is to be re-checked on the Node chosen); Python only for the exporters and analysis; for ACP either the protocol's TypeScript library (`@agentclientprotocol/sdk`) or the plain JSON-RPC the R0 probe used, which needed no package; the same choice for the shim. English source, `t()` and `tr()` with the two catalogues, `i18n:check` from the first commit.

As built: Node 23.3 or later, which still needs `--experimental-sqlite`; door 2 and the shim in plain JSON-RPC, with no protocol package. `README.md` gives the layout too.

---

## 9. Existing data

The user's real work is in the old store and in the project folders. The rewrite must not put it at risk.

**Since 2026-11-26.** Cutover was taken that day, as this section planned it (R7). The earlier app is no longer the working tool: its data folder and project folders are the archive, and its library folder is the live library, where the files stay. The engine refuses the earlier app's data folder, and opens the live library only from the data folder that recorded the cutover. Later changes to live data (R9, R11) were made after a backup, through the running engine. The rest of this section is the plan as it stood before cutover.

- **The old installed app stays the working tool until cutover.** `AGENTS.md`'s rule that manuscript work goes through the installed app holds until then.
- **The library is imported, not shared.** A one-time importer reads a snapshot of the old database into the new one, keeps every id, and references the library folder's files where they are. During development it runs on a copy of the database and a clone of the library folder, since the new engine writes text layers beside the originals, and it is compared with the old app by counts and digests (records, files, links by role, tags, notes) before it is trusted.
- **Projects are imported into new folders** (design, 8). The importer creates the skeleton of section 2.3 in a new folder and fills it; the old folder is kept untouched as an archive (P2, P7). What goes where:

| Old | New |
| --- | --- |
| Manuscript history (`.scholay/changes`, `transactions`, `builds`) | Kept in its format, so the history shows unchanged |
| LaTeX chapters | Imported as LaTeX; converted to Markdown at cutover (2.4) |
| Source cards' audit structures, with absolute paths | The source's audit history, verbatim, paths resolved through a map of old roots; `processing-batches/` kept as the evidence it cites |
| Machine page cards (about 29,000) | Page text layers of their file version, with engine; sections and paragraphs found afresh; degenerate OCR not kept |
| The remaining slice cards (about 2,000 in the thesis) | Made slices at the region or paragraph level, with `import` as maker |
| Checked slices, exact quotes, reviewed translations, described images (30, 9, 29, 124); excluded slices (19 and `_excluded/`) | Checked or hidden, each listed in the import report by id |
| Copies of the thesis's slices in the papers | Collapsed into the one source; the paper sees it through scope |
| Fieldwork, case, claim and supervisor response tables | Datasets; review rounds as comments |
| `_obsidian_graph/`, `obsidian_manuscript/`, `05_ai_agent_system/`, `06_app_layer/`, scripts, `tmp/`, `slices.csv`, `sources.csv` | Stay in the archive; not imported |

  Every import ends with a report of counts compared against the old app and the old folder (records, files, links by role, pages, made slices, checks, hidden marks, citations), and every preserved check and hidden mark listed by id.
- **Development runs on copies.** The new engine works on copies of projects until a milestone's check has passed on the copy. The main thesis is opened by the new engine only at cutover, after a backup, with the user's go-ahead for that step.
- **Open proposals are left as they are.** The thesis has 117 records still marked proposed; the importer converts none of them, and what becomes of them is asked before cutover. At cutover they stayed on the LaTeX chapters (116 on the thesis, 2 on another project), where they can no longer be applied; whether to keep or discard them is still open.
- **Cutover** is one explicit step: final import, counts compared, the thesis converted to Markdown and accepted under the format checks, old app retired. Nothing is deleted from the old data folder or the old project folders by the rewrite.

---

## 10. Milestones

Each ends with something that can be checked in Obsidian on a copy of real data, and with the lifted tests of its modules passing against the new code (R0 listed them). Sizes are relative: S, M, L.

| # | Milestone | Contains | Done when |
| --- | --- | --- | --- |
| **R0** | Preserve and probe (S). **Done 2026-11-24 with one agent** | Tag the last commit of the old repository. List what is worth carrying over and what each part needs (nothing is copied yet). Inventory the real data (counts per table, per project). **Spike:** a script connects one agent over ACP, hands it a three-tool MCP shim, and records what the agent does when asked to edit a file: through the client, through the tool, or on its own. | The lifted tests are listed with what each needs. The spike's findings are written down per agent tried, and sections 4.4, 5 and 6 are corrected against them. |
| **R1** | Kernel, catalogue, library (L). **Done 2026-11-24** | In the new repository: kernel; store; catalogue; door 1; the library module; the importer; the plugin's skeleton with Projects and Library; the new `AGENTS.md` and `README.md`. | A copy of the real library shows the same records, files, tags, notes and uses as the old app, counted. Import, tag, undo and BibTeX export work from Obsidian. |
| **R2** | Sources (L). **Done 2026-11-25** | Pages and text layers; OCR with languages; the unreadable-text test; the section, paragraph and region finder; made slices; the two marks; background tasks; the Sources view. | A scanned PDF is imported, recognised in a chosen language, divided into sections and paragraphs, a paragraph checked against its page image and a region drawn, all in Obsidian. On a copy of the thesis library the finder's sections and paragraphs are checked by hand on a stated sample of pages, per language, and the share of pages that fall back to the page level is reported. |
| **R3** | Project and manuscript (L). **Done 2026-11-25** | The project skeleton and the project importer; datasets; comments with rounds; progress; Markdown and LaTeX chapters; anchors, proposals, the accept transaction and recovery; history; the gate; citation resolution to page and slice; citation insertion and hover; Overview, Versions and Sources in the editor. | Copies of the five projects are imported into new folders; each import report matches the old app's counts, and every preserved check and hidden mark is listed. The imported thesis copy shows its history unchanged. A new Markdown project: writing in Obsidian becomes a version at the next fixed point, and a citation opens its page. A file changed from the shell during a simulated job is held at the gate and can be kept or undone. |
| **R4** | Assistant (L). **Done 2026-11-25** | Door 2 and door 3; jobs; transcript; ledger; policy and turn scope; the chat view; agent settings. | A real turn with a real agent, in `apply` scope, proposes and applies a change to the copy; the same request in `read` scope is refused the acceptance; a direct write by the agent is caught. Tried with at least two agents. |
| **R5** | Outputs (M). **Done 2026-11-25** | Fixed inputs, staging, sandboxed compile, Markdown to PDF through Pandoc and the template, Word, HTML, slides, versioned templates, checks, the three review records, sealing, analysis, artefacts; the Output view. | PDF and Word of the imported thesis copy (still LaTeX) are built from Obsidian and checked independently against the last build of the old app: notes, fonts, spacing, captions, headers, contents. A Markdown paper builds to PDF and Word with page-bottom footnotes from `[@key, p. n]` and language spans kept. |
| **R6** | Citations and template (M). **Done 2026-11-26** | The check, the map, metadata-only records, template inspection, the format policy and guides. | The check on the thesis copy gives the same three lists as the old app, and every cited work now has a record. |
| **R7** | The rest, and cutover (M). **Done 2026-11-26: built, rehearsed on copies, and cutover taken the same day on the user's authorisation** | Online catalogues and the research sign-in, tool installation, decks, the translations pass, offline mode; the thesis's LaTeX-to-Markdown conversion, tried on copies; then cutover (section 9), which retires the rule that manuscript work goes through the installed app. | The converted thesis's PDF and Word pass the independent format checks against the last old build, and the user has reviewed the layout of each. The main thesis is worked on in Obsidian only. |

| **R8** | Editions (M). **Done 2026-11-30** | Each source as a Markdown edition: cleaning and structure rules, the layout model's regions, figures cut out and cleaned, Tesseract for pages without text and for PDFs whose own text is garbled, the build as a background task, the library built on a trial copy. | The editions of the whole library are built on a copy and a person has looked at samples of each language beside their pages. |
| **R9** | The writing model (L). See `writing-model.md`, sections 4, 5, 7 and 12. **Done 2026-12-04; the live projects migrated the same day** | Genre profiles (thesis, paper, patent, general); several manuscripts with role, kind and anchor; parts with roles and an optional reading order; versions of the whole project; the gate per manuscript; purposes declared with their template and Word exporter; the Scholay Markdown specification. The six projects migrated on a copy. | The six projects, migrated on a copy, keep every file by digest, their history and their citation checks unchanged, and build the same PDF and Word as before under the independent checks. The interface shows purposes in place of formats. |
| **R10** | Works and progress (M). `writing-model.md`, sections 5.3, 5.4, 6 and 9. **Done 2026-12-04; the live thesis's releases taken in the same day** | Builds by purpose; the latest per purpose kept; review per purpose; purposes of two versions; deliveries stored by content with tool versions; occasions, deadlines and feedback anchored through comments; the existing releases as deliveries. | On a copy of the thesis: a group-meeting occasion with a companion deck anchored to a version and shown out of date after a change; a blind-review delivery; the four review packages of 2026-09-21 as deliveries, stored once. |
| **R11** | Literature (M). `writing-model.md`, section 3. **Done 2026-12-04; the live library migrated the same day** | The library cleaned to published works, the other items moved to their collections after a backup and a count; roles cited, to cite, consulted, prior art, own; patent documents; a published delivery made a library item on the person's confirmation. | On a copy of the library, every item and link is accounted for in a report against the counts before, and a published paper of a project is cited from another. |
| **R12** | The main view (M). `writing-model.md`, section 8. **Done 2026-12-04** | The Project page as contents, works and progress; parts in place of chapters; the whole text only with a reading order; purpose cards; the timeline. | Checked in a separate Obsidian instance on a copy, for a thesis, a paper and the patent trial. |
| **R13** | Patent (M). `writing-model.md`, sections 2 and 13. **Done 2026-12-04** | The patent profile and its templates; claims and reference numerals in Scholay Markdown with their checks; the amendment-within-filing check; the patent skill. D01 tried on a copy of the patent vault. | D01's filed text and views as a delivery, its correction of 2026-11-30 as a second version with a delivery of replacement pages, compared with what the office holds. |
| **R14** | Patent, finished (M). Asked by the user on 2026-12-04, after R13. **Done 2026-12-04** | An invention's and a utility model's filing package (the office's files 100001 to 100004, drawings sized from their JPEGs); their replacement pages; amendments to drawings by figure; the replacement XML in the filed layout; the patent review copy through XeLaTeX and the Word exporter, in a new template version. | The two utility models and two inventions filed on 2026-09-16, written from their own Markdown on a copy, build packages identical to those filed; a review copy's PDF and Word are looked at page by page. |
| **R15** | Data outside the vault (M). `writing-model.md`, section 3.4. Asked by the user on 2026-12-04, after R14. **Done 2026-12-04** | A file or folder outside the vault registered by its path and the SHA-256 of every file, never copied or written; quick and full checks; a moved folder found again only when unchanged; a changed one registered as a newer version; the Data page's section and the assistant's read-only tools. | The patent vault's engineering folder, on a copy, registered to a patent project, checked, changed, moved and found again, without a byte copied into the project or written outside it. |

The order follows the chain, which is also the order of dependence: the assistant in R4 has a library, sources and a manuscript to work on, and its tools are operations that already exist and are already tested through door 1. The risk that cannot wait for R4, how real agents behave, is taken in R0 as a spike.

For each milestone the status is reported separately, as today: source (types, tests, `i18n:check`), engine (contract tests over door 1), plugin build and launch in Obsidian, real-model execution, and packaging. A milestone is not done on source alone.

---

## 11. Choices proposed here

Each is a default so that work can start. Changing one changes the section named.

| # | Choice | Proposed | Instead | Section |
| --- | --- | --- | --- | --- |
| 1 | ~~Where slices live~~ | **Decided 2026-11-24:** with the source, in the library database; four levels, page as fallback (design, 3a) | — | 2.2 |
| 2 | ~~Unmanaged projects~~ | **Decided 2026-11-24:** gone; every project has the fixed skeleton, made by Scholay or by import | — | 2.3, 9 |
| 3 | ~~The six-layer layout~~; the native Word exporter | **Decided 2026-11-24:** no project adapter (design, 3). The exporter is kept, as a tool a template names | Exporter: Pandoc only | 2.3, 2.5 |
| 4 | A cited work without a file | A metadata-only record | No record; listed as "no record" | 2.1 |
| 5 | Sealing | Engine operation; no status shown; the assistant may ask to seal, the user confirms | Removed until a manual tag is designed | 2.5 |
| 6 | Library records | Rows in the database, with slices and marks; originals and text layers as files | Every record and slice a file | 3 |
| 7 | Conversation history | Scholay keeps its own transcript | Leave it with each agent | 5.1 |
| 8 | Steering | Removed; a message waits for the turn to end | Cancel and resend automatically | 5.1 |
| 9 | The user's own edits in Obsidian | Adopted as a version at the next fixed point, without a prompt | Ask each time | 6.3 |
| 10 | An agent's own tools in a project | Refused by default, allowed per project | Allowed with a prompt each time | 5.3 |
| 11 | The chat | Rebuilt natively; no React in the plugin | Keep a React island | 7 |
| 12 | First agents to try in R0 and R4 | Codex was tried in R0. A second is still needed: Claude Code needs its adapter installed, Gemini CLI needs its sign-in repaired | — | 10 |
| 13 | ~~Same repository, emptied~~ | **Decided 2026-11-24:** a new repository beside the old one; files imported later as needed | — | 8, 10 |
| 14 | ~~A slice made by an assistant~~ | **Decided 2026-11-24:** no score; recorded as the assistant's, and only a person can mark it checked (design, 6) | — | 2.2 |
| 15 | Model choice | The agent's own options, shown as they are; no "Auto" | Scholay's own routing | 4.4 |
| 16 | ~~Manuscript format~~ | **Decided 2026-11-24:** Pandoc Markdown; LaTeX read for imported projects; the thesis converted at cutover | — | 2.4, 10 |
| 17 | The first section and paragraph finder | Rules over bookmarks, layout blocks, headings and paragraph marks, behind a port | A model from the start | 2.2 |

**As built (2026-12-05).** Where each choice still marked as proposed was built: 4 in R6, a record made from the bibliography entry, with no file; 5 in R5, an engine operation that the assistant's `seal` asks the person to confirm; 6 in R1; 7, 8, 10 and 11 in R4, the agent's own tools allowed or refused per project; 9 in R3; 12 in R4, with Codex and Antigravity, and Claude Code and Cursor offered as well; 15 in R4, with the choice before the first turn added on 2026-12-05 (section 4.4); 17 in R2, with the layout model's regions added for editions in R8.

---

## 12. What this plan rests on

Written before building; the third column says what has changed since.

| Layer | When written (2026-11-24) | Since |
| --- | --- | --- |
| Business logic | From the distillation, which was made by reading source; some modules by their comments and exports only (listed at its top). Where the design changes it (slices, states, projects, manuscript format), the design wins. | — |
| Existing data | Measured read-only on 2026-11-24, in a study of the earlier data that is not published (the design, sections 1 and 3a, give its figures). The structure measures are heuristic; no finder, importer or conversion has been tried. | The finder (R2), the library and project importers (R1, R3) and the LaTeX-to-Markdown conversion (R7) were tried on copies, then used at cutover on 2026-11-26. |
| Protocol | ACP specification, protocol version 1, read on 2026-11-24: nineteen pages over two passes (introduction, architecture, overview, initialization, session setup, prompt turn, tool calls, file system, terminals, session modes, session config options, session list, content, agent plan, slash commands, extensibility, authentication, and the lists of agents and clients). Not read: session delete, elicitation, subagents, errors, security. The specification notes that the dedicated session mode methods will be removed in favour of config options, and that remote agents are work in progress. | — |
| Agents | One probed in R0: Codex through its ACP adapter, on small tasks in throwaway projects. It did not use the client's file methods; it followed an instruction to use the tool; its `read-only` mode turns every write into a permission request; `session/load` replays the conversation. No second agent yet. | R4 ran real turns with Codex and Antigravity, on copies and in Obsidian (R4). Claude Code and Cursor are offered as well. |
| Obsidian | From the migration plan and the plugin as built to `f903bb7`. A real agent turn from the plugin was never recorded as verified. The specification's client list names four Obsidian plugins that speak ACP; none was examined. | The plugin was built anew from R1. Milestones are checked in a separate Obsidian instance on a copy; R4 recorded real agent turns started by the plugin's engine. |
| Build, launch, real-model execution, packaging | None. | Reported per milestone, each separately, in its milestone note. |
