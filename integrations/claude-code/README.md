# Scholay for Claude Code

A Claude Code plugin that gives a Claude Code session started by the person Scholay's tools (docs/design/outside-agent-sessions.md). It holds no rule: it is the MCP shim (`packages/engine/doors/mcp/shim.mjs`, copied in at build time), one line naming it, and a short pointer to Scholay's `guide` tool.

`npm run build:claude-code` builds it into `dist/claude-code`, a local marketplace. To use it:

1. In Obsidian, Scholay's Assistant panel: More → Open a session for an outside agent, and choose the scope.
2. Start Claude Code in the project's folder with the plugin, for one session:

   claude --plugin-dir dist/claude-code/scholay

   or install it once: `/plugin marketplace add <repository>/dist/claude-code`, then `/plugin install scholay@scholay-workbench`.
3. Close the session in Obsidian when done, or let the agent close it; the changes wait for review there.

The shim finds the session by the folder Claude Code runs in. `SCHOLAY_DATA_DIR` names another data folder (a trial); `SCHOLAY_PROJECT_DIR` names the project when Claude Code runs elsewhere.
