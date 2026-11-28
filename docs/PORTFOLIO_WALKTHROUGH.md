# AquaOps portfolio walkthrough

Use a disposable evaluation workspace for this 12-minute walkthrough. The Rudny address catalogue comes from OpenStreetMap. Its work orders, incidents, accounts, messages and phone numbers are demonstration records. Clearwater Basin Water Authority is fictional.

## Prepare

- Open the packaged desktop application with a clean profile. Keep the first-run screen ready for the setup demonstration.
- Seed Rudny and Clearwater on a separate shared evaluation server using the Quick Start. Keep a dispatcher or administrator, a supervisor, a Clearwater crew account and a Rudny resident account available. Point the mobile evaluation build or simulator at the shared server. The local desktop worker serves that installation, so use the shared server for cross-device workflows. [Quick start](../README.md#quick-start--reference-deployments) · [Deployment](DEPLOYMENT.md)
- Keep the seeded data private and use only test accounts and channels. Pre-open a map while checking the demonstration network, and prepare a synthetic test image if showing attachments. [Mobile device runbook](MOBILE_DEVICE_QA.md)

## Demonstrate

1. **Set up a utility.** Open **Create organization**, select a time zone, currency, unit system and address format, then open the empty queue for the new organization. Show **Workspace connection** and choose between the local organization, Clearwater demo and the shared evaluation server.
2. **Triage the Rudny main break.** In **Dispatch desk**, search for `Ленина 107`. Review the cold-water outage, incident, existing work and water-trailer guidance. Open the linked incident and compare its work orders with the affected addresses. In **GIS workstation**, turn address and outage layers on or off and draw an outage footprint. Review the prefilled affected addresses before deciding whether to publish a new outage.
3. **Restore service by address.** Open the existing incident or its outage and inspect the restored and pending buildings on улица Ленина. Record restoration for one additional building in the disposable workspace. Reopen the incident and check progress alongside the remaining work. Show the guard on final incident closure if open work remains.
4. **Coordinate with residents.** Open the Telegram demonstration thread asking about house 109 on улица Ленина. Compare the resident message, internal note and linked outage. Compose a staff note and use the outage action to provide an ETA on the configured demo channel. On the resident mobile interface, open the outage guidance for the affected address or submit a separate test report and locate its reference in dispatch.
5. **Assign and complete a Clearwater job.** Sign in to Clearwater and find `1420 Harbor Way`. In **Administration**, show the work category, template and review policy. In **Crews**, compare duty, specialty and workload before dispatching a test order to the Northbay crew. On the crew mobile interface, open the assigned job, complete the checklist, record materials and observations, attach a test image and submit it. Reopen the desktop supervisor queue, review the submitted evidence and close the order.
6. **Plan maintenance and hand over.** In Rudny, open the asset `KNS-04-RUD` and its PM schedule. Find the next due date in the agenda or generate a due work order on a fresh fixture. Show how choosing a replacement date with a reason changes the schedule. In the shift workspace, follow a briefing link to an open incident, add a handover note and acknowledge it as an incoming dispatcher.
7. **Close with evidence.** Open **Analytics**, narrow the date or work category, drill into a result and export the visible reporting scope. In **Administration**, show the import preview, audit history and communication settings. Switch between Rudny and Clearwater to show a different currency, time zone and measurement system while preserving the imported place names.

## Evidence to present

- Use the screenshots in [the README](../README.md) or run the relevant actions live. The strongest evidence is a reference that remains visible as a report becomes a work order, crew completion enters review, or an affected building is restored.
- For offline synchronization, open a previously synced crew job, stop the evaluation API, save an update and relaunch the app. Make a conflicting dispatcher edit, bring the API back and reopen the sync queue. Show how the crew sees the revision difference before retrying.
- State the platform and conditions on screen. Label Telegram demonstration delivery, local SMTP and CRM receiver tests, and simulator behavior as such. Use the [release readiness report](RELEASE_READINESS.md) for the exact verification scope and platform limitations.
