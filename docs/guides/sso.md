# Optional OIDC single sign-on

Integration Control Plane supports an optional OpenID Connect (OIDC) sign-in using the authorization-code flow with PKCE (S256), `state`, and `nonce`. SSO is off unless `OIDC_ISSUER_URL`, `OIDC_CLIENT_ID`, and `OIDC_CLIENT_SECRET` are all configured. The backend uses the maintained `openid-client` v6 library for discovery, token exchange, and ID-token validation. It is dynamically imported from the CommonJS backend because v6 is ESM; the backend's Node minimum (`20.19`) supports this runtime, and Jest tests mock the library boundary so they make no provider network calls. The library verifies the token's issuer, audience, expiry, nonce, and signature against the provider's published keys.

The random `state` and PKCE verifier are stored in MongoDB with a roughly 10-minute TTL. State is also bound to a short-lived HttpOnly, `SameSite=Lax` cookie in the initiating browser, and the callback consumes the MongoDB record once. This prevents another browser from replaying an otherwise valid state.

The provider email must match an existing account (case-insensitive). That account must be active and, except for `SUPER_ADMIN`, have an organization assignment. SSO does not create accounts. `OIDC_AUTO_PROVISION_ROLE` is passed through for configuration compatibility, but auto-provisioning is not supported because the product has no safe rule for selecting an organization.

The `email` claim is required. `email_verified` must be `true`, except when it is absent and the configured issuer is a tenant-specific Microsoft Entra commercial-cloud issuer (`https://login.microsoftonline.com/{tenant-id}/v2.0`); in that case the tenant-specific issuer is accepted as the verification boundary. A `false` value is always rejected. Generic Entra issuers such as `common` and `organizations` do not get this exception. Google and other providers must return `email_verified: true`.

MFA is not implemented by this application. Administrators can require MFA in their identity provider's access policy; the application trusts the completed OIDC sign-in and does not inspect or enforce an MFA method claim.

## Environment variables

Set these values on the backend. The frontend asks `/auth/sso/config` whether to show the button and which label to display.

| Variable | Meaning |
| --- | --- |
| `OIDC_ISSUER_URL` | Provider issuer URL. Discovery reads the provider's `/.well-known/openid-configuration` metadata. For Entra, use the tenant-specific issuer URL, not `common` or `organizations`. |
| `OIDC_CLIENT_ID` | Client/application ID from the provider. |
| `OIDC_CLIENT_SECRET` | Client secret. Keep it in the backend environment only. |
| `OIDC_BUTTON_LABEL` | Text shown in “Continue with …”; defaults to `SSO`. |
| `OIDC_SCOPES` | Space-separated scopes; defaults to `openid email profile`. Keep `openid` and `email`. |
| `OIDC_ALLOWED_DOMAINS` | Optional comma-separated email-domain allowlist. Compared case-insensitively and applied to every SSO sign-in. |
| `OIDC_AUTO_PROVISION_ROLE` | Reserved, not supported. Users must already exist and have an org assignment. |
| `OIDC_REDIRECT_URI` | Optional exact callback URI override. When unset, the callback is `${FRONTEND_URL}/api/v1/auth/sso/callback`. |

No environment enables SSO by default. Root and demo Compose pass these variables through as empty defaults.

### Callback URLs to register

Register the exact URI sent to the provider; the scheme, host, port, path, and trailing slash must match. In root and demo Compose, Caddy/Nginx serve `/api/*` on the same host as the frontend, so the default callback works:

```text
https://<console-host>/api/v1/auth/sso/callback
```

For the demo, this is `https://${DEMO_DOMAIN}/api/v1/auth/sso/callback`. For the local laptop Compose stack, the frontend is on port `5175` and the API is directly exposed on port `3545`; set:

```text
FRONTEND_URL=http://localhost:5175
OIDC_REDIRECT_URI=http://localhost:3545/api/v1/auth/sso/callback
```

Then register `http://localhost:3545/api/v1/auth/sso/callback`. The API callback redirects the browser back to `http://localhost:5175/login/sso` after it validates the provider response.

## Google Cloud setup

1. In Google Cloud Console, select or create a project and open Google Auth Platform. Configure the app branding and audience/consent settings required for your organization.
2. Under **Clients**, create an OAuth client with application type **Web application**.
3. Add the callback URI from the section above under **Authorized redirect URIs**. Redirect URIs must match exactly. No JavaScript origin is needed for this backend authorization-code flow.
4. Save the client ID and secret as `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET`. Set `OIDC_ISSUER_URL=https://accounts.google.com`.
5. If an allowlist is configured, include the exact email domains of the existing accounts. Test with an account that Google marks `email_verified: true`.

Google's official guides: [Create an OAuth client ID](https://developers.google.com/identity/oauth2/web/guides/get-google-api-clientid) and [OAuth 2.0 for web server applications](https://developers.google.com/identity/protocols/oauth2/web-server).

## Microsoft Entra setup

1. In Microsoft Entra admin center, open **Entra ID → App registrations → New registration**. Choose the intended supported account type and tenant.
2. Under **Authentication**, add a **Web** platform redirect URI using the exact callback URI above.
3. Under **Certificates & secrets**, create a client secret and store its value as `OIDC_CLIENT_SECRET`. Set `OIDC_CLIENT_ID` to the Application (client) ID.
4. Set `OIDC_ISSUER_URL` to the tenant-specific issuer, for example `https://login.microsoftonline.com/<tenant-id>/v2.0`. Do not use `/common` or `/organizations` when relying on the missing-`email_verified` Entra exception.
5. Keep the default `openid email profile` scopes and ensure users have an email address available in the ID token. Entra may omit the `email` claim when it is unavailable; this implementation rejects a missing email. If the tenant emits `email_verified: false`, sign-in is rejected even for a tenant-specific issuer.
6. Use Entra Conditional Access or another identity-provider policy to require MFA if needed. That policy is managed by the identity provider; this product has no native MFA enrollment or enforcement.

Microsoft's official guides: [Register an application](https://learn.microsoft.com/en-us/entra/identity-platform/quickstart-register-app) and [Add a redirect URI](https://learn.microsoft.com/en-us/entra/identity-platform/how-to-add-redirect-uri).

## Troubleshooting

Failures return to `/login` with a short `sso_error` code. Provider error details and email addresses are not placed in the URL.

| Code | Message / next step |
| --- | --- |
| `user_not_found` | The email is not an existing account. Ask an administrator to create and assign the account. |
| `user_inactive` | The account is disabled. Ask an administrator to reactivate it. |
| `domain_not_allowed` | Add the user's domain to `OIDC_ALLOWED_DOMAINS` if it should be accepted. |
| `email_unverified` | Configure the provider to return a verified email. The app rejects false or missing verification except for a missing claim from a tenant-specific Entra issuer. |
| `state_invalid` | The sign-in was expired, had no state, or state was already used. Restart from the sign-in button. |
| `provider_denied` | The provider cancelled or denied sign-in. Check application consent and provider access policy. |
| `provider_unavailable` | Discovery or sign-in setup failed. Check the issuer URL and backend network access to the provider. |
| `redirect_invalid` | The requested post-login destination was not a local path. Restart from the application sign-in page. |
| `login_failed` | The provider response did not pass validation or the user account is missing required organization scope. Check issuer, audience, secret, callback registration, and backend audit logs. |

The callback state record expires after about 10 minutes. The exchange code is stored as a SHA-256 hash, expires after about 60 seconds, and can be used once. Both collections have MongoDB TTL indexes; TTL cleanup is asynchronous, and each request also checks the explicit expiry timestamp.
