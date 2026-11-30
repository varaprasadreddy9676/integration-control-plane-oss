# Demo deployment kit verification report

Date: 2026-11-30

## Verified locally

- `docker compose -f deploy/demo/docker-compose.demo.yml config --quiet` passed with throwaway interpolation values supplied for required credentials (including the disabled ClickHouse profile variable). The merged model publishes only Caddy's HTTP/HTTPS ports; MongoDB has no host port.
- ShellCheck 0.11.0 and `bash -n` passed for all demo shell scripts and the Mongo init script.
- `deploy/demo/smoke-local.sh` passed using an isolated Docker Compose project named `icpdemo`, `DEMO_DOMAIN=localhost`, and host ports 5780/5743. It built the app images on the local ARM64 Docker engine and then removed its containers, network, and volumes.
- The smoke flow verified backend `/health`, a generated super-admin login, the 10-organization limit, rejection of private-network allowlists, rejection of `169.254.169.254`, `127.0.0.1`, and `localhost`, a POST through the outbound HTTP client to `https://httpbin.org/post`, SSE ticket issuance and stream opening, plus a Mongo archive dump and restore dry run.
- Docker stats were captured in [MEMORY.md](MEMORY.md). The sample total was 276.43 MiB against 1,488 MiB of configured container limits. This was a brief ARM64 Mac smoke run, not a VM load test.
- `git diff --check` passed. No deployment secrets or `.env` files were added to the repository.

## Not verified without a VM or external account

- `bootstrap.sh` was not run as root on a fresh Ubuntu host. Docker installation, UFW, host iptables, swap, fail2ban, unattended-upgrades, `/opt/icp` ownership, systemd timer operation, and real-host Mongo keyfile permissions still need a first-host check.
- DNS for `demo.icplane.com`, Oracle VCN security rules, Oracle Always Free capacity, provider firewalls, ACME public certificates, the actual HTTPS domain, and Cloudflare proxy behavior were not exercised.
- Runtime was tested on an ARM64 Docker engine. Ubuntu ARM64 cloud behavior and an amd64 build were not independently exercised.
- The optional rclone/S3-compatible upload was not configured or tested.
- The smoke used the outbound HTTP client and a public echo endpoint; it did not create a persistent integration in a public demo tenant or exercise a provider-specific downstream system.
- This checkout does not publish or deploy the branch. The bootstrap instructions require the kit to exist on a published branch/tag first; this task did not push or contact any server/cloud account.

## Deployment status

Local kit work is complete. No real server or cloud account was accessed, no DNS was changed, and no repository push was performed. Treat the first VM deployment as unverified until its operator follows the verification steps in [DEPLOY.md](DEPLOY.md).
