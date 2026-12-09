import { z } from "zod/v4";
import { randomUUID } from "node:crypto";
import { tr } from "../../core/i18n.ts";
import { operation } from "../catalogue.ts";
import type { Engine } from "../engine.ts";
import { OperationError } from "../errors.ts";
import { servedOriginPattern, servedPorts } from "../doors/served/limits.ts";
import { importDraft, listDrafts, readDraft } from "../manuscript/drafts.ts";
import { catalogueKinds, recordFromCsl } from "../research/catalogues.ts";
import { normaliseDoi } from "../../core/records.ts";
import { PROTOCOL_VERSION } from "../../protocol/version.ts";
import { hostFunctionNames } from "../../protocol/wire.ts";
import { engineBuild, engineVersion } from "../engine.ts";

const op = operation<Engine, any, any>;
const Prompt = z.object({ id: z.string(), title: z.string(), text: z.string() });
const Draft = z.object({ id: z.string(), name: z.string(), bytes: z.number(), version: z.string(), importedAt: z.number(), kind: z.string(), change: z.boolean() });

const Tool = z.object({ id: z.string(), purpose: z.string(), found: z.string().nullable(), install: z.enum(["scholay", "homebrew", "manual"]), command: z.string().optional(), detail: z.string().optional() });

const ServedState = z.object({
  listening: z.boolean(),
  url: z.string().optional(),
  port: z.number().optional(),
  tokenFile: z.string().optional(),
  staticDir: z.string().nullable().optional(),
  origins: z.array(z.string()).optional(),
});
const servedDoor = (engine: Engine) => {
  if (!engine.served) throw new OperationError("unavailable", tr("The served door opens only beside door 1 of a running engine"));
  return engine.served;
};

/** What belongs to no one module: offline mode, saved prompts, drafts written elsewhere, the online catalogues, the tools. */
export const systemOperations = [
  op({
    name: "catalogues.query",
    class: "query",
    summary:
      "Scholay's online catalogues, 20 results a page. kind: papers, journals, tools, skills, news (search by words); datasets (DataCite); paper-detail, paper-references, journal-detail, tool-detail, skill-detail, news-detail, author-detail, author-papers (by id); open-access (by DOI); news-trending, tool-categories (no query). Needs the network, and for Scholay's own service the research sign-in the person made in Scholay's settings. What it returns is a catalogue's record, not a source in the library.",
    input: z.object({ kind: z.enum(catalogueKinds), query: z.string().max(2000).default(""), page: z.number().int().min(1).max(500).optional() }),
    output: z.unknown(),
    effects: [],
    policy: "free",
    host: [],
    run: ({ engine }, { kind, query, page }) => engine.catalogues.query(kind, query, page),
  }),
  op({
    name: "catalogues.status",
    class: "query",
    summary: "Whether the research sign-in is in place for this session, and whether Scholay is offline.",
    input: z.object({}),
    output: z.object({ signedIn: z.boolean(), offline: z.boolean() }),
    effects: [],
    policy: "free",
    host: [],
    run: ({ engine }) => engine.catalogues.status(),
  }),
  op({
    name: "catalogues.signIn",
    class: "act",
    summary: "Sign in to Scholay's research data service. The password is sent to the service once and not kept; the token comes back for the interface to keep.",
    input: z.object({ email: z.string().min(3), password: z.string().min(1) }),
    output: z.object({ token: z.string() }),
    effects: [],
    policy: "never",
    host: [],
    run: ({ engine }, { email, password }) => engine.catalogues.signIn(email, password),
  }),
  op({
    name: "catalogues.useToken",
    class: "act",
    summary: "Give the engine the research token the interface kept, or a data access token from the Scholay website. It is held in memory only.",
    input: z.object({ token: z.string().min(1) }),
    output: z.object({ signedIn: z.boolean(), offline: z.boolean() }),
    effects: [],
    policy: "never",
    host: [],
    run: ({ engine }, { token }) => engine.catalogues.useToken(token),
  }),
  op({
    name: "catalogues.signOut",
    class: "act",
    summary: "Forget the research sign-in for this session.",
    input: z.object({}),
    output: z.object({ signedIn: z.boolean(), offline: z.boolean() }),
    effects: [],
    policy: "never",
    host: [],
    run: ({ engine }) => engine.catalogues.signOut(),
  }),
  op({
    name: "library.fetchByDoi",
    class: "edit",
    summary:
      "Add a record for a work by its DOI: the DOI's registration agency is asked for the work's data (only the DOI is sent), and a record without a file is made from it, each field marked as coming from a catalogue. A DOI the library already has gives that record. With projectId the record is drawn into the project. Returns an undo token.",
    input: z.object({ doi: z.string().min(4).max(300), projectId: z.string().optional() }),
    output: z.object({ itemId: z.string(), title: z.string(), existing: z.boolean(), undo: z.string().optional() }),
    effects: ["item", "link"],
    policy: "confirm",
    host: [],
    ask: (_engine, { doi }) => ({ text: /* i18n */ "Look up this DOI at its registration agency (only the DOI is sent) and add the work to the library", items: [doi] }),
    run: async ({ engine }, { doi, projectId }) => {
      const clean = normaliseDoi(doi);
      const have = engine.store.items().find((i) => !i.removed && i.doi === clean);
      if (have) {
        if (projectId) engine.library.addToScope(projectId, [have.id]);
        return { itemId: have.id, title: have.title, existing: true };
      }
      const record = recordFromCsl(await engine.catalogues.byDoi(clean), clean);
      const made = engine.library.addReferences([record], "catalogue");
      const item = made.made[0] ?? made.existing[0];
      if (projectId) engine.library.addToScope(projectId, [item.id]);
      return { itemId: item.id, title: item.title, existing: !made.made.length, undo: made.undo };
    },
  }),
  op({
    name: "tools.status",
    class: "query",
    summary: "The programs Scholay uses and does not ship: for each, what it is for, where it was found, and how it is installed.",
    input: z.object({}),
    output: z.array(Tool),
    effects: [],
    policy: "free",
    host: [],
    run: ({ engine }) => engine.tools.status(),
  }),
  op({
    name: "tools.install",
    class: "act",
    summary: "Install a tool: one of Scholay's two Python environments into its data folder, or a program of the system through Homebrew. It downloads; refused offline and while a turn or a build runs.",
    input: z.object({ id: z.string(), confirmed: z.boolean().optional() }),
    output: Tool,
    effects: ["tool"],
    policy: "never",
    host: ["confirm"],
    run: async ({ engine, host }, { id, confirmed }) => {
      const tool = (await engine.tools.status()).find((t) => t.id === id);
      if (!tool) throw new OperationError("not_found", tr("There is no such tool"));
      if (!confirmed) {
        if (!host.has("confirm")) throw new OperationError("refused", tr("Installing a tool needs a person's confirmation"));
        const yes = await host.request<boolean>("confirm", {
          message: tool.install === "scholay" ? tr("Install this Python environment into Scholay's data folder? Its packages are downloaded from the Python Package Index.") : tr("Install this program with Homebrew? It is downloaded and installed on this computer."),
          detail: tool.command ?? tool.detail ?? "",
        });
        if (!yes) throw new OperationError("cancelled", tr("Not installed"));
      }
      return engine.tools.install(id);
    },
  }),

  op({
    name: "system.version",
    class: "query",
    summary: "The engine's version (its package's), the version of door 1's protocol it speaks, the digest of the file it runs from, and the Node it runs on. A client compares them with the range it needs at connection.",
    input: z.object({}),
    output: z.object({ engine: z.string(), protocol: z.string(), build: z.string(), node: z.string() }),
    effects: [],
    policy: "free",
    host: [],
    run: () => ({ engine: engineVersion, protocol: PROTOCOL_VERSION, build: engineBuild, node: process.version }),
  }),
  op({
    name: "engine.setOffline",
    class: "act",
    summary: "Go offline or online. Offline, nothing is asked of the network and no turn is sent to an agent; reading and editing local materials go on. Refused while a turn or a build runs. Nothing is sent again when going back online.",
    input: z.object({ offline: z.boolean() }),
    output: z.object({ offline: z.boolean() }),
    effects: ["setting"],
    policy: "never",
    host: [],
    run: ({ engine }, { offline }) => engine.setOffline(offline),
  }),
  op({
    name: "engine.connections",
    class: "query",
    summary: "The last connections that gave the engine token or the served door's token: the name each client stated, when it was open, how many calls it made, and which operations other than queries it called. The interface connects this way; so does anything else that read the token from the data folder.",
    input: z.object({}),
    output: z.array(z.object({ id: z.string(), name: z.string(), openedAt: z.number(), closedAt: z.number().optional(), calls: z.number(), changes: z.record(z.string(), z.number()) })),
    effects: [],
    policy: "never",
    host: [],
    run: ({ engine }) => {
      const open = new Map(engine.openConnections().map(({ held: _, ...c }) => [c.id, c]));
      return engine.store
        .setting<{ id: string }[]>("door.connections", [])
        .map((c) => open.get(c.id) ?? c)
        .reverse();
    },
  }),
  op({
    name: "host.pending",
    class: "query",
    summary:
      "The host requests the engine sent on a connection and that have not been answered yet, oldest first: each with its id, the host function's name, the params the engine gave and the connection's id. Without connection, the calling connection's own. With connection and key (the key the engine gave that connection in initialize's result), that connection's: a host that answers for a page (a desktop application, an editor's webview) checks here that a pickFiles, open or reveal the page asks it to carry out is one the engine sent on the page's own connection, and carries it out with the engine's params. A wrong key and an unknown connection are refused alike.",
    input: z.object({ connection: z.string().min(1).max(100).optional(), key: z.string().min(1).max(200).optional() }).refine((i) => !i.key || !!i.connection, { message: "A key names the connection it belongs to" }),
    output: z.array(z.object({ id: z.string(), name: z.enum(hostFunctionNames), params: z.record(z.string(), z.unknown()), connection: z.string(), sentAt: z.number() })),
    effects: [],
    policy: "never",
    host: [],
    run: ({ engine, host }, { connection, key }) => {
      if (!engine.hostRequests) throw new OperationError("unavailable", tr("Host requests are sent only through a door of a running engine"));
      return engine.hostRequests(host.connection, connection ? { connection, key } : undefined);
    },
  }),
  op({
    name: "engine.serve",
    class: "act",
    summary:
      "Open the served door (`scholay serve`): HTTP and WebSocket on 127.0.0.1, beside the interface's socket, with the same operations, events and host requests. A fresh session token is written to serve.json in the data folder (mode 0600) and is never returned. staticDir: a folder of static files (a built panel) served at / behind the same token; it may not be, hold or lie in the data folder, the library or a project's folder. origins: origins besides the door's own that may call it, such as a webview's, over the WebSocket and over POST /rpc (CORS). While the door listens the engine does not stop when idle.",
    input: z.object({
      port: z.number().int().min(servedPorts.min).max(servedPorts.max).optional(),
      staticDir: z.string().min(1).nullable().optional(),
      origins: z.array(z.string().regex(servedOriginPattern)).max(16).optional(),
    }),
    output: ServedState,
    effects: ["file"],
    policy: "never",
    host: [],
    run: ({ engine }, input) => servedDoor(engine).start(input),
  }),
  op({
    name: "engine.serveStop",
    class: "act",
    summary: "Close the served door: serve.json is removed and its connections end; a WebSocket that made this call gets the answer first. Door 1 stays.",
    input: z.object({}),
    output: ServedState,
    effects: ["file"],
    policy: "never",
    host: [],
    run: ({ engine }) => servedDoor(engine).stop(),
  }),
  op({
    name: "engine.serveState",
    class: "query",
    summary: "Whether the served door listens, at which address, and the file its token is in.",
    input: z.object({}),
    output: ServedState,
    effects: [],
    policy: "never",
    host: [],
    run: ({ engine }) => engine.served?.state() ?? { listening: false },
  }),
  op({
    name: "engine.stop",
    class: "act",
    summary:
      "Stop the engine for this data folder: it closes its door and its store and exits. While a turn or a build runs, or another client is connected, a person confirms first: the running work is then recorded as interrupted and the other clients lose their engine. Without a way to ask, that is refused.",
    input: z.object({}),
    output: z.object({ stopping: z.boolean() }),
    effects: [],
    policy: "never",
    host: ["confirm"],
    run: async ({ engine, host }) => {
      const stop = engine.requestStop;
      if (!stop) throw new OperationError("unavailable", tr("This engine is not stopped through its door"));
      // The served door's HTTP calls hold no connection between calls, so no client there loses its engine.
      const others = engine.openConnections().filter((c) => c.held && c.id !== host.connection);
      const busy = engine.assistant.busy() || engine.outputs.busy();
      if (busy || others.length) {
        if (!host.has("confirm"))
          throw new OperationError("refused", tr("The engine was not stopped: a turn or a build is running, or another client is connected, and stopping it needs a person's confirmation"));
        const names = others.map((c) => c.name).join(", ");
        const detail = busy && others.length
          ? tr("A turn or a build is running and will be interrupted. Other clients will lose their engine: {names}.")
          : busy
            ? tr("A turn or a build is running and will be interrupted.")
            : tr("Other clients will lose their engine: {names}.");
        const yes = await host.request<boolean>("confirm", { message: tr("Stop the engine now?"), detail, vars: { names }, action: tr("Stop") });
        if (!yes) throw new OperationError("cancelled", tr("The engine was not stopped"));
      }
      stop("engine.stop");
      return { stopping: true };
    },
  }),
  op({
    name: "prompts.list",
    class: "query",
    summary: "The texts the person saved to use again in a turn.",
    input: z.object({}),
    output: z.array(Prompt),
    effects: [],
    policy: "never",
    host: [],
    run: ({ engine }) => engine.store.setting<z.infer<typeof Prompt>[]>("prompts", []),
  }),
  op({
    name: "prompts.save",
    class: "edit",
    summary: "Save a text to use again, or change one.",
    input: z.object({ id: z.string().optional(), title: z.string().max(200), text: z.string().min(1).max(20000) }),
    output: Prompt,
    effects: ["setting"],
    policy: "never",
    host: [],
    run: ({ engine }, { id, title, text }) => {
      const all = engine.store.setting<z.infer<typeof Prompt>[]>("prompts", []);
      const saved = { id: id ?? randomUUID(), title: title.trim() || text.trim().replace(/\s+/g, " ").slice(0, 40), text };
      engine.store.setSetting("prompts", [...all.filter((p) => p.id !== saved.id), saved]);
      return saved;
    },
  }),
  op({
    name: "prompts.remove",
    class: "edit",
    summary: "Remove a saved text.",
    input: z.object({ id: z.string() }),
    output: z.object({ ok: z.boolean() }),
    effects: ["setting"],
    policy: "never",
    host: [],
    run: ({ engine }, { id }) => {
      const all = engine.store.setting<z.infer<typeof Prompt>[]>("prompts", []);
      engine.store.setSetting("prompts", all.filter((p) => p.id !== id));
      return { ok: true };
    },
  }),
  op({
    name: "drafts.import",
    class: "act",
    summary: "Take in a draft written elsewhere (Word, Markdown, LaTeX, text or JSON, at most 30 MB): a copy is kept beside the records to read and to turn into proposals. The manuscript is not changed.",
    input: z.object({ projectId: z.string(), file: z.string().optional() }),
    output: Draft.nullable(),
    effects: ["draft"],
    policy: "never",
    host: ["pickFiles"],
    run: async ({ engine, host }, { projectId, file }) => {
      const { project } = await engine.projects.open(projectId);
      let chosen = file;
      if (!chosen) {
        if (!host.has("pickFiles")) throw new OperationError("invalid_input", tr("Name the files to import"));
        chosen = (await host.request<string[] | null>("pickFiles", { multiple: false }))?.[0];
        if (!chosen) return null;
      }
      const draft = await importDraft(project.root, chosen);
      engine.events.emit({ type: "manuscript/changed", projectId });
      return draft;
    },
  }),
  op({
    name: "drafts.list",
    class: "query",
    summary: "The drafts taken into this project from elsewhere, newest first.",
    input: z.object({ projectId: z.string() }),
    output: z.array(Draft),
    effects: [],
    policy: "free",
    host: [],
    run: async ({ engine }, { projectId }) => listDrafts((await engine.projects.open(projectId)).project.root),
  }),
  op({
    name: "drafts.read",
    class: "query",
    summary: "Read a draft, a page of lines at a time; a Word draft is read as its paragraphs. A JSON draft shaped as a change comes with that change, ready to propose. A draft is material to work from, not the manuscript.",
    input: z.object({ projectId: z.string(), id: z.string(), from: z.number().int().min(1).optional(), lines: z.number().int().min(1).max(2000).optional() }),
    output: Draft.extend({ from: z.number(), lines: z.number(), text: z.string(), proposal: z.unknown().optional() }),
    effects: [],
    policy: "free",
    host: [],
    run: async ({ engine }, { projectId, id, from, lines }) => readDraft((await engine.projects.open(projectId)).project.root, id, from, lines),
  }),
];
