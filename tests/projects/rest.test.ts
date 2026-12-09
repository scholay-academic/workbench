// What R7 called "the rest": progress, offline mode, saved prompts, drafts written elsewhere, and page locators.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { engineFixture, blankItem } from "../helpers.ts";
import { parseLocator } from "../../packages/core/citations.ts";
import { makePdf, paragraph } from "../pdf.ts";

test("a locator is read as the page it names, in the forms a thesis writes", () => {
  const page = (x: string) => {
    const l = parseLocator(x);
    return l?.label === "page" ? [l.from, l.to ?? null, l.pdf ?? false] : null;
  };
  assert.deepEqual(page("p. 22"), [22, null, false]);
  assert.deepEqual(page("22--25"), [22, 25, false]);
  assert.deepEqual(page("第22页"), [22, null, false]);
  assert.deepEqual(page("第2–3页，图1；第5页，图版IV"), [2, 3, false]);
  assert.deepEqual(page("第3、9页"), [3, null, false]);
  assert.deepEqual(page("22，表3"), [22, null, false]);
  assert.deepEqual(page("4--5、8--9"), [4, 5, false]);
  // A page of the PDF itself: no offset applies to it.
  assert.deepEqual(page("PDF第12页，图卡1-2-3"), [12, null, true]);
  assert.equal(page("Fig. 1"), null);
  assert.equal(page("chap. 2"), null);
});

test("progress is derived from the records: words, figures, citations ready to quote, works, comments", async () => {
  const f = await engineFixture("scholay-progress-");
  try {
    const pdf = makePdf([[...paragraph(80, ["The stilt house is raised on posts and the space below", "is used for storage, for weaving and for animals."])], [...paragraph(80, ["A second page of the same book."])]]);
    const { itemIds } = await f.call("library.import", { files: [await f.file("houses.pdf", pdf)] });
    await f.engine.tasks.idle();
    const key = f.store.item(itemIds[0])!.citekey!;
    const assetId = f.store.assetsOf(itemIds[0])[0].id;
    const other = (await f.call("library.save", { item: blankItem("Another Work", { form: "publication" }), allowDuplicate: true })).item.id;
    const project = await f.call("projects.create", { name: "Progress", folder: path.join(f.root, "p") });
    await f.call("scope.add", { projectId: project.id, ids: [itemIds[0], other] });
    await fs.writeFile(
      path.join(project.root, "manuscript/chapters/01-introduction.md"),
      `# Introduction\n\nHouses stand on posts [@${key}, p. 1]. Again [@${key}, PDF第2页]. Elsewhere [@ghost2020, p. 3].\n\n![A plan](plan.png)\n\n| a | b |\n|---|---|\n| 1 | 2 |\n`,
    );
    await f.call("comments.add", { projectId: project.id, text: "Explain the posts." });
    let p = await f.call("project.progress", { projectId: project.id });
    assert.equal(p.chapters.length, 1);
    assert.ok(p.words > 5);
    assert.deepEqual([p.figures, p.tables], [1, 1]);
    assert.deepEqual(p.citations, { total: 3, toAPage: 2, noRecord: 1, noFile: 0, pastTheFile: 0, pagesCited: 2, pagesReadyToQuote: 0 });
    assert.deepEqual(p.works, { cited: 1, citedWithNoRecord: 1, inScope: 2, inScopeUncited: 1 });
    assert.deepEqual(p.comments, { total: 1, open: 1 });
    assert.deepEqual(p.builds, {});
    // A person checks the first page's text against the original: that cited page is ready to quote.
    await f.call("marks.check", { target: { kind: "pageText", assetId, page: 1 } });
    p = await f.call("project.progress", { projectId: project.id });
    assert.equal(p.citations.pagesReadyToQuote, 1);
    // The same query is the assistant's.
    assert.equal(f.engine.catalogue.get("project.progress").policy, "free");
  } finally {
    await f.close();
  }
});

test("offline: nothing is asked of the network, no turn is sent, and it is refused while a turn runs", async () => {
  const f = await engineFixture("scholay-offline-");
  try {
    const project = await f.call("projects.create", { name: "Offline", folder: path.join(f.root, "p") });
    assert.equal((await f.call("engine.info", {})).offline, false);
    assert.deepEqual(await f.call("engine.setOffline", { offline: true }), { offline: true });
    assert.equal((await f.call("engine.info", {})).offline, true);
    assert.throws(() => f.engine.requireOnline(), /offline/);
    await f.call("assistant.saveAgent", { id: "none", name: "None", command: "/usr/bin/false", args: [] });
    const conversation = await f.call("assistant.start", { projectId: project.id, agentId: "none" });
    await assert.rejects(f.call("assistant.send", { conversationId: conversation.id, text: "Hello", scope: "read" }), /offline: no turn is sent/);
    // Nothing was queued to be sent later.
    assert.deepEqual(await f.call("assistant.jobs", { conversationId: conversation.id }), []);
    // Local work goes on.
    await fs.appendFile(path.join(project.root, "manuscript/chapters/01-introduction.md"), "\nWritten offline.\n");
    assert.ok((await f.call("manuscript.record", { projectId: project.id })).adopted);
    await f.call("engine.setOffline", { offline: false });
    assert.doesNotThrow(() => f.engine.requireOnline());
    assert.equal(f.engine.catalogue.get("engine.setOffline").policy, "never");
  } finally {
    await f.close();
  }
});

test("saved prompts are kept, changed and removed", async () => {
  const f = await engineFixture("scholay-prompts-");
  try {
    const a = await f.call("prompts.save", { title: "", text: "Check every citation of this chapter against its page." });
    assert.equal(a.title, "Check every citation of this chapter aga");
    const b = await f.call("prompts.save", { title: "Tighten", text: "Tighten the prose; keep every citation." });
    await f.call("prompts.save", { id: a.id, title: "Citations", text: a.text });
    assert.deepEqual((await f.call("prompts.list", {})).map((p: any) => p.title).sort(), ["Citations", "Tighten"]);
    await f.call("prompts.remove", { id: b.id });
    assert.deepEqual((await f.call("prompts.list", {})).map((p: any) => p.title), ["Citations"]);
  } finally {
    await f.close();
  }
});

test("a draft written elsewhere is taken in beside the records and read; one shaped as a change is recognised", async () => {
  const f = await engineFixture("scholay-drafts-");
  try {
    const project = await f.call("projects.create", { name: "Drafts", folder: path.join(f.root, "p") });
    const chapter = path.join(project.root, "manuscript/chapters/01-introduction.md");
    const before = await fs.readFile(chapter, "utf8");
    const md = await f.file("from-a-colleague.md", "# A draft\n\nA paragraph written elsewhere.\n");
    const draft = await f.call("drafts.import", { projectId: project.id, file: md });
    assert.deepEqual([draft.name, draft.kind, draft.change], ["from-a-colleague.md", "md", false]);
    const read = await f.call("drafts.read", { projectId: project.id, id: draft.id });
    assert.match(read.text, /written elsewhere/);
    const change = await f.file("change.json", JSON.stringify({ reason: "A colleague's wording", evidence: [], edits: [{ path: "manuscript/chapters/01-introduction.md", version: "0".repeat(64), before: "a", after: "b" }] }));
    const asChange = await f.call("drafts.import", { projectId: project.id, file: change });
    assert.equal(asChange.change, true);
    assert.equal((await f.call("drafts.read", { projectId: project.id, id: asChange.id })).proposal.reason, "A colleague's wording");
    assert.deepEqual((await f.call("drafts.list", { projectId: project.id })).map((d: any) => d.name).sort(), ["change.json", "from-a-colleague.md"]);
    await assert.rejects(f.call("drafts.import", { projectId: project.id, file: await f.file("picture.png", "x") }), /Word, Markdown, LaTeX, text or JSON/);
    // The manuscript is as it was, and nothing is held: a draft is not the manuscript.
    assert.equal(await fs.readFile(chapter, "utf8"), before);
    assert.deepEqual((await f.call("manuscript.overview", { projectId: project.id })).held, []);
    // An assistant can read drafts and cannot take one in.
    assert.deepEqual(["drafts.list", "drafts.read", "drafts.import"].map((n) => f.engine.catalogue.get(n).policy), ["free", "free", "never"]);
  } finally {
    await f.close();
  }
});

test("a project's card: its kind, its manuscript's title, and the works cited, data files and versions it has", async () => {
  const f = await engineFixture("scholay-cards-");
  try {
    const project = await f.call("projects.create", { name: "Cards", folder: path.join(f.root, "p") });
    const card = async () => (await f.call("projects.cards", {})).find((c: any) => c.id === project.id);
    const first = await card();
    assert.equal(first.kind, undefined, "a paper until its owner says otherwise");
    assert.deepEqual([first.cited, first.datasets], [0, 0]);
    const versions = first.versions;
    assert.equal(typeof versions, "number");

    await f.call("projects.setKind", { projectId: project.id, kind: "thesis" });
    assert.equal((await card()).kind, "thesis");
    assert.equal((await f.call("projects.list", {})).find((p: any) => p.id === project.id).kind, "thesis");

    // A citation written outside and recorded as a version is counted, found or not.
    const overview = await f.call("manuscript.overview", { projectId: project.id });
    await fs.appendFile(path.join(project.root, overview.chapters[0].path), "\nAs shown before [@nobody2020, p. 3].\n");
    await f.call("manuscript.record", { projectId: project.id });
    const after = await card();
    assert.equal(after.cited, 1);
    assert.equal(after.versions, versions + 1);
    assert.ok(after.lastChangedAt && after.lastChangedAt <= Date.now());
  } finally {
    await f.close();
  }
});
