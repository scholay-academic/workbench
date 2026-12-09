/**
 * What kind of thing a resource is (form) and where it came from (origin).
 * Pure rules with a stated reason; anything the rules cannot tell stays
 * unclassified until a person decides. A person's choice always wins.
 */
export type ResourceForm =
  | "publication"
  | "patent"
  | "dataset"
  | "manuscript"
  /** Legacy form, read as dataset. */
  | "review"
  | "media"
  | "output"
  | "other";
export type ResourceOrigin = "external" | "own" | "generated";
export type ResourceVisibility = "private" | "shared";

export const displayResourceForm = (
  form?: ResourceForm,
): Exclude<ResourceForm, "review"> =>
  form === "review" ? "dataset" : (form ?? "publication");

export type ResourceLabels = {
  form: ResourceForm;
  /** Undefined means "not classified": the rules had no evidence either way. */
  origin?: ResourceOrigin;
  visibility: ResourceVisibility;
  /** Who decided: the rules, or the user. */
  by: "rule" | "you";
  /** Why, in a sentence a reader can check. */
  basis: string;
};
export type LabelOverride = Partial<{
  form: ResourceForm;
  origin: ResourceOrigin;
  visibility: ResourceVisibility;
}>;

type Subject = {
  kind: "literature" | "manuscripts" | "datasets";
  role: "publication" | "manuscript" | "review" | "dataset" | "analysis";
  path: string;
  stage?: string;
  sections?: string[];
};
/** Folder names a project's layout gives these jobs; all optional. */
export type ClassifyContext = {
  fieldworkRoot?: string;
  outputRoot?: string;
  originalsRoot?: string;
};

const under = (path: string, root?: string) =>
  !!root && (path === root || path.startsWith(root.replace(/\/$/, "") + "/"));

export function classifyResource(
  r: Subject,
  ctx: ClassifyContext = {},
  override?: LabelOverride,
): ResourceLabels {
  let form: ResourceForm = "other";
  let origin: ResourceOrigin | undefined;
  let basis = "The rules have no evidence of where this came from.";
  if (r.role === "review") {
    form = "dataset";
    origin = "external";
    basis = "Review feedback received from others, kept as data.";
  } else if (r.kind === "literature" || r.role === "publication") {
    form = "publication";
    origin = "external";
    basis =
      r.stage === "found"
        ? "A PDF in the project's original materials, treated as a publication."
        : "A publication in the library or the project's sources table.";
  } else if (r.kind === "manuscripts") {
    if (under(r.path, "out")) {
      form = "output";
      origin = "generated";
      basis = "Written by an assistant task into the project's out folder.";
    } else if (under(r.path, ctx.outputRoot)) {
      form = "output";
      origin = "own";
      basis = "Built from your manuscript into the project's output folder.";
    } else {
      form = "manuscript";
      origin = "own";
      basis = "A manuscript file in the project's writing materials.";
    }
  } else if (r.kind === "datasets") {
    form = "dataset";
    if (r.role === "analysis") {
      origin = "own";
      basis = "An analysis of your own data.";
    } else if (
      r.sections?.includes("cases") ||
      under(r.path, ctx.fieldworkRoot)
    ) {
      origin = "own";
      basis = "Collected in your fieldwork.";
    } else if (under(r.path, ctx.originalsRoot)) {
      origin = "external";
      basis = "Kept with the project's original materials.";
    }
  }
  const labels: ResourceLabels = {
    form,
    origin,
    visibility: origin === "external" ? "shared" : "private",
    by: "rule",
    basis,
  };
  if (!override) return labels;
  return {
    form: displayResourceForm(override.form ?? labels.form),
    origin: override.origin ?? labels.origin,
    visibility:
      override.visibility ??
      (override.origin
        ? override.origin === "external"
          ? "shared"
          : "private"
        : labels.visibility),
    by: "you",
    basis: "Set by you.",
  };
}

/** Library records without a form are publications: everything saved before forms existed. */
export const isPublicationItem = (item: { form?: ResourceForm }) =>
  displayResourceForm(item.form) === "publication";

/** Literature (writing model, 3.1): a published work or a patent document, not moved to another collection. */
export const isLiterature = (item: { form?: ResourceForm; moved?: unknown; removed?: boolean }) =>
  !item.removed && !item.moved && (item.form === "patent" || isPublicationItem(item));
