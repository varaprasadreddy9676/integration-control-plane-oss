#!/usr/bin/env bash
# Make bind-mounted paths readable under a restrictive host umask. Directories
# are Mongo's /docker-entrypoint-initdb.d tree; files are Mongo's keyfile,
# Caddyfile, and the compose-mounted secret/Mongo/ClickHouse startup scripts.
ensure_container_readable() {
  local path=$1
  if [[ -d $path ]]; then
    chmod a+rx "$path"
    find "$path" -type d -exec chmod a+rx {} +
    find "$path" -type f -exec chmod a+r {} +
  elif [[ -f $path ]]; then
    chmod a+r "$path"
    chmod a+x "$(dirname "$path")"
  else
    echo "Container bind mount is missing: $path" >&2
    return 1
  fi
}
