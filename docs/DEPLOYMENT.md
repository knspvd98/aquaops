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

For replies, select the channel’s relay mode and run the relay inside your approved infrastructure. The relay claims pending messages over HTTPS, uses the stable AquaOps message ID to deduplicate delivery, then reports sent, retry, or failed. A two-minute lease permits recovery after a relay restart. A retry uses backoff and terminal failures can be requeued in the Communication Center. A settled sent state records the relay’s acknowledgement. The relay performs the downstream SMTP or CRM request and determines any further delivery or bounce outcome. [Relay API contract](API.md#omnichannel-communications-telegram--shifts).

### 1. Local Evaluation (Desktop / Browser + Synthetic Demos)
Run the full stack locally with either an **empty workspace** (using the first-run Organization Onboarding wizard) or one/both demonstration datasets (**Rudny Reference Demo** and **Clearwater Basin Fictional Demo**):

```bash
npm install && npm --prefix server install
cp .env.example .env
npm run dispatch  # Browser workspace and API on http://127.0.0.1:8790
```

The [README](../README.md#quick-start--reference-deployments) shows how to seed both reference organizations into a dedicated evaluation database.

### 2. Browser-Accessible Dispatcher Workspace (`npm run dispatch`)
The existing Vite/Vanilla JS frontend builds into `dist-workspace` (`npm run build:dispatch`) and is served directly by `server/workspace.js` alongside the REST API (`/api/*`). Dispatchers, supervisors, and administrators can operate AquaOps from any modern desktop browser over HTTPS without installing the Electron binary, while retaining the main dispatcher and administration modules (Dispatch Desk, GIS Workstation, Communication Center, Shifts, Assets/PM, Analytics, and Admin Console).

### 3. Single-Organization Self-Hosted Deployment
Recommended for a single municipal water/wastewater utility:
- Run the standalone Node/Express API (`npm run server` or `node server/workspace.js` for combined web + API) on encrypted local/block storage behind a TLS-terminating reverse proxy (Nginx, Caddy, or Traefik).
- Complete first-run setup in the **Organization Onboarding** modal (no source edits or manual DB edits required): set city, country, region, IANA timezone, currency, measurement units, address convention, map tile provider, initial territories, crews, and enabled channels.
- Disable public org creation afterward (`AQUAOPS_ALLOW_ORG_SIGNUP=false`).
- Do **not** place the SQLite file on SMB/NFS network storage.

### 4. Centralized Server with Multiple Desktop (Electron) & Mobile (Expo) Clients
- Host the API behind HTTPS (e.g. `https://ops.utility.example.org`).
- Build Electron desktop workstations targeting that API with demo mode disabled:
  ```bash
  VITE_API_URL=https://ops.utility.example.org VITE_ENABLE_DEMO=false npm run pack
  ```
- Point Expo mobile clients (`mobile/.env`) at `EXPO_PUBLIC_API_URL=https://ops.utility.example.org` and `EXPO_PUBLIC_ORGANIZATION_SLUG=<your-slug>`. Field crews and residents authenticate against the shared API with per-user isolated offline queues and optimistic concurrency protection.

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

## Database Migrations, Online Backups & Restore Drills

- Forward-only SQLite migrations (`v1`–`v19`) run atomically on startup (`WAL` mode, `PRAGMA foreign_keys = ON`, `busy_timeout = 5000`).
- Use the host CLI for an online backup of a shared database. A deployment with exactly one organization in the database can opt into the tenant administrator download via `AQUAOPS_ALLOW_ADMIN_BACKUP=true`. The database snapshot and attachment directory need separate backups.

  ```bash
  AQUAOPS_DB_PATH=/var/lib/aquaops/aquaops.db \
  npm run database:backup -- /secure/backups/aquaops-$(date +%F).sqlite
  ```
- Verify restores periodically by booting a staging server against the backup and running `PRAGMA quick_check` and `PRAGMA foreign_key_check`.

## Future Architectural Possibilities (Not Claimed as Production-Ready SaaS Yet)

AquaOps is verified for single-server municipal and multi-tenant pilot deployments. Public high-scale multi-region SaaS hosting still requires external engineering and operations infrastructure outside this repository:
- Migrating persistence behind `server/domains/` from SQLite to managed PostgreSQL + PostGIS for multi-instance horizontal scaling and HA failover.
- Signed/notarized macOS, Windows, Linux installers and App Store / Google Play signed native mobile builds.
- Off-host encrypted backup replication, centralized observability/alerting (Prometheus/OpenTelemetry), WAF/DDoS protection, attachment malware scanning, and external billing ERP / SCADA integrations.
