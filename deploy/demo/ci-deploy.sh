#!/usr/bin/env bash
# Forced command for the CI deploy key (installed as /usr/local/sbin/icp-ci-deploy).
# The key can only run: deploy <40-hex commit sha>. It checks out that exact commit, rebuilds,
# runs the health check, and rolls back to the previous commit if the new one is unhealthy.
set -Eeuo pipefail
umask 077
APP_DIR=/opt/icp
LOCK=/run/icp-ci-deploy.lock

if [[ ! ${SSH_ORIGINAL_COMMAND:-} =~ ^deploy\ ([0-9a-f]{40})$ ]]; then
  echo 'Only "deploy <40-character commit sha>" is allowed.' >&2
  exit 2
fi
sha=${BASH_REMATCH[1]}

exec 9>"$LOCK"
flock -w 1800 9 || { echo 'Another deploy is still running.' >&2; exit 3; }

cd "$APP_DIR"
previous=$(git rev-parse HEAD)
echo "Deploying $sha (currently $previous)"

deploy_ref() {
  git reset -q --hard
  git fetch -q --depth 1 origin "$1"
  git checkout -q -B demo-current FETCH_HEAD
  chmod 0755 deploy/demo/*.sh
  DEMO_GIT_REF="$1" bash deploy/demo/update.sh
  # Never report success for a commit that is not actually checked out.
  [[ $(git rev-parse HEAD) == "$1" ]] || { echo "Checked out $(git rev-parse HEAD), expected $1." >&2; return 1; }
}

if deploy_ref "$sha"; then
  echo "Deployed $sha and the health check passed."
  exit 0
fi

echo "Deploy of $sha failed; rolling back to $previous." >&2
if deploy_ref "$previous"; then
  echo "Rolled back to $previous (healthy)." >&2
else
  echo "Rollback to $previous also failed. Check the server." >&2
fi
exit 1
