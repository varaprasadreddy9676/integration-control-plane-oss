# Review: super-admin instance settings

Date: 2026-11-30

## Inventory

The exhaustive, key-by-key environment and config inventory is in the [instance settings guide](../guides/instance-settings.md). A source-to-doc comparison found all 52 `process.env` names in `backend/src/config.js`; the guide also records five related deployment/realtime values defined elsewhere and groups the non-environment config defaults.

| Inventory outcome | Scope | Reason |
| --- | --- | --- |
| UI manageable now | Users, roles, API keys, providers, sender profiles, event sources, audit, storage, appearance, alert channels, gateway secrets; per-integration rate limits; existing DB/email/system configuration screens | These controls already exist in the console. |
| Made UI-manageable here | Public base URL, CORS origins, global rate limits, logger level, error-log TTL, body/trace limits, global outbound internal-network allowlist, realtime toggle/caps, memory warning threshold, SMTP values, stage runner limits, ClickHouse selection/URL, version check, config backup/restore | These are persisted in MongoDB, typed/validated, permission-gated and audited; applies-live settings refresh through the shared cache. Restart-required values are labelled. |
| Restart-required | JSON parser limit, stage pool/memory, ClickHouse client settings, and the settings explicitly marked restart-required in the guide | These are captured when middleware, pools, clients, or workers initialize. |
| Must remain file/server-level | Listener ports, TLS termination, MongoDB URI/database, JWT and gateway encryption keys, shared API key/scope, runner isolation/socket/UIDs, infrastructure service credentials, and other file-level values listed in the guide | These define infrastructure, authentication, process startup, or secret-key boundaries and cannot be safely changed by a database override. |

Existing app behavior and route ownership were checked in the admin/config, gateway-secret, ops, tenant, import/export, and system-status routes. No demo-target toggle exists in this checkout. The sibling first-run/System check and Examples gallery work was not included. SMTP test sending remains with the first-run feature; this page only stores SMTP values.

## Built

- Added the `instance_settings` registry/service, 2-second cross-process read cache, env/config defaults with DB overrides, per-key validation, encrypted secret persistence using the existing gateway key helper, and masked reads/history. Writes also emit redacted `admin_audit` records.
- Added SUPER_ADMIN-only settings, history, version-check, and backup endpoints. Non-super-admin access returns 403. Version lookup has a 2.5-second timeout and never updates software. Restores audit the operation and apply the imported error-log TTL.
- Applied live settings to the logger, CORS callback, global limiter, memory threshold, trace truncation, outbound destination policy, and realtime hub. Restart-required controls are flagged. ClickHouse requires a URL before enabling and shows its restart instruction.
- Added an Astryx settings template-based console with General, Security & access, Email, Data & retention, Performance limits, Updates & version, and Backup & restore. Forms show inline validation, reset/history controls, and confirmation copy on risky network or store changes. Sidebar visibility is SUPER_ADMIN-only.
- Added passphrase scrypt + AES-GCM encryption for full backup files. Export includes all organizations, integration definitions, and non-secret instance settings; it excludes large logs and deliveries. Restore previews ID matches/creates and only upserts after explicit confirmation. Mongo-level backup remains a `mongodump` task outside the API.
- Added the detailed inventory guide, README link, live proof transcript, and four light-theme UI screenshots under `docs/ui/`.

## Verification evidence

| Check | Result |
| --- | --- |
| Pinned backend Jest: `cd backend/test && npx --no-install jest` | Pass: 255 suites, 2,208 tests; 34 suites and 312 tests skipped by existing suite configuration. One worker was force-exited after completion due an open handle. |
| Focused instance-settings tests after final reset regression test | Pass: 3 suites, 14 tests, including tenant-admin export denial before database access and reapplying environment defaults on reset. |
| Real MongoDB 4.4 tests on a unique throwaway port, replica set enabled | Pass: 23 suites, 122 tests; 1 skipped. The Mongo container was stopped after the run. |
| Frontend Vitest: `cd frontend && npx vitest run` | Pass: 168 files, 683 tests. Existing jsdom/Astryx style-injection CSS parse warnings were emitted; no test failed. |
| `npx tsc --noEmit` | Pass. |
| `git diff --check` and Node syntax checks | Pass before the final registry tweaks; rerun before commit. |
| Live `icpinstance` proof | Pass: UI changed logger, rate limit, and error-log TTL; behavior and Mongo TTL were read back; encrypted export restored into a second fresh database and IDs/settings were diffed. See [transcript](../ui/instance-settings-live-proof.md). |

## Risks and limits

- SMTP host/user/password are stored and masked; test email delivery remains in the sibling first-run work.
- No integration definition was present in the live fixture, so live round-trip proves organizations and settings; encrypted definition portability is exercised by the crypto/unit path, not by a populated record here.
- ClickHouse switch applies after backend restart and requires a reachable endpoint. A misconfigured endpoint can prevent the log store from initializing.
- The restored records keep their exported IDs and overwrite matching IDs. The API does not delete target-only organizations or definitions.
- Credential-bearing backups are encrypted as a whole; losing the passphrase makes the backup unrecoverable. Large delivery logs are intentionally excluded.
- This work did not deploy to production, push, change server-level secrets, or touch the `isolated-scenario-project` project or host MongoDB 27017.
