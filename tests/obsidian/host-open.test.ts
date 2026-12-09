// The plugin's host checks a path again immediately before it opens, shows or opens it as a vault
// (apps/obsidian/host.ts and open-check.ts, protocol README "A host checks again"), on real files.
// The obsidian module is stood in for by what host.ts and the plugin's i18n read; Electron by a shell that records
// what it was handed.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { register } from "node:module";
import os from "node:os";
import path from "node:path";

const obsidian = `export const getLanguage = () => globalThis.__scholayLanguage ?? 'en';
export class Modal { constructor(app) { this.app = app; } open() {} close() {} }
export class Setting { constructor() {} }`;
const hooks = `export async function resolve(specifier, context, next) {
  if (specifier === "obsidian") return { url: "data:text/javascript," + encodeURIComponent(${JSON.stringify(obsidian)}), shortCircuit: true };
  return next(specifier, context);
}`;
register("data:text/javascript," + encodeURIComponent(hooks), import.meta.url);

const handed: { fn: string; path: string }[] = [];
(globalThis as any).require = (id: string) => {
  if (id !== "electron") throw new Error(`no module ${id}`);
  return {
    shell: {
      openPath: async (p: string) => (handed.push({ fn: "open", path: p }), ""),
      showItemInFolder: (p: string) => void handed.push({ fn: "reveal", path: p }),
    },
    ipcRenderer: { sendSync: (_channel: string, p: string) => (handed.push({ fn: "openVault", path: p }), true) },
  };
};

const { hostFunctions } = await import("../../apps/obsidian/host.ts");
const { checkedPath, refusalMessage } = await import("../../apps/obsidian/open-check.ts");
const handlers = hostFunctions({} as any);
/** Answer one host request as the connection does: the handler's answer, or its error. */
const ask = (name: string, params: { path: string }) => Promise.resolve(handlers[name](params, { id: 1, name }));
const host = {
  open: (p: { path: string }) => ask("open", p),
  reveal: (p: { path: string }) => ask("reveal", p),
  openVault: (p: { path: string }) => ask("openVault", p),
};

async function withFiles(fn: (dir: string) => Promise<void>) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-host-open-"));
  handed.length = 0;
  try {
    await fn(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
    (globalThis as any).__scholayLanguage = undefined;
  }
}

test("the host opens, shows and opens as a vault only the path the check resolved", async () => {
  await withFiles(async (dir) => {
    const doc = path.join(dir, "report.pdf");
    await fs.writeFile(doc, "%PDF-1.4\n");
    const link = path.join(dir, "link.pdf");
    await fs.symlink(doc, link);
    const folder = path.join(dir, "Project");
    await fs.mkdir(folder);
    assert.equal(await host.open({ path: link }), true);
    assert.equal(await host.reveal({ path: doc }), true);
    assert.equal(await host.openVault({ path: folder }), true);
    assert.deepEqual(handed, [
      { fn: "open", path: await fs.realpath(doc) },
      { fn: "reveal", path: await fs.realpath(doc) },
      { fn: "openVault", path: await fs.realpath(folder) },
    ]);
  });
});

test("the host refuses a program, an executable and a missing path with an error in plain words, handing nothing on", async () => {
  await withFiles(async (dir) => {
    const script = path.join(dir, "Start.exe");
    await fs.writeFile(script, "echo hello\n");
    const app = path.join(dir, "Tool.app");
    await fs.mkdir(app);
    const bare = path.join(dir, "notes");
    await fs.writeFile(bare, "#!/bin/sh\n", { mode: 0o755 });
    await assert.rejects(host.open({ path: script }), /Scholay does not open or show Start\.exe: a file of type \.exe runs a program/);
    await assert.rejects(host.reveal({ path: script }), /Scholay does not open or show Start\.exe/);
    // A folder named .app is a program on macOS only; .exe is refused on every system (Wine runs it on macOS and Linux).
    if (process.platform === "darwin")
      await assert.rejects(host.openVault({ path: app }), /Scholay does not open or show Tool\.app: a file of type \.app/);
    if (process.platform !== "win32")
      await assert.rejects(host.open({ path: bare }), /Scholay does not open or show notes: it is marked as a program that can run/);
    await assert.rejects(host.open({ path: path.join(dir, "gone.pdf") }), /There is nothing to open at .*gone\.pdf/);
    assert.deepEqual(handed, []);
  });
});

test("a document swapped for a link to a script after the engine's check is refused at the host", { skip: process.platform === "win32" }, async () => {
  await withFiles(async (dir) => {
    const doc = path.join(dir, "report.pdf");
    const script = path.join(dir, "Start.exe");
    await fs.writeFile(script, "echo hello\n");
    await fs.symlink(script, doc);
    await assert.rejects(host.open({ path: doc }), /Scholay does not open or show report\.pdf: a file of type \.exe/);
    assert.deepEqual(handed, []);
  });
});

test("the refusal is shown in the person's language, with the engine's own words", async () => {
  await withFiles(async (dir) => {
    const script = path.join(dir, "Start.exe");
    await fs.writeFile(script, "echo hello\n");
    (globalThis as any).__scholayLanguage = "zh";
    await assert.rejects(checkedPath(script), (e: Error) => e.message.startsWith("Scholay 不会打开或显示 Start.exe") && !e.message.includes("{"));
    (globalThis as any).__scholayLanguage = "ja";
    assert.match(refusalMessage({ ok: false, missing: false, path: script, reason: { kind: "alias", name: "Old" } }), /^Scholay は Old を/);
    assert.match(refusalMessage({ ok: false, missing: true, path: "/x/gone.pdf" }), /\/x\/gone\.pdf/);
  });
});
