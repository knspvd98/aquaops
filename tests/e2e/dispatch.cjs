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
    await page.goto('http://127.0.0.1:8787', {waitUntil:'domcontentloaded'});
    await page.locator('#auth-action').click();
    const login = page.locator('#login-form');
    await login.locator('[name=email]').fill('dispatcher@example.test');
    await login.locator('[name=password]').fill(secret);
    await login.locator('[type=submit]').click();
    await page.getByText('Test Dispatcher', {exact:true}).first().waitFor();
    await page.locator('#new-work-order').click();
    const form = page.locator('#work-order-form');
    await form.locator('[name=description]').fill('Call details in progress');
    await page.reload({waitUntil:'domcontentloaded'});
    await page.locator('#new-work-order').click();
    assert.equal(await form.locator('[name=description]').inputValue(),'Call details in progress');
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
    await page.reload({waitUntil:'domcontentloaded'});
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
    await page.getByRole('button', {name:'Incidents',exact:true}).click();
    const register = page.locator('.incident-register');
    await register.getByLabel('New incident').fill('Distribution main repair');
    await register.getByRole('button', {name:'Open incident'}).click();
    await register.getByRole('heading', {name:'Distribution main repair'}).waitFor();
    await register.getByText('Report an interruption', {exact:true}).click();
    await register.getByLabel('Interruption title').fill('Main isolation');
    await register.getByLabel('Include a district').selectOption('Учебный микрорайон');
    await register.getByRole('button', {name:'Record interruption'}).click();
    await register.getByText('Main isolation · 0/3 restored').click();
    await register.getByRole('button', {name:'Restore address'}).first().click();
    await register.getByText('Main isolation · 1/3 restored').waitFor();
    await register.getByText('Calls and shift handovers').click();
    await register.getByLabel('Notes for the next shift').fill('Two service connections still isolated.');
    await register.getByRole('button',{name:'Hand over',exact:true}).click();
    await register.getByText(/Two service connections still isolated/).waitFor();
    assert.equal(api.locals.db.prepare("SELECT status FROM outages").get().status,'active');
    const id = api.locals.db.prepare('SELECT id FROM incidents').get().id;
    const stale = await page.evaluate(async id => {
      const r = await fetch('/api/incidents/'+id,{method:'POST',headers:{'Content-Type':'application/json',
        Authorization:'Bearer '+sessionStorage.getItem('aquaops.session')},body:JSON.stringify({revision:1,action:'close'})});
      return r.status;
    },id);
    assert.equal(stale,409);
    if (process.env.AQUAOPS_SCREENSHOT) {
      await page.screenshot({path:process.env.AQUAOPS_SCREENSHOT});
    }
    await register.getByRole('button',{name:'Close register'}).click();
    await page.locator('#desk-thread').click();
    await page.locator('[data-section="messages"].is-active').waitFor();
    // Finish the repair from a separate crew session and accept it on the incoming shift.
    const staffToken=await page.evaluate(()=>sessionStorage.getItem('aquaops.session'));
    const apiCall=async (route, method, token, body) => {
      const response=await fetch('http://127.0.0.1:8787/api'+route,{method,headers:{
        'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},
        ...(body?{body:JSON.stringify(body)}:{})});
      return {status:response.status,body:await response.json()};
    };
    for (const [email,role,crew] of [['incoming@example.test','dispatcher',null],['field@example.test','crew','crew-north']]) {
      api.locals.db.prepare('INSERT INTO users(id,email,password_hash,display_name,role,crew_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)')
        .run(randomUUID(),email,hashPassword(secret),email.split('@')[0],role,crew,now,now);
    }
    const loginAs=async email=>(await apiCall('/auth/login','POST',null,{email,password:secret})).body.token;
    const crewToken=await loginAs('field@example.test'), incoming=await loginAs('incoming@example.test');
    const jobs=await apiCall('/work-orders','GET',crewToken);
    assert.ok(jobs.body.some(job=>job.id===logged.work_order_id));
    const route='/work-orders/'+logged.work_order_id;
    const beforeWork=jobs.body.find(job=>job.id===logged.work_order_id);
    for (const status of ['en_route','on_site']) assert.equal((await apiCall(route,'PATCH',crewToken,{status})).status,200);
    assert.equal((await apiCall(route,'PATCH',staffToken,{expectedRevision:beforeWork.revision,status:'assigned'})).status,409);
    assert.equal((await apiCall(route+'/messages','POST',crewToken,{body:'Inspected main and replaced valve seal.',visibility:'internal'})).status,201);
    assert.equal((await apiCall(route,'PATCH',crewToken,{status:'resolved'})).status,200);
    let incident=(await apiCall('/incidents/'+id,'GET',incoming)).body;
    const transmit=(token,data)=>apiCall('/incidents/'+id,'POST',token,{revision:incident.revision,...data});
    assert.equal((await transmit(incoming,{action:'close'})).status,409);
    const handoverId=incident.handovers[0].id;
    assert.equal((await transmit(staffToken,{action:'accept',handoverId})).status,409);
    incident=(await transmit(incoming,{action:'accept',handoverId})).body;
    assert.equal(incident.handovers[0].acceptedBy,'incoming');
    for(const point of incident.outages[0].addresses.filter(item=>!item.restoredAt)) {
      incident=(await transmit(incoming,{action:'restore',addressId:point.id})).body;
    }
    assert.equal(incident.outages[0].status,'resolved');
    assert.equal((await apiCall(route,'PATCH',incoming,{status:'closed'})).status,200);
    incident=(await transmit(incoming,{action:'close'})).body;
    assert.ok(incident.closedAt);
    assert.equal(incident.work[0].status,'closed');
    assert.equal(incident.reports[0].summary,logged.summary);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    api.locals.db.close();
    rmSync(directory, {recursive:true, force:true});
  }
});
