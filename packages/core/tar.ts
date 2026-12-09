/**
 * A tar archive (POSIX ustar) of plain files and folders, written and read in
 * memory. The engine bundle a release carries is one; the plugin reads it to
 * put the engine beside itself. Only what a bundle needs is written or read:
 * regular files and folders, names of up to 255 bytes, no links. A name that
 * would leave the folder it is unpacked into is refused, never cleaned up.
 */

export type TarEntry = { path: string; type: "file" | "dir"; mode: number; data?: Uint8Array };

const block = 512;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Whether a name stays inside the folder it is unpacked into: relative, forward slashes, no "." or ".." part. */
export function safeEntryPath(name: string): boolean {
  if (!name || name.startsWith("/") || name.includes("\\") || name.includes("\0") || /^[A-Za-z]:/.test(name)) return false;
  const parts = name.replace(/\/$/, "").split("/");
  return parts.every((p) => p !== "" && p !== "." && p !== "..");
}

function octal(value: number, width: number) {
  return value.toString(8).padStart(width - 1, "0") + "\0";
}

function put(header: Uint8Array, offset: number, width: number, text: string) {
  const bytes = encoder.encode(text);
  if (bytes.length > width) throw new Error(`Tar field too long: ${text}`);
  header.set(bytes, offset);
}

function splitName(name: string): [string, string] {
  if (encoder.encode(name).length <= 100) return ["", name];
  for (let at = name.indexOf("/"); at >= 0; at = name.indexOf("/", at + 1)) {
    const prefix = name.slice(0, at);
    const rest = name.slice(at + 1);
    if (encoder.encode(prefix).length <= 155 && encoder.encode(rest).length <= 100) return [prefix, rest];
  }
  throw new Error(`A name too long for a tar archive: ${name}`);
}

/**
 * The archive of these entries, in the order given, with every time set to 0
 * and no owner, so the same files make the same bytes.
 */
export function writeTar(entries: TarEntry[]): Uint8Array {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (const e of entries) {
    if (!safeEntryPath(e.path)) throw new Error(`A name a tar archive cannot hold: ${e.path}`);
    const name = e.type === "dir" ? e.path.replace(/\/?$/, "/") : e.path;
    const data = e.type === "file" ? (e.data ?? new Uint8Array()) : new Uint8Array();
    const [prefix, rest] = splitName(name);
    const header = new Uint8Array(block);
    put(header, 0, 100, rest);
    put(header, 100, 8, octal(e.mode & 0o7777, 8));
    put(header, 108, 8, octal(0, 8));
    put(header, 116, 8, octal(0, 8));
    put(header, 124, 12, octal(data.length, 12));
    put(header, 136, 12, octal(0, 12));
    put(header, 148, 8, "        ");
    put(header, 156, 1, e.type === "dir" ? "5" : "0");
    put(header, 257, 6, "ustar\0");
    put(header, 263, 2, "00");
    put(header, 345, 155, prefix);
    let sum = 0;
    for (const b of header) sum += b;
    put(header, 148, 8, sum.toString(8).padStart(6, "0") + "\0 ");
    chunks.push(header, data);
    total += block + data.length;
    const pad = (block - (data.length % block)) % block;
    if (pad) {
      chunks.push(new Uint8Array(pad));
      total += pad;
    }
  }
  chunks.push(new Uint8Array(block * 2));
  total += block * 2;
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

function text(bytes: Uint8Array, offset: number, width: number) {
  const slice = bytes.subarray(offset, offset + width);
  const end = slice.indexOf(0);
  return decoder.decode(end >= 0 ? slice.subarray(0, end) : slice);
}

function number(bytes: Uint8Array, offset: number, width: number) {
  const t = text(bytes, offset, width).trim();
  if (!/^[0-7]*$/.test(t)) throw new Error("A tar header that does not read");
  return t ? parseInt(t, 8) : 0;
}

/**
 * The entries of an archive. Refused, as a whole, when a header's checksum is
 * wrong, when an entry is a link or a device, or when a name would leave the
 * folder it is unpacked into.
 */
export function readTar(bytes: Uint8Array): TarEntry[] {
  const entries: TarEntry[] = [];
  let at = 0;
  while (at + block <= bytes.length) {
    const header = bytes.subarray(at, at + block);
    if (header.every((b) => b === 0)) break;
    let sum = 0;
    for (let i = 0; i < block; i++) sum += i >= 148 && i < 156 ? 32 : header[i];
    if (sum !== number(header, 148, 8)) throw new Error("A tar header whose checksum is wrong");
    const type = String.fromCharCode(header[156] || 48);
    const size = number(header, 124, 12);
    const prefix = text(header, 345, 155);
    const name = (prefix ? `${prefix}/` : "") + text(header, 0, 100);
    const mode = number(header, 100, 8);
    at += block;
    if (at + size > bytes.length) throw new Error("A tar archive that ends early");
    if (type === "0" || type === "5") {
      const path = name.replace(/\/$/, "");
      if (!safeEntryPath(path)) throw new Error(`A name that leaves the folder: ${name}`);
      entries.push(type === "5" ? { path, type: "dir", mode } : { path, type: "file", mode, data: bytes.slice(at, at + size) });
    } else throw new Error(`An entry that is not a file or a folder: ${name}`);
    at += Math.ceil(size / block) * block;
  }
  return entries;
}
