/**
 * Deliveries and occasions (writing model, 6): a delivery is one handing-over,
 * fixed when it is made; an occasion is a dated event of the project with a
 * counterpart. Pure schemas and rules; the engine keeps the files.
 */
import { z } from "zod/v4";

export const deliveryFileRoles = ["output", "input", "generated", "attachment", "file"] as const;

export const DeliveryFileSchema = z.object({
  /** Where the file stands in the delivery, as it would be exported. */
  path: z.string(),
  digest: z.string(),
  size: z.number(),
  role: z.enum(deliveryFileRoles),
});
export type DeliveryFile = z.infer<typeof DeliveryFileSchema>;

export const DeliverySchema = z.object({
  id: z.string(),
  createdAt: z.number(),
  title: z.string(),
  occasion: z.string().optional(),
  recipients: z.array(z.string()).default([]),
  /** The latest recorded version when it was made: a row of the history. */
  version: z.object({ row: z.string(), at: z.number() }).optional(),
  purposes: z.array(z.object({ purpose: z.string().optional(), name: z.string(), buildId: z.string(), formats: z.array(z.string()) })).default([]),
  files: z.array(DeliveryFileSchema),
  /** A delivery taken from an earlier `releases/` entry, and the ZIP it was handed over as, when one matched. */
  from: z.object({ release: z.string(), packaged: z.object({ file: z.string(), digest: z.string(), size: z.number(), entries: z.number() }).optional() }).optional(),
  note: z.string().optional(),
  /** When the person marked it published (writing model, 3.2), and the library record made for it. */
  publishedAt: z.number().optional(),
  published: z.object({ itemId: z.string() }).optional(),
});
export type Delivery = z.infer<typeof DeliverySchema>;

export const OccasionSchema = z.object({
  id: z.string(),
  kind: z.string(),
  title: z.string(),
  /** The day it takes place, YYYY-MM-DD. */
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  counterpart: z.string().optional(),
  deadline: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  todos: z.array(z.object({ id: z.string(), text: z.string(), done: z.boolean().default(false) })).default([]),
  note: z.string().optional(),
  createdAt: z.number(),
});
export type Occasion = z.infer<typeof OccasionSchema>;

/** The kinds an occasion may have in a genre: its own, and "other". */
export const occasionKinds = (genreKinds: string[]) => [...new Set([...genreKinds, "other"])];

/**
 * Builds that make one delivery must have read one version: a path read by two of them has one digest.
 * Returns the paths that disagree.
 */
export function inputsDisagree(builds: { inputs: Record<string, string> }[]) {
  const seen = new Map<string, string>();
  const bad = new Set<string>();
  for (const b of builds)
    for (const [p, d] of Object.entries(b.inputs)) {
      const had = seen.get(p);
      if (had && had !== d) bad.add(p);
      else seen.set(p, d);
    }
  return [...bad];
}

/** Whether two lists of digests hold the same files, as many times each: a ZIP and the folder it packs. */
export function sameFiles(a: string[], b: string[]) {
  if (a.length !== b.length) return false;
  const x = [...a].sort();
  const y = [...b].sort();
  return x.every((d, i) => d === y[i]);
}

/** A file name safe on every system, for an exported delivery's folder. */
export const exportName = (s: string) =>
  s
    .normalize("NFKC")
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80) || "delivery";
