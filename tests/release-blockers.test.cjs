const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { createApp } = require('../server/app');
const { hashPassword } = require('../server/security');
const { createOfflineQueueManager } = require('../mobile/src/offline-queue');
const { createMobileSessionClient } = require('../mobile/src/session-client');
const { createMainDraftStore, inspectEncryptionSupport } = require('../src/main/draft-store');

function seedUser(db, { email, password, displayName, role, crewId = null, organizationId = 'org-default' }) {
  const now = new Date().toISOString();
  const id = randomUUID();
  db.prepare(`
    INSERT INTO users (id, email, password_hash, display_name, role, crew_id, organization_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, email, hashPassword(password), displayName, role, crewId, organizationId, now, now);
  return id;
}

const MINIMAL_PNG = Buffer.from([
  0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
  0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52
]);

async function withServer(run) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aquaops-blockers-'));
  const databasePath = path.join(directory, 'aquaops.db');
  const app = createApp({ databasePath });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    await run({ app, baseUrl, databasePath, directory });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await app.locals.closeDatabase();
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

async function apiJson(baseUrl, endpoint, options = {}) {
  const response = await fetch(`${baseUrl}${endpoint}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) }
  });
  const body = await response.json().catch(() => ({}));
  return { response, body };
}

async function login(baseUrl, email, password) {
  const { response, body } = await apiJson(baseUrl, '/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password })
  });
  assert.equal(response.status, 200, `Login failed for ${email}: ${JSON.stringify(body)}`);
  return { token: body.token, user: body.user, organization: body.organization, headers: { Authorization: `Bearer ${body.token}` } };
}

// Persistent file-backed AsyncStorage simulating mobile persistence across full app restarts
function createFileAsyncStorage(filePath) {
  function readAll() {
    if (!fs.existsSync(filePath)) return {};
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  }
  function writeAll(data) {
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
  }
  return {
    async getItem(key) {
      const data = readAll();
      return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null;
    },
    async setItem(key, value) {
      const data = readAll();
      data[key] = String(value);
      writeAll(data);
    },
    async removeItem(key) {
      const data = readAll();
      delete data[key];
      writeAll(data);
    }
  };
}

function createLiveTransport(baseUrl, getToken) {
  async function req(endpoint, options = {}) {
    const isForm = typeof FormData !== 'undefined' && options.body instanceof FormData;
    const res = await fetch(`${baseUrl}${endpoint}`, {
      ...options,
      headers: {
        ...(!isForm ? { 'Content-Type': 'application/json' } : {}),
        ...(getToken() ? { Authorization: `Bearer ${getToken()}` } : {}),
        ...(options.headers || {})
      }
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(payload.error || `HTTP ${res.status}`);
      err.status = res.status;
      err.code = payload.code || '';
      err.current = payload.current || null;
      err.checklist = payload.checklist || null;
      err.retryAfter = res.headers.get('Retry-After') || null;
      throw err;
    }
    return payload;
  }
  return {
    createWorkOrder: (payload, key) => req('/api/work-orders', {
      method: 'POST',
      body: JSON.stringify(payload),
      headers: key ? { 'Idempotency-Key': key } : {}
    }),
    uploadWorkOrderAttachment: (id, asset, key) => {
      const form = new FormData();
      const buf = fs.readFileSync(asset.uri);
      form.append('file', new Blob([buf], { type: asset.mimeType || 'image/png' }), asset.fileName || 'photo.png');
      return req(`/api/work-orders/${encodeURIComponent(id)}/attachments`, {
        method: 'POST',
        body: form,
        headers: key ? { 'Idempotency-Key': key } : {}
      });
    },
    updateWorkOrder: (id, payload) => req(`/api/work-orders/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload)
    }),
    toggleWorkOrderChecklist: (woId, itemId, completed, expectedRevision) => req(
      `/api/work-orders/${encodeURIComponent(woId)}/checklist/${encodeURIComponent(itemId)}`,
      { method: 'PATCH', body: JSON.stringify({ completed, expectedRevision }) }
    ),
    sendMessage: (id, body, visibility, key) => req(`/api/work-orders/${encodeURIComponent(id)}/messages`, {
      method: 'POST',
      body: JSON.stringify({ body, visibility }),
      headers: key ? { 'Idempotency-Key': key } : {}
    })
  };
}

test('P0: HTTP 409 preserves intended offline operation durably across restart and reconciles cleanly', async () => {
  await withServer(async ({ app, baseUrl, directory }) => {
    const pass = 'Blocker-Test-Pass-1!';
    seedUser(app.locals.db, { email: 'disp@blocker.test', password: pass, displayName: 'Dispatcher', role: 'dispatcher' });
    seedUser(app.locals.db, { email: 'crew@blocker.test', password: pass, displayName: 'Crew Lead', role: 'crew', crewId: 'crew-north' });
    const disp = await login(baseUrl, 'disp@blocker.test', pass);
    const crew = await login(baseUrl, 'crew@blocker.test', pass);

    const wo = await apiJson(baseUrl, '/api/work-orders', {
      method: 'POST',
      headers: disp.headers,
      body: JSON.stringify({
        category: 'Leak', priority: 'high', status: 'assigned', assignedCrewId: 'crew-north',
        address: 'Abaya 100', description: 'Main curb leak'
      })
    });
    assert.equal(wo.response.status, 201);
    assert.equal(wo.body.revision, 1);

    const storageFile = path.join(directory, 'mobile-storage.json');
    const storage = createFileAsyncStorage(storageFile);
    const transport = createLiveTransport(baseUrl, () => crew.token);
    const q1 = createOfflineQueueManager({ storage, transport });

    // Crew queues offline update based on rev 1
    const { operation } = await q1.enqueueCrewUpdate({
      kind: 'work_order_patch',
      workOrderId: wo.body.id,
      workOrderReference: wo.body.reference,
      payload: {
        status: 'en_route',
        resolutionNotes: 'Crew en route with 200mm clamp',
        materialsUsed: '200mm clamp',
        expectedRevision: 1
      }
    });

    // Concurrently dispatcher updates the work order on the server -> bumps revision to 2
    const dispUpdate = await apiJson(baseUrl, `/api/work-orders/${wo.body.id}`, {
      method: 'PATCH',
      headers: disp.headers,
      body: JSON.stringify({ priority: 'critical', expectedRevision: 1 })
    });
    assert.equal(dispUpdate.response.status, 200);
    assert.equal(dispUpdate.body.revision, 2);

    // Flush hits real HTTP 409 from server
    const flush1 = await q1.flushCrewUpdates();
    assert.equal(flush1.sent, 0);
    assert.equal(flush1.conflictCount, 1);

    // Simulate full app restart by creating a brand new manager reading the same storage file
    const qAfterRestart = createOfflineQueueManager({ storage: createFileAsyncStorage(storageFile), transport });
    const summaryAfterRestart = await qAfterRestart.getCrewSummary();
    assert.equal(summaryAfterRestart.conflictCount, 1);
    const conflict = summaryAfterRestart.conflicts[0];
    assert.equal(conflict.operationId, operation.id);
    assert.equal(conflict.originalRevision, 1);
    assert.equal(conflict.originalMutation.payload.resolutionNotes, 'Crew en route with 200mm clamp');
    assert.equal(conflict.originalMutation.payload.materialsUsed, '200mm clamp');
    assert.equal(conflict.currentServerRecord.revision, 2);
    assert.equal(conflict.currentServerRecord.priority, 'critical');
    assert.ok(conflict.createdAt);
    assert.ok(conflict.conflictReason.length > 0);
    assert.equal(conflict.resolutionStatus, 'pending');

    // Reconcile & retry on latest server revision (2)
    await qAfterRestart.retryConflict(conflict.id, { expectedRevision: conflict.currentServerRecord.revision });
    const flush2 = await qAfterRestart.flushCrewUpdates();
    assert.equal(flush2.sent, 1);
    assert.equal(flush2.conflictCount, 0);

    // Verify server received the reconciled work order update (rev 3) and conflict record marked resolved
    const latestOrders = await apiJson(baseUrl, '/api/work-orders', { headers: crew.headers });
    const updated = latestOrders.body.find((o) => o.id === wo.body.id);
    assert.equal(updated.status, 'en_route');
    assert.equal(updated.revision, 3);
    assert.equal(updated.resolutionNotes, 'Crew en route with 200mm clamp');
    const allConflicts = await qAfterRestart.getAllConflicts();
    assert.equal(allConflicts[0].resolutionStatus, 'resolved');
  });
});

test('P0: HTTP 401 suspends sync without destroying queues; 403 retains durable failure; sequential status transitions stay ordered', async () => {
  await withServer(async ({ app, baseUrl, directory }) => {
    const pass = 'Blocker-Test-Pass-2!';
    seedUser(app.locals.db, { email: 'disp2@blocker.test', password: pass, displayName: 'Dispatcher', role: 'dispatcher' });
    seedUser(app.locals.db, { email: 'crew2@blocker.test', password: pass, displayName: 'Crew Two', role: 'crew', crewId: 'crew-north' });
    const disp = await login(baseUrl, 'disp2@blocker.test', pass);
    const crew = await login(baseUrl, 'crew2@blocker.test', pass);

    const wo = await apiJson(baseUrl, '/api/work-orders', {
      method: 'POST',
      headers: disp.headers,
      body: JSON.stringify({
        category: 'Leak', priority: 'normal', status: 'assigned', assignedCrewId: 'crew-north',
        address: 'Lenina 20', description: 'Hydrant weep'
      })
    });
    assert.equal(wo.response.status, 201);

    const storageFile = path.join(directory, 'mobile-401.json');
    let activeToken = 'invalid-expired-token';
    const q1 = createOfflineQueueManager({
      storage: createFileAsyncStorage(storageFile),
      transport: createLiveTransport(baseUrl, () => activeToken)
    });

    // Queue TWO distinct status transitions offline (assigned -> en_route, then en_route -> on_site)
    await q1.enqueueCrewUpdate({
      kind: 'work_order_patch',
      workOrderId: wo.body.id,
      workOrderReference: wo.body.reference,
      payload: { status: 'en_route', expectedRevision: 1 }
    });
    await q1.enqueueCrewUpdate({
      kind: 'work_order_patch',
      workOrderId: wo.body.id,
      workOrderReference: wo.body.reference,
      payload: { status: 'on_site', resolutionNotes: 'Arrived on site', expectedRevision: 2 }
    });
    // Notes update at SAME status ('on_site') merges cleanly without creating extra status op
    await q1.enqueueCrewUpdate({
      kind: 'work_order_patch',
      workOrderId: wo.body.id,
      workOrderReference: wo.body.reference,
      payload: { status: 'on_site', materialsUsed: '1x seal kit', expectedRevision: 2 }
    });

    const beforeFlush = await q1.getCrewSummary();
    assert.equal(beforeFlush.pendingCount, 2, 'Distinct status transitions must NOT collapse into one illegal jump');

    // Flush with expired token -> real HTTP 401 suspends sync without dropping ANY queued item
    const suspendedRes = await q1.flushCrewUpdates();
    assert.equal(suspendedRes.suspended, true);
    assert.equal(suspendedRes.authSuspended, true);
    assert.equal(suspendedRes.pendingCount, 2);

    // Simulate restart after 401 -> still suspended, all 2 ops intact
    const qRestart = createOfflineQueueManager({
      storage: createFileAsyncStorage(storageFile),
      transport: createLiveTransport(baseUrl, () => activeToken)
    });
    const afterRestart = await qRestart.getCrewSummary();
    assert.equal(afterRestart.authSuspended, true);
    assert.equal(afterRestart.pendingCount, 2);

    // Restore valid token, resume auth, flush -> both sequential status transitions succeed!
    activeToken = crew.token;
    await qRestart.resumeAfterAuth();
    const resumed = await qRestart.flushCrewUpdates();
    assert.equal(resumed.sent, 2);
    assert.equal(resumed.pendingCount, 0);
    assert.equal(resumed.conflictCount, 0);

    const ordersAfter = await apiJson(baseUrl, '/api/work-orders', { headers: crew.headers });
    const finalWo = ordersAfter.body.find((o) => o.id === wo.body.id);
    assert.equal(finalWo.status, 'on_site');
    assert.equal(finalWo.materialsUsed, '1x seal kit');
    assert.equal(finalWo.resolutionNotes, 'Arrived on site');

    // Verify 403 permission_denied retains durable failed item instead of discarding
    const otherWo = await apiJson(baseUrl, '/api/work-orders', {
      method: 'POST',
      headers: disp.headers,
      body: JSON.stringify({
        category: 'Leak', priority: 'normal', status: 'assigned', assignedCrewId: 'crew-central',
        address: 'Lenina 25', description: 'Other crew job'
      })
    });
    await qRestart.enqueueCrewUpdate({
      kind: 'work_order_patch',
      workOrderId: otherWo.body.id,
      payload: { status: 'en_route', expectedRevision: 1 }
    });
    const forbiddenFlush = await qRestart.flushCrewUpdates();
    assert.equal(forbiddenFlush.failedCount, 1);
    assert.equal(forbiddenFlush.items[0].errorCategory, 'permission_denied');
    assert.equal(forbiddenFlush.items[0].errorStatus, 403);
  });
});

test('P0: HTTP 429 respects Retry-After backoff, capacity rejects without truncation, and concurrent flush+enqueue loses zero items', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aquaops-q-'));
  try {
    const storage = createFileAsyncStorage(path.join(dir, 'q.json'));
    let clockMs = Date.parse('2026-11-26T10:00:00.000Z');
    let rateLimited = true;
    let sendCalls = 0;

    const q = createOfflineQueueManager({
      storage,
      maxCapacity: 3,
      warningThreshold: 2,
      now: () => clockMs,
      transport: {
        sendMessage: async () => {
          sendCalls += 1;
          if (rateLimited) {
            const err = new Error('Too many requests');
            err.status = 429;
            err.retryAfter = '12';
            throw err;
          }
          return { id: `m-${sendCalls}` };
        }
      }
    });

    await q.enqueueCrewUpdate({ kind: 'message', workOrderId: 'wo-1', body: 'Message 1', visibility: 'shared' });
    await q.enqueueCrewUpdate({ kind: 'message', workOrderId: 'wo-1', body: 'Message 2', visibility: 'shared' });
    const warnSum = await q.getCrewSummary();
    assert.equal(warnSum.nearCapacity, true);
    assert.equal(warnSum.atCapacity, false);

    await q.enqueueCrewUpdate({ kind: 'message', workOrderId: 'wo-1', body: 'Message 3', visibility: 'shared' });

    // Exceeding capacity explicitly rejects WITHOUT silently deleting any existing queued item
    await assert.rejects(
      () => q.enqueueCrewUpdate({ kind: 'message', workOrderId: 'wo-1', body: 'Message 4', visibility: 'shared' }),
      (err) => err.code === 'QUEUE_CAPACITY_EXCEEDED'
    );
    const fullSum = await q.getCrewSummary();
    assert.equal(fullSum.totalCount, 3);
    assert.deepEqual(fullSum.items.map((i) => i.body), ['Message 1', 'Message 2', 'Message 3']);

    // Flush hits 429 with Retry-After: 12s
    const f1 = await q.flushCrewUpdates();
    assert.equal(f1.sent, 0);
    assert.equal(f1.pendingCount, 3);
    assert.equal(f1.items[0].errorCategory, 'rate_limited');
    assert.equal(Date.parse(f1.items[0].nextRetryAt), clockMs + 12_000);

    // Flushing again before Retry-After elapses does NOT hit transport
    const callsBeforeWait = sendCalls;
    clockMs += 5_000;
    await q.flushCrewUpdates();
    assert.equal(sendCalls, callsBeforeWait, 'Must wait until Retry-After expires');

    // Advance clock past Retry-After, clear 429 -> all 3 messages send cleanly
    clockMs += 10_000;
    rateLimited = false;
    const f2 = await q.flushCrewUpdates();
    assert.equal(f2.sent, 3);
    assert.equal(f2.pendingCount, 0);

    // Concurrent overlapping flush + enqueue race safety test
    let releaseFirstSend;
    const firstSendStarted = new Promise((resolve) => {
      releaseFirstSend = resolve;
    });
    let allowFirstSendFinish;
    const firstSendGate = new Promise((resolve) => {
      allowFirstSendFinish = resolve;
    });
    const delivered = [];
    const raceStorage = createFileAsyncStorage(path.join(dir, 'race.json'));
    const qRace = createOfflineQueueManager({
      storage: raceStorage,
      maxCapacity: 20,
      transport: {
        sendMessage: async (_woId, body) => {
          if (body === 'Initial') {
            releaseFirstSend();
            await firstSendGate;
          }
          delivered.push(body);
          return { ok: true };
        }
      }
    });

    await qRace.enqueueCrewUpdate({ kind: 'message', workOrderId: 'wo-race', body: 'Initial', visibility: 'shared' });
    const flushA = qRace.flushCrewUpdates();
    await firstSendStarted;
    // Trigger overlapping second flush AND 5 concurrent enqueues while flushA is in-flight
    const flushB = qRace.flushCrewUpdates();
    await Promise.all([
      qRace.enqueueCrewUpdate({ kind: 'message', workOrderId: 'wo-race', body: 'Concurrent-1', visibility: 'shared' }),
      qRace.enqueueCrewUpdate({ kind: 'message', workOrderId: 'wo-race', body: 'Concurrent-2', visibility: 'shared' }),
      qRace.enqueueCrewUpdate({ kind: 'message', workOrderId: 'wo-race', body: 'Concurrent-3', visibility: 'shared' }),
      qRace.enqueueCrewUpdate({ kind: 'message', workOrderId: 'wo-race', body: 'Concurrent-4', visibility: 'shared' }),
      qRace.enqueueCrewUpdate({ kind: 'message', workOrderId: 'wo-race', body: 'Concurrent-5', visibility: 'shared' })
    ]);
    allowFirstSendFinish();
    await Promise.all([flushA, flushB]);
    assert.deepEqual(delivered, ['Initial'], 'Overlapping flush must single-flight and send Initial only once');

    // All 5 concurrently enqueued messages must remain persisted and flush cleanly next!
    const sumAfterRace = await qRace.getCrewSummary();
    assert.equal(sumAfterRace.pendingCount, 5);
    const flushNext = await qRace.flushCrewUpdates();
    assert.equal(flushNext.sent, 5);
    assert.equal(delivered.length, 6);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('P0: Idempotency prevents duplicate work orders/messages/attachments and failed attachment stays recoverable without recreating work order', async () => {
  await withServer(async ({ app, baseUrl, directory }) => {
    const pass = 'Blocker-Test-Pass-3!';
    seedUser(app.locals.db, { email: 'res@blocker.test', password: pass, displayName: 'Resident', role: 'resident' });
    const resUser = await login(baseUrl, 'res@blocker.test', pass);

    // 1. Duplicate work order submission with same Idempotency-Key
    const woKey = 'idem-wo-2026-0001';
    const wo1 = await apiJson(baseUrl, '/api/work-orders', {
      method: 'POST',
      headers: { ...resUser.headers, 'Idempotency-Key': woKey },
      body: JSON.stringify({ category: 'Leak', address: 'Mir 12', description: 'Sidewalk leak' })
    });
    const wo2 = await apiJson(baseUrl, '/api/work-orders', {
      method: 'POST',
      headers: { ...resUser.headers, 'Idempotency-Key': woKey },
      body: JSON.stringify({ category: 'Leak', address: 'Mir 12', description: 'Sidewalk leak' })
    });
    assert.equal(wo1.response.status, 201);
    assert.equal(wo2.response.status, 200);
    assert.equal(wo2.response.headers.get('idempotent-replay'), 'true');
    assert.equal(wo1.body.id, wo2.body.id);

    // 2. Duplicate message submission with same Idempotency-Key
    const msgKey = 'idem-msg-2026-0001';
    const m1 = await apiJson(baseUrl, `/api/work-orders/${wo1.body.id}/messages`, {
      method: 'POST',
      headers: { ...resUser.headers, 'Idempotency-Key': msgKey },
      body: JSON.stringify({ body: 'Water flow increased', visibility: 'shared' })
    });
    const m2 = await apiJson(baseUrl, `/api/work-orders/${wo1.body.id}/messages`, {
      method: 'POST',
      headers: { ...resUser.headers, 'Idempotency-Key': msgKey },
      body: JSON.stringify({ body: 'Water flow increased', visibility: 'shared' })
    });
    assert.equal(m1.response.status, 201);
    assert.equal(m2.response.status, 200);
    assert.equal(m2.response.headers.get('idempotent-replay'), 'true');
    assert.equal(m1.body.id, m2.body.id);
    const msgs = await apiJson(baseUrl, `/api/work-orders/${wo1.body.id}/messages`, { headers: resUser.headers });
    assert.equal(msgs.body.length, 1);

    // 3. Duplicate attachment upload with same Idempotency-Key
    const attKey = 'idem-att-2026-0001';
    const makePngForm = () => {
      const f = new FormData();
      f.append('file', new Blob([MINIMAL_PNG], { type: 'image/png' }), 'leak.png');
      return f;
    };
    const a1 = await fetch(`${baseUrl}/api/work-orders/${wo1.body.id}/attachments`, {
      method: 'POST', headers: { ...resUser.headers, 'Idempotency-Key': attKey }, body: makePngForm()
    });
    const a2 = await fetch(`${baseUrl}/api/work-orders/${wo1.body.id}/attachments`, {
      method: 'POST', headers: { ...resUser.headers, 'Idempotency-Key': attKey }, body: makePngForm()
    });
    assert.equal(a1.status, 201);
    assert.equal(a2.status, 200);
    assert.equal(a2.headers.get('idempotent-replay'), 'true');
    const a1Body = await a1.json();
    const a2Body = await a2.json();
    assert.equal(a1Body.id, a2Body.id);
    const atts = await apiJson(baseUrl, `/api/work-orders/${wo1.body.id}/attachments`, { headers: resUser.headers });
    assert.equal(atts.body.length, 1);

    // 4. Failed attachment upload keeps report acknowledged & recoverable without re-creating the work order
    const badFile = path.join(directory, 'corrupt.png');
    const goodFile = path.join(directory, 'valid.png');
    fs.writeFileSync(badFile, Buffer.from('not-a-png'));
    fs.writeFileSync(goodFile, MINIMAL_PNG);

    const storageFile = path.join(directory, 'report-q.json');
    const liveTransport = createLiveTransport(baseUrl, () => resUser.token);
    let createCalls = 0;
    const countingTransport = {
      ...liveTransport,
      createWorkOrder: async (payload, key) => {
        createCalls += 1;
        return liveTransport.createWorkOrder(payload, key);
      }
    };
    const qr1 = createOfflineQueueManager({
      storage: createFileAsyncStorage(storageFile),
      transport: countingTransport,
      verifyAttachmentUri: async (uri) => fs.existsSync(uri)
    });

    const queued = await qr1.enqueueReport(
      { category: 'No water', address: 'Mir 44', description: 'Zero pressure on 3rd floor' },
      { uri: badFile, fileName: 'corrupt.png', mimeType: 'image/png' }
    );
    const f1 = await qr1.flushReports();
    assert.equal(createCalls, 1);
    assert.equal(f1.failedCount, 1);
    assert.ok(f1.items[0].createdOrderId, 'createdOrderId must be persisted immediately after work order creation');
    assert.equal(f1.items[0].stage, 'upload_attachment');
    assert.equal(f1.items[0].errorStatus, 415);

    // Simulate app restart, replace attachment with valid PNG, retry -> uploads attachment WITHOUT calling createWorkOrder again!
    const qr2 = createOfflineQueueManager({
      storage: createFileAsyncStorage(storageFile),
      transport: countingTransport,
      verifyAttachmentUri: async (uri) => fs.existsSync(uri)
    });
    const beforeRetry = await qr2.getReportSummary();
    assert.equal(beforeRetry.failedCount, 1);
    const acknowledgedOrderId = beforeRetry.items[0].createdOrderId;

    await qr2.retryFailedReport(queued.id, {
      attachment: { uri: goodFile, fileName: 'valid.png', mimeType: 'image/png' }
    });
    const f2 = await qr2.flushReports();
    assert.equal(f2.sent, 1);
    assert.equal(f2.totalCount, 0);
    assert.equal(createCalls, 1, 'Work order must NOT be re-created when retrying failed attachment');

    const finalAtts = await apiJson(baseUrl, `/api/work-orders/${acknowledgedOrderId}/attachments`, { headers: resUser.headers });
    assert.equal(finalAtts.body.length, 1);
  });
});

test('P1: Mandatory outage revisions and checklist optimistic concurrency + strict boolean validation', async () => {
  await withServer(async ({ app, baseUrl }) => {
    const pass = 'Blocker-Test-Pass-4!';
    seedUser(app.locals.db, { email: 'disp4@blocker.test', password: pass, displayName: 'Dispatcher', role: 'dispatcher' });
    seedUser(app.locals.db, { email: 'crew4@blocker.test', password: pass, displayName: 'Crew Four', role: 'crew', crewId: 'crew-north' });
    const disp = await login(baseUrl, 'disp4@blocker.test', pass);
    const crew = await login(baseUrl, 'crew4@blocker.test', pass);

    // 1. Outage /addresses and /addresses/:addressId/restore require expectedRevision
    const outage = await apiJson(baseUrl, '/api/outages', {
      method: 'POST',
      headers: disp.headers,
      body: JSON.stringify({
        title: 'Main valve repair', address: 'Central 10', outageType: 'emergency',
        status: 'active', addresses: ['Central 10']
      })
    });
    assert.equal(outage.response.status, 201);
    assert.equal(outage.body.revision, 1);

    // Missing expectedRevision on POST /addresses -> 400
    const missingRevAdd = await apiJson(baseUrl, `/api/outages/${outage.body.id}/addresses`, {
      method: 'POST', headers: disp.headers, body: JSON.stringify({ addresses: ['Central 12'] })
    });
    assert.equal(missingRevAdd.response.status, 400);

    // Stale expectedRevision on POST /addresses -> 409 REVISION_CONFLICT with current
    const staleRevAdd = await apiJson(baseUrl, `/api/outages/${outage.body.id}/addresses`, {
      method: 'POST', headers: disp.headers, body: JSON.stringify({ addresses: ['Central 12'], expectedRevision: 99 })
    });
    assert.equal(staleRevAdd.response.status, 409);
    assert.equal(staleRevAdd.body.code, 'REVISION_CONFLICT');
    assert.equal(staleRevAdd.body.current.revision, 1);

    // Valid expectedRevision on POST /addresses -> 201 and bumps revision to 2
    const okAdd = await apiJson(baseUrl, `/api/outages/${outage.body.id}/addresses`, {
      method: 'POST', headers: disp.headers, body: JSON.stringify({ addresses: ['Central 12'], expectedRevision: 1 })
    });
    assert.equal(okAdd.response.status, 201);
    assert.equal(okAdd.body.revision, 2);
    const addrId = okAdd.body.addresses[0].id;

    // Missing expectedRevision on POST /addresses/:addressId/restore -> 400
    const missingRevRestore = await apiJson(baseUrl, `/api/outages/${outage.body.id}/addresses/${addrId}/restore`, {
      method: 'POST', headers: disp.headers, body: JSON.stringify({})
    });
    assert.equal(missingRevRestore.response.status, 400);

    // Stale expectedRevision (1) on restore -> 409 REVISION_CONFLICT
    const staleRevRestore = await apiJson(baseUrl, `/api/outages/${outage.body.id}/addresses/${addrId}/restore`, {
      method: 'POST', headers: disp.headers, body: JSON.stringify({ expectedRevision: 1 })
    });
    assert.equal(staleRevRestore.response.status, 409);
    assert.equal(staleRevRestore.body.code, 'REVISION_CONFLICT');
    assert.equal(staleRevRestore.body.current.revision, 2);

    // Valid expectedRevision (2) on restore -> 200 and bumps revision to 3
    const okRestore = await apiJson(baseUrl, `/api/outages/${outage.body.id}/addresses/${addrId}/restore`, {
      method: 'POST', headers: disp.headers, body: JSON.stringify({ expectedRevision: 2 })
    });
    assert.equal(okRestore.response.status, 200);
    assert.equal(okRestore.body.revision, 3);

    // 2. Checklist concurrency & strict boolean validation
    const wo = await apiJson(baseUrl, '/api/work-orders', {
      method: 'POST',
      headers: disp.headers,
      body: JSON.stringify({
        category: 'Leak', priority: 'high', status: 'assigned', assignedCrewId: 'crew-north',
        address: 'Central 15', description: 'Checklist concurrency test'
      })
    });
    assert.equal(wo.response.status, 201);
    assert.equal(wo.body.revision, 1);

    // Missing expectedRevision on checklist POST -> 400
    const chkMissingRev = await apiJson(baseUrl, `/api/work-orders/${wo.body.id}/checklist`, {
      method: 'POST', headers: disp.headers, body: JSON.stringify({ label: 'Close valve' })
    });
    assert.equal(chkMissingRev.response.status, 400);

    // Stale expectedRevision on checklist POST -> 409 with current work order & checklist
    const chkStaleCreate = await apiJson(baseUrl, `/api/work-orders/${wo.body.id}/checklist`, {
      method: 'POST', headers: disp.headers, body: JSON.stringify({ label: 'Close valve', expectedRevision: 7 })
    });
    assert.equal(chkStaleCreate.response.status, 409);
    assert.equal(chkStaleCreate.body.code, 'REVISION_CONFLICT');
    assert.equal(chkStaleCreate.body.current.revision, 1);
    assert.ok(Array.isArray(chkStaleCreate.body.checklist));

    // Valid checklist POST -> 201, bumps work order revision to 2
    const chkCreated = await apiJson(baseUrl, `/api/work-orders/${wo.body.id}/checklist`, {
      method: 'POST', headers: disp.headers, body: JSON.stringify({ label: 'Close valve', expectedRevision: 1 })
    });
    assert.equal(chkCreated.response.status, 201);
    assert.equal(chkCreated.body.workOrderRevision, 2);

    // Strict boolean validation on checklist PATCH: reject "false", 1, 0, "true", null
    for (const invalidCompleted of ['false', 'true', 1, 0, null, 'yes', {}]) {
      const badBool = await apiJson(baseUrl, `/api/work-orders/${wo.body.id}/checklist/${chkCreated.body.id}`, {
        method: 'PATCH',
        headers: crew.headers,
        body: JSON.stringify({ completed: invalidCompleted, expectedRevision: 2 })
      });
      assert.equal(badBool.response.status, 400, `Expected 400 for completed=${JSON.stringify(invalidCompleted)}`);
    }

    // Stale expectedRevision (1) on checklist PATCH -> 409
    const stalePatch = await apiJson(baseUrl, `/api/work-orders/${wo.body.id}/checklist/${chkCreated.body.id}`, {
      method: 'PATCH',
      headers: crew.headers,
      body: JSON.stringify({ completed: true, expectedRevision: 1 })
    });
    assert.equal(stalePatch.response.status, 409);
    assert.equal(stalePatch.body.code, 'REVISION_CONFLICT');
    assert.equal(stalePatch.body.current.revision, 2);

    // Valid checklist PATCH -> 200, bumps work order revision to 3
    const okPatch = await apiJson(baseUrl, `/api/work-orders/${wo.body.id}/checklist/${chkCreated.body.id}`, {
      method: 'PATCH',
      headers: crew.headers,
      body: JSON.stringify({ completed: true, expectedRevision: 2 })
    });
    assert.equal(okPatch.response.status, 200);
    assert.equal(okPatch.body.completed, true);
    assert.equal(okPatch.body.workOrderRevision, 3);

    // Stale expectedRevision (2) on checklist DELETE -> 409
    const staleDel = await apiJson(baseUrl, `/api/work-orders/${wo.body.id}/checklist/${chkCreated.body.id}`, {
      method: 'DELETE',
      headers: disp.headers,
      body: JSON.stringify({ expectedRevision: 2 })
    });
    assert.equal(staleDel.response.status, 409);
    assert.equal(staleDel.body.code, 'REVISION_CONFLICT');

    // Valid checklist DELETE -> 200, bumps work order revision to 4, writes audit event
    const okDel = await apiJson(baseUrl, `/api/work-orders/${wo.body.id}/checklist/${chkCreated.body.id}`, {
      method: 'DELETE',
      headers: disp.headers,
      body: JSON.stringify({ expectedRevision: 3 })
    });
    assert.equal(okDel.response.status, 200);
    assert.equal(okDel.body.deleted, true);
    assert.equal(okDel.body.workOrderRevision, 4);

    const audit = await apiJson(baseUrl, `/api/work-orders/${wo.body.id}/audit`, { headers: disp.headers });
    const actions = audit.body.map((ev) => ev.action);
    assert.ok(actions.includes('checklist_added'));
    assert.ok(actions.includes('checklist_completed'));
    assert.ok(actions.includes('checklist_deleted'));
  });
});

test('P1: Desktop drafts survive restart (localStorage + Electron encrypted store), avoid clear/save races, and never resurrect deleted drafts', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aquaops-drafts-'));
  try {
    // 1. Electron main-process encrypted draft store verification (strong OS keyring on darwin/win32/linux)
    const fakeSafeStorage = {
      isEncryptionAvailable: () => true,
      getSelectedStorageBackend: () => 'gnome_libsecret',
      encryptString: (plain) => Buffer.from(plain, 'utf8').map((b) => b ^ 0x5A),
      decryptString: (buf) => Buffer.from(buf.map((b) => b ^ 0x5A)).toString('utf8')
    };
    const draftStore = createMainDraftStore({ baseDir: path.join(dir, 'userData-drafts'), safeStorage: fakeSafeStorage });
    const setRes = draftStore.set('org-a:user-1', 'work-order', {
      fields: { address: 'Abaya 99', description: 'Private caller PII phone 555-0188' }
    });
    assert.equal(setRes.ok, true);
    assert.equal(setRes.encrypted, true);

    // Ensure ciphertext on disk does NOT contain plaintext PII
    const files = fs.readdirSync(path.join(dir, 'userData-drafts'));
    assert.equal(files.length, 1);
    const rawDisk = fs.readFileSync(path.join(dir, 'userData-drafts', files[0]), 'utf8');
    assert.equal(rawDisk.includes('555-0188'), false, 'Encrypted Electron draft file must not store plaintext PII');

    // Tenant/user isolation & path traversal rejection
    assert.equal(draftStore.get('org-b:user-2', 'work-order').value, null);
    assert.equal(draftStore.get('../escape', 'work-order').ok, false);

    // Round-trip read after re-opening store (simulated Electron restart)
    const reopenedStore = createMainDraftStore({ baseDir: path.join(dir, 'userData-drafts'), safeStorage: fakeSafeStorage });
    const readRes = reopenedStore.get('org-a:user-1', 'work-order');
    assert.equal(readRes.ok, true);
    assert.equal(readRes.value.fields.address, 'Abaya 99');

    // 2. Import production renderer draft-core.js directly and verify restart survival, honest failure status, and clear/save races
    const draftModuleUrl = pathToFileURL(path.resolve(__dirname, '../src/renderer/draft-core.js')).href;
    const makeWebStorage = (map) => ({
      get length() { return map.size; },
      key: (i) => Array.from(map.keys())[i] ?? null,
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => { map.set(k, String(v)); },
      removeItem: (k) => { map.delete(k); }
    });
    const { createDraftManagerCore: createDraftManager } = await import(draftModuleUrl);

    const session = { organization: { id: 'org-a' }, user: { id: 'user-1' } };
    let serverOnline = false;
    let remoteDraft = null;
    let remoteUpdatedAt = null;
    const statuses = [];
    const serverApi = {
      get: async () => {
        if (!serverOnline) throw new Error('offline');
        return { draft: remoteDraft, updatedAt: remoteUpdatedAt };
      },
      save: async (_key, fields) => {
        if (!serverOnline) throw new Error('offline');
        remoteDraft = { ...fields };
        remoteUpdatedAt = new Date().toISOString();
        return { updatedAt: remoteUpdatedAt };
      },
      remove: async () => {
        if (!serverOnline) throw new Error('offline');
        remoteDraft = null;
        remoteUpdatedAt = null;
      }
    };

    // Unsynchronized offline draft survives restart via Electron encrypted draftStore
    const dm1 = createDraftManager({
      getSession: () => session,
      hasToken: () => true,
      desktopDrafts: {
        get: async (s, k) => draftStore.get(s, k),
        set: async (s, k, v) => draftStore.set(s, k, v),
        delete: async (s, k) => draftStore.delete(s, k)
      },
      serverApi,
      debounceMs: 10,
      onStatusChange: (msg) => statuses.push(msg)
    });
    await dm1.save({ address: 'Restart Street 42', description: 'Unsynced offline intake' }, 'work-order');
    assert.ok(statuses.at(-1).includes('encrypted local storage'));

    // Simulated restart: brand new manager restores unsynced draft even while still offline!
    const dm2 = createDraftManager({
      getSession: () => session,
      hasToken: () => true,
      desktopDrafts: {
        get: async (s, k) => reopenedStore.get(s, k),
        set: async (s, k, v) => reopenedStore.set(s, k, v),
        delete: async (s, k) => reopenedStore.delete(s, k)
      },
      serverApi,
      debounceMs: 10
    });
    const restoredOffline = await dm2.restore('work-order');
    assert.equal(restoredOffline.fields.address, 'Restart Street 42');
    assert.equal(restoredOffline.source, 'desktop-local');
    assert.equal(restoredOffline.encrypted, true);

    // Honest error reporting when BOTH local storage AND server fail (never claim "saved safely"!)
    const failStatuses = [];
    const dmBrokenStorage = createDraftManager({
      getSession: () => session,
      hasToken: () => true,
      desktopDrafts: null,
      localStore: {
        getItem: () => null,
        setItem: () => { throw new Error('QuotaExceededError'); },
        removeItem: () => {}
      },
      serverApi,
      debounceMs: 10,
      onStatusChange: (msg) => failStatuses.push(msg)
    });
    const failedSave = await dmBrokenStorage.save({ address: 'Quota 1', description: 'Cannot save' }, 'work-order');
    assert.equal(failedSave.ok, false);
    assert.ok(failStatuses.at(-1).includes('Warning:'), `Must warn on persistence failure, got: ${failStatuses.at(-1)}`);

    // Race test: slow in-flight PUT vs clear() must NEVER resurrect cleared draft on server
    serverOnline = true;
    let releaseSlowPut;
    const slowPutStarted = new Promise((resolve) => { releaseSlowPut = resolve; });
    let finishSlowPut;
    const slowPutGate = new Promise((resolve) => { finishSlowPut = resolve; });
    let serverCallOrder = [];
    const raceServerApi = {
      get: async () => ({ draft: remoteDraft, updatedAt: remoteUpdatedAt }),
      save: async (_key, fields) => {
        serverCallOrder.push('PUT_START');
        releaseSlowPut();
        await slowPutGate;
        remoteDraft = { ...fields };
        remoteUpdatedAt = new Date().toISOString();
        serverCallOrder.push('PUT_END');
        return { updatedAt: remoteUpdatedAt };
      },
      remove: async () => {
        serverCallOrder.push('DELETE');
        remoteDraft = null;
        remoteUpdatedAt = null;
      }
    };
    const raceLocal = makeWebStorage(new Map());
    const dmRace = createDraftManager({
      getSession: () => session,
      hasToken: () => true,
      desktopDrafts: null,
      localStore: raceLocal,
      serverApi: raceServerApi,
      debounceMs: 5
    });
    const savePromise = dmRace.save({ address: 'Race 10', description: 'Submitted immediately' }, 'work-order');
    await slowPutStarted;
    const clearPromise = dmRace.clear('work-order');
    finishSlowPut();
    await Promise.all([savePromise, clearPromise]);
    assert.deepEqual(serverCallOrder, ['PUT_START', 'PUT_END', 'DELETE'], 'DELETE must execute AFTER in-flight PUT completes');
    assert.equal(remoteDraft, null, 'Discarded draft must not be resurrected by older in-flight PUT');

    // Offline delete tombstone test: failed server DELETE must NOT allow stale server draft to reappear after restart!
    remoteDraft = { address: 'Old Stale Server Draft', description: 'Should stay deleted' };
    remoteUpdatedAt = new Date().toISOString();
    serverOnline = false; // go offline before clearing
    await dm2.clear('work-order');

    // Now come back online and restart -> restore() replays DELETE tombstone and returns null!
    serverOnline = true;
    const dmAfterTombstone = createDraftManager({
      getSession: () => session,
      hasToken: () => true,
      desktopDrafts: {
        get: async (s, k) => reopenedStore.get(s, k),
        set: async (s, k, v) => reopenedStore.set(s, k, v),
        delete: async (s, k) => reopenedStore.delete(s, k)
      },
      serverApi,
      debounceMs: 10
    });
    const resurrected = await dmAfterTombstone.restore('work-order');
    assert.equal(resurrected, null, 'Failed offline server DELETE must never resurrect discarded draft after restart');
    assert.equal(remoteDraft, null, 'Pending delete tombstone must be replayed to server on reconnect');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Edge-1: In-flight mutation cannot be coalesced or deleted when the same operation is edited concurrently', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aquaops-inflight-'));
  try {
    const storage = createFileAsyncStorage(path.join(dir, 'inflight.json'));
    let releasePatch;
    const patchInFlight = new Promise((resolve) => { releasePatch = resolve; });
    let allowPatchComplete;
    const patchGate = new Promise((resolve) => { allowPatchComplete = resolve; });

    const transmittedPatches = [];
    const transmittedChecks = [];
    let serverRev = 1;

    const q = createOfflineQueueManager({
      storage,
      transport: {
        updateWorkOrder: async (_id, payload) => {
          transmittedPatches.push({ ...payload });
          if (transmittedPatches.length === 1) {
            releasePatch();
            await patchGate;
          }
          serverRev += 1;
          return { id: 'wo-1', revision: serverRev, ...payload };
        },
        toggleWorkOrderChecklist: async (_woId, itemId, completed, expectedRevision) => {
          transmittedChecks.push({ itemId, completed, expectedRevision });
          serverRev += 1;
          return { id: itemId, completed, workOrderRevision: serverRev };
        }
      }
    });

    // Enqueue initial notes update on rev 1
    const first = await q.enqueueCrewUpdate({
      kind: 'work_order_patch',
      workOrderId: 'wo-1',
      payload: { status: 'on_site', resolutionNotes: 'Initial reading 2.1 bar', expectedRevision: 1 }
    });

    // Start flushing -> pauses mid-flight inside updateWorkOrder
    const flushPromise = q.flushCrewUpdates();
    await patchInFlight;

    // While first patch is in-flight, user edits notes again on the SAME work order & status
    const second = await q.enqueueCrewUpdate({
      kind: 'work_order_patch',
      workOrderId: 'wo-1',
      payload: { status: 'on_site', resolutionNotes: 'Final reading 4.5 bar after repair', expectedRevision: 1 }
    });
    assert.notEqual(second.operation.id, first.operation.id, 'Must NOT coalesce into an in-flight operation');
    assert.equal(second.operation.chainedFromOperationId, first.operation.id);

    // Let first patch acknowledge -> must delete ONLY first op and chain rev 2 onto second op!
    allowPatchComplete();
    const res1 = await flushPromise;
    assert.equal(res1.sent, 1);
    assert.equal(res1.pendingCount, 1, 'Newer mutation enqueued while first was in flight must NOT be deleted');
    assert.equal(res1.items[0].id, second.operation.id);
    assert.equal(res1.items[0].payload.resolutionNotes, 'Final reading 4.5 bar after repair');
    assert.equal(res1.items[0].payload.expectedRevision, 2, 'Chained op must inherit bumped server revision');

    // Second flush delivers the newer edit cleanly with rev 2
    const res2 = await q.flushCrewUpdates();
    assert.equal(res2.sent, 1);
    assert.equal(res2.pendingCount, 0);
    assert.equal(transmittedPatches.length, 2);
    assert.equal(transmittedPatches[0].resolutionNotes, 'Initial reading 2.1 bar');
    assert.equal(transmittedPatches[1].resolutionNotes, 'Final reading 4.5 bar after repair');
    assert.equal(transmittedPatches[1].expectedRevision, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Edge-2: Corrupted persisted queue JSON is preserved for recovery, reported explicitly, and never silently overwritten', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aquaops-corrupt-'));
  try {
    const storageFile = path.join(dir, 'corrupt.json');
    const storage = createFileAsyncStorage(storageFile);
    const damagedPayload = '{"version":2,"items":[{"id":"lost-work","notes":"do-not-wipe"';
    await storage.setItem('aquaops.mobile.crew-outbox', damagedPayload);

    const q = createOfflineQueueManager({
      storage,
      transport: { updateWorkOrder: async () => ({ revision: 2 }) }
    });

    // Summary explicitly reports corruption instead of pretending queue is empty
    const sum = await q.getCrewSummary();
    assert.equal(sum.storageCorrupted, true);
    assert.ok(sum.storageError.includes('corrupted'));
    assert.equal(sum.corruptedBackupKey, 'aquaops.mobile.crew-outbox.corrupted');

    // Enqueue and flush MUST reject with QUEUE_STORAGE_CORRUPTED without overwriting the damaged storage
    await assert.rejects(
      () => q.enqueueCrewUpdate({ kind: 'message', workOrderId: 'wo-1', body: 'Hello' }),
      (err) => err.code === 'QUEUE_STORAGE_CORRUPTED'
    );
    await assert.rejects(
      () => q.flushCrewUpdates(),
      (err) => err.code === 'QUEUE_STORAGE_CORRUPTED'
    );

    // Verify damaged raw bytes are STILL intact in primary key AND preserved in recovery backup key
    const inspected = await q.inspectCorruptedStorage('crew');
    assert.equal(inspected.raw, damagedPayload);
    assert.equal(inspected.backup.raw, damagedPayload);

    // Explicit recovery resets active queue while preserving damaged backup snapshot
    await q.resetCorruptedQueue('crew', { preserveBackup: true });
    const recoveredSum = await q.getCrewSummary();
    assert.equal(recoveredSum.storageCorrupted, false);
    const afterResetInspect = await q.inspectCorruptedStorage('crew');
    assert.equal(afterResetInspect.backup.raw, damagedPayload, 'Backup snapshot must stay preserved after reset');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Edge-3: Per-user isolated mobile queues prevent logout/account-switch data loss and block cross-auth in-flight flushes', async () => {
  await withServer(async ({ app, baseUrl, directory }) => {
    const pass = 'Auth-Boundary-Pass-1!';
    seedUser(app.locals.db, { email: 'disp-edge@test.local', password: pass, displayName: 'Dispatcher', role: 'dispatcher' });
    seedUser(app.locals.db, { email: 'crew-a@test.local', password: pass, displayName: 'Crew A', role: 'crew', crewId: 'crew-north' });
    seedUser(app.locals.db, { email: 'crew-b@test.local', password: pass, displayName: 'Crew B', role: 'crew', crewId: 'crew-central' });
    const disp = await login(baseUrl, 'disp-edge@test.local', pass);

    const woA = await apiJson(baseUrl, '/api/work-orders', {
      method: 'POST',
      headers: disp.headers,
      body: JSON.stringify({
        category: 'Leak', priority: 'normal', status: 'assigned', assignedCrewId: 'crew-north',
        address: 'Scope A 1', description: 'Crew A job'
      })
    });

    const secureMap = new Map();
    const secureStore = {
      WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1,
      getItemAsync: async (k) => (secureMap.has(k) ? secureMap.get(k) : null),
      setItemAsync: async (k, v) => { secureMap.set(k, String(v)); },
      deleteItemAsync: async (k) => { secureMap.delete(k); }
    };
    const asyncStorage = createFileAsyncStorage(path.join(directory, 'mobile-multiuser.json'));

    let delayNextPatch = false;
    let offline = false;
    let patchStartedResolve;
    const patchStarted = new Promise((r) => { patchStartedResolve = r; });
    let releasePatch;
    const patchGate = new Promise((r) => { releasePatch = r; });
    const authHeadersSeenByPatch = [];

    const openMobileClient = () => createMobileSessionClient({
      apiUrl: baseUrl,
      secureStore,
      asyncStorage,
      fetchImpl: async (url, options = {}) => {
        if (offline) throw new Error('QA connection interrupted');
        if (delayNextPatch && String(url).includes(`/api/work-orders/${woA.body.id}`) && options.method === 'PATCH') {
          authHeadersSeenByPatch.push(options.headers?.Authorization || '');
          delayNextPatch = false;
          patchStartedResolve();
          await patchGate;
        }
        return fetch(url, options);
      }
    });

    // 1. Crew A signs in and queues offline update
    const client = openMobileClient();
    await client.signIn('crew-a@test.local', pass);
    const snapshot = { orders: [{ ...woA.body, address: 'Ленина 19' }] };
    await client.writeOperationsCache(snapshot);
    offline = true;
    const restarted = openMobileClient();
    assert.equal((await restarted.restoreSession()).offlineBoot, true);
    assert.deepEqual(await restarted.readOperationsCache(), snapshot);
    offline = false;
    await client.getQueueManager().enqueueCrewUpdate({
      kind: 'work_order_patch',
      workOrderId: woA.body.id,
      payload: { status: 'en_route', resolutionNotes: 'Crew A unsynced work', expectedRevision: 1 }
    });

    // 2. signOut with require_confirmation MUST reject rather than silently destroying unsynced work
    await assert.rejects(
      () => client.signOut({ unsyncedPolicy: 'require_confirmation' }),
      (err) => err.code === 'UNSYNCED_WORK_EXISTS' && err.unsynced.totalCount === 1
    );

    // 3. Start an in-flight flush for Crew A, then sign out (preserve) mid-flight -> must abort cleanly across auth boundary!
    delayNextPatch = true;
    const inFlightFlush = client.getQueueManager().flushCrewUpdates();
    await patchStarted;
    const signOutPromise = client.signOut({ unsyncedPolicy: 'preserve' });
    releasePatch();
    const [flushRes, signOutRes] = await Promise.all([inFlightFlush, signOutPromise]);
    assert.equal(flushRes.abortedByAuthBoundary, true, 'In-flight flush must abort when auth boundary changes');
    assert.equal(signOutRes.signedOut, true);

    // 4. Crew B signs in -> Crew B sees ZERO items from Crew A, and Crew A's isolated queue is NOT wiped
    await client.signIn('crew-b@test.local', pass);
    assert.equal(await client.readOperationsCache(), null);
    const sumB = await client.getQueueManager().getCrewSummary();
    assert.equal(sumB.totalCount, 0, 'Crew B must never see Crew A queued work');
    await client.signOut({ unsyncedPolicy: 'preserve' });

    // 5. Crew A signs back in -> Crew A's isolated queue is STILL preserved on device!
    await client.signIn('crew-a@test.local', pass);
    const sumARestored = await client.getQueueManager().getCrewSummary();
    assert.equal(sumARestored.totalCount, 1, 'Account switching must NOT destroy Crew A isolated unsynced work');
  });
});

test('Edge-4: Electron draft store never downgrades to plaintext disk storage and rejects insecure Linux basic_text backend', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aquaops-linux-sec-'));
  try {
    // 1. Linux safeStorage reporting basic_text (hardcoded password) must be rejected as insecure
    const linuxBasicSafeStorage = {
      isEncryptionAvailable: () => true,
      getSelectedStorageBackend: () => 'basic_text',
      encryptString: () => { throw new Error('must not be called for basic_text'); }
    };
    const statusBasic = inspectEncryptionSupport(linuxBasicSafeStorage, 'linux');
    assert.equal(statusBasic.strongEncryption, false);
    assert.equal(statusBasic.backend, 'basic_text');

    const storeDir = path.join(dir, 'drafts-basic');
    const storeBasic = createMainDraftStore({ baseDir: storeDir, safeStorage: linuxBasicSafeStorage, platform: 'linux' });
    const setMem = storeBasic.set('org-1:user-1', 'work-order', { fields: { address: 'Secret PII 12', reporterPhone: '555-9999' } });
    assert.equal(setMem.ok, true);
    assert.equal(setMem.encrypted, false);
    assert.equal(setMem.durable, false);
    assert.equal(setMem.persistenceMode, 'memory_only');
    assert.ok(setMem.warning.includes('basic_text'));
    // Verify ZERO files written to disk!
    assert.equal(fs.existsSync(storeDir), false, 'Sensitive draft must NOT be written to disk in plaintext');

    // Explicit encrypted-disk requirement must fail cleanly
    const strictFail = storeBasic.set('org-1:user-1', 'work-order', { fields: { address: 'Secret' } }, { requireEncryptedDisk: true });
    assert.equal(strictFail.ok, false);
    assert.equal(strictFail.code, 'OS_ENCRYPTION_UNAVAILABLE');

    // 2. Verify renderer draft-core surfaces accurate memory-only warning when offline
    const draftModuleUrl = pathToFileURL(path.resolve(__dirname, '../src/renderer/draft-core.js')).href;
    const { createDraftManagerCore } = await import(draftModuleUrl);
    const warnings = [];
    const dm = createDraftManagerCore({
      getSession: () => ({ organization: { id: 'org-1' }, user: { id: 'user-1' } }),
      hasToken: () => true,
      desktopDrafts: {
        get: async (s, k) => storeBasic.get(s, k),
        set: async (s, k, v) => storeBasic.set(s, k, v),
        delete: async (s, k) => storeBasic.delete(s, k)
      },
      serverApi: {
        get: async () => { throw new Error('offline'); },
        save: async () => { throw new Error('offline'); },
        remove: async () => {}
      },
      debounceMs: 5,
      onStatusChange: (msg) => warnings.push(msg)
    });
    const saveRes = await dm.save({ address: 'Linux Offline 5', description: 'Leak' }, 'work-order');
    assert.equal(saveRes.durableLocal, false);
    assert.equal(saveRes.persistenceMode, 'memory_only');
    assert.ok(warnings.at(-1).includes('memory only'), `Expected honest memory-only warning, got: ${warnings.at(-1)}`);
    assert.equal(warnings.at(-1).includes('survives restart'), false);

    // 3. Linux with real gnome_libsecret backend DOES encrypt to disk
    const linuxKeyringSafeStorage = {
      isEncryptionAvailable: () => true,
      getSelectedStorageBackend: () => 'gnome_libsecret',
      encryptString: (plain) => Buffer.from(plain, 'utf8').map((b) => b ^ 0x3C),
      decryptString: (buf) => Buffer.from(buf.map((b) => b ^ 0x3C)).toString('utf8')
    };
    const strongStatus = inspectEncryptionSupport(linuxKeyringSafeStorage, 'linux');
    assert.equal(strongStatus.strongEncryption, true);
    assert.equal(strongStatus.backend, 'gnome_libsecret');
    const storeStrong = createMainDraftStore({ baseDir: path.join(dir, 'drafts-strong'), safeStorage: linuxKeyringSafeStorage, platform: 'linux' });
    const setEnc = storeStrong.set('org-1:user-1', 'work-order', { fields: { address: 'Encrypted Linux 9' } });
    assert.equal(setEnc.ok, true);
    assert.equal(setEnc.encrypted, true);
    assert.equal(setEnc.durable, true);
    assert.equal(setEnc.persistenceMode, 'encrypted_disk');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
