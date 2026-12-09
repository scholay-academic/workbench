import { literatureRoles } from "../../core/records.ts";
import { renameOver } from "../kernel/files.ts";
import { importBatchFile, isBatchManifest } from "../library/batch.ts";
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod/v4";
import {
  ItemSchema,
  NoteSchema,
  ProjectSchema,
  SnapshotSchema,
  TagSchema,
} from "../../core/records.ts";
import { operation } from "../catalogue.ts";
import { OperationError } from "../errors.ts";
import { tr } from "../../core/i18n.ts";
import type { Engine } from "../engine.ts";

const ids = z.array(z.string()).max(10_000);
const ImportResult = z.object({
  itemIds: z.array(z.string()),
  duplicates: z.array(z.string()),
  datasets: z.array(z.string()),
});
const TagChange = z.object({ affected: z.number(), undo: z.string() });
const ItemInput = ItemSchema.omit({
  id: true,
  createdAt: true,
  updatedAt: true,
  provenance: true,
  tagIds: true,
  removed: true,
}).extend({ id: z.string().optional(), tagIds: z.array(z.string()).optional() });

const op = operation<Engine, any, any>;

export const libraryOperations = [
  op({
    name: "engine.info",
    class: "query",
    summary: "The engine's version, data folder, library folder and record counts, and whether it is offline.",
    input: z.object({}),
    output: z.object({
      version: z.string(),
      build: z.string(),
      schema: z.number(),
      dataDir: z.string(),
      libraryRoot: z.string(),
      counts: z.record(z.string(), z.number()),
      offline: z.boolean(),
    }),
    effects: [],
    policy: "free",
    host: [],
    run: ({ engine }) => engine.info(),
  }),
  op({
    name: "projects.list",
    class: "query",
    summary: "Every project the engine knows, with how many library records each draws on.",
    input: z.object({}),
    output: z.array(ProjectSchema.extend({ links: z.number() })),
    effects: [],
    policy: "free",
    host: [],
    run: ({ engine }) =>
      engine.store
        .projects()
        .map((p) => ({ ...p, links: engine.store.linksOf(p.id).length }))
        .sort((a, b) => a.name.localeCompare(b.name)),
  }),
  op({
    name: "library.snapshot",
    class: "query",
    summary: "Every record, file, link, tag and project, with what is found on disk.",
    input: z.object({}),
    output: SnapshotSchema,
    effects: [],
    policy: "free",
    host: [],
    run: ({ engine }) => engine.library.snapshot(),
  }),
  op({
    name: "library.usage",
    class: "query",
    summary: "The projects that draw on these records.",
    input: z.object({ ids }),
    output: z.object({ projects: z.array(z.string()) }),
    effects: [],
    policy: "free",
    host: [],
    run: ({ engine }, { ids }) => ({ projects: engine.library.usage(ids) }),
  }),
  op({
    name: "library.bibtex",
    class: "query",
    summary: "BibTeX entries for these records.",
    input: z.object({ ids }),
    output: z.object({ text: z.string() }),
    effects: [],
    policy: "free",
    host: [],
    run: ({ engine }, { ids }) => ({ text: engine.library.bibliography(ids) }),
  }),
  op({
    name: "library.import",
    class: "act",
    summary:
      "Copy files into the library. The same content reuses its record; a PDF becomes a publication, anything else a dataset. With itemId, the files are attached to that record. A publication batch (a .scholay-literature.json manifest, chosen by itself) brings its PDFs with their records, checked whole before anything is added.",
    input: z.object({
      files: z.array(z.string()).optional(),
      itemId: z.string().optional(),
    }),
    output: ImportResult.nullable(),
    effects: ["item", "asset"],
    policy: "free",
    host: ["pickFiles"],
    run: async ({ engine, host }, { files, itemId }) => {
      let chosen = files;
      if (!chosen) {
        if (!host.has("pickFiles"))
          throw new OperationError("invalid_input", tr("Name the files to import"));
        chosen = await host.request<string[] | null>("pickFiles", { multiple: true });
        if (!chosen) return null;
      }
      // A publication batch is imported by itself: its manifest names the files and their records.
      if (chosen.some(isBatchManifest)) {
        if (chosen.length !== 1 || itemId)
          throw new OperationError("invalid_input", tr("Import a publication batch by itself, without attaching it to an existing record"));
        return importBatchFile(engine.library, chosen[0]);
      }
      return engine.library.importFiles(chosen, itemId);
    },
  }),
  op({
    name: "library.importProjectFiles",
    class: "edit",
    summary:
      "Copy files that lie in this project's folder into the library, named by their paths in the project. The same content reuses its record; a PDF becomes a publication, anything else a dataset. With itemId, the files are attached to that record (one made by citations.add_records, say). The records are drawn into the project. The project's own files stay where they are.",
    input: z.object({
      projectId: z.string(),
      paths: z.array(z.string()).min(1).max(20),
      itemId: z.string().optional(),
    }),
    output: ImportResult,
    effects: ["item", "asset", "link"],
    policy: "confirm",
    host: [],
    ask: (engine, { paths, itemId }) =>
      itemId
        ? { text: /* i18n */ "Add files of this project to the library, attached to the record “{title}”", vars: { title: engine.store.item(itemId)?.title || itemId }, items: paths }
        : { text: /* i18n */ "Add files of this project to the library as new records", items: paths },
    run: async ({ engine }, { projectId, paths, itemId }) => {
      const files: string[] = [];
      for (const rel of paths) files.push(await engine.projects.projectFile(projectId, rel));
      const result = await engine.library.importFiles(files, itemId);
      if (result.itemIds.length) engine.library.addToScope(projectId, [...new Set(result.itemIds)]);
      return result;
    },
  }),
  op({
    name: "library.save",
    class: "edit",
    summary:
      "Create or edit a record. A DOI another record has is reported and nothing is written, unless allowDuplicate.",
    input: z.object({ item: ItemInput, allowDuplicate: z.boolean().optional() }),
    output: z.object({ item: ItemSchema, duplicate: z.boolean() }),
    effects: ["item"],
    policy: "free",
    host: [],
    run: ({ engine }, { item, allowDuplicate }) => engine.library.save(item, allowDuplicate),
  }),
  op({
    name: "library.remove",
    class: "edit",
    summary:
      "Remove records from the library and so from every project. Files, notes and links stay. Asks first when a project draws on them.",
    input: z.object({ ids, confirmed: z.boolean().optional() }),
    output: z.object({ removed: z.number(), undo: z.string() }).nullable(),
    effects: ["item"],
    policy: "never",
    host: ["confirm"],
    run: async ({ engine, host }, { ids, confirmed }) => {
      const projects = engine.library.usage(ids);
      if (projects.length && !confirmed) {
        if (!host.has("confirm"))
          throw new OperationError("refused", tr("These records are used by a project; confirm first"), {
            projects,
          });
        const ok = await host.request<boolean>("confirm", {
          message: tr("Remove from the library?"),
          detail: tr("Used in: {projects}. Files stay where they are."),
          vars: { projects: projects.join(", ") },
          action: tr("Remove"),
        });
        if (!ok) return null;
      }
      return engine.library.removeItems(ids);
    },
  }),
  op({
    name: "library.undo",
    class: "edit",
    summary: "Take back a change by the undo token it returned: a removal, a tag or role change, a move, a mark taken back.",
    input: z.object({ token: z.string() }),
    output: z.object({ ok: z.literal(true) }),
    effects: ["item", "tag", "link", "mark"],
    policy: "free",
    host: [],
    run: ({ engine }, { token }) => {
      engine.library.undoChange(token);
      return { ok: true as const };
    },
  }),
  op({
    name: "library.checkFiles",
    class: "act",
    summary:
      "Compare every file with what was recorded; record new versions and missing files. Nothing else is re-derived.",
    input: z.object({}),
    output: z.object({
      checked: z.number(),
      changed: z.array(z.string()),
      missing: z.array(z.string()),
    }),
    effects: ["asset"],
    policy: "free",
    host: [],
    run: ({ engine }) => engine.library.checkFiles(),
  }),
  op({
    name: "library.exportBibtex",
    class: "act",
    summary: "Write BibTeX entries for these records to a file the user chooses.",
    input: z.object({ ids, path: z.string().optional() }),
    output: z.object({ path: z.string(), entries: z.number() }).nullable(),
    effects: [],
    policy: "confirm",
    host: ["pickSavePath"],
    run: async ({ engine, host }, { ids, path: given }) => {
      const text = engine.library.bibliography(ids);
      let target = given;
      if (!target) {
        target =
          (await host.request<string | null>("pickSavePath", {
            defaultName: "library.bib",
            extensions: ["bib"],
          })) ?? undefined;
        if (!target) return null;
      }
      if (!path.isAbsolute(target))
        throw new OperationError("invalid_input", tr("The export path must be absolute"));
      await fs.mkdir(path.dirname(target), { recursive: true });
      const temp = `${target}.${process.pid}.tmp`;
      await fs.writeFile(temp, text, { flag: "wx" });
      await renameOver(temp, target);
      return { path: target, entries: ids.length };
    },
  }),
  op({
    name: "library.preview",
    class: "query",
    summary: "A preview of an image file, made on request from the original; only the original is stored.",
    input: z.object({ assetId: z.string(), size: z.number().int().min(64).max(4000).optional() }),
    output: z.object({ dataUrl: z.string(), bytes: z.number() }),
    effects: [],
    policy: "free",
    host: [],
    run: ({ engine }, { assetId, size }) => engine.library.preview(assetId, size),
  }),
  op({
    name: "library.open",
    class: "act",
    summary: "Open a library file in the application the system uses for its type.",
    input: z.object({ assetId: z.string() }),
    output: z.object({ ok: z.literal(true) }),
    effects: [],
    policy: "never",
    host: ["open"],
    run: async ({ engine, host }, { assetId }) => {
      const file = await engine.library.resolve(assetId);
      await host.request("open", { path: file });
      return { ok: true as const };
    },
  }),
  op({
    name: "tags.save",
    class: "edit",
    summary:
      "Create a tag, or rename or recolour one. A name in use returns that tag when creating and is refused when renaming. color \"\" clears it.",
    input: z.object({ name: z.string(), id: z.string().optional(), color: z.string().optional() }),
    output: TagSchema,
    effects: ["tag"],
    policy: "confirm",
    host: [],
    run: ({ engine }, input) => engine.library.saveTag(input),
  }),
  op({
    name: "tags.assign",
    class: "edit",
    summary: "Give records a tag, or take it off. Only records whose state differs change.",
    input: z.object({ ids, tagId: z.string(), add: z.boolean() }),
    output: TagChange,
    effects: ["item"],
    policy: "free",
    host: [],
    run: ({ engine }, { ids, tagId, add }) => engine.library.assignTag(ids, tagId, add),
  }),
  op({
    name: "tags.usage",
    class: "query",
    summary: "How many records carry a tag, and in how many projects they are used.",
    input: z.object({ id: z.string() }),
    output: z.object({ items: z.number(), projects: z.number() }),
    effects: [],
    policy: "free",
    host: [],
    run: ({ engine }, { id }) => engine.library.tagUsage(id),
  }),
  op({
    name: "notes.list",
    class: "query",
    summary: "The reading notes on one file, by page.",
    input: z.object({ assetId: z.string() }),
    output: z.array(NoteSchema),
    effects: [],
    policy: "free",
    host: [],
    run: ({ engine }, { assetId }) => engine.library.notes(assetId),
  }),
  op({
    name: "notes.save",
    class: "edit",
    summary:
      "Save a reading note on a page of one file version. Refused when the file has changed since it was opened.",
    input: NoteSchema.omit({ id: true, createdAt: true }).extend({ id: z.string().optional() }),
    output: NoteSchema,
    effects: ["note"],
    policy: "free",
    host: [],
    run: ({ engine }, input) => engine.library.saveNote(input),
  }),
  op({
    name: "scope.add",
    class: "edit",
    summary:
      "Draw records into a project. Copies nothing, never duplicates, never overwrites a role already set.",
    input: z.object({ projectId: z.string(), ids }),
    output: z.object({ added: z.number() }),
    effects: ["link"],
    policy: "free",
    host: [],
    run: ({ engine }, { projectId, ids }) => engine.library.addToScope(projectId, ids),
  }),
  op({
    name: "scope.setRole",
    class: "edit",
    summary:
      "Set the role records play in a project's literature: cited, to-cite (chosen, not yet in the text), consulted (read, not cited), prior-art (compared against, as a patent's documents to avoid) or own (the person's own published work). Only records already in the project's scope. Returns an undo token.",
    input: z.object({ projectId: z.string(), ids, role: z.enum(literatureRoles) }),
    output: z.object({ changed: z.number(), undo: z.string() }),
    effects: ["link"],
    policy: "free",
    host: [],
    run: ({ engine }, { projectId, ids, role }) => engine.library.setRoles(projectId, ids, role),
  }),
  op({
    name: "collections.plan",
    class: "query",
    summary:
      "The library's records that are not literature (manuscripts, data, outputs) and where each would be moved, with the reason: a manuscript of the project's configuration, a dataset version, a delivery, a path in the project folder, or kept with its files in the library. Changes nothing.",
    input: z.object({}),
    output: z.array(z.record(z.string(), z.unknown())),
    effects: [],
    policy: "free",
    host: [],
    run: ({ engine }) => engine.collections.plan(),
  }),
  op({
    name: "collections.move",
    class: "act",
    summary:
      "Move records that are not literature out of the library to their collections (all the plan names, or those given), and write the earlier role names background and evidence as consulted. No file, note or slice changes and no record is removed; each moved record keeps its links, so it can be moved back. Returns an undo token.",
    input: z.object({ ids: z.array(z.string()).optional() }),
    output: z.object({ moved: z.array(z.record(z.string(), z.unknown())), linksMoved: z.number(), rolesRenamed: z.number(), undo: z.string() }),
    effects: ["item", "link"],
    policy: "confirm",
    host: [],
    ask: () => ({ text: /* i18n */ "Move the records that are not literature to their collections; no file or record is removed", items: [] }),
    run: ({ engine }, { ids }) => engine.collections.move(ids),
  }),
  op({
    name: "collections.moveBack",
    class: "edit",
    summary: "Put a moved record back in the library, with the links it had.",
    input: z.object({ itemId: z.string() }),
    output: z.object({ restored: z.number() }),
    effects: ["item", "link"],
    policy: "confirm",
    host: [],
    ask: (engine, { itemId }) => ({ text: /* i18n */ "Put this record back in the library", items: [engine.store.item(itemId)?.title || itemId] }),
    run: ({ engine }, { itemId }) => engine.collections.moveBack(itemId),
  }),
  op({
    name: "collections.of",
    class: "query",
    summary: "A project's records in its other collections (manuscripts, data, works), or with no projectId those no project holds: where each lives, why, and how many files the library keeps for it.",
    input: z.object({ projectId: z.string().nullable() }),
    output: z.array(z.record(z.string(), z.unknown())),
    effects: [],
    policy: "free",
    host: [],
    run: ({ engine }, { projectId }) => engine.collections.of(projectId),
  }),
  op({
    name: "scope.remove",
    class: "edit",
    summary: "Let a project go of records. Files stay. Returns an undo token.",
    input: z.object({ projectId: z.string(), ids }),
    output: z.object({ removed: z.number(), undo: z.string() }),
    effects: ["link"],
    policy: "confirm",
    host: [],
    ask: (engine, { ids }) => ({
      text: /* i18n */ "Take records out of this project's scope (no record or file is deleted)",
      items: ids.map((id: string) => engine.store.item(id)?.title || id),
    }),
    run: ({ engine }, { projectId, ids }) => engine.library.removeFromScope(projectId, ids),
  }),
];
