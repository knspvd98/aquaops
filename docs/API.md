# AquaOps API Reference

All endpoints accept and return JSON unless noted (`multipart/form-data` for attachments, `text/csv` for CSV exports, `application/octet-stream` for SQLite backup downloads). Authenticated endpoints require `Authorization: Bearer <token>`.

## Concurrency & Idempotency Contract

- **Optimistic concurrency (mandatory)**: mutating work orders (`PATCH /api/work-orders/:id`, `POST .../assign-crew`, `POST .../auto-assign`, `POST .../auto-route`, `POST .../review`), work-order checklists (`POST /api/work-orders/:id/checklist`, `PATCH /api/work-orders/:id/checklist/:itemId`, `DELETE /api/work-orders/:id/checklist/:itemId`), incidents (`POST /api/incidents/:id`), and outages (`PATCH /api/outages/:id`, `POST /api/outages/:id/addresses`, `POST /api/outages/:id/addresses/:addressId/restore`, `POST /api/outages/:id/cancel`) requires `expectedRevision` (or `revision` on incident actions).
  - Missing or invalid revision → HTTP `400` (`REVISION_REQUIRED`).
  - Stale revision → HTTP `409` (`REVISION_CONFLICT`) returning `{ error, code: "REVISION_CONFLICT", current }` (plus `checklist` on checklist conflicts) with the latest authoritative server record so clients can reload or reconcile without silent overwrites.
- **Idempotency**: `POST /api/work-orders`, `POST /api/work-orders/:id/reports`, `POST /api/work-orders/:id/messages`, and `POST /api/work-orders/:id/attachments` support `Idempotency-Key` (8–120 safe characters) to safely retry mobile/offline submissions without duplicating records, files, or notifications (`Idempotent-Replay: true` header on replay).

## Authentication & Onboarding

- `GET /api/organizations/:slug` — resolve public organization display info for resident sign-up.
- `GET /api/public/outages/:slug` — public-safe active/scheduled outage feed for a utility organization (zero internal IDs, internal notes, or private telemetry).
- `GET /health` — returns the API compatibility version, application version and SQLite schema version.
- `GET /api/admin/diagnostics` — administrator view of worker checks, organization escalation count and delivery queue states.
- `GET /api/onboarding/status` — reports whether organization provisioning is available.
- `POST /api/onboarding/organizations` — create an isolated utility tenant, its initial administrator, and optional first-run configuration (`country`, `region`, `city`, `center`, `zoom`, `timezone`, `defaultLanguage`, `currency`, `measurementSystem`, `addressFormat`, `servicesEnabled`, `workingHours`, `tileUrl`, `territories[]`, `crews[]`, `categories[]`, `enabledChannels[]`) when the host permits provisioning. By default, only a deployment without users can provision its first organization.
- `PATCH /api/auth/preferences` — update the signed-in user's personal language preference (`en`, `ru`, or empty to follow organization default) without modifying organization settings.
- `POST /api/auth/register` — create a resident account in an active organization.
- `POST /api/auth/login` — authenticate and issue a 12-hour bearer session.
- `GET /api/auth/me` — return the authenticated user profile and organization metadata.
- `POST /api/auth/logout` — revoke the current session.
- `POST /api/auth/change-password` — verify current password and rotate credentials.
- `GET /health` — unauthenticated service readiness check.

## Administration, Categories & Audit (Admin / Staff Roles)

- `GET /api/admin/users` — list organization users and active session counts.
- `POST /api/admin/users` — provision staff or crew account with one-time password.
- `PATCH /api/admin/users/:id` — activate or block user and revoke sessions.
- `POST /api/admin/users/:id/reset-password` — issue one-time password and revoke sessions.
- `PUT /api/admin/workspace-settings` — update organization region, map center, timezone, language, currency, units, address convention, and GIS overlays. Omitted settings retain their saved values.
- `POST /api/admin/crews` & `PATCH /api/admin/crews/:id` — manage field crews, vehicles, responsible master, specializations, equipment, shift names/hours, and home districts.
- `POST /api/admin/service-accounts` & `PATCH /api/admin/service-accounts/:id` — create and maintain subscriber accounts with explicit `billingSource` (`external_sync` | `unavailable`), `serviceTypes`, and `commPreferences`.
- `GET /api/categories` — list organization Water Supply (ХВС) & Sewer (Водоотведение) categories and SLA response/resolution targets.
- `POST /api/admin/categories`, `PATCH /api/admin/categories/:id`, `DELETE /api/admin/categories/:id` — manage bilingual RU/EN categories, service domains (`water_supply` | `sewer` | `general`), default priority, and SLA targets.
- `GET /api/admin/audit-logs?q=&entityType=&limit=` — searchable organization audit log explorer.
- `GET /api/admin/backup` — stream an online SQLite backup on an opted-in, single-organization deployment. Returns `403 HOST_BACKUP_REQUIRED` for shared deployments or when the feature is disabled. Host operators can back up the whole deployment with the CLI.
- `GET /api/admin/system/overview` — administrator-only infrastructure snapshot: SQLite engine & WAL sizes, schema version (`21`), runtime uptime, and tenant record counts (users, active sessions, crews, service accounts + linked taps, pressure zones, nodes, pipes, work orders, outages, audit events).
- `POST /api/admin/system/integrity-check` — execute SQLite `PRAGMA quick_check` and log the result to the audit trail.
- `POST /api/admin/system/purge-sessions` — remove expired user sessions from SQLite.
- `GET /api/admin/system/backups`, `POST /api/admin/system/backups`, `GET /api/admin/system/backups/:filename` — create, list, and download consistent online SQLite backups (single-organization safety enforced).
- `POST /api/admin/users/:id/revoke-sessions` — immediately revoke all active bearer sessions for a user.
- `PATCH /api/admin/organization` — rename the current utility organization.

## Water Network Topology & Engineering GIS

Operational endpoints below require an authenticated operational role (`dispatcher`, `supervisor`, `admin`, or `crew`; residents receive `403`). Mutating topology endpoints require `admin`.

- `GET /api/network/topology` — full tenant water network graph: `zones[]`, `nodes[]` (with `linkedAccounts` count and elevation-based `estimatedPressure`), `pipes[]` (with computed break `risk`), `summary`, and `validation`.
- `POST /api/network/trace/isolation` — compute shutoff boundary for `{ pipeId | nodeId, inoperableValveIds[] }`. Returns `valvesToClose[]`, `bypassedValves[]`, `affectedPipeIds[]`, `isolatedNodeIds[]`, `downstreamDryNodeIds[]`, `outOfServiceHydrants[]`, `affectedAccounts[]`, and `accountBreakdown`.
- `POST /api/network/trace/complaints` — correlate open water-supply work orders (no water / low pressure / leak) against the network graph and return ranked upstream suspect pipes/valves covering the complaint cluster.
- `PATCH /api/network/nodes/:id/valve-state` — update operational valve state (`open` | `closed` | `partially_open` | `inoperable`) with optional `notes`.
- `POST /api/network/nodes/:id/verify` — field-crew GPS & technical verification of a node (`location`, `elevationM`, `depthM`, `valveState`, `notes`), stamping `verifiedAt` and `verifiedBy`.
- `GET /api/network/export/geojson` — download the current organization topology as a GeoJSON `FeatureCollection` (zones, pipes, nodes).
- `GET /api/network/export/epanet` — download the current organization topology as a standard EPANET 2.2 `.inp` hydraulic model file.
- `POST/PATCH/DELETE /api/admin/network/zones`, `/api/admin/network/nodes`, `/api/admin/network/pipes` — admin CRUD for pressure zones/DMAs, network nodes, and pipe segments.
- `POST /api/admin/network/import` — multi-format topology & account importer (`format`: `geojson` | `epanet` | `csv_nodes` | `csv_pipes` | `csv_accounts`; supports up to 10 MB JSON payloads, EN/RU GIS attribute auto-mapping, endpoint snapping `snapToleranceMeters`, and optional `replaceExisting`).
- `POST /api/admin/network/generate-starter` — generate a validated starter municipal water network (3 pressure zones, looped mains, valves, hydrants, pumps, service taps) centered on any `{ centerLat, centerLng, cityName }`.
- `POST /api/admin/network/auto-link-accounts` — match service accounts to their nearest `service_tap` node within `maxDistanceMeters` so isolation traces identify affected customers automatically.
- `GET /api/admin/network/validate` — run topology QA checks (missing water sources, disconnected nodes, missing elevations, inoperable valves, unlinked customer accounts).

## Work Orders (CMMS), Checklists & Drafts

- `GET /api/work-orders` — role-scoped work-order list including attachment counts, checklist progress, and CMMS fields.
- `POST /api/work-orders` — create a work order (residents cannot set priority, assignment, source, or initial status). When `dueAt` is omitted, category SLA takes precedence over the configured priority SLA. Accepts optional `workType`, `serviceDomain`, `responsibleMasterId`, `plannedStartAt`, `plannedEndAt`, `equipmentRequired`, `checklist[]`, `district`, `dueAt`, `assetId`, `serviceAccountId`.
- `PATCH /api/work-orders/:id` — update work order (**requires `expectedRevision`**). Supports `status`, `priority`, `workType`, `assignedCrewId`, `assignedDispatcherId`, `responsibleMasterId`, `assetId`, `plannedStartAt`, `plannedEndAt`, `holdReason`, `holdNotes`, `equipmentRequired`, `fieldObservations`, `followUpRequired`, `followUpNotes`, `resolutionNotes`, `materialsUsed`, `dueAt`, `district`. Auto-sets `actualStartAt` on `on_site`. Crews may update only their assigned jobs following the ordered field workflow (`assigned → en_route → on_site → resolved`) plus field observations, hold details, and follow-up flags.
- `POST /api/work-orders/:id/review` — supervisor/admin review (`approved` | `rework_requested` with notes; **requires `expectedRevision`**).
- `POST /api/work-orders/:id/follow-up` — create a linked follow-up work order inheriting location, district, and asset context.
- `POST /api/work-orders/bulk-assign` — bulk assign multiple work orders to a field crew.
- `GET /api/work-orders/address-history?address=&district=&category=&lat=&lng=&assetId=` — staff-only history at normalized address plus multi-signal `candidates[]` for related/duplicate active incidents with transparent `score` and `reasons[]`.
- `GET /api/work-orders/:id/checklist`, `POST /api/work-orders/:id/checklist`, `PATCH /api/work-orders/:id/checklist/:itemId`, `DELETE /api/work-orders/:id/checklist/:itemId` — checklist CRUD (**mutations require `expectedRevision`**; strict JSON boolean `completed`; increments work-order revision and writes audit events).
- `GET /api/work-orders/:id/reports` & `POST /api/work-orders/:id/reports` — view or aggregate additional resident calls onto an existing work order (`Idempotency-Key` supported).
- `GET /api/work-orders/:id/dispatcher-suggestion` & `POST /api/work-orders/:id/auto-route` (workload-only routing; requires `expectedRevision`).
- `GET /api/work-orders/:id/assignment-suggestion` & `POST /api/work-orders/:id/auto-assign` (supports workload or territory/specialization ranking, and requires `expectedRevision`). Manual policy omits the recommendation and rejects auto-assignment with `409 MANUAL_DISPATCH_POLICY`.
- `POST /api/work-orders/:id/assign-crew` — explicit dispatch to an active crew in the same organization (requires `expectedRevision`).
- `GET /api/work-orders/:id/audit` — staff-only audit trail for a work order.
- `GET /api/intake-drafts/:key`, `PUT /api/intake-drafts/:key`, `DELETE /api/intake-drafts/:key` — authenticated per-user, per-organization persistent intake draft storage (24-hour TTL).

## Incidents & Service Restoration

- `GET /api/incidents?status=&priority=&dispatcherId=&q=&from=&to=&address=&district=&lat=&lng=&assetId=` — list incidents with filtering and optional multi-signal `suggestions[]`.
- `POST /api/incidents` — open a new incident (`reported` status, generated `INC-YYYYMMDD-XXXXXX` reference, optional initial `orderId` and `assetId`).
- `GET /api/incidents/:id` — full incident record including `allowedTransitions`, linked `work[]`, `reports[]`, `assets[]`, `outages[]` (with per-address restoration status), `handovers[]`, and `timeline[]`.
- `POST /api/incidents/:id` — perform a revision-checked (`revision` required) incident action (`transition`, `update`, `link`, `unlink`, `link_asset`, `unlink_asset`, `outage`, `restore`, `handover`, `acknowledge`). Blocks `resolved`/`closed` with HTTP `409` while unrestored outage addresses or open linked work orders remain.

## Outages & Resident Enquiries

- `GET /api/outages` — list organization outages with `addresses[]`, `restoredAddresses`, `totalAddresses`, `partialRestoration`, `affectedService`, `waterTankerInfo`, `enquiryCount`, and `notifications[]`.
- `POST /api/outages` — publish emergency or planned outage (`outageType`: `emergency` | `planned`, `affectedService`: `cold_water` | `hot_water` | `sewer` | `pressure`, `status`: `scheduled` | `active`, `addresses[]`, `affectedDistricts[]`, `scheduledStartAt`, `estimatedRestoreAt`, `waterTankerInfo`, `linkedWorkOrderId`, plus optional topology fields `affectedPipeIds[]`, `closedValveIds[]`, `affectedAccountIds[]`). When `affectedAccountIds[]` is supplied from a valve isolation trace, resident notifications are targeted strictly to users linked to those service accounts (`notificationDelivery.targeted: true`).
- `PATCH /api/outages/:id` — update outage (**requires `expectedRevision`**); blocks resolving while unrestored addresses exist (`409`).
- `POST /api/outages/:id/addresses` — add affected addresses or districts (**requires `expectedRevision`**).
- `POST /api/outages/:id/addresses/:addressId/restore` — restore service to a specific address point (**requires `expectedRevision`**).
- `POST /api/outages/:id/cancel` — cancel an active or scheduled outage with `reason` (**requires `expectedRevision`**).
- `GET /api/outages/:id/enquiries` & `POST /api/outages/:id/enquiries` — list or register resident/dispatcher enquiries linked to an existing outage without creating duplicate work orders.

## Crews, Assets, Preventive Maintenance, Service Accounts & GIS

- `GET /api/crews` & `GET /api/crews/schedule` — crew directory and staff scheduling view with active workload, specializations, GPS freshness (`fresh` / `aging` / `stale` / `none`), and conflict alerts.
- `GET /api/dispatchers` — active dispatchers and supervisors with workload (no dispatcher GPS).
- `PUT /api/operations/location`, `DELETE /api/operations/location`, `GET /api/operations/locations` — shift-scoped opt-in **field-crew-only** GPS updates (`403` for dispatchers, admins, and residents on write; `403` for residents on read).
- `GET` / `POST /api/assets`, `PATCH /api/assets/:id`, `GET` / `POST /api/assets/:id/events`, `GET /api/assets/:id/history` — network asset registry with category-specific technical specs, maintenance events, linked work orders/incidents, and PM schedules.
- `GET /api/pm-schedules`, `GET /api/pm-schedules/calendar?days=60`, `GET` / `POST /api/assets/:id/pm-schedules`, `PATCH /api/pm-schedules/:id` (supports `action: "pause" | "resume" | "reschedule" | "cancel"` + cadence/field updates), `DELETE /api/pm-schedules/:id`, `POST /api/pm-schedules/generate-due` — full preventive maintenance lifecycle with duplicate prevention (`idx_wo_pm_unique_occurrence`), missed-cycle recording (`asset_pm_occurrences`), `fixed_schedule` vs `from_completion` cadence, and asset condition update upon PM work-order completion.
- `GET /api/service-accounts?q=&status=&attention=&page=&pageSize=`, `GET /api/service-accounts/:id`, `POST /api/service-accounts/:id/meter-reading`, `GET /api/my/service-accounts` — paginated customer service accounts with honest `billingIntegration` (`external_sync` | `unavailable`), meter reading history, and affected outages.
- `GET /api/territories`, `POST /api/admin/territories`, `PATCH /api/admin/territories/:id`, `DELETE /api/admin/territories/:id` — manage multi-city/multi-subdivision branches, departments, dispatch centers, cities, and service territories with optional hierarchy, timezone, and coordinates.
- `GET /api/workflow-templates`, `POST /api/admin/workflow-templates`, `PATCH` / `DELETE /api/admin/workflow-templates/:id`, `GET` / `PUT /api/admin/workflow-policy` — configure templates, approval rules, assignment mode, SLA clocks and escalation. An active automatic template applies at intake and combines its checklist with the category checklist. Required skills constrain assignment. A dispatcher can provide `templateId` at intake or apply it to a work order before field work using `POST /api/work-orders/:id/apply-template` with `templateId` and `expectedRevision`.
- `PATCH /api/work-orders/:id` with `acceptAssignment: true` and `expectedRevision` records acceptance by the assigned crew. A resolution subject to approval enters the supervisor queue. Supervisors and administrators use `POST /api/work-orders/:id/review` with `decision`, `expectedRevision` and optional `notes` to close or return it for rework.
- `GET /api/workflow-queue?history=true` lists pending approvals and escalation history. `GET /api/work-orders/:id/escalations` lists an order’s events. `POST /api/workflow-queue/escalations/:id/acknowledge` records an acknowledgement and optional `note`. Admins, supervisors and the destination role can acknowledge events.
- `GET /api/communications/providers`, `PUT /api/admin/communications/providers/:channel`, `POST /api/webhooks/comm/:orgSlug/:channel` — pluggable international communication channel providers (`phone`, `mobile_app`, `telegram`, `email`, `external_crm`, `webhook`) with AES-256-GCM encrypted secrets, per-org enable/disable, and secret-verified inbound webhooks.
- `POST /api/gis/import/preview`, `POST /api/gis/import`, `POST /api/gis/addresses`, `GET /api/gis/datasets`, `DELETE /api/gis/datasets/:id`, `GET /api/gis/features?layerType=&bbox=&territoryId=` — universal GIS dataset preview/validation/import (CSV, GeoJSON points/lines/polygons, OSM JSON), manual single-address registration, dataset provenance/licensing/error reports, and spatial feature queries.
- `GET /api/gis/stats` — GIS address catalog totals, dataset/feature counts, district group breakdown, boundary source provenance, street counts, coordinate quality, and attribution.
- `POST /api/gis/import-rudny` — optional admin-only loader for the bundled Rudny reference OSM dataset (`server/gis/rudny-catalog.json`).
- `GET /api/gis/addresses?q=&district=&street=&bbox=&limit=`, `GET /api/gis/districts`, `GET /api/gis/streets?district=` — GIS address search with canonical keys, district classification, alias & ambiguity metadata.
- `POST /api/gis/polygon-addresses` — spatial point-in-polygon selection returning all catalog addresses inside a drawn shutoff polygon.
- `GET /api/gis/address-context?address=&gisAddressId=&district=&lat=&lng=` — 360° dispatcher address intelligence. A supplied GIS ID is resolved in the current tenant and takes precedence over text. Text fallback applies to records without a GIS ID. Historical limits are independent of live outage results. The response includes ambiguity detection (`matchType: "exact_building" | "ambiguous" | "normalized_address" | "coordinate_only" | "unmatched"`), partial restoration accuracy (`currentlyWithoutWater`, `activeOutages`, `restoredOutages`), `districtWideEvents`, `nearbyOperational`, and `historical`.
- `GET /api/workspace-settings` — authenticated organization map and service-area configuration.

## Omnichannel Communications, Telegram & Shifts

- `GET /api/integrations/telegram`, `PUT /api/admin/integrations/telegram`, `POST /api/integrations/telegram/poll`, `POST /api/integrations/telegram/flush-outbox` — token validation on save, encrypted token storage, connection diagnostics, polling and webhook modes, manual poll and outbox retry.
- `POST /api/integrations/telegram/webhook/:orgSlug` — secret-verified Telegram webhook receiver with deduplication and photo/document attachment ingestion.
- `GET` / `POST /api/communications/threads`, `GET` / `POST /api/communications/threads/:id/messages`, `GET /api/communications/attachments/:id/content` — omnichannel conversations, mobile support sync, internal notes, persistent delivery states and authenticated attachment streaming.
- `POST /api/webhooks/comm/:orgSlug/:channel/outbox/claim` leases due external replies to an email, CRM or generic relay. Use the provider secret in `X-AquaOps-Webhook-Secret`. A job includes a stable `id`, the external thread identifier, retry attempt and lease. `POST /api/webhooks/comm/:orgSlug/:channel/outbox/:id/settle` accepts the `lease`, `result` (`sent`, `retry` or `failed`) and optional `remoteId`. For a terminal failure, staff can use `POST /api/communications/providers/:channel/outbox/:id/retry` or Retry delivery in the conversation.
- `POST /api/communications/threads/:id/create-request` — convert an incoming resident thread into a linked work order.
- `POST /api/communications/threads/:id/link-outage` — link a thread to an active outage, log an outage enquiry, and optionally send an ETA reply.
- `GET /api/shifts/current` (strictly read-only — never auto-creates shifts), `GET /api/shifts`, `GET /api/shifts/handovers`, `POST /api/shifts/start`, `POST /api/shifts/:id/handover`, `POST /api/shifts/handovers/:id/acknowledge` (outgoing/incoming & stale-handover guarded), `GET /api/shifts/handovers/:id/export?format=csv|json&lang=en|ru` — active shift lifecycle in the organization timezone, auto-compiled unresolved operational snapshot, handover acknowledgement, and localized shift journal export.
- `GET` / `POST /api/work-orders/:id/messages`, `POST /api/work-orders/:id/messages/read`, `GET /api/conversations`, `GET` / `POST /api/support/threads` — work-order and resident support conversations (synchronized into the Communication Center).
- `GET` / `POST /api/work-orders/:id/attachments`, `GET /api/attachments/:id/content`, `DELETE /api/attachments/:id` — protected file attachments (`JPEG`, `PNG`, `WebP`, `PDF`, up to 8 MB, magic-byte verified).
- `GET /api/notifications`, `POST /api/notifications/:id/read`, `POST /api/notifications/read-all`, `GET` / `PUT /api/notification-preferences`, `PUT` / `DELETE /api/push-subscriptions`.

## Operational Intelligence & Analytics

- `GET /api/analytics?days=1|7|30|90&priority=&category=&district=` — staff-only operational intelligence returning aligned KPIs (consistent `due_at`-aware overdue counts across summary and SLA `openBreaches`), `metricDefinitions` (formulas & exclusions), `previousPeriod` comparison, SLA compliance (driven by `organization_categories`), communication metrics, repeated failure locations, district distribution, asset health, and crew workload.
- `GET /api/analytics/drilldown?metric=&days=&priority=&category=&district=` — returns the exact contributing database records for any clicked KPI card.
- `GET /api/analytics/export?format=csv|json&days=&priority=&category=&district=&lang=en|ru` — download filtered operational report in CSV (UTF-8 BOM + localized Russian headers when `lang=ru`) or JSON matching active filters.
