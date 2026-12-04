#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

if [[ ${EUID} -ne 0 ]]; then echo 'Run this script as root.' >&2; exit 1; fi

APP_DIR=/opt/icp
REPO_URL=${DEMO_REPO_URL:-https://github.com/varaprasadreddy9676/integration-control-plane-oss.git}
GIT_REF=${DEMO_GIT_REF:-main}
DOMAIN=${DEMO_DOMAIN:-localhost}
DEMO_VIEWER_ENABLED=${DEMO_VIEWER_ENABLED:-true}
if [[ $DEMO_VIEWER_ENABLED == true ]]; then
  DEMO_VIEWER_EMAIL=${DEMO_VIEWER_EMAIL:-demo@$DOMAIN}
else
  DEMO_VIEWER_EMAIL=''
fi
SECRETS_FILE="$APP_DIR/credentials-once.txt"
if [[ ! $DOMAIN =~ ^([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)*[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$ ]]; then echo 'DEMO_DOMAIN must be a valid DNS host name.' >&2; exit 2; fi

export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq ca-certificates curl gnupg git ufw fail2ban unattended-upgrades util-linux iproute2

if ! docker compose version >/dev/null 2>&1; then
  install -m 0755 -d /etc/apt/keyrings
  . /etc/os-release
  DOCKER_OS=${ID:-ubuntu}
  curl -fsSL "https://download.docker.com/linux/$DOCKER_OS/gpg" -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  printf 'deb [arch=%s signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/%s %s stable\n' \
    "$(dpkg --print-architecture)" "$DOCKER_OS" "$VERSION_CODENAME" >/etc/apt/sources.list.d/docker.list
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
if [[ ${DEMO_SOURCE_READY:-false} != true ]]; then
  if [[ ! -d "$APP_DIR/.git" ]]; then
    git clone --depth 1 --no-checkout "$REPO_URL" "$APP_DIR"
    git -C "$APP_DIR" fetch --depth 1 origin "$GIT_REF"
    git -C "$APP_DIR" checkout -q -B demo-current FETCH_HEAD
  else
    git -C "$APP_DIR" fetch --depth 1 origin "$GIT_REF"
    git -C "$APP_DIR" checkout -q -B demo-current FETCH_HEAD
  fi
fi
. "$APP_DIR/deploy/demo/container-readable.sh"
if [[ -n ${DEMO_ACME_EMAIL:-} ]]; then
  sed -i "1i\\{\n\\temail $DEMO_ACME_EMAIL\n\\}\n" "$APP_DIR/deploy/demo/Caddyfile"
fi
install -d -m 0700 "$APP_DIR/backups"
# These are all host paths mounted into containers by the demo compose file.
# Keep them readable for non-root container users even when umask is 077.
ensure_container_readable "$APP_DIR/deploy/demo/mongo-init"
ensure_container_readable "$APP_DIR/deploy/demo/Caddyfile"
for mounted_script in docker-init-secrets.sh docker-start-mongo.sh docker-mongo-healthcheck.sh docker-start-clickhouse.sh; do
  ensure_container_readable "$APP_DIR/scripts/$mounted_script"
done

if [[ ! -f "$APP_DIR/.env" ]]; then
  MONGO_ROOT_USERNAME="icp$(openssl rand -hex 5)"
  MONGO_ROOT_PASSWORD=$(openssl rand -hex 32)
  MONGO_APP_USERNAME="app$(openssl rand -hex 5)"
  MONGO_APP_PASSWORD=$(openssl rand -hex 32)
  JWT_SECRET=$(openssl rand -hex 48)
  GATEWAY_SECRET_KEY=$(openssl rand -hex 32)
  API_KEY=$(openssl rand -hex 32)
  OPS_AGENT_SECRET=$(openssl rand -hex 32)
  DEMO_ADMIN_EMAIL=${DEMO_ADMIN_EMAIL:-admin@example.invalid}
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
OPS_AGENT_SECRET=$OPS_AGENT_SECRET
MONGODB_DATABASE=integration_gateway
API_KEY_ORG_IDS=100
CLICKHOUSE_PASSWORD=unused
DEMO_CLICKHOUSE_ENABLED=${DEMO_CLICKHOUSE_ENABLED:-false}
DEMO_BACKUPS_ENABLED=${DEMO_BACKUPS_ENABLED:-true}
OPS_AGENT_ENABLED=${OPS_AGENT_ENABLED:-true}
COMPOSE_PROJECT_NAME=icp-demo
COMPOSE_PROFILES=ops-true$([[ ${DEMO_CLICKHOUSE_ENABLED:-false} == true ]] && echo ',clickhouse' || true)
DEMO_GIT_REF=$GIT_REF
DEMO_VIEWER_ENABLED=$DEMO_VIEWER_ENABLED
DEMO_VIEWER_EMAIL=$DEMO_VIEWER_EMAIL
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
# Installer flags are persisted so later Compose operations use the same choice.
DEMO_CLICKHOUSE_ENABLED=${DEMO_CLICKHOUSE_ENABLED:-$(sed -n 's/^DEMO_CLICKHOUSE_ENABLED=//p' "$APP_DIR/.env" | tail -1)}
DEMO_CLICKHOUSE_ENABLED=${DEMO_CLICKHOUSE_ENABLED:-false}
DEMO_BACKUPS_ENABLED=${DEMO_BACKUPS_ENABLED:-$(sed -n 's/^DEMO_BACKUPS_ENABLED=//p' "$APP_DIR/.env" | tail -1)}
DEMO_BACKUPS_ENABLED=${DEMO_BACKUPS_ENABLED:-true}
OPS_AGENT_ENABLED=${OPS_AGENT_ENABLED:-$(sed -n 's/^OPS_AGENT_ENABLED=//p' "$APP_DIR/.env" | tail -1)}
OPS_AGENT_ENABLED=${OPS_AGENT_ENABLED:-true}
for setting in DEMO_CLICKHOUSE_ENABLED DEMO_BACKUPS_ENABLED OPS_AGENT_ENABLED; do
  value=${!setting}
  if grep -q "^${setting}=" "$APP_DIR/.env"; then sed -i "s/^${setting}=.*/${setting}=$value/" "$APP_DIR/.env"
  else printf '%s=%s\n' "$setting" "$value" >>"$APP_DIR/.env"; fi
done
if ! grep -q '^OPS_AGENT_SECRET=.' "$APP_DIR/.env"; then printf 'OPS_AGENT_SECRET=%s\n' "$(openssl rand -hex 32)" >>"$APP_DIR/.env"; fi
if ! grep -q '^COMPOSE_PROJECT_NAME=' "$APP_DIR/.env"; then printf 'COMPOSE_PROJECT_NAME=icp-demo\n' >>"$APP_DIR/.env"; fi
value=ops-true
if [[ $DEMO_CLICKHOUSE_ENABLED == true ]]; then value=ops-true,clickhouse; fi
if grep -q '^COMPOSE_PROFILES=' "$APP_DIR/.env"; then sed -i "s/^COMPOSE_PROFILES=.*/COMPOSE_PROFILES=$value/" "$APP_DIR/.env"
else printf 'COMPOSE_PROFILES=%s\n' "$value" >>"$APP_DIR/.env"; fi
if grep -q '^DEMO_DOMAIN=' "$APP_DIR/.env"; then
  sed -i "s#^DEMO_DOMAIN=.*#DEMO_DOMAIN=$DOMAIN#" "$APP_DIR/.env"
else
  printf 'DEMO_DOMAIN=%s\n' "$DOMAIN" >>"$APP_DIR/.env"
fi
for key in DEMO_VIEWER_ENABLED DEMO_VIEWER_EMAIL; do
  value=${!key}
  if grep -q "^$key=" "$APP_DIR/.env"; then
    sed -i "s#^$key=.*#$key=$value#" "$APP_DIR/.env"
  else
    printf '%s=%s\n' "$key" "$value" >>"$APP_DIR/.env"
  fi
done
ensure_container_readable "$APP_DIR/mongo-keyfile"
chmod 0400 "$APP_DIR/mongo-keyfile"
rm -f "$APP_DIR/ADMIN_PASSWORD"

cd "$APP_DIR"
docker compose --parallel 1 --env-file .env -f deploy/demo/docker-compose.demo.yml build
docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml up -d

echo 'Waiting for backend health...'
backend_ready=false
for attempt in $(seq 1 84); do
  health=$(docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml ps --format json backend 2>/dev/null | \
    python3 -c 'import json,sys; rows=[json.loads(x) for x in sys.stdin if x.strip()]; print(rows[0].get("Health", "") if rows else "")' 2>/dev/null || true)
  if [[ $health == healthy ]]; then backend_ready=true; break; fi
  printf '  Backend status: %s (%s/84)\n' "${health:-starting}" "$attempt"
  sleep 5
done
if [[ $backend_ready != true ]]; then
  echo 'Backend did not become healthy within 7 minutes. Recent service logs:' >&2
  docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml logs --no-color --tail=40 mongodb backend stage-runner >&2 || true
  echo 'Likely cause: MongoDB credentials or stage-runner isolation did not initialize. Run: sudo /opt/icp/deploy/demo/doctor.sh' >&2
  exit 1
fi

if [[ $DEMO_CLICKHOUSE_ENABLED == true ]]; then
  echo 'Waiting for ClickHouse health...'
  clickhouse_ready=false
  for attempt in $(seq 1 60); do
    health=$(docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml ps --format json clickhouse 2>/dev/null | python3 -c 'import json,sys; rows=[json.loads(x) for x in sys.stdin if x.strip()]; print(rows[0].get("Health", "") if rows else "")' 2>/dev/null || true)
    if [[ $health == healthy ]]; then clickhouse_ready=true; break; fi
    printf '  ClickHouse status: %s (%s/60)\n' "${health:-starting}" "$attempt"
    sleep 5
  done
  [[ $clickhouse_ready == true ]] || { docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml logs --no-color --tail=40 clickhouse >&2 || true; echo 'ClickHouse did not become healthy; MongoDB log reads remain available.' >&2; exit 1; }
  echo 'Preparing ClickHouse log copy while reads remain on MongoDB...'
  docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml exec -T backend node scripts/clickhouse-backfill.js --rate 500
  docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml exec -T backend node scripts/clickhouse-verify.js --sample 50
  if ! grep -q '^LOGS_STORE=' .env; then printf 'LOGS_STORE=mongo\n' >>.env; fi
  sed -i 's/^LOGS_STORE=.*/LOGS_STORE=clickhouse/' .env
  docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml up -d --no-deps backend
  for attempt in $(seq 1 60); do
    health=$(docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml ps --format json backend 2>/dev/null | python3 -c 'import json,sys; rows=[json.loads(x) for x in sys.stdin if x.strip()]; print(rows[0].get("Health", "") if rows else "")' 2>/dev/null || true)
    [[ $health == healthy ]] && break
    sleep 2
  done
  [[ $health == healthy ]] || { echo 'Backend did not recover after enabling ClickHouse reads; set LOGS_STORE=mongo and restart backend.' >&2; exit 1; }
fi

ADMIN_EMAIL=$(sed -n 's/^DEMO_ADMIN_EMAIL=//p' "$SECRETS_FILE")
ADMIN_PASSWORD=$(sed -n 's/^DEMO_ADMIN_PASSWORD=//p' "$SECRETS_FILE")
printf '%s\n%s\n' "$ADMIN_EMAIL" "$ADMIN_PASSWORD" | \
  docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml exec -T backend node src/scripts/bootstrap-demo-admin.js || {
    echo 'Admin creation failed. Recent backend logs:' >&2
    docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml logs --no-color --tail=40 backend >&2 || true
    echo 'Likely cause: the database is unavailable. Run: sudo /opt/icp/deploy/demo/doctor.sh' >&2
    exit 1
  }
unset ADMIN_PASSWORD

if [[ $DEMO_VIEWER_ENABLED == true ]]; then
  docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml exec -T backend node src/scripts/seed-demo-org.js
fi


systemctl disable --now icp-demo-backup.timer 2>/dev/null || true
echo "Nightly backup schedule is managed by ops-agent: $DEMO_BACKUPS_ENABLED."

echo "Demo deployment started. Credentials are stored in $SECRETS_FILE (root-only); do not paste them into logs or tickets."
