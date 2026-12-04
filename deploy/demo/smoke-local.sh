#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
PROJECT=${ICP_SMOKE_PROJECT:-icpdemo2}
HTTP_PORT=${ICP_SMOKE_HTTP_PORT:-6180}
HTTPS_PORT=${ICP_SMOKE_HTTPS_PORT:-6143}
COMPOSE=(docker compose -p "$PROJECT" --env-file)

if docker ps -aq --filter "label=com.docker.compose.project=$PROJECT" | grep -q . || \
   docker volume ls -q --filter "label=com.docker.compose.project=$PROJECT" | grep -q .; then
  echo "Refusing to use existing Docker project resources named $PROJECT." >&2
  exit 1
fi

TMP=$(mktemp -d)
chmod 700 "$TMP"
cleanup() {
  status=$?
  if [[ $status -ne 0 ]]; then
    echo 'Smoke failure context (frontend/backend containers):' >&2
    docker compose -p "$PROJECT" --env-file "$TMP/demo.env" -f "$ROOT/deploy/demo/docker-compose.demo.yml" \
      logs --no-color --tail=50 secrets-init mongodb frontend backend >&2 2>/dev/null || true
    for service in secrets-init mongodb frontend backend; do
      id=$(docker compose -p "$PROJECT" --env-file "$TMP/demo.env" -f "$ROOT/deploy/demo/docker-compose.demo.yml" ps -q "$service")
      if [[ -n $id ]]; then docker inspect --format "$service health={{json .State.Health}}" "$id" >&2 2>/dev/null || true; fi
    done
  fi
  docker compose -p "$PROJECT" --env-file "$TMP/demo.env" -f "$ROOT/deploy/demo/docker-compose.demo.yml" \
    down -v --remove-orphans >/dev/null 2>&1 || true
  docker image rm "integration-control-plane-backend:$PROJECT" "integration-control-plane-frontend:$PROJECT" >/dev/null 2>&1 || true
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
for mounted_script in docker-init-secrets.sh docker-start-mongo.sh docker-mongo-healthcheck.sh docker-start-clickhouse.sh; do
  ensure_container_readable "$ROOT/scripts/$mounted_script"
done

MONGO_ROOT_USERNAME="icp$(openssl rand -hex 6)"
MONGO_ROOT_PASSWORD=$(openssl rand -hex 32)
MONGO_APP_USERNAME="app$(openssl rand -hex 6)"
MONGO_APP_PASSWORD=$(openssl rand -hex 32)
cat >"$TMP/demo.env" <<EOF
DEMO_DOMAIN=localhost
DEMO_HTTP_PORT=$HTTP_PORT
DEMO_HTTPS_PORT=$HTTPS_PORT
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
CLICKHOUSE_PASSWORD=unused
OPS_AGENT_SECRET=$(openssl rand -hex 32)
OPS_AGENT_ENABLED=true
DEMO_ROOT=$ROOT
DEMO_AGENT_ENV_DIR=$TMP
DEMO_CLICKHOUSE_ENABLED=false
DEMO_BACKUPS_ENABLED=true
COMPOSE_PROFILES=ops-true
EOF
chmod 600 "$TMP/demo.env"
ADMIN_EMAIL=smoke-admin@example.invalid
ADMIN_PASSWORD=$(openssl rand -hex 24)
cat >"$TMP/.env" <<EOF
DEMO_DOMAIN=localhost
DEMO_HTTPS_PORT=$HTTPS_PORT
EOF
printf 'DEMO_ADMIN_EMAIL=%s\nDEMO_ADMIN_PASSWORD=%s\n' "$ADMIN_EMAIL" "$ADMIN_PASSWORD" >"$TMP/credentials-once.txt"
chmod 600 "$TMP/credentials-once.txt"
COMPOSE+=("$TMP/demo.env" -f "$ROOT/deploy/demo/docker-compose.demo.yml")

# Build the UI with the checkout's locked local dependencies, then package the
# exact nginx config and assets into the same image tag Compose expects. This
# keeps the smoke independent of npm registry access inside Docker BuildKit.
if [[ ! -x "$ROOT/frontend/node_modules/.bin/vite" ]]; then
  (cd "$ROOT/frontend" && npm ci)
fi
(cd "$ROOT/frontend" && VITE_API_BASE_URL=/api/v1 npx vite build)
mkdir -p "$TMP/frontend/dist"
cp "$ROOT/frontend/nginx.conf" "$TMP/frontend/nginx.conf"
cp -R "$ROOT/frontend/dist/." "$TMP/frontend/dist/"
cat >"$TMP/frontend/Dockerfile" <<'DOCKER'
FROM nginx:alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY dist /usr/share/nginx/html
RUN chown -R nginx:nginx /etc/nginx/conf.d /usr/share/nginx/html /var/cache/nginx /var/log/nginx && \
    touch /var/run/nginx.pid && chown nginx:nginx /var/run/nginx.pid
USER nginx
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 CMD wget --quiet --tries=1 --spider http://127.0.0.1/health || exit 1
CMD ["nginx", "-g", "daemon off;"]
DOCKER
docker build --quiet -t "integration-control-plane-frontend:$PROJECT" "$TMP/frontend"
"${COMPOSE[@]}" --parallel 1 build --quiet backend stage-runner ops-agent
"${COMPOSE[@]}" up -d --quiet-pull >/dev/null
backend_ready=false
for _ in $(seq 1 90); do
  backend_id=$("${COMPOSE[@]}" ps -q backend)
  if [[ -n $backend_id && $(docker inspect --format '{{.State.Health.Status}}' "$backend_id" 2>/dev/null || true) == healthy ]]; then backend_ready=true; break; fi
  sleep 5
done
[[ $backend_ready == true ]] || { echo 'Backend did not become healthy before admin bootstrap.' >&2; exit 1; }
printf '%s\n%s\n' "$ADMIN_EMAIL" "$ADMIN_PASSWORD" | \
  "${COMPOSE[@]}" exec -T backend node src/scripts/bootstrap-demo-admin.js

ready=false
for _ in $(seq 1 60); do
  if curl -kfsS "https://localhost:$HTTPS_PORT/health" >/dev/null 2>&1; then ready=true; break; fi
  sleep 5
done
[[ $ready == true ]] || { echo 'Public-facing health check did not become ready.' >&2; exit 1; }
curl -kfsS "https://localhost:$HTTPS_PORT/health" >"$TMP/health.json"
python3 - "$TMP/health.json" <<'PY'
import json, sys
health = json.load(open(sys.argv[1], encoding='utf8'))
assert health.get('status') not in ('critical', 'warning'), health
assert health.get('checks', {}).get('stageRunner', {}).get('status') == 'healthy', health
PY

# Assert that the Mongo init script created the application account.
"${COMPOSE[@]}" exec -T mongodb mongosh --quiet -u "$MONGO_APP_USERNAME" -p "$MONGO_APP_PASSWORD" \
  --authenticationDatabase integration_gateway integration_gateway --eval 'db.runCommand({ping:1}).ok' | grep -q 1
backend_id=$("${COMPOSE[@]}" ps -q backend)
[[ $(docker inspect --format '{{.State.Health.Status}}' "$backend_id") == healthy ]]
agent_id=$("${COMPOSE[@]}" ps -q ops-agent)
[[ -n $agent_id ]] || { echo 'Ops agent did not start.' >&2; exit 1; }
[[ -z $(docker port "$agent_id" 8787/tcp 2>/dev/null || true) ]] || { echo 'Ops agent must not publish a host port.' >&2; exit 1; }
agent_networks=$(docker inspect --format '{{range $name, $_ := .NetworkSettings.Networks}}{{println $name}}{{end}}' "$agent_id")
backend_networks=$(docker inspect --format '{{range $name, $_ := .NetworkSettings.Networks}}{{println $name}}{{end}}' "$backend_id")
# Allowed: ops-private (shared only with the backend) and ops-egress (outbound only, for update checks, no other members).
if grep -vE "^${PROJECT}_ops-(private|egress)$" <<<"$agent_networks" | grep -q .; then echo "Ops agent is attached to unexpected networks: $agent_networks" >&2; exit 1; fi
egress_members=$(docker network inspect "${PROJECT}_ops-egress" --format '{{range .Containers}}{{println .Name}}{{end}}' 2>/dev/null || true)
if grep -vE "^${PROJECT}-ops-agent-[0-9]+$" <<<"$egress_members" | grep -q .; then echo "Only the ops agent may join ops-egress: $egress_members" >&2; exit 1; fi
grep -q "${PROJECT}_ops-private" <<<"$agent_networks"
grep -q "${PROJECT}_ops-private" <<<"$backend_networks"
ops_members=$(docker network inspect "${PROJECT}_ops-private" --format '{{range .Containers}}{{println .Name}}{{end}}')
if grep -qvE "^${PROJECT}-(backend|ops-agent)-[0-9]+$" <<<"$ops_members"; then
  echo "Unexpected ops-agent network members: $ops_members" >&2; exit 1
fi
echo 'Ops agent is private to the backend and has no published port.'

printf '%s\n%s\n' "$ADMIN_EMAIL" "$ADMIN_PASSWORD" >"$TMP/login-input"
python3 - "$TMP/login-input" >"$TMP/login.json" <<'PY'
import json, sys
email, password = open(sys.argv[1], encoding='utf8').read().splitlines()
print(json.dumps({'email': email, 'password': password}))
PY
curl -kfsS -H 'Content-Type: application/json' --data-binary @"$TMP/login.json" \
  "https://localhost:$HTTPS_PORT/api/v1/auth/login" >"$TMP/auth.json"
TOKEN=$(python3 - "$TMP/auth.json" <<'PY'
import json, sys
print(json.load(open(sys.argv[1], encoding='utf8'))['accessToken'])
PY
)
first_org_id=
for n in $(seq 1 10); do
  printf -v suffix '%02d' "$n"
  http_code=$(curl -k -sS -o "$TMP/org.json" -w '%{http_code}' -H "Authorization: Bearer $TOKEN" \
    -H 'Content-Type: application/json' --data "{\"name\":\"Smoke Org $suffix\",\"code\":\"smoke-$suffix\"}" \
    "https://localhost:$HTTPS_PORT/api/v1/admin/orgs")
  [[ $http_code == 201 ]] || { echo "Organization cap setup failed at item $n (HTTP $http_code)." >&2; exit 1; }
  if [[ $n == 1 ]]; then
    first_org_id=$(python3 - "$TMP/org.json" <<'PY'
import json, sys
print(json.load(open(sys.argv[1], encoding='utf8'))['org']['orgId'])
PY
)
  fi
done
cap_code=$(curl -k -sS -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' --data '{"name":"Over cap","code":"over-cap"}' \
  "https://localhost:$HTTPS_PORT/api/v1/admin/orgs")
[[ $cap_code == 429 ]] || { echo "Organization cap returned HTTP $cap_code instead of 429." >&2; exit 1; }
allowlist_code=$(curl -k -sS -o /dev/null -w '%{http_code}' -X PUT -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' --data '{"internalNetworkAllowlist":["localhost"]}' \
  "https://localhost:$HTTPS_PORT/api/v1/admin/orgs/$first_org_id")
[[ $allowlist_code == 400 ]] || { echo "Demo private allowlist was not refused (HTTP $allowlist_code)." >&2; exit 1; }
"${COMPOSE[@]}" exec -T backend node <<'NODE'
const assert = require('node:assert/strict');
const { validateTargetUrl } = require('./src/utils/url-check');
const { requestForOrg, requestFetchForOrg } = require('./src/services/destination-http-client');
(async () => {
  for (const url of ['http://169.254.169.254/latest/meta-data', 'http://127.0.0.1/', 'http://localhost/']) {
    assert.equal(validateTargetUrl(url).valid, false, `must block ${url}`);
    await assert.rejects(() => requestForOrg({ url }, 1), { code: 'DESTINATION_BLOCKED' });
  }
  const echo = await requestFetchForOrg('https://httpbin.org/post', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ smoke: 'icpdemo2' }),
    timeoutMs: 10000, maxResponseBytes: 32768,
  }, 1);
  assert.equal(echo.status, 200, 'public echo delivery must succeed');
  assert.equal((await echo.json()).json.smoke, 'icpdemo2');
  process.stdout.write('SSRF guards and public echo delivery passed.\n');
})().catch((error) => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
NODE

curl -kfsS -X POST -H "Authorization: Bearer $TOKEN" \
  "https://localhost:$HTTPS_PORT/api/v1/realtime/ticket?orgId=100" >"$TMP/ticket.json"
STREAM_TICKET=$(python3 - "$TMP/ticket.json" <<'PY'
import json, sys
print(json.load(open(sys.argv[1], encoding='utf8'))['ticket'])
PY
)
set +e
timeout 3 curl -kfsS --no-buffer "https://localhost:$HTTPS_PORT/api/v1/realtime/stream?ticket=$STREAM_TICKET" >"$TMP/stream"
stream_rc=$?
set -e
[[ $stream_rc -eq 0 || $stream_rc -eq 124 ]]
grep -q '^: connected' "$TMP/stream"
echo 'SSE stream passed.'

# shellcheck disable=SC2016
if ! "${COMPOSE[@]}" exec -T mongodb sh -ec '
  config=$(mktemp); trap "rm -f \"$config\"" EXIT; chmod 600 "$config"
  printf "uri: mongodb://%s:%s@localhost:27017/integration_gateway?authSource=integration_gateway&replicaSet=rs0\\n" "$MONGO_APP_USERNAME" "$MONGO_APP_PASSWORD" >"$config"
  mongodump --config "$config" --archive --gzip
' \
  >"$TMP/smoke.archive.gz" 2>"$TMP/mongodump.log"; then
  cat "$TMP/mongodump.log" >&2
  exit 1
fi
test -s "$TMP/smoke.archive.gz"
echo 'Mongo dump archive created.'
# shellcheck disable=SC2016
if ! "${COMPOSE[@]}" exec -T mongodb sh -ec '
  config=$(mktemp); trap "rm -f \"$config\"" EXIT; chmod 600 "$config"
  printf "uri: mongodb://%s:%s@localhost:27017/integration_gateway?authSource=integration_gateway&replicaSet=rs0\\n" "$MONGO_APP_USERNAME" "$MONGO_APP_PASSWORD" >"$config"
  mongorestore --dryRun --config "$config" --archive --gzip
' <"$TMP/smoke.archive.gz" >"$TMP/restore.log" 2>&1; then
  cat "$TMP/restore.log" >&2
  exit 1
fi
echo 'Mongo backup and restore dry run passed.'

cp "$TMP/demo.env" "$TMP/.env"
ICP_ROOT="$TMP" DEMO_HTTPS_PORT="$HTTPS_PORT" bash "$ROOT/deploy/demo/healthcheck.sh"
ICP_ROOT="$TMP" ICP_COMPOSE_PROJECT="$PROJECT" ICP_COMPOSE_FILE="$ROOT/deploy/demo/docker-compose.demo.yml" bash "$ROOT/deploy/demo/doctor.sh"

echo 'Local demo smoke checks passed: health, admin login, caps, private allowlist rejection, SSE, SSRF rejection, public echo, Mongo backup/restore dry run.'
"${COMPOSE[@]}" ps
# shellcheck disable=SC2046
docker stats --no-stream --format '{{.Name}} {{.MemUsage}} {{.MemPerc}}' $("${COMPOSE[@]}" ps -q)
