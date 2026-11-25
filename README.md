# AquaOps · Utility dispatch

AquaOps is an open, vendor-neutral operations workspace for water utilities. It combines a dispatcher desktop application, a resident and field-crew mobile application, a role-protected REST API, SQLite storage, and a configurable GIS network layer.

![Dispatch desk with a work queue, service map and crew assignment](docs/assets/dispatch-desk.png)

The dispatch desk opens with active reports ordered by urgency. Choose a report or map point to inspect its location, assign an available field crew, or open its conversation. When another resident calls about the same repair, log their address and report on the existing work order. Reports are timestamped and audited. New installations start with Rudny as the service area. Operators can configure another city, organization and approved GIS layers.

The repository is intentionally generic: branding, service area, map center, API address, and utility network source are configuration values rather than hard-coded organization details. It can operate in any country; an approved pipe-network layer is useful but not required.

> **Current status:** production-oriented pilot build. Tenant isolation, versioned migrations, mobile push delivery, background field location, and offline report queuing are implemented and tested. Internet-facing operation still requires managed infrastructure, signing, monitoring, backups, and a deployment-specific security review. See [release readiness](docs/RELEASE_READINESS.md).

## Incident coordination

In the signed-in dispatch desk, select a work order and open **Incidents**. The register suggests active incidents sharing its address. Staff can group multiple work orders, inspect the calls associated with them, and record an interruption by address or imported district. Each address has its own restoration timestamp. Service stays interrupted until every address is restored. Dispatchers can leave a handover note for another staff member to acknowledge. A revision check prevents concurrent operators from silently overwriting each other.

## What is included

Dispatchers can select an address from their utility’s own catalog when recording a work order, outage or asset. The selected address supplies the map coordinates. [Address import guide](docs/address-import.md)

- **Dispatcher desktop:** dense work-order triage, separate dispatcher and crew routing, a live crew dispatch board with location freshness and direct assignment, server-paginated service-account search, account/meter/report detail, asset registry and maintenance history, report and general-support conversations, protected attachments, unread counts, outage coordination, operational analytics, archive, map layers, filters, and status tracking.
- **Resident mobile experience:** organization-scoped account registration, issue reporting with photos and optional location, offline outbox and automatic retry, outage notices, push and in-app notifications, report status tracking, report conversation, and general support chat.
- **Field-crew mobile experience:** assigned jobs, reporter details, route handoff, controlled status transitions, shared/internal report messages, push notifications, and opt-in shift location sharing that can continue in the background.
- **AquaOps API:** authenticated REST endpoints, role-based access, rate-limited authentication, strict payload validation, and parameterized SQL.
- **SQLite storage:** tenant-keyed organizations and records, versioned forward migrations, WAL mode, foreign-key enforcement, indexes, and a standalone API process that keeps the database away from client devices.
- **Platform operations:** protected server-side organization lifecycle controls and consistent online database backups, kept outside the dispatcher interface.
- **Location-independent mapping:** OpenStreetMap works for any service area, with optional ArcGIS pipe-network overlays queried by the current map bounds.
- **Offline-friendly demo:** both desktop and mobile can be explored without a server account; demo changes stay on that device.

## Architecture

```mermaid
flowchart LR
  Resident["Resident mobile app"] -->|HTTPS + bearer session| API["AquaOps REST API"]
  Crew["Field crew mobile app"] -->|HTTPS + bearer session| API
  Desktop["Dispatcher desktop"] -->|Local or remote API| API
  API --> Tenant["Organization isolation + role policy"]
  Tenant --> DB[("SQLite database")]
  API --> Push["Expo push delivery"]
  GIS["Public city GIS service"] -->|Viewport GeoJSON| Desktop
```

SQLite is a good fit for a single utility or a small deployment when it runs behind the API. Mobile and desktop clients never open the database file directly. A larger installation can replace the repository layer with PostgreSQL later without changing client workflows.

Customer portal logins are not treated as billing accounts. AquaOps stores service accounts separately with account number, service address, customer type, status, balance snapshot, meter identity and reading, optional portal-user link, and linked report history. The desktop requests one page at a time, so the interface does not load a city-wide customer population into memory.

## Connected operations workflow

Report-specific messages remain attached to their work order. Shared messages are visible to the reporting customer, assigned crew, and staff; internal notes stay visible only to staff and the assigned crew. A separate general-support thread handles questions that are not tied to a report. Desktop and mobile clients refresh the shared API automatically, while unread counts keep the dispatcher queue scannable.

For an unassigned report, AquaOps first ranks eligible dispatchers by active workload, role, and available working position. It separately ranks crews by workload, status, distance, and location freshness. The desktop shows both recommendations before routing. Dispatcher routing is enabled by default; set `AQUAOPS_AUTO_ROUTE=false` to require manual ownership. Set `AQUAOPS_AUTO_ASSIGN=true` only when automatic field assignment has been accepted operationally.

The **Field crews** view combines the latest opt-in crew positions, location freshness, team status, active assignments, and the unassigned work queue. A dispatcher can preview the selected crew against a job, explicitly dispatch that crew, or use the workload-and-distance recommendation. Offline crews and crews from another organization are rejected by the API; each dispatch is audited and sent to the assigned crew's mobile notification inbox.

Field and dispatcher positions are opt-in. Residents never receive employee coordinates. A field worker explicitly starts and stops a shift; Android shows a foreground-service notice and iOS shows its background-location indicator while shift tracking is active. The API removes stale coordinates after the configured retention window (24 hours by default).

## Browser acceptance test

With dependencies installed, run `npx playwright install chromium` and `npm run test:desk`. The tests exercise intake, address selection, crew assignment, repeat calls and chat on port 8787. A separate workspace on port 18791 verifies organization setup and a server restart. Each test uses its own temporary database. Set `PLAYWRIGHT_CHROMIUM_EXECUTABLE` to test with an installed Chrome binary.

## Requirements

- Node.js **22.13 or newer**
- npm 10 or newer
- macOS, Windows, or Linux for the desktop app
- Expo-compatible Android or iOS tooling for native mobile builds

## Run the dispatch workspace

```bash
npm install
npm --prefix server install
cp .env.example .env
npm run dispatch
```

Open `http://127.0.0.1:8790` and choose **Create organization workspace**. The first account administers that utility. Register your field crews under **Administration**. Newly created organizations start with an empty roster and queue.

This command serves the built client and its API from one local address. Data persists in `~/.aquaops/dispatch.sqlite` and attachments in `~/.aquaops/attachments`. Use `AQUAOPS_WORKSPACE_DIR` to select a different data directory and `AQUAOPS_WORKSPACE_PORT` to change the port. Stop the service with Ctrl+C. The optional Electron development client and its separate API start with `npm run dev`.

For the separate development API, create a dispatcher account in its SQLite database:

```bash
npm run user:create -- dispatcher@example.com dispatcher "Operations Dispatcher"
```

The command prints a random one-time password. Use the visible **Sign in** action in the desktop header; the application requires the password to be changed before the shared workspace opens.

Create a field account linked to a seeded crew:

```bash
npm run user:create -- crew@example.com crew "Crew Lead" --crew=crew-central
```

Service owners can list, inspect, suspend, reactivate, or change the plan of an organization from the protected server host. Dispatchers cannot access these controls:

```bash
npm run organization:manage -- list
npm run organization:manage -- update demo-water --status=suspended
```

## Run the mobile app

```bash
cd mobile
npm install
cp .env.example .env
npm start
```

For a physical phone, set `EXPO_PUBLIC_API_URL` to an HTTPS deployment or to the development computer's LAN address. The API must listen on `0.0.0.0` for LAN testing:

```bash
AQUAOPS_HOST=0.0.0.0 npm run server
```

Do not expose that development command to the public internet. Use the production guidance in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Configure another city

Administrators can use **Administration → Service area** in the desktop app. Included starting points cover Rudny, Astana, Almaty, Shymkent, and the Seattle public-GIS demo; they are examples, not an allow-list. Advanced coordinates and the optional GIS connection stay collapsed during normal setup. Demo reports are generated around the selected map center.

Set the following values in `.env`:

- `VITE_CITY_NAME`, `VITE_CITY_REGION`
- `VITE_MAP_CENTER_LAT`, `VITE_MAP_CENTER_LNG`, `VITE_MAP_ZOOM`
- `VITE_WATER_NETWORK_URL` — an ArcGIS `FeatureServer/<layer>` endpoint supporting GeoJSON queries
- `VITE_WATER_NETWORK_SOURCE_NAME`, `VITE_WATER_NETWORK_SOURCE_URL`

Leave the network fields blank where a public layer does not exist; the basemap, outage markers, customer reports, and crew workflow will continue to work. Private GIS should be exposed only through an approved HTTPS service.

The public-GIS demonstration uses the [City of Seattle public Water Mains dataset](https://catalog.data.gov/dataset/water-mains). Its public view is intentionally limited and omits sensitive transmission infrastructure. Operators are responsible for verifying the license, attribution, accuracy, and disclosure policy of any replacement layer.

Set `EXPO_PUBLIC_CITY_NAME` in `mobile/.env` to show the matching city or service-area label in the phone app.

## Quality checks

```bash
npm run check
npm audit
npm audit --prefix server
cd mobile
npx expo-doctor
npx expo export --platform android --output-dir dist-android
npm audit --omit=dev
```

## Security model

- Electron uses `contextIsolation`, renderer sandboxing, disabled Node integration, a restrictive content security policy, and blocked in-window external navigation.
- Passwords use Node's `scrypt`; plaintext passwords are never stored.
- Session tokens are random 256-bit values; only SHA-256 token hashes are stored in SQLite.
- Mobile session tokens use the operating system's secure credential storage.
- API writes are allow-listed by role. Residents cannot choose priority or assignment, crews can update only the status of their assigned jobs, and outages require a staff role.
- Crew status changes must follow the assigned → en route → on site → resolved sequence.
- Customer messages are scoped to their own reports; internal notes and operational positions are never returned to residents.
- Assignment decisions and work-order changes are written to an audit trail.
- SQLite writes are parameterized and request bodies are size-limited.

Read [SECURITY.md](SECURITY.md) before an internet-facing deployment.

## License

MIT. See [LICENSE](LICENSE). External map tiles and GIS data retain their own licenses and attribution requirements.
