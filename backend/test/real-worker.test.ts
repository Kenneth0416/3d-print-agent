import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { HttpWorkerClient } from "../src/worker/http.js";
import { makeApp } from "./helpers.js";

// Runs only against a live forma-worker: FORMA_WORKER_URL=http://localhost:8090 npm test
const url = process.env.FORMA_WORKER_URL;
const P = "/api/agent/projects";
const SCRIPT = `w = 60  # [20..120, step=1] mm: 宽度
d = 40  # [20..120, step=1] mm: 深度
body = box(w, d, 20, z0=0)`;

describe.skipIf(!url)("against a real forma-worker", () => {
  let t: Awaited<ReturnType<typeof makeApp>>;
  beforeAll(async () => {
    t = await makeApp({ worker: new HttpWorkerClient(url!) });
    t.watch("real1");
  });
  afterAll(async () => t?.close());

  it("agent commit, lock gate, print check, export", async () => {
    const created = await t.app.inject({
      method: "POST",
      url: P,
      payload: {
        work_id: "real1",
        spec: { dimensions: [{ id: "w", label: "宽度", target_mm: 60, tol_mm: 0.2, locked: true, measure: { kind: "size", part: "body", axis: "x" } }] },
      },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json().printer).toBe("bambu_p1s");

    t.script([
      fauxAssistantMessage(fauxToolCall("model_apply", { script: SCRIPT, note: "盒子" }), { stopReason: "toolUse" }),
      fauxAssistantMessage(fauxToolCall("params_set", { values: { w: 80 } }), { stopReason: "toolUse" }),
      (ctx) => {
        expect(JSON.stringify(ctx.messages.at(-1))).toContain("locked dimension");
        return fauxAssistantMessage(fauxToolCall("model_query", { what: "section", part: "body", z: 10 }), { stopReason: "toolUse" });
      },
      fauxAssistantMessage(fauxToolCall("print_check", {}), { stopReason: "toolUse" }),
      fauxAssistantMessage("完成。"),
    ]);
    const run = await t.app.inject({ method: "POST", url: `${P}/real1/messages`, payload: { text: "做个盒子" } });
    const end = await t.waitFor("run_end", (d) => d.run_id === run.json().run_id, 60000);
    expect(end.status).toBe("done");
    const proj = (await t.app.inject({ method: "GET", url: `${P}/real1` })).json();
    expect(proj.head.rev).toBe(1);
    expect(proj.head.stats.bbox_mm.map(Math.round)).toEqual([60, 40, 20]);
    expect(proj.head.params.map((p: { name: string }) => p.name)).toEqual(["w", "d"]);
    expect(proj.head.acceptance.find((a: { id: string }) => a.id === "w")).toMatchObject({ pass: true, locked: true });
    expect(proj.head.check.status).not.toBe("pending");
    const glb = await t.app.inject({ method: "GET", url: proj.head.glb_url });
    expect(glb.rawPayload.subarray(0, 4).toString()).toBe("glTF");
    const section = await t.waitFor("tool_end", (d) => d.tool === "model_query");
    expect(section.ok).toBe(true);
    const exp = await t.app.inject({ method: "GET", url: `${P}/real1/export?format=stl` });
    expect(exp.statusCode).toBe(200);
    expect(exp.rawPayload.length).toBeGreaterThan(100);
  }, 90000);
});
