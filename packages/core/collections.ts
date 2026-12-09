/**
 * Where a library record that is not literature belongs (writing model, 3;
 * R11). One rule, with a reason a person can check. Pure: the engine gathers
 * what each project holds and passes it in.
 */
import type { Collection, Item, Link, Moved } from "./records.ts";
import { displayResourceForm, isLiterature } from "./resource-classify.ts";

/** What one project holds that a moved record may be placed against. */
export type ProjectHoldings = {
  id: string;
  name: string;
  /** Each manuscript of the configuration with every file it is made of (its entry, its parts). */
  manuscripts: { id: string; files: string[] }[];
  /** Dataset versions by their frozen path. */
  datasets: { id: string; path: string }[];
  /** Deliveries taken in from a `releases/` entry, by that entry's name. */
  deliveries: { id: string; release?: string }[];
  /** The paths, of those asked about, that are in the project folder now. */
  present: string[];
  /** The earlier app's folder the project was imported from, if it was. */
  earlier?: string;
};

export type Placement = Omit<Moved, "at" | "links">;

const collectionOfForm = (item: Item): Collection | null => {
  const form = displayResourceForm(item.form);
  if (form === "manuscript") return "manuscripts";
  if (form === "output") return "works";
  if (form === "dataset" || form === "media" || item.form === "review") return "data";
  return null;
};

/**
 * The placement of a record, or null when it is literature (or removed, or already moved).
 * `links` are the record's links; `holdings` every project's.
 */
export function placeRecord(item: Item, links: Link[], holdings: ProjectHoldings[]): Placement | null {
  if (item.removed || item.moved || isLiterature(item)) return null;
  const collection = collectionOfForm(item) ?? "data";
  const byId = new Map(holdings.map((h) => [h.id, h]));
  // Its project: where it lives, else the project it is linked to, else the one the evidence migration named.
  const named = typeof item.metadata.earlierProject === "string" ? holdings.find((h) => h.name === item.metadata.earlierProject) : undefined;
  const project = (item.source && byId.get(item.source.projectId)) || (links.length ? byId.get(links[0].projectId) : undefined) || named;
  const at = item.source?.path;
  if (!project) {
    return { collection, to: { kind: "library" }, reason: /* i18n */ "No project holds it or names it; it stays with its files in the library until a person places it." };
  }
  const base = { collection, projectId: project.id };
  // A record of a release that was taken in is placed with its delivery, wherever its folder was.
  if (collection === "works" && at && /(^|\/)releases\//.test(at)) {
    const name = at.replace(/\/$/, "").split("/").pop()!;
    const d = project.deliveries.find((x) => x.release === name);
    if (d) return { ...base, to: { kind: "delivery", id: d.id, path: at }, reason: /* i18n */ "A release of the project, taken in as a delivery." };
  }
  // A path the project folder no longer has names the earlier app's folder it was imported from (now the archive).
  if (at && !project.present.includes(at)) {
    return {
      ...base,
      to: { kind: "earlier", path: at, ...(project.earlier ? { id: project.earlier } : {}) },
      reason: /* i18n */ "A file of the earlier app's folder this project was imported from, which is now the archive; the project holds its manuscripts, data and works itself.",
    };
  }
  if (collection === "manuscripts" && at) {
    const m = project.manuscripts.find((x) => x.files.includes(at));
    if (m) return { ...base, to: { kind: "manuscript", id: m.id, path: at }, reason: /* i18n */ "A file of one of the project's manuscripts." };
    return { ...base, to: { kind: "path", path: at }, reason: /* i18n */ "A manuscript file in the project folder that no manuscript of the configuration names, such as the LaTeX a manuscript was converted from or typeset with; it stays there as it is." };
  }
  if (collection === "works" && at) {
    return { ...base, to: { kind: "path", path: at }, reason: /* i18n */ "An output of the earlier app in the project folder; builds and deliveries now hold the project's works." };
  }
  if (at) {
    const v = project.datasets.find((x) => x.path === at);
    if (v) return { ...base, to: { kind: "dataset", id: v.id, path: at }, reason: /* i18n */ "A registered dataset version, which the project's datasets record." };
    return { ...base, to: { kind: "path", path: at }, reason: item.form === "review" ? /* i18n */ "A report kept in the project folder: data of the project." : /* i18n */ "A folder or file of the project's data." };
  }
  return {
    ...base,
    to: { kind: "library" },
    reason: links.length
      ? /* i18n */ "Data of the project whose files the library holds; they stay there, with their notes and slices."
      : /* i18n */ "Data the evidence migration made for this project; its files stay in the library, with their notes and slices.",
  };
}
