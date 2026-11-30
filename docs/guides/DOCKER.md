# Docker Guide

This guide covers running Integration Gateway with Docker Compose.

## Stack

`docker-compose.yml` runs:

- `mongodb` (required)
- `backend` (Express API + workers)
- `frontend` (Nginx serving built React app)

`docker-compose.dev.yml` runs the same stack with hot reload for backend/frontend.

Both compose files that include MongoDB start it as the `rs0` single-node
replica set and wait for PRIMARY before dependent services start. The default
stack initializes this automatically on fresh and existing data volumes, so
realtime console updates and worker change streams need no manual setup. The
default MongoDB service is internal to Docker and does not publish a host port.

## Prerequisites

- Docker 20.10+
- Docker Compose v2 (`docker compose`)

## Production-Style Local Run

1. Start with no `.env` file. Compose creates random secrets in a named volume.
   For an advanced host-file workflow, run `./scripts/init-env.sh` once; it
   creates a private `.env` and never overwrites an existing file.

2. Start services.

```bash
docker compose up -d --build
```

3. Verify the services and finish first-run setup.

```bash
docker compose ps
curl http://localhost:3545/
curl http://localhost:3545/health
```

Open `http://localhost/integration-gateway/setup`, create the first
administrator and organization, then select an event source. The wizard may
request the one-time setup code from `docker compose logs backend`. The console
defaults to port 80 and the direct API to port 3545; set `HTTP_PORT` or
`API_PORT` to override them. MongoDB remains internal to Docker.

4. Open the app.

- Frontend: `http://localhost/integration-gateway/` (root `http://localhost` also works)
- API: `http://localhost:3545/api/v1`

Health semantics:
- `GET /` -> process liveness
- `GET /health` -> dependency readiness for MongoDB, enabled ClickHouse, the stage runner, workers, and queue lag; customer endpoint failures do not change its status
- `GET /health/delivery` -> authenticated, organization-scoped delivery summary for the console and MCP; always informational

Keep Docker and Kubernetes probes on `/health` so a partner outage does not restart a healthy gateway. Delivery failures and circuit states belong in the dashboard or MCP `gateway_health` response.

MongoDB authentication is off by default for the local stack. To enable it,
set `MONGODB_AUTH_REQUIRED=true` before first startup; compose generates and
persists a MongoDB keyfile with restrictive permissions and creates the root
credentials in the secrets volume. Back up that volume with the database data.

## Development Run (Hot Reload)

1. Prepare frontend env (optional).

```bash
cp frontend/.env.example frontend/.env
```

2. Start dev stack.

```bash
docker compose -f docker-compose.dev.yml up -d --build
```

3. Open dev URLs.

- Frontend (Vite): `http://localhost:5174`
- API: `http://localhost:3545/api/v1`
- Node inspect port: `localhost:9229`

## Common Commands

```bash
# Start/stop
docker compose up -d
docker compose down

# Logs
docker compose logs -f
docker compose logs -f backend
docker compose logs -f frontend

# Shell access
docker compose exec backend sh
docker compose exec mongodb mongosh integration_gateway

# Rebuild
docker compose build --no-cache
```

## MySQL Notes

MySQL is optional.

- For org-specific MySQL event sources, configure via Event Source settings/API.
- For a shared/global MySQL source, configure through runtime config/admin APIs or provide config file overrides only when needed.
- Backend enforces MySQL safety caps to prevent overload:
  - Shared pool: `connectionLimit` 1..20, `queueLimit` 0..200
  - Dedicated pool: `connectionLimit` 1..5, `queueLimit` 0..50
  - Source tuning: `pollIntervalMs` 1000..300000, `batchSize` 1..100, `dbTimeoutMs` 1000..120000

## Troubleshooting

- Port already in use:

```bash
lsof -nP -iTCP:3545 -sTCP:LISTEN
lsof -nP -iTCP:80 -sTCP:LISTEN
```

- Backend cannot reach MongoDB:
  - Confirm `MONGODB_URI` uses `mongodb` hostname inside Docker network.
  - Check `docker compose logs mongodb`.

- Frontend cannot call API:
  - Confirm backend is healthy on `http://localhost:3545/health`.
  - Confirm frontend is up and `VITE_API_BASE_URL` points to `http://localhost:3545/api/v1`.
