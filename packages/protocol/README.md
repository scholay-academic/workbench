# @scholay-workbench/protocol

What a shell needs to talk to Scholay Workbench's engine: the wire format, and a client that calls operations by name, hears events and answers the engine's host requests. A shell holds no rule; everything it does is a call to one of the engine's named operations.

## Entries

| Import | What | Runs in |
| --- | --- | --- |
| `@scholay-workbench/protocol` | the wire types and codes, and the transport-agnostic client (`EngineConnection`, `EngineCallError`, `Transport`, `HostHandlers`) | anywhere |
| `@scholay-workbench/protocol/websocket` | `connectWebSocket`, the served door's transport | a browser, a webview, Node 22 or later (the global `WebSocket`) |
| `@scholay-workbench/protocol/socket` | `EngineClient.connect`, door 1's transport | Node |
| `@scholay-workbench/protocol/wire` | the wire types and codes alone | anywhere |

Nothing in the core or the WebSocket entry imports Node. The package is built with `npm run build` in this folder (TypeScript to `dist/`, with declarations). It is not published yet; inside this repository the sources are imported directly.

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

## Doors

The engine is one process per data folder. A shell reaches it through one of two doors; both carry the same messages to the same dispatcher.

**Door 1, the socket.** A TCP listener on `127.0.0.1`, one JSON-RPC message per line (`\n`). The engine writes `engine.lock` in the data folder (mode 0600) while it runs: `{ pid, port, token, version, protocol, startedAt }`. The client gives `token` in `initialize`. The Obsidian plugin connects here, and so does the tool shim an agent starts (with its own agent token, which this package does not use).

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

`host` lists the host functions this client answers. The result is `{ engine, protocol, host, connection }`: what the engine says of itself (`engine.info`), the version of the protocol it speaks, the host functions it took, and the id it recorded this connection under. Every connection that opens is recorded (`engine.connections`) with the name it gave, and the other clients hear of it (`engine/connected`).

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
