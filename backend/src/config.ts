import { resolve } from "node:path";

export type Config = {
  port: number;
  host: string;
  dataDir: string;
  workerUrl: string; // "mock" runs the in-process mock worker
  platformUrl: string;
  authEnabled: boolean;
  jwtIssuer: string;
  jwtAudience: string;
  model: { provider: string; id: string };
  thinking: "off" | "minimal" | "low" | "medium" | "high" | "xhigh";
  corsOrigins: string[];
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const [provider, ...rest] = (env.FORMA_MODEL ?? "anthropic/claude-sonnet-5-5").split("/");
  return {
    port: Number(env.PORT ?? 8787),
    host: env.HOST ?? "0.0.0.0",
    dataDir: resolve(env.DATA_DIR ?? "./data"),
    workerUrl: env.FORMA_WORKER_URL ?? "http://localhost:8090",
    platformUrl: env.PLATFORM_URL ?? "http://localhost:8788",
    authEnabled: (env.FORMA_AUTH ?? "on") !== "off",
    jwtIssuer: env.JWT_ISSUER ?? "forma-platform",
    jwtAudience: env.JWT_AUDIENCE ?? "forma",
    model: { provider, id: rest.join("/") || "claude-sonnet-5-5" },
    thinking: (env.FORMA_THINKING as Config["thinking"]) ?? "medium",
    corsOrigins: (env.CORS_ORIGINS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
  };
}
