// A project's vault folder is named "Scholay：" and the project's name, so Scholay's vaults stand apart in Obsidian.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { engineFixture } from "../helpers.ts";
import { projectFolderName } from "../../packages/core/project-folder.ts";

test("a project folder name is the prefix and the project's name, made safe, never prefixed twice", () => {
  assert.equal(projectFolderName("徽州古城建筑 - 毕业论文"), "Scholay：徽州古城建筑 - 毕业论文");
  assert.equal(projectFolderName("  Paper  one "), "Scholay：Paper one");
  assert.equal(projectFolderName("a/b: c?"), "Scholay：a b c");
  assert.equal(projectFolderName("Scholay：Thesis"), "Scholay：Thesis");
  assert.equal(projectFolderName("scholay: Thesis"), "Scholay：Thesis");
  assert.equal(projectFolderName("   "), "Scholay：Project");
  assert.equal(projectFolderName("《红楼梦》研究（1850—2025）"), "Scholay：《红楼梦》研究（1850—2025）");
});

test("a new project without a named folder is made in a folder with the prefix", async () => {
  const f = await engineFixture("scholay-folder-");
  const before = process.env.SCHOLAY_PROJECTS_ROOT;
  process.env.SCHOLAY_PROJECTS_ROOT = path.join(f.root, "projects");
  try {
    const p = await f.call("projects.create", { name: "茶马古道 - 小论文1" });
    assert.equal(path.basename(p.root), "Scholay：茶马古道 - 小论文1");
    assert.ok((await fs.stat(path.join(p.root, "scholay.project.json"))).isFile());
  } finally {
    if (before === undefined) delete process.env.SCHOLAY_PROJECTS_ROOT;
    else process.env.SCHOLAY_PROJECTS_ROOT = before;
    await f.close();
  }
});
