/**
 * The manuscript of a project (plan, 2.4): its chapters, versions, proposals,
 * history and the gate. Markdown chapters are listed in manuscript.yaml; an
 * imported LaTeX manuscript is its entry and the files it inputs.
 */
import fs from "node:fs/promises";
import path from "node:path";
import yaml from "js-yaml";
import { chapterTitle, sourceBlocks, wordCount, type BuildRun, type ChangeInput, type ChangeSet, type ProposedFile } from "../../core/manuscript.ts";
import { manuscriptHistory, recordedDigests, recordedPaths, rowBefore, textSources, type HeadFile } from "../../core/history.ts";
import { tr } from "../../core/i18n.ts";
import { OperationError } from "../errors.ts";
import { atomicJson, digest, isWithin, readJson, safePath, readReplaced, statReplaced } from "../kernel/files.ts";
import type { EventBus } from "../kernel/events.ts";
import { configFile, dumpManuscriptFile, isProtected, manuscriptEntry, projectPath, readManuscriptFile, storedConfig, alwaysProtected, type ProjectConfig } from "../projects/config.ts";
import { manuscriptParts } from "../../core/genres.ts";
import { markdownImages } from "../../core/outputs.ts";
import { purposesFile } from "../projects/genres.ts";
import { requestStart, type Projects } from "../projects/projects.ts";
import { chapterOrder, readChapter } from "./anchors.ts";
import { ChangeService, HandWriteConflict, HandWriteFailed, IneligiblePath, NEW_FILE } from "./changes.ts";
import { Gate, type Watched } from "./gate.ts";
import { TurnChanges, type AmendInput, type Selection } from "./turn-changes.ts";

export class Manuscripts {
  readonly gate = new Gate();
  readonly changes: ChangeService;

  constructor(
    private readonly projects: Projects,
    private readonly events: EventBus,
  ) {
    this.changes = new ChangeService({
      beforeAccept: async (root) => {
        // Accepting is a fixed point: take in what the person wrote first.
        const id = this.projects.list().find((p) => p.root === root)?.id;
        if (id) await this.fixedPoint(id);
        await this.gate.assertClear(root);
      },
      afterWrite: (root, writes) => this.gate.learn(root, writes),
    });
    this.turns = new TurnChanges(this.changes, async (root, rel, before, after) => {
      const id = this.projects.list().find((p) => p.root === root)?.id;
      if (id) await this.citationGuard(id, [{ path: rel, before, after }]);
    });
  }

  /** The part roles whose pictures are the text, by genre (a design's views): set by the engine from the profiles. */
  pictureRoles: (genre: string) => Promise<string[]> = async () => [];

  /** The rule a change meets before it is gathered or written: set by the engine to the citations' own (citations.ts). */
  citationGuard: (projectId: string, files: { path: string; before: string | null; after: string }[]) => Promise<void> = async () => {};

  /** The assistant's change set of each turn (design, 4). */
  readonly turns: TurnChanges;

  /** The running turn of a project, or a refusal: a write of the assistant is gathered in its turn's changes. */
  private turnOf(id: string) {
    const job = this.projects.jobOf(id);
    if (!job) throw new OperationError("refused", tr("No turn of the assistant is running; its writes are gathered in a turn's changes"));
    return job;
  }

  /** A file's text written into the running turn's change set; nothing in the project changes. */
  async stage(id: string, rel: string, text: string, base?: string | null) {
    const job = this.turnOf(id);
    const { project } = await this.open(id);
    const change = await this.turns.write(project.root, job, rel, text, base);
    this.events.emit({ type: "manuscript/changed", projectId: id });
    return change;
  }

  /** An exact text replaced in a file of the running turn's change set. */
  async stageEdit(id: string, rel: string, old: string, replacement: string) {
    const job = this.turnOf(id);
    const { project } = await this.open(id);
    const change = await this.turns.edit(project.root, job, rel, old, replacement);
    this.events.emit({ type: "manuscript/changed", projectId: id });
    return change;
  }

  /** A text file as the running turn has it: its change set's text, or the file as it stands. */
  async staged(id: string, rel: string) {
    const job = this.projects.jobOf(id);
    if (!job) return null;
    const { project } = await this.open(id);
    return this.turns.read(project.root, job, rel);
  }

  /** A text file of the project as the running turn has it, or as it stands. */
  async readForTurn(id: string, rel: string) {
    const staged = await this.staged(id, rel);
    if (staged !== null) return { path: rel, text: staged, staged: true };
    const { project } = await this.open(id);
    const full = projectPath(project.root, rel);
    const stat = await statReplaced(full).catch(() => null);
    if (!stat?.isFile()) throw new OperationError("not_found", tr("There is no file {path}"), { path: rel });
    if (stat.size > 5_000_000) throw new OperationError("refused", tr("The file is too large to read whole: {path}"), { path: rel });
    return { path: rel, text: await readReplaced(full, "utf8"), staged: false };
  }

  /** The change set a turn gathered, if it has one open. */
  async turnChange(id: string, jobId: string) {
    const { project } = await this.open(id);
    return (await this.turns.of(project.root, jobId))?.id ?? null;
  }

  /** A change set by file and hunk, with whether each file still stands as it was found. */
  async review(id: string, changeId: string) {
    const { project } = await this.open(id);
    const r = await this.turns.review(project.root, changeId);
    if (!r) throw new OperationError("not_found", tr("There is no such proposal"));
    // While its turn runs, the set is the agent's to write; it is reviewed and rewritten afterwards.
    return { ...r, running: !!r.turn && this.projects.jobOf(id) === r.turn };
  }

  /** Parts of a change set accepted or rejected (all of it when none are named); the rest stays open. */
  async settle(id: string, changeId: string, decision: "accept" | "reject", selection: Selection | undefined, via: "app" | "assistant") {
    const { project } = await this.open(id);
    const r = await this.turns.decide(project.root, changeId, decision, selection, (cid) => this.decide(id, cid, "accept", via));
    this.events.emit({ type: "manuscript/changed", projectId: id });
    return { accepted: r.accepted?.id ?? null, left: r.left?.id ?? null };
  }

  /**
   * One hunk of an open change set rewritten: its added lines replaced by
   * `text`. Not while the turn that gathers it runs, since the agent reads
   * its own writes back; and only against the file's text as last reviewed.
   */
  async amend(id: string, changeId: string, input: AmendInput, via: "app" | "assistant") {
    const { project } = await this.open(id);
    const c = await this.changes.get(project.root, changeId);
    if (c?.turn && this.projects.jobOf(id) === c.turn)
      throw new OperationError("refused", tr("The assistant's turn is still running; change its text when the turn ends"));
    const left = await this.turns.amend(project.root, changeId, input, via);
    this.events.emit({ type: "manuscript/changed", projectId: id });
    return { left: left?.id ?? null };
  }

  private async open(id: string) {
    return this.projects.open(id);
  }

  /**
   * The source files of every manuscript of the project, project-relative: what the gate watches and what
   * versions record (writing model, 4.3). A file manuscript is its file; the project's purposes.yaml, when it
   * has one, is a source too, since changing a purpose's template is a recorded change.
   */
  async sources(id: string) {
    const { project, config } = await this.open(id);
    const out = new Set<string>();
    for (const entry of config.manuscripts) {
      if (entry.format === "file") out.add(entry.file);
      else for (const f of await this.manuscriptSources(project.root, { format: entry.format, file: entry.file }, await this.pictureRoles(config.genre)).catch(() => [entry.file])) out.add(f);
    }
    if (await statReplaced(path.join(project.root, purposesFile)).catch(() => null)) out.add(purposesFile);
    return [...out];
  }

  /** The source files of one Markdown or LaTeX manuscript: its manuscript.yaml, its parts, and the LaTeX it is set in. */
  private async manuscriptSources(root: string, ref: { format: "markdown" | "latex"; file: string }, pictureRoles: string[] = []) {
    const project = { root };
    const config = { manuscript: ref };
    const m = await readManuscriptFile(project.root, config);
    const dir = path.posix.dirname(config.manuscript.file);
    const out = new Set<string>([config.manuscript.file]);
    if (config.manuscript.format === "markdown")
      for (const c of manuscriptParts(m)) {
        const part = path.posix.join(dir, c.file);
        out.add(part);
        // The pictures of a part whose pictures are the text (a design's views, a patent's drawings) are sources
        // too: a version records them by digest, and changing one is a change of the application.
        if (pictureRoles.includes(c.role)) for (const p of await partPictures(root, part)) out.add(p);
      }
    // The LaTeX the manuscript is set in is part of it: an imported LaTeX manuscript's entry and what it inputs,
    // or, once the chapters are Markdown, the entry and what it inputs besides them.
    const entry = config.manuscript.format === "latex" ? m.entry : m.typesetting?.entry;
    if (entry) {
      out.add(entry);
      const generated = new Set(Object.values(m.typesetting?.inputs ?? {}));
      for (const c of await chapterOrder(project.root, entry).catch(() => [])) if (!generated.has(c.path)) out.add(c.path);
      const main = await readReplaced(projectPath(project.root, entry), "utf8").catch(() => "");
      for (const b of main.matchAll(/\\(?:bibliography|addbibresource)\{([^}]+)\}/g))
        for (const name of b[1].split(","))
          out.add(path.posix.join(path.posix.dirname(entry), name.trim().endsWith(".bib") ? name.trim() : `${name.trim()}.bib`));
    }
    for (const b of m.bibliography ?? []) out.add(path.posix.join(dir, b));
    return [...out];
  }

  /**
   * The parts of a manuscript (the main one when none is named), in its order, with their roles, titles and
   * word counts. For a manuscript with a reading order these are its chapters.
   */
  async chapters(id: string, manuscriptId?: string) {
    const { project, config } = await this.open(id);
    const entry = manuscriptEntry(config, manuscriptId);
    if (entry.format === "file") return [];
    const ref = { manuscript: { format: entry.format, file: entry.file } };
    const m = await readManuscriptFile(project.root, ref);
    const dir = path.posix.dirname(entry.file);
    const parts: { path: string; role: string }[] =
      entry.format === "markdown"
        ? manuscriptParts(m).map((c) => ({ path: path.posix.join(dir, c.file), role: c.role }))
        : m.entry
          ? (await chapterOrder(project.root, m.entry)).map((c) => ({ path: c.path, role: "chapter" }))
          : [];
    const out = [];
    for (const { path: p, role } of parts) {
      const text = await readReplaced(projectPath(project.root, p), "utf8").catch(() => null);
      // A form (a patent's request, YAML data) is titled by its own title field and has no words of text.
      const form = /\.ya?ml$/i.test(p);
      out.push({
        path: p,
        role,
        title: text === null ? p : form ? formTitle(text, p) : chapterTitle(text, p),
        words: text === null || form ? 0 : wordCount(text, p),
        missing: text === null || undefined,
        version: text === null ? "" : digest(text),
      });
    }
    return out;
  }

  async chapter(id: string, rel: string) {
    const { project } = await this.open(id);
    return readChapter(project.root, rel);
  }

  /** Protected files the gate watches: the configuration and what lies under protected folders (bounded). */
  private async protectedFiles(root: string, config: ProjectConfig) {
    const out: string[] = ["scholay.project.json"];
    const dirs = [...config.protectedPaths, "releases"].filter((p) => !alwaysProtected.includes(p) || p === "releases");
    for (const d of dirs) {
      const walk = async (rel: string, depth: number) => {
        if (out.length > 2000 || depth > 8) return;
        const entries = await fs.readdir(projectPath(root, rel), { withFileTypes: true }).catch(() => []);
        for (const e of entries) {
          if (e.name.startsWith(".")) continue;
          const r = path.posix.join(rel, e.name);
          if (e.isDirectory()) await walk(r, depth + 1);
          else if (e.isFile()) out.push(r);
        }
      };
      await walk(d, 0);
    }
    return out;
  }

  private writer(root: string) {
    return async (change: ChangeSet, tx: unknown) => {
      await atomicJson(path.join(root, ".scholay", "transactions", `${change.id}.json`), tx);
      await atomicJson(path.join(root, ".scholay", "changes", `${change.id}.json`), change);
    };
  }

  /**
   * Mark a job as holding the project once no version is being written: a person's writing that passed its check
   * before the job started lands first, and one that comes after is refused while the job runs.
   */
  async startJob(id: string, jobId: string) {
    const { project } = await this.open(id);
    await this.changes.idle(project.root);
    this.projects.startJob(id, jobId);
  }

  /**
   * A fixed point: compare the manuscript with what was recorded. What the
   * person wrote becomes a version; what changed during a job, or in a
   * protected file, is held.
   */
  async fixedPoint(id: string) {
    const { project, config } = await this.open(id);
    const watched: Watched = { sources: await this.sources(id), protectedFiles: await this.protectedFiles(project.root, config) };
    // A file a version wrote that is gone now, such as a chapter taken out of the list and moved away, is a change
    // by hand like any other: taken in as its removal, so the history stops comparing it with the disk.
    const watching = new Set([...watched.sources, ...watched.protectedFiles]);
    const known: Record<string, string> = {};
    for (const [p, v] of recordedDigests(await this.changes.list(project.root), await this.builds(project.root))) {
      if (watching.has(p)) continue;
      let full: string;
      try {
        full = projectPath(project.root, p);
      } catch {
        continue;
      }
      if (!(await statReplaced(full).catch(() => null))) {
        watched.sources.push(p);
        known[p] = v;
      }
    }
    const r = await this.gate.check(project.root, { ...watched, known }, this.projects.jobOf(id), this.writer(project.root));
    if (r.adopted || r.held.length) this.events.emit({ type: "manuscript/changed", projectId: id });
    return r;
  }

  async keepHeld(id: string, heldId: string) {
    const { project } = await this.open(id);
    const change = await this.gate.keep(project.root, heldId, this.writer(project.root));
    this.events.emit({ type: "manuscript/changed", projectId: id });
    return change;
  }

  async undoHeld(id: string, heldId: string) {
    const { project } = await this.open(id);
    const r = await this.gate.undo(project.root, heldId);
    this.events.emit({ type: "manuscript/changed", projectId: id });
    return r;
  }

  /** Where a candidate folder of a project is; set by the engine, which knows the data folder. */
  candidateFolder: (projectId: string, name: string) => Promise<string> = async () => {
    throw new OperationError("unavailable", tr("There is no such candidate folder"));
  };

  private stash(root: string, changeId: string) {
    return path.join(root, ".scholay", "changes", `${changeId}.files`);
  }

  /**
   * The files a proposal brings: each from a candidate of this project to a
   * new place under figures/, read and digested now so that what is accepted
   * later is what was proposed.
   */
  private async proposedFiles(id: string, root: string, config: ProjectConfig, files: ProposedFile[]) {
    const out: { file: ProposedFile; bytes: Buffer }[] = [];
    const targets = new Set<string>();
    for (const f of files) {
      const rel = f.path.replaceAll("\\", "/").replace(/^\.\//, "");
      let target: string;
      try {
        target = projectPath(root, rel);
      } catch {
        throw new OperationError("refused", tr("The path leaves the project"));
      }
      if (!rel.startsWith("figures/") || isProtected(config, rel)) throw new OperationError("refused", tr("A file a proposal brings goes under figures/"));
      if (!/\.(png|jpe?g|svg|pdf)$/i.test(rel)) throw new OperationError("refused", tr("A proposal can bring a figure: PNG, JPEG, SVG or PDF"));
      if (targets.has(rel.toLowerCase())) throw new OperationError("invalid_input", tr("Two files of the proposal have the same place"));
      targets.add(rel.toLowerCase());
      if (await statReplaced(target).catch(() => null)) throw new OperationError("conflict", tr("The file already exists: {path}"), { path: rel });
      const dir = await this.candidateFolder(id, f.candidate);
      const source = path.resolve(dir, f.file);
      const real = await fs.realpath(source).catch(() => null);
      if (!real || !isWithin(await fs.realpath(dir), real) || !(await statReplaced(real)).isFile())
        throw new OperationError("not_found", tr("The candidate has no such file: {path}"), { path: f.file });
      const bytes = await readReplaced(real);
      if (bytes.length > 20_000_000) throw new OperationError("refused", tr("A figure a proposal brings is at most 20 MB"));
      out.push({ file: { path: rel, candidate: f.candidate, file: f.file, version: digest(bytes), size: bytes.length }, bytes });
    }
    return out;
  }

  async propose(id: string, input: ChangeInput, source: ChangeSet["source"]) {
    const { project, config } = await this.open(id);
    // The assistant's proposal during its turn goes into the turn's change set: one set per turn.
    const job = source === "ai" && !input.files?.length ? this.projects.jobOf(id) : null;
    if (job) {
      const change = await this.turns.propose(project.root, job, input);
      if (!change) throw new OperationError("refused", tr("The proposal changes nothing"));
      this.events.emit({ type: "manuscript/changed", projectId: id });
      return change;
    }
    await this.assertCitable(id, project.root, input);
    const brought = input.files?.length ? await this.proposedFiles(id, project.root, config, input.files) : [];
    const change = await this.changes.propose(project.root, { ...input, ...(brought.length ? { files: brought.map((b) => b.file) } : { files: undefined }) }, source);
    if (brought.length) {
      // The bytes are kept with the proposal: a candidate may be gone by the time it is accepted.
      try {
        await fs.mkdir(this.stash(project.root, change.id), { recursive: true });
        for (const [i, b] of brought.entries()) await fs.writeFile(path.join(this.stash(project.root, change.id), String(i)), b.bytes, { flag: "wx" });
      } catch (e) {
        await this.changes.decide(project.root, change.id, "reject").catch(() => undefined);
        await fs.rm(this.stash(project.root, change.id), { recursive: true, force: true });
        throw e;
      }
    }
    this.events.emit({ type: "manuscript/changed", projectId: id });
    return change;
  }

  /**
   * The citations a change would add, against the files as they stand. A
   * change that no longer applies is left to the acceptance, which says why.
   */
  private async assertCitable(id: string, root: string, change: ChangeInput) {
    const after = await this.changes.preview(root, change).catch(() => null);
    if (!after) return;
    const files = await Promise.all(
      after.map(async (f) => ({ path: f.path, before: await readReplaced(projectPath(root, f.path), "utf8").catch(() => null), after: f.after })),
    );
    await this.citationGuard(id, files);
  }

  /** One proposal or version, as recorded; with a file, only that file's edits. */
  async proposal(id: string, changeId: string, rel?: string) {
    const { project } = await this.open(id);
    const change = (await this.changes.list(project.root)).find((c) => c.id === changeId);
    if (!change) throw new OperationError("not_found", tr("There is no such proposal"));
    return rel === undefined ? change : onlyFile(change, rel);
  }

  /** Each file as an open proposal would leave it; with a file, only that one, and only that one is read. */
  async preview(id: string, changeId: string, rel?: string) {
    const { project } = await this.open(id);
    const change = (await this.changes.list(project.root)).find((c) => c.id === changeId);
    if (!change) throw new OperationError("not_found", tr("There is no such proposal"));
    return this.changes.preview(project.root, rel === undefined ? change : onlyFile(change, rel));
  }

  /**
   * Accept or discard. A proposal that brings files has them put in place
   * first, each only where nothing stands yet, and taken away again if the
   * text is not written: the figure and its reference arrive together or not
   * at all.
   */
  async decide(id: string, changeId: string, decision: "accept" | "reject", via: "app" | "assistant") {
    const { project } = await this.open(id);
    const proposal = (await this.changes.list(project.root)).find((c) => c.id === changeId);
    const files = proposal?.files ?? [];
    const stash = this.stash(project.root, changeId);
    const placed: string[] = [];
    if (decision === "accept" && proposal && ["proposed", "conflict"].includes(proposal.status)) await this.assertCitable(id, project.root, proposal);
    if (decision === "accept" && files.length && proposal && ["proposed", "conflict"].includes(proposal.status)) {
      try {
        for (const [i, f] of files.entries()) {
          const target = projectPath(project.root, f.path);
          const bytes = await readReplaced(path.join(stash, String(i))).catch(() => null);
          if (!bytes || digest(bytes) !== f.version) throw new OperationError("conflict", tr("The file kept with this proposal is gone or changed: {path}"), { path: f.path });
          const there = await readReplaced(target).catch(() => null);
          // The same file already in place (an acceptance that was interrupted) is not written again.
          if (there && digest(there) === f.version) continue;
          if (there) throw new OperationError("conflict", tr("The file already exists: {path}"), { path: f.path });
          await fs.mkdir(path.dirname(target), { recursive: true });
          await fs.writeFile(target, bytes, { flag: "wx" });
          placed.push(target);
        }
      } catch (e) {
        for (const p of placed) await fs.rm(p, { force: true });
        throw e;
      }
    }
    let change: ChangeSet;
    try {
      change = await this.changes.decide(project.root, changeId, decision, undefined, via);
    } catch (e) {
      for (const p of placed) await fs.rm(p, { force: true });
      throw e;
    }
    if (decision === "accept" && change.status !== "accepted") for (const p of placed) await fs.rm(p, { force: true });
    // The kept bytes go when the proposal is settled: accepted (they are in place) or discarded.
    if (decision === "reject" || change.status === "accepted") await fs.rm(stash, { recursive: true, force: true });
    this.events.emit({ type: "manuscript/changed", projectId: id });
    return change;
  }

  /**
   * A chapter as the person wrote it in a shell's editor, written as a version recorded as their own writing
   * (`acceptedVia: hand`, as the gate records writing found in the vault), never as an accepted proposal. Refused
   * when the chapter is no longer the version the editor started from (a conflict, with the version it is now),
   * when a proposal waits on the chapter (proposed, or in conflict and so still to be accepted or discarded), when a
   * job holds the project, and while a change is held at the gate.
   */
  async write(id: string, input: { path: string; version: string; text: string; title?: string }, failAfter?: number) {
    const { project } = await this.open(id);
    const rel = input.path.replaceAll("\\", "/").replace(/^\.\//, "");
    if (!(await this.chapters(id)).some((c) => c.path === rel && !c.missing))
      throw new OperationError("not_found", tr("There is no chapter {path} in this manuscript"), { path: rel });
    const guard = async () => {
      const job = this.projects.jobOf(id);
      if (job) throw new OperationError("refused", tr("A job is running in this project; save your writing when it ends"), { jobId: job });
      // A proposal's paths are kept as they were given; each is resolved as a write would resolve it and compared by
      // the file it names, so "./x", "a//x", "a/./x", another case on a system that ignores case, or a link all count.
      const same = await this.sameFile(project.root, rel);
      const waiting: ChangeSet[] = [];
      for (const c of await this.changes.list(project.root)) {
        // A proposal in conflict can still be accepted (after a revision, or once the file is as it expects), so it
        // waits as a proposed one does; a person's own write that recovery left as it is waits on no decision.
        const waits = c.status === "proposed" || (c.status === "conflict" && c.acceptedVia !== "hand");
        if (!waits) continue;
        for (const e of c.edits)
          if (await same(e.path)) {
            waiting.push(c);
            break;
          }
      }
      if (waiting.length)
        throw new OperationError("refused", tr("A proposal waits for a decision on {path}; accept or discard it before saving your writing"), {
          path: rel,
          changes: waiting.map((c) => c.id),
        });
    };
    let change: ChangeSet | null;
    try {
      change = await this.changes.writeByHand(project.root, { ...input, path: rel }, guard, failAfter);
    } catch (e) {
      if (e instanceof OperationError) throw e;
      if (e instanceof HandWriteConflict)
        throw new OperationError("conflict", tr("{path} changed since the editor opened it; nothing was written"), { path: rel, version: e.current });
      if (e instanceof HandWriteFailed && e.leftAsIs)
        throw new OperationError(
          "conflict",
          tr("Your writing could not be written: {path} was changed again while it was being written, and was left as it is. Compare it with your text before saving again"),
          { path: rel, outcome: "left_as_is", changeId: e.changeId, error: e.message },
        );
      if (e instanceof HandWriteFailed)
        throw new OperationError("conflict", tr("Your writing could not be written; nothing of it was kept in {path}"), { path: rel, outcome: "rolled_back", error: e.message });
      if (e instanceof IneligiblePath) {
        const said = {
          protected: tr("{path} is protected; it is not saved from an editor. Create a new working version to change it"),
          not_text: tr("{path} is not a text file; it is not saved from an editor"),
          too_large: tr("{path} is too large to be saved from an editor"),
          not_project: tr("This folder is not a project"),
        }[e.reason];
        throw new OperationError("refused", said, { path: rel, reason: e.reason });
      }
      throw new OperationError("refused", (e as Error).message, { path: rel });
    }
    if (change) this.events.emit({ type: "manuscript/changed", projectId: id });
    return { path: rel, changeId: change?.id ?? null, version: change?.results?.[rel] ?? input.version, written: !!change };
  }

  /** Whether a project-relative path, spelled any way, resolves to the same file as `rel` does. */
  private async sameFile(root: string, rel: string) {
    const identity = async (p: string) => {
      const full = await safePath(root, p, true).catch(() => null);
      const stat = full ? await statReplaced(full).catch(() => null) : null;
      return full ? { full, dev: stat?.dev ?? null, ino: stat?.ino ?? null } : null;
    };
    const target = await identity(rel);
    return async (p: string) => {
      if (!target) return false;
      if (p === rel) return true;
      const other = await identity(p);
      if (!other) return false;
      if (other.full === target.full) return true;
      return target.ino !== null && other.ino === target.ino && other.dev === target.dev;
    };
  }

  private async builds(root: string): Promise<BuildRun[]> {
    const dir = path.join(root, ".scholay", "builds");
    const out: BuildRun[] = [];
    for (const f of await fs.readdir(dir).catch(() => [] as string[]))
      if (f.endsWith(".json")) out.push(await readJson<BuildRun>(path.join(dir, f)));
    return out;
  }

  /** The history, read from the records (distillation, 6.3), newest first, with the text on disk compared. */
  async history(id: string) {
    const { project } = await this.open(id);
    const changes = await this.changes.list(project.root);
    const builds = await this.builds(project.root);
    const head: Record<string, HeadFile> = {};
    for (const p of recordedPaths(changes, builds)) {
      try {
        const file = projectPath(project.root, p);
        const [bytes, stat] = await Promise.all([readReplaced(file), statReplaced(file)]);
        head[p] = { version: digest(bytes), modifiedAt: stat.mtimeMs };
      } catch {
        head[p] = { version: "", modifiedAt: Date.now() };
      }
    }
    const rows = manuscriptHistory(changes, builds, head);
    const byId = new Map(changes.map((c) => [c.id, c]));
    return Promise.all(
      rows.map(async (r) => {
        const c = r.changeId ? byId.get(r.changeId) : undefined;
        // An open proposal that can no longer be applied as it stands says why; it is not something to decide.
        const open = c && r.version === null && (c.status === "proposed" || c.status === "conflict");
        const stale = open ? (c.status === "conflict" ? (c.error ?? "conflict") : await this.changes.blocker(project.root, c)) : null;
        return {
          ...r,
          before: rowBefore(rows, r.id)?.id,
          stale,
          change: c
            ? { status: c.status, source: c.source, acceptedVia: c.acceptedVia, title: c.title, reason: c.reason, paths: [...new Set(c.edits.map((e) => e.path))], error: c.error, duringJob: c.duringJob, turn: c.turn, amendedVia: c.amendedVia }
            : undefined,
        };
      }),
    );
  }

  /**
   * A new chapter, or a new part with its role, at the end of a Markdown manuscript (the main one when none is
   * named), as one recorded version: its file with its title as heading, and its place in that manuscript.yaml.
   * A manuscript that names its parts takes a part of one of `roles` (the first when none is given); one that lists
   * chapters takes a chapter. Refused where the manuscript is typeset in its own LaTeX, whose entry would need it too.
   */
  async addChapter(id: string, title: string, opts: { manuscriptId?: string; role?: string; roles?: string[] } = {}) {
    const { project, config } = await this.open(id);
    const heading = title.trim().replace(/\s+/g, " ");
    if (!heading) throw new OperationError("invalid_input", tr("Give the chapter a title"));
    let entry;
    try {
      entry = manuscriptEntry(config, opts.manuscriptId);
    } catch {
      throw new OperationError("not_found", tr("There is no such manuscript"));
    }
    if (entry.format !== "markdown") throw new OperationError("refused", tr("Only a Markdown manuscript takes a new chapter here"));
    const m = await readManuscriptFile(project.root, { manuscript: { format: entry.format, file: entry.file } });
    if (m.typesetting?.entry) throw new OperationError("refused", tr("This manuscript is typeset in its own LaTeX: add the chapter to its entry there as well, by hand"));
    const named = !!m.parts?.length;
    const roles = opts.roles?.length ? opts.roles : null;
    const role = opts.role ?? (named ? (roles?.[0] ?? "chapter") : undefined);
    if (named && roles && !roles.includes(role!)) throw new OperationError("invalid_input", tr("This manuscript has no part of the kind {role}"), { role: role! });
    if (!named && opts.role && roles && opts.role !== roles[0]) throw new OperationError("refused", tr("This manuscript lists chapters only; give its parts their roles in its manuscript.yaml first"));
    const files = named ? m.parts!.map((p) => p.file) : m.chapters;
    const yamlRel = entry.file;
    const dir = path.posix.dirname(yamlRel);
    const partDir = files.length ? path.posix.dirname(files[files.length - 1]) : named ? "parts" : "chapters";
    const numbers = files.map((c) => Number(/^(\d+)/.exec(path.posix.basename(c))?.[1] ?? -1));
    const next = String(Math.max(-1, ...numbers) + 1).padStart(2, "0");
    const slug = heading.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || (role ?? "chapter");
    // A request is a form, YAML data; every other part is Markdown.
    const ext = role === "request" ? "yaml" : "md";
    let rel = path.posix.join(partDir, `${next}-${slug}.${ext}`);
    for (let n = 2; files.includes(rel) || (await statReplaced(projectPath(project.root, path.posix.join(dir, rel))).catch(() => null)); n++) rel = path.posix.join(partDir, `${next}-${slug}-${n}.${ext}`);
    const yamlText = await readReplaced(projectPath(project.root, yamlRel), "utf8");
    const after = named ? { ...m, parts: [...m.parts!, { file: rel, role: role! }] } : { ...m, chapters: [...m.chapters, rel] };
    const change = await this.propose(
      id,
      {
        title: (named ? tr("New part: {title}") : tr("New chapter: {title}")).replace("{title}", heading),
        reason: named ? "A new part, added by the person" : "A new chapter, added by the person",
        evidence: [],
        edits: [
          { path: path.posix.join(dir, rel), version: NEW_FILE, before: "", after: role === "request" ? requestStart(heading) : `# ${heading}\n\n`, create: true },
          { path: yamlRel, version: digest(yamlText), before: yamlText, after: dumpManuscriptFile(after) },
        ],
      },
      "manual",
    );
    const done = await this.decide(id, change.id, "accept", "app");
    if (done.status !== "accepted") throw new OperationError("conflict", tr("The chapter could not be added: {error}"), { error: done.error ?? done.status });
    return { path: path.posix.join(dir, rel), changeId: change.id, ...(role ? { role } : {}) };
  }

  /**
   * The project's manuscripts, each with its role, format, title and number of parts; for an anchored companion,
   * how far behind the main manuscript it is (writing model, 4.1): the recorded versions since its anchor that
   * changed a source of the main manuscript, and when the first was.
   */
  async manuscripts(id: string) {
    const { project, config } = await this.open(id);
    const main = manuscriptEntry(config);
    const mainSources = main.format === "file" ? new Set([main.file]) : new Set(await this.manuscriptSources(project.root, { format: main.format, file: main.file }).catch(() => [main.file]));
    const anchored = config.manuscripts.some((m) => m.anchor);
    const versions = anchored ? (await this.history(id)).filter((r) => r.kind === "change" && r.version !== null) : [];
    const behind = (anchor: { row: string; at: number }) => {
      const since = versions.filter((r) => r.at > anchor.at && r.id !== anchor.row && (r.change?.paths ?? r.paths ?? []).some((p: string) => mainSources.has(p)));
      return since.length ? { versions: since.length, since: Math.min(...since.map((r) => r.at)) } : null;
    };
    const out = [];
    for (const e of config.manuscripts) {
      let title = e.title ?? null;
      let parts = 1;
      if (e.format !== "file") {
        const m = await readManuscriptFile(project.root, { manuscript: { format: e.format, file: e.file } }).catch(() => null);
        title = title ?? m?.title ?? null;
        parts = e.format === "markdown" ? manuscriptParts(m ?? { chapters: [] }).length : (await this.chapters(id, e.id).catch(() => [])).length;
      }
      const missing = !(await statReplaced(projectPath(project.root, e.file)).catch(() => null));
      out.push({ ...e, title: title ?? path.posix.basename(e.file), parts, missing, outdated: e.role === "companion" && e.anchor ? behind(e.anchor) : null });
    }
    return out;
  }

  /** The latest recorded version of the project, as a row of its history: what a companion is anchored to, and a delivery made from. */
  async latestVersion(id: string) {
    const row = (await this.history(id)).find((r) => r.kind === "change" && r.version !== null);
    return row ? { row: row.id, at: row.at } : null;
  }

  /** The configuration written by Scholay itself, and told to the gate so that it is not held as an outside edit. */
  private async writeConfig(root: string, config: ProjectConfig) {
    await atomicJson(path.join(root, configFile), storedConfig(config));
    await this.gate.record(root, [{ path: configFile, digest: digest(await readReplaced(path.join(root, configFile))) }]);
  }

  /**
   * A companion manuscript (writing model, 4.1), anchored to the project's latest version: a new Markdown
   * manuscript with one part, made as one recorded version, or a file already in the project (a PPTX, a
   * picture), from now on versioned by its digest. Nothing of the main manuscript changes.
   */
  async addCompanion(id: string, input: { title: string; format: "markdown" | "file"; file?: string }) {
    const { project, config } = await this.open(id);
    const title = input.title.trim().replace(/\s+/g, " ");
    if (!title) throw new OperationError("invalid_input", tr("Give the manuscript a title"));
    if (config.manuscripts.length >= 40) throw new OperationError("refused", tr("A project holds at most 40 manuscripts"));
    const slug = title.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "companion";
    let mid = slug;
    for (let n = 2; config.manuscripts.some((m) => m.id === mid); n++) mid = `${slug}-${n}`;
    const main = manuscriptEntry(config);
    let file: string;
    if (input.format === "file") {
      const rel = (input.file ?? "").replaceAll("\\", "/").replace(/^\.\//, "");
      let full: string;
      try {
        full = projectPath(project.root, rel);
      } catch {
        throw new OperationError("refused", tr("The path leaves the project"));
      }
      if (!rel || rel.startsWith(".") || isProtected(config, rel)) throw new OperationError("refused", tr("A file manuscript is a file of the project outside its protected folders"));
      if (!(await statReplaced(full).catch(() => null))?.isFile()) throw new OperationError("not_found", tr("There is no such file in the project"));
      if (config.manuscripts.some((m) => m.file === rel)) throw new OperationError("conflict", tr("That file is already a manuscript of the project"));
      file = rel;
    } else {
      const dir = `manuscript/companions/${mid}`;
      file = `${dir}/manuscript.yaml`;
      if (await statReplaced(projectPath(project.root, dir)).catch(() => null)) throw new OperationError("conflict", tr("The file already exists: {path}"), { path: dir });
      const part = `01-${mid}.md`;
      const change = await this.propose(
        id,
        {
          title: tr("New manuscript: {title}").replace("{title}", title),
          reason: "A companion manuscript, added by the person",
          evidence: [],
          edits: [
            { path: `${dir}/${part}`, version: NEW_FILE, before: "", after: `# ${title}\n\n`, create: true },
            { path: file, version: NEW_FILE, before: "", after: dumpManuscriptFile({ title, authors: [], chapters: [part] }), create: true },
          ],
        },
        "manual",
      );
      const done = await this.decide(id, change.id, "accept", "app");
      if (done.status !== "accepted") throw new OperationError("conflict", tr("The manuscript could not be added: {error}"), { error: done.error ?? done.status });
    }
    // Anchored once it exists: to the latest version, its own first one included; to the start when there is none.
    await this.fixedPoint(id);
    const anchor = (await this.latestVersion(id)) ?? { row: "start", at: 0 };
    const entry = { id: mid, role: "companion" as const, format: input.format, file, title, anchor: { manuscript: main.id, ...anchor } };
    await this.writeConfig(project.root, { ...config, manuscripts: [...config.manuscripts, entry] });
    await this.fixedPoint(id);
    this.events.emit({ type: "manuscript/changed", projectId: id });
    return entry;
  }

  /**
   * Move a companion's anchor to the project's latest version, once the person has brought it up to date with
   * the main manuscript. The configuration is Scholay's own write, told to the gate.
   */
  async anchor(id: string, manuscriptId: string) {
    const { project, config } = await this.open(id);
    const entry = config.manuscripts.find((m) => m.id === manuscriptId);
    if (!entry) throw new OperationError("not_found", tr("There is no such manuscript"));
    if (entry.role !== "companion") throw new OperationError("refused", tr("Only a companion manuscript is anchored"));
    await this.fixedPoint(id);
    const latest = await this.latestVersion(id);
    if (!latest) throw new OperationError("refused", tr("The project has no recorded version yet"));
    const main = manuscriptEntry(config);
    const next = { ...entry, anchor: { manuscript: main.id, ...latest } };
    await this.writeConfig(project.root, { ...config, manuscripts: config.manuscripts.map((m) => (m.id === manuscriptId ? next : m)) });
    this.events.emit({ type: "manuscript/changed", projectId: id });
    return next;
  }

  /** One file as it stood at a row of the history; null text when that moment's text was not kept. */
  async versionText(id: string, rowId: string, rel: string) {
    const { project } = await this.open(id);
    const changes = await this.changes.list(project.root);
    const builds = await this.builds(project.root);
    const rows = manuscriptHistory(changes, builds);
    for (const source of textSources(rows, changes, rowId, rel)) {
      if (source.from === "disk") {
        const text = await readReplaced(projectPath(project.root, rel), "utf8").catch(() => null);
        if (text !== null) return { path: rel, text, origin: "disk" as const, blocks: sourceBlocks(text, rel).map((b) => ({ kind: b.kind, text: b.text })) };
        continue;
      }
      if (source.from === "none") return { path: rel, text: null, origin: null, note: "edited outside Scholay in between; no copy was kept" };
      if (source.from === "proposal") {
        const preview = await this.preview(id, source.changeId).catch(() => null);
        const text = preview?.find((p) => p.path === rel)?.after ?? null;
        if (text !== null) return { path: rel, text, origin: "proposal" as const, blocks: sourceBlocks(text, rel).map((b) => ({ kind: b.kind, text: b.text })) };
        continue;
      }
      const written = await this.changes.written(project.root, source.changeId, rel);
      const text = written ? (source.from === "after" ? written.after : written.before) : null;
      if (text !== null) return { path: rel, text, origin: "record" as const, blocks: sourceBlocks(text, rel).map((b) => ({ kind: b.kind, text: b.text })) };
    }
    return { path: rel, text: null, origin: null, note: "not kept" };
  }

  /** The manuscript at a glance: chapters, words, versions, what waits. */
  async overview(id: string) {
    const { project, config } = await this.open(id);
    const m = await readManuscriptFile(project.root, config);
    const chapters = await this.chapters(id);
    const history = await this.history(id);
    const versions = history.filter((r) => r.kind === "change" && r.version !== null);
    const waiting = history.filter((r) => r.kind === "change" && r.version === null);
    // Only a proposal that can still be applied waits for a decision.
    const open = waiting.filter((r) => !r.stale);
    const outside = history.find((r) => r.current && r.kind === "outside");
    return {
      projectId: id,
      title: m.title,
      format: config.manuscript.format,
      chapters,
      words: chapters.reduce((n, c) => n + c.words, 0),
      versions: versions.length,
      lastVersionAt: versions[0]?.at ?? null,
      outsideNow: history.find((r) => r.current)?.kind === "outside",
      proposals: open.length,
      staleProposals: waiting.length - open.length,
      /** Chapters changed by hand since the last version. */
      outsidePaths: outside?.paths ?? [],
      held: await this.gate.held(project.root),
      job: this.projects.jobOf(id),
    };
  }

  /** Whether a project-relative path is one an ordinary write may change. */
  async writable(id: string, rel: string) {
    const { config } = await this.open(id);
    return !isProtected(config, rel);
  }
}

/** The files a part shows that lie in the project: by their path from the part, from the manuscript, or from the project. */
async function partPictures(root: string, part: string) {
  const text = await readReplaced(projectPath(root, part), "utf8").catch(() => null);
  if (text === null) return [];
  const out: string[] = [];
  for (const name of markdownImages(text)) {
    for (const rel of [path.posix.join(path.posix.dirname(part), name), path.posix.join(path.posix.dirname(path.posix.dirname(part)), name), path.posix.normalize(name)]) {
      let full: string;
      try {
        full = projectPath(root, rel);
      } catch {
        continue;
      }
      if ((await statReplaced(full).catch(() => null))?.isFile()) {
        out.push(rel);
        break;
      }
    }
  }
  return out;
}

/** The title of a form: its `title` field, or its file name. */
function formTitle(text: string, rel: string) {
  try {
    const t = (yaml.load(text) as { title?: unknown } | null)?.title;
    if (typeof t === "string" && t.trim()) return t.trim();
  } catch {
    // A form that cannot be read is named by its file.
  }
  return path.posix.basename(rel);
}

/** A change with only one file's edits: read a file at a time, since a turn's change set holds every file whole. */
function onlyFile(change: ChangeSet, rel: string): ChangeSet {
  const edits = change.edits.filter((e) => e.path === rel);
  if (!edits.length) throw new OperationError("not_found", tr("This proposal does not change {path}"), { path: rel });
  return { ...change, edits };
}
