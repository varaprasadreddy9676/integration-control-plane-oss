# Saved views

A saved view is a person's named filters, date range, sort and columns for one list. The delivery logs list supports them first (`list: 'logs'`).

- **Stored:** `saved_views`, one document per view, always with `orgId` and `ownerId`. Routes: `GET/POST /saved-views`, `GET/PATCH/DELETE /saved-views/:id`, all scoped to the caller's own user and organization (a request cannot name another).
- **Same rows and count:** a view keeps the list's own filters (status, integration, provider, event type, flow, error category, hour, day of week, grouping). `toLogQuery(view)` produces exactly the query the same filters make by hand, and the console sets the same filter state when a view opens, so the list and its count come from the same request. Free-text search and client addresses are never saved.
- **Relative dates:** saved as `today`, `yesterday`, `last_7d` or `last_30d` (whole days in the viewer's time zone, like the list's date picker), or a fixed range, or all time. Opening a view resolves the range as of now and the menu shows it ("Last 7 days (12 Dec 2026 to 18 Dec 2026)").
- **Private by default.** A private view is "not found" for everyone but its owner. Sharing with the organization needs the `views:share` permission (organization admins have it); only the owner can change or delete a shared view. Nothing is returned across organizations.
- Limits: 80-character names, unique per person and list, 50 views per person per list.
