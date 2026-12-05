# Sign-in providers

Super admins manage sign-in providers in **Instance settings → Sign-in**. Google, Microsoft Entra, GitHub, and generic OIDC can be enabled together. The login page lists enabled providers in the configured order. Provider secrets are encrypted at rest with the existing `GATEWAY_SECRET_KEY` mechanism and returned to the settings screen as `********`; saving that mask keeps the saved secret.

## Provider setup

The Sign-in page shows the callback URL for this instance and a copy button. Register that exact URL with each provider, including its scheme, host, port, path, and trailing slash. The default shared callback is:

```text
https://<console-host>/api/v1/auth/sso/callback
```

On the local laptop stack it is typically `http://localhost:5175/api/v1/auth/sso/callback` when the frontend proxies `/api` to the backend. If `OIDC_REDIRECT_URI` is configured, the settings page displays that override.

- **Google:** create a Web application OAuth client in [Google Cloud Console](https://console.cloud.google.com/auth/clients), add the callback as an authorized redirect URI, then enter its client ID and secret. The issuer is fixed to `https://accounts.google.com`.
- **Microsoft:** create an app registration in [Microsoft Entra admin center](https://entra.microsoft.com/), add a Web redirect URI, then enter its client ID, secret, and tenant ID. The issuer uses that tenant's v2 endpoint. A missing `email_verified` claim is accepted only for a tenant-specific Entra issuer; an explicit `false` is always rejected.
- **GitHub:** create an OAuth App in [GitHub Developer settings](https://github.com/settings/developers), set its authorization callback URL, then enter its client ID and secret. Sign-in uses the OAuth authorization-code flow with state and PKCE. The app requests the user's primary email and accepts it only when GitHub marks it verified.
- **Generic OIDC:** enter an HTTPS issuer URL, client ID, client secret, and the button label. The issuer's discovery document supplies the authorization and token endpoints. For local Keycloak testing, the private Docker service hostname `keycloak` is also accepted over HTTP.

All providers share `/api/v1/auth/sso/callback`. The provider ID is kept in the one-time server-side state record, so the callback does not trust a provider ID from the browser. OIDC providers use authorization-code flow with PKCE S256, `state`, and `nonce`. GitHub uses authorization-code flow with `state` and PKCE. Every provider also uses a short-lived HttpOnly, `SameSite=Lax` browser-bound state cookie.

## Account access and first-time join

Provider email addresses must be verified. Existing users are matched by email without case sensitivity. Deactivated users are refused, and users need an organization assignment unless they are `SUPER_ADMIN`. An optional per-provider allowed-domain list is checked before account lookup.

First-time join rules are optional and off by default. Each rule assigns email addresses ending in a domain to an organization and a non-super-admin role. A matching rule creates an active account without a password, then records an audit event with method `sso`, provider ID, and rule ID. Password sign-in remains unavailable until an administrator sets a password. If no rule matches, the login is refused and an administrator must add the account. `SUPER_ADMIN` cannot be granted by a join rule.

## Environment compatibility

An existing `OIDC_ISSUER_URL`, `OIDC_CLIENT_ID`, and `OIDC_CLIENT_SECRET` configuration continues to work. When all three are configured, it appears in Instance settings as a read-only **Set by server environment** provider. It cannot be changed or removed in the UI. Client secrets and tokens are never included in `/auth/sso/config`; that public endpoint returns only enabled provider IDs, types, and labels.

| Variable | Meaning |
| --- | --- |
| `OIDC_ISSUER_URL` | Existing OIDC issuer; discovery reads its `/.well-known/openid-configuration`. |
| `OIDC_CLIENT_ID` | Existing provider client ID. |
| `OIDC_CLIENT_SECRET` | Existing provider client secret. |
| `OIDC_BUTTON_LABEL` | Existing environment-provider label; defaults to `SSO`. |
| `OIDC_SCOPES` | Existing scopes; defaults to `openid email profile`. Keep `openid` and `email`. |
| `OIDC_ALLOWED_DOMAINS` | Existing comma-separated environment-provider email-domain allowlist. |
| `OIDC_REDIRECT_URI` | Optional exact shared callback override; shown in Instance settings. |

`OIDC_AUTO_PROVISION_ROLE` remains unused. For account creation, configure explicit organization-and-role join rules in the Sign-in settings.

## Troubleshooting

Failures return to `/login` with a short `sso_error` code. Provider error details and email addresses are not placed in the URL.

| Code | Message / next step |
| --- | --- |
| `user_not_found` | No account for this email. Add an appropriate join rule or ask an administrator to add the account. |
| `user_inactive` | The account is disabled. Ask an administrator to reactivate it. |
| `domain_not_allowed` | This email domain is not allowed. Add the domain to the provider's allowlist if it should be accepted. |
| `email_unverified` | Configure the provider to return a verified email. Only a missing claim from tenant-specific Entra is excepted. |
| `state_invalid` | The sign-in expired, had no state, or was already used. Restart from the sign-in button in the same browser. |
| `provider_denied` | The provider cancelled or denied sign-in. Check application consent and provider access policy. |
| `provider_unavailable` | Discovery or sign-in setup failed, or the provider was disabled during the flow. Check issuer and backend access. |
| `redirect_invalid` | The requested post-login destination was not a local path. Restart from the application sign-in page. |
| `login_failed` | The provider response or account scope was invalid. Check the issuer, client, callback registration, and backend audit log. |

State records expire after about 10 minutes. Exchange codes are stored as SHA-256 hashes, expire after about 60 seconds, and are single-use. MongoDB TTL cleanup is asynchronous, and each request checks the explicit expiry time.

## Local Keycloak end-to-end run

The isolated test setup lives in `tools/sso/`. It uses Compose project `icpsso1`, Keycloak on host port `7801`, and the application frontend on `7800`. It does not publish MongoDB. See `tools/sso/e2e/README.md` for the browser run and teardown commands.
