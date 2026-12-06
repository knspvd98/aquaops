<p align="center">
  <img src="docs/assets/brand/aquaops-header.jpg" width="100%" alt="AquaOps — water utility dispatch, network topology, outages and field operations">
</p>

<p align="center">
  <a href="#about">About</a> &nbsp;·&nbsp;
  <a href="#key-capabilities">Capabilities</a> &nbsp;·&nbsp;
  <a href="#water-network-topology--gis">Network topology</a> &nbsp;·&nbsp;
  <a href="#standalone-admin--gis-console">Admin console</a> &nbsp;·&nbsp;
  <a href="#architecture-and-data-model">Architecture</a> &nbsp;·&nbsp;
  <a href="#city-onboarding-all-gis-maturity-levels">City onboarding</a> &nbsp;·&nbsp;
  <a href="#quick-start">Quick start</a> &nbsp;·&nbsp;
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

AquaOps is an open water and wastewater utility operations platform built for municipal utilities of any size. It combines:

- **Dispatcher Operations Workspace (`index.html`)** for live incident triage, address-first dispatch, water-network isolation tracing, crew coordination, omnichannel communications, and shift handover.
- **Standalone Admin & GIS Console (`admin.html`)** dedicated to system administrators and GIS engineers for SQLite database operations, online backups, multi-format water network ingestion, city configuration, staff provisioning, and audit compliance — cleanly separated from day-to-day dispatchers.
- **Resident & Field-Crew Mobile Apps (`mobile/`)** for iOS and Android, sharing the same organization-scoped REST API.

## Key capabilities

- **Water network topology & hydraulic GIS.** Model the distribution network as an operational graph of nodes (sources, reservoirs, pump stations, valves, hydrants, PRVs, meter pits, service taps, junctions), pipes (diameter, material, class, install year, break history), and pressure zones / DMAs.
- **Valve isolation tracing & targeted shutoffs.** Click any pipe or valve on the map to compute the exact isolation boundary (`valvesToClose`), automatically bypass stuck/inoperable valves, identify downstream dry zones, disabled fire hydrants, and exact affected customer service accounts, then prefill an outage that notifies **only** the impacted residents.
- **Upstream complaint correlation.** Correlate active "No water" and "Low pressure" work orders against the network graph to highlight the highest-probability upstream pipe or valve fault.
- **Address-first dispatch & CMMS.** Look up 360° address context, related reports, and open work orders before dispatching. Track crews, checklists, materials, supervisory review, preventive maintenance schedules, and shift handovers.
- **Incidents & omnichannel communications.** Link work orders, outages, and Telegram / email / CRM / mobile threads while keeping staff-only internal notes isolated from residents.
- **Separated Admin & GIS Console.** Manage SQLite storage health, `PRAGMA quick_check`, online backups, city presets, `.env` generation, visual GIS editing, GeoJSON / EPANET `.inp` / CSV import & export, users, crews, and audit logs in a dedicated administrator portal.

## Water network topology & GIS

Instead of flat map pins, AquaOps maintains a connected engineering topology (`server/gis/topology.js`) shared between the backend API and browser/desktop clients:

| Capability | How dispatchers & engineers use it |
| --- | --- |
| **Valve isolation trace** | Select a leaking pipe or broken valve → BFS graph traversal finds the minimal operational isolation boundary, detects downstream dry zones cut off from water sources, and recomputes a wider boundary if any valve is marked `inoperable` / stuck. |
| **Upstream complaint root-cause** | Run **Analyze complaints** on open no-water / low-pressure orders → traces upstream paths toward water sources and ranks shared pipes/valves explaining the highest cluster of calls. |
| **Elevation-based static pressure** | Uses node elevation (`elevation_m`) and zone hydraulic grade (`source_head_m`) to estimate static pressure (`bar`) across nodes and flag low/high pressure anomalies. |
| **Pipe break risk scoring** | Scores every segment (`low` / `medium` / `high` / `critical`) from material, age, recorded break count, active leak status, and linked work orders. |
| **Thematic map modes** | Switch the GIS Workstation map between **Diameter / Class**, **Pipe Material**, **Break Risk**, **Condition / Status**, and **Estimated Pressure (bar)**. |
| **Targeted outage alerts** | Publish an outage directly from an isolation trace so notifications are sent strictly to residents linked to `affectedAccountIds`, reducing alert fatigue. |
| **Field crew GPS verification** | Crews verify real valve locations, depths, and states on site (`POST /api/network/nodes/:id/verify`), continuously improving GIS accuracy. |

## Standalone Admin & GIS Console

Infrastructure, database administration, and GIS topology editing live in a separate entry point (`admin.html`, or `npm run dev:admin` in Electron) accessible exclusively to accounts with the `admin` role:

- **Infrastructure & Database:** live SQLite storage and WAL metrics, schema migration version (`v21`), `PRAGMA quick_check`, expired session purging, and consistent online SQLite backups (`create`, `list`, `download` on single-organization deployments).
- **City Onboarding & Deployment:** built-in regional presets (`custom`, `clearwater`, `rudny`, `london`, `berlin`, `almaty`), custom map coordinates, timezone, currency, measurement units, address conventions, basemap tile URL, and a live-generated `.env` deployment kit.
- **GIS Topology Studio:** interactive Leaflet editor (place nodes, connect pipes by clicking two nodes, manage pressure zones/DMAs), multi-format importer (GeoJSON with English/Russian attribute auto-detection and endpoint snapping, EPANET 2.2 `.inp`, CSV nodes/pipes/accounts), starter city network generator, automated customer-to-tap proximity linker, topology QA validator, and GeoJSON / EPANET `.inp` export.
- **Users, Crews, Service Accounts & Audit:** staff provisioning with one-time passwords, session revocation, crew management, billing account tap-linking, and filterable audit logs.

## Architecture and data model

<p align="center">
  <img src="docs/assets/brand/aquaops-overview.jpg" width="100%" alt="AquaOps desktop and mobile clients connected to the operations API">
</p>

```mermaid
flowchart LR
  subgraph Clients
    D["Dispatcher Workspace<br/>(index.html · Browser / Electron)"]
    A["Standalone Admin & GIS Console<br/>(admin.html · Browser / Electron)"]
    M["Resident & Field-Crew Apps<br/>(Expo React Native)"]
    C["Omnichannel Bridges<br/>(Telegram · Email · CRM · Webhooks)"]
  end

  subgraph Server["AquaOps Node.js / Express API (server/)"]
    AUTH["Auth, RBAC & Tenant Isolation"]
    OPS["Operations Domains<br/>Work Orders · Incidents · Outages · Shifts · PM"]
    GIS["GIS & Topology Engine<br/>Address Catalog · Graph Trace · EPANET/GeoJSON/CSV"]
    INFRA["Admin Infrastructure<br/>SQLite Health · Online Backups · Audit Log"]
  end

  subgraph Storage
    DB[("SQLite (WAL)<br/>Schema v21")]
    FS[("Attachments &<br/>Online Backups")]
  end

  D --> AUTH
  A --> AUTH
  M --> AUTH
  C --> OPS
  AUTH --> OPS
  AUTH --> GIS
  AUTH --> INFRA
  OPS --> DB
  GIS --> DB
  INFRA --> DB
  OPS --> FS
  INFRA --> FS
```

### Topology & operational schema (Migration v21)

```mermaid
erDiagram
  ORGANIZATIONS ||--o{ PRESSURE_ZONES : defines
  ORGANIZATIONS ||--o{ NETWORK_NODES : owns
  ORGANIZATIONS ||--o{ NETWORK_PIPES : owns
  ORGANIZATIONS ||--o{ SERVICE_ACCOUNTS : serves
  ORGANIZATIONS ||--o{ WORK_ORDERS : tracks
  ORGANIZATIONS ||--o{ OUTAGES : publishes

  PRESSURE_ZONES ||--o{ NETWORK_NODES : contains
  PRESSURE_ZONES ||--o{ NETWORK_PIPES : contains
  NETWORK_NODES ||--o{ NETWORK_PIPES : "start_node_id / end_node_id"
  NETWORK_NODES ||--o{ SERVICE_ACCOUNTS : "service_node_id (tap)"
  NETWORK_NODES ||--o{ WORK_ORDERS : "node_id"
  NETWORK_PIPES ||--o{ WORK_ORDERS : "pipe_id"
  OUTAGES }o--o{ NETWORK_PIPES : "affected_pipe_ids_json"
  OUTAGES }o--o{ NETWORK_NODES : "closed_valve_ids_json"
  OUTAGES }o--o{ SERVICE_ACCOUNTS : "affected_account_ids_json"
```

### Repository layout

| Path | Contents |
| --- | --- |
| `index.html`, `src/renderer/` | Dispatcher Operations Workspace (Vite browser client + Electron renderer) |
| `admin.html`, `src/admin/` | Standalone Admin & GIS Console (Infrastructure, City Kit, Topology Studio, RBAC, Audit) |
| `src/main/` | Electron main process with separate Dispatcher / Admin windows and OS-encrypted drafts |
| `server/` | Express API, SQLite schema (`v21`), operational domains, GIS address catalog & topology graph engine (`server/gis/topology.js`, `server/domains/topology.js`) |
| `mobile/` | Expo React Native apps for residents and field crews |
| `tests/` | Unit, API, topology, security, relay smoke, and Playwright E2E test suites |
| `docs/` | Deployment, API, integration, GIS import, and product guides |

## City onboarding (all GIS maturity levels)

Any municipality can adopt AquaOps regardless of its current GIS digitization stage:

| City GIS maturity | Fastest onboarding path in AquaOps Admin Console |
| --- | --- |
| **Hydraulic model (EPANET)** | Upload `.inp` in **Topology Studio → Import** (supports WGS84 or local meter coordinates) → auto-link customer accounts. |
| **QGIS / ArcGIS / PostGIS / AutoCAD** | Export layers to GeoJSON → upload in **Topology Studio → Import** (auto-maps EN/RU attributes and snaps pipe endpoints within configurable tolerance). |
| **Spreadsheets (Excel / CSV)** | Upload `csv_nodes`, `csv_pipes`, and `csv_accounts` (supports `,` and `;` delimiters with EN/RU column headers). |
| **Paper maps / starting from scratch** | Pick city coordinates → generate a starter model or draw valves & mains directly in the visual editor → refine exact coordinates via field-crew GPS verification. |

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

- **Dispatcher Operations Workspace:** [http://127.0.0.1:8790](http://127.0.0.1:8790)
- **Standalone Admin & GIS Console:** [http://127.0.0.1:8790/admin.html](http://127.0.0.1:8790/admin.html)

For local Electron desktop development:

```bash
npm run dev        # Starts API + Vite + Dispatcher Electron window
npm run dev:admin  # Starts API + Vite + Standalone Admin & GIS Console Electron window
```

## Demo environments

The Rudny and Clearwater Basin organization examples can be loaded into a local workspace:

```bash
mkdir -p .aquaops-demo
node server/scripts/seed-rudny-demo.js .aquaops-demo/dispatch.sqlite
node server/scripts/seed-clearwater-demo.js .aquaops-demo/dispatch.sqlite
AQUAOPS_WORKSPACE_DIR=.aquaops-demo npm run dispatch
```

## Configuration

Configure organization language, timezone, currency, measurement units, map center, tile server, and water network topology from the **Admin & GIS Console** (`admin.html`), or generate a ready-to-deploy `.env` file under **City & Deployment**.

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
