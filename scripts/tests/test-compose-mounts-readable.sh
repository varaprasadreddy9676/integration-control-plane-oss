#!/usr/bin/env bash
# Reproduces the VPS install: a checkout made under umask 077 leaves repo files root-only,
# and non-root containers (Mongo, ClickHouse, Caddy) then cannot read their bind mounts.
set -Eeuo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
(umask 077 && git clone -q --no-hardlinks "$ROOT" "$tmp/repo")
# shellcheck source=deploy/demo/container-readable.sh
source "$ROOT/deploy/demo/container-readable.sh"
mounts=$(compose_bind_mounts "$tmp/repo")
count=$(grep -c . <<<"$mounts")
(( count >= 7 )) || { echo "Expected at least 7 bind mounts, found $count:"; echo "$mounts"; exit 1; }
grep -q 'clickhouse-server.xml$' <<<"$mounts" || { echo 'clickhouse-server.xml mount was not detected'; exit 1; }
ensure_compose_mounts_readable "$tmp/repo"
while read -r path; do
  if [[ -d $path ]]; then bad=$(find "$path" \( -type d ! -perm -005 \) -o \( -type f ! -perm -004 \)); [[ -z $bad ]] || { echo "Not container-readable: $bad"; exit 1; }
  else [[ $(( 8#$(stat -c %a "$path" 2>/dev/null || stat -f %Lp "$path") & 4 )) -ne 0 ]] || { echo "Not container-readable: $path"; exit 1; }; fi
done <<<"$mounts"
# Every path that checks out new code must repair the modes afterwards (the demo broke when only the installer did).
for script in deploy/demo/bootstrap.sh deploy/demo/update.sh; do
  grep -q "ensure_compose_mounts_readable" "$ROOT/$script" || { echo "$script checks out code but does not make bind mounts readable"; exit 1; }
done
echo "compose mount test passed: $count bind mounts readable after a umask 077 checkout."
