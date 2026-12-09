# What Scholay Workbench uses

Scholay Workbench is under the MIT licence (`LICENSE`). This file lists what it depends on and what it starts as a separate program. None of the programs and Python packages below is part of this repository; each keeps its own licence, and the licence named here is the one its project states. Check the project itself before relying on it.

## Bundled into the built engine and plugin

| Package | Licence |
| --- | --- |
| js-yaml | MIT |
| ws | MIT |
| zod | MIT |

`ws` is the WebSocket server of the served door (`scholay serve`), in the engine only; the plugin and `packages/protocol` use the WebSocket a browser or Node provides.

Build time only: esbuild (MIT), TypeScript (Apache-2.0), tsx (MIT), the Obsidian API typings (MIT), the `ws` typings (MIT).

## Built from this repository's own source

`scholay-sandbox.exe`, the Windows sandbox's helper, is Scholay's own program (`packaging/windows-sandbox/scholay-sandbox.c`, MIT). It is compiled with MinGW-w64 (GCC 13.2, MinGW-w64 11.0.1, as Ubuntu 24.04 packages them) and linked statically with GCC's runtime library (GPL-3.0 with the GCC Runtime Library Exception, which lets a compiled program be distributed under its own licence) and MinGW-w64's start-up code (zlib-style and public-domain licences). It uses only Windows' own libraries besides. `packaging/windows-sandbox/build.sh` makes it byte for byte the same each time; CI builds it again and compares.

## Programs the engine starts

They are installed by the person and run as separate processes, in the engine's sandbox where a build is concerned.

| Program | Used for | Licence |
| --- | --- | --- |
| Pandoc | Markdown to LaTeX and Word | GPL-2.0-or-later |
| TeX Live (XeLaTeX, latexmk) | PDF | several free licences, by package |
| LibreOffice | refreshing the fields of a Word file | MPL-2.0 |
| Poppler (`pdftotext`, `pdftoppm`) | reading PDF pages | GPL |
| Tesseract | recognising scanned pages | Apache-2.0 |
| ImageMagick | cleaning page images | ImageMagick licence |

## Python environments the engine installs

The pinned lists are in `tools/requirements/`. The engine makes a virtual environment for each and installs the packages from their own index; nothing of them is copied here.

- **writing** (`writing.txt`): python-docx (MIT), lxml (BSD-3-Clause), Pillow (MIT-CMU).
- **analysis** (`analysis.txt`): NumPy, SciPy, pandas, statsmodels, Matplotlib and what they need, under BSD-style licences; openpyxl (MIT); pypdf (BSD-3-Clause).
- **sources** (`sources.txt`): the layout model of **MinerU**, which is under **AGPL-3.0**, with PyTorch (BSD-3-Clause), pypdfium2 and what they need. Scholay starts it as a separate program (`tools/sources/layout.py`) to find the regions and figures of a page. If you distribute a build that includes this environment, MinerU's licence applies to that part.

## Protocols

The assistant connection follows the Agent Client Protocol; the tool shim follows the Model Context Protocol. Scholay implements its own client and server for them.

## Where parts of this repository came from

- `tools/writing/`: the native thesis exporter was adapted from the author's own thesis scripts and brought into this repository in 2026-11; `tools/writing/PROVENANCE.md` records what was changed since.
- `resources/skills/`: written for this repository.
- `templates/`: written for this repository.
