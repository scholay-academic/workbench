import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import { findProgram } from "../../packages/engine/kernel/platform.ts";
import { engineFixture } from "../helpers.ts";
import { makePdf, paragraph } from "../pdf.ts";

const houses = () =>
  makePdf([
    [
      { y: 40, text: "HOUSES OF THE VALLEY" },
      { y: 80, text: "1 Houses on Posts", size: 16 },
      ...paragraph(110, ["The stilt house is raised on posts and the space below", "is used for storage, for weaving and for animals."]),
      ...paragraph(150, ["It is entered by a ladder from the side, and the hearth", "stands in the middle of the main room under the ridge"]),
      { y: 760, text: "12" },
    ],
    [
      { y: 40, text: "HOUSES OF THE VALLEY" },
      ...paragraph(80, ["beam, where smoke rises through the thatch.", "The roof is steep and the eaves are deep."], false),
      { y: 760, text: "13" },
    ],
    [
      { y: 40, text: "HOUSES OF THE VALLEY" },
      ...paragraph(80, ["The granary stands apart from the house, on higher posts."]),
      { y: 760, text: "14" },
    ],
  ]);

const has = (program: string) => !!findProgram(program);

async function imported(f: Awaited<ReturnType<typeof engineFixture>>, name: string, bytes: Buffer) {
  const file = await f.file(name, bytes);
  const { itemIds } = await f.call("library.import", { files: [file] });
  await f.engine.tasks.idle();
  return { itemId: itemIds[0], asset: f.store.assetsOf(itemIds[0])[0] };
}

test("a file taken in is read and then given its edition: running heads and page numbers out, paragraphs joined across the page break, a marker at every page", async () => {
  const f = await engineFixture("scholay-edition-", { autoEdition: true });
  const saved = { python: process.env.SCHOLAY_SOURCES_PYTHON, model: process.env.SCHOLAY_LAYOUT_MODEL };
  delete process.env.SCHOLAY_SOURCES_PYTHON;
  delete process.env.SCHOLAY_LAYOUT_MODEL;
  try {
    const { asset } = await imported(f, "houses.pdf", houses());
    const tasks = await f.call("tasks.list", {});
    assert.deepEqual(tasks.map((t: any) => [t.kind, t.state]), [["extract", "done"], ["edition", "done"]]);
    const ed = await f.call("sources.edition", { assetId: asset.id });
    assert.ok(ed && ed.current);
    const md: string = ed.markdown;
    assert.ok(!md.includes("HOUSES OF THE VALLEY"), "the running head is not text");
    assert.ok(!/^1[234]$/mu.test(md), "page numbers are not text");
    assert.match(md, /^The stilt house is raised on posts and the space below is used for storage, for weaving and for animals\.$/mu);
    assert.match(md, /under the ridge <span class="scholay-page" data-page="2"><\/span>beam, where smoke rises/u);
    assert.equal((md.match(/class="scholay-page"/gu) ?? []).length, 3);
    assert.equal(ed.manifest.layout.model, null, "without the layout model the text is read alone");
    assert.deepEqual(ed.manifest.recognised.pages, []);
    // Built once per file version, rules and layout.
    assert.equal((await f.call("sources.buildEdition", { assetId: asset.id })).id, tasks[1].id);
    const base = path.join(f.library.root, "text", asset.version);
    const pointer = JSON.parse(await fs.readFile(path.join(base, "edition.json"), "utf8"));
    assert.ok(fsSync.existsSync(path.join(base, pointer.dir, "edition.md")));
    // Asked again (as after its text was corrected or recognised anew), it is made again, and replaces the first.
    const again = await f.call("sources.buildEdition", { assetId: asset.id, again: true });
    assert.notEqual(again.id, tasks[1].id);
    await f.engine.tasks.idle();
    const next = JSON.parse(await fs.readFile(path.join(base, "edition.json"), "utf8"));
    assert.notEqual(next.dir, pointer.dir);
    assert.ok(!fsSync.existsSync(path.join(base, pointer.dir)), "the edition it replaces is removed");
  } finally {
    if (saved.python) process.env.SCHOLAY_SOURCES_PYTHON = saved.python;
    if (saved.model) process.env.SCHOLAY_LAYOUT_MODEL = saved.model;
    await f.close();
  }
});

test(
  "with a layout, figures are cut out of their page, cleaned and set in; a new edition replaces the old one in one write",
  {
    skip:
      (!(has("magick") && has("pdftoppm")) && "needs ImageMagick and Poppler") ||
      (process.platform === "win32" && "the stand-in for the layout model's Python is a shell script, which Windows does not run as a program"),
  },
  async () => {
    const f = await engineFixture("scholay-edition-", { autoEdition: true });
    const saved = { python: process.env.SCHOLAY_SOURCES_PYTHON, model: process.env.SCHOLAY_LAYOUT_MODEL };
    try {
      delete process.env.SCHOLAY_SOURCES_PYTHON;
      delete process.env.SCHOLAY_LAYOUT_MODEL;
      const { asset } = await imported(f, "houses.pdf", houses());
      const base = path.join(f.library.root, "text", asset.version);
      const first = JSON.parse(await fs.readFile(path.join(base, "edition.json"), "utf8")).dir;
      // A stand-in for the layout model's program: it answers for page 1 with a figure, a caption and a footer.
      // (It tests the engine's part; the model itself is checked on a copy of the real library.)
      const standIn = path.join(f.root, "python-stand-in");
      const regions = JSON.stringify({
        page: 1,
        width: 1275,
        height: 1650,
        regions: [
          { kind: "figure", label: "image", box: { x: 0.1, y: 0.12, w: 0.8, h: 0.08 }, score: 0.9, order: 1 },
          { kind: "footer", label: "footer", box: { x: 0, y: 0.9, w: 1, h: 0.1 }, score: 0.9, order: 2 },
        ],
      });
      await fs.writeFile(standIn, `#!/bin/sh\n# args: -I layout.py <pdf> <out> --model <dir> --dpi <n>\necho '${regions}' > "$4"\necho "progress 1 1" >&2\n`, { mode: 0o755 });
      process.env.SCHOLAY_SOURCES_PYTHON = standIn;
      process.env.SCHOLAY_LAYOUT_MODEL = f.root;
      const task = await f.call("sources.buildEdition", { assetId: asset.id });
      await f.engine.tasks.idle();
      assert.equal(f.engine.tasks.get(task.id)?.state, "done", f.engine.tasks.get(task.id)?.error);
      const ed = await f.call("sources.edition", { assetId: asset.id });
      assert.equal(ed.manifest.layout.model, "PP-DocLayoutV2");
      assert.equal(ed.manifest.figures.length, 1);
      assert.equal(ed.manifest.figures[0].file, "figures/p0001-1.jpg");
      assert.match(ed.markdown, /!\[\]\(figures\/p0001-1\.jpg\)/u);
      const figure = await f.call("sources.editionFigure", { assetId: asset.id, file: "figures/p0001-1.jpg" });
      assert.match(figure.dataUrl, /^data:image\/jpeg;base64,\/9j\//u);
      await assert.rejects(f.call("sources.editionFigure", { assetId: asset.id, file: "../edition.json" }));
      const pointer = JSON.parse(await fs.readFile(path.join(base, "edition.json"), "utf8"));
      assert.notEqual(pointer.dir, first);
      assert.deepEqual((await fs.readdir(base)).filter((d) => d.startsWith("edition-")), [pointer.dir], "the edition replaced is removed");
    } finally {
      if (saved.python) process.env.SCHOLAY_SOURCES_PYTHON = saved.python;
      else delete process.env.SCHOLAY_SOURCES_PYTHON;
      if (saved.model) process.env.SCHOLAY_LAYOUT_MODEL = saved.model;
      else delete process.env.SCHOLAY_LAYOUT_MODEL;
      await f.close();
    }
  },
);
