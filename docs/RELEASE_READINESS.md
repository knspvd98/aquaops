# AquaOps release readiness

## 28 November 2026 · PR #7

This candidate supports single-server pilot acceptance. The packaged macOS arm64 application is an unsigned dispatcher client and uses a separately running AquaOps API. The verification covered an empty workspace, the Rudny reference deployment, and the Clearwater demonstration deployment.

| Area | Verified evidence |
| --- | --- |
| Operational configuration | A first-run administrator configured a category, checklist, automatic template, approval rule, and dispatch policy in the desktop workflow. With authenticated dispatcher, supervisor and crew accounts, API tests covered manual application, crew skill checks, escalation scheduling and acknowledgement, role-enforced closure, and retry idempotency. |
| Calendar and regional settings | Tested organization-local incident and outage scheduling, DST gaps and overlaps, overnight work periods and closure dates, and reporting against stored deadlines. Confirmed organization-local analytics day boundaries, localized meter volumes and GIS distances, asset ratings and capacities that round-trip through imperial entry, and address presentation that retains imported names and the source record. |
| Desktop | Launched the packaged application, created a blank NZD workspace, and inspected all 15 major modules at 1440 × 900 in the reference deployment. Signed in to Clearwater in the same client. The module audit found no renderer errors or document-level horizontal overflow. A Clearwater supervisor closed a work order submitted from the live iOS app. |
| Interface | The desktop header shows the active organization and leaves priority, status and dispatch actions in the work pane. The mobile resident home links directly to service reports and outages. The report form uses a single category selector and inline attachment actions. The crew work order keeps save and status actions in a fixed footer inside the safe area. |
| Native iOS simulator | Authenticated as a Clearwater crew member against a live seeded API. Accepted work, travelled to site, completed two checklist items, stored material usage and observations, uploaded a selected test image, and submitted the job for review. Restarted with the API offline, then reconnected, reviewed a revision conflict caused by a concurrent dispatch edit, and retried the queued update. Switched to a Rudny resident, changed the interface language, and checked address-specific outage guidance. |
| Communications | Ran the Telegram Bot API simulator tests for polling, webhook, media retrieval, deduplication, retry and parallel outbox workers. The external-relay contract was tested locally for authorized email intake, rejected unauthorized settlement, concurrent claim exclusion, retry backoff, and final delivery acknowledgement. |
| Release checks | Local lint, 44 automated tests, three desktop browser workflows, Expo Doctor, and iOS and Android bundles. The automated suites cover cross-tenant access, backup and restore, and background-worker shutdown. |

## Open acceptance items

- Russian is available on desktop and mobile. Some operational labels, dynamic validation errors, reports and older records still display English. Free-form record content and authentic geographic names retain their source language.
- Structured GIS addresses follow the organization's convention where the address has compatible street and house fields. Crew pressure observations are still entered as free-form notes.
- Calendar and threshold changes apply when deadlines are calculated. Existing orders retain calculated deadlines until an eligible order edit recalculates them. Escalation timing uses one organization-wide calendar. Supervisory escalation alerts are in-app.
- The local Telegram simulator used test credentials. A live Telegram bot, downstream SMTP delivery and a production CRM connection still need an organization-owned endpoint and credentials. The [deployment guide](DEPLOYMENT.md) describes both setup paths.
- The iOS tests used Expo Go in a simulator. Physical camera capture, background GPS, real push delivery, signed iOS and Android builds, and Android device behavior need device acceptance. The [mobile QA runbook](MOBILE_DEVICE_QA.md) lists these checks.
- macOS signing and notarization, Windows and Linux packaging, and multi-instance hosting require environment-specific release work.
