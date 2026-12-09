/**
 * Scholay's online catalogues and the research sign-in (distillation, 8.3;
 * plan, 4.5): papers, journals, tools, skills, news and their detail kinds
 * from Scholay's own service, and datasets from DataCite.
 *
 * Brought from the earlier code base (desktop/research.ts at pre-rewrite, with
 * the two journal request bodies of frontend-user/src/shared/api/
 * journal-contract.ts). Only data endpoints named here can be reached. The
 * sign-in is Scholay's own, apart from any agent's: the engine holds its
 * token in memory only, the interface keeps it, and it is never sent to
 * another provider. Nothing is asked of the network while offline.
 */
import { tr } from "../../core/i18n.ts";
import type { Engine } from "../engine.ts";
import { OperationError } from "../errors.ts";

export const catalogueKinds = [
  "papers",
  "journals",
  "tools",
  "skills",
  "news",
  "datasets",
  "skill-detail",
  "news-detail",
  "tool-detail",
  "paper-detail",
  "paper-references",
  "journal-detail",
  "open-access",
  "author-detail",
  "author-papers",
  "news-trending",
  "tool-categories",
] as const;

export class Catalogues {
  private token = "";

  constructor(
    private readonly engine: Engine,
    private readonly base = process.env.SCHOLAY_RESEARCH_BASE || "https://www.scholay.com/api/v1",
    private readonly datasets = process.env.SCHOLAY_DATACITE_BASE || "https://api.datacite.org",
  ) {}

  status() {
    return { signedIn: !!this.token, offline: this.engine.offline() };
  }
  /** The token the interface kept from an earlier sign-in. */
  useToken(token: string) {
    this.token = token.trim();
    return this.status();
  }
  signOut() {
    this.token = "";
    return this.status();
  }

  /** Sign in to Scholay's research data service. The password is sent once and not kept; the token is returned for the interface to keep. */
  async signIn(email: string, password: string) {
    this.engine.requireOnline();
    const response = await this.fetch(`${this.base}/user/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
    const result = (await response.json().catch(() => ({}))) as any;
    if (!response.ok || !result.data?.token)
      throw new OperationError("refused", tr("Sign-in failed. If a verification code or a human check is required, sign in on the Scholay website and use a data access token."), { detail: String(result.message ?? response.status) });
    this.token = String(result.data.token);
    return { token: this.token };
  }

  async query(kind: string, query: string, page = 1): Promise<unknown> {
    this.engine.requireOnline();
    if (!Number.isInteger(page) || page < 1 || page > 500) throw new OperationError("invalid_input", tr("Invalid page number"));
    const q = encodeURIComponent(query);
    if (kind === "datasets") {
      // Scholay's credentials never reach another data provider.
      const response = await this.fetch(`${this.datasets}/dois?query=${q}&resource-type-id=dataset&page%5Bnumber%5D=${page}&page%5Bsize%5D=20`, { redirect: "error", signal: AbortSignal.timeout(30_000) });
      if (!response.ok) throw new OperationError("unavailable", tr("The dataset catalogue is unavailable ({status})"), { status: response.status });
      const result = (await response.json()) as any;
      return {
        source: "DataCite",
        items: (result.data ?? []).map((d: any) => ({
          title: d.attributes?.titles?.[0]?.title ?? d.id,
          doi: d.id,
          authors: (d.attributes?.creators ?? []).map((c: any) => c.name).filter(Boolean),
          year: d.attributes?.publicationYear,
          publisher: typeof d.attributes?.publisher === "string" ? d.attributes.publisher : d.attributes?.publisher?.name,
          abstract: d.attributes?.descriptions?.[0]?.description ?? "",
          url: d.attributes?.url,
          source: "DataCite",
        })),
        total: result.meta?.total,
      };
    }
    const endpoints: Record<string, { path: string; body?: unknown }> = {
      papers: { path: "/public/papers/search", body: { query, source: "stc", limit: 20, offset: (page - 1) * 20 } },
      journals: { path: "/public/journals/search", body: { type: "journal", page, page_size: 20, ...(query.trim() ? { name: query.trim(), name_match: "token" } : {}) } },
      tools: { path: `/public/tools?q=${q}&page=${page}&page_size=20` },
      skills: { path: `/public/skills?q=${q}&page=${page}&pageSize=20` },
      news: { path: `/news?sort=latest&page=${page}&page_size=20` },
      "skill-detail": { path: `/skills/${q}` },
      "news-detail": { path: `/news/detail/${q}` },
      "tool-detail": { path: `/public/tools/detail/${q}` },
      "paper-detail": { path: `/public/papers/${q}` },
      "paper-references": { path: `/public/papers/${q}/references?limit=20&offset=${(page - 1) * 20}` },
      "journal-detail": { path: "/public/journals/get", body: { id: Number(query) } },
      "open-access": { path: `/public/oa/resolve?doi=${q}` },
      "author-detail": { path: `/public/author-detail/${q}` },
      "author-papers": { path: `/public/author-detail/${q}/papers?limit=20&offset=${(page - 1) * 20}` },
      "news-trending": { path: "/news/trending" },
      "tool-categories": { path: "/public/tools/categories" },
    };
    const endpoint = endpoints[kind];
    if (!endpoint) throw new OperationError("invalid_input", tr("This data service is not supported"));
    if (kind === "journal-detail" && (!Number.isSafeInteger(Number(query)) || Number(query) <= 0)) throw new OperationError("invalid_input", tr("Invalid journal ID"));
    const response = await this.fetch(this.base + endpoint.path, {
      method: endpoint.body ? "POST" : "GET",
      redirect: "error",
      headers: { "Content-Type": "application/json", ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}) },
      body: endpoint.body ? JSON.stringify(endpoint.body) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
    if ([401, 403].includes(response.status))
      throw new OperationError("refused", tr("The research data service needs its own sign-in (in Scholay's settings); an agent's sign-in does not grant it."));
    if (!response.ok) throw new OperationError("unavailable", tr("The research data service is unavailable ({status})"), { status: response.status });
    const result = (await response.json()) as any;
    if (result.code && result.code !== 200) throw new OperationError("unavailable", tr("The research data service returned an error: {message}"), { message: String(result.message ?? result.code) });
    // A page of papers is long as it comes (abstracts, BibTeX, identifiers): each is given as what a reader needs to choose one.
    if (kind === "papers") {
      const page = result.data?.data ?? result.data ?? {};
      const rows: any[] = Array.isArray(page.data) ? page.data : Array.isArray(page.items) ? page.items : [];
      return {
        source: "Scholay",
        total: page.total,
        next: page.next,
        items: rows.map((p) => ({
          paperId: p.paperId ?? p.id,
          title: p.title,
          authors: (p.authors ?? []).map((a: any) => a.name ?? a).filter(Boolean),
          year: p.year,
          venue: p.venue || p.journal?.name,
          doi: p.externalIds?.DOI ?? p.doi,
          citations: p.citationCount,
          openAccess: p.isOpenAccess,
          abstract: String(p.abstract ?? "").slice(0, 400),
        })),
      };
    }
    if (kind === "journals")
      return {
        ...result,
        data: {
          ...result.data,
          items: (result.data?.rows ?? result.data?.items ?? []).map((row: any) => {
            const journal = row.unified ?? row;
            return { ...journal, title: journal.canonical_name ?? journal.name };
          }),
        },
      };
    return result;
  }

  /**
   * What the DOI's registration agency records for it, as CSL data, asked of
   * the DOI resolver itself. Only the DOI is sent.
   */
  async byDoi(doi: string): Promise<Record<string, any>> {
    this.engine.requireOnline();
    const clean = doi.trim().replace(/^(https?:\/\/)?(dx\.)?doi\.org\//i, "").replace(/^doi:\s*/i, "");
    if (!/^10\.\d{4,9}\/\S+$/.test(clean)) throw new OperationError("invalid_input", tr("That is not a DOI"));
    const resolver = process.env.SCHOLAY_DOI_BASE || "https://doi.org";
    const response = await this.fetch(`${resolver}/${encodeURI(clean)}`, { headers: { Accept: "application/vnd.citationstyles.csl+json" }, redirect: "follow", signal: AbortSignal.timeout(30_000) });
    if (response.status === 404) throw new OperationError("not_found", tr("No work is registered under that DOI"));
    if (!response.ok) throw new OperationError("unavailable", tr("The DOI could not be looked up ({status})"), { status: response.status });
    const data = (await response.json().catch(() => null)) as Record<string, any> | null;
    if (!data || typeof data !== "object" || !data.title) throw new OperationError("unavailable", tr("The DOI's record could not be read"));
    return data;
  }

  private async fetch(url: string, init: RequestInit) {
    try {
      return await fetch(url, init);
    } catch {
      throw new OperationError("unavailable", tr("The network request failed; check the network and retry. Local materials stay available."));
    }
  }
}

/** A work's CSL data as the fields of a library record. */
export function recordFromCsl(csl: Record<string, any>, doi: string) {
  const text = (v: unknown) => (Array.isArray(v) ? String(v[0] ?? "") : typeof v === "string" || typeof v === "number" ? String(v) : "");
  const names = (list: unknown) =>
    (Array.isArray(list) ? list : [])
      .map((n: any) => (n.literal ? String(n.literal) : n.family && n.given ? `${n.family}, ${n.given}` : String(n.family ?? n.name ?? "")))
      .filter(Boolean)
      .join("; ");
  const year = csl.issued?.["date-parts"]?.[0]?.[0] ?? csl.published?.["date-parts"]?.[0]?.[0];
  const metadata: Record<string, unknown> = { entryType: text(csl.type) || "article" };
  const take = (name: string, v: unknown) => {
    const s = text(v).replace(/<[^>]+>/g, "").trim();
    if (s) metadata[name] = s;
  };
  take("year", year);
  take("venue", csl["container-title"]);
  take("publisher", csl.publisher);
  take("volume", csl.volume);
  take("issue", csl.issue);
  take("pages", csl.page);
  take("url", csl.URL);
  take("language", csl.language);
  take("abstract", csl.abstract);
  if (names(csl.editor)) metadata.editor = names(csl.editor);
  return { title: text(csl.title).replace(/<[^>]+>/g, "").trim(), authors: names(csl.author), doi, metadata };
}
