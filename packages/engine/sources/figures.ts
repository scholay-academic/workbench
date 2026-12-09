/**
 * Figures for an edition: which regions are figures worth cutting out, and
 * how a cut-out is cleaned. Cleaning is plain image processing with
 * ImageMagick, no model: a line drawing gets its paper tone whitened, its lines
 * darkened, its slant straightened and its empty margin trimmed; a photograph
 * printed in black and white loses its colour cast and has its contrast
 * evened; a colour picture only has its levels evened.
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Box } from "../../core/sources.ts";
import { renameOver } from "../kernel/files.ts";
import type { Region } from "../../core/edition.ts";
import { run } from "./tools.ts";

export type FigureRegion = { page: number; box: Box; kind: "figure" | "table" };
export type Cleaned = "drawing" | "grey" | "colour";

const iou = (a: Box, b: Box) => {
  const x0 = Math.max(a.x, b.x), y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.w, b.x + b.w), y1 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
};

/**
 * The figures and tables of a document worth cutting out: not specks, and not
 * a stamp or logo that sits in the same place on many pages.
 */
export function chooseFigures(pages: { page: number; regions: Region[] }[]): FigureRegion[] {
  const all: FigureRegion[] = [];
  for (const p of pages)
    for (const r of p.regions)
      if ((r.kind === "figure" || r.kind === "table") && r.box.w * r.box.h >= 0.004 && Math.min(r.box.w, r.box.h) >= 0.03)
        all.push({ page: p.page, box: r.box, kind: r.kind });
  const minRepeats = Math.max(3, Math.ceil(pages.length * 0.3));
  return all.filter((f) => all.filter((g) => g.page !== f.page && iou(f.box, g.box) > 0.85).length + 1 < minRepeats);
}

/** A box widened by a small margin, kept on the page. */
export function padded(b: Box, pad = 0.006): Box {
  const x = Math.max(0, b.x - pad), y = Math.max(0, b.y - pad);
  return { x, y, w: Math.min(1 - x, b.w + 2 * pad), h: Math.min(1 - y, b.h + 2 * pad) };
}

async function measure(file: string, signal?: AbortSignal) {
  // Mean saturation, and the share of the picture that is light.
  const sat = Number(await run("magick", [file, "-colorspace", "HSL", "-channel", "G", "-separate", "+channel", "-format", "%[fx:mean]", "info:"], signal));
  const light = Number(await run("magick", [file, "-colorspace", "Gray", "-threshold", "75%", "-format", "%[fx:mean]", "info:"], signal));
  return { sat, light };
}

/** Clean a cut-out PNG and write it as JPEG. Returns what kind of picture it was taken for. */
export async function cleanFigure(png: Uint8Array, out: string, signal?: AbortSignal): Promise<Cleaned> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-figure-"));
  try {
    const src = path.join(dir, "in.png");
    await fs.writeFile(src, png);
    const { sat, light } = await measure(src, signal);
    const kind: Cleaned = sat < 0.12 ? (light > 0.6 ? "drawing" : "grey") : "colour";
    const ops =
      kind === "drawing"
        ? ["-colorspace", "Gray", "-deskew", "40%", "-level", "30%,82%", "-fuzz", "8%", "-trim", "+repage", "-bordercolor", "white", "-border", "12"]
        : kind === "grey"
          ? ["-colorspace", "Gray", "-auto-level", "-sigmoidal-contrast", "3,45%"]
          : ["-auto-level"];
    await fs.mkdir(path.dirname(out), { recursive: true });
    const temp = `${out}.${process.pid}.tmp.jpg`;
    await run("magick", [src, ...ops, "-strip", "-quality", "85", temp], signal);
    await renameOver(temp, out);
    return kind;
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
