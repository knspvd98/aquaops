const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../server/app');
const { openDatabase } = require('../server/db');
const { resolveIntegrationKey, encryptSecret, decryptSecret } = require('../server/lib/integration-secrets');
const { seedRudnyOperationalWorkspace } = require('../server/scripts/seed-rudny-demo');

async function withServer(run, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aquaops-comprehensive-'));
  const app = createApp({ databasePath: path.join(dir, 'ops.sqlite'), attachmentPath: path.join(dir, 'att'), ...options });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    await run({ app, db: app.locals.db, baseUrl });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await app.locals.closeDatabase();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function json(baseUrl, urlPath, options = {}) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) }
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null, text };
}

test('Rudny OSM GIS catalog import, 360 address context, polygon selection, and streets', async () => {
  await withServer(async ({ db, baseUrl }) => {
    const seeded = seedRudnyOperationalWorkspace(db);
    assert.ok(seeded.importedAddresses >= 3000, `Expected >= 3000 Rudny OSM buildings, got ${seeded.importedAddresses}`);

    const login = await json(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'dispatcher@rudvodokanal.kz', password: 'RudnyOps2026!' })
    });
    assert.equal(login.status, 200);
    const headers = { Authorization: `Bearer ${login.body.token}` };

    const stats = await json(baseUrl, '/api/gis/stats', { headers });
    assert.equal(stats.status, 200);
    assert.ok(stats.body.addressCount >= 3000);
    assert.ok(stats.body.districtCount >= 50);

    const search = await json(baseUrl, `/api/gis/addresses?q=${encodeURIComponent('Ленина 107')}`, { headers });
    assert.equal(search.status, 200);
    assert.ok(Array.isArray(search.body) && search.body.length >= 1);
    assert.ok(search.body[0].address.includes('Ленина'));

    // 360-degree dispatcher address intelligence must surface active outage + WO + incident + nearby asset + customer
    const ctx = await json(baseUrl, `/api/gis/address-context?address=${encodeURIComponent('улица Ленина, 107')}`, { headers });
    assert.equal(ctx.status, 200);
    assert.ok(ctx.body.activeOutages.length >= 1, 'Expected active outage on ул. Ленина 107');
    assert.ok(ctx.body.activeWorkOrders.length >= 1, 'Expected active work order on ул. Ленина 107');
    assert.ok(ctx.body.incidents.length >= 1, 'Expected active incident on ул. Ленина 107');
    assert.ok(ctx.body.nearbyAssets.length >= 1, 'Expected nearby asset on ул. Ленина 107');

    // Polygon selection over central Rudny must select real Rudny buildings
    const poly = await json(baseUrl, '/api/gis/polygon-addresses', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        polygon: [
          [52.965, 63.110],
          [52.965, 63.140],
          [52.976, 63.140],
          [52.976, 63.110]
        ]
      })
    });
    assert.equal(poly.status, 200);
    assert.ok(poly.body.count >= 50, `Expected >= 50 buildings in central Rudny polygon, got ${poly.body.count}`);
  });
});

test('Telegram webhook deduplication, internal notes isolation, create-request, and link-outage enquiry', async () => {
  await withServer(async ({ db, baseUrl }) => {
    seedRudnyOperationalWorkspace(db);
    const adminLogin = await json(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'admin@rudvodokanal.kz', password: 'RudnyOps2026!' })
    });
    const adminHeaders = { Authorization: `Bearer ${adminLogin.body.token}` };

    // Configure webhook mode with secret (skip live Telegram API verifyConnection in offline unit test)
    const cfg = await json(baseUrl, '/api/admin/integrations/telegram', {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({
        mode: 'webhook',
        botToken: '123456789:AAFakeTokenForOfflineUnitTest12345',
        verifyConnection: false,
        webhookSecret: 'secret-rudny-2026'
      })
    });
    assert.equal(cfg.status, 200);
    assert.equal(cfg.body.mode, 'webhook');
    assert.equal(cfg.body.hasWebhookSecret, true);

    // Reject bad webhook secret
    const badHook = await json(baseUrl, '/api/integrations/telegram/webhook/demo-water', {
      method: 'POST',
      headers: { 'X-Telegram-Bot-Api-Secret-Token': 'wrong' },
      body: JSON.stringify({ update_id: 9001, message: { message_id: 1, chat: { id: 777111 }, from: { first_name: 'Алия' }, text: 'Нет воды ул. Мира 12' } })
    });
    assert.equal(badHook.status, 401);

    // Accept valid webhook update & deduplicate replay
    const updatePayload = {
      update_id: 9001,
      message: {
        message_id: 42,
        chat: { id: 777111 },
        from: { first_name: 'Алия', last_name: 'Нурпеисова' },
        text: 'Прорыв трубы возле ул. Мира, 12'
      }
    };
    const hook1 = await json(baseUrl, '/api/integrations/telegram/webhook/demo-water', {
      method: 'POST',
      headers: { 'X-Telegram-Bot-Api-Secret-Token': 'secret-rudny-2026' },
      body: JSON.stringify(updatePayload)
    });
    assert.equal(hook1.status, 200);
    assert.equal(hook1.body.ingested, 1);

    const hook2 = await json(baseUrl, '/api/integrations/telegram/webhook/demo-water', {
      method: 'POST',
      headers: { 'X-Telegram-Bot-Api-Secret-Token': 'secret-rudny-2026' },
      body: JSON.stringify(updatePayload)
    });
    assert.equal(hook2.status, 200);
    assert.equal(hook2.body.duplicates, 1);

    const threadsRes = await json(baseUrl, '/api/communications/threads?channel=telegram', { headers: adminHeaders });
    const aliyaThread = threadsRes.body.threads.find((t) => t.externalChatId === '777111');
    assert.ok(aliyaThread, 'Expected Telegram thread for chat 777111');

    // Convert thread into real work order
    const createdWo = await json(baseUrl, `/api/communications/threads/${aliyaThread.id}/create-request`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        category: 'Leak',
        serviceDomain: 'water_supply',
        address: 'улица Мира, 12',
        priority: 'high'
      })
    });
    assert.equal(createdWo.status, 201);
    assert.ok(createdWo.body.workOrderId);
    assert.ok(createdWo.body.reference.startsWith('WO-'));

    // Link existing Rudny thread to active outage without duplicating WO
    const linked = await json(baseUrl, '/api/communications/threads/thr-tg-lenina-109/link-outage', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        outageId: 'out-rudny-lenina-107',
        replyBody: 'Ваш дом включен в зону аварийного отключения ВК-14. Восстановление к 20:00.'
      })
    });
    assert.equal(linked.status, 201);
    assert.ok(linked.body.enquiryId);

    const enquiries = await json(baseUrl, '/api/outages/out-rudny-lenina-107/enquiries', { headers: adminHeaders });
    assert.equal(enquiries.status, 200);
    assert.ok(enquiries.body.length >= 2);
  });
});

test('CMMS work orders, supervisory review, follow-up, PM generation, shift handover, and analytics drilldown', async () => {
  await withServer(async ({ db, baseUrl }) => {
    seedRudnyOperationalWorkspace(db);
    const superLogin = await json(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'supervisor@rudvodokanal.kz', password: 'RudnyOps2026!' })
    });
    const dispLogin = await json(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'dispatcher@rudvodokanal.kz', password: 'RudnyOps2026!' })
    });
    const superHeaders = { Authorization: `Bearer ${superLogin.body.token}` };
    const dispHeaders = { Authorization: `Bearer ${dispLogin.body.token}` };

    // 1. Supervisory review + follow-up creation on resolved WO wo-rudny-1004
    const wos = await json(baseUrl, '/api/work-orders', { headers: superHeaders });
    const wo1004 = wos.body.find((w) => w.id === 'wo-rudny-1004');
    assert.ok(wo1004);
    assert.equal(wo1004.followUpRequired, true);
    assert.equal(wo1004.supervisorReviewStatus, 'pending');

    // Dispatcher cannot approve supervisory review (403)
    const dispReview = await json(baseUrl, '/api/work-orders/wo-rudny-1004/review', {
      method: 'POST',
      headers: dispHeaders,
      body: JSON.stringify({ expectedRevision: wo1004.revision, decision: 'approved', notes: 'OK' })
    });
    assert.equal(dispReview.status, 403);

    // Supervisor approves -> closes WO cleanly
    const superReview = await json(baseUrl, '/api/work-orders/wo-rudny-1004/review', {
      method: 'POST',
      headers: superHeaders,
      body: JSON.stringify({ expectedRevision: wo1004.revision, decision: 'approved', notes: 'Давление проверено, закрыто.' })
    });
    assert.equal(superReview.status, 200);
    assert.equal(superReview.body.supervisorReviewStatus, 'approved');
    assert.equal(superReview.body.status, 'closed');

    // Create linked follow-up work order
    const followUp = await json(baseUrl, '/api/work-orders/wo-rudny-1004/follow-up', {
      method: 'POST',
      headers: superHeaders,
      body: JSON.stringify({ assignedCrewId: 'crew-valve-3' })
    });
    assert.equal(followUp.status, 201);
    assert.equal(followUp.body.workType, 'follow_up');
    assert.equal(followUp.body.address, wo1004.address);

    // 2. Generate due Preventive Maintenance work orders
    const pmRes = await json(baseUrl, '/api/pm-schedules/generate-due', {
      method: 'POST',
      headers: superHeaders,
      body: JSON.stringify({})
    });
    assert.equal(pmRes.status, 201);
    assert.equal(pmRes.body.generatedCount, 2, 'Expected 2 due Rudny PM schedules to generate work orders');

    // Asset history reflects generated PM work order
    const hist = await json(baseUrl, '/api/assets/ast-rudny-kns-04/history', { headers: superHeaders });
    assert.equal(hist.status, 200);
    assert.ok(hist.body.workOrders.some((w) => w.workType === 'preventive'));

    // 3. Shift handover lifecycle + CSV export
    const currentShift = await json(baseUrl, '/api/shifts/current', { headers: dispHeaders });
    assert.equal(currentShift.status, 200);
    assert.ok(currentShift.body.shift);
    assert.ok(currentShift.body.snapshot.counts.activeOutages >= 1);

    const handover = await json(baseUrl, '/api/shifts/handover', {
      method: 'POST',
      headers: dispHeaders,
      body: JSON.stringify({
        outgoingNotes: 'Порыв на ул. Ленина 107 в работе, хомут монтируется.',
        priorities: ['Проконтролировать подачу ХВС ул. Ленина 107–111 к 20:00'],
        pendingDecisions: 'Уточнить график подвоза воды после 19:00'
      })
    });
    assert.equal(handover.status, 201);
    assert.equal(handover.body.status, 'submitted');

    const ack = await json(baseUrl, `/api/shifts/handovers/${handover.body.id}/acknowledge`, {
      method: 'POST',
      headers: superHeaders,
      body: JSON.stringify({})
    });
    assert.equal(ack.status, 200);
    assert.equal(ack.body.status, 'acknowledged');

    const csvExport = await fetch(`${baseUrl}/api/shifts/handovers/${handover.body.id}/export?format=csv`, {
      headers: superHeaders
    });
    assert.equal(csvExport.status, 200);
    assert.ok((await csvExport.text()).includes('Порыв на ул. Ленина 107'));

    // 4. Analytics metric definitions + drilldown + public outage feed
    const analytics = await json(baseUrl, '/api/analytics?days=30', { headers: superHeaders });
    assert.equal(analytics.status, 200);
    assert.ok(analytics.body.metricDefinitions.slaCompliance.usesCategoryRules);
    assert.ok(analytics.body.previousPeriod);

    const drilldown = await json(baseUrl, '/api/analytics/drilldown?metric=active_outages', { headers: superHeaders });
    assert.equal(drilldown.status, 200);
    assert.ok(drilldown.body.items.length >= 1);

    const pubOutages = await json(baseUrl, '/api/public/outages/demo-water');
    assert.equal(pubOutages.status, 200);
    assert.ok(pubOutages.body.items.length >= 2);
    assert.equal(pubOutages.body.items[0].incidentId, undefined, 'Public feed must not leak internal incident IDs');
  });
});


test('integration encryption reuses its private file and rejects secret writes when that file is inaccessible', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aquaops-key-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const secrets = ['AQUAOPS_INTEGRATION_SECRET', 'AQUAOPS_SESSION_SECRET'];
  const previous = secrets.map((name) => process.env[name]);
  secrets.forEach((name) => { delete process.env[name]; });
  t.after(() => secrets.forEach((name, i) => {
    if (previous[i] !== undefined) process.env[name] = previous[i];
  }));

  const memory = openDatabase(':memory:');
  assert.equal(memory.memory, true);
  assert.notDeepEqual(resolveIntegrationKey(memory).key, resolveIntegrationKey(memory).key);
  memory.close();

  const dbPath = path.join(dir, 'ops.sqlite');
  const first = resolveIntegrationKey({ name: dbPath });
  const ciphertext = encryptSecret('test-secret-round-trip', first.key);
  assert.equal(fs.statSync(dbPath + '.tgkey').mode & 0o777, 0o600);
  assert.equal(decryptSecret(ciphertext, resolveIntegrationKey({ name: dbPath }).key), 'test-secret-round-trip');
  fs.chmodSync(dbPath + '.tgkey', 0o644);
  assert.equal(resolveIntegrationKey({ name: dbPath }).key, null);

  await withServer(async ({ db, baseUrl }) => {
    const onboard = await json(baseUrl, '/api/onboarding/organizations', {
      method: 'POST',
      body: JSON.stringify({
        organizationName: 'Key Check Utility', organizationSlug: 'key-check', displayName: 'Test Operator',
        email: 'operator@key-check.test', password: 'TestOnly-Operator-Password-64!'
      })
    });
    assert.equal(onboard.status, 201);
    const headers = { Authorization: `Bearer ${onboard.body.token}` };
    const telegram = await json(baseUrl, '/api/admin/integrations/telegram', {
      method: 'PUT', headers, body: JSON.stringify({ mode: 'polling', botToken: '12345:synthetic_test_token_only_12345', verifyConnection: false })
    });
    const provider = await json(baseUrl, '/api/admin/communications/providers/webhook', {
      method: 'PUT', headers, body: JSON.stringify({ enabled: true, mode: 'webhook', secret: 'synthetic-webhook-secret' })
    });
    assert.equal(telegram.status, 503);
    assert.equal(provider.status, 503);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM telegram_configs').get().count, 0);
    assert.equal(db.prepare("SELECT secret_enc FROM communication_providers WHERE channel = 'webhook'").get().secret_enc, '');
  }, { databasePath: dbPath });
});

test('closing the API waits for an in-flight autonomous polling cycle and clears its timers', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  let notifyStarted;
  let finishPoll;
  const started = new Promise((resolve) => { notifyStarted = resolve; });
  const poll = new Promise((resolve) => { finishPoll = resolve; });
  await withServer(async ({ app, db, baseUrl }) => {
    const onboard = await json(baseUrl, '/api/onboarding/organizations', {
      method: 'POST',
      body: JSON.stringify({
        organizationName: 'Worker Check Utility', organizationSlug: 'worker-check', displayName: 'Test Operator',
        email: 'operator@worker-check.test', password: 'TestOnly-Operator-Password-64!'
      })
    });
    assert.equal(onboard.status, 201);
    const headers = { Authorization: `Bearer ${onboard.body.token}` };
    const config = await json(baseUrl, '/api/admin/integrations/telegram', {
      method: 'PUT', headers, body: JSON.stringify({
        mode: 'polling', pollIntervalMs: 2000, botToken: '12345:synthetic_test_token_only_12345', verifyConnection: false
      })
    });
    assert.equal(config.status, 200);
    t.mock.timers.tick(2000);
    await started;
    const closing = app.locals.closeDatabase();
    await Promise.resolve();
    assert.equal(db.open, true);
    finishPoll([]);
    await closing;
    assert.equal(db.open, false);
    t.mock.timers.tick(60_000);
  }, {
    telegramApi: (_token, method) => {
      assert.equal(method, 'getUpdates');
      notifyStarted();
      return poll;
    }
  });
});


test('single-organization deployments can opt in to an administrator backup', async (t) => {
  const prior = process.env.AQUAOPS_ALLOW_ADMIN_BACKUP;
  t.after(() => {
    if (prior === undefined) delete process.env.AQUAOPS_ALLOW_ADMIN_BACKUP;
    else process.env.AQUAOPS_ALLOW_ADMIN_BACKUP = prior;
  });
  await withServer(async ({ db, baseUrl }) => {
    seedRudnyOperationalWorkspace(db);
    const login = await json(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'admin@rudvodokanal.kz', password: 'RudnyOps2026!' })
    });
    assert.equal(login.status, 200);
    const headers = { Authorization: `Bearer ${login.body.token}` };
    process.env.AQUAOPS_ALLOW_ADMIN_BACKUP = 'false';
    assert.equal((await json(baseUrl, '/api/admin/backup', { headers })).status, 403);
    process.env.AQUAOPS_ALLOW_ADMIN_BACKUP = 'true';
    const response = await fetch(baseUrl + '/api/admin/backup', { headers });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'application/x-sqlite3');
    const contents = Buffer.from(await response.arrayBuffer());
    assert.equal(contents.subarray(0, 16).toString(), 'SQLite format 3\0');
    assert.ok(contents.length > 4096);
  });
});

test('autonomous Telegram polling scopes identical update IDs to each organization', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const botTokens = ['12345:synthetic_alpha_bot_token_12345', '67890:synthetic_bravo_bot_token_67890'];
  const calls = [];
  await withServer(async ({ app, db, baseUrl }) => {
    try {
      const tenants = [];
      for (const [i, slug] of ['worker-alpha', 'worker-bravo'].entries()) {
        const onboard = await json(baseUrl, '/api/onboarding/organizations', {
          method: 'POST',
          body: JSON.stringify({
            organizationName: slug, organizationSlug: slug, displayName: 'Worker Operator',
            email: `operator@${slug}.test`, password: 'TestOnly-Worker-Password-64!'
          })
        });
        assert.equal(onboard.status, 201);
        const headers = { Authorization: `Bearer ${onboard.body.token}` };
        const config = await json(baseUrl, '/api/admin/integrations/telegram', {
          method: 'PUT', headers, body: JSON.stringify({
            mode: 'polling', pollIntervalMs: 2000, botToken: botTokens[i], verifyConnection: false
          })
        });
        assert.equal(config.status, 200);
        tenants.push(onboard.body.organization.id);
      }

      t.mock.timers.tick(2000);
      await app.locals.closeBackgroundWorkers();
      assert.deepEqual(calls.sort(), [...botTokens].sort());
      const incoming = db.prepare(
        "SELECT organization_id, body FROM comm_messages WHERE sender_type = 'resident' ORDER BY body"
      ).all();
      assert.deepEqual(incoming, [
        { organization_id: tenants[0], body: 'Worker fixture 1' },
        { organization_id: tenants[1], body: 'Worker fixture 2' }
      ]);
      assert.deepEqual(db.prepare('SELECT last_update_id FROM telegram_configs ORDER BY last_update_id').all(), [
        { last_update_id: 701 }, { last_update_id: 701 }
      ]);
    } finally {
      await app.locals.closeBackgroundWorkers();
    }
  }, {
    organizationSignup: 'open',
    telegramApi: async (token, method) => {
      assert.equal(method, 'getUpdates');
      calls.push(token);
      return [{
        update_id: 701,
        message: {
          message_id: 88, chat: { id: 6021, first_name: 'Synthetic Resident' },
          from: { id: 6021, first_name: 'Synthetic Resident' },
          text: `Worker fixture ${botTokens.indexOf(token) + 1}`
        }
      }];
    }
  });
});
