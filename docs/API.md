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
- `POST /api/onboarding/organizations` — create an isolated utility tenant and its initial administrator (when `AQUAOPS_ALLOW_ORG_SIGNUP` is enabled).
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
- `PUT /api/admin/workspace-settings` — update organization city, map center, currency (default `KZT`), and GIS overlay settings.
- `POST /api/admin/crews` & `PATCH /api/admin/crews/:id` — manage field crews, vehicles, responsible master, specializations, equipment, shift names/hours, and home districts.
- `POST /api/admin/service-accounts` & `PATCH /api/admin/service-accounts/:id` — create and maintain subscriber accounts with explicit `billingSource` (`external_sync` | `unavailable`), `serviceTypes`, and `commPreferences`.
- `GET /api/categories` — list organization Water Supply (ХВС) & Sewer (Водоотведение) categories and SLA response/resolution targets.
- `POST /api/admin/categories`, `PATCH /api/admin/categories/:id`, `DELETE /api/admin/categories/:id` — manage bilingual RU/EN categories, service domains (`water` | `sewer`), default priority, and SLA targets.
- `GET /api/admin/audit-logs?q=&entityType=&limit=` — searchable organization audit log explorer.
- `GET /api/admin/backup` — stream a consistent live SQLite online backup (`.sqlite`) for the deployment (admin only).

## Work Orders (CMMS), Checklists & Drafts

- `GET /api/work-orders` — role-scoped work-order list including attachment counts, checklist progress, and CMMS fields.
- `POST /api/work-orders` — create a work order (residents cannot set priority, assignment, source, or initial status). Automatically computes SLA `dueAt` from `organization_categories` when omitted. Accepts optional `workType`, `serviceDomain`, `responsibleMasterId`, `plannedStartAt`, `plannedEndAt`, `equipmentRequired`, `checklist[]`, `district`, `dueAt`, `assetId`, `serviceAccountId`.
- `PATCH /api/work-orders/:id` — update work order (**requires `expectedRevision`**). Supports `status`, `priority`, `workType`, `assignedCrewId`, `assignedDispatcherId`, `responsibleMasterId`, `assetId`, `plannedStartAt`, `plannedEndAt`, `holdReason`, `holdNotes`, `equipmentRequired`, `fieldObservations`, `followUpRequired`, `followUpNotes`, `resolutionNotes`, `materialsUsed`, `dueAt`, `district`. Auto-sets `actualStartAt` on `on_site`. Crews may update only their assigned jobs following the ordered field workflow (`assigned → en_route → on_site → resolved`) plus field observations, hold details, and follow-up flags.
- `POST /api/work-orders/:id/review` — supervisor/admin review (`approved` | `rework_required` with notes; **requires `expectedRevision`**).
- `POST /api/work-orders/:id/follow-up` — create a linked follow-up work order inheriting location, district, and asset context.
- `POST /api/work-orders/bulk-assign` — bulk assign multiple work orders to a field crew.
- `GET /api/work-orders/address-history?address=&district=&category=&lat=&lng=&assetId=` — staff-only history at normalized address plus multi-signal `candidates[]` for related/duplicate active incidents with transparent `score` and `reasons[]`.
- `GET /api/work-orders/:id/checklist`, `POST /api/work-orders/:id/checklist`, `PATCH /api/work-orders/:id/checklist/:itemId`, `DELETE /api/work-orders/:id/checklist/:itemId` — checklist CRUD (**mutations require `expectedRevision`**; strict JSON boolean `completed`; increments work-order revision and writes audit events).
- `GET /api/work-orders/:id/reports` & `POST /api/work-orders/:id/reports` — view or aggregate additional resident calls onto an existing work order (`Idempotency-Key` supported).
- `GET /api/work-orders/:id/dispatcher-suggestion` & `POST /api/work-orders/:id/auto-route` (workload-only routing; requires `expectedRevision`).
- `GET /api/work-orders/:id/assignment-suggestion` & `POST /api/work-orders/:id/auto-assign` (specialization/district/workload-aware; requires `expectedRevision`).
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
- `POST /api/outages` — publish emergency or planned outage (`outageType`: `emergency` | `planned`, `affectedService`: `cold_water` | `hot_water` | `sewer` | `pressure`, `status`: `scheduled` | `active`, `addresses[]`, `affectedDistricts[]`, `scheduledStartAt`, `estimatedRestoreAt`, `waterTankerInfo`, `linkedWorkOrderId`).
- `PATCH /api/outages/:id` — update outage (**requires `expectedRevision`**); blocks resolving while unrestored addresses exist (`409`).
- `POST /api/outages/:id/addresses` — add affected addresses or districts (**requires `expectedRevision`**).
- `POST /api/outages/:id/addresses/:addressId/restore` — restore service to a specific address point (**requires `expectedRevision`**).
- `POST /api/outages/:id/cancel` — cancel an active or scheduled outage with `reason` (**requires `expectedRevision`**).
- `GET /api/outages/:id/enquiries` & `POST /api/outages/:id/enquiries` — list or register resident/dispatcher enquiries linked to an existing outage without creating duplicate work orders.

## Crews, Assets, Preventive Maintenance, Service Accounts & Rudny GIS

- `GET /api/crews` & `GET /api/crews/schedule` — crew directory and staff scheduling view with active workload, specializations, GPS freshness (`fresh` / `aging` / `stale` / `none`), and conflict alerts.
- `GET /api/dispatchers` — active dispatchers and supervisors with workload (no dispatcher GPS).
- `PUT /api/operations/location`, `DELETE /api/operations/location`, `GET /api/operations/locations` — shift-scoped opt-in **field-crew-only** GPS updates (`403` for dispatchers, admins, and residents on write; `403` for residents on read).
- `GET` / `POST /api/assets`, `PATCH /api/assets/:id`, `GET` / `POST /api/assets/:id/events`, `GET /api/assets/:id/history` — network asset registry with category-specific technical specs, maintenance events, linked work orders/incidents, and PM schedules.
- `GET /api/pm-schedules`, `GET` / `POST /api/assets/:id/pm-schedules`, `PATCH` / `DELETE /api/pm-schedules/:id`, `POST /api/pm-schedules/generate-due` — preventive maintenance schedules and automated due preventive work-order generation.
- `GET /api/service-accounts?q=&status=&attention=&page=&pageSize=`, `GET /api/service-accounts/:id`, `POST /api/service-accounts/:id/meter-reading`, `GET /api/my/service-accounts` — paginated customer service accounts with honest `billingIntegration` (`external_sync` | `unavailable`) and meter reading history.
- `GET /api/gis/stats` — GIS address catalog totals, district/street counts, coordinate quality breakdown, and attribution.
- `POST /api/gis/import-rudny` — admin-only import/refresh of the bundled 3,121-building Rudny OSM catalog (`server/gis/rudny-catalog.json`).
- `GET /api/gis/addresses?q=&district=&street=&bbox=&limit=`, `GET /api/gis/districts`, `GET /api/gis/streets?district=` — GIS address search with alias & ambiguity metadata.
- `POST /api/gis/polygon-addresses` — spatial point-in-polygon selection returning all catalog addresses inside a drawn shutoff polygon.
- `GET /api/gis/address-context?q=&address=&district=` — 360° dispatcher address intelligence returning matched catalog record, active outages, active work orders, incidents, nearby assets, and linked service accounts.
- `GET /api/workspace-settings` — authenticated organization map and service-area configuration.

## Omnichannel Communications, Telegram & Shifts

- `GET /api/integrations/telegram`, `PUT /api/integrations/telegram`, `POST /api/integrations/telegram/test` — admin configuration and live status check for Telegram Bot API (`disabled` | `demo` | `polling` | `webhook`).
- `POST /api/webhooks/telegram/:orgSlug` — secret-verified Telegram webhook receiver with `external_update_id` deduplication.
- `GET /api/comm/threads`, `POST /api/comm/threads`, `GET /api/comm/threads/:id/messages`, `POST /api/comm/threads/:id/messages` — omnichannel communication center threads and messages (`external` customer-facing vs `internal` dispatcher-only notes).
- `POST /api/comm/threads/:id/create-request` — 1-click conversion of an incoming resident thread into a linked work order.
- `POST /api/comm/threads/:id/link-outage` — link a thread to an active outage, log an outage enquiry, and optionally send an ETA reply.
- `GET /api/shifts/current`, `GET /api/shifts`, `POST /api/shifts/start`, `POST /api/shifts/:id/handover`, `POST /api/shifts/handovers/:id/acknowledge`, `GET /api/shifts/export?format=csv|json` — active shift lifecycle, auto-compiled operational snapshot, handover acknowledgement, and shift journal export.
- `GET` / `POST /api/work-orders/:id/messages`, `POST /api/work-orders/:id/messages/read`, `GET /api/conversations`, `GET` / `POST /api/support/threads` — work-order and resident support conversations.
- `GET` / `POST /api/work-orders/:id/attachments`, `GET /api/attachments/:id/content`, `DELETE /api/attachments/:id` — protected file attachments (`JPEG`, `PNG`, `WebP`, `PDF`, up to 8 MB, magic-byte verified).
- `GET /api/notifications`, `POST /api/notifications/:id/read`, `POST /api/notifications/read-all`, `GET` / `PUT /api/notification-preferences`, `PUT` / `DELETE /api/push-subscriptions`.

## Operational Intelligence & Analytics

- `GET /api/analytics?days=1|7|30|90&priority=&category=&district=` — staff-only operational intelligence returning KPIs, `metricDefinitions` (formulas & exclusions), `previousPeriod` comparison, SLA compliance (driven by `organization_categories`), communication metrics, repeated failure locations, district distribution, asset health, and crew workload.
- `GET /api/analytics/drilldown?metric=&days=&priority=&category=&district=` — returns the exact contributing database records for any clicked KPI card.
- `GET /api/analytics/export?format=csv|json&days=&priority=&category=&district=` — download filtered operational report in CSV or JSON matching active filters.
