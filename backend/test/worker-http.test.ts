import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { HttpWorkerClient } from "../src/worker/http.js";

// A fake forma-worker speaking the /v1 contract, to pin the client's error mapping.
let server: Server;
let base = "";

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const json = (status: number, data: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(data));
      };
      if (req.url === "/health") return json(200, { status: "ok" });
      if (req.url === "/v1/spec") {
        res.writeHead(200, { "content-type": "text/plain" });
        return res.end("Forma-Pipe guide");
      }
      const b = body ? JSON.parse(body) : {};
      if (req.url === "/v1/eval") {
        if (b.script === "slow") return json(504, { ok: false, error: "timed out", kind: "timeout" });
        if (b.script === "bad") return json(422, { ok: false, error: "line 1: unexpected token", kind: "eval" });
        return json(200, {
          ok: true,
          params: [],
          parts: { a: { volume_mm3: 1, bbox_min_mm: [0, 0, 0], bbox_max_mm: [1, 1, 1], size_mm: [1, 1, 1], watertight: true } },
          bbox_mm: { min: [0, 0, 0], max: [1, 1, 1], size: [1, 1, 1] },
          volume_mm3: 1,
        });
      }
      if (req.url === "/v1/export") {
        res.writeHead(200, { "content-type": "model/stl", "content-disposition": 'attachment; filename="part.stl"' });
        return res.end(Buffer.from("solid x"));
      }
      json(404, { ok: false, error: "nope", kind: "bad_request" });
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterAll(() => server.close());

describe("HttpWorkerClient", () => {
  it("maps worker responses and errors", async () => {
    const c = new HttpWorkerClient(base);
    expect(await c.health()).toBe(true);
    expect(await c.languageGuide()).toBe("Forma-Pipe guide");
    const ok = await c.eval({ script: "x" });
    expect(ok.ok).toBe(true);
    expect(await c.eval({ script: "bad" })).toMatchObject({ ok: false, kind: "eval", error: "line 1: unexpected token" });
    expect(await c.eval({ script: "slow" })).toMatchObject({ ok: false, kind: "timeout" });
    const ex = await c.export({ script: "x", format: "stl" });
    expect(ex).toMatchObject({ ok: true, contentType: "model/stl", filename: "part.stl" });
  });

  it("reports an unreachable worker", async () => {
    const c = new HttpWorkerClient("http://127.0.0.1:1");
    expect(await c.eval({ script: "x" })).toMatchObject({ ok: false, kind: "unavailable" });
    expect(await c.health()).toBe(false);
  });
});
