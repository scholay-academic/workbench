/**
 * Genres and purposes (docs/design/writing-model.md, sections 5 and 7). A
 * genre is a profile file, not code: it declares a project's manuscripts and
 * their parts, its default purposes, the literature roles it uses and its
 * kinds of occasion. A purpose is one output named by what it is for, with
 * its source, template and formats. Pure: the engine reads the files.
 */
import { z } from "zod/v4";
import { buildFormats } from "./outputs.ts";

export const genreIds = ["thesis", "paper", "patent", "general"] as const;
export type GenreId = (typeof genreIds)[number];

const id = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/);

export const PurposeSchema = z.object({
  id,
  /** Shown to the person: what the output is for ("Editable copy"), not its file type. */
  name: z.string().min(1).max(120),
  /** The manuscript it is made from; the main one when not named. */
  manuscript: id.optional(),
  /** The roles of the parts it takes, in the manuscript's order; all parts when not named. */
  parts: z.array(z.string().min(1).max(60)).max(30).optional(),
  formats: z.array(z.enum(buildFormats)).min(1),
  /** The template, as `scholay-paper@2`; the manuscript's own when not named. */
  template: z.string().max(120).optional(),
  /** How Word is made: the native thesis exporter or Pandoc; the manuscript's own choice when not named. */
  word: z.enum(["native-thesis", "pandoc"]).optional(),
  /** The school formatting the native exporter applies; the manuscript's own when not named. */
  templateVersion: z.string().max(120).optional(),
  /**
   * A purpose of two versions (writing model, 5.4): it is built from the latest version against the one handed
   * over on the project's latest occasion of this kind, such as a patent's replacement pages against what was
   * filed. Only what changed since is built, and the comparison is part of the build.
   */
  against: z.enum(["filing"]).optional(),
});
export type Purpose = z.infer<typeof PurposeSchema>;

export const PurposesFileSchema = z.object({ purposes: z.array(PurposeSchema).min(1).max(40) }).superRefine((f, ctx) => {
  const seen = new Set<string>();
  for (const p of f.purposes) {
    if (seen.has(p.id)) ctx.addIssue({ code: "custom", message: `Two purposes are called ${p.id}` });
    seen.add(p.id);
  }
});

export const ProfileSchema = z.object({
  id: z.enum(genreIds),
  /** The genre's name, in English; the interface translates it. */
  name: z.string(),
  summary: z.string().default(""),
  /** The manuscripts a project of this genre starts with, by role. */
  manuscripts: z
    .array(
      z.object({
        role: z.enum(["main", "companion"]),
        /** Whether its parts are read in order, so that "the whole text" exists. */
        ordered: z.boolean(),
        /** The roles its parts may have; the first is the one a new part takes. */
        parts: z.array(z.string()).min(1),
        /** The parts a new project's manuscript starts with, by role; one chapter when not named. */
        start: z.array(z.string()).optional(),
      }),
    )
    .min(1),
  purposes: z.array(PurposeSchema).min(1),
  /** The roles a work of the literature may have in a project of this genre (used from R11). */
  literatureRoles: z.array(z.string()).default([]),
  /** The kinds of occasion of the project's timeline (used from R10). */
  occasions: z.array(z.string()).default([]),
  /**
   * The part roles whose pictures are the text, as a design's views and a patent's drawings: the files they show
   * are recorded with each version, by digest, as the parts are.
   */
  pictures: z.array(z.string()).default([]),
  /**
   * Kinds within the genre, chosen when a project is made and kept, as a patent is an invention, a utility model
   * or a design: each names the parts its manuscript starts with and the purposes it has, by id.
   */
  kinds: z
    .array(z.object({ id, name: z.string(), start: z.array(z.string()).min(1), purposes: z.array(id).min(1) }))
    .optional(),
});
export type Profile = z.infer<typeof ProfileSchema>;

/** The genre an earlier project gets from the kind its owner chose on its card: a paper when none was chosen, as the card showed. */
export function genreOfKind(kind: string | undefined | null): GenreId {
  return kind === "thesis" ? "thesis" : "paper";
}

/** The part roles of a manuscript as it lists them: its parts, or its chapters, each a chapter. */
export function manuscriptParts(m: { chapters?: string[]; parts?: { file: string; role: string }[] }) {
  return m.parts?.length ? m.parts : (m.chapters ?? []).map((file) => ({ file, role: "chapter" }));
}

/** The parts a purpose takes, in the manuscript's order. */
export function partsForPurpose<T extends { role: string }>(parts: T[], purpose: Pick<Purpose, "parts">) {
  if (!purpose.parts?.length) return parts;
  const wanted = new Set(purpose.parts);
  return parts.filter((p) => wanted.has(p.role));
}

/**
 * The names the shipped profiles give, marked so that the interface can
 * translate them; a name the person writes in `purposes.yaml` is shown as written.
 */
export const profileNames = [
  /*i18n*/ "Thesis",
  /*i18n*/ "Paper",
  /*i18n*/ "Patent",
  /*i18n*/ "General",
  /*i18n*/ "PDF",
  /*i18n*/ "Editable copy",
  /*i18n*/ "Web page",
  /*i18n*/ "Slides",
  /*i18n*/ "Review copy",
  /*i18n*/ "Invention",
  /*i18n*/ "Utility model",
  /*i18n*/ "Design",
  /*i18n*/ "Claims and description",
  /*i18n*/ "Filing package",
  /*i18n*/ "Replacement pages",
];

/** The purposes of a project of a profile: those of its kind where the profile has kinds. */
export function purposesOfKind(profile: Profile, kind: string | undefined) {
  const k = profile.kinds?.find((x) => x.id === kind) ?? profile.kinds?.[0];
  return k ? profile.purposes.filter((p) => k.purposes.includes(p.id)) : profile.purposes;
}

/** The parts a new project's main manuscript starts with: its kind's, or the profile's. */
export function startOfKind(profile: Profile, kind: string | undefined) {
  const k = profile.kinds?.find((x) => x.id === kind) ?? profile.kinds?.[0];
  return k?.start ?? profile.manuscripts.find((m) => m.role === "main")?.start;
}

/** The names of part roles the shipped profiles declare, marked so that the interface can translate them. */
export const partRoleNames: Record<string, string> = {
  chapter: /*i18n*/ "Chapter",
  abstract: /*i18n*/ "Abstract",
  appendix: /*i18n*/ "Appendix",
  section: /*i18n*/ "Section",
  claims: /*i18n*/ "Claims",
  description: /*i18n*/ "Description",
  drawings: /*i18n*/ "Drawings",
  "abstract-drawing": /*i18n*/ "Abstract drawing",
  views: /*i18n*/ "Views",
  "brief-description": /*i18n*/ "Brief description",
  request: /*i18n*/ "Request",
};
