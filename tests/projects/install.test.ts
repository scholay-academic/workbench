// A vault the plugin is installed into holds everything the engine needs beside itself, the Windows sandbox's
// helper included: built by the build script into a folder of its own, then installed both ways a vault gets the
// plugin (scripts/install-plugin.mjs, and Projects.installPlugin when the engine makes a new project's vault).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { windowsSandboxSha256 } from "../../packages/core/platform.ts";
import bundle from "../../packaging/bundle.json" with { type: "json" };
import { Projects } from "../../packages/engine/projects/projects.ts";
import { engineFixture } from "../helpers.ts";

const repo = path.join(import.meta.dirname, "../..");
const helperIn = async (plugin: string) => createHash("sha256").update(await fs.readFile(path.join(plugin, "windows-sandbox", "scholay-sandbox.exe"))).digest("hex");

test("a vault installed from the built plugin holds the Windows sandbox's helper, with the digest the engine checks", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-install-"));
  try {
    const built = path.join(root, "dist", "plugin");
    execFileSync(process.execPath, ["scripts/build.mjs", "engine", "plugin"], { cwd: repo, env: { ...process.env, SCHOLAY_BUILD_OUT: built }, stdio: "inherit" });
    for (const f of bundle.pluginFiles) await fs.access(path.join(built, f));
    for (const d of bundle.engineFolders) assert.ok((await fs.stat(path.join(built, d))).isDirectory(), d);
    assert.equal(await helperIn(built), windowsSandboxSha256);

    // The install script, run where dist/plugin is the folder just built.
    const vault = path.join(root, "Vault");
    execFileSync(process.execPath, [path.join(repo, "scripts", "install-plugin.mjs"), vault], { cwd: root, stdio: "ignore" });
    const installed = path.join(vault, ".obsidian", "plugins", "scholay-workbench");
    for (const d of bundle.engineFolders) assert.ok((await fs.stat(path.join(installed, d))).isDirectory(), d);
    assert.equal(await helperIn(installed), windowsSandboxSha256);

    // A new project's vault, made by an engine that runs from that plugin.
    const f = await engineFixture("scholay-install-engine-");
    try {
      const projects = new Projects(f.engine.store, f.engine.events, built, path.join(f.root, "data"));
      const project = path.join(root, "Project");
      assert.equal(await projects.installPlugin(project), true);
      const inProject = path.join(project, ".obsidian", "plugins", "scholay-workbench");
      for (const d of bundle.engineFolders) assert.ok((await fs.stat(path.join(inProject, d))).isDirectory(), d);
      assert.equal(await helperIn(inProject), windowsSandboxSha256);
    } finally {
      await f.close();
    }
  } finally {
    await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});
