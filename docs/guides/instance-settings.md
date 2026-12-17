# Instance settings inventory

Instance settings are global to one gateway process/database. The browser pages are available to `SUPER_ADMIN` only; every write is recorded in change history. A **live** label means the current backend can apply the value without restarting. **Restart required** means it is stored for the next process start and does not reconfigure already-created pools, listeners, parser limits, or workers.

## Environment inventory

| Environment/config knob | Classification | UI behavior and reason |
| --- | --- | --- |
| `PORT` | must stay file/server-level | Listener binding is fixed at process start. |
| `API_PREFIX` | must stay file/server-level | Route registration is fixed at process start. |
| `TRUST_PROXY` | restart-required | Express trust-proxy behavior is set when the app is created. |
| `COMMUNICATION_SERVICE_URL` | must stay file/server-level | Integration endpoint wiring belongs to deployment configuration. |
| `MAIL_VIA_INTEGRATION_ID` | must stay file/server-level | Global email routing uses this environment override at startup. |
| `MAIL_VIA_INTEGRATION_ORG_ID` | must stay file/server-level | Global email routing scope uses this environment override at startup. |
| `SENDING_PAUSED` | made UI-manageable here (Settings, Sending) | The environment value is only the starting default. Pausing or resuming in Settings, Sending is saved in the database, wins over the environment from then on, and takes effect when the gateway restarts (the screen starts the restart where the host updater is installed). While paused nothing is delivered, polled, run or emailed, and queued work is preserved. |
| `FRONTEND_URL` | made UI-manageable here | General page; validated URL, applies to portal URL generation immediately. |
| `CORS_ALLOWED_ORIGINS` | made UI-manageable here | Security & access page; validated exact origins apply through the live CORS callback. |
| `MONGODB_URI` | must stay file/server-level | Database credentials and destination are secrets and infrastructure-level. |
| `MONGODB_DATABASE` | must stay file/server-level | Database selection is fixed at connection startup. |
| `GATEWAY_SECRET_KEY` | must stay file/server-level | This key decrypts stored gateway and integration credentials; rotation requires the documented re-encryption procedure. |
| `API_KEY` | must stay file/server-level | The shared system key is a deployment secret; personal and MCP keys are managed from API Keys. |
| `API_KEY_ORG_IDS` | must stay file/server-level | Shared system key scope is a deployment security boundary. |
| `JWT_SECRET` | must stay file/server-level | Signing key rotation invalidates sessions and requires coordinated deployment. |
| `DELIVERY_IN_FLIGHT_RECOVERY_AFTER_MS` | restart-required | Worker recovery timing is initialized with the delivery worker. |
| `LOG_LEVEL` | made UI-manageable here | General page; allowlisted logger levels apply to current and subsequent requests. |
| `INBOUND_MINIMAL_LOGGING` | restart-required | Logging mode is read by inbound runtime components at startup. |
| `MEMORY_HEAP_THRESHOLD_MB` | made UI-manageable here | Performance page; threshold updates in process. |
| `MEMORY_CHECK_INTERVAL_MS` | restart-required | Monitor timer interval is created at startup. |
| `MEMORY_GRACEFUL_SHUTDOWN` | restart-required | Shutdown behavior requires process restart to take effect safely. |
| `API_RATE_LIMIT_ENABLED` | made UI-manageable here | Security & access page; global limiter reads the shared live config. |
| `API_RATE_LIMIT_MAX_REQUESTS` | made UI-manageable here | Security & access page; validated range and live limiter update. |
| `API_RATE_LIMIT_WINDOW_SECONDS` | made UI-manageable here | Security & access page; validated range and live limiter update. |
| `PORTAL_SCOPED_ACCESS_ENABLED` | restart-required | Portal authorization flow is a security-sensitive startup feature flag. |
| `PORTAL_LAUNCH_DISABLED` | restart-required | Existing portal routes read this value in startup-loaded auth configuration. |
| `PORTAL_ACCESS_TOKEN_TTL` | restart-required | Token issuance configuration is loaded by auth at process start. |
| `PORTAL_REFRESH_TOKEN_TTL` | restart-required | Token issuance configuration is loaded by auth at process start. |
| `PORTAL_LAUNCH_RATE_LIMIT_MAX` | restart-required | Portal limiter state and settings require route reinitialization. |
| `PORTAL_LAUNCH_RATE_LIMIT_WINDOW_SECONDS` | restart-required | Portal limiter state and settings require route reinitialization. |
| `STAGE_ISOLATION` | must stay file/server-level | Selects host/sidecar isolation boundary and runner transport. |
| `STAGE_RUNNER_UIDS` | must stay file/server-level | Host runner identity allocation is an operating-system permission boundary. |
| `STAGE_RUNNER_SOCKET` | must stay file/server-level | Sidecar socket path is deployment wiring. |
| `STAGE_ALLOW_UNISOLATED` | must stay file/server-level | Disabling script isolation exposes the host; keep an operator-controlled deployment boundary. |
| `STAGE_PROTECTED_FILE` | must stay file/server-level | Host filesystem protection path is checked at startup. |
| `STAGE_TEMPLATES_BY_DEFAULT` | restart-required | Default template selection is read when new configuration flows initialize. |
| `STAGE_POOL_SIZE` | restart-required | Performance page shows the runner pool size and restart chip; pool is allocated at startup. |
| `STAGE_MEMORY_MB` | restart-required | Runner memory cap is set when the pool starts. |
| `LOGS_STORE` | made UI-manageable here | Performance page ClickHouse toggle stores the selected log store; restart the backend to switch. The environment value remains the default when no database override exists. |
| `CLICKHOUSE_URL` | restart-required | Performance page displays the URL and restart chip; client is constructed at startup. |
| `CLICKHOUSE_DATABASE` | restart-required | ClickHouse client/table wiring is initialized at startup. |
| `CLICKHOUSE_USER` | restart-required | ClickHouse authentication is initialized at startup. |
| `CLICKHOUSE_PASSWORD` | must stay file/server-level | External service credential remains in secure deployment storage. |
| `CLICKHOUSE_TABLE` | restart-required | ClickHouse table is selected when the client starts. |
| `CLICKHOUSE_TIMEOUT_MS` | restart-required | Client request timeout is initialized at startup. |
| `CLICKHOUSE_BATCH_SIZE` | restart-required | Shipper batch sizing is initialized at startup. |
| `CLICKHOUSE_FLUSH_INTERVAL_MS` | restart-required | Shipper timer is initialized at startup. |
| `CLICKHOUSE_MAX_PENDING` | restart-required | Shipper queue is bounded when created at startup. |
| `LOGS_SHIPPER` | restart-required | Shipper worker lifecycle is created at startup. |
| `LOGS_SHIPPER_MODE` | restart-required | Shipper behavior is initialized with the worker. |
| `LOGS_SHIPPER_INTERVAL_MS` | restart-required | Shipper timer is initialized at startup. |
| `LOGS_SHIPPER_LEASE_MS` | restart-required | Worker lease duration is read during startup initialization. |
| `CLICKHOUSE_ENABLED` | made UI-manageable here | Performance page toggle overrides the environment default and switches after backend restart. |
| `NODE_ENV` | must stay file/server-level | Runtime mode affects security, defaults, and process behavior. |
| `REALTIME_SSE` | made UI-manageable here | Performance page; toggle applies live and disabling closes current streams. |
| `REALTIME_TICKET_TTL_MS` | must stay file/server-level | Ticket lifetime is security-sensitive and loaded when realtime initializes. |
| `REALTIME_MAX_CONNECTIONS` | made UI-manageable here | Performance page; the total hub cap applies live. |
| `REALTIME_MAX_CONNECTIONS_PER_ORG` | made UI-manageable here | Performance page; per-organization hub cap applies live. |
| TLS certificate and termination settings | must stay file/server-level | TLS is configured by the server or reverse proxy, outside the application settings API. |

`config.js` also defines application defaults that are not environment variables. API prefix, database identity, JWT, transport topology, TLS/ports, and secret-key material stay file/server-level. Per-organization roles, credentials, provider settings, sender profiles, event sources, alert channels, and API keys are managed by existing console pages. Per-integration rate limits remain in their existing UI.

## Non-environment `config.js` defaults

| Config group and fields | Classification | Why |
| --- | --- | --- |
| `port`, `api.basePrefix`, `server.trustProxy`, JSON parser body-size limit | must stay file/server-level / made UI-manageable here with restart | Listener and route behavior is fixed at server start; the Performance page controls JSON body limit with restart required. |
| `communicationServiceUrl`, `mail.viaIntegrationId`, `mail.viaIntegrationOrgId` | UI-manageable now | Existing email sender profile and integration routing screens own runtime email delivery. |
| `db.host`, `db.port`, `db.user`, `db.password`, `db.database`, `db.connectionLimit`, `db.queueLimit` | UI-manageable now | Shared MySQL pool page stores and tests its connection settings. |
| `mongodb.uri`, `mongodb.database`, `mongodb.options.maxPoolSize`, `mongodb.options.minPoolSize` | must stay file/server-level | Changing the database or connection pool requires infrastructure coordination and restart. |
| `security.enforceHttps`, `security.blockPrivateNetworks` | UI-manageable now | Existing platform system configuration controls HTTPS enforcement and private-network blocking. |
| `security.apiKey`, `security.apiKeyOrgIds`, `security.jwtSecret`, `security.jwtExpiresIn` | must stay file/server-level | Shared key scope and token signing values are authentication boundaries; secrets must remain in secure deployment storage. |
| `security.internalNetworkAllowlist` | made UI-manageable here | Global Security & access page; outbound network exposure requires confirmation and warning. |
| `eventSource.type`, `eventSource.applyGlobalDefaultToAllOrgs` | UI-manageable now | Event source screens manage source type and whether defaults reach organizations. |
| Kafka brokers, topic, group/client IDs, offsets, session/heartbeat timing, max bytes, and auto-commit | must stay file/server-level | Broker connectivity and consumption semantics are infrastructure and event-delivery behavior. |
| Worker enablement, polling/batch/timeout/retry limits, event age, parent policy, checkpoint, and DB operation timing | restart-required | Worker loops and their delivery semantics are constructed at process start. |
| Scheduler enablement, interval, batch size, concurrency, and DB operation timing | restart-required | Scheduler loop and concurrency are initialized at process start. |
| Event audit enablement, payload storage, payload cap, allowed summary fields, source metadata, gap detection, watchdog timing, and stuck threshold | restart-required | These affect audit capture and watchdog initialization; changing history retention can remove evidence. |
| Logging rotation size, retention days, compression, and inbound minimal mode | restart-required | File transports and inbound logging are created when the logger and runtime initialize. `LOG_LEVEL` is separately live. Trace truncation length is managed live on Performance. |
| Memory threshold, check interval, and graceful shutdown | UI-manageable here / restart-required | Threshold updates live in the Performance page; timer interval and process exit behavior require restart. |
| Global rate-limit enablement, maximum, and window | made UI-manageable here | Security & access page; limiter reads values live. |
| Portal feature flags, token lifetimes, and launch limiter values | restart-required | These affect authorization, issued token claims, and route limiter behavior. |
| Stage isolation, runner UID/socket, unisolated execution, protected file, templates, pool size, and memory | restart-required / file-level | Isolation and host access are security boundaries; pool and memory constraints are applied at runner startup. |
| Log store and ClickHouse toggle | made UI-manageable here, restart required | Performance page selects MongoDB or ClickHouse for the next backend start. |
| ClickHouse endpoint/auth/table, timeout, batching, queue, and shipper controls | restart-required / file-level | ClickHouse client and shipper are created at process startup; password remains a deployment secret. |
| Realtime enablement, ticket lifetime, and connection caps | enablement/caps managed here, ticket lifetime file-level | Realtime toggle and caps update live; ticket TTL remains a security-sensitive deployment value. |

## Instance pages

| Page | Included controls |
| --- | --- |
| General | Public base URL, log level |
| Security & access | Global limiter, CORS exact origins, internal-network host allowlist |
| Email | SMTP host, port, user, encrypted password storage; test email is provided only when the first-run feature hook is present |
| Data & retention | Error log TTL changes live |
| Performance limits | Memory threshold, trace truncation length, JSON body limit (restart required), realtime toggle and caps, stage pool and ClickHouse values (restart required) |
| Updates & version | Running package version, optional bounded GitHub latest-release lookup; never updates automatically |
| Backup & restore | Passphrase-encrypted configuration export, dry-run preview, and confirmed restore. Large logs and deliveries are excluded; MongoDB-level backups remain a `mongodump` operation. |

Changes are validated against a typed registry. SMTP secret values use the existing AES-GCM gateway key helper at rest and return only a mask. A secret mask or blank password leaves the saved secret unchanged. History replaces both old and new secret values with `[redacted]`. Backup files are encrypted as a whole with a passphrase-derived key using scrypt and AES-GCM, so integration credentials are not present in plaintext in the exported file.

The internal-network allowlist affects outbound integration destinations globally. Add only hosts the instance is intended to reach; cloud metadata addresses remain blocked. Each organization can also retain its existing scoped allowlist.

Restore upserts organizations and integration definitions by their exported IDs, then restores non-secret instance settings. Review the dry-run summary and confirmation prompt first. This guide does not recommend API-side `mongodump` or shell execution.
