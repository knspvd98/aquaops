const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { createServer } = require('node:http');
const { chromium } = require('playwright');
const { createApp } = require('../../server/app');
const { hashPassword } = require('../../server/security');
const express = require(require.resolve('express', { paths: [path.resolve(__dirname, '../../server')] }));

test('multi-role E2E: admin provisioning, Electron-safe outage cancel, concurrent 409 UI resolution, and logout storage purge', async () => {
  const root = path.resolve(__dirname, '../..');
  const directory = mkdtempSync(path.join(tmpdir(), 'aquaops-roles-e2e-'));
  const databasePath = path.join(directory, 'roles.db');
  const api = createApp({ databasePath });
  const site = express();
  site.use(express.static(path.join(root, 'dist-workspace')));
  site.use(api);
  const server = createServer(site);
  let browser;
  try {
    const secret = 'Roles-E2E-Secret-2026!';
    const now = new Date().toISOString();
    api.locals.db.prepare(`INSERT INTO users(id,email,password_hash,display_name,role,created_at,updated_at)
      VALUES(?,?,?,?,'admin',?,?)`).run(randomUUID(), 'admin@roles.test', hashPassword(secret), 'Chief Admin', now, now);
    api.locals.db.prepare(`INSERT INTO users(id,email,password_hash,display_name,role,created_at,updated_at)
      VALUES(?,?,?,?,'dispatcher',?,?)`).run(randomUUID(), 'disp2@roles.test', hashPassword(secret), 'Second Dispatcher', now, now);

    await new Promise((resolve, reject) => server.once('error', reject).listen(18809, '127.0.0.1', resolve));
    const base = 'http://127.0.0.1:18809';

    // Login second dispatcher via API to simulate real concurrent operator edits
    const disp2Login = await fetch(`${base}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'disp2@roles.test', password: secret })
    }).then((r) => r.json());
    const disp2Headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${disp2Login.token}` };

    const seededWo = await fetch(`${base}/api/work-orders`, {
      method: 'POST', headers: disp2Headers,
      body: JSON.stringify({ category: 'Leak', priority: 'normal', address: 'Mir Street 14', description: 'Concurrent edit E2E test.' })
    }).then((r) => r.json());

    browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined });
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));

    await page.goto(base, { waitUntil: 'domcontentloaded' });
    await page.locator('#login-page-form [name=email]').fill('admin@roles.test');
    await page.locator('#login-page-form [name=password]').fill(secret);
    await page.locator('#login-page-form [type=submit]').click();
    await page.locator('.desk-row').first().waitFor();

    // 1. Concurrent Work Order 409 Conflict UI recovery preserving typed edits
    await page.locator('[data-view="workOrders"]').click();
    await page.locator('#work-orders-table tr button').first().press('Enter');
    const inspector = page.locator('#work-order-inspector');
    await inspector.getByText(seededWo.reference, { exact: true }).waitFor();
    await inspector.getByRole('button', { name: 'Open full work order' }).click();
    await page.locator('#work-order-dialog[open]').waitFor();
    await page.locator('#work-order-form [name=description]').fill('Admin typed detailed field notes.');

    // Meanwhile, Second Dispatcher updates the same work order via API (bumping revision 1 -> 2)
    const concurrentUpdate = await fetch(`${base}/api/work-orders/${seededWo.id}`, {
      method: 'PATCH', headers: disp2Headers,
      body: JSON.stringify({ expectedRevision: seededWo.revision, priority: 'critical' })
    });
    assert.equal(concurrentUpdate.status, 200);

    // Admin tries to save stale rev 1 -> conflict banner appears, typed description is preserved!
    await page.locator('#work-order-form button[type=submit]').click();
    await page.locator('#work-order-conflict').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#work-order-form [name=description]').inputValue(), 'Admin typed detailed field notes.');

    // Admin chooses "Apply my edits to latest revision" -> succeeds cleanly!
    await page.locator('#wo-conflict-apply').click();
    await page.locator('#work-order-dialog').waitFor({ state: 'hidden' });
    const afterRetry = api.locals.db.prepare('SELECT description, revision FROM work_orders WHERE id = ?').get(seededWo.id);
    assert.equal(afterRetry.description, 'Admin typed detailed field notes.');
    assert.equal(afterRetry.revision, 3);

    // 2. Publish planned outage & cancel via inline Electron-safe cancellation UI (no window.prompt!)
    await page.locator('[data-view="outages"]').click();
    await page.locator('#new-outage').click();
    await page.locator('#outage-form [name=title]').fill('Scheduled Valve Flush');
    await page.locator('#outage-form [name=address]').fill('Mir Street Sector');
    await page.locator('#outage-form [name=outageType]').selectOption('planned');
    await page.locator('#outage-form [name=status]').selectOption('scheduled');
    await page.locator('#outage-form button[type=submit]').click();
    await page.locator('#outages-table tr').filter({ hasText: 'Scheduled Valve Flush' }).waitFor();

    await page.locator('#outages-table tr').filter({ hasText: 'Scheduled Valve Flush' }).click();
    await page.locator('#outage-inspector').getByRole('button', { name: 'Manage interruption' }).click();
    await page.locator('#outage-dialog[open]').waitFor();
    await page.locator('#cancel-outage-btn').click();
    await page.locator('#outage-cancel-reason').fill('Postponed due to frost advisory');
    await page.locator('#confirm-cancel-outage-btn').click();
    await page.locator('#outage-dialog').waitFor({ state: 'hidden' });
    const cancelledRow = api.locals.db.prepare("SELECT status, cancellation_reason FROM outages WHERE title = 'Scheduled Valve Flush'").get();
    assert.equal(cancelledRow.status, 'cancelled');
    assert.equal(cancelledRow.cancellation_reason, 'Postponed due to frost advisory');

    // Keep private notes and public replies separate across mode and thread changes.
    async function createPhoneThread(participantName) {
      const response = await fetch(`${base}/api/communications/threads`, {
        method: 'POST', headers: disp2Headers,
        body: JSON.stringify({ channel: 'phone', participantName })
      });
      assert.equal(response.status, 201);
      return response.json();
    }
    const firstThread = await createPhoneThread('Composer test resident');
    const secondThread = await createPhoneThread('Second test resident');
    await page.locator('[data-view="messages"]').click();
    const firstRow = page.locator(`[data-thread-id="${firstThread.id}"]`);
    const secondRow = page.locator(`[data-thread-id="${secondThread.id}"]`);
    const composer = page.locator('#comm-composer');
    const draft = composer.locator('[name="body"]');
    const privateMode = composer.locator('[name="visibility"][value="internal"]');
    const publicMode = composer.locator('[name="visibility"][value="external"]');
    const submitMessage = composer.locator('[type="submit"]');
    const internalText = 'Staff review pending for this record.';
    const publicText = 'The utility has received your report.';

    await firstRow.click();
    await privateMode.check();
    await draft.fill(internalText);
    await publicMode.check();
    assert.equal(await draft.inputValue(), '');
    await draft.fill(publicText);
    await secondRow.click();
    assert.equal(await draft.inputValue(), '');
    await firstRow.click();
    assert.equal(await draft.inputValue(), publicText);
    await privateMode.check();
    assert.equal(await draft.inputValue(), internalText);
    await submitMessage.click();
    await page.locator('.comm-bubble--internal').filter({ hasText: internalText }).waitFor();
    await publicMode.check();
    assert.equal(await draft.inputValue(), publicText);
    await submitMessage.click();
    await page.locator('.comm-bubble__body').filter({ hasText: publicText }).waitFor();
    const messages = api.locals.db.prepare('SELECT body, visibility FROM comm_messages WHERE thread_id = ? ORDER BY created_at')
      .all(firstThread.id);
    assert.deepEqual(messages, [
      { body: internalText, visibility: 'internal' },
      { body: publicText, visibility: 'external' }
    ]);

    // 3. Preferences hides "Reset demo data" in authenticated API mode
    await page.locator('[data-view="settings"]').click();
    assert.equal(await page.locator('#reset-demo-button').isVisible(), false);

    // 4. Sign out purges sensitive client storage & returns cleanly to auth gate
    await page.locator('#topbar-tools summary').click();
    await page.locator('#auth-action').click();
    await page.locator('#login-page-form [name=email]').waitFor({ state: 'visible' });
    const leftoverStorage = await page.evaluate(() => ({
      sessionToken: globalThis.sessionStorage.getItem('aquaops.session'),
      deploymentCache: globalThis.localStorage.getItem('aquaops.deployment.v1')
    }));
    assert.equal(leftoverStorage.sessionToken, null);
    assert.equal(leftoverStorage.deploymentCache, null);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    server.close();
    await api.locals.closeDatabase();
    rmSync(directory, { recursive: true, force: true });
  }
});
