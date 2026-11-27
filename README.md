# AquaOps · Water Utility Operations Platform

AquaOps is a full-stack operations platform for water supply (ХВС) and wastewater (водоотведение) utilities, grounded in **Rudny, Kazakhstan** while preserving strict multi-organization isolation. It combines a bilingual (**RU / EN**) Electron + Vite dispatcher workstation, an operational GIS canvas backed by real Rudny OpenStreetMap building data, an omnichannel Communication Center with an operational Telegram Bot API service, hardened shift management & handover, CMMS work orders & full preventive maintenance lifecycle, a resident & field-crew mobile application, a modular Express REST API, and versioned SQLite persistence (`v1`–`v18`).

![AquaOps Dispatch Desk — Rudny 360° address lookup, active outage alert, queue filters, clustered map, and contextual CMMS inspector](docs/assets/dispatch-desk.png)

*Screenshots show synthetic Rudny operational scenarios seeded over the bundled OpenStreetMap Rudny address catalog (`server/gis/rudny-catalog.json`, © OpenStreetMap contributors, ODbL 1.0). No real customer PII or private utility telemetry is included.*

## Core operational capabilities

### 1. Dispatcher Workspace (АДС), 360° Rudny Address Lookup & CMMS Work Orders
- **Instant Rudny 360° Address Omnibox**: typing any Rudny street/house (`Ленина 107`, `улица Ленина, 107`, etc.) pulls live active outages, ETA, water-tanker notices, active work orders, incidents, nearby assets, and service accounts — with a 1-click **Log enquiry on outage (no duplicate WO)** action so dispatchers do not flood crews with duplicate tickets during known shutdowns.
- **Water Supply (ХВС) & Sewer (Водоотведение) queues**: separate operational filtering, configurable category/SLA rules (`organization_categories`), automatic SLA `dueAt` calculation, multi-signal duplicate/related-incident detection, and global `Cmd/Ctrl+K` command search.
- **Full CMMS Work Order model**: work types (`emergency_repair`, `planned_repair`, `preventive`, `inspection`, `valve_operation`, `replacement`), responsible master, planned/actual timestamps, hold reasons, equipment required, field observations, checklists, supervisory Approve/Rework review, 1-click follow-up task creation, and bulk crew dispatch.
- **Bilingual RU / EN interface**: instant topbar language switcher with authentic Kazakhstan vodokanal АДС terminology.

![AquaOps Dispatch Desk in Russian (АДС Рудный)](docs/assets/dispatch-desk-ru.png)

### 2. Operational GIS Workstation (3,121 Rudny OSM Buildings)

![AquaOps GIS Workstation — 3,121 Rudny OpenStreetMap buildings, 85 microdistricts, shutoff polygon selection, and distance measurement](docs/assets/gis-workstation.png)

- Bundled Rudny OpenStreetMap building catalog (`server/gis/rudny-catalog.json`: **3,121 real buildings across 85+ microdistricts and 160 streets**, ODbL 1.0 attribution).
- Toggleable operational layers (`Orders`, `Outages`, `Crews`, `Assets`, `Rudny OSM Buildings`), microdistrict filtering, **Draw Shutoff Polygon** (selects buildings inside the drawn polygon and pre-fills the Outage modal), interactive **Distance Measure** tool, and Rudny saved map views.

### 3. Omnichannel Communication Center & Telegram Bot Adapter

![AquaOps Communication Center — 3-column omnichannel inbox with Telegram Bot adapter, internal dispatcher notes, and 1-click outage linking](docs/assets/comm-center.png)

- Built-in Telegram Bot API adapter (`server/domains/telegram.js`) supporting `disabled`, `demo`, `polling`, and secret-verified `webhook` modes with `external_update_id` deduplication.
- 3-column omnichannel console unifying Telegram, mobile, and phone threads with strict isolation between customer-facing messages and dashed amber internal dispatcher notes, plus 1-click **Create Request** and **Link to Outage & Send ETA**.

### 4. Incident Coordination, Service Restoration & Shift Handovers

![AquaOps Incident Workspace — lifecycle state machine, per-address restoration, linked assets, and timeline](docs/assets/incident-workspace.png)

![AquaOps Shift Management & Handover — active shift metrics, auto-compiled operational snapshot, acknowledgement, and CSV/JSON export](docs/assets/shifts-handover.png)

- **Backend-enforced incident state machine**: `reported → verified → assigned → in_progress ↔ awaiting_resources → resolved → closed → reopened` (plus `cancelled`), rejecting `resolved`/`closed` with HTTP `409` while unrestored outage addresses or open linked work orders remain.
- **Outage lifecycle & public-safe feed**: emergency and planned outages, per-address partial restoration progress, water-tanker notices, resident enquiries (`POST /api/outages/:id/enquiries`), and public-safe outage feed (`GET /api/public/outages/:slug` with zero internal IDs).
- **Shift Management & Handover**: shift-level lifecycle (`shifts`, `shift_handovers`) with live KPIs, auto-compiled operational snapshot (active emergencies, outages, overdue work orders, unread communications), incoming dispatcher acknowledgement, and CSV/JSON export.

### 5. Infrastructure Assets, Preventive Maintenance & Operational Intelligence

![AquaOps Assets & Preventive Maintenance — technical specs, asset history, and due PM schedule work-order generation](docs/assets/assets-pm.png)

![AquaOps Operational Intelligence — metric formulas, period-over-period deltas, click-to-drill-down records, and CSV/JSON export](docs/assets/analytics-reporting.png)

- **Assets & Preventive Maintenance (PM)**: category-specific technical specs, linked incident/work-order history, recurring PM schedules (`asset_pm_schedules`), and 1-click **Generate due PM work orders** (creates preventive work orders with checklists and advances `next_due_at`).
- **Operational Intelligence**: live database metrics with explicit formula/exclusion definitions (`metricDefinitions`), `previousPeriod` deltas, communication response stats, interactive click-to-drill-down record drawers (`/api/analytics/drilldown`), and filtered CSV/JSON exports.
- **Administration Console**: manage users, roles, field crews (shift-scoped opt-in GPS only — dispatcher GPS sharing removed), Rudny OSM catalog import, Telegram Bot configuration, Water/Sewer categories & SLA rules, Audit Log explorer, and live SQLite online backup download (`GET /api/admin/backup`).

![AquaOps Administration Console — Rudny GIS import, Telegram config, SLA rules, audit logs, and live SQLite backup](docs/assets/admin-console.png)

### 6. Resident & Field-Crew Mobile App (`mobile/`)
- **Resident experience**: Rudny outages with active-outage pre-report warning and 1-click **Log enquiry on this outage (avoid duplicate)**, Water & Sewer report categories, offline report queue, photo uploads, and direct messaging.
- **Field-crew experience**: `All` / `Urgent / High` / `In Progress` job filters, ordered status workflow, checklists, CMMS fields (`fieldObservations`, `holdReason`, `followUpRequired`), materials/resolution capture, opt-in shift-scoped GPS sharing, per-user isolated offline queues, and durable HTTP `409` conflict reconciliation UI (`SyncQueueModal`).

## Architecture

```mermaid
flowchart LR
  Desktop["Dispatcher Desktop (Electron + Vite, RU/EN)"] -->|HTTPS + Bearer Session| API["Modular Express REST API"]
  Mobile["Resident & Crew Mobile (Expo)"] -->|HTTPS + Bearer Session| API
  Telegram["Telegram Bot API (Polling / Webhook)"] --> API
  API --> Domains["Domain Modules: Work Orders (CMMS), Incidents, Outages, Crews, Assets/PM, Comms, Shifts, Categories, Analytics, GIS"]
  Domains --> Policy["Tenant Isolation + RBAC + Mandatory Optimistic Concurrency"]
  Policy --> DB[("SQLite (WAL, FK ON, Forward-Only Migrations v1-v18)")]
  API --> Push["Expo Push Service"]
  GIS["Rudny OpenStreetMap Catalog (3,121 buildings, ODbL 1.0)"] --> API
```

Backend domain boundaries are decomposed under `server/domains/` (`auth`, `admin`, `work-orders`, `incidents`, `outages`, `crews`, `assets`, `service-accounts`, `messaging`, `telegram`, `shifts`, `categories`, `notifications`, `analytics`, `duplicate-detection`) and `server/gis/` (`address-match`, `routes`, `import_addresses.py`) with a thin composition root in [server/app.js](server/app.js).

SQLite (WAL mode, strict `foreign_keys = ON`, forward-only migrations `v1`–`v18`, consistent online backups) is suited for single-utility and pilot deployments running behind the standalone API process. See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md), [docs/RELEASE_READINESS.md](docs/RELEASE_READINESS.md), and [docs/MOBILE_DEVICE_QA.md](docs/MOBILE_DEVICE_QA.md) for operational boundaries, physical mobile device QA, and the PostgreSQL scaling path.

## Quick start & Rudny operational demo

### Prerequisites
- Node.js **22.13+** (CI target; local Node 20.19+ verified for desktop/API, Node 22.13+ required for Expo SDK 58 CLI)
- npm **10+**
- Python 3 (for custom GIS address CSV import)

### Run the unified dispatch workspace (browser + API)

```bash
npm install
npm --prefix server install
cp .env.example .env
npm run dispatch
```

To seed a full **Rudny, Kazakhstan** demo database (3,121 OSM buildings, water main break, sewer blockage, planned valve repair, due PM schedules, Telegram enquiry, and active shift):

```bash
node server/scripts/seed-rudny-demo.js
```

Or run the separate development stack (API + Vite + Electron):

```bash
npm run dev
```

To import a custom GIS address catalog (compatible with `rudny-address-catalog` CSV schema):

```bash
python3 server/gis/import_addresses.py ~/.aquaops/dispatch.sqlite <org-slug> tests/fixtures/districts.csv --strict
```

See [docs/address-import.md](docs/address-import.md) for the full GIS import specification.

### Provision staff & crew accounts (CLI)

```bash
npm run user:create -- dispatcher@example.com dispatcher "Operations Dispatcher"
npm run user:create -- crew@example.com crew "Crew Lead" --crew=crew-central
```

### Run the mobile app

```bash
cd mobile
npm install
cp .env.example .env
npm start
```

### Platform operations & online backup

```bash
npm run organization:manage -- list
npm run organization:manage -- update rudny-vodokanal --status=suspended
npm run database:backup -- /secure/backups/aquaops-backup.db
```

## Verification & quality checks

```bash
npm run check                                       # ESLint + 35 API/domain/CMMS/GIS/Telegram/shift/PM/acceptance/migration tests + Vite build
npm run test:desk                                   # 3 Playwright E2E suites (lifecycle, onboarding/restart, 409 conflict recovery)
npm run pack                                        # Unpacked Electron desktop app bundle (host OS)
cd mobile && ./node_modules/.bin/expo-doctor && ./node_modules/.bin/expo export --platform android --output-dir dist-android
```

See [docs/API.md](docs/API.md) for the full endpoint reference and [docs/RELEASE_READINESS.md](docs/RELEASE_READINESS.md) for verified status and known deployment prerequisites.

## Security model

- **Electron hardening**: `contextIsolation: true`, renderer sandboxing, `nodeIntegration: false`, restrictive CSP, blocked external navigation, and `safeStorage`-encrypted draft IPC rejecting plaintext Linux `basic_text` downgrade.
- **Authentication**: `scrypt` password hashing, random 256-bit session tokens stored only as SHA-256 hashes, mandatory one-time password rotation, rate-limited auth endpoints, and per-user isolated mobile offline queues.
- **Tenant & role enforcement**: every SQL query scopes by authenticated `organization_id`; role allow-lists enforce resident, crew, dispatcher, supervisor, and admin capabilities; non-crew GPS submission is rejected (`403`); attachments validate magic bytes (`JPEG`, `PNG`, `WebP`, `PDF`) and size limits; internal notes and operational GPS coordinates are never exposed to residents or public outage feeds.

Read [SECURITY.md](SECURITY.md) before internet-facing deployment.

## License

MIT. See [LICENSE](LICENSE). External map tiles and the bundled Rudny OpenStreetMap address catalog (`© OpenStreetMap contributors`, ODbL 1.0) retain their own licenses and attribution requirements.
