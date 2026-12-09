/**
 * The library's records, as the engine stores them and as every door shows
 * them. One schema per record; the TypeScript types are read off the schemas
 * so the two cannot drift.
 */
import { z } from "zod/v4";
import { tagTones } from "./tag-name.ts";

export const resourceForms = [
  "publication",
  "patent",
  "dataset",
  "manuscript",
  "review",
  "media",
  "output",
  "other",
] as const;
export const resourceOrigins = ["external", "own", "generated"] as const;
/** The roles a literature record plays in a project (writing model, 3.1). */
export const literatureRoles = ["cited", "to-cite", "consulted", "prior-art", "own"] as const;
/**
 * Roles as read. The store reads the earlier `background` and `evidence` as consulted; `output` and
 * `input` are links of records that are not literature, which the R11 migration moves out.
 */
export const linkRoles = [...literatureRoles, "output", "input"] as const;

/** The collections a record that is not published belongs to (writing model, 3). */
export const collections = ["manuscripts", "data", "works"] as const;
export type Collection = (typeof collections)[number];

/** Where a record that was not literature went, and the links it had then, verbatim, so moving back is exact. */
export const MovedSchema = z.object({
  collection: z.enum(collections),
  projectId: z.string().optional(),
  /** What holds it now: a manuscript of the configuration, a dataset version, a delivery, a path in the project folder, a path in the earlier app's folder (`id` names that folder), or the library itself (its files). */
  to: z.object({ kind: z.enum(["manuscript", "dataset", "delivery", "path", "earlier", "library"]), id: z.string().optional(), path: z.string().optional() }),
  reason: z.string(),
  at: z.number(),
  links: z.array(z.record(z.string(), z.unknown())),
});
export type Moved = z.infer<typeof MovedSchema>;

/** Where a metadata value came from. "import" means: carried over from the earlier app, origin not recorded there. "batch": a reviewed publication batch. */
export const provenances = ["file", "catalogue", "bib", "batch", "user", "import", "generated"] as const;
export type Provenance = (typeof provenances)[number];

export const ItemSchema = z.object({
  id: z.string(),
  title: z.string(),
  /** Authors as written, separated by ";" or " and ". */
  authors: z.string(),
  /** Normalised: no resolver prefix, lower case. */
  doi: z.string(),
  /** The key a manuscript cites it by: `[@key, p. 22]`. Unique in the library. */
  citekey: z.string().optional(),
  /** Bibliographic keywords; not tags until promoted. */
  keywords: z.string(),
  annotation: z.string(),
  /** Every other bibliographic field, kept as it came. */
  metadata: z.record(z.string(), z.unknown()),
  /** Where each of title, authors, doi, keywords and the metadata fields came from. */
  provenance: z.record(z.string(), z.enum(provenances)),
  tagIds: z.array(z.string()),
  /** Stored only where a person or a registration set it; otherwise classified by rule when read. */
  form: z.enum(resourceForms).optional(),
  origin: z.enum(resourceOrigins).optional(),
  visibility: z.enum(["private", "shared"]).optional(),
  labelBy: z.enum(["rule", "you"]).optional(),
  /** For a resource that lives in a project folder: where, and its identity then. */
  source: z
    .object({
      projectId: z.string(),
      path: z.string(),
      directory: z.boolean(),
      digest: z.string(),
      entries: z.number(),
      bytes: z.number(),
      partial: z.boolean(),
      checkedAt: z.number(),
    })
    .optional(),
  removed: z.boolean().optional(),
  /** Not literature: moved to another collection (R11). Its files, notes and slices stay. */
  moved: MovedSchema.optional(),
  /** Made from a delivery the person marked published (writing model, 3.2). */
  published: z
    .object({ projectId: z.string(), deliveryId: z.string(), version: z.object({ row: z.string(), at: z.number() }).optional(), at: z.number() })
    .optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type Item = z.infer<typeof ItemSchema>;

export const AssetSchema = z.object({
  id: z.string(),
  itemId: z.string(),
  /** Relative to the library folder for a library-held file; empty for a file in place. */
  path: z.string(),
  name: z.string(),
  /** SHA-256 of the bytes. */
  version: z.string(),
  size: z.number(),
  missing: z.boolean().optional(),
  deleted: z.boolean().optional(),
  /**
   * How a printed page number maps to the PDF's own page: PDF page = printed
   * page + offset. Set by a person; absent means the two are taken as equal.
   */
  pageOffset: z.number().int().optional(),
  /** Versions the file had before, oldest first, when it changed or was relinked. */
  earlierVersions: z.array(z.string()).optional(),
  /** The file stays where it is in a project folder; no copy is held. */
  inPlace: z.object({ projectId: z.string(), path: z.string() }).optional(),
  /** The identity of the file as it was given, when the stored copy differs (an optimised image). */
  importedOriginal: z
    .object({
      name: z.string(),
      version: z.string(),
      size: z.number(),
      storedVersion: z.string(),
    })
    .optional(),
});
export type Asset = z.infer<typeof AssetSchema>;

export const LinkSchema = z.object({
  id: z.string(),
  projectId: z.string(),
  itemId: z.string(),
  assetId: z.string().nullable(),
  /** A copy in the project folder, as the earlier app made them; null for a link made by scope. */
  path: z.string().nullable(),
  version: z.string().nullable(),
  shared: z.boolean().optional(),
  role: z.enum(linkRoles).optional(),
});
export type Link = z.infer<typeof LinkSchema>;

export const TagSchema = z.object({
  id: z.string(),
  name: z.string(),
  color: z.enum(tagTones).optional(),
});
export type Tag = z.infer<typeof TagSchema>;

export const NoteSchema = z.object({
  id: z.string(),
  assetId: z.string(),
  page: z.number().int(),
  quote: z.string(),
  note: z.string(),
  /** The file version the note was made on. */
  version: z.string(),
  createdAt: z.number(),
});
export type Note = z.infer<typeof NoteSchema>;

export const ProjectSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** Absolute path of the project folder. */
  root: z.string(),
  hidden: z.boolean().optional(),
  pinned: z.boolean().optional(),
  instructions: z.string().optional(),
  /**
   * "archive": a folder of the earlier app, kept as it is (design, section 8).
   * The import that registered such folders was removed on 2026-12-05 (tag
   * migration-tools); the state stays so that an older backup still reads.
   */
  state: z.enum(["archive", "imported", "new"]),
  /** What kind of work the project is, chosen by its owner: it sets the project's icon. A paper when not chosen. */
  kind: z.enum(["thesis", "paper", "analysis"]).optional(),
  createdAt: z.number(),
});
export type Project = z.infer<typeof ProjectSchema>;

/** A link as the library shows it, with what the engine found on disk. */
export const LinkViewSchema = LinkSchema.extend({
  sourceChanged: z.boolean().optional(),
  missing: z.boolean().optional(),
});
export type LinkView = z.infer<typeof LinkViewSchema>;

export const AssetViewSchema = AssetSchema.extend({
  /** The file as found now: its absolute path, and whether it is there. */
  file: z.string().nullable(),
});
export type AssetView = z.infer<typeof AssetViewSchema>;

export const SnapshotSchema = z.object({
  root: z.string(),
  items: z.array(ItemSchema),
  assets: z.array(AssetViewSchema),
  links: z.array(LinkViewSchema),
  tags: z.array(TagSchema),
  projects: z.array(ProjectSchema),
});
export type Snapshot = z.infer<typeof SnapshotSchema>;

/** Same DOI is the same work: no resolver prefix, lower case. */
export function normaliseDoi(value: string) {
  return value
    .trim()
    .replace(/^(https?:\/\/)?(dx\.)?doi\.org\//i, "")
    .replace(/^doi:\s*/i, "")
    .toLowerCase();
}

/**
 * Whether a record still lacks what a reader needs to cite it: a title of its
 * own (not the file's name) and its authors.
 */
export function recordIncomplete(item: { title?: string; authors?: string }, fileName: string) {
  const key = (s: string) => s.normalize("NFKC").toLowerCase().replace(/\.[a-z0-9]{2,4}$/, "").replace(/[\s_\-.]+/g, "");
  return !item.title?.trim() || key(item.title) === key(fileName) || !item.authors?.trim();
}
