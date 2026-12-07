import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { AgentManager } from "./agent/manager.js";
import { DevAuth, PlatformAuth } from "./auth.js";
import { loadConfig } from "./config.js";
import { EventHub } from "./events.js";
import { Modeler } from "./modeler.js";
import { buildServer } from "./server.js";
import { ProjectStore } from "./store/project-store.js";
import { HttpWorkerClient } from "./worker/http.js";
import { MockWorkerClient } from "./worker/mock.js";
import type { WorkerClient } from "./worker/types.js";

async function main() {
  const cfg = loadConfig();
  await mkdir(cfg.dataDir, { recursive: true });
  const agentDir = join(cfg.dataDir, "pi-agent");
  await mkdir(agentDir, { recursive: true });

  const modelRuntime = await ModelRuntime.create({
    authPath: join(agentDir, "auth.json"),
    modelsPath: join(agentDir, "models.json"),
  });
  const keyEnv: Record<string, string | undefined> = {
    anthropic: process.env.ANTHROPIC_API_KEY,
    openai: process.env.OPENAI_API_KEY,
    google: process.env.GEMINI_API_KEY,
  };
  const key = keyEnv[cfg.model.provider];
  if (key) await modelRuntime.setRuntimeApiKey(cfg.model.provider, key);
  const model = modelRuntime.getModel(cfg.model.provider, cfg.model.id);
  if (!model) throw new Error(`model ${cfg.model.provider}/${cfg.model.id} not found in the pi model catalog`);

  const worker: WorkerClient = cfg.workerUrl === "mock" ? new MockWorkerClient() : new HttpWorkerClient(cfg.workerUrl);
  const store = new ProjectStore(cfg.dataDir);
  const events = new EventHub();
  const modeler = new Modeler(store, worker, events);
  const agents = new AgentManager({
    store,
    modeler,
    worker,
    events,
    modelRuntime,
    model,
    thinkingLevel: cfg.thinking,
    agentDir,
    maxRunMs: cfg.maxRunMs,
  });
  const auth = cfg.authEnabled
    ? new PlatformAuth(cfg.platformUrl, { issuer: cfg.jwtIssuer, audience: cfg.jwtAudience })
    : new DevAuth();

  const app = await buildServer({
    store,
    modeler,
    worker,
    events,
    agents,
    auth,
    modelName: `${cfg.model.provider}/${cfg.model.id}`,
    corsOrigins: cfg.corsOrigins,
    maxRunsPerUser: cfg.maxRunsPerUser,
    logger: true,
  });
  const shutdown = async () => {
    await agents.close();
    await app.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  await app.listen({ port: cfg.port, host: cfg.host });
  if (!cfg.authEnabled) app.log.warn("FORMA_AUTH=off: every request is treated as user 'dev'");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
