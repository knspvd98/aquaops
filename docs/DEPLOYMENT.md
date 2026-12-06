# Deployment & Accessibility Guide

AquaOps is a universal, multi-organization water and wastewater utility operations platform. It separates universal application code from organization-level settings, geographic datasets, communication providers, and demonstration data.

## Supported Deployment Configurations (Verified Today)

### Operational workflow setup

In Administration, save the service categories first, then add a template for each procedure you want to reuse. A category can have one active automatic template. A dispatcher can select a manual template at intake or apply it to an existing order before the crew starts. Keep skill names consistent across templates and crew profiles. Planned materials and equipment appear on the crew’s order.

Choose elapsed time or working-calendar time for SLA and escalation clocks. A working calendar uses the organization timezone, selected weekdays, shift hours and closure dates. Category SLA takes precedence over the priority fallback. Templates and calculated deadlines are saved on orders when applied and are retained as operational records. New and eligible edited orders use the updated policy. Escalation enablement and destination are read on each sweep. The workflow queue shows pending reviews, open escalations and acknowledged history.

### Connect and test a dedicated Telegram bot

1. In Telegram, open the official BotFather, run `/newbot`, and copy the issued token into Administration → Telegram in the intended AquaOps organization. Assign a different bot to each organization. Follow the [Telegram bot setup guide](https://core.telegram.org/bots/tutorial).
2. For a first check on a private installation, choose Live Bot API (Autonomous Polling) and save. AquaOps validates a newly entered token with Telegram. An existing webhook must be removed before polling. For webhook hosting, select HTTPS Webhook instead and use the exact tenant receiver shown in the provider list and a separate randomly generated webhook secret. See [Telegram Bot API](https://core.telegram.org/bots/api).
3. Open the bot in a test Telegram account, send a synthetic request and photo, then inspect the Communication Center thread. Reply from the thread to the test account and check the delivery state. Poll now and Flush outbox are available for troubleshooting. Check the connection and next retry time for queued messages.

### Email and external customer systems

Configure Email, External CRM or Custom Webhook in Administration → Communication Channel Providers. Set a dedicated secret of at least 12 characters. Inbound webhook mode accepts normalized intake from a self-hosted mailbox or CRM bridge. Submit a stable `eventId`, a stable `threadId` or sender identity, and `text`. Verify the message and provider activity time in AquaOps. Reuse the same event ID when retrying an ambiguous response.

For replies, select the channel’s relay mode and run the [Python SMTP and HTTP relay](INTEGRATIONS.md) inside your infrastructure. The relay claims queued messages and reports acceptance, temporary failure, or terminal failure. A two-minute lease allows abandoned claims to be recovered and temporary failures use backoff. Operators can requeue terminal failures from the conversation. A successful SMTP reply records acceptance by the receiving SMTP server. Inbox placement, bounces, and CRM read receipts require downstream reporting. [Relay API contract](API.md#omnichannel-communications-telegram--shifts).

### 1. Local desktop and evaluation

Open the packaged AquaOps application. The first screen offers **Create organization**, **Explore Clearwater demo**, and **Use an existing server**. The package starts its own worker on an available loopback port for local operations. Only the desktop session can access it, and quitting AquaOps stops the worker. For spatial basemaps, configure a reachable tileserver in Administration.

Desktop user data contains `workspaces/local`, `workspaces/demo`, `connections.json`, and a small `workspace.log`. Each database has its own attachment directory and integration key. Keep this directory when replacing the application bundle. Quit AquaOps before copying or restoring the complete directory. For application removal, remove the bundle. Retain or archive its data separately according to the organization’s policy.

The bundled Clearwater evaluation database is seeded on first use. The [README](../README.md#run-locally) describes how to start the Rudny reference and Clearwater datasets in a separate local or server evaluation deployment.

### 2. Browser-Accessible Dispatcher Workspace & Standalone Admin Console (`npm run dispatch`)
The Vite frontend builds both entry points into `dist-workspace` (`npm run build:dispatch`) and is served directly by `server/workspace.js` alongside the REST API (`/api/*`):
- **Dispatcher Operations Workspace (`/` or `/index.html`)** — used by dispatchers and supervisors for intake, GIS network tracing, incident management, omnichannel comms, shifts, and maintenance.
- **Standalone Admin & GIS Console (`/admin.html`)** — restricted to `admin` accounts for SQLite health/integrity/online backups, city presets and `.env` generation, GIS Topology Studio (visual editing, GeoJSON / EPANET `.inp` / CSV import & export, customer-to-tap auto-linking), staff provisioning, and audit log inspection.

In Electron desktop mode, `npm run dev` opens the Dispatcher window while `npm run dev:admin` (or the admin-only **Admin & GIS Console ↗** launcher in the sidebar) opens the dedicated Administrator Console window.

### 3. Single-organization server with Docker Compose

From a repository checkout on a Docker host, run the following and open `http://127.0.0.1:8790` on the host.

```bash
docker compose up --build --wait
docker compose logs aquaops
```

The app and API share port 8790 and run as an unprivileged container user. Compose binds the published port to host loopback and stores the database, attachments and key in the named data volume. A local HTTPS reverse proxy can route an organization-owned hostname to the loopback port. Configure trusted forwarding and explicit allowed origins for the deployed host. Use a local/block filesystem for SQLite. [Docker Compose documentation](https://docs.docker.com/reference/cli/docker/compose/up/).

Create the first administrator on the host before exposing the service. The first successful provisioning closes anonymous organization creation by default. `AQUAOPS_ALLOW_ORG_SIGNUP=false` disables it completely. `true` requires an intentional host decision and opens provisioning to network users that can reach the service. The same policy applies to a source-based server. An explicit host setting is required if additional organizations must self-provision.

Routine business settings, geographic imports, staff, territories and workflow policies are in Administration. The organization can create work without a comprehensive address catalogue.

### 4. Connecting clients to a shared deployment

- The browser uses the same origin as the API when served in the combined workspace.
- In AquaOps Desktop, open **Workspace connection**, enter the HTTPS base address, and select **Test connection**. The test checks the API response, supported version and desktop CORS access before saving. Add the exact `null` value to the host’s explicit `AQUAOPS_ALLOWED_ORIGINS` list to support the packaged file-origin client. Configure this only when required. Authorization still requires the organization’s staff credentials. In production, point the desktop client directly at the final HTTPS address.
- In the mobile sign-in sheet, choose **Change server** to validate and save a server address. Account, cache and queue storage are scoped to the selected server and signed-in user. A deployment can also supply a default via `EXPO_PUBLIC_API_URL` and prefill the registration slug via `EXPO_PUBLIC_ORGANIZATION_SLUG`. To change an existing session’s server, sign out through the normal pending-work prompt first.
- The browser and desktop share the dispatcher application. Desktop provides OS-encrypted intake drafts when the OS storage is available. Browser draft storage follows its on-screen local storage limitations. [Draft and offline behavior](RELEASE_READINESS.md).

### 5. Multi-Organization Deployment (Single-Server SQLite)
- One AquaOps server instance can host multiple independent utility organizations (each with its own timezone, currency, language, map provider, territories/cities, GIS datasets, workflow policies, categories, and communication providers) with isolated API access, GIS catalogs, configuration, and operational data. The full database and its attachments belong to the host operator.
- Manage tenant lifecycle on the host via CLI:
  ```bash
  npm run organization:manage -- list
  npm run organization:manage -- show <slug>
  npm run organization:manage -- update <slug> --plan=standard
  npm run organization:manage -- update <slug> --status=suspended
  ```

## Required Production Server Environment

```bash
AQUAOPS_HOST=127.0.0.1 \
AQUAOPS_PORT=8787 \
AQUAOPS_DB_PATH=/var/lib/aquaops/aquaops.db \
AQUAOPS_ALLOWED_ORIGINS=https://ops.utility.example.org \
AQUAOPS_INTEGRATION_SECRET="$AQUAOPS_DEPLOYMENT_KEY" \
AQUAOPS_TRUST_PROXY=true \
AQUAOPS_ALLOW_ORG_SIGNUP=false \
AQUAOPS_ALLOW_REGISTRATION=true \
AQUAOPS_LOG_REQUESTS=true \
AQUAOPS_LOCATION_RETENTION_HOURS=24 \
npm run server
```

Set `AQUAOPS_DEPLOYMENT_KEY` through your deployment secret store before starting the API. Use a stable, randomly generated secret of at least 32 characters. For local installations without a configured secret, the API uses a private `.tgkey` file beside the database. Back up the key file or deployment secret separately and restore the same key with the database. Credentials encrypted by a previous path-derived fallback must be rotated and re-entered. A missing or unusable key leaves disk-backed credential writes disabled.

## Backups, recovery and upgrades

- A host operator owns the database for a shared deployment. Tenant administrators can use supported organization exports. Full SQLite download remains disabled for shared installations.
- The host backup command makes an online SQLite snapshot after SQLite integrity checks. Archive attachments, configuration and the private integration key separately under host access control. For a mutually consistent recovery point across the database and attachments, quiesce writes and workers before copying the data. Do not copy just an open SQLite file and discard its WAL.
- Run the CLI with the same data location as the service. The container variant writes a snapshot inside the mounted volume. Copy approved snapshots off-host to encrypted retention storage on a host-managed schedule.

  ```bash
  docker compose exec aquaops node scripts/backup-database.js /var/lib/aquaops/snapshot.sqlite
  docker compose cp aquaops:/var/lib/aquaops/snapshot.sqlite ./snapshot.sqlite
  ```

- Restore a snapshot, matching attachments and the original key into a new private data directory. Boot there with external providers isolated until testing is complete. Run `PRAGMA quick_check` and `PRAGMA foreign_key_check`, then verify organization login, key-dependent settings, sample records and attachments. Keep the original data intact until the restore is accepted.
- Before upgrading, record the current application and API version, take a recoverable snapshot, and stop the old process. Replace the application or container while preserving the data volume. Forward SQLite migrations are applied during startup, and a database from a newer schema is rejected. Check `/health`, log in as staff and open a sample attachment after restart.
- To roll back, stop the candidate and restore the pre-upgrade database, matching attachments and configuration before starting the prior application version. No automatic database down-migration is provided.

## Future Architectural Possibilities (Not Claimed as Production-Ready SaaS Yet)

AquaOps is verified for single-server municipal and multi-tenant pilot deployments. Public high-scale multi-region SaaS hosting still requires external engineering and operations infrastructure outside this repository:
- Migrating persistence behind `server/domains/` from SQLite to managed PostgreSQL + PostGIS for multi-instance horizontal scaling and HA failover.
- Signed/notarized macOS, Windows, Linux installers and App Store / Google Play signed native mobile builds.
- Off-host encrypted backup replication, centralized observability/alerting (Prometheus/OpenTelemetry), WAF/DDoS protection, attachment malware scanning, and external billing ERP / SCADA integrations.
