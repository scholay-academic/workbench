/**
 * The citation check and the citation map of one project, from the command
 * line, on a trial data folder. Reads only; for trials on copies.
 *
 *   npm run check:citations -- <data folder> <project name or id> [--json <file>] [--row <history row>] [--add-records]
 *
 * --add-records makes a record for each cited work that has none, from its
 * bibliography entry, and prints the check again.
 */
import fs from "node:fs";
import { Engine, isLiveData } from "../packages/engine/engine.ts";

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(name);
  return i < 0 ? undefined : args.splice(i, 2)[1];
};
const json = flag("--json");
const rowId = flag("--row");
const add = args.includes("--add-records");
const [dataDir, projectArg] = args.filter((a) => !a.startsWith("--"));
if (!dataDir || !projectArg) {
  console.error("usage: check-citations <data folder> <project> [--json <file>] [--row <history row>] [--add-records]");
  process.exit(2);
}
if (isLiveData(dataDir)) throw new Error("This is the earlier app's live data; trials run on copies");

const engine = await Engine.open({ dataDir, autoExtract: false });
try {
  const project = engine.projects.list().find((p) => p.id === projectArg || p.name === projectArg || p.name.includes(projectArg));
  if (!project) throw new Error(`No project ${projectArg}`);
  const print = async () => {
    const report = await engine.citations.check(project.id);
    const count = (xs: string[]) => Object.entries(xs.reduce<Record<string, number>>((m, x) => ((m[x] = (m[x] ?? 0) + 1), m), {})).map(([k, n]) => `${k} ${n}`).join(", ");
    console.log(`${project.name}: ${report.manuscript ?? "no manuscript"} (${report.basis})${report.note ? ` — ${report.note}` : ""}`);
    console.log(`  cited and found: ${report.cited.length} (${count(report.cited.map((c) => `${c.confidence} by ${c.by}`))})`);
    console.log(`    roles: ${count(report.cited.map((c) => `${c.role ?? "no role"}${c.inScope ? "" : ", not in scope"}`))}; without a file: ${report.cited.filter((c) => c.noFile).length}`);
    console.log(`  cited with no record: ${report.missing.length}`);
    for (const m of report.missing) console.log(`    ${m.key} (${m.uses ?? "listed"})${m.hasEntry ? "" : " — not in the bibliography file"}`);
    console.log(`  in scope but uncited: ${report.uncited.length} (${count(report.uncited.map((u) => `${u.role ?? "no role"}${u.holdsFile ? ", file in the project" : ""}`))})`);
    return report;
  };
  let report = await print();
  let added;
  if (add) {
    added = await engine.citations.addRecords(project.id);
    console.log(`\nrecords made: ${added.made.length}; already there: ${added.alreadyThere.length}; skipped: ${added.skipped.length}`);
    for (const s of added.skipped) console.log(`    ${s.key}: ${s.reason}`);
    console.log("");
    report = await print();
  }
  const map = await engine.citations.map(project.id, rowId);
  console.log(`  map${rowId ? ` at ${rowId}` : ""}: ${map.chapters.length} chapters, ${map.chapters.reduce((n, c) => n + c.sentences.length, 0)} citing sentences, ${map.sources.length} works${map.since ? `; since ${map.since.rowId}: ${map.chapters.reduce((n, c) => n + c.sentences.filter((s) => s.fresh).length, 0)} new or reworded, ${map.sources.filter((s) => s.fresh).length} newly cited, ${map.since.dropped.length} dropped` : ""}${map.note ? ` — ${map.note}` : ""}`);
  if (json) fs.writeFileSync(json, JSON.stringify({ project: { id: project.id, name: project.name }, report, map, added }, null, 1));
} finally {
  engine.close();
}
