//! Endpoint logic. Every function here is pure with respect to the host: it takes the request
//! body, builds a fresh `Scene` with filesystem import disabled, and returns a response value.
//! In production these run inside a sandboxed child process (see `sandbox.rs`).

use crate::checks::{run_checks, Check, MAX_CHECKS};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use forma_cad::params::{apply_param_overrides, extract_params, ParamSchema};
use forma_core::{LintOptions, MeshInvariants, Scene, Unit};
use forma_lang::{eval_script, spec_topic, Dialect, SPEC_PIPE, SPEC_PIPE_GBNF};
use forma_print::{
    default_material_for_printer, get_material, get_printer, list_materials, list_printers,
    DfmOptions, DfmReport, Export3mfOptions, LoadedGeometry, LoadedInput, MaterialProfile,
    PrinterProfile, DEFAULT_PRINTER_ID,
};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::time::Instant;

pub const MAX_SCRIPT_BYTES: usize = 256 * 1024;
pub const MAX_ASSETS: usize = 16;
pub const MAX_ASSET_BYTES_TOTAL: usize = 12 * 1024 * 1024;
pub const MAX_RENDER_SIZE: usize = 1024;
pub const MAX_RENDERS: usize = 6;
pub const DEFAULT_TIMEOUT_MS: u64 = 10_000;
pub const MAX_TIMEOUT_MS: u64 = 30_000;

/// A fully materialised HTTP response produced by a job.
#[derive(Debug, Clone)]
pub struct JobResponse {
    pub status: u16,
    pub content_type: String,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl JobResponse {
    pub fn json(status: u16, v: Value) -> Self {
        Self {
            status,
            content_type: "application/json".into(),
            headers: Vec::new(),
            body: v.to_string().into_bytes(),
        }
    }
    pub fn text(status: u16, s: impl Into<String>) -> Self {
        Self {
            status,
            content_type: "text/plain; charset=utf-8".into(),
            headers: Vec::new(),
            body: s.into().into_bytes(),
        }
    }
    pub fn error(status: u16, kind: &str, message: impl Into<String>) -> Self {
        let message = message.into();
        let mut err = json!({ "ok": false, "error": message, "kind": kind });
        if let Some(line) = extract_line(&message) {
            err["line"] = json!(line);
        }
        Self::json(status, err)
    }
    pub fn json_value(&self) -> Option<Value> {
        if self.content_type.starts_with("application/json") {
            serde_json::from_slice(&self.body).ok()
        } else {
            None
        }
    }
}

/// Best-effort line number from a forma-lang error ("line 3: ..." / "L3" / "stmt 3").
fn extract_line(msg: &str) -> Option<usize> {
    let lower = msg.to_ascii_lowercase();
    for key in ["line ", "line:", "stmt "] {
        if let Some(pos) = lower.find(key) {
            let digits: String = lower[pos + key.len()..]
                .chars()
                .skip_while(|c| c.is_whitespace())
                .take_while(char::is_ascii_digit)
                .collect();
            if let Ok(n) = digits.parse() {
                return Some(n);
            }
        }
    }
    None
}

type JobResult<T> = Result<T, JobResponse>;

fn bad(msg: impl Into<String>) -> JobResponse {
    JobResponse::error(400, "bad_request", msg)
}

/// Common request body ("Rev"): one revision of the model.
#[derive(Debug, Deserialize)]
struct RevReq {
    script: String,
    #[serde(default)]
    overrides: BTreeMap<String, f64>,
    #[serde(default)]
    unit: Option<String>,
    #[serde(default)]
    strict: Option<bool>,
    #[serde(default)]
    assets: BTreeMap<String, String>,
}

/// A model evaluated on a fresh scene, rescaled to millimetres.
pub struct Evaluated {
    pub script_hash: String,
    pub rewritten_script: String,
    pub schema: ParamSchema,
    /// Scene in millimetres with instances baked into named parts.
    pub scene_mm: Scene,
    /// Unit the script itself declared/used.
    pub source_unit: Unit,
    pub text: String,
    pub warnings: Vec<String>,
    pub eval_ms: f64,
}

fn parse_body<T: for<'de> Deserialize<'de>>(body: &[u8]) -> JobResult<T> {
    serde_json::from_slice(body).map_err(|e| bad(format!("invalid request JSON: {e}")))
}

pub fn script_hash(script: &str, overrides: &BTreeMap<String, f64>) -> String {
    let mut h = Sha256::new();
    h.update(script.as_bytes());
    h.update([0u8]);
    // BTreeMap → deterministic order.
    h.update(serde_json::to_string(overrides).unwrap_or_default().as_bytes());
    let digest = h.finalize();
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

fn evaluate(req: &RevReq) -> JobResult<Evaluated> {
    if req.script.len() > MAX_SCRIPT_BYTES {
        return Err(bad(format!("script exceeds {MAX_SCRIPT_BYTES} bytes")));
    }
    if req.assets.len() > MAX_ASSETS {
        return Err(bad(format!("at most {MAX_ASSETS} assets allowed")));
    }
    let hash = script_hash(&req.script, &req.overrides);
    let (schema, rewritten) = if req.overrides.is_empty() {
        (extract_params(&req.script), req.script.clone())
    } else {
        apply_param_overrides(&req.script, &req.overrides, true)
            .map_err(|e| {
                let msg = e.to_string();
                let msg = msg.split_once(": ").map(|(_, m)| m.to_string()).unwrap_or(msg);
                JobResponse::error(422, "bounds", msg)
            })?
    };

    let mut scene = Scene::new();
    // Sandbox: never read the host filesystem; only in-memory assets are loadable.
    scene.allow_fs_import = false;
    scene.fs_import_root = None;
    scene.strict_manifold = req.strict.unwrap_or(false);
    scene.unit = match req.unit.as_deref() {
        Some(u) => Unit::parse(u).map_err(bad)?,
        None => Unit::Millimeter,
    };
    let mut total = 0usize;
    for (name, b64) in &req.assets {
        let bytes = B64
            .decode(b64.trim())
            .map_err(|e| bad(format!("asset '{name}': invalid base64: {e}")))?;
        total += bytes.len();
        if total > MAX_ASSET_BYTES_TOTAL {
            return Err(bad(format!("assets exceed {MAX_ASSET_BYTES_TOTAL} bytes")));
        }
        scene.insert_asset(name.clone(), bytes);
    }

    let t0 = Instant::now();
    let obs = eval_script(&mut scene, Dialect::Pipe, &rewritten)
        .map_err(|e| JobResponse::error(422, "eval", e))?;
    let eval_ms = t0.elapsed().as_secs_f64() * 1000.0;
    if scene.part_names().is_empty() && scene.total_instance_count() == 0 {
        return Err(JobResponse::error(
            422,
            "eval",
            "script produced no parts (assign geometry to a name, e.g. `body = box(10,10,10)`)",
        ));
    }
    let source_unit = scene.unit;
    let warnings = obs.warnings.clone();
    let scene_mm = to_mm(&scene);
    Ok(Evaluated {
        script_hash: hash,
        rewritten_script: rewritten,
        schema,
        scene_mm,
        source_unit,
        text: obs.text,
        warnings,
        eval_ms,
    })
}

/// Rescale to millimetres and bake instances so that every measurement downstream is in mm
/// and every placed node is a named part.
fn to_mm(scene: &Scene) -> Scene {
    let k = scene.unit.meters_per_unit() * 1000.0;
    if (k - 1.0).abs() < 1e-12 && scene.total_instance_count() == 0 {
        return scene.clone();
    }
    let mut out = scene.map_world_vertices(|p| p * k);
    out.unit = Unit::Millimeter;
    out
}

fn r3(v: [f64; 3]) -> [f64; 3] {
    [round(v[0]), round(v[1]), round(v[2])]
}
fn round(v: f64) -> f64 {
    (v * 1e4).round() / 1e4
}

fn part_json(inv: &MeshInvariants) -> Value {
    let size = [
        inv.bbox_max[0] - inv.bbox_min[0],
        inv.bbox_max[1] - inv.bbox_min[1],
        inv.bbox_max[2] - inv.bbox_min[2],
    ];
    json!({
        "volume_mm3": round(inv.volume),
        "area_mm2": round(inv.surface_area),
        "bbox_min_mm": r3(inv.bbox_min),
        "bbox_max_mm": r3(inv.bbox_max),
        "size_mm": r3(size),
        "watertight": inv.watertight,
        "components": inv.components,
        "faces": inv.faces,
        "tris": inv.tris,
        "non_manifold_edges": inv.non_manifold_edges,
    })
}

fn parts_and_bbox(scene: &Scene) -> (Value, Value, f64) {
    let inv = scene.invariants_map();
    let mut parts = Map::new();
    let mut lo = [f64::INFINITY; 3];
    let mut hi = [f64::NEG_INFINITY; 3];
    let mut vol = 0.0;
    for (name, i) in &inv {
        parts.insert(name.clone(), part_json(i));
        vol += i.volume;
        for a in 0..3 {
            lo[a] = lo[a].min(i.bbox_min[a]);
            hi[a] = hi[a].max(i.bbox_max[a]);
        }
    }
    let bbox = if inv.is_empty() {
        Value::Null
    } else {
        json!({ "min": r3(lo), "max": r3(hi), "size": r3([hi[0]-lo[0], hi[1]-lo[1], hi[2]-lo[2]]) })
    };
    (Value::Object(parts), bbox, round(vol))
}

fn lint_json(scene: &Scene) -> Value {
    let rep = scene.lint(LintOptions::default());
    Value::Array(
        rep.findings
            .iter()
            .map(|f| {
                json!({
                    "severity": match f.severity { forma_core::LintSeverity::Warn => "warning", forma_core::LintSeverity::Info => "info" },
                    "code": f.code,
                    "part": f.part,
                    "message": f.message,
                })
            })
            .collect(),
    )
}

fn params_json(schema: &ParamSchema) -> Value {
    serde_json::to_value(&schema.params).unwrap_or(Value::Array(vec![]))
}

fn glb_bytes(scene: &Scene) -> Result<Vec<u8>, String> {
    // Node names = part names (glTF, metres, Y-up).
    scene.export_scene_glb_bytes(true).map_err(|e| e.to_string())
}

fn render_png(scene: &Scene, part: Option<&str>, view: &str, size: usize) -> Result<Vec<u8>, String> {
    let size = size.clamp(128, MAX_RENDER_SIZE);
    let view = view.trim().to_ascii_lowercase();
    if !matches!(view.as_str(), "quad" | "iso" | "front" | "back" | "left" | "right" | "top") {
        return Err(format!("unknown view '{view}' (quad, iso, front, back, left, right, top)"));
    }
    match part {
        Some(p) => scene.render_preview_view_bytes(Some(p), size, &view),
        None => scene.render_preview_scene_view_bytes(size, &view),
    }
    .map_err(|e| e.to_string())
}

// ---------------------------------------------------------------------------------------------
// /v1/eval
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
struct RenderReq {
    view: String,
    #[serde(default)]
    size: Option<usize>,
    #[serde(default)]
    part: Option<String>,
}

#[derive(Debug, Deserialize)]
struct EvalReq {
    #[serde(flatten)]
    rev: RevReq,
    #[serde(default)]
    checks: Vec<Check>,
    #[serde(default)]
    glb: bool,
    #[serde(default)]
    renders: Vec<RenderReq>,
    #[serde(default)]
    lint: Option<bool>,
}

pub fn eval(body: &[u8]) -> JobResponse {
    let t0 = Instant::now();
    let req: EvalReq = match parse_body(body) {
        Ok(r) => r,
        Err(e) => return e,
    };
    if req.checks.len() > MAX_CHECKS {
        return bad(format!("at most {MAX_CHECKS} checks allowed"));
    }
    if req.renders.len() > MAX_RENDERS {
        return bad(format!("at most {MAX_RENDERS} renders allowed"));
    }
    let ev = match evaluate(&req.rev) {
        Ok(e) => e,
        Err(e) => return e,
    };
    let (parts, bbox, volume) = parts_and_bbox(&ev.scene_mm);
    let checks = run_checks(&ev.scene_mm, &req.checks);
    let mut out = json!({
        "ok": true,
        "script_hash": ev.script_hash,
        "rewritten_script": ev.rewritten_script,
        "source_unit": ev.source_unit.symbol(),
        "params": params_json(&ev.schema),
        "parts": parts,
        "bbox_mm": bbox,
        "volume_mm3": volume,
        "warnings": ev.warnings,
        "checks": checks,
        "checks_passed": checks.iter().all(|c| c.pass),
        "text": ev.text,
        "eval_ms": round(ev.eval_ms),
    });
    if req.lint.unwrap_or(true) {
        out["lint"] = lint_json(&ev.scene_mm);
    }
    if req.glb {
        match glb_bytes(&ev.scene_mm) {
            Ok(b) => out["glb_base64"] = json!(B64.encode(b)),
            Err(e) => return JobResponse::error(500, "internal", format!("glb export failed: {e}")),
        }
    }
    if !req.renders.is_empty() {
        let mut renders = Vec::new();
        for r in &req.renders {
            match render_png(&ev.scene_mm, r.part.as_deref(), &r.view, r.size.unwrap_or(512)) {
                Ok(png) => renders.push(json!({ "view": r.view, "png_base64": B64.encode(png) })),
                Err(e) => return bad(format!("render '{}': {e}", r.view)),
            }
        }
        out["renders"] = Value::Array(renders);
    }
    out["elapsed_ms"] = json!(round(t0.elapsed().as_secs_f64() * 1000.0));
    JobResponse::json(200, out)
}

// ---------------------------------------------------------------------------------------------
// /v1/params
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
struct ParamsReq {
    script: String,
}

pub fn params(body: &[u8]) -> JobResponse {
    let req: ParamsReq = match parse_body(body) {
        Ok(r) => r,
        Err(e) => return e,
    };
    if req.script.len() > MAX_SCRIPT_BYTES {
        return bad(format!("script exceeds {MAX_SCRIPT_BYTES} bytes"));
    }
    let schema = extract_params(&req.script);
    JobResponse::json(200, json!({ "ok": true, "params": params_json(&schema) }))
}

// ---------------------------------------------------------------------------------------------
// /v1/query
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
struct QueryReq {
    #[serde(flatten)]
    rev: RevReq,
    what: String,
    #[serde(default)]
    part: Option<String>,
    #[serde(default)]
    z: Option<f64>,
    #[serde(default)]
    a: Option<String>,
    #[serde(default)]
    b: Option<String>,
}

pub fn query(body: &[u8]) -> JobResponse {
    let req: QueryReq = match parse_body(body) {
        Ok(r) => r,
        Err(e) => return e,
    };
    let ev = match evaluate(&req.rev) {
        Ok(e) => e,
        Err(e) => return e,
    };
    let scene = &ev.scene_mm;
    let part = req.part.as_deref().filter(|s| !s.is_empty());
    let result: Result<(String, Value), String> = match req.what.as_str() {
        "summary" => {
            let (parts, bbox, volume) = parts_and_bbox(scene);
            let text = scene.observe(0.0, None).text;
            Ok((text, json!({ "parts": parts, "bbox_mm": bbox, "volume_mm3": volume })))
        }
        "part" | "features" => {
            let name = part
                .map(str::to_string)
                .or_else(|| scene.last_part_name().map(str::to_string));
            match name {
                None => Err("scene has no parts".into()),
                Some(name) => scene
                    .features(Some(&name))
                    .map_err(|e| e.to_string())
                    .and_then(|(_, f)| {
                        let mut text = scene.observe_part(&name).map_err(|e| e.to_string())?;
                        text.push('\n');
                        text.push_str(&f.summary(&name, Unit::Millimeter));
                        let inv = scene.get_invariants(&name).map_err(|e| e.to_string())?;
                        Ok((
                            text,
                            json!({ "part": name, "invariants": part_json(inv), "features": f }),
                        ))
                    }),
            }
        }
        "lint" => {
            let rep = scene.lint(LintOptions::default());
            Ok((rep.full_text(), serde_json::to_value(&rep).unwrap_or(Value::Null)))
        }
        "section" => match (part, req.z) {
            (Some(p), Some(z)) => scene
                .section_z(p, z)
                .map(|s| (s.summary(p), serde_json::to_value(&s).unwrap_or(Value::Null)))
                .map_err(|e| e.to_string()),
            _ => Err("section needs 'part' and 'z' (mm)".into()),
        },
        "clearance" => match (req.a.as_deref(), req.b.as_deref()) {
            (Some(a), Some(b)) => scene
                .clearance(a, b)
                .map(|c| (c.summary(a, b), serde_json::to_value(&c).unwrap_or(Value::Null)))
                .map_err(|e| e.to_string()),
            _ => Err("clearance needs 'a' and 'b' part names".into()),
        },
        other => {
            return bad(format!(
                "unknown what '{other}' (summary, part, features, lint, section, clearance)"
            ))
        }
    };
    match result {
        Ok((text, data)) => JobResponse::json(
            200,
            json!({ "ok": true, "script_hash": ev.script_hash, "text": text, "data": data }),
        ),
        Err(e) => JobResponse::error(422, "query", e),
    }
}

// ---------------------------------------------------------------------------------------------
// printing helpers
// ---------------------------------------------------------------------------------------------

fn resolve_printer(
    printer: Option<&str>,
    material: Option<&str>,
) -> JobResult<(&'static PrinterProfile, &'static MaterialProfile)> {
    let pid = printer.filter(|s| !s.is_empty()).unwrap_or(DEFAULT_PRINTER_ID);
    let p = get_printer(pid).ok_or_else(|| bad(format!("unknown printer '{pid}' (see GET /v1/printers)")))?;
    let m = match material.filter(|s| !s.is_empty()) {
        Some(mid) => get_material(mid).ok_or_else(|| bad(format!("unknown material '{mid}' (see GET /v1/printers)")))?,
        None => default_material_for_printer(p),
    };
    if m.tech != p.tech {
        return Err(bad(format!(
            "material '{}' is for {:?} but printer '{}' is {:?}",
            m.id, m.tech, p.id, p.tech
        )));
    }
    Ok((p, m))
}

fn loaded(scene_mm: &Scene, part: Option<&str>, label: &str) -> JobResult<LoadedInput> {
    let geometry = match part {
        Some(p) => {
            let mesh = scene_mm.get_part(p).map_err(|e| JobResponse::error(422, "query", e.to_string()))?;
            LoadedGeometry::Mesh((**mesh).clone())
        }
        None => LoadedGeometry::Scene(scene_mm.clone()),
    };
    Ok(LoadedInput {
        source_label: label.to_string(),
        is_forma_source: true,
        mesh_unit: Some(Unit::Millimeter),
        geometry,
    })
}

#[derive(Debug, Default, Deserialize)]
struct DfmOverrides {
    layer_height_mm: Option<f64>,
    nozzle_mm: Option<f64>,
    overhang_deg: Option<f64>,
    min_wall_mm: Option<f64>,
    min_clearance_mm: Option<f64>,
    max_bridge_mm: Option<f64>,
    infill_ratio: Option<f64>,
    wall_loops: Option<u8>,
    skip_wall_thickness: Option<bool>,
}

fn dfm_options(o: &DfmOverrides) -> DfmOptions {
    let d = DfmOptions::default();
    DfmOptions {
        layer_height_mm: o.layer_height_mm,
        nozzle_mm: o.nozzle_mm,
        overhang_deg: o.overhang_deg,
        min_wall_mm: o.min_wall_mm,
        min_clearance_mm: o.min_clearance_mm,
        max_bridge_mm: o.max_bridge_mm,
        infill_ratio: o.infill_ratio.map_or(d.infill_ratio, |r| r.clamp(0.0, 1.0)),
        wall_loops: o.wall_loops.unwrap_or(d.wall_loops),
        skip_wall_thickness: o.skip_wall_thickness.unwrap_or(d.skip_wall_thickness),
        ..d
    }
}

fn severity_str(s: forma_print::FaceSeverity) -> &'static str {
    use forma_print::FaceSeverity as F;
    match s {
        F::Ok => "ok",
        F::BedContact => "bed_contact",
        F::Bridge => "bridge",
        F::Warning => "warning",
        F::Critical => "critical",
    }
}

/// DFM report without per-face arrays (those can be megabytes; the heatmap carries them visually).
fn report_json(rep: &DfmReport) -> Value {
    let issues: Vec<Value> = rep
        .issues
        .iter()
        .map(|i| {
            json!({
                "check": i.check,
                "severity": severity_str(i.severity),
                "message": i.message,
                "count": i.count,
                "affected_face_count": i.affected_faces.len(),
                "location_mm": i.location_mm.map(r3),
                "measured_value": i.measured_value,
                "threshold_value": i.threshold_value,
            })
        })
        .collect();
    json!({
        "printable": rep.printable,
        "printer_id": rep.printer_id,
        "material_id": rep.material_id,
        "checks": rep.checks,
        "issues": issues,
        "stats": rep.stats,
    })
}

// ---------------------------------------------------------------------------------------------
// /v1/print/check
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
struct PrintCheckReq {
    #[serde(flatten)]
    rev: RevReq,
    #[serde(default)]
    printer: Option<String>,
    #[serde(default)]
    material: Option<String>,
    #[serde(default)]
    orient: bool,
    #[serde(default)]
    heatmap: bool,
    #[serde(default)]
    heatmap_size: Option<usize>,
    #[serde(default)]
    part: Option<String>,
    #[serde(default)]
    options: DfmOverrides,
}

pub fn print_check(body: &[u8]) -> JobResponse {
    let req: PrintCheckReq = match parse_body(body) {
        Ok(r) => r,
        Err(e) => return e,
    };
    let (printer, material) = match resolve_printer(req.printer.as_deref(), req.material.as_deref()) {
        Ok(v) => v,
        Err(e) => return e,
    };
    let ev = match evaluate(&req.rev) {
        Ok(e) => e,
        Err(e) => return e,
    };
    let input = match loaded(&ev.scene_mm, req.part.as_deref().filter(|s| !s.is_empty()), "model") {
        Ok(i) => i,
        Err(e) => return e,
    };
    let opts = dfm_options(&req.options);
    let (input, report, orientation) = if req.orient {
        match input.auto_orient_mm(printer, material, &opts) {
            Ok((oriented, res)) => {
                let b = &res.best;
                let o = json!({
                    "rotated": res.rotated_from_input,
                    "rotation_deg": b.rotation_deg,
                    "down_direction": b.down_direction,
                    "z_height_mm": round(b.z_height_mm),
                    "support_volume_proxy_mm3": round(b.support_volume_proxy_mm3),
                    "overhang_area_mm2": round(b.overhang_area_mm2),
                    "bed_contact_area_mm2": round(b.bed_contact_area_mm2),
                    "score": b.score,
                    "candidates_evaluated": res.candidates_evaluated,
                });
                (oriented, res.report, Some(o))
            }
            Err(e) => return JobResponse::error(422, "print", e.to_string()),
        }
    } else {
        let rep = input.audit(printer, material, &opts);
        (input, rep, None)
    };
    let mut out = json!({
        "ok": true,
        "script_hash": ev.script_hash,
        "printable": report.printable,
        "printer": { "id": printer.id, "name": printer.name, "tech": printer.tech, "build_volume_mm": printer.build_volume_mm },
        "material": { "id": material.id, "name": material.name },
        "report": report_json(&report),
    });
    if let Some(o) = orientation {
        out["orientation"] = o;
    }
    if req.heatmap {
        let size = req.heatmap_size.unwrap_or(512).clamp(128, MAX_RENDER_SIZE);
        match input.render_heatmap_png(&report, size) {
            Ok(png) => out["heatmap_base64"] = json!(B64.encode(png)),
            Err(e) => return JobResponse::error(500, "internal", format!("heatmap failed: {e}")),
        }
    }
    JobResponse::json(200, out)
}

// ---------------------------------------------------------------------------------------------
// /v1/render
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
struct RenderOneReq {
    #[serde(flatten)]
    rev: RevReq,
    #[serde(default = "default_view")]
    view: String,
    #[serde(default)]
    part: Option<String>,
    #[serde(default)]
    size: Option<usize>,
    #[serde(default)]
    overlay: Option<String>,
    #[serde(default)]
    printer: Option<String>,
    #[serde(default)]
    material: Option<String>,
}

fn default_view() -> String {
    "iso".into()
}

pub fn render(body: &[u8]) -> JobResponse {
    let req: RenderOneReq = match parse_body(body) {
        Ok(r) => r,
        Err(e) => return e,
    };
    let ev = match evaluate(&req.rev) {
        Ok(e) => e,
        Err(e) => return e,
    };
    let part = req.part.as_deref().filter(|s| !s.is_empty());
    let size = req.size.unwrap_or(512).clamp(128, MAX_RENDER_SIZE);
    let png = match req.overlay.as_deref() {
        None | Some("") | Some("none") => render_png(&ev.scene_mm, part, &req.view, size),
        Some("dfm") => {
            let (printer, material) = match resolve_printer(req.printer.as_deref(), req.material.as_deref()) {
                Ok(v) => v,
                Err(e) => return e,
            };
            let input = match loaded(&ev.scene_mm, part, "model") {
                Ok(i) => i,
                Err(e) => return e,
            };
            let rep = input.audit(printer, material, &DfmOptions::default());
            render_heatmap_view(&input, &rep, &req.view, size)
        }
        Some(other) => return bad(format!("unknown overlay '{other}' (dfm)")),
    };
    match png {
        Ok(bytes) => JobResponse::json(
            200,
            json!({ "ok": true, "script_hash": ev.script_hash, "view": req.view, "mime": "image/png", "data_base64": B64.encode(bytes) }),
        ),
        Err(e) => JobResponse::error(422, "render", e),
    }
}

/// DFM heatmap rendered from the requested camera (forma-print itself only offers the quad view).
fn render_heatmap_view(input: &LoadedInput, rep: &DfmReport, view: &str, size: usize) -> Result<Vec<u8>, String> {
    let mesh = input.to_merged_mesh();
    if rep.face_severities.len() != mesh.faces.len() {
        return Err("DFM face severities do not match the mesh".into());
    }
    let diag = forma_print::build_heatmap_mesh(&mesh, &rep.face_severities);
    let view = view.trim().to_ascii_lowercase();
    if !matches!(view.as_str(), "quad" | "iso" | "front" | "back" | "left" | "right" | "top") {
        return Err(format!("unknown view '{view}' (quad, iso, front, back, left, right, top)"));
    }
    forma_core::render::render_view_png_bytes(&diag, size, &view)
}

// ---------------------------------------------------------------------------------------------
// /v1/export
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
struct ExportReq {
    #[serde(flatten)]
    rev: RevReq,
    format: String,
    #[serde(default)]
    part: Option<String>,
    #[serde(default)]
    printer: Option<String>,
    #[serde(default)]
    material: Option<String>,
    #[serde(default)]
    orient: bool,
    #[serde(default)]
    filename: Option<String>,
}

fn content_type_for(ext: &str) -> &'static str {
    match ext {
        "stl" => "model/stl",
        "3mf" => "model/3mf",
        "step" => "model/step",
        "glb" => "model/gltf-binary",
        "obj" => "model/obj",
        _ => "application/octet-stream",
    }
}

fn safe_filename(stem: &str) -> String {
    let s: String = stem
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .take(64)
        .collect();
    if s.is_empty() { "model".into() } else { s }
}

pub fn export(body: &[u8]) -> JobResponse {
    let req: ExportReq = match parse_body(body) {
        Ok(r) => r,
        Err(e) => return e,
    };
    let ext = req.format.trim().trim_start_matches('.').to_ascii_lowercase();
    let ext = if ext == "stp" { "step".to_string() } else { ext };
    if !matches!(ext.as_str(), "stl" | "3mf" | "step" | "glb" | "obj") {
        return bad(format!("unsupported format '{}' (stl, 3mf, step, glb, obj)", req.format));
    }
    let (printer, material) = match resolve_printer(req.printer.as_deref(), req.material.as_deref()) {
        Ok(v) => v,
        Err(e) => return e,
    };
    let ev = match evaluate(&req.rev) {
        Ok(e) => e,
        Err(e) => return e,
    };
    let part = req.part.as_deref().filter(|s| !s.is_empty());
    let stem = safe_filename(req.filename.as_deref().or(part).unwrap_or("model"));
    let mut input = match loaded(&ev.scene_mm, part, &stem) {
        Ok(i) => i,
        Err(e) => return e,
    };
    if req.orient {
        match input.auto_orient_mm(printer, material, &DfmOptions::default()) {
            Ok((o, _)) => input = o,
            Err(e) => return JobResponse::error(422, "print", e.to_string()),
        }
    }
    let bytes = if ext == "glb" {
        match &input.geometry {
            LoadedGeometry::Scene(s) => glb_bytes(s),
            LoadedGeometry::Mesh(m) => {
                // Wrap in a one-part scene so the glTF node is named after the part (forma-print
                // would name it "forma_mesh"), matching the "node name = part name" contract.
                let mut s = Scene::new();
                s.unit = Unit::Millimeter;
                s.set_part(part.unwrap_or(&stem), m.clone())
                    .map_err(|e| e.to_string())
                    .and_then(|_| glb_bytes(&s))
            }
        }
    } else {
        let opts = Export3mfOptions { part_name: stem.clone(), scale_to_mm: 1.0, ..Default::default() };
        input.export_to_format_bytes(&ext, printer, material, &opts).map_err(|e| e.to_string())
    };
    match bytes {
        Ok(b) => JobResponse {
            status: 200,
            content_type: content_type_for(&ext).into(),
            headers: vec![
                ("Content-Disposition".into(), format!("attachment; filename=\"{stem}.{ext}\"")),
                ("X-Forma-Script-Hash".into(), ev.script_hash),
            ],
            body: b,
        },
        Err(e) => JobResponse::error(422, "export", e),
    }
}

// ---------------------------------------------------------------------------------------------
// In-process, no-eval endpoints
// ---------------------------------------------------------------------------------------------

pub const WORKER_SPEC_NOTE: &str = "\n\nforma-worker notes: the default unit is mm (not m) unless the script calls units(...). All measurements, checks, section z and DFM results are reported in mm. Annotate tunable top-level numbers as `name = 12.0  # [min..max, step=0.5] mm: description` so they become sliders/params. load() only reads uploaded in-memory assets; there is no filesystem access.";

pub fn spec(topic: Option<&str>, format: Option<&str>) -> JobResponse {
    if format == Some("gbnf") {
        return JobResponse::text(200, SPEC_PIPE_GBNF);
    }
    match topic.filter(|t| !t.is_empty()) {
        None => JobResponse::text(200, format!("{SPEC_PIPE}{WORKER_SPEC_NOTE}")),
        Some(t) => match spec_topic(t) {
            Ok(s) => JobResponse::text(200, s),
            Err(e) => bad(e),
        },
    }
}

pub fn printers() -> JobResponse {
    JobResponse::json(
        200,
        json!({
            "default_printer": DEFAULT_PRINTER_ID,
            "printers": list_printers(None),
            "materials": list_materials(None),
        }),
    )
}

/// Dispatch a sandboxed endpoint by name (used by the child process).
pub fn dispatch(endpoint: &str, body: &[u8]) -> JobResponse {
    match endpoint {
        "eval" => eval(body),
        "query" => query(body),
        "render" => render(body),
        "print_check" => print_check(body),
        "export" => export(body),
        "params" => params(body),
        other => JobResponse::error(404, "bad_request", format!("unknown endpoint '{other}'")),
    }
}

/// Extract `timeout_ms` from a request body without fully parsing it.
pub fn requested_timeout_ms(body: &[u8]) -> u64 {
    #[derive(Deserialize)]
    struct T {
        timeout_ms: Option<u64>,
    }
    serde_json::from_slice::<T>(body)
        .ok()
        .and_then(|t| t.timeout_ms)
        .unwrap_or(DEFAULT_TIMEOUT_MS)
        .max(50)
    // The upper bound is the configured `FORMA_WORKER_MAX_TIMEOUT_MS`, applied by the sandbox.
}
