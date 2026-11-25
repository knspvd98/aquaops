# AquaOps API Reference

All endpoints accept and return JSON unless noted (`multipart/form-data` for attachments, `text/csv` for CSV analytics export). Authenticated endpoints require `Authorization: Bearer <token>`.

## Concurrency & Idempotency Contract

- **Optimistic concurrency (mandatory)**: mutating work orders (`PATCH /api/work-orders/:id`, `POST .../assign-crew`, `POST .../auto-assign`, `POST .../auto-route`), work-order checklists (`POST /api/work-orders/:id/checklist`, `PATCH /api/work-orders/:id/checklist/:itemId`, `DELETE /api/work-orders/:id/checklist/:itemId`), incidents (`POST /api/incidents/:id`), and outages (`PATCH /api/outages/:id`, `POST /api/outages/:id/addresses`, `POST /api/outages/:id/addresses/:addressId/restore`, `POST /api/outages/:id/cancel`) requires `expectedRevision` (or `revision` on incident actions).
  - Missing or invalid revision → HTTP `400` (`REVISION_REQUIRED`).
  - Stale revision → HTTP `409` (`REVISION_CONFLICT`) returning `{ error, code: "REVISION_CONFLICT", current }` (plus `checklist` on checklist conflicts) with the latest authoritative server record so clients can reload or reconcile without silent overwrites.
- **Idempotency**: `POST /api/work-orders`, `POST /api/work-orders/:id/reports`, `POST /api/work-orders/:id/messages`, and `POST /api/work-orders/:id/attachments` support `Idempotency-Key` (8–120 safe characters) to safely retry mobile/offline submissions without duplicating records, files, or notifications (`Idempotent-Replay: true` header on replay).

## Authentication & Onboarding

- `GET /api/organizations/:slug` — resolve public organization display info for resident sign-up.
- `POST /api/onboarding/organizations` — create an isolated utility tenant and its initial administrator (when `AQUAOPS_ALLOW_ORG_SIGNUP` is enabled).
- `POST /api/auth/register` — create a resident account in an active organization.
- `POST /api/auth/login` — authenticate and issue a 12-hour bearer session.
- `GET /api/auth/me` — return the authenticated user profile and organization metadata.
- `POST /api/auth/logout` — revoke the current session.
- `POST /api/auth/change-password` — verify current password and rotate credentials.
- `GET /health` — unauthenticated service readiness check.

## Administration (Admin Role)

- `GET /api/admin/users` — list organization users and active session counts.
- `POST /api/admin/users` — provision staff or crew account with one-time password.
- `PATCH /api/admin/users/:id` — activate or block user and revoke sessions.
- `POST /api/admin/users/:id/reset-password` — issue one-time password and revoke sessions.
- `PUT /api/admin/workspace-settings` — update organization city, map center, and GIS overlay settings.
- `POST /api/admin/crews` & `PATCH /api/admin/crews/:id` — manage field crews, vehicles, shift names/hours, and home districts.
- `POST /api/admin/service-accounts` & `PATCH /api/admin/service-accounts/:id` — create and maintain billing/service accounts.

## Work Orders, Checklists & Drafts

- `GET /api/work-orders` — role-scoped work-order list including attachment and checklist progress counts.
- `POST /api/work-orders` — create a work order (residents cannot set priority, assignment, source, or initial status). Accepts optional `checklist[]`, `district`, `dueAt`, `assetId`, `serviceAccountId`.
- `PATCH /api/work-orders/:id` — update work order (**requires `expectedRevision`**). Supports `status`, `priority`, `assignedCrewId`, `assignedDispatcherId`, `assetId`, `resolutionNotes`, `materialsUsed`, `dueAt`, `district`. Crews may update only their assigned jobs following the ordered field workflow (`assigned → en_route → on_site → resolved`).
- `GET /api/work-orders/address-history?address=&district=&category=&lat=&lng=&assetId=` — staff-only history at normalized address plus multi-signal `candidates[]` for related/duplicate active incidents with transparent `score` and `reasons[]`.
- `GET /api/work-orders/:id/checklist` — list checklist items for a work order (staff or assigned crew).
- `POST /api/work-orders/:id/checklist` — add a checklist item (staff or assigned crew; **requires `expectedRevision`**; increments parent work-order revision and writes `checklist_added` audit event).
- `PATCH /api/work-orders/:id/checklist/:itemId` — toggle completion or update label (staff or assigned crew; **requires `expectedRevision`**; validates `completed` strictly as a JSON boolean `true`/`false`; increments work-order revision).
- `DELETE /api/work-orders/:id/checklist/:itemId` — delete a checklist item (staff; **requires `expectedRevision`** in JSON body or query; increments work-order revision and writes `checklist_deleted` audit event).
- `GET /api/work-orders/:id/reports` & `POST /api/work-orders/:id/reports` — view or aggregate additional resident calls onto an existing work order (`Idempotency-Key` supported).
- `GET /api/work-orders/:id/dispatcher-suggestion` & `POST /api/work-orders/:id/auto-route` (requires `expectedRevision`).
- `GET /api/work-orders/:id/assignment-suggestion` & `POST /api/work-orders/:id/auto-assign` (requires `expectedRevision`).
- `POST /api/work-orders/:id/assign-crew` — explicit dispatch to an active crew in the same organization (requires `expectedRevision`).
- `GET /api/work-orders/:id/audit` — staff-only audit trail for a work order.
- `GET /api/intake-drafts/:key`, `PUT /api/intake-drafts/:key`, `DELETE /api/intake-drafts/:key` — authenticated per-user, per-organization persistent intake draft storage (24-hour TTL).

## Incidents & Service Restoration

- `GET /api/incidents?status=&priority=&dispatcherId=&q=&from=&to=&address=&district=&lat=&lng=&assetId=` — list incidents with filtering and optional multi-signal `suggestions[]`.
- `POST /api/incidents` — open a new incident (`reported` status, generated `INC-YYYYMMDD-XXXXXX` reference, optional initial `orderId` and `assetId`).
- `GET /api/incidents/:id` — full incident record including `allowedTransitions`, linked `work[]`, `reports[]`, `assets[]`, `outages[]` (with per-address restoration status), `handovers[]`, and `timeline[]`.
- `POST /api/incidents/:id` — perform a revision-checked (`revision` required) incident action:
  - `action: "transition"` (`status`: `reported`, `verified`, `assigned`, `in_progress`, `awaiting_resources`, `resolved`, `closed`, `reopened`, `cancelled`) — enforces valid transitions and blocks `resolved`/`closed` with HTTP `409` if unrestored outage addresses or open linked work orders remain.
  - `action: "update"` — update `title`, `description`, `category`, `priority`, `responsibleDispatcherId`, `address`, `district`, `location`, `estimatedResolutionAt`, `rootCause`, `resolutionSummary`.
  - `action: "link"` (`orderId`) / `action: "unlink"` (`orderId`) — associate or detach work orders.
  - `action: "link_asset"` (`assetId`) / `action: "unlink_asset"` (`assetId`) — associate or detach network assets.
  - `action: "outage"` — create an incident-linked emergency or planned interruption by address list or imported GIS district.
  - `action: "restore"` (`addressId`) — record per-address service restoration timestamp; automatically resolves the outage once all addresses are restored.
  - `action: "handover"` (`note`) & `action: "acknowledge"` (`handoverId`) — record and cross-acknowledge shift handovers.

## Outages

- `GET /api/outages` — list organization outages with `addresses[]`, `restoredAddresses`, `totalAddresses`, `partialRestoration`, and `notifications[]`.
- `POST /api/outages` — publish emergency or planned outage (`outageType`: `emergency` | `planned`, `status`: `scheduled` | `active`, `addresses[]`, `affectedDistricts[]`, `scheduledStartAt`, `estimatedRestoreAt`, `linkedWorkOrderId`).
- `PATCH /api/outages/:id` — update outage (**requires `expectedRevision`**); blocks resolving while unrestored addresses exist (`409`).
- `POST /api/outages/:id/addresses` — add affected addresses or districts to a standalone outage (**requires `expectedRevision`**).
- `POST /api/outages/:id/addresses/:addressId/restore` — restore water service to a specific address point (**requires `expectedRevision`**).
- `POST /api/outages/:id/cancel` — cancel an active or scheduled outage with `reason` (**requires `expectedRevision`**) and log notification history.

## Crews, Assets, Service Accounts & GIS

- `GET /api/crews` — crew directory with shift schedules (residents receive `[]`).
- `GET /api/crews/schedule` — staff-only crew scheduling view with active workload, GPS freshness (`fresh` / `aging` / `stale` / `none`), and conflict alerts.
- `GET /api/dispatchers` — active dispatchers and supervisors with workload and opt-in position.
- `PUT /api/operations/location`, `DELETE /api/operations/location`, `GET /api/operations/locations` — opt-in staff/crew GPS updates with retention window; resident access denied (`403`).
- `GET` / `POST /api/assets`, `PATCH /api/assets/:id`, `GET` / `POST /api/assets/:id/events` — network asset registry and maintenance log.
- `GET /api/service-accounts?q=&status=&attention=&page=&pageSize=`, `GET /api/service-accounts/:id`, `GET /api/my/service-accounts` — server-paginated customer service accounts.
- `GET /api/gis/addresses?q=&district=&limit=` & `GET /api/gis/districts` — imported utility GIS address catalog and district list.
- `GET /api/workspace-settings` — authenticated organization map and service-area configuration.

## Messaging, Attachments & Notifications

- `GET` / `POST /api/work-orders/:id/messages` & `POST /api/work-orders/:id/messages/read` — shared and staff-internal work-order conversations.
- `GET /api/conversations` — staff conversation queue with unread counts.
- `GET` / `POST /api/support/threads`, `GET` / `POST /api/support/threads/:id/messages`, `POST /api/support/threads/:id/messages/read`, `PATCH /api/support/threads/:id` — general resident support threads.
- `GET` / `POST /api/work-orders/:id/attachments`, `GET /api/attachments/:id/content`, `DELETE /api/attachments/:id` — protected file attachments (`JPEG`, `PNG`, `WebP`, `PDF`, up to 8 MB, magic-byte verified).
- `GET /api/notifications`, `POST /api/notifications/:id/read`, `POST /api/notifications/read-all`, `GET` / `PUT /api/notification-preferences`, `PUT` / `DELETE /api/push-subscriptions`.

## Operational Analytics & Exports

- `GET /api/analytics?days=1|7|30|90&priority=&category=&district=` — staff-only operational metrics (active incidents, open/overdue work orders, response/resolution/outage restoration medians, SLA compliance, repeated failure locations, district distribution, asset health, crew workload).
- `GET /api/analytics/export?format=csv|json&days=&priority=&category=&district=` — download filtered operational report in CSV or JSON matching active filters.
