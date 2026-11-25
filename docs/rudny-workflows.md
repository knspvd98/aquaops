# Rudny dispatcher workflows

The PyQt dispatcher maintained household reports, district-wide outages, chat and the shift archive. AquaOps has separate desktop and field clients with a shared tenant-scoped API. This table tracks operator workflows across the two implementations.

| Dispatcher task | AquaOps implementation | Acceptance evidence or open work |
| --- | --- | --- |
| Register a report, assign a crew, change status | Work-order form and protected work-order routes | API tests cover resident intake, dispatcher assignment and crew access |
| Search a city address and use its coordinates | District import, address and nearest-point routes, pickers on work orders, assets and outages | GIS API integration test imports the fictional district twice and checks search, distance and tenant scope |
| Inspect records on the map | Configurable service area and operational map | Rudny preset available. Address points carry no pipe topology |
| Record several calls about one repair | Related resident reports on the dispatch desk | Repeated submissions are idempotent and audited. The browser test logs a second caller against the original work order and verifies only one crew job exists |
| Manage a multi-address outage | Outage records with a location and impact count | Need zone membership, linked incidents and per-address restoration history |
| Review conversations and send updates | Report threads, general support and mobile notifications | Telegram transport from the original dispatcher still needs integration |
| Review history and hand over work | Archive filters, audit events and operational analytics | Shift handover export and staffing calendar remain open |
| Maintain accounts and equipment | Service accounts, meters, assets, inspection events | Tenant and service-account tests in the API suite |

## Import a district snapshot

Start the API once to apply migration 8. On the server host, run the following with Python 3.10 or newer. The command replaces the selected organization's entire address snapshot in a single transaction. Other organizations keep their snapshots. A malformed file or unknown organization rolls back the import.

```sh
python3 server/gis/import_addresses.py server/data/aquaops.db demo-water tests/fixtures/districts.csv --strict
```

Accepted inputs are district CSV exports (`district_poly,street,house_number,lat,lon`), grouped JSON from the original dispatcher, and GeoJSON Point features with address and district properties. CSV rows without usable district, address or coordinates are counted by reason. Strict mode aborts on a rejected row. The fixture contains invented addresses.

Sign in as a dispatcher and open a work order, outage or asset. Enter at least two characters in its address field. Choose a result to fill the address and coordinates together. To look up existing coordinates, select **Find address near coordinates**. The nearest result must be within 500 m. Verify street-only exports before using a point as a house address.

The API reads the authenticated organization's local snapshot; address lookup does not call an external geocoder. The city preset is independent of the address source. Operators supply an approved dataset and retain its attribution. For OpenStreetMap-derived exports see [OpenStreetMap data attribution](https://www.openstreetmap.org/copyright).
