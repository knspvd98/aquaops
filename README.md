<img src="docs/assets/header.svg" width="100%" alt="AquaOps — water and wastewater operations. Dispatch, coordinate, restore.">

<p align="center">
  <img src="https://img.shields.io/badge/Electron-245c70?style=flat-square&amp;logo=electron&amp;logoColor=white" alt="Electron desktop">
  <img src="https://img.shields.io/badge/Node.js-3c6748?style=flat-square&amp;logo=nodedotjs&amp;logoColor=white" alt="Node.js API">
  <img src="https://img.shields.io/badge/SQLite-315775?style=flat-square&amp;logo=sqlite&amp;logoColor=white" alt="SQLite">
  <img src="https://img.shields.io/badge/React_Native-24667a?style=flat-square&amp;logo=react&amp;logoColor=white" alt="React Native mobile">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-687a87?style=flat-square" alt="MIT License"></a>
</p>

<p align="center"><a href="#operations">Operations</a> · <a href="#desktop-browser-and-mobile">Platforms</a> · <a href="#run-locally">Quick start</a> · <a href="docs/DEPLOYMENT.md">Deployment</a> · <a href="docs/API.md">API reference</a></p>

AquaOps is a dispatch and field-work platform for water and wastewater utilities. Staff can inspect an address, coordinate an incident, assign a crew and track service restoration. Desktop, browser and mobile clients connect to an organization-scoped REST API.

AquaOps began as my diploma project, focused on water utility dispatch in Rudny, Kazakhstan. I continued developing it beyond the original academic scope into the configurable desktop, browser and mobile platform documented here.

[![AquaOps web dispatch workspace with an open work queue, service map and selected record](docs/assets/dispatch-web.png)](docs/assets/dispatch-web.png)

<sub>Clearwater Basin Water Authority is fictional. The screenshots use synthetic operational records. Real place names in the Rudny reference dataset come from OpenStreetMap.</sub>

## Operations

- **Address-first dispatch.** Look up service status, related reports and open work before creating an order. Record an enquiry against an existing outage to avoid duplicate crew tasks.
- **Crew execution and review.** Assign work using duty, skills and workload; follow checklists, materials, field observations and completion evidence through supervisory approval or rework.
- **Incidents and restoration.** Link work orders and interruptions, restore individual buildings and retain the incident timeline. Closure checks account for remaining work and unrestored addresses.
- **Communication and handover.** Keep resident replies separate from staff-only notes. Link conversations to work or outages and hand over outstanding cases with a recorded shift snapshot.
- **Assets and maintenance.** Track infrastructure history, recurring maintenance schedules and due work orders. Reporting supports drilldown to source records and CSV/JSON export.
- **Organization configuration.** Set service areas, categories, SLA calendars, workflow templates, roles and communication providers. Import CSV/GeoJSON geographic data with source and license metadata.

<table>
<tr>
<td width="50%"><a href="docs/assets/incident-workspace.png"><img src="docs/assets/incident-workspace.png" alt="Incident workspace with per-building restoration and linked operational records."></a><br><b>Incident coordination</b><br><sub>Affected addresses, restoration progress and the work still open.</sub></td>
<td width="50%"><a href="docs/assets/gis-workstation.png"><img src="docs/assets/gis-workstation.png" alt="GIS workstation showing operational layers and outage boundary tools."></a><br><b>Operational GIS</b><br><sub>Address catalogs, operational layers, outage footprints and distance tools.</sub></td>
</tr>
<tr>
<td><a href="docs/assets/comm-center.png"><img src="docs/assets/comm-center.png" alt="Conversation center with a resident message, staff note and linked outage."></a><br><b>Communication center</b><br><sub>Resident conversations and internal operational notes.</sub></td>
<td><a href="docs/assets/shifts-handover.png"><img src="docs/assets/shifts-handover.png" alt="Shift workspace with briefing, active cases and handover information."></a><br><b>Shift handover</b><br><sub>Unresolved work, briefing links and incoming dispatcher acknowledgement.</sub></td>
</tr>
</table>

## Desktop, browser and mobile

| Client | Role and capabilities |
| :--- | :--- |
| **Desktop · Electron** | Dispatch, GIS, incidents, crews, maintenance, communications and reporting. First launch offers a local utility, an isolated Clearwater demo or connection to a shared server. |
| **Browser · Vite + JavaScript** | The dispatcher workspace and REST API are served together. Staff can use the shared deployment from a desktop browser. |
| **Mobile · Expo / React Native** | Residents submit reports, attach photos, view outages and message dispatch. Field crews receive assignments, complete checklists and submit work for review. Per-user offline queues retain pending updates and surface revision conflicts. Crew location sharing is opt-in and shift-scoped. |

<p align="center">
  <a href="docs/assets/resident-mobile-ios-simulator.png"><img src="docs/assets/resident-mobile-ios-simulator.png" width="280" alt="AquaOps resident mobile home showing service updates and issue reporting."></a>
  <a href="docs/assets/crew-mobile-ios-simulator.png"><img src="docs/assets/crew-mobile-ios-simulator.png" width="280" alt="AquaOps field crew mobile assignments showing an active work order."></a>
</p>
<p align="center"><sub>Resident and field-crew screens captured in the iOS Simulator.</sub></p>

## Technical design

The Express API separates work orders, incidents, outages, crews, assets, communication and administration into domain modules. Organization membership and role checks scope access to operational records. Revision checks reject conflicting updates with HTTP 409 so clients can reconcile changes.

SQLite uses WAL mode, foreign keys, forward-only migrations and online backups. The desktop can run its own private loopback worker; a shared server connects browser, desktop and mobile users. The current storage model targets single-server pilot deployments.

Telegram supports demo, polling and webhook modes. Email and external CRM channels use the documented [SMTP/HTTP relay](docs/INTEGRATIONS.md); live delivery requires organization-owned accounts and configuration.

## Run locally

Use **Node.js 22.14+** and **npm 10+**. Python 3 is needed for the optional command-line address importer. The current development source is [PR #7](https://github.com/knspvd98/aquaops/pull/7).

```bash
git clone --branch feat/final-product-engineering https://github.com/knspvd98/aquaops.git
cd aquaops
npm ci
npm --prefix server ci
cp .env.example .env
npm run dispatch
```

Open [localhost:8790](http://127.0.0.1:8790) and select **Create organization workspace**. Configure the service area, regional settings, categories and staff in Administration. For the Electron development client, stop that process and run `npm run dev`.

<details>
<summary><b>Optional reference datasets</b></summary>

Use a dedicated disposable workspace. Rudny combines OpenStreetMap addresses with synthetic operational scenarios; Clearwater is a fictional multi-city utility. Seed accounts use demonstration credentials and must stay isolated from production.

```bash
mkdir -p .aquaops-demo
node server/scripts/seed-rudny-demo.js .aquaops-demo/dispatch.sqlite
node server/scripts/seed-clearwater-demo.js .aquaops-demo/dispatch.sqlite
AQUAOPS_WORKSPACE_DIR=.aquaops-demo npm run dispatch
```

</details>

<details>
<summary><b>Mobile development client</b></summary>

```bash
cd mobile
npm ci
cp .env.example .env
npm start
```

Set `EXPO_PUBLIC_API_URL` to the running API address reachable from the device. A phone cannot reach the computer through `127.0.0.1`. Configure the organization slug and follow the [client connection guide](docs/DEPLOYMENT.md#4-connecting-clients-to-a-shared-deployment).

</details>

## Deployment and documentation

- [Deployment and configuration](docs/DEPLOYMENT.md) — local desktop, shared server, Docker Compose, backups and upgrades.
- [API reference](docs/API.md) · [Communication relay](docs/INTEGRATIONS.md) · [Address import](docs/address-import.md).
- [Product design](docs/PRODUCT_DESIGN.md) · [Mobile device checks](docs/MOBILE_DEVICE_QA.md).
- [Evaluation scope and known limitations](docs/RELEASE_READINESS.md) · [Security policy](SECURITY.md).

The macOS evaluation package is unsigned and unnotarized. Physical-device acceptance, Windows execution, remaining Russian strings and organization-owned live integrations still need verification. See the linked release notes before deployment.

## License and geographic attribution

Code is covered by the [MIT License](LICENSE). Basemaps and the bundled Rudny address catalog contain **© [OpenStreetMap contributors](https://www.openstreetmap.org/copyright)** data under [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/). External map tiles and geographic services retain their own terms. The reference scenarios do not establish affiliation with a utility or access to its customer records.
