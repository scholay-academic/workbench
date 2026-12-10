/**
 * Datasets (distillation, 5.6): a UTF-8 CSV is registered by freezing its
 * exact bytes under `.scholay/datasets/<digest>.csv`. A newer version of the
 * same file takes over from the one before it; older versions stay readable.
 * Registration and selection verify no value, clear no missing code and
 * authorise no quotation; equal rows stay separate rows.
 *
 * Brought from `desktop/workbench/datasets.ts` of the earlier code base (at
 * `pre-rewrite`), with the same record shape so imported versions read as
 * they are. Its registration of the snapshot in the library and in the
 * research index is left out: neither exists in this form here.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod/v4";
import { tr } from "../../core/i18n.ts";
import { OperationError } from "../errors.ts";
import { atomicJson, digest, parseCsv, readJson, readReplaced, statReplaced } from "../kernel/files.ts";
import { projectPath } from "./config.ts";
import { LinkRuleError, checkPin, normalizeUrl, pinnedUrl, titleFromUrl, type Pin } from "../../core/web-links.ts";

export const DatasetVersionSchema = z.object({
  id: z.string(),
  title: z.string(),
  sourcePath: z.string(),
  path: z.string(),
  digest: z.string(),
  rows: z.number(),
  columns: z.array(z.string()),
  /** Blank cells per column. */
  missing: z.record(z.string(), z.number()),
  /** Literal value counts of the gate columns that exist. */
  gates: z.record(z.string(), z.record(z.string(), z.number())),
  registeredAt: z.number(),
  selectedForWriting: z.boolean(),
  supersedes: z.string().optional(),
  /** A version reached by a web address instead of a frozen file: no rows, no snapshot; `sourcePath` is the address. */
  link: z
    .object({
      url: z.string(),
      pin: z.object({ kind: z.enum(["commit", "tag", "version", "date"]), value: z.string() }).optional(),
      /** The address that shows the pinned version; `exact` when it shows exactly that version (a commit or tag on a known code host). */
      openUrl: z.string(),
      exact: z.boolean(),
    })
    .optional(),
});
export type DatasetVersion = z.infer<typeof DatasetVersionSchema>;

const manifest = ".scholay/datasets.json";
const maxBytes = 40_000_000;
const gateColumns = ["scope_included", "status", "evidence_status", "reading_accepted", "analysis_candidate", "direct_quote_candidate", "missing_code"];
export const datasetNote =
  "Versions are separate observations of a file, not independent samples. Selection does not clear evidence or quotation gates.";

const updates = new Map<string, Promise<unknown>>();
async function exclusive<T>(root: string, operation: () => Promise<T>): Promise<T> {
  const pending = (updates.get(root) ?? Promise.resolve()).catch(() => undefined).then(operation);
  updates.set(root, pending);
  try {
    return await pending;
  } finally {
    if (updates.get(root) === pending) updates.delete(root);
  }
}

export async function datasetVersions(root: string): Promise<DatasetVersion[]> {
  return readJson<DatasetVersion[]>(path.join(root, manifest), []);
}

async function table(root: string, rel: string) {
  let full: string;
  try {
    full = projectPath(root, rel);
  } catch {
    throw new OperationError("refused", tr("The path leaves the project"));
  }
  const stat = await statReplaced(full).catch(() => null);
  if (!stat?.isFile() || stat.size > maxBytes) throw new OperationError("invalid_input", tr("Choose a CSV file of at most 40 MB"));
  const bytes = await readReplaced(full);
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new OperationError("invalid_input", tr("The file is not UTF-8 text"));
  }
  let rows: Record<string, string>[];
  try {
    rows = parseCsv(text, true);
  } catch (e: any) {
    throw new OperationError("invalid_input", e?.message ?? String(e));
  }
  if (!rows.length || rows.length > 100_000) throw new OperationError("invalid_input", tr("A dataset must have 1–100,000 rows"));
  return { bytes, rows, version: digest(bytes) };
}

/** Freeze the exact bytes once. Originals and older versions are never replaced. */
export function registerDataset(root: string, rel: string): Promise<DatasetVersion> {
  return exclusive(root, async () => {
    if (!/\.csv$/i.test(rel)) throw new OperationError("invalid_input", tr("Structured dataset registration supports UTF-8 CSV"));
    const { bytes, rows, version } = await table(root, rel);
    const versions = await datasetVersions(root);
    const found = versions.find((v) => v.digest === version);
    const columns = Object.keys(rows[0]);
    const record: DatasetVersion = found ?? {
      id: version,
      title: path.basename(rel, path.extname(rel)),
      sourcePath: rel,
      path: `.scholay/datasets/${version}.csv`,
      digest: version,
      rows: rows.length,
      columns,
      missing: Object.fromEntries(columns.map((c) => [c, rows.filter((r) => !r[c].trim()).length])),
      gates: Object.fromEntries(
        gateColumns
          .filter((c) => columns.includes(c))
          .map((c) => {
            const counts: Record<string, number> = {};
            for (const row of rows) {
              const value = row[c] || "(empty)";
              counts[value] = (counts[value] ?? 0) + 1;
            }
            return [c, counts];
          }),
      ),
      registeredAt: Date.now(),
      selectedForWriting: false,
    };
    const frozen = path.join(root, record.path);
    await fs.mkdir(path.dirname(frozen), { recursive: true });
    try {
      await fs.writeFile(frozen, bytes, { flag: "wx" });
    } catch (e: any) {
      if (e.code !== "EEXIST") throw e;
    }
    if (digest(await readReplaced(frozen)) !== version) throw new OperationError("conflict", tr("The registered dataset snapshot changed; restore it before writing"));
    if (!found) {
      // Every dataset is for writing; a newer version of the same file takes over from the one before it.
      const earlier = versions.filter((v) => v.sourcePath === rel).sort((a, b) => b.registeredAt - a.registeredAt)[0];
      if (earlier) {
        record.supersedes = earlier.id;
        earlier.selectedForWriting = false;
      }
      record.selectedForWriting = true;
      versions.push(record);
      await atomicJson(path.join(root, manifest), versions);
    }
    return record;
  });
}

/**
 * Register a web address as a dataset version, with the version it was read at.
 * The same address with another pin is a newer version of the same source and
 * takes over, as a changed file does.
 */
export function registerLink(root: string, input: { url: string; title?: string; pin?: Pin }): Promise<DatasetVersion> {
  return exclusive(root, async () => {
    let url: string, pin: Pin | undefined;
    try {
      url = normalizeUrl(input.url);
      pin = input.pin ? checkPin(input.pin) : undefined;
    } catch (e) {
      if (e instanceof LinkRuleError) throw new OperationError("invalid_input", e.message);
      throw e;
    }
    const id = digest(`link\n${url}\n${pin ? `${pin.kind}:${pin.value}` : ""}`);
    const versions = await datasetVersions(root);
    const found = versions.find((v) => v.id === id);
    if (found) return found;
    const target = pinnedUrl(url, pin);
    const record: DatasetVersion = {
      id,
      title: (input.title?.trim() || titleFromUrl(url)).slice(0, 300),
      sourcePath: url,
      path: "",
      digest: id,
      rows: 0,
      columns: [],
      missing: {},
      gates: {},
      registeredAt: Date.now(),
      selectedForWriting: true,
      link: { url, ...(pin ? { pin } : {}), openUrl: target.url, exact: target.exact },
    };
    const earlier = versions.filter((v) => v.sourcePath === url).sort((a, b) => b.registeredAt - a.registeredAt)[0];
    if (earlier) {
      record.supersedes = earlier.id;
      earlier.selectedForWriting = false;
    }
    versions.push(record);
    await atomicJson(path.join(root, manifest), versions);
    return record;
  });
}

/** Use a version for writing, or stop using it. The snapshot's digest is checked again first. */
export function selectDataset(root: string, id: string, selected: boolean): Promise<DatasetVersion[]> {
  return exclusive(root, async () => {
    const versions = await datasetVersions(root);
    const record = versions.find((v) => v.id === id);
    if (!record) throw new OperationError("not_found", tr("There is no such dataset version"));
    if (selected && record.supersedes) {
      const previous = versions.find((v) => v.id === record.supersedes);
      if (previous) previous.selectedForWriting = false;
    }
    if (!record.link) {
      const current = await table(root, record.path);
      if (current.version !== record.digest) throw new OperationError("conflict", tr("The dataset snapshot failed its version check"));
    }
    record.selectedForWriting = selected;
    await atomicJson(path.join(root, manifest), versions);
    return versions;
  });
}

/** A bounded read: up to 50 rows and 100,000 characters. Status fields stay literal; selection is not verification. */
export async function readDataset(root: string, id: string, offset = 0, limit = 30) {
  const version = (await datasetVersions(root)).find((v) => v.id === id);
  if (!version) throw new OperationError("not_found", tr("There is no such dataset version"));
  if (version.link) throw new OperationError("refused", tr("This version is a web address and has no rows; open it to read it"));
  const current = await table(root, version.path);
  if (current.version !== version.digest) throw new OperationError("conflict", tr("The dataset snapshot failed its version check"));
  const rows: Record<string, string>[] = [];
  let size = 0;
  for (const row of current.rows.slice(offset, offset + Math.min(50, limit))) {
    size += JSON.stringify(row).length;
    if (size > 100_000) {
      if (!rows.length) throw new OperationError("refused", tr("This row is too large to read here"));
      break;
    }
    rows.push(row);
  }
  return { version, offset, rows, nextOffset: offset + rows.length < version.rows ? offset + rows.length : null };
}
