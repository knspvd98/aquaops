<p align="center">
  <img src="docs/assets/brand/aquaops-header.jpg" width="100%" alt="AquaOps — water utility dispatch, outages and field operations">
</p>

<p align="center">
  <a href="#about">About</a> &nbsp;·&nbsp;
  <a href="#key-capabilities">Capabilities</a> &nbsp;·&nbsp;
  <a href="#architecture-and-repository-layout">Architecture</a> &nbsp;·&nbsp;
  <a href="#quick-start">Quick start</a> &nbsp;·&nbsp;
  <a href="#demo-environments">Demo workspaces</a> &nbsp;·&nbsp;
  <a href="#configuration">Configuration</a> &nbsp;·&nbsp;
  <a href="#documentation">Documentation</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Electron-245c70?style=flat-square&amp;logo=electron&amp;logoColor=white" alt="Electron desktop">
  <img src="https://img.shields.io/badge/Node.js-3c6748?style=flat-square&amp;logo=nodedotjs&amp;logoColor=white" alt="Node.js API">
  <img src="https://img.shields.io/badge/SQLite-315775?style=flat-square&amp;logo=sqlite&amp;logoColor=white" alt="SQLite">
  <img src="https://img.shields.io/badge/React_Native-24667a?style=flat-square&amp;logo=react&amp;logoColor=white" alt="React Native mobile">
</p>

<p align="center">
  <img src="docs/assets/brand/aquaops-devices.jpg" width="100%" alt="AquaOps on desktop, resident mobile and field-crew mobile">
</p>

## About

AquaOps is dispatch and field-work software for water and wastewater utilities. Dispatchers check addresses, coordinate incidents, assign crews and track restoration. Residents report issues and follow service updates; field crews receive work and record results on site.

The desktop and browser workspaces share an organization-scoped API with resident and field-crew apps for iOS and Android.

## Key capabilities

- **Address-first dispatch.** Look up service status, related reports and open work before creating an order. Record an enquiry against an existing outage to avoid duplicate crew tasks.
- **Crew execution and review.** Assign work using duty, skills and workload; follow checklists, materials, field observations and completion evidence through supervisory approval or rework.
- **Incidents and restoration.** Link work orders and interruptions, restore individual buildings and retain the incident timeline. Closure checks account for remaining work and unrestored addresses.
- **Communication and handover.** Keep resident replies separate from staff-only notes. Link conversations to work or outages and hand over outstanding cases with a recorded shift snapshot.
- **Assets and maintenance.** Track infrastructure history, recurring maintenance schedules and due work orders. Reporting supports drilldown to source records and CSV/JSON export.
- **Organization configuration.** Set service areas, categories, SLA calendars, workflow templates, roles and communication providers. Import CSV/GeoJSON geographic data with source and license metadata.

## Architecture and repository layout

<p align="center">
  <img src="docs/assets/brand/aquaops-overview.jpg" width="100%" alt="AquaOps desktop and mobile clients connected to the operations API">
</p>

| Path | Contents |
| --- | --- |
| `src/` | Vite browser client and Electron desktop shell |
| `server/` | Express API, SQLite storage, GIS and operational domains |
| `mobile/` | Expo apps for residents and field crews |
| `docs/` | Deployment, API, integration and product guides |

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

Open [http://127.0.0.1:8790](http://127.0.0.1:8790) and create an organization workspace. Run `npm run dev` to start the API, Vite client and Electron desktop app together.

## Demo environments

The Rudny and Clearwater Basin organization examples can be loaded into a local workspace:

```bash
mkdir -p .aquaops-demo
node server/scripts/seed-rudny-demo.js .aquaops-demo/dispatch.sqlite
node server/scripts/seed-clearwater-demo.js .aquaops-demo/dispatch.sqlite
AQUAOPS_WORKSPACE_DIR=.aquaops-demo npm run dispatch
```

## Configuration

Set organization language, timezone, currency, measurement units, working schedule, service categories and operational policies in Administration.

For mobile development:

```bash
cd mobile
npm ci
cp .env.example .env
npm start
```

Set `EXPO_PUBLIC_API_URL`, `EXPO_PUBLIC_ORGANIZATION_SLUG` and `EXPO_PUBLIC_CITY_NAME` for the displayed service area in `mobile/.env`. See the [client connection guide](docs/DEPLOYMENT.md#4-connecting-clients-to-a-shared-deployment).

## Documentation

- [Deployment](docs/DEPLOYMENT.md)
- [API reference](docs/API.md)
- [Communication integrations](docs/INTEGRATIONS.md)
- [Address catalog import](docs/address-import.md)
- [Product design](docs/PRODUCT_DESIGN.md)
- [Mobile device checks](docs/MOBILE_DEVICE_QA.md)
- [Security policy](SECURITY.md)
