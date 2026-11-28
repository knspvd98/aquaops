# AquaOps design and verification

- Build each workspace around its operator, their next decision and the operational state they must notice first. Give the selected record, map, conversation or analytical question a clear visual lead.
- Use spacing, alignment, typography and semantic color to direct attention. Keep ordinary metadata quiet and readable. Critical interruptions, unresolved conflicts, unsaved work and required decisions stay visible and identifiable in ways that do not depend on color.
- Keep common actions near the record and make the next action clear. Put setup, editing and infrequent operations in focused views or disclosures. Preserve the operator’s selection and input where possible.
- Design the composition for the task. Use registers, map workspaces, decision queues and detail panes where appropriate. Avoid generic dashboards, ornamental badges, repetitive uppercase headings, nested cards and artificial equal heights.
- Keep desktop and native workflows distinct. Check field actions with the keyboard raised, an offline queue and large text. Use English as the default and provide Russian equivalents for new interface strings. Preserve imported names and user-entered text.
- Preserve functional depth, authorization, revisions, tenant boundaries and offline recovery. Verify meaningful keyboard focus, screen-reader naming, scroll behavior and touch target sizes around new interactions.
- Inspect real screenshots before and after design changes. Use the packaged Electron app and native simulator where available. Include realistic, sparse, permission-restricted and error states in acceptance. Record exact revisions and distinguish actual device, emulator, browser and automated evidence.
- Follow the [product design documentation](docs/PRODUCT_DESIGN.md). Keep the [development checkpoint](docs/DEVELOPMENT_CHECKPOINT.md) current when handing off a pass.
