const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { once } = require('node:events');
const net = require('node:net');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../../server/app');

const execute = promisify(execFile);
const fixturePassword = 'Integration-Local-fixture-123!';
const secret = 'Fixture-Relay-Secret-23';
const deliveries = [];
let rejectNextRecipient = true;
const smtp = net.createServer((socket) => {
  let buffer = '';
  let data = null;
  socket.write('220 local.test ESMTP\r\n');
  socket.on('data', (chunk) => {
    buffer += chunk.toString();
    let offset;
    while ((offset = buffer.indexOf('\r\n')) >= 0) {
      const line = buffer.slice(0, offset);
      buffer = buffer.slice(offset + 2);
      if (data && line === '.') {
        deliveries.push(data.join('\r\n'));
        data = null;
        socket.write('250 captured\r\n');
      } else if (data) {
        data.push(line);
      } else if (/^DATA$/i.test(line)) {
        data = [];
        socket.write('354 End with period\r\n');
      } else if (/^RCPT TO:/i.test(line) && rejectNextRecipient) {
        rejectNextRecipient = false;
        socket.write('451 Temporary failure\r\n');
      } else if (/^QUIT$/i.test(line)) {
        socket.end('221 Bye\r\n');
      } else {
        socket.write('250 OK\r\n');
      }
    }
  });
});

let downstream;
const crm = http.createServer(async (req, res) => {
  let raw = '';
  for await (const part of req) raw += part;
  downstream = { headers: req.headers, json: JSON.parse(raw) };
  res.writeHead(202).end();
});
const runtime = fs.mkdtempSync(path.join(os.tmpdir(), 'aquaops-relay-test-'));
const app = createApp({ databasePath: path.join(runtime, 'relay.sqlite') });
const api = http.createServer(app);

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

async function run() {
  const [apiPort, smtpPort, crmPort] = await Promise.all([listen(api), listen(smtp), listen(crm)]);
  const host = 'http://127.0.0.1:' + apiPort;
  const env = {
    ...process.env,
    AQUAOPS_RELAY_API: host, AQUAOPS_RELAY_ORG: 'relay-test', AQUAOPS_RELAY_SECRET: secret,
    AQUAOPS_SMTP_SECURITY: 'local', AQUAOPS_SMTP_HOST: '127.0.0.1', AQUAOPS_SMTP_PORT: String(smtpPort),
    AQUAOPS_SMTP_FROM: 'dispatch@utility.test', AQUAOPS_RELAY_TARGET: 'http://127.0.0.1:' + crmPort,
    AQUAOPS_RELAY_TARGET_TOKEN: 'Synthetic-Crm-Token-123'
  };
  const script = path.resolve(__dirname, '../../integrations/aquaops_relay.py');
  const call = (command, channel) => execute('python3', [script, command, channel], { env, timeout: 10000 });
  const request = async (route, method, data, headers) => {
    const response = await fetch(host + route, {
      method, signal: AbortSignal.timeout(5000), headers: { 'Content-Type': 'application/json', ...headers },
      ...(data ? { body: JSON.stringify(data) } : {})
    });
    return { status: response.status, body: await response.json() };
  };
  let result = await request('/api/onboarding/organizations', 'POST', {
    organizationName: 'Relay Test Utility', organizationSlug: 'relay-test', displayName: 'Relay Operator',
    email: 'admin@utility.test', password: fixturePassword
  });
  assert.equal(result.status, 201);
  const authorization = { Authorization: 'Bearer ' + result.body.token };
  for (const [channel, mode] of [['email', 'smtp_relay'], ['external_crm', 'api']]) {
    result = await request('/api/admin/communications/providers/' + channel, 'PUT', { enabled: true, mode, secret }, authorization);
    assert.equal(result.status, 200);
  }
  assert.match((await call('check', 'email')).stdout, /SMTP connection verified/);

  const fixture = [
    'From: Local Resident <resident@utility.test>', 'To: dispatch@utility.test', 'Subject: Water pressure',
    'Message-ID: <fixture-01@utility.test>', '', 'The service pressure is low.', ''
  ].join('\r\n');
  const ingest = () => new Promise((resolve, reject) => {
    const child = execFile('python3', [script, 'ingest', 'email'], { env, timeout: 10000 },
      (error, stdout) => error ? reject(error) : resolve(stdout));
    child.stdin.end(fixture);
  });
  assert.match(await ingest(), /Email received/);
  assert.match(await ingest(), /already queued/);

  const threads = (channel) => request('/api/communications/threads?channel=' + channel, 'GET', null, authorization);
  const reply = (id, text) => request('/api/communications/threads/' + id + '/messages', 'POST', { visibility: 'external', body: text }, authorization);
  const messages = (id) => request('/api/communications/threads/' + id + '/messages', 'GET', null, authorization);
  result = await threads('email');
  assert.equal(result.body.threads.length, 1);
  const emailThread = result.body.threads[0].id;
  result = await reply(emailThread, 'A technician is checking utility pressure.');
  assert.equal(result.status, 201);
  const replyId = result.body.id;
  assert.match((await call('once', 'email')).stdout, /retry/);
  assert.equal(deliveries.length, 0);
  await new Promise((resolve) => setTimeout(resolve, 2150));
  assert.match((await call('once', 'email')).stdout, /sent/);
  assert.equal(deliveries.length, 1);
  assert.match(deliveries[0], /To: resident@utility.test/);
  assert.match(deliveries[0], new RegExp(replyId));
  assert.match(deliveries[0], /checking utility pressure/);
  result = await messages(emailThread);
  assert.ok(result.body.some((message) => message.id === replyId && message.deliveryPhase === 'sent_at_least_once'));
  await call('once', 'email');
  assert.equal(deliveries.length, 1);

  result = await request('/api/webhooks/comm/relay-test/external_crm', 'POST', {
    eventId: 'crm-in-01', threadId: 'crm-case-01', senderName: 'CRM Fixture', text: 'Meter service enquiry'
  }, { 'X-AquaOps-Webhook-Secret': secret });
  assert.equal(result.status, 201);
  const crmThread = result.body.threadId;
  result = await reply(crmThread, 'The meter appointment is scheduled.');
  assert.equal(result.status, 201);
  const crmReply = result.body.id;
  assert.match((await call('once', 'external_crm')).stdout, /sent/);
  assert.equal(downstream.headers.authorization, 'Bearer ' + env.AQUAOPS_RELAY_TARGET_TOKEN);
  assert.equal(downstream.headers['idempotency-key'], crmReply);
  assert.equal(downstream.json.externalThreadId, 'crm-case-01');
  assert.equal(downstream.json.text, 'The meter appointment is scheduled.');
  console.log('SMTP intake, deduplication, retry and capture plus authenticated CRM delivery passed.');
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(async () => {
  for (const server of [api, smtp, crm]) await new Promise((resolve) => server.close(resolve));
  await app.locals.closeDatabase();
  fs.rmSync(runtime, { recursive: true, force: true });
});
