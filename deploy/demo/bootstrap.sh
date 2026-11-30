#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

if [[ ${EUID} -ne 0 ]]; then echo 'Run this script as root.' >&2; exit 1; fi

APP_DIR=/opt/icp
REPO_URL=${DEMO_REPO_URL:-https://github.com/varaprasadreddy9676/integration-control-plane-oss.git}
GIT_REF=${DEMO_GIT_REF:-main}
DOMAIN=${DEMO_DOMAIN:-demo.icplane.com}
SECRETS_FILE="$APP_DIR/credentials-once.txt"
if [[ ! $DOMAIN =~ ^([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)*[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$ ]]; then echo 'DEMO_DOMAIN must be a valid DNS host name.' >&2; exit 2; fi

export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq ca-certificates curl gnupg git ufw fail2ban unattended-upgrades util-linux

if ! docker compose version >/dev/null 2>&1; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL "https://download.docker.com/linux/ubuntu/gpg" -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  # shellcheck disable=SC1091
  . /etc/os-release
  printf 'deb [arch=%s signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu %s stable\n' \
    "$(dpkg --print-architecture)" "$VERSION_CODENAME" >/etc/apt/sources.list.d/docker.list
  apt-get update -qq
  apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi
systemctl enable --now docker

if ! swapon --show=NAME --noheadings | grep -q '^/swapfile$'; then
  if [[ ! -s /swapfile ]]; then
    rm -f /swapfile
    fallocate -l 2G /swapfile 2>/dev/null || dd if=/dev/zero of=/swapfile bs=1M count=2048 status=none
    chmod 600 /swapfile
    mkswap /swapfile >/dev/null
  fi
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >>/etc/fstab
  swapon /swapfile || { swapoff /swapfile 2>/dev/null || true; rm -f /swapfile; dd if=/dev/zero of=/swapfile bs=1M count=2048 status=none; chmod 600 /swapfile; mkswap /swapfile >/dev/null; swapon /swapfile; }
fi
cat >/etc/sysctl.d/99-icp-demo.conf <<'EOF'
vm.swappiness=10
EOF
sysctl --system >/dev/null

ufw allow OpenSSH >/dev/null
ufw allow 80/tcp >/dev/null
ufw allow 443/tcp >/dev/null
ufw default deny incoming >/dev/null
ufw default allow outgoing >/dev/null
ufw --force enable >/dev/null

cat >/etc/fail2ban/jail.d/sshd.local <<'EOF'
[sshd]
enabled = true
backend = systemd
maxretry = 5
findtime = 10m
bantime = 1h
EOF
systemctl enable --now fail2ban
dpkg-reconfigure -f noninteractive unattended-upgrades >/dev/null

install -d -m 0750 "$APP_DIR"
if [[ ! -d "$APP_DIR/.git" ]]; then
  git clone --depth 1 --single-branch --branch "$GIT_REF" "$REPO_URL" "$APP_DIR"
else
  git -C "$APP_DIR" fetch --depth 1 origin "$GIT_REF"
  git -C "$APP_DIR" checkout -q -B demo-current FETCH_HEAD
fi
install -d -m 0700 "$APP_DIR/backups"
# The bootstrap runs with umask 077; the MongoDB container (a non-root user) must still read its init script.
chmod 0755 "$APP_DIR/deploy/demo/mongo-init"
chmod 0644 "$APP_DIR"/deploy/demo/mongo-init/*

if [[ ! -f "$APP_DIR/.env" ]]; then
  MONGO_ROOT_USERNAME="icp$(openssl rand -hex 5)"
  MONGO_ROOT_PASSWORD=$(openssl rand -hex 32)
  MONGO_APP_USERNAME="app$(openssl rand -hex 5)"
  MONGO_APP_PASSWORD=$(openssl rand -hex 32)
  JWT_SECRET=$(openssl rand -hex 48)
  GATEWAY_SECRET_KEY=$(openssl rand -hex 32)
  API_KEY=$(openssl rand -hex 32)
  DEMO_ADMIN_EMAIL=${DEMO_ADMIN_EMAIL:-demo-admin@icplane.com}
  ADMIN_PASSWORD=$(openssl rand -base64 30 | tr -d '/+=\n' | head -c 32)
  cat >"$APP_DIR/.env" <<EOF
DEMO_DOMAIN=$DOMAIN
DEMO_HTTP_PORT=80
DEMO_HTTPS_PORT=443
MONGO_ROOT_USERNAME=$MONGO_ROOT_USERNAME
MONGO_ROOT_PASSWORD=$MONGO_ROOT_PASSWORD
MONGO_APP_USERNAME=$MONGO_APP_USERNAME
MONGO_APP_PASSWORD=$MONGO_APP_PASSWORD
MONGO_KEYFILE_PATH=/opt/icp/mongo-keyfile
MONGODB_AUTH_REQUIRED=true
MONGODB_URI=mongodb://$MONGO_APP_USERNAME:$MONGO_APP_PASSWORD@mongodb:27017/integration_gateway?replicaSet=rs0&authSource=integration_gateway
JWT_SECRET=$JWT_SECRET
GATEWAY_SECRET_KEY=$GATEWAY_SECRET_KEY
API_KEY=$API_KEY
MONGODB_DATABASE=integration_gateway
API_KEY_ORG_IDS=100
CLICKHOUSE_PASSWORD=unused
DEMO_GIT_REF=$GIT_REF
EOF
  chmod 600 "$APP_DIR/.env"
  {
    printf 'DEMO_ADMIN_EMAIL=%s\n' "$DEMO_ADMIN_EMAIL"
    printf 'DEMO_ADMIN_PASSWORD=%s\n' "$ADMIN_PASSWORD"
    printf 'API_KEY=%s\n' "$API_KEY"
    printf 'JWT_SECRET=%s\n' "$JWT_SECRET"
    printf 'GATEWAY_SECRET_KEY=%s\n' "$GATEWAY_SECRET_KEY"
    printf 'MONGO_ROOT_USERNAME=%s\nMONGO_ROOT_PASSWORD=%s\n' "$MONGO_ROOT_USERNAME" "$MONGO_ROOT_PASSWORD"
    printf 'MONGO_APP_USERNAME=%s\nMONGO_APP_PASSWORD=%s\n' "$MONGO_APP_USERNAME" "$MONGO_APP_PASSWORD"
  } >"$SECRETS_FILE"
  chmod 600 "$SECRETS_FILE"
  chown root:root "$APP_DIR/.env" "$SECRETS_FILE"
  openssl rand -base64 756 | tr -d '\n' >"$APP_DIR/mongo-keyfile"
  chmod 400 "$APP_DIR/mongo-keyfile"
  chown 999:999 "$APP_DIR/mongo-keyfile"
elif [[ ! -s "$APP_DIR/mongo-keyfile" || ! -s "$SECRETS_FILE" ]]; then
  echo 'Existing install is missing credentials or Mongo keyfile; refusing to replace secrets.' >&2
  exit 1
fi
rm -f "$APP_DIR/ADMIN_PASSWORD"

cd "$APP_DIR"
docker compose --parallel 1 --env-file .env -f deploy/demo/docker-compose.demo.yml build
docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml up -d

ADMIN_EMAIL=$(sed -n 's/^DEMO_ADMIN_EMAIL=//p' "$SECRETS_FILE")
ADMIN_PASSWORD=$(sed -n 's/^DEMO_ADMIN_PASSWORD=//p' "$SECRETS_FILE")
printf '%s\n%s\n' "$ADMIN_EMAIL" "$ADMIN_PASSWORD" | \
  docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml exec -T backend node src/scripts/bootstrap-demo-admin.js
unset ADMIN_PASSWORD

install -m 0644 deploy/demo/systemd/icp-demo-backup.service /etc/systemd/system/icp-demo-backup.service
install -m 0644 deploy/demo/systemd/icp-demo-backup.timer /etc/systemd/system/icp-demo-backup.timer
systemctl daemon-reload
systemctl enable --now icp-demo-backup.timer

echo "Demo deployment started. Credentials are stored in $SECRETS_FILE (root-only); do not paste them into logs or tickets."
