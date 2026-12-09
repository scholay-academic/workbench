---
name: scholay-search
description: Review literature in a Scholay project from the library's own records and texts, recording where each statement comes from and what could not be found.
---

# Literature review

Search what the project already holds before anything else: `library` (search) for records, `sources` (search) for pages of text containing your words, `sources` (overview, page) to read a work page by page. `citations` (check) says which cited works have a record, which have none, and which works in scope are not cited.

Report every work by its record: authors, year, title, DOI where there is one, and the page a statement stands on. A page whose text is unreadable is said to be so; do not reconstruct it. Never invent a paper, an author, a year, a DOI or a quotation.

When the library does not hold what the question needs, look in Scholay's online catalogues (`catalogues`, query: papers, journals, datasets and the rest). They need the network and the user's research sign-in; when either is missing, say so and say what should be looked for. A catalogue's result is a lead, not a source: nothing is cited until the work is in the library. A work with a DOI can be added as a record without a file (`library_intake`, fetch_by_doi), which asks the user first. Do not fill a gap from memory.

Add a record to the project's scope with `scope` (add) when the user asks for it. Changing roles or releasing records goes through `scope_change`, which asks the user.

Write the review as a candidate with `artefacts`, or as a proposal with `manuscript_propose` when it belongs in the manuscript.
