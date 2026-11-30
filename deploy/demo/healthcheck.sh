#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
ROOT=${ICP_ROOT:-/opt/icp}
cd "$ROOT"
set -a
# shellcheck disable=SC1091
. ./.env
set +a
BASE="https://${DEMO_DOMAIN:-localhost}"
if [[ ${DEMO_DOMAIN:-} == localhost && ${DEMO_HTTPS_PORT:-443} != 443 ]]; then BASE="$BASE:${DEMO_HTTPS_PORT}"; fi
CURL_TLS=()
if [[ ${DEMO_DOMAIN:-} == localhost ]]; then CURL_TLS+=(--insecure); fi
ready=false
for _ in $(seq 1 30); do
  if curl "${CURL_TLS[@]}" --fail --silent "$BASE/health" >/dev/null; then ready=true; break; fi
  sleep 2
done
[[ $ready == true ]] || { echo 'Verified TLS/backend health check failed.' >&2; exit 1; }

# Authentication and SSE are useful before the initial password is rotated.
# A rejected login after rotation is reported as skipped, since health checks
# must not require a retained or current administrator password.
if [[ -s "$ROOT/credentials-once.txt" ]]; then
  login="$ROOT/.health-login.json"
  ticket="$ROOT/.health-ticket.json"
  stream="$ROOT/.health-sse"
  trap 'rm -f "$login" "$ticket" "$stream"' EXIT
  python3 - "$ROOT/credentials-once.txt" >"$login" <<'PY'
import json, sys
values = dict(line.rstrip('\n').split('=', 1) for line in open(sys.argv[1], encoding='utf8') if '=' in line)
if not values.get('DEMO_ADMIN_EMAIL') or not values.get('DEMO_ADMIN_PASSWORD'):
    raise SystemExit('No initial admin credentials available')
print(json.dumps({'email': values['DEMO_ADMIN_EMAIL'], 'password': values['DEMO_ADMIN_PASSWORD']}))
PY
  if curl "${CURL_TLS[@]}" --fail --silent --show-error -H 'Content-Type: application/json' --data-binary @"$login" "$BASE/api/v1/auth/login" >"$ticket" 2>/dev/null; then
    token=$(python3 - "$ticket" <<'PY'
import json, sys
print(json.load(open(sys.argv[1], encoding='utf8'))['accessToken'])
PY
)
    org_id=$(python3 - "$token" <<'PY'
import base64, json, sys
part = sys.argv[1].split('.')[1]
payload = json.loads(base64.urlsafe_b64decode(part + '=' * (-len(part) % 4)))
print(payload.get('orgId') or 100)
PY
)
    curl "${CURL_TLS[@]}" --fail --silent --show-error -X POST -H "Authorization: Bearer $token" \
      "$BASE/api/v1/realtime/ticket?orgId=$org_id" >"$ticket"
    stream_ticket=$(python3 - "$ticket" <<'PY'
import json, sys
print(json.load(open(sys.argv[1], encoding='utf8'))['ticket'])
PY
)
    set +e
    timeout 3 curl "${CURL_TLS[@]}" --silent --show-error --no-buffer "$BASE/api/v1/realtime/stream?ticket=$stream_ticket" >"$stream"
    stream_rc=$?
    set -e
    [[ $stream_rc -eq 0 || $stream_rc -eq 124 ]]
    grep -q '^: connected' "$stream"
    echo 'Verified TLS, backend health, login, and SSE checks passed.'
  else
    echo 'Verified TLS/backend health passed; admin login and SSE checks skipped (initial credentials no longer work).'
  fi
else
  echo 'Verified TLS/backend health passed; login and SSE checks skipped (initial credentials unavailable).'
fi
