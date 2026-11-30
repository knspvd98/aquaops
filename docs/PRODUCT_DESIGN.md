# AquaOps product design

A dispatch shift starts with questions about a place. What has been reported, is service already interrupted, who is handling the repair, and what can the operator tell the next caller? AquaOps keeps the address, queue, map and selected record in reach. The same records carry through incident coordination, crew work, restoration and shift handover.

## Workflow references

| Sources | Observation and AquaOps application |
| --- | --- |
| [Cityworks Workload](https://help.cityworks.com/Workload/3-1/Content/Introduction.htm) and [Motorola CommandCentral CAD](https://www.motorolasolutions.com/content/dam/msi/docs/global-software/premierone-cad/cc-cad-brochure.pdf) | Cityworks pairs assigned and unassigned work with its location on a map. Motorola shows the value of visible priority and location history in incident response. AquaOps uses the dispatch queue, address lookup and map to find the work, then puts assignment and other record actions in the selected work pane. |
| [ArcGIS Pro Contents pane](https://pro.arcgis.com/en/pro-app/2.6/help/mapping/map-authoring/contents-pane.htm), [QGIS attribute table](https://docs.qgis.org/3.44/en/docs/user_manual/working_with_vector/attribute_table.html) and [ArcGIS Field Maps inspection](https://doc.arcgis.com/en/field-maps/ios/use-maps/inspect.htm) | Layers control which data is visible. Feature details and inspection actions follow selection. AquaOps keeps layers and geospatial tools near the map and shows address and record context alongside it. The field client organizes work around the assigned order and its checklist. |
| [OpenGov Enterprise Asset Management](https://opengov.com/product-highlights/summer-2026/enterprise-asset-management/) and [IBM Maximo creating work orders](https://www.ibm.com/docs/en/masv-and-l/maximo-manage/cd?topic=orders-creating-work) | An asset and its location connect work, resources and planned procedures. AquaOps retains the link between the infrastructure register, PM schedules, generated work orders and their history. |
| [IBM Maximo PM generation](https://www.ibm.com/docs/en/masv-and-l/maximo-manage/cd?topic=records-generating-work-orders-from-preventive-maintenance) and [MaintainX work views](https://help.getmaintainx.com/view-and-filter-work-orders) | A schedule defines recurring work, an occurrence represents a due date, and a work order records execution. AquaOps displays an agenda by date with links to the schedule or generated order, alongside schedule management and maintenance history. |
| [ServiceNow task assignment](https://www.servicenow.com/docs/r/field-service-management/field-service-scheduling/manage-work-order-tasks-dw.html), [Salesforce Scheduling Console](https://help.salesforce.com/s/articleView?id=service.fs_scheduling_console_features.htm&language=en_US&type=5) and [MaintainX Workload](https://help.getmaintainx.com/schedule-work-in-the-workload-view) | Dispatch benefits from seeing location, schedule and resource availability together. AquaOps exposes shift, workload and skill context in crew and dispatch views before assignment. |
| [Zendesk composer](https://support.zendesk.com/hc/en-us/articles/4408831849882-Composing-messages-in-the-Zendesk-Agent-Workspace) and [Zendesk context panel](https://support.zendesk.com/hc/en-us/articles/4408836526362-Using-the-context-panel) | Staff need the audience of each message and related records in view. AquaOps keeps a draft within its conversation and audience, offers a mode-specific send action, and puts address and record links alongside the conversation. |

## Interface conventions

- Use the shared type, surface and semantic colors in [tokens.css](../src/renderer/tokens.css). The desktop uses a system sans-serif fallback chain. Use monospace for record IDs and endpoints, and tabular numerals when operators compare counts or times.
- Give workspace titles and the active organization a stable location. Place actions beside the record or queue they affect. Keep search, notification and account controls reachable from the shell.
- Use rows for comparable records and a detail pane for the selected record. Use a separate surface for information a person needs to read, change or confirm together.
- Keep ordinary metadata in text. Pair channel icons with names. Couple urgency and failure color with a status, deadline or reason. Overdue work and failed delivery need a next action nearby.
- Show the organization's local time, currency and units where supported. Keep imported addresses and free-form operational descriptions in their source language. Missing or synthetic billing values carry their own descriptions.
- Provide a visible keyboard focus treatment for desktop controls. Keep field checklist, observation and completion actions reachable on mobile while the record scrolls.

## Implemented workspace patterns

| Decision | Composition and interaction |
| --- | --- |
| Can dispatch resolve this call with the existing interruption? | Keep queue, map and inspector side by side. Address search replaces the selected record in the inspector. Dismiss the result to return to the same queue. Secondary shell tools sit under Workspace. |
| Which buildings are still without service? | The incident opens on its situation. Impact, map, outstanding addresses and allowed transition precede narrative. Linked records and activity have separate tabs. An editor opens on request. |
| Which crew should take the next job? | The crew roster faces work awaiting assignment. Job preview opens the map. The work-order register preserves the selected row and gives direct access to dispatch, the full order and related records. |
| What changed before this shift? | The briefing orders active work by priority. The shift workspace separates workload and handover history. Staff open an editor to record the handover or replace the shift. |
| Which records explain the number? | Choose Demand, Response and SLA, Restoration, Crews and maintenance, or Service geography. Compare period counts and use the daily table or metric action to inspect source records. The chart and the table share the reporting scope. [Grafana Explore](https://grafana.com/docs/grafana/latest/visualizations/explore/get-started-with-explore/) |
| What is the resident or field worker here to do? | Residents see current service, outage guidance and a report action. Crews see location, acceptance, required checks and a pinned work action. Field notes occupy a separate disclosure. Details and chat open within the role’s navigation. [Apple sheets](https://developer.apple.com/design/human-interface-guidelines/sheets) · [Apple tab bars](https://developer.apple.com/design/human-interface-guidelines/tab-bars) |
| Where does an operator change something? | Personal settings separate account and language from alerts. Administration opens one category at a time. In GIS, drawing and measurement sit with the map. Subscriber lookup gives address impact and report history precedence over meter entry and billing. |

## Review in the application

| Workspace | What to inspect |
| --- | --- |
| Dispatch, work orders, incidents and GIS | Search a seeded address. Compare nearby work, the current outage and the map. Open a record from the queue and confirm its selected state, actions and location agree. |
| Communications and handover | Draft a staff note, switch to a public reply and check for a separate draft. Open an incident or outage from the message context. Follow a shift briefing link to the affected record and return to the handover. |
| Maintenance and subscriber records | Open an agenda date and follow it to a schedule or generated order. Choose a replacement date and record the reason. In a subscriber account, inspect the meter unit and the source of the displayed balance. |
| Administration and setup | Compare the first-run screen, local demo and remote server picker. Verify that categories, provider state, dataset types and credential protection are readable at normal density. |
| Resident and crew | On a live test server, check outage guidance before sending a report. Open an assigned job and inspect the checklist and submission actions. Check that a failed connection gives a useful next action. |

Run the review in an empty workspace and in both seeded deployments. Use the packaged application for window sizing and the browser for keyboard and zoom checks. Exercise long names, no results, a failed connection, two open roles and the Russian interface. The [release readiness report](RELEASE_READINESS.md) records which checks ran and their scope.
