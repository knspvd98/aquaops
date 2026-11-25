const { distanceKilometers } = require('../lib/context');

const STREET_ALIASES = new Map([
  ['ул', 'улица'],
  ['мкр', 'микрорайон'],
  ['просп', 'проспект'],
  ['пр', 'проспект'],
  ['пер', 'переулок'],
  ['st', 'street'],
  ['ave', 'avenue'],
  ['rd', 'road'],
  ['blvd', 'boulevard'],
  ['ln', 'lane'],
  ['dr', 'drive']
]);

function normalizeAddressKey(text) {
  const cleaned = String(text || '')
    .normalize('NFC')
    .trim()
    .toLowerCase()
    .replaceAll('ё', 'е');
  const tokens = (cleaned.match(/[\p{L}\p{N}]+/gu) || []).map((word) => STREET_ALIASES.get(word) || word);
  return tokens.join(' ');
}

function parseAddressParts(text) {
  const key = normalizeAddressKey(text);
  const tokens = key ? key.split(' ') : [];
  const houseTokens = tokens.filter((token) => /^\d+[a-zа-я]?$/i.test(token));
  const streetTokens = tokens.filter((token) => !/^\d+[a-zа-я]?$/i.test(token) && token.length > 1);
  return {
    key,
    houseNumber: houseTokens[0] || '',
    streetKey: streetTokens.join(' '),
    tokens
  };
}

function resolveDistrictForAddress(db, organizationId, address, providedDistrict = '') {
  if (providedDistrict && providedDistrict.trim()) return providedDistrict.trim();
  const key = normalizeAddressKey(address);
  if (!key) return '';
  const match = db.prepare(`
    SELECT district FROM gis_addresses
    WHERE organization_id = ? AND address_key = ?
    LIMIT 1
  `).get(organizationId, key);
  return match?.district || '';
}

/**
 * Multi-signal related-incident candidate scoring.
 * Never auto-merges; returns ranked candidates with transparent reasons.
 */
function findRelatedIncidentCandidates(db, organizationId, source, options = {}) {
  const timeWindowHours = options.timeWindowHours || 72;
  const nowMs = options.nowMs || Date.now();
  const sourceAddress = parseAddressParts(source.address || '');
  const sourceDistrict = resolveDistrictForAddress(db, organizationId, source.address || '', source.district || '');
  const sourceDistrictKey = normalizeAddressKey(sourceDistrict);
  const sourceLat = Number.isFinite(source.latitude) ? source.latitude : null;
  const sourceLng = Number.isFinite(source.longitude) ? source.longitude : null;
  const sourceAssetId = source.asset_id || source.assetId || '';
  const sourceCategory = String(source.category || '').trim();
  const excludeIncidentId = source.incident_id || source.incidentId || '';

  const incidents = db.prepare(`
    SELECT * FROM incidents
    WHERE organization_id = ? AND status NOT IN ('closed', 'cancelled')
    ORDER BY created_at DESC LIMIT 200
  `).all(organizationId);
  if (!incidents.length) return [];

  const activeIds = incidents.map((i) => i.id);
  const placeholders = activeIds.map(() => '?').join(',');

  const workOrdersByIncident = new Map();
  const incidentOrders = db.prepare(`
    SELECT id, incident_id, address, district, category, latitude, longitude, asset_id, status
    FROM work_orders
    WHERE organization_id = ? AND incident_id IN (${placeholders})
  `).all(organizationId, ...activeIds);
  for (const wo of incidentOrders) {
    if (!workOrdersByIncident.has(wo.incident_id)) workOrdersByIncident.set(wo.incident_id, []);
    workOrdersByIncident.get(wo.incident_id).push(wo);
  }

  const assetsByIncident = new Map();
  const linkedAssets = db.prepare(`
    SELECT ia.incident_id, ia.asset_id, na.asset_code
    FROM incident_assets ia
    JOIN network_assets na ON na.id = ia.asset_id
    WHERE na.organization_id = ? AND ia.incident_id IN (${placeholders})
  `).all(organizationId, ...activeIds);
  for (const item of linkedAssets) {
    if (!assetsByIncident.has(item.incident_id)) assetsByIncident.set(item.incident_id, []);
    assetsByIncident.get(item.incident_id).push(item);
  }

  const outageAddressesByIncident = new Map();
  const outageRows = db.prepare(`
    SELECT o.incident_id, oa.address, oa.address_key, oa.district
    FROM outages o
    JOIN outage_addresses oa ON oa.outage_id = o.id
    WHERE o.organization_id = ? AND o.incident_id IN (${placeholders}) AND o.status <> 'cancelled'
  `).all(organizationId, ...activeIds);
  for (const row of outageRows) {
    if (!outageAddressesByIncident.has(row.incident_id)) outageAddressesByIncident.set(row.incident_id, []);
    outageAddressesByIncident.get(row.incident_id).push(row);
  }

  const districtCache = new Map();
  const cachedDistrict = (addr, fallback) => {
    if (fallback && fallback.trim()) return fallback.trim();
    const key = normalizeAddressKey(addr);
    if (!key) return '';
    if (districtCache.has(key)) return districtCache.get(key);
    const resolved = resolveDistrictForAddress(db, organizationId, addr, '');
    districtCache.set(key, resolved);
    return resolved;
  };

  const results = [];

  for (const incident of incidents) {
    if (incident.id === excludeIncidentId) continue;

    let score = 0;
    const reasons = [];
    const linkedOrders = workOrdersByIncident.get(incident.id) || [];
    const linkedIncidentAssets = assetsByIncident.get(incident.id) || [];
    const linkedOutagePoints = outageAddressesByIncident.get(incident.id) || [];

    // 1. Linked infrastructure asset match (very strong signal)
    if (sourceAssetId) {
      const matchedAsset = linkedIncidentAssets.find((a) => a.asset_id === sourceAssetId) ||
        linkedOrders.find((wo) => wo.asset_id === sourceAssetId);
      if (matchedAsset) {
        score += 55;
        reasons.push(matchedAsset.asset_code
          ? `Shared infrastructure asset (${matchedAsset.asset_code})`
          : 'Shared infrastructure asset');
      }
    }

    // 2. Normalized address matching (protect against homonymous streets / different houses)
    const candidateAddresses = [
      { address: incident.address, district: incident.district },
      ...linkedOrders.map((wo) => ({ address: wo.address, district: wo.district })),
      ...linkedOutagePoints.map((pt) => ({ address: pt.address, district: pt.district }))
    ].filter((entry) => entry.address && entry.address.trim());

    let exactAddressMatch = false;
    let sameStreetDifferentHouse = false;
    let districtConflict = false;
    let sameDistrictMatch = false;

    for (const candidate of candidateAddresses) {
      const candParts = parseAddressParts(candidate.address);
      const candDistrict = cachedDistrict(candidate.address, candidate.district || incident.district || '');
      const candDistrictKey = normalizeAddressKey(candDistrict);

      if (sourceDistrictKey && candDistrictKey) {
        if (sourceDistrictKey === candDistrictKey) sameDistrictMatch = true;
        else districtConflict = true;
      }

      if (sourceAddress.key && candParts.key && sourceAddress.key === candParts.key) {
        if (sourceDistrictKey && candDistrictKey && sourceDistrictKey !== candDistrictKey) {
          // Homonymous street + number in a different district -> weak / do not treat as exact match!
          continue;
        }
        exactAddressMatch = true;
        break;
      }

      if (sourceAddress.streetKey && candParts.streetKey && sourceAddress.streetKey === candParts.streetKey) {
        if (sourceAddress.houseNumber && candParts.houseNumber && sourceAddress.houseNumber !== candParts.houseNumber) {
          sameStreetDifferentHouse = true;
        }
      }
    }

    if (exactAddressMatch) {
      score += 50;
      reasons.push('Exact normalized address match');
    } else if (sameStreetDifferentHouse && !districtConflict) {
      // Only a minor hint if same street & different house number (requires proximity or district/category to surface)
      score += 12;
      reasons.push('Same street (different building number)');
    }

    // 3. Geographic proximity (when coordinates exist on both sides)
    let minDistanceMeters = null;
    if (sourceLat !== null && sourceLng !== null) {
      const coords = [];
      if (Number.isFinite(incident.latitude) && Number.isFinite(incident.longitude)) {
        coords.push({ lat: incident.latitude, lng: incident.longitude });
      }
      for (const wo of linkedOrders) {
        if (Number.isFinite(wo.latitude) && Number.isFinite(wo.longitude)) {
          coords.push({ lat: wo.latitude, lng: wo.longitude });
        }
      }
      for (const pt of coords) {
        const km = distanceKilometers(sourceLat, sourceLng, pt.lat, pt.lng);
        if (km !== null) {
          const meters = Math.round(km * 1000);
          if (minDistanceMeters === null || meters < minDistanceMeters) minDistanceMeters = meters;
        }
      }
      if (minDistanceMeters !== null) {
        if (minDistanceMeters <= 100) {
          score += 40;
          reasons.push(`Within ${minDistanceMeters} m`);
        } else if (minDistanceMeters <= 350) {
          score += 24;
          reasons.push(`Nearby (${minDistanceMeters} m)`);
        } else if (minDistanceMeters <= 800) {
          score += 10;
          reasons.push(`Same vicinity (${minDistanceMeters} m)`);
        } else if (minDistanceMeters > 2000 && !exactAddressMatch) {
          // Far apart geographically — penalize coincidental text matches
          score -= 20;
        }
      }
    }

    // 4. District match
    const incidentDistrictKey = normalizeAddressKey(incident.district || '');
    if (sourceDistrictKey && (sameDistrictMatch || incidentDistrictKey === sourceDistrictKey)) {
      score += 15;
      reasons.push(`Same district (${sourceDistrict})`);
    } else if (districtConflict && !exactAddressMatch && (minDistanceMeters === null || minDistanceMeters > 350)) {
      score -= 25;
    }

    // 5. Category match
    const incidentCategories = new Set([incident.category, ...linkedOrders.map((wo) => wo.category)].filter(Boolean));
    if (sourceCategory && incidentCategories.has(sourceCategory)) {
      score += 15;
      reasons.push(`Same category (${sourceCategory})`);
    }

    // 6. Time window recency
    const ageHours = Math.max(0, (nowMs - new Date(incident.created_at).getTime()) / 3_600_000);
    if (ageHours <= timeWindowHours) {
      if (score >= 24) {
        score += ageHours <= 12 ? 10 : 6;
        reasons.push(ageHours <= 12 ? 'Active within last 12h' : `Active within ${Math.ceil(ageHours)}h`);
      }
    } else if (ageHours > timeWindowHours * 3) {
      score -= 10;
    }

    // Require a meaningful spatial, address, or infrastructure link (never suggest purely on category+time)
    const hasSpatialOrEntitySignal = exactAddressMatch ||
      (minDistanceMeters !== null && minDistanceMeters <= 800) ||
      Boolean(sourceAssetId && reasons.some((r) => r.startsWith('Shared infrastructure'))) ||
      (sameStreetDifferentHouse && sameDistrictMatch);

    if (hasSpatialOrEntitySignal && score >= 30) {
      results.push({
        id: incident.id,
        reference: incident.reference,
        title: incident.title,
        status: incident.status,
        priority: incident.priority,
        category: incident.category,
        address: incident.address,
        district: incident.district,
        distanceMeters: minDistanceMeters,
        score: Math.min(100, Math.round(score)),
        reasons
      });
    }
  }

  return results
    .sort((a, b) => b.score - a.score || a.title.localeCompare(b.title))
    .slice(0, 8);
}

module.exports = {
  findRelatedIncidentCandidates,
  normalizeAddressKey,
  parseAddressParts,
  resolveDistrictForAddress
};
