const fs = require('node:fs');
const path = require('node:path');
const { normalizeAddressKey } = require('../domains/duplicate-detection');

const RUDNY_CATALOG_PATH = path.join(__dirname, 'rudny-catalog.json');

function searchKey(text) {
  return String(text || '').normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase().replaceAll('ё', 'е');
}

function distanceMeters(lat, lng, row) {
  const radians = Math.PI / 180;
  const a = Math.sin((row.lat - lat) * radians / 2) ** 2 +
    Math.cos(lat * radians) * Math.cos(row.lat * radians) * Math.sin((row.lng - lng) * radians / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(Math.min(1, a)));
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

function importRudnyCatalogForOrganization(db, organizationId) {
  const catalog = loadBundledRudnyCatalog();
  if (!catalog || !Array.isArray(catalog.addresses)) {
    throw new Error('Bundled Rudny address catalog file is unavailable.');
  }
  const tx = db.transaction(() => {
    const insert = db.prepare(`
      INSERT INTO gis_addresses (
        organization_id, address, address_key, district, district_key, lat, lng,
        external_id, street, house_number, coordinate_quality, source_attribution, aliases_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(organization_id, address_key, district_key, lat, lng) DO UPDATE SET
        external_id = excluded.external_id,
        street = excluded.street,
        house_number = excluded.house_number,
        coordinate_quality = excluded.coordinate_quality,
        source_attribution = excluded.source_attribution,
        aliases_json = excluded.aliases_json
    `);
    let count = 0;
    for (const item of catalog.addresses) {
      insert.run(
        organizationId,
        item.address,
        searchKey(item.address),
        item.district,
        searchKey(item.district),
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
    address: row.address,
    street: row.street || '',
    houseNumber: row.house_number || '',
    district: row.district,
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
    const sources = db.prepare(`
      SELECT DISTINCT source_attribution AS source FROM gis_addresses
      WHERE organization_id = ? AND source_attribution <> '' LIMIT 10
    `).all(req.user.organization_id).map((r) => r.source);
    res.json({
      addressCount: Number(totals.addresses || 0),
      districtCount: Number(totals.districts || 0),
      streetCount: Number(totals.streets || 0),
      qualities: qualities.map((q) => ({ quality: q.quality || 'verified', count: Number(q.count || 0) })),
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

    // Support spatial bounding-box fetch for map layer rendering without requiring a query string
    if (typeof bbox === 'string' && bbox.trim()) {
      const parts = bbox.split(',').map(Number);
      if (parts.length !== 4 || !parts.every(Number.isFinite)) {
        return res.status(400).json({ error: 'bbox must be south,west,north,east.' });
      }
      const [south, west, north, east] = parts;
      const rows = db.prepare(`
        SELECT rowid AS id, external_id, address, street, house_number, district, lat, lng,
          coordinate_quality, source_attribution, aliases_json
        FROM gis_addresses
        WHERE organization_id = ? AND lat BETWEEN ? AND ? AND lng BETWEEN ? AND ?
          AND (? = '' OR district_key = ?)
        ORDER BY address_key LIMIT ?
      `).all(req.user.organization_id, south, north, west, east, searchKey(district), searchKey(district), limit);
      return res.json(rows.map(formatGisRow));
    }

    // Support street-based selection (for outage targeting by street)
    if (typeof street === 'string' && street.trim().length >= 2) {
      const rows = db.prepare(`
        SELECT rowid AS id, external_id, address, street, house_number, district, lat, lng,
          coordinate_quality, source_attribution, aliases_json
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
    const aliases = new Map([
      ['ул', 'улица'], ['мкр', 'микрорайон'], ['просп', 'проспект'], ['пр', 'проспект'],
      ['пер', 'переулок'], ['д', ''], ['кв', '']
    ]);
    const words = (searchKey(q).match(/[\p{L}\p{N}]+/gu) || [])
      .map((word) => (aliases.has(word) ? aliases.get(word) : word))
      .filter(Boolean);
    if (!words.length || words.length > 16) return res.status(400).json({ error: 'Invalid address query.' });
    const conditions = words.map((word) => (/^\d+$/.test(word)
      ? "(instr(' ' || address_key || ' ', ' ' || ? || ' ') > 0 OR lower(house_number) = ?)"
      : "(instr(address_key, ?) > 0 OR instr(district_key, ?) > 0 OR instr(lower(aliases_json), ?) > 0)"));
    const params = [req.user.organization_id, searchKey(district), searchKey(district)];
    for (const word of words) {
      if (/^\d+$/.test(word)) params.push(word, word);
      else params.push(word, word, word);
    }
    const rows = db.prepare(`
      SELECT rowid AS id, external_id, address, street, house_number, district, lat, lng,
        coordinate_quality, source_attribution, aliases_json
      FROM gis_addresses
      WHERE organization_id = ? AND (? = '' OR district_key = ?) AND ${conditions.join(' AND ')}
      ORDER BY address_key, district_key, lat, lng LIMIT ?
    `).all(...params, limit);
    const formatted = rows.map(formatGisRow);
    // Flag homonymous/ambiguous matches appearing in multiple districts
    const addrDistricts = new Map();
    for (const item of formatted) {
      const k = searchKey(item.address);
      const set = addrDistricts.get(k) || new Set();
      set.add(item.district);
      addrDistricts.set(k, set);
    }
    res.json(formatted.map((item) => ({
      ...item,
      ambiguous: (addrDistricts.get(searchKey(item.address))?.size || 0) > 1
    })));
  });

  app.get('/api/gis/streets', authenticate, requireStaff, (req, res) => {
    const q = searchKey(req.query.q || '');
    const district = searchKey(req.query.district || '');
    const rows = db.prepare(`
      SELECT street, district, COUNT(*) AS addressCount, AVG(lat) AS centerLat, AVG(lng) AS centerLng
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
      SELECT rowid AS id, external_id, address, street, house_number, district, lat, lng,
        coordinate_quality, source_attribution, aliases_json
      FROM gis_addresses
      WHERE organization_id = ? AND lat BETWEEN ? AND ? AND lng BETWEEN ? AND ?
      LIMIT 2000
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
      SELECT district, COUNT(*) AS addressCount,
        AVG(lat) AS centerLat, AVG(lng) AS centerLng,
        MIN(lat) AS minLat, MAX(lat) AS maxLat, MIN(lng) AS minLng, MAX(lng) AS maxLng
      FROM gis_addresses
      WHERE organization_id = ?
      GROUP BY district
      ORDER BY district
    `).all(req.user.organization_id);
    res.json(rows.map((row) => ({
      district: row.district,
      addressCount: Number(row.addressCount || 0),
      center: Number.isFinite(row.centerLat) && Number.isFinite(row.centerLng)
        ? { lat: Number(row.centerLat.toFixed(6)), lng: Number(row.centerLng.toFixed(6)) }
        : null,
      bounds: Number.isFinite(row.minLat)
        ? [[row.minLat, row.minLng], [row.maxLat, row.maxLng]]
        : null
    })));
  });

  app.get('/api/gis/address-context', authenticate, requireStaff, (req, res) => {
    const rawAddr = String(req.query.address || '').trim();
    const lat = req.query.lat !== undefined && req.query.lat !== '' ? Number(req.query.lat) : null;
    const lng = req.query.lng !== undefined && req.query.lng !== '' ? Number(req.query.lng) : null;
    if (!rawAddr && !(Number.isFinite(lat) && Number.isFinite(lng))) {
      return res.status(400).json({ error: 'Provide an address or coordinates.' });
    }
    const orgId = req.user.organization_id;
    const normKey = normalizeAddressKey(rawAddr);
    const catalogMatch = rawAddr
      ? db.prepare(`
          SELECT rowid AS id, external_id, address, street, house_number, district, lat, lng,
            coordinate_quality, source_attribution, aliases_json
          FROM gis_addresses
          WHERE organization_id = ?
            AND (address_key = ? OR instr(address_key, ?) > 0 OR instr(lower(aliases_json), ?) > 0)
          ORDER BY CASE WHEN address_key = ? THEN 0 ELSE 1 END, LENGTH(address_key) ASC LIMIT 1
        `).get(orgId, searchKey(rawAddr), searchKey(rawAddr), searchKey(rawAddr), searchKey(rawAddr))
      : null;

    const effAddrKey = catalogMatch ? normalizeAddressKey(catalogMatch.address) : normKey;
    const effLat = Number.isFinite(lat) ? lat : catalogMatch?.lat ?? null;
    const effLng = Number.isFinite(lng) ? lng : catalogMatch?.lng ?? null;
    const effDistrict = catalogMatch?.district || String(req.query.district || '').trim();
    const matchesAddr = (candidate) => {
      const k = normalizeAddressKey(candidate);
      if (!k) return false;
      return (normKey && (k === normKey || k.includes(normKey) || normKey.includes(k))) ||
        (effAddrKey && (k === effAddrKey || k.includes(effAddrKey)));
    };

    // 1. Active & scheduled outages affecting this address or district
    const outages = db.prepare(`
      SELECT o.*,
        (SELECT COUNT(*) FROM outage_addresses oa WHERE oa.outage_id = o.id) AS total_addresses,
        (SELECT COUNT(*) FROM outage_addresses oa WHERE oa.outage_id = o.id AND oa.restored_at IS NOT NULL) AS restored_addresses
      FROM outages o
      WHERE o.organization_id = ? AND o.status IN ('active', 'scheduled')
      ORDER BY o.start_at DESC LIMIT 100
    `).all(orgId).filter((o) => {
      if (normKey && normalizeAddressKey(o.address) === normKey) return true;
      const addrRow = normKey ? db.prepare(`
        SELECT 1 FROM outage_addresses WHERE outage_id = ? AND (address_key = ? OR instr(address_key, ?) > 0) LIMIT 1
      `).get(o.id, searchKey(rawAddr), normKey) : null;
      if (addrRow) return true;
      if (effDistrict) {
        try {
          const dists = JSON.parse(o.affected_districts || '[]');
          if (dists.some((d) => searchKey(d) === searchKey(effDistrict))) return true;
        } catch { /* ignore */ }
      }
      return false;
    }).map((o) => ({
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
      totalAddresses: Number(o.total_addresses || 0)
    }));

    // 2. Work orders at this address (recent + active)
    const allOrders = db.prepare(`
      SELECT id, reference, category, service_domain, work_type, priority, status, address, district,
        assigned_crew_id, incident_id, description, created_at, updated_at, latitude, longitude
      FROM work_orders WHERE organization_id = ? ORDER BY created_at DESC LIMIT 400
    `).all(orgId);
    const matchingOrders = allOrders.filter((w) => {
      if (matchesAddr(w.address)) return true;
      if (effLat !== null && effLng !== null && Number.isFinite(w.latitude) && Number.isFinite(w.longitude)) {
        return distanceMeters(effLat, effLng, { lat: w.latitude, lng: w.longitude }) <= 120;
      }
      return false;
    });

    // 3. Incidents at or near this address
    const incidents = db.prepare(`
      SELECT id, reference, title, status, priority, category, address, district,
        estimated_resolution_at, created_at, updated_at, latitude, longitude
      FROM incidents WHERE organization_id = ? ORDER BY created_at DESC LIMIT 200
    `).all(orgId).filter((inc) => {
      if (matchesAddr(inc.address)) return true;
      if (effDistrict && inc.district && searchKey(inc.district) === searchKey(effDistrict) && !['closed', 'cancelled'].includes(inc.status)) return true;
      if (effLat !== null && effLng !== null && Number.isFinite(inc.latitude) && Number.isFinite(inc.longitude)) {
        return distanceMeters(effLat, effLng, { lat: inc.latitude, lng: inc.longitude }) <= 250;
      }
      return false;
    }).slice(0, 10);

    // 4. Nearby infrastructure assets (within 350m or same address)
    const assets = db.prepare(`
      SELECT id, asset_code, type, name, status, condition, address, district, latitude, longitude, next_service_at
      FROM network_assets WHERE organization_id = ? LIMIT 1000
    `).all(orgId).filter((a) => {
      if (matchesAddr(a.address)) return true;
      if (effLat !== null && effLng !== null && Number.isFinite(a.latitude) && Number.isFinite(a.longitude)) {
        return distanceMeters(effLat, effLng, { lat: a.latitude, lng: a.longitude }) <= 350;
      }
      return false;
    }).slice(0, 12).map((a) => ({
      id: a.id,
      code: a.asset_code,
      type: a.type,
      name: a.name,
      status: a.status,
      condition: a.condition,
      address: a.address,
      nextServiceAt: a.next_service_at || ''
    }));

    // 5. Service accounts at this address
    const accounts = normKey
      ? db.prepare(`
          SELECT id, account_number, customer_name, customer_type, status, service_address, phone,
            meter_serial, meter_reading, billing_source
          FROM service_accounts WHERE organization_id = ? LIMIT 500
        `).all(orgId).filter((acc) => matchesAddr(acc.service_address)).slice(0, 10)
      : [];

    // 6. Related omnichannel communication threads
    const threads = normKey
      ? db.prepare(`
          SELECT id, channel, participant_name, participant_address, status, unread_count, last_message_at
          FROM comm_threads WHERE organization_id = ? ORDER BY last_message_at DESC LIMIT 200
        `).all(orgId).filter((t) => normalizeAddressKey(t.participant_address) === normKey).slice(0, 8)
      : [];

    res.json({
      query: rawAddr,
      catalogAddress: catalogMatch ? formatGisRow(catalogMatch) : null,
      location: effLat !== null && effLng !== null ? { lat: effLat, lng: effLng } : null,
      district: effDistrict,
      activeOutages: outages,
      activeWorkOrders: matchingOrders.filter((w) => !['resolved', 'closed'].includes(w.status)).slice(0, 12),
      recentComplaints: matchingOrders.slice(0, 15),
      incidents,
      nearbyAssets: assets,
      serviceAccounts: accounts.map((a) => ({
        id: a.id,
        accountNumber: a.account_number,
        customerName: a.customer_name,
        customerType: a.customer_type,
        status: a.status,
        phone: a.phone || '',
        meterSerial: a.meter_serial || '',
        meterReading: a.meter_reading,
        billingSource: a.billing_source || 'unavailable'
      })),
      communications: threads
    });
  });

  const nearby = db.prepare(`
    SELECT rowid AS id, external_id, address, street, house_number, district, lat, lng,
      coordinate_quality, source_attribution, aliases_json
    FROM gis_addresses WHERE organization_id = ?
      AND lat BETWEEN ? AND ? ORDER BY address_key, district_key, lat, lng`);
  app.get('/api/gis/nearest', authenticate, requireStaff, (req, res) => {
    const raw = [req.query.lat, req.query.lng];
    const [lat, lng] = raw.map(Number);
    if (raw.some((v) => typeof v !== 'string' || !v.trim()) || !Number.isFinite(lat) || !Number.isFinite(lng) ||
        Math.abs(lat) > 90 || Math.abs(lng) > 180) {
      return res.status(400).json({ error: 'Valid latitude and longitude are required.' });
    }
    let best = null;
    let distance = Infinity;
    for (const row of nearby.iterate(req.user.organization_id, lat - 0.005, lat + 0.005)) {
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
