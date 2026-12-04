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

# Every relative bind mount ("- ./file:/path" or "- ../dir:/path") in the stack's compose files,
# resolved to an absolute path. Derived from the compose files so a new mount cannot be forgotten.
compose_bind_mounts() {
  local root=$1 file dir
  for file in "$root/docker-compose.yml" "$root/deploy/demo/docker-compose.demo.yml" "$root/docker-compose.clickhouse.yml"; do
    [[ -f $file ]] || continue
    dir=$(dirname "$file")
    sed -nE 's/^[[:space:]]+- (\.\.?\/[^:]+):.*/\1/p' "$file" | while read -r rel; do
      printf '%s\n' "$(cd "$dir" && cd "$(dirname "$rel")" && pwd)/$(basename "$rel")"
    done
  done
}

ensure_compose_mounts_readable() {
  local root=$1 path
  while read -r path; do ensure_container_readable "$path" || return 1; done < <(compose_bind_mounts "$root")
}
