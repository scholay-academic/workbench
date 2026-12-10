import fs from "node:fs/promises";
import { constants } from "node:fs";
import { createHash } from "node:crypto";
import { readWhileReplaced } from "./files.ts";
/** Cache hashes by inode and high-resolution file metadata; never cache file bytes. */
export class FileFingerprints {
  private cache = new Map<
    string,
    { stamp: string; version: string; size: number }
  >();
  /** The file's digest and size, as one read that the engine's replace of the file waits for (kernel/files.ts). */
  read(file: string) {
    return readWhileReplaced(file, () => this.readNow(file));
  }
  private async readNow(file: string) {
    const stat = await fs.stat(file, { bigint: true }); // fs-direct: within readWhileReplaced
    const stamp = [
      stat.dev,
      stat.ino,
      stat.size,
      stat.mtimeNs,
      stat.ctimeNs,
    ].join(":");
    const hit = this.cache.get(file);
    if (hit?.stamp === stamp) return hit;
    const handle = await fs.open( // fs-direct: within readWhileReplaced
      file,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
    );
    try {
      // A stat by path and one by an open handle are compared only with their own kind: on Windows the two
      // can name the volume and the file differently for the same file.
      const stampOf = (s: typeof stat) =>
        [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(":");
      const opened = stampOf(await handle.stat({ bigint: true }));
      const hash = createHash("sha256");
      for await (const chunk of handle.createReadStream({ autoClose: false }))
        hash.update(chunk);
      if (
        stampOf(await handle.stat({ bigint: true })) !== opened ||
        stampOf(await fs.stat(file, { bigint: true })) !== stamp // fs-direct: within readWhileReplaced
      )
        // EBUSY, so that readWhileReplaced reads again when the engine's own replace of the file explains it.
        throw Object.assign(new Error("The file is changing; try again shortly"), { code: "EBUSY" });
      const value = {
        stamp,
        version: hash.digest("hex"),
        size: Number(stat.size),
      };
      if (this.cache.size > 10_000) this.cache.clear();
      this.cache.set(file, value);
      return value;
    } finally {
      await handle.close();
    }
  }
}
