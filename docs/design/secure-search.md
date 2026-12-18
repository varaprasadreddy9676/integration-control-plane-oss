# Secure search (phase 1: backend)

`GET /search?q=` and `POST /search { q }` search the caller's organization. Phase 2 wires it into the command palette once the new shell is in.

| Kind | Needs | Matches |
| --- | --- | --- |
| integration | `integration:view` | name, event type (3+ characters), or id |
| job | `scheduled:view` | name (3+ characters), or id |
| delivery | `logs:view` | exact delivery id, event id or correlation id |
| event | `event_catalogue:view` | exact event id, event type prefix (3+ characters) |

- **Permission per result:** each kind is searched only if the caller has its permission. The response lists the kinds searched, never the ones skipped.
- **Tenant-isolated:** every query is scoped to the caller's organization (`req.orgId`). API keys and portal sessions are refused.
- **Masked:** a result is a kind, an id, a title, a one-line subtitle and a link made of the record id. No payloads, recipients, credentials or target URLs are ever read into a result, and addresses, numbers and credentials inside a name show as `[masked]`.
- **Terms stay out of URLs, logs and analytics:** the term is removed from `req.query`, `originalUrl` and the request body before anything else can see it; the access log redacts `q` on `/search`; the response does not echo it; links hold only ids; `POST` keeps it out of the URL entirely. Responses are `Cache-Control: no-store`.
- **Identifiers are not searched.** An email address, phone number or credential as the term returns nothing and `restricted.reason = IDENTIFIER_NOT_SEARCHABLE`. The attempt is written to the audit log as `search.sensitive_lookup` with a short hash and the length of the term, never the term. Recipient lookup by approved exact-match fields is for when those fields are indexed; none are yet.
- **Broad queries are limited:** terms must be 2 to 64 characters; under 3 characters only exact ids match (`limited: true`); at most 5 results per kind; 30 searches a minute per person (then 429).
- **Not yet:** "results open with scope and filters intact" is the palette work in phase 2. Event results link to `/events?eventId=`, which the event audit screen will read then.
