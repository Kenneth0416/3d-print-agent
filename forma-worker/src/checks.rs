//! Acceptance checks evaluated on *measured* geometry (never on parameter names), so that a
//! locked requirement such as "outer width = 80 mm ± 0.2" cannot be bypassed by renaming a
//! parameter or rewriting it as an expression.

use forma_core::Scene;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Debug, Clone, Deserialize)]
pub struct Check {
    pub id: String,
    pub kind: String,
    #[serde(default)]
    pub part: Option<String>,
    #[serde(default)]
    pub axis: Option<String>,
    #[serde(default)]
    pub a: Option<String>,
    #[serde(default)]
    pub b: Option<String>,
    #[serde(default)]
    pub op: Option<String>,
    #[serde(default)]
    pub value: Option<f64>,
    #[serde(default)]
    pub min: Option<f64>,
    #[serde(default)]
    pub max: Option<f64>,
    #[serde(default)]
    pub tol: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct CheckResult {
    pub id: String,
    pub pass: bool,
    pub measured: Value,
    pub expected: Value,
    pub message: String,
}

pub const MAX_CHECKS: usize = 64;
const DEFAULT_TOL: f64 = 0.01;

fn axis_index(axis: Option<&str>) -> Result<usize, String> {
    match axis.map(|a| a.trim().to_ascii_lowercase()) {
        Some(a) if a == "x" => Ok(0),
        Some(a) if a == "y" => Ok(1),
        Some(a) if a == "z" => Ok(2),
        Some(other) => Err(format!("axis must be x, y or z, got '{other}'")),
        None => Err("missing 'axis' (x, y or z)".into()),
    }
}

/// Bounding box (min, max) in scene units of one part or of the whole scene.
pub fn bbox(scene: &Scene, part: Option<&str>) -> Result<([f64; 3], [f64; 3]), String> {
    let mesh = match part {
        Some(p) => scene.merged_mesh(Some(p)).map_err(|e| e.to_string())?,
        None => scene.merged_scene_mesh().map_err(|e| e.to_string())?,
    };
    let bb = mesh.aabb();
    if !bb.is_valid() {
        return Err("empty geometry".into());
    }
    Ok(([bb.min.x, bb.min.y, bb.min.z], [bb.max.x, bb.max.y, bb.max.z]))
}

fn volume(scene: &Scene, part: Option<&str>) -> Result<f64, String> {
    let inv = scene.invariants_map();
    match part {
        Some(p) => inv
            .get(p)
            .map(|i| i.volume)
            .ok_or_else(|| format!("unknown part '{p}'")),
        None => Ok(inv.values().map(|i| i.volume).sum()),
    }
}

fn compare(check: &Check, measured: f64) -> Result<(bool, Value), String> {
    let tol = check.tol.unwrap_or(DEFAULT_TOL).abs();
    let op = check.op.as_deref().unwrap_or("eq");
    match op {
        "eq" => {
            let v = check.value.ok_or("op 'eq' needs 'value'")?;
            Ok(((measured - v).abs() <= tol, json!({ "op": "eq", "value": v, "tol": tol })))
        }
        "le" => {
            let v = check.value.ok_or("op 'le' needs 'value'")?;
            Ok((measured <= v + tol, json!({ "op": "le", "value": v, "tol": tol })))
        }
        "ge" => {
            let v = check.value.ok_or("op 'ge' needs 'value'")?;
            Ok((measured >= v - tol, json!({ "op": "ge", "value": v, "tol": tol })))
        }
        "between" => {
            let lo = check.min.ok_or("op 'between' needs 'min'")?;
            let hi = check.max.ok_or("op 'between' needs 'max'")?;
            Ok((
                measured >= lo - tol && measured <= hi + tol,
                json!({ "op": "between", "min": lo, "max": hi, "tol": tol }),
            ))
        }
        other => Err(format!("unknown op '{other}' (eq, le, ge, between)")),
    }
}

fn round4(v: f64) -> f64 {
    (v * 1e4).round() / 1e4
}

fn eval_one(scene: &Scene, c: &Check) -> Result<CheckResult, String> {
    let part = c.part.as_deref().filter(|s| !s.is_empty());
    let (pass, measured, expected, what) = match c.kind.as_str() {
        "size" => {
            let ax = axis_index(c.axis.as_deref())?;
            let (lo, hi) = bbox(scene, part)?;
            let m = hi[ax] - lo[ax];
            let (pass, exp) = compare(c, m)?;
            (pass, json!(round4(m)), exp, format!("size.{} mm", ["x", "y", "z"][ax]))
        }
        "volume" => {
            let m = volume(scene, part)?;
            let (pass, exp) = compare(c, m)?;
            (pass, json!(round4(m)), exp, "volume mm³".to_string())
        }
        "part_count" => {
            let m = scene.part_names().len() as f64;
            let (pass, exp) = compare(c, m)?;
            (pass, json!(m), exp, "part count".to_string())
        }
        "watertight" => {
            let inv = scene.invariants_map();
            let wt = match part {
                Some(p) => inv.get(p).ok_or_else(|| format!("unknown part '{p}'"))?.watertight,
                None => inv.values().all(|i| i.watertight),
            };
            (wt, json!(wt), json!(true), "watertight".to_string())
        }
        "clearance" => {
            let a = c.a.as_deref().ok_or("clearance needs 'a' and 'b'")?;
            let b = c.b.as_deref().ok_or("clearance needs 'a' and 'b'")?;
            let rep = scene.clearance(a, b).map_err(|e| e.to_string())?;
            let m = if rep.intersecting { 0.0 } else { rep.min_distance };
            let (pass, exp) = compare(c, m)?;
            (pass, json!(round4(m)), exp, format!("clearance({a},{b}) mm"))
        }
        "min_wall" => {
            let (_, feats) = scene.features(part).map_err(|e| e.to_string())?;
            let m = feats
                .wall_thickness
                .as_ref()
                .map(|w| w.min)
                .ok_or("wall thickness could not be measured for this part")?;
            let (pass, exp) = compare(c, m)?;
            (pass, json!(round4(m)), exp, "min wall mm".to_string())
        }
        other => {
            return Err(format!(
                "unknown check kind '{other}' (size, volume, part_count, watertight, clearance, min_wall)"
            ))
        }
    };
    let scope = part.map(|p| format!(" [{p}]")).unwrap_or_default();
    let message = format!(
        "{}{}: measured {} → {}",
        what,
        scope,
        measured,
        if pass { "pass" } else { "FAIL" }
    );
    Ok(CheckResult { id: c.id.clone(), pass, measured, expected, message })
}

/// Run all checks against an mm-scaled scene. A check that cannot be evaluated (unknown part,
/// bad op) is reported as failed with the reason, never silently skipped.
pub fn run_checks(scene: &Scene, checks: &[Check]) -> Vec<CheckResult> {
    checks
        .iter()
        .map(|c| {
            eval_one(scene, c).unwrap_or_else(|e| CheckResult {
                id: c.id.clone(),
                pass: false,
                measured: Value::Null,
                expected: Value::Null,
                message: format!("check error: {e}"),
            })
        })
        .collect()
}
