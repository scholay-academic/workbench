/**
 * A presentation as a candidate (distillation, 7.4): an editable PPTX, an
 * HTML preview of its content and the source it was made from, in a new
 * candidate folder each time. The deck's title makes the title slide. At most 80 slides, 12 bullets a slide, tables
 * of 10 columns by 20 rows, charts of 24 points.
 *
 * The PPTX is written by Pandoc, in the build sandbox: titles, bullets and
 * speaker notes are text that can be edited, and a table is a table. Pandoc
 * writes no chart object, so a chart goes into the PPTX as the table of its
 * numbers and is drawn only in the preview; the earlier app's renderer, which
 * made native charts, needs a library this repository does not carry.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod/v4";
import { tr } from "../../core/i18n.ts";
import type { Engine } from "../engine.ts";
import { OperationError } from "../errors.ts";
import { digest } from "../kernel/files.ts";
import { findProgram, readStaged, runSandboxed } from "./sandbox.ts";

export const SlideSchema = z.object({
  title: z.string().min(1).max(300),
  bullets: z.array(z.string().max(1000)).max(12).default([]),
  notes: z.string().max(5000).optional(),
  table: z.object({ headers: z.array(z.string().max(200)).min(1).max(10), rows: z.array(z.array(z.string().max(500)).max(10)).max(20) }).optional(),
  chart: z.object({ title: z.string().max(200).optional(), data: z.array(z.object({ label: z.string().max(100), value: z.number().finite() })).min(1).max(24) }).optional(),
});
export const DeckSchema = z.object({ title: z.string().min(1).max(300), author: z.string().max(200).optional(), slides: z.array(SlideSchema).min(1).max(80) });
export type Deck = z.infer<typeof DeckSchema>;

/** Text as Markdown reads it literally, on one line. */
const md = (s: string) => s.replace(/\s+/g, " ").trim().replace(/[\\`*_[\]<>#|@^~$&{}]/g, "\\$&").replace(/^([-+]|\d+[.)])(\s)/, "\\$1$2");
const html = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function table(headers: string[], rows: string[][]) {
  const width = headers.length;
  const line = (cells: string[]) => `| ${Array.from({ length: width }, (_, i) => md(cells[i] ?? "")).join(" | ")} |`;
  return [line(headers), `|${" --- |".repeat(width)}`, ...rows.map(line)].join("\n");
}

/** The deck as Pandoc reads it: a level-one heading a slide. */
export function deckMarkdown(deck: Deck) {
  const out = ["---", `title: ${JSON.stringify(deck.title)}`, ...(deck.author ? [`author: ${JSON.stringify(deck.author)}`] : []), "---", ""];
  for (const s of deck.slides) {
    out.push(`# ${md(s.title)}`, "");
    for (const b of s.bullets) out.push(`- ${md(b)}`);
    if (s.bullets.length) out.push("");
    if (s.table) out.push(table(s.table.headers, s.table.rows), "");
    if (s.chart) out.push(table([s.chart.title ?? "", ""], s.chart.data.map((d) => [d.label, String(d.value)])), "");
    if (s.notes) out.push("::: notes", ...s.notes.split(/\n{2,}/).map((p) => md(p)).flatMap((p) => [p, ""]), ":::", "");
  }
  return out.join("\n");
}

function chartSvg(data: { label: string; value: number }[]) {
  const max = Math.max(...data.map((d) => Math.abs(d.value)), 1);
  const row = 22;
  const bars = data
    .map((d, i) => {
      const w = Math.round((Math.abs(d.value) / max) * 360);
      return `<text x="150" y="${i * row + 15}" text-anchor="end" font-size="12">${html(d.label)}</text><rect x="158" y="${i * row + 4}" width="${w}" height="14" fill="#2F4D29"/><text x="${164 + w}" y="${i * row + 15}" font-size="12">${d.value}</text>`;
    })
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="${data.length * row + 6}" role="img">${bars}</svg>`;
}

/** The content of the deck on one page, for reading before the PPTX is opened. */
export function deckPreview(deck: Deck) {
  const slides = deck.slides
    .map((s, i) => {
      const parts = [`<h2><span>${i + 1}</span> ${html(s.title)}</h2>`];
      if (s.bullets.length) parts.push(`<ul>${s.bullets.map((b) => `<li>${html(b)}</li>`).join("")}</ul>`);
      if (s.table) parts.push(`<table><thead><tr>${s.table.headers.map((h) => `<th>${html(h)}</th>`).join("")}</tr></thead><tbody>${s.table.rows.map((r) => `<tr>${s.table!.headers.map((_, j) => `<td>${html(r[j] ?? "")}</td>`).join("")}</tr>`).join("")}</tbody></table>`);
      if (s.chart) parts.push(`${s.chart.title ? `<p class="caption">${html(s.chart.title)}</p>` : ""}${chartSvg(s.chart.data)}`);
      if (s.notes) parts.push(`<aside>${html(s.notes)}</aside>`);
      return `<section>${parts.join("")}</section>`;
    })
    .join("\n");
  return `<!doctype html><html><head><meta charset="utf-8"><title>${html(deck.title)}</title><style>body{font:16px/1.5 -apple-system,"PingFang SC",sans-serif;max-width:860px;margin:2em auto;color:#1f1f23}section{border:1px solid #d6d6d8;border-radius:8px;padding:1em 1.4em;margin:1em 0}h2 span{color:#99998f;font-weight:400;margin-right:.4em}table{border-collapse:collapse}td,th{border:1px solid #d6d6d8;padding:.2em .6em;text-align:left}aside{color:#61615a;border-top:1px dashed #d6d6d8;margin-top:.8em;padding-top:.6em;white-space:pre-wrap}.caption{color:#61615a;margin:.4em 0}</style></head><body><h1>${html(deck.title)}</h1>${deck.author ? `<p>${html(deck.author)}</p>` : ""}\n${slides}\n</body></html>\n`;
}

/** Make the deck in a new candidate folder: `deck.pptx`, `preview.html`, `deck.json`, `deck.md`, a manifest. */
export async function createDeck(engine: Engine, projectId: string, input: Deck) {
  const { project } = await engine.projects.open(projectId);
  const deck = DeckSchema.parse(input);
  const pandoc = findProgram("pandoc");
  if (!pandoc) throw new OperationError("unavailable", tr("{tool} is needed for this build and was not found"), { tool: "pandoc" });
  const id = randomUUID();
  const stage = path.join(engine.dataDir, "staging", `deck-${id}`);
  const folder = path.join(engine.dataDir, "candidates", projectId, `deck-${id}`);
  try {
    await fs.mkdir(stage, { recursive: true });
    await fs.writeFile(path.join(stage, "deck.md"), deckMarkdown(deck));
    await fs.writeFile(path.join(stage, "deck.json"), JSON.stringify(deck, null, 2));
    await fs.writeFile(path.join(stage, "preview.html"), deckPreview(deck));
    const log = path.join(stage, "log.txt");
    await fs.writeFile(log, "");
    const r = await runSandboxed(pandoc, ["--from", "markdown-smart", "--to", "pptx", "--slide-level", "1", "--output", "deck.pptx", "deck.md"], { cwd: stage, stage, deny: [project.root], log, limitMs: 120_000 });
    if (r.code !== 0) throw new OperationError("internal", `Pandoc could not write the presentation: ${(await readStaged(stage, log, "utf8").catch(() => "")).slice(-600)}`);
    // The files are copied out of staging as plain files, never moved with it: readStaged refuses a link whenever it is read.
    await fs.mkdir(folder, { recursive: true });
    const files = [];
    for (const name of ["deck.pptx", "preview.html", "deck.json", "deck.md"]) {
      const bytes = await readStaged(stage, name);
      await fs.writeFile(path.join(folder, name), bytes);
      files.push({ path: name, version: digest(bytes), size: bytes.length });
    }
    const manifest = {
      id,
      createdAt: Date.now(),
      title: deck.title,
      // The title slide Pandoc makes from the deck's title, and the slides after it.
      slides: deck.slides.length + 1,
      charts: deck.slides.filter((s) => s.chart).length,
      files,
      folder: `deck-${id}`,
      note: deck.slides.some((s) => s.chart) ? "A chart is in the PPTX as the table of its numbers; it is drawn in preview.html only." : undefined,
    };
    await fs.writeFile(path.join(folder, "manifest.json"), JSON.stringify(manifest, null, 2));
    await fs.rm(stage, { recursive: true, force: true });
    return manifest;
  } catch (e) {
    await fs.rm(stage, { recursive: true, force: true });
    await fs.rm(folder, { recursive: true, force: true });
    throw e;
  }
}
