/**
 * An independent comparison of two PDF or two Word files, outside any project: the same module as the
 * engine's `outputs.compare` (`packages/engine/outputs/inspect.ts`), run on two files named here. Each file
 * is copied into a temporary folder and read there, by programs in the sandbox, with other programs than
 * the build used. It says what is the same, what differs, and what was not measured; it judges no layout.
 *
 * The reading programs (Poppler, LibreOffice) run only in the sandbox, which only macOS has for now. On Linux
 * and Windows a PDF is therefore not measured at all, and a Word file only by its own parts, until those
 * systems have a sandbox (roadmap A2): the script says so and ends with status 1 when nothing could be
 * compared. Before D3 the script ran Poppler directly; it no longer does.
 *
 *   npm run compare:outputs -- <reference.pdf|docx> <candidate.pdf|docx> [--json report.json]
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { compareOutputs } from "../packages/engine/outputs/inspect.ts";
import { translate } from "../packages/core/i18n.ts";

const [a, b, ...rest] = process.argv.slice(2);
if (!a || !b) {
  console.error("usage: compare-outputs <reference> <candidate> [--json report.json]");
  process.exit(2);
}
const jsonOut = rest[0] === "--json" ? rest[1] : null;
const say = (n: { text: string; vars?: Record<string, string | number> }) => translate("en", n.text, n.vars);
const cut = (s: string, n = 600) => (s.length > n ? `${s.slice(0, n)}…` : s);

const stage = fs.mkdtempSync(path.join(os.tmpdir(), "scholay-compare-"));
const r = await compareOutputs(path.resolve(a), path.resolve(b), { stage, deny: [], pixels: true, paginate: true });
for (const row of r.rows) {
  const label = `${row.via ? `laid out by ${row.via}: ` : ""}${row.label}`;
  const where = row.differ?.length ? `\n          ${row.unit ?? "position"}s that differ: ${row.differ.join(", ")}${row.differCount! > row.differ.length ? ` … (${row.differCount})` : ""}` : "";
  if (row.same) console.log(`same    ${label}: ${cut(row.reference, 110)}`);
  else if (!row.both) console.log(`ONE     ${label}: measured in the ${row.reference ? "reference" : "candidate"} only`);
  else console.log(`DIFFER  ${label}\n          reference: ${cut(row.reference)}\n          candidate: ${cut(row.candidate)}${where}`);
}
console.log(r.total ? `\n${r.same} of ${r.total} the same.` : "\nNothing could be compared: neither file could be measured here.");
for (const m of r.measured) console.log(say(m));
for (const m of r.notMeasured) console.log(`Not measured: ${m.facts.join("; ")}. ${say(m.why)}.`);
if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify({ reference: a, candidate: b, ...r }, null, 2));
if (!r.total) process.exitCode = 1;
