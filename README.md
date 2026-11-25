# AquaOps · Water Utility Operations Platform

AquaOps is a full-stack operations workspace for water supply and wastewater utilities. It combines a map-linked dispatcher desktop application, a dedicated incident coordination and service restoration workspace, a resident and field-crew mobile application, a modular Express REST API, versioned SQLite persistence, and a configurable GIS address and pipe-network layer.

![AquaOps Dispatch Desk — 3-pane queue, clustered GIS map, contextual inspector, checklist, and related-incident matching](docs/assets/dispatch-desk.png)

*All screenshots in this repository show synthetic operational data seeded from local test fixtures (`tests/fixtures/districts.csv`). No real customer PII or private utility infrastructure data is included.*

## Core operational capabilities

### 1. Map-linked Dispatch Desk & Field Checklists
- **3-pane resizable workspace**: dense triage queue (search `/`, unassigned / high-priority / overdue / my-queue filters), clustered Leaflet GIS map with toggleable `Orders`, `Outages`, `Crews` (with GPS freshness), and `Assets` layers plus district filtering and full-screen map expansion, and a contextual right-hand inspector.
- **Global command search (`Cmd/Ctrl+K`)**: instant cross-entity lookup across work orders, incidents, outages, crews, and network assets.
- **Multi-signal duplicate & related-incident detection**: automatically scores active incidents using normalized address matching (handling street abbreviations like `ул.` / `улица`, homonymous streets across districts, and house-number separation), Haversine coordinate proximity, shared infrastructure assets, category, and time window — displaying transparent match reasons so dispatchers explicitly decide whether to link.
- **Work-order field checklists & structured resolution**: inline checklist items synced across desktop and field-crew mobile, resolution notes, materials used, and related resident call aggregation with `Idempotency-Key` replay protection.
- **Server-backed intake draft recovery**: authenticated drafts persist in SQLite (`GET/PUT/DELETE /api/intake-drafts/:key`) scoped per organization and user with automatic expiry and unload flushing, plus local fallback.

### 2. Full-Page Incident Coordination & Service Restoration

![AquaOps Incident Workspace — lifecycle state machine, per-address restoration, linked assets, shift handovers, and timeline](docs/assets/incident-workspace.png)

- **Backend-enforced lifecycle state machine**: `reported → verified → assigned → in_progress ↔ awaiting_resources → resolved → closed → reopened` (plus `cancelled`).
- **Operational closure guards**: the API separates work-order completion, per-address service restoration, and incident closure. Transitions to `resolved` or `closed` are rejected with HTTP `409` while unrestored outage addresses or open linked work orders remain.
- **Outage & interruption management**: supports `emergency` and `planned` interruptions, scheduled/actual/revised/actual-restore timestamps, per-address restoration progress bars, cancellation with audit reason, and notification history.
- **Shift handovers**: timestamped handover notes with explicit cross-operator acknowledgement and a full incident event timeline.

### 3. Field Crew Scheduling & Mobile Operations

![AquaOps Field Crews — shift schedules, live GPS freshness, workload bars, and map-preview dispatch](docs/assets/crews-scheduling.png)

- **Crew scheduling board**: tracks shift windows, home districts, workload capacity bars, GPS freshness (`live` / `aging` / `stale` / `off`), and scheduling conflict flags (offline with active assignments, multiple critical jobs, high load).
- **Mandatory optimistic concurrency**: mutating work orders, incidents, and outages requires `expectedRevision` (or `revision`). Stale or missing revisions return HTTP `409` (`REVISION_CONFLICT`) with the authoritative current server state so desktop and mobile UIs let operators reload or retry without silently losing edits.
- **Resident & field-crew mobile app (`mobile/`)**: Expo React Native client with organization-scoped sign-up, offline resident report queue, offline crew status/checklist update queue, site photo upload, checklists, materials/resolution capture, 409 conflict preservation, outage restoration tracking, and opt-in background shift location sharing.

### 4. Operational Reporting & Filtered Exports

![AquaOps Operational Reporting — SLA compliance, volume trends, repeated failure locations, and CSV/JSON export](docs/assets/analytics-reporting.png)

- Real-time operational metrics computed from live database records: active incidents, open/overdue work orders, median first-response and completion times, outage restoration medians (excluding cancelled outages), SLA compliance by priority, repeated failure locations, district distribution, asset maintenance health, and filtered **CSV / JSON** exports (`/api/analytics/export`).

## Architecture

```mermaid
flowchart LR
  Desktop["Dispatcher Desktop (Electron + Vite)"] -->|HTTPS + Bearer Session| API["Modular Express REST API"]
  Mobile["Resident & Crew Mobile (Expo)"] -->|HTTPS + Bearer Session| API
  API --> Domains["Domain Modules: Work Orders, Incidents, Outages, Crews, Assets, Analytics, GIS"]
  Domains --> Policy["Tenant Isolation + RBAC + Optimistic Concurrency"]
  Policy --> DB[("SQLite (WAL, FK ON, Forward-Only Migrations v1-v15)")]
  API --> Push["Expo Push Service"]
  GIS["Optional City GIS / Address Catalog"] --> Desktop
```

Backend domain boundaries are decomposed under `server/domains/` (`auth`, `admin`, `work-orders`, `incidents`, `outages`, `crews`, `assets`, `service-accounts`, `messaging`, `notifications`, `analytics`, `duplicate-detection`) with a thin composition root in [server/app.js](server/app.js).

SQLite (WAL mode, strict `foreign_keys = ON`, forward-only migrations `v1`–`v15`, consistent online backups) is well-suited for single-utility and pilot deployments running behind the standalone API process. Client devices never open the database file directly. See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) and [docs/RELEASE_READINESS.md](docs/RELEASE_READINESS.md) for operational boundaries and the PostgreSQL scaling path.

## Quick start & demo walkthrough

### Prerequisites
- Node.js **22.13+** (CI target; local Node 20.19+ also verified with native `better-sqlite3` rebuild)
- npm **10+**
- Python 3 (for optional GIS address CSV import)

### Run the unified dispatch workspace (browser + API)

```bash
npm install
npm --prefix server install
cp .env.example .env
npm run dispatch
```

Open `http://127.0.0.1:8790` and click **Create organization workspace** to onboard an isolated utility tenant, or run the separate development stack (API + Vite + Electron):

```bash
npm run dev
```

To import a GIS address catalog (compatible with `rudny-address-catalog` CSV schema):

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
npm run organization:manage -- update demo-water --status=suspended
npm run database:backup -- /secure/backups/aquaops-backup.db
```

## Verification & quality checks

```bash
npm run check                                       # ESLint + API/domain/tenant/migration tests + Vite build
npm run test:desk                                   # Playwright E2E operational lifecycle + onboarding/restart
npm run pack                                        # Unpacked Electron desktop app bundle (host OS)
cd mobile && npx expo-doctor && npx expo export --platform android --output-dir dist-android
```

See [docs/API.md](docs/API.md) for the full endpoint reference and [docs/RELEASE_READINESS.md](docs/RELEASE_READINESS.md) for verified status and known deployment prerequisites.

## Security model

- **Electron hardening**: `contextIsolation: true`, renderer sandboxing, `nodeIntegration: false`, restrictive CSP, and blocked external navigation.
- **Authentication**: `scrypt` password hashing, random 256-bit session tokens stored only as SHA-256 hashes, mandatory one-time password rotation, rate-limited auth endpoints, and secure mobile credential storage.
- **Tenant & role enforcement**: every SQL query scopes by authenticated `organization_id`; role allow-lists enforce resident, crew, dispatcher, supervisor, and admin capabilities; attachments validate magic bytes (`JPEG`, `PNG`, `WebP`, `PDF`) and size limits; internal notes and operational GPS coordinates are never exposed to residents.

Read [SECURITY.md](SECURITY.md) before internet-facing deployment.

## License

MIT. See [LICENSE](LICENSE). External map tiles and GIS datasets retain their own licenses and attribution requirements.
