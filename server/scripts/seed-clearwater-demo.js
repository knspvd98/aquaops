#!/usr/bin/env node
/**
 * Idempotent fictional multi-city utility demonstration environment:
 * "Clearwater Basin Water Authority" (Northbay & Pinecrest, Pacific Coast).
 *
 * Uses a completely different address format (number-first US style),
 * timezone (America/Los_Angeles), currency (USD), imperial units, English default,
 * multiple service territories/cities, and GeoJSON/CSV GIS datasets —
 * proving AquaOps has zero hardcoded dependency on Rudny, Kazakhstan.
 */
const fs = require('node:fs');
const path = require('node:path');
const { openDatabase } = require('../db');
const { hashPassword } = require('../security');
const { ensureDefaultCategories } = require('../domains/categories');
const { ensureDefaultProviders } = require('../domains/comm-providers');
const { executeUniversalGisImport } = require('../gis/universal-import');
const { canonicalAddressKey, searchKey } = require('../gis/address-match');

const DEMO_PASSWORD = process.env.AQUAOPS_CLEARWATER_PASSWORD || 'ClearwaterOps2026!#';

function seedClearwaterDemo(dbPath) {
  const db = openDatabase(dbPath);
  try {
    return db.transaction(() => populateClearwater(db)).immediate();
  } finally {
    db.close();
  }
}

function populateClearwater(db) {
  const now = new Date();
  const iso = (offsetMin = 0) => new Date(now.getTime() + offsetMin * 60_000).toISOString();
  const orgId = 'org-clearwater-demo';
  const orgSlug = 'clearwater-basin';

  const result = db.transaction(() => {
    db.prepare(`
      INSERT OR IGNORE INTO organizations (id, name, slug, status, plan, created_at, updated_at)
      VALUES (?, 'Clearwater Basin Water Authority (Demo)', ?, 'active', 'standard', ?, ?)
    `).run(orgId, orgSlug, iso(-43200), iso(0));

    const adminId = 'usr-cw-admin';
    const dispId = 'usr-cw-disp';
    const crewUserId = 'usr-cw-crew1';
    const resId = 'usr-cw-res1';
    const pwHash = hashPassword(DEMO_PASSWORD);

    const insertUser = db.prepare(`
      INSERT OR IGNORE INTO users (
        id, email, password_hash, display_name, phone, role, crew_id, preferred_language,
        account_status, must_change_password, created_at, updated_at, organization_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'en', 'active', 0, ?, ?, ?)
    `);
    insertUser.run(adminId, 'admin@clearwater.demo', pwHash, 'Hannah Brooks (Operations Director)', '+1 541 555-0100', 'admin', null, iso(-20000), iso(0), orgId);
    insertUser.run(dispId, 'dispatch@clearwater.demo', pwHash, 'Marcus Reed (Lead Dispatcher)', '+1 541 555-0105', 'dispatcher', null, iso(-20000), iso(0), orgId);
    insertUser.run(resId, 'resident@clearwater.demo', pwHash, 'Claire Bennett', '+1 541 555-0142', 'resident', null, iso(-10000), iso(0), orgId);

    // Multi-city territories
    const terrNorthbay = 'terr-cw-northbay';
    const terrPinecrest = 'terr-cw-pinecrest';
    const terrCenter = 'terr-cw-dispatch';
    const insertTerr = db.prepare(`
      INSERT OR IGNORE INTO organization_territories (
        id, organization_id, parent_id, name, code, territory_type, country, region, timezone,
        center_lat, center_lng, zoom, active, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'United States', 'Pacific Coast (Fictional)', 'America/Los_Angeles', ?, ?, 14, 1, ?, ?)
    `);
    insertTerr.run(terrCenter, orgId, null, 'Clearwater Central Dispatch', 'CW-HQ', 'dispatch_center', 44.6355, -123.1220, iso(-15000), iso(0));
    insertTerr.run(terrNorthbay, orgId, terrCenter, 'Northbay Harbor', 'NB', 'city', 44.6352, -123.1461, iso(-15000), iso(0));
    insertTerr.run(terrPinecrest, orgId, terrCenter, 'Pinecrest Valley', 'PC', 'city', 44.6334, -123.1025, iso(-15000), iso(0));

    // Organization settings (America/Los_Angeles, USD, imperial, English, number-first addresses)
    const config = {
      profile: 'clearwater',
      brandName: 'Clearwater Basin Water Authority',
      name: 'Northbay & Pinecrest',
      country: 'United States',
      region: 'Pacific Coast (Fictional Demo)',
      center: [44.6355, -123.1220],
      zoom: 13,
      timezone: 'America/Los_Angeles',
      defaultLanguage: 'en',
      currency: 'USD',
      measurementSystem: 'imperial',
      addressFormat: 'number_first',
      servicesEnabled: ['water_supply', 'sewer'],
      workingHours: { shiftStart: '07:00', shiftEnd: '19:00', shiftPattern: '12h_2shift' },
      tileUrl: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      tileAttribution: '© OpenStreetMap contributors',
      networkUrl: '',
      networkSourceName: 'Clearwater Basin GeoJSON & CSV Catalog (Synthetic Demo)',
      networkSourceUrl: '',
      savedViews: [
        { label: 'Clearwater Basin Overview', center: [44.6355, -123.1220], zoom: 13 },
        { label: 'Northbay Harbor', center: [44.6352, -123.1461], zoom: 15 },
        { label: 'Pinecrest Valley', center: [44.6334, -123.1025], zoom: 15 }
      ],
      onboardingCompleted: true,
      isDemo: true
    };
    db.prepare(`
      INSERT INTO organization_settings (organization_id, config_json, updated_by, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(organization_id) DO UPDATE SET config_json = excluded.config_json, updated_at = excluded.updated_at
    `).run(orgId, JSON.stringify(config), adminId, iso(0));

    ensureDefaultCategories(db, orgId);
    // Phone, Mobile App, and Email enabled — Telegram deliberately disabled!
    ensureDefaultProviders(db, orgId, ['phone', 'mobile_app', 'email']);

    const crew1 = 'crew-cw-northbay';
    const crew2 = 'crew-cw-pinecrest';
    db.prepare(`
      INSERT OR IGNORE INTO crews (
        id, name, lead, master_name, specialization, equipment_json, service_districts_json,
        vehicle, status, members, shift_name, shift_start, shift_end, home_district,
        territory_id, department, updated_at, organization_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Day Shift', '07:00', '19:00', ?, ?, ?, ?, ?)
    `).run(
      crew1, 'Northbay Mains Crew 1', 'Owen Carter', 'Owen Carter', 'water_supply',
      JSON.stringify(['Vac-truck', 'Repair clamp kit', 'Acoustic leak locator']),
      JSON.stringify(['Northbay Harbor']), 'Truck NB-14', 'on_site', 4,
      'Northbay Harbor', terrNorthbay, 'Water Distribution', iso(0), orgId
    );
    db.prepare(`
      INSERT OR IGNORE INTO crews (
        id, name, lead, master_name, specialization, equipment_json, service_districts_json,
        vehicle, status, members, shift_name, shift_start, shift_end, home_district,
        territory_id, department, updated_at, organization_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Day Shift', '07:00', '19:00', ?, ?, ?, ?, ?)
    `).run(
      crew2, 'Pinecrest Collections Crew 2', 'Devon Patel', 'Devon Patel', 'sewer',
      JSON.stringify(['Jetter truck', 'CCTV inspection van']),
      JSON.stringify(['Pinecrest Valley', 'Cedar Ridge']), 'Jetter PC-08', 'available', 3,
      'Pinecrest Valley', terrPinecrest, 'Wastewater Collections', iso(0), orgId
    );

    insertUser.run(crewUserId, 'crew1@clearwater.demo', pwHash, 'Owen Carter (Crew 1)', '+1 541 555-0114', 'crew', crew1, iso(-15000), iso(0), orgId);

    // Assets & PM
    db.prepare(`
      INSERT OR IGNORE INTO network_assets (
        id, organization_id, territory_id, owner_department, asset_code, type, name, status, condition,
        address, canonical_address_key, district, latitude, longitude, installed_at, last_inspected_at, next_service_at,
        specs_json, notes, created_by, created_at, updated_at
      ) VALUES (?, ?, ?, 'Water Distribution', 'CW-WM-12', 'water_main', '12-inch Harbor Trunk Main', 'maintenance', 'poor',
        '1420 Harbor Way', ?, 'Northbay Harbor', 44.6352, -123.1461, '1991-05-10', '2026-08-15', '2026-12-01',
        '{"diameterIn":12,"material":"ductile_iron","pressurePsi":68}', 'Synthetic Clearwater Basin asset.', ?, ?, ?)
    `).run('ast-cw-wm-12', orgId, terrNorthbay, canonicalAddressKey('1420 Harbor Way'), adminId, iso(-10000), iso(0));

    const accountInsert = db.prepare(`
      INSERT OR IGNORE INTO service_accounts (
        id, organization_id, account_number, customer_name, customer_type, status, service_address,
        canonical_address_key, district, contact_user_id, billing_source, balance_cents,
        meter_serial, meter_reading, last_read_at, service_types_json, created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, 'demo_synthetic', ?, ?, ?, ?, '["cold_water","sewer"]', ?, ?, ?)
    `);
    for (const [id, number, name, type, address, district, contact, balance, meter, volume] of [
      ['acc-cw-harbor', 'CW-100142', 'Claire Bennett', 'household', '1420 Harbor Way', 'Northbay Harbor', resId, 2465, 'NB-48201', 182.4],
      ['acc-cw-marina', 'CW-100144', 'Harbor Marina Office', 'business', '1422 Harbor Way', 'Northbay Harbor', null, 18920, 'NB-48206', 558.7],
      ['acc-cw-pinecrest', 'CW-200815', 'Pinecrest Community Hall', 'government', '815 Pinecrest Avenue', 'Pinecrest Valley', null, 0, 'PC-13002', 258.1]
    ]) {
      accountInsert.run(id, orgId, number, name, type, address, canonicalAddressKey(address), district, contact, balance,
        meter, volume, iso(-4320), adminId, iso(-10000), iso(-4320));
    }

    // Work order & active outage
    db.prepare(`
      INSERT OR IGNORE INTO work_orders (
        id, reference, category, service_domain, work_type, description, address, canonical_address_key, district, territory_id,
        reporter_name, reporter_phone, priority, status, assigned_crew_id, assigned_dispatcher_id, asset_id,
        source, latitude, longitude, due_at, created_by, created_at, updated_at, organization_id, revision, service_account_id
      ) VALUES (?, 'WO-CW-2026-0001', 'Leak', 'water_supply', 'emergency',
        '12-inch main joint leak near 1420 Harbor Way; valve isolation underway.',
        '1420 Harbor Way', ?, 'Northbay Harbor', ?, 'Claire Bennett', '+1 541 555-0142',
        'critical', 'on_site', ?, ?, 'ast-cw-wm-12', 'phone', 44.6352, -123.1461, ?, ?, ?, ?, ?, 1, 'acc-cw-harbor')
    `).run('wo-cw-1', canonicalAddressKey('1420 Harbor Way'), terrNorthbay, crew1, dispId, iso(60), dispId, iso(-45), iso(-10), orgId);

    db.prepare(`
      INSERT OR IGNORE INTO outages (
        id, title, address, canonical_address_key, affected_districts, territory_id, reason, outage_type, affected_service,
        status, impacted_customers, water_tanker_required, water_tanker_schedule, public_notice,
        start_at, estimated_restore_at, latitude, longitude, created_by, created_at, updated_at, organization_id, revision
      ) VALUES (?, 'Emergency Water Shutoff — 1420–1424 Harbor Way', '1420 Harbor Way', ?, ?, ?,
        'Main joint repair on 12-inch trunk line', 'emergency', 'cold_water', 'active', 38, 1,
        'Potable water trailer parked at Northbay Marina Lot (1420 Harbor Way)',
        'Temporary water service interruption on 1420–1424 Harbor Way while crews repair a 12-inch main.',
        ?, ?, 44.6352, -123.1461, ?, ?, ?, ?, 1)
    `).run('out-cw-harbor', canonicalAddressKey('1420 Harbor Way'), JSON.stringify(['Northbay Harbor']), terrNorthbay, iso(-40), iso(150), dispId, iso(-40), iso(-10), orgId);

    db.prepare(`
      INSERT OR IGNORE INTO outage_addresses (outage_id, address, address_key, canonical_address_key, district, restored_at)
      VALUES (?, '1420 Harbor Way', ?, ?, 'Northbay Harbor', NULL),
             (?, '1422 Harbor Way', ?, ?, 'Northbay Harbor', NULL),
             (?, '1424 Harbor Way', ?, ?, 'Northbay Harbor', ?)
    `).run(
      'out-cw-harbor', searchKey('1420 Harbor Way'), canonicalAddressKey('1420 Harbor Way'),
      'out-cw-harbor', searchKey('1422 Harbor Way'), canonicalAddressKey('1422 Harbor Way'),
      'out-cw-harbor', searchKey('1424 Harbor Way'), canonicalAddressKey('1424 Harbor Way'), iso(-12)
    );

    const threadId = 'thr-cw-harbor-enquiry';
    db.prepare(`
      INSERT OR IGNORE INTO comm_threads (
        id, organization_id, channel, external_chat_id, participant_name, participant_address,
        linked_outage_id, assigned_staff_id, status, unread_count, last_message_at, created_at, updated_at
      ) VALUES (?, ?, 'phone', 'cw-phone-harbor', 'Claire Bennett', '1420 Harbor Way',
        'out-cw-harbor', ?, 'open', 1, ?, ?, ?)
    `).run(threadId, orgId, dispId, iso(-6), iso(-12), iso(-6));
    const messageInsert = db.prepare(`
      INSERT OR IGNORE INTO comm_messages (
        id, organization_id, thread_id, sender_type, sender_id, sender_name, body, visibility, delivery_status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    messageInsert.run('msg-cw-water', orgId, threadId, 'resident', resId, 'Claire Bennett',
      'The tap at 1420 Harbor Way is dry. Where can we collect drinking water?', 'external', 'received', iso(-12));
    messageInsert.run('msg-cw-isolation', orgId, threadId, 'staff', dispId, 'Operations desk',
      'Northbay crew is on site. Confirm pressure before announcing restoration.', 'internal', 'sent', iso(-9));
    messageInsert.run('msg-cw-trailer', orgId, threadId, 'staff', dispId, 'Operations desk',
      'The drinking water trailer is at the Northbay Marina lot. We will update the outage notice when service returns.', 'external', 'sent', iso(-6));

    return { organizationId: orgId, slug: orgSlug, adminEmail: 'admin@clearwater.demo' };
  })();

  // Import Clearwater CSV addresses & GeoJSON boundaries/infrastructure through the universal importer!
  const csvPath = path.join(__dirname, '..', 'gis', 'clearwater-addresses.csv');
  const geoPath = path.join(__dirname, '..', 'gis', 'clearwater-sample.geojson');
  const existingDs = db.prepare('SELECT COUNT(*) AS cnt FROM gis_datasets WHERE organization_id = ?').get(orgId).cnt;
  let importedAddresses = 0;
  let importedFeatures = 0;
  if (existingDs === 0) {
    const csvRes = executeUniversalGisImport(db, orgId, 'usr-cw-admin', {
      datasetName: 'Clearwater Basin Address Register (CSV)',
      datasetType: 'addresses',
      format: 'csv',
      addressFormat: 'number_first',
      sourceName: 'Clearwater Basin Fictional Demo',
      license: 'CC0 / Synthetic Demo',
      attribution: 'Clearwater Basin Synthetic Demo Dataset',
      csvText: fs.readFileSync(csvPath, 'utf8')
    });
    const geoRes = executeUniversalGisImport(db, orgId, 'usr-cw-admin', {
      datasetName: 'Clearwater Basin Boundaries & Trunk Mains (GeoJSON)',
      datasetType: 'infrastructure',
      format: 'geojson',
      sourceName: 'Clearwater Basin Fictional Demo',
      license: 'CC0 / Synthetic Demo',
      attribution: 'Clearwater Basin Synthetic Demo Dataset',
      geojson: JSON.parse(fs.readFileSync(geoPath, 'utf8'))
    });
    importedAddresses = csvRes.imported + csvRes.updated;
    importedFeatures = geoRes.imported;
  }

  return { ...result, importedAddresses, importedFeatures };
}

if (require.main === module) {
  const out = seedClearwaterDemo(process.argv[2] || process.env.AQUAOPS_DB_PATH);
  console.log(JSON.stringify({ status: 'seeded_clearwater_demo', ...out }, null, 2));
}

module.exports = { seedClearwaterDemo };
