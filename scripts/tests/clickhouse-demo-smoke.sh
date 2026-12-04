#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
PROJECT=icpch1
HTTP_PORT=${ICP_CLICKHOUSE_HTTP_PORT:-6902}
HTTPS_PORT=${ICP_CLICKHOUSE_HTTPS_PORT:-6944}
[[ $HTTP_PORT -ge 6900 && $HTTPS_PORT -ge 6900 ]] || { echo 'ClickHouse smoke ports must be at least 6900.' >&2; exit 2; }
if docker ps -aq --filter "label=com.docker.compose.project=$PROJECT" | grep -q . || docker volume ls -q --filter "label=com.docker.compose.project=$PROJECT" | grep -q .; then
  echo "Refusing to reuse existing Docker resources named $PROJECT." >&2; exit 1
fi
TMP=$(mktemp -d); chmod 700 "$TMP"
COMPOSE=(docker compose -p "$PROJECT" --env-file "$TMP/demo.env" -f "$ROOT/deploy/demo/docker-compose.demo.yml")
cleanup() {
  local status=$?
  if (( status != 0 )) && [[ ${ICP_SMOKE_KEEP_FAILURE:-false} == true ]]; then
    echo "Keeping failed smoke resources under project $PROJECT for diagnosis." >&2
    return "$status"
  fi
  if (( status != 0 )); then "${COMPOSE[@]}" logs --no-color --tail=60 mongodb backend clickhouse ops-agent >&2 2>/dev/null || true; fi
  "${COMPOSE[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
  docker image rm "integration-control-plane-backend:$PROJECT" "integration-control-plane-frontend:$PROJECT" "$PROJECT-ops-agent" >/dev/null 2>&1 || true
  rm -rf "$TMP"
  return "$status"
}
trap cleanup EXIT

openssl rand -base64 756 | tr -d '\n' >"$TMP/mongo-keyfile"
chmod 400 "$TMP/mongo-keyfile"
docker run --rm -v "$TMP:/keys" alpine:3 sh -c 'chown 999:999 /keys/mongo-keyfile && chmod 400 /keys/mongo-keyfile'
source "$ROOT/deploy/demo/container-readable.sh"
ensure_container_readable "$ROOT/deploy/demo/mongo-init"
ensure_container_readable "$ROOT/deploy/demo/Caddyfile"
for script in docker-init-secrets.sh docker-start-mongo.sh docker-mongo-healthcheck.sh docker-start-clickhouse.sh; do ensure_container_readable "$ROOT/scripts/$script"; done

MONGO_ROOT_USERNAME="icp$(openssl rand -hex 6)" MONGO_ROOT_PASSWORD=$(openssl rand -hex 32)
MONGO_APP_USERNAME="app$(openssl rand -hex 6)" MONGO_APP_PASSWORD=$(openssl rand -hex 32)
ADMIN_EMAIL=smoke-admin@example.invalid ADMIN_PASSWORD=$(openssl rand -hex 24)
cat >"$TMP/demo.env" <<EOF
DEMO_DOMAIN=localhost
DEMO_ROOT=$ROOT
DEMO_AGENT_ENV_DIR=$TMP
DEMO_HTTP_PORT=$HTTP_PORT
DEMO_HTTPS_PORT=$HTTPS_PORT
DEMO_ROOT=$ROOT
MONGO_ROOT_USERNAME=$MONGO_ROOT_USERNAME
MONGO_ROOT_PASSWORD=$MONGO_ROOT_PASSWORD
MONGO_APP_USERNAME=$MONGO_APP_USERNAME
MONGO_APP_PASSWORD=$MONGO_APP_PASSWORD
MONGO_KEYFILE_PATH=$TMP/mongo-keyfile
MONGODB_AUTH_REQUIRED=true
MONGODB_URI=mongodb://$MONGO_APP_USERNAME:$MONGO_APP_PASSWORD@mongodb:27017/integration_gateway?replicaSet=rs0&authSource=integration_gateway
MONGODB_DATABASE=integration_gateway
JWT_SECRET=$(openssl rand -hex 48)
GATEWAY_SECRET_KEY=$(openssl rand -hex 32)
API_KEY=$(openssl rand -hex 32)
API_KEY_ORG_IDS=100
CLICKHOUSE_USER=integration_gateway
CLICKHOUSE_PASSWORD=$(openssl rand -hex 32)
OPS_AGENT_SECRET=$(openssl rand -hex 32)
OPS_AGENT_ENABLED=true
DEMO_CLICKHOUSE_ENABLED=true
DEMO_BACKUPS_ENABLED=false
COMPOSE_PROFILES=clickhouse,ops-true
COMPOSE_PROJECT_NAME=$PROJECT
LOGS_STORE=mongo
EOF
chmod 600 "$TMP/demo.env"
ln -s demo.env "$TMP/.env"
cat >"$TMP/credentials" <<EOF
$ADMIN_EMAIL
$ADMIN_PASSWORD
EOF

if [[ ! -x "$ROOT/frontend/node_modules/.bin/vite" ]]; then (cd "$ROOT/frontend" && npm ci); fi
(cd "$ROOT/frontend" && VITE_API_BASE_URL=/api/v1 npx vite build)
mkdir -p "$TMP/frontend/dist"
cp "$ROOT/frontend/nginx.conf" "$TMP/frontend/nginx.conf"
cp -R "$ROOT/frontend/dist/." "$TMP/frontend/dist/"
cat >"$TMP/frontend/Dockerfile" <<'DOCKER'
FROM nginx:alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY dist /usr/share/nginx/html
RUN chown -R nginx:nginx /etc/nginx/conf.d /usr/share/nginx/html /var/cache/nginx /var/log/nginx && touch /var/run/nginx.pid && chown nginx:nginx /var/run/nginx.pid
USER nginx
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 CMD wget --quiet --tries=1 --spider http://127.0.0.1/health || exit 1
CMD ["nginx", "-g", "daemon off;"]
DOCKER
docker build --quiet -t "integration-control-plane-frontend:$PROJECT" "$TMP/frontend"
"${COMPOSE[@]}" --parallel 1 build --quiet backend stage-runner clickhouse ops-agent
"${COMPOSE[@]}" up -d --quiet-pull >/dev/null

backend_ready=false
for _ in $(seq 1 90); do
  id=$("${COMPOSE[@]}" ps -q backend)
  if [[ -n $id && $(docker inspect --format '{{.State.Health.Status}}' "$id" 2>/dev/null || true) == healthy ]]; then backend_ready=true; break; fi
  sleep 5
done
[[ $backend_ready == true ]] || { echo 'Backend did not become healthy.' >&2; exit 1; }
printf '%s\n%s\n' "$ADMIN_EMAIL" "$ADMIN_PASSWORD" | "${COMPOSE[@]}" exec -T backend node src/scripts/bootstrap-demo-admin.js
for _ in $(seq 1 40); do curl -kfsS "https://localhost:$HTTPS_PORT/health" >/dev/null 2>&1 && break; sleep 2; done
python3 - "$TMP/credentials" >"$TMP/login.json" <<'PY'
import json, sys
email, password = open(sys.argv[1], encoding='utf8').read().splitlines()
print(json.dumps({'email': email, 'password': password}))
PY
curl -kfsS -H 'Content-Type: application/json' --data-binary @"$TMP/login.json" "https://localhost:$HTTPS_PORT/api/v1/auth/login" >"$TMP/auth.json"
TOKEN=$(python3 - "$TMP/auth.json" <<'PY'
import json, sys
print(json.load(open(sys.argv[1], encoding='utf8'))['accessToken'])
PY
)

curl -kfsS -H "Authorization: Bearer $TOKEN" "https://localhost:$HTTPS_PORT/api/v1/admin/components/availability" >"$TMP/components-availability.json"
python3 - "$TMP/components-availability.json" <<'PY'
import json, sys
status = json.load(open(sys.argv[1], encoding='utf8'))
assert status == {'enabled': True, 'backupsEnabled': False, 'clickhouseEnabled': True}, status
PY
curl -kfsS -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' --data '{"action":"status"}' "https://localhost:$HTTPS_PORT/api/v1/admin/components/action" >"$TMP/components-status.json"
python3 - "$TMP/components-status.json" <<'PY'
import json, sys
result = json.load(open(sys.argv[1], encoding='utf8'))['result']
services = {item.get('Service'): item for item in result['services']}
assert result['clickhouseEnabled'] is True and result['backupsEnabled'] is False, result
for name in ('backend', 'mongodb', 'clickhouse'):
    assert name in services and services[name].get('State') == 'running', services
PY

# Confirm the ops-agent is reachable only on its isolated backend network.
agent_id=$("${COMPOSE[@]}" ps -q ops-agent); backend_id=$("${COMPOSE[@]}" ps -q backend)
[[ -n $agent_id && -n $backend_id ]]
[[ -z $(docker port "$agent_id" 8787/tcp 2>/dev/null || true) ]] || { echo 'Ops agent unexpectedly published port 8787.' >&2; exit 1; }
agent_networks=$(docker inspect --format '{{range $name, $_ := .NetworkSettings.Networks}}{{println $name}}{{end}}' "$agent_id")
if grep -vE "^${PROJECT}_ops-(private|egress)$" <<<"$agent_networks" | grep -q .; then echo "Ops agent is attached to unexpected networks: $agent_networks" >&2; exit 1; fi
grep -q "${PROJECT}_ops-private" <<<"$agent_networks"
grep -q "${PROJECT}_ops-private" <<<"$(docker inspect --format '{{range $name, $_ := .NetworkSettings.Networks}}{{println $name}}{{end}}' "$backend_id")"

# Verify the normal documented cutover before testing outage fallback.
"${COMPOSE[@]}" exec -T backend node scripts/clickhouse-backfill.js --rate 500
"${COMPOSE[@]}" exec -T backend node scripts/clickhouse-verify.js --sample 50
python3 - "$TMP/demo.env" <<'PY'
import sys
path = sys.argv[1]
with open(path, 'r+', encoding='utf8') as file:
    content = file.read().replace('LOGS_STORE=mongo\n', 'LOGS_STORE=clickhouse\n')
    file.seek(0)
    file.write(content)
    file.truncate()
PY
"${COMPOSE[@]}" up -d --no-deps backend >/dev/null
for _ in $(seq 1 40); do
  backend_id=$("${COMPOSE[@]}" ps -q backend)
  [[ -n $backend_id && $(docker inspect --format '{{.State.Health.Status}}' "$backend_id" 2>/dev/null || true) == healthy ]] && break
  sleep 2
done

# Stop ClickHouse, submit an event, and read a Mongo log through the normal API.
"${COMPOSE[@]}" stop clickhouse >/dev/null
HTTP_CODE=$(curl -k -sS -o "$TMP/health.json" -w '%{http_code}' "https://localhost:$HTTPS_PORT/health")
[[ $HTTP_CODE == 200 ]]
python3 - "$TMP/health.json" <<'PY'
import json, sys
health = json.load(open(sys.argv[1], encoding='utf8'))
assert health['status'] == 'warning', health
assert health['checks']['clickhouse']['status'] == 'warning', health
PY
push_code=$(curl -k -sS -o "$TMP/push.json" -w '%{http_code}' -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' --data '{"eventType":"clickhouse-outage-smoke","payload":{"project":"icpch1"}}' "https://localhost:$HTTPS_PORT/api/v1/events/push?orgId=100")
[[ $push_code == 202 ]] || { echo "Event submission returned HTTP $push_code." >&2; exit 1; }
LOG_ID=6f0000000000000000000001
"${COMPOSE[@]}" exec -T mongodb mongosh --quiet -u "$MONGO_APP_USERNAME" -p "$MONGO_APP_PASSWORD" --authenticationDatabase integration_gateway integration_gateway --eval "db.execution_logs.insertOne({_id:ObjectId('$LOG_ID'),id:'$LOG_ID',orgId:100,status:'SUCCESS',eventType:'clickhouse-outage-smoke',createdAt:new Date(),updatedAt:new Date(),request:{url:'https://example.invalid',method:'POST'},response:{statusCode:200}})"
curl -kfsS -H "Authorization: Bearer $TOKEN" "https://localhost:$HTTPS_PORT/api/v1/logs/$LOG_ID/trace?orgId=100" >"$TMP/trace-down.json"

# Restore ClickHouse and confirm the same unique log appears once in the logical copy.
"${COMPOSE[@]}" --profile clickhouse up -d --no-deps clickhouse >/dev/null
clickhouse_ready=false
for _ in $(seq 1 60); do
  ch_id=$("${COMPOSE[@]}" ps -q clickhouse)
  if [[ -n $ch_id && $(docker inspect --format '{{.State.Health.Status}}' "$ch_id" 2>/dev/null || true) == healthy ]]; then clickhouse_ready=true; break; fi
  sleep 2
done
[[ $clickhouse_ready == true ]] || { echo 'ClickHouse did not become healthy after restart.' >&2; exit 1; }
"${COMPOSE[@]}" --profile clickhouse up -d --no-deps backend >/dev/null
for _ in $(seq 1 60); do
  count=$("${COMPOSE[@]}" exec -T clickhouse sh -c "clickhouse-client --user=\"\$CLICKHOUSE_USER\" --password=\"\$CLICKHOUSE_PASSWORD\" --query=\"SELECT count() FROM (SELECT id FROM integration_gateway.delivery_logs WHERE id = '$LOG_ID' GROUP BY id)\"" 2>/dev/null || true)
  [[ $count == 1 ]] && break
  sleep 2
done
if [[ $count != 1 ]]; then
  echo "ClickHouse did not catch up exactly once (logical count: ${count:-empty})." >&2
  echo 'Recent shipper diagnostics:' >&2
  "${COMPOSE[@]}" logs --no-color --tail=100 backend 2>&1 | grep -E 'ClickHouse log shipper|change stream|resume token' | tail -30 >&2 || true
  echo 'Checkpoint and source record:' >&2
  "${COMPOSE[@]}" exec -T mongodb mongosh --quiet -u "$MONGO_APP_USERNAME" -p "$MONGO_APP_PASSWORD" --authenticationDatabase integration_gateway integration_gateway --eval "printjson({source:db.execution_logs.findOne({_id:ObjectId('$LOG_ID')}),checkpoint:db.log_store_checkpoint.findOne({_id:'execution_logs'})})" >&2 || true
  echo 'ClickHouse rows for the source id:' >&2
  "${COMPOSE[@]}" exec -T clickhouse sh -c "clickhouse-client --user=\"\$CLICKHOUSE_USER\" --password=\"\$CLICKHOUSE_PASSWORD\" --query=\"SELECT id, created_at FROM integration_gateway.delivery_logs WHERE id = '$LOG_ID'\"" >&2 || true
  exit 1
fi
curl -kfsS -H "Authorization: Bearer $TOKEN" "https://localhost:$HTTPS_PORT/api/v1/logs/$LOG_ID/trace?orgId=100" >"$TMP/trace-up.json"
hold_seconds=${ICP_SMOKE_HOLD_SECONDS:-0}
if [[ $hold_seconds =~ ^[0-9]+$ ]] && (( hold_seconds > 0 )); then sleep "$hold_seconds"; fi
echo 'Container memory after outage/recovery exercise (unconstrained host):'
# shellcheck disable=SC2046
docker stats --no-stream --format '{{.Name}} {{.MemUsage}}' $("${COMPOSE[@]}" ps -q)
echo 'ClickHouse demo smoke passed: 202 event acceptance, Mongo log fallback, HTTP 200 degraded health, ClickHouse recovery, one logical copy, and private ops-agent networking.'
