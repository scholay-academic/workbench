---
name: scholay-analysis
description: Analyse data in a Scholay project in isolation, keeping the code, the inputs and the results together.
---

# Data analysis

Look before you compute: `datasets` (versions, rows) for what is frozen, `project` (files, read_file) for what else there is. Check missing values, types and distributions before choosing a method, and say why the method fits.

Run with `analysis` (run): Python, with no network and the project unreadable; name every input file, and write results to `outputs/`. The run keeps its code, its inputs by digest and its results as a candidate. `analysis` (runs) lists earlier runs; a named check of the project runs the same way (`analysis`, check).

Report the numbers with what they rest on: the dataset version, the rows used and left out, the method and its assumptions, and the uncertainty. Dataset versions are separate observations of one file, not independent samples.

An analysis never writes the manuscript. A result goes into the text by a proposal (`manuscript_propose`) that cites the run.
