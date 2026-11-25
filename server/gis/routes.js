function searchKey(text) {
  return text.normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase().replaceAll('ё', 'е');
}

function distanceMeters(lat, lng, row) {
  const radians = Math.PI / 180;
  const a = Math.sin((row.lat - lat) * radians / 2) ** 2 +
    Math.cos(lat * radians) * Math.cos(row.lat * radians) * Math.sin((row.lng - lng) * radians / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(Math.min(1, a)));
}

function registerAddressRoutes(app, db, authenticate, requireStaff) {
  app.get('/api/gis/addresses', authenticate, requireStaff, (req, res) => {
    const { q, district = '' } = req.query;
    if (typeof q !== 'string' || q.trim().length < 2 || q.length > 180 ||
        typeof district !== 'string' || district.length > 120) {
      return res.status(400).json({ error: 'Enter 2 to 180 characters for address search.' });
    }
    const aliases = new Map([['ул', 'улица'], ['мкр', 'микрорайон'], ['просп', 'проспект'], ['пер', 'переулок']]);
    const words = (searchKey(q).match(/[\p{L}\p{N}]+/gu) || []).map((word) => aliases.get(word) || word);
    if (!words.length || words.length > 16) return res.status(400).json({ error: 'Invalid address query.' });
    const conditions = words.map((word) => /^\d+$/.test(word)
      ? "instr(' ' || address_key || ' ', ' ' || ? || ' ') > 0" : 'instr(address_key, ?) > 0');
    const search = db.prepare(`SELECT address, district, lat, lng FROM gis_addresses
      WHERE organization_id = ? AND (? = '' OR district_key = ?) AND ${conditions.join(' AND ')}
      ORDER BY address_key, district_key, lat, lng LIMIT 20`);
    res.json(search.all(req.user.organization_id, searchKey(district), searchKey(district), ...words));
  });

  app.get('/api/gis/districts', authenticate, requireStaff, (req, res) => {
    const rows = db.prepare(`
      SELECT district, COUNT(*) AS addressCount,
        AVG(lat) AS centerLat, AVG(lng) AS centerLng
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
        : null
    })));
  });

  const nearby = db.prepare(`
    SELECT address, district, lat, lng FROM gis_addresses WHERE organization_id = ?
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
        best = { ...row, distanceMeters: Math.round(meters) };
      }
    }
    res.json(best);
  });
}

module.exports = { registerAddressRoutes };
