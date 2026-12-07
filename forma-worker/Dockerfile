# syntax=docker/dockerfile:1
# forma-worker: sandboxed forma evaluation service.
#
#   docker build -t forma-worker forma-worker/
#   docker run --rm -p 8090:8090 --read-only --cap-drop=ALL \
#     --security-opt no-new-privileges --pids-limit=128 --memory=4g forma-worker

FROM rust:1.88-slim-bookworm AS build
WORKDIR /src
# Cache dependency builds (forma is a pinned git dependency) separately from our sources.
COPY Cargo.toml Cargo.lock ./
RUN mkdir src && echo 'fn main(){}' > src/main.rs && echo '' > src/lib.rs \
    && cargo build --release --locked && rm -rf src
COPY src ./src
RUN touch src/main.rs src/lib.rs && cargo build --release --locked \
    && strip target/release/forma-worker

FROM debian:bookworm-slim
RUN useradd --system --uid 10001 --no-create-home --shell /usr/sbin/nologin forma
COPY --from=build /src/target/release/forma-worker /usr/local/bin/forma-worker
USER 10001:10001
ENV FORMA_WORKER_BIND=0.0.0.0:8090 \
    FORMA_WORKER_MEMORY_MB=2048 \
    FORMA_WORKER_MAX_TIMEOUT_MS=30000
EXPOSE 8090
HEALTHCHECK --interval=30s --timeout=3s CMD ["/usr/local/bin/forma-worker", "--healthcheck"]
ENTRYPOINT ["/usr/local/bin/forma-worker"]
