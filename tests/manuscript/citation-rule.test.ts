// One rule for what a citation stands for (citations.ts), met before a change
// is gathered or written: a citation it adds is a record of the library.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { digest } from "../../packages/engine/kernel/files.ts";
import { blankItem, engineFixture } from "../helpers.ts";

/** Refused for these keys, as the agent and the interface are told them. */
const refusedFor = (keys: string) => (e: any) => e.code === "refused" && e.data?.keys === keys;

async function paper(f: Awaited<ReturnType<typeof engineFixture>>) {
  const project = await f.call("projects.create", { name: "Rule", folder: path.join(f.root, "p") });
  const { item } = await f.call("library.save", { item: blankItem("Houses on Posts", { form: "publication", authors: "Lassen, Ulrik", metadata: { year: 2013 } }) });
  await f.call("library.save", { item: { ...f.store.item(item.id)!, citekey: "lassen2013" } });
  const rel = "manuscript/chapters/01-introduction.md";
  const chapter = path.join(project.root, rel);
  await fs.writeFile(chapter, "# Introduction\n\nHouses stand on posts [@lassen2013, p. 1]. An old one [@legacy1990].\n");
  await f.call("manuscript.record", { projectId: project.id });
  return { project, rel, chapter };
}

test("an assistant's write that cites a work the library lacks is refused; a known work, or one cited already, passes", async () => {
  const f = await engineFixture("scholay-rule-");
  try {
    const { project, rel } = await paper(f);
    f.engine.projects.startJob(project.id, "turn-1");
    const write = (text: string) => f.call("files.write", { projectId: project.id, path: rel, text });
    await assert.rejects(write("# Introduction\n\nNew [@ghost2021, p. 2].\n"), refusedFor("@ghost2021"));
    await assert.rejects(
      f.call("files.edit", { projectId: project.id, path: rel, old: "An old one", new: "Also [@ghost2021]. An old one" }),
      refusedFor("@ghost2021"),
    );
    // A key the library has, and one the chapter already cited (its record is missing, but this change does not add it).
    const ok = await write("# Introduction\n\nAn old one [@legacy1990]. Posts again [@lassen2013, p. 2].\n");
    assert.equal(ok.files, 1);
  } finally {
    await f.close();
  }
});

test("a proposal that adds such a citation is refused, and so is accepting one made before the rule", async () => {
  const f = await engineFixture("scholay-rule-");
  try {
    const { project, rel, chapter } = await paper(f);
    const text = await fs.readFile(chapter, "utf8");
    const change = (after: string) => ({ reason: "test", evidence: [], edits: [{ path: rel, version: digest(text), before: "Houses stand on posts", after }] });
    const input = (after: string) => ({ projectId: project.id, change: change(after) });
    await assert.rejects(f.call("manuscript.propose", input("Houses stand on posts [@ghost2021]")), refusedFor("@ghost2021"));
    const fine = await f.call("manuscript.propose", input("Houses stand on wooden posts"));
    assert.equal(fine.status, "proposed");

    // A proposal recorded before the rule existed: accepting it meets the rule.
    const old = await f.engine.manuscripts.changes.propose(project.root, change("Houses stand on posts [@ghost2021]"), "ai");
    await assert.rejects(f.call("manuscript.accept", { projectId: project.id, changeId: old.id }), refusedFor("@ghost2021"));
    assert.doesNotMatch(await fs.readFile(chapter, "utf8"), /ghost2021/);
  } finally {
    await f.close();
  }
});

test("a person's own writing is taken in as a version even when it cites a work the library lacks; the check lists it", async () => {
  const f = await engineFixture("scholay-rule-");
  try {
    const { project, chapter } = await paper(f);
    await fs.appendFile(chapter, "\nWritten by hand [@ghost2021].\n");
    const r = await f.call("manuscript.record", { projectId: project.id });
    assert.ok(r.adopted);
    const report = await f.call("citations.check", { projectId: project.id });
    assert.ok(report.missing.some((m: any) => m.key === "ghost2021"));
  } finally {
    await f.close();
  }
});

test("a work in the bibliography but not cited yet can be made a record first, and then cited", async () => {
  const f = await engineFixture("scholay-rule-");
  try {
    const { project, rel } = await paper(f);
    const yaml = path.join(project.root, "manuscript", "manuscript.yaml");
    await fs.writeFile(yaml, (await fs.readFile(yaml, "utf8")).trimEnd() + "\nbibliography:\n  - references.bib\n");
    await fs.writeFile(
      path.join(project.root, "manuscript", "references.bib"),
      "@book{fresh2010,\n  author = {Doe, Jane},\n  title = {Conservation of a Town},\n  year = {2010},\n  publisher = {UNESCO}\n}\n",
    );
    f.engine.projects.startJob(project.id, "turn-1");
    const cite = () => f.call("files.edit", { projectId: project.id, path: rel, old: "An old one", new: "Kept as heritage [@fresh2010]. An old one" });
    await assert.rejects(cite(), refusedFor("@fresh2010"));
    const made = await f.call("citations.addRecords", { projectId: project.id, keys: ["fresh2010", "nowhere1999"] });
    assert.deepEqual(made.made.map((m: any) => m.key), ["fresh2010"]);
    assert.deepEqual(made.skipped.map((s: any) => s.key), ["nowhere1999"]);
    assert.equal((await cite()).files, 1);
  } finally {
    await f.close();
  }
});
