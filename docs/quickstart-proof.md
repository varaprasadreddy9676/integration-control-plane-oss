# Fresh-clone quickstart proof

Run on 2026-11-30 from a fresh local clone of branch `codex/demo-deploy`, source commit `7f74db8` (the final code under proof; proof documentation and screenshots were added afterward). The local branch was not pushed to the hosted remote. The clone had no `.env` file. Compose project `icppub2` used host ports 6380 (console) and 6343 (API). No other Compose project was touched, and MongoDB was not published to a host port.

## One-command start

```sh
# Run from the source checkout. This reproduces the local-branch proof.
git clone --branch codex/demo-deploy --single-branch . /tmp/icppub2-final
cd /tmp/icppub2-final
test ! -e .env
API_PORT=6343 HTTP_PORT=6380 docker compose -p icppub2 up -d
docker compose -p icppub2 ps
curl -fsS http://localhost:6343/health
```

The source clone was at `7f74db8`. `docker compose up -d` created secrets inside the named volume, initialized the MongoDB 9 single-node replica set, and started backend, frontend, and stage-runner. Backend, frontend, and MongoDB became healthy. Published ports were `6343->3545` and `6380->80`; MongoDB showed only its internal `27017/tcp`. Health returned `status: healthy`; ClickHouse was disabled and delivery, scheduler, DLQ, follow-up, pending-delivery, and scheduled-job workers were healthy.

At `http://localhost:6380/integration-gateway/setup`, the first-run wizard rendered the administrator step. `GET /api/v1/setup/status` returned `needsSetup: true`, `requiresSetupCode: true`, and `adminExists: false`. The one-time setup code was read from the local backend startup log and submitted only to the setup endpoint; its value and the generated admin password were not retained in this proof. The setup flow created the first super-admin, then organization `Quickstart Example` (`orgId: 1`, code `quickstart-example`), enabled its `http_push` event source, and issued an event-source key. The UI endpoint redirected to sign-in after the setup flow completed.

Screenshots show the empty first-run administrator step and the post-setup sign-in screen:

- [Setup wizard](quickstart-proof/01-setup-wizard.png)
- [Setup complete](quickstart-proof/02-setup-complete-signin.png)

## Event delivery and realtime ticket

A temporary `node:26-alpine` echo service was attached to the private `icppub2` Compose network with no published host port. The organization allowlist included only `quickstart-echo`; an outbound `QUICKSTART_ECHO` integration targeted `http://quickstart-echo:8081/echo`.

The event was sent using `curl` with the generated key (shown here as a placeholder):

```sh
curl -X POST 'http://localhost:6343/api/v1/events/push?orgId=1' \
  -H 'X-API-Key: <one-time event-source key>' \
  -H 'Content-Type: application/json' \
  -d '{"eventType":"QUICKSTART_ECHO","payload":{"message":"hello from quickstart"}}'
```

Observed: the event endpoint returned HTTP 202; the echo service received the POST; the execution log reached `SUCCESS` with response status 200. `POST /api/v1/realtime/ticket?orgId=1` returned HTTP 200. The health check also reported the Mongo change-stream-backed workers healthy. The setup and event flow were driven through the same setup and event-source API endpoints called by the wizard; browser access in this run could not submit the form because the computer-use browser host was unavailable.

## Teardown

Only the `icppub2` stack and its temporary echo container were removed after proof:

```sh
docker stop icppub2-quickstart-echo
docker compose -p icppub2 down -v
docker compose -p icppub2 ps -a
```

Compose removed the stack, its private networks, and named volumes. No unrelated Docker projects were targeted. No request was made to host MongoDB port 27017.
