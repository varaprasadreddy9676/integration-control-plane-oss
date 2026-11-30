# Integration Gateway demo VM deployment

This kit runs a disposable trial on one Ubuntu 22.04 or 24.04 VM. It is not a production design or an availability commitment. The supported host architectures are `arm64` and `amd64`; Docker builds the application images on the VM, so the app images match the host. ClickHouse is not started. MongoDB has a single authenticated `rs0` member, required by change streams and SSE, and has no host port. Only Caddy publishes 80/443. Default service limits target a 2 GB VM: MongoDB 512 MiB with a 256 MiB WiredTiger cache, backend 544 MiB, stage runner 256 MiB, frontend 80 MiB, and Caddy 96 MiB (about 1,488 MiB total). Builds run serially and Vite uses a 1.5 GiB heap cap with the configured 2 GiB swap available during builds. For a 12 GB VM, set `DEMO_MONGODB_MEMORY_LIMIT=768m`, `DEMO_MONGO_CACHE_GB=0.5`, `DEMO_BACKEND_MEMORY_LIMIT=1024m`, and `DEMO_STAGE_RUNNER_MEMORY_LIMIT=2048m` in `/opt/icp/.env` before starting; then restart the stack. This leaves memory for the host and backup activity.

The repository currently has no public self-registration endpoint. Super-admin-created organizations and users are capped at 10 and 50. API JSON bodies are limited to 1 MiB. API rate limiting is enabled at 60 requests per minute and trusts the two proxy hops (Caddy and nginx) used by this deployment. Demo mode blocks private-network HTTP destinations and disables raw TCP/driver connectors and unrestricted `NODE_PROCESS` jobs. Error and execution logs expire after 7 days; event-audit records are retained by existing application policy. Demo data is not guaranteed to persist.

## Prepare the VM

### Oracle Cloud Always Free

1. Create an Always Free eligible VM only: `VM.Standard.A1.Flex` with up to 2 OCPUs and 12 GB RAM under the Always Free monthly allowance. Oracle's `VM.Standard.E2.1.Micro` is also Always Free but has only 1 GB RAM and is too small for this stack. Always Free instances must be created in the tenancy's home region. Do not upgrade the account or select paid capacity. Choose Ubuntu 22.04/24.04, assign a public IPv4 address, and keep the boot volume within the Always Free allowance. See [Oracle Always Free resources](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm) for current limits.
2. If the Ampere shape reports “out of host capacity,” retry another availability domain when available, or retry later. Oracle describes this as a temporary shortage of Always Free shapes. Do not switch to a paid shape or upgrade the account to get past the error.
3. In the VCN subnet security list, add stateful ingress rules for TCP 22 from your admin IP, and TCP 80 and 443 from `0.0.0.0/0`. Keep all other inbound ports closed. Ubuntu UFW is separately configured by the bootstrap script.
4. Oracle's Ubuntu image may also use host `iptables`/netfilter rules. Check `sudo iptables -L INPUT --line-numbers -n` and `sudo ip6tables -L INPUT --line-numbers -n`. If an `icmp-host-prohibited` REJECT rule appears before an ACCEPT for TCP 80/443, insert each ACCEPT immediately before that REJECT (re-read its line number after the first insertion): `sudo iptables -I INPUT <REJECT_LINE> -p tcp --dport 80 -j ACCEPT`, then repeat for 443. Inspect `/etc/iptables/rules.v4`; remove only a conflicting reject line there if it restores the block on reboot, then persist verified rules with `sudo netfilter-persistent save` when installed. Do not flush unrelated rules. UFW also allows 22/80/443 and denies other inbound traffic.
5. An A1 VM is `arm64`. The application images are built natively on the VM; third-party Caddy and Mongo images are multi-architecture.

### Generic low-cost VPS

Choose a 2–4 GB Ubuntu 22.04/24.04 VPS, 1–2 vCPU, `arm64` or `amd64`, with a public IPv4 address and enough disk for the OS, Docker layers, MongoDB data, and backups. Allow inbound TCP 22 from your admin IP and 80/443 from the internet in the provider firewall. The bootstrap script installs and enables UFW, fail2ban, unattended upgrades, Docker Engine and the Compose plugin, then adds 2 GiB swap. A 2 GB VPS can run the constrained stack but may swap during the first image build.

## DNS and first boot

1. Add `A demo.icplane.com -> <VM public IPv4>`. If using Cloudflare, start with DNS-only (grey cloud); proxying can be enabled only after checking SSE and TLS behavior.
2. Wait for DNS to resolve to the VM. SSH in as an account with sudo, then run the bootstrap as root. `DEMO_GIT_REF` must identify a published branch or tag containing this kit. To deploy a different public fork, set `DEMO_REPO_URL` and `DEMO_GIT_REF` in the root shell before running:

   ```sh
   sudo -i
   export DEMO_REPO_URL=https://github.com/varaprasadreddy9676/integration-control-plane-oss.git
   export DEMO_GIT_REF=REPLACE_WITH_PUBLISHED_BRANCH
   export DEMO_DOMAIN=your-demo-domain.example
   curl -fsSL "https://raw.githubusercontent.com/varaprasadreddy9676/integration-control-plane-oss/$DEMO_GIT_REF/deploy/demo/bootstrap.sh" -o bootstrap.sh
   bash bootstrap.sh
   ```

   The script installs system packages, creates `/opt/icp`, generates random app/Mongo/API secrets and a first-use super-admin password, builds the images locally, starts the stack, bootstraps that administrator, and enables the nightly backup timer. It seeds the shared `local_secrets` volume with the generated authenticated replica-set URI, so the base zero-file initializer does not replace the demo app credentials. The generated administrator is retained as the first account; setup is complete when the wizard is opened. If using the base stack on a public IP without this bootstrap, the wizard requires the one-time setup code printed by the backend. Secrets are not printed to stdout. Read the first-use credentials as root from `/opt/icp/credentials-once.txt` (mode 600). Health checks test login/SSE only while the initial credentials still work; after password rotation they verify TLS and backend health and skip those checks. Keep them out of terminal recordings, shell history, support tickets, and git.

3. Verify from a machine outside the VM:

   ```sh
   curl -fsS https://demo.icplane.com/health
   curl -I https://demo.icplane.com/
   ```

   The demo build enables the public landing page at `/`. Check that it shows **Replay sample delivery**, then use **Sign in** (or open `/login`) with the credentials from the root-only file. Change the generated password after first login. Realtime SSE is checked by `sudo /opt/icp/deploy/demo/healthcheck.sh`.

## Operations

- Status/logs: `cd /opt/icp && docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml ps` and `logs --tail=100 backend mongodb caddy`.
- Update: `sudo /opt/icp/deploy/demo/update.sh` fetches the configured branch or tag, builds backend/stage-runner/frontend serially on-host, starts the stage runner before the backend, then checks health and login/SSE when initial credentials still work. With one VM, this is a short restart, not a zero-downtime rolling deployment.
- Backups: systemd runs `/opt/icp/deploy/demo/backup.sh` nightly and keeps seven days in `/opt/icp/backups`. Optional S3-compatible upload: install/configure rclone as root, add `RCLONE_REMOTE=remote:bucket/prefix` to `/opt/icp/.env`, then run the backup script once to verify the destination. Protect rclone config and bucket credentials with root-only permissions.
- Restore: run `sudo /opt/icp/deploy/demo/restore.sh /opt/icp/backups/mongo-<timestamp>.archive.gz` and type `RESTORE`. Restore drops current Mongo documents before loading the archive.
- Reset: `sudo /opt/icp/deploy/demo/reset-demo.sh --yes` removes all non-super-admin users and documents/organizations from the demo database. Back up first if you need to preserve trial records. It retains active and inactive super-admin accounts.

## Move the demo to another provider

Create another Ubuntu VM, point an A record at it, expose only 22/80/443, then run the same bootstrap with the desired `DEMO_REPO_URL` and `DEMO_GIT_REF`. If you need to preserve data, copy a backup archive and the root-only `/opt/icp/.env`, Mongo keyfile, and `/opt/icp/credentials-once.txt` securely before bootstrap; preserve file ownership/modes and never commit these files. Restore the Mongo archive after the new stack starts. Without those original secrets, create a fresh deployment and use a fresh database backup; do not rotate the Mongo keyfile or encryption key on an existing database.

## Troubleshooting

- TLS pending: check public DNS, provider firewall, VCN security list, host iptables, UFW, and that ports 80/443 reach Caddy. Caddy needs outbound DNS and ACME access. Check `docker compose ... logs caddy`.
- Mongo unhealthy: check `docker compose ... logs mongodb`, confirm `/opt/icp/mongo-keyfile` is mode 400 and owned by uid/gid 999, and verify the data volume was initialized with the current credentials. Do not delete the volume as a diagnostic step.
- Backend unhealthy: inspect `logs backend mongodb stage-runner`; check available RAM/swap and free disk. First image builds can take time on ARM and 2 GB hosts.
- SSE disconnects: check Caddy and frontend logs, ensure DNS-only Cloudflare mode during diagnosis, and confirm no proxy timeout below the 15-second application heartbeat.
- Oracle “out of capacity”: retry another availability domain/fault domain or later. Stay within Always Free shape/usage limits.
- Rebuild on another provider: use the steps above; local on-host builds support both arm64 and amd64.

## Limits

This is a single-node trial deployment with one MongoDB replica-set member, one application replica, local disk, and limited memory. It has no high availability, horizontal scaling, service-level objective, managed key storage, or production disaster-recovery guarantee. Trial data can be reset or lost; backups are best effort. Do not store sensitive, regulated, or business-critical data here. `NODE_PROCESS` scheduled scripts are disabled by default; enabling them with `ALLOW_NODE_PROCESS_JOBS=true` gives those scripts unrestricted access to the backend container and its network, so only opt in on a trusted private deployment. The same default is used by the public quickstart. Do not store sensitive, regulated, or business-critical data here.
