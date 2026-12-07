# forma agent backend API (frontend ↔ backend)

The backend (`backend/`) runs one pi agent session per work and owns the model state: revisions, the requirement card (spec), branches and candidates. The frontend talks to it over REST plus one SSE stream per work.

- Port `8787`. All routes live under `/api/agent`. Platform (`platform/`) owns `/api/auth`, `/api/me`, `/api/users`, `/api/works`, `/api/community`, `/api/admin`, `/api/files`, `/.well-known`. In dev, Vite proxies `/api/agent` → `localhost:8787` and the rest of `/api` → platform.
- Units: millimetres, grams, minutes (GLB files are standard glTF: metres, Y-up).
- Printer ids come from forma-worker (`bambu_p1s` default, 18 printers); material ids are upper case (`PLA`, `PETG`).
- Print-check issues may have no `location_mm` (forma-print does not locate every issue); use `heatmap_url` then.
- JSON everywhere except exports, GLB and PNG.

## Auth

`Authorization: Bearer <access JWT from platform>` (ES256, `iss: forma-platform`, `aud: forma`, verified against platform `/.well-known/jwks.json`). `EventSource` cannot set headers, so the SSE route also accepts `?access_token=<jwt>`. The server ends an SSE stream when its token expires; reconnect with a fresh token.

The backend checks access to a work by calling platform `GET /api/works/:workId` with the user's bearer token; 200 means the user may edit. Result is cached for 60 s.

Dev mode: `FORMA_AUTH=off` accepts any request as user `dev` and skips the platform check.

Errors: `{ "error": { "code": string, "message": string } }` with 400 / 401 / 403 / 404 / 409 (agent busy, stale `base_rev`) / 422 (model failed to evaluate) / 429 `too_many_runs` (the user already has `MAX_RUNS_PER_USER`, default 3, agent runs going on other works) / 502 (worker or platform down).

A run is aborted after `MAX_RUN_MINUTES` (default 30).

## Ids

- `workId` — the platform work id. One agent project per work; `POST /api/agent/projects` with that id creates it.
- `rev` — integer, increasing per project across all branches. Rev 0 is the empty starting model.
- `branchId` — the pi session-tree leaf entry id of a branch.

## Types

```ts
type Param = { name: string; label?: string; value: number; default?: number;
  min?: number; max?: number; step?: number; unit?: string; description?: string; locked?: boolean };

type Issue = { id: string; check: string; severity: "error" | "warning" | "info";
  title: string; detail?: string; part?: string;
  location_mm?: { x: number; y: number; z: number };
  bbox_mm?: { min: [number, number, number]; max: [number, number, number] } };

type CheckReport = { status: "pass" | "warn" | "fail" | "pending";
  printer: string; material: string; issues: Issue[]; heatmap_url?: string };

type AcceptanceItem = { id: string; label: string; locked: boolean; pass: boolean;
  measured?: number; expected: string; message?: string };

type Revision = {
  rev: number; parent: number | null; branch_id: string;
  source: "agent" | "user" | "revert" | "candidate";
  note: string; created_at: string;            // ISO
  script: string; overrides: Record<string, number>;
  params: Param[];
  parts: { name: string; bbox_mm: { min: [number,number,number]; max: [number,number,number] }; volume_mm3: number; watertight: boolean }[];
  stats: { bbox_mm: [number, number, number]; volume_mm3: number; grams?: number; print_minutes?: number };
  acceptance: AcceptanceItem[];
  check: CheckReport;                          // status "pending" until a print check has run
  glb_url: string;                             // GET, auth required; standard glTF (metres, Y-up), node name = part name
  thumb_url?: string;
  candidate?: { group: string; index: number; label: string };
};

type RevisionSummary = Pick<Revision, "rev" | "parent" | "branch_id" | "source" | "note" | "created_at" | "stats" | "thumb_url" | "candidate">
  & { check_status: CheckReport["status"]; acceptance_pass: boolean };

type Dimension = { id: string; label: string; target_mm: number; tol_mm: number; locked: boolean;
  measure: { kind: "size"; part?: string; axis: "x" | "y" | "z" } };

type Spec = {
  version: number;                 // bumps on every change
  purpose: string;                 // what it is for
  dimensions: Dimension[];         // key sizes; locked ones are enforced on measured geometry
  mating: { id: string; label: string; description: string }[];   // parts it must fit
  loads: string;                   // how it is loaded, free text (no FEA)
  constraints: { fit_build_volume: boolean; watertight: boolean; min_wall_mm?: number };
  notes: string;
};

type SpecProposal = { id: string; created_at: string; reason: string;
  patch: Partial<Omit<Spec, "version">>; status: "pending" | "accepted" | "rejected" };

type Branch = { id: string; label?: string; head_rev: number; active: boolean;
  candidate?: { group: string; index: number } };

type ChatMessage = { id: string; role: "user" | "assistant";
  text: string; created_at: string;
  tools?: { call_id: string; tool: string; label: string; ok: boolean; summary: string; rev?: number }[] };

type Project = {
  id: string; title: string; printer: string; material: string;
  spec: Spec; proposals: SpecProposal[];
  head: Revision; branches: Branch[];
  running: boolean;
};
```

## REST

| Method | Path | Body | Returns |
|---|---|---|---|
| GET | `/api/agent/health` | | `{ok, worker: boolean, model}` |
| GET | `/api/agent/printers` | | `{printers:[{id,name,build_volume_mm}], materials:[{id,name}]}` |
| POST | `/api/agent/projects` | `{work_id, title?, printer?, material?, spec?, script?}` | `Project` (201; 200 if it already exists) |
| GET | `/api/agent/projects/:id` | | `Project` |
| PATCH | `/api/agent/projects/:id` | `{title?, printer?, material?}` | `Project` |
| GET | `/api/agent/projects/:id/messages` | | `ChatMessage[]` on the active branch |
| POST | `/api/agent/projects/:id/messages` | `{text, selection?: {part?: string, point_mm?: {x,y,z}}}` | 202 `{run_id}`; 409 if a run is active |
| POST | `/api/agent/projects/:id/abort` | | `{ok}` |
| GET | `/api/agent/projects/:id/events` | | SSE stream, see below |
| GET | `/api/agent/projects/:id/revisions` | | `RevisionSummary[]` (all branches, newest first) |
| GET | `/api/agent/projects/:id/revisions/:rev` | | `Revision` |
| GET | `/api/agent/projects/:id/revisions/:rev/model.glb` | | `model/gltf-binary` |
| GET | `/api/agent/projects/:id/revisions/:rev/thumb.png` | | `image/png` |
| GET | `/api/agent/projects/:id/revisions/:rev/heatmap.png` | | `image/png` DFM heatmap after a print check |
| GET | `/api/agent/projects/:id/renders/:key.png` | | `image/png` from `model_view` |
| POST | `/api/agent/projects/:id/params` | `{base_rev, values: {name: number}}` | `Revision` (new head); 409 if running or `base_rev` ≠ head; 422 if a locked dimension fails |
| POST | `/api/agent/projects/:id/revert` | `{rev}` | `Revision` (new head copying that rev's script and overrides) |
| POST | `/api/agent/projects/:id/load` | `{script, overrides?, spec?, note?}` | `Revision` (new head, `source:"user"`); `spec`, if given, replaces the card first. For restoring a platform version |
| POST | `/api/agent/projects/:id/check` | `{rev?}` | `CheckReport` (also stored on the revision) |
| GET | `/api/agent/projects/:id/spec` | | `{spec, proposals}` |
| PUT | `/api/agent/projects/:id/spec` | `Spec` (user edit / lock; `version` must match) | `{spec}`; 409 on version mismatch |
| POST | `/api/agent/projects/:id/spec/proposals/:pid` | `{accept: boolean}` | `{spec, proposal}` |
| POST | `/api/agent/projects/:id/candidates` | `{count: 2..4, brief?}` | 202 `{group}`; the agent builds each option on its own branch |
| POST | `/api/agent/projects/:id/candidates/:rev/choose` | | `Project` (checks out that branch) |
| GET | `/api/agent/projects/:id/branches` | | `Branch[]` |
| POST | `/api/agent/projects/:id/branches/:branchId/checkout` | | `Project` |
| GET | `/api/agent/projects/:id/export?rev=&format=stl\|3mf\|step\|glb` | | file download |
| POST | `/api/agent/projects/:id/feedback` | `{rev, kind: "hole_tight"\|"hole_loose"\|"warp"\|"other", note?, measured_mm?}` | `{ok, calibration}` — updates the printer profile tolerance the agent sees |

Export is a host endpoint, never an agent tool.

## SSE `/api/agent/projects/:id/events`

Each event is `event: <type>` + `data: <json>`. On connect the server sends `hello` with the full `Project`; reconnecting clients should refetch nothing else.

| type | data |
|---|---|
| `hello` | `{project: Project}` |
| `run_start` | `{run_id, kind: "chat" \| "candidates" \| "fix"}` |
| `text_delta` | `{run_id, message_id, delta}` |
| `message` | `{run_id, message: ChatMessage}` (final assistant or user message) |
| `tool_start` | `{run_id, call_id, tool, label}` |
| `tool_end` | `{run_id, call_id, tool, label, ok, summary, rev?, image_url?}` (`image_url` for `model_view` renders) |
| `revision` | `{revision: Revision}` (new head on the active branch) |
| `check` | `{rev, check: CheckReport}` |
| `spec` | `{spec: Spec}` |
| `spec_proposal` | `{proposal: SpecProposal}` |
| `branches` | `{branches: Branch[]}` |
| `run_end` | `{run_id, status: "done" \| "aborted" \| "error", error?}` (`error` is user-presentable, e.g. missing LLM key) |
| `ping` | `{}` every 20 s |

Tool names in `tool_start/tool_end`: `model_apply`, `params_set`, `model_query`, `model_view`, `print_check`, `model_try`, `spec_propose`. `label` is a short human string for the step log.

## Saving to the platform

The backend does not write to platform. When the user saves, the frontend takes a `Revision` and calls platform `POST /api/works/:id/versions {script, params, spec, message, agentSessionId: rev}`, uploading `thumb.png` / `model.glb` fetched from this API.

## Running a fix

"Let AI fix" on an issue is just `POST /messages` with text like `修复问题 <issue.title>` and `selection.part = issue.part`.
