# Integration Gateway demo VM deployment

## Recommended: one-command install

Start with [`install.sh`](../../install.sh) and the [VPS install guide](../../docs/guides/VPS-INSTALL.md). The installer checks the host, resolves or waits for DNS, installs Docker and host hardening, configures HTTPS, waits for service health, and reports the first administrator credentials once. Use `sudo /opt/icp/deploy/demo/doctor.sh` for diagnostics. The manual procedure below remains for operators who need to understand or customize each step.

## Advanced manual deployment

This kit runs a disposable trial on one Ubuntu 22.04 or 24.04 VM. It is not a production design or an availability commitment. The supported host architectures are `arm64` and `amd64`; Docker builds the application images on the VM, so the app images match the host. MongoDB has a single authenticated `rs0` member, required by change streams and SSE, and has no host port. Only Caddy publishes 80/443. The installer enables ClickHouse at 3.5 GiB detected RAM and above; on smaller installs it explains that ClickHouse needs about 1 GiB extra and leaves it off. Use `--clickhouse` or `--no-clickhouse` to override that choice. Plain local `docker compose up -d` keeps ClickHouse off. MongoDB remains the source of truth, while the shipper and verified backfill maintain the searchable copy.

The demo service limits total about 3.02 GiB when ClickHouse is on: MongoDB 512 MiB, backend 544 MiB, stage runner 1,024 MiB, frontend 80 MiB, Caddy 96 MiB, ClickHouse 768 MiB, and ops-agent 64 MiB. ClickHouse caps server allocations at 307 MiB (about 40% of its container limit), mark cache at 64 MiB, and background merge/schedule pools at one thread. Builds run serially; Vite uses a 1.5 GiB heap cap with the configured 2 GiB swap during builds. This worktree was not run inside a 4 GiB VM, so the total limit budget is not a measured 4 GiB workload guarantee.

The repository currently has no public self-registration endpoint. Super-admin-created organizations and users are capped at 10 and 50. API JSON bodies are limited to 1 MiB. API rate limiting is enabled at 60 requests per minute and trusts the two proxy hops (Caddy and nginx) used by this deployment. Demo mode blocks private-network HTTP destinations and disables raw TCP/driver connectors and unrestricted `NODE_PROCESS` jobs. Error and execution logs expire after 7 days; event-audit records are retained by existing application policy. Demo data is not guaranteed to persist.

## Prepare the VM

### Provider firewall and VM size

Choose Ubuntu 22.04/24.04, 2–4 GB RAM, 1–2 vCPU, `arm64` or `amd64`, a public IPv4 address, and at least 10 GB free disk. Allow inbound TCP 22 from your admin IP and 80/443 as required by your audience in the provider firewall. The bootstrap installs and enables UFW, fail2ban, unattended upgrades, Docker Engine and the Compose plugin, then adds 2 GiB swap. A 2 GB VM can run the constrained stack but may swap during the first image build. Shared hosting and 1 GB plans cannot run this stack.

## Manual first boot (advanced)

1. Check that your chosen domain has an A record pointing at the VM. Set DNS to direct mode while bringing up TLS and SSE.
2. SSH in as an account with sudo, then run the bootstrap as root. `DEMO_GIT_REF` must identify a published branch, tag, or commit containing this kit. To deploy a different public repository, set `DEMO_REPO_URL` and `DEMO_GIT_REF` in the root shell before running:

   ```sh
   sudo -i
   export DEMO_REPO_URL=https://github.com/varaprasadreddy9676/integration-control-plane-oss.git
   export DEMO_GIT_REF=REPLACE_WITH_PUBLISHED_BRANCH
   export DEMO_DOMAIN=console.example.net
   curl -fsSL "https://raw.githubusercontent.com/varaprasadreddy9676/integration-control-plane-oss/$DEMO_GIT_REF/deploy/demo/bootstrap.sh" -o bootstrap.sh
   bash bootstrap.sh
   ```

   The script installs system packages, creates `/opt/icp`, generates random app/Mongo/API/ops-agent secrets and a first-use super-admin password, builds the images locally, starts the stack, waits for backend health, and bootstraps that administrator. With ClickHouse enabled it starts with Mongo reads, runs the schema setup/backfill/verifier, then switches reads only after verification succeeds. The ops-agent schedules nightly MongoDB backups by default; `--no-backups` leaves its schedule off. Read the first-use credentials as root from `/opt/icp/credentials-once.txt` (mode 600); protect that file and do not commit it.

3. Verify from a machine outside the VM:

   ```sh
   curl -fsS https://console.example.net/health
   curl -I https://console.example.net/
   ```

   The demo build enables the public landing page at `/`. Check that it shows **Replay sample delivery**, then use **Sign in** (or open `/login`) with the credentials from the root-only file. Change the generated password after first login. Realtime SSE is checked by `sudo /opt/icp/deploy/demo/healthcheck.sh`.

The installer also seeds a read-only `Northwind Demo` organization for one-click access. Its account is controlled by `DEMO_VIEWER_ENABLED` and `DEMO_VIEWER_EMAIL`; operators maintaining an existing VM can enable it with `DEMO_VIEWER_ENABLED=true` and `DEMO_VIEWER_EMAIL=demo@demo.icplane.com` in `/opt/icp/.env`, then run `sudo /opt/icp/deploy/demo/update.sh`. See the [demo viewer guide](../../docs/guides/demo-viewer.md) for capabilities and security behavior.

## Operations

- Status/logs: `cd /opt/icp && docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml ps` and `logs --tail=100 backend mongodb caddy`.
- Update: `sudo /opt/icp/deploy/demo/update.sh` fetches the configured branch or tag, builds backend/stage-runner/frontend serially on-host, starts the stage runner before the backend, then checks health and login/SSE when initial credentials still work. With one VM, this is a short restart, not a zero-downtime rolling deployment.
- Backups: ops-agent schedules `/opt/icp/deploy/demo/backup.sh` nightly and keeps seven days in `/opt/icp/backups`. `--no-backups` starts with the schedule off; Admin → Components can turn it on later. Optional S3-compatible upload: install/configure rclone as root, add `RCLONE_REMOTE=remote:bucket/prefix` to `/opt/icp/.env`, then run the backup script once to verify the destination. Protect rclone config and bucket credentials with root-only permissions.
- Components: **Admin → Components** is super-admin only. Its actions are audited in MongoDB. On plain local Compose, actions are off and the page shows manual commands.
- Restore: run `sudo /opt/icp/deploy/demo/restore.sh /opt/icp/backups/mongo-<timestamp>.archive.gz` and type `RESTORE`. Restore drops current Mongo documents before loading the archive.
- Reset: `sudo /opt/icp/deploy/demo/reset-demo.sh --yes` removes all non-super-admin users and documents/organizations from the demo database. Back up first if you need to preserve trial records. It retains active and inactive super-admin accounts.

## Move the demo to another provider

Create another Ubuntu VM, point an A record at it, expose only 22/80/443, then run the same bootstrap with the desired `DEMO_REPO_URL` and `DEMO_GIT_REF`. If you need to preserve data, copy a backup archive and the root-only `/opt/icp/.env`, Mongo keyfile, and `/opt/icp/credentials-once.txt` securely before bootstrap; preserve file ownership/modes and never commit these files. Restore the Mongo archive after the new stack starts. Without those original secrets, create a fresh deployment and use a fresh database backup; do not rotate the Mongo keyfile or encryption key on an existing database.

## Troubleshooting

- TLS pending: check public DNS, provider firewall, host firewall, and that ports 80/443 reach Caddy. Caddy needs outbound DNS and ACME access. Check `docker compose ... logs caddy`.
- Mongo unhealthy: check `docker compose ... logs mongodb`, confirm `/opt/icp/mongo-keyfile` is mode 400 and owned by uid/gid 999, and verify the data volume was initialized with the current credentials. Do not delete the volume as a diagnostic step.
- Backend unhealthy: inspect `logs backend mongodb stage-runner`; check available RAM/swap and free disk. First image builds can take time on ARM and 2 GB hosts.
- SSE disconnects: check Caddy and frontend logs, use direct DNS during diagnosis, and confirm no proxy timeout below the 15-second application heartbeat.
- Rebuild on another provider: use the steps above; local on-host builds support both arm64 and amd64.

## Limits

This is a single-node trial deployment with one MongoDB replica-set member, one application replica, local disk, and limited memory. It has no high availability, horizontal scaling, service-level objective, managed key storage, or production disaster-recovery guarantee. Trial data can be reset or lost; backups are best effort. Do not store sensitive, regulated, or business-critical data here. `NODE_PROCESS` scheduled scripts are disabled by default; enabling them with `ALLOW_NODE_PROCESS_JOBS=true` gives those scripts unrestricted access to the backend container and its network, so only opt in on a trusted private deployment. The same default is used by the public quickstart.

### Ops-agent security boundary

The demo-only ops-agent is the only application container with `/var/run/docker.sock`; it has no published port and joins a private network shared only with the backend. Its HTTP API accepts a fixed action list and fixed service names, validates a generated shared secret with constant-time comparison, limits request size/rate, and runs one action at a time. The backend calls it only from super-admin routes and records the actor, action, and result in `admin_audit`. A compromised backend could still invoke any allowlisted operation, including service restarts, update, backup, and demo-data reset. Docker socket access is effectively host-root access; the allowlist reduces the reachable operations but does not make socket access harmless. This design is for the public demo, not a general production control plane. The project provides compliance-ready controls and evidence tooling; it is not certified.
