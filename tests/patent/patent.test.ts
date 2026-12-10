// A patent application (writing-model 2 and 13, milestone R13): claims and reference numerals in Scholay Markdown with their
// checks; a design's views, brief description and the office's files; the amendment compared with what was filed;
// the filing package and replacement pages built and delivered.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { engineFixture } from "../helpers.ts";
import { checkClaims, claimsForPandoc, parseClaims } from "../../packages/core/claims.ts";
import { checkNumerals, numeralsForPandoc } from "../../packages/core/reference-numerals.ts";
import { abstractXml, briefDescriptionText, briefDescriptionXml, checkDesign, claimsXml, descriptionBlocks, descriptionXml, designViews, designViewsXml, drawingsXml, filingText, jpegSize, millimetres, numberParagraphs } from "../../packages/core/patent-application.ts";
import { readZip, writeZip } from "../../packages/engine/kernel/zip.ts";
import { wordCount } from "../../packages/core/manuscript.ts";

test("claims are numbered items of a claims block; their dependencies are read from their words and checked", () => {
  const zh = [
    "# 权利要求书",
    "",
    "```claims",
    "1. 一种键盘，包括底座和磁吸模块。",
    "2. 根据权利要求1所述的键盘，其特征在于，所述磁吸模块包括触片。",
    "3. 根据权利要求1或2所述的键盘，其特征在于，还包括轨迹球。",
    "4. 根据权利要求1至3中任一项所述的键盘，",
    "   其特征在于，还包括墨水屏。",
    "5. 根据权利要求2和3所述的键盘，其特征在于，还包括开关",
    "7. 根据权利要求8所述的键盘。",
    "```",
  ].join("\n");
  const claims = parseClaims(zh);
  assert.deepEqual(
    claims.map((c) => [c.n, c.line, c.refs, c.independent, c.multiple, c.alternative]),
    [
      [1, 4, [], true, false, false],
      [2, 5, [1], false, false, false],
      [3, 6, [1, 2], false, true, true],
      [4, 7, [1, 2, 3], false, true, true],
      [5, 9, [2, 3], false, true, false],
      [7, 10, [8], false, false, false],
    ],
  );
  assert.match(claims[3].text, /墨水屏/);
  const problems = checkClaims(claims).map((p) => [p.n, p.message.split(":")[0]]);
  assert.deepEqual(problems, [
    [4, "Claim {n} refers to several claims and to claim {ref}, which itself refers to several"],
    [5, "Claim {n} does not end with a full stop"],
    [5, "Claim {n} refers to several claims, but not in the alternative (“or”, “any one of”)"],
    [5, "Claim {n} refers to several claims and to claim {ref}, which itself refers to several"],
    [7, "Claim {n} should be numbered {expected}"],
    [7, "Claim {n} refers to claim {ref}, which comes after it"],
  ]);
  const en = parseClaims("```claims\n1. A keyboard comprising a base.\n2. The keyboard of claim 1, wherein the base is metal.\n3. The keyboard as claimed in any one of claims 1 to 2, further comprising a ball.\n```\n");
  assert.deepEqual(en.map((c) => c.refs), [[], [1], [1, 2]]);
  assert.deepEqual(checkClaims(en), []);
  assert.equal(claimsForPandoc("# C\n\n```claims\n1. A keyboard.\n2. The keyboard of\n   claim 1.\n```\n"), "# C\n\n1\\. A keyboard.\n\n2\\. The keyboard of claim 1.\n");
});

test("reference numerals: one numeral one name, each in a figure, each figure's numeral named in the description", () => {
  const parts = [
    { path: "claims.md", role: "claims", text: "```claims\n1. 一种键盘，包括[底座]{ref=10}和[磁吸模块]{ref=12}。\n2. 根据权利要求1所述的键盘，还包括[轨迹球]{ref=30}。\n```\n" },
    { path: "description.md", role: "description", text: "# 说明书\n\n[底座]{ref=10}上设有[磁吸模块]{ref=12}。[磁铁模块]{ref=12}吸附[底板]{ref=10}。\n\n`[代码]{ref=99}`\n\n[盖板]{ref=14}盖住[底座]{ref=11}。\n" },
    { path: "drawings.md", role: "drawings", text: "# 附图\n\n![图1](d/1.png){#fig:1 refs=\"10 12 16\"}\n" },
  ];
  const r = checkNumerals(parts);
  assert.deepEqual(r.numerals.map((n) => [n.ref, n.name, n.uses]), [["10", "底座", 3], ["11", "底座", 1], ["12", "磁吸模块", 3], ["14", "盖板", 1], ["30", "轨迹球", 1]]);
  assert.deepEqual(
    r.problems.map((p) => [p.ref, p.message.split(" ").slice(0, 3).join(" ")]),
    [
      ["10", "Numeral {ref} names"],
      ["12", "Numeral {ref} names"],
      ["11", "{name} has two"],
      // In no figure: 30 (claims), 14 and 11; 16 is shown and named nowhere; 30 of the claims is not in the description.
      ["30", "Numeral {ref} ({name})"],
      ["14", "Numeral {ref} ({name})"],
      ["11", "Numeral {ref} ({name})"],
      ["16", "Numeral {ref} of"],
      ["30", "Numeral {ref} ({name})"],
    ],
  );
  assert.equal(numeralsForPandoc("[底座]{ref=10}与[base]{ref=10}", { lang: "zh", claims: false }), "底座10与base10");
  assert.equal(numeralsForPandoc("[base]{ref=10}", { lang: "en", claims: true }), "base (10)");
});

test("a design: views named by their view, a brief description checked against the request, and the office's two files", () => {
  const views = designViews("# 图片或照片\n\n![主视图](views/01.jpg)\n\n![组合状态 俯视图](views/05.jpg)\n\n![立体](views/07.png)\n");
  assert.deepEqual(views.map((v) => [v.name, v.file]), [["主视图", "views/01.jpg"], ["组合状态 俯视图", "views/05.jpg"], ["立体", "views/07.png"]]);
  const brief = briefDescriptionText("# 简要说明\n\n1. 本外观设计产品的名称：键盘。\n\n2. 本外观设计产品的用途：用于输入。\n\n3. 本外观设计产品的设计要点：在于形状。\n\n4. 最能表明设计要点的图片或照片：立体图。\n\n5. 本外观设计请求保护色彩。\n");
  assert.equal(brief.split("\n").length, 5);
  const problems = checkDesign({ request: { title: "分体式键盘", applicants: [], inventors: [], colorClaim: false, announcementView: "立体图", briefDescriptionPages: 1 }, requestPath: "r.yaml", views, viewsPath: "v.md", brief, briefPath: "b.md" });
  assert.deepEqual(problems.map((p) => p.message.split(/[:;,(]/)[0].trim()), [
    "{name} is not the name of a view",
    "{name} is not a JPEG picture",
    "The view to publish",
    "The brief description names the product {name}",
    "The brief description names {name} as the view that best shows the design",
    "The brief description claims colour",
  ]);
  const xml = designViewsXml({ title: "键盘 & 底座", pages: 1, views: [{ index: 1, name: "主视图", file: "D01_130001_0001.jpg" }] });
  assert.match(xml, /^<\?xml version='1.0' encoding='UTF-8'\?>\n<!DOCTYPE 外观设计图或照片 SYSTEM "130001.dtd">\n/);
  assert.match(xml, /<使用该外观设计的产品名称>键盘 &amp; 底座<\/使用该外观设计的产品名称>/);
  assert.match(xml, /    <图照片 Index="1">\n      <视图名称>主视图<\/视图名称>\n      <视图>D01_130001_0001.jpg<\/视图>\n    <\/图照片>\n  <\/图或照片>\n<\/外观设计图或照片>\n$/);
  assert.equal(briefDescriptionXml("1. 甲。\n2. 乙。"), `<?xml version='1.0' encoding='UTF-8'?>\n<!DOCTYPE 外观设计简要说明 SYSTEM "130002.dtd">\n<外观设计简要说明>1. 甲。\n2. 乙。</外观设计简要说明>\n`);
});

test("a description's paragraphs are numbered at build time; headings, lists and figures are not paragraphs", () => {
  assert.equal(numberParagraphs("# 说明书\n\n## 技术领域\n\n本发明涉及键盘。\n\n- 一项\n\n![图1](a.png)\n\n```\ncode\n\nmore\n```\n\n第二段。"), "# 说明书\n\n## 技术领域\n\n[0001] 本发明涉及键盘。\n\n- 一项\n\n![图1](a.png)\n\n```\ncode\n\nmore\n```\n\n[0002] 第二段。");
});

test("a ZIP is written and read back with its names and bytes", () => {
  const entries = [{ name: "130001/130001.xml", bytes: Buffer.from("<x>键盘</x>") }, { name: "130001/D01_130001_0001.jpg", bytes: Buffer.alloc(5000, 7) }];
  const zip = writeZip(entries, new Date(2026, 8, 16));
  assert.deepEqual(readZip(zip).map((e) => [e.name, e.bytes.toString("hex")]), entries.map((e) => [e.name, e.bytes.toString("hex")]));
  assert.deepEqual(writeZip(entries, new Date(2026, 8, 16)), zip);
});

const jpeg = (fill: number) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, fill), Buffer.from([0xff, 0xd9])]);
/** A JPEG's headers as a drawing has them: JFIF with its resolution in dots per inch, and a baseline frame. */
const drawing = (width: number, height: number, dpi: number | null, fill = 0) =>
  Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, dpi ? 1 : 0, (dpi ?? 1) >> 8, (dpi ?? 1) & 255, (dpi ?? 1) >> 8, (dpi ?? 1) & 255, 0, 0]),
    Buffer.from([0xff, 0xc0, 0x00, 0x0b, 0x08, height >> 8, height & 255, width >> 8, width & 255, 0x01, 0x01, 0x11, 0x00]),
    Buffer.alloc(64, fill),
    Buffer.from([0xff, 0xd9]),
  ]);

test("a design patent: filing package from the version, delivered on the filing; a view corrected; replacement pages against what was filed", async () => {
  const f = await engineFixture("scholay-patent-design-");
  try {
    const p = await f.call("projects.create", { name: "Keyboard", folder: path.join(f.root, "Keyboard"), genre: "patent", kind: "design" });
    const s = await f.call("project.summary", { projectId: p.id });
    assert.deepEqual(s.manuscripts[0].parts.map((x: any) => [x.role, x.path.split("/").pop()]), [["request", "01-request.yaml"], ["views", "02-views.md"], ["brief-description", "03-brief-description.md"]]);
    assert.deepEqual(s.purposes.map((x: any) => x.id), ["review-copy", "filing-package", "replacement-pages"]);
    const [request, viewsPart, brief] = s.manuscripts[0].parts.map((x: any) => path.join(p.root, x.path));
    const names = ["主视图", "后视图", "左视图", "右视图", "俯视图", "仰视图", "立体图"];
    await fs.mkdir(path.join(p.root, "manuscript", "parts", "views"), { recursive: true });
    for (const [i] of names.entries()) await fs.writeFile(path.join(p.root, "manuscript", "parts", "views", `${String(i + 1).padStart(2, "0")}.jpg`), jpeg(i));
    await fs.writeFile(request, 'title: "分体式模块化键盘"\napplicants: ["Applicant"]\ninventors: ["Designer"]\ncase: D01\ncolorClaim: false\nannouncementView: 立体图\n');
    await fs.writeFile(viewsPart, `# 图片或照片\n\n${names.map((n, i) => `![${n}](views/${String(i + 1).padStart(2, "0")}.jpg)`).join("\n\n")}\n`);
    await fs.writeFile(brief, "# 简要说明\n\n1. 本外观设计产品的名称：分体式模块化键盘。\n\n2. 本外观设计产品的用途：用于计算机输入。\n\n3. 本外观设计产品的设计要点：在于形状。\n\n4. 最能表明设计要点的图片或照片：立体图。\n\n5. 本外观设计不请求保护色彩。\n");
    await f.call("manuscript.record", { projectId: p.id });
    assert.deepEqual((await f.call("patent.check", { projectId: p.id })).problems, []);
    // The views are recorded with the version, by digest.
    const history = await f.call("manuscript.history", { projectId: p.id });
    assert.ok(history.some((r: any) => (r.change?.paths ?? r.paths ?? []).includes("manuscript/parts/views/05.jpg")), "the views are part of a version");

    const build = async (purpose: string) => {
      const b = await f.call("outputs.build", { projectId: p.id, purpose });
      await f.engine.outputs.settled(p.id);
      return f.engine.outputs.get(p.id, b.id);
    };
    const filed = await build("filing-package");
    assert.equal(filed.status, "candidate", filed.error);
    const zipOut = filed.outputs.find((o: any) => o.path.endsWith(".zip"))!;
    const entries = readZip(await fs.readFile(path.join(f.engine.outputs.candidateDir(p.id, filed.id), zipOut.path)));
    assert.deepEqual(entries.map((e) => e.name), ["130001/130001.xml", ...names.map((_, i) => `130001/D01_130001_000${i + 1}.jpg`), "130002/130002.xml"]);
    assert.match(entries[0].bytes.toString(), /<图照片 Index="5">\n      <视图名称>俯视图<\/视图名称>\n      <视图>D01_130001_0005.jpg<\/视图>/);
    assert.match(entries[8].bytes.toString(), /<外观设计简要说明>1\. 本外观设计产品的名称：分体式模块化键盘。\n2\./);
    // Nothing filed yet: replacement pages are refused.
    assert.equal((await build("replacement-pages")).status, "failed");

    await f.call("outputs.review", { projectId: p.id, buildId: filed.id, format: "filing", note: "Views and brief description as uploaded." });
    const filing = await f.call("occasions.add", { projectId: p.id, kind: "filing", title: "Filed", date: "2026-09-16", counterpart: "Patent office" });
    const delivery = await f.call("deliveries.make", { projectId: p.id, buildIds: [filed.id], title: "Application as filed", occasion: filing.id });
    assert.ok(delivery.files.some((x: any) => x.path === "inputs/manuscript/parts/views/05.jpg"));
    // The package handed to the office compared with the delivery.
    await fs.writeFile(path.join(p.root, "data", "uploaded.zip"), writeZip(entries, new Date(2026, 8, 16)));
    const compared = await f.call("deliveries.compare", { projectId: p.id, deliveryId: delivery.id, path: "data/uploaded.zip" });
    assert.deepEqual([compared.same.length, compared.differ, compared.onlyInFile], [9, [], []]);

    // The correction: the top view is replaced; nothing else changes.
    await fs.writeFile(path.join(p.root, "manuscript", "parts", "views", "05.jpg"), jpeg(42));
    await f.call("manuscript.record", { projectId: p.id });
    const a = await f.call("patent.amendments", { projectId: p.id });
    assert.equal(a.delivery.id, delivery.id);
    assert.deepEqual(a.views.filter((v: any) => v.status !== "same").map((v: any) => [v.index, v.name, v.status]), [[5, "俯视图", "replaced"]]);
    assert.deepEqual(a.parts.map((x: any) => x.status), ["same", "same", "same"]);
    assert.deepEqual(a.flags, []);
    const pages = await build("replacement-pages");
    assert.equal(pages.status, "candidate", pages.error);
    assert.equal(pages.against?.delivery, delivery.id);
    assert.deepEqual(pages.outputs.map((o: any) => o.path), ["Keyboard - replacement.zip", "Amendments.html"]);
    const replaced = readZip(await fs.readFile(path.join(f.engine.outputs.candidateDir(p.id, pages.id), "Keyboard - replacement.zip")));
    assert.deepEqual(replaced.map((e) => e.name), ["130001/130001.xml", "130001/D01_130001_0005.jpg"]);
    assert.match(replaced[0].bytes.toString(), /<图照片 Index="1">\n      <视图名称>俯视图<\/视图名称>\n      <视图>D01_130001_0005.jpg<\/视图>/);
    assert.deepEqual(replaced[1].bytes, jpeg(42));
    const table = await fs.readFile(path.join(f.engine.outputs.candidateDir(p.id, pages.id), "Amendments.html"), "utf8");
    assert.match(table, /俯视图 \(view 5\): replaced/);
    assert.equal([...table.matchAll(/<img src="data:image\/jpeg;base64,/g)].length, 2);

    // A view added after filing is beyond the filed pictures: the build fails.
    await fs.writeFile(path.join(p.root, "manuscript", "parts", "views", "08.jpg"), jpeg(8));
    await fs.appendFile(viewsPart, "\n![使用状态参考图](views/08.jpg)\n");
    await f.call("manuscript.record", { projectId: p.id });
    const beyond = await f.call("patent.amendments", { projectId: p.id });
    assert.deepEqual(beyond.flags.map((x: any) => [x.certain, x.values.name]), [[true, "使用状态参考图"]]);
    const refused = await build("replacement-pages");
    assert.equal(refused.status, "failed");
    assert.match(refused.error!, /within-filing/);
  } finally {
    await f.close();
  }
});

test("an invention: its parts, claims and numerals checked through the catalogue; replacement pages need a filed delivery", async () => {
  const f = await engineFixture("scholay-patent-invention-");
  try {
    const p = await f.call("projects.create", { name: "Keyboard", folder: path.join(f.root, "Keyboard"), genre: "patent", kind: "invention" });
    await assert.rejects(f.call("projects.create", { name: "X", folder: path.join(f.root, "X"), genre: "patent", kind: "plant" }), /no kind/);
    const s = await f.call("project.summary", { projectId: p.id });
    assert.deepEqual(s.manuscripts[0].parts.map((x: any) => x.role), ["request", "claims", "description", "drawings", "abstract"]);
    assert.deepEqual(s.purposes.map((x: any) => x.id), ["claims-description", "review-copy", "filing-package", "replacement-pages"]);
    const file = (role: string) => path.join(p.root, s.manuscripts[0].parts.find((x: any) => x.role === role).path);
    await fs.mkdir(path.join(p.root, "manuscript", "parts", "figures"), { recursive: true });
    await fs.writeFile(path.join(p.root, "manuscript", "parts", "figures", "1.jpg"), drawing(1889, 1133, 300));
    await fs.writeFile(file("claims"), "# 权利要求书\n\n```claims\n1. 一种键盘，包括[底座]{ref=10}和[磁吸模块]{ref=12}。\n2. 根据权利要求1所述的键盘，其特征在于，所述[磁吸模块]{ref=12}包括[触片]{ref=14}。\n```\n");
    await fs.writeFile(file("description"), "# 说明书\n\n## 技术领域\n\n本发明涉及键盘。\n\n## 背景技术\n\n已有键盘。\n\n## 发明内容\n\n一种键盘。\n\n## 附图说明\n\n图1为主视图。\n\n## 具体实施方式\n\n[底座]{ref=10}上设有[磁吸模块]{ref=12}，[磁吸模块]{ref=12}包括[触片]{ref=14}。\n");
    await fs.writeFile(file("drawings"), "# 说明书附图\n\n![图1](figures/1.jpg){refs=\"10 12 14\"}\n");
    await fs.writeFile(file("abstract"), "# 说明书摘要\n\n一种键盘。\n");
    await fs.writeFile(file("request"), 'title: "键盘"\n');
    let check = await f.call("patent.check", { projectId: p.id });
    assert.deepEqual(check.problems, []);
    assert.deepEqual([check.claims.length, check.independent, check.numerals.map((n: any) => n.ref)], [2, [1], ["10", "12", "14"]]);
    await fs.writeFile(file("claims"), "# 权利要求书\n\n```claims\n1. 一种键盘，包括[底座]{ref=10}。\n2. 根据权利要求3所述的键盘。\n```\n");
    check = await f.call("patent.check", { projectId: p.id });
    assert.deepEqual(check.problems.map((x: any) => x.check), ["claims"]);

    // Filed as it stood at the first claims: a delivery on the filing, made without a build here.
    await fs.writeFile(file("claims"), "# 权利要求书\n\n```claims\n1. 一种键盘，包括[底座]{ref=10}和[磁吸模块]{ref=12}。\n```\n");
    await f.call("manuscript.record", { projectId: p.id });
    const b = await f.call("outputs.build", { projectId: p.id, purpose: "replacement-pages" });
    await f.engine.outputs.settled(p.id);
    assert.match((await f.engine.outputs.get(p.id, b.id)).error ?? "", /Nothing was delivered on a filing occasion/);
  } finally {
    await f.close();
  }
});

test("an amended text compared with the filed one: new numerals and names are certain; new sentences and claims are for a person", async () => {
  const { compareWithFiled } = await import("../../packages/core/amendments.ts");
  const filed = [
    { path: "c.md", role: "claims", text: "```claims\n1. 一种键盘，包括[底座]{ref=10}和[磁吸模块]{ref=12}。\n```\n", digest: "a" },
    { path: "d.md", role: "description", text: "# 说明书\n\n[底座]{ref=10}上设有[磁吸模块]{ref=12}。磁吸模块由钕铁硼制成。\n", digest: "b" },
  ];
  const now = [
    { path: "c.md", role: "claims", text: "```claims\n1. 一种键盘，包括[底座]{ref=10}和[磁吸模块]{ref=12}。\n2. 根据权利要求1所述的键盘，其特征在于，磁吸模块由钕铁硼制成。\n3. 根据权利要求1所述的键盘，还包括[触片]{ref=14}。\n```\n", digest: "c" },
    { path: "d.md", role: "description", text: "# 说明书\n\n[底座]{ref=10}上设有[磁吸模块]{ref=12}。磁吸模块由钕铁硼制成。[底板]{ref=10}为铝。\n", digest: "d" },
  ];
  const r = compareWithFiled({ filed, now, filedPictures: {}, nowPictures: {} });
  assert.deepEqual(r.parts.map((p) => [p.role, p.status, p.added.length]), [["claims", "changed", 2], ["description", "changed", 1]]);
  assert.deepEqual(
    r.flags.map((x) => [x.path, x.certain, x.message.split(" ").slice(0, 3).join(" ")]),
    [
      ["c.md", true, "Numeral {ref} ({name})"],
      ["c.md", false, "Claim {n} is"],
      ["c.md", false, "Claim {n} is"],
      ["d.md", true, "{name} was not"],
      ["d.md", false, "A sentence found"],
    ],
  );
});

test("a request's dates stay text, and a request that cannot be read is said once", async () => {
  const { readRequest } = await import("../../packages/engine/patent/patent.ts");
  assert.equal(readRequest("title: 键盘\nfiledOn: 2026-09-16\n").request?.filedOn, "2026-09-16");
  assert.match(readRequest("title: [\n").error ?? "", /./);
  assert.match(readRequest("applicants: []\n").error ?? "", /title/);
});

test("an invention's office files: claims, description, drawings and abstract as the office's filing takes them", () => {
  assert.equal(filingText("所述[磁吸模块]{ref=12}位于\n**底座**上，见`图1`与[说明]{lang=en}。", { claims: true }), "所述磁吸模块（12）位于底座上，见图1与说明。");
  assert.equal(filingText("a [base]{ref=10}\nand a lid", { claims: false, lang: "en" }), "a base 10 and a lid");
  const blocks = descriptionBlocks("# 键盘 说明书\n\n## 技术领域\n\n本发明涉及[底座]{ref=10}，\n尤其涉及键盘。\n\n### 一个例子\n\n例。\n\n- 一项\n\n| a | b |\n");
  assert.deepEqual(blocks.map((b) => [b.kind, b.kind === "heading" ? b.level : 0, b.text.slice(0, 20), b.line]), [
    ["heading", 1, "技术领域", 3],
    ["p", 0, "本发明涉及底座10，尤其涉及键盘。", 5],
    ["heading", 2, "一个例子", 8],
    ["p", 0, "例。", 10],
    ["other", 0, "- 一项", 12],
    ["other", 0, "| a | b |", 14],
  ]);
  const head = (code: string) => `<?xml version='1.0' encoding='UTF-8'?>\n<!DOCTYPE cn-application-body SYSTEM "${code}.dtd">\n<cn-application-body lang="zh" country="CN" dtd-version="1.0">\n`;
  assert.equal(claimsXml([{ n: 1, text: "一种键盘。" }, { n: 2, text: "根据权利要求1所述的键盘<A&B>。" }]), `${head("100001")}  <cn-claims>\n    <claim num="1" id="c0001">\n      <claim-text>一种键盘。</claim-text>\n    </claim>\n    <claim num="2" id="c0002">\n      <claim-text>根据权利要求1所述的键盘&lt;A&amp;B&gt;。</claim-text>\n    </claim>\n  </cn-claims>\n</cn-application-body>\n`);
  assert.equal(descriptionXml("键盘", blocks.filter((b) => b.kind !== "other")), `${head("100002")}  <description>\n    <invention-title>键盘</invention-title>\n    <heading level="1">技术领域</heading>\n    <p num="0001" Italic="0">本发明涉及底座10，尤其涉及键盘。</p>\n    <heading level="2">一个例子</heading>\n    <p num="0002" Italic="0">例。</p>\n  </description>\n</cn-application-body>\n`);
  // A drawing's size in millimetres from its pixels and resolution: U01's figures, 1889 by 1133 pixels at 300 dpi.
  assert.deepEqual(jpegSize(drawing(1889, 1133, 300)), { width: 1889, height: 1133, dpiX: 300, dpiY: 300 });
  assert.deepEqual(jpegSize(drawing(10, 10, null)), { width: 10, height: 10, dpiX: null, dpiY: null });
  assert.equal(jpegSize(Buffer.from("not a picture")), null);
  assert.deepEqual([millimetres(1889, 300), millimetres(1133, 300)], ["159.935", "95.927"]);
  assert.equal(drawingsXml([{ num: 1, file: "U01_100003_0001.jpg", wi: "159.935", he: "95.927" }]), `${head("100003")}  <cn-drawings>\n    <figure num="1" id="f0001" figure-labels="图1">\n      <img file="U01_100003_0001.jpg" wi="159.935" he="95.927" img-format="jpg" img-content="drawing"/>\n    </figure>\n  </cn-drawings>\n</cn-application-body>\n`);
  // A claims block is counted as text; another fenced block is code.
  assert.equal(wordCount("# 权利要求书\n\n```claims\n1. 一种键盘。\n```\n\n```js\nlet x\n```\n", "claims.md"), 10);
  assert.equal(abstractXml(["一种键盘。"]), `${head("100004")}  <cn-abstract>\n    <p num="1" Italic="0">一种键盘。</p>\n  </cn-abstract>\n</cn-application-body>\n`);
});

test("an invention's filing package from the version, delivered on the filing; replacement pages carry each changed document whole", async () => {
  const f = await engineFixture("scholay-patent-invention-filing-");
  try {
    const p = await f.call("projects.create", { name: "Keyboard", folder: path.join(f.root, "Keyboard"), genre: "patent", kind: "utility" });
    const s = await f.call("project.summary", { projectId: p.id });
    const file = (role: string) => path.join(p.root, s.manuscripts[0].parts.find((x: any) => x.role === role).path);
    const figures = path.join(p.root, "manuscript", "parts", "drawings");
    await fs.mkdir(figures, { recursive: true });
    await fs.writeFile(path.join(figures, "01.jpg"), drawing(1889, 1133, 300, 1));
    await fs.writeFile(path.join(figures, "02.jpg"), drawing(1889, 1259, 300, 2));
    await fs.writeFile(file("request"), 'title: "键盘"\napplicants: ["Applicant"]\ninventors: ["Inventor"]\ncase: U09\n');
    await fs.writeFile(file("claims"), "# 权利要求书\n\n```claims\n1. 一种键盘，包括底座和磁吸模块。\n\n2. 根据权利要求1所述的键盘，其特征在于，所述磁吸模块包括触片。\n```\n");
    await fs.writeFile(file("description"), "# 键盘 说明书\n\n## 技术领域\n\n本实用新型涉及键盘。\n\n## 背景技术\n\n已有键盘。\n\n## 发明内容\n\n[底座]{ref=10}上设有[磁吸模块]{ref=12}。\n\n## 附图说明\n\n图1为主视图；图2为剖视图。\n\n## 具体实施方式\n\n如图1，[磁吸模块]{ref=12}吸附于[底座]{ref=10}。\n");
    await fs.writeFile(file("drawings"), '# 说明书附图\n\n![图1 主视](drawings/01.jpg){refs="10 12"}\n\n![图2 剖视](drawings/02.jpg){refs="12"}\n');
    await fs.writeFile(file("abstract"), "# 说明书摘要\n\n一种键盘，\n包括底座。\n");
    await f.call("manuscript.record", { projectId: p.id });
    assert.deepEqual((await f.call("patent.check", { projectId: p.id })).problems, []);
    const build = async (purpose: string) => {
      const b = await f.call("outputs.build", { projectId: p.id, purpose });
      await f.engine.outputs.settled(p.id);
      return f.engine.outputs.get(p.id, b.id);
    };
    const filed = await build("filing-package");
    assert.equal(filed.status, "candidate", filed.error);
    const entries = readZip(await fs.readFile(path.join(f.engine.outputs.candidateDir(p.id, filed.id), "Keyboard.zip")));
    assert.deepEqual(entries.map((e) => e.name), ["100001/100001.xml", "100002/100002.xml", "100003/100003.xml", "100003/U09_100003_0001.jpg", "100003/U09_100003_0002.jpg", "100004/100004.xml"]);
    const xml = (name: string, list = entries) => list.find((e) => e.name === name)!.bytes.toString("utf8");
    assert.match(xml("100001/100001.xml"), /<claim num="2" id="c0002">\n      <claim-text>根据权利要求1所述的键盘，其特征在于，所述磁吸模块包括触片。<\/claim-text>/);
    assert.match(xml("100002/100002.xml"), /<invention-title>键盘<\/invention-title>\n    <heading level="1">技术领域<\/heading>\n    <p num="0001" Italic="0">本实用新型涉及键盘。<\/p>/);
    assert.match(xml("100002/100002.xml"), /<p num="0005" Italic="0">如图1，磁吸模块12吸附于底座10。<\/p>/);
    assert.match(xml("100003/100003.xml"), /<figure num="2" id="f0002" figure-labels="图2">\n      <img file="U09_100003_0002.jpg" wi="159.935" he="106.595" img-format="jpg" img-content="drawing"\/>/);
    assert.match(xml("100004/100004.xml"), /<p num="1" Italic="0">一种键盘，包括底座。<\/p>/);
    assert.deepEqual(entries[4].bytes, drawing(1889, 1259, 300, 2));
    assert.ok(filed.review!.structural!.checks.every((c: any) => c.ok), JSON.stringify(filed.review!.structural!.checks));

    await f.call("outputs.review", { projectId: p.id, buildId: filed.id, format: "filing", note: "As uploaded." });
    const filing = await f.call("occasions.add", { projectId: p.id, kind: "filing", title: "Filed", date: "2026-09-16", counterpart: "Patent office" });
    const delivery = await f.call("deliveries.make", { projectId: p.id, buildIds: [filed.id], title: "Application as filed", occasion: filing.id });

    // Claim 2 narrowed with words of the filed description, and figure 2 redrawn: claims and drawings go in whole.
    await fs.writeFile(file("claims"), "# 权利要求书\n\n```claims\n1. 一种键盘，包括底座和磁吸模块。\n\n2. 根据权利要求1所述的键盘，其特征在于，所述磁吸模块吸附于底座。\n```\n");
    await fs.writeFile(path.join(figures, "02.jpg"), drawing(1889, 1259, 300, 9));
    await f.call("manuscript.record", { projectId: p.id });
    const a = await f.call("patent.amendments", { projectId: p.id });
    assert.equal(a.delivery.id, delivery.id);
    assert.deepEqual(a.parts.filter((x: any) => x.status !== "same").map((x: any) => x.role), ["claims"]);
    assert.deepEqual(a.views.filter((v: any) => v.status !== "same").map((v: any) => [v.index, v.status]), [[2, "replaced"]]);
    assert.ok(a.flags.every((x: any) => !x.certain));
    const pages = await build("replacement-pages");
    assert.equal(pages.status, "candidate", pages.error);
    assert.deepEqual(pages.outputs.map((o: any) => o.path), ["Keyboard - replacement.zip", "Amendments.html"]);
    const replaced = readZip(await fs.readFile(path.join(f.engine.outputs.candidateDir(p.id, pages.id), "Keyboard - replacement.zip")));
    assert.deepEqual(replaced.map((e) => e.name), ["100001/100001.xml", "100003/100003.xml", "100003/U09_100003_0001.jpg", "100003/U09_100003_0002.jpg"]);
    assert.match(xml("100001/100001.xml", replaced), /所述磁吸模块吸附于底座。/);

    // A figure without a resolution cannot be given its size: the check says so, and the build is refused.
    await fs.writeFile(path.join(figures, "02.jpg"), drawing(100, 100, null));
    await f.call("manuscript.record", { projectId: p.id });
    assert.deepEqual((await f.call("patent.check", { projectId: p.id })).problems.map((x: any) => x.message.split(":")[0]), ["{name} gives no resolution"]);
    const refused = await build("filing-package");
    assert.equal(refused.status, "failed");
  } finally {
    await f.close();
  }
});
