# First-run UI proof

Historical first-run UI proof: 2026-11-30, local throwaway Compose project `icpfirstrun`; the current no-`.env` end-to-end delivery proof is [quickstart-proof.md](quickstart-proof.md).

## Environment

- Started from an empty local secrets volume with no repository `.env` file.
- Compose project: `icpfirstrun`; browser port `5980`; API port `5943`.
- Used only this throwaway project. It was stopped and its volumes removed after capture.
- Setup code and generated credentials are intentionally omitted from this transcript and screenshots.

## Browser and event transcript

1. `docker compose -p icpfirstrun up -d --build` completed and the public setup wizard opened at `http://localhost:5980/integration-gateway/setup`.
2. Created the first super administrator in the browser.
3. Created the organization in the browser.
4. Selected **Connect an event source**. The wizard enabled HTTP push and showed the organization-scoped endpoint and a one-time API key with copy controls.
5. Sent a sample `ORDER_PLACED` event with the displayed `X-API-Key` using curl. The API returned HTTP `202`.
6. Confirmed event `push-1-ORDER_PLACED-ebe07048-308e-4047-854f-cf2ab211605f` appeared in the console's Event Audit.

The Event Audit row is **Skipped** (`NO_WEBHOOK`) because a new organization has no outbound integration configured. This proves browser setup, HTTP intake, and console visibility; it does not prove outbound delivery. Configure an outbound integration in the console to deliver events to a destination.

## Screenshots

- [01-admin-light.png](quickstart-ui-proof/01-admin-light.png) — administrator form, light theme
- [01-admin-dark.png](quickstart-ui-proof/01-admin-dark.png) — administrator form, dark theme
- [02-organization.png](quickstart-ui-proof/02-organization.png) — organization step
- [03-starting-point.png](quickstart-ui-proof/03-starting-point.png) — starting point choices; Examples was absent in this earlier build; the gallery is included in the current build
- [04-setup-complete.png](quickstart-ui-proof/04-setup-complete.png) — HTTP push endpoint and key masked in the evidence
- [05-event-console.png](quickstart-ui-proof/05-event-console.png) — received event in Event Audit
