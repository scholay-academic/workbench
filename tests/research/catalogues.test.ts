// The online catalogues, the research sign-in and a record by DOI. The services here are stand-ins on this
// computer: they show that the client sends what it should and nothing more, and reads what comes back. Whether
// Scholay's own service answers as its earlier client expected is not shown by these tests.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { engineFixture } from "../helpers.ts";

type Seen = { method: string; url: string; authorization?: string; accept?: string; body: string };

async function standIn() {
  const seen: Seen[] = [];
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    seen.push({ method: req.method!, url: req.url!, authorization: req.headers.authorization, accept: req.headers.accept, body });
    const json = (status: number, value: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (req.url === "/api/user/login") return JSON.parse(body).password === "right" ? json(200, { data: { token: "token-1" } }) : json(401, { message: "wrong password" });
    if (req.url!.startsWith("/datacite/dois"))
      return json(200, { data: [{ id: "10.5555/dataset.1", attributes: { titles: [{ title: "Household survey" }], creators: [{ name: "Lee, A." }], publicationYear: 2020, publisher: { name: "Zenodo" }, descriptions: [{ description: "A survey." }] } }], meta: { total: 1 } });
    if (req.url!.startsWith("/doi/10.1234/missing")) return json(404, {});
    if (req.url!.startsWith("/doi/"))
      return json(200, {
        type: "article-journal",
        title: "Stilt <i>Houses</i> of the Mekong",
        author: [{ family: "Lee", given: "Ann" }, { literal: "Survey Team" }],
        issued: { "date-parts": [[2020, 5]] },
        "container-title": "Journal of Houses",
        volume: "4",
        issue: "2",
        page: "12-20",
        publisher: "Press",
      });
    if (req.headers.authorization !== "Bearer token-1") return json(403, { code: 4031, message: "in-site only" });
    if (req.url === "/api/public/papers/search") return json(200, { code: 200, data: { items: [{ id: "p1", title: "A paper" }] } });
    if (req.url === "/api/public/journals/search") return json(200, { code: 200, data: { rows: [{ unified: { id: 7, canonical_name: "Journal of Houses" } }] } });
    return json(404, {});
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  process.env.SCHOLAY_RESEARCH_BASE = `${base}/api`;
  process.env.SCHOLAY_DATACITE_BASE = `${base}/datacite`;
  process.env.SCHOLAY_DOI_BASE = `${base}/doi`;
  return {
    seen,
    close: () => {
      for (const k of ["SCHOLAY_RESEARCH_BASE", "SCHOLAY_DATACITE_BASE", "SCHOLAY_DOI_BASE"]) delete process.env[k];
      server.closeAllConnections();
      server.close();
    },
  };
}

test("the catalogues need Scholay's own sign-in, keep it from other providers, and stop when offline", async () => {
  const s = await standIn();
  const f = await engineFixture("scholay-catalogues-");
  try {
    assert.deepEqual(await f.call("catalogues.status", {}), { signedIn: false, offline: false });
    await assert.rejects(f.call("catalogues.query", { kind: "papers", query: "stilt houses" }), /needs its own sign-in/);
    await assert.rejects(f.call("catalogues.signIn", { email: "a@example.org", password: "wrong" }), /Sign-in failed/);
    const { token } = await f.call("catalogues.signIn", { email: "a@example.org", password: "right" });
    assert.equal(token, "token-1");
    assert.equal((await f.call("catalogues.status", {})).signedIn, true);
    const papers = await f.call("catalogues.query", { kind: "papers", query: "stilt houses", page: 2 });
    assert.deepEqual([papers.source, papers.items[0].paperId, papers.items[0].title], ["Scholay", "p1", "A paper"]);
    assert.deepEqual(JSON.parse(s.seen.at(-1)!.body), { query: "stilt houses", source: "stc", limit: 20, offset: 20 });
    const journals = await f.call("catalogues.query", { kind: "journals", query: " houses " });
    assert.equal(journals.data.items[0].title, "Journal of Houses");
    assert.deepEqual(JSON.parse(s.seen.at(-1)!.body), { type: "journal", page: 1, page_size: 20, name: "houses", name_match: "token" });
    // Datasets come from another provider: the sign-in does not go there.
    const datasets = await f.call("catalogues.query", { kind: "datasets", query: "household survey" });
    assert.deepEqual([datasets.source, datasets.items[0].title, datasets.items[0].doi, datasets.items[0].publisher], ["DataCite", "Household survey", "10.5555/dataset.1", "Zenodo"]);
    assert.equal(s.seen.at(-1)!.authorization, undefined);
    await assert.rejects(f.call("catalogues.query", { kind: "journal-detail", query: "abc" }), /Invalid journal ID/);
    await assert.rejects(f.call("catalogues.query", { kind: "everything", query: "x" }), /Invalid option/);
    // A token kept by the interface is given back after a restart; signing out forgets it.
    await f.call("catalogues.signOut", {});
    await assert.rejects(f.call("catalogues.query", { kind: "papers", query: "x" }), /needs its own sign-in/);
    await f.call("catalogues.useToken", { token: "token-1" });
    assert.ok(await f.call("catalogues.query", { kind: "papers", query: "x" }));
    // Offline, nothing is asked.
    const asked = s.seen.length;
    await f.call("engine.setOffline", { offline: true });
    await assert.rejects(f.call("catalogues.query", { kind: "papers", query: "x" }), /offline/);
    await assert.rejects(f.call("library.fetchByDoi", { doi: "10.1234/abc" }), /offline/);
    assert.equal(s.seen.length, asked);
    // An assistant may query; signing in and the token are the person's.
    assert.deepEqual(["catalogues.query", "catalogues.signIn", "catalogues.useToken", "library.fetchByDoi"].map((n) => f.engine.catalogue.get(n).policy), ["free", "never", "never", "confirm"]);
  } finally {
    await f.close();
    s.close();
  }
});

test("a record is made from a DOI's own registration data, without a file, and can be taken back", async () => {
  const s = await standIn();
  const f = await engineFixture("scholay-doi-");
  try {
    const project = await f.call("projects.create", { name: "Doi", folder: path.join(f.root, "p") });
    const made = await f.call("library.fetchByDoi", { doi: "https://doi.org/10.1234/ABC.1", projectId: project.id });
    assert.deepEqual([made.title, made.existing], ["Stilt Houses of the Mekong", false]);
    // Only the DOI was sent, with the format asked for and no sign-in.
    assert.deepEqual([s.seen.at(-1)!.url, s.seen.at(-1)!.accept, s.seen.at(-1)!.authorization], ["/doi/10.1234/abc.1", "application/vnd.citationstyles.csl+json", undefined]);
    const item = f.store.item(made.itemId)!;
    assert.deepEqual([item.authors, item.doi, item.metadata.year, item.metadata.venue, item.metadata.pages], ["Lee, Ann; Survey Team", "10.1234/abc.1", "2020", "Journal of Houses", "12-20"]);
    assert.deepEqual([item.provenance.title, item.provenance["metadata.venue"]], ["catalogue", "catalogue"]);
    assert.equal(f.store.assetsOf(item.id).length, 0);
    assert.equal(f.store.linksOf(project.id).length, 1);
    // The same DOI again is the same record.
    assert.deepEqual(await f.call("library.fetchByDoi", { doi: "10.1234/abc.1" }), { itemId: made.itemId, title: "Stilt Houses of the Mekong", existing: true });
    await assert.rejects(f.call("library.fetchByDoi", { doi: "10.1234/missing" }), /No work is registered/);
    await assert.rejects(f.call("library.fetchByDoi", { doi: "not a doi" }), /not a DOI/);
    await f.call("library.undo", { token: made.undo });
    assert.equal(f.store.item(made.itemId)!.removed, true);
  } finally {
    await f.close();
    s.close();
  }
});
