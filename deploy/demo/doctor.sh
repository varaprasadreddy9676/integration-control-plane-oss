#!/usr/bin/env bash
set -uo pipefail
ROOT=${ICP_ROOT:-/opt/icp}
ERRORS=0
ok() { printf 'OK  %s\n' "$1"; }
todo() { printf 'DO  %s\n' "$1"; ERRORS=$((ERRORS + 1)); }
cd "$ROOT" 2>/dev/null || { todo "Install directory $ROOT is missing."; exit 1; }
set -a; . ./.env; set +a
BASE="https://${DEMO_DOMAIN:-localhost}"
CURL_TLS=(); [[ ${DEMO_DOMAIN:-} == localhost ]] && CURL_TLS+=(--insecure)
HTTP_PORT=${DEMO_HTTP_PORT:-80}
HTTPS_PORT=${DEMO_HTTPS_PORT:-443}
[[ $HTTPS_PORT == 443 ]] || BASE="$BASE:$HTTPS_PORT"

if [[ ${DEMO_DOMAIN:-} == localhost ]]; then ok 'DNS check skipped for localhost.'
elif getent ahostsv4 "$DEMO_DOMAIN" >/dev/null 2>&1; then ok "DNS resolves for $DEMO_DOMAIN."
else todo "DNS does not resolve for $DEMO_DOMAIN; add its A record, then rerun sudo $ROOT/deploy/demo/doctor.sh."; fi

for port in "$HTTP_PORT" "$HTTPS_PORT"; do
  if command -v ss >/dev/null 2>&1; then
    listening=$(ss -ltn "sport = :$port" | tail -n +2)
  elif command -v lsof >/dev/null 2>&1; then
    listening=$(lsof -nP -iTCP:"$port" -sTCP:LISTEN 2>/dev/null | tail -n +2)
  else
    listening='inspection tool unavailable'
  fi
  if [[ -n $listening ]]; then ok "Port $port has a listener."; else todo "Nothing is listening on port $port; check Caddy and the provider firewall."; fi
done
if curl "${CURL_TLS[@]}" --connect-timeout 8 -fsS "$BASE/health" >/dev/null 2>&1; then ok 'HTTPS and backend health respond.'
else todo "HTTPS/backend health is not ready at $BASE; inspect Caddy and backend logs."; fi

COMPOSE=(docker compose)
if [[ -n ${ICP_COMPOSE_PROJECT:-} ]]; then COMPOSE+=(-p "$ICP_COMPOSE_PROJECT"); fi
COMPOSE+=(--env-file .env -f "${ICP_COMPOSE_FILE:-$ROOT/deploy/demo/docker-compose.demo.yml}")
for service in mongodb backend stage-runner frontend caddy; do
  state=$("${COMPOSE[@]}" ps --format json "$service" 2>/dev/null | python3 -c 'import json,sys; rows=[json.loads(x) for x in sys.stdin if x.strip()]; print((rows[0].get("Health") or rows[0].get("State") or "missing") if rows else "missing")' 2>/dev/null || echo missing)
  if [[ $state == healthy || ( ( $service == stage-runner || $service == caddy ) && $state == running ) ]]; then ok "$service container is $state."; else todo "$service container is $state; inspect with: cd $ROOT && docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml logs --tail=40 $service"; fi
done
if [[ ${OPS_AGENT_ENABLED:-true} == true ]]; then
  state=$("${COMPOSE[@]}" ps --format json ops-agent 2>/dev/null | python3 -c 'import json,sys; rows=[json.loads(x) for x in sys.stdin if x.strip()]; print((rows[0].get("Health") or rows[0].get("State") or "missing") if rows else "missing")' 2>/dev/null || echo missing)
  if [[ $state == healthy ]]; then ok 'Ops agent is healthy on its private backend network.'
  else todo "Ops agent is $state; inspect with: cd $ROOT && docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml logs --tail=40 ops-agent."; fi
fi
if [[ ${DEMO_CLICKHOUSE_ENABLED:-false} == true ]]; then
  state=$("${COMPOSE[@]}" ps --format json clickhouse 2>/dev/null | python3 -c 'import json,sys; rows=[json.loads(x) for x in sys.stdin if x.strip()]; print((rows[0].get("Health") or rows[0].get("State") or "missing") if rows else "missing")' 2>/dev/null || echo missing)
  if [[ $state == healthy ]]; then ok 'ClickHouse is healthy.'
  else todo "ClickHouse is enabled but $state; inspect with: cd $ROOT && docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml logs --tail=40 clickhouse. Log reads should fall back to MongoDB."; fi
fi
if "${COMPOSE[@]}" exec -T mongodb mongosh --quiet -u "$MONGO_APP_USERNAME" -p "$MONGO_APP_PASSWORD" --authenticationDatabase integration_gateway integration_gateway --eval 'db.runCommand({ping:1}).ok' 2>/dev/null | grep -q 1; then ok 'MongoDB app-user authentication works.'
else todo 'MongoDB app-user authentication failed; check the init directory and credentials. For a disposable install, use the installer --reset --yes.'; fi
if "${COMPOSE[@]}" exec -T backend node src/scripts/stage-isolation-check.js --mode=sidecar --memory-mb="${DEMO_STAGE_MEMORY_MB:-128}" --socket=/run/stage-runner/runner.sock >/tmp/icp-stage-doctor.log 2>&1; then ok 'Stage runner isolation probe passes.'
else todo "Stage runner isolation probe failed; inspect /tmp/icp-stage-doctor.log and raise DEMO_STAGE_MEMORY_MB in $ROOT/.env if memory is the limit."; fi
if [[ ${DEMO_VIEWER_ENABLED:-false} == true ]]; then
  if "${COMPOSE[@]}" exec -T backend node src/scripts/seed-demo-org.js --check >/tmp/icp-demo-viewer-doctor.log 2>&1; then ok 'Demo viewer is enabled and its seeded VIEWER account is ready.'
  else todo 'Demo viewer is enabled but its seeded organization or VIEWER account is missing; inspect /tmp/icp-demo-viewer-doctor.log and run the seed script.'; fi
else
  ok 'Demo viewer is disabled.'
fi
disk=$(df -Pk "$ROOT" | awk 'NR==2 {print int($4/1024/1024)}')
mem=$(awk '/MemAvailable:/ {print int($2/1024)}' /proc/meminfo 2>/dev/null || true)
if [[ -z $mem ]] && command -v sysctl >/dev/null 2>&1; then mem=$(sysctl -n hw.memsize 2>/dev/null | awk '{print int($1/1024/1024)}'); fi
if (( disk >= 2 )); then ok "Disk free: ${disk} GiB."; else todo "Only ${disk} GiB disk is free; free space or expand the disk."; fi
if (( mem >= 256 )); then ok "Available memory: ${mem} MiB."; else todo "Available memory is ${mem} MiB; check swap and container limits."; fi
echo 'Recent backend/Mongo/stage-runner errors:'
"${COMPOSE[@]}" logs --no-color --tail=20 mongodb backend stage-runner 2>/dev/null | grep -iE 'error|critical|failed|exception' | tail -20 || echo 'No recent error lines found.'
if (( ERRORS == 0 )); then echo 'OK'; else echo "${ERRORS} check(s) need attention. See DO lines above."; fi
exit "$((ERRORS > 0))"
