#!/usr/bin/env bash
# Starts a throwaway PostgreSQL cluster for tests (no Docker needed) and prints TEST_DATABASE_URL.
# Usage: eval "$(scripts/test-pg.sh)" && npm test
set -euo pipefail
PGBIN=${PGBIN:-$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1)}
DIR=${PGTEST_DIR:-/tmp/forma-pgtest}
PORT=${PGTEST_PORT:-55432}
# postgres refuses to run as root; drop to the "postgres" system user if needed
AS=()
if [ "$(id -u)" = 0 ]; then AS=(runuser -u postgres --); fi
if [ ! -f "$DIR/PG_VERSION" ]; then
  mkdir -p "$DIR"
  [ ${#AS[@]} -gt 0 ] && chown postgres "$DIR"
  "${AS[@]}" "$PGBIN/initdb" -D "$DIR" -U postgres --auth=trust >/dev/null
fi
if ! "${AS[@]}" "$PGBIN/pg_ctl" -D "$DIR" status >/dev/null 2>&1; then
  "${AS[@]}" "$PGBIN/pg_ctl" -D "$DIR" -o "-p $PORT -k /tmp -c listen_addresses=localhost" -l "$DIR/log" start -w >/dev/null
fi
echo "export TEST_DATABASE_URL=postgres://postgres@localhost:$PORT/postgres"
