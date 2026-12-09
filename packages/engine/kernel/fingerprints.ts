import fs from "node:fs/promises";
import { constants } from "node:fs";
import { createHash } from "node:crypto";
/** Cache hashes by inode and high-resolution file metadata; never cache file bytes. */
export class FileFingerprints {
  private cache = new Map<
    string,
    { stamp: string; version: string; size: number }
  >();
  async read(file: string) {
    const stat = await fs.stat(file, { bigint: true });
    const stamp = [
      stat.dev,
      stat.ino,
      stat.size,
      stat.mtimeNs,
      stat.ctimeNs,
    ].join(":");
    const hit = this.cache.get(file);
    if (hit?.stamp === stamp) return hit;
    const handle = await fs.open(
      file,
      constants.O_RDONLY | constants.O_NOFOLLOW,
    );
    try {
      const hash = createHash("sha256");
      for await (const chunk of handle.createReadStream({ autoClose: false }))
        hash.update(chunk);
      const after = await handle.stat({ bigint: true });
      if (
        [after.dev, after.ino, after.size, after.mtimeNs, after.ctimeNs].join(
          ":",
        ) !== stamp
      )
        throw new Error("The file is changing; try again shortly");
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
