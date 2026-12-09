import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { engineFixture, scriptedHost } from "../helpers.ts";
import { makePdf, paragraph } from "../pdf.ts";
import { layoutVersion } from "../../packages/engine/sources/tools.ts";

const houses = () =>
  makePdf(
    [
      [
        { y: 80, text: "1 Houses on Posts", size: 16 },
        ...paragraph(110, ["The stilt house is raised on posts and the space below", "is used for storage, for weaving and for animals."]),
        ...paragraph(150, ["It is entered by a ladder from the side, and the hearth", "stands in the middle of the main room under the ridge"]),
      ],
      [
        ...paragraph(80, ["beam, where smoke rises through the thatch.", "The roof is steep and the eaves are deep."], false),
        { y: 140, text: "1.1 Materials", size: 13 },
        ...paragraph(165, ["Timber comes from the village forest and is cut in the", "dry season, when the sap is low."]),
      ],
      [{ y: 80, text: "deg deg deg deg deg deg deg deg deg deg deg deg deg deg deg deg deg deg deg deg" }, { y: 94, text: "deg deg deg deg deg deg deg deg deg deg deg deg deg deg deg deg deg deg deg deg" }, { y: 108, text: "deg deg deg deg deg deg deg deg deg deg deg deg deg deg deg deg deg deg deg deg" }],
    ],
    [{ title: "Houses on Posts", page: 1 }, { title: "Materials", page: 2 }],
  );

async function imported(f: Awaited<ReturnType<typeof engineFixture>>, name: string, bytes: Buffer) {
  const file = await f.file(name, bytes);
  const { itemIds } = await f.call("library.import", { files: [file] });
  await f.engine.tasks.idle();
  return { itemId: itemIds[0], assetId: f.store.assetsOf(itemIds[0])[0].id, file };
}

test("an imported PDF's text layer is read in the background, once, and divided into sections and paragraphs", async () => {
  const f = await engineFixture();
  try {
    const { assetId } = await imported(f, "houses.pdf", houses());
    const tasks = await f.call("tasks.list", {});
    assert.deepEqual(tasks.map((t: any) => [t.kind, t.state]), [["extract", "done"]]);
    assert.equal((await f.call("sources.extract", { assetId })).id, tasks[0].id, "the same file version is not read twice");
    const o = await f.call("sources.overview", { assetId });
    assert.deepEqual(o.pages.map((p: any) => [p.inUse, p.readable]), [["extracted", true], ["extracted", true], [null, false]]);
    assert.deepEqual(o.outline.map((s: any) => [s.title, s.basis, s.page, s.endPage]), [
      ["Houses on Posts", "outline", 1, 2],
      ["Materials", "outline", 2, 3],
    ]);
    assert.equal(o.stats.paragraphs, 3);
    assert.equal(o.stats.crossPage, 1);
    assert.equal(o.stats.unreadable, 1);
    const p1 = await f.call("sources.page", { assetId, page: 1 });
    const runOn = p1.found.find((s: any) => s.level === "paragraph" && s.end.page === 2);
    assert.match(runOn.text, /hearth\nstands in the middle .* under the ridge beam, where smoke rises/s);
    assert.ok(p1.page.lines.length >= 5, "each line keeps its place on the page");
    const p3 = await f.call("sources.page", { assetId, page: 3 });
    assert.equal(p3.page.readable, false);
    assert.equal(p3.page.why, "repeated-token");
    assert.deepEqual(p3.found.map((s: any) => [s.level, s.unreadable]), [["page", true]]);
    // Unreadable text is not kept: the layer holds only why it failed.
    const version = f.store.asset(assetId)!.version;
    const layer = (await fs.readFile(path.join(f.library.root, "text", version, `extracted-${layoutVersion}.jsonl`), "utf8")).trim().split("\n");
    assert.deepEqual(JSON.parse(layer[3]), { page: 3, text: "", failed: "repeated-token" });
    // Search reads the text in use; the unreadable page is not searched.
    const hits = await f.call("sources.search", { query: "STILT house" });
    assert.deepEqual(hits.map((h: any) => [h.assetId, h.page]), [[assetId, 1]]);
    assert.deepEqual(await f.call("sources.search", { query: "deg deg" }), []);
    const img = await f.call("sources.pageImage", { assetId, page: 1, dpi: 50 });
    assert.match(img.dataUrl, /^data:image\/png;base64,/);
    assert.ok(img.width > 100 && img.height > img.width);
    // A box of the page is cropped from the PDF; nothing is written into the library.
    const crop = await f.call("sources.pageImage", { assetId, page: 1, dpi: 72, box: { x: 0, y: 0, w: 0.5, h: 0.25 } });
    assert.deepEqual([crop.width, crop.height], [306, 198]);
    assert.deepEqual((await fs.readdir(f.library.root)).filter((n) => !n.startsWith(".")).sort(), [f.store.asset(assetId)!.itemId, "text"].sort());
  } finally {
    await f.close();
  }
});

test("a scan is recognised in the chosen language, page by page, and its text is then the one in use", { skip: (!hasSips() && "needs sips") || (!hasEnglishOcr() && "needs Tesseract with English") }, async () => {
  const f = await engineFixture();
  try {
    const scan = await scanOf(f.root, houses());
    const { assetId } = await imported(f, "scan.pdf", scan);
    let o = await f.call("sources.overview", { assetId });
    assert.deepEqual(o.pages.map((p: any) => p.readable), [false], "a scan has no text of its own");
    await assert.rejects(f.call("sources.ocr", { assetId, languages: ["xx_not_installed"] }), /not installed/);
    const task = await f.call("sources.ocr", { assetId, languages: ["eng"] });
    assert.equal((await f.call("sources.ocr", { assetId, languages: ["eng"] })).id, task.id);
    await f.engine.tasks.idle();
    assert.equal((await f.call("tasks.list", {})).find((t: any) => t.id === task.id).state, "done");
    o = await f.call("sources.overview", { assetId });
    assert.deepEqual(o.pages.map((p: any) => [p.inUse, p.readable]), [["ocr", true]]);
    const page = await f.call("sources.page", { assetId, page: 1 });
    const layer = page.page.layers.find((l: any) => l.layer === "ocr");
    assert.match(layer.engine, /^tesseract/);
    assert.deepEqual(layer.languages, ["eng"]);
    assert.ok(layer.confidence > 60);
    assert.ok(page.found.filter((s: any) => s.level === "paragraph").length >= 2);
    assert.match(page.page.text, /stilt house is raised on posts/);
    // A later run over the same pages supersedes the first, whose file is removed.
    const dir = path.join(f.library.root, "text", f.store.asset(assetId)!.version);
    const before = (await fs.readdir(dir)).filter((n) => n.startsWith("ocr-"));
    assert.equal(before.length, 1);
    await f.call("sources.ocr", { assetId, languages: ["eng"], dpi: 200 });
    await f.engine.tasks.idle();
    const after = (await fs.readdir(dir)).filter((n) => n.startsWith("ocr-"));
    assert.equal(after.length, 1);
    assert.notEqual(after[0], before[0]);
  } finally {
    await f.close();
  }
});

test("a found paragraph becomes a record when it is checked; a correction to its page voids the check", async () => {
  const f = await engineFixture();
  try {
    const { assetId } = await imported(f, "houses.pdf", houses());
    const p1 = await f.call("sources.page", { assetId, page: 1 });
    const para = p1.found.find((s: any) => s.level === "paragraph");
    const slice = await f.call("slices.make", { assetId, foundId: para.id });
    assert.equal(slice.maker, "person");
    // Its place on the PDF page is recorded with it, and its image is cut from the page on request.
    assert.ok(slice.boxes.length >= 2 && slice.boxes.every((b: any) => b.page === 1 && b.box.w > 0.3));
    const shown = await f.call("slices.image", { id: slice.id, dpi: 72 });
    assert.equal(shown.page, 1);
    assert.ok(shown.width > 200 && shown.height < 120);
    assert.equal(slice.foundFrom, para.id);
    assert.equal((await f.call("slices.make", { assetId, foundId: para.id })).id, slice.id, "made once");
    const check = await f.call("marks.check", { target: { kind: "slice", sliceId: slice.id } });
    assert.equal(check.by, "person");
    let made = (await f.call("sources.page", { assetId, page: 1 })).made[0];
    assert.equal(made.checks[0].holds, true);
    assert.equal(made.current, true);

    // An assistant cannot record a check, by the catalogue's policy.
    await assert.rejects(
      f.engine.catalogue.call("marks.check", { target: { kind: "slice", sliceId: slice.id } }, { engine: f.engine, host: scriptedHost().host, caller: "agent" }),
      /not available to an assistant/,
    );
    // An assistant's slice and correction are recorded as the assistant's.
    const asAgent = (name: string, input: unknown) =>
      f.engine.catalogue.call(name, input, { engine: f.engine, host: scriptedHost().host, caller: "agent" }) as Promise<any>;
    const theirs = await asAgent("slices.make", { assetId, start: { page: 1, offset: 0 }, end: { page: 1, offset: 17 } });
    assert.equal(theirs.maker, "assistant");

    // A correction must be made against the text in use, and then the check no longer holds.
    await assert.rejects(f.call("sources.correctPage", { assetId, page: 1, text: "x", basedOn: "stale" }), /changed since/);
    const corrected = await asAgent("sources.correctPage", {
      assetId,
      page: 1,
      text: p1.page.text.replace("stilt house", "stilt-house"),
      basedOn: p1.page.digest,
    });
    assert.equal(corrected.inUse, "corrected");
    assert.equal(corrected.layers[0].engine, "assistant");
    made = (await f.call("sources.page", { assetId, page: 1 })).made.find((s: any) => s.id === slice.id);
    assert.equal(made.current, false, "the slice stands on the old text and says so");
    assert.equal(made.checks[0].holds, false);
    await assert.rejects(f.call("marks.check", { target: { kind: "slice", sliceId: slice.id } }), /adjust it first/);
    // Adjusting the slice to the new text lets it be checked again.
    const adjusted = await f.call("slices.adjust", { id: slice.id, start: slice.start, end: slice.end });
    assert.match(adjusted.text, /stilt-house/);
    await f.call("marks.check", { target: { kind: "slice", sliceId: slice.id } });
    made = (await f.call("sources.page", { assetId, page: 1 })).made.find((s: any) => s.id === slice.id);
    assert.deepEqual(made.checks.map((c: any) => c.holds), [false, true]);
  } finally {
    await f.close();
  }
});

test("a region of a page image is a slice; marks can be taken back and the removal undone", async () => {
  const f = await engineFixture();
  try {
    const { assetId } = await imported(f, "houses.pdf", houses());
    const region = await f.call("slices.make", { assetId, region: { page: 2, box: { x: 0.1, y: 0.2, w: 0.5, h: 0.3 } }, note: "the roof" });
    assert.equal(region.level, "region");
    assert.equal(region.note, "the roof");
    const check = await f.call("marks.check", { target: { kind: "slice", sliceId: region.id } });
    const hidden = await f.call("marks.hide", { target: { kind: "slice", sliceId: region.id } });
    assert.equal((await f.call("marks.hide", { target: { kind: "slice", sliceId: region.id } })).id, hidden.id);
    let made = (await f.call("sources.page", { assetId, page: 2 })).made.find((s: any) => s.id === region.id);
    assert.equal(made.hidden.id, hidden.id, "the page gives the hidden mark, so it can be taken back");
    assert.equal(made.checks[0].holds, true);
    const moved = await f.call("slices.adjust", { id: region.id, region: { page: 2, box: { x: 0.1, y: 0.25, w: 0.5, h: 0.3 } } });
    assert.equal(moved.region.box.y, 0.25);
    made = (await f.call("sources.page", { assetId, page: 2 })).made.find((s: any) => s.id === region.id);
    assert.equal(made.checks[0].holds, false, "a moved region is not what was checked");
    const { undo } = await f.call("marks.remove", { id: check.id });
    assert.equal((await f.call("sources.page", { assetId, page: 2 })).made[0].checks.length, 0);
    await f.call("library.undo", { token: undo });
    assert.equal((await f.call("sources.page", { assetId, page: 2 })).made[0].checks.length, 1);
    const shown = await f.call("marks.remove", { id: hidden.id });
    assert.equal((await f.call("sources.page", { assetId, page: 2 })).made[0].hidden, null);
    await f.call("library.undo", { token: shown.undo });
    assert.equal((await f.call("sources.page", { assetId, page: 2 })).made[0].hidden.id, hidden.id);
    // A region stands on the image: a correction of the page text leaves it and its check as they were.
    await f.call("marks.check", { target: { kind: "slice", sliceId: region.id } });
    const p2 = await f.call("sources.page", { assetId, page: 2 });
    await f.call("sources.correctPage", { assetId, page: 2, text: p2.page.text + " (corrected)", basedOn: p2.page.digest });
    made = (await f.call("sources.page", { assetId, page: 2 })).made.find((s: any) => s.id === region.id);
    assert.equal(made.current, true);
    assert.equal(made.checks.at(-1).holds, true);
    // A page's own text can be checked too.
    const pageCheck = await f.call("marks.check", { target: { kind: "pageText", assetId, page: 2 } });
    assert.equal((await f.call("sources.page", { assetId, page: 2 })).checks[0].id, pageCheck.id);
    await assert.rejects(f.call("marks.check", { target: { kind: "pageText", assetId, page: 3 } }), /no readable text/);
  } finally {
    await f.close();
  }
});

function hasEnglishOcr() {
  try {
    return execFileSync("tesseract", ["--list-langs"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).split("\n").includes("eng");
  } catch {
    return false;
  }
}

function hasSips() {
  try {
    execFileSync("which", ["sips"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/** A scan: the first page of a PDF rendered to an image and wrapped as a PDF with no text layer. */
async function scanOf(dir: string, pdf: Buffer) {
  const src = path.join(dir, "src.pdf");
  await fs.writeFile(src, pdf);
  execFileSync("pdftoppm", ["-f", "1", "-l", "1", "-r", "150", "-png", "-singlefile", src, path.join(dir, "scan")]);
  execFileSync("sips", ["-s", "format", "pdf", path.join(dir, "scan.png"), "--out", path.join(dir, "scan.pdf")], { stdio: "ignore" });
  return fs.readFile(path.join(dir, "scan.pdf"));
}

test("Lao marks a PDF sets as lines of their own go back into their line; columns keep their own indents", async () => {
  const { layoutText } = await import("../../packages/engine/sources/tools.ts");
  // "ກ້ານ" with its tone mark set above the line, as some Lao PDFs do.
  const r = layoutText(
    [
      { x0: 72, y0: 96, x1: 80, y1: 100, words: ["້"], xs: [74] },
      { x0: 72, y0: 100, x1: 120, y1: 112, words: ["ກ", "ານ"], xs: [72, 80] },
      // Two columns: each with a first line indented from its own margin.
      { x0: 90, y0: 130, x1: 280, y1: 142, words: ["Left", "column", "starts"] },
      { x0: 72, y0: 144, x1: 280, y1: 156, words: ["and", "goes", "on"] },
      { x0: 72, y0: 158, x1: 280, y1: 170, words: ["to", "its", "end"] },
      { x0: 72, y0: 172, x1: 280, y1: 184, words: ["below"] },
      { x0: 340, y0: 130, x1: 540, y1: 142, words: ["right", "column", "goes"] },
      { x0: 340, y0: 144, x1: 540, y1: 156, words: ["on", "here"] },
      { x0: 376, y0: 158, x1: 540, y1: 170, words: ["A", "new", "paragraph"] },
      { x0: 340, y0: 172, x1: 540, y1: 184, words: ["ends"] },
    ],
    612,
    792,
  );
  const lines = r.text.split("\n").filter(Boolean);
  assert.equal(lines[0].trim(), "ກ້ ານ".replace(" ", " "));
  assert.equal(lines.filter((l) => /^\s{2,}\S/.test(l)).map((l) => l.trim().split(" ")[0]).join(","), "Left,A");
});

test("text a PDF draws twice, the copy a point or two off, is read once", async () => {
  const { extractPages } = await import("../../packages/engine/sources/tools.ts");
  const dir = await fs.mkdtemp(path.join((await import("node:os")).tmpdir(), "scholay-twice-"));
  try {
    const file = path.join(dir, "twice.pdf");
    await fs.writeFile(
      file,
      makePdf([
        [
          { x: 72, y: 100, text: "Whilst agencies and restoration acts were established" },
          { x: 73.8, y: 101.6, text: "Whilst agencies and restoration acts were established" },
          { x: 72, y: 116, text: "acts acts were repeated on purpose" },
          // A copy set more widely, drifting further off along its line.
          { x: 72, y: 140, text: "of the reign of King Rama VI" },
          { x: 73.5, y: 141.8, text: "of the reign of King Rama VI", size: 11.3 },
        ],
      ]),
    );
    const [page] = await extractPages(file);
    assert.match(page.text, /^\s*Whilst agencies and restoration acts were established\n\s*acts acts were repeated on purpose\n+\s*of the reign of King Rama VI\s*$/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("a running head in the left margin stays apart from the body line it sits beside", async () => {
  const { layoutText } = await import("../../packages/engine/sources/tools.ts");
  const body = (y: number, words: string[]) => ({ x0: 170, y0: y, x1: 560, y1: y + 10, words });
  const r = layoutText(
    [
      body(20, ["ern", "customs,", "King", "Rama", "VI", "founded"]),
      body(32, ["ical", "sites.", "The", "Antiquities", "Act"]),
      { x0: 36, y0: 44, x1: 110, y1: 54, words: ["Heritage", "2023,", "6"] },
      body(44, ["ernment", "policies", "and", "governance"]),
      body(56, ["in", "conservation."]),
      // A list number set out to the left of its line is still part of it.
      { x0: 158, y0: 68, x1: 166, y1: 78, words: ["1."] },
      body(68, ["First", "point"]),
    ],
    612,
    792,
  );
  const lines = r.text.split("\n").map((l) => l.trim()).filter(Boolean);
  assert.ok(lines.includes("Heritage 2023, 6"), r.text);
  assert.ok(lines.includes("ernment policies and governance"), r.text);
  assert.ok(lines.includes("1. First point"), r.text);
});
