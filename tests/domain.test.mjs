import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createReference,
  normalizeLocation,
  normalizeOutage,
  normalizeWorkOrder
} from '../src/renderer/domain.js';

test('normalizes a valid work order and drops arbitrary keys', () => {
  const value = normalizeWorkOrder({
    reference: 'WO-TEST-1',
    category: 'Leak',
    description: 'Visible leak near a curb stop.',
    address: '100 Main Street',
    priority: 'critical',
    status: 'triaged',
    source: 'phone',
    location: { lat: '47.6', lng: '-122.3' },
    unexpected: 'do not persist'
  }, new Date('2026-01-02T03:04:05.000Z'));
  assert.equal(value.priority, 'critical');
  assert.deepEqual(value.location, { lat: 47.6, lng: -122.3 });
  assert.equal(value.updatedAt, '2026-01-02T03:04:05.000Z');
  assert.equal('unexpected' in value, false);
});

test('rejects incomplete work order details', () => {
  assert.throws(() => normalizeWorkOrder({ address: 'A', description: 'bad' }), /Description/);
});

test('validates coordinate ranges', () => {
  assert.equal(normalizeLocation({ lat: 91, lng: 10 }), null);
  assert.deepEqual(normalizeLocation({ lat: -33.8, lng: 151.2 }), { lat: -33.8, lng: 151.2 });
});

test('normalizes outage estimates', () => {
  const outage = normalizeOutage({
    title: 'Planned isolation', address: 'North pressure zone', impactedCustomers: '42'
  }, new Date('2026-01-02T03:04:05.000Z'));
  assert.equal(outage.impactedCustomers, 42);
  assert.equal(outage.status, 'active');
});

test('reference includes a stable date prefix', () => {
  assert.equal(createReference(new Date('2026-07-08T01:02:03Z'), 'ABCD'), 'WO-20260708-ABCD');
});
