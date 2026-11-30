# Fresh-clone quickstart proof

Run on 2026-11-30 from a new clone of branch `codex/port-ledger`, commit `a684a71` (the public repo's local branch). Docker project `icppub` used only host ports 4745 (console) and 4788 (API); ClickHouse stayed disabled, so port 4723 was unused. No other Compose project was targeted.

## Clone and start

Commands followed the README quickstart, with the requested isolated project and ports:

```sh
git clone --branch codex/port-ledger --single-branch \
  /Users/sai/Documents/GitHub/icp-public-port /tmp/icp-public-quickstart-final
cd /tmp/icp-public-quickstart-final
git rev-parse --short HEAD
./scripts/init-env.sh
export COMPOSE_PROJECT_NAME=icppub HTTP_PORT=4745 API_PORT=4788
docker compose -p "$COMPOSE_PROJECT_NAME" up -d --build
docker compose -p "$COMPOSE_PROJECT_NAME" ps
curl -fsS http://localhost:4788/
curl -fsS http://localhost:4788/health
```

Observed clone and startup output:

```text
a684a71
Created .env with random secrets.
Image integration-control-plane-backend:icppub Built
Image integration-control-plane-frontend:icppub Built
Container icppub-mongodb-1 Healthy
Container icppub-backend-1 Started
Container icppub-frontend-1 Started
```

After worker startup, `docker compose -p icppub ps` showed backend and frontend `Up (healthy)`, MongoDB `Up (healthy)`, and stage-runner `Up`. Published ports were `4788->3545` and `4745->80`; MongoDB had no host port. The health endpoint returned:

```json
{"status":"healthy","checks":{"mongodb":"healthy","clickhouse":"disabled","stageRunner":"healthy","queueLag":"healthy"}}
```

MongoDB reported one `PRIMARY` member, `mongodb:27017`. The README now documents the bundled single-member replica set because Mongo change streams power realtime console invalidation.

## Sign in and create an organization

Created the first super-admin with the README command:

```sh
docker compose -p icppub exec -T backend node scripts/create-user.js \
  --email you@example.com --password 'ChangeMe123!' --role SUPER_ADMIN
```

Output: `Created user` with role `SUPER_ADMIN` and `orgId: null`.

Opened `http://localhost:4745/integration-gateway/` in a browser, signed in with the local quickstart account, and reached **Org Directory**. Created `Quickstart Example` with code `QUICKSTART`; the console showed `Created org 1` and the row `1 | Quickstart Example | QUICKSTART`.

## Send to a local echo target

Started a temporary HTTP echo service on the private `icppub` Compose network, with no published host port:

```sh
docker run -d --rm --name icppub-quickstart-echo \
  --network icppub_integration-gateway-network \
  --network-alias quickstart-echo node:26-alpine node -e '
  require("http").createServer((req,res)=>{
    let body=""; req.on("data",c=>body+=c); req.on("end",()=>{
      console.log(JSON.stringify({method:req.method,url:req.url,body}));
      res.writeHead(200,{"content-type":"application/json"});
      res.end(JSON.stringify({ok:true,echo:body?JSON.parse(body):null}));
    });
  }).listen(8081,"0.0.0.0")'
```

Using the super-admin session through the API, allowed `quickstart-echo` for org 1, set its event source to `http_push`, and created an outbound integration:

```json
{
  "name": "Quickstart local echo",
  "eventType": "QUICKSTART_ECHO",
  "targetUrl": "http://quickstart-echo:8081/echo",
  "httpMethod": "POST",
  "outgoingAuthType": "NONE",
  "scope": "ORG",
  "timeoutMs": 5000,
  "retryCount": 0
}
```

Pushed an event with `POST /api/v1/events/push?orgId=1` and body `{"eventType":"QUICKSTART_ECHO","payload":{"message":"hello from quickstart"}}`. The API returned HTTP 202 and an `eventId`. The echo container logged:

```json
{"method":"POST","url":"/echo","body":"{\"message\":\"hello from quickstart\"}"}
```

The backend log showed `Event pushed` and `Delivering to integration` for `Quickstart local echo`. `GET /api/v1/execution-logs?orgId=1&limit=5` returned a matching record with `status: SUCCESS`, `eventType: QUICKSTART_ECHO`, `responseStatus: 200`, and the local target URL. The signed-in console **Logs** view showed `Quickstart local echo`, event `QUICKSTART_ECHO`, status **Delivered**, HTTP status **200**, and one attempt.

## Realtime console update

With the console Logs page open, pushed a second event (`{"message":"live console refresh"}`). The browser's log table updated without a manual refresh and displayed **1–2 of 2 delivery logs**, with both entries marked **Delivered / 200**.

Separately confirmed the authenticated realtime path: `POST /api/v1/realtime/ticket?orgId=1` returned a ticket; `GET /api/v1/realtime/stream?ticket=…` returned HTTP 200 with `Content-Type: text/event-stream`. While the stream was open, a push caused an SSE frame:

```text
event: invalidate
data: {"view":"logs","count":9}
```

The count is the hub's coalesced invalidation count at observation time; the view identifies the logs data the console should refresh.

## Teardown

Stopped the local echo container and removed the quickstart stack, network, and volumes:

```sh
docker stop icppub-quickstart-echo
docker compose -p icppub down -v
docker compose -p icppub ps -a
```

The echo container stopped, Compose removed the `icppub` services, network, and volumes, and `docker compose -p icppub ps -a` returned an empty table. The ClickHouse profile was off throughout.
