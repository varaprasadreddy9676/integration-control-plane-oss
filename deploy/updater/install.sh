#!/usr/bin/env bash
# One-time install of the host updater (run on the server with sudo).
#
#   sudo ./deploy/updater/install.sh \
#     --repo git@github.com:OWNER/REPO.git --branch main \
#     --app-dir /srv/icp --state-dir /srv/icp-updater \
#     --health-url http://127.0.0.1:3545/health --current <40-character commit now running> \
#     [--user deploy] [--container-gid 1001] [--restart-services "backend stage-runner"]
#
# What it sets up: a state folder shared with the backend container (request and status files),
# a read-only git deploy key, and systemd units: one starts the updater when the console asks,
# one checks for new versions daily. Safe to run again.
set -euo pipefail

REPO="" BRANCH="main" APP_DIR="" STATE_DIR="" HEALTH_URL="" CURRENT="" RUN_USER="${SUDO_USER:-}" CONTAINER_GID="1001" RESTART_SERVICES="backend stage-runner"

while [ $# -gt 0 ]; do
  case "$1" in
    --repo) REPO="$2"; shift 2 ;;
    --branch) BRANCH="$2"; shift 2 ;;
    --app-dir) APP_DIR="$2"; shift 2 ;;
    --state-dir) STATE_DIR="$2"; shift 2 ;;
    --health-url) HEALTH_URL="$2"; shift 2 ;;
    --current) CURRENT="$2"; shift 2 ;;
    --user) RUN_USER="$2"; shift 2 ;;
    --container-gid) CONTAINER_GID="$2"; shift 2 ;;
    --restart-services) RESTART_SERVICES="$2"; shift 2 ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

die() { echo "Error: $*" >&2; exit 1; }
[ "$(id -u)" -eq 0 ] || die "run with sudo"
[ -n "$REPO" ] && [ -n "$APP_DIR" ] && [ -n "$STATE_DIR" ] || die "--repo, --app-dir and --state-dir are required"
[[ "$CURRENT" =~ ^[0-9a-f]{40}$ ]] || die "--current must be the full 40-character commit that is running now"
if [ -z "$RUN_USER" ] || ! id "$RUN_USER" >/dev/null 2>&1; then die "--user is missing or does not exist"; fi
[ -d "$APP_DIR" ] || die "app folder not found: $APP_DIR"
for tool in git python3 docker ssh-keygen systemctl; do command -v "$tool" >/dev/null || die "$tool is not installed"; done
sudo -u "$RUN_USER" docker compose version >/dev/null 2>&1 || die "$RUN_USER cannot run docker compose (add it to the docker group)"

SCRIPT_SRC="$(cd "$(dirname "$0")" && pwd)/icp_updater.py"
[ -f "$SCRIPT_SRC" ] || die "icp_updater.py not found next to this script"

# State folder: owned by the updater user, group-writable by the container user so the console can leave requests.
install -d -o "$RUN_USER" -g "$CONTAINER_GID" -m 2770 "$STATE_DIR"
install -d -o "$RUN_USER" -m 755 "$STATE_DIR/bin"
install -o "$RUN_USER" -m 755 "$SCRIPT_SRC" "$STATE_DIR/bin/icp_updater.py"

CONF="$STATE_DIR/updater.conf"
cat > "$CONF" <<EOF
REPO_URL=$REPO
BRANCH=$BRANCH
APP_DIR=$APP_DIR
STATE_DIR=$STATE_DIR
HEALTH_URL=$HEALTH_URL
HEALTH_TIMEOUT=240
RESTART_SERVICES=$RESTART_SERVICES
EOF
chown "$RUN_USER" "$CONF"; chmod 640 "$CONF"

KEY="$STATE_DIR/deploy_key"
if [ ! -f "$KEY" ]; then
  sudo -u "$RUN_USER" ssh-keygen -q -t ed25519 -N "" -C "icp-updater@$(hostname)" -f "$KEY"
fi
chmod 600 "$KEY"

UNIT_DIR=/etc/systemd/system
cat > "$UNIT_DIR/icp-updater.service" <<EOF
[Unit]
Description=ICP updater (handles a request from the console)
After=docker.service

[Service]
Type=oneshot
User=$RUN_USER
ExecStart=/usr/bin/python3 $STATE_DIR/bin/icp_updater.py run --config $CONF
TimeoutStartSec=3600
EOF
cat > "$UNIT_DIR/icp-updater.path" <<EOF
[Unit]
Description=Start the ICP updater when the console leaves a request

[Path]
PathChanged=$STATE_DIR/request.txt
Unit=icp-updater.service

[Install]
WantedBy=multi-user.target
EOF
cat > "$UNIT_DIR/icp-updater-check.service" <<EOF
[Unit]
Description=ICP updater: look for a new version

[Service]
Type=oneshot
User=$RUN_USER
ExecStart=/usr/bin/python3 $STATE_DIR/bin/icp_updater.py check --config $CONF
EOF
cat > "$UNIT_DIR/icp-updater-check.timer" <<EOF
[Unit]
Description=ICP updater: daily check for a new version

[Timer]
OnCalendar=*-*-* 06:00:00
RandomizedDelaySec=600
Persistent=true

[Install]
WantedBy=timers.target
EOF

sudo -u "$RUN_USER" python3 "$STATE_DIR/bin/icp_updater.py" seed --config "$CONF" --sha "$CURRENT"
systemctl daemon-reload
systemctl enable --now icp-updater.path icp-updater-check.timer

echo
echo "Installed. Last steps:"
echo "1. Add this read-only deploy key to the repository on GitHub (Settings > Deploy keys, leave 'Allow write access' OFF):"
echo
cat "$KEY.pub"
echo
echo "2. Make the backend container see the state folder: set UPDATER_DIR=$STATE_DIR in the stack's .env and run: docker compose up -d"
echo "3. Open the console: Settings > Updates > Check for updates."
