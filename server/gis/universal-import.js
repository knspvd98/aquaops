const { randomUUID } = require('node:crypto');
const { canonicalAddressKey, classifyDistrictGroup, searchKey } = require('./address-match');

const ALLOWED_DATASET_TYPES = new Set(['addresses', 'boundaries', 'infrastructure', 'osm']);
const ALLOWED_FORMATS = new Set(['geojson', 'csv', 'osm_json', 'manual']);
const ALLOWED_LAYER_TYPES = new Set([
  'boundary', 'water_main', 'sewer_line', 'valve', 'hydrant', 'pump_station', 'reservoir', 'facility', 'custom'
]);
const ALLOWED_GEOMETRY_TYPES = new Set(['Point', 'LineString', 'Polygon', 'MultiPolygon', 'MultiLineString']);

function parseCsvLine(line, delimiter) {
  const fields = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      fields.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current.trim());
  return fields;
}

function parseCsvText(csvText) {
  const cleaned = String(csvText || '').replace(/^\uFEFF/, '').trim();
  if (!cleaned) return { headers: [], rows: [] };
  const lines = cleaned.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return { headers: lines[0] ? [lines[0]] : [], rows: [] };
  const commaCount = (lines[0].match(/,/g) || []).length;
  const semiCount = (lines[0].match(/;/g) || []).length;
  const delimiter = semiCount > commaCount ? ';' : ',';
  const headers = parseCsvLine(lines[0], delimiter);
  const rows = [];
  for (let i = 1; i < lines.length; i += 1) {
    const vals = parseCsvLine(lines[i], delimiter);
    const obj = {};
    headers.forEach((h, idx) => { obj[h] = vals[idx] ?? ''; });
    rows.push({ lineNumber: i + 1, data: obj });
  }
  return { headers, rows };
}

function suggestFieldMapping(keys) {
  const lowerMap = new Map(keys.map((k) => [String(k).toLowerCase().trim(), k]));
  const pick = (...candidates) => {
    for (const c of candidates) {
      if (lowerMap.has(c)) return lowerMap.get(c);
    }
    return '';
  };
  return {
    addressField: pick('address', 'full_address', 'addr:full', 'street_address', 'location', 'адрес'),
    streetField: pick('street', 'addr:street', 'road', 'thoroughfare', 'улица'),
    houseField: pick('house_number', 'housenumber', 'house', 'addr:housenumber', 'building_number', 'number', 'дом'),
    districtField: pick('district', 'ward', 'zone', 'suburb', 'neighborhood', 'neighbourhood', 'quarter', 'sector', 'район'),
    cityField: pick('city', 'addr:city', 'town', 'municipality', 'locality', 'город'),
    postalCodeField: pick('postal_code', 'postcode', 'addr:postcode', 'zip', 'zip_code', 'индекс'),
    countryCodeField: pick('country_code', 'country', 'addr:country'),
    latField: pick('lat', 'latitude', 'y', 'geo_lat', 'широта'),
    lngField: pick('lng', 'lon', 'longitude', 'long', 'x', 'geo_lng', 'долгота'),
    externalIdField: pick('external_id', 'externalid', 'osm_id', 'id', 'fid', 'gid', 'objectid', 'uprn'),
    nameField: pick('name', 'title', 'label', 'code', 'asset_code', 'название'),
    layerTypeField: pick('layer_type', 'layer', 'feature_type', 'asset_type', 'type', 'category')
  };
}

function extractCoordinatesFromGeometry(geometry) {
  const points = [];
  const walk = (coords) => {
    if (!Array.isArray(coords) || !coords.length) return;
    if (typeof coords[0] === 'number' && typeof coords[1] === 'number') {
      // GeoJSON is [lng, lat]
      points.push([coords[1], coords[0]]);
      return;
    }
    for (const child of coords) walk(child);
  };
  walk(geometry?.coordinates);
  if (!points.length) return null;
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;
  let sumLat = 0;
  let sumLng = 0;
  for (const [lat, lng] of points) {
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      return null;
    }
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
    sumLat += lat;
    sumLng += lng;
  }
  return {
    minLat,
    maxLat,
    minLng,
    maxLng,
    centroidLat: sumLat / points.length,
    centroidLng: sumLng / points.length
  };
}

function normalizeLayerType(raw, datasetType) {
  if (datasetType === 'boundaries') return 'boundary';
  const key = String(raw || '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (ALLOWED_LAYER_TYPES.has(key)) return key;
  if (key.includes('pipe') || key.includes('main') || key.includes('water')) return 'water_main';
  if (key.includes('sewer') || key.includes('drain') || key.includes('collector')) return 'sewer_line';
  if (key.includes('valve')) return 'valve';
  if (key.includes('hydrant')) return 'hydrant';
  if (key.includes('pump') || key.includes('station')) return 'pump_station';
  if (key.includes('tank') || key.includes('reservoir')) return 'reservoir';
  if (key.includes('bound') || key.includes('district') || key.includes('zone')) return 'boundary';
  return 'custom';
}

function parseInputPayload(body) {
  const format = ALLOWED_FORMATS.has(body.format) ? body.format : 'geojson';
  const datasetType = ALLOWED_DATASET_TYPES.has(body.datasetType) ? body.datasetType : 'addresses';
  const userMapping = body.mapping && typeof body.mapping === 'object' ? body.mapping : {};

  if (format === 'csv') {
    const csvText = typeof body.csvText === 'string' ? body.csvText : (typeof body.data === 'string' ? body.data : '');
    if (!csvText.trim()) throw new Error('CSV payload is empty.');
    const { headers, rows } = parseCsvText(csvText);
    if (!headers.length) throw new Error('CSV header row is missing.');
    const suggested = suggestFieldMapping(headers);
    const mapping = { ...suggested, ...userMapping };
    return { format, datasetType, headers, mapping, rawRecords: rows, mode: 'tabular' };
  }

  let parsed = body.geojson ?? body.data;
  if (typeof parsed === 'string') {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      throw new Error('JSON/GeoJSON payload could not be parsed.');
    }
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('GeoJSON or JSON dataset object is required.');
  }

  if (format === 'osm_json' || Array.isArray(parsed.addresses) || Array.isArray(parsed)) {
    const list = Array.isArray(parsed.addresses) ? parsed.addresses : (Array.isArray(parsed) ? parsed : []);
    const keys = list[0] ? Object.keys(list[0]) : [];
    const mapping = { ...suggestFieldMapping(keys), ...userMapping };
    return {
      format: 'osm_json',
      datasetType: 'addresses',
      headers: keys,
      mapping,
      rawRecords: list.map((item, idx) => ({ lineNumber: idx + 1, data: item })),
      mode: 'tabular'
    };
  }

  const features = parsed.type === 'FeatureCollection' && Array.isArray(parsed.features)
    ? parsed.features
    : (parsed.type === 'Feature' ? [parsed] : []);
  if (!features.length) {
    throw new Error('GeoJSON must be a FeatureCollection or Feature with at least one feature.');
  }
  const propKeys = [...new Set(features.slice(0, 20).flatMap((f) => Object.keys(f?.properties || {})))];
  const mapping = { ...suggestFieldMapping(propKeys), ...userMapping };
  return {
    format: 'geojson',
    datasetType,
    headers: propKeys,
    mapping,
    rawRecords: features.map((f, idx) => ({ lineNumber: idx + 1, feature: f })),
    mode: 'geojson'
  };
}

function buildNormalizedPlan(db, organizationId, body) {
  const { format, datasetType, headers, mapping, rawRecords, mode } = parseInputPayload(body);
  const defaultLayerType = ALLOWED_LAYER_TYPES.has(body.defaultLayerType)
    ? body.defaultLayerType
    : (datasetType === 'boundaries' ? 'boundary' : 'custom');
  const addressOrder = ['street_first', 'number_first'].includes(body.addressFormat) ? body.addressFormat : 'international';

  const existingAddrKeys = new Set();
  const existingExtIds = new Set();
  if (datasetType === 'addresses' || datasetType === 'osm') {
    const rows = db.prepare('SELECT address_key, district_key, external_id FROM gis_addresses WHERE organization_id = ?').all(organizationId);
    for (const r of rows) {
      existingAddrKeys.add(`${r.address_key}|${r.district_key}`);
      if (r.external_id) existingExtIds.add(r.external_id);
    }
  }

  const normalizedAddresses = [];
  const normalizedFeatures = [];
  const errors = [];
  const warnings = [];
  const seenBatchKeys = new Set();
  let duplicateExistingCount = 0;
  let duplicateInBatchCount = 0;

  const getField = (obj, fieldName) => (fieldName && obj && obj[fieldName] !== undefined ? String(obj[fieldName] ?? '').trim() : '');

  for (const rec of rawRecords.slice(0, 25_000)) {
    const rowNum = rec.lineNumber;
    if (mode === 'geojson') {
      const f = rec.feature;
      if (!f || !f.geometry || !ALLOWED_GEOMETRY_TYPES.has(f.geometry.type)) {
        errors.push({ row: rowNum, error: `Unsupported or missing geometry type (${f?.geometry?.type || 'none'}).` });
        continue;
      }
      const bounds = extractCoordinatesFromGeometry(f.geometry);
      if (!bounds) {
        errors.push({ row: rowNum, error: 'Feature has invalid or out-of-range coordinates.' });
        continue;
      }
      const props = f.properties && typeof f.properties === 'object' ? f.properties : {};

      if (datasetType === 'addresses' && (f.geometry.type === 'Point' || f.geometry.type === 'Polygon' || f.geometry.type === 'MultiPolygon')) {
        const street = getField(props, mapping.streetField);
        const houseNumber = getField(props, mapping.houseField);
        let address = getField(props, mapping.addressField);
        if (!address && street && houseNumber) {
          address = addressOrder === 'number_first' ? `${houseNumber} ${street}` : `${street}, ${houseNumber}`;
        } else if (!address) {
          address = getField(props, mapping.nameField) || street;
        }
        if (!address || address.length < 2) {
          errors.push({ row: rowNum, error: 'Missing address, street, or feature name.' });
          continue;
        }
        const district = getField(props, mapping.districtField) || getField(props, mapping.cityField) || 'General';
        const city = getField(props, mapping.cityField);
        const postalCode = getField(props, mapping.postalCodeField);
        const countryCode = getField(props, mapping.countryCodeField).toUpperCase().slice(0, 4);
        const externalId = getField(props, mapping.externalIdField) || (f.id !== undefined ? String(f.id) : '');
        const addrKey = searchKey(address);
        const distKey = searchKey(district);
        const dedupeKey = `${addrKey}|${distKey}`;
        if (seenBatchKeys.has(dedupeKey)) {
          duplicateInBatchCount += 1;
          continue;
        }
        seenBatchKeys.add(dedupeKey);
        const isExisting = existingAddrKeys.has(dedupeKey) || (externalId && existingExtIds.has(externalId));
        if (isExisting) duplicateExistingCount += 1;
        normalizedAddresses.push({
          row: rowNum,
          address,
          addressKey: addrKey,
          canonicalKey: canonicalAddressKey(address, street, houseNumber),
          street,
          houseNumber,
          district,
          districtKey: distKey,
          districtGroup: classifyDistrictGroup(district, props.districtGroup || props.district_group || ''),
          districtSource: body.districtSource || 'imported_geojson',
          city,
          postalCode,
          countryCode,
          lat: Number(bounds.centroidLat.toFixed(7)),
          lng: Number(bounds.centroidLng.toFixed(7)),
          externalId,
          coordinateQuality: f.geometry.type === 'Point' ? 'verified_point' : 'building_centroid',
          isExisting
        });
      } else {
        // Boundaries or infrastructure geometries (Point, LineString, Polygon, MultiPolygon, MultiLineString)
        const name = getField(props, mapping.nameField) || getField(props, mapping.districtField) || getField(props, mapping.addressField) || `Feature #${rowNum}`;
        const externalId = getField(props, mapping.externalIdField) || (f.id !== undefined ? String(f.id) : '');
        const layerType = normalizeLayerType(getField(props, mapping.layerTypeField) || defaultLayerType, datasetType);
        normalizedFeatures.push({
          row: rowNum,
          externalId,
          name: name.slice(0, 160),
          layerType,
          geometryType: f.geometry.type,
          geometry: f.geometry,
          properties: props,
          minLat: bounds.minLat,
          maxLat: bounds.maxLat,
          minLng: bounds.minLng,
          maxLng: bounds.maxLng
        });
      }
    } else {
      const obj = rec.data || {};
      const lat = Number(getField(obj, mapping.latField));
      const lng = Number(getField(obj, mapping.lngField));
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
        errors.push({ row: rowNum, error: `Invalid coordinates (lat=${getField(obj, mapping.latField)}, lng=${getField(obj, mapping.lngField)}).` });
        continue;
      }
      const street = getField(obj, mapping.streetField);
      const houseNumber = getField(obj, mapping.houseField);
      let address = getField(obj, mapping.addressField);
      if (!address && street && houseNumber) {
        address = addressOrder === 'number_first' ? `${houseNumber} ${street}` : `${street}, ${houseNumber}`;
      } else if (!address) {
        address = getField(obj, mapping.nameField) || street;
      }
      if (!address || address.length < 2) {
        errors.push({ row: rowNum, error: 'Missing address or street value.' });
        continue;
      }
      const district = getField(obj, mapping.districtField) || getField(obj, mapping.cityField) || 'General';
      const city = getField(obj, mapping.cityField);
      const postalCode = getField(obj, mapping.postalCodeField);
      const countryCode = getField(obj, mapping.countryCodeField).toUpperCase().slice(0, 4);
      const externalId = getField(obj, mapping.externalIdField);
      const addrKey = searchKey(address);
      const distKey = searchKey(district);
      const dedupeKey = `${addrKey}|${distKey}`;
      if (seenBatchKeys.has(dedupeKey)) {
        duplicateInBatchCount += 1;
        continue;
      }
      seenBatchKeys.add(dedupeKey);
      const isExisting = existingAddrKeys.has(dedupeKey) || (externalId && existingExtIds.has(externalId));
      if (isExisting) duplicateExistingCount += 1;
      normalizedAddresses.push({
        row: rowNum,
        address,
        addressKey: addrKey,
        canonicalKey: canonicalAddressKey(address, street, houseNumber),
        street,
        houseNumber,
        district,
        districtKey: distKey,
        districtGroup: classifyDistrictGroup(district, obj.districtGroup || obj.district_group || ''),
        districtSource: body.districtSource || 'imported_csv',
        city,
        postalCode,
        countryCode,
        lat: Number(lat.toFixed(7)),
        lng: Number(lng.toFixed(7)),
        externalId,
        coordinateQuality: obj.coordinateQuality || obj.coordinate_quality || 'verified',
        isExisting
      });
    }
  }

  if (duplicateInBatchCount > 0) {
    warnings.push(`Skipped ${duplicateInBatchCount} duplicate record(s) within the uploaded file.`);
  }
  if (duplicateExistingCount > 0) {
    warnings.push(`${duplicateExistingCount} record(s) already exist in the catalog and will be updated/deduplicated.`);
  }
  if (rawRecords.length > 25_000) {
    warnings.push(`Import capped at 25,000 records per batch (received ${rawRecords.length}).`);
  }

  return {
    format,
    datasetType,
    headers,
    mapping,
    totalRecords: rawRecords.length,
    addresses: normalizedAddresses,
    features: normalizedFeatures,
    duplicateExistingCount,
    duplicateInBatchCount,
    warnings,
    errors
  };
}

function previewUniversalGisImport(db, organizationId, body) {
  const plan = buildNormalizedPlan(db, organizationId, body);
  return {
    format: plan.format,
    datasetType: plan.datasetType,
    headers: plan.headers,
    suggestedMapping: plan.mapping,
    summary: {
      totalRecords: plan.totalRecords,
      validAddresses: plan.addresses.length,
      validFeatures: plan.features.length,
      duplicateExisting: plan.duplicateExistingCount,
      duplicateInFile: plan.duplicateInBatchCount,
      errorCount: plan.errors.length
    },
    warnings: plan.warnings,
    errors: plan.errors.slice(0, 50),
    previewAddresses: plan.addresses.slice(0, 20),
    previewFeatures: plan.features.slice(0, 20).map((f) => ({
      row: f.row,
      externalId: f.externalId,
      name: f.name,
      layerType: f.layerType,
      geometryType: f.geometryType,
      bounds: [f.minLat, f.minLng, f.maxLat, f.maxLng]
    }))
  };
}

function executeUniversalGisImport(db, organizationId, userId, body) {
  const plan = buildNormalizedPlan(db, organizationId, body);
  const datasetName = String(body.datasetName || body.name || `GIS Import (${plan.format.toUpperCase()})`).trim().slice(0, 120);
  const sourceName = String(body.sourceName || 'Organization upload').trim().slice(0, 120);
  const license = String(body.license || 'Organization internal / unspecified').trim().slice(0, 120);
  const attribution = String(body.attribution || `${sourceName}${license ? ` (${license})` : ''}`).trim().slice(0, 200);
  const territoryId = body.territoryId ? String(body.territoryId).trim() : null;
  const skipExisting = Boolean(body.skipExisting);

  if (territoryId) {
    const validTerr = db.prepare('SELECT id FROM organization_territories WHERE id = ? AND organization_id = ?').get(territoryId, organizationId);
    if (!validTerr) throw new Error('Selected service territory does not belong to this organization.');
  }

  const datasetId = randomUUID();
  const now = new Date().toISOString();

  const result = db.transaction(() => {
    let importedCount = 0;
    let updatedCount = 0;
    let skippedCount = plan.duplicateInBatchCount;

    db.prepare(`
      INSERT INTO gis_datasets (
        id, organization_id, territory_id, name, dataset_type, format,
        source_name, license, attribution, record_count, imported_count, skipped_count, error_count,
        warnings_json, errors_json, status, created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, 'active', ?, ?)
    `).run(
      datasetId, organizationId, territoryId, datasetName, plan.datasetType, plan.format,
      sourceName, license, attribution, plan.totalRecords, skippedCount, plan.errors.length,
      JSON.stringify(plan.warnings), JSON.stringify(plan.errors.slice(0, 100)), userId, now
    );

    if (plan.addresses.length) {
      const insertAddr = db.prepare(`
        INSERT INTO gis_addresses (
          organization_id, dataset_id, territory_id, address, address_key, canonical_key,
          district, district_key, district_group, district_source,
          city, postal_code, country_code, lat, lng,
          external_id, street, house_number, coordinate_quality, source_attribution, aliases_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]')
        ON CONFLICT(organization_id, address_key, district_key, lat, lng) DO UPDATE SET
          dataset_id = excluded.dataset_id,
          territory_id = COALESCE(excluded.territory_id, gis_addresses.territory_id),
          canonical_key = excluded.canonical_key,
          district_group = excluded.district_group,
          district_source = excluded.district_source,
          city = CASE WHEN excluded.city <> '' THEN excluded.city ELSE gis_addresses.city END,
          postal_code = CASE WHEN excluded.postal_code <> '' THEN excluded.postal_code ELSE gis_addresses.postal_code END,
          country_code = CASE WHEN excluded.country_code <> '' THEN excluded.country_code ELSE gis_addresses.country_code END,
          external_id = CASE WHEN excluded.external_id <> '' THEN excluded.external_id ELSE gis_addresses.external_id END,
          street = CASE WHEN excluded.street <> '' THEN excluded.street ELSE gis_addresses.street END,
          house_number = CASE WHEN excluded.house_number <> '' THEN excluded.house_number ELSE gis_addresses.house_number END,
          coordinate_quality = excluded.coordinate_quality,
          source_attribution = excluded.source_attribution
      `);

      for (const item of plan.addresses) {
        if (skipExisting && item.isExisting) {
          skippedCount += 1;
          continue;
        }
        insertAddr.run(
          organizationId, datasetId, territoryId, item.address, item.addressKey, item.canonicalKey,
          item.district, item.districtKey, item.districtGroup, item.districtSource,
          item.city, item.postalCode, item.countryCode, item.lat, item.lng,
          item.externalId, item.street, item.houseNumber, item.coordinateQuality, attribution
        );
        if (item.isExisting) updatedCount += 1;
        else importedCount += 1;
      }
    }

    if (plan.features.length) {
      const insertFeat = db.prepare(`
        INSERT INTO gis_features (
          id, organization_id, dataset_id, territory_id, layer_type, external_id, name,
          geometry_type, geometry_json, properties_json, min_lat, max_lat, min_lng, max_lng, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const f of plan.features) {
        insertFeat.run(
          randomUUID(), organizationId, datasetId, territoryId, f.layerType, f.externalId, f.name,
          f.geometryType, JSON.stringify(f.geometry), JSON.stringify(f.properties || {}),
          f.minLat, f.maxLat, f.minLng, f.maxLng, now
        );
        importedCount += 1;
      }
    }

    db.prepare(`
      UPDATE gis_datasets SET imported_count = ?, skipped_count = ? WHERE id = ?
    `).run(importedCount + updatedCount, skippedCount, datasetId);

    return {
      dataset: db.prepare('SELECT * FROM gis_datasets WHERE id = ?').get(datasetId),
      imported: importedCount,
      updated: updatedCount,
      skipped: skippedCount,
      errorCount: plan.errors.length,
      warnings: plan.warnings,
      errors: plan.errors.slice(0, 50)
    };
  }).immediate();

  return result;
}

function registerManualAddress(db, organizationId, userId, body) {
  const street = String(body.street || '').trim().slice(0, 140);
  const houseNumber = String(body.houseNumber || '').trim().slice(0, 40);
  const address = String(body.address || (street && houseNumber ? `${houseNumber} ${street}` : street)).trim().slice(0, 240);
  if (address.length < 2) throw new Error('Address must be at least 2 characters.');
  const district = String(body.district || body.city || 'General').trim().slice(0, 120);
  const city = String(body.city || '').trim().slice(0, 100);
  const postalCode = String(body.postalCode || '').trim().slice(0, 32);
  const countryCode = String(body.countryCode || '').trim().toUpperCase().slice(0, 4);
  const lat = Number(body.lat ?? body.latitude);
  const lng = Number(body.lng ?? body.longitude);
  if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) {
    throw new Error('Valid latitude and longitude coordinates are required.');
  }
  const territoryId = body.territoryId ? String(body.territoryId).trim() : null;
  if (territoryId) {
    const ok = db.prepare('SELECT id FROM organization_territories WHERE id = ? AND organization_id = ?').get(territoryId, organizationId);
    if (!ok) throw new Error('Territory not found in this organization.');
  }
  const externalId = String(body.externalId || `manual:${randomUUID().slice(0, 12)}`).trim().slice(0, 120);
  const canonicalKey = canonicalAddressKey(address, street, houseNumber);
  const districtGroup = classifyDistrictGroup(district, body.districtGroup || '');
  const attribution = String(body.attribution || `Manual registration (${userId})`).slice(0, 160);

  db.prepare(`
    INSERT INTO gis_addresses (
      organization_id, territory_id, address, address_key, canonical_key,
      district, district_key, district_group, district_source,
      city, postal_code, country_code, lat, lng,
      external_id, street, house_number, coordinate_quality, source_attribution, aliases_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'manual', ?, ?, ?, ?, ?, ?, ?, ?, 'manual_verified', ?, '[]')
    ON CONFLICT(organization_id, address_key, district_key, lat, lng) DO UPDATE SET
      canonical_key = excluded.canonical_key,
      territory_id = COALESCE(excluded.territory_id, gis_addresses.territory_id),
      city = excluded.city,
      postal_code = excluded.postal_code,
      street = excluded.street,
      house_number = excluded.house_number
  `).run(
    organizationId, territoryId, address, searchKey(address), canonicalKey,
    district, searchKey(district), districtGroup,
    city, postalCode, countryCode, lat, lng,
    externalId, street, houseNumber, attribution
  );

  return db.prepare(`
    SELECT rowid AS id, external_id, address, canonical_key, street, house_number, district,
      district_group, district_source, city, postal_code, country_code, territory_id,
      lat, lng, coordinate_quality, source_attribution, aliases_json
    FROM gis_addresses
    WHERE organization_id = ? AND address_key = ? AND district_key = ? AND lat = ? AND lng = ?
  `).get(organizationId, searchKey(address), searchKey(district), lat, lng);
}

module.exports = {
  ALLOWED_DATASET_TYPES,
  ALLOWED_FORMATS,
  ALLOWED_LAYER_TYPES,
  executeUniversalGisImport,
  parseCsvText,
  previewUniversalGisImport,
  registerManualAddress,
  suggestFieldMapping
};
