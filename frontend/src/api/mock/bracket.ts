// Procedural L-bracket used by the mock adapter (no forma / LLM needed).
// Coordinates: millimetres, Z up, origin at the bed corner of the part.
import type { BBoxMm, CheckReport, Issue, Param, Part, RevisionStats } from '../types';

export interface BracketDims {
  L: number; // base length
  W: number; // base width
  T: number; // thickness
  H: number; // wall height (0 = flat plate)
  N: number; // hole count
  D: number; // hole diameter
  R: number; // rib count (0 = none)
}

export const DEFAULT_DIMS: BracketDims = { L: 80, W: 40, T: 5, H: 40, N: 4, D: 4.5, R: 0 };

export interface ParamMeta { label: string; min: number; max: number; step: number; unit?: string }

export const PARAM_META: Record<keyof BracketDims, ParamMeta> = {
  L: { label: '底板长度', min: 30, max: 200, step: 1, unit: 'mm' },
  W: { label: '底板宽度', min: 20, max: 120, step: 1, unit: 'mm' },
  T: { label: '厚度', min: 2, max: 15, step: 0.5, unit: 'mm' },
  H: { label: '立板高度', min: 0, max: 120, step: 1, unit: 'mm' },
  N: { label: '孔数', min: 0, max: 8, step: 1, unit: '个' },
  D: { label: '孔径', min: 2.4, max: 9, step: 0.1, unit: 'mm' },
  R: { label: '加强筋', min: 0, max: 3, step: 1, unit: '条' },
};

export const PARAM_ORDER: Array<keyof BracketDims> = ['L', 'W', 'T', 'H', 'N', 'D', 'R'];

export const M_DIAMETER: Record<number, number> = { 3: 3.4, 4: 4.5, 5: 5.5, 6: 6.6, 8: 9 };

export interface Hole { x: number; y: number }

export function layout(m: BracketDims) {
  const region = m.H > 0 ? m.W - m.T : m.W;
  const rows = m.N >= 3 ? 2 : m.N > 0 ? 1 : 0;
  const perRow = rows === 2 ? Math.ceil(m.N / 2) : m.N;
  const margin = Math.max(m.D * 1.6, 7);
  const holes: Hole[] = [];
  let minSpacing = Infinity;
  let minEdge = Infinity;
  for (let r = 0; r < rows; r++) {
    const y = rows === 2 ? region * (r === 0 ? 0.3 : 0.7) : region / 2;
    const count = r === 0 ? perRow : m.N - perRow;
    const sp = count > 1 ? (m.L - 2 * margin) / (count - 1) : Infinity;
    minSpacing = Math.min(minSpacing, sp);
    minEdge = Math.min(minEdge, margin - m.D / 2, y - m.D / 2, region - y - m.D / 2);
    for (let i = 0; i < count; i++) holes.push({ x: count === 1 ? m.L / 2 : margin + i * sp, y });
  }
  if (rows === 2) minEdge = Math.min(minEdge, region * 0.4 - m.D);
  return { holes, minSpacing, minEdge, perRow, margin, region };
}

export function ribs(m: BracketDims): number[] {
  if (m.H <= 0 || m.R <= 0) return [];
  const xs: number[] = [];
  for (let i = 0; i < m.R; i++) xs.push(m.R === 1 ? m.L / 2 : 6 + (i * (m.L - 12)) / (m.R - 1));
  return xs;
}

export function bbox(m: BracketDims): BBoxMm {
  return { min: [0, 0, 0], max: [m.L, m.W, m.T + m.H] };
}

export interface MockPrinter { id: string; name: string; build_volume_mm: [number, number, number] }

export function stats(m: BracketDims, density = 1.24): RevisionStats {
  const g = Math.min(m.H, m.W - m.T) * 0.6;
  const ribVol = ribs(m).length * 0.5 * g * g * Math.max(m.T * 0.6, 2);
  const volume_mm3 = m.L * m.W * m.T - m.N * Math.PI * (m.D * m.D) / 4 * m.T + m.L * m.T * m.H + ribVol;
  // 15 % infill + walls ≈ 55 % of solid.
  const grams = Math.round((volume_mm3 / 1000) * density * 0.55 * 10) / 10;
  const print_minutes = Math.round(6 + grams * 2.6);
  return { bbox_mm: [m.L, m.W, m.T + m.H], volume_mm3: Math.round(volume_mm3), grams, print_minutes };
}

export function parts(m: BracketDims): Part[] {
  const out: Part[] = [{ name: 'base', bbox_mm: { min: [0, 0, 0], max: [m.L, m.W, m.T] }, volume_mm3: m.L * m.W * m.T, watertight: true }];
  if (m.H > 0) out.push({ name: 'wall', bbox_mm: { min: [0, m.W - m.T, m.T], max: [m.L, m.W, m.T + m.H] }, volume_mm3: m.L * m.T * m.H, watertight: true });
  return out;
}

/** Geometric checks in forma-print's vocabulary, plus one heuristic clearly marked as not computed. */
export function checks(m: BracketDims, printer: MockPrinter, material: string): CheckReport {
  const lay = layout(m);
  const size = [m.L, m.W, m.T + m.H].sort((a, b) => b - a);
  const vol = [...printer.build_volume_mm].sort((a, b) => b - a);
  const fits = size[0] <= vol[0] && size[1] <= vol[1] && size[2] <= vol[2];
  const edgeOk = m.N === 0 || lay.minEdge >= m.D * 0.8;
  const spacingOk = m.N <= 1 || lay.minSpacing >= m.D * 2.2;
  const wallOk = m.T >= 3;
  const rootOk = m.H === 0 || m.R > 0 || m.T * 10 >= m.H * 0.9;

  const issues: Issue[] = [];
  if (!wallOk) issues.push({ id: 'wall', check: 'wall_thickness', severity: 'error', title: `壁厚 ${m.T} mm 偏薄`, detail: '螺丝固定件建议 ≥ 3 mm，拧紧时可能开裂。', part: 'base', bbox_mm: { min: [0, 0, 0], max: [m.L, m.W, m.T] } });
  if (!edgeOk) { const h = lay.holes[0]; issues.push({ id: 'edge', check: 'clearance', severity: 'warning', title: '孔离边缘太近', detail: `最小孔边距 ${Math.max(lay.minEdge, 0).toFixed(1)} mm，建议 ≥ ${(m.D * 0.8).toFixed(1)} mm。`, part: 'base', location_mm: h ? { x: h.x, y: h.y, z: m.T } : undefined }); }
  if (!spacingOk) issues.push({ id: 'spacing', check: 'clearance', severity: 'warning', title: '孔太密', detail: `孔间距 ${lay.minSpacing.toFixed(1)} mm，小于 ${(m.D * 2.2).toFixed(1)} mm。`, part: 'base', bbox_mm: { min: [0, 0, 0], max: [m.L, lay.region, m.T] } });
  if (!fits) issues.push({ id: 'size', check: 'build_volume', severity: 'error', title: '超出成型空间', detail: `零件 ${size.map((v) => v.toFixed(0)).join('×')} mm，${printer.name} 为 ${printer.build_volume_mm.join('×')} mm。`, bbox_mm: bbox(m) });
  if (!rootOk) issues.push({ id: 'root', check: 'heuristic_root', severity: 'info', title: '立板根部偏弱（经验提醒，未经计算）', detail: `立板 ${m.H} mm 偏高、根部 ${m.T} mm 偏薄，建议加厚到 ≥ 4 mm 或加 2 条加强筋。`, part: 'wall', bbox_mm: { min: [0, m.W - m.T - 2, m.T], max: [m.L, m.W, m.T + Math.min(8, m.H)] }, location_mm: { x: m.L / 2, y: m.W - m.T / 2, z: m.T + 2 } });

  const status = issues.some((i) => i.severity === 'error') ? 'fail' : issues.some((i) => i.severity === 'warning') ? 'warn' : 'pass';
  return { status, printer: printer.id, material, issues };
}

export function script(m: BracketDims): string {
  const p = (k: keyof BracketDims) => {
    const meta = PARAM_META[k];
    return `${k} = ${m[k]}`.padEnd(12) + `# [${meta.min}..${meta.max}, ${meta.step}] ${meta.unit ?? ''}: ${meta.label}`;
  };
  return [
    '// bracket.forma — Forma-Pipe（mock 生成）',
    ...PARAM_ORDER.map(p),
    '',
    'base = box(L, W, T)',
    'wall = box(L, T, H) |> move(0, W - T, T)',
    'body = base |> union(wall) |> fillet(edges.between(base, wall), 2)',
    'ribs = range(R) |> map(i => gusset(H * 0.6, W * 0.6, T * 0.6) |> move(rib_x(i), W - T, T))',
    'holes = grid_holes(N, rows: N >= 3 ? 2 : 1, margin: max(D * 1.6, 7)) |> cylinder(D / 2, T)',
    'part = body |> union(ribs) |> subtract(holes)',
    'export part',
  ].join('\n');
}

export function toParams(m: BracketDims, locked: Set<string>): Param[] {
  return PARAM_ORDER.map((k) => ({ name: k, value: m[k], ...PARAM_META[k], locked: locked.has(k) }));
}

export function clampDims(m: BracketDims): BracketDims {
  const out = { ...m };
  for (const k of PARAM_ORDER) {
    const meta = PARAM_META[k];
    out[k] = Math.min(meta.max, Math.max(meta.min, m[k]));
  }
  out.N = Math.round(out.N);
  out.R = Math.round(out.R);
  return out;
}
