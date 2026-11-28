# AquaOps release readiness

29 November 2026 · Desktop/API product revision `ba51ad5` · Last native code change `4a5121b` · [Product CI](https://github.com/knspvd98/aquaops/actions/runs/46183843210) · [PR #7](https://github.com/knspvd98/aquaops/pull/7)

The ARM64 macOS candidate is available for operator evaluation. The package is unsigned and has not been notarized. Its English walkthrough uses Clearwater, with separate Rudny captures showing the original geographic names and Russian incident interface.

| Current evidence | Result |
| --- | --- |
| Packaged desktop | Opened 15 primary workspaces at all four requested sizes. Checked outer horizontal overflow and renderer exceptions. Opened the highest-priority order from the briefing, previewed a crew assignment, located a subscriber’s meter history, navigated archive results with the keyboard and inspected the provider connection controls. |
| Dispatch through restoration | Inspected a live address without losing the map, checked linked incident records and handover, restored one additional building, verified the SQLite timestamp and reopened the interruption in GIS. The comparison archive includes the seeded partially restored state. |
| Maintenance, reporting and administration | Opened the PM agenda and all nine administration categories. Opened a daily report count, inspected its source records and switched between five reporting topics. The package used a temporary, populated API database. |
| Installation, tenants and recovery | Started an empty local organization with NZD and Pacific/Auckland. Verified persistent login after restart, separate Clearwater evaluation data, a saved remote profile and shutdown of the local worker. The automated suite restored a populated backup and checked organization access boundaries. |
| Mobile | On iOS 18.3, real test accounts submitted a resident report and a separate outage enquiry. A crew accepted an assignment, started the route, arrived on site and checked the required task. The checked item and session survived restart. The crew submitted materials and an observation through Expo Go. The API required supervisory review. A separate supervisor approved the same reference WO-20261128-D3DE9EF9 in the packaged desktop app. The stored order was closed, approved and retained the submitted fields. |
| Integrations | The automated suite ran the Telegram provider simulator. Local SMTP and HTTP receivers verified inbound intake, deduplication, a temporary SMTP failure with retry and authenticated CRM delivery. Organization-owned production accounts remain external acceptance. |
| Engineering | ESLint, 45 automated tests, three browser E2E scenarios and the production build passed locally. Expo Doctor passed 18 checks and both iOS and Android bundles exported for the delivered native sources. GitHub Actions passed desktop/API, mobile and Compose on the product revision. |

The comparison matrix describes each screen, role, interaction and outstanding acceptance. Controlled demonstrations establish the behavior of the tested build. Dispatcher training, time-on-task, fatigue across a shift, high-volume performance and operator sign-off still need evaluation. [Design acceptance](DESIGN_ACCEPTANCE.md)

### Open release items

- Complete the remaining Russian strings in older forms, validation, reporting and native accessibility labels. Test DST boundaries and units with additional organization calendars and exports.
- Run a full accessibility audit, including VoiceOver, Dynamic Type, magnification and keyboard-only map editing. Exercise physical camera capture, hardware GPS, offline photo storage and push delivery on signed iOS and Android builds.
- Repeat the entire fleet and shift workflow with actual operators on a staging deployment. Verify external Telegram, email and CRM using approved organization credentials, and validate signing, notarization and Windows execution before distribution.

## Earlier acceptance on the previous package

The following scenarios were recorded on the identified earlier revision. They provide history for the deployment, restore and mobile conflict paths.

28 November 2026 · AquaOps 2.0.0 · Product revision `4c8fb2a`. [PR #7](https://github.com/knspvd98/aquaops/pull/7) · [CI for the packaged revision](https://github.com/knspvd98/aquaops/actions/runs/46152543498)

The tested macOS ARM64 package can start a private local utility, open an independent Clearwater evaluation database or connect to a shared AquaOps API. The browser dispatcher and API can run together through Compose on one host. These configurations are suitable for pilot evaluation within the limits below.

| Scenario | Evidence from this pass |
| --- | --- |
| A · New organization | Opened the installed app with a fresh profile and no standalone API. Created South Ridge Utility with NZD and Pacific/Auckland, found zero work orders and GIS addresses, then restarted and signed in again. Browser E2E separately provisioned two utilities on an explicitly open test host, imported an address catalogue and configured work. |
| B · Resident report | A Rudny resident submitted a test report through iOS. The same reference appeared in the packaged dispatcher queue. The dispatcher checked its address, assigned a crew and verified the updated status on the resident screen. |
| C · Emergency incident | Browser E2E covered intake, address verification, incident lifecycle, partial restoration, crew execution and reporting. The packaged Rudny workspace was inspected with an existing incident and affected addresses. |
| D · Configurable workflow | Browser E2E and API tests exercised automatic and manual templates, categories, checklists, skills, SLA and approvals. In the actual iOS app a Clearwater crew submitted its checklist, material and observation. In the installed desktop app a separate supervisor reviewed and closed that same order. |
| E · Escalation | A supervisor opened the overdue order in the packaged workflow queue, acknowledged the escalation and verified the acknowledgement in history. API coverage exercises duplicate prevention, permitted roles and deadlines. |
| F · Preventive maintenance | The packaged agenda opened a seeded maintenance schedule. The operator selected a new date, saved a reason and verified both persisted. Automated tests exercise generation, recurring cadence, completion and maintenance history. |
| G · Communication | In the installed app, opened a conversation and linked outage and filtered by provider. Browser E2E verified separate drafts and correct public versus staff-only message visibility. The Telegram simulator covered polling, webhook, media, deduplication and retries. Local SMTP and HTTP receiver tests exercised intake, duplicate handling, SMTP temporary failure and delivery acceptance. |
| H · Shift handover | Browser E2E exercised handover. The packaged briefing displayed unresolved work, a supervisor review queue and links to incidents and outages. |
| I · Offline field work | The Clearwater crew queued a material update with the API stopped, restarted iOS and recovered the pending change. On reconnect, a dispatcher’s separate edit produced a revision conflict. The crew reconciled both values, retried and verified both on revision 3. The queue showed zero pending changes. |
| J · Tenant isolation | Verified different regional settings in Rudny, Clearwater and a clean NZD deployment. Tests cover role, tenant, record links, GIS, backup permissions and the offline queue. A test at the private loopback endpoint rejected requests lacking the desktop key and requests from foreign web origins. The native app validated a second test server, then reconnected to the original server and switched between a Clearwater crew and a Rudny resident. |
| K · Recovery | A verified SQLite host snapshot was restored to a separate directory with attachments and key file. Both organizations could log in and the other tenant received a 404 for the attachment. The backup CLI validates SQLite integrity and foreign keys before publishing a new snapshot. |
| L · Upgrade | Opened the restored schema-v19 deployment from `1373d8e` on schema v20. Verified regional settings, both accounts, SQLite integrity and matching attachment bytes. Startup rejects newer schemas. |

## Package and interface checks

- Mac ARM64 development package with its bundled worker. Tested clean first run, persistent local data, isolated synthetic data, a saved remote API profile with live sign-in and worker shutdown. Loopback port selection avoids requiring a fixed developer port.
- Fifteen major desktop views inspected at 1440 × 900. The current communications layout was checked at 1920 × 1080, 1440 × 900, 1280 × 800 and 1080 × 700. The narrow layout retains an operator action to open the address and links pane.
- English is the default. Russian coverage includes onboarding, the connection experience and parts of desktop and native operations. The packaged Russian work-order editor was checked with a real concurrent edit. It showed the conflict in Russian, preserved local changes and saved the chosen version. Literal translation-key checks cover dictionary-backed text. Report labels, older forms and runtime validation still have English gaps. Imported geographic names and free-form records retain their source language.
- Local verification passed 45 unit and API tests, three browser E2E scenarios, Expo Doctor (18 checks) and iOS/Android bundle export. GitHub Actions passed the browser and API, mobile, and Compose jobs. Compose started a clean container, provisioned a tenant, restarted the service and verified login and persistent settings.

## Remaining acceptance

- Run broader regional and accessibility checks across browser sizes, reports, administrative dialogs and native accessibility settings. GPS and notifications need device-specific acceptance. Some crew measurements are entered as observations.
- Telegram testing used the local simulator. SMTP and CRM delivery used controlled local receivers. A real bot, approved SMTP delivery and a named CRM require organization-owned credentials and endpoints. The SMTP adapter intake uses a trusted gateway and handles plain-text email. [Integration guide](INTEGRATIONS.md).
- iOS interaction tests used Expo Go. The system photo picker opened on the current pass, but the simulator driver could not select the file. The prior `338a8c7` pass did upload a test image. Physical camera capture, background GPS, push delivery, signed distribution, Android device operation, macOS notarization and multi-instance hosting need dedicated acceptance. Windows and Linux x64 unpacked builds were assembled at `8fa3b7d`. Installation and execution on those platforms remain unverified. [Mobile QA runbook](MOBILE_DEVICE_QA.md).
- Host operators own HTTPS termination, backup retention, monitoring and access to deployment secrets. Automatic updates and unattended recovery of external integrations require deployment procedures. [Deployment guide](DEPLOYMENT.md).
