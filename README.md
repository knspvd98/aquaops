<p align="center">
  <img src="docs/assets/brand/aquaops-header.jpg" width="100%" alt="AquaOps — water utility dispatch, network topology, outages and field operations">
</p>

<p align="center">
  <a href="#about">About</a> &nbsp;·&nbsp;
  <a href="#key-capabilities">Capabilities</a> &nbsp;·&nbsp;
  <a href="#architecture-and-repository-layout">Architecture</a> &nbsp;·&nbsp;
  <a href="#city-onboarding">City onboarding</a> &nbsp;·&nbsp;
  <a href="#quick-start">Quick start</a> &nbsp;·&nbsp;
  <a href="#demo-environments">Demo workspaces</a> &nbsp;·&nbsp;
  <a href="#configuration">Configuration</a> &nbsp;·&nbsp;
  <a href="#documentation">Documentation</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Electron-245c70?style=flat-square&amp;logo=electron&amp;logoColor=white" alt="Electron desktop">
  <img src="https://img.shields.io/badge/Node.js-3c6748?style=flat-square&amp;logo=nodedotjs&amp;logoColor=white" alt="Node.js API">
  <img src="https://img.shields.io/badge/SQLite-315775?style=flat-square&amp;logo=sqlite&amp;logoColor=white" alt="SQLite">
  <img src="https://img.shields.io/badge/Leaflet_GIS-2f6d5c?style=flat-square&amp;logo=leaflet&amp;logoColor=white" alt="Leaflet GIS">
  <img src="https://img.shields.io/badge/React_Native-24667a?style=flat-square&amp;logo=react&amp;logoColor=white" alt="React Native mobile">
</p>

<p align="center">
  <img src="docs/assets/brand/aquaops-devices.jpg" width="100%" alt="AquaOps on desktop, resident mobile and field-crew mobile">
</p>

## About

AquaOps is open dispatch, network-GIS, and field-operations software for water and wastewater utilities. Dispatchers look up addresses, trace water-network shutoffs, coordinate incidents, assign crews, and track restoration. System administrators and GIS engineers manage database health, backups, water-network topology, and city setup in a separate **Admin & GIS Console**. Residents report issues and follow service updates; field crews receive work and verify valves and repairs on site.

The Dispatcher Workspace, Admin Console, and iOS/Android mobile apps share a single organization-scoped REST API and SQLite database.

## Key capabilities

- **Water network topology & valve isolation.** Model the distribution network as a connected graph of nodes (sources, reservoirs, pump stations, valves, hydrants, PRVs, meter pits, service taps, junctions), pipes (diameter, material, class, age, break history), and pressure zones / DMAs. Click any pipe or valve to trace the minimal isolation boundary, automatically bypass stuck/inoperable valves, detect downstream dry zones and out-of-service hydrants, and publish targeted outages that notify **only** impacted subscribers.
- **Complaint root-cause & thematic GIS.** Correlate active "No water" and "Low pressure" work orders upstream to identify probable shared pipe or valve faults. Switch the map between diameter/class, pipe material, break risk score, condition/status, and elevation-based static pressure (`bar`), while field crews verify real valve coordinates and states on site.
- **Standalone Admin & GIS Console (`admin.html`).** Dedicated administrator portal separated from dispatchers for SQLite storage/WAL metrics, `PRAGMA quick_check`, online backups, city presets and `.env` generation, visual GIS Topology Studio, GeoJSON / EPANET `.inp` / CSV import & export, customer-to-tap auto-linking, staff provisioning, and audit logs.
- **Address-first dispatch & CMMS.** Look up 360° service status, related reports, and open work before creating an order. Assign crews by duty, skills, and workload; follow checklists, materials, field observations, supervisory review, and preventive maintenance schedules.
- **Incidents, communication & handover.** Link work orders, outages, and Telegram / email / CRM / mobile threads while keeping staff-only notes isolated from residents. Restore individual buildings, retain the full incident timeline, and hand over shifts with an automatic unresolved snapshot.

## Architecture and repository layout

<p align="center">
  <img src="docs/assets/brand/aquaops-overview.jpg" width="100%" alt="AquaOps Dispatch Desk, Admin Console, mobile clients, API, Network GIS, Address Catalog, and Messaging architecture">
</p>

| Path | Contents |
| --- | --- |
| `index.html`, `src/renderer/` | Dispatcher Operations Workspace (Vite browser client and Electron renderer) |
| `admin.html`, `src/admin/` | Standalone Admin & GIS Console (DB health, backups, Topology Studio, city setup, RBAC, audit) |
| `src/main/` | Electron desktop shell with separate Dispatcher / Admin windows and OS-encrypted drafts |
| `server/` | Express API, SQLite schema (`v21`), operational domains, address catalog, and water-network topology engine |
| `mobile/` | Expo React Native apps for residents and field crews |
| `docs/` | Deployment, API, integration, GIS import, and product guides |

## City onboarding

AquaOps adapts to any municipality regardless of its current GIS digitization stage:

| Existing city data | Fastest onboarding path in Admin Console → Topology Studio |
| --- | --- |
| **EPANET hydraulic model (`.inp`)** | Import `.inp` directly (supports WGS84 or local meter coordinates) and auto-link customer accounts to service taps. |
| **QGIS / ArcGIS / PostGIS / CAD** | Export to GeoJSON and import with automatic EN/RU attribute detection and configurable pipe endpoint snapping. |
| **Excel / CSV registries** | Upload `csv_nodes`, `csv_pipes`, and `csv_accounts` (`,` or `;` delimiters, EN/RU headers). |
| **Paper maps / greenfield** | Choose city coordinates, generate a starter network or draw mains and valves visually, then refine coordinates via field-crew GPS verification. |

## Quick start

Requirements: **Node.js 22.14+** and **npm 10+**.

```bash
git clone https://github.com/knspvd98/aquaops.git
cd aquaops
npm ci
npm --prefix server ci
cp .env.example .env
npm run dispatch
```

- **Dispatcher Workspace:** [http://127.0.0.1:8790](http://127.0.0.1:8790)
- **Admin & GIS Console:** [http://127.0.0.1:8790/admin.html](http://127.0.0.1:8790/admin.html)

Run `npm run dev` to launch the API, Vite client, and Dispatcher Electron window together, or `npm run dev:admin` to launch the standalone Admin & GIS Console in Electron.

## Demo environments

The Rudny and Clearwater Basin organization examples can be loaded into a local workspace:

```bash
mkdir -p .aquaops-demo
node server/scripts/seed-rudny-demo.js .aquaops-demo/dispatch.sqlite
node server/scripts/seed-clearwater-demo.js .aquaops-demo/dispatch.sqlite
AQUAOPS_WORKSPACE_DIR=.aquaops-demo npm run dispatch
```

## Configuration

Configure organization language, timezone, currency, measurement units, map tiles, water network topology, staff roles, and operational policies in the **Admin & GIS Console** (`admin.html`), or copy a ready-to-deploy `.env` file from **City & Deployment**.

For mobile development:

```bash
cd mobile
npm ci
cp .env.example .env
npm start
```

Set `EXPO_PUBLIC_API_URL`, `EXPO_PUBLIC_ORGANIZATION_SLUG` and `EXPO_PUBLIC_CITY_NAME` in `mobile/.env`. See the [client connection guide](docs/DEPLOYMENT.md#4-connecting-clients-to-a-shared-deployment).

## Documentation

- [Deployment & city onboarding](docs/DEPLOYMENT.md)
- [API reference](docs/API.md)
- [Communication integrations](docs/INTEGRATIONS.md)
- [Address catalog import](docs/address-import.md)
- [Product design](docs/PRODUCT_DESIGN.md)
- [Evaluation scope & release readiness](docs/RELEASE_READINESS.md)
- [Mobile device checks](docs/MOBILE_DEVICE_QA.md)
- [Security policy](SECURITY.md)
