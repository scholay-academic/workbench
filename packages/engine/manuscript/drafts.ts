/**
 * Drafts written elsewhere (distillation, 6.7): a Word, Markdown, LaTeX, text
 * or JSON file of at most 30 MB is taken in beside the records, to be read
 * and turned into proposals by hand or by an assistant. JSON shaped as a
 * change is recognised as one. The manuscript is never overwritten by a draft.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { importedChange } from "../../core/imported-change.ts";
import { tr } from "../../core/i18n.ts";
import { OperationError } from "../errors.ts";
import { zipPart } from "../kernel/zip.ts";
import { atomicJson, copyReplaced, digest, readJson, readReplaced, statReplaced } from "../kernel/files.ts";

const maxBytes = 30_000_000;
const kinds = /\.(docx|md|markdown|tex|txt|json)$/i;

export type Draft = { id: string; name: string; bytes: number; version: string; importedAt: number; kind: string; change: boolean };

const dir = (root: string) => path.join(root, ".scholay", "imported-drafts");
const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

/** Paragraph texts of a Word document's body, in order. */
export async function docxParagraphs(file: string) {
  const part = await zipPart(file, "word/document.xml");
  if (!part) throw new Error("The file has no word/document.xml: it is not a Word document");
  const stdout = part.toString("utf8");
  return [...stdout.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)]
    .map((p) =>
      [...p[0].matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\/>/g)]
        .map((t) => t[1] ?? " ")
        .join("")
        .replace(/&(#x?[0-9a-f]+|\w+);/gi, (all, name: string) =>
          name[0] === "#" ? String.fromCodePoint(name[1].toLowerCase() === "x" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10)) : (entities[name] ?? all),
        )
        .trim(),
    )
    .filter(Boolean);
}

export async function listDrafts(root: string): Promise<Draft[]> {
  const out: Draft[] = [];
  for (const id of await fs.readdir(dir(root)).catch(() => [])) {
    const record = await readJson<Draft | null>(path.join(dir(root), id, "draft.json"), null);
    if (record) out.push(record);
    else {
      // A draft the earlier app took in: its folder holds the file alone.
      const files = (await fs.readdir(path.join(dir(root), id)).catch(() => [])).filter((f) => kinds.test(f));
      if (files[0]) {
        const stat = await statReplaced(path.join(dir(root), id, files[0]));
        out.push({ id, name: files[0], bytes: stat.size, version: "", importedAt: stat.mtimeMs, kind: path.extname(files[0]).slice(1).toLowerCase(), change: false });
      }
    }
  }
  return out.sort((a, b) => b.importedAt - a.importedAt);
}

/** Take a file in as a draft: a copy beside the records. */
export async function importDraft(root: string, source: string): Promise<Draft> {
  const stat = await statReplaced(source).catch(() => null);
  if (!stat?.isFile()) throw new OperationError("not_found", tr("There is no such file"));
  if (!kinds.test(source)) throw new OperationError("refused", tr("A draft is a Word, Markdown, LaTeX, text or JSON file"));
  if (stat.size > maxBytes) throw new OperationError("refused", tr("A draft is at most 30 MB"));
  const id = randomUUID();
  const name = path.basename(source);
  await fs.mkdir(path.join(dir(root), id), { recursive: true });
  await copyReplaced(source, path.join(dir(root), id, name));
  const bytes = await readReplaced(path.join(dir(root), id, name));
  const kind = path.extname(name).slice(1).toLowerCase();
  const draft: Draft = { id, name, bytes: bytes.length, version: digest(bytes), importedAt: Date.now(), kind, change: kind === "json" && !!importedChange(bytes.toString("utf8")) };
  await atomicJson(path.join(dir(root), id, "draft.json"), draft);
  return draft;
}

/** A draft's text, a page of lines at a time; a JSON draft shaped as a change is given as that change as well. */
export async function readDraft(root: string, id: string, from = 1, lines = 400) {
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new OperationError("invalid_input", tr("There is no such draft"));
  const draft = (await listDrafts(root)).find((d) => d.id === id);
  if (!draft) throw new OperationError("not_found", tr("There is no such draft"));
  const file = path.join(dir(root), id, draft.name);
  const text = draft.kind === "docx" ? (await docxParagraphs(file)).join("\n\n") : await readReplaced(file, "utf8");
  const all = text.split("\n");
  const start = Math.max(1, from);
  return { ...draft, from: start, lines: all.length, text: all.slice(start - 1, start - 1 + Math.min(lines, 2000)).join("\n"), ...(draft.kind === "json" ? { proposal: importedChange(text) } : {}) };
}
