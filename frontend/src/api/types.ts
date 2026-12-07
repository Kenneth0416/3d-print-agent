// Workbench ↔ backend types. These mirror docs/api.md (owned by backend/) field for field,
// so the HTTP adapter passes JSON through unchanged. UI-only helpers live at the bottom.

export type Vec3 = [number, number, number];
export interface BBoxMm { min: Vec3; max: Vec3 }

export interface Param {
  name: string;
  label?: string;
  value: number;
  default?: number;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  description?: string;
  locked?: boolean;
}

export type Severity = 'error' | 'warning' | 'info';

export interface Issue {
  id: string;
  /** forma-print check key: watertight, wall_thickness, overhangs, bridges, floating_islands, bed_adhesion, clearance, … */
  check: string;
  severity: Severity;
  title: string;
  detail?: string;
  part?: string;
  location_mm?: { x: number; y: number; z: number };
  bbox_mm?: BBoxMm;
}

export interface CheckReport {
  status: 'pass' | 'warn' | 'fail' | 'pending';
  printer: string;
  material: string;
  issues: Issue[];
  heatmap_url?: string;
}

export interface AcceptanceItem {
  id: string;
  label: string;
  locked: boolean;
  pass: boolean;
  measured?: number;
  expected: string;
  message?: string;
}

export interface Part {
  name: string;
  bbox_mm: BBoxMm;
  volume_mm3: number;
  watertight: boolean;
}

export interface RevisionStats {
  bbox_mm: Vec3;
  volume_mm3: number;
  grams?: number;
  print_minutes?: number;
}

export type RevisionSource = 'agent' | 'user' | 'revert' | 'candidate';

export interface Revision {
  rev: number;
  parent: number | null;
  branch_id: string;
  source: RevisionSource;
  note: string;
  created_at: string;
  script: string;
  overrides: Record<string, number>;
  params: Param[];
  parts: Part[];
  stats: RevisionStats;
  acceptance: AcceptanceItem[];
  check: CheckReport;
  /** GLB url. The mock adapter uses `mock:bracket?<json dims>` instead. */
  glb_url: string;
  thumb_url?: string;
  candidate?: { group: string; index: number; label: string };
}

export type RevisionSummary = Pick<Revision, 'rev' | 'parent' | 'branch_id' | 'source' | 'note' | 'created_at' | 'stats' | 'thumb_url' | 'candidate'> & {
  check_status: CheckReport['status'];
  acceptance_pass: boolean;
  /** Not in the contract; the mock fills it so thumbnails can render without PNGs. */
  glb_url?: string;
};

export interface Dimension {
  id: string;
  label: string;
  target_mm: number;
  tol_mm: number;
  locked: boolean;
  measure: { kind: 'size'; part?: string; axis: 'x' | 'y' | 'z' };
}

export interface Spec {
  version: number;
  purpose: string;
  dimensions: Dimension[];
  mating: Array<{ id: string; label: string; description: string }>;
  loads: string;
  constraints: { fit_build_volume: boolean; watertight: boolean; min_wall_mm?: number };
  notes: string;
}

export interface SpecProposal {
  id: string;
  created_at: string;
  reason: string;
  patch: Partial<Omit<Spec, 'version'>>;
  status: 'pending' | 'accepted' | 'rejected';
}

export interface Branch {
  id: string;
  label?: string;
  head_rev: number;
  active: boolean;
  candidate?: { group: string; index: number };
}

export interface ToolCall {
  call_id: string;
  tool: string;
  label: string;
  ok: boolean;
  summary: string;
  rev?: number;
  /** model_view render (docs/api.md). */
  image_url?: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  created_at: string;
  tools?: ToolCall[];
}

export interface Project {
  id: string;
  title: string;
  printer: string;
  material: string;
  spec: Spec;
  proposals: SpecProposal[];
  head: Revision;
  branches: Branch[];
  running: boolean;
}

export interface PrinterInfo { id: string; name: string; build_volume_mm: Vec3 }
export interface MaterialInfo { id: string; name: string }

export interface Selection { part?: string; point_mm?: { x: number; y: number; z: number } }

export type RunKind = 'chat' | 'candidates' | 'fix';

export type AgentEvent =
  | { type: 'hello'; project: Project }
  | { type: 'run_start'; run_id: string; kind: RunKind }
  | { type: 'text_delta'; run_id: string; message_id: string; delta: string }
  | { type: 'message'; run_id: string; message: ChatMessage }
  | { type: 'tool_start'; run_id: string; call_id: string; tool: string; label: string }
  | { type: 'tool_end'; run_id: string; call_id: string; tool: string; label: string; ok: boolean; summary: string; rev?: number; image_url?: string }
  | { type: 'revision'; revision: Revision }
  | { type: 'check'; rev: number; check: CheckReport }
  | { type: 'spec'; spec: Spec }
  | { type: 'spec_proposal'; proposal: SpecProposal }
  | { type: 'branches'; branches: Branch[] }
  | { type: 'run_end'; run_id: string; status: 'done' | 'aborted' | 'error'; error?: string }
  | { type: 'ping' };

export const AGENT_EVENT_TYPES = [
  'hello', 'run_start', 'text_delta', 'message', 'tool_start', 'tool_end', 'revision', 'check', 'spec', 'spec_proposal', 'branches', 'run_end', 'ping',
] as const;

export type ExportFormat = 'stl' | '3mf' | 'step' | 'glb';
export type FeedbackKind = 'hole_tight' | 'hole_loose' | 'warp' | 'other';

export interface FeedbackInput { rev: number; kind: FeedbackKind; note?: string; measured_mm?: number }
export interface FeedbackResult { ok: boolean; calibration: unknown }

// ---------- UI helpers ----------

/** Selection made in the 3D view, shown as a chip above the chat input. */
export interface ViewSelection extends Selection {
  label: string;
}
