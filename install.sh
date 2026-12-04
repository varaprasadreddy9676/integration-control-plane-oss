#!/usr/bin/env bash
set -Eeuo pipefail
umask 077
APP_DIR=${ICP_INSTALL_ROOT:-/opt/icp}
LOG_FILE=${ICP_INSTALL_LOG:-/var/log/icp-install.log}
DOMAIN='' EMAIL='' REF=${ICP_INSTALL_REF:-main}
NO_DNS_WAIT=false RESET=false UPDATE=false YES=false VERBOSE=false FORCE=false
CLICKHOUSE_OVERRIDE='' NO_BACKUPS=false
DEMO_VIEWER_ENABLED=true
usage() { cat <<'EOF'
Usage: install.sh [options]
  --domain HOST       Use a domain that points to this server (default: IP.sslip.io)
  --email ADDRESS     ACME certificate contact email
  --ref REF           Git branch, tag, or commit to install (default: main)
  --no-dns-wait       Skip custom domain DNS validation
  --reset             Delete installed data and secrets (requires --yes)
  --update            Fetch REF and rebuild an existing install
  --demo-viewer       Enable one-click read-only demo login (default for this demo kit)
  --no-demo-viewer    Disable one-click read-only demo login
  --yes               Confirm destructive reset and suppress prompts
  --verbose           Stream installer details
  --force             Continue on an unsupported operating system
  --clickhouse        Enable ClickHouse even when RAM is below 3.5 GiB
  --no-clickhouse     Keep ClickHouse off even when RAM allows it
  --no-backups        Disable the nightly backup timer (demo installs only)
  --help              Show this help
EOF
}
fail() { echo "ERROR: $*" >&2; exit 1; }
while (($#)); do
  case $1 in
    --domain) (($# >= 2)) || fail '--domain needs a host name'; DOMAIN=$2; shift 2 ;;
    --email) (($# >= 2)) || fail '--email needs an address'; EMAIL=$2; shift 2 ;;
    --ref) (($# >= 2)) || fail '--ref needs a branch, tag, or commit'; REF=$2; shift 2 ;;
    --no-dns-wait) NO_DNS_WAIT=true; shift ;;
    --reset) RESET=true; shift ;;
    --update) UPDATE=true; shift ;;
    --demo-viewer) DEMO_VIEWER_ENABLED=true; shift ;;
    --no-demo-viewer) DEMO_VIEWER_ENABLED=false; shift ;;
    --yes) YES=true; shift ;;
    --verbose) VERBOSE=true; shift ;;
    --force) FORCE=true; shift ;;
    --clickhouse) CLICKHOUSE_OVERRIDE=true; shift ;;
    --no-clickhouse) CLICKHOUSE_OVERRIDE=false; shift ;;
    --no-backups) NO_BACKUPS=true; shift ;;
    --help|-h) usage; exit 0 ;;
    *) fail "unknown option: $1 (try --help)" ;;
  esac
done
[[ $RESET != true || $YES == true ]] || fail '--reset deletes data and secrets; pass --yes to confirm.'
[[ $RESET != true || $UPDATE != true ]] || fail 'Use either --reset or --update.'
[[ $DOMAIN == '' || $DOMAIN =~ ^([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)*[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$ ]] || fail '--domain must be a DNS host name.'
[[ $EMAIL == '' || $EMAIL =~ ^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$ ]] || fail '--email must be an email address.'
if [[ ${ICP_INSTALL_TEST:-0} == 0 ]]; then
  [[ $EUID -eq 0 ]] || fail 'Run as root: curl .../install.sh | sudo bash'
  install -d -m 0700 "$(dirname "$LOG_FILE")"; touch "$LOG_FILE"; chmod 0600 "$LOG_FILE"
fi
STARTED=$SECONDS
step() { printf '[%s/7] %s\n' "$1" "$2"; }
step 1 'Checking this server'
ARCH=${ICP_TEST_ARCH:-$(uname -m)}
[[ $ARCH == x86_64 || $ARCH == aarch64 || $ARCH == amd64 || $ARCH == arm64 ]] || fail "Unsupported CPU architecture $ARCH; use amd64 or arm64."
OS_ID=${ICP_TEST_OS_ID:-} OS_VERSION=${ICP_TEST_OS_VERSION:-}
if [[ -z $OS_ID && -r /etc/os-release ]]; then . /etc/os-release; OS_ID=${ID:-unknown}; OS_VERSION=${VERSION_ID:-unknown}; fi
if ! { [[ $OS_ID == ubuntu && ( $OS_VERSION == 22.04 || $OS_VERSION == 24.04 ) ]] || [[ $OS_ID == debian && $OS_VERSION == 12* ]]; }; then
  if [[ $FORCE == true ]]; then echo "Warning: $OS_ID $OS_VERSION is unsupported; continuing because --force was set."
  else fail "Supported systems: Ubuntu 22.04/24.04 or Debian 12 (found $OS_ID $OS_VERSION). Re-run with --force to continue anyway."; fi
fi
RAM_MB=${ICP_TEST_RAM_MB:-$(awk '/MemTotal:/ {print int($2/1024)}' /proc/meminfo 2>/dev/null || echo 0)}
(( RAM_MB >= 1900 )) || fail "This server has ${RAM_MB} MiB RAM. It is too small; this needs 2 GB."
if [[ -n $CLICKHOUSE_OVERRIDE ]]; then
  CLICKHOUSE_ENABLED=$CLICKHOUSE_OVERRIDE
elif (( RAM_MB >= 3584 )); then
  CLICKHOUSE_ENABLED=true
else
  CLICKHOUSE_ENABLED=false
fi
if [[ $CLICKHOUSE_OVERRIDE == true ]]; then
  echo "ClickHouse enabled by --clickhouse (detected ${RAM_MB} MiB RAM; the recommended minimum is 3.5 GiB)."
elif [[ $CLICKHOUSE_OVERRIDE == false ]]; then
  echo 'ClickHouse disabled by --no-clickhouse.'
elif [[ $CLICKHOUSE_ENABLED == true ]]; then
  echo "ClickHouse enabled: ${RAM_MB} MiB RAM detected (recommended minimum 3.5 GiB)."
else
  echo "ClickHouse left off: ${RAM_MB} MiB RAM detected. It needs about 1 GB extra; enable it from Components after upsizing."
fi
if [[ $NO_BACKUPS == true ]]; then echo 'Nightly backups disabled by --no-backups.'; else echo 'Nightly backups enabled.'; fi
echo 'A 2 GB swap file is configured if none is already active.'
DISK_GB=${ICP_TEST_DISK_GB:-$(df -Pk "${ICP_INSTALL_ROOT:-/opt}" 2>/dev/null | awk 'NR==2 {print int($4/1024/1024)}' || echo 0)}
(( DISK_GB >= 10 )) || fail "Only ${DISK_GB} GB disk is free; free at least 10 GB and rerun."
for port in 80 443; do
  if [[ ${ICP_TEST_PORTS_FREE:-yes} != yes ]]; then fail "Port $port is already in use by ${ICP_TEST_PORT_PROCESS:-a process}. Stop that service and rerun."; fi
  # An existing install of this app legitimately holds 80/443 (re-run, --update, --reset).
  if [[ ${ICP_INSTALL_TEST:-0} == 0 && ! -d $APP_DIR/.git ]] && command -v ss >/dev/null && ss -ltnp "sport = :$port" | tail -n +2 | grep -q .; then
    process=$(ss -ltnp "sport = :$port" | tail -n +2 | head -1 | sed -E 's/.*\(\("([^"]+)".*/\1/')
    fail "Port $port is in use by $process. Stop it and rerun."
  fi
done
if [[ ${ICP_INSTALL_TEST:-0} == 0 ]]; then
  curl -fsSI --connect-timeout 10 https://github.com/ >/dev/null || fail 'Outbound HTTPS to GitHub failed. Check this server network and retry.'
  if command -v docker >/dev/null && ! docker info >/dev/null 2>&1; then fail 'Docker is installed but blocked or not running. Check the Docker service.'; fi
fi
if [[ -z $DOMAIN ]]; then
  step 2 'Finding a public address and domain'
  PUBLIC_IP=${ICP_TEST_PUBLIC_IPV4:-$(curl -4fsS --connect-timeout 8 https://api.ipify.org 2>/dev/null || true)}
  [[ $PUBLIC_IP =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || fail 'Could not find this server public IPv4 address. Set --domain and retry.'
  DOMAIN=${PUBLIC_IP//./-}.sslip.io; echo "Using $DOMAIN for automatic HTTPS."
else
  step 2 'Checking custom-domain DNS'
  PUBLIC_IP=${ICP_TEST_PUBLIC_IPV4:-$(curl -4fsS --connect-timeout 8 https://api.ipify.org 2>/dev/null || true)}
  [[ $NO_DNS_WAIT == true ]] || [[ $PUBLIC_IP =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || fail 'Could not find public IPv4; use --no-dns-wait to skip DNS validation.'
  if [[ $NO_DNS_WAIT != true ]]; then
    echo "Add this DNS record if needed: A $DOMAIN $PUBLIC_IP"
    for attempt in $(seq 1 90); do
      if [[ -n ${ICP_TEST_DNS_RESOLVER:-} ]]; then resolved=$($ICP_TEST_DNS_RESOLVER "$DOMAIN" 2>/dev/null || true)
      else resolved=${ICP_TEST_DNS_IP:-$(getent ahostsv4 "$DOMAIN" 2>/dev/null | awk 'NR==1 {print $1}' || true)}; fi
      [[ $resolved == "$PUBLIC_IP" ]] && break
      (( attempt == 90 )) && fail "DNS for $DOMAIN did not point to $PUBLIC_IP within 15 minutes. Add the A record and rerun."
      echo "Waiting for DNS ($attempt/90; current: ${resolved:-not resolved})..."
      sleep "${ICP_TEST_DNS_SLEEP:-10}"
    done
  fi
fi
[[ ${ICP_INSTALL_TEST:-0} != 1 ]] || { echo "Preflight OK for $DOMAIN ($REF)."; exit 0; }
step 3 'Preparing packages, Docker, and host hardening'
export DEMO_DOMAIN=$DOMAIN DEMO_GIT_REF=$REF DEMO_REPO_URL=https://github.com/varaprasadreddy9676/integration-control-plane-oss.git DEMO_VIEWER_ENABLED
[[ -z $EMAIL ]] || export DEMO_ACME_EMAIL=$EMAIL
if [[ $RESET == true && -d $APP_DIR ]]; then
  if [[ -s $APP_DIR/.env && -f $APP_DIR/deploy/demo/docker-compose.demo.yml ]]; then
    docker compose --env-file "$APP_DIR/.env" -f "$APP_DIR/deploy/demo/docker-compose.demo.yml" down -v --remove-orphans >>"$LOG_FILE" 2>&1 || true
  fi
  rm -rf "$APP_DIR"
  if [[ ${ICP_INSTALL_TEST:-0} == 2 ]]; then echo 'Test fixture reset completed.'; exit 0; fi
fi
HEALTHY_NOOP=false
if [[ -d $APP_DIR/.git && $UPDATE != true && $RESET != true ]] && curl -kfsS --connect-timeout 5 "https://$DOMAIN/health" >/dev/null 2>&1; then HEALTHY_NOOP=true; fi
if [[ -n $CLICKHOUSE_OVERRIDE || $NO_BACKUPS == true ]]; then HEALTHY_NOOP=false; fi
if [[ $HEALTHY_NOOP != true ]]; then
  if [[ ! -d $APP_DIR/.git ]]; then git clone --depth 1 --no-single-branch "$DEMO_REPO_URL" "$APP_DIR" >>"$LOG_FILE" 2>&1; fi
  step 4 'Fetching the selected source revision'
  # GitHub only serves exact commits by their full 40-character id; short ids need a full fetch.
  if ! git -C "$APP_DIR" fetch --depth 1 origin "$REF" >>"$LOG_FILE" 2>&1; then
    git -C "$APP_DIR" fetch --unshallow origin >>"$LOG_FILE" 2>&1 || git -C "$APP_DIR" fetch origin >>"$LOG_FILE" 2>&1 || true
    git -C "$APP_DIR" fetch origin '+refs/heads/*:refs/remotes/origin/*' >>"$LOG_FILE" 2>&1 || true
    git -C "$APP_DIR" rev-parse -q --verify "${REF}^{commit}" >/dev/null 2>&1 || fail "Could not find '$REF' in the repository. Use a branch, a tag, or a full commit id."
    git -C "$APP_DIR" update-ref FETCH_HEAD "$(git -C "$APP_DIR" rev-parse "${REF}^{commit}")"
  fi
  git -C "$APP_DIR" checkout -q -B installer-current FETCH_HEAD
else
  step 4 'Keeping the installed source revision'
fi
if [[ $HEALTHY_NOOP == true ]]; then echo 'A healthy install already exists; keeping its data and secrets.'; fi
COMMIT=$(git -C "$APP_DIR" rev-parse HEAD); echo "Installing commit $COMMIT"
step 5 'Preparing configuration and secrets'
step 6 'Building and starting the console'
if [[ $HEALTHY_NOOP != true ]]; then
  if [[ $VERBOSE == true ]]; then
    if ! DEMO_SOURCE_READY=true DEMO_DOMAIN=$DOMAIN DEMO_GIT_REF=$REF DEMO_ADMIN_EMAIL=${DEMO_ADMIN_EMAIL:-admin@$DOMAIN} DEMO_CLICKHOUSE_ENABLED=$CLICKHOUSE_ENABLED DEMO_BACKUPS_ENABLED=$([[ $NO_BACKUPS == true ]] && echo false || echo true) bash "$APP_DIR/deploy/demo/bootstrap.sh" 2>&1 | tee -a "$LOG_FILE"; then
      echo 'Install failed. Recent installer output:' >&2; tail -n 40 "$LOG_FILE" >&2
      if [[ -x $APP_DIR/deploy/demo/doctor.sh ]]; then ICP_ROOT="$APP_DIR" "$APP_DIR/deploy/demo/doctor.sh" >&2 || true; fi
      echo "Full log: $LOG_FILE" >&2; exit 1
    fi
  elif ! DEMO_SOURCE_READY=true DEMO_DOMAIN=$DOMAIN DEMO_GIT_REF=$REF DEMO_ADMIN_EMAIL=${DEMO_ADMIN_EMAIL:-admin@$DOMAIN} DEMO_CLICKHOUSE_ENABLED=$CLICKHOUSE_ENABLED DEMO_BACKUPS_ENABLED=$([[ $NO_BACKUPS == true ]] && echo false || echo true) bash "$APP_DIR/deploy/demo/bootstrap.sh" >>"$LOG_FILE" 2>&1; then
    echo 'Install failed. Recent installer output:' >&2; tail -n 40 "$LOG_FILE" >&2
    if [[ -x $APP_DIR/deploy/demo/doctor.sh ]]; then ICP_ROOT="$APP_DIR" "$APP_DIR/deploy/demo/doctor.sh" >&2 || true; fi
    echo "Full log: $LOG_FILE" >&2; exit 1
  fi
fi
step 7 'Checking the installation and showing sign-in details'
if [[ ${ICP_INSTALL_TEST:-0} == 0 ]]; then
  # The first certificate can take a minute after the stack starts; wait for HTTPS before judging health.
  for _ in $(seq 1 30); do curl -fsS --connect-timeout 5 "https://$DOMAIN/health" >/dev/null 2>&1 && break; sleep 5; done
fi
if [[ -x $APP_DIR/deploy/demo/doctor.sh ]] && ! ICP_ROOT="$APP_DIR" "$APP_DIR/deploy/demo/doctor.sh"; then fail "Install health check needs attention. Full log: $LOG_FILE"; fi
ELAPSED=$((SECONDS - STARTED))
ADMIN_EMAIL=$(awk -F= '$1=="DEMO_ADMIN_EMAIL" {sub(/^[^=]*=/, ""); print; exit}' "$APP_DIR/credentials-once.txt")
ADMIN_PASSWORD=$(awk -F= '$1=="DEMO_ADMIN_PASSWORD" {sub(/^[^=]*=/, ""); print; exit}' "$APP_DIR/credentials-once.txt")
if [[ $HEALTHY_NOOP == true ]]; then
  printf '\nConsole: https://%s\nHealth: OK\nInitial credentials file: %s (root-only; password may have changed).\n' "$DOMAIN" "$APP_DIR/credentials-once.txt"
else
  printf '\nConsole: https://%s\nAdmin email: %s\nGenerated password: %s\nChange it after first sign-in.\n' "$DOMAIN" "$ADMIN_EMAIL" "$ADMIN_PASSWORD"
fi
echo "Install finished in ${ELAPSED}s. Credentials remain in $APP_DIR/credentials-once.txt (root-only)."
echo 'Optional hardening: set up and test key-based SSH login before changing password-login settings.'
