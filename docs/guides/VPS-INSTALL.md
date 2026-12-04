# VPS installation

Get from a new server to a signed-in console with one command. This is a single-server trial setup, not a high-availability design.

## Choose a server

Any VPS provider is suitable if the plan includes a public IPv4 address and allows Docker. Shared hosting cannot run this stack. A 1 GB plan is too small; choose at least 2 GB RAM, 1 vCPU, and 10 GB free disk. Lower-cost plans commonly have less CPU, disk, or memory headroom, so compare those limits before ordering. Allow inbound TCP 22, 80, and 443 in the provider firewall.

Tested-on: RackNerd 4 GB KVM, Ubuntu 24.04 x86_64.

You can open the provider's web console on a phone, paste the command below, and finish the install without a laptop or editor.

## Install

Run as root from the provider console or over SSH:

```bash
curl -fsSL https://raw.githubusercontent.com/varaprasadreddy9676/integration-control-plane-oss/main/install.sh | sudo bash
```

The installer checks the operating system, architecture, memory, disk, ports, and outbound HTTPS. It configures a 2 GB swap file when one is not already active, plus the host firewall, fail2ban, unattended upgrades, and nightly backups. It prints progress, writes a root-only log to `/var/log/icp-install.log`, and prints the install commit.

At 3.5 GiB detected RAM or more, ClickHouse starts by default after its schema, backfill, and count/sample verification complete. The log screens then use the ClickHouse copy; MongoDB remains authoritative. Below 3.5 GiB the installer leaves it off and prints: “ClickHouse needs about 1 GB extra; enable it from Components after upsizing.” Override with `--clickhouse` or `--no-clickhouse`. The default keeps nightly backups on; use `--no-backups` for a disposable public demo.

If you do not pass `--domain`, the installer derives `<public-ip-with-dashes>.sslip.io` and Caddy requests a trusted HTTPS certificate. For a custom domain, pass `--domain example.net`; the installer prints the A record to create and waits up to 15 minutes for it to point to the server. `--no-dns-wait` skips that check. `--email you@example.net` supplies the optional ACME contact. Use `--ref <tag-or-commit>` to select an exact source revision; for a fully pinned install, use that same tag or commit in the raw script URL.

Examples:

```bash
curl -fsSL https://raw.githubusercontent.com/varaprasadreddy9676/integration-control-plane-oss/<tag-or-commit>/install.sh | sudo bash -s -- --ref <tag-or-commit>
curl -fsSL https://raw.githubusercontent.com/varaprasadreddy9676/integration-control-plane-oss/main/install.sh | sudo bash -s -- --domain console.example.net --email admin@example.net
curl -fsSL https://raw.githubusercontent.com/varaprasadreddy9676/integration-control-plane-oss/main/install.sh | sudo bash -s -- --no-backups
```

At completion, save the HTTPS URL and one-time administrator credentials. Sign in and change the generated password. The root-only copy remains at `/opt/icp/credentials-once.txt`; the password is never written to the install log. Optional SSH hardening tip: configure and test key-based login in a second session before disabling password login yourself.

## Run it again

Running the installer on a healthy instance checks health and reports the URL without rebuilding or replacing data. A failed attempt can be resumed with the same command. To rebuild from a selected ref, use `--update --ref <tag-or-commit>`. `--reset --yes` removes the install, including MongoDB data and generated secrets, then starts clean.

Run the diagnostic any time:

```bash
sudo /opt/icp/deploy/demo/doctor.sh
```

## Troubleshooting by what you see

| What you see | Fix | Then run |
|---|---|---|
| `Authentication failed` | Check the app-user init script and stored credentials. Only for disposable data, reinstall clean with `sudo bash install.sh --reset --yes`. | `sudo /opt/icp/deploy/demo/doctor.sh` |
| `stage runner critical` | Check available memory and swap; raise `DEMO_STAGE_MEMORY_MB` in `/opt/icp/.env`, then restart the stack. | `sudo /opt/icp/deploy/demo/doctor.sh` |
| `TLS pending` | Allow inbound 80/443 and outbound HTTPS; confirm the DNS A record points at this server. | `sudo /opt/icp/deploy/demo/doctor.sh` |
| Nothing on port 443 | Check Caddy status and stop the process that owns the port; allow TCP 443 in the provider firewall. | `sudo /opt/icp/deploy/demo/doctor.sh` |
| `DNS not ready` | Add the exact A record printed by the installer and wait for it to resolve; rerun with `--no-dns-wait` only if you are handling DNS yourself. | `sudo /opt/icp/deploy/demo/doctor.sh` |
| Password lost | Reset it through an authorized administrator; if none is available, preserve a backup and follow the account recovery procedure. The installer cannot reveal a rotated password. | `sudo /opt/icp/deploy/demo/doctor.sh` |
| `1 GB server` or “this needs 2 GB” | Resize to at least 2 GB RAM. Swap does not make a 1 GB machine large enough. | `sudo /opt/icp/deploy/demo/doctor.sh` |

Limits: one host and one MongoDB replica-set member; no availability commitment or external certification. The project is compliance-ready in the sense of providing configurable controls and evidence tooling; it is not certified.
