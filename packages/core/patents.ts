/**
 * Patent documents as library records (writing model, 3.1): a record of form
 * `patent` keeps these fields in its metadata. Pure rules, no I/O.
 */
import { z } from "zod/v4";

export const patentFields = ["applicationNumber", "publicationNumber", "classification", "publicationDate", "office"] as const;

export const PatentSchema = z.object({
  /** As the office writes it, e.g. CN202410123456.7. */
  applicationNumber: z.string().trim().min(1).optional(),
  /** The number of the published document, e.g. CN118123456A. */
  publicationNumber: z.string().trim().min(1).optional(),
  /** IPC or CPC symbols, separated by ";". */
  classification: z.string().trim().min(1).optional(),
  publicationDate: z.string().regex(/^\d{4}(-\d{2}(-\d{2})?)?$/).optional(),
  /** The office: CN, US, EP, WO, JP… */
  office: z.string().trim().min(1).optional(),
});
export type Patent = z.infer<typeof PatentSchema>;

/** The patent fields of a record's metadata; what is wrong, in words a person can act on. */
export function patentOf(metadata: Record<string, unknown>): { patent: Patent; problems: string[] } {
  const raw: Record<string, unknown> = {};
  for (const f of patentFields) {
    const v = metadata[f];
    if (typeof v === "string" && v.trim()) raw[f] = v.trim();
  }
  const r = PatentSchema.safeParse(raw);
  if (r.success) {
    const problems = r.data.applicationNumber || r.data.publicationNumber ? [] : ["A patent document needs an application number or a publication number"];
    return { patent: r.data, problems };
  }
  return { patent: {}, problems: r.error.issues.map((i) => `${String(i.path[0])}: ${i.message}`) };
}

/** The office a number names by its leading letters, when none is given. */
export const officeOf = (patent: Patent) =>
  patent.office ?? /^[A-Z]{2}/.exec(patent.publicationNumber ?? patent.applicationNumber ?? "")?.[0];
