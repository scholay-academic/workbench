# Scholay Markdown

Status: **specification, 2026-12-04** (R9; `writing-model.md`, 4.4). It writes down the syntax manuscripts already use and reserves the constructions the patent genre needs. Each construction is read by one module of `packages/core/`; nothing else reads it.

A manuscript of Markdown is Pandoc's Markdown with the conventions below. Its parts are files listed in `manuscript.yaml` (`chapters`, or `parts` with roles). A form that is not prose, such as a patent's request, is YAML data, not Markdown. A file manuscript (a PPTX, a set of views) is not Markdown at all and is versioned by its digest.

## 1. In use

| Construction | Written as | Read by |
|---|---|---|
| Heading | `#` to `######`; a part's title is its first `#` heading, or `title:` in its front matter | `packages/core/manuscript.ts` (`chapterTitle`, `sourceBlocks`) |
| Paragraph, block | runs of non-blank lines; a fenced block stays one block | `packages/core/manuscript.ts` (`sourceBlocks`) |
| Citation | `[@key, p. 22]`, `[@a; @b, pp. 3–4]`, in-text `@key [p. 3]`; which record a key stands for is the one rule of `packages/engine/manuscript/citations.ts` | `packages/core/citations.ts` (`markdownCitations`) |
| Footnote | `^[text]` inline, or `[^id]` with its definition | `packages/core/outputs.ts` (`markdownFootnotes`) |
| Source language | `[ສະຖາປັດຕະຍະກຳ]{lang=lo}` | `packages/core/outputs.ts` (`markdownLanguageSpans`) |
| Table | a fenced `table` block: a YAML head (`id`, `caption`, `align`, `format`, `note`), `---`, then CSV | `packages/core/table-blocks.ts` |
| Cross-reference | `@tbl:id`, `@fig:id`; numbers are never written by hand | `packages/core/table-blocks.ts` (`crossReferences`) |
| Image | `![caption](path){#fig:id}`; Obsidian's `![[file\|caption]]` is accepted and built as the same | `packages/core/outputs.ts` (`markdownImages`, `obsidianEmbedsToPandoc`) |
| What Markdown cannot say | a raw block ```` ```{=latex} ```` or a raw span `` `…`{=latex} ``: TikZ, a complex table; a citation command inside is a citation | `packages/core/latex-markdown.ts` (`rawLatexIn`) |
| Comment | `<!-- … -->`, not part of the text | `packages/core/manuscript.ts` |

A part typeset in its manuscript's own LaTeX is read by Pandoc as `chapterReader` says (`packages/core/latex-markdown.ts`): quotes and dashes as written, no identifiers, no macro expansion.

## 2. Patents (R13)

| Construction | Written as | Read by |
|---|---|---|
| Claims | a fenced `claims` block: one claim a numbered item (`1.`), continued on the lines that follow it. Which claims a claim depends on is read from its own words, as an examiner reads them: `根据权利要求1所述的`, `如权利要求1至3中任一项所述`, `the keyboard of claim 1`, `as claimed in any one of claims 1 to 3`. Built as paragraphs that keep their numbers | `packages/core/claims.ts` |
| Reference numeral | a span after the name of the part it marks: `[磁吸模块]{ref=12}`, the span syntax of a source language. Printed `磁吸模块12` in the description and `磁吸模块（12）` in the claims (`magnetic module 12`, `(12)` in English) | `packages/core/reference-numerals.ts` |
| A figure's numerals | the attribute `refs` of a figure of the drawings: `![图1](drawings/1.png){refs="10 12 14"}` | `packages/core/reference-numerals.ts` |
| A design's views | each view a picture named by its view, in the order filed: `![主视图](views/01.jpg)`; a name may say what it shows first (`组合状态 立体图`) | `packages/core/patent-application.ts` |
| A design's brief description | numbered statements, one a line in the office's file | `packages/core/patent-application.ts` |
| The request | YAML data (`request.yaml`): title, applicants, inventors, case number, a design's view to publish and colour claim | `packages/core/patent-application.ts` |
| Paragraph numbers | never written: a description's paragraphs are numbered `[0001]` when it is built | `packages/core/patent-application.ts` |

The spec of 2026-12-04 reserved `magnetic module{ref=12}`, the attribute after the bare name. It was settled as a span when built: a bare attribute does not say where the name begins, in Chinese least of all, and the span is already Scholay Markdown. A dependency written as `(claim 1)` was likewise dropped for the claim's own words, which are what the office reads.

## Reserved

| Construction | Written as | For | When |
|---|---|---|---|
| Chart | a fenced `chart` block, as the table block | any genre | `table-and-chart-blocks.md`, its later step |

## 3. Kept out of manuscripts

Obsidian's own syntax beyond image embeds is not read by any build: wikilinks `[[note]]`, embeds of notes, callouts `> [!note]`, block references `^id`, comments `%% … %%`. They are free in notes, which are data, not manuscripts. A check that a manuscript holds none of them is part of R12's contents view.

## 4. One parser

A new construction is added here first, with the one module of `packages/core/` that reads it, and with its tests. No view, build or tool reads the text in a way of its own.
