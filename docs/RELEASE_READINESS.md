# Release Readiness

AquaOps is a complete, locally verified water-utility operations platform suitable for single-utility pilots, operational evaluations, and engineering review. Production internet-facing hosting still depends on managed infrastructure, signing credentials, monitoring, off-host backups, and deployment-specific security assurance outside the repository.

## Implemented and verified locally

- **Modular domain backend (`server/domains/`)**: decomposed auth, admin, work orders, incidents, outages, crews, assets, service accounts, messaging, notifications, analytics, GIS, and multi-signal duplicate detection.
- **Full incident lifecycle state machine**: backend-enforced transitions (`reported`, `verified`, `assigned`, `in_progress`, `awaiting_resources`, `resolved`, `closed`, `reopened`, `cancelled`), restoration & open-work-order closure guards, linked assets, shift handovers with acknowledgement, and event timeline.
- **Mandatory optimistic concurrency**: `expectedRevision` / `revision` enforced across work orders, incidents, and outages with HTTP `409` (`REVISION_CONFLICT`) returning authoritative current state; verified across dual-session API tests and desktop/mobile UIs.
- **Outage & partial restoration lifecycle**: emergency and planned outages, per-address restoration timestamps and progress tracking, cancellation with audit reason, and notification history.
- **Server-backed persistent drafts & field checklists**: per-user/per-org intake drafts (`intake_drafts`), checklist CRUD with crew permissions, resolution notes, and materials tracking.
- **Multi-signal duplicate & related-incident detection**: normalized address aliases, homonymous-street and house-number guards, coordinate proximity, shared assets, category, and time window with transparent match reasons.
- **Redesigned desktop workspace (`src/renderer/`)**: collapsible navigation rail, SVG icon system, global `Cmd/Ctrl+K` search, 3-pane resizable Dispatch Desk with clustered Leaflet map, dedicated full-page Incident Workspace, Crew Scheduling with shifts/GPS freshness/conflicts, and filtered Operational Reporting with CSV/JSON exports.
- **Mobile app (`mobile/`)**: resident and field-crew flows with offline resident and crew update queues, checklist toggling, site photo uploads, materials/resolution capture, 409 conflict handling, outage restoration visibility, and opt-in background shift location tracking.
- **Forward-only SQLite migrations (`v1`–`v15`)**: verified with automated upgrade tests migrating a seeded v11 database through v15 (including hot-path operational indexes) with zero foreign-key violations and full data preservation, plus verified live CLI online backup (`npm run database:backup`) restored into a brand-new Express server instance.
- **Automated verification & visual QA**:
  - `npm run check`: ESLint (0 errors), 18 automated API/tenant/domain/security/migration/restore tests passing, Vite production build with zero warnings.
  - `npm run test:desk`: 3 Playwright E2E suites passing (full operational lifecycle, organization onboarding/restart, and multi-role concurrent 409 conflict recovery + Electron-safe outage cancellation + logout storage purge).
  - Visual QA verified across every desktop view and 5 viewports (`1920×1080`, `1440×900`, `1280×800`, `768×1024`, `390×844`) with zero page errors and zero horizontal overflow.
  - Scale performance benchmarked on synthetic datasets (20,000 GIS addresses, 5,000 service accounts, 2,000 work orders, 400 incidents, 800 assets, 3,000 messages, 150 outages) with `EXPLAIN QUERY PLAN` index verification.
  - Mobile verification: `expo-doctor` (18/18 checks passed), Android JS/asset bundle export (`expo export --platform android`, 692 modules), and end-to-end API contract verification for resident & field-crew flows. Native iOS Simulator and Android Emulator interactive testing could not run on this host (0 iOS Simulator runtime disk images installed; Android SDK/emulator not installed).
  - Desktop packaging: unpacked macOS arm64 bundle (`npm run pack` → `release/mac-arm64/AquaOps.app`, unsigned) built AND launched live under Playwright Electron to verify `contextIsolation`/`sandbox`/`nodeIntegration: false`, sign-in, work-order creation, and crew assignment persisted in SQLite.

## Known limitations & unverified targets

1. **Remote GitHub Actions status**: `.github/workflows/ci.yml` is syntactically valid and its commands pass locally, but remote GitHub Actions runs on `knspvd98/aquaops` currently fail immediately (`startup_failure` / `BuildFailed`) because GitHub reports `"The job was not started because your account is locked due to a billing issue."` Remote CI cannot run until the GitHub account billing lock is resolved.
2. **Cross-platform native builds**: only macOS arm64 unpacked Electron packaging and Expo Android bundle export were executed in this environment. Windows (`nsis`), Linux (`AppImage`), signed/notarized macOS installers, and native Android APK/AAB or iOS IPA builds were **not** executed here and require platform runners and signing certificates.
3. **Production infrastructure & SaaS scaling**: encrypted off-host backup scheduling, restore drills, external error/metrics monitoring, durable push-delivery queues, attachment antivirus scanning, penetration testing, and PostgreSQL migration for multi-instance high-volume SaaS remain deployment-time responsibilities.
4. **Database engine boundary**: SQLite is verified for single-server utility deployments with moderate write concurrency behind the standalone API. Multi-instance horizontal scaling requires migrating the persistence layer to PostgreSQL while preserving the REST API contract.

## Publication gate

Before public multi-tenant SaaS operation, resolve the infrastructure, signing, monitoring, and security assurance items above in a signed deployment risk register. Passing automated local checks is necessary but not sufficient for internet-facing utility production.
