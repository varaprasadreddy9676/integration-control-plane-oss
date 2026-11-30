# Default Docker replica set review — 2026-11-30

## Result

The default and development Compose MongoDB services now start `mongod` with
`--replSet rs0 --bind_ip_all`. The Mongo start script preserves supplied
arguments, initiates `{_id:"rs0", members:[{_id:0, host:"mongodb:27017"}]}`
when needed, and keeps initiation outside the foreground `mongod` wait. The
healthcheck succeeds only when `db.hello().isWritablePrimary` is true. Backend
and stage-runner wait for healthy MongoDB. Production Compose does not define a
MongoDB service and was left unchanged.

Fresh installs default to MongoDB auth off. Generated URIs use
`directConnection=true`, which was exercised through the repository's MongoDB
4.17.2 backend driver. Setting `MONGODB_AUTH_REQUIRED=true` before first
startup enables root credentials and a replica-set keyfile in the persisted
secrets volume.

## Existing standalone volume upgrade

The pre-change compose file and start script from `HEAD^` were copied into a
temporary directory and started with project `isolated-replica-set-project` and
`MONGODB_AUTH_REQUIRED=false`. A synthetic record was inserted before changing
to the current compose definition:

```text
{ _id: 'standalone_upgrade_marker', proof: 'preserved' }
```

The current compose definition reused `isolated-replica-set-project_mongodb_data` and
`isolated-replica-set-project_mongodb_config`. The resulting read-back was:

```json
{
  "primary": true,
  "member": "PRIMARY",
  "marker": {
    "_id": "standalone_upgrade_marker",
    "proof": "preserved"
  }
}
```

`docker compose ps` reported the MongoDB and backend services healthy. The
backend `/health` response reported MongoDB and stage-runner healthy.

## Fresh default mode, restart, and crash recovery

The live run used only the `isolated-replica-set-project` Compose project, with a temporary port
override mapping backend `127.0.0.1:6243` and frontend `127.0.0.1:6280`. MongoDB
was not published to a host port. After removing only that project's
throwaway volumes, the fresh startup was:

```sh
docker compose -p isolated-replica-set-project -f docker-compose.yml \
  -f /tmp/isolated-replica-set-project-ports.yml up -d --build
```

Fresh-mode read-back:

```text
{ primary: true, member: 'PRIMARY' }
auth=false directConnection=true
```

`scripts/tests/realtime-compose-smoke.js` used a synthetic first administrator
and organization, then requested a ticket and opened the SSE stream. It prints
only statuses and does not print the setup code, credentials, or ticket:

```json
{"result":"pass","adminAuthentication":201,"organization":201,"organizationId":1,"ticket":200,"stream":200,"sseOpened":true}
```

After `docker compose restart`, the repeat login, ticket, and SSE check passed:

```json
{"result":"pass","adminAuthentication":200,"organization":null,"organizationId":1,"ticket":200,"stream":200,"sseOpened":true}
```

`docker kill --signal=KILL isolated-replica-set-project-mongodb-1` exits the container with
137; Docker treats that CLI action as a manual stop and suppresses its restart
policy until `docker start isolated-replica-set-project-mongodb-1`. After that start, MongoDB
returned to PRIMARY, the backend returned healthy, and the same ticket/SSE
check passed. A separate process-crash check killed `mongod` with SIGKILL from
inside the container; the wrapper exited, the Compose restart policy restarted
the MongoDB container (restart count 1), and the backend reconnected:

```text
mongod process SIGKILL; container restarts=1 mongo=healthy backend=healthy
{"primary":true,"member":"PRIMARY"}
{"result":"pass","adminAuthentication":200,"organization":null,"organizationId":1,"ticket":200,"stream":200,"sseOpened":true}
```

## Opt-in auth mode

After removing only the throwaway `isolated-replica-set-project` volumes, the stack was started
with `MONGODB_AUTH_REQUIRED=true`. MongoDB and backend were healthy. The
authenticated backend driver and keyfile checks returned:

```text
health mongo=healthy backend=healthy
keyfile mode=400 owner=mongodb group=mongodb
{"authRequired":"true","directConnection":"true","member":"PRIMARY","ping":1}
unauthenticated read=denied
```

The auth-on ticket/SSE smoke also passed. Startup and health authentication
read the credential variables from the mounted secret file through the
`mongosh` process environment, keeping the password out of command arguments:

```json
{"result":"pass","adminAuthentication":200,"organization":null,"organizationId":1,"ticket":200,"stream":200,"sseOpened":true}
```

## Automated checks

```sh
node --test scripts/tests/test-compose-replset.test.js
sh -n scripts/docker-start-mongo.sh scripts/docker-mongo-healthcheck.sh scripts/docker-init-secrets.sh
docker compose -p isolated-replica-set-project config --quiet
docker compose -p isolated-replica-set-project -f docker-compose.dev.yml config --quiet
CLICKHOUSE_PASSWORD=throwaway-config-check docker compose -p isolated-replica-set-project \
  -f docker-compose.yml -f docker-compose.clickhouse.yml --profile clickhouse config --quiet
cd backend/test && npx --no-install jest
```

The static test passed both checks. Shell syntax and Compose configuration
validation passed. The pinned backend Jest run passed: 259 suites passed, 36
skipped; 2,235 tests passed, 323 skipped. Jest emitted its worker-teardown
warning and exited with code 0.

## Cleanup

`docker compose -p isolated-replica-set-project down -v --remove-orphans` removed the isolated
containers, networks, and volumes. No `isolated-replica-set-project` containers or volumes were
left running. The `isolated-scenario-project` project and host MongoDB were not used.
