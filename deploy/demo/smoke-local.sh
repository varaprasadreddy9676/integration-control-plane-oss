#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
PROJECT=icpdemo
COMPOSE=(docker compose -p "$PROJECT" --env-file)

if docker ps -aq --filter "label=com.docker.compose.project=$PROJECT" | grep -q . || \
   docker volume ls -q --filter "label=com.docker.compose.project=$PROJECT" | grep -q .; then
  echo "Refusing to use existing Docker project resources named $PROJECT." >&2
  exit 1
fi

TMP=$(mktemp -d)
chmod 700 "$TMP"
cleanup() {
  docker compose -p "$PROJECT" --env-file "$TMP/demo.env" -f "$ROOT/deploy/demo/docker-compose.demo.yml" \
    down -v --remove-orphans >/dev/null 2>&1 || true
  rm -rf "$TMP"
}
trap cleanup EXIT

openssl rand -base64 756 | tr -d '\n' >"$TMP/mongo-keyfile"
chmod 400 "$TMP/mongo-keyfile"
docker run --rm -v "$TMP:/keys" alpine:3 sh -c 'chown 999:999 /keys/mongo-keyfile && chmod 400 /keys/mongo-keyfile'

cat >"$TMP/demo.env" <<EOF
DEMO_DOMAIN=localhost
DEMO_HTTP_PORT=5780
DEMO_HTTPS_PORT=5743
MONGO_ROOT_USERNAME=icp$(openssl rand -hex 6)
MONGO_ROOT_PASSWORD=$(openssl rand -hex 32)
MONGO_APP_USERNAME=app$(openssl rand -hex 6)
MONGO_APP_PASSWORD=$(openssl rand -hex 32)
MONGO_KEYFILE_PATH=$TMP/mongo-keyfile
MONGODB_DATABASE=integration_gateway
JWT_SECRET=$(openssl rand -hex 48)
GATEWAY_SECRET_KEY=$(openssl rand -hex 32)
API_KEY=$(openssl rand -hex 32)
CLICKHOUSE_PASSWORD=unused
EOF
chmod 600 "$TMP/demo.env"
ADMIN_EMAIL=smoke-admin@example.invalid
ADMIN_PASSWORD=$(openssl rand -hex 24)
COMPOSE+=("$TMP/demo.env" -f "$ROOT/deploy/demo/docker-compose.demo.yml")

"${COMPOSE[@]}" build --quiet
"${COMPOSE[@]}" up -d --quiet-pull >/dev/null
printf '%s\n%s\n' "$ADMIN_EMAIL" "$ADMIN_PASSWORD" | \
  "${COMPOSE[@]}" exec -T backend node src/scripts/bootstrap-demo-admin.js

ready=false
for _ in $(seq 1 60); do
  if curl -kfsS https://localhost:5743/health >/dev/null 2>&1; then ready=true; break; fi
  sleep 5
done
[[ $ready == true ]] || { echo 'Public-facing health check did not become ready.' >&2; exit 1; }

printf '%s\n%s\n' "$ADMIN_EMAIL" "$ADMIN_PASSWORD" >"$TMP/login-input"
python3 - "$TMP/login-input" >"$TMP/login.json" <<'PY'
import json, sys
email, password = open(sys.argv[1], encoding='utf8').read().splitlines()
print(json.dumps({'email': email, 'password': password}))
PY
curl -kfsS -H 'Content-Type: application/json' --data-binary @"$TMP/login.json" \
  https://localhost:5743/api/v1/auth/login >"$TMP/auth.json"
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
    https://localhost:5743/api/v1/admin/orgs)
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
  https://localhost:5743/api/v1/admin/orgs)
[[ $cap_code == 429 ]] || { echo "Organization cap returned HTTP $cap_code instead of 429." >&2; exit 1; }
allowlist_code=$(curl -k -sS -o /dev/null -w '%{http_code}' -X PUT -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' --data '{"internalNetworkAllowlist":["localhost"]}' \
  "https://localhost:5743/api/v1/admin/orgs/$first_org_id")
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
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ smoke: 'icpdemo' }),
    timeoutMs: 10000, maxResponseBytes: 32768,
  }, 1);
  assert.equal(echo.status, 200, 'public echo delivery must succeed');
  assert.equal((await echo.json()).json.smoke, 'icpdemo');
  process.stdout.write('SSRF guards and public echo delivery passed.\n');
})().catch((error) => { process.stderr.write(`${error.message}\n`); process.exitCode = 1; });
NODE

curl -kfsS -X POST -H "Authorization: Bearer $TOKEN" \
  'https://localhost:5743/api/v1/realtime/ticket?orgId=100' >"$TMP/ticket.json"
STREAM_TICKET=$(python3 - "$TMP/ticket.json" <<'PY'
import json, sys
print(json.load(open(sys.argv[1], encoding='utf8'))['ticket'])
PY
)
set +e
timeout 3 curl -kfsS --no-buffer "https://localhost:5743/api/v1/realtime/stream?ticket=$STREAM_TICKET" >"$TMP/stream"
stream_rc=$?
set -e
[[ $stream_rc -eq 0 || $stream_rc -eq 124 ]]
grep -q '^: connected' "$TMP/stream"
echo 'SSE stream passed.'

# shellcheck disable=SC2016
"${COMPOSE[@]}" exec -T mongodb sh -ec \
  'mongodump --uri="mongodb://${MONGO_APP_USERNAME}:${MONGO_APP_PASSWORD}@localhost:27017/integration_gateway?authSource=integration_gateway&replicaSet=rs0" --archive --gzip' \
  >"$TMP/smoke.archive.gz" 2>"$TMP/mongodump.log"
test -s "$TMP/smoke.archive.gz"
echo 'Mongo dump archive created.'
app_user=$(grep '^MONGO_APP_USERNAME=' "$TMP/demo.env" | cut -d= -f2)
app_password=$(grep '^MONGO_APP_PASSWORD=' "$TMP/demo.env" | cut -d= -f2)
if ! "${COMPOSE[@]}" exec -T mongodb \
  mongorestore --dryRun --uri="mongodb://${app_user}:${app_password}@localhost:27017/integration_gateway?authSource=integration_gateway&replicaSet=rs0" \
  --archive --gzip <"$TMP/smoke.archive.gz" >"$TMP/restore.log" 2>&1; then
  sed "s/$app_password/[redacted]/g" "$TMP/restore.log" >&2
  exit 1
fi
echo 'Mongo backup and restore dry run passed.'

echo 'Local demo smoke checks passed: health, admin login, caps, private allowlist rejection, SSE, SSRF rejection, public echo, Mongo backup/restore dry run.'
"${COMPOSE[@]}" ps
# shellcheck disable=SC2046
docker stats --no-stream --format '{{.Name}} {{.MemUsage}} {{.MemPerc}}' $("${COMPOSE[@]}" ps -q)
