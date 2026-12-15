<h1 align="center">Integration Control Plane</h1>

<p align="center">Every delivery, accounted for. Self-hosted webhooks, inbound APIs and scheduled jobs with traces, retries and replay.</p>

<p align="center">
  <a href="https://github.com/varaprasadreddy9676/integration-control-plane-oss/actions/workflows/ci.yml"><img src="https://github.com/varaprasadreddy9676/integration-control-plane-oss/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-blue.svg" alt="AGPL-3.0 license"></a>
  <a href="https://github.com/varaprasadreddy9676/integration-control-plane-oss/stargazers"><img src="https://img.shields.io/github/stars/varaprasadreddy9676/integration-control-plane-oss" alt="GitHub stars"></a>
  <a href="https://icplane.com"><img src="https://img.shields.io/badge/website-icplane.com-green" alt="Website"></a>
</p>

<p align="center"><img src="docs/assets/landing-v2-hero.png" alt="Integration Control Plane landing page delivery trace" width="1024"></p>

## Run it in 5 minutes

### Requirements

| Requirement | Laptop | VPS |
|---|---|---|
| Memory | 2 GB recommended | 2 GB minimum, 1 vCPU |
| Disk | 10 GB free | 10 GB free |
| OS | macOS, Linux, or Windows with Docker Desktop | Ubuntu 22.04/24.04 |

MongoDB must run as a replica set (a single-node replica set is enough). The Docker setup does this for you. The console and workers react to changes as they happen instead of checking on a timer, which needs MongoDB change streams; the backend refuses to start against a standalone MongoDB and says how to switch.

### Laptop

```bash
git clone https://github.com/varaprasadreddy9676/integration-control-plane-oss.git
cd integration-control-plane-oss
docker compose up -d
```

Open [http://localhost/setup](http://localhost/setup), finish the setup wizard, then open **Examples**, install **Simple Webhook**, and send its sample event. Confirm the delivery shows **Delivered** with HTTP 200. No `.env` file is needed.

ClickHouse (fast log search and analytics) starts with everything else and uses up to 1 GB. To run without it: `CLICKHOUSE_ENABLED=false docker compose up -d --scale clickhouse=0`.

### VPS

Choose a VPS with a public IPv4 address and ports 80 and 443 available. Paste this line into its provider web console or run it over SSH:

```bash
curl -fsSL https://raw.githubusercontent.com/varaprasadreddy9676/integration-control-plane-oss/main/install.sh | sudo bash
```

On servers with at least 3.5 GB RAM the installer also turns on ClickHouse for fast log search and analytics; on smaller servers it leaves it off and says so (`--clickhouse` / `--no-clickhouse` override). MongoDB stays the system of record either way. Add `--no-backups` to skip the nightly backup schedule.

The installer uses `<public-ip-with-dashes>.sslip.io` for HTTPS when no domain is supplied. For a pinned release, replace `main` in the script URL with a published tag or commit and add `--ref <tag-or-commit>` after `bash -s --`.

Use the HTTPS URL and one-time administrator credentials printed at the end of setup. Change the password after first sign-in, open **Examples**, install **Simple Webhook**, send the sample event, and confirm it shows **Delivered**. See the [VPS installation guide](docs/guides/VPS-INSTALL.md) and [Examples gallery guide](docs/guides/examples-gallery.md).

## What you get

| Area | Capabilities |
|---|---|
| Outbound | Webhook delivery, transformations, retries, dead-letter handling and replay |
| Inbound | Authenticated runtime endpoints, request policies and upstream proxying |
| Scheduled | Delayed and recurring deliveries, held deliveries and scheduled jobs |
| Observe | Execution traces, delivery logs, alerts, analytics and daily reports |
| Govern | Organization-scoped access, roles, audit events and integration history |
| Operate with AI | MCP server for permission-checked integration operations |

## Security

Implemented controls include AES-256-GCM encryption for stored credentials; HMAC-SHA256 signed webhooks with a 300-second replay window; SSRF protections that block private, loopback, link-local and metadata addresses and re-check redirects; an isolated pipeline stage runner with no network and a read-only filesystem; organization scoping; role-based access; audit logs; and SHA-256 hashed, revocable personal access tokens.

Controls are mapped to SOC 2, HIPAA, ISO/IEC 27001, GDPR, India DPDP and OWASP ASVS Level 2. Mapping does not represent formal accreditation, third-party attestation or regulatory sign-off. Review the [Trust and Security overview](docs/compliance/TRUST.md) and [control register](docs/compliance/controls.yaml) for implementation details and known gaps.

## Docs

- [Documentation index](docs/README.md)
- [First-run setup](docs/guides/first-run-setup.md)
- [VPS installation](docs/guides/VPS-INSTALL.md)
- [Getting started](docs/guides/GETTING-STARTED.md)
- [Docker deployment](docs/guides/DOCKER.md)
- [Moving to a new server](docs/guides/MOVING-TO-A-NEW-SERVER.md)
- [Deployment guide](docs/guides/DEPLOYMENT.md)
- [Instance settings](docs/guides/instance-settings.md)
- [Outbound delivery](frontend/src/features/landing/docs/outbound-delivery.md)
- [Inbound API proxy](frontend/src/features/landing/docs/inbound-proxy.md)
- [Scheduled automation](frontend/src/features/landing/docs/scheduled-automation.md)
- [Webhook security](docs/guides/WEBHOOK-SECURITY.md)
- [Role-based access control](docs/guides/RBAC-GUIDE.md)
- [HL7 MLLP adapter](docs/guides/HL7-MLLP.md)
- [Architecture overview](docs/architecture/ARCHITECTURE.md)
- [Repository map](docs/architecture/REPO_MAP.md)
- [Scheduled jobs](docs/architecture/SCHEDULED_JOBS.md)
- [Project comparison](docs/comparison.md)
- [Roadmap](docs/ROADMAP.md)
- [MCP server](frontend/src/features/landing/docs/mcp-server.md)
- [Benchmarks and methodology](docs/benchmarks/README.md)

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, tests and pull request guidance. For security issues, follow [SECURITY.md](SECURITY.md).

## License

Licensed under the [GNU Affero General Public License v3.0](LICENSE).

## Why this exists

Integration delivery, inbound request handling and scheduled data exchange often require separate services or custom code. This project brings those paths into a self-hosted control plane so teams can inspect runs, recover failures and manage integration access in one place.
