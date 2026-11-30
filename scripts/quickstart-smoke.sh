#!/usr/bin/env bash
set -Eeuo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
PROJECT=${ICP_QUICKSTART_PROJECT:-icpeasy2}
API_PORT=${ICP_QUICKSTART_API_PORT:-6720}
WEB_PORT=${ICP_QUICKSTART_WEB_PORT:-6721}
BASE="http://127.0.0.1:$API_PORT"
COMPOSE=(docker compose -p "$PROJECT")
if docker ps -aq --filter "label=com.docker.compose.project=$PROJECT" | grep -q . || docker volume ls -q --filter "label=com.docker.compose.project=$PROJECT" | grep -q .; then
  echo "Refusing existing compose project $PROJECT." >&2; exit 1
fi
tmp=$(mktemp -d); trap 'exit_code=$?; if ((exit_code)); then "${COMPOSE[@]}" logs --tail=80 2>&1 | sed -E "s/(First-run setup code \(one-time\): )[A-Za-z0-9_-]+/\1[redacted]/g" >&2 || true; fi; "${COMPOSE[@]}" down -v --remove-orphans >/dev/null 2>&1 || true; rm -rf "$tmp"; exit "$exit_code"' EXIT
cd "$ROOT"
[[ ! -e .env ]] || { echo 'Quickstart smoke requires a fresh checkout without .env.' >&2; exit 1; }
export API_PORT HTTP_PORT=$WEB_PORT
"${COMPOSE[@]}" up -d --build
ready=false
for _ in $(seq 1 90); do
  if curl -fsS "$BASE/health" >"$tmp/health.json" 2>/dev/null; then ready=true; break; fi
  sleep 2
done
[[ $ready == true ]] || { echo 'Quickstart backend did not become healthy.' >&2; exit 1; }
curl -fsS "$BASE/api/v1/setup/status" >"$tmp/status.json"
python3 - "$tmp/status.json" <<'PY'
import json,sys
assert json.load(open(sys.argv[1]))['needsSetup']
PY
SETUP_CODE=''
if python3 - "$tmp/status.json" <<'PY'
import json,sys
raise SystemExit(0 if json.load(open(sys.argv[1])).get('requiresSetupCode') else 1)
PY
then
  "${COMPOSE[@]}" logs backend >"$tmp/backend.log"
  SETUP_CODE=$(sed -nE 's/.*First-run setup code \(one-time\): ([A-Za-z0-9_-]+).*/\1/p' "$tmp/backend.log" | tail -n 1)
  [[ -n $SETUP_CODE ]] || { echo 'The first-run setup code was not found in backend logs.' >&2; exit 1; }
fi
SETUP_CODE="$SETUP_CODE" python3 - "$tmp/admin.json" <<'PY'
import json,sys
import os
payload={'name':'Quickstart Admin','email':'quickstart@example.invalid','password':'Quickstart-Test-Password-42!'}
if os.environ.get('SETUP_CODE'): payload['setupCode']=os.environ['SETUP_CODE']
json.dump(payload,open(sys.argv[1],'w'))
PY
curl -fsS -H 'Content-Type: application/json' --data-binary @"$tmp/admin.json" "$BASE/api/v1/setup/admin" >"$tmp/auth.json"
TOKEN=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["accessToken"])' "$tmp/auth.json")
python3 - "$tmp/org.json" <<'PY'
import json,sys
json.dump({'name':'Quickstart Example Organization'},open(sys.argv[1],'w'))
PY
curl -fsS -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' --data-binary @"$tmp/org.json" "$BASE/api/v1/setup/organization" >"$tmp/organization.json"
ORG=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["org"]["orgId"])' "$tmp/organization.json")
curl -fsS -X POST -H "Authorization: Bearer $TOKEN" "${BASE}/api/v1/examples/simple-webhook/install?orgId=$ORG" >"$tmp/installed.json"
INTEGRATION=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["integration"]["id"])' "$tmp/installed.json")
printf '{"integrationId":"%s"}\n' "$INTEGRATION" >"$tmp/run.json"
curl -fsS -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" --data-binary @"$tmp/run.json" "${BASE}/api/v1/examples/simple-webhook/run?orgId=$ORG" >"$tmp/delivery.json"
python3 - "$tmp/delivery.json" <<'PY'
import json,sys
result=json.load(open(sys.argv[1]))
assert result.get('status') == 'SUCCESS', result
PY
python3 - "$tmp/health.json" <<'PY'
import json,sys
health=json.load(open(sys.argv[1]))
assert health.get('status') not in ('critical','warning'), health
assert all(check.get('status') != 'critical' for check in health.get('checks',{}).values() if isinstance(check,dict)), health
PY
echo "Quickstart smoke passed: setup wizard API, organization, sample delivery SUCCESS, and /health ($BASE; web http://localhost:$WEB_PORT)."
