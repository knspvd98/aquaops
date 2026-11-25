# Deployment Guide

## Recommended topology

Run the standalone AquaOps API on persistent encrypted storage behind an HTTPS reverse proxy. The API enforces tenant isolation across organizations in one database; a dedicated instance per utility remains the simplest pilot topology. Desktop and mobile clients should target the same public `https://api.example.org` endpoint and never open the SQLite file directly.

Do not place the SQLite database file on an SMB/NFS network share.

## Server configuration

Required production settings:

1. Set an explicit absolute `AQUAOPS_DB_PATH` on persistent local/block storage.
2. Bind Node to `127.0.0.1` or a private interface behind a TLS-terminating reverse proxy.
3. Set `AQUAOPS_ALLOWED_ORIGINS` to the exact desktop/web origins in use.
4. Set `AQUAOPS_TRUST_PROXY=true` only when behind a single trusted reverse proxy.
5. Set `AQUAOPS_ALLOW_REGISTRATION=false` if public resident self-registration is disabled.
6. Set `AQUAOPS_ALLOW_ORG_SIGNUP=false` after initial utility provisioning unless self-serve onboarding is intentional.
7. Run as an unprivileged operating-system user with strict permissions (`0700` data directory, `0600` database and backup files).
8. Leave `AQUAOPS_AUTO_ASSIGN=false` until crew shift coverage and location quality are operationally validated.
9. Set `AQUAOPS_LOCATION_RETENTION_HOURS` to the shortest acceptable operational window (`24` default, `168` maximum).
10. Set `AQUAOPS_PUSH_ENABLED=true` only when outbound HTTPS to Expo Push Service is permitted.

Example:

```bash
AQUAOPS_HOST=127.0.0.1 \
AQUAOPS_PORT=8787 \
AQUAOPS_DB_PATH=/var/lib/aquaops/aquaops.db \
AQUAOPS_ALLOWED_ORIGINS=https://operations.example.org \
AQUAOPS_TRUST_PROXY=true \
AQUAOPS_ALLOW_ORG_SIGNUP=false \
AQUAOPS_AUTO_ROUTE=true \
AQUAOPS_AUTO_ASSIGN=false \
AQUAOPS_PUSH_ENABLED=true \
AQUAOPS_LOG_REQUESTS=true \
AQUAOPS_LOCATION_RETENTION_HOURS=24 \
npm run server
```

## Database migrations & runtime model

- Migrations (`v1`–`v15`) run automatically and atomically on server startup in forward-only order (`schema_migrations`).
- SQLite runs in `WAL` mode with `PRAGMA foreign_keys = ON` and `busy_timeout = 5000`.
- Always create a consistent online backup before upgrading the server binary across schema versions.

## Backups & restore drill

Create an online consistent SQLite backup without stopping the API:

```bash
AQUAOPS_DB_PATH=/var/lib/aquaops/aquaops.db \
npm run database:backup -- /secure/backups/aquaops-$(date +%F).db
```

The command refuses to overwrite an existing file, applies restrictive `0600` file permissions, and verifies source integrity. Encrypt and replicate backups off-host, and test restores regularly by starting a staging instance against a restored backup and running `PRAGMA quick_check` and `PRAGMA foreign_key_check`.

## Desktop packaging

Build against your production API URL with demo mode disabled:

```bash
VITE_API_URL=https://api.example.org \
VITE_ENABLE_DEMO=false \
npm run dist
```

Code-sign and notarize macOS builds (`Developer ID Application`) and sign Windows/Linux installers before distribution. For an unsigned local verification bundle on the current OS, run `npm run pack`.

## Mobile builds

Configure `EXPO_PUBLIC_API_URL`, `EXPO_PUBLIC_ORGANIZATION_SLUG`, `EXPO_PUBLIC_CITY_NAME`, and `EXPO_PUBLIC_EAS_PROJECT_ID` in `mobile/.env` or EAS Build secrets. Keep signing keys outside the repository and ensure platform store privacy disclosures cover contact details, push notifications, and opt-in background shift location.

## Platform operations

Organization lifecycle controls are intentionally excluded from the dispatcher UI and run only on the server host:

```bash
npm run organization:manage -- list
npm run organization:manage -- show utility-slug
npm run organization:manage -- update utility-slug --plan=standard
npm run organization:manage -- update utility-slug --status=suspended
```

Suspending an organization immediately revokes all active user sessions for that tenant.

## Scaling beyond SQLite

SQLite fits single-server utility deployments with moderate write concurrency. When you require multi-instance horizontal scaling, high concurrent write throughput, or managed HA failover, migrate the database adapter behind `server/domains/` to PostgreSQL without altering the REST API or desktop/mobile clients.
