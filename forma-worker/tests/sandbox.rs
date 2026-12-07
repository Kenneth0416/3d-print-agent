//! End-to-end tests through the HTTP router and real child processes.

use axum::body::Body;
use axum::http::{Request, StatusCode};
use forma_worker::sandbox::{Limits, Sandbox};
use forma_worker::server::router;
use http_body_util::BodyExt;
use serde_json::{json, Value};
use std::sync::Arc;
use tower::ServiceExt;

fn app(memory_mb: u64) -> axum::Router {
    let limits = Limits { memory_bytes: memory_mb * 1024 * 1024, max_timeout_ms: 30_000, max_concurrency: 4, max_queue: 16 };
    let exe = std::path::PathBuf::from(env!("CARGO_BIN_EXE_forma-worker"));
    router(Arc::new(Sandbox::with_exe(limits, exe)))
}

async fn post(app: axum::Router, path: &str, body: Value) -> (StatusCode, Vec<u8>, Option<String>) {
    let req = Request::post(path)
        .header("content-type", "application/json")
        .body(Body::from(body.to_string()))
        .unwrap();
    let resp = app.oneshot(req).await.unwrap();
    let status = resp.status();
    let ct = resp.headers().get("content-type").map(|v| v.to_str().unwrap().to_string());
    let bytes = resp.into_body().collect().await.unwrap().to_bytes().to_vec();
    (status, bytes, ct)
}

fn js(b: &[u8]) -> Value {
    serde_json::from_slice(b).unwrap_or(Value::Null)
}

const HEAVY: &str = "a = box(1000,100,10) | cut(sphere(2, segs=64), at=[(i*1.1-500,0,5) for i in range(400)])";

#[tokio::test]
async fn eval_through_child_process() {
    let (st, body, _) = post(app(2048), "/v1/eval", json!({ "script": "a = box(10,20,30)" })).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(js(&body)["bbox_mm"]["size"], json!([10.0, 20.0, 30.0]));
}

#[tokio::test]
async fn export_binary_through_child_process() {
    let (st, body, ct) = post(app(2048), "/v1/export", json!({ "script": "a = box(10,20,30)", "format": "3mf" })).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(ct.as_deref(), Some("model/3mf"));
    assert!(body.starts_with(b"PK"));
}

#[tokio::test]
async fn runaway_eval_is_killed_at_timeout() {
    let t0 = std::time::Instant::now();
    let (st, body, _) = post(app(2048), "/v1/eval", json!({ "script": HEAVY, "timeout_ms": 300 })).await;
    assert_eq!(st, StatusCode::GATEWAY_TIMEOUT, "{}", String::from_utf8_lossy(&body));
    assert_eq!(js(&body)["kind"], "timeout");
    assert!(t0.elapsed().as_millis() < 3000, "took {:?}", t0.elapsed());
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn memory_blowup_is_contained() {
    let (st, body, _) = post(
        app(40),
        "/v1/eval",
        json!({ "script": "a = sphere(10, segs=400)", "lint": false }),
    )
    .await;
    assert_eq!(st.as_u16(), 507, "{}", String::from_utf8_lossy(&body));
    assert_eq!(js(&body)["kind"], "resource");
    // The same small limit still serves ordinary models.
    let (st, _, _) = post(app(40), "/v1/eval", json!({ "script": "a = box(1,1,1)" })).await;
    assert_eq!(st, StatusCode::OK);
}

#[tokio::test]
async fn script_errors_map_to_422() {
    let (st, body, _) = post(app(2048), "/v1/eval", json!({ "script": "a = box(" })).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(js(&body)["kind"], "eval");
}

#[tokio::test]
async fn in_process_endpoints_and_404() {
    let a = app(2048);
    let resp = a.clone().oneshot(Request::get("/health").body(Body::empty()).unwrap()).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let resp = a.clone().oneshot(Request::get("/v1/printers").body(Body::empty()).unwrap()).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let resp = a.clone().oneshot(Request::get("/v1/spec?topic=curves").body(Body::empty()).unwrap()).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let resp = a.clone().oneshot(Request::get("/v1/nope").body(Body::empty()).unwrap()).await.unwrap();
    assert_eq!(resp.status(), StatusCode::NOT_FOUND);
    let (st, body, _) = post(a, "/v1/params", json!({ "script": "w = 3 # [1..5] mm: Wall" })).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(js(&body)["params"][0]["name"], "w");
}

#[tokio::test]
async fn concurrent_requests_are_isolated() {
    let a = app(2048);
    let mut handles = Vec::new();
    for i in 1..=6 {
        let a = a.clone();
        handles.push(tokio::spawn(async move {
            let (st, body, _) = post(a, "/v1/eval", json!({ "script": format!("p = box({i},1,1)") })).await;
            (i, st, js(&body))
        }));
    }
    for h in handles {
        let (i, st, v) = h.await.unwrap();
        assert_eq!(st, StatusCode::OK);
        assert_eq!(v["bbox_mm"]["size"][0], i as f64);
    }
}

#[tokio::test]
async fn full_queue_is_rejected_before_reading_body() {
    let limits = Limits { memory_bytes: 2048 * 1024 * 1024, max_timeout_ms: 30_000, max_concurrency: 1, max_queue: 0 };
    let sb = Arc::new(Sandbox::with_exe(limits, std::path::PathBuf::from(env!("CARGO_BIN_EXE_forma-worker"))));
    let held = sb.try_admit().expect("first slot");
    let (st, body, _) = post(router(sb.clone()), "/v1/eval", json!({ "script": "a = box(1,1,1)" })).await;
    assert_eq!(st, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(js(&body)["kind"], "busy");
    drop(held);
    let (st, _, _) = post(router(sb), "/v1/eval", json!({ "script": "a = box(1,1,1)" })).await;
    assert_eq!(st, StatusCode::OK);
}

#[tokio::test]
async fn oversized_body_is_a_json_error() {
    let big = "#".repeat(forma_worker::server::MAX_BODY_BYTES + 10);
    let (st, body, ct) = post(app(2048), "/v1/eval", json!({ "script": big })).await;
    assert_eq!(st, StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(ct.as_deref(), Some("application/json"));
    assert_eq!(js(&body)["kind"], "bad_request");
}
