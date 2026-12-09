import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  Asset,
  Item,
  Link,
  Note,
  Project,
  Tag,
} from "../../core/records.ts";

/**
 * The engine's database: relations, authoritative. Each table keeps its keys
 * as columns and the rest of the record as JSON, so that a record's shape can
 * grow without a migration and is never lost to a column it does not fit.
 *
 * Migrations are numbered. Before any migration runs on a database that
 * already holds data, a snapshot of it is written beside it.
 */
const migrations: string[] = [
  // 1: the library and the projects that draw on it.
  `
  CREATE TABLE projects(id TEXT PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE items(id TEXT PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE assets(id TEXT PRIMARY KEY, item_id TEXT NOT NULL, version TEXT NOT NULL, data TEXT NOT NULL);
  CREATE INDEX assets_item ON assets(item_id);
  CREATE INDEX assets_version ON assets(version);
  CREATE TABLE links(id TEXT PRIMARY KEY, project_id TEXT NOT NULL, item_id TEXT NOT NULL, data TEXT NOT NULL);
  CREATE INDEX links_project ON links(project_id);
  CREATE INDEX links_item ON links(item_id);
  CREATE TABLE tags(id TEXT PRIMARY KEY, data TEXT NOT NULL);
  CREATE TABLE notes(id TEXT PRIMARY KEY, asset_id TEXT NOT NULL, data TEXT NOT NULL);
  CREATE INDEX notes_asset ON notes(asset_id);
  CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE carried(source TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(source, key));
  CREATE TABLE imports(id TEXT PRIMARY KEY, data TEXT NOT NULL);
  `,
  // 2: sources. Text layers are files in the library folder; these tables index
  // them and hold what a person or the engine recorded about them.
  `
  CREATE TABLE tasks(id TEXT PRIMARY KEY, key TEXT NOT NULL, state TEXT NOT NULL, data TEXT NOT NULL);
  CREATE INDEX tasks_key ON tasks(key);
  CREATE INDEX tasks_state ON tasks(state);
  CREATE TABLE layers(id TEXT PRIMARY KEY, asset_id TEXT NOT NULL, version TEXT NOT NULL, data TEXT NOT NULL);
  CREATE INDEX layers_asset ON layers(asset_id, version);
  CREATE TABLE corrections(id TEXT PRIMARY KEY, asset_id TEXT NOT NULL, version TEXT NOT NULL, page INTEGER NOT NULL, data TEXT NOT NULL);
  CREATE INDEX corrections_page ON corrections(asset_id, version, page);
  CREATE TABLE slices(id TEXT PRIMARY KEY, asset_id TEXT NOT NULL, data TEXT NOT NULL);
  CREATE INDEX slices_asset ON slices(asset_id);
  CREATE TABLE marks(id TEXT PRIMARY KEY, target TEXT NOT NULL, data TEXT NOT NULL);
  CREATE INDEX marks_target ON marks(target);
  CREATE TABLE found(asset_id TEXT NOT NULL, version TEXT NOT NULL, signature TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(asset_id, version));
  CREATE TABLE page_text(asset_id TEXT NOT NULL, page INTEGER NOT NULL, version TEXT NOT NULL, layer TEXT NOT NULL, readable INTEGER NOT NULL, digest TEXT NOT NULL, key TEXT NOT NULL, PRIMARY KEY(asset_id, page));
  `,
  // 3: the assistant. Transcripts are files in the data folder; these index them.
  `
  CREATE TABLE conversations(id TEXT PRIMARY KEY, project_id TEXT NOT NULL, data TEXT NOT NULL);
  CREATE INDEX conversations_project ON conversations(project_id);
  CREATE TABLE jobs(id TEXT PRIMARY KEY, project_id TEXT NOT NULL, conversation_id TEXT NOT NULL, state TEXT NOT NULL, data TEXT NOT NULL);
  CREATE INDEX jobs_conversation ON jobs(conversation_id);
  CREATE INDEX jobs_state ON jobs(state);
  CREATE TABLE ledger(id TEXT PRIMARY KEY, job_id TEXT NOT NULL, data TEXT NOT NULL);
  CREATE INDEX ledger_job ON ledger(job_id);
  `,
];

export const schemaVersion = migrations.length;

type Row = { id: string; data: string };

export class Store {
  readonly db: DatabaseSync;
  constructor(readonly file: string) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    try {
      this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
      this.migrate();
    } catch (e) {
      // A database refused or left unmigrated is closed at once: an open handle keeps its files locked on Windows.
      this.db.close();
      throw e;
    }
  }

  get version(): number {
    return (this.db.prepare("PRAGMA user_version").get() as any).user_version;
  }

  private migrate() {
    const from = this.version;
    if (from > migrations.length)
      throw new Error(
        `This database was written by a newer Scholay (schema ${from}); this engine knows ${migrations.length}`,
      );
    if (from === migrations.length) return;
    if (from > 0) this.snapshot(`before-v${from + 1}`);
    for (let v = from; v < migrations.length; v++) {
      this.db.exec("BEGIN");
      try {
        this.db.exec(migrations[v]);
        this.db.exec(`PRAGMA user_version = ${v + 1}`);
        this.db.exec("COMMIT");
      } catch (e) {
        this.db.exec("ROLLBACK");
        throw e;
      }
    }
  }

  /** A consistent copy of the whole database, for a backup before a change. */
  snapshot(label: string) {
    const dir = path.join(path.dirname(this.file), "backups");
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(
      dir,
      `${new Date().toISOString().replace(/[:.]/g, "-")}-${label}.sqlite`,
    );
    this.db.prepare("VACUUM INTO ?").run(target);
    return target;
  }

  /** Run `fn` in one transaction: all of it is stored, or none. */
  transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  close() {
    this.db.close();
  }

  private all<T>(sql: string, ...args: any[]): T[] {
    return (this.db.prepare(sql).all(...args) as Row[]).map((r) =>
      JSON.parse(r.data),
    );
  }
  private one<T>(sql: string, ...args: any[]): T | null {
    const row = this.db.prepare(sql).get(...args) as Row | undefined;
    return row ? JSON.parse(row.data) : null;
  }

  // Projects
  projects() {
    return this.all<Project>("SELECT data FROM projects");
  }
  project(id: string) {
    return this.one<Project>("SELECT data FROM projects WHERE id = ?", id);
  }
  putProject(p: Project) {
    this.db
      .prepare("INSERT OR REPLACE INTO projects(id, data) VALUES (?, ?)")
      .run(p.id, JSON.stringify(p));
  }

  // Items
  items() {
    return this.all<Item>("SELECT data FROM items");
  }
  item(id: string) {
    return this.one<Item>("SELECT data FROM items WHERE id = ?", id);
  }
  putItem(i: Item) {
    this.db
      .prepare("INSERT OR REPLACE INTO items(id, data) VALUES (?, ?)")
      .run(i.id, JSON.stringify(i));
  }

  // Assets
  assets() {
    return this.all<Asset>("SELECT data FROM assets");
  }
  asset(id: string) {
    return this.one<Asset>("SELECT data FROM assets WHERE id = ?", id);
  }
  assetsOf(itemId: string) {
    return this.all<Asset>("SELECT data FROM assets WHERE item_id = ?", itemId);
  }
  assetsWithVersion(version: string) {
    return this.all<Asset>("SELECT data FROM assets WHERE version = ?", version);
  }
  putAsset(a: Asset) {
    this.db
      .prepare(
        "INSERT OR REPLACE INTO assets(id, item_id, version, data) VALUES (?, ?, ?, ?)",
      )
      .run(a.id, a.itemId, a.version, JSON.stringify(a));
  }

  // Links
  links() {
    return this.all<Link>("SELECT data FROM links").map(currentRole);
  }
  linksOf(projectId: string) {
    return this.all<Link>("SELECT data FROM links WHERE project_id = ?", projectId).map(currentRole);
  }
  linksTo(itemId: string) {
    return this.all<Link>("SELECT data FROM links WHERE item_id = ?", itemId).map(currentRole);
  }
  /** Links as stored, earlier role names included: for a migration's count. */
  storedLinks() {
    return this.all<Link>("SELECT data FROM links");
  }
  putLink(l: Link) {
    this.db
      .prepare(
        "INSERT OR REPLACE INTO links(id, project_id, item_id, data) VALUES (?, ?, ?, ?)",
      )
      .run(l.id, l.projectId, l.itemId, JSON.stringify(l));
  }
  deleteLink(id: string) {
    this.db.prepare("DELETE FROM links WHERE id = ?").run(id);
  }

  // Tags
  tags() {
    return this.all<Tag>("SELECT data FROM tags");
  }
  tag(id: string) {
    return this.one<Tag>("SELECT data FROM tags WHERE id = ?", id);
  }
  putTag(t: Tag) {
    this.db
      .prepare("INSERT OR REPLACE INTO tags(id, data) VALUES (?, ?)")
      .run(t.id, JSON.stringify(t));
  }

  // Notes
  notes() {
    return this.all<Note>("SELECT data FROM notes");
  }
  notesOf(assetId: string) {
    return this.all<Note>("SELECT data FROM notes WHERE asset_id = ?", assetId);
  }
  putNote(n: Note) {
    this.db
      .prepare("INSERT OR REPLACE INTO notes(id, asset_id, data) VALUES (?, ?, ?)")
      .run(n.id, n.assetId, JSON.stringify(n));
  }

  // Settings
  setting<T>(key: string, fallback: T): T {
    const row = this.db
      .prepare("SELECT value FROM settings WHERE key = ?")
      .get(key) as { value: string } | undefined;
    return row ? JSON.parse(row.value) : fallback;
  }
  setSetting(key: string, value: unknown) {
    this.db
      .prepare("INSERT OR REPLACE INTO settings(key, value) VALUES (?, ?)")
      .run(key, JSON.stringify(value));
  }

  // What an import carried over verbatim, for later milestones to read.
  putCarried(source: string, key: string, value: string) {
    this.db
      .prepare("INSERT OR REPLACE INTO carried(source, key, value) VALUES (?, ?, ?)")
      .run(source, key, value);
  }
  carried(source: string) {
    return this.db
      .prepare("SELECT key, value FROM carried WHERE source = ?")
      .all(source) as { key: string; value: string }[];
  }

  // Import reports
  putImport(id: string, report: unknown) {
    this.db
      .prepare("INSERT OR REPLACE INTO imports(id, data) VALUES (?, ?)")
      .run(id, JSON.stringify(report));
  }
  imports<T>() {
    return this.all<T>("SELECT data FROM imports");
  }

  /** A generic row store for the sources tables: (table, id) → JSON, with extra key columns. */
  rows<T>(table: string, where = "", ...args: any[]): T[] {
    return this.all<T>(`SELECT data FROM ${table} ${where}`, ...args);
  }
  row<T>(table: string, id: string): T | null {
    return this.one<T>(`SELECT data FROM ${table} WHERE id = ?`, id);
  }
  put(table: string, columns: Record<string, string | number>, data: unknown) {
    const names = [...Object.keys(columns), "data"];
    this.db
      .prepare(`INSERT OR REPLACE INTO ${table}(${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`)
      .run(...Object.values(columns), JSON.stringify(data));
  }
  remove(table: string, id: string) {
    this.db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id);
  }

  /** Rows per table, for import reports and the Overview. */
  counts() {
    const out: Record<string, number> = {};
    for (const t of ["projects", "items", "assets", "links", "tags", "notes"])
      out[t] = (this.db.prepare(`SELECT count(*) AS n FROM ${t}`).get() as any).n;
    return out;
  }
}

/** `background` and `evidence` are the earlier names of the role consulted (R11). */
function currentRole(l: Link): Link {
  const role = l.role as string | undefined;
  return role === "background" || role === "evidence" ? { ...l, role: "consulted" } : l;
}
