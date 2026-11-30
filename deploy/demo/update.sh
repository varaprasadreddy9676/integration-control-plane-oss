#!/usr/bin/env bash
set -Eeuo pipefail
if [[ ${EUID} -ne 0 ]]; then echo 'Run this script as root.' >&2; exit 1; fi
cd /opt/icp
set -a
# shellcheck disable=SC1091
. ./.env
set +a
DEMO_GIT_REF=${DEMO_GIT_REF:-main}
git checkout -q "$DEMO_GIT_REF"
git pull --ff-only origin "$DEMO_GIT_REF"
docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml build backend stage-runner frontend
docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml up -d --no-deps stage-runner backend frontend
docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml up -d caddy
deploy/demo/healthcheck.sh
