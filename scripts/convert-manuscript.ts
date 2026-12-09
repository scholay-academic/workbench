/**
 * The conversion of a LaTeX manuscript to Markdown chapters, from the command
 * line, on a trial data folder. Without --write it only reports: each chapter
 * converted, written back as LaTeX and compared with the chapter it came from.
 * For trials on copies only.
 *
 *   npm run convert:manuscript -- <data folder> <project name or id> [--write] [--json <file>]
 */
import fs from "node:fs";
import { Engine, isLiveData } from "../packages/engine/engine.ts";
import { conversionPlan, convertManuscript } from "../packages/engine/manuscript/convert.ts";

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(name);
  return i < 0 ? undefined : args.splice(i, 2)[1];
};
const json = flag("--json");
const write = args.includes("--write");
const [dataDir, projectArg] = args.filter((a) => !a.startsWith("--"));
if (!dataDir || !projectArg) {
  console.error("usage: convert-manuscript <data folder> <project> [--write] [--json <file>]");
  process.exit(2);
}
if (isLiveData(dataDir)) throw new Error("This is the earlier app's live data; trials run on copies");

const engine = await Engine.open({ dataDir, autoExtract: false });
try {
  const project = engine.projects.list().find((p) => p.id === projectArg || p.name === projectArg) ?? engine.projects.list().find((p) => p.name.includes(projectArg));
  if (!project) throw new Error(`No project ${projectArg}`);
  const report = write ? await convertManuscript(engine, project.id) : await conversionPlan(engine, project.id);
  const m = report.macros as any;
  console.log(`${project.name}: ${report.entry}`);
  console.log(`  macros: headings ${m.headings.join(" > ")}; citations \\${m.cite}, with a locator \\${m.located}; note ${m.note ? `\\${m.note}` : "none"}; languages ${Object.entries(m.spans).map(([l, c]) => `${l} \\${c}`).join(", ") || "none"}`);
  for (const c of report.chapters) {
    console.log(
      `  ${c.latex} → ${c.markdown}: ${c.headings} headings, ${c.paragraphs} paragraphs, ${c.citations} citations, ${c.spans} language spans, ${c.notes} notes, ${c.comments} comments; kept as LaTeX: ${c.rawBlocks} blocks, ${c.rawInlines} spans, ${c.keptCommands} citations — ${c.differences.length ? `${c.differences.length} PARAGRAPHS DIFFER` : "comes back the same"}`,
    );
    for (const d of c.differences.slice(0, 3)) console.log(`      - ${JSON.stringify((d.original ?? "∅").slice(0, 200))}\n      + ${JSON.stringify((d.generated ?? "∅").slice(0, 200))}`);
  }
  console.log(`  every chapter comes back as it was: ${report.same ? "yes" : "NO"}; ${report.citations.works} works cited or listed, each as often as now: ${report.citations.same ? "yes" : `NO — ${report.citations.differing.map((d) => `${d.key} (${d.before ?? "–"} → ${d.after ?? "–"})`).join(", ")}`}; open proposals on the LaTeX chapters: ${report.openProposals}`);
  if (report.converted) console.log(`  converted: version recorded as change ${report.converted.changeId}`);
  if (json) fs.writeFileSync(json, JSON.stringify(report, null, 1));
} finally {
  engine.close();
}
