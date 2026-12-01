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
git checkout -q -B demo-current FETCH_HEAD
docker compose --parallel 1 --env-file .env -f deploy/demo/docker-compose.demo.yml build backend stage-runner frontend
docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml up -d --no-deps stage-runner
for _ in $(seq 1 30); do
  if docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml exec -T stage-runner test -S /run/stage-runner/runner.sock 2>/dev/null; then break; fi
  sleep 1
done
docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml exec -T stage-runner test -S /run/stage-runner/runner.sock
docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml up -d --no-deps backend frontend
docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml up -d caddy
deploy/demo/healthcheck.sh
if [[ ${DEMO_VIEWER_ENABLED:-false} == true ]]; then
  docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml exec -T backend node src/scripts/seed-demo-org.js --refresh-traffic \
    || echo 'Warning: demo sample data refresh failed; the update itself succeeded.' >&2
fi
