import type { EventHub } from "./events.js";
import { acceptanceFrom, lockedFailures, specChecks } from "./spec.js";
import type { ProjectMeta, ProjectStore, StoredRevision } from "./store/project-store.js";
import type { AcceptanceItem, CheckReport, Issue, Revision, RevisionSource, Vec3 } from "./types.js";
import type { WorkerClient, WorkerError, WorkerEvalOk } from "./worker/types.js";

export type EvalOutcome =
  | { ok: true; ev: WorkerEvalOk; acceptance: AcceptanceItem[]; locked_failures: AcceptanceItem[] }
  | { ok: false; error: WorkerError };

export type CommitInput = {
  projectId: string;
  script: string;
  overrides: Record<string, number>;
  parent: number | null;
  source: RevisionSource;
  note: string;
  candidate?: { group: string; index: number; label: string };
  /** a prior eval of exactly this state (from the tool_call lock gate), reused to avoid a second eval */
  pre?: WorkerEvalOk;
  signal?: AbortSignal;
};

export type CommitResult =
  | { ok: true; revision: StoredRevision }
  | { ok: false; error: WorkerError; locked_failures?: AcceptanceItem[] };

/**
 * Turns {script, overrides} into stored revisions by evaluating them on the worker.
 * Shared by the agent tools and the REST endpoints (slider commits, reverts).
 */
export class Modeler {
  constructor(
    private store: ProjectStore,
    private worker: WorkerClient,
    private events: EventHub,
  ) {}

  async buildVolume(printer: string): Promise<Vec3 | undefined> {
    const list = await this.worker.printers();
    return list.printers.find((p) => p.id === printer)?.build_volume_mm;
  }

  /** Evaluate without committing. Includes acceptance against the current spec. */
  async evaluate(
    meta: ProjectMeta,
    script: string,
    overrides: Record<string, number>,
    opts: { glb?: boolean; thumb?: boolean; signal?: AbortSignal } = {},
  ): Promise<EvalOutcome> {
    if (!script.trim()) return { ok: false, error: { ok: false, kind: "eval", error: "script is empty" } };
    const ev = await this.worker.eval(
      {
        script,
        overrides,
        checks: specChecks(meta.spec),
        glb: opts.glb,
        renders: opts.thumb ? [{ view: "iso", size: 256 }] : undefined,
      },
      opts.signal,
    );
    if (!ev.ok) return { ok: false, error: ev };
    const acceptance = acceptanceFrom(meta.spec, ev, await this.buildVolume(meta.printer));
    return { ok: true, ev, acceptance, locked_failures: lockedFailures(acceptance) };
  }

  /**
   * Evaluate and store a new revision. Rejects (commits nothing) when evaluation fails or a
   * locked dimension fails on the measured geometry.
   */
  async commit(input: CommitInput): Promise<CommitResult> {
    const meta = await this.store.getMeta(input.projectId);
    if (!meta) return { ok: false, error: { ok: false, kind: "bad_request", error: "project not found" } };
    // Always re-evaluate with glb + thumbnail; `pre` only lets us skip when it already has them.
    const pre = input.pre && input.pre.glb_base64 && input.pre.renders?.length ? input.pre : undefined;
    let ev: WorkerEvalOk;
    let acceptance: AcceptanceItem[];
    if (pre) {
      ev = pre;
      acceptance = acceptanceFrom(meta.spec, ev, await this.buildVolume(meta.printer));
    } else {
      const out = await this.evaluate(meta, input.script, input.overrides, { glb: true, thumb: true, signal: input.signal });
      if (!out.ok) return { ok: false, error: out.error };
      ev = out.ev;
      acceptance = out.acceptance;
    }
    const lf = lockedFailures(acceptance);
    if (lf.length) {
      return {
        ok: false,
        locked_failures: lf,
        error: {
          ok: false,
          kind: "bounds",
          error: `locked dimension(s) violated: ${lf.map((i) => `${i.label} measured ${i.measured} expected ${i.expected}`).join("; ")}`,
        },
      };
    }
    const rev = await this.store.allocRev(input.projectId);
    const stored: StoredRevision = {
      rev,
      parent: input.parent,
      source: input.source,
      note: input.note,
      created_at: new Date().toISOString(),
      script: input.script,
      overrides: input.overrides,
      params: ev.params.map((p) => ({
        name: p.name,
        label: p.label,
        value: p.value,
        default: p.default,
        min: p.min,
        max: p.max,
        step: p.step,
        unit: p.unit,
        description: p.description,
      })),
      parts: Object.entries(ev.parts ?? {}).map(([name, p]) => ({
        name,
        bbox_mm: { min: p.bbox_min_mm, max: p.bbox_max_mm },
        volume_mm3: p.volume_mm3,
        watertight: p.watertight,
      })),
      stats: { bbox_mm: ev.bbox_mm.size, volume_mm3: ev.volume_mm3 },
      acceptance,
      check: { status: "pending", printer: meta.printer, material: meta.material, issues: [] },
      candidate: input.candidate,
      lint: ev.lint,
      observation: ev.text,
      has_glb: !!ev.glb_base64,
      has_thumb: !!ev.renders?.length,
    };
    await this.store.putRevision(input.projectId, stored, {
      glb: ev.glb_base64 ? Buffer.from(ev.glb_base64, "base64") : undefined,
      thumb: ev.renders?.[0] ? Buffer.from(ev.renders[0].png_base64, "base64") : undefined,
    });
    return { ok: true, revision: stored };
  }

  /** Rev 0: the empty model every project starts from. */
  async createEmptyRevision(projectId: string, printer: string, material: string): Promise<StoredRevision> {
    const r: StoredRevision = {
      rev: 0,
      parent: null,
      source: "user",
      note: "空白项目",
      created_at: new Date().toISOString(),
      script: "",
      overrides: {},
      params: [],
      parts: [],
      stats: { bbox_mm: [0, 0, 0], volume_mm3: 0 },
      acceptance: [],
      check: { status: "pending", printer, material, issues: [] },
      has_glb: false,
      has_thumb: false,
    };
    await this.store.putRevision(projectId, r, {});
    return r;
  }

  /** Run forma-print DFM on a revision and store the report on it. */
  async printCheck(
    projectId: string,
    rev: number,
    opts: { printer?: string; material?: string; orient?: boolean; signal?: AbortSignal } = {},
  ): Promise<{ ok: true; report: CheckReport; printable: boolean } | { ok: false; error: WorkerError }> {
    const meta = await this.store.getMeta(projectId);
    const r = await this.store.getRevision(projectId, rev);
    if (!meta || !r) return { ok: false, error: { ok: false, kind: "bad_request", error: `revision ${rev} not found` } };
    if (!r.script.trim()) return { ok: false, error: { ok: false, kind: "bad_request", error: "revision has no model yet" } };
    const printer = opts.printer ?? meta.printer;
    const material = opts.material ?? meta.material;
    const res = await this.worker.printCheck(
      { script: r.script, overrides: r.overrides, printer, material, orient: opts.orient, heatmap: true },
      opts.signal,
    );
    if (!res.ok) return { ok: false, error: res };
    const issues: Issue[] = res.report.issues
      .filter((i) => String(i.severity) !== "ok")
      .map((i, n) => {
        const value = i.measured_value ?? i.value;
        const limit = i.threshold_value ?? i.limit;
        return {
          id: `${rev}-${n}`,
          check: i.check,
          severity: mapSeverity(i.severity),
          title: i.message,
          detail: value != null && limit != null ? `实测 ${round2(value)}，限值 ${round2(limit)}` : undefined,
          part: i.part,
          location_mm: i.location_mm ? toXYZ(i.location_mm) : undefined,
          bbox_mm: i.bbox_mm ?? undefined,
        };
      });
    const hasError = issues.some((i) => i.severity === "error");
    const status: CheckReport["status"] = !res.printable || hasError ? "fail" : issues.some((i) => i.severity === "warning") ? "warn" : "pass";
    if (res.heatmap_base64) await this.store.putHeatmap(projectId, rev, Buffer.from(res.heatmap_base64, "base64"));
    const s = res.report.stats ?? {};
    const grams = round1(num(s.part_mass_g));
    const minutes = round1(num(s.total_time_min));
    const report: CheckReport = {
      status,
      printer,
      material,
      issues,
      heatmap_url: res.heatmap_base64 ? `/api/agent/projects/${projectId}/revisions/${rev}/heatmap.png` : undefined,
      stats: {
        volume_mm3: num(s.volume_mm3),
        grams,
        print_minutes: minutes,
        support_volume_mm3: num(res.orientation?.support_volume_proxy_mm3),
      },
    };
    await this.store.updateRevision(projectId, rev, (x) => {
      x.check = report;
      x.heatmap = !!res.heatmap_base64;
      if (grams !== undefined) x.stats.grams = grams;
      if (minutes !== undefined) x.stats.print_minutes = minutes;
    });
    this.events.emit(projectId, "check", { rev, check: report });
    return { ok: true, report, printable: res.printable };
  }

  toRevision(projectId: string, r: StoredRevision, branchId: string): Revision {
    const base = `/api/agent/projects/${projectId}/revisions/${r.rev}`;
    const { has_glb, has_thumb, heatmap: _h, ...rest } = r;
    return { ...rest, branch_id: branchId, glb_url: `${base}/model.glb`, thumb_url: has_thumb ? `${base}/thumb.png` : undefined };
  }
}

function toXYZ(v: Vec3) {
  return { x: v[0], y: v[1], z: v[2] };
}

/** forma-print severities: ok | bed_contact | bridge | warning | critical (plus error/info from older workers). */
export function mapSeverity(s: string): Issue["severity"] {
  switch (s) {
    case "critical":
    case "error":
      return "error";
    case "warning":
    case "bridge":
      return "warning";
    default:
      return "info";
  }
}

function num(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

function round2(n: number) {
  return Math.round(n * 100) / 100;
}

function round1(n: number | undefined) {
  return n === undefined ? undefined : Math.round(n * 10) / 10;
}
