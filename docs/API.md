# AquaOps API

The API accepts JSON and returns JSON. Authenticated calls use `Authorization: Bearer <token>`.

## Authentication

- `GET /api/organizations/:slug` — resolve a public organization name for resident onboarding.
- `POST /api/onboarding/organizations` — create an isolated organization, first administrator, and starter crews when organization signup is enabled.
- `POST /api/auth/register` — create a resident account.
- `POST /api/auth/login` — create a 12-hour session.
- `GET /api/auth/me` — return the current user.
- `POST /api/auth/logout` — revoke the current session.
- `POST /api/auth/change-password` — verify the current password and rotate it.

Staff and crew accounts are provisioned through `npm run user:create` rather than public registration.

Administrators can also provision and suspend accounts in the desktop application:

- `GET /api/admin/users` — administrator-only user and active-session directory.
- `POST /api/admin/users` — create a staff or crew account with a one-time password.
- `PATCH /api/admin/users/:id` — activate or block an account and revoke blocked sessions.
- `POST /api/admin/users/:id/reset-password` — issue a new one-time password and revoke existing sessions.
- `PUT /api/admin/workspace-settings` — administrator-only organization service area and GIS configuration.
- `POST /api/admin/crews` and `PATCH /api/admin/crews/:id` — administrator-only field crew lifecycle.

## Operations

- `GET /api/work-orders` — role-scoped work-order list.
- `POST /api/work-orders` — residents and staff can create; resident priority, assignment, identity, source, and initial status are enforced by the server.
- `PATCH /api/work-orders/:id` — residents can edit only their own new report; crews can change status only on their assigned jobs; staff can triage and assign.
- `GET /api/outages` — authenticated outage list.
- `POST /api/outages` and `PATCH /api/outages/:id` — staff only.
- `GET /api/crews` — crew and staff directory; residents receive an empty list.
- `GET /api/service-accounts?q=&status=&attention=&page=&pageSize=` — staff-only, server-paginated account search. Searches the beginning of account number, customer name, service address, phone, email, or meter serial and returns organization-wide summary counts.
- `GET /api/service-accounts/:id` — account, contact, meter, balance, and recent linked-report details.
- `GET /api/my/service-accounts` — resident-visible service accounts explicitly linked to the signed-in user.
- `POST /api/admin/service-accounts` and `PATCH /api/admin/service-accounts/:id` — administrator-only service-account creation and maintenance.
- `GET /api/customers` — legacy staff directory of resident logins, limited to 500 records; new clients should use service accounts.
- `GET /api/dispatchers` — eligible dispatchers and supervisors with workload and latest opt-in position.
- `GET /api/work-orders/:id/dispatcher-suggestion` — ranked dispatcher recommendation.
- `POST /api/work-orders/:id/auto-route` — assign report ownership to the recommended dispatcher.
- `GET /api/work-orders/:id/assignment-suggestion` — staff-only ranked crew recommendation with workload, distance, and score inputs.
- `POST /api/work-orders/:id/auto-assign` — staff-only application of the current recommendation.
- `POST /api/work-orders/:id/assign-crew` — explicit dispatch-board assignment to an active crew in the same organization; records an audit event and notifies the crew and reporting customer.
- `GET` and `POST /api/assets` — tenant-scoped network asset registry.
- `PATCH /api/assets/:id` — update asset condition, lifecycle, location, and service dates.
- `GET` and `POST /api/assets/:id/events` — inspection, maintenance, repair, replacement, incident, and note history.
- `GET` and `POST /api/work-orders/:id/messages` — role-scoped conversation attached to a report.
- `POST /api/work-orders/:id/messages/read` — mark accessible report messages as read.
- `GET /api/conversations` — staff conversation queue with last message and unread totals.
- `PUT /api/operations/location` — crew or staff opt-in working-position update.
- `DELETE /api/operations/location` — immediately stop sharing and remove the caller's latest position.
- `GET /api/operations/locations` — staff-only current operational positions; resident access is denied.
- `GET /api/work-orders/:id/audit` — staff-only work-order action history.
- `GET /api/analytics?days=1|7|30|90` — staff-only report volume, response and resolution medians, SLA results, backlog breaches, issue demand, and crew workload.
- `GET /api/workspace-settings` — authenticated organization service area used by desktop and mobile clients.
- `GET` and `POST /api/support/threads` — role-scoped general support conversations not tied to a report.
- `GET` and `POST /api/support/threads/:id/messages` — resident and dispatcher support chat.
- `POST /api/support/threads/:id/messages/read` — mark accessible support messages as read.
- `PATCH /api/support/threads/:id` — staff assignment and open/close controls.
- `GET` and `POST /api/work-orders/:id/attachments` — list or upload an allowed JPEG, PNG, WebP, or PDF up to 8 MB.
- `GET /api/attachments/:id/content` — role-scoped protected attachment download.
- `DELETE /api/attachments/:id` — role-scoped attachment removal.
- `GET` and `PUT /api/notification-preferences` — per-user outage, report, and message alert preferences.
- `GET /api/notifications` — current user notification center.
- `POST /api/notifications/:id/read` and `POST /api/notifications/read-all` — notification read state.
- `PUT` and `DELETE /api/push-subscriptions` — register or remove the current device's Expo push token.
- `GET /health` — unauthenticated service readiness.

Every operational table and query is scoped by the authenticated organization. Shared messages are visible to the customer, assigned crew, and staff. `internal` messages are hidden from residents. Crew updates must follow the ordered field workflow. The server rejects request bodies larger than 128 KiB. Clients should treat validation messages as user-readable but must not assume client-side checks are a security boundary.

User logins and service accounts are deliberately separate. One resident login may be linked to multiple properties, and a service account can exist without portal access. Work orders use `serviceAccountId` when associated with an account; account search never requires downloading the full customer population.
