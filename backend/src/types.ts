// Shared types. Shapes mirror docs/api.md (frontend <-> backend).

export type Vec3 = [number, number, number];

export type Param = {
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
};

export type Issue = {
  id: string;
  check: string;
  severity: "error" | "warning" | "info";
  title: string;
  detail?: string;
  part?: string;
  location_mm?: { x: number; y: number; z: number };
  bbox_mm?: { min: Vec3; max: Vec3 };
};

export type CheckReport = {
  status: "pass" | "warn" | "fail" | "pending";
  printer: string;
  material: string;
  issues: Issue[];
  heatmap_url?: string;
  stats?: { volume_mm3?: number; grams?: number; print_minutes?: number; support_volume_mm3?: number };
};

export type AcceptanceItem = {
  id: string;
  label: string;
  locked: boolean;
  pass: boolean;
  measured?: number;
  expected: string;
  message?: string;
};

export type RevisionSource = "agent" | "user" | "revert" | "candidate";

export type PartSummary = { name: string; bbox_mm: { min: Vec3; max: Vec3 }; volume_mm3: number; watertight: boolean };

export type Revision = {
  rev: number;
  parent: number | null;
  branch_id: string;
  source: RevisionSource;
  note: string;
  created_at: string;
  script: string;
  overrides: Record<string, number>;
  params: Param[];
  parts: PartSummary[];
  stats: { bbox_mm: Vec3; volume_mm3: number; grams?: number; print_minutes?: number };
  acceptance: AcceptanceItem[];
  check: CheckReport;
  glb_url: string;
  thumb_url?: string;
  candidate?: { group: string; index: number; label: string };
  lint?: { severity: string; part?: string; message: string }[];
  observation?: string;
};

export type RevisionSummary = Pick<
  Revision,
  "rev" | "parent" | "branch_id" | "source" | "note" | "created_at" | "stats" | "thumb_url" | "candidate"
> & { check_status: CheckReport["status"]; acceptance_pass: boolean };

export type Dimension = {
  id: string;
  label: string;
  target_mm: number;
  tol_mm: number;
  locked: boolean;
  measure: { kind: "size"; part?: string; axis: "x" | "y" | "z" };
};

export type Spec = {
  version: number;
  purpose: string;
  dimensions: Dimension[];
  mating: { id: string; label: string; description: string }[];
  loads: string;
  constraints: { fit_build_volume: boolean; watertight: boolean; min_wall_mm?: number };
  notes: string;
};

export type SpecPatch = Partial<Omit<Spec, "version">>;

export type SpecProposal = {
  id: string;
  created_at: string;
  reason: string;
  patch: SpecPatch;
  status: "pending" | "accepted" | "rejected";
};

export type Branch = {
  id: string;
  label?: string;
  head_rev: number;
  active: boolean;
  candidate?: { group: string; index: number };
};

export type ChatTool = { call_id: string; tool: string; label: string; ok: boolean; summary: string; rev?: number };

export type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  text: string;
  created_at: string;
  tools?: ChatTool[];
};

export type Calibration = {
  printer: string;
  hole_offset_mm: number; // added to nominal hole diameters
  feedback: { rev: number; kind: string; note?: string; measured_mm?: number; at: string }[];
};

export type Project = {
  id: string;
  title: string;
  printer: string;
  material: string;
  spec: Spec;
  proposals: SpecProposal[];
  head: Revision;
  branches: Branch[];
  running: boolean;
};

/** What a revision is, independent of evaluation: the design doc's {script, overrides}. */
export type RevState = { rev: number; parent: number | null; script: string; overrides: Record<string, number> };
