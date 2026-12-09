/**
 * The records of sources (plan, 2.2; design, 3a and 6): page text layers,
 * slices at four levels, the two marks, and background tasks.
 */
import { z } from "zod/v4";

export const textLayers = ["extracted", "ocr", "corrected"] as const;
export type TextLayer = (typeof textLayers)[number];

/** A box on a page, as fractions of the page's width and height. */
export const BoxSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  w: z.number().min(0).max(1),
  h: z.number().min(0).max(1),
});
export type Box = z.infer<typeof BoxSchema>;

/** A block a recogniser or the PDF's layout gave: where its text sits in the page text, and on the page. */
export const BlockSchema = z.object({
  kind: z.enum(["paragraph", "heading", "image", "table", "caption", "other"]),
  start: z.number().int(),
  end: z.number().int(),
  box: BoxSchema.optional(),
});
export type Block = z.infer<typeof BlockSchema>;

/** One page of one text layer. */
export const PageTextSchema = z.object({
  page: z.number().int().min(1),
  text: z.string(),
  blocks: z.array(BlockSchema).optional(),
  /** Where each line of the text sits on the page, so any span can be shown on the page image. */
  lines: z.array(z.object({ start: z.number().int(), end: z.number().int(), box: BoxSchema })).optional(),
  /** The recogniser's mean confidence, 0 to 100, where it gives one. */
  confidence: z.number().optional(),
  /**
   * The text this layer gave was unreadable (degenerate or empty) and is not
   * kept: only why. The page falls back to its image (storage rule, design 3a).
   */
  failed: z.string().optional(),
});
export type PageText = z.infer<typeof PageTextSchema>;

/** How a layer was made: provenance, never a judgment. */
export const LayerMetaSchema = z.object({
  layer: z.enum(textLayers),
  engine: z.string(),
  languages: z.array(z.string()).optional(),
  dpi: z.number().optional(),
  at: z.number(),
});
export type LayerMeta = z.infer<typeof LayerMetaSchema>;

export const PlaceSchema = z.object({ page: z.number().int().min(1), offset: z.number().int().min(0) });
export type Place = z.infer<typeof PlaceSchema>;

export const sliceLevels = ["section", "paragraph", "page", "region"] as const;

/**
 * A slice. Found slices come from the finder and are an index; a made slice
 * is a record, pinned to the file version and the page texts it was made on.
 */
export const SliceSchema = z.object({
  id: z.string(),
  itemId: z.string(),
  assetId: z.string(),
  /** The file version it stands on. */
  version: z.string(),
  level: z.enum(sliceLevels),
  start: PlaceSchema,
  /** Exclusive. */
  end: PlaceSchema,
  region: z.object({ page: z.number().int().min(1), box: BoxSchema }).optional(),
  /**
   * For a made slice: where it sits on the PDF's pages, recorded when it was
   * made. With the page numbers this finds it again on the original, whatever
   * text layer is read later.
   */
  boxes: z.array(z.object({ page: z.number().int().min(1), box: BoxSchema })).optional(),
  /** A section's heading. */
  title: z.string().optional(),
  depth: z.number().int().optional(),
  text: z.string(),
  /** The digest of each page text it was cut from, by page number. */
  pageDigests: z.record(z.string(), z.string()),
  note: z.string().optional(),
  translation: z
    .object({ text: z.string(), by: z.enum(["person", "assistant", "machine"]), engine: z.string().optional() })
    .optional(),
  maker: z.enum(["finder", "person", "assistant", "import"]),
  job: z.string().optional(),
  /** For a made slice: the found slice it was made from, if any. */
  foundFrom: z.string().optional(),
  /** How the finder found it: outline, blocks, headings, blank lines, indentation, or the page fallback. */
  basis: z.string().optional(),
  unreadable: z.boolean().optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type Slice = z.infer<typeof SliceSchema>;

/** What a mark is on. */
export const MarkTargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("pageText"), assetId: z.string(), page: z.number().int().min(1) }),
  z.object({ kind: z.literal("slice"), sliceId: z.string() }),
  z.object({ kind: z.literal("translation"), sliceId: z.string() }),
  z.object({ kind: z.literal("metadata"), itemId: z.string(), field: z.string() }),
  z.object({ kind: z.literal("link"), linkId: z.string() }),
]);
export type MarkTarget = z.infer<typeof MarkTargetSchema>;

/**
 * The two marks (design, 6). Checked: a person compared this with the
 * original; it holds for the file version and text it was made against.
 * Hidden: a person left this out of their lists.
 */
export const MarkSchema = z.object({
  id: z.string(),
  kind: z.enum(["checked", "hidden"]),
  target: MarkTargetSchema,
  /** For a check: what was compared. */
  against: z.object({ fileVersion: z.string().optional(), textDigest: z.string() }).optional(),
  by: z.literal("person"),
  at: z.number(),
});
export type Mark = z.infer<typeof MarkSchema>;

export const taskStates = ["queued", "running", "done", "failed", "cancelled"] as const;
export const TaskSchema = z.object({
  id: z.string(),
  kind: z.string(),
  /** Kind, file version and parameters: the same key is never run twice. */
  key: z.string(),
  params: z.record(z.string(), z.unknown()),
  state: z.enum(taskStates),
  progress: z.object({ done: z.number(), total: z.number() }).optional(),
  error: z.string().optional(),
  result: z.unknown().optional(),
  createdAt: z.number(),
  startedAt: z.number().optional(),
  endedAt: z.number().optional(),
});
export type Task = z.infer<typeof TaskSchema>;
