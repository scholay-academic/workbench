import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Store, schemaVersion } from "./store/store.ts";
import { Journal } from "./kernel/journal.ts";
import { EventBus } from "./kernel/events.ts";
import { Library } from "./library/library.ts";
import { Catalogue } from "./catalogue.ts";
import { libraryOperations } from "./operations/library.ts";
import { sourceOperations } from "./operations/sources.ts";
import { Tasks } from "./kernel/tasks.ts";
import { Sources } from "./sources/sources.ts";
import { Editions } from "./sources/edition.ts";
import { Projects } from "./projects/projects.ts";
import { Manuscripts } from "./manuscript/manuscript.ts";
import { Genres } from "./projects/genres.ts";
import { Patents } from "./patent/patent.ts";
import type { GenreId } from "../core/genres.ts";
import { Collections } from "./library/collections.ts";
import { Deliveries } from "./outputs/deliveries.ts";
import { Citations } from "./manuscript/citations.ts";
import { projectOperations } from "./operations/projects.ts";
import { readConfig } from "./projects/config.ts";
import { Assistant } from "./assistant/assistant.ts";
import { assistantOperations } from "./operations/assistant.ts";
import { Outputs } from "./outputs/outputs.ts";
import { outputOperations } from "./operations/outputs.ts";
import { patentOperations } from "./operations/patent.ts";
import { TemplateInspector } from "./manuscript/template.ts";
import { Guides } from "./guides/guides.ts";
import { OperationError } from "./errors.ts";
import { tr } from "../core/i18n.ts";
import { systemOperations } from "./operations/system.ts";
import { Catalogues } from "./research/catalogues.ts";
import { Tools } from "./tools/tools.ts";
import { guideOperations } from "./operations/guides.ts";
import { packageVersion } from "../protocol/package-version.ts";

/** The engine's version: the repository's package.json, read into the bundle when it is built. */
export const engineVersion: string = packageVersion;
/**
 * Which build of the engine this process runs: the digest of the file it was started from. A client that ships
 * its own engine file compares the two, since an engine keeps running while any client is connected.
 */
export const engineBuild = (() => {
  try {
    // fs-direct: the engine's own program file
    return createHash("sha256").update(fs.readFileSync(process.argv[1])).digest("hex").slice(0, 12);
  } catch {
    return "";
  }
})();

/**
 * Where the earlier app kept the user's data. Since cutover (2026-11-26) its data folder and
 * workspaces are the archive, and its library folder is the live library, which only a data
 * folder that recorded the cutover opens.
 */
export const earlierApp = {
  dataDir: path.join(os.homedir(), "Library", "Application Support", "Scholay Desktop"),
  libraryRoot: path.join(os.homedir(), "Documents", "Scholay", "Library"),
  workspaces: path.join(os.homedir(), "Documents", "Scholay", "Workspaces"),
};

export { defaultDataDir } from "./kernel/platform.ts";

const real = (p: string) => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
};

/** True when `p` is, or is inside, one of the earlier app's folders above. */
export function isLiveData(p: string) {
  const r = real(p);
  return Object.values(earlierApp).some((live) => {
    const l = real(live);
    return r === l || r.startsWith(l + path.sep);
  });
}

/** What the served door says of itself. The token is in the file named, never in a result. */
export type ServedState = {
  listening: boolean;
  url?: string;
  port?: number;
  tokenFile?: string;
  staticDir?: string | null;
  origins?: string[];
};
export type ServedControl = {
  start(options: { port?: number; staticDir?: string | null; origins?: string[] }): Promise<ServedState>;
  stop(): Promise<ServedState>;
  state(): ServedState;
};

export type EngineOptions = {
  dataDir: string;
  /** Used when the data folder has none recorded yet. */
  libraryRoot?: string;
  /** Queue text extraction for every PDF that has none, on open. Default: true. */
  autoExtract?: boolean;
  /** Build the edition of a file taken into the library once its text has been read. Default: true. */
  autoEdition?: boolean;
};

export class Engine {
  /**
   * Door 1 sets this: the connections open now, whose counts are newer than what is stored. `held` is false for the
   * served door's HTTP calls, which share one record while the door listens but hold no connection between calls.
   */
  openConnections: () => { id: string; name: string; held: boolean }[] = () => [];
  /** Door 1 sets this: the served door (`scholay serve`), started and stopped beside it. Null when no door runs. */
  served: ServedControl | null = null;
  /**
   * Door 1 sets this: the host requests waiting on the calling connection (its id), or on the connection named in
   * `target` when its key is given. Null when no door runs.
   */
  hostRequests:
    | ((caller: string | undefined, target?: { connection?: string; key?: string }) => { id: string; name: string; params: Record<string, unknown>; connection: string; sentAt: number }[])
    | null = null;
  /** The process that runs the engine sets this: how to stop it, through `engine.stop`. Null where nothing can. */
  requestStop: ((why: string) => void) | null = null;
  readonly events = new EventBus();
  readonly store: Store;
  readonly journal: Journal;
  readonly library: Library;
  readonly tasks: Tasks;
  readonly sources: Sources;
  readonly editions: Editions;
  readonly projects: Projects;
  readonly manuscripts: Manuscripts;
  readonly genres: Genres;
  readonly deliveries: Deliveries;
  readonly patents: Patents;
  readonly collections: Collections;
  readonly citations: Citations;
  readonly catalogue: Catalogue<Engine>;
  readonly assistant: Assistant;
  readonly outputs: Outputs;
  readonly template: TemplateInspector;
  readonly guides: Guides;
  readonly catalogues: Catalogues;
  readonly tools: Tools;

  private constructor(readonly dataDir: string, libraryRoot: string) {
    this.store = new Store(path.join(dataDir, "scholay.sqlite"));
    this.journal = new Journal(path.join(dataDir, "journal"));
    this.store.setSetting("library.root", libraryRoot);
    this.library = new Library(this.store, libraryRoot, this.events);
    this.tasks = new Tasks(this.store, this.events);
    this.sources = new Sources(this.store, this.library, this.tasks, this.events);
    // The layout model's Python and weights: installed by Scholay, or named for a trial.
    this.editions = new Editions(this.store, this.library, this.sources, this.tasks, this.events, () => ({
      python: process.env.SCHOLAY_SOURCES_PYTHON || this.tools.python("sources"),
      model: process.env.SCHOLAY_LAYOUT_MODEL || this.tools.layoutModel(),
    }));
    // Intake: a file taken in is read, and then its edition is built.
    this.library.onImported = (assetIds) => {
      for (const id of assetIds) {
        this.editions.whenRead(id);
        this.sources.queueExtract(id);
      }
    };
    // When the engine runs from an installed plugin, its folder holds the plugin's files.
    const here = path.dirname(process.argv[1] ?? "");
    const pluginDir = fs.existsSync(path.join(here, "manifest.json")) && fs.existsSync(path.join(here, "main.js")) ? here : null; // fs-direct: files shipped with the plugin
    this.projects = new Projects(this.store, this.events, pluginDir, dataDir);
    this.manuscripts = new Manuscripts(this.projects, this.events);
    this.genres = new Genres(this.projects);
    this.manuscripts.pictureRoles = async (genre) => (await this.genres.profile(genre as GenreId).catch(() => null))?.pictures ?? [];
    this.deliveries = new Deliveries(this);
    this.patents = new Patents(this);
    this.collections = new Collections(this);
    this.guides = new Guides(dataDir, this.store, this.projects, this.events);
    this.catalogues = new Catalogues(this);
    this.tools = new Tools(this);
    this.citations = new Citations(this.store, this.projects, this.manuscripts, this.sources, this.library, this.events);
    this.catalogue = new Catalogue<Engine>([...libraryOperations, ...sourceOperations, ...projectOperations, ...assistantOperations, ...outputOperations, ...patentOperations, ...guideOperations, ...systemOperations]);
    this.assistant = new Assistant(this);
    this.outputs = new Outputs(this);
    this.template = new TemplateInspector(this.outputs.templates);
    this.manuscripts.candidateFolder = (projectId, name) => this.outputs.analyses.folder(projectId, name);
    this.manuscripts.citationGuard = (projectId, files) => this.citations.assertCitable(projectId, files);
  }

  static async open(options: EngineOptions) {
    const dataDir = path.resolve(options.dataDir);
    if (isLiveData(dataDir))
      throw new Error(
        "This data folder is the earlier Scholay Desktop app's, kept as the archive since cutover. Open a copy of it instead.",
      );
    fs.mkdirSync(dataDir, { recursive: true });
    // The library folder is recorded once; later opens use what was recorded.
    const probe = new Store(path.join(dataDir, "scholay.sqlite"));
    const recorded = probe.setting<string | null>("library.root", null);
    // The cutover step records itself in the data folder it made; from then on that folder's engine works on the live library.
    const declared = probe.setting<number | null>("cutover.takenAt", null) !== null;
    probe.close();
    const libraryRoot = path.resolve(
      recorded ?? options.libraryRoot ?? path.join(dataDir, "Library"),
    );
    if (!declared && isLiveData(libraryRoot))
      throw new Error(
        "This is the live library folder, which only the data folder that took the cutover opens. A trial works on a copy of it (npm run trial:copy).",
      );
    fs.mkdirSync(libraryRoot, { recursive: true });
    const engine = new Engine(dataDir, libraryRoot);
    await engine.journal.recover();
    await engine.library.start();
    // Finish or roll back any manuscript write a stopped engine left, project by project.
    for (const p of engine.store.projects()) {
      if (p.state === "archive") continue;
      if (!(await readConfig(p.root).catch(() => null))) continue;
      await engine.manuscripts.changes.recover(p.root).catch(() => undefined);
    }
    engine.library.ensureCitekeys();
    engine.assistant.recover();
    await engine.outputs.recover();
    engine.editions.atIntake = options.autoEdition !== false;
    engine.tasks.start();
    if (options.autoExtract !== false) engine.sources.queueMissingExtractions();
    return engine;
  }

  info() {
    return {
      version: engineVersion,
      build: engineBuild,
      schema: schemaVersion,
      dataDir: this.dataDir,
      libraryRoot: this.library.root,
      counts: this.store.counts(),
      offline: this.offline(),
    };
  }

  /**
   * Offline mode (distillation, 8.5): reading, annotating and editing what
   * is on this computer go on; nothing is asked of the network and no turn
   * is sent to an agent. Nothing is sent again when it ends.
   */
  offline() {
    return this.store.setting<boolean>("offline", false);
  }
  setOffline(on: boolean) {
    if (on && (this.assistant.busy() || this.outputs.busy()))
      throw new OperationError("refused", tr("Stop the running turn or build first, then go offline"));
    this.store.setSetting("offline", on);
    if (on) this.assistant.disconnectAll();
    this.events.emit({ type: "engine/notice", message: on ? "offline" : "online" });
    return { offline: on };
  }
  /** Refuse what needs the network while offline. */
  requireOnline() {
    if (this.offline()) throw new OperationError("unavailable", tr("Scholay is offline: this needs the network. Local materials stay available."));
  }

  close() {
    this.outputs.close();
    this.assistant.close();
    this.tasks.stop();
    this.store.close();
  }
}
