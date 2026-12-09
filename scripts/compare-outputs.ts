/**
 * An independent comparison of two builds of the same manuscript, for PDF or
 * Word: it reads the files themselves with other programs (pdfinfo,
 * pdftotext, pdffonts, pdfimages; unzip for Word's parts; LibreOffice to
 * paginate Word) and says what is the same and what differs. It does not use
 * the build's own checks.
 *
 *   npm run compare:outputs -- <reference.pdf|docx> <candidate.pdf|docx> [--json report.json]
 *
 * What it cannot see is said at the end: it compares text, structure and
 * declared formatting; it does not look at a page.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";

const [a, b, ...rest] = process.argv.slice(2);
if (!a || !b) {
  console.error("usage: compare-outputs <reference> <candidate> [--json report.json]");
  process.exit(2);
}
const jsonOut = rest[0] === "--json" ? rest[1] : null;
const run = (cmd: string, args: string[], input?: Buffer) => execFileSync(cmd, args, { maxBuffer: 1 << 30, ...(input ? { input } : {}) });
const text = (cmd: string, args: string[]) => run(cmd, args).toString("utf8");
const sha = (v: string | Buffer) => createHash("sha256").update(v).digest("hex").slice(0, 16);
const rows: { check: string; same: boolean; reference: string; candidate: string; note?: string }[] = [];
const row = (check: string, ra: unknown, rb: unknown, note?: string) => rows.push({ check, same: JSON.stringify(ra) === JSON.stringify(rb), reference: typeof ra === "string" ? ra : JSON.stringify(ra), candidate: typeof rb === "string" ? rb : JSON.stringify(rb), ...(note ? { note } : {}) });
const count = <T,>(xs: T[]) => {
  const m = new Map<string, number>();
  for (const x of xs) m.set(String(x), (m.get(String(x)) ?? 0) + 1);
  return Object.fromEntries([...m.entries()].sort());
};

function pdfFacts(file: string) {
  const info = Object.fromEntries(text("pdfinfo", [file]).split("\n").filter((l) => l.includes(":")).map((l) => [l.slice(0, l.indexOf(":")).trim(), l.slice(l.indexOf(":") + 1).trim()]));
  const pages = text("pdftotext", ["-layout", file, "-"]).split("\f");
  if (pages.at(-1)?.trim() === "") pages.pop();
  const fonts = text("pdffonts", [file]).split("\n").slice(2).filter((l) => l.trim()).map((l) => {
    const c = l.trim().split(/\s+/);
    return { name: c[0].replace(/^[A-Z]{6}\+/, ""), embedded: c.at(-5) === "yes" };
  });
  const images = text("pdfimages", ["-list", file]).split("\n").slice(2).filter((l) => l.trim()).map((l) => {
    const c = l.trim().split(/\s+/);
    return `p${c[0]} ${c[3]}x${c[4]} ${c[5]}`;
  });
  const lines = pages.map((p) => p.split("\n").map((l) => l.trim()).filter(Boolean));
  return { info, pages, fonts, images, lines };
}

/** Every page drawn at 72 dpi in grey, one digest per page: equal digests mean the same pixels. */
function pagePixels(file: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scholay-pixels-"));
  try {
    run("pdftoppm", ["-r", "72", "-gray", file, path.join(dir, "p")]);
    return fs.readdirSync(dir).sort().map((f) => sha(fs.readFileSync(path.join(dir, f))));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function comparePdf(ra: ReturnType<typeof pdfFacts>, rb: ReturnType<typeof pdfFacts>, label = "", files?: [string, string]) {
  const L = (s: string) => `${label}${s}`;
  row(L("page count"), ra.info.Pages, rb.info.Pages);
  row(L("page size"), ra.info["Page size"], rb.info["Page size"]);
  const differing = ra.pages.map((p, i) => (p === rb.pages[i] ? 0 : i + 1)).filter(Boolean);
  row(L("text of every page, in layout order"), `${ra.pages.length} pages, ${sha(ra.pages.join("\f"))}`, `${rb.pages.length} pages, ${sha(rb.pages.join("\f"))}`, differing.length ? `pages that differ: ${differing.slice(0, 30).join(", ")}${differing.length > 30 ? ` … (${differing.length})` : ""}` : undefined);
  // Headers and page numbers: the first and the last line of each page.
  row(L("first line of each page (running headers)"), sha(ra.lines.map((l) => l[0] ?? "").join("\n")), sha(rb.lines.map((l) => l[0] ?? "").join("\n")), `${new Set(ra.lines.map((l) => l[0] ?? "")).size} distinct in the reference`);
  row(L("last line of each page (page numbers)"), sha(ra.lines.map((l) => l.at(-1) ?? "").join("\n")), sha(rb.lines.map((l) => l.at(-1) ?? "").join("\n")));
  row(L("fonts"), [...new Set(ra.fonts.map((f) => f.name))].sort(), [...new Set(rb.fonts.map((f) => f.name))].sort());
  row(L("fonts not embedded"), ra.fonts.filter((f) => !f.embedded).map((f) => f.name), rb.fonts.filter((f) => !f.embedded).map((f) => f.name));
  row(L("images: page, size and colour of each"), `${ra.images.length} images, ${sha(ra.images.join("\n"))}`, `${rb.images.length} images, ${sha(rb.images.join("\n"))}`);
  if (files) {
    const pa = pagePixels(files[0]), pb = pagePixels(files[1]);
    const off = pa.map((d, i) => (d === pb[i] ? 0 : i + 1)).filter(Boolean);
    row(L("every page drawn at 72 dpi, pixel for pixel"), `${pa.length} pages, ${sha(pa.join(""))}`, `${pb.length} pages, ${sha(pb.join(""))}`, off.length ? `pages whose pixels differ: ${off.slice(0, 40).join(", ")}${off.length > 40 ? ` … (${off.length})` : ""}` : undefined);
  }
  return differing;
}

const part = (docx: string, name: string) => {
  try {
    return run("unzip", ["-p", docx, name]).toString("utf8");
  } catch {
    return "";
  }
};
const attr = (xml: string, tag: string, name: string) => [...xml.matchAll(new RegExp(`<${tag}\\b[^>]*\\b${name}="([^"]*)"`, "g"))].map((m) => m[1]);
const paragraphs = (xml: string) => [...xml.matchAll(/<w:p\b[\s\S]*?<\/w:p>/g)].map((m) => [...m[0].matchAll(/<w:t\b[^>]*>([^<]*)<\/w:t>/g)].map((t) => t[1]).join(""));

function docxFacts(file: string) {
  const doc = part(file, "word/document.xml");
  const notes = part(file, "word/footnotes.xml");
  const styles = part(file, "word/styles.xml");
  const listing = text("unzip", ["-Z1", file]).split("\n").filter(Boolean);
  const paras = paragraphs(doc);
  const sections = [...doc.matchAll(/<w:sectPr\b[\s\S]*?<\/w:sectPr>/g)].map((m) => ({
    size: `${attr(m[0], "w:pgSz", "w:w")[0]}x${attr(m[0], "w:pgSz", "w:h")[0]}`,
    margins: ["top", "bottom", "left", "right", "header", "footer", "gutter"].map((k) => attr(m[0], "w:pgMar", `w:${k}`)[0] ?? "").join("/"),
    numbering: `${attr(m[0], "w:pgNumType", "w:fmt")[0] ?? ""} start=${attr(m[0], "w:pgNumType", "w:start")[0] ?? ""}`,
    titlePage: /<w:titlePg\b/.test(m[0]),
    headers: attr(m[0], "w:headerReference", "w:type").sort().join(","),
    footers: attr(m[0], "w:footerReference", "w:type").sort().join(","),
  }));
  const realNotes = [...notes.matchAll(/<w:footnote\b([^>]*)>([\s\S]*?)<\/w:footnote>/g)].filter((m) => !/w:type="(?:separator|continuationSeparator|continuationNotice)"/.test(m[1]));
  const headerFooter = listing.filter((n) => /^word\/(header|footer)\d*\.xml$/.test(n)).sort().map((n) => `${n.replace(/\d+/, "")}: ${paragraphs(part(file, n)).join(" | ")}`);
  return {
    paras,
    notes: realNotes.map((m) => [...m[2].matchAll(/<w:t\b[^>]*>([^<]*)<\/w:t>/g)].map((t) => t[1]).join("")),
    markers: [...doc.matchAll(/<w:footnoteReference\b/g)].length,
    noteRestart: attr(part(file, "word/settings.xml") + doc, "w:numRestart", "w:val"),
    sections,
    styles: sha(styles),
    styleIds: attr(styles, "w:style", "w:styleId").sort(),
    paragraphStyles: count(attr(doc, "w:pStyle", "w:val")),
    fonts: { ascii: count(attr(doc + styles, "w:rFonts", "w:ascii")), eastAsia: count(attr(doc + styles, "w:rFonts", "w:eastAsia")) },
    sizes: count(attr(doc, "w:sz", "w:val")),
    lineSpacing: count([...doc.matchAll(/<w:spacing\b([^>]*)\/>/g)].map((m) => `line=${/w:line="([^"]*)"/.exec(m[1])?.[1] ?? ""} rule=${/w:lineRule="([^"]*)"/.exec(m[1])?.[1] ?? ""}`)),
    indents: count([...doc.matchAll(/<w:ind\b([^>]*)\/>/g)].map((m) => m[1].trim())),
    alignments: count(attr(doc, "w:jc", "w:val")),
    captions: paras.filter((p) => /^(图|表|Figure|Table)\s*[\d一二三四五六七八九十]/.test(p.trim())),
    headings: [...doc.matchAll(/<w:p\b[\s\S]*?<\/w:p>/g)].filter((m) => /<w:pStyle w:val="(Heading|标题|\d)/.test(m[0])).length,
    tables: [...doc.matchAll(/<w:tbl\b/g)].length,
    drawings: [...doc.matchAll(/<w:drawing\b/g)].length,
    media: listing.filter((n) => n.startsWith("word/media/")).map((n) => sha(run("unzip", ["-p", file, n]))).sort(),
    bookmarks: [...doc.matchAll(/<w:bookmarkStart\b/g)].length,
    pageRefs: [...doc.matchAll(/PAGEREF\s+\S+/g)].length,
    contents: paras.filter((p) => /\t\d+$|\.{5,}\s*\d+$/.test(p)).length,
    headerFooter,
    languages: count(attr(doc, "w:lang", "w:val")),
  };
}

/** Paginate a Word file with LibreOffice into a PDF, in a profile of its own. */
function renderDocx(file: string) {
  const soffice = ["/Applications/LibreOffice.app/Contents/MacOS/soffice", "/opt/homebrew/bin/soffice"].find((p) => fs.existsSync(p));
  if (!soffice || !fs.existsSync("/Applications/LibreOffice.app")) return null;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scholay-compare-"));
  try {
    // The same names for the Chinese fonts as the exporter gives LibreOffice, so that it sets 宋体 and 黑体 in real fonts.
    const alias = (from: string, to: string) => `<alias><family>${from}</family><prefer><family>${to}</family></prefer></alias>`;
    fs.writeFileSync(
      path.join(dir, "fonts.conf"),
      `<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig><dir>/System/Library/Fonts</dir><dir>/System/Library/Fonts/Supplemental</dir><dir>/Library/Fonts</dir><cachedir>${dir}/fontcache</cachedir>${[["宋体", "Songti SC"], ["SimSun", "Songti SC"], ["黑体", "Heiti SC"], ["SimHei", "Heiti SC"], ["楷体", "Kaiti SC"], ["华文新魏", "STXinwei"]].map(([a, b]) => alias(a, b)).join("")}</fontconfig>`,
    );
    execFileSync(soffice, [`-env:UserInstallation=file://${dir}/profile`, "--headless", "--convert-to", "pdf", "--outdir", dir, file], { maxBuffer: 1 << 30, env: { ...process.env, FONTCONFIG_FILE: path.join(dir, "fonts.conf") }, stdio: ["ignore", "pipe", "ignore"] });
    const pdf = path.join(dir, path.basename(file).replace(/\.docx$/i, ".pdf"));
    return fs.existsSync(pdf) ? { facts: pdfFacts(pdf), pdf } : null;
  } catch {
    return null;
  }
}

const limits: string[] = [];
if (/\.pdf$/i.test(a)) {
  comparePdf(pdfFacts(a), pdfFacts(b), "", [a, b]);
  limits.push("Compared: page count and size, the text of each page in layout order, running headers and page numbers as text, the font set and embedding, each image's page and size, and every page drawn at 72 dpi in grey, pixel for pixel.", "Equal pixels show the two files draw the same pages. Whether those pages meet the school's requirements is not judged here: that is a person's review against the approved format.");
} else {
  const fa = docxFacts(a), fb = docxFacts(b);
  row("paragraphs of the body, in order", `${fa.paras.length} paragraphs, ${sha(fa.paras.join("\n"))}`, `${fb.paras.length} paragraphs, ${sha(fb.paras.join("\n"))}`, fa.paras.length === fb.paras.length ? `paragraphs whose text differs: ${fa.paras.filter((p, i) => p !== fb.paras[i]).length}` : undefined);
  row("footnote markers in the text", fa.markers, fb.markers);
  row("footnotes, their text in order", `${fa.notes.length} notes, ${sha(fa.notes.join("\n"))}`, `${fb.notes.length} notes, ${sha(fb.notes.join("\n"))}`);
  row("footnote numbering restart", fa.noteRestart, fb.noteRestart);
  row("sections: page size, margins, page-number format and restart, headers and footers", fa.sections, fb.sections);
  row("text of headers and footers", fa.headerFooter, fb.headerFooter);
  row("styles defined", fa.styleIds, fb.styleIds);
  row("styles part", fa.styles, fb.styles);
  row("paragraph styles used, by count", fa.paragraphStyles, fb.paragraphStyles);
  row("fonts named (Latin)", fa.fonts.ascii, fb.fonts.ascii);
  row("fonts named (East Asian)", fa.fonts.eastAsia, fb.fonts.eastAsia);
  row("font sizes used, by count (half-points)", fa.sizes, fb.sizes);
  row("line spacing used, by count", fa.lineSpacing, fb.lineSpacing);
  row("indentation used, by count", fa.indents, fb.indents);
  row("alignment used, by count", fa.alignments, fb.alignments);
  row("captions, their text in order", `${fa.captions.length} captions, ${sha(fa.captions.join("\n"))}`, `${fb.captions.length} captions, ${sha(fb.captions.join("\n"))}`);
  row("tables", fa.tables, fb.tables);
  row("pictures placed", fa.drawings, fb.drawings);
  row("picture files", `${fa.media.length} files, ${sha(fa.media.join("\n"))}`, `${fb.media.length} files, ${sha(fb.media.join("\n"))}`);
  row("bookmarks and page references of the contents", `${fa.bookmarks} bookmarks, ${fa.pageRefs} page references`, `${fb.bookmarks} bookmarks, ${fb.pageRefs} page references`);
  row("language marks, by count", fa.languages, fb.languages);
  const pa = renderDocx(a), pb = renderDocx(b);
  if (pa && pb) {
    comparePdf(pa.facts, pb.facts, "paginated by LibreOffice: ", [pa.pdf, pb.pdf]);
    limits.push("Word was paginated by LibreOffice for the page comparison. Microsoft Word may break pages differently; that needs a look in Word itself.");
  } else limits.push("LibreOffice was not available, so Word was not paginated: page breaks, page-number restarts as rendered and the contents' page numbers were not compared.");
  limits.push("Compared from Word's own parts: the text, footnotes, sections, declared fonts, sizes, spacing, indentation, captions, tables, pictures and the contents' references.", "Not compared: how Word draws a page. Those need a person.");
}

for (const r of rows) console.log(`${r.same ? "same  " : "DIFFER"}  ${r.check}${r.same ? `: ${r.reference.length > 110 ? `${r.reference.slice(0, 110)}…` : r.reference}` : `\n          reference: ${r.reference.slice(0, 600)}\n          candidate: ${r.candidate.slice(0, 600)}`}${r.note ? `\n          ${r.note}` : ""}`);
console.log(`\n${rows.filter((r) => r.same).length} of ${rows.length} the same.`);
for (const l of limits) console.log(l);
if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify({ reference: a, candidate: b, rows, limits }, null, 2));
