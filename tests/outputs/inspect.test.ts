// Independent checks as operations (roadmap D3): an output measured from the file itself, and two outputs
// compared fact by fact, with what was measured and what was not. Every file is invented here.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import zlib from "node:zlib";
import { findProgram } from "../../packages/engine/kernel/platform.ts";
import { engineFixture } from "../helpers.ts";
import { makePdf, type PdfLine } from "../pdf.ts";
import { makeDocx } from "../docx.ts";
import { compareFacts, numberRuns, parsePdfFonts, pdfFacts, wordFootnotes, printedNumber, romanValue, wordFacts, unmeasuredNotes } from "../../packages/core/output-facts.ts";
import { inspectOutput } from "../../packages/engine/outputs/inspect.ts";
import { runSandboxed, sandboxState, windowsToolClosed } from "../../packages/engine/outputs/sandbox.ts";
import { readZip } from "../../packages/engine/kernel/zip.ts";
import { digest } from "../../packages/engine/kernel/files.ts";
import { contentFile } from "../../packages/engine/manuscript/gate.ts";
import { agentTools } from "../../packages/engine/assistant/tools.ts";

const have = (program: string) => !!findProgram(program);
// A sandbox the reading programs run in: sandbox-exec on macOS, bubblewrap on Linux where it can run.
const sandboxed = Boolean((await sandboxState()).backend);
const popplerPrograms = ["pdfinfo", "pdftotext", "pdffonts", "pdfimages", "pdftoppm"] as const;
/** MiKTeX ships these beside its TeX tree, inside the user folder, which the sandbox refuses to list. */
const popplerInHome = popplerPrograms.some((name) => {
  const program = findProgram(name);
  return !!program && windowsToolClosed(program);
});
const poppler = sandboxed && popplerPrograms.every(have) && !popplerInHome;
const popplerSkip = popplerInHome ? "Poppler is installed inside the user folder, which the sandbox keeps closed" : "needs a sandbox and Poppler";
const office = process.platform === "darwin" && (have("soffice") || (() => {
  try {
    execFileSync("/bin/test", ["-x", "/Applications/LibreOffice.app/Contents/MacOS/soffice"]);
    return true;
  } catch {
    return false;
  }
})());
const hash = (s: string) => digest(s).slice(0, 16);

/** A page with a running header, a line of body text and a page number at the foot. */
const page = (n: string, body: string): PdfLine[] => [{ y: 60, text: "An Invented Running Header" }, { y: 120, text: body }, { y: 740, x: 300, text: n }];
const book = (second = "The first chapter begins.") => makePdf([page("i", "Preface of an invented book."), page("ii", "Contents."), page("1", second), page("2", "It goes on."), page("3", "It ends.")]);
const paras = (note: string) => [
  { text: "Chapter One", style: "Heading1" },
  { text: "A first paragraph of invented text.", note, spacing: 360, font: "Times New Roman" },
  { text: "Figure 1 An invented drawing" },
];
const docx = (note = "An invented note, p. 5.") => makeDocx({ paragraphs: paras(note), footer: "An invented footer", numbering: { fmt: "lowerRoman", start: 1 }, updateFields: true, dirtyContents: true });

test("page numbers are read from a page's last or first line, and runs break where the count restarts or the style changes", () => {
  assert.equal(romanValue("xiv"), 14);
  assert.equal(romanValue("iiii"), null);
  assert.deepEqual(printedNumber(["Header", "text", "- 12 -"]), { text: "12", style: "arabic", n: 12 });
  assert.deepEqual(printedNumber(["iv", "text"]), { text: "iv", style: "roman", n: 4 });
  assert.deepEqual(printedNumber(["Chapter 2 An Invented Title          17", "text", "a closing sentence of 1999"]), { text: "17", style: "arabic", n: 17 });
  assert.equal(printedNumber(["text only", "and it ends in 1999"]), null);
  const runs = numberRuns(["i", "ii", "1", "2", "3", null, "1", "2"].map((t) => (t ? printedNumber([t]) : null)));
  assert.deepEqual(runs, ["p1–2: i–ii", "p3–5: 1–3", "p7–8: 1–2"]);
});

test("a PDF's facts come from what the programs printed, and two files differ at the pages that differ", () => {
  const info = "Pages:          3\nPage size:      595 x 842 pts (A4)\n";
  const text = (middle: string) => `Header\nOne\n\n1\n\fHeader\n${middle}\n\n2\n\fHeader\nThree\n\n3\n\f`;
  const fonts = "name                                 type              encoding         emb sub uni object ID\n------------------------------------ ----------------- ---------------- --- --- --- ---------\nABCDEF+Invented-Serif                CID TrueType      Identity-H       yes yes yes      7  0\nHelvetica                            Type 1            Custom           no  no  no       9  0\n";
  const a = pdfFacts({ info, text: text("Two"), fonts, images: "" }, hash);
  const b = pdfFacts({ info, text: text("Two, changed"), fonts, images: "" }, hash);
  const fact = (id: string) => a.find((f) => f.id === id)!;
  assert.equal(fact("pdf.pages").value, "3");
  assert.equal(fact("pdf.pageNumbers").value, "p1–3: 1–3");
  assert.equal(fact("pdf.fonts").value, "Helvetica, Invented-Serif");
  assert.equal(fact("pdf.fontsNotEmbedded").value, "Helvetica");
  assert.deepEqual(fact("pdf.firstLines").items, ["Header", "Header", "Header"]);
  const rows = compareFacts(a, b);
  const text2 = rows.find((r) => r.id === "pdf.text")!;
  assert.deepEqual([text2.same, text2.differ, text2.differCount], [false, [2], 1]);
  assert.ok(rows.filter((r) => r.id !== "pdf.text").every((r) => r.same));
  // A fact measured in one file only is not the same, and says so.
  const one = compareFacts(a, a.filter((f) => f.id !== "pdf.images")).find((r) => r.id === "pdf.images")!;
  assert.deepEqual([one.same, one.both, one.candidate], [false, false, ""]);
});

test("a Word file's facts are read from its own parts: notes, sections, fonts, spacing, captions and the fields Word would update", () => {
  const entries = readZip(docx());
  const part = (n: string) => entries.find((e) => e.name === n)?.bytes.toString("utf8");
  const facts = wordFacts({ document: part("word/document.xml")!, footnotes: part("word/footnotes.xml"), styles: part("word/styles.xml"), settings: part("word/settings.xml"), headersFooters: [{ name: "word/footer1.xml", xml: part("word/footer1.xml")! }], media: [] }, hash);
  const value = (id: string) => facts.find((f) => f.id === id)!.value;
  assert.equal(value("word.markers"), "1");
  assert.equal(value("word.notes"), "1");
  assert.equal(value("word.noteRestart"), "eachPage");
  assert.match(facts.find((f) => f.id === "word.sections")!.items![0], /^11906x16838; margins 1440\/1440\/1800\/1800\/851\/992\/0; numbering lowerRoman start=1; headers ; footers default$/);
  assert.deepEqual(facts.find((f) => f.id === "word.headersFooters")!.items, ["footer1.xml: An invented footer"]);
  assert.equal(value("word.lineSpacing"), "line=360 rule=auto: 1");
  assert.equal(value("word.fontsEastAsian"), "SimSun: 1; Times New Roman: 1");
  assert.deepEqual(facts.find((f) => f.id === "word.captions")!.items, ["Figure 1 An invented drawing"]);
  assert.equal(value("word.headings"), "1");
  assert.equal(value("word.fields"), "updateFields=true; dirty=1; TOC: 1");
});

test("Word's notes are counted by one rule, for the build's check and the independent checks alike", () => {
  const body = '<w:p><w:r><w:footnoteReference w:id="1"/></w:r><w:r><w:footnoteReference w:id="2"/></w:r></w:p>';
  const notes = '<w:footnotes><w:footnote w:type="separator" w:id="-1"><w:p/></w:footnote><w:footnote w:type="continuationSeparator" w:id="0"><w:p/></w:footnote><w:footnote w:id="1"><w:p><w:r><w:t>An invented note.</w:t></w:r></w:p></w:footnote><w:footnote w:id="2"/></w:footnotes>';
  const r = wordFootnotes(body, notes);
  assert.equal(r.markers, 2);
  assert.equal(r.notes.length, 2);
  assert.match(r.notes[0], /An invented note/);
  assert.deepEqual(parsePdfFonts("name type encoding emb sub uni object ID\n---- ---- ---- --- --- --- ---------\nABCDEF+Invented-Serif CID TrueType Identity-H yes yes yes 5 0\nHelvetica Type 1 Custom no no no 7 0\n"), [
    { name: "Invented-Serif", embedded: true },
    { name: "Helvetica", embedded: false },
  ]);
});

test("without the reading programs, a Word file's own parts are still measured and what was not is said, with why", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-inspect-"));
  try {
    const file = path.join(dir, "invented.docx");
    await fs.writeFile(file, docx());
    const none = { pdfinfo: null, pdftotext: null, pdffonts: null, pdfimages: null, pdftoppm: null, soffice: null };
    const r = await inspectOutput(file, { stage: path.join(dir, "stage"), deny: [], tools: none });
    assert.equal(r.kind, "word");
    assert.ok(r.facts.some((f) => f.id === "word.notes") && !r.facts.some((f) => f.id.startsWith("word.paginated.")));
    const why = r.notMeasured.map((n) => n.why.text);
    assert.ok(why.includes(unmeasuredNotes.noOffice), why.join("\n"));
    assert.ok(why.includes(unmeasuredNotes.wordFieldsWhy) && why.includes(unmeasuredNotes.layoutWhy));
    // The staging folder is removed afterwards.
    await assert.rejects(fs.stat(path.join(dir, "stage")));
    // A file that is neither PDF nor Word is refused.
    await fs.writeFile(path.join(dir, "notes.txt"), "plain text");
    await assert.rejects(inspectOutput(path.join(dir, "notes.txt"), { stage: path.join(dir, "stage"), deny: [], tools: none }), /Only a PDF or a Word file/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

/** A ZIP of entries already deflated, each with the size its directory claims: to make an archive that lies. */
function rawZip(entries: { name: string; data: Buffer; size: number }[]) {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(e.data.length, 18);
    local.writeUInt32LE(e.size, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(e.data.length, 20);
    central.writeUInt32LE(e.size, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, e.data);
    centrals.push(central, name);
    offset += 30 + name.length + e.data.length;
  }
  const dir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

/** 300 MiB of zeros, deflated a megabyte at a time, so that the test never holds them. */
async function deflatedZeros(mib: number) {
  const z = zlib.createDeflateRaw({ level: 9 });
  const out: Buffer[] = [];
  z.on("data", (c: Buffer) => out.push(c));
  const done = new Promise((ok) => z.on("end", ok));
  const meg = Buffer.alloc(1024 * 1024);
  for (let i = 0; i < mib; i++) if (!z.write(meg)) await new Promise((ok) => z.once("drain", ok));
  z.end();
  await done;
  return Buffer.concat(out);
}

test("a Word file that inflates beyond what the engine reads is refused, whatever size its directory claims", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-inspect-bomb-"));
  try {
    const none = { pdfinfo: null, pdftotext: null, pdffonts: null, pdfimages: null, pdftoppm: null, soffice: null };
    const parts = readZip(docx()).map((e) => ({ name: e.name, data: zlib.deflateRawSync(e.bytes), size: e.bytes.length }));
    const zeros = await deflatedZeros(300);
    for (const size of [300 * 1024 * 1024, 1000]) {
      const file = path.join(dir, `bomb-${size}.docx`);
      await fs.writeFile(file, rawZip([...parts, { name: "word/media/image1.png", data: zeros, size }]));
      await assert.rejects(inspectOutput(file, { stage: path.join(dir, "stage"), deny: [], tools: none }), /too large to read/);
    }
    // The same archive without the bomb is read.
    await fs.writeFile(path.join(dir, "plain.docx"), rawZip(parts));
    assert.equal((await inspectOutput(path.join(dir, "plain.docx"), { stage: path.join(dir, "stage"), deny: [], tools: none })).kind, "word");
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("a program whose output file cannot be written fails, and does not leave the call waiting", { skip: !sandboxed && "needs a sandbox" }, async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-inspect-stdout-"));
  try {
    // Node prints, on every system (Windows has no /bin/echo).
    const echo = ["-e", "process.stdout.write('invented\\n')"];
    const run = runSandboxed(process.execPath, echo, { cwd: dir, stage: dir, deny: [], log: path.join(dir, "log.txt"), stdout: path.join(dir, "gone", "printed.txt") });
    await assert.rejects(Promise.race([run, new Promise((_, no) => setTimeout(() => no(new Error("still waiting")), 10_000))]), /ENOENT/);
    // The same program writing where it can: its output is in the file.
    const ok = await runSandboxed(process.execPath, echo, { cwd: dir, stage: dir, deny: [], log: path.join(dir, "log.txt"), stdout: path.join(dir, "printed.txt") });
    assert.equal(ok.code, 0);
    assert.equal(await fs.readFile(path.join(dir, "printed.txt"), "utf8"), "invented\n");
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("an assistant gets the format report and the comparison among the outputs tool's actions", async () => {
  const f = await engineFixture("scholay-inspect-tools-");
  try {
    const outputs = agentTools(f.engine.catalogue).find((t) => t.name === "outputs")!;
    assert.equal(outputs.actions.compare?.name, "outputs.compare");
    assert.equal(outputs.actions.format_report?.name, "outputs.formatReport");
  } finally {
    await f.close();
  }
});

test("an assistant cannot have a file outside the project read through a link inside it", async () => {
  const f = await engineFixture("scholay-inspect-link-");
  try {
    const p = await f.call("projects.create", { name: "Invented", folder: path.join(f.root, "projects", "Invented") });
    const root: string = p.root;
    const secret = path.join(f.root, "secret.docx");
    await fs.writeFile(secret, docx("A note that is not the project's."));
    await fs.mkdir(path.join(root, "ref"), { recursive: true });
    await fs.writeFile(path.join(root, "ref", "own.docx"), docx());
    await fs.symlink(secret, path.join(root, "ref", "link.docx"));
    await fs.symlink(path.join(root, "ref", "own.docx"), path.join(root, "ref", "inner.docx"));
    await fs.symlink(f.root, path.join(root, "out"));
    const agent = (name: string, input: unknown) => f.engine.catalogue.call(name, input, { engine: f.engine, host: { has: () => false, request: async () => null } as any, caller: "agent" }) as Promise<any>;
    const report = (output: unknown) => agent("outputs.formatReport", { projectId: p.id, output, paginate: false });
    // A link to a file outside, named relative or absolute, and a linked folder that leads outside: refused.
    for (const file of ["ref/link.docx", path.join(root, "ref", "link.docx"), "out/secret.docx", path.join(root, "out", "secret.docx")])
      await assert.rejects(report({ file }), /in the project only/, file);
    await assert.rejects(agent("outputs.compare", { projectId: p.id, reference: { file: "ref/own.docx" }, candidate: { file: "ref/link.docx" }, paginate: false, pixels: false }), /in the project only/);
    // A build whose output in the project was replaced by a link to a file outside: refused as well.
    const buildId = "b0000000-0000-4000-8000-000000000002";
    await fs.mkdir(path.join(root, ".scholay", "builds"), { recursive: true });
    await fs.writeFile(path.join(root, ".scholay", "builds", `${buildId}.json`), JSON.stringify({ id: buildId, createdAt: 2, endedAt: 3, status: "candidate", formats: ["word"], inputs: {}, outputRoot: "project", outputs: [{ path: "ref/link.docx", version: "0".repeat(64), size: 1, format: "word" }] }));
    await assert.rejects(report({ build: buildId, path: "ref/link.docx" }), /in the project only/);
    // A link that stays in the project is the file it points to.
    const inner = await report({ file: "ref/inner.docx" });
    assert.equal(inner.file.label, "own.docx");
    assert.equal(inner.kind, "word");
    // A person may still name the outside file, and the link to it.
    assert.equal((await f.call("outputs.formatReport", { projectId: p.id, output: { file: path.join(root, "ref", "link.docx") }, paginate: false })).file.label, "secret.docx");
  } finally {
    await f.close();
  }
});

test("a build's output is read from that build's own folder: a forged record cannot name another project's candidate", async () => {
  const f = await engineFixture("scholay-inspect-forged-");
  try {
    const a = await f.call("projects.create", { name: "Invented", folder: path.join(f.root, "projects", "Invented") });
    const b = await f.call("projects.create", { name: "Other", folder: path.join(f.root, "projects", "Other") });
    // The other project's candidate, in the engine's data folder.
    const theirs = f.engine.outputs.candidateDir(b.id, "b1");
    await fs.mkdir(theirs, { recursive: true });
    await fs.writeFile(path.join(theirs, "secret.docx"), docx("A note of the other project."));
    // This project's own candidate, and a link in its folder to the other one's.
    const own = "b0000000-0000-4000-8000-000000000001";
    const ownDir = f.engine.outputs.candidateDir(a.id, own);
    await fs.mkdir(ownDir, { recursive: true });
    await fs.writeFile(path.join(ownDir, "Own.docx"), docx());
    await fs.symlink(path.join(theirs, "secret.docx"), path.join(ownDir, "link.docx"));
    const builds = path.join(a.root, ".scholay", "builds");
    await fs.mkdir(builds, { recursive: true });
    const record = (id: string, outputs: string[], file = id) =>
      fs.writeFile(path.join(builds, `${file}.json`), JSON.stringify({ id, createdAt: 2, endedAt: 3, status: "candidate", formats: ["word"], inputs: {}, outputRoot: "data", outputs: outputs.map((o) => ({ path: o, version: "0".repeat(64), size: 1, format: "word" })) }));
    const forged = "b0000000-0000-4000-8000-000000000002";
    const escape = `../../${b.id}/b1/secret.docx`;
    await record(own, ["Own.docx", "link.docx"]);
    await record(forged, [escape]);
    // A record whose id itself leads out of its folder is not a build.
    await record(`../${b.id}/b1`, ["secret.docx"], "b0000000-0000-4000-8000-000000000003");
    const agent = (name: string, input: unknown) => f.engine.catalogue.call(name, input, { engine: f.engine, host: { has: () => false, request: async () => null } as any, caller: "agent" }) as Promise<any>;
    const report = (output: unknown) => agent("outputs.formatReport", { projectId: a.id, output, paginate: false });
    await assert.rejects(report({ build: forged, path: escape }), /in the project only/);
    await assert.rejects(agent("outputs.compare", { projectId: a.id, reference: { build: own, path: "Own.docx" }, candidate: { build: forged, path: escape }, paginate: false, pixels: false }), /in the project only/);
    await assert.rejects(report({ build: own, path: "link.docx" }), /in the project only/);
    await assert.rejects(report({ build: `../${b.id}/b1`, path: "secret.docx" }), /no such build/);
    // The engine refuses the path for a person too, wherever the output is asked for.
    await assert.rejects(f.call("outputs.formatReport", { projectId: a.id, output: { build: forged, path: escape }, paginate: false }), /leaves its build's folder/);
    await assert.rejects(f.engine.outputs.outputFile(a.id, forged, escape), /leaves its build's folder/);
    await assert.rejects(f.engine.outputs.outputFile(a.id, own, "link.docx"), /leaves its build's folder/);
    const { outputs } = await f.call("outputs.measurable", { projectId: a.id });
    assert.deepEqual(outputs.map((o: any) => o.source), [{ build: own, path: "Own.docx" }]);
    // The build's own output is still read.
    const mine = await report({ build: own, path: "Own.docx" });
    assert.equal(mine.file.label, "Own.docx");
    assert.equal(mine.kind, "word");
    // The other project's file is untouched.
    assert.ok((await fs.stat(path.join(theirs, "secret.docx"))).isFile());
  } finally {
    await f.close();
  }
});

test("outputs.measurable lists the PDF and Word outputs whose files are kept, wherever the build put them", async () => {
  const f = await engineFixture("scholay-inspect-list-");
  try {
    const p = await f.call("projects.create", { name: "Invented", folder: path.join(f.root, "projects", "Invented") });
    const root: string = p.root;
    const builds = path.join(root, ".scholay", "builds");
    await fs.mkdir(builds, { recursive: true });
    const record = async (id: string, extra: object, outputs: string[]) =>
      fs.writeFile(path.join(builds, `${id}.json`), JSON.stringify({ id, createdAt: Number(id.slice(-1)), endedAt: Number(id.slice(-1)), status: "candidate", formats: ["pdf"], inputs: {}, outputs: outputs.map((o) => ({ path: o, version: "0".repeat(64), size: 1, format: o.endsWith(".pdf") ? "pdf" : "html" })), ...extra }));
    const id = (n: number) => `b0000000-0000-4000-8000-00000000000${n}`;
    // In the data folder, kept; in the data folder, cleared; in the project; in the project, its file gone.
    await record(id(1), { outputRoot: "data" }, ["Kept.pdf", "Kept.html"]);
    await fs.mkdir(f.engine.outputs.candidateDir(p.id, id(1)), { recursive: true });
    await fs.writeFile(path.join(f.engine.outputs.candidateDir(p.id, id(1)), "Kept.pdf"), book());
    await fs.writeFile(path.join(f.engine.outputs.candidateDir(p.id, id(1)), "Kept.html"), "<p>");
    await record(id(2), { outputRoot: "data", cleared: 5 }, ["Cleared.pdf"]);
    await record(id(3), { purposeName: "Invented purpose" }, ["output/InProject.pdf"]);
    await fs.mkdir(path.join(root, "output"), { recursive: true });
    await fs.writeFile(path.join(root, "output", "InProject.pdf"), book());
    await record(id(4), {}, ["output/Gone.pdf"]);
    const delivered = book();
    await fs.mkdir(path.dirname(contentFile(root, digest(delivered))), { recursive: true });
    await fs.writeFile(contentFile(root, digest(delivered)), delivered);
    await fs.mkdir(path.join(root, ".scholay", "deliveries"), { recursive: true });
    await fs.writeFile(path.join(root, ".scholay", "deliveries", "d1.json"), JSON.stringify({ id: "d1", createdAt: 9, title: "To the committee", files: [{ path: "Invented.pdf", digest: digest(delivered), size: delivered.length, role: "output" }, { path: "Missing.pdf", digest: "1".repeat(64), size: 1, role: "output" }] }));
    const { outputs } = await f.call("outputs.measurable", { projectId: p.id });
    assert.deepEqual(outputs, [
      { source: { build: id(3), path: "output/InProject.pdf" }, at: 3, name: "Invented purpose", purpose: true },
      { source: { build: id(1), path: "Kept.pdf" }, at: 1, name: "pdf", purpose: false },
      { source: { delivery: "d1", path: "Invented.pdf" }, at: 9, name: "To the committee", purpose: false },
    ]);
    // An assistant finds it among the outputs tool's actions.
    assert.equal(agentTools(f.engine.catalogue).find((t) => t.name === "outputs")!.actions.measurable?.name, "outputs.measurable");
  } finally {
    await f.close();
  }
});

test("outputs.compare and outputs.formatReport read builds, deliveries and files of the project in the sandbox, and judge nothing", { skip: !poppler && popplerSkip }, async () => {
  const f = await engineFixture("scholay-inspect-");
  try {
    const p = await f.call("projects.create", { name: "Invented", folder: path.join(f.root, "projects", "Invented") });
    const root: string = p.root;
    await fs.mkdir(path.join(root, "reference"), { recursive: true });
    await fs.writeFile(path.join(root, "reference", "approved.pdf"), book());

    // A build's output, kept in the engine's candidates folder, and a delivery's file, kept by digest.
    const built = book("The first chapter begins again.");
    const buildId = "b0000000-0000-4000-8000-000000000001";
    await fs.mkdir(path.join(f.engine.outputs.candidateDir(p.id, buildId)), { recursive: true });
    await fs.writeFile(path.join(f.engine.outputs.candidateDir(p.id, buildId), "Invented.pdf"), built);
    await fs.mkdir(path.join(root, ".scholay", "builds"), { recursive: true });
    await fs.writeFile(path.join(root, ".scholay", "builds", `${buildId}.json`), JSON.stringify({ id: buildId, createdAt: 2, endedAt: 3, status: "candidate", formats: ["pdf"], inputs: {}, outputRoot: "data", outputs: [{ path: "Invented.pdf", version: digest(built), size: built.length, format: "pdf" }] }));
    const delivered = book();
    const kept = contentFile(root, digest(delivered));
    await fs.mkdir(path.dirname(kept), { recursive: true });
    await fs.writeFile(kept, delivered);
    await fs.mkdir(path.join(root, ".scholay", "deliveries"), { recursive: true });
    await fs.writeFile(path.join(root, ".scholay", "deliveries", "d1.json"), JSON.stringify({ id: "d1", createdAt: 1, title: "To the committee", files: [{ path: "Invented.pdf", digest: digest(delivered), size: delivered.length, role: "output" }] }));

    const report = await f.call("outputs.formatReport", { projectId: p.id, output: { build: buildId, path: "Invented.pdf" } });
    const value = (id: string) => report.facts.find((x: any) => x.id === id)?.value;
    assert.deepEqual([report.kind, value("pdf.pages"), value("pdf.pageNumbers"), value("pdf.fontsNotEmbedded")], ["pdf", "5", "p1–2: i–ii; p3–5: 1–3", "Helvetica"]);
    assert.equal(report.file.digest, digest(built));
    assert.ok(report.notMeasured.some((n: any) => n.why.text === unmeasuredNotes.layoutWhy), "it says it judges no layout");

    // The delivery against the reference: the same pages, pixel for pixel.
    const same = await f.call("outputs.compare", { projectId: p.id, reference: { file: "reference/approved.pdf" }, candidate: { delivery: "d1", path: "Invented.pdf" } });
    assert.equal(same.same, same.total, JSON.stringify(same.rows.filter((r: any) => !r.same)));
    assert.ok(same.rows.some((r: any) => r.id === "pdf.pixels"));
    // The build against the delivery: page 3 differs in text and in pixels, and nothing else does.
    const diff = await f.call("outputs.compare", { projectId: p.id, reference: { delivery: "d1", path: "Invented.pdf" }, candidate: { build: buildId, path: "Invented.pdf" } });
    assert.deepEqual(diff.rows.filter((r: any) => !r.same).map((r: any) => [r.id, r.differ]), [["pdf.text", [3]], ["pdf.pixels", [3]]]);
    assert.deepEqual(Object.keys(diff).sort(), ["candidate", "kind", "measured", "notMeasured", "reference", "rows", "same", "total"]);

    // An assistant names files in the project only, and gets the report without per-page entries unless it asks.
    const outside = path.join(f.root, "elsewhere.pdf");
    await fs.writeFile(outside, book());
    const agent = (name: string, input: unknown) => f.engine.catalogue.call(name, input, { engine: f.engine, host: { has: () => false, request: async () => null } as any, caller: "agent" }) as Promise<any>;
    await assert.rejects(agent("outputs.formatReport", { projectId: p.id, output: { file: outside } }), /in the project only/);
    await assert.rejects(agent("outputs.formatReport", { projectId: p.id, output: { file: "../elsewhere.pdf" } }), /in the project only/);
    const short = await agent("outputs.formatReport", { projectId: p.id, output: { file: path.join(root, "reference", "approved.pdf") } });
    assert.ok(short.facts.every((x: any) => !x.items));
    // A person may name a file anywhere.
    assert.equal((await f.call("outputs.formatReport", { projectId: p.id, output: { file: outside } })).kind, "pdf");
    // A PDF is compared with a PDF only.
    await fs.writeFile(path.join(root, "reference", "approved.docx"), docx());
    await assert.rejects(f.call("outputs.compare", { projectId: p.id, reference: { file: "reference/approved.docx" }, candidate: { file: "reference/approved.pdf" } }), /a PDF with a PDF/);
    // Nothing is left in staging.
    assert.deepEqual(await fs.readdir(path.join(f.engine.dataDir, "staging")).catch(() => []), []);
  } finally {
    await f.close();
  }
});

test("two Word files are compared from their parts and as LibreOffice lays them out", { skip: !(poppler && office) && (popplerInHome ? popplerSkip : "needs the macOS sandbox, Poppler and LibreOffice") }, async () => {
  const f = await engineFixture("scholay-inspect-word-");
  try {
    const p = await f.call("projects.create", { name: "Invented", folder: path.join(f.root, "projects", "Invented") });
    await fs.mkdir(path.join(p.root, "out"), { recursive: true });
    await fs.writeFile(path.join(p.root, "out", "a.docx"), docx());
    await fs.writeFile(path.join(p.root, "out", "b.docx"), docx("An invented note, p. 6."));
    const r = await f.call("outputs.compare", { projectId: p.id, reference: { file: "out/a.docx" }, candidate: { file: "out/b.docx" } });
    assert.equal(r.kind, "word");
    const differ = r.rows.filter((x: any) => !x.same).map((x: any) => x.id);
    assert.ok(differ.includes("word.notes"), differ.join(", "));
    assert.ok(!differ.includes("word.paragraphs") && !differ.includes("word.sections"));
    assert.ok(r.rows.some((x: any) => x.id === "word.paginated.pdf.pages" && x.via === "LibreOffice" && x.same));
    assert.ok(r.notMeasured.some((n: any) => n.why.text === unmeasuredNotes.wordPagesWhy));
  } finally {
    await f.close();
  }
});
