# Deployment & Accessibility Guide

AquaOps is a universal, multi-organization water and wastewater utility operations platform. It separates universal application code from organization-level settings, geographic datasets, communication providers, and demonstration data.

## Supported Deployment Configurations (Verified Today)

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
