import type {
  RevBody,
  WorkerCheck,
  WorkerCheckResult,
  WorkerClient,
  WorkerError,
  WorkerEvalResult,
  WorkerParam,
  WorkerPart,
  WorkerPrinters,
  Vec3,
} from "./types.js";

/**
 * A tiny stand-in for forma-worker, for tests and for running the backend without the
 * Rust worker (FORMA_WORKER_URL=mock). It understands only:
 *   name = 12.5   # [1..50, 0.5] mm: description
 *   part "name" = box(w, d, h)          (expressions may use params, + - * / and parentheses)
 *   box(w, d, h)                        (part named "body")
 *   fail("message")                     (forces an eval error)
 * Parts are laid out side by side along x.
 */
export class MockWorkerClient implements WorkerClient {
  calls: { op: string; body: unknown }[] = [];

  async health() {
    return true;
  }

  async languageGuide() {
    return "Mock Forma-Pipe: `name = value  # [min..max, step] unit: desc`, `part \"name\" = box(w, d, h)`.";
  }

  async printers(): Promise<WorkerPrinters> {
    return {
      default_printer: "bambu_p1s",
      printers: [
        { id: "bambu_p1s", name: "Bambu Lab P1S", tech: "fdm", build_volume_mm: [256, 256, 256] },
        { id: "prusa_mk4s", name: "Prusa MK4S", tech: "fdm", build_volume_mm: [250, 210, 220] },
      ],
      materials: [
        { id: "PLA", name: "PLA" },
        { id: "PETG", name: "PETG" },
      ],
    };
  }

  async params(script: string): Promise<WorkerParam[] | WorkerError> {
    return parseParams(script);
  }

  async eval(body: RevBody & { checks?: WorkerCheck[]; glb?: boolean; renders?: { view: string }[] }): Promise<WorkerEvalResult> {
    this.calls.push({ op: "eval", body });
    const r = interpret(body.script, body.overrides ?? {});
    if (!r.ok) return r;
    const checks = (body.checks ?? []).map((c) => runCheck(c, r.parts, r.bbox));
    const volume = Object.values(r.parts).reduce((s, p) => s + p.volume_mm3, 0);
    return {
      ok: true,
      script_hash: hash(body.script + JSON.stringify(body.overrides ?? {})),
      params: r.params,
      parts: r.parts,
      bbox_mm: r.bbox,
      volume_mm3: volume,
      warnings: [],
      lint: [],
      checks,
      text: `${Object.keys(r.parts).length} part(s), bbox ${r.bbox.size.join(" x ")} mm`,
      glb_base64: body.glb ? Buffer.from("glTF-mock").toString("base64") : undefined,
      renders: body.renders?.map((v) => ({ view: v.view, png_base64: PNG_1PX })),
      elapsed_ms: 1,
    };
  }

  async query(body: RevBody & { what: string; part?: string }) {
    this.calls.push({ op: "query", body });
    const r = interpret(body.script, body.overrides ?? {});
    if (!r.ok) return r;
    if (body.what === "part" && body.part) {
      const p = r.parts[body.part];
      return p ? { ok: true as const, text: JSON.stringify(p), data: p } : ({ ok: false, kind: "bad_request", error: `no part ${body.part}` } as WorkerError);
    }
    return { ok: true as const, text: `${body.what}: ${Object.keys(r.parts).join(", ")}`, data: r.parts };
  }

  async render(body: RevBody & { view: string }) {
    this.calls.push({ op: "render", body });
    const r = interpret(body.script, body.overrides ?? {});
    if (!r.ok) return r;
    return { ok: true as const, mime: "image/png", data_base64: PNG_1PX };
  }

  async printCheck(body: RevBody & { printer: string; material?: string }) {
    this.calls.push({ op: "printCheck", body });
    const r = interpret(body.script, body.overrides ?? {});
    if (!r.ok) return r;
    const issues = [];
    for (const [name, p] of Object.entries(r.parts)) {
      const thin = Math.min(...p.size_mm);
      if (thin < 1.2) {
        issues.push({
          check: "wall_thickness",
          severity: "critical",
          message: `${name} 最薄处 ${thin} mm，低于 1.2 mm`,
          part: name,
          measured_value: thin,
          threshold_value: 1.2,
          location_mm: center(p.bbox_min_mm, p.bbox_max_mm),
          bbox_mm: { min: p.bbox_min_mm, max: p.bbox_max_mm },
        });
      }
    }
    const volume = Object.values(r.parts).reduce((s, p) => s + p.volume_mm3, 0);
    return {
      ok: true as const,
      printable: issues.length === 0,
      report: {
        checks: { wall_thickness: issues.length === 0 ? "pass" : "fail" },
        issues,
        stats: { volume_mm3: volume, part_mass_g: round((volume / 1000) * 1.24 * 0.3), total_time_min: round(volume / 600) },
      },
      heatmap_base64: PNG_1PX,
    };
  }

  async export(body: RevBody & { format: string }) {
    this.calls.push({ op: "export", body });
    const r = interpret(body.script, body.overrides ?? {});
    if (!r.ok) return r;
    return {
      ok: true as const,
      contentType: body.format === "stl" ? "model/stl" : "application/octet-stream",
      filename: `model.${body.format}`,
      data: Buffer.from(`mock ${body.format}`),
    };
  }
}

export const PNG_1PX =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function round(n: number) {
  return Math.round(n * 100) / 100;
}

function center(a: Vec3, b: Vec3): Vec3 {
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
}

function hash(s: string): string {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(16);
}

const PARAM_RE = /^\s*([A-Za-z_]\w*)\s*=\s*(-?\d+(?:\.\d+)?)\s*(?:#\s*\[\s*(-?[\d.]+)\s*\.\.\s*(-?[\d.]+)\s*(?:,\s*([\d.]+))?\s*\]\s*(?:(\w+)\s*:)?\s*(.*))?$/;

function parseParams(script: string): WorkerParam[] {
  const out: WorkerParam[] = [];
  script.split("\n").forEach((line, i) => {
    const m = PARAM_RE.exec(line);
    if (!m) return;
    const value = Number(m[2]);
    out.push({
      name: m[1],
      value,
      default: value,
      min: m[3] !== undefined ? Number(m[3]) : undefined,
      max: m[4] !== undefined ? Number(m[4]) : undefined,
      step: m[5] !== undefined ? Number(m[5]) : undefined,
      unit: m[6] || undefined,
      description: m[7]?.trim() || undefined,
      line: i + 1,
    });
  });
  return out;
}

function evalExpr(expr: string, vars: Record<string, number>): number {
  const src = expr.replace(/[A-Za-z_]\w*/g, (name) => {
    if (!(name in vars)) throw new Error(`unknown name ${name}`);
    return `(${vars[name]})`;
  });
  if (!/^[\d\s+\-*/().]+$/.test(src)) throw new Error(`bad expression ${expr}`);
  // eslint-disable-next-line no-new-func
  const v = Function(`"use strict"; return (${src});`)() as number;
  if (!Number.isFinite(v)) throw new Error(`expression ${expr} is not finite`);
  return v;
}

function interpret(
  script: string,
  overrides: Record<string, number>,
):
  | { ok: true; params: WorkerParam[]; parts: Record<string, WorkerPart>; bbox: { min: Vec3; max: Vec3; size: Vec3 } }
  | WorkerError {
  const params = parseParams(script);
  const vars: Record<string, number> = {};
  for (const p of params) vars[p.name] = p.value;
  for (const [k, v] of Object.entries(overrides)) {
    const p = params.find((x) => x.name === k);
    if (!p) return { ok: false, kind: "bounds", error: `unknown parameter ${k}` };
    if ((p.min !== undefined && v < p.min) || (p.max !== undefined && v > p.max))
      return { ok: false, kind: "bounds", error: `${k}=${v} outside [${p.min}..${p.max}]` };
    vars[k] = v;
    p.value = v;
  }
  const parts: Record<string, WorkerPart> = {};
  let x = 0;
  const lines = script.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/#.*$/, "").trim();
    if (!line) continue;
    const fail = /fail\("([^"]*)"\)/.exec(line);
    if (fail) return { ok: false, kind: "eval", error: fail[1], line: i + 1 };
    const m = /^(?:part\s+"([^"]+)"\s*=\s*)?box\((.+)\)$/.exec(line);
    if (m) {
      const args = splitArgs(m[2]);
      if (args.length !== 3) return { ok: false, kind: "eval", error: "box() takes 3 arguments", line: i + 1 };
      let dims: number[];
      try {
        dims = args.map((a) => evalExpr(a, vars));
      } catch (e) {
        return { ok: false, kind: "eval", error: (e as Error).message, line: i + 1 };
      }
      const name = m[1] ?? "body";
      const min: Vec3 = [x, 0, 0];
      const max: Vec3 = [x + dims[0], dims[1], dims[2]];
      parts[name] = {
        volume_mm3: round(dims[0] * dims[1] * dims[2]),
        bbox_min_mm: min,
        bbox_max_mm: max,
        size_mm: [dims[0], dims[1], dims[2]],
        watertight: true,
        components: 1,
        faces: 12,
      };
      x += dims[0] + 5;
      continue;
    }
    if (PARAM_RE.test(lines[i])) continue;
    if (/^[A-Za-z_]\w*\s*=/.test(line)) continue;
    return { ok: false, kind: "eval", error: `syntax error: ${line}`, line: i + 1 };
  }
  if (!Object.keys(parts).length) return { ok: false, kind: "eval", error: "script produced no geometry" };
  const all = Object.values(parts);
  const min: Vec3 = [0, 1, 2].map((k) => Math.min(...all.map((p) => p.bbox_min_mm[k]))) as Vec3;
  const max: Vec3 = [0, 1, 2].map((k) => Math.max(...all.map((p) => p.bbox_max_mm[k]))) as Vec3;
  const size: Vec3 = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
  return { ok: true, params, parts, bbox: { min, max, size } };
}

function splitArgs(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of s) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      out.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function runCheck(
  c: WorkerCheck,
  parts: Record<string, WorkerPart>,
  bbox: { size: Vec3 },
): WorkerCheckResult {
  const axis = c.axis === "y" ? 1 : c.axis === "z" ? 2 : 0;
  let measured: number | undefined;
  if (c.kind === "size") measured = c.part ? parts[c.part]?.size_mm[axis] : bbox.size[axis];
  else if (c.kind === "volume") measured = c.part ? parts[c.part]?.volume_mm3 : Object.values(parts).reduce((s, p) => s + p.volume_mm3, 0);
  else if (c.kind === "watertight") measured = Object.values(parts).every((p) => p.watertight) ? 1 : 0;
  else if (c.kind === "part_count") measured = Object.keys(parts).length;
  if (measured === undefined) return { id: c.id, pass: false, message: c.part ? `part ${c.part} not found` : "unsupported in mock" };
  const tol = c.tol ?? 1e-6;
  let pass = false;
  let expected = "";
  if (c.op === "between") {
    pass = measured >= (c.min ?? -Infinity) - 1e-9 && measured <= (c.max ?? Infinity) + 1e-9;
    expected = `${c.min}..${c.max}`;
  } else if (c.op === "eq") {
    pass = Math.abs(measured - (c.value ?? 0)) <= tol;
    expected = `= ${c.value}`;
  } else if (c.op === "le") {
    pass = measured <= (c.value ?? 0) + tol;
    expected = `<= ${c.value}`;
  } else {
    pass = measured >= (c.value ?? 0) - tol;
    expected = `>= ${c.value}`;
  }
  return { id: c.id, pass, measured: round(measured), expected };
}
