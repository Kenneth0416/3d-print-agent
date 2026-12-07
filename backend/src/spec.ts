import type { AcceptanceItem, Calibration, Dimension, Spec, SpecPatch, Vec3 } from "./types.js";
import type { WorkerCheck, WorkerCheckResult, WorkerEvalOk } from "./worker/types.js";

export const AXES = ["x", "y", "z"] as const;

export function defaultSpec(): Spec {
  return {
    version: 1,
    purpose: "",
    dimensions: [],
    mating: [],
    loads: "",
    constraints: { fit_build_volume: true, watertight: true },
    notes: "",
  };
}

export type SpecPatchWithRemove = SpecPatch & { remove?: string[] };

function isNum(n: unknown): n is number {
  return typeof n === "number" && Number.isFinite(n);
}

/** Returns a list of problems; empty when the spec is valid. */
export function validateSpec(spec: Spec): string[] {
  const errs: string[] = [];
  if (!Array.isArray(spec.dimensions)) errs.push("dimensions must be an array");
  if (!Array.isArray(spec.mating)) errs.push("mating must be an array");
  if (!spec.constraints || typeof spec.constraints !== "object") errs.push("constraints must be an object");
  for (const k of ["purpose", "loads", "notes"] as const) if (typeof spec[k] !== "string") errs.push(`${k} must be a string`);
  if (errs.length) return errs;
  const ids = new Set<string>();
  for (const m of spec.mating) if (!m || typeof m.id !== "string") errs.push("mating item without id");
  for (const d of spec.dimensions) {
    if (!d || typeof d !== "object") {
      errs.push("dimension must be an object");
      continue;
    }
    if (!d.id) errs.push("dimension without id");
    if (ids.has(d.id)) errs.push(`duplicate dimension id ${d.id}`);
    ids.add(d.id);
    if (!isNum(d.target_mm) || d.target_mm <= 0) errs.push(`dimension ${d.id}: target_mm must be > 0`);
    if (!isNum(d.tol_mm) || d.tol_mm < 0) errs.push(`dimension ${d.id}: tol_mm must be >= 0`);
    if (!d.measure || d.measure.kind !== "size" || !AXES.includes(d.measure.axis))
      errs.push(`dimension ${d.id}: measure must be {kind:"size", axis:"x"|"y"|"z", part?}`);
  }
  return errs;
}

function normDim(d: Partial<Dimension> & { id: string }, prev?: Dimension): Dimension {
  return {
    id: d.id,
    label: d.label ?? prev?.label ?? d.id,
    target_mm: d.target_mm ?? prev?.target_mm ?? 0,
    tol_mm: d.tol_mm ?? prev?.tol_mm ?? 0.2,
    locked: d.locked ?? prev?.locked ?? false,
    measure: d.measure ?? prev?.measure ?? { kind: "size", axis: "x" },
  };
}

/** Apply a patch. Lists (dimensions, mating) are upserted by id; `remove` drops ids from both. */
export function applySpecPatch(spec: Spec, patch: SpecPatchWithRemove): Spec {
  const next: Spec = structuredClone(spec);
  if (patch.purpose !== undefined) next.purpose = patch.purpose;
  if (patch.loads !== undefined) next.loads = patch.loads;
  if (patch.notes !== undefined) next.notes = patch.notes;
  if (patch.constraints) next.constraints = { ...next.constraints, ...patch.constraints };
  if (patch.dimensions) {
    for (const d of patch.dimensions) {
      const i = next.dimensions.findIndex((x) => x.id === d.id);
      if (i >= 0) next.dimensions[i] = normDim(d, next.dimensions[i]);
      else next.dimensions.push(normDim(d));
    }
  }
  if (patch.mating) {
    for (const m of patch.mating) {
      const i = next.mating.findIndex((x) => x.id === m.id);
      if (i >= 0) next.mating[i] = { ...next.mating[i], ...m };
      else next.mating.push({ id: m.id, label: m.label ?? m.id, description: m.description ?? "" });
    }
  }
  if (patch.remove?.length) {
    const rm = new Set(patch.remove);
    next.dimensions = next.dimensions.filter((d) => !rm.has(d.id));
    next.mating = next.mating.filter((m) => !rm.has(m.id));
  }
  next.version = spec.version + 1;
  return next;
}

export function dimCheckId(d: Dimension): string {
  return `dim:${d.id}`;
}

/** Spec -> worker checks. Locked and unlocked dimensions both measured on the evaluated geometry. */
export function specChecks(spec: Spec, opts: { only?: "locked" } = {}): WorkerCheck[] {
  const checks: WorkerCheck[] = [];
  for (const d of spec.dimensions) {
    if (opts.only === "locked" && !d.locked) continue;
    checks.push({
      id: dimCheckId(d),
      kind: "size",
      part: d.measure.part,
      axis: d.measure.axis,
      op: "between",
      min: round(d.target_mm - d.tol_mm),
      max: round(d.target_mm + d.tol_mm),
    });
  }
  if (spec.constraints.watertight && opts.only !== "locked") {
    checks.push({ id: "watertight", kind: "watertight", op: "eq", value: 1 });
  }
  return checks;
}

function round(n: number): number {
  return Math.round(n * 1e4) / 1e4;
}

export function axisIndex(axis: "x" | "y" | "z"): number {
  return axis === "x" ? 0 : axis === "y" ? 1 : 2;
}

/**
 * Turn worker eval output into acceptance items. When the worker did not return a check
 * (older worker, or no checks requested) we measure from the bbox ourselves.
 */
export function acceptanceFrom(spec: Spec, ev: WorkerEvalOk, buildVolume?: Vec3): AcceptanceItem[] {
  const byId = new Map<string, WorkerCheckResult>((ev.checks ?? []).map((c) => [c.id, c]));
  const items: AcceptanceItem[] = [];
  for (const d of spec.dimensions) {
    const expected = `${d.target_mm} ± ${d.tol_mm} mm`;
    // Use the worker's measurement but judge it against the *current* spec: the checks may have
    // been sent with an older spec version (spec edited while the eval was in flight).
    const c = byId.get(dimCheckId(d));
    let measured = typeof c?.measured === "number" ? c.measured : undefined;
    if (measured === undefined) measured = measureSize(ev, d);
    const pass = measured !== undefined && Math.abs(measured - d.target_mm) <= d.tol_mm + 1e-6;
    items.push({
      id: d.id,
      label: d.label,
      locked: d.locked,
      pass,
      measured: measured === undefined ? undefined : round(measured),
      expected,
      message: measured === undefined ? (c?.message ?? `part ${d.measure.part ?? "(all)"} not found`) : undefined,
    });
  }
  if (spec.constraints.watertight) {
    const c = byId.get("watertight");
    const pass = c ? c.pass : Object.values(ev.parts ?? {}).every((p) => p.watertight);
    items.push({ id: "watertight", label: "水密（流形）", locked: false, pass, expected: "watertight", message: c?.message });
  }
  if (spec.constraints.fit_build_volume && buildVolume) {
    const size = ev.bbox_mm?.size ?? [0, 0, 0];
    const sorted = [...size].sort((a, b) => b - a);
    const vol = [...buildVolume].sort((a, b) => b - a);
    const pass = sorted.every((s, i) => s <= vol[i] + 1e-6);
    items.push({
      id: "build_volume",
      label: "放得进打印机",
      locked: false,
      pass,
      measured: round(Math.max(...size)),
      expected: `≤ ${buildVolume.join(" × ")} mm`,
    });
  }
  return items;
}

export function measureSize(ev: WorkerEvalOk, d: Dimension): number | undefined {
  const i = axisIndex(d.measure.axis);
  if (d.measure.part) {
    const p = ev.parts?.[d.measure.part];
    return p ? p.size_mm[i] : undefined;
  }
  return ev.bbox_mm?.size?.[i];
}

export function lockedFailures(items: AcceptanceItem[]): AcceptanceItem[] {
  return items.filter((i) => i.locked && !i.pass);
}

export function formatAcceptance(items: AcceptanceItem[]): string {
  if (!items.length) return "验收：需求卡里没有可测项。";
  const bad = items.filter((i) => !i.pass);
  if (!bad.length) return `验收：${items.length} 项全部通过。`;
  return (
    `验收：${items.length - bad.length}/${items.length} 通过。未通过：` +
    bad
      .map((i) => `${i.label}${i.locked ? "（锁定）" : ""} 实测 ${i.measured ?? "?"}，要求 ${i.expected}`)
      .join("；")
  );
}

/** The requirement card as the model sees it in the system prompt. */
export function renderSpecCard(
  spec: Spec,
  ctx: { printer: string; material: string; calibration?: Calibration },
): string {
  const lines: string[] = [];
  lines.push(`Spec version ${spec.version}. Owned by the user; change it only through spec_propose.`);
  lines.push(`Purpose: ${spec.purpose || "(not set — ask or propose one)"}`);
  lines.push(`Printer: ${ctx.printer}; material: ${ctx.material}.`);
  if (ctx.calibration && ctx.calibration.hole_offset_mm !== 0) {
    lines.push(
      `Printer calibration from user print feedback: add ${ctx.calibration.hole_offset_mm} mm to nominal hole/slot diameters for fits.`,
    );
  }
  if (spec.dimensions.length) {
    lines.push("Key dimensions (measured on the evaluated geometry's bounding box):");
    for (const d of spec.dimensions) {
      lines.push(
        `- ${d.id} "${d.label}": ${d.target_mm} ± ${d.tol_mm} mm, ${d.measure.part ? `part ${d.measure.part}` : "whole model"} ${d.measure.axis}-size${d.locked ? " [LOCKED: changes that break it are rejected]" : ""}`,
      );
    }
  } else lines.push("Key dimensions: none yet.");
  if (spec.mating.length) {
    lines.push("Must fit with:");
    for (const m of spec.mating) lines.push(`- ${m.label}: ${m.description}`);
  }
  if (spec.loads) lines.push(`Loads (no FEA available, design conservatively): ${spec.loads}`);
  const c = spec.constraints;
  lines.push(
    `Constraints: ${c.watertight ? "watertight; " : ""}${c.fit_build_volume ? "fits build volume; " : ""}${c.min_wall_mm ? `min wall ${c.min_wall_mm} mm; ` : ""}`.trim(),
  );
  if (spec.notes) lines.push(`Notes: ${spec.notes}`);
  return lines.join("\n");
}
