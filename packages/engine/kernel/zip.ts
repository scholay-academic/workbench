/**
 * ZIP archives, written and read with Node's own zlib: a filing package is a
 * ZIP in the office's structure (R13), and a package handed over elsewhere is
 * read back to compare it with a delivery. Entries are stored deflated, with a
 * fixed time, so that the same files make the same archive.
 */
import fs from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";
import { readReplaced } from "./files.ts";

export type ZipEntry = { name: string; bytes: Buffer };

const dosTime = (d: Date) => ({
  time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
  date: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
});

/** A ZIP of the entries, in their order; names are UTF-8. */
export function writeZip(entries: ZipEntry[], at: Date): Buffer {
  const { time, date } = dosTime(at);
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, "utf8");
    const data = zlib.deflateRawSync(e.bytes, { level: 9 });
    const crc = zlib.crc32(e.bytes);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(e.bytes.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(e.bytes.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + data.length;
  }
  const dir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}

/** A file of a ZIP, read from its central directory: its name, the size it says it has, and its bytes on demand. */
export type ZipItem = { name: string; size: number; read: (limit?: number) => Buffer };

/**
 * The files of a ZIP (folders left out), from its central directory, without inflating any: each is inflated
 * when it is read, to at most `limit` bytes if one is given (a larger one throws), so that an archive can be
 * looked into without holding every file at once. Stored and deflated entries only.
 */
export function zipItems(zip: Buffer): ZipItem[] {
  let end = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65_557); i--)
    if (zip.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  if (end < 0) throw new Error("Not a ZIP archive");
  const count = zip.readUInt16LE(end + 10);
  let p = zip.readUInt32LE(end + 16);
  const out: ZipItem[] = [];
  for (let n = 0; n < count; n++) {
    if (p + 46 > zip.length || zip.readUInt32LE(p) !== 0x02014b50) throw new Error("The ZIP's directory cannot be read");
    const method = zip.readUInt16LE(p + 10);
    const packed = zip.readUInt32LE(p + 20);
    const size = zip.readUInt32LE(p + 24);
    const nameLen = zip.readUInt16LE(p + 28);
    const extraLen = zip.readUInt16LE(p + 30);
    const commentLen = zip.readUInt16LE(p + 32);
    const local = zip.readUInt32LE(p + 42);
    // Names are read as UTF-8 whether or not the archive marks them so (flag 0x0800): the filing system's are.
    const name = zip.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith("/")) continue;
    if (method !== 0 && method !== 8) throw new Error(`The ZIP entry ${name} is compressed in a way that cannot be read (${method})`);
    const read = (limit?: number) => {
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const data = zip.subarray(start, start + packed);
      if (method === 0) {
        if (limit !== undefined && data.length > limit) throw new Error(`The ZIP entry ${name} is larger than ${limit} bytes`);
        return Buffer.from(data);
      }
      try {
        return zlib.inflateRawSync(data, limit === undefined ? {} : { maxOutputLength: Math.max(1, limit) });
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE" || e instanceof RangeError) throw new Error(`The ZIP entry ${name} is larger than ${limit} bytes`);
        throw e;
      }
    };
    out.push({ name, size, read });
  }
  return out;
}

/** The files of a ZIP (folders left out), read from its central directory; stored and deflated entries only. */
export function readZip(zip: Buffer): ZipEntry[] {
  return zipItems(zip).map((i) => ({ name: i.name, bytes: i.read() }));
}

/** One file of a ZIP on disk, or null when it has none of that name. */
export async function zipPart(file: string, name: string) {
  return readZip(await readReplaced(file)).find((e) => e.name === name)?.bytes ?? null;
}

/** Every file of a ZIP on disk written under a folder; an entry that names a place outside the folder is refused. */
export async function unzipTo(file: string, dir: string) {
  const root = path.resolve(dir);
  const entries = readZip(await readReplaced(file));
  for (const e of entries) {
    const to = path.resolve(root, e.name);
    if (e.name.includes("\0") || path.isAbsolute(e.name) || !to.startsWith(root + path.sep)) throw new Error(`The ZIP names a place outside itself: ${e.name}`);
    await fs.mkdir(path.dirname(to), { recursive: true });
    await fs.writeFile(to, e.bytes);
  }
  return entries.map((e) => e.name);
}
