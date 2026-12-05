# Multiple sign-in providers review

## Decisions and implementation

- Instance settings exposes Google, Microsoft Entra, GitHub, and generic OIDC provider entries. The shared callback is `/api/v1/auth/sso/callback`; each one-time state record carries the selected provider ID. OIDC providers use discovery, authorization-code flow, PKCE S256, state, nonce, and the existing browser-bound state cookie. GitHub uses OAuth authorization code, state, PKCE, `/user`, and `/user/emails`; only the verified primary email is accepted.
- Provider client secrets are encrypted with the existing AES-GCM secret mechanism and `GATEWAY_SECRET_KEY`. API responses return `********`; saving the mask keeps the stored secret. Provider changes are written to the admin audit log. The public `/auth/sso/config` response contains only enabled provider IDs, types, and labels.
- An environment-configured `OIDC_*` provider remains read-only in the settings list. Google uses its fixed issuer. Microsoft asks for a tenant ID and retains the existing exception for a missing `email_verified` claim only on a tenant-specific Entra issuer. Explicit `false` remains rejected.
- Per-provider domain allowlists and optional first-time join rules are supported. A matching rule creates a user without a password and audits method `sso`, provider ID, and rule ID. `SUPER_ADMIN` cannot be granted by a rule. Existing user matching, inactive-user refusal, organization scope checks, exchange-code single use, and the global API rate limit remain in place.
- Provider IDs and provider settings are served only through the super-admin instance settings router. Callback URL overrides use `OIDC_REDIRECT_URI`; otherwise the callback is based on `FRONTEND_URL`.

## Verification

- Focused backend SSO/provider/admin Jest suites passed: 3 suites, 36 tests.
- Focused frontend login/settings Vitest suites passed: 3 files, 11 tests.
- Full backend Jest run: 264 suites passed, 35 skipped, 1 failed; 2,232 tests passed, 292 skipped, 1 failed. The sole failure is the known macOS-only `loopback-test-servers.test.js` case (expected 200, received 404).
- Full frontend Vitest run passed: 201 files, 845 tests.
- Frontend TypeScript check (`npx tsc --noEmit`) passed.
- `npm run check` exited successfully in backend and frontend. Biome reported existing repository-wide warnings (230 backend and 21 frontend); none are treated as proof of behavior.
- The full backend run preceded the final three test additions; those affected suites were rerun afterward and passed all 36 tests.

### Live Keycloak browser run

- Date: 2026-12-05.
- Compose project: `icpsso1`; app frontend/API host ports 7800/7802; Keycloak host port 7801. MongoDB was private to the project network.
- Keycloak image tag `26.3` reported Keycloak `26.3.5`. The Playwright runner used `mcr.microsoft.com/playwright:v1.56.1-noble` and headless Chromium.
- Result: `SSO_E2E_PASS existing-user auto-join domain-denied disabled-provider`.
- The browser signed in an app user provisioned before the flow, joined the second provider user with `ORG_ADMIN` in the configured organization, saw the disallowed-domain message after its domain was removed from the allowlist, then confirmed the disabled provider was absent from public config and the login page.
- Realm import: `tools/sso/keycloak/realm-import.json`. Browser script: `tools/sso/e2e/run.mjs`. Setup and cleanup commands: `tools/sso/e2e/README.md`.

## Not covered

- No live sign-in was made against Google, Microsoft Entra, or GitHub; their HTTP/API boundaries are mocked in Jest.
- The Keycloak run is local to the isolated Docker project and does not cover production TLS, an external reverse proxy, or a customer provider tenant.
- Native MFA, IdP logout, refresh-token handling, and provider-specific policies beyond the Entra email-verification rule are not implemented.
