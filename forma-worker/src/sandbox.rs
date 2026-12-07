//! Process-level sandbox. Each evaluating request runs in a fresh child process of this same
//! binary (`forma-worker __job <endpoint>`), so a runaway boolean, infinite recursion, stack
//! overflow or allocation blow-up can only take down that child:
//!
//! * wall-clock timeout → child is SIGKILLed (HTTP 504 `timeout`)
//! * `RLIMIT_CPU`        → CPU-time backstop (SIGXCPU → 504 `timeout`)
//! * `RLIMIT_AS`         → address-space cap (allocation failure → 507 `resource`)
//! * `RLIMIT_FSIZE = 0`  → the child cannot write to any regular file
//! * `RLIMIT_NOFILE = 32`, `RLIMIT_CORE = 0`, `PR_SET_NO_NEW_PRIVS`
//! * empty environment, cwd `/`, filesystem import disabled in the forma `Scene`
//!
//! The container (see Dockerfile) adds a read-only root filesystem, a non-root user, dropped
//! capabilities and no network for the evaluating process tree.

use crate::jobs::{self, JobResponse};
use serde::{Deserialize, Serialize};
use std::io::{Read, Write};
use std::process::Stdio;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;
use tokio::sync::Semaphore;

pub const JOB_ARG: &str = "__job";
const MAX_OUTPUT_BYTES: usize = 96 * 1024 * 1024;
const JOB_STACK_BYTES: usize = 64 * 1024 * 1024;

#[derive(Debug, Clone)]
pub struct Limits {
    /// Address-space cap per job, bytes (0 = unlimited).
    pub memory_bytes: u64,
    pub max_timeout_ms: u64,
    pub max_concurrency: usize,
    /// Requests allowed to wait for a free slot on top of `max_concurrency`; beyond that the
    /// worker answers 503 `busy` before reading the request body.
    pub max_queue: usize,
}

impl Limits {
    pub fn from_env() -> Self {
        let mb: u64 = env_num("FORMA_WORKER_MEMORY_MB", 2048);
        let max_concurrency = env_num(
            "FORMA_WORKER_CONCURRENCY",
            std::thread::available_parallelism().map(|n| n.get() as u64).unwrap_or(2),
        )
        .max(1) as usize;
        Self {
            memory_bytes: mb * 1024 * 1024,
            max_timeout_ms: env_num("FORMA_WORKER_MAX_TIMEOUT_MS", jobs::MAX_TIMEOUT_MS).max(50),
            max_concurrency,
            max_queue: env_num("FORMA_WORKER_MAX_QUEUE", (max_concurrency * 4) as u64) as usize,
        }
    }
}

fn env_num(key: &str, default: u64) -> u64 {
    std::env::var(key).ok().and_then(|v| v.parse().ok()).unwrap_or(default)
}

#[derive(Serialize, Deserialize)]
struct FrameHeader {
    status: u16,
    content_type: String,
    headers: Vec<(String, String)>,
    body_len: usize,
}

/// Stack for the job thread: 64 MiB, or a quarter of the address-space cap if that is smaller.
fn job_stack_bytes() -> usize {
    let mb: usize = std::env::var("FORMA_WORKER_JOB_MEMORY_MB")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(0);
    if mb == 0 {
        JOB_STACK_BYTES
    } else {
        JOB_STACK_BYTES.min(mb * 1024 * 1024 / 4).max(2 * 1024 * 1024)
    }
}

/// Entry point of the child process. Reads the request body from stdin, writes one frame to
/// stdout. Runs on a big-stack thread so moderately deep scripts work; panics become 500s.
pub fn child_main(endpoint: &str) -> ! {
    let mut body = Vec::new();
    if std::io::stdin().read_to_end(&mut body).is_err() {
        std::process::exit(3);
    }
    let ep = endpoint.to_string();
    let handle = std::thread::Builder::new()
        .name("forma-job".into())
        .stack_size(job_stack_bytes())
        .spawn(move || {
            std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| jobs::dispatch(&ep, &body)))
        });
    let resp = match handle.map(|h| h.join()) {
        Ok(Ok(Ok(r))) => r,
        Ok(Ok(Err(p))) | Ok(Err(p)) => {
            let msg = p
                .downcast_ref::<String>()
                .cloned()
                .or_else(|| p.downcast_ref::<&str>().map(|s| s.to_string()))
                .unwrap_or_else(|| "panic".into());
            JobResponse::error(500, "internal", format!("forma panicked: {msg}"))
        }
        Err(e) => JobResponse::error(507, "resource", format!("cannot start job thread (memory limit too low?): {e}")),
    };
    let header = FrameHeader {
        status: resp.status,
        content_type: resp.content_type,
        headers: resp.headers,
        body_len: resp.body.len(),
    };
    let mut out = std::io::stdout().lock();
    let ok = serde_json::to_writer(&mut out, &header).is_ok()
        && out.write_all(b"\n").is_ok()
        && out.write_all(&resp.body).is_ok()
        && out.flush().is_ok();
    std::process::exit(if ok { 0 } else { 4 });
}

fn parse_frame(mut raw: Vec<u8>) -> Option<JobResponse> {
    let nl = raw.iter().position(|&b| b == b'\n')?;
    let header: FrameHeader = serde_json::from_slice(&raw[..nl]).ok()?;
    if raw.len() - (nl + 1) != header.body_len {
        return None;
    }
    // Drop the header in place instead of copying a body of up to MAX_OUTPUT_BYTES.
    raw.drain(..=nl);
    Some(JobResponse {
        status: header.status,
        content_type: header.content_type,
        headers: header.headers,
        body: raw,
    })
}

#[cfg(target_os = "linux")]
fn apply_rlimits(memory_bytes: u64, cpu_secs: u64) -> std::io::Result<()> {
    fn set(res: libc::__rlimit_resource_t, v: u64) -> std::io::Result<()> {
        let lim = libc::rlimit { rlim_cur: v as libc::rlim_t, rlim_max: v as libc::rlim_t };
        // SAFETY: setrlimit is async-signal-safe and only reads `lim`.
        if unsafe { libc::setrlimit(res, &lim) } != 0 {
            return Err(std::io::Error::last_os_error());
        }
        Ok(())
    }
    // Make the kernel OOM killer pick a job child before the server process (best effort; raising
    // one's own oom_score_adj needs no privileges). open/write/close are async-signal-safe.
    // SAFETY: NUL-terminated literal path, stack buffer, fd closed before return.
    unsafe {
        let fd = libc::open(c"/proc/self/oom_score_adj".as_ptr(), libc::O_WRONLY | libc::O_CLOEXEC);
        if fd >= 0 {
            let v = b"1000";
            libc::write(fd, v.as_ptr().cast(), v.len());
            libc::close(fd);
        }
    }
    if memory_bytes > 0 {
        set(libc::RLIMIT_AS, memory_bytes)?;
    }
    // Hard limit one second above the soft one: with soft == hard Linux sends SIGKILL instead of
    // SIGXCPU, which would be misreported as an out-of-memory kill.
    {
        let lim = libc::rlimit { rlim_cur: cpu_secs as libc::rlim_t, rlim_max: (cpu_secs + 1) as libc::rlim_t };
        // SAFETY: setrlimit is async-signal-safe and only reads `lim`.
        if unsafe { libc::setrlimit(libc::RLIMIT_CPU, &lim) } != 0 {
            return Err(std::io::Error::last_os_error());
        }
    }
    set(libc::RLIMIT_FSIZE, 0)?;
    set(libc::RLIMIT_CORE, 0)?;
    set(libc::RLIMIT_NOFILE, 32)?;
    // RLIMIT_NPROC is per-uid and also counts threads, so it is not used here; cap process
    // count at the container level instead (`--pids-limit`, see README).
    // SAFETY: prctl with PR_SET_NO_NEW_PRIVS takes integer args only.
    unsafe {
        libc::prctl(libc::PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0);
    }
    Ok(())
}

pub struct Sandbox {
    limits: Limits,
    permits: Arc<Semaphore>,
    admitted: Arc<AtomicUsize>,
    exe: std::path::PathBuf,
}

/// A request's place in the worker (running or queued); released on drop.
pub struct Admission(Arc<AtomicUsize>);

impl Drop for Admission {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}

impl Sandbox {
    pub fn new(limits: Limits) -> std::io::Result<Self> {
        let exe = std::env::current_exe()?;
        Ok(Self::with_exe(limits, exe))
    }

    pub fn with_exe(limits: Limits, exe: std::path::PathBuf) -> Self {
        Self {
            permits: Arc::new(Semaphore::new(limits.max_concurrency)),
            admitted: Arc::new(AtomicUsize::new(0)),
            limits,
            exe,
        }
    }

    /// Reserve a running-or-queued slot, or `None` when `max_concurrency + max_queue` requests
    /// are already in flight. Called before the request body is read, so an overloaded worker
    /// neither buffers unbounded bodies nor builds an unbounded backlog of stale jobs.
    pub fn try_admit(&self) -> Option<Admission> {
        let cap = self.limits.max_concurrency + self.limits.max_queue;
        // explicit CAS loop: `fetch_update` is deprecated on newer toolchains (CI runs clippy -D warnings)
        let mut n = self.admitted.load(Ordering::Acquire);
        loop {
            if n >= cap {
                return None;
            }
            match self
                .admitted
                .compare_exchange_weak(n, n + 1, Ordering::AcqRel, Ordering::Acquire)
            {
                Ok(_) => return Some(Admission(self.admitted.clone())),
                Err(cur) => n = cur,
            }
        }
    }

    pub fn limits(&self) -> &Limits {
        &self.limits
    }

    /// Run one job in a child process and map every failure mode to a JSON error response.
    pub async fn run(&self, endpoint: &str, body: Vec<u8>) -> JobResponse {
        let timeout_ms = jobs::requested_timeout_ms(&body).min(self.limits.max_timeout_ms);
        let _permit = match self.permits.acquire().await {
            Ok(p) => p,
            Err(_) => return JobResponse::error(503, "internal", "worker shutting down"),
        };

        let mut cmd = Command::new(&self.exe);
        cmd.arg(JOB_ARG)
            .arg(endpoint)
            .env_clear()
            .env("FORMA_WORKER_JOB_MEMORY_MB", (self.limits.memory_bytes / (1024 * 1024)).to_string())
            .current_dir("/")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        #[cfg(target_os = "linux")]
        {
            let mem = self.limits.memory_bytes;
            let cpu = timeout_ms.div_ceil(1000) + 2;
            // SAFETY: the closure only calls async-signal-safe libc functions.
            unsafe {
                cmd.pre_exec(move || apply_rlimits(mem, cpu));
            }
        }
        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => return JobResponse::error(500, "internal", format!("cannot spawn job: {e}")),
        };

        let child_pid = child.id();
        let mut stdin = child.stdin.take();
        let mut stdout = child.stdout.take();
        let mut stderr = child.stderr.take();
        let io = async {
            if let Some(mut s) = stdin.take() {
                let _ = s.write_all(&body).await;
                drop(s);
            }
            let mut out = Vec::new();
            let mut err = Vec::new();
            let read_out = async {
                if let Some(s) = stdout.as_mut() {
                    let _ = s.take(MAX_OUTPUT_BYTES as u64 + 1).read_to_end(&mut out).await;
                    if out.len() > MAX_OUTPUT_BYTES {
                        // Stop reading → the child would block on a full pipe forever; kill it
                        // now so stderr reaches EOF and wait() returns.
                        if let Some(pid) = child_pid {
                            // SAFETY: plain syscall on our own unreaped child's pid.
                            unsafe {
                                libc::kill(pid as libc::pid_t, libc::SIGKILL);
                            }
                        }
                    }
                }
            };
            let read_err = async {
                if let Some(s) = stderr.as_mut() {
                    let _ = (&mut *s).take(64 * 1024).read_to_end(&mut err).await;
                    // Keep draining (and discarding) so a chatty child never blocks on a full
                    // stderr pipe and stalls until the timeout.
                    let _ = tokio::io::copy(s, &mut tokio::io::sink()).await;
                }
            };
            tokio::join!(read_out, read_err);
            let status = child.wait().await;
            (out, err, status)
        };

        match tokio::time::timeout(Duration::from_millis(timeout_ms), io).await {
            Err(_) => {
                // `io` (and with it the child handle) was dropped; kill_on_drop reaps it.
                JobResponse::error(
                    504,
                    "timeout",
                    format!("evaluation exceeded {timeout_ms} ms and was killed; simplify the model (fewer booleans/segments) or raise timeout_ms"),
                )
            }
            Ok((out, err, status)) => {
                if out.len() > MAX_OUTPUT_BYTES {
                    return JobResponse::error(507, "resource", "job output too large");
                }
                if let Some(resp) = parse_frame(out) {
                    return resp;
                }
                classify_crash(status.ok(), &String::from_utf8_lossy(&err))
            }
        }
    }
}

fn classify_crash(status: Option<std::process::ExitStatus>, stderr: &str) -> JobResponse {
    #[cfg(unix)]
    let signal = {
        use std::os::unix::process::ExitStatusExt;
        status.and_then(|s| s.signal())
    };
    #[cfg(not(unix))]
    let signal: Option<i32> = None;

    if stderr.contains("memory allocation of") || stderr.contains("out of memory") {
        return JobResponse::error(507, "resource", "evaluation exceeded the memory limit");
    }
    if stderr.contains("overflowed its stack") {
        return JobResponse::error(
            507,
            "resource",
            "evaluation overflowed the stack (recursion too deep?)",
        );
    }
    match signal {
        Some(s) if s == libc::SIGXCPU => {
            JobResponse::error(504, "timeout", "evaluation exceeded the CPU time limit")
        }
        Some(s) if s == libc::SIGKILL => {
            JobResponse::error(507, "resource", "evaluation was killed (likely out of memory)")
        }
        _ => {
            let tail: String = stderr.chars().rev().take(500).collect::<Vec<_>>().into_iter().rev().collect();
            JobResponse::error(
                500,
                "internal",
                format!("worker process crashed ({status:?}): {}", tail.trim()),
            )
        }
    }
}
