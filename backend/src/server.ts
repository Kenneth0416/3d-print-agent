import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import { AuthError, bearerFrom, type Auth, type User } from "./auth.js";
import type { AgentManager } from "./agent/manager.js";
import { BusyError, type ProjectAgent } from "./agent/project-agent.js";
import type { EventHub } from "./events.js";
import type { Modeler } from "./modeler.js";
import { defaultSpec, validateSpec } from "./spec.js";
import { isValidProjectId, type ProjectMeta, type ProjectStore } from "./store/project-store.js";
import type { Project, RevisionSummary, Spec } from "./types.js";
import type { WorkerClient } from "./worker/types.js";

export type ServerDeps = {
  store: ProjectStore;
  modeler: Modeler;
  worker: WorkerClient;
  events: EventHub;
  agents: AgentManager;
  auth: Auth;
  modelName: string;
  corsOrigins?: string[];
  logger?: boolean;
  pingMs?: number;
  /** Agent runs one user may have going at once across all their works (LLM cost guard). */
  maxRunsPerUser?: number;
};

declare module "fastify" {
  interface FastifyRequest {
    user?: User;
  }
}

class HttpError extends Error {
  constructor(
    public statusCode: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

const FEEDBACK_STEP_MM = 0.1;
const EXPORT_FORMATS = new Set(["stl", "3mf", "step", "glb", "obj"]);

export async function buildServer(deps: ServerDeps): Promise<FastifyInstance> {
  const { store, modeler, worker, events, agents, auth } = deps;
  const app = Fastify({
    logger: deps.logger
      ? {
          serializers: {
            // EventSource puts the bearer token in ?access_token=; keep it out of the logs
            req: (req: FastifyRequest) => ({
              method: req.method,
              url: redactToken(req.url),
              host: req.hostname,
              remoteAddress: req.ip,
            }),
          },
        }
      : false,
    bodyLimit: 2 * 1024 * 1024,
  });
  if (deps.corsOrigins?.length) await app.register(cors, { origin: deps.corsOrigins, credentials: true });

  app.setErrorHandler((err: Error & { statusCode?: number; code?: string; validation?: unknown }, _req, reply) => {
    if (err instanceof HttpError) return reply.code(err.statusCode).send({ error: { code: err.code, message: err.message } });
    if (err instanceof AuthError)
      return reply.code(err.statusCode).send({ error: { code: err.statusCode === 401 ? "unauthorized" : "not_found", message: err.message } });
    if (err instanceof BusyError) return reply.code(409).send({ error: { code: "busy", message: err.message } });
    if (err.validation) return reply.code(400).send({ error: { code: "bad_request", message: err.message } });
    const status = err.statusCode && err.statusCode >= 400 && err.statusCode < 600 ? err.statusCode : 500;
    if (status === 500) app.log.error(err);
    return reply.code(status).send({ error: { code: status === 500 ? "internal" : (err.code ?? "error"), message: err.message } });
  });

  // ---------------------------------------------------------------- helpers
  async function authed(req: FastifyRequest): Promise<User> {
    if (!req.user) req.user = await auth.authenticate(bearerFrom(req.headers.authorization, req.query));
    return req.user;
  }

  async function projectFor(req: FastifyRequest, id: string): Promise<{ user: User; meta: ProjectMeta }> {
    if (!isValidProjectId(id)) throw new HttpError(404, "not_found", "project not found");
    const user = await authed(req);
    await auth.authorizeWork(user, id);
    const meta = await store.getMeta(id);
    if (!meta) throw new HttpError(404, "not_found", "project not found; create it with POST /api/agent/projects");
    return { user, meta };
  }

  async function agentFor(req: FastifyRequest, id: string): Promise<{ user: User; meta: ProjectMeta; agent: ProjectAgent }> {
    const { user, meta } = await projectFor(req, id);
    return { user, meta, agent: await agents.get(id) };
  }

  async function projectView(meta: ProjectMeta, agent: ProjectAgent): Promise<Project> {
    const fresh = (await store.getMeta(meta.id)) ?? meta;
    const head = await store.getRevision(meta.id, agent.head().rev);
    if (!head) throw new HttpError(500, "internal", `head revision r${agent.head().rev} missing`);
    return {
      id: fresh.id,
      title: fresh.title,
      printer: fresh.printer,
      material: fresh.material,
      spec: fresh.spec,
      proposals: fresh.proposals,
      head: modeler.toRevision(meta.id, head, agent.entryOfRev(head.rev) ?? agent.leafId()),
      branches: agent.branches(),
      running: agent.running,
    };
  }

  async function revisionOr404(id: string, rev: number) {
    const r = await store.getRevision(id, rev);
    if (!r) throw new HttpError(404, "not_found", `revision r${rev} not found`);
    return r;
  }

  function parseRev(v: unknown): number {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0) throw new HttpError(400, "bad_request", "rev must be a non-negative integer");
    return n;
  }

  function commitError(err: { error: { kind: string; error: string; line?: number } }) {
    const code = err.error.kind === "bounds" ? "rejected" : err.error.kind === "unavailable" ? "worker_unavailable" : "eval_failed";
    return new HttpError(err.error.kind === "unavailable" ? 502 : 422, code, err.error.error);
  }

  async function defaultPrinter(): Promise<{ printer: string; material: string }> {
    const p = await worker.printers();
    return {
      printer: p.default_printer ?? p.printers[0]?.id ?? "bambu_p1s",
      material: p.materials.find((m) => m.id.toLowerCase() === "pla")?.id ?? p.materials[0]?.id ?? "PLA",
    };
  }

  // per-user concurrent runs: userId -> project ids where that user started a run
  const userRuns = new Map<string, Set<string>>();
  async function reserveRun(user: User, projectId: string) {
    const max = deps.maxRunsPerUser ?? 3;
    const set = userRuns.get(user.id) ?? new Set<string>();
    for (const pid of set) if (!(await agents.peek(pid))?.running) set.delete(pid);
    if (set.size >= max && !set.has(projectId))
      throw new HttpError(429, "too_many_runs", `at most ${max} agent runs at a time; wait for one to finish or abort it`);
    // claimed synchronously after the check; a claim whose run did not start is pruned on the next call
    set.add(projectId);
    userRuns.set(user.id, set);
  }

  const P = "/api/agent";

  // ---------------------------------------------------------------- misc
  app.get(`${P}/health`, async () => ({ ok: true, worker: await worker.health(), model: deps.modelName }));

  app.get(`${P}/printers`, async () => {
    const p = await worker.printers();
    return { printers: p.printers.map(({ id, name, build_volume_mm }) => ({ id, name, build_volume_mm })), materials: p.materials };
  });

  // ---------------------------------------------------------------- projects
  app.post(`${P}/projects`, async (req, reply) => {
    const body = (req.body ?? {}) as { work_id?: string; title?: string; printer?: string; material?: string; spec?: Spec; script?: string };
    const id = body.work_id;
    if (!id || !isValidProjectId(id)) throw new HttpError(400, "bad_request", "work_id is required ([A-Za-z0-9_-], ≤64)");
    const user = await authed(req);
    await auth.authorizeWork(user, id);
    const created = await store.withLock(`create:${id}`, async () => {
      if (await store.exists(id)) return false;
      const d = await defaultPrinter();
      const spec = body.spec ? { ...defaultSpec(), ...body.spec, version: 1 } : defaultSpec();
      const errs = validateSpec(spec);
      if (errs.length) throw new HttpError(400, "bad_request", errs.join("; "));
      const meta = await store.create({
        id,
        owner: user.id,
        title: body.title,
        printer: body.printer ?? d.printer,
        material: body.material ?? d.material,
        spec,
      });
      await modeler.createEmptyRevision(id, meta.printer, meta.material);
      return true;
    });
    const meta = (await store.getMeta(id))!;
    const agent = await agents.get(id);
    if (created && body.script?.trim()) {
      const res = await agent.commitUser(() => ({ script: body.script!, overrides: {} }), "user", "初始脚本");
      if (!res.ok) throw commitError(res);
    }
    reply.code(created ? 201 : 200);
    return projectView(meta, agent);
  });

  app.get<{ Params: { id: string } }>(`${P}/projects/:id`, async (req) => {
    const { meta, agent } = await agentFor(req, req.params.id);
    return projectView(meta, agent);
  });

  app.patch<{ Params: { id: string } }>(`${P}/projects/:id`, async (req) => {
    const { meta, agent } = await agentFor(req, req.params.id);
    const b = (req.body ?? {}) as { title?: string; printer?: string; material?: string };
    if (b.printer || b.material) {
      const list = await worker.printers();
      if (b.printer && list.printers.length && !list.printers.some((p) => p.id === b.printer))
        throw new HttpError(400, "bad_request", `unknown printer ${b.printer}`);
      if (b.material && list.materials.length && !list.materials.some((m) => m.id.toLowerCase() === b.material!.toLowerCase()))
        throw new HttpError(400, "bad_request", `unknown material ${b.material}`);
    }
    const next = await store.updateMeta(meta.id, (m) => {
      if (typeof b.title === "string") m.title = b.title.slice(0, 200);
      if (b.printer) m.printer = b.printer;
      if (b.material) m.material = b.material;
    });
    const view = await projectView(next, agent);
    return view;
  });

  // ---------------------------------------------------------------- chat
  app.get<{ Params: { id: string } }>(`${P}/projects/:id/messages`, async (req) => {
    const { agent } = await agentFor(req, req.params.id);
    return agent.messages();
  });

  app.post<{ Params: { id: string } }>(`${P}/projects/:id/messages`, async (req, reply) => {
    const { user, agent } = await agentFor(req, req.params.id);
    const b = (req.body ?? {}) as { text?: string; selection?: { part?: string; point_mm?: { x: number; y: number; z: number } } };
    const text = (b.text ?? "").trim();
    if (!text) throw new HttpError(400, "bad_request", "text is required");
    if (text.length > 8000) throw new HttpError(400, "bad_request", "text too long");
    let prompt = text;
    const sel = b.selection;
    if (sel?.part || sel?.point_mm) {
      const where = [
        sel.part ? `part "${sel.part}"` : "",
        sel.point_mm ? `point (${[sel.point_mm.x, sel.point_mm.y, sel.point_mm.z].map((n) => Number(n).toFixed(2)).join(", ")}) mm` : "",
      ]
        .filter(Boolean)
        .join(", ");
      prompt += `\n\n[The user selected ${where} in the 3D view.]`;
    }
    await reserveRun(user, req.params.id);
    const run_id = agent.startChat(prompt, /^(修复|fix)/i.test(text) ? "fix" : "chat");
    reply.code(202);
    return { run_id };
  });

  app.post<{ Params: { id: string } }>(`${P}/projects/:id/abort`, async (req) => {
    const { agent } = await agentFor(req, req.params.id);
    await agent.abort();
    return { ok: true };
  });

  // ---------------------------------------------------------------- SSE
  app.get<{ Params: { id: string } }>(`${P}/projects/:id/events`, async (req, reply) => {
    const { user, meta, agent } = await agentFor(req, req.params.id);
    const project = await projectView(meta, agent);
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      ...(reply.getHeaders() as Record<string, string>), // CORS headers set by @fastify/cors (hijack skips them otherwise)
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    const send = (type: string, data: unknown) => {
      res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    send("hello", { project });
    const unsubscribe = events.subscribe(meta.id, (e) => send(e.type, e.data));
    const ping = setInterval(() => send("ping", {}), deps.pingMs ?? 20_000);
    // End the stream when the access token expires, so a revoked session or lost access to the work
    // cannot keep reading events; EventSource reconnects with a fresh token and is re-authorized.
    const expiry = user.exp ? setTimeout(() => res.end(), Math.min(2 ** 31 - 1, Math.max(0, user.exp * 1000 - Date.now()))) : undefined;
    const close = () => {
      clearInterval(ping);
      if (expiry) clearTimeout(expiry);
      unsubscribe();
    };
    req.raw.on("close", close);
    res.on("error", close);
  });

  // ---------------------------------------------------------------- revisions
  app.get<{ Params: { id: string } }>(`${P}/projects/:id/revisions`, async (req) => {
    const { meta, agent } = await agentFor(req, req.params.id);
    const all = await store.listRevisions(meta.id);
    return all.map((r): RevisionSummary => {
      const v = modeler.toRevision(meta.id, r, agent.entryOfRev(r.rev) ?? "");
      return {
        rev: v.rev,
        parent: v.parent,
        branch_id: v.branch_id,
        source: v.source,
        note: v.note,
        created_at: v.created_at,
        stats: v.stats,
        thumb_url: v.thumb_url,
        candidate: v.candidate,
        check_status: v.check.status,
        acceptance_pass: v.acceptance.every((a) => a.pass),
      };
    });
  });

  app.get<{ Params: { id: string; rev: string } }>(`${P}/projects/:id/revisions/:rev`, async (req) => {
    const { meta, agent } = await agentFor(req, req.params.id);
    const r = await revisionOr404(meta.id, parseRev(req.params.rev));
    return modeler.toRevision(meta.id, r, agent.entryOfRev(r.rev) ?? "");
  });

  const fileRoute = (name: string, kind: "glb" | "png" | "heatmap", type: string) =>
    app.get<{ Params: { id: string; rev: string } }>(`${P}/projects/:id/revisions/:rev/${name}`, async (req, reply) => {
      const { meta } = await projectFor(req, req.params.id);
      const buf = await store.revisionFile(meta.id, parseRev(req.params.rev), kind);
      if (!buf) throw new HttpError(404, "not_found", `${name} not available`);
      reply.header("cache-control", "private, max-age=31536000, immutable");
      return reply.type(type).send(buf);
    });
  fileRoute("model.glb", "glb", "model/gltf-binary");
  fileRoute("thumb.png", "png", "image/png");
  fileRoute("heatmap.png", "heatmap", "image/png");

  app.get<{ Params: { id: string; key: string } }>(`${P}/projects/:id/renders/:key`, async (req, reply) => {
    const { meta } = await projectFor(req, req.params.id);
    const buf = await store.getRender(meta.id, req.params.key.replace(/\.png$/, ""));
    if (!buf) throw new HttpError(404, "not_found", "render not found");
    return reply.type("image/png").send(buf);
  });

  app.post<{ Params: { id: string } }>(`${P}/projects/:id/params`, async (req) => {
    const { meta, agent } = await agentFor(req, req.params.id);
    const b = (req.body ?? {}) as { base_rev?: number; values?: Record<string, number> };
    const head = agent.head();
    const values = b.values ?? {};
    if (!Object.keys(values).length) throw new HttpError(400, "bad_request", "values is empty");
    const cur = await revisionOr404(meta.id, head.rev);
    const known = new Set(cur.params.map((p) => p.name));
    for (const [k, v] of Object.entries(values)) {
      if (!known.has(k)) throw new HttpError(400, "bad_request", `unknown parameter ${k}`);
      if (typeof v !== "number" || !Number.isFinite(v)) throw new HttpError(400, "bad_request", `${k} must be a number`);
    }
    const note = `参数 ${Object.entries(values).map(([k, v]) => `${k}=${v}`).join(", ")}`;
    const res = await agent.commitUser(
      (h) => ({ script: h.script, overrides: { ...h.overrides, ...values } }),
      "user",
      note,
      b.base_rev ?? head.rev,
    );
    if (!res.ok) throw commitError(res);
    return modeler.toRevision(meta.id, res.revision, agent.leafId());
  });

  app.post<{ Params: { id: string } }>(`${P}/projects/:id/revert`, async (req) => {
    const { meta, agent } = await agentFor(req, req.params.id);
    const rev = parseRev((req.body as { rev?: number } | undefined)?.rev);
    const target = await revisionOr404(meta.id, rev);
    if (!target.script) throw new HttpError(400, "bad_request", "cannot revert to the empty model");
    const res = await agent.commitUser(() => ({ script: target.script, overrides: target.overrides }), "revert", `回退到 r${rev}`);
    if (!res.ok) throw commitError(res);
    return modeler.toRevision(meta.id, res.revision, agent.leafId());
  });

  /** Load a script (e.g. a platform version the user restored) as a new head revision. */
  app.post<{ Params: { id: string } }>(`${P}/projects/:id/load`, async (req) => {
    const { meta, agent } = await agentFor(req, req.params.id);
    const b = (req.body ?? {}) as { script?: string; overrides?: Record<string, number>; spec?: Spec; note?: string };
    if (typeof b.script !== "string" || !b.script.trim()) throw new HttpError(400, "bad_request", "script is required");
    if (b.script.length > 256 * 1024) throw new HttpError(400, "bad_request", "script too long");
    const overrides = b.overrides ?? {};
    for (const [k, v] of Object.entries(overrides))
      if (typeof v !== "number" || !Number.isFinite(v)) throw new HttpError(400, "bad_request", `${k} must be a number`);
    if (agent.running) throw new BusyError();
    if (b.spec) {
      const d = defaultSpec();
      const spec: Spec = { ...d, ...b.spec, constraints: { ...d.constraints, ...(b.spec.constraints ?? {}) } };
      const errs = validateSpec(spec);
      if (errs.length) throw new HttpError(400, "bad_request", errs.join("; "));
      const next = await store.updateMeta(meta.id, (m) => {
        m.spec = { ...spec, version: m.spec.version + 1 };
      });
      events.emit(meta.id, "spec", { spec: next.spec });
    }
    const res = await agent.commitUser(() => ({ script: b.script!, overrides }), "user", (b.note ?? "载入版本").slice(0, 200));
    if (!res.ok) throw commitError(res);
    return modeler.toRevision(meta.id, res.revision, agent.leafId());
  });

  app.post<{ Params: { id: string } }>(`${P}/projects/:id/check`, async (req) => {
    const { meta, agent } = await agentFor(req, req.params.id);
    const b = (req.body ?? {}) as { rev?: number };
    const rev = b.rev !== undefined ? parseRev(b.rev) : agent.head().rev;
    const res = await modeler.printCheck(meta.id, rev);
    if (!res.ok) throw new HttpError(res.error.kind === "unavailable" ? 502 : 422, "check_failed", res.error.error);
    return res.report;
  });

  // ---------------------------------------------------------------- spec
  app.get<{ Params: { id: string } }>(`${P}/projects/:id/spec`, async (req) => {
    const { meta } = await projectFor(req, req.params.id);
    return { spec: meta.spec, proposals: meta.proposals };
  });

  app.put<{ Params: { id: string } }>(`${P}/projects/:id/spec`, async (req) => {
    const { meta } = await projectFor(req, req.params.id);
    const spec = req.body as Spec;
    if (!spec || typeof spec !== "object") throw new HttpError(400, "bad_request", "spec body required");
    const d = defaultSpec();
    const merged: Spec = {
      ...d,
      ...spec,
      purpose: spec.purpose ?? d.purpose,
      loads: spec.loads ?? d.loads,
      notes: spec.notes ?? d.notes,
      dimensions: spec.dimensions === undefined ? d.dimensions : spec.dimensions,
      mating: spec.mating === undefined ? d.mating : spec.mating,
      constraints: { ...d.constraints, ...(spec.constraints ?? {}) },
    };
    const errs = validateSpec(merged);
    if (errs.length) throw new HttpError(400, "bad_request", errs.join("; "));
    const next = await store.updateMeta(meta.id, (m) => {
      if (spec.version !== m.spec.version) throw new HttpError(409, "stale", `spec version is ${m.spec.version}`);
      m.spec = { ...merged, version: m.spec.version + 1 };
    });
    events.emit(meta.id, "spec", { spec: next.spec });
    return { spec: next.spec };
  });

  app.post<{ Params: { id: string; pid: string } }>(`${P}/projects/:id/spec/proposals/:pid`, async (req) => {
    const { agent } = await agentFor(req, req.params.id);
    const accept = (req.body as { accept?: boolean } | undefined)?.accept;
    if (typeof accept !== "boolean") throw new HttpError(400, "bad_request", "accept must be boolean");
    return agent.decideProposal(req.params.pid, accept);
  });

  // ---------------------------------------------------------------- branches & candidates
  app.post<{ Params: { id: string } }>(`${P}/projects/:id/candidates`, async (req, reply) => {
    const { user, agent } = await agentFor(req, req.params.id);
    const b = (req.body ?? {}) as { count?: number; brief?: string };
    const count = b.count ?? 3;
    if (!Number.isInteger(count) || count < 2 || count > 4) throw new HttpError(400, "bad_request", "count must be 2..4");
    await reserveRun(user, req.params.id);
    const r = agent.startCandidates(count, b.brief?.slice(0, 2000));
    reply.code(202);
    return { group: r.group, run_id: r.run_id };
  });

  app.post<{ Params: { id: string; rev: string } }>(`${P}/projects/:id/candidates/:rev/choose`, async (req) => {
    const { meta, agent } = await agentFor(req, req.params.id);
    const rev = parseRev(req.params.rev);
    const entry = agent.entryOfRev(rev);
    if (!entry) throw new HttpError(404, "not_found", `r${rev} is not on any branch`);
    await agent.checkout(entry);
    return projectView(meta, agent);
  });

  app.get<{ Params: { id: string } }>(`${P}/projects/:id/branches`, async (req) => {
    const { agent } = await agentFor(req, req.params.id);
    return agent.branches();
  });

  app.post<{ Params: { id: string; branchId: string } }>(`${P}/projects/:id/branches/:branchId/checkout`, async (req) => {
    const { meta, agent } = await agentFor(req, req.params.id);
    await agent.checkout(req.params.branchId);
    return projectView(meta, agent);
  });

  // ---------------------------------------------------------------- export (host endpoint, never an agent tool)
  app.get<{ Params: { id: string }; Querystring: { rev?: string; format?: string; part?: string } }>(
    `${P}/projects/:id/export`,
    async (req, reply) => {
      const { meta, agent } = await agentFor(req, req.params.id);
      const format = (req.query.format ?? "stl").toLowerCase();
      if (!EXPORT_FORMATS.has(format)) throw new HttpError(400, "bad_request", `format must be one of ${[...EXPORT_FORMATS].join(", ")}`);
      const rev = req.query.rev !== undefined ? parseRev(req.query.rev) : agent.head().rev;
      const r = await revisionOr404(meta.id, rev);
      if (!r.script) throw new HttpError(400, "bad_request", "revision has no model");
      const res = await worker.export({
        script: r.script,
        overrides: r.overrides,
        format,
        part: req.query.part,
        printer: meta.printer,
        material: meta.material,
        timeout_ms: 30000,
      });
      if (!res.ok) throw new HttpError(res.kind === "unavailable" ? 502 : 422, "export_failed", res.error);
      const safe = (meta.title || "model").replace(/[^\p{L}\p{N}_-]+/gu, "_").slice(0, 60) || "model";
      const filename = `${safe}-r${rev}.${format}`;
      reply.header("content-disposition", `attachment; filename="model-r${rev}.${format}"; filename*=UTF-8''${encodeURIComponent(filename)}`);
      return reply.type(res.contentType).send(res.data);
    },
  );

  // ---------------------------------------------------------------- print feedback -> printer calibration
  app.post<{ Params: { id: string } }>(`${P}/projects/:id/feedback`, async (req) => {
    const { meta } = await projectFor(req, req.params.id);
    const b = (req.body ?? {}) as { rev?: number; kind?: string; note?: string; measured_mm?: number };
    const rev = parseRev(b.rev);
    const kinds = ["hole_tight", "hole_loose", "warp", "other"];
    if (!b.kind || !kinds.includes(b.kind)) throw new HttpError(400, "bad_request", `kind must be one of ${kinds.join(", ")}`);
    await revisionOr404(meta.id, rev);
    let calibration;
    await store.updateMeta(meta.id, (m) => {
      let c = m.calibration.find((x) => x.printer === m.printer);
      if (!c) m.calibration.push((c = { printer: m.printer, hole_offset_mm: 0, feedback: [] }));
      if (b.kind === "hole_tight") c.hole_offset_mm = clamp(round2(c.hole_offset_mm + FEEDBACK_STEP_MM), -0.5, 0.8);
      if (b.kind === "hole_loose") c.hole_offset_mm = clamp(round2(c.hole_offset_mm - FEEDBACK_STEP_MM), -0.5, 0.8);
      c.feedback.push({ rev, kind: b.kind!, note: b.note?.slice(0, 1000), measured_mm: b.measured_mm, at: new Date().toISOString() });
      c.feedback = c.feedback.slice(-50);
      calibration = c;
    });
    return { ok: true, calibration };
  });

  return app;
}

export function redactToken(url: string): string {
  return url.replace(/([?&]access_token=)[^&]*/g, "$1[redacted]");
}

function clamp(n: number, lo: number, hi: number) {
  return Math.min(hi, Math.max(lo, n));
}
function round2(n: number) {
  return Math.round(n * 100) / 100;
}
