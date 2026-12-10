/**
 * The library holds literature only (writing model, 3; R11). A record that is
 * a manuscript, data or a work is moved to its collection: it gains `moved`,
 * which keeps its links verbatim, and its links leave the project's
 * literature. No file, note or slice changes and no record is removed, so a
 * figure that points at a moved record's file still opens. Moving back is
 * exact, from the record itself.
 */
import { existsReplaced } from "../kernel/files.ts";
import path from "node:path";
import { placeRecord, type Placement, type ProjectHoldings } from "../../core/collections.ts";
import type { Item, Link } from "../../core/records.ts";
import { tr } from "../../core/i18n.ts";
import type { Engine } from "../engine.ts";
import { OperationError } from "../errors.ts";
import { projectPath, readManuscriptFile } from "../projects/config.ts";
import { datasetVersions } from "../projects/datasets.ts";

export type PlannedMove = Placement & { itemId: string; title: string; form: string; links: number; files: number };

export class Collections {
  constructor(private readonly engine: Engine) {}

  /** What each project holds that a moved record can be placed against. A project that cannot be opened holds nothing. */
  async holdings(): Promise<ProjectHoldings[]> {
    const out: ProjectHoldings[] = [];
    // The paths records name in each project, to say which are in its folder now.
    const asked = new Map<string, string[]>();
    for (const i of this.engine.store.items()) if (i.source) asked.set(i.source.projectId, [...(asked.get(i.source.projectId) ?? []), i.source.path]);
    for (const p of this.engine.store.projects()) {
      const h: ProjectHoldings = { id: p.id, name: p.name, manuscripts: [], datasets: [], deliveries: [], present: [] };
      try {
        const { project, config } = await this.engine.projects.open(p.id);
        // existsReplaced, not existsSync: on Windows a file the engine is replacing can briefly look absent.
        const present = await Promise.all((asked.get(p.id) ?? []).map(async (rel) => {
          try {
            return await existsReplaced(projectPath(project.root, rel));
          } catch {
            return false;
          }
        }));
        h.present = (asked.get(p.id) ?? []).filter((_, i) => present[i]);
        if (config.importedFrom) h.earlier = config.importedFrom.root;
        for (const m of config.manuscripts) {
          const files = [m.file];
          if (m.format !== "file") {
            const file = await readManuscriptFile(project.root, { manuscript: { format: m.format, file: m.file } }).catch(() => null);
            if (file?.entry) files.push(file.entry.startsWith("/") ? file.entry : path.posix.normalize(file.entry));
            for (const c of await this.engine.manuscripts.chapters(p.id, m.id).catch(() => [])) files.push(c.path);
          }
          h.manuscripts.push({ id: m.id, files: [...new Set(files)] });
        }
        h.datasets = (await datasetVersions(project.root).catch(() => [])).map((v) => ({ id: v.id, path: v.path }));
        h.deliveries = (await this.engine.deliveries.list(p.id).catch(() => [])).map((d) => ({ id: d.id, release: d.from?.release }));
      } catch {
        // Not reachable now: its records are placed by path only.
      }
      out.push(h);
    }
    return out;
  }

  /** Every record that is not literature, with where it would go and why. Changes nothing. */
  async plan(): Promise<PlannedMove[]> {
    const holdings = await this.holdings();
    const out: PlannedMove[] = [];
    for (const item of this.engine.store.items()) {
      const links = this.engine.store.linksTo(item.id);
      const placement = placeRecord(item, links, holdings);
      if (!placement) continue;
      out.push({ ...placement, itemId: item.id, title: item.title, form: item.form ?? "publication", links: links.length, files: this.engine.store.assetsOf(item.id).length });
    }
    return out;
  }

  /**
   * Move every record the plan names (or those of `ids`), and write the earlier role names of the
   * remaining links as consulted. Returns what moved and an undo token.
   */
  async move(ids?: string[]) {
    const wanted = ids ? new Set(ids) : null;
    const planned = (await this.plan()).filter((p) => !wanted || wanted.has(p.itemId));
    const at = Date.now();
    const before: Item[] = [];
    const removedLinks: Link[] = [];
    const renamed: Link[] = [];
    this.engine.store.transaction(() => {
      for (const p of planned) {
        const item = this.engine.store.item(p.itemId)!;
        const links = this.engine.store.storedLinks().filter((l) => l.itemId === item.id);
        before.push(item);
        const { itemId: _i, title: _t, form: _f, links: _l, files: _a, ...placement } = p;
        this.engine.store.putItem({ ...item, moved: { ...placement, at, links: links as unknown as Record<string, unknown>[] }, updatedAt: at });
        for (const l of links) {
          this.engine.store.deleteLink(l.id);
          removedLinks.push(l);
        }
      }
      for (const l of this.engine.store.storedLinks()) {
        const role = l.role as string | undefined;
        if (role === "background" || role === "evidence") {
          renamed.push(l);
          this.engine.store.putLink({ ...l, role: "consulted" });
        }
      }
    });
    this.engine.events.emit({ type: "library/changed", ids: before.map((i) => i.id) });
    const undo = this.engine.library.undo.offer(() => {
      this.engine.store.transaction(() => {
        for (const i of before) this.engine.store.putItem(i);
        for (const l of [...removedLinks, ...renamed]) this.engine.store.putLink(l);
      });
      this.engine.events.emit({ type: "library/changed", ids: before.map((i) => i.id) });
    });
    return { moved: planned, linksMoved: removedLinks.length, rolesRenamed: renamed.length, undo };
  }

  /** Put a moved record back in the library with its links as they were. */
  moveBack(itemId: string) {
    const item = this.engine.store.item(itemId);
    if (!item) throw new OperationError("not_found", tr("There is no such record"));
    if (!item.moved) return { restored: 0 };
    const links = item.moved.links as unknown as Link[];
    this.engine.store.transaction(() => {
      const { moved: _m, ...rest } = item;
      this.engine.store.putItem({ ...rest, updatedAt: Date.now() });
      for (const l of links) if (this.engine.store.project(l.projectId)) this.engine.store.putLink(l);
    });
    this.engine.events.emit({ type: "library/changed", ids: [itemId] });
    return { restored: links.length };
  }

  /** A project's records in its other collections, with where each lives and its files in the library. */
  of(projectId: string | null) {
    return this.engine.store
      .items()
      .filter((i) => i.moved && !i.removed && (i.moved.projectId ?? null) === projectId)
      .map((i) => ({
        itemId: i.id,
        title: i.title,
        form: i.form ?? "publication",
        collection: i.moved!.collection,
        to: i.moved!.to,
        reason: i.moved!.reason,
        files: this.engine.store.assetsOf(i.id).filter((a) => !a.deleted).length,
      }))
      .sort((a, b) => a.collection.localeCompare(b.collection) || a.title.localeCompare(b.title));
  }
}
