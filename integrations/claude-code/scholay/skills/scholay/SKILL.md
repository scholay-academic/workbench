---
name: scholay
description: Use when working in a Scholay Workbench project folder (a thesis or paper with manuscript.yaml), or when the person mentions Scholay, their library, sources, manuscript, citations or builds.
---

Scholay's tools are the `scholay` MCP server's. They work only while the person has a session open for an outside agent in Scholay (Obsidian, Assistant panel); if a tool says none is open, tell the person and wait.

Before anything else, call the `guide` tool (`list`, then `read`) and follow what it says: Scholay's own skills are read there, not here. Change the manuscript only through `manuscript_propose` or the `files` tool, never with your own file tools. When the work asked for is done, call `session` with action `close`. A session opened with full access asks the person nothing and applies your changes when it closes: that is no reason to work around Scholay's tools, and what a shell command deletes outside the manuscript cannot be brought back.
