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

test('dispatcher signs in, selects a verified address and assigns a persisted work order', async () => {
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
    browser = await chromium.launch({executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined});
    const page = await browser.newPage({viewport: {width:1280, height:800}});
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto('http://127.0.0.1:8787');
    await page.locator('#auth-action').click();
    const login = page.locator('#login-form');
    await login.locator('[name=email]').fill('dispatcher@example.test');
    await login.locator('[name=password]').fill(secret);
    await login.locator('[type=submit]').click();
    await page.getByText('Test Dispatcher', {exact:true}).first().waitFor();
    await page.locator('#new-work-order').click();
    const form = page.locator('#work-order-form');
    await form.locator('[name=address]').fill('ул. Учебная 4');
    await form.locator('[data-address-picker]').getByRole('button', {name:/Учебная улица, 4/}).click();
    assert.equal(await form.locator('[name=latitude]').inputValue(), '52.971');
    await form.locator('[name=description]').fill('Water reported at the test service address.');
    await form.locator('[name=reporterName]').fill('Test caller');
    await form.locator('[name=reporterPhone]').fill('5550100');
    await form.locator('[type=submit]').click();
    await page.locator('#desk-address').getByText('Учебная улица, 4').waitFor();
    await page.locator('#desk-crew').selectOption('crew-north');
    await page.locator('#desk-assign').click();
    await page.getByText(/North response dispatched to/).first().waitFor();
    await page.reload();
    await page.locator('.desk-row').filter({hasText:'North response'}).waitFor();
    assert.equal(await page.locator('#desk-crew').inputValue(), 'crew-north');
    assert.equal(api.locals.db.prepare('SELECT assigned_crew_id FROM work_orders').get().assigned_crew_id, 'crew-north');
    await page.locator('.report-log summary').click();
    await page.locator('.report-log [name=summary]').fill('Second caller reports the same interruption.');
    await page.locator('.report-log button[type=submit]').click();
    await page.locator('.report-log li').getByText('Second caller reports the same interruption.').waitFor();
    assert.equal(api.locals.db.prepare('SELECT COUNT(*) AS n FROM work_orders').get().n, 1);
    const logged = api.locals.db.prepare('SELECT * FROM resident_reports').get();
    const replay = await page.evaluate(async ({order, key, address, summary}) => {
      const options = {
        method:'POST', headers:{Authorization:'Bearer ' + sessionStorage.getItem('aquaops.session'),
          'Idempotency-Key':key, 'Content-Type':'application/json'}, body:JSON.stringify({address,summary})
      };
      const response = await fetch('/api/work-orders/' + order + '/related-reports', options);
      return response.status;
    }, {order:logged.work_order_id, key:logged.submission_key, address:logged.address, summary:logged.summary});
    assert.equal(replay, 200);
    assert.equal(api.locals.db.prepare('SELECT COUNT(*) AS n FROM resident_reports').get().n, 1);
    await page.locator('#desk-thread').click();
    await page.locator('[data-section="messages"].is-active').waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    api.locals.db.close();
    rmSync(directory, {recursive:true, force:true});
  }
});
