// Worker contract, see docs/worker-api.md (forma-worker/README.md is authoritative).

export type Vec3 = [number, number, number];

export type RevBody = {
  script: string;
  overrides?: Record<string, number>;
  unit?: "mm";
  assets?: Record<string, string>;
  timeout_ms?: number;
};

export type WorkerParam = {
  name: string;
  label?: string;
  default?: number;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  description?: string;
  line?: number;
};

export type WorkerCheck = {
  id: string;
  kind: "size" | "volume" | "watertight" | "part_count" | "clearance" | "min_wall";
  part?: string;
  axis?: "x" | "y" | "z";
  a?: string;
  b?: string;
  op: "eq" | "le" | "ge" | "between";
  value?: number;
  min?: number;
  max?: number;
  tol?: number;
};

export type WorkerCheckResult = { id: string; pass: boolean; measured?: number; expected?: unknown; message?: string };

export type WorkerPart = {
  volume_mm3: number;
  bbox_min_mm: Vec3;
  bbox_max_mm: Vec3;
  size_mm: Vec3;
  watertight: boolean;
  components?: number;
  faces?: number;
};

export type WorkerEvalOk = {
  ok: true;
  script_hash?: string;
  params: WorkerParam[];
  parts: Record<string, WorkerPart>;
  bbox_mm: { min: Vec3; max: Vec3; size: Vec3 };
  volume_mm3: number;
  warnings?: string[];
  lint?: { severity: "error" | "warning" | "info"; code?: string; part?: string; message: string }[];
  checks?: WorkerCheckResult[];
  checks_passed?: boolean;
  source_unit?: string;
  text?: string;
  glb_base64?: string;
  renders?: { view: string; png_base64: string }[];
  elapsed_ms?: number;
};

export type WorkerError = {
  ok: false;
  error: string;
  kind: "bad_request" | "eval" | "bounds" | "timeout" | "resource" | "internal" | "unavailable";
  line?: number;
  col?: number;
};

export type WorkerEvalResult = WorkerEvalOk | WorkerError;

export type WorkerIssue = {
  check: string;
  severity: string; // ok | bed_contact | bridge | warning | critical
  message: string;
  location_mm?: Vec3 | null;
  bbox_mm?: { min: Vec3; max: Vec3 } | null;
  part?: string;
  count?: number;
  measured_value?: number | null;
  threshold_value?: number | null;
  /** older drafts */
  value?: number;
  limit?: number;
};

export type WorkerPrintCheckOk = {
  ok: true;
  printable: boolean;
  report: {
    printable?: boolean;
    checks?: Record<string, string>; // check name -> pass | warn | fail
    issues: WorkerIssue[];
    stats?: {
      volume_mm3?: number;
      part_mass_g?: number;
      total_time_min?: number;
      min_wall_measured_mm?: number;
      [k: string]: unknown;
    };
  };
  orientation?: { support_volume_proxy_mm3?: number; [k: string]: unknown };
  heatmap_base64?: string;
};

export type WorkerPrinters = {
  default_printer?: string;
  printers: { id: string; name: string; tech?: string; build_volume_mm: Vec3 }[];
  materials: { id: string; name: string }[];
};

export type RenderView = "quad" | "iso" | "front" | "back" | "left" | "right" | "top";

export interface WorkerClient {
  health(): Promise<boolean>;
  languageGuide(topic?: string): Promise<string>;
  printers(): Promise<WorkerPrinters>;
  params(script: string): Promise<WorkerParam[] | WorkerError>;
  eval(
    body: RevBody & { checks?: WorkerCheck[]; glb?: boolean; renders?: { view: RenderView; size?: number }[] },
    signal?: AbortSignal,
  ): Promise<WorkerEvalResult>;
  query(
    body: RevBody & { what: string; part?: string; z?: number; a?: string; b?: string },
    signal?: AbortSignal,
  ): Promise<{ ok: true; text: string; data?: unknown } | WorkerError>;
  render(
    body: RevBody & { view: RenderView; part?: string; size?: number; overlay?: "dfm"; printer?: string; material?: string },
    signal?: AbortSignal,
  ): Promise<{ ok: true; mime: string; data_base64: string } | WorkerError>;
  printCheck(
    body: RevBody & { printer: string; material?: string; orient?: boolean; heatmap?: boolean },
    signal?: AbortSignal,
  ): Promise<WorkerPrintCheckOk | WorkerError>;
  export(
    body: RevBody & { format: string; part?: string; printer?: string; material?: string; orient?: boolean },
    signal?: AbortSignal,
  ): Promise<{ ok: true; contentType: string; filename?: string; data: Buffer } | WorkerError>;
}
