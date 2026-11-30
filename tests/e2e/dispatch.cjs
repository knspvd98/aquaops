const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { createServer } = require('node:http');
const { chromium } = require('playwright');
const { createApp } = require('../../server/app');
const { hashPassword } = require('../../server/security');
const express = require(require.resolve('express', { paths: [path.resolve(__dirname, '../../server')] }));

test('full operational lifecycle: intake, verified address, incident lifecycle, partial restoration, crew work, handover, concurrency, and reporting', async () => {
  const root = path.resolve(__dirname, '../..');
  const directory = mkdtempSync(path.join(tmpdir(), 'dispatch-e2e-'));
  const databasePath = path.join(directory, 'test.db');
  const api = createApp({ databasePath });
  const site = express();
  site.use(express.static(path.join(root, 'dist')));
  site.use(api);
  const server = createServer(site);
  let browser;
  try {
    const secret = randomUUID();
    const now = new Date().toISOString();
    api.locals.db.prepare(`INSERT INTO users(id,email,password_hash,display_name,role,created_at,updated_at)
      VALUES(?,?,?,?,'dispatcher',?,?)`).run(randomUUID(), 'dispatcher@example.test', hashPassword(secret), 'Test Dispatcher', now, now);
    execFileSync('python3', [path.join(root, 'server/gis/import_addresses.py'), databasePath, 'demo-water',
      path.join(root, 'tests/fixtures/districts.csv'), '--strict']);
    await new Promise((resolve, reject) => server.once('error', reject).listen(8787, '127.0.0.1', resolve));
    browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));

    await page.goto('http://127.0.0.1:8787', { waitUntil: 'domcontentloaded' });
    await page.locator('#topbar-tools summary').click();
    await page.locator('#auth-action').click();
    const login = page.locator('#login-form');
    await login.locator('[name=email]').fill('dispatcher@example.test');
    await login.locator('[name=password]').fill(secret);
    await login.locator('[type=submit]').click();
    await page.getByText('Test Dispatcher', { exact: true }).first().waitFor();

    // Persistent draft recovery across reload
    await page.locator('#new-work-order').click();
    const form = page.locator('#work-order-form');
    await form.locator('[name=description]').fill('Call details in progress');
    await page.waitForTimeout(450);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('#new-work-order').click();
    await page.waitForFunction(() => globalThis.document.querySelector('#work-order-form [name=description]')?.value === 'Call details in progress');
    assert.equal(await form.locator('[name=description]').inputValue(), 'Call details in progress');

    // Select verified GIS address and create work order
    await form.locator('[name=address]').fill('ул. Учебная 4');
    await form.locator('[data-address-picker]').getByRole('button', { name: /Учебная улица, 4/ }).click();
    assert.equal(await form.locator('[name=latitude]').inputValue(), '52.971');
    await form.locator('[name=description]').fill('Water reported at the test service address.');
    await form.locator('[name=reporterName]').fill('Test caller');
    await form.locator('[name=reporterPhone]').fill('5550100');
    await form.locator('[type=submit]').click();
    await page.locator('#desk-address').getByText(/Учебная улица, 4/).waitFor();

    // Add field checklist item directly from 3-pane inspector
    await page.locator('#desk-checklist-form [name=label]').fill('Isolate upstream valve');
    await page.locator('#desk-checklist-form button[type=submit]').click();
    await page.locator('#desk-checklist-items').getByText('Isolate upstream valve').waitFor();

    // Assign field crew with optimistic concurrency revision
    await page.locator('#desk-crew').selectOption('crew-north');
    await page.locator('#desk-assign').click();
    await page.getByText(/North response dispatched to/).first().waitFor();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('.desk-row').filter({ hasText: 'North response' }).waitFor();
    assert.equal(await page.locator('#desk-crew').inputValue(), 'crew-north');
    assert.equal(api.locals.db.prepare('SELECT assigned_crew_id FROM work_orders').get().assigned_crew_id, 'crew-north');

    // Log second related resident call with idempotency verification
    await page.locator('.report-log summary').first().click();
    await page.locator('.report-log [name=summary]').fill('Second caller reports the same interruption.');
    await page.locator('.report-log button[type=submit]').click();
    await page.locator('.report-log li').getByText('Second caller reports the same interruption.').waitFor();
    assert.equal(api.locals.db.prepare('SELECT COUNT(*) AS n FROM work_orders').get().n, 1);
    const logged = api.locals.db.prepare('SELECT * FROM resident_reports').get();
    const replay = await page.evaluate(async ({ order, key, address, summary }) => {
      const options = {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + sessionStorage.getItem('aquaops.session'),
          'Idempotency-Key': key,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ address, summary })
      };
      const response = await fetch('/api/work-orders/' + order + '/related-reports', options);
      return response.status;
    }, { order: logged.work_order_id, key: logged.submission_key, address: logged.address, summary: logged.summary });
    assert.equal(replay, 200);
    assert.equal(api.locals.db.prepare('SELECT COUNT(*) AS n FROM resident_reports').get().n, 1);

    // Open full-page Incidents workspace from Dispatch Desk
    await page.locator('#incident-register').click();
    const workspace = page.locator('#incident-workspace');
    await workspace.waitFor();
    await workspace.locator('#inc-new-toggle').click();
    await workspace.locator('#inc-create-form [name=title]').fill('Distribution main repair');
    await workspace.locator('#inc-create-form button[type=submit]').click();
    await workspace.locator('#inc-title').getByText('Distribution main repair').waitFor();

    // Advance incident lifecycle: Reported -> Verified -> In Progress
    await workspace.locator('#inc-lifecycle-bar').getByRole('button', { name: 'Verified' }).click();
    await workspace.locator('#inc-status-pill').getByText('Verified').waitFor();
    await workspace.locator('#inc-lifecycle-bar').getByRole('button', { name: 'In progress' }).click();
    await workspace.locator('#inc-status-pill').getByText('In progress').waitFor();

    // Record district interruption & perform partial per-address restoration
    await workspace.getByRole('tab', { name: 'Situation' }).click();
    await workspace.locator('#inc-outage-toggle').click();
    await workspace.locator('#inc-outage-form [name=title]').fill('Main isolation');
    await workspace.locator('#inc-outage-form [name=district]').selectOption('Учебный микрорайон');
    await workspace.locator('#inc-outage-form button[type=submit]').click();
    await workspace.getByText(/Main isolation.*0\/3 restored/).waitFor();
    await workspace.getByRole('button', { name: 'Restore address' }).first().click();
    await workspace.getByText(/Main isolation.*1\/3 restored/).waitFor();

    // Shift handover note
    await workspace.getByRole('tab', { name: 'Activity and handover' }).click();
    await workspace.locator('#inc-handover-form [name=note]').fill('Two service connections still isolated.');
    await workspace.locator('#inc-handover-form button[type=submit]').click();
    await workspace.getByText(/Two service connections still isolated/).waitFor();
    assert.equal(api.locals.db.prepare('SELECT status FROM outages').get().status, 'active');

    // Stale incident revision rejected with 409
    const id = api.locals.db.prepare('SELECT id FROM incidents').get().id;
    const stale = await page.evaluate(async (incidentId) => {
      const r = await fetch('/api/incidents/' + incidentId, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + sessionStorage.getItem('aquaops.session') },
        body: JSON.stringify({ revision: 1, action: 'close' })
      });
      return r.status;
    }, id);
    assert.equal(stale, 409);

    // Navigate back to Dispatch Desk -> Conversation
    await page.locator('[data-view="desk"]').click();
    await page.locator('#desk-thread').click();
    await page.locator('[data-section="messages"].is-active').waitFor();

    // Finish repair from separate field crew session with mandatory expectedRevision, accept handover, restore remaining addresses, close incident
    const staffToken = await page.evaluate(() => sessionStorage.getItem('aquaops.session'));
    const apiCall = async (route, method, token, body) => {
      const response = await fetch('http://127.0.0.1:8787/api' + route, {
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: 'Bearer ' + token } : {})
        },
        ...(body ? { body: JSON.stringify(body) } : {})
      });
      return { status: response.status, body: await response.json().catch(() => ({})) };
    };
    for (const [email, role, crew] of [['incoming@example.test', 'dispatcher', null], ['field@example.test', 'crew', 'crew-north']]) {
      api.locals.db.prepare('INSERT INTO users(id,email,password_hash,display_name,role,crew_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)')
        .run(randomUUID(), email, hashPassword(secret), email.split('@')[0], role, crew, now, now);
    }
    const loginAs = async (email) => (await apiCall('/auth/login', 'POST', null, { email, password: secret })).body.token;
    const crewToken = await loginAs('field@example.test');
    const incoming = await loginAs('incoming@example.test');

    const jobs = await apiCall('/work-orders', 'GET', crewToken);
    let activeJob = jobs.body.find((job) => job.id === logged.work_order_id);
    assert.ok(activeJob);
    const route = '/work-orders/' + logged.work_order_id;
    const staleRev = activeJob.revision;

    for (const status of ['en_route', 'on_site']) {
      const step = await apiCall(route, 'PATCH', crewToken, { status, expectedRevision: activeJob.revision });
      assert.equal(step.status, 200);
      activeJob = step.body;
    }
    // Staff using stale revision must get 409 with current state
    const staleStaffEdit = await apiCall(route, 'PATCH', staffToken, { expectedRevision: staleRev, status: 'assigned' });
    assert.equal(staleStaffEdit.status, 409);
    assert.equal(staleStaffEdit.body.code, 'REVISION_CONFLICT');
    assert.equal(staleStaffEdit.body.current.status, 'on_site');

    // Crew posts internal note & resolves work order with resolution notes and materials
    assert.equal((await apiCall(route + '/messages', 'POST', crewToken, { body: 'Inspected main and replaced valve seal.', visibility: 'internal' })).status, 201);
    const resolvedStep = await apiCall(route, 'PATCH', crewToken, {
      status: 'resolved',
      resolutionNotes: 'Replaced 200mm collar seal and verified line pressure.',
      materialsUsed: '1x 200mm stainless clamp',
      expectedRevision: activeJob.revision
    });
    assert.equal(resolvedStep.status, 200);
    activeJob = resolvedStep.body;

    // Incoming dispatcher accepts handover, restores remaining addresses, resolves & closes incident
    let incident = (await apiCall('/incidents/' + id, 'GET', incoming)).body;
    const transmit = (token, data) => apiCall('/incidents/' + id, 'POST', token, { revision: incident.revision, ...data });
    assert.equal((await transmit(incoming, { action: 'close' })).status, 409);
    const handoverId = incident.handovers[0].id;
    assert.equal((await transmit(staffToken, { action: 'accept', handoverId })).status, 409);
    incident = (await transmit(incoming, { action: 'accept', handoverId })).body;
    assert.equal(incident.handovers[0].acceptedBy, 'incoming');

    for (const point of incident.outages[0].addresses.filter((item) => !item.restoredAt)) {
      incident = (await transmit(incoming, { action: 'restore', addressId: point.id })).body;
    }
    assert.equal(incident.outages[0].status, 'resolved');

    const closedOrder = await apiCall(route, 'PATCH', incoming, { status: 'closed', expectedRevision: activeJob.revision });
    assert.equal(closedOrder.status, 200);
    incident = (await transmit(incoming, { action: 'transition', status: 'resolved', rootCause: 'Worn gasket', resolutionSummary: 'Clamp installed and flushed.' })).body;
    assert.equal(incident.status, 'resolved');
    incident = (await transmit(incoming, { action: 'transition', status: 'closed' })).body;
    assert.equal(incident.status, 'closed');
    assert.ok(incident.closedAt);
    assert.equal(incident.work[0].status, 'closed');
    assert.equal(incident.reports[0].summary, logged.summary);

    // Verify Reporting view renders real operational metrics without errors
    await page.locator('[data-view="analytics"]').click();
    await page.locator('[data-section="analytics"].is-active').waitFor();
    await page.locator('#analytics-kpis').getByText('Active incidents').waitFor();
    await page.getByText('View daily counts and records').click();
    await page.locator('#analytics-daily-table button').first().click();
    const sourceRecords = page.locator('#analytics-drilldown-dialog[open]');
    await sourceRecords.getByRole('button', { name: activeJob.reference }).click();
    await page.locator('#work-order-dialog[open]').waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('tab', { name: 'Demand' }).press('ArrowRight');
    await page.getByRole('heading', { name: 'Service-level performance' }).waitFor();

    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    if (server.listening) await new Promise((resolve) => server.close(resolve));
    await api.locals.closeDatabase();
    rmSync(directory, { recursive: true, force: true });
  }
});
