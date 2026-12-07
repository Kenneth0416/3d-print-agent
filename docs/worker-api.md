# forma-worker HTTP API (backend ↔ worker)

Contract between `backend/` (client) and `forma-worker/` (server). The worker's `forma-worker/README.md` is authoritative; this is the subset the backend relies on.

- Base URL: env `FORMA_WORKER_URL`, default `http://localhost:8090`.
- Stateless. Every request re-evaluates the whole script on a fresh Scene in a killable sandbox, `allow_fs_import=false`, no path arguments.
- All lengths are millimetres.

## Common request body `Rev`

```ts
type Rev = {
  script: string;
  overrides?: Record<string, number>;
  unit?: "mm";
  assets?: Record<string, string>;     // name -> base64
  timeout_ms?: number;                  // default 10000, max 30000
};
```

## Errors

`{ ok: false, error: string, kind: "bad_request" | "eval" | "bounds" | "timeout" | "resource" | "internal", line?: number, col?: number }`
HTTP 400 bad_request, 422 eval/bounds (script failed or override out of range), 504 timeout, 507 resource, 500 internal.
The backend treats 422 as a normal "model failed to evaluate" result and passes the message to the agent.

## Endpoints

| Method | Path | Body | Response |
|---|---|---|---|
| GET | `/health` | | `{status:"ok", version, forma_version}` |
| GET | `/v1/spec?topic=` | | `text/plain` Forma-Pipe language guide (goes into the system prompt) |
| GET | `/v1/printers` | | `{printers:[{id,name,tech,build_volume_mm:[x,y,z]}], materials:[{id,name}]}` |
| POST | `/v1/params` | `{script}` | `{params: Param[]}` (no eval) |
| POST | `/v1/eval` | `Rev & {checks?: Check[], glb?: boolean, renders?: {view, size?}[]}` | `EvalResult` |
| POST | `/v1/query` | `Rev & {what, part?, z?, a?, b?}` | `{ok, text, data}` |
| POST | `/v1/render` | `Rev & {view, part?, size?, overlay?: "dfm", printer?, material?}` | `{ok, mime:"image/png", data_base64}` |
| POST | `/v1/print/check` | `Rev & {printer, material?, orient?: boolean, heatmap?: boolean}` | `PrintCheckResult` |
| POST | `/v1/export` | `Rev & {format:"stl"\|"3mf"\|"step"\|"glb"\|"obj", part?, printer?, material?, orient?}` | binary with `Content-Type` + `Content-Disposition` |

`what` for `/v1/query`: `summary | part | lint | section | clearance | features`. `section` uses `part, z`; `clearance` uses `a, b`.
`view` for `/v1/render`: `quad | iso | front | back | left | right | top`; `size` ≤ 1024, default 512.

```ts
type Param = { name: string; label?: string; default: number; value: number;
  min?: number; max?: number; step?: number; unit?: string; description?: string; line?: number };

type Check = { id: string;
  kind: "size" | "volume" | "watertight" | "part_count" | "clearance" | "min_wall";
  part?: string; axis?: "x" | "y" | "z"; a?: string; b?: string;
  op: "eq" | "le" | "ge" | "between"; value?: number; min?: number; max?: number; tol?: number };

type CheckResult = { id: string; pass: boolean; measured?: number; expected?: string; message?: string };

type PartInfo = { volume_mm3: number; bbox_min_mm: [number,number,number]; bbox_max_mm: [number,number,number];
  size_mm: [number,number,number]; watertight: boolean; components: number; faces: number };

type EvalResult = {
  ok: true; script_hash: string; params: Param[];
  parts: Record<string, PartInfo>;
  bbox_mm: { min: [number,number,number]; max: [number,number,number]; size: [number,number,number] };
  volume_mm3: number; warnings: string[];
  lint: { severity: "error" | "warning" | "info"; part?: string; message: string }[];
  checks: CheckResult[];
  text: string;                 // forma observation text, short
  glb_base64?: string;          // when glb: true; GLB nodes are named by part
  renders?: { view: string; png_base64: string }[];
  elapsed_ms: number;
};

type PrintCheckResult = {
  ok: true; printable: boolean;
  report: {
    checks: { name: string; pass: boolean; message?: string }[];
    issues: { check: string; severity: "error" | "warning" | "info"; message: string;
              location_mm?: [number,number,number]; bbox_mm?: { min: [number,number,number]; max: [number,number,number] };
              part?: string; value?: number; limit?: number }[];   // no per-face arrays
    stats: { volume_mm3: number; est_mass_g?: number; est_time_min?: number; support_volume_mm3?: number };
  };
  orientation?: unknown;
  heatmap_base64?: string;
};
```

Locks: the backend turns each locked spec dimension into a `kind:"size"` check (`op:"between"`, `min/max` = target ± tol) and rejects the change when it fails.
