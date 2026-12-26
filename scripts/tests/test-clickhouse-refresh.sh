#!/usr/bin/env bash
# refresh_clickhouse: recreate when enabled, restart only when the running ClickHouse has other settings than the
# checked-out clickhouse-server.xml, do nothing when disabled.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
cd "$work"
mkdir -p deploy/demo && echo '<a>1</a>' > deploy/demo/clickhouse-server.xml
calls="$work/calls"; running="$work/running.xml"
fake_compose() {
  local command; command=$(echo "$*" | sed 's/.*docker-compose.demo.yml //')
  if [[ $command == exec* ]]; then cat "$running"; else echo "$command" >> "$calls"; fi
}
export ICP_COMPOSE=fake_compose
. "$ROOT/deploy/demo/clickhouse-refresh.sh"
check() { local want=$1; local got=""; [[ -f $calls ]] && got=$(tr "\n" ";" < "$calls"); [[ $got == "$want" ]] || { echo "expected '$want', got '$got'"; exit 1; }; rm -f "$calls"; }
echo '<a>0</a>' > "$running"
DEMO_CLICKHOUSE_ENABLED=false refresh_clickhouse; check ''
DEMO_CLICKHOUSE_ENABLED=true refresh_clickhouse >/dev/null; check 'up -d --no-deps clickhouse;restart clickhouse;'
cp deploy/demo/clickhouse-server.xml "$running"
DEMO_CLICKHOUSE_ENABLED=true refresh_clickhouse >/dev/null; check 'up -d --no-deps clickhouse;'
grep -q '^  refresh_clickhouse$' "$ROOT/deploy/demo/update.sh" || { echo 'update.sh does not refresh ClickHouse'; exit 1; }
echo 'clickhouse refresh test passed.'
