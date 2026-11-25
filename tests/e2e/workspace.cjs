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

test('a new utility can onboard, restart its server and retain an empty working queue', async () => {
  const directory = mkdtempSync(path.join(tmpdir(), 'aqua-workspace-'));
  const port = 18791;
  const url = 'http://127.0.0.1:' + port;
  let server;
  let browser;
  async function start() {
    server = spawn(process.execPath, [path.resolve(__dirname, '../../server/workspace.js')], {
      env: { ...process.env, AQUAOPS_WORKSPACE_DIR: directory, AQUAOPS_WORKSPACE_PORT: String(port) },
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
    await page.getByRole('button', { name: 'Create organization workspace' }).click();
    const form = page.locator('#organization-form');
    const details = {
      organizationName: 'Test Utility', organizationSlug: 'test-utility', displayName: 'Shift Supervisor',
      email: 'supervisor@example.test', password: randomUUID()
    };
    for (const [name, value] of Object.entries(details)) {
      await form.locator('[name="' + name + '"]').fill(value);
    }
    await form.getByRole('button', { name: 'Create workspace' }).click();
    await page.getByText('No open work orders.', { exact: true }).waitFor();
    await stop();
    await start();
    await page.reload();
    await page.getByText('No open work orders.', { exact: true }).waitFor();
    assert.equal(await page.locator('#profile-name').textContent(), details.displayName);
    assert.equal(await page.locator('.desk-row').count(), 0);
  } finally {
    await browser?.close();
    await stop();
    rmSync(directory, { recursive: true, force: true });
  }
});
