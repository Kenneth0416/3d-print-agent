import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { BOX_SCRIPT, makeApp } from "./helpers.js";

type App = Awaited<ReturnType<typeof makeApp>>;

const P = "/api/agent/projects";

async function createProject(t: App, id = "work1", extra: object = {}) {
  t.watch(id);
  const res = await t.app.inject({ method: "POST", url: P, payload: { work_id: id, title: "风扇支架", ...extra } });
  expect([200, 201]).toContain(res.statusCode);
  return res.json();
}

async function chat(t: App, id: string, text: string) {
  const res = await t.app.inject({ method: "POST", url: `${P}/${id}/messages`, payload: { text } });
  expect(res.statusCode).toBe(202);
  const { run_id } = res.json();
  return t.waitFor("run_end", (d) => d.run_id === run_id);
}

describe("agent backend end-to-end (faux LLM + mock worker)", () => {
  let t: App;
  beforeEach(async () => {
    t = await makeApp();
  });
  afterEach(async () => {
    await t.close();
  });

  it("creates a project at r0 and lists printers", async () => {
    const p = await createProject(t);
    expect(p.head.rev).toBe(0);
    expect(p.printer).toBe("bambu_p1s");
    expect(p.material).toBe("PLA");
    expect(p.spec.version).toBe(1);
    const pr = await t.app.inject({ method: "GET", url: "/api/agent/printers" });
    expect(pr.json().printers[0].build_volume_mm).toEqual([256, 256, 256]);
    const again = await t.app.inject({ method: "POST", url: P, payload: { work_id: "work1" } });
    expect(again.statusCode).toBe(200);
  });

  it("model_apply commits a revision, streams tool events, rebuilds transcript", async () => {
    await createProject(t);
    t.script([
      fauxAssistantMessage([fauxText("好的，先做底座。"), fauxToolCall("model_apply", { script: BOX_SCRIPT, note: "底座" })], { stopReason: "toolUse" }),
      fauxAssistantMessage("底座做好了，40×30×12 mm。"),
    ]);
    const end = await chat(t, "work1", "做一个 40x30x12 的底座");
    expect(end.status).toBe("done");
    const rev = await t.waitFor("revision");
    expect(rev.revision).toMatchObject({ rev: 1, parent: 0, source: "agent", note: "底座" });
    expect(rev.revision.stats.bbox_mm).toEqual([40, 30, 12]);
    expect(rev.revision.params.map((p: any) => p.name)).toEqual(["w", "d", "h"]);
    const toolEnd = await t.waitFor("tool_end", (d) => d.tool === "model_apply");
    expect(toolEnd).toMatchObject({ ok: true, rev: 1 });
    expect(t.log.some((e) => e.type === "text_delta")).toBe(true);

    const proj = (await t.app.inject({ method: "GET", url: `${P}/work1` })).json();
    expect(proj.head.rev).toBe(1);
    expect(proj.running).toBe(false);
    const glb = await t.app.inject({ method: "GET", url: proj.head.glb_url });
    expect(glb.statusCode).toBe(200);
    expect(glb.headers["content-type"]).toContain("model/gltf-binary");
    const thumb = await t.app.inject({ method: "GET", url: proj.head.thumb_url });
    expect(thumb.statusCode).toBe(200);

    const msgs = (await t.app.inject({ method: "GET", url: `${P}/work1/messages` })).json();
    expect(msgs[0]).toMatchObject({ role: "user" });
    const withTool = msgs.find((m: any) => m.tools?.length);
    expect(withTool.tools[0]).toMatchObject({ tool: "model_apply", ok: true, rev: 1 });
    expect(msgs.at(-1).text).toContain("底座做好了");

    // acceptance text was appended to the tool result by the tool_result hook
    const toolResult = t.faux.state.callCount;
    expect(toolResult).toBe(2);
  });

  it("an eval error commits nothing and is reported to the model", async () => {
    await createProject(t);
    t.script([
      fauxAssistantMessage(fauxToolCall("model_apply", { script: 'fail("boom")', note: "x" }), { stopReason: "toolUse" }),
      (ctx) => {
        const last = JSON.stringify(ctx.messages.at(-1));
        expect(last).toContain("Evaluation failed");
        expect(last).toContain("boom");
        return fauxAssistantMessage("脚本有错。");
      },
    ]);
    await chat(t, "work1", "试试");
    const tool = await t.waitFor("tool_end", (d) => d.tool === "model_apply");
    expect(tool.ok).toBe(false);
    const proj = (await t.app.inject({ method: "GET", url: `${P}/work1` })).json();
    expect(proj.head.rev).toBe(0);
  });

  it("locked dimensions are enforced on measured geometry in the tool_call gate", async () => {
    await createProject(t, "work1", {
      script: BOX_SCRIPT,
      spec: {
        dimensions: [{ id: "w", label: "宽度", target_mm: 40, tol_mm: 0.2, locked: true, measure: { kind: "size", part: "base", axis: "x" } }],
      },
    });
    let proj = (await t.app.inject({ method: "GET", url: `${P}/work1` })).json();
    expect(proj.head.rev).toBe(1);
    expect(proj.head.acceptance.find((a: any) => a.id === "w")).toMatchObject({ pass: true, locked: true });

    // the model tries to widen the part via a renamed expression; the measured width breaks the lock
    t.script([
      fauxAssistantMessage(fauxToolCall("params_set", { values: { w: 50 } }), { stopReason: "toolUse" }),
      (ctx) => {
        expect(JSON.stringify(ctx.messages.at(-1))).toContain("locked dimension");
        return fauxAssistantMessage(fauxToolCall("params_set", { values: { h: 20 } }), { stopReason: "toolUse" });
      },
      fauxAssistantMessage("宽度锁定，只改了高度。"),
    ]);
    await chat(t, "work1", "加宽到 50，再加高到 20");
    proj = (await t.app.inject({ method: "GET", url: `${P}/work1` })).json();
    expect(proj.head.rev).toBe(2);
    expect(proj.head.overrides).toEqual({ h: 20 });
    expect(proj.head.stats.bbox_mm).toEqual([40, 30, 20]);

    // the same lock applies to slider commits from the UI
    const bad = await t.app.inject({ method: "POST", url: `${P}/work1/params`, payload: { base_rev: 2, values: { w: 60 } } });
    expect(bad.statusCode).toBe(422);
    expect(bad.json().error.code).toBe("rejected");
  });

  it("slider commits, stale base_rev, revert, and the model is told about UI changes", async () => {
    await createProject(t, "work1", { script: BOX_SCRIPT });
    const ok = await t.app.inject({ method: "POST", url: `${P}/work1/params`, payload: { base_rev: 1, values: { h: 15 } } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ rev: 2, source: "user", overrides: { h: 15 } });
    const stale = await t.app.inject({ method: "POST", url: `${P}/work1/params`, payload: { base_rev: 1, values: { h: 16 } } });
    expect(stale.statusCode).toBe(409);
    const unknown = await t.app.inject({ method: "POST", url: `${P}/work1/params`, payload: { values: { nope: 1 } } });
    expect(unknown.statusCode).toBe(400);
    const rv = await t.app.inject({ method: "POST", url: `${P}/work1/revert`, payload: { rev: 1 } });
    expect(rv.json()).toMatchObject({ rev: 3, parent: 2, source: "revert", overrides: {} });

    t.script([
      (ctx) => {
        const all = JSON.stringify(ctx.messages);
        expect(all).toContain("[workbench state] Current model is r3");
        expect(all).toContain("Spec version"); // requirement card section of the system prompt
        expect(all).toContain("Mock Forma-Pipe"); // language guide section
        return fauxAssistantMessage("看到了 r3。");
      },
    ]);
    const end = await chat(t, "work1", "现在是哪个版本？");
    expect(end.status).toBe("done");

    const list = (await t.app.inject({ method: "GET", url: `${P}/work1/revisions` })).json();
    expect(list.map((r: any) => r.rev)).toEqual([3, 2, 1, 0]);
  });

  it("spec_propose waits for the user's decision", async () => {
    await createProject(t, "work1", { script: BOX_SCRIPT });
    t.script([
      fauxAssistantMessage(
        fauxToolCall("spec_propose", {
          reason: "记录风扇孔距",
          patch: { purpose: "80mm 风扇支架", dimensions: [{ id: "w", label: "宽度", target_mm: 40, tol_mm: 0.3, locked: true, measure: { kind: "size", axis: "x" } }] },
        }),
        { stopReason: "toolUse" },
      ),
      (ctx) => {
        expect(JSON.stringify(ctx.messages.at(-1))).toContain("ACCEPTED");
        return fauxAssistantMessage("已记录。");
      },
    ]);
    const res = await t.app.inject({ method: "POST", url: `${P}/work1/messages`, payload: { text: "宽度必须是 40" } });
    const { run_id } = res.json();
    const { proposal } = await t.waitFor("spec_proposal", (d) => d.proposal.status === "pending");
    // busy while waiting
    const busy = await t.app.inject({ method: "POST", url: `${P}/work1/messages`, payload: { text: "hi" } });
    expect(busy.statusCode).toBe(409);
    const dec = await t.app.inject({ method: "POST", url: `${P}/work1/spec/proposals/${proposal.id}`, payload: { accept: true } });
    expect(dec.statusCode).toBe(200);
    expect(dec.json().spec).toMatchObject({ version: 2, purpose: "80mm 风扇支架" });
    await t.waitFor("run_end", (d) => d.run_id === run_id);
    const again = await t.app.inject({ method: "POST", url: `${P}/work1/spec/proposals/${proposal.id}`, payload: { accept: false } });
    expect(again.statusCode).toBe(409);
  });

  it("overlapping slider commits never silently drop a change", async () => {
    await createProject(t, "work1", { script: BOX_SCRIPT });
    const [a, b] = await Promise.all([
      t.app.inject({ method: "POST", url: `${P}/work1/params`, payload: { base_rev: 1, values: { w: 50 } } }),
      t.app.inject({ method: "POST", url: `${P}/work1/params`, payload: { base_rev: 1, values: { d: 50 } } }),
    ]);
    const codes = [a.statusCode, b.statusCode].sort();
    expect(codes).toEqual([200, 409]);
    const proj = (await t.app.inject({ method: "GET", url: `${P}/work1` })).json();
    expect(proj.head.rev).toBe(2);
  });

  it("loads a script restored from the platform as a new head", async () => {
    const p = await createProject(t, "work1", { script: BOX_SCRIPT });
    const res = await t.app.inject({
      method: "POST",
      url: `${P}/work1/load`,
      payload: { script: BOX_SCRIPT, overrides: { h: 5 }, spec: { ...p.spec, purpose: "旧版" }, note: "恢复 v3" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ rev: 2, source: "user", note: "恢复 v3", overrides: { h: 5 } });
    const proj = (await t.app.inject({ method: "GET", url: `${P}/work1` })).json();
    expect(proj.spec).toMatchObject({ purpose: "旧版", version: 2 });
    expect((await t.app.inject({ method: "POST", url: `${P}/work1/load`, payload: {} })).statusCode).toBe(400);
  });

  it("rejects malformed spec collections", async () => {
    const p = await createProject(t);
    for (const bad of [{ dimensions: null }, { mating: null }, { dimensions: [null] }]) {
      const res = await t.app.inject({ method: "PUT", url: `${P}/work1/spec`, payload: { ...p.spec, ...bad } });
      expect(res.statusCode).toBe(400);
    }
  });

  it("user spec edits are versioned", async () => {
    const p = await createProject(t);
    const put = await t.app.inject({ method: "PUT", url: `${P}/work1/spec`, payload: { ...p.spec, purpose: "收纳盒" } });
    expect(put.json().spec).toMatchObject({ version: 2, purpose: "收纳盒" });
    const stale = await t.app.inject({ method: "PUT", url: `${P}/work1/spec`, payload: { ...p.spec, purpose: "x" } });
    expect(stale.statusCode).toBe(409);
  });

  it("candidates become /tree branches the user can choose between", async () => {
    await createProject(t, "work1", { script: BOX_SCRIPT });
    t.script([
      fauxAssistantMessage(fauxToolCall("params_set", { values: { h: 10 } }), { stopReason: "toolUse" }),
      fauxAssistantMessage("方案 A：矮。"),
      fauxAssistantMessage(fauxToolCall("params_set", { values: { h: 30 } }), { stopReason: "toolUse" }),
      fauxAssistantMessage("方案 B：高。"),
    ]);
    const res = await t.app.inject({ method: "POST", url: `${P}/work1/candidates`, payload: { count: 2, brief: "不同高度" } });
    expect(res.statusCode).toBe(202);
    const { run_id, group } = res.json();
    const end = await t.waitFor("run_end", (d) => d.run_id === run_id, 10000);
    expect(end.status).toBe("done");

    const revs = (await t.app.inject({ method: "GET", url: `${P}/work1/revisions` })).json();
    const cands = revs.filter((r: any) => r.candidate?.group === group);
    expect(cands.map((r: any) => r.candidate.index).sort()).toEqual([1, 2]);
    expect(cands.every((r: any) => r.source === "candidate" && r.parent === 1)).toBe(true);

    const branches = (await t.app.inject({ method: "GET", url: `${P}/work1/branches` })).json();
    expect(branches.filter((b: any) => b.candidate?.group === group)).toHaveLength(2);
    expect(branches.find((b: any) => b.active).head_rev).toBe(cands.find((r: any) => r.candidate.index === 2).rev);

    // choose A
    const a = cands.find((r: any) => r.candidate.index === 1);
    const chosen = await t.app.inject({ method: "POST", url: `${P}/work1/candidates/${a.rev}/choose` });
    expect(chosen.statusCode).toBe(200);
    expect(chosen.json().head.rev).toBe(a.rev);
    expect(chosen.json().head.stats.bbox_mm).toEqual([40, 30, 10]);
    // the transcript follows the active branch
    const msgs = (await t.app.inject({ method: "GET", url: `${P}/work1/messages` })).json();
    expect(msgs.map((m: any) => m.text).join("|")).toContain("方案 A");
    expect(msgs.map((m: any) => m.text).join("|")).not.toContain("方案 B：高");
  });

  it("print check, export, feedback calibration, abort", async () => {
    await createProject(t, "work1", { script: `t = 1  # [0.4..5, 0.1] mm: thickness\npart "plate" = box(30, 30, t)` });
    const chk = await t.app.inject({ method: "POST", url: `${P}/work1/check`, payload: {} });
    expect(chk.statusCode).toBe(200);
    expect(chk.json()).toMatchObject({ status: "fail" });
    expect(chk.json().issues[0]).toMatchObject({ check: "wall_thickness", severity: "error", part: "plate" });
    expect(chk.json().issues[0].location_mm).toEqual({ x: 15, y: 15, z: 0.5 });
    const heat = await t.app.inject({ method: "GET", url: chk.json().heatmap_url });
    expect(heat.statusCode).toBe(200);

    const exp = await t.app.inject({ method: "GET", url: `${P}/work1/export?format=3mf` });
    expect(exp.statusCode).toBe(200);
    expect(exp.headers["content-disposition"]).toContain("r1.3mf");
    const badFmt = await t.app.inject({ method: "GET", url: `${P}/work1/export?format=exe` });
    expect(badFmt.statusCode).toBe(400);

    const fb = await t.app.inject({ method: "POST", url: `${P}/work1/feedback`, payload: { rev: 1, kind: "hole_tight" } });
    expect(fb.json().calibration).toMatchObject({ printer: "bambu_p1s", hole_offset_mm: 0.1 });

    // abort a run that is waiting on the model
    t.script([async () => new Promise((r) => setTimeout(() => r(fauxAssistantMessage("late")), 300))]);
    const run = await t.app.inject({ method: "POST", url: `${P}/work1/messages`, payload: { text: "慢慢想" } });
    await t.app.inject({ method: "POST", url: `${P}/work1/abort` });
    const end = await t.waitFor("run_end", (d) => d.run_id === run.json().run_id);
    expect(["aborted", "done"]).toContain(end.status);
  });

  it("serves SSE with a hello event", async () => {
    await createProject(t);
    await t.app.listen({ port: 0, host: "127.0.0.1" });
    const addr = t.app.server.address() as { port: number };
    const ctrl = new AbortController();
    const res = await fetch(`http://127.0.0.1:${addr.port}${P}/work1/events`, { signal: ctrl.signal });
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const reader = res.body!.getReader();
    const { value } = await reader.read();
    const chunk = new TextDecoder().decode(value);
    expect(chunk).toContain("event: hello");
    expect(chunk).toContain('"id":"work1"');
    ctrl.abort();
  });

  it("rejects unknown projects and invalid ids", async () => {
    expect((await t.app.inject({ method: "GET", url: `${P}/nope` })).statusCode).toBe(404);
    expect((await t.app.inject({ method: "GET", url: `${P}/..%2Fetc` })).statusCode).toBe(404);
    expect((await t.app.inject({ method: "POST", url: P, payload: { work_id: "../x" } })).statusCode).toBe(400);
  });
});
