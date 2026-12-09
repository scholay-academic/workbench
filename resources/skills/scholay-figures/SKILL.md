---
name: scholay-figures
description: Make research figures in a Scholay project from its data, with units, legends and an editable source.
---

# Research figures

A figure comes from data, not from memory. Find the data first (`datasets`, versions and rows; `project`, files), and say which version a figure uses.

Draw with code, run in isolation: `analysis` (run) with the input files named, writing the figure and a small table of the plotted values to `outputs/`. Keep the code; it is the figure's source. A diagram that is not computed (a scheme, a plan) is written as SVG or Mermaid with `artefacts`.

Label axes with units, give a legend where there is more than one series, and name the source in the caption. Use the manuscript's language for labels and keep text in another language marked as such.

A figure is a candidate until the user takes it into the manuscript. To place it, propose the change with `manuscript_propose`: the figure file and the paragraph that refers to it together.
