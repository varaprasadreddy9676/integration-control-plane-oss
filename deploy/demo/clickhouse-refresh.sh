#!/usr/bin/env bash
# Sourced by update.sh. Brings a running ClickHouse in line with the revision just checked out:
# `up -d` recreates it when its compose settings changed (for example the memory limit), and a restart
# makes it reread clickhouse-server.xml, which Compose does not notice because it is a mounted file.
# Without this an install kept the limits it was first started with (the demo ran 13 hours on a
# 307 MiB cap that made every log copy fail after the fix had shipped).
refresh_clickhouse() {
  local compose=(${ICP_COMPOSE:-docker compose} --env-file .env -f deploy/demo/docker-compose.demo.yml)
  [[ ${DEMO_CLICKHOUSE_ENABLED:-false} == true ]] || return 0
  "${compose[@]}" up -d --no-deps clickhouse
  # Compare with the file the container really has: the CI deploy checks out the new revision before update.sh
  # looks, so comparing revisions saw no change and ClickHouse kept its old settings.
  if ! "${compose[@]}" exec -T clickhouse cat /etc/clickhouse-server/config.d/demo-limits.xml </dev/null 2>/dev/null \
    | cmp -s - deploy/demo/clickhouse-server.xml; then
    echo 'ClickHouse settings changed; restarting ClickHouse to apply them.'
    "${compose[@]}" restart clickhouse
  fi
}
