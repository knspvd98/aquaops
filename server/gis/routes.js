const fs = require('node:fs');
const path = require('node:path');
const {
  canonicalAddressKey,
  classifyDistrictGroup,
  parseCanonicalAddress,
  searchKey
} = require('./address-match');

const RUDNY_CATALOG_PATH = path.join(__dirname, 'rudny-catalog.json');

function distanceMeters(lat, lng, row) {
  const radians = Math.PI / 180;
  const a = Math.sin((row.lat - lat) * radians / 2) ** 2 +
    Math.cos(lat * radians) * Math.cos(row.lat * radians) * Math.sin((row.lng - lng) * radians / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(Math.min(1, a)));
}

function boundingBoxForMeters(lat, lng, meters) {
  const dLat = meters / 111_320;
  const cosLat = Math.max(0.1, Math.cos((lat * Math.PI) / 180));
  const dLng = meters / (111_320 * cosLat);
  return {
    minLat: lat - dLat,
    maxLat: lat + dLat,
    minLng: lng - dLng,
    maxLng: lng + dLng
  };
}

function pointInPolygon(lat, lng, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [xi, yi] = ring[i]; // [lat, lng]
    const [xj, yj] = ring[j];
    const intersect = ((yi > lng) !== (yj > lng)) &&
      (lat < ((xj - xi) * (lng - yi)) / ((yj - yi) || 1e-12) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

function loadBundledRudnyCatalog() {
  if (!fs.existsSync(RUDNY_CATALOG_PATH)) return null;
  return JSON.parse(fs.readFileSync(RUDNY_CATALOG_PATH, 'utf8'));
}

function inferDistrictSource(item) {
  if (item.districtSource) return item.districtSource;
  // OSM named polygons (микрорайон / квартал / named suburb) vs street-name fallback groupings
  const dist = searchKey(item.district);
  if (dist.includes('микрорайон') || dist.includes('квартал') || dist.includes('ауданы') || dist.includes('поселок')) {
    return 'osm_boundary';
  }
  return 'inferred_nearest';
}

function importRudnyCatalogForOrganization(db, organizationId) {
  const catalog = loadBundledRudnyCatalog();
  if (!catalog || !Array.isArray(catalog.addresses)) {
    throw new Error('Bundled Rudny address catalog file is unavailable.');
  }
  const tx = db.transaction(() => {
    const insert = db.prepare(`
      INSERT INTO gis_addresses (
        organization_id, address, address_key, canonical_key, district, district_key,
        district_group, district_source, lat, lng,
        external_id, street, house_number, coordinate_quality, source_attribution, aliases_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(organization_id, address_key, district_key, lat, lng) DO UPDATE SET
        canonical_key = excluded.canonical_key,
        district_group = excluded.district_group,
        district_source = excluded.district_source,
        external_id = excluded.external_id,
        street = excluded.street,
        house_number = excluded.house_number,
        coordinate_quality = excluded.coordinate_quality,
        source_attribution = excluded.source_attribution,
        aliases_json = excluded.aliases_json
    `);
    let count = 0;
    for (const item of catalog.addresses) {
      const canon = canonicalAddressKey(item.address, item.street, item.houseNumber);
      const distGroup = item.districtGroup || classifyDistrictGroup(item.district);
      const distSource = inferDistrictSource(item);
      insert.run(
        organizationId,
        item.address,
        searchKey(item.address),
        canon,
        item.district,
        searchKey(item.district),
        distGroup,
        distSource,
        item.lat,
        item.lng,
        item.externalId || '',
        item.street || '',
        item.houseNumber || '',
        item.coordinateQuality || 'verified',
        item.source || catalog.attribution || 'OpenStreetMap (ODbL)',
        JSON.stringify(item.aliases || [])
      );
      count += 1;
    }
    return {
      imported: count,
      districts: catalog.districts?.length || 0,
      attribution: catalog.attribution || '© OpenStreetMap contributors (ODbL 1.0)',
      city: catalog.city || 'Rudny'
    };
  });
  return tx.immediate();
}

function formatGisRow(row) {
  let aliases = [];
  try { aliases = JSON.parse(row.aliases_json || '[]'); } catch { aliases = []; }
  return {
    id: row.id,
    externalId: row.external_id || '',
    canonicalId: row.external_id || `gis:${row.id}`,
    canonicalKey: row.canonical_key || canonicalAddressKey(row.address, row.street, row.house_number),
    address: row.address,
    street: row.street || '',
    houseNumber: row.house_number || '',
    district: row.district,
    districtGroup: row.district_group || classifyDistrictGroup(row.district),
    districtSource: row.district_source || 'osm_boundary',
    lat: row.lat,
    lng: row.lng,
    coordinateQuality: row.coordinate_quality || 'verified',
    source: row.source_attribution || 'Organization GIS catalog',
    aliases
  };
}

function registerAddressRoutes(app, db, authenticate, requireStaff, requireAdmin = null) {
  const adminGuard = requireAdmin || requireStaff;

  app.get('/api/gis/stats', authenticate, requireStaff, (req, res) => {
    const totals = db.prepare(`
      SELECT COUNT(*) AS addresses, COUNT(DISTINCT district_key) AS districts,
        COUNT(DISTINCT CASE WHEN street <> '' THEN street END) AS streets
      FROM gis_addresses WHERE organization_id = ?
    `).get(req.user.organization_id);
    const qualities = db.prepare(`
      SELECT coordinate_quality AS quality, COUNT(*) AS count
      FROM gis_addresses WHERE organization_id = ?
      GROUP BY coordinate_quality
    `).all(req.user.organization_id);
    const districtSources = db.prepare(`
      SELECT district_source AS source, COUNT(*) AS count
      FROM gis_addresses WHERE organization_id = ?
      GROUP BY district_source
    `).all(req.user.organization_id);
    const districtGroups = db.prepare(`
      SELECT district_group AS grp, COUNT(DISTINCT district_key) AS districts, COUNT(*) AS addresses
      FROM gis_addresses WHERE organization_id = ?
      GROUP BY district_group
    `).all(req.user.organization_id);
    const sources = db.prepare(`
      SELECT DISTINCT source_attribution AS source FROM gis_addresses
      WHERE organization_id = ? AND source_attribution <> '' LIMIT 10
    `).all(req.user.organization_id).map((r) => r.source);
    res.json({
      addressCount: Number(totals.addresses || 0),
      districtCount: Number(totals.districts || 0),
      streetCount: Number(totals.streets || 0),
      qualities: qualities.map((q) => ({ quality: q.quality || 'verified', count: Number(q.count || 0) })),
      districtSources: districtSources.map((s) => ({ source: s.source || 'osm_boundary', count: Number(s.count || 0) })),
      districtGroups: districtGroups.map((g) => ({
        group: g.grp || 'Районы',
        districts: Number(g.districts || 0),
        addresses: Number(g.addresses || 0)
      })),
      sources,
      bundledRudnyAvailable: fs.existsSync(RUDNY_CATALOG_PATH)
    });
  });

  app.post('/api/gis/import-rudny', authenticate, adminGuard, (req, res, next) => {
    try {
      const result = importRudnyCatalogForOrganization(db, req.user.organization_id);
      res.json(result);
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/gis/addresses', authenticate, requireStaff, (req, res) => {
    const { q = '', district = '', street = '', bbox = '' } = req.query;
    const limit = Math.max(1, Math.min(200, Number.parseInt(req.query.limit, 10) || 25));

    if (typeof bbox === 'string' && bbox.trim()) {
      const parts = bbox.split(',').map(Number);
      if (parts.length !== 4 || !parts.every(Number.isFinite)) {
        return res.status(400).json({ error: 'bbox must be south,west,north,east.' });
      }
      const [south, west, north, east] = parts;
      const rows = db.prepare(`
        SELECT rowid AS id, external_id, address, canonical_key, street, house_number, district,
          district_group, district_source, lat, lng, coordinate_quality, source_attribution, aliases_json
        FROM gis_addresses
        WHERE organization_id = ? AND lat BETWEEN ? AND ? AND lng BETWEEN ? AND ?
          AND (? = '' OR district_key = ?)
        ORDER BY address_key LIMIT ?
      `).all(req.user.organization_id, south, north, west, east, searchKey(district), searchKey(district), limit);
      return res.json(rows.map(formatGisRow));
    }

    if (typeof street === 'string' && street.trim().length >= 2) {
      const rows = db.prepare(`
        SELECT rowid AS id, external_id, address, canonical_key, street, house_number, district,
          district_group, district_source, lat, lng, coordinate_quality, source_attribution, aliases_json
        FROM gis_addresses
        WHERE organization_id = ? AND (? = '' OR district_key = ?)
          AND (lower(street) LIKE ? OR address_key LIKE ?)
        ORDER BY address_key LIMIT ?
      `).all(
        req.user.organization_id, searchKey(district), searchKey(district),
        `%${searchKey(street)}%`, `%${searchKey(street)}%`, limit
      );
      return res.json(rows.map(formatGisRow));
    }

    if (typeof q !== 'string' || q.trim().length < 2 || q.length > 180 ||
        typeof district !== 'string' || district.length > 120) {
      return res.status(400).json({ error: 'Enter 2 to 180 characters for address search.' });
    }

    const parsed = parseCanonicalAddress(q);
    const distKey = searchKey(district);

    // Fast-path exact canonical match first so "Ленина 10" ranks exact house 10 first and never confuses with 107
    if (parsed.hasHouseNumber && parsed.canonicalKey) {
      const exactRows = db.prepare(`
        SELECT rowid AS id, external_id, address, canonical_key, street, house_number, district,
          district_group, district_source, lat, lng, coordinate_quality, source_attribution, aliases_json
        FROM gis_addresses
        WHERE organization_id = ? AND canonical_key = ?
          AND (? = '' OR district_key = ?)
        ORDER BY district_key, lat, lng LIMIT ?
      `).all(req.user.organization_id, parsed.canonicalKey, distKey, distKey, limit);
      if (exactRows.length) {
        const formatted = exactRows.map(formatGisRow);
        const ambiguous = new Set(formatted.map((r) => r.district)).size > 1;
        return res.json(formatted.map((item) => ({ ...item, ambiguous, matchQuality: 'exact' })));
      }
    }

    const aliases = new Map([
      ['ул', 'улица'], ['мкр', 'микрорайон'], ['просп', 'проспект'], ['пр', 'проспект'],
      ['пер', 'переулок'], ['д', ''], ['кв', '']
    ]);
    const words = (searchKey(q).match(/[\p{L}\p{N}]+(?:\/[\p{L}\p{N}]+)?/gu) || [])
      .map((word) => (aliases.has(word) ? aliases.get(word) : word))
      .filter(Boolean);
    if (!words.length || words.length > 16) return res.status(400).json({ error: 'Invalid address query.' });

    const conditions = words.map((word) => (/^\d+[a-zа-я]?(?:\/[\da-zа-я]+)?$/i.test(word)
      ? "(lower(house_number) = ? OR (' ' || canonical_key || ' ') LIKE '% ' || ? || ' %')"
      : "(instr(address_key, ?) > 0 OR instr(canonical_key, ?) > 0 OR instr(district_key, ?) > 0 OR instr(lower(aliases_json), ?) > 0)"));
    const params = [req.user.organization_id, distKey, distKey];
    for (const word of words) {
      if (/^\d+[a-zа-я]?(?:\/[\da-zа-я]+)?$/i.test(word)) params.push(word, word);
      else params.push(word, word, word, word);
    }
    const rows = db.prepare(`
      SELECT rowid AS id, external_id, address, canonical_key, street, house_number, district,
        district_group, district_source, lat, lng, coordinate_quality, source_attribution, aliases_json
      FROM gis_addresses
      WHERE organization_id = ? AND (? = '' OR district_key = ?) AND ${conditions.join(' AND ')}
      ORDER BY CASE WHEN canonical_key = ? THEN 0 ELSE 1 END, address_key, district_key, lat, lng LIMIT ?
    `).all(...params, parsed.canonicalKey || '', limit);
    const formatted = rows.map(formatGisRow);
    const addrDistricts = new Map();
    for (const item of formatted) {
      const k = item.canonicalKey || searchKey(item.address);
      const set = addrDistricts.get(k) || new Set();
      set.add(item.district);
      addrDistricts.set(k, set);
    }
    res.json(formatted.map((item) => ({
      ...item,
      ambiguous: (addrDistricts.get(item.canonicalKey || searchKey(item.address))?.size || 0) > 1
    })));
  });

  app.get('/api/gis/streets', authenticate, requireStaff, (req, res) => {
    const q = searchKey(req.query.q || '');
    const district = searchKey(req.query.district || '');
    const rows = db.prepare(`
      SELECT street, district, district_group, COUNT(*) AS addressCount, AVG(lat) AS centerLat, AVG(lng) AS centerLng
      FROM gis_addresses
      WHERE organization_id = ? AND street <> ''
        AND (? = '' OR district_key = ?)
        AND (? = '' OR instr(lower(street), ?) > 0)
      GROUP BY street, district
      ORDER BY addressCount DESC, street COLLATE NOCASE
      LIMIT 120
    `).all(req.user.organization_id, district, district, q, q);
    res.json(rows.map((r) => ({
      street: r.street,
      district: r.district,
      districtGroup: r.district_group || classifyDistrictGroup(r.district),
      addressCount: Number(r.addressCount || 0),
      center: { lat: Number(r.centerLat.toFixed(6)), lng: Number(r.centerLng.toFixed(6)) }
    })));
  });

  app.post('/api/gis/polygon-addresses', authenticate, requireStaff, (req, res) => {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const polygon = Array.isArray(body.polygon) ? body.polygon : [];
    if (polygon.length < 3 || polygon.length > 200) {
      return res.status(400).json({ error: 'Provide a polygon with 3 to 200 [lat, lng] vertices.' });
    }
    const ring = polygon.map((pt) => {
      const lat = Array.isArray(pt) ? Number(pt[0]) : Number(pt?.lat);
      const lng = Array.isArray(pt) ? Number(pt[1]) : Number(pt?.lng);
      return [lat, lng];
    });
    if (!ring.every(([lat, lng]) => Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) {
      return res.status(400).json({ error: 'Polygon contains invalid coordinates.' });
    }
    const lats = ring.map((p) => p[0]);
    const lngs = ring.map((p) => p[1]);
    const candidates = db.prepare(`
      SELECT rowid AS id, external_id, address, canonical_key, street, house_number, district,
        district_group, district_source, lat, lng, coordinate_quality, source_attribution, aliases_json
      FROM gis_addresses
      WHERE organization_id = ? AND lat BETWEEN ? AND ? AND lng BETWEEN ? AND ?
      LIMIT 4000
    `).all(
      req.user.organization_id,
      Math.min(...lats), Math.max(...lats),
      Math.min(...lngs), Math.max(...lngs)
    );
    const matched = candidates.filter((row) => pointInPolygon(row.lat, row.lng, ring)).map(formatGisRow);
    res.json({ count: matched.length, addresses: matched.slice(0, 500) });
  });

  app.get('/api/gis/districts', authenticate, requireStaff, (req, res) => {
    const rows = db.prepare(`
      SELECT district, district_group,
        SUM(CASE WHEN district_source IN ('osm_boundary', 'imported_poly') THEN 1 ELSE 0 END) AS boundary_verified_count,
        COUNT(*) AS addressCount,
        AVG(lat) AS centerLat, AVG(lng) AS centerLng,
        MIN(lat) AS minLat, MAX(lat) AS maxLat, MIN(lng) AS minLng, MAX(lng) AS maxLng
      FROM gis_addresses
      WHERE organization_id = ?
      GROUP BY district
      ORDER BY district_group, district
    `).all(req.user.organization_id);
    res.json(rows.map((row) => {
      const total = Number(row.addressCount || 0);
      const boundaryVerified = Number(row.boundary_verified_count || 0);
      return {
        district: row.district,
        districtGroup: row.district_group || classifyDistrictGroup(row.district),
        boundaryType: boundaryVerified > 0 ? 'polygon_boundary' : 'inferred_grouping',
        boundaryVerifiedCount: boundaryVerified,
        addressCount: total,
        center: Number.isFinite(row.centerLat) && Number.isFinite(row.centerLng)
          ? { lat: Number(row.centerLat.toFixed(6)), lng: Number(row.centerLng.toFixed(6)) }
          : null,
        bounds: Number.isFinite(row.minLat)
          ? [[row.minLat, row.minLng], [row.maxLat, row.maxLng]]
          : null
      };
    }));
  });

  /**
   * 360° Dispatcher Address Intelligence (Canonical, Indexed, Partial-Restoration Safe)
   * Distinguishes:
   *  - exactBuilding (never confuses house 10 with house 107; respects per-building restored_at)
   *  - ambiguous (homonymous streets across districts — requires operator disambiguation)
   *  - districtWide (district-level outages/incidents without falsely flagging already-restored buildings)
   *  - nearbyOperational (indexed bounding-box spatial search with exact Haversine distance)
   *  - historical (resolved/closed work orders, outages, and incidents at this exact building)
   */
  app.get('/api/gis/address-context', authenticate, requireStaff, (req, res) => {
    const rawAddr = String(req.query.address || '').trim();
    const rawDistrict = String(req.query.district || '').trim();
    const rawGisId = String(req.query.gisAddressId || '').trim();
    const lat = req.query.lat !== undefined && req.query.lat !== '' ? Number(req.query.lat) : null;
    const lng = req.query.lng !== undefined && req.query.lng !== '' ? Number(req.query.lng) : null;
    if (!rawAddr && !rawGisId && !(Number.isFinite(lat) && Number.isFinite(lng))) {
      return res.status(400).json({ error: 'Provide an address, gisAddressId, or coordinates.' });
    }

    const orgId = req.user.organization_id;
    const parsed = parseCanonicalAddress(rawAddr);
    const reqDistKey = searchKey(rawDistrict);

    // 1. Resolve canonical building from GIS catalog (strict indexed lookup, ZERO substring house matching)
    let catalogMatches = [];
    if (rawGisId) {
      const byExt = db.prepare(`
        SELECT rowid AS id, external_id, address, canonical_key, street, house_number, district,
          district_group, district_source, lat, lng, coordinate_quality, source_attribution, aliases_json
        FROM gis_addresses
        WHERE organization_id = ? AND (external_id = ? OR ('gis:' || rowid) = ?)
        LIMIT 5
      `).all(orgId, rawGisId, rawGisId);
      catalogMatches = byExt;
    } else if (parsed.canonicalKey) {
      catalogMatches = db.prepare(`
        SELECT rowid AS id, external_id, address, canonical_key, street, house_number, district,
          district_group, district_source, lat, lng, coordinate_quality, source_attribution, aliases_json
        FROM gis_addresses
        WHERE organization_id = ? AND canonical_key = ?
          AND (? = '' OR district_key = ?)
        ORDER BY district_key, lat, lng
        LIMIT 10
      `).all(orgId, parsed.canonicalKey, reqDistKey, reqDistKey);
    }

    const distinctDistricts = [...new Set(catalogMatches.map((r) => r.district).filter(Boolean))];
    const isHomonymous = distinctDistricts.length > 1;
    const isAmbiguous = !rawGisId && !reqDistKey && isHomonymous;
    const exactCatalogRow = !isAmbiguous && catalogMatches.length >= 1 ? catalogMatches[0] : null;
    // Enforce district equality on operational records ONLY when the street+house is homonymous across districts or caller explicitly filtered by district
    const strictDistrictFilter = (isHomonymous || Boolean(reqDistKey)) ? searchKey(exactCatalogRow?.district || rawDistrict) : '';

    let matchType = 'unmatched';
    if (isAmbiguous) matchType = 'ambiguous';
    else if (exactCatalogRow) matchType = 'exact_building';
    else if (parsed.hasHouseNumber && parsed.canonicalKey) matchType = 'normalized_address';
    else if (Number.isFinite(lat) && Number.isFinite(lng)) matchType = 'coordinate_only';

    const effCanonKey = exactCatalogRow?.canonical_key || (parsed.hasHouseNumber ? parsed.canonicalKey : '');
    const effGisId = exactCatalogRow ? (exactCatalogRow.external_id || `gis:${exactCatalogRow.id}`) : rawGisId;
    const effLat = Number.isFinite(lat) ? lat : exactCatalogRow?.lat ?? null;
    const effLng = Number.isFinite(lng) ? lng : exactCatalogRow?.lng ?? null;
    const effDistrict = exactCatalogRow?.district || rawDistrict;
    const effDistrictKey = searchKey(effDistrict);

    const hasExactTarget = Boolean(effCanonKey || effGisId) && !isAmbiguous;

    // 2. Outages — strict canonical building matching + CORRECT PARTIAL RESTORATION semantics!
    const exactBuildingActiveOutages = [];
    const restoredAtBuildingOutages = [];
    const historicalBuildingOutages = [];
    const districtWideOutages = [];
    const seenOutageIds = new Set();

    if (hasExactTarget) {
      // Indexed lookup on outage_addresses by canonical_address_key / gis_address_id
      const oaRows = db.prepare(`
        SELECT o.*, oa.id AS oa_id, oa.address AS oa_address, oa.district AS oa_district,
          oa.restored_at AS oa_restored_at,
          (SELECT COUNT(*) FROM outage_addresses oa2 WHERE oa2.outage_id = o.id) AS total_addresses,
          (SELECT COUNT(*) FROM outage_addresses oa2 WHERE oa2.outage_id = o.id AND oa2.restored_at IS NOT NULL) AS restored_addresses
        FROM outage_addresses oa
        JOIN outages o ON o.id = oa.outage_id
        WHERE o.organization_id = ?
          AND ((? <> '' AND oa.gis_address_id = ?) OR (? <> '' AND oa.canonical_address_key = ?))
          AND (? = '' OR oa.district = '' OR lower(oa.district) = ?)
        ORDER BY o.start_at DESC
        LIMIT 50
      `).all(orgId, effGisId, effGisId, effCanonKey, effCanonKey, strictDistrictFilter, strictDistrictFilter);

      for (const o of oaRows) {
        seenOutageIds.add(o.id);
        const formatted = {
          id: o.id,
          title: o.title,
          address: o.oa_address || o.address,
          outageType: o.outage_type || 'emergency',
          affectedService: o.affected_service || 'cold_water',
          status: o.status,
          reason: o.reason,
          estimatedRestoreAt: o.revised_restore_at || o.estimated_restore_at || '',
          waterTankerRequired: Boolean(o.water_tanker_required),
          waterTankerSchedule: o.water_tanker_schedule || '',
          restoredAddresses: Number(o.restored_addresses || 0),
          totalAddresses: Number(o.total_addresses || 0),
          matchScope: 'exact_building',
          buildingRestored: Boolean(o.oa_restored_at),
          buildingRestoredAt: o.oa_restored_at || ''
        };
        if (['active', 'scheduled'].includes(o.status)) {
          if (o.oa_restored_at) {
            // CRITICAL: Building was ALREADY restored while parent outage remains active!
            restoredAtBuildingOutages.push(formatted);
            historicalBuildingOutages.push(formatted);
          } else {
            exactBuildingActiveOutages.push(formatted);
          }
        } else if (o.status === 'resolved') {
          historicalBuildingOutages.push(formatted);
        }
      }

      // Direct outage primary-address match ONLY for outages with NO outage_addresses rows
      const directOutages = db.prepare(`
        SELECT o.*,
          (SELECT COUNT(*) FROM outage_addresses oa2 WHERE oa2.outage_id = o.id) AS total_addresses,
          (SELECT COUNT(*) FROM outage_addresses oa2 WHERE oa2.outage_id = o.id AND oa2.restored_at IS NOT NULL) AS restored_addresses
        FROM outages o
        WHERE o.organization_id = ?
          AND ((? <> '' AND o.gis_address_id = ?) OR (? <> '' AND o.canonical_address_key = ?))
        ORDER BY o.start_at DESC
        LIMIT 30
      `).all(orgId, effGisId, effGisId, effCanonKey, effCanonKey);

      for (const o of directOutages) {
        if (seenOutageIds.has(o.id)) continue;
        // If this outage explicitly lists affected addresses and our building is NOT in outage_addresses, do not fabricate a match
        if (Number(o.total_addresses || 0) > 0) continue;
        seenOutageIds.add(o.id);
        const formatted = {
          id: o.id,
          title: o.title,
          address: o.address,
          outageType: o.outage_type || 'emergency',
          affectedService: o.affected_service || 'cold_water',
          status: o.status,
          reason: o.reason,
          estimatedRestoreAt: o.revised_restore_at || o.estimated_restore_at || '',
          waterTankerRequired: Boolean(o.water_tanker_required),
          waterTankerSchedule: o.water_tanker_schedule || '',
          restoredAddresses: Number(o.restored_addresses || 0),
          totalAddresses: Number(o.total_addresses || 0),
          matchScope: 'exact_building',
          buildingRestored: o.status === 'resolved',
          buildingRestoredAt: o.actual_restore_at || ''
        };
        if (['active', 'scheduled'].includes(o.status)) exactBuildingActiveOutages.push(formatted);
        else if (o.status === 'resolved') historicalBuildingOutages.push(formatted);
      }
    }

    // District-wide active/scheduled outages (clearly separated from exact building matches)
    if (effDistrictKey && !isAmbiguous) {
      const distCandidates = db.prepare(`
        SELECT o.*,
          (SELECT COUNT(*) FROM outage_addresses oa2 WHERE oa2.outage_id = o.id) AS total_addresses,
          (SELECT COUNT(*) FROM outage_addresses oa2 WHERE oa2.outage_id = o.id AND oa2.restored_at IS NOT NULL) AS restored_addresses
        FROM outages o
        WHERE o.organization_id = ? AND o.status IN ('active', 'scheduled')
          AND lower(o.affected_districts) LIKE ?
        ORDER BY o.start_at DESC LIMIT 50
      `).all(orgId, `%${effDistrictKey}%`);
      for (const o of distCandidates) {
        if (seenOutageIds.has(o.id)) continue;
        let dists = [];
        try { dists = JSON.parse(o.affected_districts || '[]'); } catch { dists = []; }
        if (!dists.some((d) => searchKey(d) === effDistrictKey)) continue;
        // If outage has an explicit per-building address list, do NOT claim it affects other buildings in the district as exact!
        // Surface it transparently in districtWideOutages with explicit `explicitBuildingList` flag.
        districtWideOutages.push({
          id: o.id,
          title: o.title,
          address: o.address,
          outageType: o.outage_type || 'emergency',
          affectedService: o.affected_service || 'cold_water',
          status: o.status,
          reason: o.reason,
          estimatedRestoreAt: o.revised_restore_at || o.estimated_restore_at || '',
          waterTankerRequired: Boolean(o.water_tanker_required),
          waterTankerSchedule: o.water_tanker_schedule || '',
          restoredAddresses: Number(o.restored_addresses || 0),
          totalAddresses: Number(o.total_addresses || 0),
          matchScope: 'district_wide',
          explicitBuildingList: Number(o.total_addresses || 0) > 0,
          buildingRestored: false
        });
      }
    }

    // Only outages that truly affect THIS building without water (exact unrestored OR truly district-wide with no explicit building exclusion)
    const currentlyAffectingOutages = [
      ...exactBuildingActiveOutages,
      ...districtWideOutages.filter((o) => !o.explicitBuildingList)
    ];
    const currentlyWithoutWater = currentlyAffectingOutages.some((o) => o.status === 'active');

    // 3. Work orders at exact building — INDEXED query, NO global LIMIT-before-filter!
    let exactWorkOrders = [];
    let totalHistoricalWorkOrders = 0;
    if (hasExactTarget) {
      const districtGuardSql = strictDistrictFilter ? "AND (district = '' OR lower(district) = ?)" : '';
      const woParams = strictDistrictFilter
        ? [orgId, effGisId, effGisId, effCanonKey, effCanonKey, strictDistrictFilter]
        : [orgId, effGisId, effGisId, effCanonKey, effCanonKey];
      exactWorkOrders = db.prepare(`
        SELECT id, reference, category, service_domain, work_type, priority, status, address, district,
          assigned_crew_id, incident_id, description, created_at, updated_at, resolved_at, latitude, longitude
        FROM work_orders
        WHERE organization_id = ?
          AND ((? <> '' AND gis_address_id = ?) OR (? <> '' AND canonical_address_key = ?))
          ${districtGuardSql}
        ORDER BY created_at DESC
        LIMIT 100
      `).all(...woParams);
      totalHistoricalWorkOrders = Number(db.prepare(`
        SELECT COUNT(*) AS cnt FROM work_orders
        WHERE organization_id = ?
          AND ((? <> '' AND gis_address_id = ?) OR (? <> '' AND canonical_address_key = ?))
          ${districtGuardSql}
          AND status IN ('resolved', 'closed')
      `).get(...woParams).cnt || 0);
    }
    const activeWorkOrders = exactWorkOrders.filter((w) => !['resolved', 'closed'].includes(w.status));
    const historicalWorkOrders = exactWorkOrders.filter((w) => ['resolved', 'closed'].includes(w.status));
    const exactWoIds = new Set(exactWorkOrders.map((w) => w.id));

    // Nearby open work orders within 150m via INDEXED bounding box!
    let nearbyWorkOrders = [];
    if (effLat !== null && effLng !== null && !isAmbiguous) {
      const box = boundingBoxForMeters(effLat, effLng, 150);
      nearbyWorkOrders = db.prepare(`
        SELECT id, reference, category, service_domain, work_type, priority, status, address, district,
          assigned_crew_id, incident_id, description, created_at, updated_at, latitude, longitude
        FROM work_orders
        WHERE organization_id = ? AND status NOT IN ('resolved', 'closed')
          AND latitude BETWEEN ? AND ? AND longitude BETWEEN ? AND ?
        ORDER BY created_at DESC LIMIT 60
      `).all(orgId, box.minLat, box.maxLat, box.minLng, box.maxLng)
        .filter((w) => !exactWoIds.has(w.id))
        .map((w) => ({ ...w, distanceMeters: Math.round(distanceMeters(effLat, effLng, { lat: w.latitude, lng: w.longitude })) }))
        .filter((w) => w.distanceMeters <= 150)
        .sort((a, b) => a.distanceMeters - b.distanceMeters)
        .slice(0, 12);
    }

    // 4. Incidents — exact building vs district-wide vs nearby vs historical
    let exactIncidents = [];
    if (hasExactTarget) {
      exactIncidents = db.prepare(`
        SELECT id, reference, title, status, priority, category, address, district,
          estimated_resolution_at, created_at, updated_at, latitude, longitude
        FROM incidents
        WHERE organization_id = ?
          AND ((? <> '' AND gis_address_id = ?) OR (? <> '' AND canonical_address_key = ?))
        ORDER BY created_at DESC LIMIT 30
      `).all(orgId, effGisId, effGisId, effCanonKey, effCanonKey);
    }
    const exactIncIds = new Set(exactIncidents.map((i) => i.id));
    const activeExactIncidents = exactIncidents.filter((i) => !['closed', 'cancelled'].includes(i.status));
    const historicalIncidents = exactIncidents.filter((i) => ['closed', 'cancelled'].includes(i.status));

    const districtWideIncidents = effDistrictKey && !isAmbiguous
      ? db.prepare(`
          SELECT id, reference, title, status, priority, category, address, district,
            estimated_resolution_at, created_at, updated_at, latitude, longitude
          FROM incidents
          WHERE organization_id = ? AND lower(district) = ? AND status NOT IN ('closed', 'cancelled')
          ORDER BY created_at DESC LIMIT 20
        `).all(orgId, effDistrictKey).filter((i) => !exactIncIds.has(i.id))
      : [];
    const seenIncIds = new Set([...exactIncIds, ...districtWideIncidents.map((i) => i.id)]);

    let nearbyIncidents = [];
    if (effLat !== null && effLng !== null && !isAmbiguous) {
      const box = boundingBoxForMeters(effLat, effLng, 250);
      nearbyIncidents = db.prepare(`
        SELECT id, reference, title, status, priority, category, address, district,
          estimated_resolution_at, created_at, updated_at, latitude, longitude
        FROM incidents
        WHERE organization_id = ? AND status NOT IN ('closed', 'cancelled')
          AND latitude BETWEEN ? AND ? AND longitude BETWEEN ? AND ?
        ORDER BY created_at DESC LIMIT 40
      `).all(orgId, box.minLat, box.maxLat, box.minLng, box.maxLng)
        .filter((i) => !seenIncIds.has(i.id))
        .map((i) => ({ ...i, distanceMeters: Math.round(distanceMeters(effLat, effLng, { lat: i.latitude, lng: i.longitude })) }))
        .filter((i) => i.distanceMeters <= 250)
        .sort((a, b) => a.distanceMeters - b.distanceMeters)
        .slice(0, 10);
    }

    // 5. Assets — exact building + indexed bounding-box nearby within 350m
    const exactAssets = hasExactTarget
      ? db.prepare(`
          SELECT id, asset_code, type, name, status, condition, address, district, latitude, longitude, next_service_at
          FROM network_assets
          WHERE organization_id = ?
            AND ((? <> '' AND gis_address_id = ?) OR (? <> '' AND canonical_address_key = ?))
          LIMIT 25
        `).all(orgId, effGisId, effGisId, effCanonKey, effCanonKey)
      : [];
    const exactAssetIds = new Set(exactAssets.map((a) => a.id));

    let nearbyAssets = [];
    if (effLat !== null && effLng !== null && !isAmbiguous) {
      const box = boundingBoxForMeters(effLat, effLng, 350);
      nearbyAssets = db.prepare(`
        SELECT id, asset_code, type, name, status, condition, address, district, latitude, longitude, next_service_at
        FROM network_assets
        WHERE organization_id = ? AND latitude BETWEEN ? AND ? AND longitude BETWEEN ? AND ?
        LIMIT 80
      `).all(orgId, box.minLat, box.maxLat, box.minLng, box.maxLng)
        .filter((a) => !exactAssetIds.has(a.id))
        .map((a) => ({ ...a, distanceMeters: Math.round(distanceMeters(effLat, effLng, { lat: a.latitude, lng: a.longitude })) }))
        .filter((a) => a.distanceMeters <= 350)
        .sort((a, b) => a.distanceMeters - b.distanceMeters)
        .slice(0, 12);
    }
    const formatAsset = (a, scope) => ({
      id: a.id,
      code: a.asset_code,
      type: a.type,
      name: a.name,
      status: a.status,
      condition: a.condition,
      address: a.address,
      district: a.district || '',
      nextServiceAt: a.next_service_at || '',
      matchScope: scope,
      distanceMeters: a.distanceMeters ?? 0
    });

    // 6. Service accounts at this exact building — INDEXED query, NO global LIMIT 500!
    const accounts = hasExactTarget
      ? db.prepare(`
          SELECT id, account_number, customer_name, customer_type, status, service_address, district, phone,
            meter_serial, meter_reading, billing_source
          FROM service_accounts
          WHERE organization_id = ?
            AND ((? <> '' AND gis_address_id = ?) OR (? <> '' AND canonical_address_key = ?))
            ${strictDistrictFilter ? "AND (district = '' OR lower(district) = ?)" : ''}
          ORDER BY account_number ASC LIMIT 25
        `).all(...(strictDistrictFilter
          ? [orgId, effGisId, effGisId, effCanonKey, effCanonKey, strictDistrictFilter]
          : [orgId, effGisId, effGisId, effCanonKey, effCanonKey]))
      : [];

    // 7. Communications at this exact building — INDEXED query!
    const threads = hasExactTarget
      ? db.prepare(`
          SELECT id, channel, participant_name, participant_address, status, unread_count, last_message_at
          FROM comm_threads
          WHERE organization_id = ?
            AND ((? <> '' AND gis_address_id = ?) OR (? <> '' AND canonical_address_key = ?))
          ORDER BY last_message_at DESC LIMIT 15
        `).all(orgId, effGisId, effGisId, effCanonKey, effCanonKey)
      : [];

    const combinedAssets = [
      ...exactAssets.map((a) => formatAsset(a, 'exact_building')),
      ...nearbyAssets.map((a) => formatAsset(a, 'nearby'))
    ];

    res.json({
      query: rawAddr,
      matchType,
      ambiguous: isAmbiguous,
      ambiguousMatches: isAmbiguous ? catalogMatches.map(formatGisRow) : [],
      canonicalAddressKey: effCanonKey,
      catalogAddress: exactCatalogRow ? formatGisRow(exactCatalogRow) : null,
      location: effLat !== null && effLng !== null ? { lat: effLat, lng: effLng } : null,
      district: effDistrict,
      currentlyWithoutWater,
      activeOutages: currentlyAffectingOutages,
      restoredOutages: restoredAtBuildingOutages,
      exactBuilding: {
        outages: exactBuildingActiveOutages,
        restoredOutages: restoredAtBuildingOutages,
        activeWorkOrders: activeWorkOrders.slice(0, 20),
        activeIncidents: activeExactIncidents.slice(0, 15),
        assets: exactAssets.map((a) => formatAsset(a, 'exact_building')),
        serviceAccounts: accounts.length,
        communications: threads.length
      },
      districtWideEvents: {
        outages: districtWideOutages,
        incidents: districtWideIncidents
      },
      nearbyOperational: {
        workOrders: nearbyWorkOrders,
        incidents: nearbyIncidents,
        assets: nearbyAssets.map((a) => formatAsset(a, 'nearby'))
      },
      historical: {
        workOrders: historicalWorkOrders.slice(0, 30),
        totalWorkOrders: totalHistoricalWorkOrders,
        outages: historicalBuildingOutages.slice(0, 20),
        incidents: historicalIncidents.slice(0, 15)
      },
      // Legacy top-level keys kept accurate & exact for existing UI bindings
      activeWorkOrders: activeWorkOrders.slice(0, 15),
      recentComplaints: exactWorkOrders.slice(0, 20),
      incidents: [...activeExactIncidents, ...districtWideIncidents, ...nearbyIncidents].slice(0, 15),
      nearbyAssets: combinedAssets.slice(0, 15),
      serviceAccounts: accounts.map((a) => ({
        id: a.id,
        accountNumber: a.account_number,
        customerName: a.customer_name,
        customerType: a.customer_type,
        status: a.status,
        serviceAddress: a.service_address,
        district: a.district || '',
        phone: a.phone || '',
        meterSerial: a.meter_serial || '',
        meterReading: a.meter_reading,
        billingSource: a.billing_source || 'unavailable'
      })),
      communications: threads
    });
  });

  const nearby = db.prepare(`
    SELECT rowid AS id, external_id, address, canonical_key, street, house_number, district,
      district_group, district_source, lat, lng, coordinate_quality, source_attribution, aliases_json
    FROM gis_addresses WHERE organization_id = ?
      AND lat BETWEEN ? AND ? AND lng BETWEEN ? AND ?
    ORDER BY address_key, district_key, lat, lng`);
  app.get('/api/gis/nearest', authenticate, requireStaff, (req, res) => {
    const raw = [req.query.lat, req.query.lng];
    const [lat, lng] = raw.map(Number);
    if (raw.some((v) => typeof v !== 'string' || !v.trim()) || !Number.isFinite(lat) || !Number.isFinite(lng) ||
        Math.abs(lat) > 90 || Math.abs(lng) > 180) {
      return res.status(400).json({ error: 'Valid latitude and longitude are required.' });
    }
    const box = boundingBoxForMeters(lat, lng, 500);
    let best = null;
    let distance = Infinity;
    for (const row of nearby.iterate(req.user.organization_id, box.minLat, box.maxLat, box.minLng, box.maxLng)) {
      const meters = distanceMeters(lat, lng, row);
      if (meters <= 500 && meters < distance) {
        distance = meters;
        best = { ...formatGisRow(row), distanceMeters: Math.round(meters) };
      }
    }
    res.json(best);
  });
}

module.exports = { registerAddressRoutes, importRudnyCatalogForOrganization, loadBundledRudnyCatalog };
