import { describe, expect, it } from "vitest";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";
import { PlatformAuth } from "../src/auth.js";
import { makeApp } from "./helpers.js";

async function setup() {
  const { publicKey, privateKey } = await generateKeyPair("ES256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "ES256" };
  const jwks = createLocalJWKSet({ keys: [jwk] });
  const sign = (sub: string, opts: { aud?: string; iss?: string; exp?: string } = {}) =>
    new SignJWT({ handle: sub, role: "user", sid: "s1" })
      .setProtectedHeader({ alg: "ES256", kid: "k1" })
      .setSubject(sub)
      .setIssuer(opts.iss ?? "forma-platform")
      .setAudience(opts.aud ?? "forma")
      .setIssuedAt()
      .setExpirationTime(opts.exp ?? "15m")
      .sign(privateKey);
  const calls: string[] = [];
  const fakeFetch = (async (url: string, init?: RequestInit) => {
    calls.push(`${url} ${(init?.headers as Record<string, string>)?.authorization?.slice(0, 10)}`);
    const owner = String(url).endsWith("/api/works/w-alice");
    const auth = (init?.headers as Record<string, string>)?.authorization ?? "";
    return new Response(JSON.stringify(owner ? { id: "w-alice", canEdit: true } : { error: "not found" }), {
      status: owner && auth.length > 20 ? 200 : 404,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  const auth = new PlatformAuth("http://platform.test", { issuer: "forma-platform", audience: "forma", jwks, fetch: fakeFetch });
  return { auth, sign, calls };
}

describe("platform auth", () => {
  it("verifies ES256 tokens and checks work access through platform", async () => {
    const { auth, sign, calls } = await setup();
    const user = await auth.authenticate(await sign("alice"));
    expect(user).toMatchObject({ id: "alice", handle: "alice", role: "user" });
    await auth.authorizeWork(user, "w-alice");
    await auth.authorizeWork(user, "w-alice"); // cached
    expect(calls).toHaveLength(1);
    await expect(auth.authorizeWork(user, "w-bob")).rejects.toMatchObject({ statusCode: 404 });
    await expect(auth.authenticate(await sign("alice", { aud: "other" }))).rejects.toMatchObject({ statusCode: 401 });
    await expect(auth.authenticate(undefined)).rejects.toMatchObject({ statusCode: 401 });
  });

  it("protects every project route, accepts access_token for SSE", async () => {
    const { auth, sign } = await setup();
    const t = await makeApp({ auth });
    try {
      const token = await sign("alice");
      const noAuth = await t.app.inject({ method: "POST", url: "/api/agent/projects", payload: { work_id: "w-alice" } });
      expect(noAuth.statusCode).toBe(401);
      const created = await t.app.inject({
        method: "POST",
        url: "/api/agent/projects",
        payload: { work_id: "w-alice" },
        headers: { authorization: `Bearer ${token}` },
      });
      expect(created.statusCode).toBe(201);
      const other = await t.app.inject({
        method: "POST",
        url: "/api/agent/projects",
        payload: { work_id: "w-bob" },
        headers: { authorization: `Bearer ${token}` },
      });
      expect(other.statusCode).toBe(404);
      const viaQuery = await t.app.inject({ method: "GET", url: `/api/agent/projects/w-alice?access_token=${token}` });
      expect(viaQuery.statusCode).toBe(200);
      const health = await t.app.inject({ method: "GET", url: "/api/agent/health" });
      expect(health.json()).toMatchObject({ ok: true, worker: true });
    } finally {
      await t.close();
    }
  });
});
