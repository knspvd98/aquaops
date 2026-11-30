const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { chromium } = require('playwright');

test('first-run utility configures a dispatcher workflow and switches tenants after a restart', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'aqua-workspace-'));
  const port = 18791;
  const url = 'http://127.0.0.1:' + port;
  let server;
  let browser;
  async function start() {
    server = spawn(process.execPath, [path.resolve(__dirname, '../../server/workspace.js')], {
      env: { ...process.env, AQUAOPS_WORKSPACE_DIR: directory, AQUAOPS_WORKSPACE_PORT: String(port), AQUAOPS_ALLOW_ORG_SIGNUP: 'true' },
      stdio: ['ignore', 'pipe', 'inherit']
    });
    // Wait for this process to bind the port before making requests.
    for (let i = 0; i < 100; i++) {
      if (server.exitCode !== null) throw new Error('Workspace exited during startup.');
      if (server.stdout.read()?.toString().includes(url)) return;
      await delay(50);
    }
    throw new Error('Workspace did not start.');
  }
  async function stop() {
    if (!server || server.exitCode !== null || server.signalCode !== null) return;
    const closed = once(server, 'exit');
    server.kill('SIGTERM');
    await closed;
  }
  try {
    await start();
    browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined });
    const page = await browser.newPage();
    page.setDefaultTimeout(10000);
    await page.goto(url);
    const first = {
      organizationName: 'Test Utility', organizationSlug: 'test-utility', displayName: 'Shift Supervisor',
      email: 'supervisor@example.test', password: randomUUID(), city: 'Alpine Service Area',
      country: 'Austria', timezone: 'Europe/Vienna', currency: 'EUR', latitude: '47.2',
      longitude: '11.4', crewsText: 'Alpine Crew'
    };
    const second = {
      organizationName: 'Harbor Utility', organizationSlug: 'harbor-utility', displayName: 'Harbor Supervisor',
      email: 'harbor@example.test', password: randomUUID(), city: 'Harbor Service Area', country: 'United States',
      timezone: 'America/Los_Angeles', currency: 'USD', latitude: '44.6',
      longitude: '-123.1'
    };
    async function onboard(details, units, addressFormat) {
      await page.getByRole('button', { name: 'Create organization' }).click();
      const form = page.locator('#organization-form');
      await form.locator('summary').click();
      for (const [name, value] of Object.entries(details)) {
        await form.locator('[name="' + name + '"]').fill(value);
      }
      await form.locator('[name=measurementSystem]').selectOption(units);
      await form.locator('[name=addressFormat]').selectOption(addressFormat);
      await form.getByRole('button', { name: 'Create workspace' }).click();
      await page.locator('[data-section=desk]').getByText('No open work orders.', { exact: true }).waitFor();
      assert.equal(await page.locator('#profile-name').textContent(), details.displayName);
      assert.equal(await page.locator('.desk-row').count(), 0);
    }
    async function sessionRequest(endpoint) {
      const token = await page.evaluate(() => sessionStorage.getItem('aquaops.session'));
      return page.request.get(url + endpoint, { headers: { Authorization: 'Bearer ' + token } });
    }
    const admin = async (section) => {
      await page.locator('#admin-nav').click();
      await page.locator('#admin-tab-' + section).click();
    };
    const signOut = async () => {
      await page.locator('#topbar-tools summary').click();
      await page.locator('#auth-action').click();
      await page.getByRole('button', { name: 'Create organization' }).waitFor();
      assert.equal(await page.evaluate(() => sessionStorage.getItem('aquaops.deployment.session')), null);
    };
    await onboard(first, 'metric', 'street_first');
    assert.equal((await (await sessionRequest('/api/gis/stats')).json()).addressCount, 0);
    assert.equal((await (await sessionRequest('/api/outages')).json()).length, 0);
    await admin('datasets');
    await page.getByText('Import a dataset', { exact: true }).click();
    const csv = page.locator('#admin-gis-import-form');
    await csv.locator('[name=datasetName]').fill('Alpine municipal register');
    await csv.locator('[name=rawPayload]').fill('address,district,lat,lng\nEichenweg 7,North Zone,47.21,11.41');
    await page.locator('#admin-gis-preview-btn').click();
    await page.locator('#admin-gis-preview-box').waitFor();
    await page.locator('#admin-gis-commit-btn').click();
    await page.locator('#admin-gis-datasets-body').getByText('Alpine municipal register').waitFor();

    await admin('territories');
    const territory = page.locator('#admin-territory-form');
    await territory.locator('[name=name]').fill('North Zone');
    await territory.locator('[name=timezone]').fill('Europe/Vienna');
    await territory.locator('[type=submit]').click();
    await page.locator('#admin-territories-body').getByText('North Zone').waitFor();

    await admin('categories');
    const category = page.locator('#admin-category-form');
    await category.locator('[name=nameEn]').fill('Service valve leak');
    await category.locator('[name=nameRu]').fill('Утечка на задвижке');
    await category.locator('[name=defaultPriority]').selectOption('high');
    await category.locator('[name=slaMinutes]').fill('95');
    await category.locator('[name=defaultChecklist]').fill('Verify the service valve location');
    await category.locator('[type=submit]').click();
    await page.locator('#admin-categories-body').getByText('Service valve leak').waitFor();

    await admin('workflow');
    const policy = page.locator('#admin-policy-form');
    await policy.locator('[name=assignmentRule]').selectOption('manual');
    await policy.locator('[name=approval][value=high]').check();
    await policy.locator('[type=submit]').click();
    await page.locator('#toast').getByText(/policy/i).waitFor();
    const template = page.locator('#admin-template-form');
    await template.locator('[name=name]').fill('Service valve field procedure');
    await template.locator('[name=categoryId]').selectOption({ label: 'Service valve leak' });
    await template.locator('[name=defaultPriority]').selectOption('high');
    await template.locator('[name=automatic]').check();
    await template.locator('[name=checklist]').fill('Check isolation and service pressure');
    await template.locator('[name=requiredMaterials]').fill('Service valve gasket');
    await template.locator('[type=submit]').click();
    await page.locator('#admin-templates-list').getByText('Service valve field procedure').waitFor();

    await admin('providers');
    const emailProvider = page.locator('[data-prov-toggle=email]');
    await emailProvider.click();
    await emailProvider.getByText('Disable', { exact: true }).waitFor();
    await emailProvider.click();
    await emailProvider.getByText('Enable', { exact: true }).waitFor();

    await page.locator('[data-view=archive]').click();
    await page.locator('#archive-orders-tab').press('ArrowRight');
    assert.equal(await page.locator('#archive-outages-tab').getAttribute('aria-selected'), 'true');
    await page.locator('#archive-search').fill('unmatched record');
    await page.locator('#archive-outages-panel').getByText('No records match this search.').waitFor();
    await page.locator('[data-view=crews]').click();
    await page.locator('[data-section=crews]').getByText('Alpine Crew', { exact: true }).first().waitFor();
    await page.locator('#new-crew').click();
    await page.locator('#crew-form [name=name]').fill('Alpine Response');
    await page.locator('#crew-form [type=submit]').click();
    await page.locator('[data-section=crews]').getByText('Alpine Response', { exact: true }).first().waitFor();

    await admin('access');
    await page.locator('#new-staff-user').click();
    const staff = page.locator('#staff-user-form');
    await staff.locator('[name=displayName]').fill('Alpine Dispatcher');
    await staff.locator('[name=email]').fill('dispatcher@alpine.test');
    await staff.locator('[type=submit]').click();
    await page.locator('#temporary-password-dialog[open]').waitFor();
    await page.locator('[data-close=temporary-password-dialog]').click();

    await admin('organization');
    const settings = page.locator('#deployment-form');
    await settings.locator('[name=region]').fill('Tyrol');
    await settings.locator('[name=shiftStart]').fill('07:00');
    await settings.locator('[type=submit]').click();
    await page.locator('[data-section=desk].is-active').waitFor();
    const config = await (await sessionRequest('/api/workspace-settings')).json();
    assert.equal(config.region, 'Tyrol');
    assert.equal(config.workingHours.shiftStart, '07:00');
    assert.equal(config.workflowPolicy.assignmentRule, 'manual');

    await page.locator('#new-work-order').click();
    const order = page.locator('#work-order-form');
    await order.locator('[name=category]').selectOption('Service valve leak');
    assert.equal(await order.locator('[name=priority]').inputValue(), 'high');
    await order.locator('[name=address]').fill('Eichenweg 7');
    await order.locator('[data-address-picker]').getByRole('button', { name: /Eichenweg 7/ }).click();
    await order.locator('[name=description]').fill('Service valve leaking by the main entrance.');
    await order.locator('[type=submit]').click();
    await page.locator('.desk-row').getByText('Service valve leak', { exact: true }).waitFor();
    const crews = await (await sessionRequest('/api/crews')).json();
    const responseCrew = crews.find((crew) => crew.name === 'Alpine Response');
    assert.ok(responseCrew);
    await page.locator('#desk-crew').selectOption(responseCrew.id);
    await page.locator('#desk-assign').click();
    await page.locator('#toast').getByText(/Alpine Response dispatched/).waitFor();
    const [savedOrder] = await (await sessionRequest('/api/work-orders')).json();
    assert.equal(Math.round((Date.parse(savedOrder.dueAt) - Date.parse(savedOrder.createdAt)) / 60_000), 95);
    assert.equal(savedOrder.workflowTemplateName, 'Service valve field procedure');
    assert.equal(savedOrder.approvalRequired, true);
    assert.deepEqual(savedOrder.requiredMaterials, ['Service valve gasket']);
    const steps = await (await sessionRequest('/api/work-orders/' + savedOrder.id + '/checklist')).json();
    assert.deepEqual(steps.map(({ label }) => label), ['Verify the service valve location', 'Check isolation and service pressure']);
    await page.locator('[data-view=workOrders]').click();
    await page.locator('[data-workflow-queue]').click();
    await page.locator('#workflow-queue-dialog').getByText('No work orders awaiting review.').waitFor();
    await page.locator('[data-close=workflow-queue-dialog]').click();
    const suggestion = await sessionRequest('/api/work-orders/' + savedOrder.id + '/assignment-suggestion');
    assert.equal((await suggestion.json()).reason, 'manual_policy');

    await stop();
    await start();
    await page.reload();
    await page.locator('.desk-row').getByText('Service valve leak', { exact: true }).waitFor();
    assert.equal(await page.locator('#profile-name').textContent(), first.displayName);

    await signOut();
    await onboard(second, 'imperial', 'number_first');
    const otherConfig = await (await sessionRequest('/api/workspace-settings')).json();
    assert.equal(otherConfig.currency, 'USD');
    assert.equal(otherConfig.timezone, 'America/Los_Angeles');
    assert.equal(otherConfig.measurementSystem, 'imperial');
    assert.equal(otherConfig.addressFormat, 'number_first');
    assert.equal((await (await sessionRequest('/api/gis/stats')).json()).addressCount, 0);
    assert.equal((await sessionRequest('/api/work-orders/' + savedOrder.id + '/checklist')).status(), 404);
    assert.deepEqual(await (await sessionRequest('/api/work-orders')).json(), []);
    await page.locator('[data-view=assets]').click();
    await page.locator('#new-asset').click();
    const asset = page.locator('#asset-form');
    await asset.getByText('psi', { exact: true }).waitFor();
    await asset.getByText('US gal', { exact: true }).waitFor();
    await asset.locator('[name=code]').fill('HARBOR-001');
    await asset.locator('[name=name]').fill('Harbor pressure vessel');
    await asset.locator('[name=ratedPressureKpa]').fill('100');
    await asset.locator('[name=storageCapacityM3]').fill('264.1720524');
    await asset.locator('[type=submit]').click();
    const assetRow = page.locator('[data-section=assets]').getByText('HARBOR-001', { exact: true });
    await assetRow.waitFor();
    const [storedAsset] = await (await sessionRequest('/api/assets')).json();
    assert.ok(Math.abs(storedAsset.specs.ratedPressureKpa - 689.4757) < 0.001);
    assert.equal(storedAsset.specs.storageCapacityM3, 1);
    await assetRow.click();
    assert.equal(await asset.locator('[name=ratedPressureKpa]').inputValue(), '100');
    await page.locator('[data-close=asset-dialog]').click();
    await signOut();

    const login = page.locator('#login-page-form');
    await login.locator('[name=email]').fill(first.email);
    await login.locator('[name=password]').fill(first.password);
    await login.locator('[type=submit]').click();
    await page.locator('.desk-row').getByText('Service valve leak', { exact: true }).waitFor();
    const cached = await page.evaluate(() => JSON.parse(sessionStorage.getItem('aquaops.deployment.session')));
    assert.equal(cached.currency, 'EUR');
    assert.equal(cached.timezone, 'Europe/Vienna');
    assert.equal(cached.measurementSystem, 'metric');
    assert.equal(cached.addressFormat, 'street_first');
    assert.equal((await (await sessionRequest('/api/gis/stats')).json()).addressCount, 1);
  } finally {
    await browser?.close();
    await stop();
    rmSync(directory, { recursive: true, force: true });
  }
});
