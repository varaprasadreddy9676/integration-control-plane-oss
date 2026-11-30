# Integration Gateway: Signal

**Status: Challenger proposal, not the current UI contract.** Compare this direction with [Console Design Rules](console-design.md). Nothing here authorizes an implementation, migration, or deploy. The supplied Insights & Analytics screenshot is a visual reference, not a product requirements document. The typefaces, color values, and dimensions below are design proposals, not claims about the original image.

## 1. Visual Direction

The reference feels like a designed product because almost everything is neutral until something deserves attention. It pairs near-black editorial typography with white and soft gray planes, crisp local controls, and a small set of vivid data accents. The KPI row has a consistent internal composition; the charts below it have different silhouettes because they answer different questions. Recreate that rhythm, not its clinical terminology, exact chart shapes, or outer presentation frame.

**Signal** proposes a light-first, near-monochrome workspace. Against it, a peridot-green primary action, a clearly highlighted data series, and real failure states carry visual weight. This is a deliberate alternative to the current indigo shell and blue-primary styling. Test the **light rail** as the challenger; keep the approved indigo rail as the comparison, rather than mixing both directions in a single screen. Use dark mode as a designed peer, not a color inversion.

- **Brand:** Use the existing integration mark or a purpose-built Gateway product mark once approved. Reserve visual personality for this mark, dashboard numerals, meaningful chart treatments, and a handful of utility illustrations. No decorative gradients across workspaces, placeholder mascot, browser-in-browser frame, or decorative charts.
- **Contrast:** Near-black headings, distinctly readable secondary type, and low-contrast decorative separators. Control outlines, focus rings, and error/status cues must remain discernible; a faint panel border is not a substitute for a usable field boundary.
- **Density:** An overview earns room for composition; an editor or log list earns room for work. Do not increase every radius, font size, and gap to mimic the screenshot.

## 2. Foundations

### Color

These are initial theme swatches. Read values through semantic tokens, never through literals in route CSS. Validate actual foreground/background pairs, including hover, disabled, and selected states, before freezing the palette.

| Semantic role | Light | Dark | Use |
|---|---|---|---|
| Workspace | `#F7F8F6` | `#101310` | Base behind content |
| Surface | `#FFFFFF` | `#191D19` | Inspector, chart panels, menus |
| Subtle surface | `#F0F2EE` | `#242A24` | Search field, hovered rows, secondary grouping |
| Text | `#181C18` | `#F1F4EE` | Headings, fields, numerals |
| Secondary text | `#535D54` | `#B0BAAE` | Labels and supporting data |
| Decorative divider | `#DDE2DA` | `#363F36` | Grouping, not the only control boundary |
| Control boundary | `#7D877C` | `#768475` | When an outline identifies the control |
| Primary action | `#2E690E` with white | `#A4D86B` with `#182410` | Save, Create, or the current primary command |
| Accent selection | `#E8F3DD` with `#244F13` | `#283B22` with `#C4E5A7` | Selected row or light navigation highlight |
| Focus | `#387016` | `#B1E181` | Visible ring, including on tinted surfaces |
| Success | `#176344` on `#E4F3EA` | `#91DEB4` on `#19372A` | Delivered, healthy |
| Warning | `#845100` on `#FFF1D9` | `#F8CD83` on `#3B2B17` | Degraded, caution, partial result |
| Error | `#B42338` on `#FCE9EC` | `#FFACB9` on `#3B2027` | Failed, destructive, invalid |
| Information/link | `#2858B5` | `#9BB9FF` | Standard links and informational context |

Use black or near-black for ordinary selected tabs with an underline or a clear background change; not every active element needs green. A green primary button is a brand action, not evidence of success. Status always carries text; pending/skipped are neutral by default, retrying is informational, and abandoned uses the agreed failure vocabulary with its own label. Add explicit `on-accent`, `accent-hover`, `accent-pressed`, `selected-hover`, and all status foreground/background pairs in the theme, not through page-specific opacity overrides. Use a separate categorical chart palette: evergreen, blue, violet, burnt orange, and stone, supplemented by direct labels, markers, or patterns. Never map an arbitrary category to the failure palette in a status chart.

### Typography and Numbers

**Inter** for titles, controls, and data; **JetBrains Mono** only for source code, trace IDs, HTTP tokens, and payloads. The reference suggests this neutral, slightly editorial character; there is no need to download an unrelated font to get it. Load fonts locally through the existing package setup. Keep tracking at zero and fix wrapping through layout, not viewport-scaled type.

| Role | Size / line | Weight | Treatment |
|---|---|---|---|
| Caption | 12 / 16 | 400-500 | Secondary metadata, time scope, chart labels |
| Body | 13 / 20 | 400 | Table values, helper text, descriptions |
| Control | 14 / 20 | 500-600 | Form labels, buttons, navigation |
| Section | 16 / 22 | 600 | Panel headings and subheads |
| Page title | 20 / 26 compact; 24 / 30 regular | 650-700 | Editor and list vs. overview; no route-specific sizes |
| Headline KPI | 36 / 42 desktop; 28 / 34 phone | 650-700 | Dashboard-only semantic roles |

Use tabular numerals for comparable values, right-align numeric table columns, and put units beside values rather than burying them in legends. Use consistent date, latency, percent, timezone, and missing-value formats. Define truncation rules for large values: compact in a KPI with the exact value available in accessible detail; never silently abbreviate patient, entity, or integration identifiers.

### Space, Shape, Icons and Motion

- Use the 4px spacing scale: 4-8px within a control group, 12-16px between related elements, 24-32px between sections. Target 24px desktop and 16px phone page gutters; align page header, toolbar and data edges. Use one grid with shared tracks, not independent card widths.
- Use 4px corners for dense form controls, 8px for bounded modules, menus and inspectors. Use surfaces and dividers for structure; save elevation for menus, dialogs and floating panels. No cards inside cards.
- Use the shared Lucide-backed icon source. Standard operational icons are 16-20px with a consistent stroke. One purposeful category icon per KPI is enough. Icon-only commands need accessible names and a tooltip; destructive controls must be identifiable without hover.
- Target 36px standard controls and 40-44px touch targets for common phone actions. Compact desktop data rows may use 36-40px height; do not make touch rows tiny. Use short motion for opening, selecting, and confirming, with a reduced-motion equivalent. Do not animate every number on polling updates or reorder a list while a user is reading it.

## 3. Shell and Page Grammar

- Shared header: organization/environment at the start; search as the flexible central region; utilities and account at the end. Show the username followed immediately by labeled **Log out**, with Log out last, including on phones. Collapse secondary utilities before shrinking the core controls. Distinguish application actions such as Create from the primary action within a page; keep the global action quiet when Save or a key operational command is in focus.
- Use one labeled rail by default. Prototype the reference's icon rail plus contextual navigation **only** for genuinely different app areas or deep admin sections, and only on wide screens; a permanent duplicate rail is not the default. On phones use one drawer with clear labels, selected state and a close control. Keep org switching and cross-tenant route protection unchanged.
- Every route chooses a page template: **Overview**, **List**, **Inspector**, **Configuration**, **Canvas**, or **Standalone**. Use a breadcrumb only when it helps orientation. Page title and one leading action come before the data or editor. Tabs choose views; filters scope a view; menus hold secondary commands. Place controls next to the content they affect.
- 1200px and wider: use a full labeled sidebar and split inspectors where both panes remain useful. Below that, choose compact rail or drawer according to existing shell breakpoints; prefer an overlay/details route over an unusably narrow split. At phone widths, stack the workspace while retaining each screen's primary action, row summary and current scope. Test real content at the boundary, not just a viewport number.

## 4. Dashboard Blueprint

**First viewport: establish scope, health, and the next investigation.** Use a title row with organization and last update; a single filter row for time, provider and integration; then a four-metric strip: **Deliveries, Delivery success, Failed deliveries, and p95 latency**. Use a stable icon/label/value/context grid inspired by the screenshot. If p95 is not available for a query, show a clearly labeled available measure or an unavailable state, never relabel an average as p95. Percentages show numerator and denominator in detail. The failed KPI opens logs with the same supported scope and time range. Changes compare equivalent periods only; explicitly label percentages vs. percentage points. Avoid giant tiles when the workspace narrows; use a 2-by-2 phone layout.

**Second band: give the data different shapes on purpose.**

| Module | Visual treatment | Operator question |
|---|---|---|
| Delivery trend | Wide time series. Dots or a targeted fill highlight incidents; minimal gridlines; an explicitly labeled target line only if defined. Select a time bucket to open matching logs. | When did delivery behavior change? |
| Outcome mix | Compact horizontal proportional bar with directly labeled counts and shares; show the exact breakdown alongside it. | How much was delivered, failed, skipped, or still pending? |
| Needs attention | Ranked rows, not mini cards. Show failing integration, failure count/rate, last seen and a direct path to its filtered logs. | What should I inspect first? |
| Provider / integration comparison | A compact table with inline bars or sparklines only where values are comparable, with exact numbers and clear sorting. | Is one route or provider driving the problem? |
| Execution breakdown | Ordered bars or a labeled step timeline for stages with real data. Show dropped, skipped, and retried outcomes with their counting rules. | Where in the pipeline does the failure occur? |

On wide screens, lead with trend and Needs attention side by side, then outcome mix and comparison below. On phones, put the first actionable health issue directly after the metric strip and stack diagnostics. On sparse data, switch to a labeled summary or simple chart instead of drawing a mostly empty plot. Never copy the reference's flower chart, use colored area to imply false proportions, or mark a denominator-free metric as 100%. All chart/table views share the same time and filter semantics; independent scope must be labeled. If an aggregate is partial, delayed, or absent, say so.

Visually, the screenshot's strongest moments are the single highlighted bar, the faint 100% track, and the tiny in-row chart next to a large number. Borrow that technique for incident emphasis and compact comparisons, not as decoration. Prefer a single annotation with a reason and timestamp to a background of competing colored accents.

## 5. Screen-by-Screen Application

| Screen or subflow | Template | Design and rhythm |
|---|---|---|
| Dashboard and its overview, errors, latency, deliveries and source-specific views | Overview | Follow the blueprint. Supporting views reuse metric definitions and filter scope, not another copy of the dashboard header. |
| All Integrations and inbound/outbound/scheduled list modes | List | Name and state first, target/provider and activity second. One search/filter toolbar, create as the page action, row actions in overflow. Distinguish direction by text or icon, not a chip for every attribute. |
| Inbound create and edit | Configuration | Group identity, endpoint or provider, request policy, authentication, transforms and review. Use pairwise fields where they compare well. Guide creation with next-step affordances, but let editors jump freely. Keep Test tools separate from Save. |
| Outbound create, view and edit | Configuration | Show event, target and status immediately in read mode. Expose delivery, security, transform and reliability in clear sections. Keep Classic/Steps and single/multi-action options available but visually secondary. Hero action is Edit or Save, not both. |
| Flow Builder list, new and edit | List / Canvas | Put the canvas first with an unframed workspace, compact node palette and contextual inspector. Selection, run state and validation have distinct indicators. On phones prioritize viewing/inspecting; avoid squeezing desktop panels together. |
| Delivery Logs and log detail, including HTTP, HL7, script output and follow-up | Inspector | Keep results beside the selected record on desktop; use a full-width inspector on phones. Show failure reason and stage first, supporting data below. Preserve list filters, selection, scroll and focus. JSON validation is not a runtime dry run. Replay stays separately labeled and guarded. |
| Event Audit, System Logs, DLQ, Alert Center | List / Inspector | Reuse compact timeline/table patterns. Primary row is what happened, where, and when. Distinguish delivery failure, event rejection, queue recovery and system warnings. Confirmation for retry/replay/delete must state the consequence. |
| Delayed Deliveries and Scheduled Jobs list/history | List / Inspector | Separate next run, last outcome and schedule in readable columns. Show overdue/failing work ahead of neutral detail without mixing different states into one metric. |
| Scheduled job editor | Configuration | Group schedule, script or data source, variables, output and history. Explicit timezone and next run. Distinguish Dry run from Execute now; never echo a saved secret in a preview. |
| Event Catalog and schema/sample detail | List / Inspector | Search by event and source; drill into schema, example and usage. Put copy next to its source and show validation errors alongside the field or editor. |
| Templates, template creation/detail and version history | List / Configuration | Use restrained rows for management and a small set of cards only if each item needs a preview to compare. Show provenance, version, current state and clear review/restore actions. |
| Lookup Tables, mapping detail and lookup statistics | List / Configuration / Overview | Prioritize source and target values first. Dense rows, simple import/export affordances, flat mapping form. Stats show coverage and unmapped values, not just totals. |
| Bulk Operations | List / Configuration | Make selection scope explicit, preview the change, show per-record success/error results, preserve export filters and permissions. |
| Organization, event source, MySQL pool, sender profiles and providers | Configuration / List | Use sections with stable label/value alignment. Dividers separate real boundaries. Keep test-connection feedback local to the relevant settings. |
| Admin users, organization directory, roles, permissions and API keys | List / Configuration | Favor readable role and scope tables over badges. Keep sensitive actions explicit and audit-friendly. Permission denial is neutral, not an error state. |
| Admin rate limits, audit logs, user activity, storage and system status; standalone status | List / Overview | Use summaries where they show real health or capacity and compact lists where investigation starts with a record. Keep environment and scope obvious. Standalone status has no tenant-switch chrome it cannot use. |
| Help, lookup guide, docs and versioning guide | Standalone / Documentation | Readable line length, restrained navigation, well-formatted code examples and stable anchors. Use the same typography and semantic surfaces without forcing the console shell onto public docs. |
| Login, portal launch, embedded views, loading and denied routes | Standalone | Same brand and state vocabulary with minimal distractions. Keep credential handling, redirects, scope boundaries and embedded behavior unchanged. |

## 6. Interaction Contracts

- **Lists and search:** Stable rows during refetch; distinguish an initial load, a background refresh, no matches, and a failed request. Keep structural skeletons the same size as the content. Reflect applied filters in URL where already supported; expose clear/reset and never show another organization's cached state during a switch.
- **Forms:** One persistent action area that does not obscure fields. Unchanged, dirty, validating, saving, saved, and failed states must be distinguishable. Validation leads to the relevant section/field, even if it was collapsed. Confirmation for discard remains conditional on real changes.
- **Inspectors:** Focus moves into the opened inspector and returns to the triggering row on close. Document keyboard navigation and disable shortcuts while typing. Keep long codes and payloads selectable, independently scrollable, permission-aware, and copyable without revealing credentials.
- **Status and errors:** Use neutral text or a small dot with a label. Keep destructive confirmations focused. A toast can confirm completion, but fields and panes retain actionable errors. No state relies on color, hover, animation, or icon recognition alone.

## 7. Implementation and Acceptance

1. **Prototype in isolation.** Keep the incumbent theme and introduce Signal as a review-only Astryx variant or isolated preview with the same synthetic data and workflows. No public deployment or default theme change for comparison. Use the existing theme provider, compatibility adapters and shared templates; record any parity gap in [Design System Gaps](design-system-gaps.md).
2. **Prove the whole visual direction with three screens.** Compare the same light/dark dashboard, selected Delivery Logs inspector, and configuration editor against the incumbent. Include an empty/error dashboard, populated log list, long integration name and phone editor. Review the actual screenshots before expanding. Run the same tasks in both designs: find a failing provider, identify the failed step, and find/save a configuration change in the fixture. Compare correctness, time, and unwanted scrolling or view switching.
3. **Implement once, apply by family.** Move token changes into the Astryx theme, derive compatibility styles from it, then update shared header, tabs, list/inspector and editor primitives. Build Dashboard and monitoring next, followed by editors, resources/settings/admin, then standalone states. Keep routes, API contracts, permissions and delivery behavior stable. No visual restyle justifies a backend migration.
4. **Verify before rollout.** Reconcile all routes from the app router with the [capture harness](../frontend/scripts/capture-review.mjs); its existing matrix is a starting point, not proof that all flows or states are covered. Capture light/dark desktop and phone, sweep at 320/390/768/1024/1440px, and include drawers, menus, validation, actual access states, long content and realistic data density. Inspect images, then test keyboard focus, reduced motion, full logout visibility, contrast (4.5:1 normal text; 3:1 for relevant non-text controls), no document overflow, no overlapping actions, and scope/scroll retention. Run frontend typecheck, lint and consistency ratchet, tests, and build.
5. **Record evidence and release only when approved.** Update [progress](ui-overhaul-progress.md) and [verification evidence](ui-overhaul-report.md) separately. Distinguish a screenshot pass, a fixture workflow pass, and a validation environment pass. Promotion to production is a separate, authorized step after validation using the supported deployment runbook.

**Decision gate:** Adopt Signal only if the side-by-side results show a noticeably more coherent appearance **and** the busiest operational workflows retain or improve usability. Approve the dashboard composition and light/dark palette together with the log and editor density; avoid accepting a dashboard mockup that cannot scale to the rest of the console.
