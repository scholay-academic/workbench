// Brought from tests/desktop/citation-check.test.ts and tests/desktop/project-writing.test.ts (scholay-desktop at
// pre-rewrite): the tests of the pure rules, with their imports re-pointed. A match now says by which rule it was
// found; the Word reader was not carried, so its part of the reference-list test is gone. The tests that built a
// project are re-pointed in tests/manuscript/citation-check.test.ts. The Markdown tests at the end are new.
import test from "node:test";
import assert from "node:assert/strict";
import {
  bibEntries,
  inTextCitations,
  listedReferences,
  markdownReferences,
  matchReference,
  texCitations,
} from "../../packages/core/citation-check.ts";
import { citingSentences, markdownCitingSentences } from "../../packages/core/citation-map.ts";

test("BibTeX entries keep nested braces and LaTeX citations follow inputs", async () => {
  const bib = `@article{Lee2020, author = {Lee, A. and Wong, B.}, title = {{Stilt} Houses of the \\emph{Mekong}}, year = {2020}, doi = {10.1000/ABC.1}}
% a comment
@book{Old1991,
  title = "The Production of Space",
  date = {1991-01-01},
  publisher = {Blackwell},
  address = {Oxford}
}`;
  const entries = bibEntries(bib);
  assert.equal(entries.get("Lee2020")!.title, "Stilt Houses of the Mekong");
  assert.equal(entries.get("Old1991")!.title, "The Production of Space");
  assert.equal(entries.get("Old1991")!.year, "1991");
  // Every field is kept, so a record can be made from an entry.
  assert.equal(entries.get("Old1991")!.type, "book");
  assert.deepEqual([entries.get("Old1991")!.fields.publisher, entries.get("Old1991")!.fields.address], ["Blackwell", "Oxford"]);
  assert.equal(entries.get("Lee2020")!.fields.author, "Lee, A. and Wong, B.");
  const files: Record<string, string> = {
    "paper/main.tex":
      "\\newcommand{\\mycite}[2]{\\cite[#1]{#2}}\n\\addbibresource{bib/refs.bib}\n\\input{chapters/one}\n% \\cite{Hidden}\n",
    "paper/chapters/one.tex":
      "As shown \\parencite[p.~3]{Lee2020, Old1991} and again \\cite{Lee2020}; also \\textcite{Ghost}. \\nocite{Lee2020,Listed}",
    "paper/bib/refs.bib": bib,
  };
  const refs = await texCitations(
    "paper/main.tex",
    async (p) => files[p] ?? null,
  );
  assert.deepEqual(
    refs.map((r) => [r.key, r.uses]),
    [
      ["Lee2020", 2],
      ["Old1991", 1],
      ["Ghost", 1],
      ["Listed", 0],
    ],
  );
  assert.equal(refs[0].doi, "10.1000/ABC.1");
  assert.match(refs[2].text, /not in the bibliography file/);
});

test("a reference list is read from under its heading, in several languages", async () => {
  assert.equal(listedReferences(["Body text", "More text"]), null);
  assert.equal(
    inTextCitations([
      "Houses vary [1], [2-4] and (Lee, 2020; Wong 2019).",
      "Built in (2012—2013) and again （2015）.",
      "References",
      "[1] Lee (2020). Stilt Houses.",
    ]),
    3,
  );
  const refs = listedReferences([
    "1 Introduction",
    "References are discussed below.",
    "参考文献：",
    "[1] Lee A. Stilt Houses of the Mekong. 2020. https://doi.org/10.1000/abc.1",
    "2. 王某. 皖南民居研究. 2019.",
    "2. 王某. 皖南民居研究. 2019.",
  ])!;
  assert.equal(refs.length, 2);
  assert.equal(refs[0].doi, "10.1000/abc.1");
  assert.equal(refs[1].text, "王某. 皖南民居研究. 2019.");
  assert.equal(
    listedReferences(["ເອກະສານອ້າງອີງ", "ສົມສັກ (2015). ເຮືອນລາວ ເຫຼັ້ມ 1."])!
      .length,
    1,
  );
});

test("references are matched by DOI, by title, and loosely by part of a title", () => {
  const items = [
    {
      id: "a",
      title: "Stilt Houses of the Mekong",
      doi: "https://doi.org/10.1000/ABC.1",
    },
    { id: "b", title: "皖南房子，ເຮືອນລາວ", doi: "" },
    {
      id: "c",
      title: "Craft Knowledge Transmission in Timber Mosque Building",
      doi: "",
    },
  ];
  assert.deepEqual(
    matchReference(
      { key: "k", text: "", title: "Something else", doi: "10.1000/abc.1" },
      items,
    ),
    { itemId: "a", confidence: "sure", by: "doi" },
  );
  assert.deepEqual(
    matchReference(
      {
        key: "k",
        text: "",
        title: "Craft knowledge transmission in timber mosque building.",
      },
      items,
    ),
    { itemId: "c", confidence: "sure", by: "title" },
  );
  assert.equal(
    matchReference(
      { key: "k", text: "", title: "The Production of Space" },
      items,
    ),
    null,
  );
  // A short bibliography title inside a longer record title is not a match.
  assert.equal(
    matchReference({ key: "k", uses: 1, text: "", title: "Stilt Houses" }, [
      { id: "x", title: "Stilt Houses and Flood Resilience in Laos", doi: "" },
    ]),
    null,
  );
  // A record's whole title inside a longer bibliography title, not as its start
  // followed by a subtitle or translation, names another work: never sure. The
  // record whose title is the bibliography's own wins, wherever it stands in the
  // library; without one the contained title is only likely.
  const lefebvre = { id: "lefebvre", title: "The Production of Space", doi: "" };
  const banJek = {
    id: "banjek",
    title: "Tourism and the Production of Space in Riverton, Ruritania: A Case Study in the East Gate Area",
    doi: "",
  };
  const banJekEntry = {
    key: "Lattanasouvannaphonh2011BanJekTourismSpace",
    uses: 3,
    text: "",
    title: "Tourism and the Production of Space in Riverton, Ruritania: A Case Study in the East Gate Area",
  };
  assert.deepEqual(matchReference(banJekEntry, [lefebvre, banJek]), { itemId: "banjek", confidence: "sure", by: "title" });
  assert.deepEqual(matchReference(banJekEntry, [banJek, lefebvre]), { itemId: "banjek", confidence: "sure", by: "title" });
  assert.deepEqual(matchReference(banJekEntry, [lefebvre]), { itemId: "lefebvre", confidence: "likely", by: "title" });
  // The same holds the other way round: a bibliography title inside a record's.
  assert.deepEqual(
    matchReference({ key: "k", uses: 1, text: "", title: "The Production of Space" }, [banJek]),
    { itemId: "banjek", confidence: "likely", by: "title" },
  );
  // A bibliography title that gives the record's title and then its subtitle stays sure.
  assert.deepEqual(
    matchReference({ key: "k", uses: 1, text: "", title: "The Production of Space: A Translation" }, [banJek, lefebvre]),
    { itemId: "lefebvre", confidence: "sure", by: "title" },
  );
  // So does one in its own language that gives the record's title in brackets.
  assert.deepEqual(
    matchReference(
      { key: "k", uses: 1, text: "", title: "ເຮືອນລື້ກະລ່ອມ: ບ້ານນາຍາງໃຕ້ (Dwelling Houses of Lue-Kalom: Baan Nayangtai, Ruritania)" },
      [{ id: "lue", title: "Dwelling Houses of Lue-Kalom: Baan Nayangtai, Ruritania", doi: "" }],
    ),
    { itemId: "lue", confidence: "sure", by: "title" },
  );
  // A record registered under the bibliography key matches whatever its title says.
  const keyed = [
    ...items,
    {
      id: "d",
      title: "7B-report-public.pdf",
      doi: "",
      metadata: { importedFields: { "Citation key": "Lao2026Report" } },
    },
    { id: "e", title: "ใต้ถุนเรือนในบริบทของสังคมไทย", doi: "" },
  ];
  assert.deepEqual(
    matchReference(
      {
        key: "Lao2026Report",
        uses: 2,
        text: "",
        title: "State of Conservation Report",
      },
      keyed,
    ),
    { itemId: "d", confidence: "sure", by: "key" },
  );
  assert.deepEqual(
    matchReference(
      {
        key: "Other",
        uses: 1,
        text: "",
        title: "ใต้ถุนเรือนในบริบทของสังคมไทย（泰国社会语境下的高脚屋架空层）",
      },
      keyed,
    ),
    { itemId: "e", confidence: "sure", by: "title" },
  );
  assert.deepEqual(
    matchReference(
      {
        key: "k",
        text: "Lee A, Wong B (2020). Stilt houses of the Mekong. Journal.",
      },
      items,
    ),
    { itemId: "a", confidence: "sure", by: "line" },
  );
  assert.deepEqual(
    matchReference(
      { key: "k", text: "ໂຊຟີ (2003). ເຮືອນລາວ ເຫຼັ້ມ 1." },
      items,
    ),
    { itemId: "b", confidence: "likely", by: "line" },
  );
  assert.deepEqual(
    matchReference(
      {
        key: "k",
        text: "Said I. (2001) Craft knowledge transmision in timber mosque buildings, Jurnal.",
      },
      items,
    ),
    { itemId: "c", confidence: "likely", by: "line" },
  );
  assert.equal(
    matchReference({ key: "k", text: "Unrelated work (1999)." }, items),
    null,
  );
});

test("citing sentences keep the sentence a citation belongs to", () => {
  assert.deepEqual(
    citingSentences(
      [
        "\\section{Houses}",
        "",
        "Stilt houses answer the flood \\cite{lee2020}. A second sentence has none.",
        "The roof carries meaning.\\cite{srisuk2012, lee2020} % \\cite{hidden}",
        "",
        "屋顶具有仪式意义\\cite{srisuk2012}。下一句没有引用。",
        "\\nocite{listed}",
      ].join("\n"),
    ),
    [
      { text: "Stilt houses answer the flood.", keys: ["lee2020"] },
      // A citation straight after the stop belongs to the sentence before it.
      { text: "The roof carries meaning.", keys: ["srisuk2012", "lee2020"] },
      { text: "屋顶具有仪式意义。", keys: ["srisuk2012"] },
    ],
  );
});

// New with the rewrite.

test("a record's own citation key is the key it was registered with; a key nothing describes matches by key only", () => {
  const items = [
    { id: "a", title: "Bibliography of Lao Architecture", doi: "", citekey: "clement1995bibliography" },
    { id: "b", title: "Houses on Posts", doi: "", citekey: "lassen2013houses" },
  ];
  assert.deepEqual(matchReference({ key: "lassen2013houses", uses: 1, text: "lassen2013houses" }, items), { itemId: "b", confidence: "sure", by: "key" });
  // "(not in the bibliography file)" is not a reference line: its words must not find a record.
  assert.equal(matchReference({ key: "Ghost", uses: 1, text: "Ghost (not in the bibliography file)" }, items), null);
});

test("a Markdown manuscript is read by its Pandoc citations, described by its bibliography or by the library", () => {
  const refs = markdownReferences(
    ["Houses stand on posts [@lassen2013houses, p. 22; @Old1991]. Again @lassen2013houses [p. 3].", "Elsewhere [-@ghost2020, pp. 3-5]. Write to a@b.org."],
    ["@book{Old1991, title = {The Production of Space}, author = {Lefebvre, Henri}, year = {1991}}"],
    (key) => (key === "lassen2013houses" ? { title: "Houses on Posts", doi: "10.1/x", text: "Lassen (2013) Houses on Posts" } : null),
  );
  assert.deepEqual(
    refs.map((r) => [r.key, r.uses, r.title ?? null, r.text]),
    [
      ["lassen2013houses", 2, "Houses on Posts", "Lassen (2013) Houses on Posts"],
      ["Old1991", 1, "The Production of Space", "Lefebvre, Henri (1991) The Production of Space"],
      ["ghost2020", 1, null, "ghost2020 (no record has this citation key)"],
    ],
  );
  assert.equal(refs[1].entry?.type, "book");
});

test("citing sentences in Markdown: a locator's stop does not end the sentence", () => {
  assert.deepEqual(
    markdownCitingSentences(
      [
        "# Houses",
        "",
        "Stilt houses answer the flood [@lee2020, p. 3]. A second sentence has none.",
        "The roof carries *meaning*. [@srisuk2012; @lee2020, pp. 4-5]",
        "",
        "屋顶具有仪式意义[@srisuk2012, 页 12]。下一句没有引用。",
        "The Lao term [ເຮືອນ]{lang=lo} names the house [@lee2020].",
      ].join("\n"),
    ),
    [
      { text: "Stilt houses answer the flood.", keys: ["lee2020"] },
      { text: "The roof carries meaning.", keys: ["srisuk2012", "lee2020"] },
      { text: "屋顶具有仪式意义。", keys: ["srisuk2012"] },
      { text: "The Lao term ເຮືອນ names the house.", keys: ["lee2020"] },
    ],
  );
});
