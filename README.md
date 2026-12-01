# AquaOps

![AquaOps — water utility dispatch, outages and field operations](docs/assets/brand/aquaops-header.jpg)

<p align="center">
  <img src="https://img.shields.io/badge/Electron-245c70?style=flat-square&amp;logo=electron&amp;logoColor=white" alt="Electron desktop">
  <img src="https://img.shields.io/badge/Node.js-3c6748?style=flat-square&amp;logo=nodedotjs&amp;logoColor=white" alt="Node.js API">
  <img src="https://img.shields.io/badge/SQLite-315775?style=flat-square&amp;logo=sqlite&amp;logoColor=white" alt="SQLite">
  <img src="https://img.shields.io/badge/React_Native-24667a?style=flat-square&amp;logo=react&amp;logoColor=white" alt="React Native mobile">
</p>

<p align="center"><a href="#operations">Operations</a> · <a href="#desktop-browser-and-mobile">Platforms</a> · <a href="#run-locally">Quick start</a> · <a href="docs/DEPLOYMENT.md">Deployment</a> · <a href="docs/API.md">API reference</a></p>

AquaOps is dispatch and field-work software for water and wastewater utilities. Dispatchers check addresses, coordinate incidents, assign crews and track restoration. Residents report issues and follow service updates; field crews receive work and record results on site.

## Operations

- **Address-first dispatch.** Look up service status, related reports and open work before creating an order. Record an enquiry against an existing outage to avoid duplicate crew tasks.
- **Crew execution and review.** Assign work using duty, skills and workload; follow checklists, materials, field observations and completion evidence through supervisory approval or rework.
- **Incidents and restoration.** Link work orders and interruptions, restore individual buildings and retain the incident timeline. Closure checks account for remaining work and unrestored addresses.
- **Communication and handover.** Keep resident replies separate from staff-only notes. Link conversations to work or outages and hand over outstanding cases with a recorded shift snapshot.
- **Assets and maintenance.** Track infrastructure history, recurring maintenance schedules and due work orders. Reporting supports drilldown to source records and CSV/JSON export.
- **Organization configuration.** Set service areas, categories, SLA calendars, workflow templates, roles and communication providers. Import CSV/GeoJSON geographic data with source and license metadata.

## System overview

![AquaOps applications connected through the operations API](docs/assets/brand/aquaops-overview.jpg)

## Desktop, browser and mobile

## Screenshots

![AquaOps running on desktop, resident mobile and field-crew mobile](docs/assets/brand/aquaops-devices.jpg)

![AquaOps dispatch workspace with an open work queue, map and selected record](docs/assets/dispatch-web.png)

<p align="center">
  <img src="docs/assets/resident-mobile-ios-simulator.png" width="260" alt="Resident app showing service updates and issue reporting">
  <img src="docs/assets/crew-mobile-ios-simulator.png" width="260" alt="Field-crew app showing assigned work">
</p>
<p align="center"><sub>Resident and field-crew apps in the iOS Simulator.</sub></p>

## Run locally

Requirements: **Node.js 22.14+** and **npm 10+**. Python 3 is required for the optional address-import utility.

```bash
git clone https://github.com/knspvd98/aquaops.git
cd aquaops
npm ci
npm --prefix server ci
cp .env.example .env
npm run dispatch
```

Open [http://127.0.0.1:8790](http://127.0.0.1:8790) and create an organization workspace. To run the API, Vite and Electron development client together, use `npm run dev`.

## Reference organizations

Rudny and Clearwater Basin are included as configurable organization examples. Seed both into a separate workspace directory with:

```bash
mkdir -p .aquaops-demo
node server/scripts/seed-rudny-demo.js .aquaops-demo/dispatch.sqlite
node server/scripts/seed-clearwater-demo.js .aquaops-demo/dispatch.sqlite
AQUAOPS_WORKSPACE_DIR=.aquaops-demo npm run dispatch
```

## Mobile development

```bash
cd mobile
npm ci
cp .env.example .env
npm start
```

Set `EXPO_PUBLIC_API_URL` and the organization slug in `mobile/.env`. See the [client connection guide](docs/DEPLOYMENT.md#4-connecting-clients-to-a-shared-deployment) for setup details.

## Documentation

- [Deployment](docs/DEPLOYMENT.md)
- [API reference](docs/API.md)
- [Communication integrations](docs/INTEGRATIONS.md)
- [Address catalog import](docs/address-import.md)
- [Product design](docs/PRODUCT_DESIGN.md)
- [Mobile device checks](docs/MOBILE_DEVICE_QA.md)
- [Security policy](SECURITY.md)
