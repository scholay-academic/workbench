import type { EngineEvent } from "../../protocol/wire.ts";

/** What the engine tells every connected client: stated by the protocol (`packages/protocol/wire.ts`). */
export type { EngineEvent };

export class EventBus {
  private listeners = new Set<(event: EngineEvent) => void>();
  on(listener: (event: EngineEvent) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  emit(event: EngineEvent) {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // A listener that fails must not stop the others.
      }
    }
  }
}
