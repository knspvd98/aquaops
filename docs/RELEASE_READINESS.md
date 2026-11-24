# Release readiness

AquaOps is a production-oriented pilot build and a publishable open-source information system. The application workflows are implemented, but production operation still depends on deployment infrastructure, signing credentials, monitoring, backups, policy decisions, and independent assurance that cannot be completed inside the repository.

## Implemented and verified

- Role-scoped resident, crew, dispatcher, supervisor, and administrator sessions.
- Required password rotation for newly provisioned staff accounts.
- Organization onboarding, suspended-organization enforcement, tenant-keyed records, and cross-tenant API tests.
- Administrator user provisioning, password reset, suspension, and session revocation.
- Work-order intake, dispatcher ownership, field assignment, outage records, customer directory, report conversations, general support chat, and protected attachments.
- Network asset registry with condition, maintenance dates, work-order links, and inspection/repair history.
- Tenant-scoped service-account registry with server pagination, account/address/meter search, billing snapshot, optional portal-user links, and linked report history.
- Opt-in staff and crew location sharing with retention, immediate removal, and mobile background shift updates.
- Workload- and location-aware dispatcher routing plus separate workload- and distance-aware crew assignment.
- Live crew dispatch board with retained/fresh position indicators, selected-crew job preview, direct dispatch, automatic recommendation, audit history, and mobile notifications.
- Desktop operational map, compact outage/work-order/customer/asset views, server-backed analytics, and personal notification preferences.
- Resident and crew mobile flows, including offline report queuing, attachments, chat, support, field updates, background shift tracking, in-app notifications, and Expo push delivery.
- Versioned SQLite migrations, role checks, request limits, rate limits, file signature checks, audit events, and automated tenant/API/domain tests.
- Protected platform commands for organization suspension/reactivation and consistent online SQLite backup creation.
- Idempotent mobile report intake, correlation IDs, optional structured request logging, and dependency health details.

## Blocking a production SaaS release

1. **Production data operations.** Schedule encrypted off-host backups, run restore drills, define retention jobs, and complete the documented PostgreSQL migration path before high-volume multi-instance hosting. The repository includes a safe online backup command, but cannot choose or operate the external storage destination.
2. **Operational reliability.** Move push delivery and other asynchronous work to a durable queue; connect the existing structured logs and health information to error monitoring, metrics, and alerting; then test disaster recovery under failure.
3. **Security assurance.** Complete threat modeling, secret scanning in CI, authorization fuzzing, attachment malware scanning, penetration testing, and an independent deployment review.
4. **End-to-end coverage.** Add packaged-desktop and native-device tests for authentication, reporting, routing, messaging, attachments, push navigation, offline retry, background location, and administrator setup.
5. **Map and GIS governance.** Add a deployment-selected geocoder, service-boundary validation, clustering at scale, source licensing review, and an approved workflow for private network data.
6. **Accessibility and localization.** Complete keyboard/screen-reader audits, high-contrast validation, scalable mobile type, and locale files for supported languages.
7. **Distribution.** Produce signed/notarized desktop installers, signed Android/iOS builds, store privacy disclosures, support policy, release notes, upgrade/rollback procedures, and pilot acceptance criteria.

## Database direction

SQLite remains suitable for local development, offline demos, tests, and a carefully operated single-utility pilot on one API instance. A hosted multi-tenant SaaS should use PostgreSQL or another server database with tenant-aware constraints, connection pooling, managed backups, and high-availability options. The clients should continue using the API so the storage engine can change without a desktop or mobile rewrite.

## Publication gate

Before calling a release production-ready, every blocking item above must be either completed or explicitly accepted in a signed pilot risk register. Passing the current automated tests and builds is necessary, but not sufficient.
