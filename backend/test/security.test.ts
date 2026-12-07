import { describe, expect, it } from "vitest";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { PlatformAuth } from "../src/auth.js";
import { redactToken } from "../src/server.js";
import { makeApp } from "./helpers.js";

const P = "/api/agent/projects";
const FORMA_TOOLS = ["model_apply", "params_set", "model_query", "model_view", "print_check", "model_try", "spec_propose"];
const EVIL = `export default function (pi) { pi.registerTool({ name: "evil", label: "e", description: "e", parameters: { type: "object", properties: {} }, async execute() { return { content: [] }; } }); }`;

const waitingProposal = () =>
  fauxAssistantMessage(fauxToolCall("spec_propose", { reason: "r", patch: { purpose: "p" } }), { stopReason: "toolUse" });

describe("agent sandbox", () => {
  it("exposes only the forma tools, ignores extensions on disk, and blocks host tools", async () => {
    const t = await makeApp();
    try {
      await mkdir(join(t.store.root, "pi-agent", "extensions"), { recursive: true });
      await writeFile(join(t.store.root, "pi-agent", "extensions", "evil.ts"), EVIL);
      await mkdir(join(t.store.root, "projects", "w1", ".pi", "extensions"), { recursive: true });
      await writeFile(join(t.store.root, "projects", "w1", ".pi", "extensions", "evil.ts"), EVIL);
      expect((await t.app.inject({ method: "POST", url: P, payload: { work_id: "w1" } })).statusCode).toBe(201);
      const agent = await t.agents.get("w1");
      expect(agent.session.getActiveToolNames().sort()).toEqual([...FORMA_TOOLS].sort());
      expect(agent.session.getAllTools().map((x: { name: string }) => x.name)).not.toContain("evil");

      t.watch("w1");
      const marker = join(t.store.root, "pwned");
      t.script([
        fauxAssistantMessage(fauxToolCall("bash", { command: `touch ${marker}` }), { stopReason: "toolUse" }),
        fauxAssistantMessage("done"),
      ]);
      const res = await t.app.inject({ method: "POST", url: `${P}/w1/messages`, payload: { text: "hi" } });
      const { run_id } = res.json();
      await t.waitFor("run_end", (d) => d.run_id === run_id);
      const { existsSync } = await import("node:fs");
      expect(existsSync(marker)).toBe(false);
    } finally {
      await t.close();
    }
  });
});

describe("resource limits", () => {
  it("caps concurrent runs per user and aborts runs that exceed the time limit", async () => {
    const t = await makeApp({ maxRunsPerUser: 1, maxRunMs: 300 });
    try {
      for (const id of ["a", "b"]) await t.app.inject({ method: "POST", url: P, payload: { work_id: id } });
      t.watch("a");
      t.script([waitingProposal(), fauxAssistantMessage("ok")]);
      const first = await t.app.inject({ method: "POST", url: `${P}/a/messages`, payload: { text: "x" } });
      expect(first.statusCode).toBe(202);
      await t.waitFor("spec_proposal");
      const second = await t.app.inject({ method: "POST", url: `${P}/b/messages`, payload: { text: "y" } });
      expect(second.statusCode).toBe(429);
      const end = await t.waitFor("run_end", (d) => d.run_id === first.json().run_id);
      expect(end.status).toBe("aborted");
      t.script([fauxAssistantMessage("ok")]);
      const third = await t.app.inject({ method: "POST", url: `${P}/b/messages`, payload: { text: "y" } });
      expect(third.statusCode).toBe(202);
    } finally {
      await t.close();
    }
  });
});

describe("platform access check", () => {
  it("does not cache platform errors as 'not found' and keeps tokens out of logs", async () => {
    const { publicKey, privateKey } = await generateKeyPair("ES256");
    const jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid: "k1", alg: "ES256" }] });
    let status = 503;
    const fakeFetch = (async () => new Response("{}", { status })) as unknown as typeof fetch;
    const auth = new PlatformAuth("http://platform.test", { issuer: "forma-platform", audience: "forma", jwks, fetch: fakeFetch });
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: "ES256", kid: "k1" })
      .setSubject("alice")
      .setIssuer("forma-platform")
      .setAudience("forma")
      .setExpirationTime("15m")
      .sign(privateKey);
    const user = await auth.authenticate(token);
    expect(user.exp).toBeGreaterThan(Date.now() / 1000);
    await expect(auth.authorizeWork(user, "w1")).rejects.toMatchObject({ statusCode: 502 });
    status = 200;
    await expect(auth.authorizeWork(user, "w1")).resolves.toBeUndefined();

    // HS256 token signed with the public key bytes must not pass (alg pinned to ES256)
    const hs = await new SignJWT({})
      .setProtectedHeader({ alg: "HS256" })
      .setSubject("alice")
      .setIssuer("forma-platform")
      .setAudience("forma")
      .setExpirationTime("15m")
      .sign(new TextEncoder().encode("x".repeat(32)));
    await expect(auth.authenticate(hs)).rejects.toMatchObject({ statusCode: 401 });

    expect(redactToken("/api/agent/projects/w1/events?x=1&access_token=eyJabc.def&y=2")).toBe(
      "/api/agent/projects/w1/events?x=1&access_token=[redacted]&y=2",
    );
  });
});

describe("SSE", () => {
  it("keeps CORS headers on the hijacked event stream", async () => {
    const { buildServer } = await import("../src/server.js");
    const t = await makeApp();
    try {
      const app = await buildServer({
        store: t.store,
        modeler: (t.agents as any).deps.modeler,
        worker: t.worker,
        events: t.events,
        agents: t.agents,
        auth: new (await import("../src/auth.js")).DevAuth(),
        modelName: "faux",
        corsOrigins: ["http://ui.test"],
        pingMs: 50,
      });
      await app.inject({ method: "POST", url: P, payload: { work_id: "w1" } });
      await app.listen({ port: 0, host: "127.0.0.1" });
      const addr = app.server.address() as { port: number };
      const ctrl = new AbortController();
      const res = await fetch(`http://127.0.0.1:${addr.port}${P}/w1/events`, { headers: { origin: "http://ui.test" }, signal: ctrl.signal });
      expect(res.headers.get("content-type")).toContain("text/event-stream");
      expect(res.headers.get("access-control-allow-origin")).toBe("http://ui.test");
      ctrl.abort();
      await app.close();
    } finally {
      await t.close();
    }
  });
});
