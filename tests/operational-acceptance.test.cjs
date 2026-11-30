const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createApp } = require('../server/app');
const { seedRudnyOperationalWorkspace } = require('../server/scripts/seed-rudny-demo');
const { canonicalAddressKey } = require('../server/gis/address-match');

const SAMPLE_PNG = Buffer.from([
  0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
  0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  0xDE, 0x00, 0x00, 0x00, 0x0C, 0x49, 0x44, 0x41,
  0x54, 0x08, 0xD7, 0x63, 0xF8, 0xCF, 0xC0, 0x00,
  0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xDD, 0x8D,
  0xB0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4E,
  0x44, 0xAE, 0x42, 0x60, 0x82
]);

async function withServer(fn, appOptions = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aquaops-accept-'));
  const dbPath = path.join(dir, 'test.sqlite');
  const app = createApp({
    databasePath: dbPath,
    disableAutonomousPolling: true,
    disableAutonomousPmScheduler: true,
    allowLocalWebhookUrl: true,
    ...appOptions
  });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn({ baseUrl, app, db: app.locals.db });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await app.locals.closeDatabase();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function reqJson(baseUrl, pathname, opts = {}) {
  const res = await fetch(`${baseUrl}${pathname}`, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) }
  });
  const text = await res.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { status: res.status, body, headers: res.headers };
}

async function login(baseUrl, email, password = 'RudnyOps2026!') {
  const res = await reqJson(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password })
  });
  assert.equal(res.status, 200, `Login failed for ${email}: ${JSON.stringify(res.body)}`);
  return {
    token: res.body.token,
    user: res.body.user,
    headers: { Authorization: `Bearer ${res.body.token}` }
  };
}

test('GIS address context uses exact building IDs and uncapped live outages ahead of history', async () => {
  await withServer(async ({ db, baseUrl }) => {
    seedRudnyOperationalWorkspace(db);
    const login = await reqJson(baseUrl, '/api/auth/login', {
      method: 'POST', body: JSON.stringify({ email: 'dispatcher@rudvodokanal.kz', password: 'RudnyOps2026!' })
    });
    assert.equal(login.status, 200);
    const user = login.body.user;
    const headers = { Authorization: `Bearer ${login.body.token}` };
    const address = '91 Example Street';
    const canonical = canonicalAddressKey(address);
    const addCatalog = db.prepare(`
      INSERT INTO gis_addresses (organization_id, address, district, address_key, district_key, lat, lng, canonical_key, external_id)
      VALUES (?, ?, ?, '91 example street', ?, 50, ?, ?, ?)
    `);
    addCatalog.run(user.organizationId, address, 'North', 'north', 60, canonical, 'north-91');
    addCatalog.run(user.organizationId, address, 'South', 'south', 61, canonical, 'south-91');
    const row = db.prepare("SELECT rowid AS id FROM gis_addresses WHERE external_id = 'north-91'").get();
    const insert = db.prepare(`
      INSERT INTO outages (id, organization_id, address, canonical_address_key, gis_address_id, title, status,
        start_at, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const addBuilding = db.prepare(`
      INSERT INTO outage_addresses (outage_id, address, address_key, canonical_address_key, gis_address_id, district, restored_at)
      VALUES (?, ?, '91 example street', ?, ?, ?, ?)
    `);
    const write = (id, gisId, status, time) => insert.run(
      id, user.organizationId, address, canonical, gisId, id, status, time, user.id, time, time
    );
    const old = '2020-01-01T00:00:00.000Z';
    const recent = '2025-01-01T00:00:00.000Z';
    write('active-direct', `gis:${row.id}`, 'active', old);
    write('active-linked', '', 'active', old);
    addBuilding.run('active-linked', address, canonical, 'north-91', 'North', null);
    write('restored-linked', '', 'active', old);
    addBuilding.run('restored-linked', address, canonical, 'north-91', 'North', recent);
    write('other-id', 'south-91', 'active', recent);
    write('other-listed', '', 'active', recent);
    addBuilding.run('other-listed', address, canonical, 'south-91', 'North', null);
    write('legacy-listed', '', 'active', recent);
    addBuilding.run('legacy-listed', address, canonical, '', 'North', null);
    for (let i = 0; i < 55; i++) {
      write(`history-direct-${i}`, 'north-91', 'resolved', recent);
      write(`history-listed-${i}`, '', 'resolved', recent);
      addBuilding.run(`history-listed-${i}`, address, canonical, 'north-91', 'North', recent);
    }

    const query = new URLSearchParams({ gisAddressId: 'north-91', address: 'Conflicting caller text', district: 'South' });
    const context = await reqJson(baseUrl, `/api/gis/address-context?${query}`, { headers });
    assert.equal(context.status, 200);
    assert.equal(context.body.catalogAddress.canonicalId, 'north-91');
    assert.equal(context.body.currentlyWithoutWater, true);
    assert.deepEqual(context.body.activeOutages.map((item) => item.id).sort(), ['active-direct', 'active-linked', 'legacy-listed']);
    assert.deepEqual(context.body.restoredOutages.map((item) => item.id), ['restored-linked']);
    assert.equal((await reqJson(baseUrl, '/api/gis/address-context?gisAddressId=missing', { headers })).status, 404);
  });
});

test('Section 1 & Scenarios 1,3,4,5,9: Canonical GIS matching (10 vs 107), ambiguity, partial restoration, and large-scale indexed history', async () => {
  await withServer(async ({ baseUrl, db }) => {
    seedRudnyOperationalWorkspace(db);
    const disp = await login(baseUrl, 'dispatcher@rudvodokanal.kz');

    // 1. Verify Rudny districts expose rudny-address-catalog groups and boundary provenance
    const districtsRes = await reqJson(baseUrl, '/api/gis/districts', { headers: disp.headers });
    assert.equal(districtsRes.status, 200);
    const groups = new Set(districtsRes.body.map((d) => d.districtGroup));
    assert.ok(groups.has('Микрорайоны'));
    assert.ok(groups.has('Кварталы'));
    assert.ok(districtsRes.body.some((d) => d.boundaryType === 'polygon_boundary'));

    // 2. Verify house 10 NEVER confuses with house 107!
    const ctx10 = await reqJson(baseUrl, `/api/gis/address-context?address=${encodeURIComponent('Ленина 10')}`, { headers: disp.headers });
    assert.equal(ctx10.status, 200);
    assert.equal(ctx10.body.matchType, 'exact_building');
    assert.equal(ctx10.body.catalogAddress.houseNumber, '10');
    assert.equal(ctx10.body.currentlyWithoutWater, false);
    assert.equal(ctx10.body.activeOutages.length, 0);
    assert.equal(ctx10.body.activeWorkOrders.length, 0);
    assert.equal(ctx10.body.serviceAccounts.length, 0);

    // 3. Verify partial restoration semantics: ул. Ленина, 105 WAS ALREADY RESTORED while 107 is still out!
    const ctx105 = await reqJson(baseUrl, `/api/gis/address-context?address=${encodeURIComponent('улица Ленина, 105')}`, { headers: disp.headers });
    assert.equal(ctx105.status, 200);
    assert.equal(ctx105.body.currentlyWithoutWater, false, 'Restored building must NOT be reported as currently without water');
    assert.equal(ctx105.body.activeOutages.length, 0);
    assert.equal(ctx105.body.restoredOutages.length, 1);
    assert.equal(ctx105.body.restoredOutages[0].buildingRestored, true);

    // Meanwhile 107 IS still without water!
    const ctx107 = await reqJson(baseUrl, `/api/gis/address-context?address=${encodeURIComponent('Ленина 107')}`, { headers: disp.headers });
    assert.equal(ctx107.status, 200);
    assert.equal(ctx107.body.currentlyWithoutWater, true);
    assert.equal(ctx107.body.activeOutages.length, 1);
    assert.equal(ctx107.body.activeOutages[0].matchScope, 'exact_building');

    // Scenario 1: Telephone report about existing outage -> log enquiry without creating duplicate WO
    const beforeWos = (await reqJson(baseUrl, '/api/work-orders', { headers: disp.headers })).body.length;
    const enq = await reqJson(baseUrl, `/api/outages/${ctx107.body.activeOutages[0].id}/enquiries`, {
      method: 'POST',
      headers: disp.headers,
      body: JSON.stringify({ source: 'phone', callerName: 'Иван Петров', address: 'улица Ленина, 107', note: 'Позвонил по телефону, уточнил ETA' })
    });
    assert.equal(enq.status, 201);
    const afterWos = (await reqJson(baseUrl, '/api/work-orders', { headers: disp.headers })).body.length;
    assert.equal(afterWos, beforeWos, 'Outage enquiry must not create duplicate work order');

    // 4. Verify homonymous Rudny address disambiguation ("улица 50 лет Октября, 31" exists in 15-й и 11-й мкр.)
    const ambig = await reqJson(baseUrl, `/api/gis/address-context?address=${encodeURIComponent('50 лет Октября 31')}`, { headers: disp.headers });
    assert.equal(ambig.status, 200);
    assert.equal(ambig.body.ambiguous, true);
    assert.equal(ambig.body.matchType, 'ambiguous');
    assert.ok(ambig.body.ambiguousMatches.length >= 2);
    const chosen = ambig.body.ambiguousMatches[0];
    const disambig = await reqJson(
      baseUrl,
      `/api/gis/address-context?address=${encodeURIComponent(chosen.address)}&gisAddressId=${encodeURIComponent(chosen.canonicalId)}`,
      { headers: disp.headers }
    );
    assert.equal(disambig.status, 200);
    assert.equal(disambig.body.ambiguous, false);
    assert.equal(disambig.body.matchType, 'exact_building');
    assert.equal(disambig.body.district, chosen.district);

    // 5. Scenarios 3, 4, 5: Multi-building emergency incident + 2 crews + partial restoration of second building
    const incRes = await reqJson(baseUrl, '/api/incidents', {
      method: 'POST',
      headers: disp.headers,
      body: JSON.stringify({
        title: 'Авария ввода 12-й мкр. Парковая 46–50',
        category: 'Water Main Break',
        priority: 'critical',
        address: 'Парковая улица, 48',
        district: '12-й микрорайон'
      })
    });
    assert.equal(incRes.status, 201);
    const incId = incRes.body.id;
    let incRev = incRes.body.revision;

    const woA = await reqJson(baseUrl, '/api/work-orders', {
      method: 'POST',
      headers: disp.headers,
      body: JSON.stringify({ category: 'Water Main Break', description: 'Раскопка ввода Парковая 48', address: 'Парковая улица, 48', priority: 'critical', assignedCrewId: 'crew-avrs-1' })
    });
    const woB = await reqJson(baseUrl, '/api/work-orders', {
      method: 'POST',
      headers: disp.headers,
      body: JSON.stringify({ category: 'Valve / Hydrant Defect', description: 'Перекрытие задвижки Парковая 46', address: 'Парковая улица, 46', priority: 'high', assignedCrewId: 'crew-valve-3' })
    });
    assert.equal(woA.status, 201);
    assert.equal(woB.status, 201);

    incRev = (await reqJson(baseUrl, `/api/incidents/${incId}`, { method: 'POST', headers: disp.headers, body: JSON.stringify({ action: 'link', orderId: woA.body.id, revision: incRev }) })).body.revision;
    incRev = (await reqJson(baseUrl, `/api/incidents/${incId}`, { method: 'POST', headers: disp.headers, body: JSON.stringify({ action: 'link', orderId: woB.body.id, revision: incRev }) })).body.revision;

    const incOut = await reqJson(baseUrl, `/api/incidents/${incId}`, {
      method: 'POST',
      headers: disp.headers,
      body: JSON.stringify({
        action: 'outage',
        revision: incRev,
        title: 'Отключение Парковая 46–50',
        addresses: ['Парковая улица, 46', 'Парковая улица, 48', 'Парковая улица, 50'],
        estimatedRestoreAt: new Date(Date.now() + 7200_000).toISOString()
      })
    });
    assert.equal(incOut.status, 200);
    incRev = incOut.body.revision;
    const addr46 = incOut.body.outages[0].addresses.find((a) => a.address.includes('46'));
    assert.ok(addr46);
    const restored46 = await reqJson(baseUrl, `/api/incidents/${incId}`, {
      method: 'POST',
      headers: disp.headers,
      body: JSON.stringify({ action: 'restore', addressId: addr46.id, revision: incRev })
    });
    assert.equal(restored46.status, 200);
    assert.equal(restored46.body.outages[0].restorationProgress.partial, true);

    const ctx46 = await reqJson(baseUrl, `/api/gis/address-context?address=${encodeURIComponent('Парковая улица, 46')}`, { headers: disp.headers });
    assert.equal(ctx46.body.currentlyWithoutWater, false);
    assert.equal(ctx46.body.restoredOutages.length, 1);

    // 6. Scenario 9: Large dataset benchmark (2,500 WOs, 1,200 accounts, 400 assets, 150 outages)
    const orgId = disp.user.organizationId;
    const oldTime = '2024-01-15T08:00:00.000Z';
    const seedLarge = db.transaction(() => {
      const insWo = db.prepare(`
        INSERT INTO work_orders (
          id, reference, service_domain, category, work_type, description, address, canonical_address_key, district,
          priority, status, source, latitude, longitude, created_by, created_at, updated_at, resolved_at, organization_id
        ) VALUES (?, ?, 'water_supply', 'Leak', 'routine', ?, ?, ?, '1-й микрорайон', 'normal', 'closed', 'phone', 52.968, 63.133, ?, ?, ?, ?, ?)
      `);
      // Insert an OLD historical work order at ул. Ленина, 107 BEFORE 2,500 newer orders!
      insWo.run(
        'wo-old-lenina-107', 'WO-HIST-2024-0001', 'Историческая замена ввода в 2024 году',
        'улица Ленина, 107', canonicalAddressKey('улица Ленина, 107'), disp.user.id, oldTime, oldTime, oldTime, orgId
      );
      for (let i = 0; i < 2500; i += 1) {
        const ts = new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString();
        const addr = `улица Гагарина, ${(i % 90) + 1}`;
        insWo.run(randomUUID(), `WO-BULK-${i}`, 'Bulk operational test record', addr, canonicalAddressKey(addr), disp.user.id, ts, ts, ts, orgId);
      }
      const insSa = db.prepare(`
        INSERT INTO service_accounts (
          id, organization_id, account_number, customer_name, customer_type, status, service_address, canonical_address_key,
          district, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, 'household', 'active', ?, ?, '2-й микрорайон', ?, ?, ?)
      `);
      for (let i = 0; i < 1200; i += 1) {
        const addr = `улица Топоркова, ${(i % 80) + 1}`;
        insSa.run(randomUUID(), orgId, `BULK-ACC-${i}`, `Subscriber ${i}`, addr, canonicalAddressKey(addr), disp.user.id, oldTime, oldTime);
      }
      // Put one target account at the very end of the 1,200 rows at ул. Ленина, 107
      insSa.run(randomUUID(), orgId, 'RUD-LAST-107', 'Абонент 1201', 'улица Ленина, 107', canonicalAddressKey('улица Ленина, 107'), disp.user.id, oldTime, oldTime);
    });
    seedLarge.immediate();

    const t0 = Date.now();
    const scaleCtx = await reqJson(baseUrl, `/api/gis/address-context?address=${encodeURIComponent('Ленина 107')}`, { headers: disp.headers });
    const elapsedMs = Date.now() - t0;
    assert.equal(scaleCtx.status, 200);
    assert.ok(scaleCtx.body.historical.workOrders.some((w) => w.reference === 'WO-HIST-2024-0001'), 'Must find oldest historical WO past 2,500 newer rows');
    assert.ok(scaleCtx.body.serviceAccounts.some((a) => a.accountNumber === 'RUD-LAST-107'), 'Must find service account past 1,200 rows');
    assert.ok(elapsedMs < 500, `Indexed 360° address query should be fast, took ${elapsedMs}ms`);
  });
});

test('Section 2 & Scenario 2: Telegram operational service simulator (encryption, mutual exclusion, 429 backoff, attachments, mobile bridge)', async () => {
  const apiCalls = [];
  let sendAttempts = 0;
  let pendingUpdates = [
    {
      update_id: 9001,
      message: {
        message_id: 501,
        date: Math.floor(Date.now() / 1000),
        chat: { id: 77712345, type: 'private', first_name: 'Ерлан', last_name: 'Каримов', username: 'erlan_rudny' },
        caption: 'Прорыв трубы возле ул. Ленина, 107 — прикладываю фото',
        photo: [{ file_id: 'tg-photo-file-9001', width: 640, height: 480 }]
      }
    }
  ];

  const telegramApi = async (_token, method, body) => {
    apiCalls.push({ method, body });
    if (method === 'getMe') return { id: 998877, username: 'rudny_test_bot' };
    if (method === 'deleteWebhook') return true;
    if (method === 'setWebhook') return true;
    if (method === 'getUpdates') {
      const offset = Number(body.offset || 0);
      return pendingUpdates.filter((u) => u.update_id >= offset);
    }
    if (method === 'getFile') return { file_path: 'photos/leak.png' };
    if (method === 'sendMessage') {
      sendAttempts += 1;
      if (sendAttempts === 1) {
        const err = new Error('Too Many Requests: retry after 1');
        err.status = 429;
        err.retryAfter = 1;
        throw err;
      }
      return { message_id: 8800 + sendAttempts };
    }
    return {};
  };

  await withServer(async ({ baseUrl, db, app }) => {
    seedRudnyOperationalWorkspace(db);
    const admin = await login(baseUrl, 'admin@rudvodokanal.kz');
    const resident = await login(baseUrl, 'resident@rudny.kz');

    // 1. Configure polling mode -> encrypts token at rest + calls deleteWebhook for mutual exclusion
    const botToken = '123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZ_012345';
    const cfgRes = await reqJson(baseUrl, '/api/admin/integrations/telegram', {
      method: 'PUT',
      headers: admin.headers,
      body: JSON.stringify({ mode: 'polling', botToken, pollIntervalMs: 3000 })
    });
    assert.equal(cfgRes.status, 200);
    assert.equal(cfgRes.body.tokenEncrypted, true);
    assert.equal(cfgRes.body.botUsername, 'rudny_test_bot');
    assert.ok(apiCalls.some((c) => c.method === 'deleteWebhook'));
    const rawRow = db.prepare('SELECT bot_token, bot_token_enc FROM telegram_configs WHERE organization_id = ?').get(admin.user.organizationId);
    assert.equal(rawRow.bot_token, '', 'Plaintext bot_token column must remain empty');
    assert.ok(rawRow.bot_token_enc.startsWith('v1:'), 'Token must be AES-256-GCM encrypted at rest');

    // 2. Poll ingests message + downloads & validates photo attachment; second poll deduplicates
    const poll1 = await reqJson(baseUrl, '/api/integrations/telegram/poll', { method: 'POST', headers: admin.headers });
    assert.equal(poll1.status, 200);
    assert.equal(poll1.body.inbound.ingested, 1);
    const poll2 = await reqJson(baseUrl, '/api/integrations/telegram/poll', { method: 'POST', headers: admin.headers });
    assert.equal(poll2.status, 200);
    assert.equal(poll2.body.inbound.ingested, 0);

    // Inspect ingested thread & view downloaded attachment
    const threadsRes = await reqJson(baseUrl, '/api/communications/threads?channel=telegram', { headers: admin.headers });
    const erlanThread = threadsRes.body.threads.find((t) => t.externalChatId === '77712345');
    assert.ok(erlanThread);
    const msgsRes = await reqJson(baseUrl, `/api/communications/threads/${erlanThread.id}/messages`, { headers: admin.headers });
    assert.equal(msgsRes.body[0].attachments.length, 1);
    assert.equal(msgsRes.body[0].attachments[0].downloadStatus, 'ready');
    const attFetch = await fetch(`${baseUrl}${msgsRes.body[0].attachments[0].contentUrl}`, { headers: admin.headers });
    assert.equal(attFetch.status, 200);
    assert.equal(attFetch.headers.get('content-type'), 'image/png');

    // 3. Staff reply hits simulated Telegram 429 -> schedules durable retry, then succeeds on flush!
    const replyRes = await reqJson(baseUrl, `/api/communications/threads/${erlanThread.id}/messages`, {
      method: 'POST',
      headers: admin.headers,
      body: JSON.stringify({ body: 'Бригада АВР-1 выехала на ул. Ленина 107, ориентировочно до 20:00.', visibility: 'external' })
    });
    assert.equal(replyRes.status, 201);
    assert.equal(replyRes.body.deliveryStatus, 'queued');
    assert.equal(replyRes.body.deliveryPhase, 'retry_scheduled');
    assert.equal(replyRes.body.attemptCount, 1);
    assert.ok(replyRes.body.nextRetryAt);

    // Concurrent flush test: run two flushes simultaneously -> must send ONCE, not twice!
    const [f1, f2] = await Promise.all([
      app.locals.telegramService.flushOutboxForOrganization(admin.user.organizationId, { ignoreBackoff: true }),
      app.locals.telegramService.flushOutboxForOrganization(admin.user.organizationId, { ignoreBackoff: true })
    ]);
    assert.equal((f1.dispatched || 0) + (f2.dispatched || 0), 1, 'Concurrent outbox flushes must not double-send');
    const msgsAfter = await reqJson(baseUrl, `/api/communications/threads/${erlanThread.id}/messages`, { headers: admin.headers });
    const sentMsg = msgsAfter.body.find((m) => m.id === replyRes.body.id);
    assert.equal(sentMsg.deliveryStatus, 'sent');
    assert.equal(sentMsg.deliveryPhase, 'sent_at_least_once');
    assert.ok(sentMsg.externalMessageId);

    // 4. Switch to webhook mode -> sets webhook and blocks polling with 409 WEBHOOK_POLLING_CONFLICT
    const whCfg = await reqJson(baseUrl, '/api/admin/integrations/telegram', {
      method: 'PUT',
      headers: admin.headers,
      body: JSON.stringify({
        mode: 'webhook',
        webhookUrl: 'https://ops.rudny.example.kz/api/integrations/telegram/webhook/demo-water',
        webhookSecret: 'super-secret-webhook-token-2026'
      })
    });
    assert.equal(whCfg.status, 200);
    assert.ok(apiCalls.some((c) => c.method === 'setWebhook'));
    const blockedPoll = await reqJson(baseUrl, '/api/integrations/telegram/poll', { method: 'POST', headers: admin.headers });
    assert.equal(blockedPoll.status, 409);
    assert.equal(blockedPoll.body.code, 'WEBHOOK_POLLING_CONFLICT');

    // 5. Unified mobile resident conversation bridge (support_threads <-> Communication Center)
    const supThread = await reqJson(baseUrl, '/api/support/threads', { method: 'POST', headers: resident.headers, body: '{}' });
    assert.ok([200, 201].includes(supThread.status));
    const resMsg = await reqJson(baseUrl, `/api/support/threads/${supThread.body.id}/messages`, {
      method: 'POST',
      headers: resident.headers,
      body: JSON.stringify({ body: 'Здравствуйте из мобильного приложения! Когда включат воду на Ленина 107?' })
    });
    assert.equal(resMsg.status, 201);

    const mobileThreads = await reqJson(baseUrl, '/api/communications/threads?channel=mobile', { headers: admin.headers });
    const bridged = mobileThreads.body.threads.find((t) => t.supportThreadId === supThread.body.id);
    assert.ok(bridged, 'Mobile resident support thread must appear in unified Communication Center');

    const staffMobileReply = await reqJson(baseUrl, `/api/communications/threads/${bridged.id}/messages`, {
      method: 'POST',
      headers: admin.headers,
      body: JSON.stringify({ body: 'Отвечаем из Центра связи: вода появится к 20:00.', visibility: 'external' })
    });
    assert.equal(staffMobileReply.status, 201);
    assert.equal(staffMobileReply.body.deliveryPhase, 'delivered_in_app');

    // Resident verifies they actually received staff reply inside mobile support API!
    const residentSees = await reqJson(baseUrl, `/api/support/threads/${supThread.body.id}/messages`, { headers: resident.headers });
    assert.ok(residentSees.body.some((m) => m.body.includes('Отвечаем из Центра связи')));
  }, {
    telegramApi,
    telegramFileFetcher: async () => SAMPLE_PNG
  });
});

test('Section 3 & Scenario 7: Shift read-only GET, timezone, authorization, duplicate/self-ack guards, and stale handover protection', async () => {
  await withServer(async ({ baseUrl, db }) => {
    seedRudnyOperationalWorkspace(db);
    const disp = await login(baseUrl, 'dispatcher@rudvodokanal.kz');
    const sup = await login(baseUrl, 'supervisor@rudvodokanal.kz');
    const crew = await login(baseUrl, 'crew1@rudvodokanal.kz');
    const resident = await login(baseUrl, 'resident@rudny.kz');

    // Clear seeded shifts to verify GET /api/shifts/current is strictly READ-ONLY
    db.exec('DELETE FROM shift_handovers; DELETE FROM shifts;');

    // Unauthorized roles rejected with 403
    assert.equal((await reqJson(baseUrl, '/api/shifts/current', { headers: crew.headers })).status, 403);
    assert.equal((await reqJson(baseUrl, '/api/shifts/current', { headers: resident.headers })).status, 403);

    // Read-only GET must NOT create a shift!
    const beforeGet = await reqJson(baseUrl, '/api/shifts/current', { headers: disp.headers });
    assert.equal(beforeGet.status, 200);
    assert.equal(beforeGet.body.shift, null);
    assert.equal(beforeGet.body.canStartShift, true);
    assert.equal(beforeGet.body.timezone, 'Asia/Qostanay');
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM shifts').get().c, 0);
    assert.ok(beforeGet.body.snapshot.counts.duePmSchedules >= 2);
    assert.ok(beforeGet.body.snapshot.counts.scheduledOutages >= 1);

    // Handover without active shift -> 409
    const noShiftHo = await reqJson(baseUrl, '/api/shifts/handover', {
      method: 'POST',
      headers: disp.headers,
      body: JSON.stringify({ outgoingNotes: 'Cannot hand over non-existent shift' })
    });
    assert.equal(noShiftHo.status, 409);

    // Start shift explicitly
    const s1 = await reqJson(baseUrl, '/api/shifts/start', {
      method: 'POST',
      headers: disp.headers,
      body: JSON.stringify({ shiftName: 'Дневная смена 1' })
    });
    assert.equal(s1.status, 201);
    assert.equal(s1.body.timezone, 'Asia/Qostanay');

    // Submit handover designating supervisor as incoming
    const ho1 = await reqJson(baseUrl, '/api/shifts/handover', {
      method: 'POST',
      headers: disp.headers,
      body: JSON.stringify({
        shiftId: s1.body.id,
        expectedRevision: s1.body.revision,
        expectedIncomingUserId: sup.user.id,
        outgoingNotes: 'Передаем порыв Ленина 107 и плановую задвижку Парковая 48.'
      })
    });
    assert.equal(ho1.status, 201);

    // Duplicate handover on same shift -> 409
    const hoDup = await reqJson(baseUrl, '/api/shifts/handover', {
      method: 'POST',
      headers: disp.headers,
      body: JSON.stringify({ outgoingNotes: 'Duplicate submission' })
    });
    assert.equal(hoDup.status, 409);

    // Outgoing dispatcher cannot self-acknowledge -> 403
    const selfAck = await reqJson(baseUrl, `/api/shifts/handovers/${ho1.body.id}/acknowledge`, {
      method: 'POST',
      headers: disp.headers,
      body: JSON.stringify({})
    });
    assert.equal(selfAck.status, 403);
    assert.equal(selfAck.body.code, 'SELF_ACKNOWLEDGE_FORBIDDEN');

    // Stale handover test: start a newer shift directly -> ho1 becomes superseded and CANNOT close the newer shift!
    const s2 = await reqJson(baseUrl, '/api/shifts/start', {
      method: 'POST',
      headers: sup.headers,
      body: JSON.stringify({ shiftName: 'Новая экстренная смена', forceCloseCurrent: true })
    });
    assert.equal(s2.status, 201);
    const staleAck = await reqJson(baseUrl, `/api/shifts/handovers/${ho1.body.id}/acknowledge`, {
      method: 'POST',
      headers: sup.headers,
      body: JSON.stringify({})
    });
    assert.equal(staleAck.status, 409);
    assert.equal(staleAck.body.code, 'STALE_HANDOVER');
    // Confirm s2 is STILL active!
    const activeAfterStale = await reqJson(baseUrl, '/api/shifts/current', { headers: sup.headers });
    assert.equal(activeAfterStale.body.shift.id, s2.body.id);

    // Normal clean handover from supervisor -> dispatcher
    const ho2 = await reqJson(baseUrl, '/api/shifts/handover', {
      method: 'POST',
      headers: sup.headers,
      body: JSON.stringify({
        shiftId: s2.body.id,
        expectedRevision: s2.body.revision,
        expectedIncomingUserId: disp.user.id,
        outgoingNotes: 'Смена передана штатно, все активные задачи в срезе.'
      })
    });
    assert.equal(ho2.status, 201);
    const cleanAck = await reqJson(baseUrl, `/api/shifts/handovers/${ho2.body.id}/acknowledge`, {
      method: 'POST',
      headers: disp.headers,
      body: JSON.stringify({ nextShiftName: 'Ночная смена АДС' })
    });
    assert.equal(cleanAck.status, 200);
    assert.equal(cleanAck.body.status, 'acknowledged');
    assert.equal(cleanAck.body.incomingUserId, disp.user.id);
  });
});

test('Section 4 & Scenarios 6, 10: PM lifecycle (missed cycles, duplicate prevention, asset condition update, corrective follow-up, analytics RU export)', async () => {
  await withServer(async ({ baseUrl, db }) => {
    seedRudnyOperationalWorkspace(db);
    const sup = await login(baseUrl, 'supervisor@rudvodokanal.kz');
    const crew = await login(baseUrl, 'crew1@rudvodokanal.kz');

    // Crew cannot mutate PM schedules
    const crewCreate = await reqJson(baseUrl, '/api/assets/ast-rudny-kns-04/pm-schedules', {
      method: 'POST',
      headers: crew.headers,
      body: JSON.stringify({ title: 'Unauthorized schedule', intervalDays: 30 })
    });
    assert.equal(crewCreate.status, 403);

    // Create PM schedule with planned date 70 days ago & interval 30d (so 2 cycles were missed!)
    const pastDate = new Date(Date.now() - 70 * 86_400_000).toISOString().slice(0, 10);
    const sched = await reqJson(baseUrl, '/api/assets/ast-rudny-kns-04/pm-schedules', {
      method: 'POST',
      headers: sup.headers,
      body: JSON.stringify({
        title: 'Ежемесячная вибродиагностика насосов КНС-4',
        workType: 'inspection',
        intervalDays: 30,
        cadenceMode: 'from_completion',
        nextDueAt: pastDate,
        assignedCrewId: 'crew-pump-4',
        checklist: ['Замерить вибрацию подшипников', 'Проверить сальники']
      })
    });
    assert.equal(sched.status, 201);

    // Generate due PM -> records missed intervals + creates 1 inspection WO
    const gen1 = await reqJson(baseUrl, '/api/pm-schedules/generate-due', {
      method: 'POST',
      headers: sup.headers,
      body: JSON.stringify({ scheduleId: sched.body.id })
    });
    assert.equal(gen1.status, 201);
    assert.equal(gen1.body.generatedCount, 1);
    assert.ok(gen1.body.missedRecorded >= 1, 'Missed schedule intervals must be explicitly recorded');
    const pmWoId = gen1.body.generated[0].workOrderId;

    // Duplicate prevention: running generate-due again while PM WO is open must NOT create a duplicate!
    const gen2 = await reqJson(baseUrl, '/api/pm-schedules/generate-due', {
      method: 'POST',
      headers: sup.headers,
      body: JSON.stringify({ scheduleId: sched.body.id })
    });
    assert.equal(gen2.status, 201);
    assert.equal(gen2.body.generatedCount, 0);
    assert.equal(gen2.body.skippedDuplicates.length, 1);

    // Complete PM inspection finding defect -> updates asset condition to 'poor' + triggers corrective follow-up!
    const pmWo = (await reqJson(baseUrl, '/api/work-orders', { headers: sup.headers })).body.find((w) => w.id === pmWoId);
    const completed = await reqJson(baseUrl, `/api/work-orders/${pmWoId}`, {
      method: 'PATCH',
      headers: sup.headers,
      body: JSON.stringify({
        expectedRevision: pmWo.revision,
        status: 'resolved',
        fieldObservations: 'Обнаружен люфт подшипника насоса №2, требуется замена.',
        resolutionNotes: 'Осмотр завершён, рекомендован корректирующий ремонт.',
        followUpRequired: true,
        followUpNotes: 'Замена подшипника 6312 на насосе №2 КНС-4',
        completedAssetCondition: 'poor'
      })
    });
    assert.equal(completed.status, 200);

    // Verify asset condition updated & history recorded!
    const assetHist = await reqJson(baseUrl, '/api/assets/ast-rudny-kns-04/history', { headers: sup.headers });
    assert.equal(assetHist.body.asset.condition, 'poor');
    assert.ok(assetHist.body.events.some((e) => e.summary.includes(pmWo.reference)));
    assert.ok(assetHist.body.pmOccurrences.some((o) => o.status === 'completed' && o.actual_completed_at));
    assert.ok(assetHist.body.pmOccurrences.some((o) => o.status === 'missed'));

    // Create corrective maintenance follow-up WO
    const corrective = await reqJson(baseUrl, `/api/work-orders/${pmWoId}/follow-up`, {
      method: 'POST',
      headers: sup.headers,
      body: JSON.stringify({
        description: 'Корректирующий ремонт: замена подшипника насоса №2 КНС-4',
        priority: 'high',
        assignedCrewId: 'crew-pump-4'
      })
    });
    assert.equal(corrective.status, 201);
    assert.equal(corrective.body.assetId, 'ast-rudny-kns-04');

    // Pause, reschedule, and cancel validation
    const paused = await reqJson(baseUrl, `/api/pm-schedules/${sched.body.id}`, {
      method: 'PATCH',
      headers: sup.headers,
      body: JSON.stringify({ status: 'paused' })
    });
    assert.equal(paused.status, 200);
    assert.equal(paused.body.status, 'paused');

    const badCancel = await reqJson(baseUrl, `/api/pm-schedules/${sched.body.id}`, {
      method: 'PATCH',
      headers: sup.headers,
      body: JSON.stringify({ status: 'cancelled' })
    });
    assert.equal(badCancel.status, 400);

    const goodCancel = await reqJson(baseUrl, `/api/pm-schedules/${sched.body.id}`, {
      method: 'PATCH',
      headers: sup.headers,
      body: JSON.stringify({ status: 'cancelled', cancellationReason: 'Заменено новым регламентом ТО-2026' })
    });
    assert.equal(goodCancel.status, 200);
    assert.equal(goodCancel.body.status, 'cancelled');

    // Calendar endpoint returns summary + upcoming + history
    const cal = await reqJson(baseUrl, '/api/pm-schedules/calendar?days=90', { headers: sup.headers });
    assert.equal(cal.status, 200);
    assert.ok(cal.body.summary.completedOccurrences >= 1);
    assert.ok(cal.body.summary.missedOccurrences >= 1);

    // Scenario 10: Analytics consistency (KPI overdue === sum of SLA openBreaches), drilldown, and Russian CSV export
    const analytics = await reqJson(baseUrl, '/api/analytics?days=30', { headers: sup.headers });
    assert.equal(analytics.status, 200);
    const sumBreaches = (analytics.body.priorities || []).reduce((sum, row) => sum + row.openBreaches, 0);
    assert.equal(analytics.body.summary.overdueWorkOrders, sumBreaches, 'Overdue KPI must match sum of SLA open breaches');

    const drill = await reqJson(baseUrl, '/api/analytics/drilldown?metric=critical_assets', { headers: sup.headers });
    assert.equal(drill.status, 200);
    assert.ok(drill.body.items.some((a) => a.code === 'KNS-04-RUD'));

    const csvRu = await fetch(`${baseUrl}/api/analytics/export?format=csv&days=30&lang=ru`, { headers: sup.headers });
    assert.equal(csvRu.status, 200);
    const csvText = await csvRu.text();
    assert.ok(csvText.includes('Раздел,Показатель,Значение,Подробности'), 'Russian analytics export must use localized headers');
    assert.ok(csvText.includes('Активные инциденты'));
  });
});
