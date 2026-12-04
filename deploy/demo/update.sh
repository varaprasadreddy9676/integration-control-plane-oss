#!/usr/bin/env bash
set -Eeuo pipefail
if [[ ${EUID} -ne 0 ]]; then echo 'Run this script as root.' >&2; exit 1; fi
cd /opt/icp
# A ref passed by the caller (CI deploy, Components page) wins over the install-time ref saved in .env.
requested_ref=${DEMO_GIT_REF:-}
set -a
# shellcheck disable=SC1091
. ./.env
set +a
DEMO_GIT_REF=${requested_ref:-${DEMO_GIT_REF:-main}}
git fetch --depth 1 origin "$DEMO_GIT_REF"
previous=$(git rev-parse HEAD)
target=$(git rev-parse FETCH_HEAD)
# The revision whose ClickHouse settings are running now (a rollback compares against the target, not itself).
applied=$previous

deploy_revision() {
  local revision=$1
  git checkout -q -B demo-current "$revision"
  # A checkout under umask 077 makes changed files root-only; non-root containers must still read their mounts.
  # shellcheck source=deploy/demo/container-readable.sh
  . deploy/demo/container-readable.sh
  ensure_compose_mounts_readable "$PWD"
  docker compose --parallel 1 --env-file .env -f deploy/demo/docker-compose.demo.yml build backend stage-runner frontend ops-agent
  # Recreating the agent from inside the agent would kill this update mid-way; it picks up its new image on the next host-side update.
  if [[ ${ICP_FROM_OPS_AGENT:-0} != 1 ]]; then
    docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml up -d --no-deps ops-agent
  fi
  docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml up -d --no-deps stage-runner
  for _ in $(seq 1 30); do
    if docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml exec -T stage-runner test -S /run/stage-runner/runner.sock 2>/dev/null; then break; fi
    sleep 1
  done
  docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml exec -T stage-runner test -S /run/stage-runner/runner.sock
  # shellcheck source=deploy/demo/clickhouse-refresh.sh
  . deploy/demo/clickhouse-refresh.sh
  refresh_clickhouse "$applied" "$revision"
  applied=$revision
  docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml up -d --no-deps backend frontend
  docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml up -d caddy
  deploy/demo/healthcheck.sh
}

if deploy_revision "$target"; then
  echo "Updated to $target; health checks passed."
  if [[ ${DEMO_VIEWER_ENABLED:-false} == true ]]; then
    docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml exec -T backend node src/scripts/seed-demo-org.js --refresh-traffic \
      || echo 'Warning: demo sample data refresh failed; the update itself succeeded.' >&2
  fi
else
  echo "Update to $target failed; restoring $previous." >&2
  deploy_revision "$previous" || { echo 'Rollback health check also failed; inspect the demo host.' >&2; exit 2; }
  echo "Restored $previous and verified service health." >&2
  exit 1
fi
