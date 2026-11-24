# Deployment guide

## Recommended topology

Run the standalone AquaOps API on persistent encrypted storage and expose it only through an HTTPS reverse proxy. The API supports isolated organizations in one database; a dedicated instance per utility remains the simplest pilot topology. Desktop and mobile builds should use the same public `https://api.example.org` address.

Do not share the SQLite file over a network drive and do not let client devices connect to it directly.

## Server configuration

Required production choices:

1. Set an explicit absolute `AQUAOPS_DB_PATH` on persistent storage.
2. Bind the Node process to a private interface or `127.0.0.1` behind a reverse proxy.
3. Terminate TLS at a maintained reverse proxy or load balancer.
4. Set `AQUAOPS_ALLOWED_ORIGINS` to the exact desktop/web origins in use.
5. Set `AQUAOPS_TRUST_PROXY=true` only when the process is behind one trusted proxy.
6. Set `AQUAOPS_ALLOW_REGISTRATION=false` if resident self-registration is not required.
7. Run the service as an unprivileged operating-system account.
8. Leave `AQUAOPS_AUTO_ASSIGN=false` until crew coverage, location quality, and workload rules have been validated with dispatchers.
9. Set `AQUAOPS_LOCATION_RETENTION_HOURS` to the shortest operationally acceptable period (24 by default, 168 maximum).
10. Set `AQUAOPS_ALLOW_ORG_SIGNUP=false` after provisioning organizations unless public utility onboarding is intentional.
11. Set `AQUAOPS_AUTO_ROUTE=false` if dispatcher ownership must always be selected manually.
12. Keep `AQUAOPS_PUSH_ENABLED=true` only when outbound access to the Expo push service is approved.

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

## Desktop configuration

Build with `VITE_API_URL=https://api.example.org`. The desktop package never contains or opens the SQLite database; it communicates with the standalone API. Disable demo mode for managed installations:

```bash
VITE_API_URL=https://api.example.org \
VITE_ENABLE_DEMO=false \
npm run dist
```

Code-sign and notarize the resulting desktop packages before distribution.

## Mobile configuration

Set `EXPO_PUBLIC_API_URL=https://api.example.org`, `EXPO_PUBLIC_ORGANIZATION_SLUG`, `EXPO_PUBLIC_CITY_NAME`, and `EXPO_PUBLIC_EAS_PROJECT_ID` before producing Android or iOS builds. Use EAS Build or native platform toolchains, keep signing credentials outside the repository, and verify platform privacy disclosures for contact data, push notifications, and opt-in background field location.

## Platform operations

Organization lifecycle belongs to the service owner, not dispatchers. Run these commands only from a protected server host:

```bash
npm run organization:manage -- list
npm run organization:manage -- show utility-slug
npm run organization:manage -- update utility-slug --plan=standard
npm run organization:manage -- update utility-slug --status=suspended
```

Suspending an organization immediately invalidates all of its active sessions. Restore access with `--status=active`. The command never exposes passwords and these controls are intentionally absent from the dispatcher interface.

## Backups

Create an online consistent SQLite backup without stopping the API:

```bash
npm run database:backup -- /secure/backups/aquaops-2026-08-02.db
```

The command refuses to overwrite an existing file, restricts its permissions, and checks the source database before reporting success. Schedule it outside the application host, keep backups encrypted and versioned, and regularly restore into an isolated environment. A backup is not a disaster-recovery plan until a restore drill succeeds.

## Scaling beyond SQLite

SQLite is appropriate for a single-server deployment with moderate write concurrency. Move to PostgreSQL when you need multiple API instances, high sustained write volume, advanced analytics, or database-level high availability. Keep the existing API contract so clients do not need to change.
