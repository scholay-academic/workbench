// Builds the engine (one Node program) and the plugin (main.js, manifest, styles) into dist/plugin,
// and, when asked, the Claude Code plugin into dist/claude-code and the command `scholay` into dist/cli.
import * as esbuild from "esbuild";
import fs from "node:fs";
import path from "node:path";

const targets = process.argv.slice(2);
const version = JSON.parse(fs.readFileSync("package.json", "utf8")).version;
// A release build (scripts/release.mjs) states the engine bundle of its version, which a plugin installed without it downloads.
// Such a plugin is written into a folder of its own (SCHOLAY_PLUGIN_OUT), never into dist/plugin: the install
// script copies dist/plugin with the engine built from source, which a plugin expecting a download would offer to replace.
const bundle = process.env.SCHOLAY_ENGINE_BUNDLE ? JSON.parse(process.env.SCHOLAY_ENGINE_BUNDLE) : null;
// SCHOLAY_BUILD_OUT puts the engine and plugin elsewhere (a test builds and installs from a folder of its own).
const out = process.env.SCHOLAY_BUILD_OUT || "dist/plugin";
const pluginOut = process.env.SCHOLAY_PLUGIN_OUT || out;
if (bundle && path.resolve(pluginOut) === path.resolve(out)) {
  console.error("A plugin that carries an engine bundle's digest is built into SCHOLAY_PLUGIN_OUT, not into dist/plugin");
  process.exit(1);
}
// The package's version alone, in place of the module that reads package.json, so no bundle carries the rest of it.
const packageVersion = {
  name: "package-version",
  setup(b) {
    b.onLoad({ filter: /packages[\\/]protocol[\\/]package-version\.ts$/ }, () => ({
      contents: `export const packageVersion = ${JSON.stringify(version)};`,
      loader: "ts",
    }));
  },
};
/** The engine (one Node program), with what it needs beside itself, into a folder: the plugin's and the command's. */
async function engineInto(out) {
  fs.mkdirSync(out, { recursive: true });
  await esbuild.build({
    entryPoints: ["packages/engine/main.ts"],
    outfile: `${out}/engine.mjs`,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node23",
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
    plugins: [packageVersion],
    logLevel: "warning",
  });
  // The tool shim the agent starts: plain JavaScript, copied as it is.
  fs.copyFileSync("packages/engine/doors/mcp/shim.mjs", `${out}/shim.mjs`);
  // What the engine needs beside itself: the templates, the Word exporter's programs, and the guides.
  fs.rmSync(`${out}/templates`, { recursive: true, force: true });
  fs.cpSync("templates", `${out}/templates`, { recursive: true });
  // The genre profiles a project is made from.
  fs.rmSync(`${out}/profiles`, { recursive: true, force: true });
  fs.cpSync("profiles", `${out}/profiles`, { recursive: true });
  fs.rmSync(`${out}/writing`, { recursive: true, force: true });
  fs.cpSync("tools/writing", `${out}/writing`, { recursive: true, filter: (s) => !s.includes("__pycache__") && !s.includes("requirements") });
  // The layout model's program, which an edition's regions and figures come from.
  fs.rmSync(`${out}/sources`, { recursive: true, force: true });
  fs.cpSync("tools/sources", `${out}/sources`, { recursive: true, filter: (s) => !s.includes("__pycache__") });
  // What an assistant reads: Scholay's skills and the inherited domain guides.
  fs.rmSync(`${out}/resources`, { recursive: true, force: true });
  fs.cpSync("resources", `${out}/resources`, { recursive: true });
  // The Windows sandbox's helper, as committed (its SHA-256 is checked by the engine before each use).
  fs.rmSync(`${out}/windows-sandbox`, { recursive: true, force: true });
  fs.mkdirSync(`${out}/windows-sandbox`, { recursive: true });
  fs.copyFileSync("packaging/windows-sandbox/scholay-sandbox.exe", `${out}/windows-sandbox/scholay-sandbox.exe`);
  // The pinned lists of the two Python environments Scholay installs.
  fs.rmSync(`${out}/requirements`, { recursive: true, force: true });
  fs.cpSync("tools/requirements", `${out}/requirements`, { recursive: true });
}
if (targets.includes("engine")) await engineInto(out);
if (targets.includes("plugin")) {
  fs.mkdirSync(pluginOut, { recursive: true });
  await esbuild.build({
    entryPoints: ["apps/obsidian/main.ts"],
    outfile: `${pluginOut}/main.js`,
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "es2022",
    external: ["obsidian", "electron", "@codemirror/view", "@codemirror/state"],
    define: bundle ? { __SCHOLAY_ENGINE_BUNDLE__: JSON.stringify(bundle) } : {},
    plugins: [packageVersion],
    logLevel: "warning",
  });
  // The plugin's version is the package's.
  const manifest = JSON.parse(fs.readFileSync("apps/obsidian/manifest.json", "utf8"));
  fs.writeFileSync(`${pluginOut}/manifest.json`, JSON.stringify({ ...manifest, version }, null, 2) + "\n");
  fs.copyFileSync("apps/obsidian/styles.css", `${pluginOut}/styles.css`);
}
// The Claude Code plugin (docs/design/outside-agent-sessions.md): a local marketplace with the shim copied in.
if (targets.includes("claude-code")) {
  const cc = "dist/claude-code";
  fs.rmSync(cc, { recursive: true, force: true });
  fs.cpSync("integrations/claude-code", cc, { recursive: true, filter: (s) => !s.endsWith("README.md") });
  fs.copyFileSync("packages/engine/doors/mcp/shim.mjs", `${cc}/scholay/shim.mjs`);
  console.log(`built claude-code into ${cc}`);
}
// The command `scholay` (apps/cli), with its own copy of the engine beside it, so that dist/cli runs on its own.
if (targets.includes("cli")) {
  const cli = "dist/cli";
  await engineInto(cli);
  await esbuild.build({
    entryPoints: ["apps/cli/main.ts"],
    outfile: `${cli}/scholay.mjs`,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node23",
    banner: { js: "#!/usr/bin/env node" },
    plugins: [packageVersion],
    logLevel: "warning",
  });
  fs.chmodSync(`${cli}/scholay.mjs`, 0o755);
  console.log(`built cli into ${cli}`);
}
if (targets.includes("engine")) console.log(`built engine into ${out}`);
if (targets.includes("plugin")) console.log(`built plugin into ${pluginOut}`);
