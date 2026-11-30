# Instance settings live proof

Run date: 2026-11-30 (Asia/Kolkata)

## Isolated stack

- Compose project: `icpinstance`
- Console: `http://localhost:6080/integration-gateway/`
- API: `http://localhost:6043`
- MongoDB: private to the `icpinstance` network, MongoDB 4.4
- No unrelated benchmark project, host MongoDB, or production target was used.
- A throwaway `SUPER_ADMIN` and organization were created only in this project.

## Changes made through the console

- General: `LOG_LEVEL` set to `warn`.
- Security & access: global request maximum set to 20 per 60-second window.
- Data & retention: error log TTL set to 7 days.
- Backup & restore: downloaded a passphrase-encrypted export from the UI.

## Runtime checks

- Same-client `GET /health` calls returned 20 × 200, then 4 × 429. The limiter applied the changed maximum to incoming requests.
- MongoDB `error_logs` `createdAt` index reported `expireAfterSeconds=604800`, matching 7 days.
- After selecting `warn`, info-level login and instance-setting audit messages did not appear in the backend log during subsequent operations. This confirms the live logger level suppressed info output.
- Light-theme screenshots show General, Security & access, Data & retention, and Backup & restore: `instance-settings-general.png`, `instance-settings-security.png`, `instance-settings-retention.png`, and `instance-settings-backup.png`.

## Encrypted export and fresh-database restore

The UI export was restored through the authenticated preview and restore endpoints into a second, empty database in the same throwaway Compose project. Preview reported 1 organization created, 0 overwritten, and 0 integration definitions. Restore reported the same counts. The source and target each contained 1 organization, their organization IDs matched, and the imported `logLevel=warn`, `rateLimitMaxRequests=20`, and `errorLogRetentionDays=7` values matched. The initial preview was dry-run only; the confirmed restore ran only against the isolated database.

The fixture organization had no integration definitions, so this proof validates organization/settings portability but does not exercise an integration-definition record. Credential export protection is covered by whole-file passphrase encryption and service crypto tests.

## Cleanup

The `icpinstance` Compose project and its named volumes were removed after the checks. Temporary environment and encrypted backup files were deleted. No generated credential values are retained in this transcript.
