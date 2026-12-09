// The agents offered: Scholay's known agents, an agent Scholay adds later shows up in a list the user saved, and one the user removed stays removed.
import test from "node:test";
import assert from "node:assert/strict";
import { engineFixture } from "../helpers.ts";

test("Claude Code is a known agent, joins a saved list, and stays removed once removed", async () => {
  const f = await engineFixture("scholay-agents-");
  try {
    const ids = async () => ((await f.call("assistant.agents")) as { id: string }[]).map((a) => a.id);
    const first = (await f.call("assistant.agents")) as { id: string; command: string; install?: string; askingMode?: string }[];
    const claude = first.find((a) => a.id === "claude-code");
    assert.ok(claude);
    assert.equal(claude.command, "claude-agent-acp");
    assert.equal(claude.askingMode, "default");
    assert.match(claude.install ?? "", /claude-agent-acp/);

    // A list saved before Claude Code existed still offers it.
    f.store.setSetting("assistant.agents", [{ id: "codex", name: "Codex", command: "codex-acp", args: [] }]);
    assert.ok((await ids()).includes("claude-code"));

    await f.call("assistant.removeAgent", { id: "claude-code" });
    assert.ok(!(await ids()).includes("claude-code"));

    await f.call("assistant.saveAgent", { id: "claude-code", name: "Claude Code", command: "claude-agent-acp", args: [] });
    assert.ok((await ids()).includes("claude-code"));
  } finally {
    await f.close();
  }
});

test("a Scholay tool is told by its name: in the title, or as an adapter states it, never by a look-alike title", async () => {
  const { scholayToolOf } = await import("../../packages/engine/assistant/assistant.ts");
  assert.equal(scholayToolOf("mcp.scholay.manuscript", undefined), "manuscript");
  assert.equal(scholayToolOf("Run mcp_scholay_project", undefined), "project");
  // Claude Code: a title for people, and the tool's own name in the adapter's metadata.
  assert.equal(scholayToolOf("scholay: manuscript", { _meta: { claudeCode: { toolName: "mcp__scholay__manuscript" } } }), "manuscript");
  assert.equal(scholayToolOf("scholay: library", undefined, "mcp__scholay__library"), "library");
  // A shell command titled to look like a Scholay tool stays the agent's own.
  assert.equal(scholayToolOf("scholay: manuscript", { _meta: { claudeCode: { toolName: "Bash" } } }), null);
  assert.equal(scholayToolOf("scholay: manuscript", undefined), null);
  assert.equal(scholayToolOf("mcp__scholay__manuscript && rm -rf x", undefined), null);
  // When the adapter states a name, a title shaped like a Scholay tool does not count.
  assert.equal(scholayToolOf("mcp__scholay__manuscript", { _meta: { claudeCode: { toolName: "Bash" } } }), null);
  assert.equal(scholayToolOf("mcp__scholay__manuscript", undefined, "Bash"), null);
  // Any adapter's stated name counts the same way; the rule names no agent.
  assert.equal(scholayToolOf("scholay: sources", { _meta: { someAdapter: { toolName: "mcp__scholay__sources" } } }), "sources");
  assert.equal(scholayToolOf("mcp__scholay__sources", { _meta: { someAdapter: { toolName: "Bash" } } }), null);
});
