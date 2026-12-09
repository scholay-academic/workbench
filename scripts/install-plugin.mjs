// Installs the built plugin into a vault and enables it.
//   node scripts/install-plugin.mjs <vault> [dataDir]
// With dataDir, the plugin's settings point the engine at that data folder.
import fs from "node:fs";
import path from "node:path";

const vault = process.argv[2];
if (!vault) {
  console.error("Name a vault: node scripts/install-plugin.mjs <vault> [dataDir]");
  process.exit(2);
}
const config = path.join(vault, ".obsidian");
const dir = path.join(config, "plugins", "scholay-workbench");
fs.mkdirSync(dir, { recursive: true });
for (const f of ["main.js", "engine.mjs", "shim.mjs", "manifest.json", "styles.css"]) fs.copyFileSync(path.join("dist/plugin", f), path.join(dir, f));
for (const d of ["templates", "profiles", "writing", "sources", "resources", "requirements"]) {
  fs.rmSync(path.join(dir, d), { recursive: true, force: true });
  fs.cpSync(path.join("dist/plugin", d), path.join(dir, d), { recursive: true });
}
if (process.argv[3]) {
  const data = path.join(dir, "data.json");
  const now = fs.existsSync(data) ? JSON.parse(fs.readFileSync(data, "utf8")) : {};
  fs.writeFileSync(data, JSON.stringify({ ...now, dataDir: path.resolve(process.argv[3]) }, null, 2));
}
const list = path.join(config, "community-plugins.json");
const enabled = fs.existsSync(list) ? JSON.parse(fs.readFileSync(list, "utf8")) : [];
if (!enabled.includes("scholay-workbench")) enabled.push("scholay-workbench");
fs.writeFileSync(list, JSON.stringify(enabled, null, 2));
console.log(`installed into ${dir}`);
