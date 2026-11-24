# Security policy

## Supported version

Security fixes are applied to the latest `2.x` release on the default branch.

## Reporting a vulnerability

Do not open a public issue containing an exploit, credential, personal information, or infrastructure detail. Contact the repository owner privately with the affected version, reproduction steps, impact, and any suggested mitigation. Allow reasonable time for investigation before disclosure.

## Deployment responsibilities

AquaOps contains customer contact information, approximate locations, and operational infrastructure data. Before production use:

- put the API behind HTTPS and network controls;
- restrict GIS layers according to the utility's disclosure policy;
- rotate the temporary password generated for every staff account;
- use least-privilege roles and promptly disable departed users;
- encrypt host storage and backups;
- define retention and deletion rules for customer reports;
- publish a clear employee-location policy; field workers explicitly start and stop background shift sharing, platform indicators remain visible, and the API deletes stale positions after 24 hours by default;
- restrict organization signup after initial provisioning and review tenant-boundary tests before every authorization change;
- configure push delivery only through an approved outbound network path and treat device tokens as credentials;
- validate automatic-assignment recommendations with dispatchers before enabling unattended assignment;
- treat internal messages and work-order audit records as operationally sensitive data;
- monitor authentication failures, API errors, and unusual data access;
- keep Node.js, Electron, Expo, and operating systems patched;
- run dependency audit and application tests in CI;
- commission a deployment-specific penetration test.

No sample credential or organization-specific cloud key belongs in this repository. `.env` and SQLite files are ignored by Git.
