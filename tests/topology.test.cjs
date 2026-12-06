const test = require('node:test');
const assert = require('node:assert/strict');
const topology = require('../server/gis/topology');

test('generates a connected starter city network that passes validation', () => {
  const network = topology.generateStarterCityNetwork({
    centerLat: 52.9667,
    centerLng: 63.1167,
    cityName: 'Rudny'
  });
  assert.equal(network.zones.length, 3);
  assert.ok(network.nodes.length >= 20);
  assert.ok(network.pipes.length >= 20);
  const report = topology.validateTopology({ nodes: network.nodes, pipes: network.pipes, accounts: [] });
  assert.equal(report.valid, true);
  assert.equal(report.summary.sources, 3);
});

test('traces valve isolation, downstream dry zones, and stuck valve bypass', () => {
  const network = topology.generateStarterCityNetwork({
    centerLat: 52.9667,
    centerLng: 63.1167,
    cityName: 'Rudny'
  });
  const accounts = [
    { id: 'acc-cent', accountNumber: '1001', customerName: 'Central Apt', customerType: 'household', serviceAddress: 'Central 1', serviceNodeId: 'node-tap-cent-1' },
    { id: 'acc-east', accountNumber: '1002', customerName: 'East Shop', customerType: 'business', serviceAddress: 'East 5', serviceNodeId: 'node-tap-east-1' },
    { id: 'acc-north-1', accountNumber: '1003', customerName: 'North Home', customerType: 'household', serviceAddress: 'North 10', serviceNodeId: 'node-tap-north-1' },
    { id: 'acc-north-2', accountNumber: '1004', customerName: 'Civic Center', customerType: 'government', serviceAddress: 'Civic 2', serviceNodeId: 'node-tap-north-2' }
  ];

  // 1. Isolate leaking central main P-1004 between VL-103 and VL-106
  const centralTrace = topology.traceIsolation({
    nodes: network.nodes,
    pipes: network.pipes,
    accounts,
    targetPipeId: 'pipe-p-1004'
  });
  const closeCodes = centralTrace.valvesToClose.map((v) => v.code).sort();
  assert.deepEqual(closeCodes, ['VL-103', 'VL-106']);
  assert.equal(centralTrace.accountBreakdown.total, 1);
  assert.equal(centralTrace.affectedAccounts[0].id, 'acc-cent');
  assert.ok(centralTrace.outOfServiceHydrants.some((h) => h.code === 'HY-105'));

  // 2. Simulate VL-103 being stuck/inoperable -> shutoff expands upstream
  const stuckTrace = topology.traceIsolation({
    nodes: network.nodes,
    pipes: network.pipes,
    accounts,
    targetPipeId: 'pipe-p-1004',
    inoperableValveIds: ['node-v-cent-w']
  });
  assert.ok(stuckTrace.bypassedValves.some((v) => v.code === 'VL-103'));
  assert.ok(stuckTrace.affectedPipeIds.length > centralTrace.affectedPipeIds.length);

  // 3. Isolate East commercial branch P-2003 -> VL-202 isolates East tap and downstream PRV/hydrant
  const eastTrace = topology.traceIsolation({
    nodes: network.nodes,
    pipes: network.pipes,
    accounts,
    targetPipeId: 'pipe-p-2003'
  });
  assert.deepEqual(eastTrace.valvesToClose.map((v) => v.code), ['VL-202']);
  assert.equal(eastTrace.affectedAccounts.length, 1);
  assert.equal(eastTrace.affectedAccounts[0].id, 'acc-east');

  // 4. North civic pipe P-3004 has an inoperable valve VL-304 next to it, so it bypasses VL-304 and hits VL-301 and VL-221
  const northTrace = topology.traceIsolation({
    nodes: network.nodes,
    pipes: network.pipes,
    accounts,
    targetPipeId: 'pipe-p-3004'
  });
  assert.ok(northTrace.bypassedValves.some((v) => v.code === 'VL-304'));
  assert.deepEqual(northTrace.valvesToClose.map((v) => v.code).sort(), ['VL-221', 'VL-301']);
  assert.ok(northTrace.downstreamDryNodeIds.includes('node-tap-ne'));
  assert.equal(northTrace.accountBreakdown.total, 2);
});

test('correlates open supply complaints to upstream shared pipe/valve fault', () => {
  const network = topology.generateStarterCityNetwork({
    centerLat: 52.9667,
    centerLng: 63.1167,
    cityName: 'Rudny'
  });
  const accounts = [
    { id: 'acc-n1', serviceNodeId: 'node-tap-north-1' },
    { id: 'acc-n2', serviceNodeId: 'node-tap-north-2' },
    { id: 'acc-ne', serviceNodeId: 'node-tap-ne' }
  ];
  const workOrders = [
    { id: 'wo-1', reference: 'WO-1', category: 'No water', status: 'new', serviceAccountId: 'acc-n1' },
    { id: 'wo-2', reference: 'WO-2', category: 'No water', status: 'triaged', serviceAccountId: 'acc-n2' },
    { id: 'wo-3', reference: 'WO-3', category: 'Low pressure', status: 'new', serviceAccountId: 'acc-ne' }
  ];
  const result = topology.traceComplaints({
    nodes: network.nodes,
    pipes: network.pipes,
    accounts,
    workOrders
  });
  assert.equal(result.analyzedComplaints, 3);
  assert.equal(result.linkedComplaints, 3);
  assert.ok(result.suspects.length > 0);
  assert.equal(result.suspects[0].coveredCount, 3);
  assert.ok(['PS-02', 'P-3001', 'P-3002', 'VL-301'].includes(result.suspects[0].code));
});

test('computes elevation-based static pressures and pipe break risk scores', () => {
  const network = topology.generateStarterCityNetwork({
    centerLat: 52.9667,
    centerLng: 63.1167,
    cityName: 'Rudny'
  });
  const pressures = topology.estimateStaticPressures(network);
  const centralPressure = pressures['node-tap-cent-1'];
  assert.ok(Number.isFinite(centralPressure.pressureBar));
  assert.ok(centralPressure.pressureBar > 2.5 && centralPressure.pressureBar < 6.0);

  const leakingCastIron = network.pipes.find((p) => p.code === 'P-1004');
  const newHdpe = network.pipes.find((p) => p.code === 'P-3007');
  const highRisk = topology.computePipeRisk(leakingCastIron, [], 2026);
  const lowRisk = topology.computePipeRisk(newHdpe, [], 2026);
  assert.equal(highRisk.level, 'critical');
  assert.equal(lowRisk.level, 'low');
  assert.ok(highRisk.score > lowRisk.score + 50);
});

test('imports GeoJSON with Russian/English fields and snaps pipe endpoints, plus CSV and EPANET roundtrip', () => {
  const geojson = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [63.110, 52.960, 215] },
        properties: { код: 'ВНС-1', тип: 'водозабор', название: 'Водозабор №1' }
      },
      {
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [63.115, 52.960, 210] },
        properties: { код: 'ЗД-1', тип: 'задвижка', название: 'Задвижка Ленина' }
      },
      {
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: [[63.11001, 52.96001], [63.11501, 52.96001]] },
        properties: { код: 'ТР-1', диаметр: 300, материал: 'чугун', год_укладки: 1985 }
      }
    ]
  };
  const imported = topology.parseGeoJsonImport(geojson, { snapToleranceMeters: 25 });
  assert.equal(imported.nodes.length, 2);
  assert.equal(imported.pipes.length, 1);
  assert.equal(imported.nodes[0].type, 'source');
  assert.equal(imported.nodes[1].type, 'valve');
  assert.equal(imported.pipes[0].material, 'cast_iron');
  assert.equal(imported.pipes[0].diameterMm, 300);

  // Semicolon Russian-Excel CSV import
  const csvNodes = 'код;тип;название;широта;долгота;высота\nЗД-2;задвижка;Узел 2;52.962;63.118;208';
  const parsedCsv = topology.parseCsvImport(csvNodes, 'nodes');
  assert.equal(parsedCsv.nodes.length, 1);
  assert.equal(parsedCsv.nodes[0].type, 'valve');
  assert.equal(parsedCsv.nodes[0].elevationM, 208);

  // EPANET export & re-import roundtrip
  const inp = topology.exportEpanetInp({
    nodes: imported.nodes,
    pipes: imported.pipes,
    zones: [],
    title: 'Rudny Test Model'
  });
  assert.match(inp, /\[RESERVOIRS\]/);
  assert.match(inp, /\[PIPES\]/);
  const reparsed = topology.parseEpanetInp(inp, { originLat: 52.96, originLng: 63.11 });
  assert.equal(reparsed.nodes.length, 2);
  assert.equal(reparsed.pipes.length, 1);
});
