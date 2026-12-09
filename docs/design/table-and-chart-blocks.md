# Table and chart blocks

Decided 2026-12-03. Tables in a Markdown manuscript are written as one block that the plugin draws at once and that a build turns into the table each format needs. Charts follow the same pattern in a later step.

## What was wrong

Chapters held Pandoc pipe tables, each preceded by a bold line with a number written by hand (`**表 24 · …**`). The same table was drawn three ways: by Obsidian's own renderer, by Pandoc for Word, and by Pandoc for LaTeX. None of them could be told how. Pipe tables have no number format: results were pasted with every digit (`0.01249999999999996`). Numbers went stale when a table was added in an earlier chapter.

## The block

````md
```table
id: mix-by-month
caption: 各组人数与占比
align: lrrrrrr
format:
  累计概率: "0.000"
  原始p: p
note: 括号内为当月占比。
---
类型,6月,7月
AI起步·高投入·单功能,2（2.9%）,22（5.1%）
```
````

- **Head** (YAML, before `---`):
  - `id` is required: lower-case letters, digits and hyphens, unique in the manuscript.
  - `caption` is required. It holds no number.
  - `align` is optional: one of `l`, `c` or `r` per column. Without it, the first column is left-aligned and any column whose cells are all numbers is right-aligned.
  - `format` is optional, per column: `0`, `0.00`, `#,##0`, `0.0%` (a share shown as a percentage) or `p` (`< .001`, else three decimals without the leading zero). The stored value keeps all its digits; only what is shown is rounded. A cell that is not a plain number is shown as written.
  - `note` is optional: a table note, shown under the table as "注：…".
- **Rows**: CSV (RFC 4180) after the `---` line. The first row is the header. A cell may hold inline Markdown (a link, emphasis); quote it when it holds a comma.
- **References**: the text refers to a table as `@tbl:id`. It becomes "表 N" (or "Table N" in an English manuscript). The citation parser ignores `@tbl:` and `@fig:`.

Nothing else is allowed in the head. Every key has a LaTeX meaning (caption, label, column type, `siunitx` format, table note), so moving to LaTeX loses nothing. Styling that only HTML can express is refused.

## Where each rule lives

- `packages/core/table-blocks.ts` holds the rules, used by both the engine and the plugin: parsing, number formats, numbering in manuscript order, references, and the Pandoc form.
- **The plugin** (`apps/obsidian/table-blocks.ts`) draws a block in the editor's preview, the reading view and the whole text. It draws from the block alone, without the engine, so it is immediate. Table numbers are worked out from the manuscript's chapters (through `manuscript.overview` and `manuscript.chapter`) and recomputed 400 ms after a chapter changes. Captions and references already on screen are relabelled in place, not drawn again.
- **The engine**, when it builds:
  1. numbers the tables across the chapters and refuses the build on a block that does not parse, on an id used twice, or on a reference to no table;
  2. hands Pandoc each table as a bold caption line ("表 N · caption") followed by a pipe table with the block's alignment and formatted cells. This is the shape the chapters had, so PDF and Word layout stay as they were.
  
  The same applies to a Markdown manuscript typeset in its own LaTeX.

## Later

- **LaTeX tables.** The Pandoc form becomes `table` with `\caption` and `\label`, `booktabs` rules, `siunitx` columns for formatted numbers, and `threeparttable` for the note. `@tbl:id` becomes `\ref`. This changes only the engine's output; nothing in the chapters.
- **Data from a dataset.** `data: <dataset>@<version>` in place of the CSV rows, read through `datasets.read`, so a table is never copied by hand.
- **Charts.** A `chart` block with the same head (`id`, `caption`, `note`) and a Vega-Lite spec over a dataset version. The plugin draws it with Vega-Lite. A build renders it in the sandbox to a vector PDF for LaTeX and a PNG for Word. Statistical figures made by analysis scripts stay images.
- **Figure numbers.** `@fig:id`, with figures numbered the same way. Today figure numbers are still written in the image text.

## Converting old tables

Each pipe table, together with the bold numbered line before it, becomes a block:

- the caption is taken without its number;
- the alignment is kept where the table set one;
- columns of raw results get a format;
- "表 N" written in the text becomes `@tbl:id`.

A pipe table without a caption gets one written for it. The conversion is one manuscript change, proposed and accepted like any other.
