use forma_worker::sandbox::{self, Limits, Sandbox};
use std::sync::Arc;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(String::as_str) == Some(sandbox::JOB_ARG) {
        // Child process: evaluate exactly one request and exit. No tokio, no network.
        sandbox::child_main(args.get(2).map(String::as_str).unwrap_or(""));
    }
    if args.iter().any(|a| a == "-h" || a == "--help") {
        println!(
            "forma-worker {} — sandboxed forma evaluation service\n\
             env: FORMA_WORKER_BIND (default 0.0.0.0:8090), FORMA_WORKER_MEMORY_MB (2048),\n\
             FORMA_WORKER_MAX_TIMEOUT_MS (30000), FORMA_WORKER_CONCURRENCY (#cpus),\n\
             FORMA_WORKER_MAX_QUEUE (4 x concurrency), FORMA_WORKER_QUIET",
            forma_worker::VERSION
        );
        return;
    }
    let bind = std::env::var("FORMA_WORKER_BIND").unwrap_or_else(|_| "0.0.0.0:8090".into());
    if args.iter().any(|a| a == "--healthcheck") {
        std::process::exit(if healthcheck(&bind) { 0 } else { 1 });
    }
    let rt = tokio::runtime::Builder::new_multi_thread().enable_all().build().expect("tokio runtime");
    rt.block_on(async move {
        let sb = Arc::new(Sandbox::new(Limits::from_env()).expect("current_exe"));
        let listener = tokio::net::TcpListener::bind(&bind).await.expect("bind");
        eprintln!("forma-worker {} listening on {bind} (forma {})", forma_worker::VERSION, &forma_worker::FORMA_REV[..12]);
        axum::serve(listener, forma_worker::server::router(sb))
            .with_graceful_shutdown(shutdown_signal())
            .await
            .expect("server");
    });
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let term = async {
        if let Ok(mut s) = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            s.recv().await;
        }
    };
    #[cfg(not(unix))]
    let term = std::future::pending::<()>();
    tokio::select! { _ = ctrl_c => {}, _ = term => {} }
}

/// Container HEALTHCHECK without curl: GET /health on the local port.
fn healthcheck(bind: &str) -> bool {
    use std::io::{Read, Write};
    let port = bind.rsplit(':').next().unwrap_or("8090");
    let Ok(mut s) = std::net::TcpStream::connect(format!("127.0.0.1:{port}")) else {
        return false;
    };
    let _ = s.set_read_timeout(Some(std::time::Duration::from_secs(2)));
    if s.write_all(b"GET /health HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n").is_err() {
        return false;
    }
    let mut buf = String::new();
    let _ = s.read_to_string(&mut buf);
    buf.starts_with("HTTP/1.1 200")
}
