// The served door's contract (`scholay serve`): door 1's operations, events and host requests over WebSocket and
// HTTP on the loopback address, opened with a session token from serve.json, and refused to another site.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { Engine } from "../../packages/engine/engine.ts";
import { startServer } from "../../packages/engine/doors/rpc/server.ts";
import { servePath } from "../../packages/engine/doors/served/server.ts";
import { EngineClient } from "../../packages/protocol/socket.ts";
import { connectWebSocket } from "../../packages/protocol/websocket.ts";
import type { ServeLock } from "../../packages/protocol/wire.ts";
import { assertOwnerOnly } from "../helpers.ts";

async function served(options: { idleMs?: number; onIdle?: () => void } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-served-"));
  const dataDir = path.join(root, "data");
  const engine = await Engine.open({ dataDir, autoExtract: false, autoEdition: false });
  const server = await startServer(engine, { dataDir, ...options });
  const door1 = await EngineClient.connect(server.port, server.token, {}, "obsidian");
  return {
    root,
    dataDir,
    engine,
    server,
    door1: door1.client,
    lock: async () => JSON.parse(await fs.readFile(servePath(dataDir), "utf8")) as ServeLock,
    close: async () => {
      door1.client.close();
      await server.close();
      engine.close();
      await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    },
  };
}

/** A plain HTTP request with whatever headers a test wants, Host and Origin included. */
function request(port: number, options: { method?: string; path?: string; headers?: Record<string, string>; body?: string }) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, method: options.method ?? "GET", path: options.path ?? "/", headers: options.headers },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (body += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      },
    );
    req.on("error", reject);
    req.end(options.body);
  });
}

/** Open a WebSocket with the `ws` package, which can set any header; resolves to the socket or the refusal's status. */
function rawSocket(url: string, protocols: string[], headers: Record<string, string> = {}, origin?: string) {
  return new Promise<{ ws?: WebSocket; status?: number }>((resolve) => {
    const ws = new WebSocket(url, protocols, { headers, origin });
    ws.on("open", () => resolve({ ws }));
    ws.on("unexpected-response", (_req, res) => resolve({ status: res.statusCode }));
    ws.on("error", () => resolve({ status: -1 }));
  });
}

test("engine.serve opens the door with a fresh token in serve.json, mode 0600, never in its result", async () => {
  const s = await served();
  try {
    assert.deepEqual(await s.door1.call("engine.serveState"), { listening: false });
    const state = await s.door1.call("engine.serve", {});
    assert.equal(state.listening, true);
    assert.match(state.url, /^http:\/\/127\.0\.0\.1:\d+\/$/);
    assert.equal(state.tokenFile, servePath(s.dataDir));
    const lock = await s.lock();
    assert.equal(lock.port, state.port);
    assert.equal(lock.pid, process.pid);
    assert.match(lock.token, /^[0-9a-f]{64}$/);
    assert.notEqual(lock.token, s.server.token);
    assert.ok(!JSON.stringify(state).includes(lock.token));
    assertOwnerOnly(servePath(s.dataDir));
    assertOwnerOnly(path.join(s.dataDir, "engine.lock"));
    await assert.rejects(s.door1.call("engine.serve", {}), (e: any) => e.code === "refused");
    // An agent is never given the door.
    assert.equal(s.engine.catalogue.get("engine.serve").policy, "never");
    const stopped = await s.door1.call("engine.serveStop");
    assert.deepEqual(stopped, { listening: false });
    await assert.rejects(fs.stat(servePath(s.dataDir)));
    // Door 1 stays.
    assert.equal((await s.door1.call("tags.save", { name: "Kept" })).name, "Kept");
  } finally {
    await s.close();
  }
});

test("over WebSocket: operations by name, the engine's error codes, events, and host requests to the caller", async () => {
  const s = await served();
  try {
    await s.door1.call("engine.serve", {});
    const lock = await s.lock();
    const wsUrl = `ws://127.0.0.1:${lock.port}/rpc`;
    const target = path.join(s.root, "refs.bib");
    const asked: any[] = [];
    // The global WebSocket, as a browser or a webview has it.
    const { client, engine, connection } = await connectWebSocket(wsUrl, {
      token: lock.token,
      name: "panel",
      host: {
        pickSavePath: (p) => {
          asked.push(p);
          return target;
        },
      },
    });
    assert.equal(engine.schema, 3);
    assert.ok(connection);
    const heard: any[] = [];
    client.onEvent((e) => heard.push(e));
    const tag = await client.call("tags.save", { name: "Sites" });
    assert.equal(tag.name, "Sites");
    await assert.rejects(client.call("tags.save", { name: "" }), (e: any) => e.code === "invalid_input");
    await assert.rejects(client.call("no.such"), /no operation/);
    const ops = await client.call("catalogue.describe");
    assert.ok(ops.some((o: any) => o.name === "library.save"));
    // A host function goes back to the client that made the call.
    const { item } = await client.call("library.save", {
      item: { title: "T", authors: "", doi: "", keywords: "", annotation: "", metadata: {} },
    });
    assert.deepEqual(await client.call("library.exportBibtex", { ids: [item.id] }), { path: target, entries: 1 });
    assert.equal(asked[0].defaultName, "library.bib");
    await assert.rejects(s.door1.call("library.exportBibtex", { ids: [item.id] }), /cannot pickSavePath/);
    // A change made through door 1 is heard on the served door.
    await s.door1.call("tags.save", { name: "People" });
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(heard.some((e) => e.type === "library/changed"));
    // The connection is recorded as door 1's are.
    const open = await s.door1.call<any[]>("engine.connections");
    const mine = open.find((c) => c.id === connection);
    assert.equal(mine.name, "panel");
    assert.deepEqual(mine.changes, { "tags.save": 1, "library.save": 1, "library.exportBibtex": 1 });
    // An agent's token is not taken here.
    const raw = await rawSocket(wsUrl, ["scholay-rpc", `scholay-token.${lock.token}`]);
    const answer = new Promise<any>((r) => raw.ws!.once("message", (d) => r(JSON.parse(String(d)))));
    raw.ws!.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { agentToken: "x" } }));
    assert.match((await answer).error.message, /door 1/);
    // Nor an outside agent's list-only initialize; `outside: false` is harmless and taken.
    const outside = new Promise<any>((r) => raw.ws!.once("message", (d) => r(JSON.parse(String(d)))));
    raw.ws!.send(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "initialize", params: { outside: true } }));
    assert.match((await outside).error.message, /door 1/);
    const plainInit = new Promise<any>((r) => raw.ws!.once("message", (d) => r(JSON.parse(String(d)))));
    raw.ws!.send(JSON.stringify({ jsonrpc: "2.0", id: 3, method: "initialize", params: { outside: false, client: { name: "raw" } } }));
    assert.ok((await plainInit).result.connection);
    raw.ws!.close();
    client.close();
  } finally {
    await s.close();
  }
});

test("the WebSocket is refused without the token, from another site, under another host name, and with a token in the address", async () => {
  const s = await served();
  try {
    await s.door1.call("engine.serve", {});
    const lock = await s.lock();
    const url = `ws://127.0.0.1:${lock.port}/rpc`;
    assert.equal((await rawSocket(url, ["scholay-rpc"])).status, 401);
    assert.equal((await rawSocket(url, ["scholay-rpc", "scholay-token.wrong"])).status, 401);
    assert.equal((await rawSocket(url, ["scholay-rpc", `scholay-token.${s.server.token}`])).status, 401);
    await assert.rejects(connectWebSocket(url, { token: "0".repeat(64) }));
    // Another site, with the right token: refused by its Origin.
    assert.equal((await rawSocket(url, ["scholay-rpc", `scholay-token.${lock.token}`], {}, "https://evil.example")).status, 403);
    // DNS rebinding: the right port under another name.
    assert.equal((await rawSocket(url, ["scholay-rpc"], { Host: `evil.example:${lock.port}`, Authorization: `Bearer ${lock.token}` })).status, 403);
    assert.equal((await rawSocket(`${url}?token=${lock.token}`, ["scholay-rpc"])).status, 404);
    // The door's own origin, and the header instead of the subprotocol, are taken.
    const own = await rawSocket(url, ["scholay-rpc"], { Authorization: `Bearer ${lock.token}` }, `http://localhost:${lock.port}`);
    assert.ok(own.ws);
    own.ws!.close();
  } finally {
    await s.close();
  }
});

test("over HTTP: one call per request with the token in a header; no initialize, no token in the address", async () => {
  const s = await served();
  try {
    await s.door1.call("engine.serve", {});
    const lock = await s.lock();
    const call = (body: unknown, headers: Record<string, string> = {}) =>
      request(lock.port, {
        method: "POST",
        path: "/rpc",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${lock.token}`, ...headers },
        body: JSON.stringify(body),
      });
    const ok = await call({ jsonrpc: "2.0", id: 7, method: "tags.save", params: { name: "Sites" } });
    assert.equal(ok.status, 200);
    assert.equal(JSON.parse(ok.body).result.name, "Sites");
    assert.equal(ok.headers["cache-control"], "no-store");
    const bad = JSON.parse((await call({ jsonrpc: "2.0", id: 8, method: "tags.save", params: { name: "" } })).body);
    assert.equal(bad.error.data.code, "invalid_input");
    const init = JSON.parse((await call({ jsonrpc: "2.0", id: 9, method: "initialize", params: {} })).body);
    assert.equal(init.error.code, -32600);
    // A host function cannot be answered over HTTP.
    const { result } = JSON.parse((await call({ jsonrpc: "2.0", id: 10, method: "library.save", params: { item: { title: "T", authors: "", doi: "", keywords: "", annotation: "", metadata: {} } } })).body);
    const pick = JSON.parse((await call({ jsonrpc: "2.0", id: 11, method: "library.exportBibtex", params: { ids: [result.item.id] } })).body);
    assert.match(pick.error.message, /cannot pickSavePath/);
    assert.equal((await call({ jsonrpc: "2.0", id: 1, method: "tags.list" }, { Authorization: "Bearer wrong" })).status, 401);
    // The subprotocol carries the token on a WebSocket upgrade only, not on an HTTP call.
    assert.equal((await call({ jsonrpc: "2.0", id: 1, method: "tags.list" }, { Authorization: "", "Sec-WebSocket-Protocol": `scholay-rpc, scholay-token.${lock.token}` })).status, 401);
    assert.equal((await call({ jsonrpc: "2.0", id: 1, method: "tags.list" }, { Authorization: "" })).status, 401);
    assert.equal((await call({ jsonrpc: "2.0", id: 1, method: "tags.list" }, { Origin: "https://evil.example" })).status, 403);
    assert.equal((await call({ jsonrpc: "2.0", id: 1, method: "tags.list" }, { Host: "evil.example" })).status, 403);
    assert.equal((await call([{ jsonrpc: "2.0", id: 1, method: "tags.list" }])).status, 400);
    assert.equal((await call({ jsonrpc: "2.0", id: 1, method: "tags.list" }, { "Content-Type": "text/plain" })).status, 415);
    const query = await request(lock.port, { method: "POST", path: `/rpc?token=${lock.token}`, headers: { "Content-Type": "application/json" }, body: "{}" });
    assert.equal(query.status, 400);
    // The calls are recorded under one connection named http.
    const open = await s.door1.call<any[]>("engine.connections");
    const httpRecord = open.find((c) => c.name === "http");
    assert.deepEqual(httpRecord.changes, { "tags.save": 1, "library.save": 1 });
  } finally {
    await s.close();
  }
});

test("a folder of static files is served behind the same token; the cookie a browser keeps holds a page key that opens the files only", async () => {
  const s = await served();
  try {
    const panel = path.join(s.root, "panel");
    await fs.mkdir(path.join(panel, "assets"), { recursive: true });
    await fs.writeFile(path.join(panel, "index.html"), "<!doctype html><p>panel</p>");
    await fs.writeFile(path.join(panel, "assets", "app.js"), "export {}");
    await fs.writeFile(path.join(panel, ".hidden"), "no");
    await fs.writeFile(path.join(s.root, "outside.txt"), "no");
    await fs.symlink(path.join(s.root, "outside.txt"), path.join(panel, "link.txt"));
    await assert.rejects(s.door1.call("engine.serve", { staticDir: path.join(s.root, "none") }), (e: any) => e.code === "invalid_input");
    assert.deepEqual(await s.door1.call("engine.serveState"), { listening: false });
    const state = await s.door1.call("engine.serve", { staticDir: panel });
    assert.equal(state.staticDir, await fs.realpath(panel));
    const lock = await s.lock();
    const get = (p: string, headers: Record<string, string> = {}) => request(lock.port, { path: p, headers });
    const bearer = { Authorization: `Bearer ${lock.token}` };

    const asked = await get("/", { "Accept-Language": "zh-CN,zh;q=0.9" });
    assert.equal(asked.status, 401);
    assert.match(asked.body, /<form method="post" action="\/session"/);
    assert.match(asked.body, /lang="zh"/);
    assert.equal(asked.body.includes(lock.token), false);
    // The sign-in page leaves the token in session storage, which is per origin, for the panel to give.
    assert.match(asked.body, /sessionStorage\.setItem\('scholay\.sessionToken'/);
    const page = await get("/", bearer);
    assert.equal(page.status, 200);
    assert.equal(page.headers["content-type"], "text/html; charset=utf-8");
    assert.match(page.body, /panel/);
    assert.equal((await get("/assets/app.js", bearer)).headers["content-type"], "text/javascript; charset=utf-8");
    assert.equal((await get("/.hidden", bearer)).status, 404);
    assert.equal((await get("/%2e%2e/outside.txt", bearer)).status, 404);
    assert.equal((await get("/link.txt", bearer)).status, 404);
    assert.equal((await get("/", { ...bearer, Host: `evil.example:${lock.port}` })).status, 403);

    const form = (token: string) =>
      request(lock.port, { method: "POST", path: "/session", headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: `http://127.0.0.1:${lock.port}` }, body: `token=${token}` });
    assert.equal((await form("wrong")).status, 401);
    const given = await form(lock.token);
    assert.equal(given.status, 303);
    const cookie = String(given.headers["set-cookie"]?.[0]);
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Strict/);
    const pair = cookie.split(";")[0];
    // A browser sends a cookie for 127.0.0.1 to every port there, so it never holds the token.
    assert.equal(cookie.includes(lock.token), false);
    const pageKey = pair.split("=")[1];
    assert.match(pageKey, /^[0-9a-f]{64}$/);
    assert.equal((await get("/", { Cookie: pair })).status, 200);
    assert.equal((await get("/assets/app.js", { Cookie: pair })).status, 200);
    // The page key opens neither the WebSocket nor POST /rpc, nor is it taken as the token.
    const own = `http://127.0.0.1:${lock.port}`;
    assert.equal((await rawSocket(`ws://127.0.0.1:${lock.port}/rpc`, ["scholay-rpc"], { Cookie: pair }, own)).status, 401);
    assert.equal((await rawSocket(`ws://127.0.0.1:${lock.port}/rpc`, ["scholay-rpc", `scholay-token.${pageKey}`], {}, own)).status, 401);
    const rpcWithKey = (headers: Record<string, string>) =>
      request(lock.port, { method: "POST", path: "/rpc", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tags.list" }) });
    assert.equal((await rpcWithKey({ Cookie: pair })).status, 401);
    assert.equal((await rpcWithKey({ Authorization: `Bearer ${pageKey}` })).status, 401);
    // The page a door served opens its WebSocket with the token it was given, from session storage.
    const ws = await rawSocket(`ws://127.0.0.1:${lock.port}/rpc`, ["scholay-rpc", `scholay-token.${lock.token}`], { Cookie: pair }, own);
    assert.ok(ws.ws);
    ws.ws!.close();
    // A JSON sign-in gets a page key of its own; keys end with the door.
    const json = await request(lock.port, { method: "POST", path: "/session", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token: lock.token }) });
    assert.equal(json.status, 204);
    const second = String(json.headers["set-cookie"]?.[0]).split(";")[0];
    assert.notEqual(second, pair);
    assert.equal((await get("/", { Cookie: second })).status, 200);
    // A browser's own form post, with the headers Chromium sends: the sign-in page's referrer policy keeps the
    // origin, so the post carries it (under no-referrer Chromium sends `Origin: null`, which stays refused).
    assert.equal(asked.headers["referrer-policy"], "same-origin");
    const browserForm = (origin: string, site: string) =>
      request(lock.port, {
        method: "POST",
        path: "/session",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Origin: origin,
          Referer: `${own}/`,
          "Sec-Fetch-Site": site,
          "Sec-Fetch-Mode": "navigate",
          "Sec-Fetch-Dest": "document",
          "Sec-Fetch-User": "?1",
        },
        body: `token=${lock.token}`,
      });
    const chromium = await browserForm(own, "same-origin");
    assert.equal(chromium.status, 303);
    assert.match(String(chromium.headers["set-cookie"]?.[0]), /^scholay_serve_\d+=[0-9a-f]{64};/);
    assert.equal((await browserForm("null", "same-origin")).status, 403);
    assert.equal((await browserForm("null", "cross-site")).status, 403);
    assert.equal((await browserForm("https://evil.example", "cross-site")).status, 403);
    // Another site's form cannot set it.
    const cross = await request(lock.port, { method: "POST", path: "/session", headers: { "Content-Type": "application/x-www-form-urlencoded", Origin: "https://evil.example" }, body: `token=${lock.token}` });
    assert.equal(cross.status, 403);
    // A refusal a person may see is in the language the browser asks for.
    const zh = await get("/", { "Accept-Language": "zh-CN", Host: `evil.example:${lock.port}` });
    assert.equal(zh.status, 403);
    assert.match(zh.body, /回环地址/);
    // The door's keys end when it closes: a new door does not take the old page key.
    await s.door1.call("engine.serveStop");
    await s.door1.call("engine.serve", { staticDir: panel });
    const again = await s.lock();
    const renamed = `scholay_serve_${again.port}=${pageKey}`;
    assert.equal((await request(again.port, { path: "/", headers: { Cookie: renamed } })).status, 401);
  } finally {
    await s.close();
  }
});

test("while the door listens the engine does not stop when idle; the option opens it with door 1 and closing removes serve.json", async () => {
  let idle = 0;
  const s = await served({ idleMs: 40, onIdle: () => idle++ });
  try {
    await s.door1.call("engine.serve", {});
    s.door1.close();
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(idle, 0);
    await s.engine.served!.stop();
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(idle, 1);
  } finally {
    await s.close();
  }

  const root = await fs.mkdtemp(path.join(os.tmpdir(), "scholay-served-"));
  const dataDir = path.join(root, "data");
  const engine = await Engine.open({ dataDir, autoExtract: false, autoEdition: false });
  const server = await startServer(engine, { dataDir, serve: {} });
  try {
    assert.equal(server.served().listening, true);
    const lock = JSON.parse(await fs.readFile(servePath(dataDir), "utf8")) as ServeLock;
    const { client } = await connectWebSocket(`ws://127.0.0.1:${lock.port}/rpc`, { token: lock.token });
    assert.equal((await client.call("tags.save", { name: "A" })).name, "A");
    const closed = new Promise<void>((r) => client.onClose(r));
    await server.close();
    await closed;
    await assert.rejects(fs.stat(servePath(dataDir)));
    await assert.rejects(client.call("tags.list"), (e: any) => e.code === "unavailable");
  } finally {
    engine.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test("an origin the door was told to take reaches the WebSocket and POST /rpc (CORS); one it was not told is refused", async () => {
  const s = await served();
  try {
    const webview = "vscode-webview://abc123";
    await s.door1.call("engine.serve", { origins: [webview] });
    const lock = await s.lock();
    const url = `ws://127.0.0.1:${lock.port}/rpc`;
    const taken = await rawSocket(url, ["scholay-rpc", `scholay-token.${lock.token}`], {}, webview);
    assert.ok(taken.ws);
    taken.ws!.close();
    assert.equal((await rawSocket(url, ["scholay-rpc", `scholay-token.${lock.token}`], {}, "vscode-webview://other")).status, 403);
    // The preflight a webview's fetch sends first, then the call.
    const pre = await request(lock.port, {
      method: "OPTIONS",
      path: "/rpc",
      headers: { Origin: webview, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization, content-type" },
    });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers["access-control-allow-origin"], webview);
    assert.match(String(pre.headers["access-control-allow-headers"]), /Authorization/);
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tags.save", params: { name: "W" } });
    const post = await request(lock.port, { method: "POST", path: "/rpc", headers: { Origin: webview, "Content-Type": "application/json", Authorization: `Bearer ${lock.token}` }, body });
    assert.equal(post.status, 200);
    assert.equal(post.headers["access-control-allow-origin"], webview);
    assert.equal(JSON.parse(post.body).result.name, "W");
    const other = await request(lock.port, { method: "OPTIONS", path: "/rpc", headers: { Origin: "vscode-webview://other" } });
    assert.equal(other.status, 403);
    assert.equal(other.headers["access-control-allow-origin"], undefined);
    // The door's own pages need no CORS and get none.
    const ownPre = await request(lock.port, { method: "OPTIONS", path: "/rpc", headers: { Origin: `http://127.0.0.1:${lock.port}` } });
    assert.equal(ownPre.status, 405);
    await assert.rejects(s.door1.call("engine.serveStop").then(() => s.door1.call("engine.serve", { origins: ["vscode-webview://x/path"] })), (e: any) => e.code === "invalid_input");
  } finally {
    await s.close();
  }
});

test("engine.serveStop called over the served door answers its caller before the connection ends", async () => {
  const s = await served();
  try {
    await s.door1.call("engine.serve", {});
    const lock = await s.lock();
    const { client } = await connectWebSocket(`ws://127.0.0.1:${lock.port}/rpc`, { token: lock.token });
    const ended = new Promise<void>((r) => client.onClose(r));
    assert.deepEqual(await client.call("engine.serveStop"), { listening: false });
    await ended;
    await assert.rejects(fs.stat(servePath(s.dataDir)));
    assert.deepEqual(await s.door1.call("engine.serveState"), { listening: false });
  } finally {
    await s.close();
  }
});

test("the served door does not serve the data folder, the library or a project's folder as static files", async () => {
  const s = await served();
  try {
    const project = await s.door1.call("projects.create", { name: "Static", folder: path.join(s.root, "Static") });
    const root = project.root ?? project.project?.root;
    assert.ok(root);
    for (const dir of [s.dataDir, path.join(s.dataDir, "Library"), root, path.join(root, "manuscript"), s.root])
      await assert.rejects(s.door1.call("engine.serve", { staticDir: dir }), (e: any) => e.code === "refused", dir);
    assert.deepEqual(await s.door1.call("engine.serveState"), { listening: false });
    const panel = path.join(s.root, "panel");
    await fs.mkdir(panel);
    assert.equal((await s.door1.call("engine.serve", { staticDir: panel })).listening, true);
  } finally {
    await s.close();
  }
});

test("engine.stop counts a WebSocket on the served door as another client, and the HTTP calls as none", async () => {
  const s = await served();
  try {
    const stops: string[] = [];
    s.engine.requestStop = (why) => stops.push(why);
    await s.door1.call("engine.serve", {});
    const lock = await s.lock();
    const r = await request(lock.port, {
      method: "POST",
      path: "/rpc",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${lock.token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "projects.list" }),
    });
    assert.equal(r.status, 200);
    // The HTTP calls' record stays open while the door listens, but no client there holds a connection.
    assert.ok((await s.door1.call<any[]>("engine.connections")).some((c) => c.name === "http" && !c.closedAt && !("held" in c)));
    assert.deepEqual(await s.door1.call("engine.stop", {}), { stopping: true });
    assert.deepEqual(stops, ["engine.stop"]);
    // A WebSocket is a client that would lose its engine: without a way to ask, stopping is refused.
    const ws = await connectWebSocket(`ws://127.0.0.1:${lock.port}/rpc`, { token: lock.token, name: "panel" });
    try {
      await assert.rejects(s.door1.call("engine.stop", {}), /person's confirmation/);
      assert.deepEqual(stops, ["engine.stop"]);
    } finally {
      ws.client.close();
    }
  } finally {
    await s.close();
  }
});
