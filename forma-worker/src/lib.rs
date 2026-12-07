//! forma-worker: a sandboxed, stateless HTTP service around the forma 3D engine.
//!
//! Every request carries the full Forma-Pipe script (plus optional parameter overrides) and is
//! evaluated from scratch on a fresh `Scene` inside a short-lived child process with resource
//! limits. See `README.md` for the HTTP contract.

pub mod checks;
pub mod jobs;
pub mod sandbox;
pub mod server;

/// Exact forma commit this worker is built against (kept in sync with `Cargo.toml`).
pub const FORMA_REV: &str = "48d3a9879a6b3662c47b7647edee0e91d1ef3d6c";
pub const VERSION: &str = env!("CARGO_PKG_VERSION");
