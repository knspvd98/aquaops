const DEFAULT_MAX_CAPACITY = 50;
const DEFAULT_WARNING_THRESHOLD = 40;
const DEFAULT_BASE_BACKOFF_MS = 2_000;
const DEFAULT_MAX_BACKOFF_MS = 5 * 60_000;
const MAX_RESOLVED_CONFLICT_HISTORY = 20;

function generateId(prefix) {
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}-${Date.now()}-${rand}`;
}

function createEmptyState() {
  return {
    version: 2,
    authSuspended: false,
    authSuspendedAt: null,
    authSuspendedReason: '',
    rateLimitedUntil: null,
    items: [],
    conflicts: []
  };
}

function parseStateStrict(raw, fallbackKind) {
  if (raw === null || raw === undefined || raw === '') {
    return { ok: true, state: createEmptyState() };
  }
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Persisted offline queue storage is not a valid JSON string.', raw: String(raw) };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return {
      ok: false,
      error: `Corrupted offline queue JSON: ${err?.message || 'parse error'}`,
      raw
    };
  }
  if (Array.isArray(parsed)) {
    const now = new Date().toISOString();
    return {
      ok: true,
      state: {
        ...createEmptyState(),
        items: parsed.map((entry) => ({
          id: entry.id || generateId(fallbackKind === 'report' ? 'report-op' : 'crew-op'),
          kind: entry.kind || (fallbackKind === 'report' ? 'resident_report' : 'work_order_patch'),
          idempotencyKey: entry.idempotencyKey || entry.payload?.clientRequestId || generateId('idem'),
          attachmentIdempotencyKey: entry.attachment ? (entry.attachmentIdempotencyKey || generateId('att')) : null,
          ...entry,
          mutationVersion: Number(entry.mutationVersion || 1),
          status: entry.status || 'pending',
          stage: entry.stage || (entry.createdOrderId ? 'upload_attachment' : 'create_work_order'),
          errorCategory: entry.errorCategory || '',
          errorStatus: entry.errorStatus ?? null,
          errorMessage: entry.errorMessage || '',
          attemptCount: Number(entry.attemptCount || 0),
          nextRetryAt: entry.nextRetryAt || null,
          queuedAt: entry.queuedAt || now,
          updatedAt: entry.updatedAt || entry.queuedAt || now
        }))
      }
    };
  }
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    if (parsed.items !== undefined && !Array.isArray(parsed.items)) {
      return { ok: false, error: 'Corrupted offline queue structure: items must be an array.', raw };
    }
    if (parsed.conflicts !== undefined && !Array.isArray(parsed.conflicts)) {
      return { ok: false, error: 'Corrupted offline queue structure: conflicts must be an array.', raw };
    }
    return {
      ok: true,
      state: {
        version: 2,
        authSuspended: Boolean(parsed.authSuspended),
        authSuspendedAt: parsed.authSuspendedAt || null,
        authSuspendedReason: String(parsed.authSuspendedReason || ''),
        rateLimitedUntil: parsed.rateLimitedUntil || null,
        items: Array.isArray(parsed.items)
          ? parsed.items.map((item) => ({ ...item, mutationVersion: Number(item.mutationVersion || 1) }))
          : [],
        conflicts: Array.isArray(parsed.conflicts) ? parsed.conflicts : []
      }
    };
  }
  return {
    ok: false,
    error: 'Corrupted offline queue storage: unexpected top-level value.',
    raw
  };
}

function parseRetryAfterMs(retryAfter, nowMs, baseBackoffMs, maxBackoffMs) {
  if (retryAfter !== undefined && retryAfter !== null && String(retryAfter).trim() !== '') {
    const raw = String(retryAfter).trim();
    const seconds = Number(raw);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(Math.max(Math.round(seconds * 1000), 250), maxBackoffMs);
    }
    const parsedDate = Date.parse(raw);
    if (Number.isFinite(parsedDate)) {
      const delta = parsedDate - nowMs;
      return Math.min(Math.max(delta, 250), maxBackoffMs);
    }
  }
  return Math.min(baseBackoffMs, maxBackoffMs);
}

function computeBackoffMs(attemptCount, baseBackoffMs, maxBackoffMs) {
  const power = Math.max(0, Math.min(Number(attemptCount || 1) - 1, 10));
  return Math.min(baseBackoffMs * (2 ** power), maxBackoffMs);
}

function classifyError(error, attemptCount, nowMs, baseBackoffMs, maxBackoffMs) {
  const status = Number(error?.status || 0);
  if (error?.code === 'AUTH_BOUNDARY_CROSSED') {
    return { kind: 'auth_boundary', abortFlush: true, retryable: false, status: 0 };
  }
  if (error?.code === 'ATTACHMENT_UNAVAILABLE') {
    return { kind: 'attachment_unavailable', durableFailure: true, retryable: false, status: 0 };
  }
  if (status === 401) {
    return { kind: 'auth_suspended', suspendAuth: true, retryable: false, status };
  }
  if (status === 403) {
    return { kind: 'permission_denied', durableFailure: true, retryable: false, status };
  }
  if (status === 409) {
    return { kind: 'conflict', durableConflict: true, retryable: false, status };
  }
  if (status === 429) {
    const delayMs = parseRetryAfterMs(error?.retryAfter, nowMs, baseBackoffMs, maxBackoffMs);
    return { kind: 'rate_limited', retryable: true, delayMs, status };
  }
  if (!status || status >= 500 || status === 408) {
    const delayMs = computeBackoffMs(attemptCount, baseBackoffMs, maxBackoffMs);
    return { kind: 'transient', retryable: true, delayMs, status };
  }
  return { kind: 'validation', durableFailure: true, retryable: false, status };
}

function isDue(item, nowMs, force = false) {
  if (item.status !== 'pending') return false;
  if (force || !item.nextRetryAt) return true;
  const dueAt = Date.parse(item.nextRetryAt);
  return !Number.isFinite(dueAt) || dueAt <= nowMs;
}

function createOfflineQueueManager({
  storage,
  transport,
  reportKey = 'aquaops.mobile.report-outbox',
  crewKey = 'aquaops.mobile.crew-outbox',
  maxCapacity = DEFAULT_MAX_CAPACITY,
  warningThreshold = DEFAULT_WARNING_THRESHOLD,
  baseBackoffMs = DEFAULT_BASE_BACKOFF_MS,
  maxBackoffMs = DEFAULT_MAX_BACKOFF_MS,
  now = () => Date.now(),
  verifyAttachmentUri = null,
  assertAuthContext = null
}) {
  const locks = new Map();
  const activeFlushes = new Map();
  const inFlightOperationIds = new Set();

  function backupKeyFor(key) {
    return `${key}.corrupted`;
  }

  function withStorageLock(key, fn) {
    const previous = locks.get(key) || Promise.resolve();
    const next = previous.then(() => fn(), () => fn());
    const tracked = next.then(
      () => { if (locks.get(key) === tracked) locks.delete(key); },
      () => { if (locks.get(key) === tracked) locks.delete(key); }
    );
    locks.set(key, tracked);
    return next;
  }

  async function preserveCorruptedSnapshotUnlocked(key, raw, parseError) {
    const bKey = backupKeyFor(key);
    try {
      const existing = await storage.getItem(bKey);
      if (!existing) {
        await storage.setItem(bKey, JSON.stringify({
          quarantinedAt: new Date(now()).toISOString(),
          originalKey: key,
          error: parseError,
          raw
        }));
      }
    } catch {
      // Primary key remains untouched even if backup write fails
    }
    return bKey;
  }

  async function readStateStrictUnlocked(key, fallbackKind) {
    const raw = await storage.getItem(key);
    const parsed = parseStateStrict(raw, fallbackKind);
    if (!parsed.ok) {
      const backupKey = await preserveCorruptedSnapshotUnlocked(key, parsed.raw, parsed.error);
      const err = new Error(
        `Offline queue storage is corrupted and was preserved for recovery (${parsed.error}). Explicit recovery is required before modifying this queue.`
      );
      err.code = 'QUEUE_STORAGE_CORRUPTED';
      err.storageKey = key;
      err.backupKey = backupKey;
      err.corruptedRaw = parsed.raw;
      throw err;
    }
    return parsed.state;
  }

  async function writeStateUnlocked(key, state) {
    const hasData = state.items.length > 0 || state.conflicts.length > 0 || state.authSuspended;
    if (!hasData) {
      await storage.removeItem(key);
      return;
    }
    await storage.setItem(key, JSON.stringify(state));
  }

  function activeCount(state) {
    const activeConflicts = state.conflicts.filter((c) => c.resolutionStatus === 'pending').length;
    return state.items.length + activeConflicts;
  }

  function assertCapacity(state, queueLabel) {
    const count = activeCount(state);
    if (count >= maxCapacity) {
      const err = new Error(
        `Offline ${queueLabel} queue is full (${count}/${maxCapacity}). Sync online or resolve/discard failed items before adding more.`
      );
      err.code = 'QUEUE_CAPACITY_EXCEEDED';
      err.capacity = { totalCount: count, maxCapacity };
      throw err;
    }
  }

  function pruneResolvedConflicts(conflicts) {
    const active = conflicts.filter((c) => c.resolutionStatus === 'pending' || c.resolutionStatus === 'retried');
    const done = conflicts
      .filter((c) => c.resolutionStatus === 'resolved' || c.resolutionStatus === 'discarded')
      .slice(-MAX_RESOLVED_CONFLICT_HISTORY);
    return [...active, ...done];
  }

  function summarizeState(state) {
    const pendingCount = state.items.filter((i) => i.status === 'pending').length;
    const failedCount = state.items.filter((i) => i.status === 'failed').length;
    const conflictCount = state.conflicts.filter((c) => c.resolutionStatus === 'pending').length;
    const totalCount = pendingCount + failedCount + conflictCount;
    return {
      pendingCount,
      failedCount,
      conflictCount,
      totalCount,
      maxCapacity,
      warningThreshold,
      nearCapacity: totalCount >= warningThreshold && totalCount < maxCapacity,
      atCapacity: totalCount >= maxCapacity,
      authSuspended: Boolean(state.authSuspended),
      authSuspendedReason: state.authSuspendedReason || '',
      storageCorrupted: false,
      storageError: '',
      corruptedBackupKey: '',
      items: state.items,
      conflicts: state.conflicts.filter((c) => c.resolutionStatus === 'pending')
    };
  }

  function corruptedSummary(err) {
    return {
      pendingCount: 0,
      failedCount: 0,
      conflictCount: 0,
      totalCount: 0,
      maxCapacity,
      warningThreshold,
      nearCapacity: false,
      atCapacity: false,
      authSuspended: false,
      authSuspendedReason: '',
      storageCorrupted: true,
      storageError: err.message,
      corruptedBackupKey: err.backupKey || '',
      items: [],
      conflicts: []
    };
  }

  async function enqueueReport(payload, attachment = null) {
    return withStorageLock(reportKey, async () => {
      const state = await readStateStrictUnlocked(reportKey, 'report');
      assertCapacity(state, 'report');
      const nowIso = new Date(now()).toISOString();
      const id = generateId('report-op');
      const idempotencyKey = payload?.clientRequestId || generateId('wo-req');
      const normalizedPayload = { ...payload, clientRequestId: idempotencyKey };
      const item = {
        id,
        kind: 'resident_report',
        mutationVersion: 1,
        idempotencyKey,
        attachmentIdempotencyKey: attachment ? generateId('att-req') : null,
        payload: normalizedPayload,
        attachment: attachment ? {
          uri: attachment.uri,
          fileName: attachment.fileName || `report-${now()}.jpg`,
          mimeType: attachment.mimeType || 'image/jpeg',
          fileSize: attachment.fileSize || null
        } : null,
        createdOrderId: '',
        createdOrderReference: '',
        status: 'pending',
        stage: 'create_work_order',
        errorCategory: '',
        errorStatus: null,
        errorMessage: '',
        attemptCount: 0,
        nextRetryAt: null,
        queuedAt: nowIso,
        updatedAt: nowIso
      };
      state.items.push(item);
      await writeStateUnlocked(reportKey, state);
      return item;
    });
  }

  async function enqueueCrewUpdate(entry) {
    return withStorageLock(crewKey, async () => {
      const state = await readStateStrictUnlocked(crewKey, 'crew');
      const nowIso = new Date(now()).toISOString();
      const id = entry.id || generateId('crew-op');

      const pendingSameOrder = state.items.filter(
        (op) => op.status === 'pending' && op.workOrderId === entry.workOrderId
      );
      const lastSameOrder = pendingSameOrder.at(-1) || null;
      const lastSameOrderInFlight = Boolean(lastSameOrder && inFlightOperationIds.has(lastSameOrder.id));

      if (entry.kind === 'checklist_toggle') {
        // Coalesce ONLY if the immediately preceding pending op is toggling the same item AND is NOT currently in flight
        if (
          lastSameOrder &&
          !lastSameOrderInFlight &&
          lastSameOrder.kind === 'checklist_toggle' &&
          lastSameOrder.itemId === entry.itemId
        ) {
          const idx = state.items.findIndex((op) => op.id === lastSameOrder.id);
          state.items[idx] = {
            ...lastSameOrder,
            completed: Boolean(entry.completed),
            mutationVersion: Number(lastSameOrder.mutationVersion || 1) + 1,
            updatedAt: nowIso
          };
          await writeStateUnlocked(crewKey, state);
          return { operation: state.items[idx], summary: summarizeState(state) };
        }
      }

      if (entry.kind === 'work_order_patch') {
        // Merge ONLY when updating notes/materials WITHOUT changing status AND the op is NOT currently in flight
        const prevStatus = lastSameOrder?.payload?.status;
        const nextStatus = entry.payload?.status;
        if (
          lastSameOrder &&
          !lastSameOrderInFlight &&
          lastSameOrder.kind === 'work_order_patch' &&
          prevStatus === nextStatus
        ) {
          const idx = state.items.findIndex((op) => op.id === lastSameOrder.id);
          state.items[idx] = {
            ...lastSameOrder,
            payload: {
              ...lastSameOrder.payload,
              ...entry.payload,
              expectedRevision: lastSameOrder.payload.expectedRevision
            },
            mutationVersion: Number(lastSameOrder.mutationVersion || 1) + 1,
            updatedAt: nowIso
          };
          await writeStateUnlocked(crewKey, state);
          return { operation: state.items[idx], summary: summarizeState(state) };
        }
      }

      assertCapacity(state, 'crew');

      const lastRevOp = [...pendingSameOrder]
        .reverse()
        .find((op) => op.kind === 'work_order_patch' || op.kind === 'checklist_toggle');

      const operation = {
        id,
        kind: entry.kind,
        mutationVersion: 1,
        workOrderId: entry.workOrderId,
        workOrderReference: entry.workOrderReference || '',
        idempotencyKey: entry.idempotencyKey || generateId(entry.kind === 'message' ? 'msg-req' : entry.kind === 'attachment' ? 'att-req' : 'op-req'),
        payload: entry.payload ? { ...entry.payload } : undefined,
        itemId: entry.itemId,
        itemLabel: entry.itemLabel || '',
        completed: entry.completed,
        expectedRevision: entry.expectedRevision ?? entry.payload?.expectedRevision ?? null,
        body: entry.body,
        visibility: entry.visibility,
        attachment: entry.attachment ? {
          uri: entry.attachment.uri,
          fileName: entry.attachment.fileName || `site-${now()}.jpg`,
          mimeType: entry.attachment.mimeType || 'image/jpeg',
          fileSize: entry.attachment.fileSize || null
        } : undefined,
        chainedFromOperationId: (entry.kind === 'work_order_patch' || entry.kind === 'checklist_toggle') && lastRevOp
          ? lastRevOp.id
          : null,
        fromConflictId: entry.fromConflictId || null,
        status: 'pending',
        errorCategory: '',
        errorStatus: null,
        errorMessage: '',
        attemptCount: 0,
        nextRetryAt: null,
        queuedAt: nowIso,
        updatedAt: nowIso
      };

      state.items.push(operation);
      await writeStateUnlocked(crewKey, state);
      return { operation, summary: summarizeState(state) };
    });
  }

  function checkAuthBoundary() {
    if (assertAuthContext && !assertAuthContext()) {
      const err = new Error('Authentication session changed while synchronization was in flight.');
      err.code = 'AUTH_BOUNDARY_CROSSED';
      throw err;
    }
  }

  async function flushReports({ force = false } = {}) {
    if (activeFlushes.has(reportKey)) {
      return activeFlushes.get(reportKey);
    }
    const run = (async () => {
      checkAuthBoundary();
      const snapshot = await withStorageLock(reportKey, () => readStateStrictUnlocked(reportKey, 'report'));
      if (snapshot.authSuspended) {
        return { sent: 0, ...summarizeState(snapshot), suspended: true };
      }
      if (!force && snapshot.rateLimitedUntil && Date.parse(snapshot.rateLimitedUntil) > now()) {
        return { sent: 0, ...summarizeState(snapshot), suspended: false, rateLimited: true };
      }
      const dueIds = snapshot.items.filter((i) => isDue(i, now(), force)).map((i) => i.id);
      if (!dueIds.length) {
        return { sent: 0, ...summarizeState(snapshot), suspended: false };
      }

      let sent = 0;
      let suspended = false;
      let abortedByAuthBoundary = false;

      for (const itemId of dueIds) {
        if (suspended || abortedByAuthBoundary) break;
        const current = await withStorageLock(reportKey, async () => {
          if (assertAuthContext && !assertAuthContext()) return { aborted: true };
          const st = await readStateStrictUnlocked(reportKey, 'report');
          if (st.authSuspended) return null;
          const found = st.items.find((i) => i.id === itemId);
          if (!found || !isDue(found, now(), force)) return null;
          inFlightOperationIds.add(found.id);
          return found;
        });
        if (current?.aborted) {
          abortedByAuthBoundary = true;
          break;
        }
        if (!current) continue;

        try {
          let orderId = current.createdOrderId || '';
          let orderRef = current.createdOrderReference || '';

          if (!orderId) {
            try {
              checkAuthBoundary();
              const created = await transport.createWorkOrder(current.payload, current.idempotencyKey);
              checkAuthBoundary();
              orderId = created.id;
              orderRef = created.reference || current.payload?.reference || '';
              await withStorageLock(reportKey, async () => {
                if (assertAuthContext && !assertAuthContext()) return;
                const st = await readStateStrictUnlocked(reportKey, 'report');
                const idx = st.items.findIndex((i) => i.id === itemId && i.mutationVersion === current.mutationVersion);
                if (idx < 0) return;
                if (!st.items[idx].attachment) {
                  st.items.splice(idx, 1);
                } else {
                  st.items[idx] = {
                    ...st.items[idx],
                    createdOrderId: orderId,
                    createdOrderReference: orderRef,
                    stage: 'upload_attachment',
                    errorCategory: '',
                    errorStatus: null,
                    errorMessage: '',
                    attemptCount: 0,
                    nextRetryAt: null,
                    updatedAt: new Date(now()).toISOString()
                  };
                }
                await writeStateUnlocked(reportKey, st);
              });
              if (!current.attachment) {
                sent += 1;
                continue;
              }
            } catch (error) {
              if (error?.code === 'AUTH_BOUNDARY_CROSSED') {
                abortedByAuthBoundary = true;
                continue;
              }
              const outcome = await handleReportError(itemId, 'create_work_order', error);
              if (outcome.suspended) suspended = true;
              continue;
            }
          }

          if (current.attachment) {
            try {
              checkAuthBoundary();
              if (verifyAttachmentUri) {
                const readable = await verifyAttachmentUri(current.attachment.uri);
                if (!readable) {
                  const err = new Error('Queued photo file is no longer accessible on this device. Re-select the photo or finish without it.');
                  err.code = 'ATTACHMENT_UNAVAILABLE';
                  throw err;
                }
              }
              await transport.uploadWorkOrderAttachment(orderId, current.attachment, current.attachmentIdempotencyKey);
              checkAuthBoundary();
              await withStorageLock(reportKey, async () => {
                if (assertAuthContext && !assertAuthContext()) return;
                const st = await readStateStrictUnlocked(reportKey, 'report');
                st.items = st.items.filter((i) => !(i.id === itemId && i.mutationVersion === current.mutationVersion));
                await writeStateUnlocked(reportKey, st);
              });
              sent += 1;
            } catch (error) {
              if (error?.code === 'AUTH_BOUNDARY_CROSSED') {
                abortedByAuthBoundary = true;
                continue;
              }
              const outcome = await handleReportError(itemId, 'upload_attachment', error, orderId, orderRef);
              if (outcome.suspended) suspended = true;
            }
          }
        } finally {
          inFlightOperationIds.delete(current.id);
        }
      }

      const finalState = await withStorageLock(reportKey, () => readStateStrictUnlocked(reportKey, 'report'));
      return { sent, ...summarizeState(finalState), suspended: Boolean(finalState.authSuspended), abortedByAuthBoundary };
    })();

    activeFlushes.set(reportKey, run);
    try {
      return await run;
    } finally {
      activeFlushes.delete(reportKey);
    }
  }

  async function handleReportError(itemId, stage, error, createdOrderId = '', createdOrderReference = '') {
    const nowMs = now();
    const nowIso = new Date(nowMs).toISOString();
    return withStorageLock(reportKey, async () => {
      if (assertAuthContext && !assertAuthContext()) return { suspended: false, aborted: true };
      const st = await readStateStrictUnlocked(reportKey, 'report');
      const idx = st.items.findIndex((i) => i.id === itemId);
      if (idx < 0) return { suspended: false };
      const item = st.items[idx];
      const nextAttempt = Number(item.attemptCount || 0) + 1;
      const classification = classifyError(error, nextAttempt, nowMs, baseBackoffMs, maxBackoffMs);

      if (classification.abortFlush) {
        return { suspended: false, aborted: true };
      }

      if (classification.suspendAuth) {
        st.authSuspended = true;
        st.authSuspendedAt = nowIso;
        st.authSuspendedReason = error?.message || 'Session expired. Sign in to resume synchronization.';
        if (createdOrderId && !item.createdOrderId) {
          st.items[idx] = { ...item, createdOrderId, createdOrderReference, stage, updatedAt: nowIso };
        }
        await writeStateUnlocked(reportKey, st);
        return { suspended: true };
      }

      if (classification.retryable) {
        const retryAtIso = new Date(nowMs + classification.delayMs).toISOString();
        if (classification.kind === 'rate_limited') {
          st.rateLimitedUntil = retryAtIso;
        }
        st.items[idx] = {
          ...item,
          createdOrderId: createdOrderId || item.createdOrderId,
          createdOrderReference: createdOrderReference || item.createdOrderReference,
          stage,
          status: 'pending',
          errorCategory: classification.kind,
          errorStatus: classification.status || null,
          errorMessage: error?.message || 'Temporary synchronization failure.',
          attemptCount: nextAttempt,
          nextRetryAt: retryAtIso,
          updatedAt: nowIso
        };
      } else {
        st.items[idx] = {
          ...item,
          createdOrderId: createdOrderId || item.createdOrderId,
          createdOrderReference: createdOrderReference || item.createdOrderReference,
          stage,
          status: 'failed',
          errorCategory: classification.kind,
          errorStatus: classification.status || null,
          errorMessage: error?.message || 'Operation rejected by server.',
          attemptCount: nextAttempt,
          nextRetryAt: null,
          updatedAt: nowIso
        };
      }
      await writeStateUnlocked(reportKey, st);
      return { suspended: false };
    });
  }

  async function flushCrewUpdates({ force = false } = {}) {
    if (activeFlushes.has(crewKey)) {
      return activeFlushes.get(crewKey);
    }
    const run = (async () => {
      checkAuthBoundary();
      const snapshot = await withStorageLock(crewKey, () => readStateStrictUnlocked(crewKey, 'crew'));
      if (snapshot.authSuspended) {
        return { sent: 0, ...summarizeState(snapshot), suspended: true };
      }
      const currentNow = now();
      if (!force && snapshot.rateLimitedUntil && Date.parse(snapshot.rateLimitedUntil) > currentNow) {
        return { sent: 0, ...summarizeState(snapshot), suspended: false, rateLimited: true };
      }

      const blockedWorkOrders = new Set();
      for (const c of snapshot.conflicts) {
        if (c.resolutionStatus === 'pending' && c.workOrderId) blockedWorkOrders.add(c.workOrderId);
      }
      const candidateIds = [];
      for (const item of snapshot.items) {
        if (item.status === 'failed') {
          if (item.workOrderId) blockedWorkOrders.add(item.workOrderId);
          continue;
        }
        if (item.workOrderId && blockedWorkOrders.has(item.workOrderId)) {
          continue;
        }
        if (!isDue(item, currentNow, force)) {
          if (item.workOrderId) blockedWorkOrders.add(item.workOrderId);
          continue;
        }
        candidateIds.push(item.id);
      }
      if (!candidateIds.length) {
        return { sent: 0, ...summarizeState(snapshot), suspended: false };
      }

      let sent = 0;
      let suspended = false;
      let rateLimited = false;
      let abortedByAuthBoundary = false;

      for (const opId of candidateIds) {
        if (suspended || rateLimited || abortedByAuthBoundary) break;
        const op = await withStorageLock(crewKey, async () => {
          if (assertAuthContext && !assertAuthContext()) return { aborted: true };
          const st = await readStateStrictUnlocked(crewKey, 'crew');
          if (st.authSuspended) return null;
          const found = st.items.find((i) => i.id === opId);
          if (!found || !isDue(found, now(), force)) return null;
          // Mark in-flight under the storage lock so concurrent enqueues CANNOT coalesce into this op
          inFlightOperationIds.add(found.id);
          return { ...found, payload: found.payload ? { ...found.payload } : undefined };
        });
        if (op?.aborted) {
          abortedByAuthBoundary = true;
          break;
        }
        if (!op) continue;
        if (op.workOrderId && blockedWorkOrders.has(op.workOrderId)) {
          inFlightOperationIds.delete(op.id);
          continue;
        }

        try {
          checkAuthBoundary();
          let returnedRevision = null;
          if (op.kind === 'work_order_patch') {
            const updated = await transport.updateWorkOrder(op.workOrderId, op.payload, op.idempotencyKey);
            returnedRevision = updated?.revision ?? null;
          } else if (op.kind === 'checklist_toggle') {
            const rev = op.expectedRevision ?? op.payload?.expectedRevision;
            const updated = await transport.toggleWorkOrderChecklist(op.workOrderId, op.itemId, Boolean(op.completed), rev);
            returnedRevision = updated?.workOrderRevision ?? null;
          } else if (op.kind === 'message') {
            await transport.sendMessage(op.workOrderId, op.body, op.visibility || 'shared', op.idempotencyKey);
          } else if (op.kind === 'attachment') {
            if (verifyAttachmentUri) {
              const readable = await verifyAttachmentUri(op.attachment?.uri);
              if (!readable) {
                const err = new Error('Queued photo file is no longer accessible on this device. Re-select the photo or discard.');
                err.code = 'ATTACHMENT_UNAVAILABLE';
                throw err;
              }
            }
            await transport.uploadWorkOrderAttachment(op.workOrderId, op.attachment, op.idempotencyKey);
          }
          checkAuthBoundary();

          // Persist acknowledgement & propagate server revision to any operation chained after this in-flight op
          await withStorageLock(crewKey, async () => {
            if (assertAuthContext && !assertAuthContext()) {
              abortedByAuthBoundary = true;
              return;
            }
            const st = await readStateStrictUnlocked(crewKey, 'crew');
            const nowIso = new Date(now()).toISOString();
            st.items = st.items.filter((i) => !(i.id === op.id && Number(i.mutationVersion || 1) === Number(op.mutationVersion || 1)));
            if (returnedRevision !== null && Number.isSafeInteger(Number(returnedRevision))) {
              const nextRev = Number(returnedRevision);
              for (let i = 0; i < st.items.length; i += 1) {
                const candidate = st.items[i];
                if (candidate.chainedFromOperationId === op.id) {
                  st.items[i] = {
                    ...candidate,
                    expectedRevision: nextRev,
                    payload: candidate.payload ? { ...candidate.payload, expectedRevision: nextRev } : candidate.payload,
                    chainedFromOperationId: null,
                    updatedAt: nowIso
                  };
                  break;
                }
              }
            }
            if (op.fromConflictId) {
              st.conflicts = st.conflicts.map((c) => c.id === op.fromConflictId
                ? { ...c, resolutionStatus: 'resolved', resolvedAt: nowIso }
                : c);
              st.conflicts = pruneResolvedConflicts(st.conflicts);
            }
            await writeStateUnlocked(crewKey, st);
          });
          if (!abortedByAuthBoundary) sent += 1;
        } catch (error) {
          if (error?.code === 'AUTH_BOUNDARY_CROSSED') {
            abortedByAuthBoundary = true;
          } else {
            const outcome = await handleCrewError(op, error);
            if (outcome.aborted) abortedByAuthBoundary = true;
            if (outcome.suspended) suspended = true;
            if (outcome.rateLimited) rateLimited = true;
            if (outcome.blockOrder && op.workOrderId) blockedWorkOrders.add(op.workOrderId);
          }
        } finally {
          inFlightOperationIds.delete(op.id);
        }
      }

      const finalState = await withStorageLock(crewKey, () => readStateStrictUnlocked(crewKey, 'crew'));
      return { sent, ...summarizeState(finalState), suspended: Boolean(finalState.authSuspended), abortedByAuthBoundary };
    })();

    activeFlushes.set(crewKey, run);
    try {
      return await run;
    } finally {
      activeFlushes.delete(crewKey);
    }
  }

  async function handleCrewError(op, error) {
    const nowMs = now();
    const nowIso = new Date(nowMs).toISOString();
    return withStorageLock(crewKey, async () => {
      if (assertAuthContext && !assertAuthContext()) return { suspended: false, blockOrder: false, aborted: true };
      const st = await readStateStrictUnlocked(crewKey, 'crew');
      const idx = st.items.findIndex((i) => i.id === op.id);
      if (idx < 0) return { suspended: false, blockOrder: false };
      const currentOp = st.items[idx];
      const nextAttempt = Number(currentOp.attemptCount || 0) + 1;
      const classification = classifyError(error, nextAttempt, nowMs, baseBackoffMs, maxBackoffMs);

      if (classification.abortFlush) {
        return { suspended: false, blockOrder: false, aborted: true };
      }

      if (classification.suspendAuth) {
        st.authSuspended = true;
        st.authSuspendedAt = nowIso;
        st.authSuspendedReason = error?.message || 'Session expired. Sign in to resume synchronization.';
        await writeStateUnlocked(crewKey, st);
        return { suspended: true, blockOrder: false };
      }

      if (classification.durableConflict) {
        const originalRevision = currentOp.kind === 'work_order_patch'
          ? (currentOp.payload?.expectedRevision ?? null)
          : (currentOp.expectedRevision ?? null);
        const conflictRecord = {
          id: currentOp.fromConflictId || generateId('conflict'),
          operationId: currentOp.id,
          workOrderId: currentOp.workOrderId,
          workOrderReference: currentOp.workOrderReference || error?.current?.reference || '',
          originalMutation: {
            kind: currentOp.kind,
            workOrderId: currentOp.workOrderId,
            payload: currentOp.payload ? { ...currentOp.payload } : undefined,
            itemId: currentOp.itemId,
            itemLabel: currentOp.itemLabel || '',
            completed: currentOp.completed,
            body: currentOp.body,
            visibility: currentOp.visibility,
            attachment: currentOp.attachment
          },
          originalRevision,
          currentServerRecord: error?.current || null,
          currentChecklist: error?.checklist || null,
          createdAt: nowIso,
          operationQueuedAt: currentOp.queuedAt,
          conflictReason: error?.message || 'Revision conflict with a newer server update.',
          errorCode: error?.code || 'REVISION_CONFLICT',
          resolutionStatus: 'pending',
          resolvedAt: null
        };
        st.items.splice(idx, 1);
        const existingConflictIdx = st.conflicts.findIndex((c) => c.id === conflictRecord.id);
        if (existingConflictIdx >= 0) st.conflicts[existingConflictIdx] = conflictRecord;
        else st.conflicts.push(conflictRecord);
        st.conflicts = pruneResolvedConflicts(st.conflicts);
        await writeStateUnlocked(crewKey, st);
        return { suspended: false, blockOrder: true };
      }

      if (classification.retryable) {
        const retryAtIso = new Date(nowMs + classification.delayMs).toISOString();
        if (classification.kind === 'rate_limited') {
          st.rateLimitedUntil = retryAtIso;
        }
        st.items[idx] = {
          ...currentOp,
          status: 'pending',
          errorCategory: classification.kind,
          errorStatus: classification.status || null,
          errorMessage: error?.message || 'Temporary synchronization failure.',
          attemptCount: nextAttempt,
          nextRetryAt: retryAtIso,
          updatedAt: nowIso
        };
        await writeStateUnlocked(crewKey, st);
        return { suspended: false, blockOrder: true, rateLimited: classification.kind === 'rate_limited' };
      }

      st.items[idx] = {
        ...currentOp,
        status: 'failed',
        errorCategory: classification.kind,
        errorStatus: classification.status || null,
        errorMessage: error?.message || 'Operation rejected by server.',
        attemptCount: nextAttempt,
        nextRetryAt: null,
        updatedAt: nowIso
      };
      await writeStateUnlocked(crewKey, st);
      return { suspended: false, blockOrder: true };
    });
  }

  async function resumeAfterAuth() {
    const clearAuth = async (key, fallbackKind) => withStorageLock(key, async () => {
      let st;
      try {
        st = await readStateStrictUnlocked(key, fallbackKind);
      } catch (err) {
        if (err?.code === 'QUEUE_STORAGE_CORRUPTED') return;
        throw err;
      }
      if (!st.authSuspended) return;
      st.authSuspended = false;
      st.authSuspendedAt = null;
      st.authSuspendedReason = '';
      st.items = st.items.map((item) => item.status === 'pending' ? { ...item, nextRetryAt: null } : item);
      await writeStateUnlocked(key, st);
    });
    await Promise.all([clearAuth(reportKey, 'report'), clearAuth(crewKey, 'crew')]);
  }

  async function retryConflict(conflictId, overrides = {}) {
    return withStorageLock(crewKey, async () => {
      const st = await readStateStrictUnlocked(crewKey, 'crew');
      const idx = st.conflicts.findIndex((c) => c.id === conflictId);
      if (idx < 0) throw new Error('Conflict record not found.');
      const conflict = st.conflicts[idx];
      const nowIso = new Date(now()).toISOString();
      const latestRevision = overrides.expectedRevision ?? conflict.currentServerRecord?.revision ?? conflict.originalRevision;
      const mut = conflict.originalMutation;

      let nextPayload = mut.payload ? { ...mut.payload } : undefined;
      if (mut.kind === 'work_order_patch') {
        nextPayload = {
          ...nextPayload,
          ...(overrides.payload || {}),
          expectedRevision: latestRevision
        };
      }

      const retriedOp = {
        id: conflict.operationId || generateId('crew-op'),
        kind: mut.kind,
        mutationVersion: 1,
        workOrderId: mut.workOrderId,
        workOrderReference: conflict.workOrderReference,
        idempotencyKey: generateId('retry-op'),
        payload: nextPayload,
        itemId: mut.itemId,
        itemLabel: mut.itemLabel || '',
        completed: overrides.completed !== undefined ? Boolean(overrides.completed) : mut.completed,
        expectedRevision: latestRevision,
        body: overrides.body !== undefined ? overrides.body : mut.body,
        visibility: overrides.visibility !== undefined ? overrides.visibility : mut.visibility,
        attachment: mut.attachment,
        chainedFromOperationId: null,
        fromConflictId: conflict.id,
        status: 'pending',
        errorCategory: '',
        errorStatus: null,
        errorMessage: '',
        attemptCount: 0,
        nextRetryAt: null,
        queuedAt: conflict.operationQueuedAt || conflict.createdAt,
        updatedAt: nowIso
      };

      st.conflicts[idx] = { ...conflict, resolutionStatus: 'retried', updatedAt: nowIso };
      const firstSameIdx = st.items.findIndex((i) => i.workOrderId === mut.workOrderId);
      if (firstSameIdx >= 0) st.items.splice(firstSameIdx, 0, retriedOp);
      else st.items.unshift(retriedOp);

      await writeStateUnlocked(crewKey, st);
      return retriedOp;
    });
  }

  async function discardConflict(conflictId) {
    return withStorageLock(crewKey, async () => {
      const st = await readStateStrictUnlocked(crewKey, 'crew');
      const idx = st.conflicts.findIndex((c) => c.id === conflictId);
      if (idx < 0) return false;
      const nowIso = new Date(now()).toISOString();
      st.conflicts[idx] = { ...st.conflicts[idx], resolutionStatus: 'discarded', resolvedAt: nowIso };
      st.conflicts = pruneResolvedConflicts(st.conflicts);
      await writeStateUnlocked(crewKey, st);
      return true;
    });
  }

  async function retryFailedCrewOperation(itemId, overrides = {}) {
    return withStorageLock(crewKey, async () => {
      if (inFlightOperationIds.has(itemId)) throw new Error('Operation is currently transmitting.');
      const st = await readStateStrictUnlocked(crewKey, 'crew');
      const idx = st.items.findIndex((i) => i.id === itemId);
      if (idx < 0) throw new Error('Queued operation not found.');
      const item = st.items[idx];
      const nowIso = new Date(now()).toISOString();
      st.items[idx] = {
        ...item,
        mutationVersion: Number(item.mutationVersion || 1) + 1,
        payload: overrides.payload ? { ...(item.payload || {}), ...overrides.payload } : item.payload,
        attachment: overrides.attachment !== undefined ? overrides.attachment : item.attachment,
        body: overrides.body !== undefined ? overrides.body : item.body,
        status: 'pending',
        errorCategory: '',
        errorStatus: null,
        errorMessage: '',
        attemptCount: 0,
        nextRetryAt: null,
        updatedAt: nowIso
      };
      await writeStateUnlocked(crewKey, st);
      return st.items[idx];
    });
  }

  async function discardFailedCrewOperation(itemId) {
    return withStorageLock(crewKey, async () => {
      if (inFlightOperationIds.has(itemId)) throw new Error('Operation is currently transmitting.');
      const st = await readStateStrictUnlocked(crewKey, 'crew');
      const before = st.items.length;
      st.items = st.items.filter((i) => i.id !== itemId);
      await writeStateUnlocked(crewKey, st);
      return st.items.length < before;
    });
  }

  async function retryFailedReport(itemId, overrides = {}) {
    return withStorageLock(reportKey, async () => {
      if (inFlightOperationIds.has(itemId)) throw new Error('Operation is currently transmitting.');
      const st = await readStateStrictUnlocked(reportKey, 'report');
      const idx = st.items.findIndex((i) => i.id === itemId);
      if (idx < 0) throw new Error('Queued report not found.');
      const item = st.items[idx];
      const nowIso = new Date(now()).toISOString();
      const nextAttachment = overrides.dropAttachment
        ? null
        : (overrides.attachment !== undefined ? overrides.attachment : item.attachment);

      if (item.createdOrderId && !nextAttachment) {
        st.items.splice(idx, 1);
        await writeStateUnlocked(reportKey, st);
        return { completedWithoutAttachment: true };
      }

      st.items[idx] = {
        ...item,
        mutationVersion: Number(item.mutationVersion || 1) + 1,
        payload: overrides.payload ? { ...item.payload, ...overrides.payload } : item.payload,
        attachment: nextAttachment,
        attachmentIdempotencyKey: nextAttachment
          ? (overrides.attachment ? generateId('att-req') : (item.attachmentIdempotencyKey || generateId('att-req')))
          : null,
        status: 'pending',
        errorCategory: '',
        errorStatus: null,
        errorMessage: '',
        attemptCount: 0,
        nextRetryAt: null,
        updatedAt: nowIso
      };
      await writeStateUnlocked(reportKey, st);
      return st.items[idx];
    });
  }

  async function discardFailedReport(itemId) {
    return withStorageLock(reportKey, async () => {
      if (inFlightOperationIds.has(itemId)) throw new Error('Operation is currently transmitting.');
      const st = await readStateStrictUnlocked(reportKey, 'report');
      const before = st.items.length;
      st.items = st.items.filter((i) => i.id !== itemId);
      await writeStateUnlocked(reportKey, st);
      return st.items.length < before;
    });
  }

  async function getReportSummary() {
    return withStorageLock(reportKey, async () => {
      try {
        const state = await readStateStrictUnlocked(reportKey, 'report');
        return summarizeState(state);
      } catch (err) {
        if (err?.code === 'QUEUE_STORAGE_CORRUPTED') return corruptedSummary(err);
        throw err;
      }
    });
  }

  async function getCrewSummary() {
    return withStorageLock(crewKey, async () => {
      try {
        const state = await readStateStrictUnlocked(crewKey, 'crew');
        return summarizeState(state);
      } catch (err) {
        if (err?.code === 'QUEUE_STORAGE_CORRUPTED') return corruptedSummary(err);
        throw err;
      }
    });
  }

  async function getAllConflicts() {
    const state = await withStorageLock(crewKey, () => readStateStrictUnlocked(crewKey, 'crew'));
    return state.conflicts;
  }

  async function inspectCorruptedStorage(queueType = 'crew') {
    const key = queueType === 'report' ? reportKey : crewKey;
    return withStorageLock(key, async () => {
      const raw = await storage.getItem(key);
      const backupRaw = await storage.getItem(backupKeyFor(key));
      let backup = null;
      try { backup = backupRaw ? JSON.parse(backupRaw) : null; } catch { backup = { raw: backupRaw }; }
      return { storageKey: key, backupKey: backupKeyFor(key), raw, backup };
    });
  }

  async function resetCorruptedQueue(queueType = 'crew', { preserveBackup = true } = {}) {
    const key = queueType === 'report' ? reportKey : crewKey;
    return withStorageLock(key, async () => {
      const raw = await storage.getItem(key);
      if (preserveBackup && raw) {
        await preserveCorruptedSnapshotUnlocked(key, raw, 'Reset by explicit user recovery');
      }
      await storage.removeItem(key);
      return { recovered: true, backupKey: backupKeyFor(key) };
    });
  }

  async function waitForIdle() {
    const running = Array.from(activeFlushes.values());
    if (running.length) {
      await Promise.allSettled(running);
    }
  }

  async function purgeAll() {
    await waitForIdle();
    await Promise.all([
      withStorageLock(reportKey, () => storage.removeItem(reportKey)),
      withStorageLock(crewKey, () => storage.removeItem(crewKey))
    ]);
  }

  return {
    enqueueReport,
    flushReports,
    getReportSummary,
    retryFailedReport,
    discardFailedReport,
    enqueueCrewUpdate,
    flushCrewUpdates,
    getCrewSummary,
    getAllConflicts,
    retryConflict,
    discardConflict,
    retryFailedCrewOperation,
    discardFailedCrewOperation,
    inspectCorruptedStorage,
    resetCorruptedQueue,
    resumeAfterAuth,
    waitForIdle,
    purgeAll
  };
}

module.exports = {
  DEFAULT_MAX_CAPACITY,
  DEFAULT_WARNING_THRESHOLD,
  classifyError,
  parseRetryAfterMs,
  parseStateStrict,
  createOfflineQueueManager
};
