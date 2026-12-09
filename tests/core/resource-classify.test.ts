import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyResource,
  displayResourceForm,
  isPublicationItem,
} from "../../packages/core/resource-classify.ts";

const ctx = {
  fieldworkRoot: "03_corpus/fieldwork",
  outputRoot: "output",
  originalsRoot: "01_raw_sources",
};

test("publications are external, own manuscripts and fieldwork are own, task output is generated", () => {
  const pub = classifyResource(
    { kind: "literature", role: "publication", path: "x.pdf" },
    ctx,
  );
  assert.deepEqual(
    [pub.form, pub.origin, pub.visibility],
    ["publication", "external", "shared"],
  );

  const thesis = classifyResource(
    {
      kind: "manuscripts",
      role: "manuscript",
      path: "04_writing_layer/main.tex",
    },
    ctx,
  );
  assert.deepEqual(
    [thesis.form, thesis.origin, thesis.visibility],
    ["manuscript", "own", "private"],
  );

  const built = classifyResource(
    { kind: "manuscripts", role: "manuscript", path: "output/candidates/a" },
    ctx,
  );
  assert.deepEqual([built.form, built.origin], ["output", "own"]);

  const task = classifyResource(
    { kind: "manuscripts", role: "manuscript", path: "out/draft.md" },
    ctx,
  );
  assert.deepEqual([task.form, task.origin], ["output", "generated"]);

  const review = classifyResource(
    {
      kind: "manuscripts",
      role: "review",
      path: "05_ai_agent_system/reports/r1",
    },
    ctx,
  );
  assert.deepEqual([review.form, review.origin], ["dataset", "external"]);
  assert.equal(
    review.basis,
    "Review feedback received from others, kept as data.",
  );

  const batch = classifyResource(
    {
      kind: "datasets",
      role: "dataset",
      path: "03_corpus/fieldwork/2026-09-21",
      sections: ["cases"],
    },
    ctx,
  );
  assert.deepEqual([batch.form, batch.origin], ["dataset", "own"]);
});

test("review roles and stored review labels read as datasets", () => {
  for (const kind of ["literature", "manuscripts", "datasets"] as const) {
    const review = classifyResource({
      kind,
      role: "review",
      path: "memory/reports/feedback.docx",
    });
    assert.deepEqual(
      [review.form, review.origin, review.visibility],
      ["dataset", "external", "shared"],
    );
  }
  const override = { form: "review" as const, origin: "external" as const };
  const labels = classifyResource(
    { kind: "manuscripts", role: "manuscript", path: "Manuscripts/notes.md" },
    {},
    override,
  );
  assert.equal(labels.form, "dataset");
  assert.equal(labels.by, "you");
  assert.equal(override.form, "review");
  assert.equal(displayResourceForm("review"), "dataset");
  assert.equal(displayResourceForm(undefined), "publication");
  for (const form of [
    "publication",
    "dataset",
    "manuscript",
    "media",
    "output",
    "other",
  ] as const)
    assert.equal(displayResourceForm(form), form);
  assert.equal(isPublicationItem({}), true);
  assert.equal(isPublicationItem({ form: "publication" }), true);
  assert.equal(isPublicationItem({ form: "review" }), false);
  assert.equal(isPublicationItem({ form: "dataset" }), false);
});

test("what the rules cannot tell stays unclassified, and a person's choice wins", () => {
  const loose = classifyResource(
    { kind: "datasets", role: "dataset", path: "Datasets/survey.csv" },
    ctx,
  );
  assert.equal(loose.origin, undefined);
  assert.equal(loose.visibility, "private");
  assert.equal(loose.by, "rule");

  const set = classifyResource(
    { kind: "datasets", role: "dataset", path: "Datasets/survey.csv" },
    ctx,
    { origin: "external" },
  );
  assert.deepEqual(
    [set.origin, set.visibility, set.by],
    ["external", "shared", "you"],
  );

  const changed = classifyResource(
    {
      kind: "manuscripts",
      role: "manuscript",
      path: "04_writing_layer/main.tex",
    },
    ctx,
    { origin: "generated", form: "output" },
  );
  assert.deepEqual(
    [changed.form, changed.origin, changed.visibility],
    ["output", "generated", "private"],
  );
});
