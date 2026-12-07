export type ServerEvent = { type: string; data: unknown };
type Listener = (e: ServerEvent) => void;

/** Per-project fan-out of SSE events. */
export class EventHub {
  private listeners = new Map<string, Set<Listener>>();

  subscribe(projectId: string, fn: Listener): () => void {
    let set = this.listeners.get(projectId);
    if (!set) this.listeners.set(projectId, (set = new Set()));
    set.add(fn);
    return () => {
      set!.delete(fn);
      if (!set!.size) this.listeners.delete(projectId);
    };
  }

  emit(projectId: string, type: string, data: unknown): void {
    const set = this.listeners.get(projectId);
    if (!set) return;
    for (const fn of [...set]) {
      try {
        fn({ type, data });
      } catch {
        /* a broken listener must not break the agent */
      }
    }
  }

  count(projectId: string): number {
    return this.listeners.get(projectId)?.size ?? 0;
  }
}
