# Updates and restart from the console

Settings, Updates (super admins) shows the version that is running, whether a newer one exists, installs it, and can restart the gateway. You do not need SSH or a deploy script after the one-time setup below.

## How it works

1. The console never controls Docker. "Update now" only leaves a small request file in a shared folder.
2. A **host updater** (a systemd service running a stdlib-only Python script) wakes up when that file changes.
3. It pulls the new version from git, keeps a copy of the current files and images, installs the new files, runs `docker compose up -d --build`, and waits until every container is healthy (and the health address answers).
4. If the new version is not healthy in time, it restores the old files and images and starts them again. The console says "The update failed, so the previous version is running again".
5. Progress is written to `status.json` and `update.log` in the shared folder, and the screen shows it. The console does not poll: press **Refresh** to see progress (it also refreshes by itself when it reconnects after the restart).

`.env`, Docker volumes and your data are never touched by an update. A version is installed only if it is on the configured branch. Only one update runs at a time.

## One-time setup (on the server)

You need `git`, `python3`, Docker with the compose plugin, and a user that can run `docker` (the install user).

```bash
sudo ./deploy/updater/install.sh \
  --repo git@github.com:OWNER/REPO.git --branch main \
  --app-dir /srv/icp --state-dir /srv/icp-updater \
  --health-url http://127.0.0.1:3545/health \
  --current <the 40-character commit that is running now>
```

Then:

1. Add the **read-only deploy key** it prints to the repository on GitHub (Settings, Deploy keys; leave "Allow write access" off). For a public repository no key is needed.
2. Put `UPDATER_DIR=/srv/icp-updater` in the stack's `.env` and run `docker compose up -d`, so the backend can see the shared folder.
3. Open Settings, Updates and press "Check for updates".

The installer also adds a daily check at 06:00 so the screen can show "N new changes" without anyone pressing a button.

## Restart

"Restart the gateway" asks the same host updater to run `docker compose restart` (about a minute) and waits until everything is healthy again. It changes no files and no version, so there is nothing to roll back; if it does not become healthy the screen says so. Which services restart is `RESTART_SERVICES` in `updater.conf` (the installer sets `backend stage-runner`; leave it empty to restart the whole stack, databases included). On an install made before this option existed, add the line by hand.

## What an update does and does not do

- It restarts the backend and frontend (about a minute). Deliveries in flight finish through the normal shutdown path.
- It does not copy files that were deleted in the new version; stale files are harmless.
- The newest 3 copies of the previous files are kept in `<state-dir>/rollback`.
- The updater updates itself when a new version ships a newer `deploy/updater/icp_updater.py`.

## Troubleshooting

- **"Updates are not set up on this server"**: the backend cannot see `status.json`. Check `UPDATER_DIR` and that the installer ran.
- **"The updater stopped reporting"**: no heartbeat for 3 minutes. Look at `sudo systemctl status icp-updater` and `<state-dir>/update.log`.
- **Check fails with "git fetch failed"**: the deploy key is not added to the repository, or the server cannot reach GitHub.
- Run by hand: `python3 <state-dir>/bin/icp_updater.py check --config <state-dir>/updater.conf`.

## Disk space

After a successful update the updater clears the Docker build cache (`docker builder prune -f`), because each build leaves several gigabytes behind and a disk over 90% full makes the health check fail, which blocks further updates. Only the cache is removed: images, containers and volumes are not touched. On a host that shares Docker with other projects, their next build starts without a cache.
