const assert = require('node:assert/strict');

const host = 'http://127.0.0.1:8790';
const password = 'Local-CI-only-provisioning-10!';
const details = {
  organizationName: 'Container Test Water', organizationSlug: 'container-test-water',
  displayName: 'Container Operator', email: 'ci@container-test.test', password,
  city: 'Container Area', timezone: 'Europe/Vienna', currency: 'EUR'
};

async function json(route, method = 'GET', body) {
  return fetch(host + route, {
    method, signal: AbortSignal.timeout(5000), headers: { 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {})
  });
}

async function run() {
  const index = await fetch(host, { signal: AbortSignal.timeout(5000) });
  assert.equal(index.status, 200);
  assert.match(await index.text(), /src="\.\/assets\/index-[^"]+\.js"/);
  const health = await (await json('/health')).json();
  assert.equal(health.status, 'ok');
  assert.equal(health.schemaVersion, 20);
  const status = () => json('/api/onboarding/status').then((response) => response.json());
  if (!process.argv.includes('--restarted')) {
    assert.equal((await status()).allowed, true);
    assert.equal((await json('/api/onboarding/organizations', 'POST', details)).status, 201);
  }
  assert.equal((await status()).allowed, false);
  const login = await json('/api/auth/login', 'POST', { email: details.email, password });
  assert.equal(login.status, 200);
  const { token, organization } = await login.json();
  assert.equal(organization.slug, details.organizationSlug);
  const settings = await fetch(host + '/api/workspace-settings', { headers: { Authorization: 'Bearer ' + token } });
  assert.equal((await settings.json()).timezone, 'Europe/Vienna');
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
