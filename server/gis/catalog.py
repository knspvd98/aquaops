import csv
import json
import math
import unicodedata
from collections import Counter
from dataclasses import asdict, dataclass
from pathlib import Path


def clean(value):
    return " ".join(unicodedata.normalize("NFC", value or "").split())


def key(value):
    return clean(value).casefold().replace("ё", "е")


def classify(district):
    folded = key(district)
    if "микрорайон" in folded:
        return "Микрорайоны"
    if "квартал" in folded:
        return "Кварталы"
    return "Районы"


@dataclass(frozen=True)
class Address:
    address: str
    lat: float
    lng: float


@dataclass(frozen=True)
class District:
    group: str
    name: str
    addresses: tuple[Address, ...]


@dataclass(frozen=True)
class ImportReport:
    rows: int
    addresses: int
    duplicates: int
    rejected: int
    districts: int
    rejection_reasons: dict[str, int]


def parse_address(label, lat, lng):
    try:
        address = Address(clean(label), round(float(lat), 7), round(float(lng), 7))
    except (ValueError, TypeError):
        return None
    if not address.address or len(address.address) > 180:
        return None
    if not math.isfinite(address.lat) or not math.isfinite(address.lng):
        return None
    if not (-90 <= address.lat <= 90 and -180 <= address.lng <= 180):
        return None
    return address


class Catalog:
    def __init__(self, districts):
        self.districts = tuple(sorted(districts, key=lambda item: (key(item.group), key(item.name))))
        self._by_district = {key(district.name): district for district in self.districts}

    def as_mapping(self):
        result = {}
        for district in self.districts:
            result.setdefault(district.group, {})[district.name] = [asdict(row) for row in district.addresses]
        return result

    def search(self, query="", district="", *, offset=0, limit=25):
        if offset < 0 or not 1 <= limit <= 100:
            raise ValueError("offset must be non-negative and limit must be between 1 and 100")
        needle = key(query)
        if district:
            found = self._by_district.get(key(district))
            groups = (found,) if found else ()
        else:
            groups = self.districts
        total = 0
        items = []
        for group in groups:
            for row in group.addresses:
                if needle and needle not in key(row.address):
                    continue
                if total >= offset and len(items) < limit:
                    items.append(dict(asdict(row), district=group.name, group=group.group))
                total += 1
        return {"total": total, "offset": offset, "limit": limit, "items": items}


def read_csv(path: Path):
    records = {}
    total = duplicates = rejected = 0
    reasons = Counter()
    with path.open(encoding="utf-8-sig", newline="") as stream:
        reader = csv.DictReader(stream)
        fields = set(reader.fieldnames or ())
        if not {"district_poly", "lat"} <= fields:
            raise ValueError("CSV must include district_poly and lat")
        if not fields & {"lon", "lng"} or not fields & {"full_address", "address", "street"}:
            raise ValueError("CSV must include a longitude and an address column")
        for row in reader:
            total += 1
            district = clean(row.get("district_poly"))
            title = next((row[name] for name in ("full_address", "address", "street") if clean(row.get(name))), "")
            street_only = title == row.get("street") and not any(clean(row.get(n)) for n in ("full_address", "address"))
            number = clean(row.get("house_number"))
            if street_only and number:
                title = f"{title}, {number}"
            address = parse_address(title, row.get("lat"), row.get("lng") or row.get("lon"))
            if not district or len(district) > 120:
                reasons["missing_or_invalid_district"] += 1
                rejected += 1
                continue
            if not clean(title) or len(clean(title)) > 180:
                reasons["missing_or_invalid_address"] += 1
                rejected += 1
                continue
            if address is None:
                reasons["invalid_coordinates"] += 1
                rejected += 1
                continue
            identity = key(district), key(address.address), address.lat, address.lng
            if identity in records:
                duplicates += 1
                old_district, old_address = records[identity]
                # Choose the same display spelling if the source is reordered.
                records[identity] = min((old_district, old_address), (district, address),
                                        key=lambda pair: (pair[0], pair[1].address))
            else:
                records[identity] = district, address

    districts = {}
    for district, address in records.values():
        districts.setdefault(key(district), []).append((district, address))
    items = []
    for matches in districts.values():
        district = min(name for name, _ in matches)
        addresses = tuple(sorted((row for _, row in matches), key=lambda row: (key(row.address), row.lat, row.lng)))
        items.append(District(classify(district), district, addresses))
    catalog = Catalog(items)
    return catalog, ImportReport(total, len(records), duplicates, rejected, len(items), dict(sorted(reasons.items())))


def read_catalog(path: Path):
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, dict) or not data:
        raise ValueError("expected a non-empty address catalog")
    districts = []
    seen = set()
    for group, section in data.items():
        if not isinstance(section, dict):
            raise ValueError("catalog groups must contain districts")
        for name, rows in section.items():
            normalized = key(name)
            if not normalized or normalized in seen or not isinstance(rows, list) or not rows:
                raise ValueError("district names must be unique and contain address rows")
            seen.add(normalized)
            locations = []
            for row in rows:
                address = (parse_address(row.get("address"), row.get("lat"), row.get("lng"))
                           if isinstance(row, dict) else None)
                if address is None:
                    raise ValueError(f"invalid address in district {name}")
                locations.append(address)
            districts.append(District(group, name, tuple(locations)))
    return Catalog(districts)


def geojson(catalog):
    return {
        "type": "FeatureCollection",
        "features": [
            {"type": "Feature", "geometry": {"type": "Point", "coordinates": [address.lng, address.lat]},
             "properties": {"address": address.address, "district": district.name, "group": district.group}}
            for district in catalog.districts for address in district.addresses
        ],
    }
