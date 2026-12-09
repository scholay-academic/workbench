// Builds the engine (one Node program) and the plugin (main.js, manifest, styles) into dist/plugin,
// and, when asked, the Claude Code plugin into dist/claude-code.
import * as esbuild from "esbuild";
import fs from "node:fs";

const targets = process.argv.slice(2);
const out = "dist/plugin";
fs.mkdirSync(out, { recursive: true });
if (targets.includes("engine"))
  await esbuild.build({
    entryPoints: ["packages/engine/main.ts"],
    outfile: `${out}/engine.mjs`,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node23",
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
    logLevel: "warning",
  });
// The tool shim the agent starts: plain JavaScript, copied as it is.
if (targets.includes("engine")) {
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
  // The pinned lists of the two Python environments Scholay installs.
  fs.rmSync(`${out}/requirements`, { recursive: true, force: true });
  fs.cpSync("tools/requirements", `${out}/requirements`, { recursive: true });
}
if (targets.includes("plugin")) {
  await esbuild.build({
    entryPoints: ["apps/obsidian/main.ts"],
    outfile: `${out}/main.js`,
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "es2022",
    external: ["obsidian", "electron", "@codemirror/view", "@codemirror/state"],
    logLevel: "warning",
  });
  fs.copyFileSync("apps/obsidian/manifest.json", `${out}/manifest.json`);
  fs.copyFileSync("apps/obsidian/styles.css", `${out}/styles.css`);
}
// The Claude Code plugin (docs/design/outside-agent-sessions.md): a local marketplace with the shim copied in.
if (targets.includes("claude-code")) {
  const cc = "dist/claude-code";
  fs.rmSync(cc, { recursive: true, force: true });
  fs.cpSync("integrations/claude-code", cc, { recursive: true, filter: (s) => !s.endsWith("README.md") });
  fs.copyFileSync("packages/engine/doors/mcp/shim.mjs", `${cc}/scholay/shim.mjs`);
  console.log(`built claude-code into ${cc}`);
}
const here = targets.filter((x) => x !== "claude-code");
if (here.length) console.log(`built ${here.join(", ")} into ${out}`);
