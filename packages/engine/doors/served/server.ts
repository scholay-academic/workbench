/**
 * The served door (`scholay serve`): HTTP and WebSocket on the loopback address, beside door 1, for a shell in a
 * browser or a webview and for a script. It is a door of the one engine for the data folder, not a second engine:
 * every message goes to door 1's dispatcher, so the operations, events and host requests are door 1's.
 *
 * Opened with a session token: random for each start, written to `serve.json` in the data folder with mode 0600,
 * presented in the `Authorization` header or as the WebSocket subprotocol `scholay-token.<token>`. Never in an
 * address, and never in a cookie: a browser sends a cookie for 127.0.0.1 to every server on that address, whatever
 * its port. The cookie the door sets when the token is posted to `/session` holds a page key of its own, which
 * opens the static files and nothing else. A request from another site is refused by its Origin, and one that
 * reached the port under another name (DNS rebinding) by its Host.
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { Duplex } from "node:stream";
import { WebSocketServer, type WebSocket } from "ws";
import { resolveLocale, tr, translate } from "../../../core/i18n.ts";
import {
  rpcCodes,
  servedSubprotocol,
  tokenSubprotocolPrefix,
  type RpcMessage,
  type RpcRequest,
  type RpcResponse,
  type ServeLock,
} from "../../../protocol/wire.ts";
import type { Link } from "../rpc/server.ts";
import { OperationError } from "../../errors.ts";
import { writePrivateFileSync } from "../../kernel/platform.ts";

export const servePath = (dataDir: string) => path.join(dataDir, "serve.json");

/** The largest message or request body the door reads. */
const maxBytes = 32 * 1024 * 1024;
/** The page keys kept at once; the oldest goes first. */
const keptPageKeys = 32;
/** Where the door's sign-in page leaves the token for the panel it serves: session storage, which is per origin. */
export const pageTokenKey = "scholay.sessionToken";

export type ServedOptions = {
  /** The port to listen on; a free one when left out. */
  port?: number;
  /** A folder of static files (a built panel) served at `/`, behind the same token. */
  staticDir?: string | null;
  /** Origins besides the door's own that may call it, e.g. a webview's (`vscode-webview://...`). */
  origins?: string[];
};

type Accepted = { receive(m: RpcMessage): void; notJson(): void; gone(): void };

const types: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".wasm": "application/wasm",
};

function same(given: string, expected: string) {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function cookies(header: string | undefined) {
  const out: Record<string, string> = {};
  for (const part of (header ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0) out[part.slice(0, at).trim()] = part.slice(at + 1).trim();
  }
  return out;
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

export async function startServed(o: ServedOptions & {
  dataDir: string;
  accept: (link: Link, door: "served") => Accepted;
  httpCall: (req: RpcRequest) => Promise<RpcResponse>;
}) {
  const token = randomBytes(32).toString("hex");
  /** The keys in the cookies the door set. Each opens the static files only; all end when the door closes. */
  const pageKeys = new Set<string>();
  let staticRoot: string | null = null;
  if (o.staticDir) {
    try {
      staticRoot = fs.realpathSync.native(path.resolve(o.staticDir));
    } catch {
      staticRoot = null;
    }
    if (!staticRoot || !fs.statSync(staticRoot).isDirectory())
      throw new OperationError("invalid_input", tr("The folder of static files does not exist"));
  }
  const extraOrigins = (o.origins ?? []).map((x) => x.trim().replace(/\/+$/, "")).filter(Boolean);
  let port = 0;
  const cookieName = () => `scholay_serve_${port}`;

  /** Refuse another site (Origin) and a request that reached the port under another name (Host). */
  function siteProblem(req: http.IncomingMessage): string | null {
    const names = [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`];
    const host = (req.headers.host ?? "").toLowerCase();
    if (!names.includes(host)) return tr("This door answers only at the loopback address");
    const origin = req.headers.origin;
    if (origin === undefined) return null;
    const own = names.map((n) => `http://${n}`);
    if (own.includes(origin.toLowerCase()) || extraOrigins.includes(origin)) return null;
    return tr("Requests from another site are refused");
  }
  /** An origin the door was told to take, which reaches `POST /rpc` across origins (CORS). */
  const crossOrigin = (req: http.IncomingMessage) => {
    const origin = req.headers.origin;
    return origin !== undefined && extraOrigins.includes(origin) ? origin : null;
  };

  /** The token, from the header or, for a WebSocket only, the offered subprotocols. A cookie never carries it. */
  function tokenOf(req: http.IncomingMessage, upgrade: boolean): string | null {
    const auth = req.headers.authorization;
    if (auth?.startsWith("Bearer ")) return auth.slice(7).trim();
    if (upgrade) {
      const offered = String(req.headers["sec-websocket-protocol"] ?? "")
        .split(",")
        .map((x) => x.trim());
      const t = offered.find((x) => x.startsWith(tokenSubprotocolPrefix));
      if (t) return t.slice(tokenSubprotocolPrefix.length);
    }
    return null;
  }
  const authorised = (req: http.IncomingMessage, upgrade = false) => {
    const t = tokenOf(req, upgrade);
    return t !== null && same(t, token);
  };
  /** A page key from the door's cookie: it opens the static files only. */
  const pageOpen = (req: http.IncomingMessage) => {
    const key = cookies(req.headers.cookie)[cookieName()];
    return key !== undefined && [...pageKeys].some((k) => same(key, k));
  };
  function newPageKey() {
    const key = randomBytes(32).toString("hex");
    pageKeys.add(key);
    while (pageKeys.size > keptPageKeys) pageKeys.delete(pageKeys.values().next().value!);
    return key;
  }

  /** The language a browser asks for, for the texts a person may see. */
  const localeOf = (req: http.IncomingMessage) =>
    resolveLocale(
      "system",
      String(req.headers["accept-language"] ?? "")
        .split(",")
        .map((x) => x.split(";")[0].trim())
        .filter(Boolean),
    );

  const common = (res: http.ServerResponse) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    // Not no-referrer: under it Chromium posts the sign-in form with `Origin: null`, which the Origin check refuses.
    // same-origin keeps the origin (and a path, which never holds the token) for the door's own requests and sends
    // nothing to another site. "null" stays refused: a sandboxed frame or a file: page sends it too.
    res.setHeader("Referrer-Policy", "same-origin");
    res.setHeader("Content-Security-Policy", `frame-ancestors 'self'${extraOrigins.map((x) => " " + x).join("")}`);
  };
  /** A refusal in plain text, in the language the request asks for. */
  const plain = (req: http.IncomingMessage, res: http.ServerResponse, status: number, text: string) => {
    res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" });
    res.end(translate(localeOf(req), text) + "\n");
  };
  const json = (res: http.ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(body));
  };

  function readBody(req: http.IncomingMessage): Promise<string | null> {
    return new Promise((resolve, reject) => {
      const parts: Buffer[] = [];
      let size = 0;
      req.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxBytes) {
          resolve(null);
          req.destroy();
          return;
        }
        parts.push(chunk);
      });
      req.on("end", () => resolve(Buffer.concat(parts).toString("utf8")));
      req.on("error", reject);
    });
  }

  /** The page a browser is shown before it gives the token: one field, posted to /session. */
  function signIn(req: http.IncomingMessage, res: http.ServerResponse, wrong = false) {
    const locale = localeOf(req);
    const say = (text: string) => escapeHtml(translate(locale, text));
    const page = `<!doctype html>
<html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Scholay Workbench</title>
<style>body{font:15px system-ui,sans-serif;max-width:32em;margin:4em auto;padding:0 1em}input{width:100%;font:inherit;padding:.4em;box-sizing:border-box}button{margin-top:.8em;font:inherit;padding:.3em 1em}</style>
</head><body>
<h1>Scholay Workbench</h1>
<p>${say(tr("Give the session token from serve.json in Scholay's data folder."))}</p>
${wrong ? `<p role="alert">${say(tr("That is not the session token."))}</p>` : ""}
<form method="post" action="/session" onsubmit="try{sessionStorage.setItem('${pageTokenKey}',this.token.value.trim())}catch(e){}"><input name="token" type="password" autocomplete="off" autofocus required>
<button type="submit">${say(tr("Open"))}</button></form>
</body></html>`;
    res.writeHead(401, { "Content-Type": "text/html; charset=utf-8" });
    res.end(page);
  }

  function serveFile(req: http.IncomingMessage, res: http.ServerResponse, pathname: string) {
    if (!staticRoot) return plain(req, res, 404, tr("Not found"));
    let rel: string;
    try {
      rel = decodeURIComponent(pathname);
    } catch {
      return plain(req, res, 400, tr("Bad path"));
    }
    const segments = rel.split("/").filter(Boolean);
    if (segments.some((s) => s.startsWith(".") || s.includes("\\") || s.includes("\0"))) return plain(req, res, 404, tr("Not found"));
    let file = path.join(staticRoot, ...segments);
    try {
      if (fs.statSync(file).isDirectory()) file = path.join(file, "index.html");
      const real = fs.realpathSync.native(file);
      if (real !== staticRoot && !real.startsWith(staticRoot + path.sep)) return plain(req, res, 404, tr("Not found"));
      const stat = fs.statSync(real);
      if (!stat.isFile()) return plain(req, res, 404, tr("Not found"));
      res.writeHead(200, {
        "Content-Type": types[path.extname(real).toLowerCase()] ?? "application/octet-stream",
        "Content-Length": stat.size,
      });
      if (req.method === "HEAD") return res.end();
      fs.createReadStream(real).pipe(res);
    } catch {
      plain(req, res, 404, tr("Not found"));
    }
  }

  async function onRequest(req: http.IncomingMessage, res: http.ServerResponse) {
    common(res);
    const problem = siteProblem(req);
    if (problem) return plain(req, res, 403, problem);
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    // A token never goes in an address: the calls take none there.
    if (url.search && (url.pathname === "/rpc" || url.pathname === "/session"))
      return plain(req, res, 400, tr("This door takes nothing in the address; give the token in a header"));

    const other = url.pathname === "/rpc" ? crossOrigin(req) : null;
    if (other) {
      res.setHeader("Access-Control-Allow-Origin", other);
      res.setHeader("Vary", "Origin");
    }
    if (url.pathname === "/rpc" && req.method === "OPTIONS") {
      if (!other) return plain(req, res, 405, tr("Not allowed"));
      res.writeHead(204, {
        "Access-Control-Allow-Methods": "POST",
        "Access-Control-Allow-Headers": "Authorization, Content-Type",
        "Access-Control-Max-Age": "600",
      });
      return res.end();
    }

    if (url.pathname === "/session" && req.method === "POST") {
      const body = await readBody(req);
      if (body === null) return plain(req, res, 413, tr("Too large"));
      const form = (req.headers["content-type"] ?? "").startsWith("application/x-www-form-urlencoded");
      let given = "";
      try {
        given = form ? (new URLSearchParams(body).get("token") ?? "") : String(JSON.parse(body)?.token ?? "");
      } catch {
        return plain(req, res, 400, tr("Not JSON"));
      }
      if (!same(given.trim(), token)) return form ? signIn(req, res, true) : plain(req, res, 401, tr("That is not the session token."));
      // The cookie holds a page key, not the token: a browser sends it to every server at 127.0.0.1.
      res.setHeader("Set-Cookie", `${cookieName()}=${newPageKey()}; HttpOnly; SameSite=Strict; Path=/`);
      if (form) {
        res.writeHead(303, { Location: "/" });
        return res.end();
      }
      res.writeHead(204);
      return res.end();
    }

    if (url.pathname === "/rpc" && req.method === "POST") {
      if (!authorised(req)) return plain(req, res, 401, tr("Give the session token"));
      if (!(req.headers["content-type"] ?? "").startsWith("application/json"))
        return plain(req, res, 415, tr("Send application/json"));
      const body = await readBody(req);
      if (body === null) return plain(req, res, 413, tr("Too large"));
      let m: any;
      try {
        m = JSON.parse(body);
      } catch {
        return json(res, 400, { jsonrpc: "2.0", id: null, error: { code: rpcCodes.parse, message: "Not JSON" } });
      }
      if (!m || typeof m !== "object" || Array.isArray(m) || m.jsonrpc !== "2.0" || typeof m.method !== "string")
        return json(res, 400, { jsonrpc: "2.0", id: m?.id ?? null, error: { code: rpcCodes.invalidRequest, message: "One JSON-RPC request per call" } });
      if (!("id" in m)) {
        res.writeHead(204);
        return res.end();
      }
      return json(res, 200, await o.httpCall(m as RpcRequest));
    }

    if (req.method === "GET" || req.method === "HEAD") {
      if (!staticRoot) return plain(req, res, 404, tr("Not found"));
      if (!authorised(req) && !pageOpen(req)) return signIn(req, res);
      return serveFile(req, res, url.pathname);
    }
    plain(req, res, 405, tr("Not allowed"));
  }

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: maxBytes,
    handleProtocols: (offered) => (offered.has(servedSubprotocol) ? servedSubprotocol : false),
  });
  const sockets = new Set<WebSocket>();

  function refuseUpgrade(req: http.IncomingMessage, socket: Duplex, status: number, text: string) {
    const body = Buffer.from(translate(localeOf(req), text) + "\n");
    socket.write(
      `HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n`,
    );
    socket.write(body);
    socket.destroy();
  }

  function onUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer) {
    const problem = siteProblem(req);
    if (problem) return refuseUpgrade(req, socket, 403, problem);
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== "/rpc" || url.search) return refuseUpgrade(req, socket, 404, tr("Not found"));
    // The page key does not open it: only the token, in a header or a subprotocol.
    if (!authorised(req, true)) return refuseUpgrade(req, socket, 401, tr("Give the session token"));
    wss.handleUpgrade(req, socket, head, (ws) => {
      sockets.add(ws);
      const a = o.accept(
        {
          send: (m) => {
            if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m));
          },
          close: () => ws.terminate(),
        },
        "served",
      );
      ws.on("message", (data, binary) => {
        if (binary) return a.notJson();
        let m: RpcMessage;
        try {
          m = JSON.parse(data.toString("utf8"));
        } catch {
          return a.notJson();
        }
        a.receive(m);
      });
      const gone = () => {
        sockets.delete(ws);
        a.gone();
      };
      ws.on("close", gone);
      ws.on("error", gone);
    });
  }

  const server = http.createServer((req, res) => {
    onRequest(req, res).catch((e) => {
      if (!res.headersSent) plain(req, res, 500, e instanceof Error ? e.message : String(e));
      else res.destroy();
    });
  });
  server.on("upgrade", onUpgrade);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(o.port ?? 0, "127.0.0.1", () => resolve());
  });
  port = (server.address() as { port: number }).port;
  const url = `http://127.0.0.1:${port}/`;
  const lock: ServeLock = { pid: process.pid, port, url, token, startedAt: Date.now() };
  const file = servePath(o.dataDir);
  let closing: Promise<void> | null = null;
  fs.rmSync(file, { force: true });
  writePrivateFileSync(file, JSON.stringify(lock), { exclusive: true });

  return {
    port,
    url,
    token,
    state: () => ({ url, port, tokenFile: file, staticDir: staticRoot, origins: extraOrigins }),
    /**
     * Stop taking connections and remove serve.json at once; the promise is kept until every connection ended.
     * With `answerFirst`, the WebSockets are closed after what is already queued on them, so a call that closed
     * the door still gets its answer; otherwise they end now.
     */
    close(o: { answerFirst?: boolean } = {}) {
      if (closing) return closing;
      pageKeys.clear();
      try {
        const now = JSON.parse(fs.readFileSync(file, "utf8")) as ServeLock;
        if (now.pid === process.pid && now.token === token) fs.rmSync(file, { force: true });
      } catch {
        // Already gone.
      }
      const stopped = new Promise<void>((r) => server.close(() => r()));
      server.closeAllConnections();
      const end = () => {
        for (const ws of sockets) ws.close(1001);
        setTimeout(() => {
          for (const ws of sockets) ws.terminate();
        }, 1000).unref();
      };
      if (o.answerFirst) setImmediate(end);
      else for (const ws of sockets) ws.terminate();
      closing = stopped.then(() => wss.close());
      return closing;
    },
  };
}
