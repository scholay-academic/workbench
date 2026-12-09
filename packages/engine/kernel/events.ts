/** What the engine tells every connected client. */
export type EngineEvent =
  | { type: "library/changed"; ids?: string[] }
  | { type: "projects/changed" }
  | { type: "engine/notice"; message: string }
  | { type: "engine/connected"; id: string; name: string }
  | { type: "tasks/changed"; task: unknown }
  | { type: "sources/changed"; assetId: string }
  | { type: "manuscript/changed"; projectId: string }
  | { type: "assistant/changed"; conversationId: string; jobId?: string; ask?: string }
  | { type: "assistant/line"; conversationId: string; line: unknown }
  | { type: "assistant/agent"; agentId: string }
  | { type: "outputs/changed"; projectId: string; buildId?: string }
  | { type: "project/changed"; projectId: string; what: "comments" | "datasets" | "analyses" | "citations" | "guides" | "deliveries" | "occasions" };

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
