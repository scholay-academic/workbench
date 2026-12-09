/**
 * A patent project (writing model, sections 2 and 13; milestone R13): its
 * parts read by role, the checks of its kind, and its amendments compared
 * with what was filed. What was filed is the delivery made on the project's
 * latest filing occasion; its inputs are kept by digest, so the filed text
 * and pictures are read from the content store, never from the project.
 */
import fs from "node:fs/promises";
import path from "node:path";
import yaml from "js-yaml";
import { compareWithFiled, type FiledPart } from "../../core/amendments.ts";
import { checkClaims, claimsBlocks, parseClaims, type Claim } from "../../core/claims.ts";
import { manuscriptParts } from "../../core/genres.ts";
import { tr } from "../../core/i18n.ts";
import { briefDescriptionText, checkDesign, checkInvention, designViews, jpegSize, RequestSchema, type PatentKind, type Request } from "../../core/patent-application.ts";
import { checkNumerals } from "../../core/reference-numerals.ts";
import type { Delivery } from "../../core/deliveries.ts";
import type { Engine } from "../engine.ts";
import { OperationError } from "../errors.ts";
import { digest, fileDigest } from "../kernel/files.ts";
import { contentFile } from "../manuscript/gate.ts";
import { projectPath, readManuscriptFile } from "../projects/config.ts";

export type PatentPart = { path: string; role: string; text: string | null; digest: string };

export type PatentProblemOut = { check: "claims" | "numerals" | "form"; part: string; line: number; message: string; values?: Record<string, string | number> };

/** A request's text read as the form; what is wrong with it, in words. */
export function readRequest(text: string | null): { request: Request | null; error: string | null } {
  if (text === null) return { request: null, error: null };
  try {
    // Without YAML's timestamps: a date stays the text it was written as (filedOn: 2026-09-16).
    const r = RequestSchema.safeParse(yaml.load(text, { schema: yaml.CORE_SCHEMA }) ?? {});
    return r.success ? { request: r.data, error: null } : { request: null, error: r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") };
  } catch (e: any) {
    return { request: null, error: String(e?.message ?? e).split("\n")[0] };
  }
}

/** The pictures a views or drawings part shows, by their path from the part, the manuscript or the project. */
export function pictureCandidates(part: string, file: string) {
  const dir = path.posix.dirname(part);
  return [path.posix.join(dir, file), path.posix.join(path.posix.dirname(dir), file), path.posix.normalize(file)];
}

export class Patents {
  constructor(private readonly engine: Engine) {}

  private async project(projectId: string) {
    const { project, config } = await this.engine.projects.open(projectId);
    if (config.genre !== "patent") throw new OperationError("refused", tr("This project is not a patent application"));
    return { project, config, kind: (config.kind ?? "invention") as PatentKind };
  }

  /** The main manuscript's parts with their roles and texts, as they are now. */
  async parts(projectId: string): Promise<PatentPart[]> {
    const { project, config } = await this.project(projectId);
    const m = await readManuscriptFile(project.root, config);
    const dir = path.posix.dirname(config.manuscript.file);
    const out: PatentPart[] = [];
    for (const p of manuscriptParts(m)) {
      const rel = path.posix.join(dir, p.file);
      const bytes = await fs.readFile(projectPath(project.root, rel)).catch(() => null);
      out.push({ path: rel, role: p.role, text: bytes ? bytes.toString("utf8") : null, digest: bytes ? digest(bytes) : "" });
    }
    return out;
  }

  /** The pictures the views and drawings show now, by project path and digest. */
  async pictures(projectId: string, parts: PatentPart[]) {
    const { project } = await this.project(projectId);
    const out: Record<string, string> = {};
    for (const p of parts.filter((x) => ["views", "drawings", "abstract-drawing"].includes(x.role) && x.text))
      for (const v of designViews(p.text!))
        for (const rel of pictureCandidates(p.path, v.file)) {
          let full: string;
          try {
            full = projectPath(project.root, rel);
          } catch {
            continue;
          }
          const d = await fileDigest(full).catch(() => null);
          if (d) {
            out[rel] = d;
            break;
          }
        }
    return out;
  }

  /**
   * The checks of the project's kind on its text as it is now: for an invention or a utility model the claims'
   * form, the reference numerals across the parts and the form of the application; for a design its request,
   * views (each a JPEG file) and brief description.
   */
  async check(projectId: string) {
    const { project, kind } = await this.project(projectId);
    const parts = await this.parts(projectId);
    const byRole = (r: string) => parts.find((p) => p.role === r) ?? null;
    const problems: PatentProblemOut[] = [];
    const requestPart = byRole("request");
    const { request, error } = readRequest(requestPart?.text ?? null);
    if (error) problems.push({ check: "form", part: requestPart!.path, line: 1, message: tr("The request cannot be read: {error}"), values: { error } });
    let claims: Claim[] = [];
    let numerals: ReturnType<typeof checkNumerals> = { numerals: [], figures: [], problems: [] };
    if (kind === "design") {
      const viewsPart = byRole("views");
      const brief = byRole("brief-description");
      const views = viewsPart?.text ? designViews(viewsPart.text) : [];
      for (const p of checkDesign({ request, requestPath: requestPart?.path ?? "request.yaml", views, viewsPath: viewsPart?.path ?? "views", brief: brief?.text ? briefDescriptionText(brief.text) : null, briefPath: brief?.path ?? "brief-description" }))
        problems.push({ check: "form", ...p });
      for (const v of views) {
        if (!viewsPart) break;
        let found = false;
        for (const rel of pictureCandidates(viewsPart.path, v.file)) {
          const head = await fs.readFile(projectPath(project.root, rel)).then((b) => b.subarray(0, 3), () => null);
          if (!head) continue;
          found = true;
          if (!(head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff)) problems.push({ check: "form", part: viewsPart.path, line: v.line, message: tr("{name} is not a JPEG picture: the office takes views as JPEG"), values: { name: v.name || v.file } });
          break;
        }
        if (!found) problems.push({ check: "form", part: viewsPart.path, line: v.line, message: tr("The picture of {name} is not in the project: {file}"), values: { name: v.name || v.file, file: v.file } });
      }
    } else {
      // Each figure of the drawings is a JPEG with a resolution: the office's file gives its size in millimetres.
      const drawings = byRole("drawings");
      for (const f of drawings?.text ? designViews(drawings.text) : []) {
        let found = false;
        for (const rel of pictureCandidates(drawings!.path, f.file)) {
          const bytes = await fs.readFile(projectPath(project.root, rel)).catch(() => null);
          if (!bytes) continue;
          found = true;
          const size = jpegSize(bytes);
          if (!size) problems.push({ check: "form", part: drawings!.path, line: f.line, message: tr("{name} is not a JPEG picture: the office takes drawings as JPEG"), values: { name: f.name || f.file } });
          else if (!size.dpiX) problems.push({ check: "form", part: drawings!.path, line: f.line, message: tr("{name} gives no resolution: the office's file gives each figure's size in millimetres"), values: { name: f.name || f.file } });
          break;
        }
        if (!found) problems.push({ check: "form", part: drawings!.path, line: f.line, message: tr("The picture of {name} is not in the project: {file}"), values: { name: f.name || f.file, file: f.file } });
      }
      const claimsPart = byRole("claims");
      if (claimsPart?.text) {
        claims = parseClaims(claimsPart.text);
        for (const p of checkClaims(claims)) problems.push({ check: "claims", part: claimsPart.path, line: p.line, message: p.message, values: p.values });
      }
      numerals = checkNumerals(parts.filter((p) => p.text !== null && p.role !== "request").map((p) => ({ path: p.path, role: p.role, text: p.text! })));
      for (const p of numerals.problems) problems.push({ check: "numerals", part: p.path, line: p.line, message: p.message, values: p.values });
      const description = byRole("description");
      const abstract = byRole("abstract");
      for (const p of checkInvention({
        kind,
        request,
        requestPath: requestPart?.path ?? "request.yaml",
        description: description?.text ? { path: description.path, text: description.text } : null,
        abstract: abstract?.text ? { path: abstract.path, text: abstract.text } : null,
        hasClaims: !!claimsPart?.text && claimsBlocks(claimsPart.text).length > 0,
        claimsPath: claimsPart?.path ?? "claims",
        hasDrawings: !!byRole("drawings"),
      }))
        problems.push({ check: "form", ...p });
    }
    // A request that is there but cannot be read is said once, not also as missing.
    const shown = error ? problems.filter((p) => !(p.part === requestPart?.path && /^The application has no request/.test(p.message))) : problems;
    return {
      kind,
      request,
      claims: claims.map((c) => ({ n: c.n, line: c.line, refs: c.refs, independent: c.independent, multiple: c.multiple, text: c.text.slice(0, 400) })),
      independent: claims.filter((c) => c.independent).map((c) => c.n),
      numerals: numerals.numerals,
      views: kind === "design" ? designViews(byRole("views")?.text ?? "").map((v) => ({ name: v.name, file: v.file })) : [],
      problems: shown,
    };
  }

  /** The delivery made on the project's latest filing occasion: what was filed. */
  async filed(projectId: string): Promise<Delivery | null> {
    const occasions = (await this.engine.deliveries.occasions(projectId)).filter((o) => o.kind === "filing");
    const ids = new Set(occasions.map((o) => o.id));
    const deliveries = (await this.engine.deliveries.list(projectId)).filter((d) => d.occasion && ids.has(d.occasion));
    const dateOf = (d: Delivery) => occasions.find((o) => o.id === d.occasion)!.date;
    return deliveries.sort((a, b) => dateOf(b).localeCompare(dateOf(a)) || b.createdAt - a.createdAt)[0] ?? null;
  }

  /**
   * The amendments since filing (writing model, 5.4): each part as filed (read from the filed delivery's inputs)
   * against the part now, the views by their place, and what needs a person's judgement under the rule that an
   * amendment may not go beyond what was filed. Refused when nothing was delivered on a filing occasion.
   */
  async amendments(projectId: string, deliveryId?: string) {
    const { project } = await this.project(projectId);
    const delivery = deliveryId ? await this.engine.deliveries.get(projectId, deliveryId) : await this.filed(projectId);
    if (!delivery) throw new OperationError("refused", tr("Nothing was delivered on a filing occasion: make the filed version a delivery on the filing first"));
    const inputs = new Map(delivery.files.filter((f) => f.role === "input" && f.path.startsWith("inputs/")).map((f) => [f.path.slice("inputs/".length), f.digest]));
    const now = await this.parts(projectId);
    const filedParts: FiledPart[] = [];
    // The filed parts are those of the manuscript as filed: its manuscript.yaml among the inputs says which.
    const yamlRel = (await this.engine.projects.open(projectId)).config.manuscript.file;
    const filedYaml = inputs.get(yamlRel);
    let list: { path: string; role: string }[] = now.map((p) => ({ path: p.path, role: p.role }));
    if (filedYaml) {
      const text = await fs.readFile(contentFile(project.root, filedYaml), "utf8").catch(() => null);
      const m = text ? (yaml.load(text) as any) : null;
      if (m) list = manuscriptParts({ chapters: m.chapters ?? [], parts: m.parts }).map((p) => ({ path: path.posix.join(path.posix.dirname(yamlRel), p.file), role: p.role }));
    }
    for (const p of list) {
      const d = inputs.get(p.path);
      if (!d) continue;
      const text = await fs.readFile(contentFile(project.root, d), "utf8").catch(() => null);
      filedParts.push({ path: p.path, role: p.role, text, digest: d });
    }
    const filedPictures: Record<string, string> = {};
    for (const [rel, d] of inputs) if (/\.(jpe?g|png|gif|tiff?|bmp|webp|svg|pdf)$/i.test(rel)) filedPictures[rel] = d;
    const result = compareWithFiled({ filed: filedParts, now, filedPictures, nowPictures: await this.pictures(projectId, now) });
    return { delivery: { id: delivery.id, title: delivery.title, createdAt: delivery.createdAt, occasion: delivery.occasion ?? null, version: delivery.version ?? null }, ...result };
  }
}
