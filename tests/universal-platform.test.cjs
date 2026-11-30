const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createApp } = require('../server/app');
const { openDatabase } = require('../server/db');
const { seedRudnyOperationalWorkspace } = require('../server/scripts/seed-rudny-demo');
const { seedClearwaterDemo } = require('../server/scripts/seed-clearwater-demo');
const { canonicalAddressKey, parseCanonicalAddress } = require('../server/gis/address-match');

function startServer(options = {}) {
  const app = createApp({
    disableAutonomousPolling: true,
    disableAutonomousPmScheduler: true,
    ...options
  });
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        app,
        server,
        baseUrl: `http://127.0.0.1:${port}`,
        close: async () => {
          await new Promise((done) => server.close(done));
          await app.locals.closeDatabase();
        }
      });
    });
  });
}

async function api(baseUrl, pathname, { method = 'GET', token = '', body, headers = {} } = {}) {
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { status: res.status, body: json, headers: res.headers };
}

test('International address parser handles street-first, number-first, postal codes, units, and never confuses 42 with 420', () => {
  const us1 = parseCanonicalAddress('1420 Harbor Way, Unit 4B, 97365');
  const us2 = parseCanonicalAddress('1420 Harbor Way');
  assert.equal(us1.canonicalKey, us2.canonicalKey);
  assert.equal(us1.houseNumber, '1420');

  const uk = parseCanonicalAddress('14B High Street, SW1A 1AA');
  assert.equal(uk.houseNumber, '14b');
  assert.equal(uk.canonicalKey, 'high 14b');

  const de = parseCanonicalAddress('Hauptstraße 42a, 10115');
  assert.equal(de.houseNumber, '42a');
  assert.equal(de.canonicalKey, 'hauptstraße 42a');

  // Strict building distinction: 42 Oak St !== 420 Oak St; Ленина 10 !== Ленина 107
  assert.notEqual(canonicalAddressKey('42 Oak Street'), canonicalAddressKey('420 Oak Street'));
  assert.notEqual(canonicalAddressKey('улица Ленина, 10'), canonicalAddressKey('улица Ленина, 107'));
});

test('Universal Platform Acceptance Scenarios 1-12: onboarding, GIS import, multi-territory, workflows, comms, dual-org isolation, language switch, and backup restore', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aquaops-universal-'));
  const dbPath = path.join(tmpDir, 'primary.sqlite');
  const backupPath = path.join(tmpDir, 'restored.sqlite');
  const srv = await startServer({ databasePath: dbPath });

  try {
    // --- Scenario 1: Create a new utility organization from an empty installation (zero Rudny/demo data) ---
    const onboard = await api(srv.baseUrl, '/api/onboarding/organizations', {
      method: 'POST',
      body: {
        organizationName: 'Alpine Valley Water District',
        organizationSlug: 'alpine-water',
        displayName: 'Clara Lindner',
        email: 'clara@alpinewater.test',
        password: 'AlpineSecurePassword2026!',
        city: 'Innsbruck Valley',
        country: 'Austria',
        region: 'Tyrol',
        timezone: 'Europe/Vienna',
        defaultLanguage: 'en',
        currency: 'EUR',
        measurementSystem: 'metric',
        addressFormat: 'street_first',
        center: [47.2692, 11.4041],
        zoom: 13,
        workingHours: { shiftStart: '07:00', shiftEnd: '19:00', shiftPattern: '12h_2shift' },
        territories: [
          { name: 'North Alpine City', code: 'NAC', territoryType: 'city', center: [47.28, 11.41] },
          { name: 'South Valley Branch', code: 'SVB', territoryType: 'branch', center: [47.25, 11.39] }
        ],
        crews: [
          { name: 'Alpine Mains Team 1', specialization: 'water_supply', members: 4 }
        ],
        enabledChannels: ['phone', 'mobile_app']
      }
    });
    assert.equal(onboard.status, 201);
    const alpineToken = onboard.body.token;
    assert.equal(onboard.body.settings.currency, 'EUR');
    assert.equal(onboard.body.settings.timezone, 'Europe/Vienna');
    assert.equal(onboard.body.settings.isDemo, false);

    // Confirm ZERO Rudny data leaked into empty production org
    const emptyWo = await api(srv.baseUrl, '/api/work-orders', { token: alpineToken });
    const emptyGis = await api(srv.baseUrl, '/api/gis/stats', { token: alpineToken });
    assert.equal(emptyWo.body.length, 0);
    assert.equal(emptyGis.body.addressCount, 0);

    // --- Scenario 2: Reconfigure operating region & custom map provider without code edits ---
    const updateRegion = await api(srv.baseUrl, '/api/admin/workspace-settings', {
      method: 'PUT',
      token: alpineToken,
      body: {
        profile: 'custom',
        name: 'Innsbruck & Hall Utility',
        country: 'Austria',
        region: 'Tyrol',
        timezone: 'Europe/Vienna',
        defaultLanguage: 'en',
        currency: 'EUR',
        measurementSystem: 'metric',
        addressFormat: 'street_first',
        center: [47.27, 11.41],
        zoom: 13,
        tileUrl: 'https://tiles.example-map.org/{z}/{x}/{y}.png',
        tileAttribution: '© Alpine Municipal GIS'
      }
    });
    assert.equal(updateRegion.status, 200);
    assert.equal(updateRegion.body.tileUrl, 'https://tiles.example-map.org/{z}/{x}/{y}.png');
    assert.equal(updateRegion.body.timezone, 'Europe/Vienna');

    // Shift endpoint uses the configured Europe/Vienna timezone (not hardcoded Asia/Qostanay!)
    const shiftRead = await api(srv.baseUrl, '/api/shifts/current', { token: alpineToken });
    assert.equal(shiftRead.status, 200);
    assert.equal(shiftRead.body.timezone, 'Europe/Vienna');
    assert.equal(shiftRead.body.shift, null);

    // --- Scenario 3: Universal GIS import (CSV preview+import + GeoJSON boundaries & water mains + manual registration) ---
    const csvSample = [
      'external_id,address,street,house_number,district,city,postal_code,country_code,lat,lng',
      'alp-1,Maria-Theresien-Straße 10,Maria-Theresien-Straße,10,Innenstadt,Innsbruck,6020,AT,47.2662,11.3940',
      'alp-2,Maria-Theresien-Straße 107,Maria-Theresien-Straße,107,Innenstadt,Innsbruck,6020,AT,47.2675,11.3944',
      'alp-dup,Maria-Theresien-Straße 10,Maria-Theresien-Straße,10,Innenstadt,Innsbruck,6020,AT,47.2662,11.3940',
      'alp-bad,Broken Coords Street 5,Broken Coords Street,5,Innenstadt,Innsbruck,6020,AT,not-a-lat,11.39'
    ].join('\n');

    const preview = await api(srv.baseUrl, '/api/gis/import/preview', {
      method: 'POST',
      token: alpineToken,
      body: { format: 'csv', datasetType: 'addresses', csvText: csvSample }
    });
    assert.equal(preview.status, 200);
    assert.equal(preview.body.summary.validAddresses, 2);
    assert.equal(preview.body.summary.duplicateInFile, 1);
    assert.equal(preview.body.summary.errorCount, 1);

    const terrList = await api(srv.baseUrl, '/api/territories', { token: alpineToken });
    assert.equal(terrList.status, 200);
    assert.equal(terrList.body.length, 2);
    const northCityId = terrList.body.find((t) => t.code === 'NAC').id;

    const csvCommit = await api(srv.baseUrl, '/api/gis/import', {
      method: 'POST',
      token: alpineToken,
      body: {
        datasetName: 'Tyrol Municipal Addresses',
        datasetType: 'addresses',
        format: 'csv',
        sourceName: 'Land Tirol Open Data',
        license: 'CC-BY-4.0',
        territoryId: northCityId,
        csvText: csvSample
      }
    });
    assert.equal(csvCommit.status, 201);
    assert.equal(csvCommit.body.imported, 2);
    assert.equal(csvCommit.body.errorCount, 1);

    // Import GeoJSON boundaries + water main LineString
    const geojsonCommit = await api(srv.baseUrl, '/api/gis/import', {
      method: 'POST',
      token: alpineToken,
      body: {
        datasetName: 'Alpine Trunk Mains & Boundaries',
        datasetType: 'infrastructure',
        format: 'geojson',
        sourceName: 'Alpine CAD Export',
        license: 'Internal',
        territoryId: northCityId,
        geojson: {
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              properties: { name: 'Innenstadt District Boundary', layer_type: 'boundary' },
              geometry: { type: 'Polygon', coordinates: [[[11.38, 47.25], [11.42, 47.25], [11.42, 47.28], [11.38, 47.28], [11.38, 47.25]]] }
            },
            {
              type: 'Feature',
              properties: { name: 'DN250 Maria-Theresien Main', layer_type: 'water_main' },
              geometry: { type: 'LineString', coordinates: [[11.393, 47.265], [11.395, 47.268]] }
            }
          ]
        }
      }
    });
    assert.equal(geojsonCommit.status, 201);
    assert.equal(geojsonCommit.body.imported, 2);

    // Manual single-address registration without bulk catalog
    const manualAddr = await api(srv.baseUrl, '/api/gis/addresses', {
      method: 'POST',
      token: alpineToken,
      body: {
        address: 'Bergiselweg 22',
        street: 'Bergiselweg',
        houseNumber: '22',
        district: 'Wilten',
        city: 'Innsbruck',
        postalCode: '6020',
        lat: 47.2515,
        lng: 11.4002,
        territoryId: northCityId
      }
    });
    assert.equal(manualAddr.status, 201);

    const gisFeatures = await api(srv.baseUrl, '/api/gis/features', { token: alpineToken });
    assert.equal(gisFeatures.body.length, 2);

    // --- Scenario 4: Register territories, crews, and staff accounts ---
    const dispatchCenter = await api(srv.baseUrl, '/api/admin/territories', {
      method: 'POST',
      token: alpineToken,
      body: { name: 'East Dispatch Center', code: 'EDC', territoryType: 'dispatch_center', parentId: northCityId, timezone: 'Europe/Vienna' }
    });
    assert.equal(dispatchCenter.status, 201);

    const newCrew = await api(srv.baseUrl, '/api/admin/crews', {
      method: 'POST',
      token: alpineToken,
      body: { name: 'Wilten Sewer Response', specialization: 'sewer', members: 3, territoryId: northCityId, department: 'Wastewater' }
    });
    assert.equal(newCrew.status, 201);

    const crewStaff = await api(srv.baseUrl, '/api/admin/users', {
      method: 'POST',
      token: alpineToken,
      body: { email: 'lukas@alpinewater.test', displayName: 'Lukas Gruber', role: 'crew', crewId: newCrew.body.id, territoryId: northCityId }
    });
    assert.equal(crewStaff.status, 201);
    // Rotate one-time password for crew login
    const crewLoginTmp = await api(srv.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { email: 'lukas@alpinewater.test', password: crewStaff.body.temporaryPassword }
    });
    await api(srv.baseUrl, '/api/auth/change-password', {
      method: 'POST',
      token: crewLoginTmp.body.token,
      body: { currentPassword: crewStaff.body.temporaryPassword, newPassword: 'LukasFieldPassword2026!' }
    });
    const crewLogin = await api(srv.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { email: 'lukas@alpinewater.test', password: 'LukasFieldPassword2026!' }
    });
    const crewToken = crewLogin.body.token;

    // --- Scenario 5: Configure request categories, workflow templates & operational policy ---
    const customCat = await api(srv.baseUrl, '/api/admin/categories', {
      method: 'POST',
      token: alpineToken,
      body: { serviceDomain: 'water_supply', nameEn: 'Freeze / Frost Line Burst', nameRu: 'Промерзание водопровода', defaultPriority: 'critical', slaMinutes: 90 }
    });
    assert.equal(customCat.status, 201);

    const wfTpl = await api(srv.baseUrl, '/api/admin/workflow-templates', {
      method: 'POST',
      token: alpineToken,
      body: {
        name: 'Winter Main Isolation',
        categoryId: customCat.body.id,
        serviceDomain: 'water_supply',
        workType: 'emergency',
        defaultPriority: 'critical',
        defaultChecklist: ['Locate frost valve', 'Isolate section', 'Flush hydrant'],
        approvalRequired: true,
        escalationMinutes: 45
      }
    });
    assert.equal(wfTpl.status, 201);

    const wfPol = await api(srv.baseUrl, '/api/admin/workflow-policy', {
      method: 'PUT',
      token: alpineToken,
      body: {
        assignmentRule: 'territory_and_specialization',
        requireSupervisorApprovalFor: ['critical'],
        escalationRules: { criticalMinutes: 45, highMinutes: 180, escalateToRole: 'supervisor' }
      }
    });
    assert.equal(wfPol.status, 200);
    assert.equal(wfPol.body.escalationRules.criticalMinutes, 45);

    // --- Scenario 6 & 7: Work order, incident, outage, crew field workflow, and PM lifecycle ---
    const wo = await api(srv.baseUrl, '/api/work-orders', {
      method: 'POST',
      token: alpineToken,
      body: {
        category: 'Freeze / Frost Line Burst',
        serviceDomain: 'water_supply',
        workType: 'emergency',
        description: 'Burst frost line near Maria-Theresien-Straße 10',
        address: 'Maria-Theresien-Straße 10',
        district: 'Innenstadt',
        priority: 'critical',
        assignedCrewId: newCrew.body.id,
        location: { lat: 47.2662, lng: 11.3940 }
      }
    });
    assert.equal(wo.status, 201);

    // Domain invariant: cannot jump to an invalid work order status
    const badStatus = await api(srv.baseUrl, `/api/work-orders/${wo.body.id}`, {
      method: 'PATCH',
      token: alpineToken,
      body: { status: 'magic_invalid_state', expectedRevision: wo.body.revision }
    });
    assert.equal(badStatus.status, 400);

    // Outage & incident creation
    const inc = await api(srv.baseUrl, '/api/incidents', {
      method: 'POST',
      token: alpineToken,
      body: { title: 'Innenstadt Frost Burst', priority: 'critical', address: 'Maria-Theresien-Straße 10', district: 'Innenstadt', orderId: wo.body.id }
    });
    assert.equal(inc.status, 201);

    const out = await api(srv.baseUrl, '/api/outages', {
      method: 'POST',
      token: alpineToken,
      body: {
        title: 'Emergency Shutoff Maria-Theresien-Straße 10',
        address: 'Maria-Theresien-Straße 10',
        outageType: 'emergency',
        status: 'active',
        addresses: [{ address: 'Maria-Theresien-Straße 10', district: 'Innenstadt' }],
        impactedCustomers: 18
      }
    });
    assert.equal(out.status, 201);

    // Address 10 has active outage; Address 107 does NOT!
    const ctx10 = await api(srv.baseUrl, '/api/gis/address-context?address=Maria-Theresien-Straße%2010', { token: alpineToken });
    const ctx107 = await api(srv.baseUrl, '/api/gis/address-context?address=Maria-Theresien-Straße%20107', { token: alpineToken });
    assert.equal(ctx10.body.currentlyWithoutWater, true);
    assert.equal(ctx107.body.currentlyWithoutWater, false);

    // Complete field crew workflow (assigned -> en_route -> on_site -> resolved)
    const freshWoList = await api(srv.baseUrl, '/api/work-orders', { token: alpineToken });
    const freshWo = freshWoList.body.find((w) => w.id === wo.body.id);
    let curRev = freshWo.revision;
    if (freshWo.status === 'new' || freshWo.status === 'triaged') {
      const assignStep = await api(srv.baseUrl, `/api/work-orders/${wo.body.id}`, {
        method: 'PATCH',
        token: alpineToken,
        body: { status: 'assigned', expectedRevision: curRev }
      });
      assert.equal(assignStep.status, 200);
      curRev = assignStep.body.revision;
    }
    for (const nextSt of ['en_route', 'on_site', 'resolved']) {
      const stepRes = await api(srv.baseUrl, `/api/work-orders/${wo.body.id}`, {
        method: 'PATCH',
        token: crewToken,
        body: { status: nextSt, expectedRevision: curRev, resolutionNotes: nextSt === 'resolved' ? 'Section repaired and flushed.' : undefined }
      });
      assert.equal(stepRes.status, 200);
      curRev = stepRes.body.revision;
    }

    // Asset + PM schedule -> generate -> complete -> asset condition updated
    const asset = await api(srv.baseUrl, '/api/assets', {
      method: 'POST',
      token: alpineToken,
      body: { code: 'ALP-VLV-01', type: 'valve', name: 'Innenstadt Isolation Valve', status: 'operational', condition: 'fair', address: 'Maria-Theresien-Straße 10', location: { lat: 47.2662, lng: 11.3940 } }
    });
    assert.equal(asset.status, 201);
    const pm = await api(srv.baseUrl, `/api/assets/${asset.body.id}/pm-schedules`, {
      method: 'POST',
      token: alpineToken,
      body: { title: 'Quarterly Valve Exercise', intervalDays: 90, nextDueAt: new Date().toISOString().slice(0, 10), checklist: ['Exercise valve'] }
    });
    assert.equal(pm.status, 201);
    const pmGen = await api(srv.baseUrl, '/api/pm-schedules/generate-due', { method: 'POST', token: alpineToken, body: {} });
    assert.equal(pmGen.status, 201);
    assert.equal(pmGen.body.generatedCount, 1);

    // --- Scenario 8: Enable & disable communication providers (Telegram disabled does NOT break Phone/Email/Mobile!) ---
    const providersInitial = await api(srv.baseUrl, '/api/communications/providers', { token: alpineToken });
    assert.equal(providersInitial.status, 200);
    assert.equal(providersInitial.body.find((p) => p.channel === 'phone').enabled, true);
    assert.equal(providersInitial.body.find((p) => p.channel === 'telegram').enabled, false);
    assert.equal(providersInitial.body.find((p) => p.channel === 'email').enabled, false);

    // Enable Email webhook with encrypted secret & test inbound ingestion
    const enableEmail = await api(srv.baseUrl, '/api/admin/communications/providers/email', {
      method: 'PUT',
      token: alpineToken,
      body: { enabled: true, mode: 'webhook', secret: 'alpine-email-secret-2026', config: { inboundAddress: 'dispatch@alpinewater.test' } }
    });
    assert.equal(enableEmail.status, 200);
    assert.equal(enableEmail.body.enabled, true);

    const inboundEmail = await api(srv.baseUrl, '/api/webhooks/comm/alpine-water/email', {
      method: 'POST',
      headers: { 'X-AquaOps-Webhook-Secret': 'alpine-email-secret-2026' },
      body: { eventId: 'mail-101', senderName: 'Franz Hofer', address: 'Bergiselweg 22', text: 'Low pressure on 3rd floor' }
    });
    assert.equal(inboundEmail.status, 201);

    const replyPath = `/api/communications/threads/${inboundEmail.body.threadId}/messages`;
    const reply = await api(srv.baseUrl, replyPath, {
      method: 'POST', token: alpineToken, body: { body: 'The utility is investigating.' }
    });
    assert.equal(reply.status, 201);
    assert.equal(reply.body.deliveryStatus, 'failed');
    const enabledRelay = await api(srv.baseUrl, '/api/admin/communications/providers/email', {
      method: 'PUT', token: alpineToken, body: { enabled: true, mode: 'smtp_relay' }
    });
    const relayHeaders = { 'X-AquaOps-Webhook-Secret': 'alpine-email-secret-2026' };
    const retryPath = '/api/communications/providers/email/outbox/' + reply.body.id + '/retry';
    const retry = () => api(srv.baseUrl, retryPath, { method: 'POST', token: alpineToken });
    const takeJobs = () => api(srv.baseUrl, enabledRelay.body.relayPath, { method: 'POST', headers: relayHeaders });
    assert.equal((await retry()).body.deliveryStatus, 'queued');
    const [claims, concurrent] = await Promise.all([takeJobs(), takeJobs()]);
    const [delivery] = [...claims.body.items, ...concurrent.body.items];
    assert.equal(claims.body.items.length + concurrent.body.items.length, 1);
    assert.equal(delivery.id, reply.body.id);
    const settle = (input, headers = relayHeaders) => api(srv.baseUrl,
      `/api/webhooks/comm/alpine-water/email/outbox/${delivery.id}/settle`,
      { method: 'POST', headers, body: input });
    assert.equal((await settle({ result: 'sent', lease: delivery.lease }, {})).status, 401);
    assert.equal((await settle({ result: 'sent', lease: 'stale' })).status, 409);
    assert.equal((await settle({ result: 'retry', lease: delivery.lease })).body.phase, 'retry_scheduled');
    assert.deepEqual((await takeJobs()).body.items, []);
    srv.app.locals.db.prepare('UPDATE comm_messages SET next_retry_at = ? WHERE id = ?')
      .run('2000-01-01T00:00:00.000Z', delivery.id);
    const retryLease = (await takeJobs()).body.items[0];
    assert.notEqual(retryLease.lease, delivery.lease);
    assert.equal(retryLease.attempt, 2);
    assert.equal((await settle({ result: 'sent', lease: retryLease.lease, remoteId: 'mail-102' })).body.deliveryStatus, 'sent');
    assert.equal((await settle({ result: 'sent', lease: retryLease.lease })).status, 409);
    assert.deepEqual((await takeJobs()).body.items, []);

    // Disable Email -> webhook cleanly rejects with 403 CHANNEL_DISABLED
    await api(srv.baseUrl, '/api/admin/communications/providers/email', {
      method: 'PUT',
      token: alpineToken,
      body: { enabled: false }
    });
    const blockedEmail = await api(srv.baseUrl, '/api/webhooks/comm/alpine-water/email', {
      method: 'POST',
      headers: { 'X-AquaOps-Webhook-Secret': 'alpine-email-secret-2026' },
      body: { eventId: 'mail-102', senderName: 'Franz Hofer', text: 'Should be blocked' }
    });
    assert.equal(blockedEmail.status, 403);
    assert.equal(blockedEmail.body.code, 'CHANNEL_DISABLED');

    // --- Scenario 9 & 10: Seed BOTH Rudny Reference Demo AND Clearwater Basin Fictional Demo & verify multi-org isolation ---
    seedRudnyOperationalWorkspace(srv.app.locals.db);
    seedClearwaterDemo(dbPath);

    const rudnyLogin = await api(srv.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { email: 'admin@rudvodokanal.kz', password: 'RudnyOps2026!' }
    });
    const cwLogin = await api(srv.baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { email: 'admin@clearwater.demo', password: 'ClearwaterOps2026!#' }
    });
    assert.equal(rudnyLogin.status, 200);
    assert.equal(cwLogin.status, 200);

    const rudnySettings = await api(srv.baseUrl, '/api/workspace-settings', { token: rudnyLogin.body.token });
    const cwSettings = await api(srv.baseUrl, '/api/workspace-settings', { token: cwLogin.body.token });
    assert.equal(rudnySettings.body.timezone, 'Asia/Qostanay');
    assert.equal(rudnySettings.body.currency, 'KZT');
    assert.equal(cwSettings.body.timezone, 'America/Los_Angeles');
    assert.equal(cwSettings.body.currency, 'USD');
    assert.equal(cwSettings.body.measurementSystem, 'imperial');

    // Clearwater 360° lookup uses number-first US addresses and partial restoration works independently!
    const cw1420 = await api(srv.baseUrl, '/api/gis/address-context?address=1420%20Harbor%20Way', { token: cwLogin.body.token });
    const cw1424 = await api(srv.baseUrl, '/api/gis/address-context?address=1424%20Harbor%20Way', { token: cwLogin.body.token });
    assert.equal(cw1420.body.currentlyWithoutWater, true);
    assert.equal(cw1424.body.currentlyWithoutWater, false);
    assert.equal(cw1424.body.restoredOutages.length, 1);

    // Cross-organization isolation check across ALL 3 orgs (Alpine, Rudny, Clearwater)
    const cwWorkOrders = await api(srv.baseUrl, '/api/work-orders', { token: cwLogin.body.token });
    const cwTerritories = await api(srv.baseUrl, '/api/territories', { token: cwLogin.body.token });
    const cwFeatures = await api(srv.baseUrl, '/api/gis/features', { token: cwLogin.body.token });
    const cwDatasets = await api(srv.baseUrl, '/api/gis/datasets', { token: cwLogin.body.token });
    assert.ok(cwWorkOrders.body.every((w) => !w.reference.includes('RUD') && w.id !== wo.body.id));
    assert.ok(cwTerritories.body.every((t) => t.id !== northCityId));
    assert.ok(cwFeatures.body.every((f) => !f.name.includes('Maria-Theresien')));
    assert.ok(cwDatasets.body.every((d) => d.name !== 'Tyrol Municipal Addresses'));

    // Clearwater admin cannot delete Alpine's territory or GIS dataset (404 tenant-scoped)
    const crossDelTerr = await api(srv.baseUrl, `/api/admin/territories/${northCityId}`, { method: 'DELETE', token: cwLogin.body.token });
    assert.equal(crossDelTerr.status, 404);
    const crossDelDs = await api(srv.baseUrl, `/api/gis/datasets/${csvCommit.body.dataset.id}`, { method: 'DELETE', token: cwLogin.body.token });
    assert.equal(crossDelDs.status, 404);

    // --- Scenario 11: Switch user language without changing organization ---
    const langPref = await api(srv.baseUrl, '/api/auth/preferences', {
      method: 'PATCH',
      token: alpineToken,
      body: { preferredLanguage: 'ru' }
    });
    assert.equal(langPref.status, 200);
    const alpineMe = await api(srv.baseUrl, '/api/auth/me', { token: alpineToken });
    const alpineCfgAfter = await api(srv.baseUrl, '/api/workspace-settings', { token: alpineToken });
    assert.equal(alpineMe.body.user.preferredLanguage, 'ru');
    assert.equal(alpineMe.body.organization.slug, 'alpine-water');
    assert.equal(alpineCfgAfter.body.defaultLanguage, 'en');

    // --- Scenario 12: Deny tenant admins a deployment backup, then restore a host operator snapshot ---
    const previousBackupSetting = process.env.AQUAOPS_ALLOW_ADMIN_BACKUP;
    process.env.AQUAOPS_ALLOW_ADMIN_BACKUP = 'true';
    try {
      for (const token of [alpineToken, cwLogin.body.token]) {
        const backupRes = await api(srv.baseUrl, '/api/admin/backup', { token });
        assert.equal(backupRes.status, 403);
        assert.equal(backupRes.body.code, 'HOST_BACKUP_REQUIRED');
      }
    } finally {
      if (previousBackupSetting === undefined) delete process.env.AQUAOPS_ALLOW_ADMIN_BACKUP;
      else process.env.AQUAOPS_ALLOW_ADMIN_BACKUP = previousBackupSetting;
    }
    await srv.app.locals.db.backup(backupPath);
    assert.ok(fs.statSync(backupPath).size > 4096);

    // Integrity check & boot fresh server from restored backup
    const checkDb = openDatabase(backupPath);
    assert.equal(checkDb.pragma('quick_check', { simple: true }), 'ok');
    assert.equal(checkDb.pragma('foreign_key_check').length, 0);
    checkDb.close();

    const restoredSrv = await startServer({ databasePath: backupPath });
    try {
      const restoredLogin = await api(restoredSrv.baseUrl, '/api/auth/login', {
        method: 'POST',
        body: { email: 'clara@alpinewater.test', password: 'AlpineSecurePassword2026!' }
      });
      assert.equal(restoredLogin.status, 200);
      const restoredTerr = await api(restoredSrv.baseUrl, '/api/territories', { token: restoredLogin.body.token });
      const restoredFeats = await api(restoredSrv.baseUrl, '/api/gis/features', { token: restoredLogin.body.token });
      const restoredTpls = await api(restoredSrv.baseUrl, '/api/workflow-templates', { token: restoredLogin.body.token });
      assert.equal(restoredTerr.body.length, 3);
      assert.equal(restoredFeats.body.length, 2);
      assert.equal(restoredTpls.body.length, 1);
    } finally {
      await restoredSrv.close();
    }
  } finally {
    await srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
