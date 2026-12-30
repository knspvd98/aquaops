const assert = require('node:assert/strict');
const { SCHEMA_VERSION } = require('../../server/lib/schema-version');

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
  const entry = (await index.text()).match(/<script\b[^>]*\bsrc="(\.\/assets\/main-[^"]+\.js)"/);
  assert.ok(entry, 'Expected the dispatch entry bundle in index.html');
  const bundle = await fetch(new URL(entry[1], index.url), { signal: AbortSignal.timeout(5000) });
  assert.equal(bundle.status, 200);
  assert.match(bundle.headers.get('content-type'), /javascript/);
  assert.ok((await bundle.arrayBuffer()).byteLength > 0);
  const health = await (await json('/health')).json();
  assert.equal(health.status, 'ok');
  assert.equal(health.schemaVersion, SCHEMA_VERSION);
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
