//! In-process tests of the endpoint logic (no child process).

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use forma_worker::jobs;
use serde_json::{json, Value};

const BOX_LID: &str = "width = 60.0  # [20..120, step=1] mm: Outer width\n\
h = 20  # [5..50] mm: Height\n\
body = box(width, 40, h, z0=0) | cut(cyl(5, 100))\n\
lid = box(width, 40, 3, at=(0,0,h+5))\n";

fn call(f: fn(&[u8]) -> jobs::JobResponse, body: Value) -> (u16, Value) {
    let r = f(body.to_string().as_bytes());
    let v = r.json_value().unwrap_or(Value::Null);
    (r.status, v)
}

#[test]
fn eval_reports_parts_params_and_bbox_in_mm() {
    let (st, v) = call(jobs::eval, json!({ "script": BOX_LID }));
    assert_eq!(st, 200, "{v}");
    assert_eq!(v["ok"], true);
    assert_eq!(v["source_unit"], "mm");
    assert_eq!(v["bbox_mm"]["size"], json!([60.0, 40.0, 26.5]));
    assert_eq!(v["parts"]["body"]["watertight"], true);
    assert_eq!(v["parts"]["lid"]["size_mm"], json!([60.0, 40.0, 3.0]));
    let params = v["params"].as_array().unwrap();
    assert_eq!(params.len(), 2);
    assert_eq!(params[0]["name"], "width");
    assert_eq!(params[0]["min"], 20.0);
    assert_eq!(params[0]["unit"], "mm");
    assert!(v["lint"].is_array());
    assert_eq!(v["script_hash"].as_str().unwrap().len(), 64);
}

#[test]
fn overrides_rewrite_script_and_change_geometry() {
    let (st, v) = call(jobs::eval, json!({ "script": BOX_LID, "overrides": { "width": 80 } }));
    assert_eq!(st, 200, "{v}");
    assert_eq!(v["bbox_mm"]["size"][0], 80.0);
    assert!(v["rewritten_script"].as_str().unwrap().starts_with("width = 80"));
    assert_eq!(v["params"][0]["drifted"], true);
    let (_, base) = call(jobs::eval, json!({ "script": BOX_LID }));
    assert_ne!(base["script_hash"], v["script_hash"]);
}

#[test]
fn hash_is_deterministic() {
    let (_, a) = call(jobs::eval, json!({ "script": BOX_LID, "overrides": { "h": 10, "width": 30 } }));
    let (_, b) = call(jobs::eval, json!({ "script": BOX_LID, "overrides": { "width": 30, "h": 10 } }));
    assert_eq!(a["script_hash"], b["script_hash"]);
}

#[test]
fn out_of_bounds_override_is_rejected() {
    let (st, v) = call(jobs::eval, json!({ "script": BOX_LID, "overrides": { "width": 500 } }));
    assert_eq!(st, 422);
    assert_eq!(v["kind"], "bounds");
    assert!(v["error"].as_str().unwrap().contains("exceeds max"));
    let (st, v) = call(jobs::eval, json!({ "script": BOX_LID, "overrides": { "nope": 1 } }));
    assert_eq!(st, 422);
    assert_eq!(v["kind"], "bounds");
}

#[test]
fn syntax_error_has_kind_and_line() {
    let (st, v) = call(jobs::eval, json!({ "script": "a = box(1,1,1)\nb = box(1,1" }));
    assert_eq!(st, 422);
    assert_eq!(v["kind"], "eval");
    assert_eq!(v["line"], 2);
}

#[test]
fn empty_scene_is_an_error() {
    let (st, v) = call(jobs::eval, json!({ "script": "x = 1" }));
    assert_eq!(st, 422);
    assert_eq!(v["kind"], "eval");
}

#[test]
fn filesystem_import_is_disabled() {
    for path in ["/etc/passwd", "../../etc/hosts", "Cargo.toml", "model.stl"] {
        let script = format!("a = load(\"{path}\")");
        let (st, v) = call(jobs::eval, json!({ "script": script }));
        assert_eq!(st, 422, "{path}: {v}");
        assert!(v["error"].as_str().unwrap().contains("filesystem import disabled"), "{v}");
    }
}

#[test]
fn uploaded_assets_can_be_loaded() {
    // Export an STL with the worker itself, then load it back as an in-memory asset.
    let r = jobs::export(json!({ "script": "a = box(10,20,30)", "format": "stl" }).to_string().as_bytes());
    assert_eq!(r.status, 200);
    let (st, v) = call(
        jobs::eval,
        json!({ "script": "part = load(\"cube.stl\")", "assets": { "cube.stl": B64.encode(&r.body) } }),
    );
    assert_eq!(st, 200, "{v}");
    let size = v["bbox_mm"]["size"].as_array().unwrap();
    let mut dims: Vec<f64> = size.iter().map(|x| x.as_f64().unwrap()).collect();
    dims.sort_by(|a, b| a.partial_cmp(b).unwrap());
    assert!((dims[0] - 10.0).abs() < 1e-3 && (dims[2] - 30.0).abs() < 1e-3, "{dims:?}");
}

#[test]
fn metre_scripts_are_reported_in_mm() {
    let (st, v) = call(jobs::eval, json!({ "script": "units(\"m\")\na = box(0.05, 0.02, 0.01)" }));
    assert_eq!(st, 200, "{v}");
    assert_eq!(v["source_unit"], "m");
    assert_eq!(v["bbox_mm"]["size"], json!([50.0, 20.0, 10.0]));
    let (_, v) = call(jobs::eval, json!({ "script": "a = box(0.05, 0.02, 0.01)", "unit": "m" }));
    assert_eq!(v["bbox_mm"]["size"], json!([50.0, 20.0, 10.0]));
}

#[test]
fn checks_measure_geometry_not_parameter_names() {
    let checks = json!([
        { "id": "w", "kind": "size", "axis": "x", "op": "between", "min": 59.8, "max": 60.2 },
        { "id": "w_body", "kind": "size", "part": "body", "axis": "z", "op": "eq", "value": 20 },
        { "id": "gap", "kind": "clearance", "a": "body", "b": "lid", "op": "ge", "value": 4 },
        { "id": "wt", "kind": "watertight" },
        { "id": "n", "kind": "part_count", "op": "eq", "value": 2 },
        { "id": "vol", "kind": "volume", "part": "lid", "op": "eq", "value": 7200, "tol": 0.5 },
        { "id": "ghost", "kind": "size", "part": "missing", "axis": "x", "op": "ge", "value": 1 },
    ]);
    let (st, v) = call(jobs::eval, json!({ "script": BOX_LID, "checks": checks }));
    assert_eq!(st, 200, "{v}");
    let res: std::collections::HashMap<String, Value> = v["checks"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| (c["id"].as_str().unwrap().to_string(), c.clone()))
        .collect();
    assert_eq!(res["w"]["pass"], true);
    assert_eq!(res["w_body"]["pass"], true);
    assert_eq!(res["gap"]["pass"], false, "gap is 3.5 mm");
    assert_eq!(res["gap"]["measured"], 3.5);
    assert_eq!(res["wt"]["pass"], true);
    assert_eq!(res["n"]["pass"], true);
    assert_eq!(res["vol"]["pass"], true);
    assert_eq!(res["ghost"]["pass"], false);
    assert!(res["ghost"]["message"].as_str().unwrap().starts_with("check error"));
    assert_eq!(v["checks_passed"], false);

    // A "locked" width survives renaming the parameter: it is measured, not looked up.
    let renamed = BOX_LID.replace("width", "outer_w");
    let (_, v) = call(
        jobs::eval,
        json!({ "script": renamed, "overrides": { "outer_w": 90 },
                "checks": [{ "id": "w", "kind": "size", "axis": "x", "op": "between", "min": 59.8, "max": 60.2 }] }),
    );
    assert_eq!(v["checks"][0]["pass"], false);
    assert_eq!(v["checks"][0]["measured"], 90.0);
}

fn glb_node_names(glb: &[u8]) -> Vec<String> {
    assert_eq!(&glb[0..4], b"glTF");
    let len = u32::from_le_bytes(glb[12..16].try_into().unwrap()) as usize;
    let doc: Value = serde_json::from_slice(&glb[20..20 + len]).unwrap();
    doc["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|n| n["name"].as_str().map(String::from))
        .collect()
}

#[test]
fn glb_inline_and_named_by_part() {
    let (st, v) = call(jobs::eval, json!({ "script": BOX_LID, "glb": true }));
    assert_eq!(st, 200);
    let glb = B64.decode(v["glb_base64"].as_str().unwrap()).unwrap();
    let names = glb_node_names(&glb);
    assert!(names.contains(&"body".to_string()), "{names:?}");
    assert!(names.contains(&"lid".to_string()), "{names:?}");
}

#[test]
fn inline_renders() {
    let (st, v) = call(
        jobs::eval,
        json!({ "script": BOX_LID, "renders": [{ "view": "iso", "size": 200 }, { "view": "top" }] }),
    );
    assert_eq!(st, 200);
    let r = v["renders"].as_array().unwrap();
    assert_eq!(r.len(), 2);
    let png = B64.decode(r[0]["png_base64"].as_str().unwrap()).unwrap();
    assert_eq!(&png[1..4], b"PNG");
}

#[test]
fn render_endpoint() {
    let (st, v) = call(jobs::render, json!({ "script": BOX_LID, "view": "front", "size": 256 }));
    assert_eq!(st, 200);
    assert_eq!(v["mime"], "image/png");
    let (st, v) = call(jobs::render, json!({ "script": BOX_LID, "view": "sideways" }));
    assert_eq!(st, 422, "{v}");
    let (st, top) = call(jobs::render, json!({ "script": BOX_LID, "overlay": "dfm", "printer": "p1s", "view": "top" }));
    assert_eq!(st, 200, "{top}");
    let (st, front) = call(jobs::render, json!({ "script": BOX_LID, "overlay": "dfm", "printer": "p1s", "view": "front" }));
    assert_eq!(st, 200);
    assert_ne!(top["data_base64"], front["data_base64"], "DFM overlay must honour the view");
    let (st, _) = call(jobs::render, json!({ "script": BOX_LID, "overlay": "dfm", "view": "sideways" }));
    assert_eq!(st, 422);
}

#[test]
fn print_check_strips_per_face_arrays() {
    let (st, v) = call(
        jobs::print_check,
        json!({ "script": BOX_LID, "printer": "bambu_a1", "material": "PETG", "heatmap": true }),
    );
    assert_eq!(st, 200, "{v}");
    assert!(v["report"]["checks"].is_object());
    assert!(v["report"].get("face_severities").is_none());
    for issue in v["report"]["issues"].as_array().unwrap() {
        assert!(issue.get("affected_faces").is_none());
        let sev = issue["severity"].as_str().unwrap();
        assert!(["ok", "bed_contact", "bridge", "warning", "critical"].contains(&sev));
    }
    assert!(v["report"]["stats"]["volume_mm3"].as_f64().unwrap() > 1000.0);
    assert_eq!(v["material"]["id"], "PETG");
    let png = B64.decode(v["heatmap_base64"].as_str().unwrap()).unwrap();
    assert_eq!(&png[1..4], b"PNG");
}

#[test]
fn print_check_orient_and_validation() {
    let (st, v) = call(jobs::print_check, json!({ "script": BOX_LID, "orient": true }));
    assert_eq!(st, 200, "{v}");
    assert!(v["orientation"]["rotation_deg"].is_array());
    let (st, v) = call(jobs::print_check, json!({ "script": BOX_LID, "printer": "no_such_printer" }));
    assert_eq!(st, 400);
    assert_eq!(v["kind"], "bad_request");
    let (st, _) = call(jobs::print_check, json!({ "script": BOX_LID, "printer": "p1s", "material": "RESIN_STD" }));
    assert_eq!(st, 400, "FDM printer with resin must be rejected");
}

#[test]
fn export_all_formats() {
    for (fmt, magic) in [("stl", None), ("3mf", Some(&b"PK"[..])), ("step", Some(&b"ISO-10303"[..])), ("glb", Some(&b"glTF"[..])), ("obj", None)] {
        let r = jobs::export(json!({ "script": BOX_LID, "format": fmt }).to_string().as_bytes());
        assert_eq!(r.status, 200, "{fmt}: {}", String::from_utf8_lossy(&r.body));
        assert!(r.body.len() > 100, "{fmt}");
        if let Some(m) = magic {
            assert!(r.body.starts_with(m), "{fmt}");
        }
        let cd = r.headers.iter().find(|(k, _)| k == "Content-Disposition").unwrap();
        assert!(cd.1.contains(&format!("model.{fmt}")));
    }
    let r = jobs::export(json!({ "script": BOX_LID, "format": "stl", "part": "lid" }).to_string().as_bytes());
    assert_eq!(r.status, 200);
    // A single-part GLB keeps the part name as its node name (and is mm-scene → metres).
    let r = jobs::export(json!({ "script": BOX_LID, "format": "glb", "part": "lid" }).to_string().as_bytes());
    assert_eq!(r.status, 200, "{}", String::from_utf8_lossy(&r.body));
    assert_eq!(glb_node_names(&r.body), vec!["lid".to_string()]);
    let r = jobs::export(json!({ "script": BOX_LID, "format": "exe" }).to_string().as_bytes());
    assert_eq!(r.status, 400);
    // Filenames are sanitised: no path traversal through headers.
    let r = jobs::export(json!({ "script": BOX_LID, "format": "stl", "filename": "../../etc/x\"y" }).to_string().as_bytes());
    let cd = &r.headers.iter().find(|(k, _)| k == "Content-Disposition").unwrap().1;
    assert!(!cd.contains('/') && !cd.contains(".."), "{cd}");
}

#[test]
fn query_variants() {
    let (st, v) = call(jobs::query, json!({ "script": BOX_LID, "what": "section", "part": "body", "z": 10 }));
    assert_eq!(st, 200, "{v}");
    assert_eq!(v["data"]["loops"], 2);
    let (st, v) = call(jobs::query, json!({ "script": BOX_LID, "what": "clearance", "a": "body", "b": "lid" }));
    assert_eq!(st, 200);
    assert!((v["data"]["min_distance"].as_f64().unwrap() - 3.5).abs() < 1e-6);
    let (st, v) = call(jobs::query, json!({ "script": BOX_LID, "what": "features", "part": "body" }));
    assert_eq!(st, 200, "{v}");
    assert!(v["data"]["features"]["cylinders"].is_array());
    for what in ["summary", "lint", "part"] {
        let (st, v) = call(jobs::query, json!({ "script": BOX_LID, "what": what }));
        assert_eq!(st, 200, "{what}: {v}");
        assert!(v["text"].is_string());
    }
    let (st, _) = call(jobs::query, json!({ "script": BOX_LID, "what": "section" }));
    assert_eq!(st, 422);
    let (st, _) = call(jobs::query, json!({ "script": BOX_LID, "what": "dance" }));
    assert_eq!(st, 400);
}

#[test]
fn params_without_eval() {
    let (st, v) = call(jobs::params, json!({ "script": "w = 3 # [1..5, step=0.5] mm: Wall\nthis is not valid forma" }));
    assert_eq!(st, 200);
    assert_eq!(v["params"][0]["name"], "w");
    assert_eq!(v["params"][0]["step"], 0.5);
}

#[test]
fn spec_and_printers() {
    let r = jobs::spec(None, None);
    let s = String::from_utf8(r.body).unwrap();
    assert!(s.contains("Forma-Pipe") && s.contains("default unit is mm"));
    assert_eq!(jobs::spec(Some("scene"), None).status, 200);
    assert_eq!(jobs::spec(Some("nope"), None).status, 400);
    let v = jobs::printers().json_value().unwrap();
    assert!(v["printers"].as_array().unwrap().len() >= 18);
    assert!(v["materials"].as_array().unwrap().iter().any(|m| m["id"] == "PLA"));
}

#[test]
fn malformed_requests() {
    let r = jobs::eval(b"not json");
    assert_eq!(r.status, 400);
    let (st, _) = call(jobs::eval, json!({ "overrides": {} }));
    assert_eq!(st, 400);
    let big = "a = box(1,1,1)\n".repeat(20_000);
    let (st, v) = call(jobs::eval, json!({ "script": big }));
    assert_eq!(st, 400, "{v}");
}
