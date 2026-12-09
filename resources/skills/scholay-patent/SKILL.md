---
name: scholay-patent
description: Draft, check and amend a patent application in a Scholay project (an invention, a utility model or a design), keeping every amendment within what was filed.
---

# Patent application

A patent project's main manuscript has parts with roles and no reading order: `request` (a form, YAML data), `claims`, `description`, `drawings`, `abstract`, `abstract-drawing` for an invention or a utility model; `request`, `views` and `brief-description` for a design. Read them with `manuscript` (manuscripts, then chapter). The project's kind is fixed when it is made.

## Writing

- Claims go in one fenced `claims` block in the claims part, one numbered item a claim. A dependent claim names the claims it refers to in its own words, as the office reads them: `根据权利要求1所述的…`, `如权利要求1至3中任一项所述的…`, `The keyboard of claim 1…`. Several claims are referred to only in the alternative (“或”, “任一项”, “or”, “any one of”), and a claim that refers to several may not be referred to by another that does.
- A part of the invention is named with its reference numeral as a span: `[磁吸模块]{ref=12}`. One numeral names one part, everywhere. A figure of the drawings says which numerals it shows: `![图1 主视图](drawings/01.jpg){refs="10 12 14"}`; drawings are JPEG files with their resolution, since the office's file gives each figure's size in millimetres. Never write the numeral into the name by hand, and never number the description's paragraphs: the build prints `磁吸模块12`, `磁吸模块（12）` in the claims, and `[0001]`.
- A design's views part lists each view as a picture named by its view, in the order filed: `![主视图](views/01.jpg)`, `![组合状态 立体图](views/07.jpg)`. Views are JPEG files; the version records them by digest. The brief description is numbered statements: the product's name (as in the request), its use, the design's points, the view that best shows them, and whether colour is claimed.
- The request holds the title, applicants, inventors or designers, the case number that names the filing files, and for a design the view to publish and the colour claim. Names of people in it are the person's data: change them only when asked.

Every change is a proposal (`manuscript_propose`, or `files` during a turn); the person accepts it. Obsidian's own syntax (`[[links]]`, callouts) is never written into a part.

## Checking

Call `patent` (check) after each change: it reports the claims' form, the reference numerals across the parts, the request, the description's sections and the abstract's length, or a design's views and brief description. These are checks of form. Whether a claim is new, inventive or supported by the description, and whether prior art (the project's literature with the role prior-art) anticipates it, is the person's judgement: say what you compared and what you could not.

## Engineering data

A patent's models, circuits and firmware usually stay outside the vault. The person registers such a folder on the Data page; `datasets` (outside, outside_files) lists it and its files by path and size, and `datasets` (outside_check) says whether it changed since it was registered. Its contents are not read for you: name a file to the person when a drawing or a passage should follow it, and say when the last check is old or found it changed. Never register, move or stop listing one: that is the person's.

## The filing package

`build` (purpose `filing-package`) writes the office's own files from the recorded version: for an invention or a utility model `100001.xml` (claims), `100002.xml` (description, its headings and numbered paragraphs), `100003.xml` with each figure as `<case>_100003_000N.jpg` (drawings) and `100004.xml` (abstract); for a design `130001.xml` with the views and `130002.xml` with the brief description. The description's lists, tables, pictures and formulas are refused: the office's file has no place for them here yet. The request's own form is filled in the office's system, not built. The person uploads the package.

## After filing

What was filed is the delivery made on the project's filing occasion. Before any correction or reply, call `patent` (amendments): it compares every part and view with the filed delivery. An amendment may not go beyond what was filed. Do not add a view, a reference numeral, a named part or a feature that the filed text does not have; marks with `certain: true` must be undone, the others the person judges. Build the replacement pages with `build` (purpose `replacement-pages`): for a design only the changed views and the brief description if it changed; for an invention or a utility model each changed document whole; and a table of the amendments. `patent` (compare) compares a delivery with the package the person uploaded to the office.

Never file, sign, pay a fee or log in to an office's system: those are the person's. Record a notice, a deadline or a reply as an occasion (`occasion`), and report the deadline the notice states, not one you estimate.
