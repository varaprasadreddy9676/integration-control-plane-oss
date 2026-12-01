#!/bin/sh
set -eu
if [ -r /run/icp-secrets/secrets.env ]; then
  set -a
  . /run/icp-secrets/secrets.env
  set +a
fi
MONGODB_AUTH_REQUIRED=${MONGODB_AUTH_REQUIRED:-false}
if [ "$MONGODB_AUTH_REQUIRED" = "true" ]; then
  export MONGO_INITDB_ROOT_USERNAME="$MONGO_ROOT_USERNAME"
  export MONGO_INITDB_ROOT_PASSWORD="$MONGO_ROOT_PASSWORD"
  key_file=/run/icp-secrets/mongodb-keyfile
  if [ ! -s "$key_file" ]; then
    umask 077
    openssl rand -base64 756 > "$key_file"
  fi
  chown mongodb:mongodb "$key_file"
  chmod 400 "$key_file"
fi
# Keep command arguments supplied by compose, while enforcing replica-set mode
# and network binding even when no command is present in the compose file.
if [ "$#" -eq 0 ]; then set -- mongod; fi
case " $* " in *" --replSet "*) ;; *) set -- "$@" --replSet rs0 ;; esac
case " $* " in *" --bind_ip_all "*) ;; *) set -- "$@" --bind_ip_all ;; esac
if [ "$MONGODB_AUTH_REQUIRED" = "true" ]; then
  case " $* " in *" --keyFile "*) ;; *) set -- "$@" --keyFile /run/icp-secrets/mongodb-keyfile ;; esac
fi

docker-entrypoint.sh "$@" &
mongod_pid=$!
mongo_shell() {
  if [ "$MONGODB_AUTH_REQUIRED" = "true" ]; then
    mongosh --quiet --host 127.0.0.1 --eval \
      "const admin=db.getSiblingDB('admin'); if (admin.auth(process.env.MONGO_ROOT_USERNAME,process.env.MONGO_ROOT_PASSWORD).ok !== 1) quit(1); $1"
  else
    mongosh --quiet --host 127.0.0.1 --eval "$1"
  fi
}

initialize_replica_set() {
  while true; do
    if mongo_shell 'db.adminCommand({ping:1}).ok' >/dev/null 2>&1; then
      if mongo_shell 'try { rs.status(); } catch (e) { if (e.code === 94 || e.codeName === "NotYetInitialized") { rs.initiate({_id:"rs0",members:[{_id:0,host:"mongodb:27017"}]}); } else { throw e; } }' >/dev/null; then
        echo "MongoDB replica set rs0 is initialized"
        return 0
      fi
    fi
    sleep 1
  done
}

initialize_replica_set &
init_pid=$!
stop_mongod() {
  trap - TERM INT
  kill -TERM "$mongod_pid" 2>/dev/null || true
  wait "$mongod_pid" || true
  kill "$init_pid" 2>/dev/null || true
  wait "$init_pid" 2>/dev/null || true
  exit 0
}
trap stop_mongod TERM INT

if wait "$mongod_pid"; then
  mongo_exit=0
else
  mongo_exit=$?
fi
kill "$init_pid" 2>/dev/null || true
wait "$init_pid" 2>/dev/null || true
exit "$mongo_exit"
