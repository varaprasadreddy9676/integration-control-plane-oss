# Branding and appearance

The console is a product template, not a hard-coded skin. Everything a fork or
an organisation is likely to change lives in configuration.

## Appearance (per user)

Settings → **Appearance** (or the palette button in the top bar):

| Option | Values | Effect |
|---|---|---|
| Theme | Ledger, Graphite, Cobalt, Midnight, Contrast | Token pack: colours, status hues, rail. Layout never changes. |
| Mode | Light, Dark | Independent of the pack. |
| Density | Comfortable, Compact | Control and row heights. |
| Corners | Soft, Sharp | Radius tokens at the document root. |
| Action colour | Theme default, Blue, Violet, Indigo, Slate | Curated accents. Green/amber/red are excluded because they mean delivered/warning/failed. |
| Branding | see below | Organisation-wide, administrators only. |

The choice is stored per user and applied before first paint; it never travels
with integration data and never changes delivery behaviour. An action colour is
emitted as a scoped override on the Astryx theme wrapper (so components, Ant
Design controls, the top-bar action and the avatar all follow) and expressed
with `light-dark()` so both modes keep their contrast.

## Branding

Resolution order:

1. **Organisation** — `branding` on the `ui_config` document, edited in
   Appearance → Branding. Persisted through the existing
   `PATCH /api/v1/admin/ui-config` (a generic `$set`, so no schema change).
2. **Deployment** — environment variables read at build time:

   ```bash
   VITE_APP_NAME="Integration Gateway"
   VITE_WORKSPACE_NAME=""            # optional wordmark above the product name
   VITE_LOGO_URL=""                  # optional; the built-in mark is used otherwise
   ```

3. **Generic defaults** — `Integration Gateway`, no workspace wordmark, built-in
   mark.

An organisation value of `""` means "no wordmark", not "fall back to the
environment".

Applied to: the rail heading/subheading and logo, the login wordmark and hero
label, the mobile navigation header, and the browser title
(`Workspace · Product`).

## Notes

- No Integration Gateway, customer or deployment names are compiled into the console. A fork
  that sets the three environment variables above is white-labelled.
- The landing page (`features/landing/`) is a separate marketing site with its
  own copy and styles; it is not affected by console branding.
- Logo URLs must be reachable from the browser serving the console; inline data
  URLs work.
