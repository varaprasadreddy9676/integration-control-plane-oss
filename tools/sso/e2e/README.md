# Keycloak SSO end-to-end test

This test starts the application and Keycloak under Compose project `icpsso1`, then drives Chromium from a short-lived container on the same private Docker network. Only ports `7800` (application), `7801` (Keycloak), and `7802` (API) are published. MongoDB remains private. It uses no live Google, Microsoft, or GitHub services.

From the repository root:

```sh
docker compose -p icpsso1 -f docker-compose.yml -f tools/sso/docker-compose.sso-e2e.yml up -d --build
```

Wait for the Keycloak realm and application to become ready. The application prints a one-time setup code in the backend logs on an empty database. Copy that local code and run:

```sh
docker compose -p icpsso1 -f docker-compose.yml -f tools/sso/docker-compose.sso-e2e.yml logs backend
```

Then install the browser script dependencies inside the Playwright image and run it on the project network. Replace `<setup-code>` with the code printed by the backend:

```sh
docker run --rm --network icpsso1_integration-gateway-network \
  -v "$PWD/tools/sso/e2e:/work" -w /work \
  -e SSO_E2E_SETUP_CODE='<setup-code>' \
  mcr.microsoft.com/playwright:v1.56.1-noble \
  sh -lc 'npm ci --ignore-scripts && node run.mjs'
```

The run creates a test administrator, organization, and existing app account, then configures the Keycloak provider and an auto-join rule. It signs in the existing account, auto-joins the new account, refuses that account after its domain is removed from the allowlist, and verifies a disabled provider is absent from login options. The realm test credentials and OAuth client secret are local test values only.

Tear down only this project when the run is complete:

```sh
docker compose -p icpsso1 -f docker-compose.yml -f tools/sso/docker-compose.sso-e2e.yml down -v --remove-orphans
```
