"""Replace one organization's approved address snapshot in a migrated AquaOps database."""
import argparse
import json
import re
import sqlite3
from contextlib import closing
from dataclasses import asdict
from pathlib import Path

from catalog import clean, geojson, key, parse_address, read_csv, read_catalog


GENERIC_STREET_TYPES = {
    "улица", "проспект", "переулок", "бульвар", "шоссе", "проезд", "площадь", "набережная", "тупик",
    "street", "avenue", "road", "boulevard", "lane", "drive", "way", "court", "place",
}


def address_key(address):
    aliases = {"ул": "улица", "мкр": "микрорайон", "просп": "проспект", "пр": "проспект", "пер": "переулок"}
    return " ".join(aliases.get(word, word) for word in re.findall(r"[^\W_]+(?:/[^\W_]+)?", key(address)))


def canonical_key(address):
    tokens = address_key(address).split()
    house_idx = -1
    for i in range(len(tokens) - 1, -1, -1):
        if re.fullmatch(r"\d+[a-zа-яё]?(?:/[\da-zа-яё]+)?", tokens[i], flags=re.IGNORECASE):
            nxt = tokens[i + 1] if i + 1 < len(tokens) else ""
            if nxt in {"лет", "микрорайон", "квартал", "й"}:
                continue
            house_idx = i
            break
    house = tokens[house_idx] if house_idx >= 0 else ""
    street = [t for idx, t in enumerate(tokens) if idx != house_idx and t not in GENERIC_STREET_TYPES]
    core = " ".join(street) or " ".join(t for idx, t in enumerate(tokens) if idx != house_idx)
    return f"{core} {house}".strip() if house else core


def classify_district_group(district):
    folded = key(district)
    if "микрорайон" in folded or re.search(r"\bмкр\b", folded):
        return "Микрорайоны"
    if "квартал" in folded:
        return "Кварталы"
    return "Районы"


def points(source, strict):
    if source.suffix.casefold() == ".csv":
        catalog, report = read_csv(source)
        if strict and report.rejected:
            raise ValueError(f"{report.rejected} rejected rows")
        return geojson(catalog)["features"], asdict(report)
    data = json.loads(source.read_text(encoding="utf-8-sig"))
    if isinstance(data, dict) and data.get("type") == "FeatureCollection":
        return data["features"], {}
    return geojson(read_catalog(source))["features"], {}


def replace(db, slug, source, strict=False):
    features, report = points(source, strict)
    rows = set()
    for feature in features:
        geometry, props = feature["geometry"], feature["properties"]
        if geometry["type"] != "Point":
            raise ValueError("expected GeoJSON Point features")
        lng, lat = geometry["coordinates"]
        row = parse_address(props["address"], lat, lng)
        district = clean(props["district"])
        if row is None or not district or len(district) > 120:
            raise ValueError("invalid address feature")
        group = clean(props.get("group") or "") or classify_district_group(district)
        rows.add((row.address, district, address_key(row.address), canonical_key(row.address), key(district), group, "imported_poly", row.lat, row.lng))
    if not rows:
        raise ValueError("source contains no address points")
    with db:
        db.execute("BEGIN IMMEDIATE")
        org = db.execute("SELECT id FROM organizations WHERE slug=? AND status='active'", (slug,)).fetchone()
        if org is None:
            raise ValueError("active organization not found")
        db.execute("DELETE FROM gis_addresses WHERE organization_id=?", org)
        db.executemany(
            "INSERT INTO gis_addresses(organization_id,address,district,address_key,canonical_key,district_key,district_group,district_source,lat,lng) "
            "VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING", [(org[0], *r) for r in sorted(rows)],
        )
        report["stored"] = db.execute("SELECT COUNT(*) FROM gis_addresses WHERE organization_id=?", org).fetchone()[0]
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database", type=Path)
    parser.add_argument("organization")
    parser.add_argument("source", type=Path)
    parser.add_argument("--strict", action="store_true")
    args = parser.parse_args()
    try:
        with closing(sqlite3.connect(args.database.resolve().as_uri() + "?mode=rw", uri=True)) as connection:
            connection.execute("PRAGMA foreign_keys=ON")
            print(json.dumps(replace(connection, args.organization, args.source, args.strict)))
    except (sqlite3.Error, OSError, ValueError, TypeError, KeyError, AttributeError) as error:
        parser.exit(1, f"Import failed: {error}\n")
