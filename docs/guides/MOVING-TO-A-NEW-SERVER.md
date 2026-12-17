# Moving to a new server

How to move a running install to a new server without losing events, sending anything twice, or finding out a week later that a job is pointing at the old machine.

## Before you start

1. **Run the new stack paused.** Set `SENDING_PAUSED=true` in `.env`. It receives nothing and sends nothing, so you can load real data and look around. The console shows a banner while it is on.
2. **Use the same secrets.** Copy `GATEWAY_SECRET_KEY`, `JWT_SECRET` and `API_KEY` from the old install. Without the same `GATEWAY_SECRET_KEY` no stored credential can be read.
3. **Match the time zone.** Set `TZ` in `.env` to the time zone of the databases you read (for example `Asia/Kolkata`). The default is UTC. A mismatch shifts daily reports and cleanups, and makes timestamp comparisons against your databases wrong by hours.
4. **Check the network from the new server** to everything the old one reaches: your event-source databases, every destination your integrations call, and anything a script job connects to. Many partners and databases allow only the old server's public address, so the new address has to be added on their side. A plain connection test (`nc -vz host port`) from the new server tells you which ones are blocked.

## Copy the settings, then check

1. Dump the old database without the big log collections (`execution_logs`, `delivery_attempts`, `event_audit`, `stage_runs`) and restore it into the new one.
2. Run the post-restart check inside the backend container:

   ```bash
   docker compose exec backend node src/scripts/post-restart-gate.js
   ```

   It fails and names the integration if a stored credential cannot be read.
3. **Script jobs keep addresses in their environment** (a database on `localhost`, this gateway's own public URL). Look at what would change, then apply it:

   ```bash
   docker compose exec backend node src/scripts/rewrite-script-job-env.js \
     --replace '127.0.0.1:27030=>mongodb:27017' \
     --replace 'https://old.example.com/integration-gateway-server/api/v1=>http://127.0.0.1:3545/api/v1'
   # then add --commit to write the changes
   ```

   Values are shown as `scheme://host/path`; passwords are never printed.

## The switch

1. Stop the old install. Take a final copy of the settings and the recent logs.
2. Do **not** use the cut-over for this. Each event source's checkpoint is copied with the settings, so it continues exactly where the old install stopped, and events that arrived while you were switching are processed as soon as it starts. `POST /api/v1/event-sources/<orgId>/cutover` is only for skipping a backlog on purpose (it records what was skipped, who did it and why).
3. Resume sending: Settings, Sending, Resume sending (it restarts the gateway), or set `SENDING_PAUSED=false` and restart. If you ever paused or resumed from the Sending screen, that saved choice wins over the environment value.
4. Run the post-restart check again (Settings, Health check, or the command line); it now also sends a synthetic event through the real delivery path.
5. Keep the old install stopped, not deleted, until you are sure. Rolling back soon after the switch is safe; later, the old install's checkpoints are behind the new one's, so copy `source_checkpoints` back first.
