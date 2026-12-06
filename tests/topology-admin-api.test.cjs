const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createApp } = require('../server/app');
const { hashPassword } = require('../server/security');

async function withServer(run) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aquaops-topo-test-'));
  const backupDirectory = path.join(directory, 'backups');
  const app = createApp({
    databasePath: path.join(directory, 'test.db'),
    backupDirectory
  });
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    await run({ app, baseUrl, backupDirectory });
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

test('admin manages topology, DB backups, and audit logs while residents and dispatchers remain role-scoped', async () => {
  await withServer(async ({ app, baseUrl }) => {
    const now = new Date().toISOString();
    const orgRow = app.locals.db.prepare('SELECT id FROM organizations LIMIT 1').get();
    const orgId = orgRow.id;
    const crewRow = app.locals.db.prepare('SELECT id FROM crews WHERE organization_id = ? LIMIT 1').get(orgId);
    const crewId = crewRow ? crewRow.id : null;

    const insertUser = app.locals.db.prepare(`
      INSERT INTO users (id, organization_id, email, password_hash, display_name, role, crew_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const adminId = randomUUID();
    const dispatcherId = randomUUID();
    const crewUserId = randomUUID();
    const residentAffectedId = randomUUID();
    const residentUnaffectedId = randomUUID();

    insertUser.run(adminId, orgId, 'admin@city.test', hashPassword('Admin-long-password!'), 'City Admin', 'admin', null, now, now);
    insertUser.run(dispatcherId, orgId, 'dispatch@city.test', hashPassword('Dispatch-long-pass!'), 'City Dispatcher', 'dispatcher', null, now, now);
    insertUser.run(crewUserId, orgId, 'crew@city.test', hashPassword('Crew-long-password!'), 'Crew Lead', 'crew', crewId, now, now);
    insertUser.run(residentAffectedId, orgId, 'affected@city.test', hashPassword('Resident-long-pass!'), 'Affected Resident', 'resident', null, now, now);
    insertUser.run(residentUnaffectedId, orgId, 'other@city.test', hashPassword('Resident-long-pass!'), 'Unaffected Resident', 'resident', null, now, now);

    const loginAs = async (email, password) => {
      const res = await json(baseUrl, '/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password })
      });
      assert.equal(res.response.status, 200);
      return { Authorization: `Bearer ${res.body.token}` };
    };

    const adminHeaders = await loginAs('admin@city.test', 'Admin-long-password!');
    const dispatchHeaders = await loginAs('dispatch@city.test', 'Dispatch-long-pass!');
    const crewHeaders = await loginAs('crew@city.test', 'Crew-long-password!');
    const affectedHeaders = await loginAs('affected@city.test', 'Resident-long-pass!');
    const unaffectedHeaders = await loginAs('other@city.test', 'Resident-long-pass!');

    // 1. Security checks: residents cannot read critical topology; dispatchers cannot call admin infra routes
    const resTopo = await json(baseUrl, '/api/network/topology', { headers: affectedHeaders });
    assert.equal(resTopo.response.status, 403);
    const dispAdminSys = await json(baseUrl, '/api/admin/system/overview', { headers: dispatchHeaders });
    assert.equal(dispAdminSys.response.status, 403);
    const dispBackup = await json(baseUrl, '/api/admin/system/backups', { method: 'POST', headers: dispatchHeaders });
    assert.equal(dispBackup.response.status, 403);

    // 2. Admin generates starter city network for Rudny
    const generated = await json(baseUrl, '/api/admin/network/generate-starter', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ centerLat: 52.9667, centerLng: 63.1167, cityName: 'Rudny' })
    });
    assert.equal(generated.response.status, 201);
    assert.ok(generated.body.importedNodes >= 20);
    assert.ok(generated.body.importedPipes >= 20);

    const topo = await json(baseUrl, '/api/network/topology', { headers: dispatchHeaders });
    assert.equal(topo.response.status, 200);
    const leakingPipe = topo.body.pipes.find((p) => p.code === 'P-1004');
    const centralTap = topo.body.nodes.find((n) => n.code === 'TAP-104');
    const eastTap = topo.body.nodes.find((n) => n.code === 'TAP-203');
    assert.ok(leakingPipe && centralTap && eastTap);

    // 3. Admin creates 2 service accounts linked to resident logins & auto-links them to taps
    const accAffected = await json(baseUrl, '/api/admin/service-accounts', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        accountNumber: 'RUD-001',
        customerName: 'Affected Resident',
        serviceAddress: 'Lenin St 42',
        contactUserId: residentAffectedId,
        location: centralTap.location
      })
    });
    assert.equal(accAffected.response.status, 201);

    const accUnaffected = await json(baseUrl, '/api/admin/service-accounts', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        accountNumber: 'RUD-002',
        customerName: 'Unaffected Resident',
        serviceAddress: 'East Ave 10',
        contactUserId: residentUnaffectedId,
        location: eastTap.location
      })
    });
    assert.equal(accUnaffected.response.status, 201);

    const autoLinked = await json(baseUrl, '/api/admin/network/auto-link-accounts', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ maxDistanceMeters: 100 })
    });
    assert.equal(autoLinked.response.status, 200);
    assert.equal(autoLinked.body.linked, 2);

    // 4. Dispatcher runs isolation trace on P-1004 -> gets exact valves + affected account
    const trace = await json(baseUrl, '/api/network/trace/isolation', {
      method: 'POST',
      headers: dispatchHeaders,
      body: JSON.stringify({ pipeId: leakingPipe.id })
    });
    assert.equal(trace.response.status, 200);
    assert.deepEqual(trace.body.valvesToClose.map((v) => v.code).sort(), ['VL-103', 'VL-106']);
    assert.equal(trace.body.affectedAccounts.length, 1);
    assert.equal(trace.body.affectedAccounts[0].id, accAffected.body.id);

    // 5. Dispatcher creates targeted outage from trace -> ONLY affected resident receives notification
    const outage = await json(baseUrl, '/api/outages', {
      method: 'POST',
      headers: dispatchHeaders,
      body: JSON.stringify({
        title: 'Emergency isolation P-1004',
        address: 'Lenin St 42',
        impactedCustomers: 1,
        affectedPipeIds: trace.body.affectedPipeIds,
        closedValveIds: trace.body.valvesToClose.map((v) => v.id),
        affectedAccountIds: trace.body.affectedAccounts.map((a) => a.id)
      })
    });
    assert.equal(outage.response.status, 201);
    assert.equal(outage.body.notificationDelivery.targeted, true);
    assert.equal(outage.body.notificationDelivery.recipientsCount, 1);

    const affectedNotifs = await json(baseUrl, '/api/notifications', { headers: affectedHeaders });
    const unaffectedNotifs = await json(baseUrl, '/api/notifications', { headers: unaffectedHeaders });
    assert.equal(affectedNotifs.body.length, 1);
    assert.equal(unaffectedNotifs.body.length, 0);

    // 6. Field crew verifies valve coordinates & updates valve state
    const valve = trace.body.valvesToClose[0];
    const verified = await json(baseUrl, `/api/network/nodes/${valve.id}/verify`, {
      method: 'POST',
      headers: crewHeaders,
      body: JSON.stringify({ valveState: 'closed', depthM: 2.05, notes: 'Closed on site by crew' })
    });
    assert.equal(verified.response.status, 200);
    assert.ok(verified.body.verifiedAt);
    assert.equal(verified.body.valveState, 'closed');

    // 7. Export GeoJSON & EPANET .inp
    const epanetRes = await fetch(`${baseUrl}/api/network/export/epanet`, { headers: dispatchHeaders });
    assert.equal(epanetRes.status, 200);
    const epanetText = await epanetRes.text();
    assert.match(epanetText, /\[PIPES\]/);

    // 8. Admin Infrastructure: system overview, integrity check, online backup create/list, audit logs
    const overview = await json(baseUrl, '/api/admin/system/overview', { headers: adminHeaders });
    assert.equal(overview.response.status, 200);
    assert.equal(overview.body.schemaVersion, 21);
    assert.equal(overview.body.counts.linkedServiceAccounts, 2);

    const check = await json(baseUrl, '/api/admin/system/integrity-check', { method: 'POST', headers: adminHeaders });
    assert.equal(check.response.status, 200);
    assert.equal(check.body.ok, true);

    const backup = await json(baseUrl, '/api/admin/system/backups', { method: 'POST', headers: adminHeaders });
    assert.equal(backup.response.status, 201);
    assert.ok(backup.body.sizeBytes > 0);

    const backupList = await json(baseUrl, '/api/admin/system/backups', { headers: adminHeaders });
    assert.equal(backupList.response.status, 200);
    assert.equal(backupList.body.length, 1);

    const audit = await json(baseUrl, '/api/admin/audit-logs?entityType=system', { headers: adminHeaders });
    assert.equal(audit.response.status, 200);
    assert.ok(audit.body.some((e) => e.action === 'integrity_check'));
    assert.ok(audit.body.some((e) => e.action === 'created'));
  });
});
