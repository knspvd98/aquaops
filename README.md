# AquaOps

AquaOps is a dispatch workspace for water utilities. Dispatchers review service reports, assign crews, and coordinate outages. Residents and field crews use separate views in the mobile app. Both apps share an organization-scoped API backed by SQLite.

[![Dispatch desk with an open work queue, service map, and the selected report](docs/assets/dispatch-desk.png)](docs/assets/dispatch-desk.png)

## Dispatch and field work

- **Dispatchers** log calls, link repeat reports, assign crews, and track outages and restoration by address. The desktop also includes an address catalog, service accounts, an asset register, and maintenance history.
- **Residents** submit reports, attach photos, check status, and message the utility. Reports can queue on the device and retry when the connection returns.
- **Field crews** receive assignments and update job status from the mobile app. Crew members can opt in to share location while on shift.
- **Incident coordination** groups related work orders and calls into one register. Staff can track restoration at each affected address and leave a handover note. [View the incident register](docs/assets/incident-register.png)

The desktop and mobile demos run without a server account and keep demo changes on the device.

## Run locally

Use Node.js 22.13 or newer and npm 10 or newer. From the checkout:

```bash
npm install
npm --prefix server install
cp .env.example .env
npm run dispatch
```

Open [the local dispatch workspace](http://127.0.0.1:8790) and select **Create organization workspace**. The first account administers that utility. Local workspace data and attachments are stored under `~/.aquaops` by default. Use `npm run dev` for the Electron development client and its separate API.

To start the Expo development server for the mobile app:

```bash
cd mobile
npm install
cp .env.example .env
npm start
```

Set `EXPO_PUBLIC_API_URL` to the API address the device can reach. See the [deployment guide](docs/DEPLOYMENT.md) for desktop, server, and mobile configuration.

## Service area and operations

Set the city, map center, and optional ArcGIS network overlay under **Administration → Service area**. The basemap uses [OpenStreetMap](https://www.openstreetmap.org/copyright). The Seattle example uses the [city's public water mains dataset](https://catalog.data.gov/dataset/water-mains).

- [Import an address catalog](docs/address-import.md)
- [API reference](docs/API.md)
- [Deployment guide](docs/DEPLOYMENT.md) and [pilot limitations](docs/RELEASE_READINESS.md)
- [Security policy](SECURITY.md)

Code is available under the [MIT License](LICENSE). External map tiles and GIS data retain their original terms.
