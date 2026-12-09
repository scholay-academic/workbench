/**
 * A patent application's checks and amendments (milestone R13), and a
 * delivery compared with a package handed over elsewhere: the plugin and an
 * agent reach them alike.
 */
import fs from "node:fs/promises";
import { z } from "zod/v4";
import { tr } from "../../core/i18n.ts";
import { operation } from "../catalogue.ts";
import type { Engine } from "../engine.ts";
import { OperationError } from "../errors.ts";
import { digest } from "../kernel/files.ts";
import { readZip } from "../kernel/zip.ts";
import { projectPath } from "../projects/config.ts";

const op = operation<Engine, any, any>;
const projectId = z.string();

const Problem = z.object({ check: z.enum(["claims", "numerals", "form"]), part: z.string(), line: z.number(), message: z.string(), values: z.record(z.string(), z.union([z.string(), z.number()])).optional() });
const Flag = z.object({ path: z.string(), line: z.number(), message: z.string(), values: z.record(z.string(), z.union([z.string(), z.number()])).optional(), certain: z.boolean() });

export const patentOperations = [
  op({
    name: "patent.check",
    class: "query",
    summary:
      "The checks of a patent application's form on its text now. Invention or utility model: the claims (numbered 1, 2, 3; a dependent claim refers only to claims before it; a claim referring to several does so in the alternative and is not the basis of another such claim), the reference numerals across the parts ([name]{ref=12} in the text; each figure's refs), and the request, description sections and abstract length. Design: the request, the views (each named by its view, a JPEG file) and the brief description. Whether a claim is new, inventive or supported stays a person's judgement.",
    input: z.object({ projectId }),
    output: z.object({
      kind: z.string(),
      request: z.record(z.string(), z.unknown()).nullable(),
      claims: z.array(z.object({ n: z.number(), line: z.number(), refs: z.array(z.number()), independent: z.boolean(), multiple: z.boolean(), text: z.string() })),
      independent: z.array(z.number()),
      numerals: z.array(z.object({ ref: z.string(), name: z.string(), uses: z.number(), figures: z.array(z.string()) })),
      views: z.array(z.object({ name: z.string(), file: z.string() })),
      problems: z.array(Problem),
    }),
    effects: [],
    policy: "free",
    host: [],
    run: ({ engine }, { projectId }) => engine.patents.check(projectId),
  }),
  op({
    name: "patent.amendments",
    class: "query",
    summary:
      "A patent application's amendments since filing: each part as filed (the delivery made on the latest filing occasion, or the one named) against the part now, the design's views by their place (replaced, renamed, added, removed), and what needs a person's judgement under the rule that an amendment may not go beyond what was filed. 'certain' marks what is beyond it for sure (a view, numeral or named part the filed text lacks); the rest is for the person to judge.",
    input: z.object({ projectId, deliveryId: z.string().optional() }),
    output: z.object({
      delivery: z.object({ id: z.string(), title: z.string(), createdAt: z.number(), occasion: z.string().nullable(), version: z.object({ row: z.string(), at: z.number() }).nullable() }),
      parts: z.array(z.object({ path: z.string(), role: z.string(), status: z.string(), added: z.array(z.object({ line: z.number(), text: z.string() })), removed: z.array(z.string()) })),
      views: z.array(z.object({ index: z.number(), name: z.string(), status: z.string(), file: z.string(), digest: z.string().optional(), before: z.string().optional(), beforeDigest: z.string().optional(), filedName: z.string().optional() })),
      flags: z.array(Flag),
      changed: z.boolean(),
    }),
    effects: [],
    policy: "free",
    host: [],
    run: ({ engine }, { projectId, deliveryId }) => engine.patents.amendments(projectId, deliveryId),
  }),
  op({
    name: "deliveries.compare",
    class: "query",
    summary:
      "Compare a delivery's files with a ZIP in the project that was handed over elsewhere, such as the package uploaded to a patent office: which files are the same by digest (under the same name or another), which differ, and which are only on one side. Nothing is changed.",
    input: z.object({ projectId, deliveryId: z.string(), path: z.string().min(1) }),
    output: z.object({
      same: z.array(z.object({ file: z.string(), delivery: z.string() })),
      differ: z.array(z.string()),
      onlyInFile: z.array(z.string()),
      onlyInDelivery: z.array(z.string()),
      inner: z.array(z.string()),
    }),
    effects: [],
    policy: "free",
    host: [],
    run: async ({ engine }, { projectId, deliveryId, path: rel }) => {
      const { project } = await engine.projects.open(projectId);
      const delivery = await engine.deliveries.get(projectId, deliveryId);
      let full: string;
      try {
        full = projectPath(project.root, rel);
      } catch {
        throw new OperationError("refused", tr("The path leaves the project"));
      }
      const bytes = await fs.readFile(full).catch(() => null);
      if (!bytes) throw new OperationError("not_found", tr("There is no such file in the project: {path}"), { path: rel });
      let entries;
      try {
        entries = readZip(bytes);
      } catch (e: any) {
        throw new OperationError("invalid_input", tr("The file cannot be read as a ZIP: {error}"), { error: String(e?.message ?? e) });
      }
      // A delivered ZIP is opened too, so that its entries are compared with the file's.
      const inner: { name: string; digest: string }[] = [];
      for (const f of delivery.files.filter((x) => x.path.toLowerCase().endsWith(".zip") && x.role === "output")) {
        const kept = await fs.readFile(engine.deliveries.storedFile(project.root, f.digest)).catch(() => null);
        if (kept) for (const e of readZip(kept)) inner.push({ name: `${f.path}/${e.name}`, digest: digest(e.bytes) });
      }
      const ours = [...delivery.files.map((f) => ({ name: f.path, digest: f.digest })), ...inner];
      const same: { file: string; delivery: string }[] = [];
      const differ: string[] = [];
      const onlyInFile: string[] = [];
      const matched = new Set<string>();
      for (const e of entries) {
        const d = digest(e.bytes);
        const byName = ours.find((o) => o.name === e.name || o.name.endsWith(`/${e.name}`));
        const byDigest = ours.find((o) => o.digest === d && !matched.has(o.name)) ?? ours.find((o) => o.digest === d);
        if (byDigest) {
          same.push({ file: e.name, delivery: byDigest.name });
          matched.add(byDigest.name);
        } else if (byName) {
          differ.push(e.name);
          matched.add(byName.name);
        } else onlyInFile.push(e.name);
      }
      const onlyInDelivery = delivery.files.filter((f) => f.role === "output" && !matched.has(f.path) && !f.path.toLowerCase().endsWith(".zip")).map((f) => f.path);
      return { same, differ, onlyInFile, onlyInDelivery, inner: inner.map((i) => i.name) };
    },
  }),
];
