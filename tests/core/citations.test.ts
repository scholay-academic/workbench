import test from "node:test";
import assert from "node:assert/strict";
import { citekeyFor, latexCitations, latexFootnoteNotes, markdownCitations, parseLocator } from "../../packages/core/citations.ts";

test("Pandoc citations: groups, locators, suppressed authors and in-text keys; not e-mail or code", () => {
  const text = "As shown [@lassen2013plumb, p. 22; -@fader2005, pp. 3–5]. Also @smith2020 [p. 9] says so.\nWrite to me@example.com.\n`[@notacite]`\n";
  const cs = markdownCitations(text);
  assert.deepEqual(cs.map((c) => [c.key, c.locator && c.locator.label === "page" ? [c.locator.from, c.locator.to ?? null] : null, !!c.suppress]), [
    ["lassen2013plumb", [22, null], false],
    ["fader2005", [3, 5], true],
    ["smith2020", [9, null], false],
  ]);
  assert.equal(text.slice(cs[0].start, cs[0].end), "[@lassen2013plumb, p. 22; -@fader2005, pp. 3–5]");
});

test("LaTeX citations, including the thesis's \\pagescite, and comments skipped", () => {
  const cs = latexCitations("A \\pagescite[1117]{chiranthanut2010} and \\pagescite[664、671]{choudhury2023}. Also \\pagescite{yang2017}{45} B \\cite[p.~12]{lao2001,xu1999} % \\cite{hidden}\n\\nocite{all}");
  assert.deepEqual(cs.map((c) => [c.key, c.locator?.label === "page" ? c.locator.from : null]), [
    ["chiranthanut2010", 1117],
    ["choudhury2023", 664],
    ["yang2017", 45],
    ["lao2001", 12],
    ["xu1999", 12],
  ]);
});

test("locators read pages in several forms and keep anything else as written", () => {
  assert.deepEqual(parseLocator("p. 22"), { label: "page", from: 22, raw: "p. 22" });
  assert.deepEqual(parseLocator("pp. 22-25"), { label: "page", from: 22, to: 25, raw: "pp. 22-25" });
  assert.deepEqual(parseLocator("第 3 页".replace("第 ", "")), { label: "page", from: 3, raw: "3 页" });
  assert.deepEqual(parseLocator("chap. 2"), { label: "other", raw: "chap. 2" });
});


test("citation keys are readable: family name, year, first title word", () => {
  assert.equal(citekeyFor({ title: "'Plumb line scribe': using multimedia", authors: "Ulrik Hjort Lassen; Nicola Wood", metadata: { year: 2013 } }), "lassen2013plumb");
  assert.equal(citekeyFor({ title: "ການສຶກສາ", authors: "ພອນສະຫວັນ", metadata: { year: "2009", titleEnglish: "Study of houses" } }), "src2009study");
  assert.equal(citekeyFor({ title: "徽州古城传统民居", authors: "陈某", metadata: {} }), "srcnd");
});

test("The sentence a citation sits in: by the map's stops, without citations, a citation after a stop belonging to the sentence before", async () => {
  const { citingSentenceAt } = await import("../../packages/core/citation-map.ts");
  const md = "First claim here [@a, p. 3]. Second one.[@b]\n\n新的段落说明一件事[@c]。另一句。\n";
  const at = (key: string) => markdownCitations(md).find((c) => c.key === key)!;
  assert.equal(citingSentenceAt(md, "x.md", at("a").start, at("a").end), "First claim here.");
  assert.equal(citingSentenceAt(md, "x.md", at("b").start, at("b").end), "Second one.");
  assert.equal(citingSentenceAt(md, "x.md", at("c").start, at("c").end), "新的段落说明一件事。");
  const tex = "One idea \\cite[p.~2]{x}. Another \\cite{y} here.";
  const y = latexCitations(tex).find((c) => c.key === "y")!;
  assert.equal(citingSentenceAt(tex, "x.tex", y.start, y.end), "Another here.");
});

test("Footnote notes: a run of citations with nothing between them is one note", () => {
  const notes = (tex: string) => latexFootnoteNotes(latexCitations(tex));
  assert.equal(notes("A\\cite{a}. B\\cite{b}."), 2);
  assert.equal(notes("A\\cite{a,b,c,d}。"), 1);
  assert.equal(notes("A\\pagescite[第1页]{a}\\pagescite[第2页]{b}。"), 1);
  assert.equal(notes("A\\pagescite[第1页]{a} \\pagescite[第2页]{b}。"), 2);
  assert.equal(notes("A\\cite{a,b}\\pagescite[5]{c}，又\\cite{d}。"), 2);
});
