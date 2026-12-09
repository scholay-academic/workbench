/**
 * A dataset version reached by a web address (a page or a code repository)
 * instead of a frozen file. What an address shows changes, so it is kept with
 * the version it was read at: a commit, a tag, a release or a date.
 *
 * Pure rules, no I/O: which addresses are accepted, how a pin is written, and
 * the address that shows the pinned version where the host is known.
 */
import { tr } from "./i18n.ts";

export type PinKind = "commit" | "tag" | "version" | "date";
export type Pin = { kind: PinKind; value: string };

/** Query keys that carry a credential: an address holding one is refused, so no secret is kept in a record. */
const secretKey = /^(access_?token|token|auth|key|api_?key|secret|password|passwd|sig|signature|code)$/i;

export class LinkRuleError extends Error {}

/** An http(s) address with no credentials in it, trimmed and with its fragment kept. */
export function normalizeUrl(input: string): string {
  const text = input.trim();
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new LinkRuleError(tr("Enter a full web address that starts with http:// or https://"));
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw new LinkRuleError(tr("Enter a full web address that starts with http:// or https://"));
  if (url.username || url.password) throw new LinkRuleError(tr("The address holds a user name or password; remove it first"));
  for (const k of url.searchParams.keys())
    if (secretKey.test(k)) throw new LinkRuleError(tr("The address holds a token or key; remove it first"));
  return url.toString();
}

export function checkPin(pin: Pin): Pin {
  const value = pin.value.trim();
  if (!value) throw new LinkRuleError(tr("A pinned version needs a value"));
  if (pin.kind === "commit" && !/^[0-9a-f]{7,64}$/i.test(value))
    throw new LinkRuleError(tr("A commit is 7 to 64 hexadecimal characters"));
  if (pin.kind === "date" && !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new LinkRuleError(tr("Write the date as YYYY-MM-DD"));
  if (value.length > 200) throw new LinkRuleError(tr("A pinned version is at most 200 characters"));
  return { kind: pin.kind, value: pin.kind === "commit" ? value.toLowerCase() : value };
}

const forges = new Set(["github.com", "gitlab.com", "gitee.com", "codeberg.org"]);

/**
 * The address that shows the pinned version: on a known code host, a repository
 * address (or one of its tree/blob pages) with a commit or tag is rewritten to
 * that commit or tag. Anywhere else, and for a version or a date, the address
 * is kept as given: the pin is then a statement, not a guarantee.
 */
export function pinnedUrl(address: string, pin?: Pin): { url: string; exact: boolean } {
  if (!pin || (pin.kind !== "commit" && pin.kind !== "tag")) return { url: address, exact: false };
  const url = new URL(address);
  if (!forges.has(url.hostname.replace(/^www\./, ""))) return { url: address, exact: false };
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.length < 2) return { url: address, exact: false };
  const [owner, repo] = [parts[0], parts[1].replace(/\.git$/, "")];
  const gitlab = url.hostname.endsWith("gitlab.com");
  // owner/repo[/-]/(tree|blob)/<ref>/<path...>: keep the path, replace the ref.
  let rest = parts.slice(2);
  if (rest[0] === "-") rest = rest.slice(1);
  let kind = "tree";
  let tail: string[] = [];
  if ((rest[0] === "tree" || rest[0] === "blob") && rest.length >= 2) {
    kind = rest[0];
    tail = rest.slice(2);
  } else if (rest.length) return { url: address, exact: false };
  const out = new URL(url.origin);
  out.pathname = [owner, repo, ...(gitlab ? ["-"] : []), kind, pin.value, ...tail].join("/");
  return { url: out.toString(), exact: true };
}

/** A short title from the address when none is given: host and path. */
export function titleFromUrl(address: string): string {
  const url = new URL(address);
  const p = url.pathname.replace(/\/+$/, "");
  return (url.hostname.replace(/^www\./, "") + (p && p !== "/" ? p : "")).slice(0, 200);
}

/** The pin a writer typed, read by its shape: hexadecimal is a commit, YYYY-MM-DD a date, anything else a tag on a code host and a version elsewhere. */
export function pinFrom(text: string, address: string): Pin | undefined {
  const value = text.trim();
  if (!value) return undefined;
  if (/^[0-9a-f]{7,64}$/i.test(value)) return { kind: "commit", value };
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return { kind: "date", value };
  return { kind: forges.has(new URL(address).hostname.replace(/^www\./, "")) ? "tag" : "version", value };
}
