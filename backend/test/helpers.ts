import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxProvider, type FauxResponseStep } from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { AgentManager } from "../src/agent/manager.js";
import { DevAuth, type Auth } from "../src/auth.js";
import { EventHub, type ServerEvent } from "../src/events.js";
import { Modeler } from "../src/modeler.js";
import { buildServer } from "../src/server.js";
import { ProjectStore } from "../src/store/project-store.js";
import { MockWorkerClient } from "../src/worker/mock.js";
import type { WorkerClient } from "../src/worker/types.js";

export async function makeApp(opts: { auth?: Auth; proposalTimeoutMs?: number; worker?: WorkerClient; maxRunsPerUser?: number; maxRunMs?: number } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "forma-backend-"));
  const faux = fauxProvider();
  const modelRuntime = await ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: null, refreshOnCreate: false });
  modelRuntime.registerNativeProvider(faux.provider);
  const worker = opts.worker ?? new MockWorkerClient();
  const store = new ProjectStore(dir);
  const events = new EventHub();
  const modeler = new Modeler(store, worker, events);
  const agents = new AgentManager(
    {
      store,
      modeler,
      worker,
      events,
      modelRuntime,
      model: faux.getModel(),
      thinkingLevel: "off",
      agentDir: join(dir, "pi-agent"),
      proposalTimeoutMs: opts.proposalTimeoutMs ?? 5000,
      maxRunMs: opts.maxRunMs,
    },
    0,
  );
  const app = await buildServer({ store, modeler, worker, events, agents, auth: opts.auth ?? new DevAuth(), modelName: "faux/faux-1", maxRunsPerUser: opts.maxRunsPerUser });
  const log: ServerEvent[] = [];
  const watch = (projectId: string) => events.subscribe(projectId, (e) => log.push(e));
  return {
    app,
    faux,
    worker,
    store,
    events,
    agents,
    log,
    watch,
    script(steps: FauxResponseStep[]) {
      faux.setResponses(steps);
    },
    async waitFor(type: string, pred: (d: any) => boolean = () => true, timeoutMs = 5000) {
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        const hit = log.find((e) => e.type === type && pred(e.data));
        if (hit) return hit.data as any;
        await new Promise((r) => setTimeout(r, 10));
      }
      throw new Error(`timed out waiting for ${type}; saw ${log.map((e) => e.type).join(",")}`);
    },
    async close() {
      await agents.close();
      await app.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

export const BOX_SCRIPT = `w = 40  # [10..120, 1] mm: width
d = 30  # [10..120, 1] mm: depth
h = 12  # [2..60, 0.5] mm: height
part "base" = box(w, d, h)`;
