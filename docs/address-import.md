# Import a district address catalog

Start the workspace once to prepare its database. On the server host, run the following with Python 3.10 or newer. The command replaces the selected organization's entire address snapshot in a single transaction. Other organizations keep their snapshots. A malformed file or unknown organization rolls back the import.

```sh
python3 server/gis/import_addresses.py ~/.aquaops/dispatch.sqlite YOUR_WORKSPACE_ID /path/to/districts.csv --strict
```

Accepted inputs are district CSV exports (`district_poly,street,house_number,lat,lon`), grouped JSON from the original dispatcher, and GeoJSON Point features with address and district properties. CSV rows without usable district, address or coordinates are counted by reason. Strict mode aborts on a rejected row. The fixture contains invented addresses.

Sign in as a dispatcher and open a work order, outage or asset. Enter at least two characters in its address field. Choose a result to fill the address and coordinates together. To look up existing coordinates, select **Find address near coordinates**. The nearest result must be within 500 m. Verify street-only exports before using a point as a house address.

The API reads the authenticated organization's local snapshot; address lookup does not call an external geocoder. The city preset is independent of the address source. Operators supply an approved dataset and retain its attribution. For OpenStreetMap-derived exports see [OpenStreetMap data attribution](https://www.openstreetmap.org/copyright).
