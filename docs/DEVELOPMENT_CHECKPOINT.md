# AquaOps development checkpoint

29 November 2026 · `feat/final-product-engineering` · [PR #7](https://github.com/knspvd98/aquaops/pull/7)

| Product revision | Scope |
| --- | --- |
| `7eaa62a` | Previously reviewed baseline. Comparison package used product code `4c8fb2a`. |
| `190c2e0` | Dispatch and shell, incident command, analytical drilldowns, administration and asset/maintenance navigation. |
| `c389259` | Role-specific service home and crew job navigation on iOS and Android. |
| `4f73de3` | Contextual work and outage registers, per-building restoration, handover and supervisory decisions. |
| `4a5121b` | Native checklist loading and disabled action feedback. |
| `ba51ad5` | Shift briefing, workforce dispatch, GIS tools, subscriber lookup, conversations, archive, preferences and connected Clearwater demo records. Packaged product revision. |

The documentation and comparison images sit above the packaged product revision. Use `git rev-parse HEAD` and `git status --short` to identify the checkout and any subsequent local changes. [Product revision CI](https://github.com/knspvd98/aquaops/actions/runs/46183843210)

Start with the [design acceptance matrix](DESIGN_ACCEPTANCE.md) and [release report](RELEASE_READINESS.md). The packaged multi-size tour used a synthetic Clearwater workload and a separate Rudny tenant. For the next evaluation, have an operator independently triage an address, assign work, restore an individual building and hand over an outstanding case. Record failures and elapsed time before changing the composition again.

Retest Russian runtime literals, keyboard-only GIS, accessibility font sizes, offline/restart/reconciliation with an uploaded image, real notification delivery and a full physical field shift. The reference archive includes earlier offline/conflict screenshots with their original provenance. Operator-facing source images are in `docs/assets` and the comparison plates are in `docs/assets/design-review`. The release handoff also includes original PNGs, the macOS bundle archive and checksums.

The packaged desktop uses disposable profiles during acceptance. Native acceptance used a disposable local API on 18987 and Expo Metro on 18988. The desktop tour starts and closes its own API on 8787. The clean-profile test checks that its embedded worker stops. Never commit QA databases, session tokens, integration credentials or unredacted process logs.
