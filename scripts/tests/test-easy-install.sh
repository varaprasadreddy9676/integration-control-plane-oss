#!/usr/bin/env bash
set -Eeuo pipefail
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
INSTALL="$ROOT/install.sh"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
export ICP_INSTALL_TEST=1 ICP_TEST_OS_ID=ubuntu ICP_TEST_OS_VERSION=24.04
export ICP_TEST_RAM_MB=2048 ICP_TEST_DISK_GB=20 ICP_TEST_ARCH=x86_64
export ICP_TEST_PUBLIC_IPV4=192.0.2.10 ICP_TEST_DNS_SLEEP=0
run_install() { bash "$INSTALL" "$@"; }
expect_fail() {
  local expected=$1; shift
  if output=$(run_install "$@" 2>&1); then echo "Expected failure containing: $expected" >&2; exit 1; fi
  grep -Fq "$expected" <<<"$output" || { echo "Missing message: $expected" >&2; echo "$output" >&2; exit 1; }
}

if ! output=$(run_install --domain demo.example --ref v1.2 --no-dns-wait); then echo "$output" >&2; exit 1; fi
grep -Fq 'Preflight OK for demo.example (v1.2).' <<<"$output"
for ram in 1946 3481; do
  output=$(ICP_TEST_RAM_MB=$ram run_install --domain localhost --no-dns-wait)
  grep -Fq 'ClickHouse left off:' <<<"$output"
done
for ram in 3686 8192; do
  output=$(ICP_TEST_RAM_MB=$ram run_install --domain localhost --no-dns-wait)
  grep -Fq 'ClickHouse enabled:' <<<"$output"
done
output=$(ICP_TEST_RAM_MB=1946 run_install --clickhouse --no-backups --domain localhost --no-dns-wait)
grep -Fq 'ClickHouse enabled' <<<"$output"
grep -Fq 'Nightly backups disabled by --no-backups.' <<<"$output"
output=$(ICP_TEST_RAM_MB=8192 run_install --no-clickhouse --domain localhost --no-dns-wait)
grep -Fq 'ClickHouse disabled by --no-clickhouse.' <<<"$output"
expect_fail 'unknown option' --nonsense
expect_fail 'pass --yes to confirm' --reset --domain localhost
(export ICP_TEST_RAM_MB=1024; expect_fail 'needs 2 GB' --domain localhost --no-dns-wait)
(export ICP_TEST_DISK_GB=5; expect_fail 'free at least 10 GB' --domain localhost --no-dns-wait)
(export ICP_TEST_PORTS_FREE=no ICP_TEST_PORT_PROCESS=nginx; expect_fail 'Port 80 is already in use by nginx' --domain localhost --no-dns-wait)

# A stub resolver returns a stale address once, then the expected server IP.
cat >"$tmp/resolver" <<'RESOLVER'
#!/usr/bin/env bash
count_file=${ICP_TEST_RESOLVER_COUNT:?}
count=0; [[ ! -f $count_file ]] || read -r count <"$count_file"
count=$((count + 1)); echo "$count" >"$count_file"
if (( count == 1 )); then echo 192.0.2.9; else echo 192.0.2.10; fi
RESOLVER
chmod +x "$tmp/resolver"
export ICP_TEST_DNS_RESOLVER="$tmp/resolver" ICP_TEST_RESOLVER_COUNT="$tmp/count"
output=$(run_install --domain demo.example)
[[ $(cat "$tmp/count") == 2 ]]
grep -Fq 'Waiting for DNS (1/90' <<<"$output"
grep -Fq 'Preflight OK for demo.example' <<<"$output"

# Generated non-admin secrets must never be emitted. The generated administrator
# password is intentionally printed once at the end for the operator.
export MONGO_ROOT_PASSWORD='mongo-root-sentinel-6a94f7' MONGO_APP_PASSWORD='mongo-app-sentinel-9c11'
export JWT_SECRET='jwt-sentinel-4c10' GATEWAY_SECRET_KEY='gateway-sentinel-8501' API_KEY='api-sentinel-88d0'
output=$(run_install --domain localhost --no-dns-wait)
for secret in "$MONGO_ROOT_PASSWORD" "$MONGO_APP_PASSWORD" "$JWT_SECRET" "$GATEWAY_SECRET_KEY" "$API_KEY"; do
  if grep -Fq "$secret" <<<"$output"; then echo "Installer output leaked generated secret: $secret" >&2; exit 1; fi
done

# The same clean preflight can be safely repeated; reset is rejected without its confirmation flag.
first=$(run_install --domain localhost --no-dns-wait)
second=$(run_install --domain localhost --no-dns-wait)
[[ $first == "$second" ]]
run_install --domain localhost --no-dns-wait --reset --yes >/dev/null

# Exercise the real healthy-install branch against a throwaway fixture. Stub
# only HTTPS, Docker, and the diagnostic so this does not touch host services.
mkdir -p "$tmp/bin" "$tmp/fixture/deploy/demo"
git -C "$tmp/fixture" init -q
git -C "$tmp/fixture" -c user.name=Fixture -c user.email=fixture@example.invalid commit --allow-empty -qm fixture
printf 'DEMO_ADMIN_EMAIL=fixture@example.invalid\nDEMO_ADMIN_PASSWORD=Admin-Sentinel-987!\nAPI_KEY=hidden-api\nJWT_SECRET=hidden-jwt\nGATEWAY_SECRET_KEY=hidden-gateway\nMONGO_ROOT_PASSWORD=hidden-root\nMONGO_APP_PASSWORD=hidden-app\n' >"$tmp/fixture/credentials-once.txt"
printf 'test=fixture\n' >"$tmp/fixture/.env"
touch "$tmp/fixture/deploy/demo/docker-compose.demo.yml"
cat >"$tmp/fixture/deploy/demo/doctor.sh" <<'DOCTOR'
#!/usr/bin/env bash
echo 'OK fixture diagnostics'
DOCTOR
cat >"$tmp/bin/curl" <<'CURL'
#!/usr/bin/env bash
echo '{"status":"healthy"}'
CURL
cat >"$tmp/bin/docker" <<'DOCKER'
#!/usr/bin/env bash
exit 0
DOCKER
chmod +x "$tmp/fixture/deploy/demo/doctor.sh" "$tmp/bin/curl" "$tmp/bin/docker"
export ICP_INSTALL_TEST=2 ICP_INSTALL_ROOT="$tmp/fixture" ICP_INSTALL_LOG="$tmp/install.log" PATH="$tmp/bin:$PATH"
first=$(run_install --domain console.example)
second=$(run_install --domain console.example)
grep -Fq 'A healthy install already exists' <<<"$first"
grep -Fq 'A healthy install already exists' <<<"$second"
grep -Fq 'Console: https://console.example' <<<"$first"
if grep -Fq 'Admin-Sentinel-987!' <<<"$first"; then exit 1; fi
for secret in hidden-api hidden-jwt hidden-gateway hidden-root hidden-app; do
  if grep -Fq "$secret" <<<"$first"; then echo "Installer output leaked $secret" >&2; exit 1; fi
done
mkdir -p "$tmp/fixture/deploy/demo"
printf 'fixture' >"$tmp/fixture/.env"
run_install --domain console.example --reset --yes >/dev/null
[[ ! -e $tmp/fixture ]]

umask 077
source "$ROOT/deploy/demo/container-readable.sh"
mkdir -p "$tmp/mount/sub"; printf x >"$tmp/mount/sub/init.sh"
ensure_container_readable "$tmp/mount"
python3 - "$tmp/mount" <<'PY'
import os, stat, sys
root=sys.argv[1]
for path, required in [(root, stat.S_IXOTH), (root+'/sub', stat.S_IXOTH), (root+'/sub/init.sh', stat.S_IROTH)]:
    assert os.stat(path).st_mode & required, f'{path} lacks the expected container read/traverse bit'
PY

echo 'easy-install shell tests passed: args, preflight, DNS wait, output, repeat, reset guard, and bind-mount modes.'
