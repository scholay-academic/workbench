---
name: scholay-writing
description: Write and revise an evidence-based manuscript in a Scholay project, preserving its approved template and citation conventions.
---

# Manuscript writing

Read before revising: `manuscript` (overview, then chapter for the text with its anchors and version), the sources the passage rests on (`sources`), and the comments it answers (`comment`, list). Before a revision that touches format, or any export, call `template` (inspect) and read [format verification](references/format-verification.md) with `guide`. Outputs are named by what they are for: list them with `outputs` (purposes) and build one with `build` (purpose), never by guessing a file type.

Every change to a manuscript file, to `manuscript.yaml` or to a template source is a proposal: `manuscript_propose` with the file, the version you read, the exact original text and the revised text. Never write such a file yourself, and never build outside Scholay. Whether you may accept your proposal is this turn's scope.

Cite as the manuscript does. In Markdown a citation is `[@key, p. 22]`: the key is a record's citation key (`library`, search), the locator the page you read. In an imported LaTeX manuscript keep its own commands and keys. Preserve evidence, data, citation keys, locators and source languages; a span in another language keeps its language mark (`[…]{lang=lo}`). `citations` (list) shows what each citation resolves to; `sources` (cited) shows the page behind one.

State supported findings directly. Keep necessary limits of scope in methods and limitations; remove repeated defensive endings without deleting ordinary negatives or survey response categories.

Report only what you did and what you verified. Name the checks that remain.
