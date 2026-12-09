# Scholay Workbench engine

The engine of [Scholay Workbench](https://github.com/scholay-workbench/workbench), built into one Node program with what it reads at run time: the project templates and genre profiles, the Word exporter's programs, the layout model's program, the skills an assistant reads, and the pinned lists of the Python environments it installs.

It is the engine every shell starts or connects to: the Obsidian plugin, the command line and the local service. A shell talks to it over door 1, JSON-RPC 2.0 on a loopback socket; `engine-bundle.json` states the engine's version and the version of that protocol.

## Running it

Node 23.3 or later.

```sh
scholay-engine "<data folder>"
```

It writes `engine.lock` (port and token) into the data folder, listens on the loopback address, and stops once no client has been connected for a minute. Without a data folder it opens the system's default one for Scholay Workbench.

## What is in it

| Path | What it is |
| --- | --- |
| `engine.mjs` | The engine |
| `shim.mjs` | The tool shim an agent starts (door 3) |
| `bin/scholay-engine.mjs` | Starts the engine with the flag Node 23.3 still needs for `node:sqlite` |
| `templates/`, `profiles/` | Project templates and genre profiles |
| `writing/`, `sources/` | The Word exporter's and the layout model's Python programs |
| `resources/` | Skills and guides an assistant reads |
| `requirements/` | The pinned lists of the Python environments the engine installs |

## Licence

MIT. What is bundled and what the engine starts is listed in `THIRD_PARTY.md`.
