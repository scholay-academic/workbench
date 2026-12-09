// Tool installation. The package installed here is made on this computer, so nothing is downloaded: the test shows
// the environment is built beside its place, checked, and only then put there. A real installation from the
// Python Package Index is the same steps with the default index.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { engineFixture } from "../helpers.ts";
import { installCommandOf, systemOf } from "../../packages/core/platform.ts";
import { sandboxState } from "../../packages/engine/outputs/sandbox.ts";
import { findProgram, pythonNames, venvPython } from "../../packages/engine/kernel/platform.ts";

/** A Python new enough for the pinned wheels, under the names the engine looks for on this system, with its version checked. */
const base =
  pythonNames()
    .map((n) => findProgram(n))
    .find((p) => {
      if (!p) return false;
      try {
        return /^3\.1[123]\./.test(execFileSync(p, ["-c", "import platform; print(platform.python_version())"], { encoding: "utf8" }).trim());
      } catch {
        return false;
      }
    }) ?? null;

/** A wheel of one module, written by Python's own zipfile. */
function wheel(dir: string, name: string, version: string) {
  const script = `
import zipfile, sys
d, name, version = sys.argv[1:4]
info = f"{name}-{version}.dist-info"
with zipfile.ZipFile(f"{d}/{name}-{version}-py3-none-any.whl", "w") as z:
    z.writestr(f"{name}/__init__.py", "value = 42\\n")
    z.writestr(f"{info}/METADATA", f"Metadata-Version: 2.1\\nName: {name}\\nVersion: {version}\\n")
    z.writestr(f"{info}/WHEEL", "Wheel-Version: 1.0\\nGenerator: test\\nRoot-Is-Purelib: true\\nTag: py3-none-any\\n")
    z.writestr(f"{info}/RECORD", "")
`;
  execFileSync(base!, ["-c", script, dir, name, version]);
}

test("what Scholay uses is listed with how each is installed", async () => {
  const f = await engineFixture("scholay-tools-status-");
  try {
    const tools = await f.call("tools.status", {});
    assert.deepEqual(tools.map((t: any) => [t.id, t.install === "scholay"]), [["writing", true], ["analysis", true], ["sources", true], ["pandoc", false], ["poppler", false], ["tesseract", false], ["libreoffice", false], ["imagemagick", false], ["sandbox", false], ["tex", false]]);
    // The sandbox: found where it can run, else the reason nothing is built.
    const sandbox = tools.find((t: any) => t.id === "sandbox");
    const state = await sandboxState();
    assert.equal(sandbox.found, state.backend ? state.program : null);
    if (!state.backend) assert.equal(sandbox.detail, state.reason);
    // The install command only where the program is missing, never where it is there and blocked.
    assert.equal(sandbox.command, !state.backend && state.vars?.command ? state.vars.command : undefined);
    // The layout environment counts as there only with the model's weights beside it.
    assert.equal(tools.find((t: any) => t.id === "sources").found, null);
    assert.equal(tools.find((t: any) => t.id === "imagemagick").command, installCommandOf("imagemagick", systemOf(process.platform)));
    assert.equal(tools.find((t: any) => t.id === "writing").found, null);
    assert.equal(tools.find((t: any) => t.id === "tex").install, "manual");
    assert.equal(tools.find((t: any) => t.id === "libreoffice").command, installCommandOf("libreoffice", systemOf(process.platform)));
    assert.equal(installCommandOf("libreoffice", "darwin"), "brew install --cask libreoffice");
    // An assistant can see what is there; installing is a person's step, confirmed.
    assert.deepEqual(["tools.status", "tools.install"].map((n) => f.engine.catalogue.get(n).policy), ["free", "never"]);
    await assert.rejects(f.call("tools.install", { id: "writing" }), /confirmation/);
    await assert.rejects(f.call("tools.install", { id: "tex", confirmed: true }), /does not install/);
    await assert.rejects(f.call("tools.install", { id: "nothing", confirmed: true }), /no such tool/);
    await f.call("engine.setOffline", { offline: true });
    await assert.rejects(f.call("tools.install", { id: "writing", confirmed: true }), /offline/);
  } finally {
    await f.close();
  }
});

test("a Python environment is built from its pinned list, checked, and then put in place", { skip: base ? false : "needs Python 3.12 or 3.13" }, async () => {
  const f = await engineFixture("scholay-tools-install-");
  const wheels = path.join(f.root, "wheels");
  await fs.mkdir(wheels);
  wheel(wheels, "scholaydemo", "1.0");
  process.env.SCHOLAY_PIP_ARGS = `--no-index --find-links ${wheels}`;
  process.env.SCHOLAY_REQUIREMENTS_WRITING = "scholaydemo==1.0";
  process.env.SCHOLAY_REQUIREMENTS_ANALYSIS = "scholaydemo==1.0 notthere==9.9";
  try {
    const done = await f.call("tools.install", { id: "writing", confirmed: true });
    const python = venvPython(path.join(await fs.realpath(path.join(f.root, "data")), "tools", "writing"));
    assert.equal(await fs.realpath(path.dirname(done.found)), await fs.realpath(path.dirname(python)));
    assert.match(done.detail, /^Python 3\.\d+\.\d+, 1 packages$/);
    assert.equal(execFileSync(done.found, ["-c", "import scholaydemo; print(scholaydemo.value)"], { encoding: "utf8" }).trim(), "42");
    const ready = JSON.parse(await fs.readFile(path.join(f.root, "data", "tools", "writing", "ready.json"), "utf8"));
    assert.deepEqual([ready.id, ready.requirements, ready.packages], ["writing", ["scholaydemo==1.0"], ["scholaydemo==1.0"]]);
    // Builds find the exporter's Python where they look for it.
    assert.equal(await fs.realpath(f.engine.outputs.tools().python!), await fs.realpath(python));
    // A list that cannot be met leaves nothing in place and nothing half-made.
    await assert.rejects(f.call("tools.install", { id: "analysis", confirmed: true }), /installation failed/);
    assert.equal(f.engine.tools.python("analysis"), null);
    assert.equal((await fs.readdir(path.join(f.root, "data", "tools", "environments"))).filter((n) => n.startsWith("analysis-")).length, 0);
    assert.match(await fs.readFile(path.join(f.root, "data", "tools", "install-analysis.log"), "utf8"), /notthere/);
    // Installed again, the new environment takes the place; the earlier one is still on disk.
    await f.call("tools.install", { id: "writing", confirmed: true });
    assert.equal((await fs.readdir(path.join(f.root, "data", "tools", "environments"))).filter((n) => n.startsWith("writing-")).length, 2);
  } finally {
    for (const k of ["SCHOLAY_PIP_ARGS", "SCHOLAY_REQUIREMENTS_WRITING", "SCHOLAY_REQUIREMENTS_ANALYSIS"]) delete process.env[k];
    await f.close();
  }
});
