# Integration Gateway demo VM deployment

## Recommended: one-command install

Start with [`install.sh`](../../install.sh) and the [VPS install guide](../../docs/guides/VPS-INSTALL.md). The installer checks the host, resolves or waits for DNS, installs Docker and host hardening, configures HTTPS, waits for service health, and reports the first administrator credentials once. Use `sudo /opt/icp/deploy/demo/doctor.sh` for diagnostics. The manual procedure below remains for operators who need to understand or customize each step.

## Advanced manual deployment

This kit runs a disposable trial on one Ubuntu 22.04 or 24.04 VM. It is not a production design or an availability commitment. The supported host architectures are `arm64` and `amd64`; Docker builds the application images on the VM, so the app images match the host. ClickHouse is not started. MongoDB has a single authenticated `rs0` member, required by change streams and SSE, and has no host port. Only Caddy publishes 80/443. Default service limits target a 2 GB VM: MongoDB 512 MiB with a 256 MiB WiredTiger cache, backend 544 MiB, stage runner 256 MiB, frontend 80 MiB, and Caddy 96 MiB (about 1,488 MiB total). Builds run serially and Vite uses a 1.5 GiB heap cap with the configured 2 GiB swap available during builds. For a 12 GB VM, set `DEMO_MONGODB_MEMORY_LIMIT=768m`, `DEMO_MONGO_CACHE_GB=0.5`, `DEMO_BACKEND_MEMORY_LIMIT=1024m`, and `DEMO_STAGE_RUNNER_MEMORY_LIMIT=2048m` in `/opt/icp/.env` before starting; then restart the stack. This leaves memory for the host and backup activity.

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

   The script installs system packages, creates `/opt/icp`, generates random app/Mongo/API secrets and a first-use super-admin password, builds the images locally, starts the stack, waits for backend health, bootstraps that administrator, and enables the nightly backup timer. It seeds the shared `local_secrets` volume with the authenticated replica-set URI. Read the first-use credentials as root from `/opt/icp/credentials-once.txt` (mode 600); protect that file and do not commit it.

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
- Backups: systemd runs `/opt/icp/deploy/demo/backup.sh` nightly and keeps seven days in `/opt/icp/backups`. Optional S3-compatible upload: install/configure rclone as root, add `RCLONE_REMOTE=remote:bucket/prefix` to `/opt/icp/.env`, then run the backup script once to verify the destination. Protect rclone config and bucket credentials with root-only permissions.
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

This is a single-node trial deployment with one MongoDB replica-set member, one application replica, local disk, and limited memory. It has no high availability, horizontal scaling, service-level objective, managed key storage, or production disaster-recovery guarantee. Trial data can be reset or lost; backups are best effort. Do not store sensitive, regulated, or business-critical data here. `NODE_PROCESS` scheduled scripts are disabled by default; enabling them with `ALLOW_NODE_PROCESS_JOBS=true` gives those scripts unrestricted access to the backend container and its network, so only opt in on a trusted private deployment. The same default is used by the public quickstart. Do not store sensitive, regulated, or business-critical data here.
