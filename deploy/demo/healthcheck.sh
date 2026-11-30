#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
ROOT=/opt/icp
cd "$ROOT"
set -a
# shellcheck disable=SC1091
. ./.env
set +a
BASE="https://${DEMO_DOMAIN:-demo.icplane.com}"
ready=false
for _ in $(seq 1 30); do
  if curl --fail --silent --insecure "$BASE/health" >/dev/null; then ready=true; break; fi
  sleep 2
done
[[ $ready == true ]] || { echo 'Backend health check did not become ready.' >&2; exit 1; }

creds="$ROOT/.health-creds"
login="$ROOT/.health-login.json"
ticket="$ROOT/.health-ticket.json"
trap 'rm -f "$creds" "$login" "$ticket" "$ROOT/.health-token" "$ROOT/.health-sse"' EXIT
printf '%s\n%s\n' "$(sed -n 's/^DEMO_ADMIN_EMAIL=//p' "$ROOT/credentials-once.txt")" "$(cat "$ROOT/ADMIN_PASSWORD")" >"$creds"
python3 - "$creds" >"$login" <<'PY'
import json, sys
email, password = open(sys.argv[1], encoding='utf8').read().splitlines()
print(json.dumps({'email': email, 'password': password}))
PY
curl --fail --silent --show-error --insecure -H 'Content-Type: application/json' --data-binary @"$login" "$BASE/api/v1/auth/login" >"$ticket"
python3 - "$ticket" >"$ROOT/.health-token" <<'PY'
import json, sys
print(json.load(open(sys.argv[1], encoding='utf8'))['accessToken'])
PY
token=$(cat "$ROOT/.health-token")
ticket_ready=false
for _ in $(seq 1 30); do
  if curl --fail --silent --insecure -X POST -H "Authorization: Bearer $token" \
    "$BASE/api/v1/realtime/ticket?orgId=100" >"$ticket"; then ticket_ready=true; break; fi
  sleep 1
done
[[ $ticket_ready == true ]] || { echo 'Realtime ticket endpoint did not become ready.' >&2; exit 1; }
stream_ticket=$(python3 - "$ticket" <<'PY'
import json, sys
print(json.load(open(sys.argv[1], encoding='utf8'))['ticket'])
PY
)
set +e
timeout 3 curl --silent --show-error --insecure --no-buffer "$BASE/api/v1/realtime/stream?ticket=$stream_ticket" >"$ROOT/.health-sse"
stream_rc=$?
set -e
[[ $stream_rc -eq 0 || $stream_rc -eq 124 ]]
grep -q '^: connected' "$ROOT/.health-sse"
echo 'Health, admin login, and SSE stream checks passed.'
