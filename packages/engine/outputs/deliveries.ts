/**
 * Deliveries and occasions (writing model, 6 and 9). A delivery is made from
 * reviewed candidates and fixed: its files are kept by digest in the project's
 * content store (`.scholay/files`), so a file in four deliveries is kept once,
 * and its record in `.scholay/deliveries/`. Occasions are kept in
 * `.scholay/occasions.json`. The earlier `releases/` entries are taken in as
 * deliveries without anything there being changed or removed.
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { tr } from "../../core/i18n.ts";
import { DeliverySchema, OccasionSchema, exportName, inputsDisagree, occasionKinds, sameFiles, type Delivery, type DeliveryFile, type Occasion } from "../../core/deliveries.ts";
import type { Build } from "../../core/outputs.ts";
import type { Engine } from "../engine.ts";
import { OperationError } from "../errors.ts";
import { atomicJson, copyReplaced, fileDigest, readJson, statReplaced, renameOver } from "../kernel/files.ts";
import { unzipTo } from "../kernel/zip.ts";
import { contentFile } from "../manuscript/gate.ts";
import { projectPath } from "../projects/config.ts";
import { within } from "./outputs.ts";


export class Deliveries {
  constructor(private readonly engine: Engine) {}

  private dir(root: string) {
    return path.join(root, ".scholay", "deliveries");
  }
  private occasionsFile(root: string) {
    return path.join(root, ".scholay", "occasions.json");
  }

  // The content store ---------------------------------------------------------

  /** Keep a file's bytes by digest; a file already kept is not copied again. Returns its digest and size. */
  private async keep(root: string, source: string, expected?: string) {
    const d = await fileDigest(source);
    if (expected && d !== expected) throw new OperationError("conflict", tr("A file changed while it was being kept: {path}"), { path: path.basename(source) });
    const target = contentFile(root, d);
    const size = (await statReplaced(source)).size;
    if (fs.existsSync(target) && (await statReplaced(target)).size === size) return { digest: d, size, added: 0 }; // fs-direct: the content store, a file kept once by its digest and never replaced
    await fsp.mkdir(path.dirname(target), { recursive: true });
    const temp = `${target}.${randomUUID().slice(0, 8)}.part`;
    await copyReplaced(source, temp);
    if ((await fileDigest(temp)) !== d) {
      await fsp.rm(temp, { force: true });
      throw new OperationError("conflict", tr("A copy did not match while keeping a delivery: {path}"), { path: path.basename(source) });
    }
    await renameOver(temp, target);
    return { digest: d, size, added: size };
  }

  /** Where a kept file is, by digest. */
  storedFile(root: string, d: string) {
    return contentFile(root, d);
  }

  // Records -------------------------------------------------------------------

  async list(projectId: string): Promise<Delivery[]> {
    const { project } = await this.engine.projects.open(projectId);
    const out: Delivery[] = [];
    for (const f of await fsp.readdir(this.dir(project.root)).catch(() => [] as string[])) {
      if (!f.endsWith(".json")) continue;
      const parsed = DeliverySchema.safeParse(await readJson(path.join(this.dir(project.root), f), null));
      if (parsed.success) out.push(parsed.data);
    }
    return out.sort((a, b) => b.createdAt - a.createdAt);
  }

  async get(projectId: string, id: string) {
    const d = (await this.list(projectId)).find((x) => x.id === id);
    if (!d) throw new OperationError("not_found", tr("There is no such delivery"));
    return d;
  }

  /** Where one file of a delivery is kept, by its digest; it is checked against the digest the delivery recorded. */
  async file(projectId: string, id: string, rel: string) {
    const { project } = await this.engine.projects.open(projectId);
    const f = (await this.get(projectId, id)).files.find((x) => x.path === rel);
    if (!f) throw new OperationError("not_found", tr("The delivery has no such file"));
    const kept = contentFile(project.root, f.digest);
    if (!fs.existsSync(kept)) throw new OperationError("not_found", tr("A file of the delivery is not in the store: {path}"), { path: f.path }); // fs-direct: the content store, a file kept once by its digest and never replaced
    if ((await fileDigest(kept)) !== f.digest) throw new OperationError("conflict", tr("A kept file does not match its digest: {path}"), { path: f.path });
    return kept;
  }

  private async save(root: string, projectId: string, d: Delivery) {
    await atomicJson(path.join(this.dir(root), `${d.id}.json`), DeliverySchema.parse(d));
    this.engine.events.emit({ type: "project/changed", projectId, what: "deliveries" });
  }

  // Making one ----------------------------------------------------------------

  /**
   * A delivery of reviewed candidates (writing model, 6.1), in place of sealing. Each build must have passed its
   * checks and had every format reviewed by a person, its outputs must be as built, and the text it read must be
   * the text now; the builds must have read one version. Files of the project may be added, by digest.
   */
  async make(projectId: string, input: { buildIds: string[]; title: string; occasion?: string; recipients?: string[]; attachments?: string[]; note?: string }) {
    const { project } = await this.engine.projects.open(projectId);
    const title = input.title.trim();
    if (!title) throw new OperationError("invalid_input", tr("Give the delivery a title"));
    const ids = [...new Set(input.buildIds)];
    if (!ids.length) throw new OperationError("invalid_input", tr("Choose at least one build"));
    if (input.occasion && !(await this.occasions(projectId)).some((o) => o.id === input.occasion)) throw new OperationError("not_found", tr("There is no such occasion"));
    const builds: Build[] = [];
    for (const id of ids) builds.push(await this.engine.outputs.get(projectId, id));
    for (const b of builds) {
      if (b.status !== "candidate" || b.outputRoot !== "data") throw new OperationError("refused", tr("Only a candidate built here is delivered"));
      if (b.cleared) throw new OperationError("refused", tr("The files of that build were cleared; build it again"));
      if (!b.review?.structural?.ok) throw new OperationError("refused", tr("The automatic checks have not passed"));
      const lacking = b.outputs.map((o) => o.format ?? "").filter((f) => !b.review?.layout[f]);
      if (lacking.length) throw new OperationError("refused", tr("The layout has not been reviewed by a person: {formats}"), { formats: [...new Set(lacking)].join(", ") });
    }
    const disagree = inputsDisagree(builds);
    if (disagree.length) throw new OperationError("refused", tr("These builds read different versions of {path}; build them again from one version"), { path: disagree[0] });
    await this.engine.manuscripts.fixedPoint(projectId);
    await this.engine.manuscripts.gate.assertClear(project.root);
    // A build record is a file of the project, which an assistant can write: each file it names is taken only from
    // inside its build's own folder (or its template's), by its name and through links, as outputFile does.
    const sources = new Map<string, { outputs: Map<string, string>; generated: Map<string, string> }>();
    for (const b of builds) {
      const outputs = new Map<string, string>();
      for (const o of b.outputs) outputs.set(o.path, await this.engine.outputs.outputFile(projectId, b.id, o.path));
      const generated = new Map<string, string>();
      for (const rel of Object.keys(b.generated ?? {})) {
        const fromTemplate = rel.startsWith("template/") && b.template;
        const root = fromTemplate ? (await this.engine.outputs.templates.get(b.template)).dir : path.join(this.engine.outputs.candidateDir(projectId, b.id), "generated");
        generated.set(rel, await within(root, fromTemplate ? rel.slice(9) : rel));
      }
      sources.set(b.id, { outputs, generated });
    }
    for (const b of builds) {
      for (const o of b.outputs)
        if ((await fileDigest(sources.get(b.id)!.outputs.get(o.path)!).catch(() => "")) !== o.version) throw new OperationError("conflict", tr("An output changed since the build: {path}"), { path: o.path });
      for (const [rel, d] of Object.entries(b.inputs))
        if ((await fileDigest(projectPath(project.root, rel)).catch(() => "")) !== d) throw new OperationError("conflict", tr("The manuscript changed since this build: {path}"), { path: rel });
    }
    const attachments = [...new Set((input.attachments ?? []).map((a) => a.replaceAll("\\", "/").replace(/^\.\//, "")))];
    for (const rel of attachments) {
      if (!rel || rel.startsWith(".scholay/") || rel === ".scholay") throw new OperationError("refused", tr("A file of the delivery is a file of the project"));
      let full: string;
      try {
        full = projectPath(project.root, rel);
      } catch {
        throw new OperationError("refused", tr("The path leaves the project"));
      }
      if (!(await statReplaced(full).catch(() => null))?.isFile()) throw new OperationError("not_found", tr("There is no such file in the project: {path}"), { path: rel });
    }

    const files: DeliveryFile[] = [];
    const add = async (source: string, at: string, role: DeliveryFile["role"], expected?: string) => {
      if (files.some((f) => f.path === at)) return;
      const k = await this.keep(project.root, source, expected);
      files.push({ path: at, digest: k.digest, size: k.size, role });
    };
    const several = builds.length > 1;
    for (const b of builds) {
      const { outputs, generated } = sources.get(b.id)!;
      const sub = several ? `${exportName(b.purposeName ?? b.purpose ?? b.formats.join("+"))}/` : "";
      for (const o of b.outputs) await add(outputs.get(o.path)!, `${sub}${o.path}`, "output", o.version);
      for (const [rel, d] of Object.entries(b.generated ?? {})) await add(generated.get(rel)!, `generated/${sub}${rel}`, "generated", d);
    }
    for (const b of builds) for (const [rel, d] of Object.entries(b.inputs)) await add(projectPath(project.root, rel), `inputs/${rel}`, "input", d);
    for (const rel of attachments) await add(projectPath(project.root, rel), rel, "attachment");

    const version = await this.engine.manuscripts.latestVersion(projectId);
    const delivery: Delivery = DeliverySchema.parse({
      id: randomUUID(),
      createdAt: Date.now(),
      title,
      ...(input.occasion ? { occasion: input.occasion } : {}),
      recipients: (input.recipients ?? []).map((r) => r.trim()).filter(Boolean),
      ...(version ? { version } : {}),
      purposes: builds.map((b) => ({ ...(b.purpose ? { purpose: b.purpose } : {}), name: b.purposeName ?? b.formats.join(", "), buildId: b.id, formats: b.formats })),
      files,
      ...(input.note?.trim() ? { note: input.note.trim() } : {}),
    });
    await this.save(project.root, projectId, delivery);
    for (const b of builds) await this.engine.outputs.markDelivered(projectId, b.id, delivery.id);
    return delivery;
  }

  /**
   * A delivery's files written out to a folder of the engine's data, each checked against its digest, for the
   * person to open or send. The delivery itself is not changed. Returns the folder.
   */
  async export(projectId: string, id: string) {
    const { project } = await this.engine.projects.open(projectId);
    const d = await this.get(projectId, id);
    const day = new Date(d.createdAt).toISOString().slice(0, 10);
    const target = path.join(this.engine.dataDir, "exports", projectId, `${day} ${exportName(d.title)} ${d.id.slice(0, 8)}`);
    for (const f of d.files) {
      const to = path.join(target, ...f.path.split("/"));
      if (!path.resolve(to).startsWith(path.resolve(target) + path.sep)) throw new OperationError("refused", tr("A file of the delivery names a place outside it"));
      if (fs.existsSync(to) && (await fileDigest(to)) === f.digest) continue; // fs-direct: the folder the person exports to, which the engine does not replace files in
      const from = contentFile(project.root, f.digest);
      if (!fs.existsSync(from)) throw new OperationError("not_found", tr("A file of the delivery is not in the store: {path}"), { path: f.path }); // fs-direct: the content store, a file kept once by its digest and never replaced
      await fsp.mkdir(path.dirname(to), { recursive: true });
      await fsp.copyFile(from, to); // fs-direct: the content store, a file kept once by its digest and never replaced
      if ((await fileDigest(to)) !== f.digest) throw new OperationError("conflict", tr("A copy did not match while exporting: {path}"), { path: f.path });
    }
    return target;
  }

  // Published -----------------------------------------------------------------

  /**
   * Mark a delivery published (writing model, 3.2), on the person's confirmation: a library record is made for the
   * published work, the person's own, linked back to the project, the delivery and its version, with the delivery's
   * file (its first PDF output unless one is named) copied into the library. The record joins the project's
   * literature with the role own, so another project can draw it in and cite it. The delivery's files do not change.
   */
  async publish(
    projectId: string,
    id: string,
    input: { title: string; authors: string; date: string; venue?: string; doi?: string; citekey?: string; url?: string; file?: string; patent?: Record<string, string> },
  ) {
    const { project } = await this.engine.projects.open(projectId);
    const d = await this.get(projectId, id);
    if (d.published) throw new OperationError("conflict", tr("This delivery is already published"));
    const title = input.title.trim();
    const authors = input.authors.trim();
    if (!title || !authors) throw new OperationError("invalid_input", tr("A published work needs its title and authors"));
    if (!/^\d{4}(-\d{2}(-\d{2})?)?$/.test(input.date)) throw new OperationError("invalid_input", tr("Give the date as YYYY, YYYY-MM or YYYY-MM-DD"));
    // Its PDF output; a delivery taken in from releases/ records its files without roles, so then its first PDF.
    const pdf = (f: DeliveryFile) => /\.pdf$/i.test(f.path);
    const file = input.file
      ? d.files.find((f) => f.path === input.file)
      : (d.files.find((f) => f.role === "output" && pdf(f)) ?? d.files.find((f) => f.role === "output") ?? d.files.find((f) => f.role === "file" && pdf(f)));
    if (input.file && !file) throw new OperationError("not_found", tr("The delivery has no such file"));
    const isPatent = !!input.patent;
    const metadata: Record<string, unknown> = { year: input.date.slice(0, 4), date: input.date, ...(input.venue ? { [isPatent ? "office" : "journal"]: input.venue.trim() } : {}), ...(input.url ? { url: input.url.trim() } : {}), ...(input.patent ?? {}) };
    const saved = this.engine.library.save(
      { title, authors, doi: input.doi ?? "", citekey: input.citekey, keywords: "", annotation: "", metadata, form: isPatent ? "patent" : "publication", origin: "own", labelBy: "you", published: { projectId, deliveryId: d.id, version: d.version, at: Date.now() } },
      false,
      "user",
    );
    if (saved.duplicate) throw new OperationError("conflict", tr("The library already has a record with this DOI: {title}"), { title: saved.item.title });
    const itemId = saved.item.id;
    if (file) {
      // Copied out of the store under its own name, checked by digest, then imported as every file is.
      const staged = path.join(this.engine.dataDir, "staging", `publish-${d.id}`, path.basename(file.path));
      await fsp.mkdir(path.dirname(staged), { recursive: true });
      await fsp.copyFile(contentFile(project.root, file.digest), staged); // fs-direct: the content store, a file kept once by its digest and never replaced
      if ((await fileDigest(staged)) !== file.digest) throw new OperationError("conflict", tr("A copy did not match while exporting: {path}"), { path: file.path });
      try {
        await this.engine.library.importFiles([staged], itemId);
      } finally {
        // The engine's own staging copy; the library holds its own.
        await fsp.rm(path.dirname(staged), { recursive: true, force: true });
      }
    }
    this.engine.library.addToScope(projectId, [itemId]);
    this.engine.library.setRoles(projectId, [itemId], "own");
    const next: Delivery = { ...d, publishedAt: Date.now(), published: { itemId } };
    await this.save(project.root, projectId, next);
    return { delivery: next, itemId, file: file?.path ?? null };
  }

  /** What the deliveries keep: the files they name, how many distinct ones, and the bytes the store holds for them. */
  async storage(projectId: string) {
    const { project } = await this.engine.projects.open(projectId);
    const all = await this.list(projectId);
    const named = all.flatMap((d) => d.files);
    const distinct = new Map(named.map((f) => [f.digest, f.size]));
    let missing = 0;
    for (const d of distinct.keys()) if (!fs.existsSync(contentFile(project.root, d))) missing++; // fs-direct: the content store, a file kept once by its digest and never replaced
    return { deliveries: all.length, files: named.length, bytesNamed: named.reduce((s, f) => s + f.size, 0), distinct: distinct.size, bytesKept: [...distinct.values()].reduce((s, n) => s + n, 0), missing };
  }

  // The earlier releases ------------------------------------------------------

  /** The entries of `releases/` not yet taken in as deliveries. */
  async pendingReleases(projectId: string) {
    const { project } = await this.engine.projects.open(projectId);
    const entries = (await fsp.readdir(path.join(project.root, "releases"), { withFileTypes: true }).catch(() => [])).filter((e) => !e.name.startsWith(".") && e.name !== "scholay-current.json" && (e.isDirectory() || e.isFile()));
    const done = new Set((await this.list(projectId)).flatMap((d) => [d.from?.release, d.from?.packaged?.file].filter(Boolean) as string[]));
    return entries.map((e) => e.name).filter((n) => !done.has(n));
  }

  /**
   * Each entry of `releases/` as a delivery (writing model, 12), changing nothing there. A folder becomes a
   * delivery of its files; one Scholay sealed keeps its build and the role of each file. A ZIP whose files equal
   * a folder's is recorded on that delivery as the form it was handed over in, its files kept once. Entries
   * already taken in are skipped. Reports, per entry, whether every file is in the store.
   */
  async importReleases(projectId: string) {
    const { project } = await this.engine.projects.open(projectId);
    const releases = path.join(project.root, "releases");
    const entries = (await fsp.readdir(releases, { withFileTypes: true }).catch(() => [])).filter((e) => !e.name.startsWith(".") && e.name !== "scholay-current.json");
    const existing = await this.list(projectId);
    const done = new Set(existing.flatMap((d) => [d.from?.release, d.from?.packaged?.file].filter(Boolean) as string[]));
    const report: { entry: string; delivery?: string; files: number; bytes: number; added: number; packagedIn?: string; skipped?: string; kept: boolean }[] = [];
    const folderFiles = new Map<string, { delivery: Delivery; digests: string[] }>();
    for (const d of existing) if (d.from?.release) folderFiles.set(d.from.release, { delivery: d, digests: d.files.map((f) => f.digest) });

    const walk = async (dir: string, rel = ""): Promise<string[]> => {
      const out: string[] = [];
      for (const e of await fsp.readdir(path.join(dir, rel), { withFileTypes: true })) {
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) out.push(...(await walk(dir, r)));
        else if (e.isFile() && e.name !== ".DS_Store") out.push(r);
      }
      return out;
    };

    // Folders first, so a ZIP can be matched with one.
    for (const e of entries.filter((x) => x.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))) {
      if (done.has(e.name)) {
        report.push({ entry: e.name, files: 0, bytes: 0, added: 0, skipped: "already taken in", kept: true });
        continue;
      }
      const dir = path.join(releases, e.name);
      const rels = (await walk(dir)).sort();
      const manifest = await readJson<any>(path.join(dir, "manifest.json"), null).catch(() => null);
      const sealed = manifest?.build && typeof manifest.build === "object" ? manifest.build : null;
      const outputs = new Set<string>((sealed?.outputs ?? []).map((o: any) => String(o.path)));
      const files: DeliveryFile[] = [];
      let added = 0;
      let newest = 0;
      for (const r of rels) {
        const full = path.join(dir, r);
        const k = await this.keep(project.root, full);
        added += k.added;
        newest = Math.max(newest, (await statReplaced(full)).mtimeMs);
        const role: DeliveryFile["role"] = sealed ? (r.startsWith("inputs/") ? "input" : r.startsWith("generated/") ? "generated" : outputs.has(r) ? "output" : "file") : "file";
        files.push({ path: r, digest: k.digest, size: k.size, role });
      }
      const delivery = DeliverySchema.parse({
        id: randomUUID(),
        createdAt: Math.round(sealed?.endedAt ?? (Number(manifest?.sealedAt) || newest || Date.now())),
        title: e.name,
        recipients: [],
        purposes: sealed?.id ? [{ name: (sealed.formats ?? []).join(", ") || "release", buildId: String(sealed.id), formats: sealed.formats ?? [] }] : [],
        files,
        from: { release: e.name },
      });
      await this.save(project.root, projectId, delivery);
      folderFiles.set(e.name, { delivery, digests: files.map((f) => f.digest) });
      report.push({ entry: e.name, delivery: delivery.id, files: files.length, bytes: files.reduce((s, f) => s + f.size, 0), added, kept: true });
    }

    for (const e of entries.filter((x) => x.isFile()).sort((a, b) => a.name.localeCompare(b.name))) {
      if (done.has(e.name)) {
        report.push({ entry: e.name, files: 0, bytes: 0, added: 0, skipped: "already taken in", kept: true });
        continue;
      }
      const full = path.join(releases, e.name);
      const stat = await statReplaced(full);
      const zipDigest = await fileDigest(full);
      if (/\.zip$/i.test(e.name)) {
        // Unpacked in the engine's staging folder, never in the project; matched by the files' digests, not their names.
        const tmp = path.join(this.engine.dataDir, "staging", `zip-${randomUUID().slice(0, 8)}`);
        await fsp.mkdir(tmp, { recursive: true });
        try {
          await unzipTo(full, tmp);
          const inside = (await walk(tmp)).filter((r) => !r.startsWith("__MACOSX/"));
          const digests = await Promise.all(inside.map((r) => fileDigest(path.join(tmp, r))));
          const match = [...folderFiles.entries()].find(([, v]) => !v.delivery.from?.packaged && sameFiles(v.digests, digests));
          if (match) {
            const [, v] = match;
            v.delivery = DeliverySchema.parse({ ...v.delivery, from: { release: v.delivery.from!.release, packaged: { file: e.name, digest: zipDigest, size: stat.size, entries: inside.length } } });
            await this.save(project.root, projectId, v.delivery);
            report.push({ entry: e.name, delivery: v.delivery.id, files: inside.length, bytes: stat.size, added: 0, packagedIn: v.delivery.from!.release, kept: true });
            continue;
          }
        } finally {
          await fsp.rm(tmp, { recursive: true, force: true });
        }
      }
      const k = await this.keep(project.root, full, zipDigest);
      const delivery = DeliverySchema.parse({
        id: randomUUID(),
        createdAt: Math.round(stat.mtimeMs),
        title: e.name,
        recipients: [],
        purposes: [],
        files: [{ path: e.name, digest: k.digest, size: k.size, role: "file" }],
        from: { release: e.name },
      });
      await this.save(project.root, projectId, delivery);
      report.push({ entry: e.name, delivery: delivery.id, files: 1, bytes: k.size, added: k.added, kept: true });
    }
    // Every file named is in the store: the person may move releases/ away; Scholay does not.
    for (const r of report) {
      const d = r.delivery ? (await this.list(projectId)).find((x) => x.id === r.delivery) : null;
      if (d) r.kept = d.files.every((f) => fs.existsSync(contentFile(project.root, f.digest))); // fs-direct: the content store, a file kept once by its digest and never replaced
    }
    return { entries: report, storage: await this.storage(projectId) };
  }

  // Occasions -----------------------------------------------------------------

  async occasions(projectId: string): Promise<Occasion[]> {
    const { project } = await this.engine.projects.open(projectId);
    const raw = await readJson<unknown[]>(this.occasionsFile(project.root), []);
    return raw.flatMap((o) => {
      const p = OccasionSchema.safeParse(o);
      return p.success ? [p.data] : [];
    }).sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt);
  }

  private async kinds(projectId: string) {
    const { config } = await this.engine.projects.open(projectId);
    const profile = await this.engine.genres.profile(config.genre).catch(() => null);
    return occasionKinds(profile?.occasions ?? []);
  }

  async addOccasion(projectId: string, input: { kind: string; title: string; date: string; counterpart?: string; deadline?: string; note?: string }) {
    const { project } = await this.engine.projects.open(projectId);
    const kinds = await this.kinds(projectId);
    if (!kinds.includes(input.kind)) throw new OperationError("invalid_input", tr("This genre has no occasion of the kind {kind}"), { kind: input.kind });
    const title = input.title.trim();
    if (!title) throw new OperationError("invalid_input", tr("Give the occasion a title"));
    const occasion = OccasionSchema.parse({
      id: randomUUID(),
      kind: input.kind,
      title,
      date: input.date,
      ...(input.counterpart?.trim() ? { counterpart: input.counterpart.trim() } : {}),
      ...(input.deadline ? { deadline: input.deadline } : {}),
      ...(input.note?.trim() ? { note: input.note.trim() } : {}),
      todos: [],
      createdAt: Date.now(),
    });
    const all = await readJson<unknown[]>(this.occasionsFile(project.root), []);
    await atomicJson(this.occasionsFile(project.root), [...all, occasion]);
    this.engine.events.emit({ type: "project/changed", projectId, what: "occasions" });
    return occasion;
  }

  /** Change an occasion: its fields, a thing to do added, one marked done or not. */
  async updateOccasion(projectId: string, id: string, change: { title?: string; date?: string; counterpart?: string; deadline?: string | null; note?: string; addTodo?: string; todo?: { id: string; done: boolean } }) {
    const { project } = await this.engine.projects.open(projectId);
    const all = await readJson<any[]>(this.occasionsFile(project.root), []);
    const i = all.findIndex((o) => o?.id === id);
    if (i < 0) throw new OperationError("not_found", tr("There is no such occasion"));
    const o = { ...all[i] };
    if (change.title !== undefined) {
      if (!change.title.trim()) throw new OperationError("invalid_input", tr("Give the occasion a title"));
      o.title = change.title.trim();
    }
    if (change.date !== undefined) o.date = change.date;
    if (change.counterpart !== undefined) o.counterpart = change.counterpart.trim() || undefined;
    if (change.deadline !== undefined) o.deadline = change.deadline || undefined;
    if (change.note !== undefined) o.note = change.note.trim() || undefined;
    if (change.addTodo?.trim()) o.todos = [...(o.todos ?? []), { id: randomUUID(), text: change.addTodo.trim(), done: false }];
    if (change.todo) {
      const t = (o.todos ?? []).find((x: any) => x.id === change.todo!.id);
      if (!t) throw new OperationError("not_found", tr("There is no such thing to do"));
      t.done = change.todo.done;
    }
    const parsed = OccasionSchema.parse(o);
    all[i] = parsed;
    await atomicJson(this.occasionsFile(project.root), all);
    this.engine.events.emit({ type: "project/changed", projectId, what: "occasions" });
    return parsed;
  }
}
