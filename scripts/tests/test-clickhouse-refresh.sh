#!/usr/bin/env bash
# refresh_clickhouse: recreate when enabled, restart only when clickhouse-server.xml changed, do nothing when disabled.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
cd "$work"
git init -q . && git config user.email t@example.test && git config user.name t
mkdir -p deploy/demo && echo '<a>1</a>' > deploy/demo/clickhouse-server.xml && echo x > other.txt
git add -A && git commit -qm one && one=$(git rev-parse HEAD)
echo y > other.txt && git commit -qam two && two=$(git rev-parse HEAD)
echo '<a>2</a>' > deploy/demo/clickhouse-server.xml && git commit -qam three && three=$(git rev-parse HEAD)
calls="$work/calls"
fake_compose() { echo "$*" | sed 's/.*docker-compose.demo.yml //' >> "$calls"; }
export -f fake_compose
export ICP_COMPOSE=fake_compose
. "$ROOT/deploy/demo/clickhouse-refresh.sh"
check() { local want=$1; local got=""; [[ -f $calls ]] && got=$(tr "\n" ";" < "$calls"); [[ $got == "$want" ]] || { echo "expected '$want', got '$got'"; exit 1; }; rm -f "$calls"; }
DEMO_CLICKHOUSE_ENABLED=false refresh_clickhouse "$one" "$three"; check ''
DEMO_CLICKHOUSE_ENABLED=true refresh_clickhouse "$one" "$two" >/dev/null; check 'up -d --no-deps clickhouse;'
DEMO_CLICKHOUSE_ENABLED=true refresh_clickhouse "$two" "$three" >/dev/null; check 'up -d --no-deps clickhouse;restart clickhouse;'
DEMO_CLICKHOUSE_ENABLED=true refresh_clickhouse "$three" "$one" >/dev/null; check 'up -d --no-deps clickhouse;restart clickhouse;'
grep -q 'refresh_clickhouse "$applied" "$revision"' "$ROOT/deploy/demo/update.sh" || { echo 'update.sh does not refresh ClickHouse'; exit 1; }
echo 'clickhouse refresh test passed.'
