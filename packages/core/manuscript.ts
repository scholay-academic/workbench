/**
 * The manuscript's records (distillation, 6; plan, 2.4). The shapes of
 * changes, transactions and history rows are the earlier app's, so that a
 * project's history carries over unchanged.
 */
import { z } from "zod/v4";
import { lineHunks, type Hunk } from "./hunks.ts";

/** The version an edit names for a file that does not exist yet. */
export const NEW_FILE = "0".repeat(64);

export const EditSchema = z
  .object({
    path: z.string().min(1).max(4096),
    version: z.string().length(64),
    before: z.string().max(2_000_000),
    after: z.string().max(2_000_000),
    anchorId: z.string().optional(),
    /** The edit writes a file that does not exist yet; `before` is empty. */
    create: z.boolean().optional(),
    /** The edit replaces the whole file: `before` is all of its text, which may be empty (the assistant's change set). */
    whole: z.boolean().optional(),
  })
  .refine((e) => (e.create ? !e.before && !!e.after : e.whole ? true : !!e.before), {
    message: "An edit needs the original text; a new file needs create, an empty original and its text",
  });

/**
 * A file a proposal brings into the project with its text (plan, 2.5): a
 * figure taken from a candidate of this project, written when the proposal is
 * accepted, together with the edit that refers to it.
 */
export const ProposedFileSchema = z.object({
  /** Where it goes in the project: under figures/. It must not exist yet. */
  path: z.string().min(1).max(4096),
  /** The candidate folder it comes from (an analysis or artefacts of this project). */
  candidate: z.string().max(200),
  /** The file in that folder, such as outputs/figure.png. */
  file: z.string().min(1).max(4096),
  /** Set by Scholay when proposed: the file's digest and size. */
  version: z.string().length(64).optional(),
  size: z.number().optional(),
});
export type ProposedFile = z.infer<typeof ProposedFileSchema>;

export const ChangeInputSchema = z.object({
  /** Optional: a version is named by its number and time, not by a title. */
  title: z.string().max(500).optional(),
  reason: z.string().max(20000),
  evidence: z.array(z.string().max(4096)).max(100),
  model: z.string().max(200).optional(),
  constraints: z.string().max(20000).optional(),
  edits: z.array(EditSchema).min(1).max(30),
  /** Files that come with the text: a figure and the paragraph that refers to it are one change. */
  files: z.array(ProposedFileSchema).max(10).optional(),
});
export type ChangeInput = z.infer<typeof ChangeInputSchema>;

export const ChangeSetSchema = ChangeInputSchema.extend({
  id: z.string(),
  createdAt: z.number(),
  /** A proposal turned down is discarded, so there is no "rejected". */
  status: z.enum(["proposed", "accepted", "conflict", "recovering"]),
  acceptedAt: z.number().optional(),
  /** Where the acceptance came from: the interface, the assistant's tool, or a person's own writing taken in at a fixed point. */
  acceptedVia: z.enum(["app", "assistant", "hand"]).optional(),
  error: z.string().optional(),
  source: z.enum(["manual", "ai", "import", "outside"]),
  results: z.record(z.string(), z.string()).optional(),
  /** For a change the gate took in: the job that was running when the file changed. */
  duringJob: z.string().optional(),
  /** For the assistant's change set: the turn whose writes it gathers (design, 4). */
  turn: z.string().optional(),
  /** For the assistant's change set: who rewrote part of it before it was accepted (the interface, or the assistant's tool). */
  amendedVia: z.enum(["app", "assistant"]).optional(),
});
export type ChangeSet = z.infer<typeof ChangeSetSchema>;

/**
 * A change summed up without its texts: what proposing, accepting and
 * discarding answer, through every door. A turn's change set keeps every file
 * whole, before and after, so on a long manuscript the change itself runs to
 * hundreds of thousands of characters; this stays a line or two a file. The
 * texts are read with manuscript.proposal, a file at a time if need be.
 */
export const ChangeSummarySchema = z.object({
  id: z.string(),
  /** As recorded; a proposal just turned down is no longer recorded, and is "discarded". */
  status: z.enum(["proposed", "accepted", "conflict", "recovering", "discarded"]),
  /** The assistant's turn whose writes the change gathers; null for a proposal of its own. */
  turn: z.string().nullable(),
  /** Why it was not written (a conflict), or what is left to do after it was. */
  error: z.string().optional(),
  files: z.array(
    z.object({
      path: z.string(),
      /**
       * The version (digest) a further edit of the file names: the file as the
       * turn's change set has it, as it stands for a proposal of its own, as
       * written once accepted.
       */
      version: z.string(),
      /** The change makes the file. */
      create: z.boolean().optional(),
      /** The places of the file that change: a proposal's edits, the hunks of a turn's change set. */
      edits: z.number(),
      /** Characters removed and added, without the unchanged text around them. */
      chars: z.number(),
    }),
  ),
  /** Files the change brings with the text (figures): where each goes, its digest and its size. */
  brings: z.array(z.object({ path: z.string(), version: z.string().optional(), size: z.number().optional() })).optional(),
});
export type ChangeSummary = z.infer<typeof ChangeSummarySchema>;

/** Characters removed and added from one text to the other, without what both keep at either end. */
function changedChars(before: string, after: string) {
  const most = Math.min(before.length, after.length);
  let head = 0;
  while (head < most && before.charCodeAt(head) === after.charCodeAt(head)) head++;
  let tail = 0;
  while (tail < most - head && before.charCodeAt(before.length - 1 - tail) === after.charCodeAt(after.length - 1 - tail)) tail++;
  return before.length + after.length - 2 * (head + tail);
}

/** The same for a hunk; whole lines added or removed take their line break with them. */
function hunkChars(h: Hunk) {
  const removed = h.removed.join("\n"), added = h.added.join("\n");
  return h.removed.length && h.added.length ? changedChars(removed, added) : removed.length + added.length + 1;
}

/**
 * A change summed up (ChangeSummarySchema). `digest` is the engine's, the
 * SHA-256 of a text, given so that this stays free of I/O. `discarded` says
 * the change was just turned down: its record is gone.
 */
export function summarizeChange(change: ChangeSet, digest: (text: string) => string, discarded = false): ChangeSummary {
  const byPath = new Map<string, ChangeSet["edits"]>();
  for (const e of change.edits) byPath.set(e.path, [...(byPath.get(e.path) ?? []), e]);
  const files = [...byPath].map(([path, edits]) => {
    const [first] = edits;
    // A new file and a turn's change set hold whole texts; a proposal of its own holds exact edits.
    const places = first.create
      ? [first.after.length]
      : first.whole
        ? lineHunks(first.before, first.after).map(hunkChars)
        : edits.map((e) => changedChars(e.before, e.after));
    const version = discarded
      ? first.version
      : change.status === "accepted"
        ? (change.results?.[path] ?? (first.whole || first.create ? digest(first.after) : first.version))
        : change.turn
          ? digest(first.after)
          : first.version;
    return { path, version, ...(first.create ? { create: true } : {}), edits: places.length, chars: places.reduce((n, c) => n + c, 0) };
  });
  return {
    id: change.id,
    status: discarded ? "discarded" : change.status,
    turn: change.turn ?? null,
    ...(change.error ? { error: change.error } : {}),
    files,
    ...(change.files?.length ? { brings: change.files.map((f) => ({ path: f.path, version: f.version, size: f.size })) } : {}),
  };
}

export type BuildRun = {
  id: string;
  createdAt: number;
  status: "running" | "candidate" | "failed" | "cancelled" | "interrupted" | "sealed";
  inputs: Record<string, string>;
  steps: unknown[];
  formats?: string[];
  outputs: { path: string; version: string; size: number }[];
  error?: string;
  manualReview?: string;
  sealedAt?: number;
  templateVersion: string;
};

export type AnchorKind = "heading" | "paragraph" | "source";
export type ManuscriptAnchor = {
  id: string;
  path: string;
  version: string;
  start: number;
  end: number;
  text: string;
  kind: AnchorKind;
  state: "located" | "unresolved";
  previousVersion?: string;
};

export type SnapshotInfo = {
  label: string;
  created: string;
  chapters: { path: string; title: string }[];
  blocks: number;
  releases: { name: string; path: string }[];
};

export type HistoryRow = {
  id: string;
  kind: "change" | "outside" | "start" | "snapshot";
  version: number | null;
  at: number;
  changeId?: string;
  paths?: string[];
  builds: string[];
  current: boolean;
  snapshot?: SnapshotInfo;
  before?: string;
};

const isMarkdown = (path: string) => /\.(md|markdown)$/i.test(path);

/**
 * A file cut into blocks: runs of non-blank lines. In LaTeX a block is a
 * heading (a sectioning command), source (environments, inputs, definitions)
 * or a paragraph, and comment-only blocks are skipped. In Markdown a heading
 * starts with #, a fenced block or a raw block is source, and a fenced block
 * stays one block even when it holds blank lines.
 */
export function sourceBlocks(text: string, path = "main.tex") {
  const parts: { start: number; end: number; text: string; kind: AnchorKind }[] = [];
  if (isMarkdown(path)) {
    const re = /^(```|~~~)[^\n]*\n[\s\S]*?^\1[ \t]*$|[^\n]+(?:\n(?![\t ]*\n)[^\n]+)*/gm;
    for (const m of text.matchAll(re)) {
      const value = m[0];
      const trimmed = value.trim();
      if (!trimmed || /^<!--[\s\S]*-->$/.test(trimmed)) continue;
      parts.push({
        start: m.index!,
        end: m.index! + value.length,
        text: value,
        kind: /^#{1,6}\s/.test(trimmed) ? "heading" : /^(```|~~~)|^:::|^<[a-z]/i.test(trimmed) ? "source" : "paragraph",
      });
    }
    return parts;
  }
  const re = /[^\n]+(?:\n(?![\t ]*\n)[^\n]+)*/g;
  for (const m of text.matchAll(re)) {
    const value = m[0];
    if (!value.trim() || value.trim().startsWith("%")) continue;
    parts.push({
      start: m.index!,
      end: m.index! + value.length,
      text: value,
      kind: /^\\(?:sub)*section\b/m.test(value)
        ? "heading"
        : /\\(?:begin|end|input|include|newcommand|documentclass)\b/.test(value)
          ? "source"
          : "paragraph",
    });
  }
  return parts;
}

/** A chapter's title: its first heading, else the file name. */
export function chapterTitle(text: string, path: string) {
  const name = path.split("/").pop() ?? path;
  if (isMarkdown(path)) {
    const front = /^---\n[\s\S]*?\ntitle:\s*["']?([^\n"']+)["']?\s*\n[\s\S]*?\n---/.exec(text);
    return front?.[1] ?? /^#\s+(.+)$/m.exec(text)?.[1].trim() ?? name.replace(/\.(md|markdown)$/i, "");
  }
  const t = text.match(/\\(?:chapter|(?:sub)*section)\*?\{((?:[^{}]|\{[^{}]*\})+)\}/)?.[1];
  // Spacing and formatting commands are not part of the title: 第一章\quad 绪论 → 第一章 绪论.
  return t ? t.replace(/\\(?:quad|qquad|,|;|enspace|hspace\{[^}]*\}|\\)/g, " ").replace(/\\[a-zA-Z]+\{([^}]*)\}/g, "$1").replace(/\s+/g, " ").trim() : name;
}

/**
 * Words of body text. Chinese and Japanese count by character, as their
 * writing conventions do; every other script by word, with Thai and Lao
 * words found by the runtime's word segmenter, since they are not spaced.
 */
export function wordCount(text: string, path: string) {
  const latex = (tex: string) =>
    tex
      .replace(/(^|[^\\])%.*$/gm, "$1")
      .replace(/\\(?:begin|end)\{[^}]*\}/g, " ")
      .replace(/\\[a-zA-Z]+\*?(\[[^\]]*\])?/g, " ")
      .replace(/[{}]/g, " ");
  let body = text;
  if (isMarkdown(path))
    body = body
      .replace(/^---\n[\s\S]*?\n---\n/, "")
      .replace(/<!--[\s\S]*?-->/g, " ")
      // Text kept as LaTeX (an abstract's environment, a table) is still text: counted as LaTeX is.
      .replace(/^(`{3,}|~{3,})\{=(?:latex|tex)\}[ \t]*\n([\s\S]*?)^\1[ \t]*$/gm, (_whole, _fence: string, tex: string) => ` ${latex(tex)} `)
      // A patent's claims block is text too (R13); other fenced blocks are code.
      .replace(/^(`{3,}|~{3,})claims[ \t]*\n([\s\S]*?)^\1[ \t]*$/gm, (_whole, _fence: string, claims: string) => ` ${claims} `)
      .replace(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?^\1[ \t]*$/gm, "")
      .replace(/(`+)([^`\n]+)\1\{=(?:latex|tex)\}/g, (_whole, _ticks: string, tex: string) => ` ${latex(tex)} `)
      .replace(/^:::.*$/gm, "")
      .replace(/\]\{[^}\n]*\}/g, "]")
      .replace(/\[@[^\]]*\]|@[\w:-]+/g, "")
      .replace(/[#*_`>|]/g, " ");
  else body = latex(body);
  const cjk = (body.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu) ?? []).length;
  const rest = body.replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu, " ");
  let words = 0;
  for (const s of new Intl.Segmenter("und", { granularity: "word" }).segment(rest)) if (s.isWordLike) words++;
  return cjk + words;
}
