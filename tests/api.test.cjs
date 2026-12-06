const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createApp } = require('../server/app');
const { hashPassword } = require('../server/security');

async function withServer(run, options = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aquaops-test-'));
  const app = createApp({ databasePath: path.join(directory, 'test.db'), ...options });
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    await run({ app, baseUrl });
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

test('resident registration, authentication, and scoped work order flow', async () => {
  await withServer(async ({ baseUrl }) => {
    const credentials = {
      displayName: 'Test Resident', phone: '+1 555 0100',
      email: 'resident@example.test', password: 'A-long-test-password!'
    };
    const registered = await json(baseUrl, '/api/auth/register', { method: 'POST', body: JSON.stringify(credentials) });
    assert.equal(registered.response.status, 201);
    assert.equal(registered.body.user.role, 'resident');

    const login = await json(baseUrl, '/api/auth/login', { method: 'POST', body: JSON.stringify(credentials) });
    assert.equal(login.response.status, 200);
    const headers = { Authorization: `Bearer ${login.body.token}` };
    const pushToken = 'ExpoPushToken[test_device_token_12345]';
    const pushSubscription = await json(baseUrl, '/api/push-subscriptions', {
      method: 'PUT', headers, body: JSON.stringify({ pushToken, platform: 'android' })
    });
    assert.equal(pushSubscription.response.status, 200);
    const removedPushSubscription = await json(baseUrl, '/api/push-subscriptions', {
      method: 'DELETE', headers, body: JSON.stringify({ pushToken })
    });
    assert.equal(removedPushSubscription.response.status, 204);
    const created = await json(baseUrl, '/api/work-orders', {
      method: 'POST', headers: { ...headers, 'Idempotency-Key': 'resident-test-report-001' },
      body: JSON.stringify({
        reference: 'WO-TEST-RESIDENT', category: 'Leak', description: 'Water visible at the curb.',
        address: '100 Main Street', priority: 'critical', status: 'closed', source: 'web',
        location: { lat: 47.61, lng: -122.33 }
      })
    });
    assert.equal(created.response.status, 201);
    assert.equal(created.body.priority, 'normal');
    assert.equal(created.body.status, 'new');
    assert.equal(created.body.source, 'mobile');

    const replayed = await json(baseUrl, '/api/work-orders', {
      method: 'POST', headers: { ...headers, 'Idempotency-Key': 'resident-test-report-001' },
      body: JSON.stringify({
        reference: 'DIFFERENT-CLIENT-VALUE', category: 'Other', description: 'This retry must not create another row.',
        address: 'Another address', priority: 'low', status: 'new', source: 'web'
      })
    });
    assert.equal(replayed.response.status, 200);
    assert.equal(replayed.response.headers.get('idempotent-replay'), 'true');
    assert.equal(replayed.body.id, created.body.id);

    const list = await json(baseUrl, '/api/work-orders', { headers });
    assert.equal(list.body.length, 1);
    const forbidden = await json(baseUrl, '/api/outages', {
      method: 'POST', headers,
      body: JSON.stringify({ title: 'Test outage', address: 'North zone' })
    });
    assert.equal(forbidden.response.status, 403);
  });
});

test('dispatcher can publish outages and update work orders', async () => {
  await withServer(async ({ app, baseUrl }) => {
    const now = new Date().toISOString();
    app.locals.db.prepare(`
      INSERT INTO users (id, email, password_hash, display_name, role, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'dispatcher', ?, ?)
    `).run(randomUUID(), 'dispatch@example.test', hashPassword('Dispatcher-test-pass!'), 'Test Dispatcher', now, now);
    const login = await json(baseUrl, '/api/auth/login', {
      method: 'POST', body: JSON.stringify({ email: 'dispatch@example.test', password: 'Dispatcher-test-pass!' })
    });
    const headers = { Authorization: `Bearer ${login.body.token}` };
    const outage = await json(baseUrl, '/api/outages', {
      method: 'POST', headers,
      body: JSON.stringify({ title: 'Valve isolation', address: 'Central pressure zone', impactedCustomers: 12 })
    });
    assert.equal(outage.response.status, 201);
    assert.equal(outage.body.impactedCustomers, 12);
    const analytics = await json(baseUrl, '/api/analytics?days=7', { headers });
    assert.equal(analytics.response.status, 200);
    assert.equal(analytics.body.range.days, 7);
    assert.equal(analytics.body.daily.length, 7);
    assert.equal(analytics.body.priorities.length, 4);
    const dispatchable = await json(baseUrl, '/api/work-orders', {
      method: 'POST', headers,
      body: JSON.stringify({
        reference: 'IGNORED', category: 'Leak', description: 'Dispatch board assignment test.',
        address: 'North service zone', priority: 'high', status: 'new', source: 'phone'
      })
    });
    const manuallyAssigned = await json(baseUrl, `/api/work-orders/${dispatchable.body.id}/assign-crew`, {
      method: 'POST', headers, body: JSON.stringify({ crewId: 'crew-north', expectedRevision: dispatchable.body.revision })
    });
    assert.equal(manuallyAssigned.response.status, 200);
    assert.equal(manuallyAssigned.body.assignedCrewId, 'crew-north');
    assert.equal(manuallyAssigned.body.status, 'assigned');
    const manualAudit = await json(baseUrl, `/api/work-orders/${dispatchable.body.id}/audit`, { headers });
    assert.ok(manualAudit.body.some((event) => event.action === 'crew_dispatched'));
    const offlineAssignment = await json(baseUrl, `/api/work-orders/${dispatchable.body.id}/assign-crew`, {
      method: 'POST', headers, body: JSON.stringify({ crewId: 'crew-south', expectedRevision: manuallyAssigned.body.revision })
    });
    assert.equal(offlineAssignment.response.status, 409);
  });
});

test('administrator provisions, resets, and blocks staff accounts', async () => {
  await withServer(async ({ app, baseUrl }) => {
    const now = new Date().toISOString();
    const adminId = randomUUID();
    app.locals.db.prepare(`
      INSERT INTO users (id, email, password_hash, display_name, role, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'admin', ?, ?)
    `).run(adminId, 'admin@example.test', hashPassword('Administrator-test-pass!'), 'System Administrator', now, now);
    const adminLogin = await json(baseUrl, '/api/auth/login', {
      method: 'POST', body: JSON.stringify({ email: 'admin@example.test', password: 'Administrator-test-pass!' })
    });
    const adminHeaders = { Authorization: `Bearer ${adminLogin.body.token}` };
    const workspaceSettings = await json(baseUrl, '/api/admin/workspace-settings', {
      method: 'PUT', headers: adminHeaders,
      body: JSON.stringify({
        profile: 'astana', name: 'Astana', region: 'Kazakhstan',
        center: [51.1694, 71.4491], zoom: 12,
        networkUrl: '', networkSourceName: 'No utility network configured', networkSourceUrl: ''
      })
    });
    assert.equal(workspaceSettings.response.status, 200);
    assert.equal(workspaceSettings.body.name, 'Astana');
    const created = await json(baseUrl, '/api/admin/users', {
      method: 'POST', headers: adminHeaders,
      body: JSON.stringify({ displayName: 'Service Dispatcher', email: 'new-dispatch@example.test', role: 'dispatcher' })
    });
    assert.equal(created.response.status, 201);
    assert.equal(created.body.user.mustChangePassword, true);
    assert.ok(created.body.temporaryPassword.length >= 20);
    const staffLogin = await json(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'new-dispatch@example.test', password: created.body.temporaryPassword })
    });
    assert.equal(staffLogin.response.status, 200);
    const temporarySessionHeaders = { Authorization: `Bearer ${staffLogin.body.token}` };
    const restrictedWorkspace = await json(baseUrl, '/api/work-orders', { headers: temporarySessionHeaders });
    assert.equal(restrictedWorkspace.response.status, 428);
    const changedPassword = await json(baseUrl, '/api/auth/change-password', {
      method: 'POST', headers: temporarySessionHeaders,
      body: JSON.stringify({ currentPassword: created.body.temporaryPassword, newPassword: 'Permanent-staff-password!' })
    });
    assert.equal(changedPassword.response.status, 204);
    const openedWorkspace = await json(baseUrl, '/api/work-orders', { headers: temporarySessionHeaders });
    assert.equal(openedWorkspace.response.status, 200);
    const inheritedSettings = await json(baseUrl, '/api/workspace-settings', { headers: temporarySessionHeaders });
    assert.equal(inheritedSettings.body.region, 'Kazakhstan');
    const forbiddenSettingsUpdate = await json(baseUrl, '/api/admin/workspace-settings', {
      method: 'PUT', headers: temporarySessionHeaders,
      body: JSON.stringify({ name: 'Other', center: [0, 0], zoom: 10 })
    });
    assert.equal(forbiddenSettingsUpdate.response.status, 403);
    const blocked = await json(baseUrl, `/api/admin/users/${created.body.user.id}`, {
      method: 'PATCH', headers: adminHeaders, body: JSON.stringify({ accountStatus: 'blocked' })
    });
    assert.equal(blocked.body.accountStatus, 'blocked');
    const blockedSession = await json(baseUrl, '/api/auth/me', {
      headers: { Authorization: `Bearer ${staffLogin.body.token}` }
    });
    assert.equal(blockedSession.response.status, 401);
    const blockedLogin = await json(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'new-dispatch@example.test', password: 'Permanent-staff-password!' })
    });
    assert.equal(blockedLogin.response.status, 403);
    const selfBlock = await json(baseUrl, `/api/admin/users/${adminId}`, {
      method: 'PATCH', headers: adminHeaders, body: JSON.stringify({ accountStatus: 'blocked' })
    });
    assert.equal(selfBlock.response.status, 409);
  });
});

test('report chat, staff locations, and workload-aware crew assignment stay role scoped', async () => {
  await withServer(async ({ app, baseUrl }) => {
    const now = new Date().toISOString();
    const dispatcherId = randomUUID();
    const crewUserId = randomUUID();
    app.locals.db.prepare(`
      INSERT INTO users (id, email, password_hash, display_name, role, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'dispatcher', ?, ?)
    `).run(dispatcherId, 'ops@example.test', hashPassword('Operations-test-pass!'), 'Operations Dispatcher', now, now);
    app.locals.db.prepare(`
      INSERT INTO users (id, email, password_hash, display_name, role, crew_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'crew', 'crew-central', ?, ?)
    `).run(crewUserId, 'crew@example.test', hashPassword('Field-crew-test-pass!'), 'Central Crew Lead', now, now);

    const residentCredentials = {
      displayName: 'Report Customer', phone: '+7 700 000 0000',
      email: 'customer@example.test', password: 'Customer-test-pass!'
    };
    await json(baseUrl, '/api/auth/register', { method: 'POST', body: JSON.stringify(residentCredentials) });
    const residentLogin = await json(baseUrl, '/api/auth/login', { method: 'POST', body: JSON.stringify(residentCredentials) });
    const dispatcherLogin = await json(baseUrl, '/api/auth/login', {
      method: 'POST', body: JSON.stringify({ email: 'ops@example.test', password: 'Operations-test-pass!' })
    });
    const crewLogin = await json(baseUrl, '/api/auth/login', {
      method: 'POST', body: JSON.stringify({ email: 'crew@example.test', password: 'Field-crew-test-pass!' })
    });
    const residentHeaders = { Authorization: `Bearer ${residentLogin.body.token}` };
    const dispatcherHeaders = { Authorization: `Bearer ${dispatcherLogin.body.token}` };
    const crewHeaders = { Authorization: `Bearer ${crewLogin.body.token}` };

    const supportThread = await json(baseUrl, '/api/support/threads', {
      method: 'POST', headers: residentHeaders
    });
    assert.equal(supportThread.response.status, 201);
    const supportThreadId = supportThread.body.id;
    const supportMessage = await json(baseUrl, `/api/support/threads/${supportThreadId}/messages`, {
      method: 'POST', headers: residentHeaders,
      body: JSON.stringify({ body: 'Is the service desk open this afternoon?' })
    });
    assert.equal(supportMessage.response.status, 201);
    const crewSupport = await json(baseUrl, '/api/support/threads', { headers: crewHeaders });
    assert.equal(crewSupport.response.status, 403);
    const staffSupport = await json(baseUrl, '/api/support/threads', { headers: dispatcherHeaders });
    assert.equal(staffSupport.body[0].unreadCount, 1);
    const supportReply = await json(baseUrl, `/api/support/threads/${supportThreadId}/messages`, {
      method: 'POST', headers: dispatcherHeaders,
      body: JSON.stringify({ body: 'Yes. Dispatch is available all afternoon.' })
    });
    assert.equal(supportReply.response.status, 201);
    const closedSupport = await json(baseUrl, `/api/support/threads/${supportThreadId}`, {
      method: 'PATCH', headers: dispatcherHeaders,
      body: JSON.stringify({ status: 'closed', assignedToMe: true })
    });
    assert.equal(closedSupport.body.status, 'closed');
    assert.equal(closedSupport.body.assignedStaff.id, dispatcherId);
    const residentSupportMessages = await json(baseUrl, `/api/support/threads/${supportThreadId}/messages`, { headers: residentHeaders });
    assert.equal(residentSupportMessages.body.length, 2);

    const location = await json(baseUrl, '/api/operations/location', {
      method: 'PUT', headers: crewHeaders,
      body: JSON.stringify({ location: { lat: 51.1695, lng: 71.4492 }, accuracy: 15 })
    });
    assert.equal(location.response.status, 200);
    const forbiddenResidentLocation = await json(baseUrl, '/api/operations/locations', { headers: residentHeaders });
    assert.equal(forbiddenResidentLocation.response.status, 403);

    const created = await json(baseUrl, '/api/work-orders', {
      method: 'POST', headers: residentHeaders,
      body: JSON.stringify({
        reference: 'IGNORED', category: 'Leak', description: 'Water is rising beside the access road.',
        address: 'Central service district', location: { lat: 51.1696, lng: 71.4493 }
      })
    });
    const workOrderId = created.body.id;
    const attachmentForm = new FormData();
    attachmentForm.append('file', new Blob([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x00])
    ], { type: 'image/png' }), 'street-leak.png');
    const attachmentResponse = await fetch(`${baseUrl}/api/work-orders/${workOrderId}/attachments`, {
      method: 'POST', headers: residentHeaders, body: attachmentForm
    });
    assert.equal(attachmentResponse.status, 201);
    const attachment = await attachmentResponse.json();
    assert.equal(attachment.name, 'street-leak.png');
    const attachmentList = await json(baseUrl, `/api/work-orders/${workOrderId}/attachments`, { headers: dispatcherHeaders });
    assert.equal(attachmentList.body.length, 1);
    const attachmentContent = await fetch(`${baseUrl}/api/attachments/${attachment.id}/content`, { headers: dispatcherHeaders });
    assert.equal(attachmentContent.status, 200);
    assert.equal(attachmentContent.headers.get('content-type'), 'image/png');
    assert.equal((await attachmentContent.arrayBuffer()).byteLength, 12);
    const residentMessage = await json(baseUrl, `/api/work-orders/${workOrderId}/messages`, {
      method: 'POST', headers: residentHeaders, body: JSON.stringify({ body: 'Can you confirm that dispatch received this?', visibility: 'internal' })
    });
    assert.equal(residentMessage.response.status, 201);
    assert.equal(residentMessage.body.visibility, 'shared');

    const internalMessage = await json(baseUrl, `/api/work-orders/${workOrderId}/messages`, {
      method: 'POST', headers: dispatcherHeaders,
      body: JSON.stringify({ body: 'Internal valve isolation note for field staff.', visibility: 'internal' })
    });
    assert.equal(internalMessage.response.status, 201);
    const residentNotifications = await json(baseUrl, '/api/notifications', { headers: residentHeaders });
    assert.equal(residentNotifications.body.some((item) => item.body.includes('Internal valve isolation note')), false);
    const preferences = await json(baseUrl, '/api/notification-preferences', { headers: residentHeaders });
    assert.equal(preferences.body.messageAlerts, true);
    const updatedPreferences = await json(baseUrl, '/api/notification-preferences', {
      method: 'PUT', headers: residentHeaders,
      body: JSON.stringify({ outageAlerts: true, reportUpdates: true, messageAlerts: false })
    });
    assert.equal(updatedPreferences.body.messageAlerts, false);

    const conversations = await json(baseUrl, '/api/conversations', { headers: dispatcherHeaders });
    const conversation = conversations.body.find((item) => item.workOrder.id === workOrderId);
    assert.equal(conversation.unreadCount, 1);
    const suggestion = await json(baseUrl, `/api/work-orders/${workOrderId}/assignment-suggestion`, { headers: dispatcherHeaders });
    assert.equal(suggestion.body.recommended.crew.id, 'crew-central');
    const assigned = await json(baseUrl, `/api/work-orders/${workOrderId}/auto-assign`, {
      method: 'POST', headers: dispatcherHeaders, body: JSON.stringify({ expectedRevision: created.body.revision })
    });
    assert.equal(assigned.body.workOrder.assignedCrewId, 'crew-central');

    const crewOrders = await json(baseUrl, '/api/work-orders', { headers: crewHeaders });
    assert.equal(crewOrders.body.length, 1);
    const invalidJump = await json(baseUrl, `/api/work-orders/${workOrderId}`, {
      method: 'PATCH', headers: crewHeaders, body: JSON.stringify({ status: 'resolved', expectedRevision: assigned.body.workOrder.revision })
    });
    assert.equal(invalidJump.response.status, 403);
    const enRoute = await json(baseUrl, `/api/work-orders/${workOrderId}`, {
      method: 'PATCH', headers: crewHeaders, body: JSON.stringify({ status: 'en_route', expectedRevision: assigned.body.workOrder.revision })
    });
    assert.equal(enRoute.response.status, 200);

    const locations = await json(baseUrl, '/api/operations/locations', { headers: dispatcherHeaders });
    assert.equal(locations.body[0].crewId, 'crew-central');
    const stopped = await json(baseUrl, '/api/operations/location', { method: 'DELETE', headers: crewHeaders });
    assert.equal(stopped.response.status, 204);
    const locationsAfterStop = await json(baseUrl, '/api/operations/locations', { headers: dispatcherHeaders });
    assert.equal(locationsAfterStop.body.length, 0);
    const audit = await json(baseUrl, `/api/work-orders/${workOrderId}/audit`, { headers: dispatcherHeaders });
    assert.ok(audit.body.some((event) => event.action === 'auto_assigned'));
    assert.ok(audit.body.some((event) => event.action === 'message_sent'));
  });
});

test('organizations are onboarded independently and operational data stays tenant scoped', async () => {
  await withServer(async ({ baseUrl }) => {
    const onboard = (organizationName, organizationSlug, email) => json(baseUrl, '/api/onboarding/organizations', {
      method: 'POST',
      body: JSON.stringify({
        organizationName, organizationSlug, displayName: `${organizationName} Admin`,
        email, password: 'Organization-admin-pass!'
      })
    });
    const first = await onboard('North Utility', 'north-utility', 'admin@north.example');
    const second = await onboard('South Utility', 'south-utility', 'admin@south.example');
    assert.equal(first.response.status, 201);
    assert.equal(second.response.status, 201);
    assert.notEqual(first.body.organization.id, second.body.organization.id);
    const firstHeaders = { Authorization: `Bearer ${first.body.token}` };
    const secondHeaders = { Authorization: `Bearer ${second.body.token}` };

    const firstOrder = await json(baseUrl, '/api/work-orders', {
      method: 'POST', headers: firstHeaders,
      body: JSON.stringify({
        reference: 'IGNORED', category: 'Leak', description: 'North district hydrant leak.',
        address: 'North district', priority: 'high', status: 'new', source: 'phone'
      })
    });
    const secondOrder = await json(baseUrl, '/api/work-orders', {
      method: 'POST', headers: secondHeaders,
      body: JSON.stringify({
        reference: 'IGNORED', category: 'No water', description: 'South district supply interruption.',
        address: 'South district', priority: 'critical', status: 'triaged', source: 'phone'
      })
    });
    assert.equal(firstOrder.response.status, 201);
    assert.equal(secondOrder.response.status, 201);

    const thread = await json(baseUrl, '/api/communications/threads', {
      method: 'POST', headers: firstHeaders,
      body: JSON.stringify({ participantName: 'North resident', channel: 'phone' })
    });
    assert.equal(thread.response.status, 201);
    const linkOrder = (id) => json(baseUrl, '/api/communications/threads/' + thread.body.id, {
      method: 'PATCH', headers: firstHeaders, body: JSON.stringify({ linkedWorkOrderId: id })
    });
    assert.equal((await linkOrder(secondOrder.body.id)).response.status, 404);
    assert.equal((await linkOrder(firstOrder.body.id)).response.status, 200);

    const firstList = await json(baseUrl, '/api/work-orders', { headers: firstHeaders });
    const secondList = await json(baseUrl, '/api/work-orders', { headers: secondHeaders });
    assert.deepEqual(firstList.body.map((item) => item.id), [firstOrder.body.id]);
    assert.deepEqual(secondList.body.map((item) => item.id), [secondOrder.body.id]);
    const crossTenantOrder = await json(baseUrl, `/api/work-orders/${secondOrder.body.id}/audit`, { headers: firstHeaders });
    assert.equal(crossTenantOrder.response.status, 404);

    const adminHealth = await json(baseUrl, '/api/admin/diagnostics', { headers: firstHeaders });
    assert.equal(adminHealth.response.status, 200);
    assert.equal(adminHealth.body.schemaVersion, 21);
    assert.deepEqual(adminHealth.body.delivery, { queued: 0, failed: 0 });
    assert.equal((await json(baseUrl, '/api/admin/diagnostics')).response.status, 401);

    const firstCrews = await json(baseUrl, '/api/crews', { headers: firstHeaders });
    const secondCrews = await json(baseUrl, '/api/crews', { headers: secondHeaders });
    assert.deepEqual(firstCrews.body, []);
    assert.deepEqual(secondCrews.body, []);
    const otherCrew = await json(baseUrl, '/api/admin/crews', {
      method: 'POST', headers: secondHeaders, body: JSON.stringify({ name:'Second utility crew', members:2 })
    });
    assert.equal(otherCrew.response.status, 201);

    const addedCrew = await json(baseUrl, '/api/admin/crews', {
      method: 'POST', headers: firstHeaders,
      body: JSON.stringify({ name: 'Valve Response 4', lead: 'A. Stone', vehicle: 'Unit 44', members: 3 })
    });
    assert.equal(addedCrew.response.status, 201);
    const updatedCrew = await json(baseUrl, `/api/admin/crews/${addedCrew.body.id}`, {
      method: 'PATCH', headers: firstHeaders,
      body: JSON.stringify({ status: 'assigned', members: 4 })
    });
    assert.equal(updatedCrew.body.status, 'assigned');
    assert.equal(updatedCrew.body.members, 4);
    const crossTenantCrew = await json(baseUrl, `/api/admin/crews/${addedCrew.body.id}`, {
      method: 'PATCH', headers: secondHeaders, body: JSON.stringify({ status: 'offline' })
    });
    assert.equal(crossTenantCrew.response.status, 404);
    const crossTenantDispatch = await json(baseUrl, `/api/work-orders/${firstOrder.body.id}/assign-crew`, {
      method: 'POST', headers: firstHeaders, body: JSON.stringify({ crewId: otherCrew.body.id, expectedRevision: firstOrder.body.revision })
    });
    assert.equal(crossTenantDispatch.response.status, 404);

    const assetPayload = {
      code: 'VALVE-001', type: 'valve', name: 'Primary isolation valve',
      status: 'operational', condition: 'fair', address: 'District boundary',
      nextServiceAt: '2026-10-01', location: { lat: 51.1, lng: 71.4 }
    };
    const firstAsset = await json(baseUrl, '/api/assets', {
      method: 'POST', headers: firstHeaders, body: JSON.stringify(assetPayload)
    });
    const secondAsset = await json(baseUrl, '/api/assets', {
      method: 'POST', headers: secondHeaders, body: JSON.stringify(assetPayload)
    });
    assert.equal(firstAsset.response.status, 201);
    assert.equal(secondAsset.response.status, 201);
    assert.notEqual(firstAsset.body.id, secondAsset.body.id);
    const inspection = await json(baseUrl, `/api/assets/${firstAsset.body.id}/events`, {
      method: 'POST', headers: firstHeaders,
      body: JSON.stringify({ eventType: 'inspection', summary: 'Valve exercised successfully' })
    });
    assert.equal(inspection.response.status, 201);
    const firstAssets = await json(baseUrl, '/api/assets', { headers: firstHeaders });
    const secondAssets = await json(baseUrl, '/api/assets', { headers: secondHeaders });
    assert.equal(firstAssets.body[0].eventCount, 1);
    assert.equal(secondAssets.body[0].eventCount, 0);
    const crossTenantAsset = await json(baseUrl, `/api/assets/${secondAsset.body.id}/events`, { headers: firstHeaders });
    assert.equal(crossTenantAsset.response.status, 404);

    const serviceAccountPayload = {
      accountNumber: 'ACC-00142', customerName: 'Civic Library', customerType: 'government',
      status: 'past_due', serviceAddress: 'Central district 14', district: 'Central',
      phone: '+7 700 000 0142', email: 'library@example.test', balanceCents: 184500,
      meterSerial: 'MTR-00142', meterReading: 412.8, lastReadAt: '2026-07-12'
    };
    const firstServiceAccount = await json(baseUrl, '/api/admin/service-accounts', {
      method: 'POST', headers: firstHeaders, body: JSON.stringify(serviceAccountPayload)
    });
    const secondServiceAccount = await json(baseUrl, '/api/admin/service-accounts', {
      method: 'POST', headers: secondHeaders, body: JSON.stringify(serviceAccountPayload)
    });
    assert.equal(firstServiceAccount.response.status, 201);
    assert.equal(secondServiceAccount.response.status, 201);
    assert.notEqual(firstServiceAccount.body.id, secondServiceAccount.body.id);
    const accountSearch = await json(baseUrl, '/api/service-accounts?q=ACC-001&pageSize=10', { headers: firstHeaders });
    assert.equal(accountSearch.body.total, 1);
    assert.equal(accountSearch.body.items[0].accountNumber, serviceAccountPayload.accountNumber);
    assert.equal(accountSearch.body.summary.pastDue, 1);
    assert.equal(accountSearch.body.summary.outstandingCents, serviceAccountPayload.balanceCents);
    const nameTokenSearch = await json(baseUrl, '/api/service-accounts?q=Library', { headers: firstHeaders });
    assert.equal(nameTokenSearch.body.items[0].id, firstServiceAccount.body.id);
    const crossTenantAccount = await json(baseUrl, `/api/service-accounts/${secondServiceAccount.body.id}`, { headers: firstHeaders });
    assert.equal(crossTenantAccount.response.status, 404);

    const linkedOrder = await json(baseUrl, `/api/work-orders/${firstOrder.body.id}`, {
      method: 'PATCH', headers: firstHeaders,
      body: JSON.stringify({ assetId: firstAsset.body.id, serviceAccountId: firstServiceAccount.body.id, expectedRevision: firstOrder.body.revision })
    });
    assert.equal(linkedOrder.body.assetId, firstAsset.body.id);
    assert.equal(linkedOrder.body.serviceAccountId, firstServiceAccount.body.id);
    const crossTenantLink = await json(baseUrl, `/api/work-orders/${firstOrder.body.id}`, {
      method: 'PATCH', headers: firstHeaders, body: JSON.stringify({ assetId: secondAsset.body.id, expectedRevision: linkedOrder.body.revision })
    });
    assert.equal(crossTenantLink.response.status, 400);
    const crossTenantAccountLink = await json(baseUrl, `/api/work-orders/${firstOrder.body.id}`, {
      method: 'PATCH', headers: firstHeaders, body: JSON.stringify({ serviceAccountId: secondServiceAccount.body.id, expectedRevision: linkedOrder.body.revision })
    });
    assert.equal(crossTenantAccountLink.response.status, 400);

    const northResident = await json(baseUrl, '/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        organizationSlug: 'north-utility', displayName: 'North Customer',
        email: 'resident@north.example', phone: '+7 700 000 0101', password: 'Resident-account-pass!'
      })
    });
    assert.equal(northResident.response.status, 201);
    const northResidentLogin = await json(baseUrl, '/api/auth/login', {
      method: 'POST', body: JSON.stringify({ email: 'resident@north.example', password: 'Resident-account-pass!' })
    });
    const residentHeaders = { Authorization: `Bearer ${northResidentLogin.body.token}` };
    const residentReport = await json(baseUrl, '/api/work-orders', {
      method: 'POST', headers: residentHeaders,
      body: JSON.stringify({ reference: 'IGNORED', category: 'Meter issue', description: 'Meter display is blank.', address: 'North district 10' })
    });
    assert.equal(residentReport.response.status, 201);
    const northCustomers = await json(baseUrl, '/api/customers', { headers: firstHeaders });
    const southCustomers = await json(baseUrl, '/api/customers', { headers: secondHeaders });
    assert.equal(northCustomers.body.length, 1);
    assert.equal(northCustomers.body[0].openReports, 1);
    assert.equal(southCustomers.body.length, 0);

    const northDispatcher = await json(baseUrl, '/api/admin/users', {
      method: 'POST', headers: firstHeaders,
      body: JSON.stringify({ displayName: 'North Duty Dispatcher', email: 'duty@north.example', role: 'dispatcher' })
    });
    const dispatcherLogin = await json(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: 'duty@north.example', password: northDispatcher.body.temporaryPassword })
    });
    const dispatcherHeaders = { Authorization: `Bearer ${dispatcherLogin.body.token}` };
    const changedPassword = await json(baseUrl, '/api/auth/change-password', {
      method: 'POST', headers: dispatcherHeaders,
      body: JSON.stringify({ currentPassword: northDispatcher.body.temporaryPassword, newPassword: 'North-dispatcher-pass!' })
    });
    assert.equal(changedPassword.response.status, 204);
    const dispatcherLocation = await json(baseUrl, '/api/operations/location', {
      method: 'PUT', headers: dispatcherHeaders,
      body: JSON.stringify({ location: { lat: 51.11, lng: 71.41 }, accuracy: 15 })
    });
    assert.equal(dispatcherLocation.response.status, 403);
    const dispatcherSuggestion = await json(baseUrl, `/api/work-orders/${firstOrder.body.id}/dispatcher-suggestion`, { headers: firstHeaders });
    assert.equal(dispatcherSuggestion.body.recommended.user.id, northDispatcher.body.user.id);
    const routed = await json(baseUrl, `/api/work-orders/${firstOrder.body.id}/auto-route`, {
      method: 'POST', headers: firstHeaders, body: JSON.stringify({ expectedRevision: linkedOrder.body.revision })
    });
    assert.equal(routed.body.workOrder.assignedDispatcherId, northDispatcher.body.user.id);
    const northDispatchers = await json(baseUrl, '/api/dispatchers', { headers: firstHeaders });
    const southDispatchers = await json(baseUrl, '/api/dispatchers', { headers: secondHeaders });
    assert.equal(northDispatchers.body.length, 1);
    assert.equal(southDispatchers.body.length, 0);

    const firstAnalytics = await json(baseUrl, '/api/analytics?days=7', { headers: firstHeaders });
    const secondAnalytics = await json(baseUrl, '/api/analytics?days=7', { headers: secondHeaders });
    assert.equal(firstAnalytics.body.summary.received, 2);
    assert.equal(secondAnalytics.body.summary.received, 1);
    assert.ok(firstAnalytics.body.categories.some((item) => item.category === 'Leak'));
    assert.ok(firstAnalytics.body.categories.some((item) => item.category === 'Meter issue'));
    assert.equal(secondAnalytics.body.categories[0].category, 'No water');

    const firstUsers = await json(baseUrl, '/api/admin/users', { headers: firstHeaders });
    const secondUsers = await json(baseUrl, '/api/admin/users', { headers: secondHeaders });
    assert.equal(firstUsers.body.length, 3);
    assert.ok(firstUsers.body.every((user) => user.organizationId === first.body.organization.id));
    assert.ok(secondUsers.body.every((user) => user.organizationId === second.body.organization.id));
  }, { organizationSignup: 'open' });
});

test('district import, forward and reverse lookup are scoped to dispatcher organization', async () => {
  await withServer(async ({ app, baseUrl }) => {
    const db = app.locals.db;
    const stamp = new Date().toISOString();
    const { execFileSync } = require('node:child_process');
    const importFile = (file) => execFileSync('python3', [
      path.join(__dirname, '../server/gis/import_addresses.py'),
      db.name, 'demo-water', file, '--strict'
    ], { stdio: 'pipe' });
    const fixture = path.join(__dirname, 'fixtures/districts.csv');
    for (let attempt = 0; attempt < 2; attempt++) {
      assert.equal(JSON.parse(importFile(fixture)).stored, 4);
    }
    const bad = path.join(path.dirname(db.name), 'invalid.geojson');
    fs.writeFileSync(bad, JSON.stringify({ type: 'FeatureCollection', features: [] }));
    assert.throws(() => importFile(bad));
    db.prepare('INSERT INTO organizations VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      'org-other', 'Other utility', 'other-utility', 'active', 'trial', stamp, stamp);
    db.prepare("INSERT INTO gis_addresses (organization_id, address, district, address_key, district_key, lat, lng) VALUES ('org-other','Other address','District','учебная улица 4','district',52.971,63.117)").run();
    db.prepare(`INSERT INTO users (id,email,password_hash,display_name,role,created_at,updated_at)
      VALUES (?, ?, ?, ?, 'dispatcher', ?, ?)`).run(randomUUID(), 'gis@example.test', hashPassword('Dispatcher-test-pass!'), 'GIS Dispatcher', stamp, stamp);
    const login = await json(baseUrl, '/api/auth/login', { method: 'POST',
      body: JSON.stringify({email:'gis@example.test', password:'Dispatcher-test-pass!'}) });
    const headers = { Authorization: 'Bearer ' + login.body.token };
    const search = '/api/gis/addresses?' + new URLSearchParams({q:'ул. Учебная 4'});
    assert.equal((await json(baseUrl, search)).response.status, 401);
    const result = await json(baseUrl, search, {headers});
    assert.equal(result.response.status, 200);
    assert.deepEqual(result.body.map(row => row.address), ['Учебная улица, 4']);
    const nearest = await json(baseUrl, '/api/gis/nearest?lat=52.971&lng=63.117', {headers});
    assert.equal(nearest.body.distanceMeters, 0);
    assert.equal(nearest.body.address, 'Учебная улица, 4');
    assert.equal((await json(baseUrl, '/api/gis/nearest?lat=0&lng=0', {headers})).body, null);
    assert.equal((await json(baseUrl, '/api/gis/nearest?lat=&lng=0', {headers})).response.status, 400);
  });
});

test('a fresh deployment only accepts its first organization unless the host opts in', async () => {
  await withServer(async ({ app, baseUrl }) => {
    const getStatus = async () => (await json(baseUrl, '/api/onboarding/status')).body.allowed;
    const onboard = (slug) => json(baseUrl, '/api/onboarding/organizations', {
      method: 'POST',
      body: JSON.stringify({
        organizationName: slug, organizationSlug: slug, displayName: 'First operator',
        email: 'admin@' + slug + '.example', password: 'Organization-admin-pass!'
      })
    });
    assert.equal(await getStatus(), true);
    const attempts = await Promise.all([onboard('first-water'), onboard('second-water')]);
    assert.deepEqual(attempts.map(({ response }) => response.status).sort(), [201, 403]);
    assert.equal(app.locals.db.prepare('SELECT COUNT(*) AS count FROM users').get().count, 1);
    assert.equal(await getStatus(), false);
    assert.equal((await onboard('third-water')).response.status, 403);
  }, { organizationSignup: 'first' });
});
