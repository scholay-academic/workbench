/**
 * Comments (plan, 2.3): a remark on a place in the text or on an object, by
 * the writer, a supervisor or an assistant, with an optional review round
 * and a disposition: what was done about it. Kept in `.scholay/comments.json`.
 */
import path from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod/v4";
import { atomicJson, readJson } from "../kernel/files.ts";

export const CommentSchema = z.object({
  id: z.string(),
  /** Who made it: the writer, a supervisor, a reviewer, the assistant. */
  author: z.enum(["writer", "supervisor", "reviewer", "assistant"]),
  round: z.string().optional(),
  /** The occasion it came back on (writing model, 6.2): a group meeting, a defence, an office notice. */
  occasion: z.string().optional(),
  text: z.string(),
  /** Where it points: an anchor of the manuscript, or a place written as text ("2.1, 5.2.2"). */
  target: z.object({ anchorId: z.string().optional(), path: z.string().optional(), location: z.string().optional() }).optional(),
  disposition: z.object({ status: z.string(), note: z.string().optional(), changeId: z.string().optional() }).optional(),
  /** Every column of the row it came from, for a comment imported from a table. */
  fields: z.record(z.string(), z.string()).optional(),
  from: z.object({ file: z.string(), row: z.string() }).optional(),
  createdAt: z.number(),
});
export type Comment = z.infer<typeof CommentSchema>;

const file = (root: string) => path.join(root, ".scholay", "comments.json");

export async function readComments(root: string): Promise<Comment[]> {
  return readJson<Comment[]>(file(root), []);
}

export async function addComments(root: string, comments: Omit<Comment, "id" | "createdAt">[]) {
  const now = Date.now();
  const all = [...(await readComments(root)), ...comments.map((c) => ({ ...c, id: randomUUID(), createdAt: now }))];
  await atomicJson(file(root), all);
  return all;
}

export async function setDisposition(root: string, id: string, disposition: Comment["disposition"]) {
  const all = await readComments(root);
  const c = all.find((x) => x.id === id);
  if (!c) throw new Error("There is no such comment");
  c.disposition = disposition;
  await atomicJson(file(root), all);
  return c;
}
