const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createApp } = require('../server/app');
const { openDatabase } = require('../server/db');
const { hashPassword } = require('../server/security');

async function withServer(run) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aquaops-domain-'));
  const databasePath = path.join(directory, 'test.db');
  const app = createApp({ databasePath });
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    await run({ app, baseUrl, databasePath, directory });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await app.locals.closeDatabase();
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

async function json(baseUrl, route, options = {}) {
  const response = await fetch(`${baseUrl}${route}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...options.headers }
  });
  return { response, body: await response.json().catch(() => ({})) };
}

function seedUser(db, { email, password, displayName, role, crewId = null, organizationId = 'org-default' }) {
  const now = new Date().toISOString();
  const id = randomUUID();
  db.prepare(`
    INSERT INTO users (id, email, password_hash, display_name, role, crew_id, organization_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, email, hashPassword(password), displayName, role, crewId, organizationId, now, now);
  return id;
}

async function login(baseUrl, email, password) {
  const res = await json(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password })
  });
  assert.equal(res.response.status, 200);
  return { Authorization: `Bearer ${res.body.token}` };
}

test('organization workflow applies templates, protects approval, and raises each SLA escalation once', async () => {
  await withServer(async ({ app, baseUrl }) => {
    const password = 'Workflow-test-pass-1!';
    const actors = {};
    for (const role of ['admin', 'dispatcher', 'supervisor', 'crew']) {
      const email = `workflow-${role}@example.test`;
      seedUser(app.locals.db, { email, password, displayName: role, role, crewId: role === 'crew' ? 'crew-north' : null });
      actors[role] = await login(baseUrl, email, password);
    }
    const call = async (role, method, route, input, expected = 200) => {
      const { response, body } = await json(baseUrl, route, {
        method, headers: actors[role], body: input ? JSON.stringify(input) : undefined
      });
      assert.equal(response.status, expected, JSON.stringify(body));
      return body;
    };
    const callPolicy = (policy) => call('admin', 'PUT', '/api/admin/workflow-policy', policy);
    await callPolicy({
      prioritySlaMinutes: { high: 180 },
      requireSupervisorApprovalFor: ['high'],
      escalationRules: { highMinutes: 20, enabled: true, slaBreach: true, escalateToRole: 'supervisor' },
      slaClock: 'working', workingCalendar: { days: [0, 1, 2, 3, 4, 5, 6], start: '08:00', end: '16:00', closedDates: [] }
    });
    const category = await call('admin', 'POST', '/api/admin/categories', {
      nameEn: 'Valve survey', nameRu: 'Обход задвижек', slaMinutes: 120, defaultChecklist: ['Confirm isolation']
    }, 201);
    const template = await call('admin', 'POST', '/api/admin/workflow-templates', {
      name: 'Survey procedure', categoryId: category.id, automatic: true, defaultPriority: 'high',
      defaultChecklist: ['Confirm isolation', 'Measure upstream pressure'],
      requiredSkills: ['Hydraulics'], requiredMaterials: ['Seal kit'], requiredEquipment: ['Gauge']
    }, 201);
    await call('admin', 'POST', '/api/admin/workflow-templates', {
      name: 'Duplicate automatic template', categoryId: category.id, automatic: true
    }, 409);
    const newOrder = (overrides = {}) => call('dispatcher', 'POST', '/api/work-orders', {
      category: category.nameRu, address: 'Абая 19', description: 'Inspect the valve station and document findings.',
      status: 'new', source: 'phone', ...overrides
    }, 201);
    let order = await newOrder();
    const url = `/api/work-orders/${order.id}`;
    assert.equal(order.workflowTemplateId, template.id);
    assert.equal(order.priority, 'high');
    assert.equal(order.approvalRequired, true);
    assert.deepEqual(order.requiredMaterials, ['Seal kit']);
    assert.equal(order.equipmentRequired, 'Gauge');
    const { deadline } = require('../server/lib/regional.mjs');
    const settings = JSON.parse(app.locals.db.prepare('SELECT config_json FROM organization_settings WHERE organization_id = ?').get('org-default').config_json);
    assert.equal(order.dueAt, deadline(order.createdAt, 120, settings.timezone, settings.workingCalendar));
    const items = await call('dispatcher', 'GET', url + '/checklist');
    assert.deepEqual(items.map((item) => item.label), ['Confirm isolation', 'Measure upstream pressure']);
    const rejected = await call('dispatcher', 'POST', url + '/assign-crew', { crewId: 'crew-north', expectedRevision: order.revision }, 409);
    assert.equal(rejected.code, 'CREW_SKILLS_REQUIRED');
    const bulk = await call('dispatcher', 'POST', '/api/work-orders/bulk-assign', { workOrderIds: [order.id, order.id], crewId: 'crew-north' });
    assert.equal(bulk.assignedCount, 0);
    assert.deepEqual(bulk.skipped.map((item) => item.missingSkills), [['Hydraulics']]);
    app.locals.db.prepare('UPDATE crews SET skills_json = ? WHERE id = ?').run('["hydraulics"]', 'crew-north');
    order = await call('dispatcher', 'POST', url + '/assign-crew', { crewId: 'crew-north', expectedRevision: order.revision });
    const future = new Date(Date.parse(order.dueAt) + 60_000).toISOString();
    assert.equal(app.locals.workflowService.dispatchDue(future), 2);
    assert.equal(app.locals.workflowService.dispatchDue(future), 0);
    const queue = await call('supervisor', 'GET', '/api/workflow-queue');
    assert.deepEqual(queue.escalations.map((event) => event.stage).sort(), ['sla_breach', 'threshold']);
    const notifications = await call('supervisor', 'GET', '/api/notifications');
    assert.equal(notifications.filter((event) => event.kind === 'escalation' && event.entityId === order.id).length, 2);
    const ack = `/api/workflow-queue/escalations/${queue.escalations[0].id}/acknowledge`;
    await call('dispatcher', 'POST', ack, { note: 'Unauthorized' }, 403);
    const first = await call('supervisor', 'POST', ack, { note: 'Crew contacted' });
    assert.deepEqual(await call('supervisor', 'POST', ack, { note: 'Duplicate retry' }), first);
    assert.equal((await call('supervisor', 'GET', '/api/workflow-queue')).escalations.length, 1);
    assert.equal((await call('supervisor', 'GET', '/api/workflow-queue?history=true')).escalations.length, 2);

    const patch = async (role, input, expected = 200) => {
      const result = await call(role, 'PATCH', url, { ...input, expectedRevision: order.revision }, expected);
      if (expected === 200) order = result;
      return result;
    };
    assert.equal((await patch('dispatcher', { status: 'closed', supervisorReviewStatus: 'approved' }, 409)).code, 'APPROVAL_REQUIRED');
    await patch('crew', { acceptAssignment: true });
    assert.ok(order.crewAcceptedAt);
    await patch('crew', { status: 'en_route' });
    await patch('crew', { status: 'on_site' });
    for (const item of items) {
      await call('crew', 'PATCH', url + '/checklist/' + item.id, { completed: true, expectedRevision: order.revision });
      order = (await call('crew', 'GET', '/api/work-orders')).find((candidate) => candidate.id === order.id);
    }
    await patch('crew', { status: 'resolved', resolutionNotes: 'Pressure was stable.', fieldObservations: 'Seal replaced.' });
    assert.equal(order.supervisorReviewStatus, 'pending');
    assert.equal((await call('supervisor', 'GET', '/api/workflow-queue')).review[0].id, order.id);
    const review = { expectedRevision: order.revision, decision: 'approved', notes: 'Readings checked.' };
    await call('dispatcher', 'POST', url + '/review', review, 403);
    assert.equal((await call('supervisor', 'POST', url + '/review', review)).status, 'closed');

    await call('admin', 'PATCH', '/api/admin/workflow-templates/' + template.id, { automatic: false });
    await callPolicy({ requireSupervisorApprovalFor: [] });
    const manualOrder = await newOrder();
    assert.equal(manualOrder.workflowTemplateId, '');
    assert.equal(manualOrder.approvalRequired, false);
    const manualUrl = `/api/work-orders/${manualOrder.id}/apply-template`;
    const applied = await call('dispatcher', 'POST', manualUrl, { templateId: template.id, expectedRevision: manualOrder.revision });
    assert.equal(applied.workflowTemplateId, template.id);
    assert.equal((await call('dispatcher', 'POST', manualUrl, { templateId: template.id, expectedRevision: applied.revision })).revision, applied.revision);
  });
});

test('regional formats preserve names and calendar deadlines handle DST, overnight periods and closures', () => {
  const { deadline, localDateTime, localDateTimeToIso, formatQuantity, formatStructuredAddress, quantityEditor } = require('../server/lib/regional.mjs');
  const zone = 'America/Los_Angeles';
  assert.throws(() => localDateTimeToIso('2026-03-08T02:30', zone), /valid local time/);
  assert.equal(localDateTimeToIso('2026-11-01T01:30', zone), '2026-11-01T08:30:00.000Z');
  assert.equal(localDateTime('2026-11-01T09:30:00Z', zone), '2026-11-01T01:30');
  assert.equal(localDateTimeToIso('2026-11-01T01:30', zone, '2026-11-01T09:30:00Z'), '2026-11-01T09:30:00.000Z');
  const calendar = { days: [1, 2, 3, 4, 5], start: '22:00', end: '06:00', closedDates: ['2026-03-10'] };
  assert.equal(deadline('2026-03-10T06:00:00Z', 180, zone, calendar), '2026-03-12T07:00:00.000Z');
  assert.equal(formatQuantity(1609.344, 'distance', 'imperial'), '1 mi');
  assert.equal(formatQuantity(1, 'volume', 'imperial'), '264.17 US gal');
  assert.equal(formatQuantity(68.94757, 'pressure', 'imperial'), '10 psi');
  const pressureEditor = quantityEditor('pressure', 'imperial');
  assert.equal(pressureEditor.unit, 'psi');
  assert.equal(pressureEditor.toDisplay(pressureEditor.toMetric('100')), '100');
  assert.equal(formatStructuredAddress({ address: 'ул. Ленина, 107', street: 'ул. Ленина', houseNumber: '107' }, 'number_first'), '107 ул. Ленина');
  assert.equal(formatStructuredAddress({ address: '1420 Harbor Way, Unit 4', street: 'Harbor Way', houseNumber: '1420' }, 'street_first'), '1420 Harbor Way, Unit 4');
});

test('mandatory optimistic concurrency rejects missing and stale revisions across two independent sessions', async () => {
  await withServer(async ({ app, baseUrl }) => {
    const pass = 'Dispatcher-test-pass-1!';
    seedUser(app.locals.db, { email: 'd1@example.test', password: pass, displayName: 'Dispatcher One', role: 'dispatcher' });
    seedUser(app.locals.db, { email: 'd2@example.test', password: pass, displayName: 'Dispatcher Two', role: 'dispatcher' });
    const h1 = await login(baseUrl, 'd1@example.test', pass);
    const h2 = await login(baseUrl, 'd2@example.test', pass);

    const created = await json(baseUrl, '/api/work-orders', {
      method: 'POST', headers: h1,
      body: JSON.stringify({
        reference: 'WO-CONC-1', category: 'Leak', description: 'Water surfacing near intersection.',
        address: 'Lenina 12', priority: 'normal', status: 'new', source: 'phone'
      })
    });
    assert.equal(created.response.status, 201);
    const id = created.body.id;
    const rev1 = created.body.revision;

    // Missing expectedRevision must fail with 400
    const missingRev = await json(baseUrl, `/api/work-orders/${id}`, {
      method: 'PATCH', headers: h1, body: JSON.stringify({ priority: 'high' })
    });
    assert.equal(missingRev.response.status, 400);

    // Session 1 updates successfully -> revision increments
    const s1Update = await json(baseUrl, `/api/work-orders/${id}`, {
      method: 'PATCH', headers: h1, body: JSON.stringify({ priority: 'critical', expectedRevision: rev1 })
    });
    assert.equal(s1Update.response.status, 200);
    assert.ok(s1Update.body.revision > rev1);

    // Session 2 using stale rev1 must get 409 with current server state
    const s2Conflict = await json(baseUrl, `/api/work-orders/${id}`, {
      method: 'PATCH', headers: h2, body: JSON.stringify({ priority: 'high', expectedRevision: rev1 })
    });
    assert.equal(s2Conflict.response.status, 409);
    assert.equal(s2Conflict.body.code, 'REVISION_CONFLICT');
    assert.equal(s2Conflict.body.current.priority, 'critical');
    assert.equal(s2Conflict.body.current.revision, s1Update.body.revision);

    // Assign-crew with stale revision must also reject with 409
    const staleAssign = await json(baseUrl, `/api/work-orders/${id}/assign-crew`, {
      method: 'POST', headers: h2, body: JSON.stringify({ crewId: 'crew-north', expectedRevision: rev1 })
    });
    assert.equal(staleAssign.response.status, 409);
    assert.equal(staleAssign.body.code, 'REVISION_CONFLICT');

    // Outage concurrent edit test
    const outage = await json(baseUrl, '/api/outages', {
      method: 'POST', headers: h1,
      body: JSON.stringify({ title: 'Planned valve maintenance', address: 'Block 4', outageType: 'planned', status: 'scheduled', impactedCustomers: 40 })
    });
    assert.equal(outage.response.status, 201);
    const missingOutageRev = await json(baseUrl, `/api/outages/${outage.body.id}`, {
      method: 'PATCH', headers: h1, body: JSON.stringify({ impactedCustomers: 50 })
    });
    assert.equal(missingOutageRev.response.status, 400);
    const o1 = await json(baseUrl, `/api/outages/${outage.body.id}`, {
      method: 'PATCH', headers: h1, body: JSON.stringify({ impactedCustomers: 55, expectedRevision: outage.body.revision })
    });
    assert.equal(o1.response.status, 200);
    const o2Conflict = await json(baseUrl, `/api/outages/${outage.body.id}`, {
      method: 'PATCH', headers: h2, body: JSON.stringify({ impactedCustomers: 60, expectedRevision: outage.body.revision })
    });
    assert.equal(o2Conflict.response.status, 409);
    assert.equal(o2Conflict.body.current.impactedCustomers, 55);
  });
});

test('incident lifecycle validates state transitions, enforces restoration/work guards, and tracks timeline', async () => {
  await withServer(async ({ app, baseUrl }) => {
    const pass = 'Lifecycle-test-pass-1!';
    seedUser(app.locals.db, { email: 'lead@example.test', password: pass, displayName: 'Lead Dispatcher', role: 'supervisor' });
    seedUser(app.locals.db, { email: 'shift2@example.test', password: pass, displayName: 'Incoming Shift', role: 'dispatcher' });
    const h1 = await login(baseUrl, 'lead@example.test', pass);
    const h2 = await login(baseUrl, 'shift2@example.test', pass);

    const wo = await json(baseUrl, '/api/work-orders', {
      method: 'POST', headers: h1,
      body: JSON.stringify({
        reference: 'WO-INC-1', category: 'No water', description: 'Main break on Mira 10.',
        address: 'Mira 10', priority: 'critical', status: 'new', source: 'phone'
      })
    });
    const asset = await json(baseUrl, '/api/assets', {
      method: 'POST', headers: h1,
      body: JSON.stringify({ code: 'PIPE-M10', type: 'pipe', name: 'Mira 200mm main', condition: 'poor', status: 'operational', address: 'Mira 10' })
    });

    let inc = await json(baseUrl, '/api/incidents', {
      method: 'POST', headers: h1,
      body: JSON.stringify({
        title: 'Mira 200mm distribution main break',
        description: 'Pressure drop reported across block.',
        category: 'No water', priority: 'critical',
        address: 'Mira 10', district: 'Central',
        orderId: wo.body.id, assetId: asset.body.id
      })
    });
    assert.equal(inc.response.status, 201);
    assert.equal(inc.body.status, 'reported');
    assert.ok(inc.body.reference.startsWith('INC-'));
    assert.equal(inc.body.assets.length, 1);

    // Invalid jump: reported -> closed must fail with 409
    const badJump = await json(baseUrl, `/api/incidents/${inc.body.id}`, {
      method: 'POST', headers: h1,
      body: JSON.stringify({ revision: inc.body.revision, action: 'transition', status: 'closed' })
    });
    assert.equal(badJump.response.status, 409);

    // Valid progression: reported -> verified -> assigned -> in_progress -> awaiting_resources -> in_progress
    for (const nextStatus of ['verified', 'assigned', 'in_progress', 'awaiting_resources', 'in_progress']) {
      inc = await json(baseUrl, `/api/incidents/${inc.body.id}`, {
        method: 'POST', headers: h1,
        body: JSON.stringify({ revision: inc.body.revision, action: 'transition', status: nextStatus })
      });
      assert.equal(inc.response.status, 200);
      assert.equal(inc.body.status, nextStatus);
    }

    // Add an outage with 2 addresses
    inc = await json(baseUrl, `/api/incidents/${inc.body.id}`, {
      method: 'POST', headers: h1,
      body: JSON.stringify({
        revision: inc.body.revision, action: 'outage',
        title: 'Mira isolation', addresses: ['Mira 10', 'Mira 12']
      })
    });
    assert.equal(inc.response.status, 200);
    assert.equal(inc.body.affectedAddressesSummary.unrestored, 2);
    const findAffected = (address) => json(baseUrl, `/api/outages/for-address?address=${encodeURIComponent(address)}`, { headers: h1 });
    assert.equal((await findAffected('Mira 10')).body.id, inc.body.outages[0].id);
    assert.equal((await findAffected('Mira 100')).body, null);

    // Restore 1 of 2 -> partial restoration; resolving incident must still be blocked!
    const firstAddrId = inc.body.outages[0].addresses[0].id;
    const secondAddrId = inc.body.outages[0].addresses[1].id;
    inc = await json(baseUrl, `/api/incidents/${inc.body.id}`, {
      method: 'POST', headers: h1,
      body: JSON.stringify({ revision: inc.body.revision, action: 'restore', addressId: firstAddrId })
    });
    assert.equal(inc.body.outages[0].restorationProgress.partial, true);
    assert.equal(inc.body.outages[0].status, 'active');
    assert.equal((await findAffected(inc.body.outages[0].addresses[0].address)).body, null);
    assert.equal((await findAffected(inc.body.outages[0].addresses[1].address)).body.id, inc.body.outages[0].id);

    const prematureResolve = await json(baseUrl, `/api/incidents/${inc.body.id}`, {
      method: 'POST', headers: h1,
      body: JSON.stringify({ revision: inc.body.revision, action: 'transition', status: 'resolved' })
    });
    assert.equal(prematureResolve.response.status, 409);

    // Restore second address -> outage resolves, now incident can be resolved, but NOT closed while WO is open!
    inc = await json(baseUrl, `/api/incidents/${inc.body.id}`, {
      method: 'POST', headers: h1,
      body: JSON.stringify({ revision: inc.body.revision, action: 'restore', addressId: secondAddrId })
    });
    assert.equal(inc.body.outages[0].status, 'resolved');

    inc = await json(baseUrl, `/api/incidents/${inc.body.id}`, {
      method: 'POST', headers: h1,
      body: JSON.stringify({
        revision: inc.body.revision, action: 'transition', status: 'resolved',
        rootCause: 'Corroded collar joint', resolutionSummary: 'Replaced clamp and flushed line.'
      })
    });
    assert.equal(inc.response.status, 200);
    assert.equal(inc.body.status, 'resolved');
    assert.ok(inc.body.actualResolutionAt);

    // Closing incident while linked WO is still 'new' must fail 409
    const blockedClose = await json(baseUrl, `/api/incidents/${inc.body.id}`, {
      method: 'POST', headers: h1,
      body: JSON.stringify({ revision: inc.body.revision, action: 'transition', status: 'closed' })
    });
    assert.equal(blockedClose.response.status, 409);

    // Linking the work order to the incident incremented its revision; stale revision must conflict
    const staleWo = await json(baseUrl, `/api/work-orders/${wo.body.id}`, {
      method: 'PATCH', headers: h1,
      body: JSON.stringify({ status: 'resolved', resolutionNotes: 'Clamp installed', expectedRevision: wo.body.revision })
    });
    assert.equal(staleWo.response.status, 409);

    // Complete work order with latest revision, then close incident, then reopen incident
    const resolvedWo = await json(baseUrl, `/api/work-orders/${wo.body.id}`, {
      method: 'PATCH', headers: h1,
      body: JSON.stringify({ status: 'resolved', resolutionNotes: 'Clamp installed', expectedRevision: inc.body.work[0].revision })
    });
    assert.equal(resolvedWo.response.status, 200);

    inc = await json(baseUrl, `/api/incidents/${inc.body.id}`, {
      method: 'POST', headers: h2,
      body: JSON.stringify({ revision: inc.body.revision, action: 'transition', status: 'closed' })
    });
    assert.equal(inc.response.status, 200);
    assert.equal(inc.body.status, 'closed');
    assert.ok(inc.body.closedAt);
    assert.ok(inc.body.timeline.length >= 6);

    // Reopen closed incident
    inc = await json(baseUrl, `/api/incidents/${inc.body.id}`, {
      method: 'POST', headers: h2,
      body: JSON.stringify({ revision: inc.body.revision, action: 'transition', status: 'reopened' })
    });
    assert.equal(inc.response.status, 200);
    assert.equal(inc.body.status, 'reopened');
    assert.equal(inc.body.closedAt, null);
  });
});

test('multi-signal duplicate detection distinguishes homonymous streets, different houses, coordinates, and shared assets', async () => {
  await withServer(async ({ app, baseUrl }) => {
    const pass = 'Duplicate-test-pass-1!';
    seedUser(app.locals.db, { email: 'dup@example.test', password: pass, displayName: 'Dup Dispatcher', role: 'dispatcher' });
    const headers = await login(baseUrl, 'dup@example.test', pass);

    const valve = await json(baseUrl, '/api/assets', {
      method: 'POST', headers,
      body: JSON.stringify({ code: 'VLV-99', type: 'valve', name: 'Zone 2 gate valve', condition: 'fair', status: 'operational' })
    });

    // Incident A: Central district, ул. Ленина 10, near (52.971, 63.117), linked to VLV-99
    const incA = await json(baseUrl, '/api/incidents', {
      method: 'POST', headers,
      body: JSON.stringify({
        title: 'Lenina 10 Central leak', category: 'Leak', priority: 'high',
        address: 'улица Ленина, 10', district: 'Central',
        location: { lat: 52.971, lng: 63.117 }, assetId: valve.body.id
      })
    });
    assert.equal(incA.response.status, 201);

    // Incident B: North district, homonymous улица Ленина, 10 far away (53.05, 63.20)
    const incB = await json(baseUrl, '/api/incidents', {
      method: 'POST', headers,
      body: JSON.stringify({
        title: 'Lenina 10 North pressure', category: 'Low pressure', priority: 'normal',
        address: 'улица Ленина, 10', district: 'North',
        location: { lat: 53.05, lng: 63.20 }
      })
    });
    assert.equal(incB.response.status, 201);

    // Query with abbreviated alias "ул. Ленина 10" in Central district + nearby coords
    const matchCentral = await json(baseUrl, '/api/work-orders/address-history?' + new URLSearchParams({
      address: 'ул. Ленина 10', district: 'Central', category: 'Leak', lat: '52.9712', lng: '63.1171'
    }), { headers });
    assert.equal(matchCentral.response.status, 200);
    assert.ok(matchCentral.body.candidates.some((c) => c.id === incA.body.id));
    const candA = matchCentral.body.candidates.find((c) => c.id === incA.body.id);
    assert.ok(candA.reasons.some((r) => r.includes('Exact normalized address')));
    assert.ok(candA.reasons.some((r) => r.includes('Within')));
    // Homonymous street in North district far away must NOT be suggested
    assert.equal(matchCentral.body.candidates.some((c) => c.id === incB.body.id), false);

    // Different house number (Lenina 99) with no coordinates and different category should not false-match
    const diffHouse = await json(baseUrl, '/api/work-orders/address-history?' + new URLSearchParams({
      address: 'ул. Ленина 99', district: 'West', category: 'Meter issue'
    }), { headers });
    assert.equal(diffHouse.body.candidates.length, 0);

    // Shared asset signal surfaces incident even at a nearby street without coordinates
    const sharedAsset = await json(baseUrl, '/api/work-orders/address-history?' + new URLSearchParams({
      address: 'Parkovaya 3', assetId: valve.body.id
    }), { headers });
    assert.ok(sharedAsset.body.candidates.some((c) => c.id === incA.body.id && c.reasons.some((r) => r.includes('VLV-99'))));
  });
});

test('persistent drafts, checklists, outage cancellation, and filtered analytics export enforce tenant and role boundaries', async () => {
  await withServer(async ({ app, baseUrl, databasePath, directory }) => {
    const pass = 'Security-test-pass-1!';
    seedUser(app.locals.db, { email: 'staff@example.test', password: pass, displayName: 'Staff User', role: 'dispatcher' });
    seedUser(app.locals.db, { email: 'crew1@example.test', password: pass, displayName: 'Crew One', role: 'crew', crewId: 'crew-north' });
    seedUser(app.locals.db, { email: 'crew2@example.test', password: pass, displayName: 'Crew Two', role: 'crew', crewId: 'crew-central' });
    const staffH = await login(baseUrl, 'staff@example.test', pass);
    const crew1H = await login(baseUrl, 'crew1@example.test', pass);
    const crew2H = await login(baseUrl, 'crew2@example.test', pass);

    // Draft persistence & isolation between users
    const saveDraft = await json(baseUrl, '/api/intake-drafts/work-order', {
      method: 'PUT', headers: staffH,
      body: JSON.stringify({ payload: { address: 'Abaya 15', description: 'Caller reports low flow', reporterPhone: '555-0199' } })
    });
    assert.equal(saveDraft.response.status, 200);
    const loadedDraft = await json(baseUrl, '/api/intake-drafts/work-order', { headers: staffH });
    assert.equal(loadedDraft.body.draft.address, 'Abaya 15');
    // Different user must NOT see staff's draft
    const otherUserDraft = await json(baseUrl, '/api/intake-drafts/work-order', { headers: crew1H });
    assert.equal(otherUserDraft.body.draft, null);

    // Checklist permissions: assigned crew can toggle, other crew cannot
    const wo = await json(baseUrl, '/api/work-orders', {
      method: 'POST', headers: staffH,
      body: JSON.stringify({
        reference: 'WO-CHK-1', category: 'Leak', description: 'Valve pit flooding.',
        address: 'Abaya 15', priority: 'high', status: 'assigned', assignedCrewId: 'crew-north',
        checklist: ['Isolate upstream valve', 'Verify pressure restoration']
      })
    });
    assert.equal(wo.response.status, 201);
    assert.equal(wo.body.checklistTotal, 2);
    const items = await json(baseUrl, `/api/work-orders/${wo.body.id}/checklist`, { headers: crew1H });
    assert.equal(items.response.status, 200);
    assert.equal(items.body.length, 2);
    const toggled = await json(baseUrl, `/api/work-orders/${wo.body.id}/checklist/${items.body[0].id}`, {
      method: 'PATCH', headers: crew1H, body: JSON.stringify({ completed: true, expectedRevision: wo.body.revision })
    });
    assert.equal(toggled.response.status, 200);
    assert.equal(toggled.body.completed, true);
    assert.equal(toggled.body.workOrderRevision, wo.body.revision + 1);
    const otherCrewBlocked = await json(baseUrl, `/api/work-orders/${wo.body.id}/checklist`, { headers: crew2H });
    assert.equal(otherCrewBlocked.response.status, 403);

    // Outage cancellation & notification history
    const outage = await json(baseUrl, '/api/outages', {
      method: 'POST', headers: staffH,
      body: JSON.stringify({
        title: 'Scheduled flushing', address: 'East sector', outageType: 'planned',
        status: 'scheduled', addresses: ['East 1', 'East 2']
      })
    });
    assert.equal(outage.response.status, 201);
    assert.equal(outage.body.notifications.length, 1);
    // Cannot resolve while addresses are unrestored
    const badResolve = await json(baseUrl, `/api/outages/${outage.body.id}`, {
      method: 'PATCH', headers: staffH,
      body: JSON.stringify({ status: 'resolved', expectedRevision: outage.body.revision })
    });
    assert.equal(badResolve.response.status, 409);
    // Cancel outage
    const cancelled = await json(baseUrl, `/api/outages/${outage.body.id}/cancel`, {
      method: 'POST', headers: staffH,
      body: JSON.stringify({ reason: 'Postponed due to frost', expectedRevision: outage.body.revision })
    });
    assert.equal(cancelled.response.status, 200);
    assert.equal(cancelled.body.status, 'cancelled');
    assert.equal(cancelled.body.notifications.length, 2);

    // Analytics & CSV export matching filters
    const analytics = await json(baseUrl, '/api/analytics?days=30&priority=high', { headers: staffH });
    assert.equal(analytics.response.status, 200);
    assert.equal(analytics.body.summary.received, 1);
    assert.equal(analytics.body.summary.cancelledOutages, 1);
    const csvRes = await fetch(`${baseUrl}/api/analytics/export?format=csv&days=30&priority=high`, { headers: staffH });
    assert.equal(csvRes.status, 200);
    const csvText = await csvRes.text();
    assert.ok(csvText.includes('Priority=high'));

    // Reject spoofed PNG attachment (bad magic bytes)
    const spoofed = new FormData();
    spoofed.append('file', new Blob([Buffer.from('not-a-real-png-file')], { type: 'image/png' }), 'fake.png');
    const badUpload = await fetch(`${baseUrl}/api/work-orders/${wo.body.id}/attachments`, {
      method: 'POST', headers: staffH, body: spoofed
    });
    assert.equal(badUpload.status, 415);

    // Online SQLite backup and restore verification
    const backupFile = path.join(directory, 'backup.db');
    await app.locals.db.backup(backupFile);
    const restoredDb = openDatabase(backupFile);
    try {
      const check = restoredDb.prepare('PRAGMA quick_check').get();
      assert.equal(check.quick_check, 'ok');
      const woCount = restoredDb.prepare('SELECT COUNT(*) AS count FROM work_orders').get().count;
      assert.equal(woCount, 1);
    } finally {
      restoredDb.close();
    }
    assert.ok(fs.existsSync(databasePath));
  });
});

test('forward-only migrations v11 to v14 preserve existing incidents, outages, and work orders without FK violations', () => {
  const Database = require(require.resolve('better-sqlite3', { paths: [path.resolve(__dirname, '../server')] }));
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aquaops-mig-'));
  const databasePath = path.join(directory, 'v11.db');
  const now = '2026-10-01T08:00:00.000Z';
  const closedAt = '2026-10-01T12:30:00.000Z';
  try {
    const legacy = new Database(databasePath);
    legacy.pragma('foreign_keys = ON');
    legacy.exec(`
      CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL);
      CREATE TABLE organizations (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT NOT NULL UNIQUE COLLATE NOCASE,
        status TEXT NOT NULL DEFAULT 'active', plan TEXT NOT NULL DEFAULT 'trial',
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE users (
        id TEXT PRIMARY KEY, organization_id TEXT NOT NULL DEFAULT 'org-default',
        email TEXT NOT NULL UNIQUE COLLATE NOCASE, password_hash TEXT NOT NULL, display_name TEXT NOT NULL,
        phone TEXT NOT NULL DEFAULT '', role TEXT NOT NULL, crew_id TEXT,
        account_status TEXT NOT NULL DEFAULT 'active', must_change_password INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE crews (
        id TEXT PRIMARY KEY, organization_id TEXT NOT NULL DEFAULT 'org-default',
        name TEXT NOT NULL, lead TEXT NOT NULL DEFAULT '', vehicle TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL, members INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL
      );
      CREATE TABLE network_assets (
        id TEXT PRIMARY KEY, organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
        asset_code TEXT NOT NULL, type TEXT NOT NULL, name TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'operational', condition TEXT NOT NULL DEFAULT 'unknown',
        address TEXT NOT NULL DEFAULT '', latitude REAL, longitude REAL,
        installed_at TEXT NOT NULL DEFAULT '', last_inspected_at TEXT NOT NULL DEFAULT '',
        next_service_at TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '',
        created_by TEXT NOT NULL REFERENCES users(id), created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      CREATE TABLE asset_events (
        id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, asset_id TEXT NOT NULL,
        event_type TEXT NOT NULL, summary TEXT NOT NULL, details TEXT NOT NULL DEFAULT '',
        performed_at TEXT NOT NULL, author_id TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE gis_addresses (
        organization_id TEXT NOT NULL, address TEXT NOT NULL, district TEXT NOT NULL,
        address_key TEXT NOT NULL, district_key TEXT NOT NULL, lat REAL NOT NULL, lng REAL NOT NULL,
        PRIMARY KEY (organization_id, address_key, district_key, lat, lng)
      );
      CREATE TABLE audit_events (
        id TEXT PRIMARY KEY, organization_id TEXT NOT NULL DEFAULT 'org-default',
        entity_type TEXT NOT NULL, entity_id TEXT NOT NULL, action TEXT NOT NULL,
        actor_id TEXT NOT NULL, details_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL
      );
      CREATE TABLE work_orders (
        id TEXT PRIMARY KEY, organization_id TEXT NOT NULL DEFAULT 'org-default',
        reference TEXT NOT NULL UNIQUE, category TEXT NOT NULL, description TEXT NOT NULL,
        address TEXT NOT NULL, reporter_name TEXT NOT NULL DEFAULT '', reporter_phone TEXT NOT NULL DEFAULT '',
        priority TEXT NOT NULL, status TEXT NOT NULL, assigned_crew_id TEXT,
        assigned_dispatcher_id TEXT, asset_id TEXT, client_request_id TEXT, service_account_id TEXT,
        source TEXT NOT NULL, latitude REAL, longitude REAL,
        created_by TEXT NOT NULL REFERENCES users(id), created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        revision INTEGER NOT NULL DEFAULT 1
      );
      CREATE TABLE outages (
        id TEXT PRIMARY KEY, organization_id TEXT NOT NULL DEFAULT 'org-default',
        title TEXT NOT NULL, address TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL CHECK (status IN ('scheduled', 'active', 'resolved')),
        impacted_customers INTEGER NOT NULL DEFAULT 0, start_at TEXT NOT NULL,
        estimated_restore_at TEXT NOT NULL DEFAULT '', latitude REAL, longitude REAL,
        created_by TEXT NOT NULL REFERENCES users(id), created_at TEXT NOT NULL, updated_at TEXT NOT NULL
      );
      ${fs.readFileSync(path.resolve(__dirname, '../server/incidents/schema.sql'), 'utf8')}
    `);
    for (let v = 1; v <= 11; v += 1) {
      legacy.prepare('INSERT INTO schema_migrations VALUES (?, ?, ?)').run(v, `legacy-v${v}`, now);
    }
    legacy.prepare("INSERT INTO organizations VALUES ('org-default', 'Demo Water', 'demo-water', 'active', 'trial', ?, ?)").run(now, now);
    legacy.prepare("INSERT INTO users VALUES ('u-1', 'org-default', 'disp@legacy.test', 'hash', 'Legacy Dispatcher', '', 'dispatcher', NULL, 'active', 0, ?, ?)").run(now, now);
    legacy.prepare("INSERT INTO crews VALUES ('c-1', 'org-default', 'Legacy Crew', 'Lead', 'V-1', 'available', 3, ?)").run(now);
    legacy.prepare("INSERT INTO incidents (id, organization_id, title, created_at, closed_at, created_by, revision) VALUES ('inc-open', 'org-default', 'Open main leak', ?, NULL, 'u-1', 2)").run(now);
    legacy.prepare("INSERT INTO incidents (id, organization_id, title, created_at, closed_at, created_by, revision) VALUES ('inc-closed', 'org-default', 'Past valve job', ?, ?, 'u-1', 3)").run(now, closedAt);
    legacy.prepare(`INSERT INTO work_orders (id, organization_id, reference, category, description, address, priority, status, source, created_by, created_at, updated_at, incident_id, revision)
      VALUES ('wo-1', 'org-default', 'WO-LEG-1', 'Leak', 'Legacy leak', 'Abaya 10', 'high', 'resolved', 'phone', 'u-1', ?, ?, 'inc-closed', 4)`).run(now, closedAt);
    legacy.prepare(`INSERT INTO outages (id, organization_id, incident_id, title, address, reason, status, impacted_customers, start_at, estimated_restore_at, created_by, created_at, updated_at)
      VALUES ('out-1', 'org-default', 'inc-open', 'Abaya shutdown', 'Abaya 10', 'Main break', 'active', 45, ?, '', 'u-1', ?, ?)`).run(now, now, now);
    legacy.prepare("INSERT INTO outage_addresses (outage_id, address, address_key, district, restored_at, restored_by) VALUES ('out-1', 'Abaya 10', 'abaya 10', 'Central', ?, 'u-1')").run(closedAt);
    legacy.prepare("INSERT INTO outage_addresses (outage_id, address, address_key, district, restored_at, restored_by) VALUES ('out-1', 'Abaya 12', 'abaya 12', 'Central', NULL, NULL)").run();
    legacy.close();

    // Run forward-only upgrade v11 -> v17
    const upgraded = openDatabase(databasePath);
    try {
      const maxVer = upgraded.prepare('SELECT MAX(version) AS v FROM schema_migrations').get().v;
      assert.equal(maxVer, 21);
      const fkViolations = upgraded.prepare('PRAGMA foreign_key_check').all();
      assert.equal(fkViolations.length, 0);

      const openInc = upgraded.prepare("SELECT * FROM incidents WHERE id = 'inc-open'").get();
      assert.equal(openInc.status, 'reported');
      assert.ok(openInc.reference.startsWith('INC-'));
      assert.equal(openInc.revision, 2);

      const closedInc = upgraded.prepare("SELECT * FROM incidents WHERE id = 'inc-closed'").get();
      assert.equal(closedInc.status, 'closed');
      assert.equal(closedInc.actual_resolution_at, closedAt);

      const outage = upgraded.prepare("SELECT * FROM outages WHERE id = 'out-1'").get();
      assert.equal(outage.outage_type, 'emergency');
      assert.equal(outage.status, 'active');
      assert.equal(outage.impacted_customers, 45);
      assert.equal(outage.revision, 1);

      const addresses = upgraded.prepare("SELECT * FROM outage_addresses WHERE outage_id = 'out-1' ORDER BY id").all();
      assert.equal(addresses.length, 2);
      assert.equal(addresses[0].restored_at, closedAt);
      assert.equal(addresses[1].restored_at, null);

      const wo = upgraded.prepare("SELECT * FROM work_orders WHERE id = 'wo-1'").get();
      assert.equal(wo.revision, 4);
      assert.equal(wo.resolved_at, closedAt);
    } finally {
      upgraded.close();
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
