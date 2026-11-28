# AquaOps · Water Utility Operations Platform

AquaOps is a universal, multi-organization operations platform for municipal and private water supply and wastewater utilities. It combines a bilingual (**EN** default / **RU**, extensible locale registry) Electron desktop and browser-accessible dispatcher workstation, a universal GIS canvas supporting CSV/GeoJSON/OSM address catalogs and boundary/network layers, a pluggable omnichannel Communication Center (Phone, Mobile App, optional Telegram/Email/External CRM/Webhooks), hardened shift management & handover, CMMS work orders & full preventive maintenance lifecycle, a resident & field-crew mobile application, a modular Express REST API, and versioned SQLite persistence (`v1`–`v20`).

**Rudny, Kazakhstan** is included as a comprehensive reference demonstration environment (`server/scripts/seed-rudny-demo.js`), alongside a second fictional multi-city utility demo (**Clearwater Basin Water Authority**, `server/scripts/seed-clearwater-demo.js`) for testing two different regional configurations on the same server.

![Clearwater dispatch desk with the selected address, open work queue and service map](docs/assets/dispatch-desk.png)

The screenshots follow a synthetic service interruption in Clearwater. A dispatcher checks a caller’s address, a coordinator restores individual buildings, and a supervisor reviews the crew’s completion evidence. The Rudny example retains its imported geographic names. [Design acceptance and screenshot comparisons](docs/DESIGN_ACCEPTANCE.md) · [Release verification](docs/RELEASE_READINESS.md)

## Core operational capabilities

### 1. Dispatcher Workspace, Address Lookup & Work Orders
- **360° address lookup** finds live outages, ETA, water-tanker notices, active work orders, incidents, nearby assets, and service accounts — with a 1-click **Log enquiry on outage (no duplicate WO)** action so dispatchers do not flood crews with duplicate tickets during known shutdowns.
- **Water Supply (ХВС) & Sewer (Водоотведение) queues**: separate operational filtering, configurable category/SLA rules (`organization_categories`), automatic SLA `dueAt` calculation, multi-signal duplicate/related-incident detection, and global `Cmd/Ctrl+K` command search.
- **Full CMMS Work Order model**: work types (`emergency_repair`, `planned_repair`, `preventive`, `inspection`, `valve_operation`, `replacement`), responsible master, planned/actual timestamps, hold reasons, equipment required, field observations, checklists, supervisory Approve/Rework review, 1-click follow-up task creation, and bulk crew dispatch.
- **Bilingual RU / EN interface**: English is the default. The workspace menu switches the interface language. Organization terminology and imported place names retain their own configuration. Russian coverage and outstanding gaps are recorded in the release report.

![Russian incident command screen with original Rudny addresses](docs/assets/incident-rudny-ru.png)

### 2. Operational GIS Workstation

![Clearwater GIS with operational layers and tools for distance and outage boundaries](docs/assets/gis-workstation.png)

- Import your own CSV or GeoJSON data in Administration. Preview validation results before importing, and record the source and license for each dataset.
- Optional Rudny OpenStreetMap building catalog (`server/gis/rudny-catalog.json`: **3,121 real buildings across 85+ microdistricts and 160 streets**, ODbL 1.0 attribution).
- Toggleable operational layers (orders, outages, crews, assets, and the organization’s addresses), district filtering, **Draw Shutoff Polygon** (selects buildings inside the drawn polygon and pre-fills the Outage modal), interactive **Distance Measure** tool, and organization-specific saved map views.

### 3. Omnichannel Communication Center & Telegram Bot Adapter

![Clearwater conversation about drinking water, with a private operational note and the linked interruption](docs/assets/comm-center.png)

- Built-in Telegram Bot API adapter (`server/domains/telegram.js`) supporting `disabled`, `demo`, `polling`, and secret-verified `webhook` modes with `external_update_id` deduplication.
- 3-column omnichannel console unifying Telegram, mobile, and phone threads with customer-facing replies and separately composed, staff-only notes, plus 1-click **Create Request** and **Link to Outage & Send ETA**.

### 4. Incident Coordination, Service Restoration & Shift Handovers

![AquaOps Incident Workspace — lifecycle state machine, per-address restoration, linked assets, and timeline](docs/assets/incident-workspace.png)

![AquaOps Shift Management & Handover — active shift metrics, auto-compiled operational snapshot, acknowledgement, and CSV/JSON export](docs/assets/shifts-handover.png)

- **Backend-enforced incident state machine**: `reported → verified → assigned → in_progress ↔ awaiting_resources → resolved → closed → reopened` (plus `cancelled`), rejecting `resolved`/`closed` with HTTP `409` while unrestored outage addresses or open linked work orders remain.
- **Outage lifecycle & public-safe feed**: emergency and planned outages, per-address partial restoration progress, water-tanker notices, resident enquiries (`POST /api/outages/:id/enquiries`), and public-safe outage feed (`GET /api/public/outages/:slug` with zero internal IDs).
- **Shift Management & Handover**: shift-level lifecycle (`shifts`, `shift_handovers`) with a current shift briefing, linked operational records and a recorded snapshot (active emergencies, outages, overdue work orders, unread communications), incoming dispatcher acknowledgement, and CSV/JSON export.

### 5. Infrastructure Assets, Preventive Maintenance & Operational Intelligence

![AquaOps Assets & Preventive Maintenance — technical specs, asset history, and due PM schedule work-order generation](docs/assets/assets-pm.png)

![AquaOps Operational Intelligence — metric formulas, period-over-period deltas, click-to-drill-down records, and CSV/JSON export](docs/assets/analytics-reporting.png)

- **Assets & Preventive Maintenance (PM)**: category-specific technical specs, linked incident/work-order history, recurring PM schedules (`asset_pm_schedules`), and 1-click **Generate due PM work orders** (creates preventive work orders with checklists and advances `next_due_at`).
- **Operational Intelligence**: live database metrics with explicit formula/exclusion definitions (`metricDefinitions`), `previousPeriod` deltas, communication response stats, interactive click-to-drill-down record drawers (`/api/analytics/drilldown`), and filtered CSV/JSON exports.
- **Administration Console**: manage users, roles, field crews (shift-scoped opt-in GPS only — dispatcher GPS sharing removed), Rudny OSM catalog import, Telegram Bot configuration, Water/Sewer categories & SLA rules, Audit Log explorer, and host-managed SQLite backups. Single-organization installations can enable an administrator download.

![Clearwater administration with organization and region selected](docs/assets/admin-console.png)

### 6. Resident & Field-Crew Mobile App (`mobile/`)
- **Resident experience** uses organization-specific outages with active-outage pre-report warning and 1-click **Log enquiry on this outage (avoid duplicate)**, Water & Sewer report categories, offline report queue, photo uploads, and direct messaging.
- **Field-crew experience**: `All` / `Urgent / High` / `In Progress` job filters, ordered status workflow, checklists, CMMS fields (`fieldObservations`, `holdReason`, `followUpRequired`), materials/resolution capture, opt-in shift-scoped GPS sharing, per-user isolated offline queues, and durable HTTP `409` conflict reconciliation UI (`SyncQueueModal`).

![Clearwater resident service status and crew job details in the iOS simulator](docs/assets/design-review/native-roles.jpg)

## Architecture

```mermaid
flowchart LR
  Desktop["Dispatcher Desktop"] -->|Private loopback| Local["Embedded API + isolated local or demo storage"]
  Desktop -->|HTTPS| API["Shared Express API"]
  Browser["Browser dispatcher"] -->|Same origin| API
  Mobile["Resident & Crew Mobile (Expo)"] -->|HTTPS + Bearer Session| API
  Telegram["Telegram bot"] --> API
  Relay["SMTP / HTTP relay"] <--> API
  API --> Domains["Domain Modules: Work Orders (CMMS), Incidents, Outages, Crews, Assets/PM, Comms, Shifts, Categories, Analytics, GIS"]
  Domains --> Policy["Tenant Isolation + RBAC + Mandatory Optimistic Concurrency"]
  Policy --> DB[("SQLite (WAL, FK ON, Forward-Only Migrations v1-v20)")]
  API --> Push["Expo Push Service"]
  GIS["Universal GIS Datasets (CSV / GeoJSON / OSM / Manual)"] --> API
```

Backend domain boundaries are decomposed under `server/domains/` (`auth`, `admin`, `territories`, `comm-providers`, `work-orders`, `incidents`, `outages`, `crews`, `assets`, `service-accounts`, `messaging`, `telegram`, `shifts`, `categories`, `notifications`, `analytics`, `duplicate-detection`) and `server/gis/` (`address-match`, `universal-import`, `routes`, `import_addresses.py`) with a thin composition root in [server/app.js](server/app.js).

SQLite (WAL mode, strict `foreign_keys = ON`, forward-only migrations `v1`–`v20`, consistent online backups) is suited for single-utility and single-server multi-organization pilot deployments running behind the standalone API process. See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md), [docs/RELEASE_READINESS.md](docs/RELEASE_READINESS.md), and [docs/MOBILE_DEVICE_QA.md](docs/MOBILE_DEVICE_QA.md) for deployment topologies, physical mobile device QA, and the PostgreSQL scaling path.

The [design notes](docs/PRODUCT_DESIGN.md) document the operational references and interface decisions. The [portfolio walkthrough](docs/PORTFOLIO_WALKTHROUGH.md) provides a repeatable demonstration using both evaluation deployments.

## Quick start & reference deployments

### Open the desktop application

Open the AquaOps macOS ARM64 development package. On the first screen you can create a local utility, open the isolated Clearwater demo, or connect to an existing AquaOps server. See the [deployment guide](docs/DEPLOYMENT.md) for installation data, remote connections, Compose, backups and upgrades.

![AquaOps first launch with local, evaluation and remote options](docs/assets/first-launch.png)

### Prerequisites
- Node.js **22.14+** for desktop, API, and Expo CLI
- npm **10+**
- Python 3 (for custom GIS address CSV import)

### Run the unified dispatch workspace (browser + API)

```bash
npm install
npm --prefix server install
cp .env.example .env
npm run dispatch
```

Open the browser workspace at `http://127.0.0.1:8790` and select **Create organization workspace**. Open **Regional configuration** to enter the service area, map center, timezone, currency, measurement system, and address convention. Use **Administration** to import data, add territories and categories, configure integrations, and provision staff.

For the optional reference deployments, run the seeders against a dedicated evaluation database before starting the workspace. Rudny uses KZT, metric units, and Asia/Qostanay. Fictional Clearwater uses USD, imperial units, and America/Los_Angeles.

```bash
mkdir -p .aquaops-demo
node server/scripts/seed-rudny-demo.js .aquaops-demo/dispatch.sqlite
node server/scripts/seed-clearwater-demo.js .aquaops-demo/dispatch.sqlite
AQUAOPS_WORKSPACE_DIR=.aquaops-demo npm run dispatch
```

Or run the separate development stack (API + Vite + Electron):

```bash
npm run dev
```

For scripted CSV imports, the Python importer accepts the documented address catalog format:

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
npm run check                                       # ESLint, automated API/domain/acceptance tests, and Vite production build
npm run test:desk                                   # Playwright lifecycle, first-run tenant switching, and conflict recovery
npm run pack                                        # Unpacked Electron desktop app bundle (host OS)
cd mobile && npm run doctor && ./node_modules/.bin/expo export --platform all
```

See [docs/API.md](docs/API.md) for the full endpoint reference and [docs/RELEASE_READINESS.md](docs/RELEASE_READINESS.md) for verified status and known deployment prerequisites.

## Security model

- **Electron hardening**: `contextIsolation: true`, renderer sandboxing, `nodeIntegration: false`, restrictive CSP, blocked external navigation, and `safeStorage`-encrypted draft IPC rejecting plaintext Linux `basic_text` downgrade.
- **Authentication**: `scrypt` password hashing, random 256-bit session tokens stored only as SHA-256 hashes, mandatory one-time password rotation, rate-limited auth endpoints, and per-user isolated mobile offline queues.
- **Tenant & role enforcement**: authenticated organization membership scopes operational records and tenant API access; role allow-lists enforce resident, crew, dispatcher, supervisor, and admin capabilities; non-crew GPS submission is rejected (`403`); attachments validate magic bytes (`JPEG`, `PNG`, `WebP`, `PDF`) and size limits; internal notes and operational GPS coordinates are never exposed to residents or public outage feeds.

Read [SECURITY.md](SECURITY.md) before internet-facing deployment.

## License

MIT. See [LICENSE](LICENSE). External map tiles and the bundled Rudny OpenStreetMap address catalog (`© OpenStreetMap contributors`, ODbL 1.0) retain their own licenses and attribution requirements.
