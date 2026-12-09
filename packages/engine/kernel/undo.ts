import { randomUUID } from "node:crypto";
import { tr } from "../../core/i18n.ts";

/**
 * Deletions that can be taken back for a short while. The main process keeps
 * the restore step and hands the renderer only a token, so the renderer never
 * sends back the data it deleted.
 */
export class UndoShelf {
  private entries = new Map<string, { restore: () => void; until: number }>();
  constructor(private readonly ttl = 60_000) {}
  offer(restore: () => void) {
    const now = Date.now();
    for (const [token, entry] of this.entries)
      if (entry.until < now) this.entries.delete(token);
    const token = randomUUID();
    this.entries.set(token, { restore, until: now + this.ttl });
    return token;
  }
  take(token: string) {
    const entry = this.entries.get(token);
    this.entries.delete(token);
    if (!entry || entry.until < Date.now())
      throw new Error(tr("This can no longer be undone"));
    entry.restore();
  }
}
