// A project is a vault of its own or one folder of the Scholay Workbench vault; its paths move between the two forms.
import test from "node:test";
import assert from "node:assert/strict";
import { projectAtVaultPath, relativeInside, toProjectPath, toVaultPath } from "../../packages/core/vault-paths.ts";

const vault = "/Users/a/Documents/Scholay Workbench";
const thesis = "/Users/a/Documents/Scholay Workbench/Projects/Scholay：徽州古城建筑 - 毕业论文";

test("a project's own vault: paths are the same in both forms", () => {
  assert.equal(toVaultPath(thesis, thesis, "manuscript/chapters/01.md"), "manuscript/chapters/01.md");
  assert.equal(toProjectPath(thesis, thesis, "manuscript/chapters/01.md"), "manuscript/chapters/01.md");
});

test("a project folder in the Workbench vault: the folder is put before or taken off", () => {
  assert.equal(toVaultPath(vault, thesis, "manuscript/chapters/01.md"), "Projects/Scholay：徽州古城建筑 - 毕业论文/manuscript/chapters/01.md");
  assert.equal(toProjectPath(vault, thesis, "Projects/Scholay：徽州古城建筑 - 毕业论文/manuscript/chapters/01.md"), "manuscript/chapters/01.md");
  assert.equal(toProjectPath(vault, thesis, "Projects/Scholay：茶马古道 - 小论文1/manuscript/chapters/01.md"), null);
  assert.equal(toProjectPath(vault, thesis, "Projects/Scholay：徽州古城建筑 - 毕业论文/../Scholay：茶马古道/x.md"), null);
  assert.equal(toVaultPath(vault, thesis, "../x.md"), null);
  // A project outside the vault has no vault paths.
  assert.equal(toVaultPath(vault, "/Users/a/Elsewhere/P", "x.md"), null);
});

test("a folder is inside another only at a path boundary", () => {
  assert.equal(relativeInside("/a/b", "/a/b/c"), "c");
  assert.equal(relativeInside("/a/b", "/a/bc"), null);
  assert.equal(relativeInside("/a/b/", "/a//b"), "");
});

test("the project of a vault path is the one whose folder holds it", () => {
  const projects = [
    { id: "t", root: thesis },
    { id: "d", root: `${vault}/Projects/Scholay：茶马古道 - 小论文1` },
  ];
  assert.equal(projectAtVaultPath(vault, projects, "Projects/Scholay：茶马古道 - 小论文1/notes/a.md")?.id, "d");
  assert.equal(projectAtVaultPath(vault, projects, "Projects/Scholay：徽州古城建筑 - 毕业论文/manuscript/manuscript.yaml")?.id, "t");
  assert.equal(projectAtVaultPath(vault, projects, "Welcome.md"), null);
});
