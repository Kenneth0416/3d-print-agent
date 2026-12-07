import { ProjectAgent, type AgentDeps } from "./project-agent.js";

/** Lazily creates one ProjectAgent per project and disposes idle ones. */
export class AgentManager {
  private agents = new Map<string, Promise<ProjectAgent>>();
  private timer?: NodeJS.Timeout;

  constructor(
    private deps: AgentDeps,
    private idleMs = 30 * 60_000,
  ) {
    if (idleMs > 0) {
      this.timer = setInterval(() => void this.sweep(), Math.min(idleMs, 60_000));
      this.timer.unref();
    }
  }

  get(projectId: string): Promise<ProjectAgent> {
    let p = this.agents.get(projectId);
    if (!p) {
      p = (async () => {
        const a = new ProjectAgent(projectId, this.deps);
        await a.init();
        return a;
      })();
      p.catch(() => this.agents.delete(projectId));
      this.agents.set(projectId, p);
    }
    return p;
  }

  /** Only if already loaded (no session start). */
  async peek(projectId: string): Promise<ProjectAgent | undefined> {
    const p = this.agents.get(projectId);
    return p ? p.catch(() => undefined) : undefined;
  }

  private async sweep() {
    const now = Date.now();
    for (const [id, p] of this.agents) {
      const a = await p.catch(() => undefined);
      if (a && !a.running && now - a.lastUsed > this.idleMs && this.deps.events.count(id) === 0) {
        this.agents.delete(id);
        a.dispose();
      }
    }
  }

  async close() {
    if (this.timer) clearInterval(this.timer);
    for (const p of this.agents.values()) (await p.catch(() => undefined))?.dispose();
    this.agents.clear();
  }
}
