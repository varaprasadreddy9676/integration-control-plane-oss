# Legacy removal inventory (for #40)

Taken from `main` at `ca7a808` (after #28), before #36 to #39 have merged. Read-only: nothing was changed. Numbers will fall as #36 moves screen families; re-take them before starting #40.

## The boundary today

`npx tsx scripts/antd-burndown.ts`: **185 files** import `LegacyAntdControls` (budget 185, so there is no headroom). Target for #40: 0.

| Where | Files that import `LegacyAntdControls` | Also use the older adapters (LegacyButton, LegacySpace, LegacyTypography, `adapters/*`) |
| --- | ---: | ---: |
| features/integrations | 64 | 38 |
| components (shared) | 15 | 1 |
| features/settings | 15 | 9 |
| features/stages | 14 | 9 |
| features/logs | 12 | 11 |
| features/dashboard | 11 | 9 |
| features/flowBuilder | 8 | 4 |
| features/admin | 6 | 5 |
| features/events | 6 | 6 |
| features/inbound-integrations | 6 | 5 |
| features/scheduled-jobs | 4 | 3 |
| shared | 4 | 1 |
| features/lookups, templates | 3 each | 3 each |
| app, features/integration-history | 2 each | 1 and 3 |
| 14 single-file families (alert-center, auth, bulk, help, scheduled, system-logs, system-status, versions, hooks, design-system, ...) | 1 each | mostly 1 |

Which Ant Design pieces are pulled through the boundary (import count): Space 74, Card 40, Input 39, Select 38, Form 33, Modal 32, App 29, Tooltip 28, Divider 27, Switch 21, Collapse 17, message 17, Row 16, Col 16, Grid 14, Dropdown 14, InputNumber 12, Drawer 11, Badge 7, Popconfirm 7, Radio 7, then 5 or fewer each: Spin, Table, DatePicker, Descriptions, List, Timeline, Popover, Checkbox, Skeleton, Statistic, Segmented, Result, Upload, AutoComplete, Progress, Avatar, ConfigProvider, Breadcrumb, Steps, Flex, Pagination. The hardest to replace are **Form (33)**, **Table (5, but behind `ModernTable`)**, **DatePicker (5)** and **Modal/Drawer (43)**; Space, Divider, Row/Col/Grid and Card are layout and can go with the family moves.

## Direct `antd` imports outside the boundary

Twelve files, all expected: `LegacyAntdControls.ts`, `LegacySpace.tsx`, eight in `components/common/adapters/` (Checkbox, Divider, Input, InputNumber, Radio, Select, Switch, Tooltip), `design-system/theme/antd-theme.ts` and `utils/confirm-action.tsx` (the last two are the pinned exceptions in `antd-burndown.ts`).

## What else keeps Ant Design installed

- `package.json`: `antd`, `@ant-design/icons`, `@ant-design/v5-patch-for-react-19`, `@types/antd`.
- **`@ant-design/icons` is not imported by any source file**, so it can be removed now (to be checked against the bundle). `@types/antd` is a stale stub package and can go with the last `antd` import.
- `main.tsx` and `tests/setup.ts` import the React 19 patch; both go with `antd`.
- `.ant-` selectors: 371 CSS lines across `design-system/theme/{global (196), product-foundations (118), responsive-dashboard (36), motion (10), surfaces (3)}.css`, `features/auth/login.css` (2) and `stage-editor-drawer.css` (6); plus `.ant-` class references in `ModernTable.tsx`, `LogsRoute.tsx`, `useIntegrationKeyboardShortcuts.ts` and the adapter tests.
- Tests that import `antd` directly or assert `.ant-*` classes (252 files mention `antd` or the boundary in total, including tests).

## Old URLs that must keep working

Routes in `app/App.tsx`: 66, with only two redirects today (`/` to `/dashboard`, `/inbound-integrations` to `/integrations?tab=inbound`) and a catch-all to `/dashboard`. #29 (new shell with five destinations) and #36 will move or rename pages, so the redirect table should be built from this list, then checked by a test that visits every one:

`/dashboard`, `/integrations`, `/integrations/:id`, `/inbound-integrations(/:id)`, `/flow-builder` (`/new`, `/:integrationId`), `/events` (`/catalog`), `/lookups` (`/stats`, `/:id`), `/logs` (`/:id`), `/dlq`, `/scheduled`, `/scheduled-jobs` (`/:id`), `/alert-center`, `/system-logs`, `/templates` (`/new`, `/:id`), `/examples`, `/bulk`, `/versions/:integrationName`, `/settings` and its ten sub-pages (`appearance`, `event-source`, `mysql-pool`, `backups`, `updates`, `sending`, `health-check`, `sender-profiles`, `providers`), `/admin/*` (users, orgs, roles, api-keys, permissions, rate-limits, audit-logs, user-activity, storage, system-status, instance/:section?, components), `/status/system`, `/help` (`/lookup-guide`), `/docs` (`/:slug`), `/portal/launch`.

Deep links that carry state must also survive: `/logs?...` filters, `/logs/:id`, `/integrations?tab=inbound`, saved views and search links once #37 and #38 land.

## Risks for #40

1. **No headroom:** the burndown budget is at 185 of 185, so any new `LegacyAntdControls` consumer fails the check. #36 should lower the budget as it goes, so it cannot rise again.
2. **Form** is the largest single dependency and the likely blocker for "no `antd` remains"; if it cannot be replaced, #40 allows one documented exception.
3. `design-system/theme/global.css` holds 196 `.ant-` lines that probably restyle components still on screen; removing them before the screens move would change what people see.
4. Four dependencies (#36 to #39) are open, so numbers here are an upper bound.

## Performance baseline

`docs/perf/baseline-2026-12.json` is the phase 0 baseline. A fresh run on current main (`PERF_NAME=pre-removal-2026-12`) was started with the default settings, which include 30 minutes idle, so it takes about 35 minutes. Its result is written next to the baseline when it finishes, and #40 reruns it after removal to publish the comparison.
