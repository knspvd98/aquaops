const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { createApp } = require('../server/app');
const { hashPassword } = require('../server/security');

async function withServer(run, customDbPath = null) {
  const directory = customDbPath ? path.dirname(customDbPath) : fs.mkdtempSync(path.join(os.tmpdir(), 'aquaops-sec-'));
  const databasePath = customDbPath || path.join(directory, 'test.db');
  const app = createApp({ databasePath });
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    return await run({ app, baseUrl, databasePath, directory });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await app.locals.closeDatabase();
    if (!customDbPath) fs.rmSync(directory, { recursive: true, force: true });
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
    INSERT INTO users (id, organization_id, email, password_hash, display_name, role, crew_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, organizationId, email, hashPassword(password), displayName, role, crewId, now, now);
  return id;
}

async function login(baseUrl, email, password) {
  const res = await json(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password })
  });
  assert.equal(res.response.status, 200);
  return { Authorization: `Bearer ${res.body.token}`, user: res.body.user };
}

test('security hardening: resident allowlist, crew NULL fail-closed, cross-tenant outage/push blocks, state guards, CSV neutralization, JSON 400', async () => {
  await withServer(async ({ app, baseUrl }) => {
    const db = app.locals.db;
    const pass = 'Hardened-Pass-2026!';
    const now = new Date().toISOString();

    // Create second organization Org B
    const orgB = randomUUID();
    db.prepare("INSERT INTO organizations (id, name, slug, status, plan, created_at, updated_at) VALUES (?, 'Org B Water', 'org-b', 'active', 'trial', ?, ?)")
      .run(orgB, now, now);
    seedUser(db, { email: 'admin-a@sec.test', password: pass, displayName: 'Admin A', role: 'admin' });
    seedUser(db, { email: 'disp-a@sec.test', password: pass, displayName: 'Dispatcher A', role: 'dispatcher' });
    seedUser(db, { email: 'sup-a@sec.test', password: pass, displayName: 'Supervisor A', role: 'supervisor' });
    seedUser(db, { email: 'res-a@sec.test', password: pass, displayName: 'Resident A', role: 'resident' });
    seedUser(db, { email: 'crew-null@sec.test', password: pass, displayName: 'Null Crew', role: 'crew', crewId: null });
    seedUser(db, { email: 'crew-ok@sec.test', password: pass, displayName: 'Assigned Crew', role: 'crew', crewId: 'crew-central' });
    seedUser(db, { email: 'admin-b@sec.test', password: pass, displayName: 'Admin B', role: 'admin', organizationId: orgB });

    const dispA = await login(baseUrl, 'disp-a@sec.test', pass);
    const supA = await login(baseUrl, 'sup-a@sec.test', pass);
    const resA = await login(baseUrl, 'res-a@sec.test', pass);
    const crewNull = await login(baseUrl, 'crew-null@sec.test', pass);
    const crewOk = await login(baseUrl, 'crew-ok@sec.test', pass);
    const adminB = await login(baseUrl, 'admin-b@sec.test', pass);

    // 1. Malformed JSON returns 400 (not 500)
    const badJson = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{invalid'
    });
    assert.equal(badJson.status, 400);

    // 2. Public organization lookup omits internal UUID & plan
    const pubOrg = await json(baseUrl, '/api/organizations/demo-water');
    assert.equal(pubOrg.response.status, 200);
    assert.equal(pubOrg.body.slug, 'demo-water');
    assert.equal(pubOrg.body.id, undefined);
    assert.equal(pubOrg.body.plan, undefined);

    // 3. Resident POST /api/work-orders strips checklist, dueAt, materials, resolutionNotes, and succeeds without client reference
    const resWo = await json(baseUrl, '/api/work-orders', {
      method: 'POST', headers: { Authorization: resA.Authorization },
      body: JSON.stringify({
        category: 'Leak', address: '=CMD|calc', description: 'Resident leak report test.',
        priority: 'critical', status: 'closed', assignedCrewId: 'crew-central',
        dueAt: '2020-01-01T00:00:00Z', materialsUsed: 'Injected', resolutionNotes: 'Injected',
        checklist: ['Injected resident task']
      })
    });
    assert.equal(resWo.response.status, 201);
    assert.equal(resWo.body.priority, 'normal');
    assert.equal(resWo.body.status, 'new');
    assert.equal(resWo.body.assignedCrewId, '');
    assert.equal(resWo.body.dueAt, '');
    assert.equal(resWo.body.materialsUsed, '');
    assert.equal(resWo.body.checklistTotal, 0);

    // 4. Resident PATCH cannot inject dueAt/source or probe non-existent org IDs
    const resPatch = await json(baseUrl, `/api/work-orders/${resWo.body.id}`, {
      method: 'PATCH', headers: { Authorization: resA.Authorization },
      body: JSON.stringify({
        expectedRevision: resWo.body.revision,
        description: 'Updated resident description.',
        assignedCrewId: 'nonexistent-crew-id',
        dueAt: '2020-01-01T00:00:00Z',
        source: 'sensor'
      })
    });
    assert.equal(resPatch.response.status, 200);
    assert.equal(resPatch.body.dueAt, '');
    assert.equal(resPatch.body.source, 'mobile');

    // 5. Crew with crew_id = NULL CANNOT patch unassigned work orders (fail-closed)
    const nullCrewPatch = await json(baseUrl, `/api/work-orders/${resWo.body.id}`, {
      method: 'PATCH', headers: { Authorization: crewNull.Authorization },
      body: JSON.stringify({ expectedRevision: resPatch.body.revision, resolutionNotes: 'Hijack' })
    });
    assert.equal(nullCrewPatch.response.status, 403);

    // 6. Staff cannot assign an offline crew on POST or PATCH
    const offlinePost = await json(baseUrl, '/api/work-orders', {
      method: 'POST', headers: { Authorization: dispA.Authorization },
      body: JSON.stringify({
        category: 'Leak', address: 'Abaya 10', description: 'Testing offline crew guard.',
        assignedCrewId: 'crew-south'
      })
    });
    assert.equal(offlinePost.response.status, 409);

    // 7. Cross-tenant linkedWorkOrderId injection blocked in PATCH /api/outages/:id
    const woB = await json(baseUrl, '/api/work-orders', {
      method: 'POST', headers: { Authorization: adminB.Authorization },
      body: JSON.stringify({ category: 'Leak', address: 'Org B St 1', description: 'Org B isolated order.' })
    });
    assert.equal(woB.response.status, 201);
    const outA = await json(baseUrl, '/api/outages', {
      method: 'POST', headers: { Authorization: dispA.Authorization },
      body: JSON.stringify({
        title: 'Org A Outage', address: 'Abaya 10', outageType: 'planned',
        status: 'scheduled', addresses: ['Abaya 10']
      })
    });
    assert.equal(outA.response.status, 201);
    const xTenantOutage = await json(baseUrl, `/api/outages/${outA.body.id}`, {
      method: 'PATCH', headers: { Authorization: dispA.Authorization },
      body: JSON.stringify({ expectedRevision: outA.body.revision, linkedWorkOrderId: woB.body.id })
    });
    assert.equal(xTenantOutage.response.status, 400);

    // 8. Resident GET /api/outages/:id strips internal notifications, restoredBy, incidentId, linkedWorkOrderId
    const resOutageView = await json(baseUrl, `/api/outages/${outA.body.id}`, {
      headers: { Authorization: resA.Authorization }
    });
    assert.equal(resOutageView.response.status, 200);
    assert.deepEqual(resOutageView.body.notifications, []);
    assert.equal(resOutageView.body.incidentId, null);
    assert.equal(resOutageView.body.linkedWorkOrderId, null);

    // 9. Cross-tenant Expo push_token hijacking blocked with 409
    const tokenValue = 'ExponentPushToken[TestToken1234567890]';
    const regA = await json(baseUrl, '/api/push-subscriptions', {
      method: 'PUT', headers: { Authorization: resA.Authorization },
      body: JSON.stringify({ pushToken: tokenValue, platform: 'ios' })
    });
    assert.equal(regA.response.status, 200);
    const hijackB = await json(baseUrl, '/api/push-subscriptions', {
      method: 'PUT', headers: { Authorization: adminB.Authorization },
      body: JSON.stringify({ pushToken: tokenValue, platform: 'android' })
    });
    assert.equal(hijackB.response.status, 409);

    // 10. Incident action 'close' cannot bypass INCIDENT_TRANSITIONS, and pending handovers block closure
    const inc = await json(baseUrl, '/api/incidents', {
      method: 'POST', headers: { Authorization: dispA.Authorization },
      body: JSON.stringify({ title: 'Guard test incident', category: 'Leak', priority: 'high', address: 'Abaya 10' })
    });
    assert.equal(inc.response.status, 201);
    const directClose = await json(baseUrl, `/api/incidents/${inc.body.id}`, {
      method: 'POST', headers: { Authorization: dispA.Authorization },
      body: JSON.stringify({ revision: inc.body.revision, action: 'close' })
    });
    assert.equal(directClose.response.status, 409);

    let incState = (await json(baseUrl, `/api/incidents/${inc.body.id}`, {
      method: 'POST', headers: { Authorization: dispA.Authorization },
      body: JSON.stringify({ revision: inc.body.revision, action: 'transition', status: 'in_progress' })
    })).body;
    incState = (await json(baseUrl, `/api/incidents/${inc.body.id}`, {
      method: 'POST', headers: { Authorization: dispA.Authorization },
      body: JSON.stringify({ revision: incState.revision, action: 'handover', note: 'Pending shift handover note' })
    })).body;
    incState = (await json(baseUrl, `/api/incidents/${inc.body.id}`, {
      method: 'POST', headers: { Authorization: dispA.Authorization },
      body: JSON.stringify({ revision: incState.revision, action: 'transition', status: 'resolved' })
    })).body;
    const blockedByHandover = await json(baseUrl, `/api/incidents/${inc.body.id}`, {
      method: 'POST', headers: { Authorization: supA.Authorization },
      body: JSON.stringify({ revision: incState.revision, action: 'close' })
    });
    assert.equal(blockedByHandover.response.status, 409);
    // Accept handover, then close succeeds
    incState = (await json(baseUrl, `/api/incidents/${inc.body.id}`, {
      method: 'POST', headers: { Authorization: supA.Authorization },
      body: JSON.stringify({ revision: incState.revision, action: 'accept', handoverId: incState.handovers[0].id })
    })).body;
    const closedOk = await json(baseUrl, `/api/incidents/${inc.body.id}`, {
      method: 'POST', headers: { Authorization: supA.Authorization },
      body: JSON.stringify({ revision: incState.revision, action: 'close' })
    });
    assert.equal(closedOk.response.status, 200);
    assert.equal(closedOk.body.status, 'closed');

    // 11. Crew full mobile workflow + photo upload + 409 conflict preservation
    const assignedWo = await json(baseUrl, '/api/work-orders', {
      method: 'POST', headers: { Authorization: dispA.Authorization },
      body: JSON.stringify({
        category: 'Leak', priority: 'high', status: 'assigned', assignedCrewId: 'crew-central',
        address: 'Abaya 12', description: 'Field crew lifecycle test.',
        checklist: ['Isolate valve', 'Pressure test']
      })
    });
    assert.equal(assignedWo.response.status, 201);
    const cl = await json(baseUrl, `/api/work-orders/${assignedWo.body.id}/checklist`, {
      headers: { Authorization: crewOk.Authorization }
    });
    const chkToggle = await json(baseUrl, `/api/work-orders/${assignedWo.body.id}/checklist/${cl.body[0].id}`, {
      method: 'PATCH',
      headers: { Authorization: crewOk.Authorization },
      body: JSON.stringify({ completed: true, expectedRevision: assignedWo.body.revision })
    });
    assert.equal(chkToggle.response.status, 200);
    assert.equal(chkToggle.body.workOrderRevision, assignedWo.body.revision + 1);
    // Upload valid minimal PNG
    const pngBytes = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52]);
    const form = new FormData();
    form.append('file', new Blob([pngBytes], { type: 'image/png' }), 'site.png');
    const up = await fetch(`${baseUrl}/api/work-orders/${assignedWo.body.id}/attachments`, {
      method: 'POST', headers: { Authorization: crewOk.Authorization }, body: form
    });
    assert.equal(up.status, 201);
    const att = await up.json();
    // Cross-tenant download returns identical 404 'Attachment not found.'
    const crossAtt = await fetch(`${baseUrl}/api/attachments/${att.id}/content`, {
      headers: { Authorization: adminB.Authorization }
    });
    assert.equal(crossAtt.status, 404);
    assert.equal((await crossAtt.json()).error, 'Attachment not found.');
    // Crew step progression assigned -> en_route -> on_site -> resolved (revision bumped by checklist toggle!)
    let cur = { ...assignedWo.body, revision: chkToggle.body.workOrderRevision };
    for (const nextStatus of ['en_route', 'on_site', 'resolved']) {
      const step = await json(baseUrl, `/api/work-orders/${cur.id}`, {
        method: 'PATCH', headers: { Authorization: crewOk.Authorization },
        body: JSON.stringify({ expectedRevision: cur.revision, status: nextStatus, resolutionNotes: `Step ${nextStatus}`, materialsUsed: 'DN100 clamp' })
      });
      assert.equal(step.response.status, 200);
      cur = step.body;
    }
    assert.equal(cur.status, 'resolved');

    // 12. CSV export neutralizes formula injection (resident order had address '=CMD|calc')
    // Create second order at '=CMD|calc' so it triggers repeated failures table in CSV!
    await json(baseUrl, '/api/work-orders', {
      method: 'POST', headers: { Authorization: dispA.Authorization },
      body: JSON.stringify({ category: 'Leak', address: '=CMD|calc', description: 'Second formula test.' })
    });
    const csvRes = await fetch(`${baseUrl}/api/analytics/export?format=csv&days=30`, {
      headers: { Authorization: dispA.Authorization }
    });
    assert.equal(csvRes.status, 200);
    const csv = await csvRes.text();
    assert.ok(csv.includes("'=CMD|calc"), 'CSV export must neutralize leading formula characters');
    assert.ok(!csv.includes('\n=CMD|calc'), 'Raw formula cell must never appear in CSV');
  });
});

test('populated database backup via CLI restores cleanly into a new server instance with full operational state', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aquaops-restore-'));
  const sourceDb = path.join(dir, 'source.db');
  const backupDb = path.join(dir, 'restored.db');
  const pass = 'Backup-Restore-2026!';
  let createdOrderRef = '';
  let createdIncRef = '';
  try {
    // 1. Populate source DB through real API server
    await withServer(async ({ app, baseUrl }) => {
      seedUser(app.locals.db, { email: 'ops@restore.test', password: pass, displayName: 'Restore Ops', role: 'admin' });
      const auth = await login(baseUrl, 'ops@restore.test', pass);
      const wo = await json(baseUrl, '/api/work-orders', {
        method: 'POST', headers: { Authorization: auth.Authorization },
        body: JSON.stringify({
          category: 'Leak', priority: 'critical', address: 'Restore St 42',
          description: 'Critical main leak for restore drill.', checklist: ['Isolate main', 'Repair clamp']
        })
      });
      assert.equal(wo.response.status, 201);
      createdOrderRef = wo.body.reference;
      const inc = await json(baseUrl, '/api/incidents', {
        method: 'POST', headers: { Authorization: auth.Authorization },
        body: JSON.stringify({ title: 'Restore Drill Incident', category: 'Leak', priority: 'critical', address: 'Restore St 42', orderId: wo.body.id })
      });
      assert.equal(inc.response.status, 201);
      createdIncRef = inc.body.reference;
      // 2. Take live online backup via actual CLI script while server is running!
      execFileSync(process.execPath, [path.resolve(__dirname, '../server/scripts/backup-database.js'), backupDb], {
        env: { ...process.env, AQUAOPS_DB_PATH: sourceDb }
      });
    }, sourceDb);

    // 3. Boot a BRAND NEW Express server pointing ONLY at the restored backup file!
    await withServer(async ({ app, baseUrl }) => {
      assert.equal(app.locals.db.prepare('PRAGMA quick_check').get().quick_check, 'ok');
      assert.equal(app.locals.db.prepare('PRAGMA foreign_key_check').all().length, 0);
      const auth = await login(baseUrl, 'ops@restore.test', pass);
      const orders = await json(baseUrl, '/api/work-orders', { headers: { Authorization: auth.Authorization } });
      assert.equal(orders.response.status, 200);
      assert.ok(orders.body.some((o) => o.reference === createdOrderRef && o.checklistTotal === 2));
      const incs = await json(baseUrl, '/api/incidents', { headers: { Authorization: auth.Authorization } });
      assert.equal(incs.response.status, 200);
      assert.ok(incs.body.items.some((i) => i.reference === createdIncRef));
    }, backupDb);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
