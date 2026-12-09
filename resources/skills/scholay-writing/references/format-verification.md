# Template and output verification

Read the current entry file or template, the included styles, the documented parameters and the user's approved requirements from the institution or the supervisor. `template` (inspect) gives the same inspection the user sees in Scholay's Template view. A parameter document can be stale or unused; a declaration can be conditional. Do not call either a verified output.

Tell page-bottom footnotes, explanatory notes, bibliography entries and superscript reference numbers apart. Preserve approved placement, numbering and restart, font, spacing, source language and locators. A citation of several sources may need separate notes. Do not silently turn footnotes Word cannot carry into ordinary superscripts.

Submit minimal template edits as proposals, with the basis for each change. Keep a project's own values out of general skills. A request to audit produces findings, not repairs.

Build from the accepted source through Scholay (`build`). Verify PDF and Word separately:

- Real footnote references point to note text; numbering restarts as required; notes stand at the page bottom with a readable separator and no collision.
- Citation keys, page locators, text in several languages and bibliography records survive the export.
- Body and abstract paragraphs keep their required line spacing and first-line indentation, including the first paragraph after a heading.
- Captions are on the approved side of figures and tables; table notes stay with their tables; sources are placed as the project does it.
- Page size, mirrored margins, headers and footers, numbering, section breaks and contents agree with the approved template.
- Word's contents are refreshed after pagination and the rendered pages are looked at. A preview without pages cannot verify placement.

`outputs` (format_report) measures one output from the file itself, with other programs than the build used: for a PDF the page numbers printed and where they restart, running headers, fonts and embedding; for Word the notes, sections, declared fonts and spacing, captions, the contents' fields, and its pages as LibreOffice lays them out. `outputs` (compare) sets two outputs side by side, such as a new build against the last delivery or a reference file the person names, and says which pages, notes or paragraphs differ. Both say what they did not measure, such as how Word itself breaks pages or updates fields. Use them to direct a person's look at the pages, never in place of it.

After footnotes are inserted, repeat the pagination and contents checks, because notes change how much a page holds. Record the identities of source and build, the checks made and the limits that remain. A build's automatic checks, a candidate and a delivery are separate states; a format is never complete because compilation succeeded. The person's layout review of each format is theirs to record.
