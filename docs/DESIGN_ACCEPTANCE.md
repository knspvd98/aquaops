# Design acceptance

Baseline PR #7 at `7eaa62a`. This pass uses the packaged application with the same product code at `4c8fb2a` for desktop comparison. Use Clearwater for English screenshots and retain original addresses and names in Rudny. Check five-second comprehension as an expert review heuristic.

| Workspace and operator | Baseline diagnosis | Redesign target |
| --- | --- | --- |
| Dispatch · incoming report and crew allocation | A large address lookup obscures the map. Similar actions compete in the record pane. | Review the selected report and map together. Show an address summary while keeping the assignment action visible. |
| Incident command · restoration coordinator | Editing dominates, right controls clip and restoration is below the form. | Show severity, service impact, map and waiting addresses first. Put editing and linking in their own contexts. |
| Work orders · dispatcher | The register jumps directly into an editor. | Let the chosen order and its next action lead. Preserve revision handling and assignment constraints. |
| Outages · restoration coordinator | A wide register makes buildings and restoration deadlines hard to compare. | Put pending restoration and estimated dates near the top. Keep the address-level action next to the interruption. |
| Communications · service agent | Navigation, context and composer compete with the message transcript. | Give selected conversation and reply the most room. Keep scope and delivery state explicit. |
| GIS · spatial analyst | The layer sidebar mixes frequent and infrequent tools. | Make the map dominant. Group drawing, data sources and selected-feature context by task. |
| Assets and PM · planner | Maintenance and registration compete with summary cards. | Separate the asset register from maintenance scheduling and reference the real work and assets. |
| Workforce · dispatcher | Summary tiles and map draw attention away from resources. | Lead with availability, workload and assigned work. Reveal position only for work that needs it. |
| Handover · outgoing and incoming dispatcher | Equal-height panels give the editing form more space than unresolved work. | Make the briefing and required acknowledgements lead. Open recording when needed. |
| Analytics · operations analyst | Report subjects compete and unavailable values dominate the page. | Choose the analytical question, compare counts and inspect the supporting records. |
| Subscribers · service agent | Totals compete with the search and the service account. | Anchor the screen on the selected account and expose its service history. |
| Review and escalations · supervisor | Separate decisions have the same visual weight as history. | Keep required decisions and evidence prominent, with completed decisions available on demand. |
| Administration · manager | All settings compete in one scrolling document. | Keep one configuration category in view. Put diagnostics next to operational recovery tools. |
| Overview, archive, preferences · staff | Generic summary presentation and repeated secondary controls. | Separate urgent attention from history and personal choices. |
| First launch and connections · staff | A stack of choices and secondary actions makes the next step ambiguous. | Make connection or provisioning the obvious first task and keep failures actionable. |
| Resident native · customer | Outages and reports appear as similar feed entries. | Lead with current service information, scope and a single report action. Keep history and preferences separate. |
| Crew native · field worker | Assignment details and inline edit controls compete with work instructions. | Lead with the location, required checks and the next action. Keep field notes, sync and conflict states usable with the keyboard. |
