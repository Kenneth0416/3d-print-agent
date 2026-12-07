//! HTTP layer (axum). Cheap, non-evaluating endpoints run in-process; everything that evaluates
//! a script is delegated to the process sandbox.

use crate::jobs::{self, JobResponse};
use crate::sandbox::Sandbox;
use axum::body::{Body, Bytes};
use axum::extract::{DefaultBodyLimit, Query, State};
use axum::http::{header, HeaderName, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::Router;
use serde::Deserialize;
use serde_json::json;
use std::sync::Arc;

pub const MAX_BODY_BYTES: usize = 24 * 1024 * 1024;

pub type AppState = Arc<Sandbox>;

pub fn to_response(r: JobResponse) -> Response {
    let mut resp = Response::new(Body::from(r.body));
    *resp.status_mut() = StatusCode::from_u16(r.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    if let Ok(v) = HeaderValue::from_str(&r.content_type) {
        resp.headers_mut().insert(header::CONTENT_TYPE, v);
    }
    for (k, v) in r.headers {
        if let (Ok(k), Ok(v)) = (HeaderName::try_from(k), HeaderValue::from_str(&v)) {
            resp.headers_mut().insert(k, v);
        }
    }
    resp
}

async fn health(State(sb): State<AppState>) -> Response {
    to_response(JobResponse::json(
        200,
        json!({
            "status": "ok",
            "version": crate::VERSION,
            "forma_rev": crate::FORMA_REV,
            "limits": {
                "memory_mb": sb.limits().memory_bytes / (1024 * 1024),
                "max_timeout_ms": sb.limits().max_timeout_ms,
                "concurrency": sb.limits().max_concurrency,
            }
        }),
    ))
}

#[derive(Deserialize)]
struct SpecQuery {
    topic: Option<String>,
    format: Option<String>,
}

async fn spec(Query(q): Query<SpecQuery>) -> Response {
    to_response(jobs::spec(q.topic.as_deref(), q.format.as_deref()))
}

async fn printers() -> Response {
    to_response(jobs::printers())
}

async fn params(body: Bytes) -> Response {
    // Pure text scan, no evaluation: safe to run in-process.
    to_response(jobs::params(&body))
}

/// Admission control happens before the body is read, so an overloaded worker answers 503
/// immediately instead of buffering up to `MAX_BODY_BYTES` per waiting request.
async fn run_sandboxed(sb: AppState, ep: &str, req: axum::extract::Request) -> Response {
    let Some(_slot) = sb.try_admit() else {
        let mut r = to_response(JobResponse::error(503, "busy", "worker queue is full; retry later"));
        r.headers_mut().insert(header::RETRY_AFTER, HeaderValue::from_static("1"));
        return r;
    };
    let body = match axum::body::to_bytes(req.into_body(), MAX_BODY_BYTES).await {
        Ok(b) => b,
        Err(e) => {
            return to_response(JobResponse::error(
                413,
                "bad_request",
                format!("request body unreadable or larger than {MAX_BODY_BYTES} bytes: {e}"),
            ))
        }
    };
    to_response(sb.run(ep, body.to_vec()).await)
}

macro_rules! sandboxed {
    ($name:ident, $ep:literal) => {
        async fn $name(State(sb): State<AppState>, req: axum::extract::Request) -> Response {
            run_sandboxed(sb, $ep, req).await
        }
    };
}
sandboxed!(eval, "eval");
sandboxed!(query, "query");
sandboxed!(render, "render");
sandboxed!(print_check, "print_check");
sandboxed!(export, "export");

async fn not_found() -> Response {
    to_response(JobResponse::error(404, "bad_request", "no such endpoint"))
}

async fn log_requests(req: axum::extract::Request, next: axum::middleware::Next) -> impl IntoResponse {
    let method = req.method().clone();
    let path = req.uri().path().to_string();
    let t0 = std::time::Instant::now();
    let resp = next.run(req).await;
    if path != "/health" && std::env::var_os("FORMA_WORKER_QUIET").is_none() {
        eprintln!(
            "{method} {path} -> {} ({:.1} ms)",
            resp.status().as_u16(),
            t0.elapsed().as_secs_f64() * 1000.0
        );
    }
    resp
}

pub fn router(sandbox: Arc<Sandbox>) -> Router {
    Router::new()
        .route("/health", get(health))
        .route("/v1/spec", get(spec))
        .route("/v1/printers", get(printers))
        .route("/v1/params", post(params))
        .route("/v1/eval", post(eval))
        .route("/v1/query", post(query))
        .route("/v1/render", post(render))
        .route("/v1/print/check", post(print_check))
        .route("/v1/export", post(export))
        .fallback(not_found)
        .layer(DefaultBodyLimit::max(MAX_BODY_BYTES))
        .layer(axum::middleware::from_fn(log_requests))
        .with_state(sandbox)
}
