// Every interface message is written in English through t() (plugin) or tr()
// (engine) and translated in locales/zh.json and locales/ja.json. This check
// fails when a message is missing from a catalogue, when a catalogue holds a
// message no source uses, or when placeholders differ.
import fs from "node:fs";
import path from "node:path";

const roots = ["packages", "apps"];
const call = /\b(?:t|tr|tc)\(\s*(["'`])((?:\\.|(?!\1).)*)\1/g;
const plural = /\btc\(\s*[^,]+,\s*(["'`])((?:\\.|(?!\1).)*)\1\s*,\s*(["'`])((?:\\.|(?!\3).)*)\3/g;
const marked = /\/\*\s*i18n\s*\*\/\s*(["'`])((?:\\.|(?!\1).)*)\1/g;
const used = new Set();
function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.(ts|mjs)$/.test(e.name)) {
      const text = fs.readFileSync(p, "utf8");
      for (const re of [call, marked]) for (const m of text.matchAll(re)) used.add(JSON.parse(`"${m[2].replace(/"/g, '\\"').replace(/\\'/g, "'")}"`));
      for (const m of text.matchAll(plural)) { used.add(m[2]); used.add(m[4]); }
    }
  }
}
for (const r of roots) if (fs.existsSync(r)) walk(r);
if (process.argv.includes("--list")) { console.log(JSON.stringify([...used].sort(), null, 1)); process.exit(0); }
const vars = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");
let problems = 0;
for (const locale of ["zh", "ja"]) {
  const catalogue = JSON.parse(fs.readFileSync(`locales/${locale}.json`, "utf8"));
  for (const key of used) {
    if (!(key in catalogue)) { console.error(`${locale}: missing "${key}"`); problems++; }
    else if (vars(key) !== vars(catalogue[key])) { console.error(`${locale}: placeholders differ in "${key}"`); problems++; }
  }
  for (const key of Object.keys(catalogue))
    if (!used.has(key)) { console.error(`${locale}: unused "${key}"`); problems++; }
}
if (problems) { console.error(`${problems} problem(s) in the catalogues`); process.exit(1); }
console.log(`${used.size} messages, translated in zh and ja`);
