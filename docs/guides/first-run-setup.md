# First-run setup

## Start the app

From a fresh checkout, run:

```bash
docker compose up -d
```

Open `http://localhost:80/integration-gateway/setup` (or the configured `HTTP_PORT`). The first build can take several minutes. The API is also published at `http://localhost:3545/api/v1` (or the configured `API_PORT`); MongoDB is internal to Compose.

The first-run initializer creates `API_KEY`, `JWT_SECRET`, `GATEWAY_SECRET_KEY`, MongoDB credentials, and the ClickHouse password in the persisted `local_secrets` volume. It does not create a `.env` file or print those generated values. The same values are reused on restarts. Existing values supplied in `.env` are kept, and `scripts/init-env.sh` remains available for the advanced host-file workflow.

Back up the secrets volume securely with the database and other deployment data. `GATEWAY_SECRET_KEY` is needed to decrypt saved credentials after a restore. The volume name includes the Compose project name (for example, `integration-control-plane_local_secrets`):

```bash
docker run --rm -v <compose-project>_local_secrets:/source:ro -v "$PWD:/backup" alpine:3.21 tar -czf /backup/icp-secrets-backup.tar.gz -C /source .
```

Protect the resulting archive like a credential file. Restore the same key with the database; generating a replacement key does not recover encrypted credentials.

## Create the first administrator

The public `/setup` screen guides you through three steps:

1. **Administrator** — create a `SUPER_ADMIN` account. Passwords must be 12–128 characters and include uppercase and lowercase letters, a number, and a symbol.
2. **Organization** — create the first organization. Its short code is generated from the name.
3. **Starting point** — connect HTTP push, start blank, or open **Examples** when the examples API is installed.

The wizard asks for the one-time setup code when setup traffic reaches the backend through a proxy or from a non-loopback peer. This includes browser traffic routed through the frontend proxy. Find it in the backend startup log with:

```bash
docker compose logs backend
```

The code is only issued while there are no users, is stored as a hash in backend memory, and is consumed by the first administrator creation. A restart before setup issues a new code. Requests are exempt only when the TCP peer is loopback and the request has no forwarding headers. A forwarded loopback address does not qualify; this prevents a client from bypassing the code by spoofing `X-Forwarded-For`.

The first-admin operation uses a MongoDB singleton lock and a second user-count check, so concurrent requests cannot create two initial administrators. Once a user exists, first-admin creation returns a conflict. The first organization is guarded separately. Both successful actions are recorded in `setup_audit`.

When HTTP push is selected, the wizard enables the organization's `http_push` source and creates a one-time API key. Copy the shown URL, key, or full curl request before leaving; the raw key is not shown again. The generated request uses the `X-API-Key` header. You can revoke the key later under **API Keys**.

## Common settings in the console

- **SMTP and alert email:** use **Settings → Alert channels** to configure email delivery and send a test message. Stored credentials use the backend's at-rest encryption.
- **API keys:** create, rotate, and revoke keys under **API Keys**. New raw keys are only shown once.
- **Event source:** **Settings → Event Source** shows the current organization's source and lets admins enable or change it.
- **Users:** invite or create accounts and assign roles under **Admin → Users**.
- **Credentials:** manage integration credentials in the integration editor or **Credentials** screens; the service encrypts configured secret fields at rest.
- **System check:** open **System check** from the setup screen or `/status/system` to review `/health` and delivery health. Resolve a reported dependency or worker issue using the guidance beside that check.

## Advanced and operator-only tasks

The normal first-day workflow is available in the console. These tasks remain operator work:

- **Domain, TLS, reverse proxy, and public exposure:** configure these in the deployment's proxy or hosting layer. They are environment-specific and outside the first-run wizard.
- **Secret rotation and recovery:** follow the secret-management and recovery runbooks. Rotating `GATEWAY_SECRET_KEY` requires a planned credential migration; never replace it casually.
- **Upgrades and deployment:** build, deploy, and roll back through the release process. The wizard does not modify container images or production services.
- **Database backup and restore:** preserve the MongoDB data and `local_secrets` volume together. A database-only restore may leave encrypted credentials unreadable.
- **Optional MySQL/Kafka connectivity and external system credentials:** configure network access and connection details with an operator, then save the source in the console.

## Existing `.env` installs

Installations that already use `scripts/init-env.sh` can continue to do so. `docker compose up -d` reuses those values. MongoDB authentication is opt-in with `MONGODB_AUTH_REQUIRED=true` before first startup. When enabled, compose uses generated root credentials and a replica-set keyfile persisted in the `local_secrets` volume. The separate `docker-compose.prod.yml` remains the production deployment path and continues to require explicitly managed production secrets.
