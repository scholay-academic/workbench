/**
 * One build from the command line, on a trial data folder: prints the steps
 * as they pass, then the checks, the outputs and where the candidate is.
 * For trials on copies only.
 *
 *   npm run build:outputs -- <data folder> <project name or id> <pdf,word,html,ppt>
 */
import { Engine, isLiveData } from "../packages/engine/engine.ts";

const [dataDir, projectArg, formats] = process.argv.slice(2);
if (!dataDir || !projectArg || !formats) {
  console.error("usage: build-outputs <data folder> <project> <pdf,word,html,ppt>");
  process.exit(2);
}
if (isLiveData(dataDir)) throw new Error("This is the earlier app's live data; trials run on copies");

const engine = await Engine.open({ dataDir, autoExtract: false });
try {
  const project = engine.projects.list().find((p) => p.id === projectArg || p.name === projectArg);
  if (!project) throw new Error(`No project ${projectArg}`);
  console.log("tools:", JSON.stringify(engine.outputs.tools()));
  const seen = new Set<string>();
  engine.events.on((e: any) => {
    if (e.type !== "outputs/changed") return;
    void engine.outputs.get(project.id, e.buildId).then((b) => {
      for (const s of b.steps) {
        const key = `${s.name}:${s.status}`;
        if (s.status === "pending" || seen.has(key)) continue;
        seen.add(key);
        console.log(`  ${s.name}: ${s.status}${s.detail ? ` — ${s.detail.split("\n")[0]}` : ""}${s.endedAt && s.startedAt ? ` (${((s.endedAt - s.startedAt) / 1000).toFixed(1)} s)` : ""}`);
      }
    });
  });
  const started = await engine.outputs.start(project.id, formats.split(","));
  await engine.outputs.settled(project.id);
  await new Promise((r) => setTimeout(r, 200));
  const b = await engine.outputs.get(project.id, started.id);
  console.log(`\nbuild ${b.id}: ${b.status}${b.error ? `\n${b.error}` : ""}`);
  console.log(`inputs: ${Object.keys(b.inputs).length}; generated: ${Object.keys(b.generated ?? {}).length}; template: ${b.template ?? b.templateVersion ?? "the project's own"}`);
  for (const c of b.review?.structural?.checks ?? []) console.log(`  check ${c.id}: ${c.ok ? "ok" : "FAILED"} — ${c.detail}`);
  for (const o of b.outputs) console.log(`  output ${o.path} (${o.size} bytes, ${o.version.slice(0, 12)})`);
  console.log(`candidate: ${engine.outputs.candidateDir(project.id, b.id)}`);
} finally {
  engine.close();
}
