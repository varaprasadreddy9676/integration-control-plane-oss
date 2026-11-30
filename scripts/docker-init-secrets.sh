#!/bin/sh
set -eu

secret_dir=/run/icp-secrets
secret_file="$secret_dir/secrets.env"
umask 077
mkdir -p "$secret_dir"
random_hex() { od -An -N "$1" -tx1 /dev/urandom | tr -d ' \n'; }
if [ ! -s "$secret_file" ]; then
  api_key=${API_KEY:-$(random_hex 32)}
  jwt_secret=${JWT_SECRET:-$(random_hex 48)}
  gateway_secret=${GATEWAY_SECRET_KEY:-$(random_hex 32)}
  clickhouse_password=${CLICKHOUSE_PASSWORD:-$(random_hex 24)}
  mongo_user=${MONGO_ROOT_USERNAME:-icpadmin}
  mongo_password=${MONGO_ROOT_PASSWORD:-$(random_hex 32)}
  mongo_uri=${MONGODB_URI:-}
  mongo_auth=${MONGODB_AUTH_REQUIRED:-}
  if [ -z "$mongo_auth" ]; then mongo_auth=false; fi
  if [ -z "$mongo_uri" ]; then
    if [ "$mongo_auth" = "true" ]; then
      mongo_uri="mongodb://$mongo_user:$mongo_password@mongodb:27017/admin?replicaSet=rs0&authSource=admin"
    else
      mongo_uri="mongodb://mongodb:27017/${MONGODB_DATABASE:-integration_gateway}?replicaSet=rs0"
    fi
  fi
  {
    printf 'API_KEY=%s\n' "$api_key"
    printf 'JWT_SECRET=%s\n' "$jwt_secret"
    printf 'GATEWAY_SECRET_KEY=%s\n' "$gateway_secret"
    printf 'CLICKHOUSE_PASSWORD=%s\n' "$clickhouse_password"
    printf 'MONGO_ROOT_USERNAME=%s\n' "$mongo_user"
    printf 'MONGO_ROOT_PASSWORD=%s\n' "$mongo_password"
    printf 'MONGODB_URI=%s\n' "$mongo_uri"
    printf 'MONGODB_AUTH_REQUIRED=%s\n' "$mongo_auth"
    printf 'MONGODB_DATABASE=%s\n' "${MONGODB_DATABASE:-integration_gateway}"
  } > "$secret_file"
  chmod 640 "$secret_file"
fi
chown 1001:1001 "$secret_file"
