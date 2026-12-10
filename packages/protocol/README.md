# @scholay-workbench/protocol

What a shell needs to talk to Scholay Workbench's engine: the wire format, and a client that calls operations by name, hears events and answers the engine's host requests. A shell holds no rule; everything it does is a call to one of the engine's named operations.

## Entries

| Import | What | Runs in |
| --- | --- | --- |
| `@scholay-workbench/protocol` | the wire types and codes, and the transport-agnostic client (`EngineConnection`, `EngineCallError`, `Transport`, `HostHandlers`) | anywhere |
| `@scholay-workbench/protocol/websocket` | `connectWebSocket`, the served door's transport | a browser, a webview, Node 22 or later (the global `WebSocket`) |
| `@scholay-workbench/protocol/socket` | `EngineClient.connect`, door 1's transport | Node |
| `@scholay-workbench/protocol/wire` | the wire types and codes alone | anywhere |
| `@scholay-workbench/protocol/open-check` | the rule for files that run something when opened: `programReason`, `programTypes`, `documentTypes`, `extensionsOf`, with no I/O | anywhere |
| `@scholay-workbench/protocol/open-check/node` | `checkBeforeOpening`, which reads a path (links followed, whether this account may execute it, on macOS its Finder alias flag, application file type and per-file Open With binding) and applies that rule; `readOpenTarget`, `finderMarks`, `isFinderAlias` | Node |

Nothing in the core, the WebSocket entry or `open-check` imports Node. The package is built with `npm run build` in this folder (TypeScript to `dist/`, with declarations). It is not published yet; inside this repository the sources are imported directly.

```ts
import { connectWebSocket } from "@scholay-workbench/protocol/websocket";

const { client, engine } = await connectWebSocket("ws://127.0.0.1:41234/rpc", {
  token, // from serve.json, or sessionStorage.getItem("scholay.sessionToken") on a page the door served
  name: "my panel",
  host: { confirm: ({ message }) => window.confirm(message) },
});
client.onEvent((e) => console.log(e.type));
const projects = await client.call("projects.list");
```

## Versions

The protocol's version is `PROTOCOL_VERSION` in `version.ts`, exported from the package's main entry with `satisfies` and `unmetNeeds`, which a shell uses to check the engine it reached. Its major number changes when a client built against the earlier one would misread or fail; its minor number when something is added that an earlier client can ignore. The engine states it in `initialize`'s result, in `engine.lock` and in the operation `system.version` (with the engine's own version, which is the repository's).

The package's version is the protocol's: `package.json` here and `PROTOCOL_VERSION` are the same number, and a test holds them together. A change to the client alone, with nothing changed on the wire, raises the patch number of both.

| Version | What it added |
| --- | --- |
| 1.1.0 | `initialize`'s `key`; `host.pending`; an answer to a host request the engine did not send on that connection refused with a null-id error; `open` and `reveal` refused for a program; `manuscript.write`; a handler's second argument, the request it answers |
| 1.0.0 | the first stated version |

## Doors

The engine is one process per data folder. A shell reaches it through one of two doors; both carry the same messages to the same dispatcher.

**Door 1, the socket.** A TCP listener on `127.0.0.1`, one JSON-RPC message per line (`\n`). The engine writes `engine.lock` in the data folder (mode 0600) while it runs: `{ pid, port, token, version, protocol, startedAt }`. Before it opens its store it takes `engine.claim` in the same folder, created exclusively, and gives it up once the store is closed; a client does not read it. The client gives `token` in `initialize`. The Obsidian plugin connects here, and so does the tool shim an agent starts (with its own agent token, which this package does not use).

**The served door (`scholay serve`).** HTTP and WebSocket on `127.0.0.1`, opened beside door 1 by the operation `engine.serve` or the engine's `--serve` option. It writes `serve.json` in the data folder (mode 0600): `{ pid, port, url, token, startedAt }`, with a token of its own, fresh at each start. The token is given in one of two ways, never in an address and never in a cookie:

- the header `Authorization: Bearer <token>`;
- for a WebSocket, as a second subprotocol: the client offers `scholay-rpc` and `scholay-token.<token>`, and the door answers `scholay-rpc`. The subprotocol is read on a WebSocket upgrade only.

A browser cannot set a header when it opens a page, so a person gives the token once on the door's sign-in page (or as JSON `{ "token": ... }` to `POST /session`). The door then sets a cookie (`HttpOnly`, `SameSite=Strict`) holding a page key of its own, not the token: a browser sends a cookie for `127.0.0.1` to every server on that address, whatever its port, so any local server could read it. The page key opens the static files and nothing else; it does not open `/rpc` or the WebSocket, and every key ends when the door closes. Static files must therefore hold no secret. The sign-in page also leaves the token in the page's session storage under `scholay.sessionToken` (session storage is kept per origin, port included); the panel reads it there and gives it as the subprotocol.

The door refuses a request whose `Origin` is not its own (`http://127.0.0.1:<port>`, `http://localhost:<port>`) or one it was told to take, and one whose `Host` is not the loopback address at its port (DNS rebinding). An origin it was told to take (`engine.serve`'s `origins`, the engine's `--origin`, such as a webview's `vscode-webview://<id>`) reaches the WebSocket and, across origins, `POST /rpc`: the door answers its preflight (`OPTIONS /rpc`) and names it in `Access-Control-Allow-Origin`.

The static files come from a folder that is not, does not hold and does not lie in the data folder, the library or a project's folder. `engine.serveStop` removes `serve.json` at once and ends the door's connections; a WebSocket that made the call gets its answer first. `engine.serve`, `engine.serveStop` and `engine.serveState` are never given to an agent; the door refuses an agent's token and an outside agent's `initialize` (`agentToken`, or `outside: true`): the tool shim stays on door 1.

| Path | What |
| --- | --- |
| `GET /rpc` (WebSocket) | one JSON-RPC message per text frame; the same session as door 1: `initialize`, calls, events, host requests |
| `POST /rpc` | one JSON-RPC request in the body (`application/json`), its response in the answer. No `initialize`, no events, no host requests: an operation that needs one is refused with `unavailable` |
| `OPTIONS /rpc` | the CORS preflight, for an origin the door was told to take |
| `POST /session` | gives the token, sets the page key's cookie |
| `GET /...` | the static files of a built panel, when the door was opened with one, with the token or the page key |

## Messages

JSON-RPC 2.0. A client sends requests and answers the engine's host requests; the engine answers requests, sends host requests and sends events as notifications.

### `initialize`

The first request on a connection.

```json
{ "jsonrpc": "2.0", "id": 1, "method": "initialize",
  "params": { "token": "<door 1 only>", "client": { "name": "my panel" }, "host": ["confirm", "reveal"] } }
```

`host` lists the host functions this client answers. The result is `{ engine, protocol, host, connection, key }`: what the engine says of itself (`engine.info`), the version of the protocol it speaks, the host functions it took, the id it recorded this connection under, and the connection's key (since 1.1). Every connection that opens is recorded (`engine.connections`) with the name it gave, and the other clients hear of it (`engine/connected`).

The key is told to this connection alone and is never listed: it proves to the engine that whoever gives it may see the host requests waiting on this connection (`host.pending`, below). A client gives it only to a host it trusts to answer for it, such as the process that showed its page.

### Methods

A method is the name of an operation in the engine's catalogue (`projects.list`, `library.save`, `manuscript.propose`, about two hundred). `catalogue.describe` lists them with their class (`query`, `edit`, `act`), their input and output as JSON Schema, their effects and the host functions each may ask for. An operation that is not in the catalogue cannot be called.

### Host requests

When an operation needs the interface, the engine sends a request to the client that made the call, with the method `host/<name>`. A client answers only those it listed in `initialize`; an operation whose host function the client does not answer is refused with `unavailable`. Each answers one request and decides nothing.

| Name | Params | Result |
| --- | --- | --- |
| `pickFiles` | `{ multiple?, folders? }` | the chosen paths, or `null` |
| `pickSavePath` | `{ defaultName?, extensions? }` | a path, or `null` |
| `confirm` | `{ message, detail?, vars?, action? }`: English text to translate, with `{name}` placeholders filled from `vars` | `true` or `false` |
| `open` | `{ path }` | `true` once opened with the system's application |
| `reveal` | `{ path }` | `true` once shown in the file manager |
| `openVault` | `{ path }` | `true` once the folder is opened as an Obsidian vault |

A host function that fails answers with an error; the engine then refuses the operation with `unavailable`.

Each host request has an id the engine gave it on that connection (`engine-1`, `engine-2`, …; predictable, so not a secret). The engine takes an answer only from the connection it sent the request on, and only once. An answer to an id it did not send there, or already had answered, settles nothing and is refused with an error whose `id` is `null` (`code` -32600, `data.code` `refused`, `data.detail.id` the id given), so a client never takes the refusal for the answer to a call of its own. `EngineConnection` hands each handler the request it answers as a second argument, `{ id, name }`.

**Which requests wait (`host.pending`, since 1.1).** A host that carries out host requests for a page it shows (a desktop application's main process, an editor extension's webview) must not take the page's word that the engine asked: any script in the page can call the host's bridge. The operation `host.pending` lists the host requests the engine sent on a connection and that have not been answered, oldest first: `[{ id, name, params, connection, sentAt }]`.

- `{}`: the calling connection's own.
- `{ connection, key }`: the connection with that id, when `key` is the one the engine gave it in `initialize`. A wrong key and an unknown connection are refused alike (`refused`), so the answer says nothing of other connections. A key without a connection is `invalid_input`.

A bridge checks a call from the page so: the page passes the request it answers (`{ id, name, connection }`) and its connection's key; the host asks `host.pending` over its own connection with that connection and key; it carries the call out only when one waiting request has that id and name, with **the params `host.pending` gave, never the page's**, and only once (it keeps the ids it carried out until the engine stops listing them). The page's word on which connection is its own is still the page's: a script that opened a connection of its own can pass that connection and key, but then every request it can show is one the engine really sent, for an operation the engine ran and checked. `host.pending` is never given to an agent (policy `never`); over the served door's HTTP calls it answers for another connection only with that connection's key.

**No program is opened or shown.** Before the engine sends `open` or `reveal`, whichever operation asks for it (`library.open`, `outputs.open`, `outputs.reveal`, `candidates.open`, `candidates.reveal`, `deliveries.export`, `outside.reveal`), it refuses a target that would run something when the system opens it (`refused`, with `data` `{ path, function, kind, name, extension? }`): on macOS a bundle or file such as `.app`, `.command`, `.tool`, `.terminal`, `.workflow`, `.pkg`, a disk image (`.dmg`, `.iso`, `.img`, `.sparseimage`, `.sparsebundle`), a shell script or a Python script (`.py`, which Python Launcher runs); on Windows `.exe`, `.bat`, `.cmd`, `.com`, `.ps1`, `.vbs`, `.js`, `.lnk`, `.msi`, `.scr`, disk images (`.iso`, `.img`, `.vhd`, `.vhdx`), scripts an interpreter registered (`.py`, `.pyw`, `.pl`, `.rb`) and the like; on Linux `.desktop`, `.sh` and the like; Windows programs, installers and shortcuts (`.exe`, `.msi`, `.bat`, `.cmd`, `.com`, `.lnk`, `.scr`, `.pif`, `.msp`) on macOS and Linux too, where Wine or CrossOver runs them; on macOS a Finder alias, whatever its name (its Finder information marks it so, or it holds bookmark data), since the system opens what it points at and the engine cannot follow it as it follows a link; on macOS a file or folder with a per-file Open With binding (the `com.apple.LaunchServices.OpenWith` attribute Finder's "Open with" writes for one file), whatever its type, since the system then opens it in the bound application (Terminal, Python Launcher) and not by its type (kind `bound`); on macOS a file whose Finder information gives it an application's file type (`APPL` and the like), whatever its name; and on macOS and Linux a plain file this account may execute (an execute bit, or an access control entry that allows it), unless its type is a document the system opens in a viewer whatever its bits (`.pdf`, `.docx`, `.csv`, images and the like: a file copied from a FAT drive has every bit set). The name is compared case-insensitively, both as the operation gave it and after every link is followed; on macOS and Linux a colon is part of the name (on Windows what follows it is a stream); on Windows and Linux a name that is only an extension (`.bat`, `.desktop`) is that type, on macOS it is a hidden file of no type. A link that leads nowhere is `not_found`. The rule is `packages/protocol/open-check.ts` (the `open-check` entry; `packages/core/program-files.ts` re-exports the same module, so the engine and a host apply one rule, not two copies); the one place the engine applies it is the catalogue's wrapping of every operation's host (`packages/engine/kernel/open-guard.ts`), which reads the path with this package's `open-check/node`. A person who means to run such a file opens it themselves in the system's file manager; that is not the engine's business.

The `path` in an `open` or `reveal` request is the one the engine checked, every link already followed (so `reveal` of a link shows what it leads to). A host opens exactly that path, never one the page names instead. It must not assume the file is still what was checked: anything that can write in that folder can change it between the check and the opening, more so when a bridge first asks `host.pending`.

**A host checks again, immediately before it opens or reveals.** A host that opens or shows a path in Node (a desktop application's main process, an editor extension) must call `checkBeforeOpening(path)` from `@scholay-workbench/protocol/open-check/node` as the last step before `shell.openPath`, `shell.showItemInFolder`, `revealFileInOS` or the like, with nothing awaited in between, and open only the `path` it answers when `ok`. When it answers `ok: false` (`missing`, or a `reason` of kind `type`, `executable`, `alias` or `bound`), the host opens nothing and answers the host request with an error. The check reads the file again on this machine with the same rule the engine applied, so a file swapped in after the engine's check (a document replaced by a link to a script, a bundle put in a document's place) is refused there too. A host may refuse more, never less. A host that cannot run Node applies `programReason` from `open-check` to what it can read of the path, or the system's own check (on macOS, that the file is not an application or an executable). What is left is the moment between that check and the system's opening, which no user-space check closes.

### A chapter written by the person (`manuscript.write`, since 1.1)

A shell with an editor of its own (the panel in a browser, the desktop application) saves the person's writing of one chapter with `manuscript.write`: `{ projectId, path, version, text, title? }`, where `version` is the digest of the chapter as the editor opened it (`manuscript.chapter`'s or `manuscript.overview`'s `version`) and `text` the whole chapter now. The engine first takes in what the person wrote elsewhere since the last version (a fixed point, as `manuscript.record`), then writes through its journal with a digest-checked write and records one version marked as the person's own writing: `source: manual`, `acceptedVia: hand`, as writing found in the vault is (`acceptedVia: hand`, `source: outside`), never as an accepted proposal. It answers `{ path, changeId, version, written }`: the version the chapter is now, and `written: false` with no record when the text is the chapter's already.

It is refused, and nothing is written, when the chapter is no longer the version the editor started from (`conflict`, `data.detail` `{ path, version }` with the version it is now), when a proposal waits on that chapter (one `proposed`, or one in `conflict`, which can still be accepted; not the record a person's own interrupted write left for review), whichever way its path was spelled (`./`, a doubled or `.` segment, another case where the system ignores case, or a link inside the project: each proposal's path is resolved and compared by the file it names) (`refused`, `data.detail.changes` the proposals' ids), when a job holds the project (`refused`; a job starts only once no version is being written, so a write that passed its check lands before the job begins), while a change is held at the gate (`refused`), and for a path that is not a chapter of the manuscript (`not_found`). A protected path, or one that is not a text file, is refused with `data.detail.reason` (`protected`, `not_text`, `too_large`). A write interrupted after it began is rolled back and leaves no record (`conflict`, `data.detail.outcome` `rolled_back`); if the chapter was changed again while it was being written, recovery leaves it as it is and says so (`conflict`, `outcome` `left_as_is`, with the id of the change kept for review in `changeId`). It is a person's operation: an agent may not call it (policy `never`).

### Events

A notification `event` whose params carry a `type`. Every authorised connection hears every event; the types are stated in `wire.ts` (`EngineEvent`).

| Type | Fields |
| --- | --- |
| `library/changed` | `ids?` |
| `projects/changed` | |
| `project/changed` | `projectId`, `what` (comments, datasets, analyses, citations, guides, deliveries, occasions) |
| `manuscript/changed` | `projectId` |
| `sources/changed` | `assetId` |
| `tasks/changed` | `task` |
| `outputs/changed` | `projectId`, `buildId?` |
| `assistant/changed` | `conversationId`, `jobId?`, `ask?` |
| `assistant/line` | `conversationId`, `line` |
| `assistant/agent` | `agentId` |
| `engine/connected` | `id`, `name` |
| `engine/notice` | `message` |

### Errors

A JSON-RPC error. `code` says where it came from; for an operation, `data.code` says why, and `data.detail` may carry more.

| `code` | Meaning |
| --- | --- |
| -32700 | not JSON |
| -32600 | not a request this door takes |
| -32601 | no such operation or host function |
| -32603 | an error inside the engine (`data.code` = `internal`) |
| -32000 | the operation did not do what it was asked; `data.code` is one of `invalid_input`, `not_found`, `conflict`, `refused`, `cancelled`, `unavailable`, `internal` |
| -32001 | no token, a wrong token, or a call before `initialize` |

`EngineConnection.call` rejects with an `EngineCallError` whose `code` is `data.code` (or `internal`). The message is English; an interface translates it from the same catalogues it translates its own text from.
