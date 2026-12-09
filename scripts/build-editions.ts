/**
 * Build the editions of a library on a trial data folder, and report.
 *
 *   SCHOLAY_SOURCES_PYTHON=<python> SCHOLAY_LAYOUT_MODEL=<folder> \
 *     npm run build:editions -- <data folder> [--only <assetId>,<assetId>] [--limit <n>] [--again]
 *
 * Without the two variables the engine looks for the layout environment it
 * installed; without either, editions are made from the text alone. The engine
 * refuses the earlier app's live folders; use a copy (`npm run trial:copy`).
 * A file whose edition is already from the current rules is left as it is,
 * unless --again. Edition tasks a stopped run left queued in the data folder
 * are run too, as the engine always does.
 * Writes `editions-report.json` beside the data folder: one line per file with
 * its pages, figures, pages recognised, what is in doubt, and how long it took.
 */
import fs from "node:fs";
import path from "node:path";
import { Engine } from "../packages/engine/engine.ts";

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const dataArg = args.find((a, i) => !a.startsWith("--") && !["--only", "--limit"].includes(args[i - 1]));
if (!dataArg) {
  console.error("Name a trial data folder: npm run build:editions -- <data folder> [--only ids] [--limit n]");
  process.exit(2);
}
const dataDir = path.resolve(dataArg);
const engine = await Engine.open({ dataDir, autoExtract: false, autoEdition: false });
const only = opt("--only")?.split(",").filter(Boolean);
const limit = Number(opt("--limit") ?? Infinity);

const pdfs = engine.store
  .assets()
  .filter((a) => !a.missing && /\.pdf$/i.test(a.name) && (!only || only.includes(a.id)))
  .slice(0, limit);
const titles = new Map(engine.store.assets().map((a) => [a.id, engine.store.item(a.itemId)?.title ?? a.name]));
const report: Record<string, unknown>[] = [];
const started = new Map<string, number>();
let total = pdfs.length;
let finished = 0;

engine.events.on((e) => {
  if (e.type !== "tasks/changed") return;
  const t = e.task as { id: string; kind: string; state: string; params: { assetId: string }; result?: any; error?: string };
  if (t.kind !== "edition") return;
  if (t.state === "running" && !started.has(t.id)) started.set(t.id, Date.now());
  if (t.state !== "done" && t.state !== "failed" && t.state !== "cancelled") return;
  finished++;
  const seconds = Math.round((Date.now() - (started.get(t.id) ?? Date.now())) / 1000);
  const row = { assetId: t.params.assetId, title: titles.get(t.params.assetId), state: t.state, seconds, ...(t.result ?? {}), ...(t.error ? { error: t.error } : {}) };
  report.push(row);
  console.log(
    `[${finished}/${total}] ${t.state} ${seconds}s  ${String(titles.get(t.params.assetId)).slice(0, 48)}` +
      (t.result ? `  pages ${t.result.pages}, figures ${t.result.figures}, recognised ${t.result.recognised}, laid out ${t.result.laidOut}${t.result.doubts?.length ? `, doubts: ${t.result.doubts.join("; ")}` : ""}` : `  ${t.error ?? ""}`),
  );
});

// A text layer read by older rules is read again first, so the editions are made from the current one.
const reread = engine.sources.queueMissingExtractions();
if (reread) {
  console.log(`Reading the text layer of ${reread} PDFs again first.`);
  await engine.tasks.idle();
}

let queued = 0;
const again = args.includes("--again");
for (const a of pdfs) {
  if (!again && (await engine.editions.read(a.id).catch(() => null))?.current) continue;
  if (engine.editions.queue(a.id, again)) queued++;
}
const left = engine.tasks.list("queued").filter((t) => t.kind === "edition").length;
console.log(`Queued ${queued} of ${pdfs.length} PDFs; ${left} edition tasks waiting in all.`);
total = finished + left + engine.tasks.list("running").filter((t) => t.kind === "edition").length;
await engine.tasks.idle();
fs.writeFileSync(path.join(path.dirname(dataDir), "editions-report.json"), JSON.stringify(report, null, 1) + "\n");
engine.close();
console.log(`Done: ${report.filter((r) => r.state === "done").length} built, ${report.filter((r) => r.state === "failed").length} failed.`);
