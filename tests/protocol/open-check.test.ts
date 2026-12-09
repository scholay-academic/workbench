// The open check a host applies immediately before it opens or shows a path (packages/protocol/open-check.ts and
// open-check-node.ts): the same module the engine applies, read again on real files.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import * as core from "../../packages/core/program-files.ts";
import * as rule from "../../packages/protocol/open-check.ts";
import { checkBeforeOpening, isFinderAlias as hostAlias } from "../../packages/protocol/open-check-node.ts";
import { guardHost, isFinderAlias as engineAlias } from "../../packages/engine/kernel/open-guard.ts";
import { scriptedHost } from "../helpers.ts";

const posix = process.platform !== "win32";

test("the engine and the protocol hold one rule, not two copies", () => {
  assert.equal(core.programReason, rule.programReason);
  assert.equal(core.programTypes, rule.programTypes);
  assert.equal(core.documentTypes, rule.documentTypes);
  assert.equal(engineAlias, hostAlias);
});

test("a host's check refuses a program and answers the resolved path of a document", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-open-check-"));
  try {
    const doc = path.join(dir, "report.pdf");
    await fs.writeFile(doc, "%PDF-1.4\n");
    const script = path.join(dir, "Start.command");
    await fs.writeFile(script, "echo hello\n");
    assert.deepEqual(await checkBeforeOpening(doc, "darwin"), { ok: true, path: await fs.realpath(doc) });
    const refused = await checkBeforeOpening(script, "darwin");
    assert.equal(refused.ok, false);
    assert.ok(!refused.ok && !refused.missing && refused.reason.kind === "type" && refused.reason.extension === "command");
    assert.deepEqual(await checkBeforeOpening(path.join(dir, "gone.pdf"), "darwin"), { ok: false, missing: true, path: path.join(dir, "gone.pdf") });
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("a file swapped in after the engine's check is refused by the host's check", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-open-check-"));
  try {
    const real = path.join(dir, "real.pdf");
    await fs.writeFile(real, "%PDF-1.4\n");
    const script = path.join(dir, "Start.command");
    await fs.writeFile(script, "echo hello\n");
    const { host, asked } = scriptedHost({ open: () => true });
    // The engine checks a document and sends its resolved path.
    assert.equal(await guardHost(host, "darwin").request("open", { path: real }), true);
    const sent = asked[0].params.path as string;
    // Between the check and the opening, the document is replaced with a link to a script.
    await fs.rm(real);
    await fs.symlink(script, real);
    const again = await checkBeforeOpening(sent, "darwin");
    assert.ok(!again.ok && !again.missing && again.reason.kind === "type" && again.reason.extension === "command");
    // And with an executable that names no document type, where a file has execute bits (not on Windows, where a
    // file runs by its type alone).
    if (!posix) return;
    await fs.rm(real);
    await fs.writeFile(real, "#!/bin/sh\necho hello\n", { mode: 0o755 });
    assert.equal((await checkBeforeOpening(sent, "linux")).ok, true, "an executable .pdf is still opened by its type");
    const bare = path.join(dir, "notes");
    await fs.writeFile(bare, "#!/bin/sh\n", { mode: 0o755 });
    const bareCheck = await checkBeforeOpening(bare, "linux");
    assert.ok(!bareCheck.ok && !bareCheck.missing && bareCheck.reason.kind === "executable");
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});
