# Evaluation scope and known limitations

29 November 2026 · Desktop/API product revision `ba51ad5` · Native revision `4a5121b` · [Product CI](https://github.com/knspvd98/aquaops/actions/runs/46183843210) · [PR #7](https://github.com/knspvd98/aquaops/pull/7)

This note summarizes the existing evaluation evidence. Presentation changes do not add new verification. The macOS ARM64 candidate is unsigned and unnotarized; it is intended for operator evaluation.

| Area | Recorded evidence |
| :--- | :--- |
| Desktop | Packaged application opened the primary workspaces at multiple window sizes. Existing checks covered dispatch, incident restoration, maintenance, reporting, subscriber lookup, archive and administration. |
| Installation and storage | A fresh organization, independent Clearwater demo, saved remote connection, persistent session and embedded-worker shutdown were exercised. Automated coverage includes tenant boundaries and populated backup restoration. |
| Mobile | iOS 18.3 / Expo Go exercised resident report intake and outage enquiries, crew assignment, checklist persistence after restart and submission for supervisory approval in the desktop client. This establishes simulator behavior under the recorded conditions. |
| Integrations | A Telegram simulator and local SMTP/HTTP receivers exercised intake, deduplication, retries and authenticated delivery. Organization-owned production accounts require separate acceptance. |
| Engineering checks | The recorded product pass included ESLint, 45 automated tests, three browser E2E scenarios, Vite builds, Expo Doctor, iOS/Android bundle exports and desktop/API, mobile and Compose CI. |

## Remaining acceptance

- Physical iOS and Android devices: camera capture, hardware GPS, offline photo recovery, notifications and a complete field shift on signed builds.
- Russian interface coverage, accessibility labels, VoiceOver, Dynamic Type, magnification and keyboard-only map editing.
- Additional timezone/DST and measurement-system scenarios in calendars, exports and reporting.
- Organization-owned Telegram, email and CRM accounts; downstream delivery and operational handling.
- Signing, notarization and Windows execution before distributing native binaries.
- Staging acceptance with actual operators, including shift-length use, high-volume behavior and recorded sign-off.

SQLite currently targets single-server pilot deployments. Follow the [deployment guide](DEPLOYMENT.md) for topology, backups, credentials and upgrades, and the [mobile runbook](MOBILE_DEVICE_QA.md) for device-specific checks.

The showcase uses synthetic operational records. Clearwater is fictional; Rudny includes real OpenStreetMap addresses and retains ODbL attribution. Demonstration credentials belong only in disposable evaluation workspaces.
