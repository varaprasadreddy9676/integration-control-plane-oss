# Read-only demo viewer

The public demo kit can offer a one-click **Explore the demo** sign-in. It opens a seeded `Northwind Demo` organization with outbound and inbound integrations, a scheduled job, a lookup mapping, and events queued through the normal HTTP-push worker. Delivery attempts, traces, and dead-letter records are written by the running application. All demo destinations use the built-in `demo.invalid` receiver; no customer or third-party endpoint is contacted.

## Enable on the demo VM

The demo kit installer enables this by default. To enable it manually on an existing VM, add these lines to `/opt/icp/.env` (use the public demo host as the email domain):

```dotenv
DEMO_VIEWER_ENABLED=true
DEMO_VIEWER_EMAIL=demo@demo.icplane.com
```

Then run the seed once and recreate the backend so Compose passes the configured email:

```sh
cd /opt/icp
docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml up -d --force-recreate backend
docker compose --env-file .env -f deploy/demo/docker-compose.demo.yml exec -T backend node src/scripts/seed-demo-org.js
```

The seed is safe to run on every deploy. It owns only the organization with code `demo-sample` and the configured viewer account. It refuses to change an existing account with a different role or organization. A default run creates sample records and queues traffic once; `--refresh-traffic` adds a fresh batch. Updates run the latter automatically when `DEMO_VIEWER_ENABLED=true`.

Use `--no-demo-viewer` with `install.sh` to disable the feature, or `--demo-viewer` to enable it. Plain laptop Compose leaves `DEMO_VIEWER_EMAIL` empty. The demo kit does not install a daily refresh timer; traffic refresh happens during updates or when an operator runs the script with `--refresh-traffic`.

## Access and security

The demo login endpoint is enabled only when `DEMO_VIEWER_EMAIL` is configured. It looks up that address server-side, ignores any email in the request, and issues a token only for an active `VIEWER` with an organization. A missing account returns 404; an inactive, non-viewer, or organization-less account is refused. The endpoint is rate limited to 20 requests per IP per minute and successful access is audited with method `demo`.

The viewer can browse organization-scoped integrations, dashboard metrics, delivery logs and traces, the DLQ, scheduled jobs, and lookup tables. It cannot create or edit integrations, execute jobs, retry or delete DLQ/log records, manage users or API keys, or change organization settings. Integration credentials remain masked. The existing credential reveal endpoint requires `SUPER_ADMIN`; API-key creation is denied to `VIEWER`. Do not configure `DEMO_VIEWER_EMAIL` to point to a privileged or non-viewer account.

The account is created with a random password that is never displayed. Do not set or distribute a password for it. To disable sign-in, clear `DEMO_VIEWER_EMAIL` (or set `DEMO_VIEWER_ENABLED=false` through the installer and update the stack).
