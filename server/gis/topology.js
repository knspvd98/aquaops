function randomUUID() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

const NODE_TYPES = Object.freeze([
  'source',
  'reservoir',
  'pump_station',
  'valve',
  'hydrant',
  'junction',
  'chamber',
  'service_tap',
  'meter_pit',
  'pressure_regulator'
]);

const SOURCE_NODE_TYPES = new Set(['source', 'reservoir', 'pump_station']);
const VALVE_STATES = Object.freeze(['open', 'closed', 'throttled', 'inoperable']);
const NODE_STATUSES = Object.freeze(['operational', 'closed', 'faulty', 'maintenance', 'retired']);
const PIPE_MATERIALS = Object.freeze([
  'cast_iron',
  'ductile_iron',
  'steel',
  'hdpe',
  'pvc',
  'asbestos_cement',
  'concrete',
  'copper',
  'unknown'
]);
const PIPE_CLASSES = Object.freeze(['transmission', 'distribution', 'service_line']);
const PIPE_STATUSES = Object.freeze(['operational', 'isolated', 'leaking', 'maintenance', 'abandoned']);
const PIPE_CONDITIONS = Object.freeze(['unknown', 'good', 'fair', 'poor', 'critical']);
const ZONE_TYPES = Object.freeze(['pressure_zone', 'dma']);

const MATERIAL_ROUGHNESS = Object.freeze({
  hdpe: 145,
  pvc: 140,
  ductile_iron: 130,
  copper: 130,
  concrete: 115,
  steel: 110,
  asbestos_cement: 110,
  cast_iron: 95,
  unknown: 110
});

const MATERIAL_RISK = Object.freeze({
  asbestos_cement: 26,
  cast_iron: 22,
  steel: 18,
  concrete: 14,
  unknown: 12,
  pvc: 8,
  copper: 7,
  ductile_iron: 6,
  hdpe: 4
});

function distanceMeters(firstLat, firstLng, secondLat, secondLng) {
  if (![firstLat, firstLng, secondLat, secondLng].every(Number.isFinite)) return Infinity;
  const radians = (value) => value * Math.PI / 180;
  const earthRadius = 6_371_000;
  const latDelta = radians(secondLat - firstLat);
  const lngDelta = radians(secondLng - firstLng);
  const a = Math.sin(latDelta / 2) ** 2 +
    Math.cos(radians(firstLat)) * Math.cos(radians(secondLat)) * Math.sin(lngDelta / 2) ** 2;
  return earthRadius * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function polylineLengthMeters(coordinates) {
  if (!Array.isArray(coordinates) || coordinates.length < 2) return 0;
  let total = 0;
  for (let index = 1; index < coordinates.length; index += 1) {
    const prev = coordinates[index - 1];
    const next = coordinates[index];
    if (!Array.isArray(prev) || !Array.isArray(next)) continue;
    total += distanceMeters(Number(prev[1]), Number(prev[0]), Number(next[1]), Number(next[0]));
  }
  return Math.round(total * 10) / 10;
}

function findNearestNode(nodes, lat, lng, { maxDistanceMeters = Infinity, types = null } = {}) {
  let best = null;
  let bestDistance = maxDistanceMeters;
  for (const node of nodes) {
    if (types && !types.includes(node.type)) continue;
    const nodeLat = node.location?.lat ?? node.latitude;
    const nodeLng = node.location?.lng ?? node.longitude;
    const distance = distanceMeters(lat, lng, nodeLat, nodeLng);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = node;
    }
  }
  return best ? { node: best, distanceMeters: Math.round(bestDistance * 10) / 10 } : null;
}

function buildAdjacency(nodes, pipes) {
  const nodeMap = new Map(nodes.map((node) => [node.id, node]));
  const pipeMap = new Map(pipes.map((pipe) => [pipe.id, pipe]));
  const adjacency = new Map(nodes.map((node) => [node.id, []]));
  for (const pipe of pipes) {
    if (pipe.status === 'abandoned') continue;
    if (!adjacency.has(pipe.startNodeId) || !adjacency.has(pipe.endNodeId)) continue;
    adjacency.get(pipe.startNodeId).push({ pipe, neighborId: pipe.endNodeId });
    adjacency.get(pipe.endNodeId).push({ pipe, neighborId: pipe.startNodeId });
  }
  return { nodeMap, pipeMap, adjacency };
}

function isValveClosed(node) {
  return node.type === 'valve' && (node.valveState === 'closed' || node.status === 'closed');
}

function isValveOperable(node, inoperableSet) {
  if (node.type !== 'valve') return false;
  if (inoperableSet.has(node.id)) return false;
  if (node.valveState === 'inoperable' || node.status === 'faulty' || node.status === 'retired') return false;
  return true;
}

function isActiveSource(node) {
  return SOURCE_NODE_TYPES.has(node.type) && !['closed', 'faulty', 'retired'].includes(node.status);
}

/**
 * Traces the minimal set of operable valves to close in order to isolate a target
 * pipe or node, computes any downstream dry zones cut off from water sources, and
 * enumerates impacted customer service accounts and hydrants.
 */
function traceIsolation({
  nodes = [],
  pipes = [],
  accounts = [],
  targetPipeId = '',
  targetNodeId = '',
  inoperableValveIds = []
}) {
  const { nodeMap, pipeMap, adjacency } = buildAdjacency(nodes, pipes);
  const inoperableSet = new Set(inoperableValveIds);
  const seedNodeIds = [];
  const isolatedPipeIds = new Set();
  const isolatedNodeIds = new Set();
  const valvesToCloseIds = new Set();
  const alreadyClosedValveIds = new Set();
  const bypassedValveIds = new Set();

  if (targetPipeId) {
    const targetPipe = pipeMap.get(targetPipeId);
    if (!targetPipe) throw new Error('Target pipe was not found in network topology.');
    isolatedPipeIds.add(targetPipe.id);
    seedNodeIds.push(targetPipe.startNodeId, targetPipe.endNodeId);
  } else if (targetNodeId) {
    if (!nodeMap.has(targetNodeId)) throw new Error('Target node was not found in network topology.');
    seedNodeIds.push(targetNodeId);
  } else {
    throw new Error('Select a pipe or node to trace isolation.');
  }

  const queue = [];
  for (const seedId of seedNodeIds) {
    const node = nodeMap.get(seedId);
    if (!node) continue;
    if (node.type === 'valve' && seedId !== targetNodeId) {
      if (isValveClosed(node)) {
        alreadyClosedValveIds.add(node.id);
        continue;
      }
      if (isValveOperable(node, inoperableSet)) {
        valvesToCloseIds.add(node.id);
        continue;
      }
      bypassedValveIds.add(node.id);
    }
    if (!isolatedNodeIds.has(seedId)) {
      isolatedNodeIds.add(seedId);
      queue.push(seedId);
    }
  }

  while (queue.length) {
    const currentId = queue.shift();
    for (const edge of adjacency.get(currentId) || []) {
      isolatedPipeIds.add(edge.pipe.id);
      const neighbor = nodeMap.get(edge.neighborId);
      if (!neighbor || isolatedNodeIds.has(neighbor.id)) continue;
      if (neighbor.type === 'valve') {
        if (isValveClosed(neighbor)) {
          alreadyClosedValveIds.add(neighbor.id);
          continue;
        }
        if (isValveOperable(neighbor, inoperableSet)) {
          valvesToCloseIds.add(neighbor.id);
          continue;
        }
        bypassedValveIds.add(neighbor.id);
      }
      isolatedNodeIds.add(neighbor.id);
      queue.push(neighbor.id);
    }
  }

  // Stage 2: Check source reachability when the boundary valves are closed.
  const blockedNodeIds = new Set([...valvesToCloseIds, ...alreadyClosedValveIds]);
  const reachableFromSource = new Set();
  const sourceQueue = [];
  let hasAnySource = false;

  for (const node of nodes) {
    if (!isActiveSource(node)) continue;
    hasAnySource = true;
    if (isolatedNodeIds.has(node.id) || blockedNodeIds.has(node.id)) continue;
    reachableFromSource.add(node.id);
    sourceQueue.push(node.id);
  }

  while (sourceQueue.length) {
    const currentId = sourceQueue.shift();
    for (const edge of adjacency.get(currentId) || []) {
      if (isolatedPipeIds.has(edge.pipe.id)) continue;
      const neighbor = nodeMap.get(edge.neighborId);
      if (!neighbor || reachableFromSource.has(neighbor.id)) continue;
      if (blockedNodeIds.has(neighbor.id) || isolatedNodeIds.has(neighbor.id)) continue;
      if (isValveClosed(neighbor)) continue;
      reachableFromSource.add(neighbor.id);
      sourceQueue.push(neighbor.id);
    }
  }

  const downstreamDryNodeIds = new Set();
  const downstreamDryPipeIds = new Set();

  if (hasAnySource) {
    for (const node of nodes) {
      if (isolatedNodeIds.has(node.id) || blockedNodeIds.has(node.id)) continue;
      if (!reachableFromSource.has(node.id) && (adjacency.get(node.id)?.length || 0) > 0) {
        downstreamDryNodeIds.add(node.id);
      }
    }
    for (const pipe of pipes) {
      if (pipe.status === 'abandoned' || isolatedPipeIds.has(pipe.id)) continue;
      const startDry = downstreamDryNodeIds.has(pipe.startNodeId) || blockedNodeIds.has(pipe.startNodeId);
      const endDry = downstreamDryNodeIds.has(pipe.endNodeId) || blockedNodeIds.has(pipe.endNodeId);
      if (startDry && endDry && (downstreamDryNodeIds.has(pipe.startNodeId) || downstreamDryNodeIds.has(pipe.endNodeId))) {
        downstreamDryPipeIds.add(pipe.id);
      }
    }
  }

  const allAffectedNodeIds = new Set([...isolatedNodeIds, ...downstreamDryNodeIds]);
  const allAffectedPipeIds = new Set([...isolatedPipeIds, ...downstreamDryPipeIds]);

  const affectedAccounts = accounts.filter((account) =>
    account.serviceNodeId && allAffectedNodeIds.has(account.serviceNodeId)
  );
  const accountBreakdown = {
    total: affectedAccounts.length,
    household: affectedAccounts.filter((item) => item.customerType === 'household').length,
    business: affectedAccounts.filter((item) => item.customerType === 'business').length,
    government: affectedAccounts.filter((item) => item.customerType === 'government').length
  };

  const outOfServiceHydrants = [...allAffectedNodeIds]
    .map((id) => nodeMap.get(id))
    .filter((node) => node && node.type === 'hydrant');

  const hasUncontrolledSource = [...isolatedNodeIds]
    .map((id) => nodeMap.get(id))
    .some((node) => node && isActiveSource(node));

  const totalAffectedLengthMeters = Math.round(
    [...allAffectedPipeIds].reduce((sum, id) => sum + Number(pipeMap.get(id)?.lengthM || 0), 0) * 10
  ) / 10;

  return {
    targetPipeId: targetPipeId || '',
    targetNodeId: targetNodeId || '',
    valvesToClose: [...valvesToCloseIds].map((id) => nodeMap.get(id)).filter(Boolean),
    alreadyClosedValves: [...alreadyClosedValveIds].map((id) => nodeMap.get(id)).filter(Boolean),
    bypassedValves: [...bypassedValveIds].map((id) => nodeMap.get(id)).filter(Boolean),
    isolatedPipeIds: [...isolatedPipeIds],
    downstreamDryPipeIds: [...downstreamDryPipeIds],
    affectedPipeIds: [...allAffectedPipeIds],
    isolatedNodeIds: [...isolatedNodeIds],
    downstreamDryNodeIds: [...downstreamDryNodeIds],
    affectedNodeIds: [...allAffectedNodeIds],
    outOfServiceHydrants,
    affectedAccounts,
    accountBreakdown,
    totalAffectedLengthMeters,
    hasUncontrolledSource
  };
}

/**
 * Analyzes open supply complaints (No water / Low pressure / Leak / Water quality)
 * against network topology to locate the highest-probability upstream pipe or valve fault.
 */
function traceComplaints({ nodes = [], pipes = [], accounts = [], workOrders = [] }) {
  const { nodeMap, adjacency } = buildAdjacency(nodes, pipes);
  const accountMap = new Map(accounts.map((account) => [account.id, account]));
  const supplyCategories = new Set(['No water', 'Low pressure', 'Leak', 'Water quality']);

  const openComplaints = workOrders.filter((item) =>
    !['resolved', 'closed'].includes(item.status) && supplyCategories.has(item.category)
  );

  const complaintLinks = [];
  for (const order of openComplaints) {
    let matchedNodeId = '';
    if (order.nodeId && nodeMap.has(order.nodeId)) {
      matchedNodeId = order.nodeId;
    } else if (order.serviceAccountId && accountMap.get(order.serviceAccountId)?.serviceNodeId) {
      matchedNodeId = accountMap.get(order.serviceAccountId).serviceNodeId;
    } else if (order.pipeId) {
      const pipe = pipes.find((item) => item.id === order.pipeId);
      if (pipe) matchedNodeId = pipe.endNodeId;
    } else if (order.location) {
      const nearest = findNearestNode(nodes, order.location.lat, order.location.lng, { maxDistanceMeters: 450 });
      if (nearest) matchedNodeId = nearest.node.id;
    }
    if (matchedNodeId) {
      complaintLinks.push({ workOrder: order, nodeId: matchedNodeId });
    }
  }

  if (!complaintLinks.length) {
    return { analyzedComplaints: 0, linkedComplaints: 0, suspects: [] };
  }

  const complainingNodeIds = new Set(complaintLinks.map((item) => item.nodeId));
  const sources = nodes.filter(isActiveSource);

  // Helper: compute nodes reachable from active sources if a pipe or node is disabled.
  function reachableWithout({ blockedPipeId = '', blockedNodeId = '' }) {
    const visited = new Set();
    const queue = [];
    for (const source of sources) {
      if (source.id === blockedNodeId) continue;
      visited.add(source.id);
      queue.push(source.id);
    }
    while (queue.length) {
      const currentId = queue.shift();
      for (const edge of adjacency.get(currentId) || []) {
        if (edge.pipe.id === blockedPipeId) continue;
        const neighbor = nodeMap.get(edge.neighborId);
        if (!neighbor || neighbor.id === blockedNodeId || visited.has(neighbor.id)) continue;
        if (isValveClosed(neighbor)) continue;
        visited.add(neighbor.id);
        queue.push(neighbor.id);
      }
    }
    return visited;
  }

  const baselineReachable = sources.length ? reachableWithout({}) : new Set(nodes.map((node) => node.id));
  const suspects = [];

  // Score candidate pipes
  for (const pipe of pipes) {
    if (pipe.status === 'abandoned') continue;
    let coveredComplaints = [];
    let totalImpactedNodes = 0;

    if (sources.length) {
      const after = reachableWithout({ blockedPipeId: pipe.id });
      const cutNodes = new Set([...baselineReachable].filter((id) => !after.has(id)));
      if (!cutNodes.size) {
        // Looped pipe: break causes local pressure drop at its two endpoints
        cutNodes.add(pipe.startNodeId);
        cutNodes.add(pipe.endNodeId);
      }
      coveredComplaints = complaintLinks.filter((item) => cutNodes.has(item.nodeId));
      totalImpactedNodes = Math.max(1, cutNodes.size);
    } else {
      const localSet = new Set([pipe.startNodeId, pipe.endNodeId]);
      coveredComplaints = complaintLinks.filter((item) => localSet.has(item.nodeId));
      totalImpactedNodes = 2;
    }

    if (!coveredComplaints.length) continue;
    const recall = coveredComplaints.length / complaintLinks.length;
    const specificity = Math.min(1, complainingNodeIds.size / totalImpactedNodes);
    const leakBonus = coveredComplaints.some((item) => item.workOrder.pipeId === pipe.id) ? 0.2 : 0;
    const confidence = Math.min(99, Math.round((recall * 0.65 + specificity * 0.35 + leakBonus) * 100));

    suspects.push({
      kind: 'pipe',
      id: pipe.id,
      code: pipe.code,
      name: pipe.name || `DN${pipe.diameterMm} ${pipe.material}`,
      diameterMm: pipe.diameterMm,
      material: pipe.material,
      coveredCount: coveredComplaints.length,
      totalComplaints: complaintLinks.length,
      impactedNodes: totalImpactedNodes,
      confidence,
      workOrderIds: coveredComplaints.map((item) => item.workOrder.id),
      workOrderReferences: coveredComplaints.map((item) => item.workOrder.reference),
      location: pipe.coordinates?.length
        ? {
            lat: pipe.coordinates[Math.floor(pipe.coordinates.length / 2)][1],
            lng: pipe.coordinates[Math.floor(pipe.coordinates.length / 2)][0]
          }
        : nodeMap.get(pipe.startNodeId)?.location || null
    });
  }

  // Score critical nodes (valves, pumps, regulators)
  for (const node of nodes) {
    if (!['valve', 'pump_station', 'pressure_regulator', 'reservoir'].includes(node.type)) continue;
    if (!sources.length) continue;
    const after = reachableWithout({ blockedNodeId: node.id });
    const cutNodes = new Set([...baselineReachable].filter((id) => !after.has(id)));
    const coveredComplaints = complaintLinks.filter((item) => cutNodes.has(item.nodeId));
    if (!coveredComplaints.length) continue;
    const recall = coveredComplaints.length / complaintLinks.length;
    const specificity = Math.min(1, complainingNodeIds.size / Math.max(1, cutNodes.size));
    const closedBonus = isValveClosed(node) ? 0.18 : 0;
    const confidence = Math.min(99, Math.round((recall * 0.62 + specificity * 0.33 + closedBonus) * 100));
    suspects.push({
      kind: 'node',
      nodeType: node.type,
      id: node.id,
      code: node.code,
      name: node.name,
      coveredCount: coveredComplaints.length,
      totalComplaints: complaintLinks.length,
      impactedNodes: cutNodes.size,
      confidence,
      workOrderIds: coveredComplaints.map((item) => item.workOrder.id),
      workOrderReferences: coveredComplaints.map((item) => item.workOrder.reference),
      location: node.location || { lat: node.latitude, lng: node.longitude }
    });
  }

  suspects.sort((first, second) =>
    second.confidence - first.confidence ||
    second.coveredCount - first.coveredCount ||
    first.impactedNodes - second.impactedNodes
  );

  return {
    analyzedComplaints: openComplaints.length,
    linkedComplaints: complaintLinks.length,
    complainingNodeIds: [...complainingNodeIds],
    suspects: suspects.slice(0, 8)
  };
}

function computePipeRisk(pipe, workOrders = [], currentYear = new Date().getFullYear()) {
  const factors = [];
  let score = MATERIAL_RISK[pipe.material] ?? 12;

  if (Number.isFinite(pipe.installedYear) && pipe.installedYear > 1900) {
    const age = Math.max(0, currentYear - pipe.installedYear);
    const ageScore = Math.min(34, Math.round(age * 0.72));
    score += ageScore;
    if (age >= 35) factors.push(`${age} yrs old`);
  }

  const linkedBreaks = workOrders.filter((item) =>
    item.pipeId === pipe.id && ['Leak', 'Street flooding', 'No water'].includes(item.category)
  ).length;
  const totalBreaks = Number(pipe.breakCount || 0) + linkedBreaks;
  if (totalBreaks > 0) {
    score += Math.min(30, totalBreaks * 10);
    factors.push(`${totalBreaks} break${totalBreaks === 1 ? '' : 's'}`);
  }

  const conditionBonus = { critical: 26, poor: 18, fair: 8, unknown: 4, good: 0 }[pipe.condition] ?? 0;
  score += conditionBonus;
  if (['poor', 'critical'].includes(pipe.condition)) factors.push(`Condition: ${pipe.condition}`);
  if (pipe.status === 'leaking') {
    score += 20;
    factors.push('Active leak');
  }
  if (['asbestos_cement', 'cast_iron'].includes(pipe.material)) {
    factors.push(`Material: ${pipe.material.replaceAll('_', ' ')}`);
  }

  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  const level = clamped >= 70 ? 'critical' : clamped >= 50 ? 'high' : clamped >= 30 ? 'moderate' : 'low';
  return { score: clamped, level, factors };
}

/**
 * Computes static pressure estimates (in bar) using node ground elevations (topography)
 * and hydraulic head from water sources or pressure zone settings.
 * Formula: P_bar = (Head_m - Elevation_m) / 10.197
 */
function estimateStaticPressures({ nodes = [], pipes = [], zones = [] }) {
  const zoneMap = new Map(zones.map((zone) => [zone.id, zone]));
  const { nodeMap, adjacency } = buildAdjacency(nodes, pipes);
  const headByNode = new Map();
  const queue = [];

  for (const node of nodes) {
    if (!isActiveSource(node)) continue;
    const zone = zoneMap.get(node.pressureZoneId);
    const baseElevation = Number.isFinite(node.elevationM) ? node.elevationM : 200;
    const sourceHead = Number.isFinite(zone?.sourceHeadM)
      ? zone.sourceHeadM
      : baseElevation + ((Number.isFinite(zone?.nominalPressureBar) ? zone.nominalPressureBar : 4.2) * 10.197);
    headByNode.set(node.id, sourceHead);
    queue.push(node.id);
  }

  while (queue.length) {
    const currentId = queue.shift();
    const currentHead = headByNode.get(currentId);
    for (const edge of adjacency.get(currentId) || []) {
      const neighbor = nodeMap.get(edge.neighborId);
      if (!neighbor || isValveClosed(neighbor)) continue;
      // Approximate friction head loss along pipe (~0.8m per km for distribution mains)
      const lossM = (Number(edge.pipe.lengthM || 0) / 1000) * (edge.pipe.diameterMm >= 300 ? 0.45 : 1.1);
      let nextHead = currentHead - lossM;
      if (neighbor.type === 'pressure_regulator') {
        const zone = zoneMap.get(neighbor.pressureZoneId);
        if (zone && Number.isFinite(zone.nominalPressureBar) && Number.isFinite(neighbor.elevationM)) {
          nextHead = Math.min(nextHead, neighbor.elevationM + zone.nominalPressureBar * 10.197);
        }
      }
      if (!headByNode.has(neighbor.id) || nextHead > headByNode.get(neighbor.id) + 0.1) {
        headByNode.set(neighbor.id, nextHead);
        queue.push(neighbor.id);
      }
    }
  }

  const results = {};
  for (const node of nodes) {
    const zone = zoneMap.get(node.pressureZoneId);
    const elevation = Number.isFinite(node.elevationM) ? node.elevationM : null;
    let head = headByNode.get(node.id);
    if (head === undefined && zone && Number.isFinite(zone.sourceHeadM)) head = zone.sourceHeadM;
    if (elevation === null || head === undefined) {
      results[node.id] = { pressureBar: null, headM: null, status: 'unknown' };
      continue;
    }
    const pressureBar = Math.round(((head - elevation) / 10.197) * 100) / 100;
    const minBar = Number.isFinite(zone?.minPressureBar) ? zone.minPressureBar : 1.5;
    const maxBar = Number.isFinite(zone?.maxPressureBar) ? zone.maxPressureBar : 6.0;
    const status = pressureBar < minBar ? 'low' : pressureBar > maxBar ? 'high' : 'normal';
    results[node.id] = { pressureBar, headM: Math.round(head * 10) / 10, status };
  }
  return results;
}

function validateTopology({ nodes = [], pipes = [], accounts = [] }) {
  const issues = [];
  const { nodeMap, adjacency } = buildAdjacency(nodes, pipes);
  const sources = nodes.filter(isActiveSource);

  if (!nodes.length) {
    issues.push({ severity: 'warning', code: 'empty_network', message: 'No network nodes have been configured yet.' });
    return { valid: false, summary: { nodes: 0, pipes: 0, issues: issues.length }, issues };
  }
  if (!sources.length) {
    issues.push({ severity: 'error', code: 'no_source', message: 'No operational water source, reservoir, or pump station exists. Isolation downstream checks and pressure estimates require at least one source.' });
  }

  // Check reachability from sources
  const reachable = new Set();
  const queue = [];
  for (const source of sources) {
    reachable.add(source.id);
    queue.push(source.id);
  }
  while (queue.length) {
    const currentId = queue.shift();
    for (const edge of adjacency.get(currentId) || []) {
      if (!reachable.has(edge.neighborId)) {
        reachable.add(edge.neighborId);
        queue.push(edge.neighborId);
      }
    }
  }

  const disconnectedNodes = sources.length
    ? nodes.filter((node) => !reachable.has(node.id))
    : [];
  if (disconnectedNodes.length) {
    issues.push({
      severity: 'warning',
      code: 'disconnected_nodes',
      count: disconnectedNodes.length,
      sampleIds: disconnectedNodes.slice(0, 10).map((item) => item.code),
      message: `${disconnectedNodes.length} node(s) are not connected to any water source.`
    });
  }

  const missingElevation = nodes.filter((node) => !Number.isFinite(node.elevationM));
  if (missingElevation.length) {
    issues.push({
      severity: 'info',
      code: 'missing_elevation',
      count: missingElevation.length,
      message: `${missingElevation.length} node(s) have no elevation (m). Add ground elevation to enable static pressure and EPANET modeling.`
    });
  }

  const unverifiedNodes = nodes.filter((node) => !node.verifiedAt);
  if (unverifiedNodes.length) {
    issues.push({
      severity: 'info',
      code: 'unverified_nodes',
      count: unverifiedNodes.length,
      message: `${unverifiedNodes.length} node(s) have not yet been field-verified by crews.`
    });
  }

  const brokenPipes = pipes.filter((pipe) => !nodeMap.has(pipe.startNodeId) || !nodeMap.has(pipe.endNodeId));
  if (brokenPipes.length) {
    issues.push({
      severity: 'error',
      code: 'dangling_pipes',
      count: brokenPipes.length,
      sampleIds: brokenPipes.slice(0, 10).map((item) => item.code),
      message: `${brokenPipes.length} pipe(s) reference missing start or end nodes.`
    });
  }

  const missingAttributes = pipes.filter((pipe) => pipe.material === 'unknown' || !pipe.installedYear);
  if (missingAttributes.length) {
    issues.push({
      severity: 'info',
      code: 'incomplete_pipes',
      count: missingAttributes.length,
      message: `${missingAttributes.length} pipe(s) are missing material or installation year (affects break risk scoring).`
    });
  }

  const unlinkedAccounts = accounts.filter((account) => !account.serviceNodeId);
  if (unlinkedAccounts.length) {
    issues.push({
      severity: 'warning',
      code: 'unlinked_accounts',
      count: unlinkedAccounts.length,
      message: `${unlinkedAccounts.length} customer service account(s) are not linked to a network service tap.`
    });
  }

  return {
    valid: !issues.some((item) => item.severity === 'error'),
    summary: {
      nodes: nodes.length,
      pipes: pipes.length,
      sources: sources.length,
      valves: nodes.filter((node) => node.type === 'valve').length,
      hydrants: nodes.filter((node) => node.type === 'hydrant').length,
      serviceTaps: nodes.filter((node) => node.type === 'service_tap').length,
      totalLengthKm: Math.round(pipes.reduce((sum, item) => sum + Number(item.lengthM || 0), 0) / 100) / 10,
      linkedAccounts: accounts.length - unlinkedAccounts.length,
      totalAccounts: accounts.length,
      issues: issues.length
    },
    issues
  };
}

function pickProperty(properties, candidates, fallback = '') {
  if (!properties || typeof properties !== 'object') return fallback;
  const lowerMap = new Map(Object.entries(properties).map(([key, value]) => [key.toLowerCase(), value]));
  for (const name of candidates) {
    const value = lowerMap.get(name.toLowerCase());
    if (value !== undefined && value !== null && String(value).trim() !== '') return value;
  }
  return fallback;
}

function normalizeNodeType(raw) {
  const value = String(raw || '').trim().toLowerCase();
  if (NODE_TYPES.includes(value)) return value;
  if (/задвиж|кран|клапан|valve|gate/.test(value)) return 'valve';
  if (/гидрант|hydrant/.test(value)) return 'hydrant';
  if (/насос|пнс|кнс|pump/.test(value)) return 'pump_station';
  if (/резервуар|бак|tank|reservoir/.test(value)) return 'reservoir';
  if (/водозабор|источник|внс|source|wtp|plant/.test(value)) return 'source';
  if (/колодец|камер|chamber|manhole|well/.test(value)) return 'chamber';
  if (/ввод|абонент|дом|tap|service|building/.test(value)) return 'service_tap';
  if (/счетчик|узел учета|meter/.test(value)) return 'meter_pit';
  if (/регулят|редуктор|prv|regulator/.test(value)) return 'pressure_regulator';
  return 'junction';
}

function normalizeMaterial(raw) {
  const value = String(raw || '').trim().toLowerCase();
  if (PIPE_MATERIALS.includes(value)) return value;
  if (/чугун|cast|ci\b/.test(value)) return /вчшг|ductile|di\b/.test(value) ? 'ductile_iron' : 'cast_iron';
  if (/сталь|steel|st\b/.test(value)) return 'steel';
  if (/пнд|пэ|полиэт|hdpe|pe\d*/.test(value)) return 'hdpe';
  if (/пвх|pvc/.test(value)) return 'pvc';
  if (/асбест|asbestos|ac\b/.test(value)) return 'asbestos_cement';
  if (/бетон|жб|concrete/.test(value)) return 'concrete';
  if (/мед|copper/.test(value)) return 'copper';
  return 'unknown';
}

function normalizePipeClass(raw, diameterMm) {
  const value = String(raw || '').trim().toLowerCase();
  if (PIPE_CLASSES.includes(value)) return value;
  if (/магистр|водовод|transmission|trunk/.test(value)) return 'transmission';
  if (/ввод|service|house/.test(value)) return 'service_line';
  if (diameterMm >= 300) return 'transmission';
  if (diameterMm <= 63) return 'service_line';
  return 'distribution';
}

/**
 * Parses a GeoJSON FeatureCollection (from QGIS, ArcGIS, CAD conversion, or PostGIS)
 * into normalized pressure zones, nodes, and pipes, automatically snapping pipe endpoints
 * to existing or newly created nodes within `snapToleranceMeters`.
 */
function parseGeoJsonImport(geojson, { existingNodes = [], snapToleranceMeters = 15 } = {}) {
  if (!geojson || geojson.type !== 'FeatureCollection' || !Array.isArray(geojson.features)) {
    throw new Error('GeoJSON must be a FeatureCollection with a features array.');
  }
  const zones = [];
  const importedNodes = [];
  const allNodes = existingNodes.map((node) => ({
    ...node,
    latitude: node.location?.lat ?? node.latitude,
    longitude: node.location?.lng ?? node.longitude
  }));
  const importedPipes = [];
  const warnings = [];
  let autoNodeIndex = 1;
  let autoPipeIndex = 1;
  let autoZoneIndex = 1;

  function findOrCreateSnapNode(lng, lat) {
    const snapped = findNearestNode(allNodes, lat, lng, { maxDistanceMeters: snapToleranceMeters });
    if (snapped) return snapped.node;
    const code = `JNC-IMP-${String(autoNodeIndex).padStart(4, '0')}`;
    autoNodeIndex += 1;
    const created = {
      id: randomUUID(),
      code,
      type: 'junction',
      name: `Junction ${code}`,
      status: 'operational',
      valveState: null,
      elevationM: null,
      depthM: null,
      address: '',
      latitude: lat,
      longitude: lng,
      notes: 'Auto-created from pipe endpoint during GeoJSON import.'
    };
    importedNodes.push(created);
    allNodes.push(created);
    return created;
  }

  // Pass 1: Polygons (zones) and Points (nodes) so pipes can snap to them
  for (const feature of geojson.features) {
    const geometry = feature?.geometry;
    const props = feature?.properties || {};
    if (!geometry || !geometry.type) continue;

    if (geometry.type === 'Polygon' && Array.isArray(geometry.coordinates?.[0])) {
      const code = String(pickProperty(props, ['code', 'zone_code', 'id', 'код'], `ZONE-${autoZoneIndex}`)).slice(0, 60);
      autoZoneIndex += 1;
      const zoneType = /dma|учет|учёт/i.test(String(pickProperty(props, ['zone_type', 'type', 'тип'], '')))
        ? 'dma'
        : 'pressure_zone';
      zones.push({
        id: randomUUID(),
        code,
        name: String(pickProperty(props, ['name', 'title', 'название'], code)).slice(0, 140),
        zoneType,
        nominalPressureBar: Number.isFinite(Number(pickProperty(props, ['nominal_pressure_bar', 'pressure', 'давление'], NaN)))
          ? Number(pickProperty(props, ['nominal_pressure_bar', 'pressure', 'давление']))
          : 4.0,
        minPressureBar: 1.5,
        maxPressureBar: 6.0,
        sourceHeadM: Number.isFinite(Number(pickProperty(props, ['source_head_m', 'head', 'напор'], NaN)))
          ? Number(pickProperty(props, ['source_head_m', 'head', 'напор']))
          : null,
        color: String(pickProperty(props, ['color', 'цвет'], zoneType === 'dma' ? '#2c6e91' : '#087e72')).slice(0, 20),
        polygon: geometry.coordinates[0],
        notes: String(pickProperty(props, ['notes', 'description', 'примечание'], '')).slice(0, 1000)
      });
    } else if (geometry.type === 'Point' && Array.isArray(geometry.coordinates) && geometry.coordinates.length >= 2) {
      const [lng, lat, z] = geometry.coordinates.map(Number);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
        warnings.push('Skipped a Point feature with invalid coordinates.');
        continue;
      }
      const type = normalizeNodeType(pickProperty(props, ['type', 'node_type', 'kind', 'class', 'тип', 'объект'], 'junction'));
      const code = String(pickProperty(props, ['code', 'asset_code', 'id', 'objectid', 'код'], `${type.slice(0, 3).toUpperCase()}-${String(autoNodeIndex).padStart(4, '0')}`)).slice(0, 80);
      autoNodeIndex += 1;
      const elevationRaw = pickProperty(props, ['elevation_m', 'elevation', 'elev', 'z', 'высота', 'отметка'], Number.isFinite(z) ? z : '');
      const depthRaw = pickProperty(props, ['depth_m', 'depth', 'глубина'], '');
      const valveStateRaw = String(pickProperty(props, ['valve_state', 'state', 'состояние_задвижки'], '')).toLowerCase();
      const node = {
        id: randomUUID(),
        code,
        type,
        name: String(pickProperty(props, ['name', 'label', 'title', 'название'], `${type.replaceAll('_', ' ')} ${code}`)).slice(0, 160),
        status: NODE_STATUSES.includes(String(props.status || '').toLowerCase()) ? String(props.status).toLowerCase() : 'operational',
        valveState: type === 'valve'
          ? (VALVE_STATES.includes(valveStateRaw) ? valveStateRaw : 'open')
          : null,
        elevationM: elevationRaw !== '' && Number.isFinite(Number(elevationRaw)) ? Number(elevationRaw) : null,
        depthM: depthRaw !== '' && Number.isFinite(Number(depthRaw)) ? Number(depthRaw) : null,
        address: String(pickProperty(props, ['address', 'street', 'адрес'], '')).slice(0, 240),
        latitude: lat,
        longitude: lng,
        notes: String(pickProperty(props, ['notes', 'comment', 'примечание'], '')).slice(0, 2000)
      };
      importedNodes.push(node);
      allNodes.push(node);
    }
  }

  // Pass 2: LineString and MultiLineString (pipes)
  for (const feature of geojson.features) {
    const geometry = feature?.geometry;
    const props = feature?.properties || {};
    if (!geometry) continue;
    const lines = geometry.type === 'LineString'
      ? [geometry.coordinates]
      : geometry.type === 'MultiLineString'
        ? geometry.coordinates
        : [];
    for (const coordinates of lines) {
      if (!Array.isArray(coordinates) || coordinates.length < 2) continue;
      const cleanCoords = coordinates
        .map((pair) => [Number(pair[0]), Number(pair[1])])
        .filter(([lng, lat]) => Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180);
      if (cleanCoords.length < 2) {
        warnings.push('Skipped a LineString with fewer than 2 valid coordinates.');
        continue;
      }
      const startNode = findOrCreateSnapNode(cleanCoords[0][0], cleanCoords[0][1]);
      const endNode = findOrCreateSnapNode(cleanCoords[cleanCoords.length - 1][0], cleanCoords[cleanCoords.length - 1][1]);
      if (startNode.id === endNode.id) {
        warnings.push('Skipped a zero-length pipe segment where start and end snapped to the same node.');
        continue;
      }
      const diameterRaw = Number(pickProperty(props, ['diameter_mm', 'diameter', 'dn', 'diam', 'диаметр', 'ду'], 150));
      const diameterMm = Number.isFinite(diameterRaw) && diameterRaw > 0 && diameterRaw <= 5000 ? Math.round(diameterRaw) : 150;
      const material = normalizeMaterial(pickProperty(props, ['material', 'mat', 'pipe_material', 'материал'], 'unknown'));
      const pipeClass = normalizePipeClass(pickProperty(props, ['pipe_class', 'class', 'category', 'класс'], ''), diameterMm);
      const yearRaw = Number(pickProperty(props, ['installed_year', 'year', 'install_year', 'год', 'год_укладки'], NaN));
      const installedYear = Number.isInteger(yearRaw) && yearRaw >= 1880 && yearRaw <= 2100 ? yearRaw : null;
      const baseCode = String(pickProperty(props, ['code', 'pipe_code', 'id', 'objectid', 'код'], `PIPE-${String(autoPipeIndex).padStart(4, '0')}`)).slice(0, 70);
      const code = lines.length > 1 ? `${baseCode}-${autoPipeIndex}` : baseCode;
      autoPipeIndex += 1;

      importedPipes.push({
        id: randomUUID(),
        code,
        name: String(pickProperty(props, ['name', 'street', 'title', 'название'], `DN${diameterMm} ${material.replaceAll('_', ' ')}`)).slice(0, 160),
        startNodeId: startNode.id,
        endNodeId: endNode.id,
        diameterMm,
        material,
        pipeClass,
        status: PIPE_STATUSES.includes(String(props.status || '').toLowerCase()) ? String(props.status).toLowerCase() : 'operational',
        condition: PIPE_CONDITIONS.includes(String(props.condition || '').toLowerCase()) ? String(props.condition).toLowerCase() : 'unknown',
        lengthM: polylineLengthMeters(cleanCoords),
        roughness: MATERIAL_ROUGHNESS[material] ?? 110,
        depthM: Number.isFinite(Number(pickProperty(props, ['depth_m', 'depth', 'глубина'], NaN)))
          ? Number(pickProperty(props, ['depth_m', 'depth', 'глубина']))
          : null,
        installedYear,
        coordinates: cleanCoords,
        breakCount: Math.max(0, Math.round(Number(pickProperty(props, ['break_count', 'breaks', 'аварии'], 0)) || 0)),
        notes: String(pickProperty(props, ['notes', 'comment', 'примечание'], '')).slice(0, 2000)
      });
    }
  }

  return { zones, nodes: importedNodes, pipes: importedPipes, warnings };
}

function splitCsvRow(line, delimiter) {
  const cells = [];
  let current = '';
  let inQuotes = false;
  for (let index = 0; index < line.length; index += 1) {
    const ch = line[index];
    if (ch === '"') {
      if (inQuotes && line[index + 1] === '"') {
        current += '"';
        index += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function parseCsvRows(csvText) {
  const lines = String(csvText || '').replace(/^\uFEFF/, '').split(/\r?\n/).filter((line) => line.trim());
  if (lines.length < 2) throw new Error('CSV must contain a header row and at least one data row.');
  const delimiter = (lines[0].match(/;/g)?.length || 0) > (lines[0].match(/,/g)?.length || 0) ? ';' : ',';
  const headers = splitCsvRow(lines[0], delimiter).map((header) => header.trim().toLowerCase());
  return lines.slice(1).map((line) => {
    const values = splitCsvRow(line, delimiter);
    const row = {};
    headers.forEach((header, idx) => { row[header] = values[idx] ?? ''; });
    return row;
  });
}

function parseCsvImport(csvText, kind = 'nodes', { existingNodes = [] } = {}) {
  const rows = parseCsvRows(csvText);
  if (kind === 'nodes') {
    const nodes = [];
    const warnings = [];
    rows.forEach((row, index) => {
      const lat = Number(pickProperty(row, ['latitude', 'lat', 'y', 'широта'], NaN));
      const lng = Number(pickProperty(row, ['longitude', 'lng', 'lon', 'x', 'долгота'], NaN));
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
        warnings.push(`Row ${index + 2}: missing valid latitude/longitude.`);
        return;
      }
      const type = normalizeNodeType(pickProperty(row, ['type', 'node_type', 'тип'], 'junction'));
      const code = String(pickProperty(row, ['code', 'id', 'код'], `${type.slice(0, 3).toUpperCase()}-CSV-${index + 1}`)).slice(0, 80);
      const elevation = Number(pickProperty(row, ['elevation_m', 'elevation', 'z', 'высота'], NaN));
      const depth = Number(pickProperty(row, ['depth_m', 'depth', 'глубина'], NaN));
      const valveState = String(pickProperty(row, ['valve_state', 'state'], 'open')).toLowerCase();
      nodes.push({
        id: randomUUID(),
        code,
        type,
        name: String(pickProperty(row, ['name', 'название'], code)).slice(0, 160),
        status: NODE_STATUSES.includes(String(row.status || '').toLowerCase()) ? String(row.status).toLowerCase() : 'operational',
        valveState: type === 'valve' ? (VALVE_STATES.includes(valveState) ? valveState : 'open') : null,
        elevationM: Number.isFinite(elevation) ? elevation : null,
        depthM: Number.isFinite(depth) ? depth : null,
        address: String(pickProperty(row, ['address', 'адрес'], '')).slice(0, 240),
        latitude: lat,
        longitude: lng,
        notes: String(pickProperty(row, ['notes', 'примечание'], '')).slice(0, 2000)
      });
    });
    return { nodes, pipes: [], accounts: [], warnings };
  }

  if (kind === 'pipes') {
    const nodeByCode = new Map(existingNodes.map((node) => [String(node.code).toLowerCase(), node]));
    const pipes = [];
    const warnings = [];
    rows.forEach((row, index) => {
      const startCode = String(pickProperty(row, ['start_node_code', 'start_node', 'from_node', 'from', 'от_узла'], '')).toLowerCase();
      const endCode = String(pickProperty(row, ['end_node_code', 'end_node', 'to_node', 'to', 'до_узла'], '')).toLowerCase();
      const startNode = nodeByCode.get(startCode);
      const endNode = nodeByCode.get(endCode);
      if (!startNode || !endNode) {
        warnings.push(`Row ${index + 2}: start or end node code (${startCode} -> ${endCode}) not found.`);
        return;
      }
      const diameterRaw = Number(pickProperty(row, ['diameter_mm', 'diameter', 'dn', 'диаметр'], 150));
      const diameterMm = Number.isFinite(diameterRaw) && diameterRaw > 0 ? Math.round(diameterRaw) : 150;
      const material = normalizeMaterial(pickProperty(row, ['material', 'материал'], 'unknown'));
      const coords = [
        [startNode.location?.lng ?? startNode.longitude, startNode.location?.lat ?? startNode.latitude],
        [endNode.location?.lng ?? endNode.longitude, endNode.location?.lat ?? endNode.latitude]
      ];
      const year = Number(pickProperty(row, ['installed_year', 'year', 'год'], NaN));
      pipes.push({
        id: randomUUID(),
        code: String(pickProperty(row, ['code', 'id', 'код'], `PIPE-CSV-${index + 1}`)).slice(0, 80),
        name: String(pickProperty(row, ['name', 'название'], `DN${diameterMm} ${material.replaceAll('_', ' ')}`)).slice(0, 160),
        startNodeId: startNode.id,
        endNodeId: endNode.id,
        diameterMm,
        material,
        pipeClass: normalizePipeClass(pickProperty(row, ['pipe_class', 'class', 'класс'], ''), diameterMm),
        status: PIPE_STATUSES.includes(String(row.status || '').toLowerCase()) ? String(row.status).toLowerCase() : 'operational',
        condition: PIPE_CONDITIONS.includes(String(row.condition || '').toLowerCase()) ? String(row.condition).toLowerCase() : 'unknown',
        lengthM: Number(pickProperty(row, ['length_m', 'length', 'длина'], NaN)) || polylineLengthMeters(coords),
        roughness: MATERIAL_ROUGHNESS[material] ?? 110,
        depthM: Number.isFinite(Number(pickProperty(row, ['depth_m', 'depth'], NaN))) ? Number(pickProperty(row, ['depth_m', 'depth'])) : null,
        installedYear: Number.isInteger(year) && year >= 1880 && year <= 2100 ? year : null,
        coordinates: coords,
        breakCount: Math.max(0, Math.round(Number(pickProperty(row, ['break_count', 'breaks'], 0)) || 0)),
        notes: String(pickProperty(row, ['notes', 'примечание'], '')).slice(0, 2000)
      });
    });
    return { nodes: [], pipes, accounts: [], warnings };
  }

  if (kind === 'service_accounts') {
    const nodeByCode = new Map(existingNodes.map((node) => [String(node.code).toLowerCase(), node]));
    const accounts = [];
    const warnings = [];
    rows.forEach((row, index) => {
      const accountNumber = String(pickProperty(row, ['account_number', 'account', 'л/с', 'лицевой_счет'], '')).trim();
      const customerName = String(pickProperty(row, ['customer_name', 'name', 'фио', 'абонент'], '')).trim();
      const serviceAddress = String(pickProperty(row, ['service_address', 'address', 'адрес'], '')).trim();
      if (!accountNumber || !customerName || !serviceAddress) {
        warnings.push(`Row ${index + 2}: account_number, customer_name, and service_address are required.`);
        return;
      }
      const lat = Number(pickProperty(row, ['latitude', 'lat', 'широта'], NaN));
      const lng = Number(pickProperty(row, ['longitude', 'lng', 'lon', 'долгота'], NaN));
      const tapCode = String(pickProperty(row, ['service_node_code', 'tap_code', 'node_code', 'узел_ввода'], '')).toLowerCase();
      const matchedNode = nodeByCode.get(tapCode);
      const balanceMajor = Number(pickProperty(row, ['balance', 'баланс'], NaN));
      const balanceCents = Number.isFinite(Number(row.balance_cents))
        ? Math.round(Number(row.balance_cents))
        : (Number.isFinite(balanceMajor) ? Math.round(balanceMajor * 100) : 0);
      const meterReading = Number(pickProperty(row, ['meter_reading', 'reading', 'показание'], NaN));
      accounts.push({
        accountNumber,
        customerName,
        customerType: ['household', 'business', 'government'].includes(String(row.customer_type || '').toLowerCase())
          ? String(row.customer_type).toLowerCase()
          : 'household',
        status: ['active', 'past_due', 'disconnected', 'closed'].includes(String(row.status || '').toLowerCase())
          ? String(row.status).toLowerCase()
          : 'active',
        serviceAddress,
        district: String(pickProperty(row, ['district', 'район'], '')).slice(0, 120),
        phone: String(pickProperty(row, ['phone', 'телефон'], '')).slice(0, 40),
        email: String(pickProperty(row, ['email'], '')).slice(0, 160).toLowerCase(),
        balanceCents,
        meterSerial: String(pickProperty(row, ['meter_serial', 'meter', 'счетчик'], '')).slice(0, 100),
        meterReading: Number.isFinite(meterReading) && meterReading >= 0 ? meterReading : null,
        serviceNodeId: matchedNode?.id || null,
        location: Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null
      });
    });
    return { nodes: [], pipes: [], accounts, warnings };
  }

  throw new Error('Unsupported CSV import kind.');
}

/**
 * Parses an EPANET 2.2 .inp text file into AquaOps nodes & pipes.
 * Handles both WGS84 degree coordinates and local projected meter offsets relative to originLat/originLng.
 */
function parseEpanetInp(inpText, { originLat = 52.9667, originLng = 63.1167 } = {}) {
  const sections = {};
  let currentSection = '';
  for (const rawLine of String(inpText || '').split(/\r?\n/)) {
    const line = rawLine.replace(/;.*$/, '').trim();
    if (!line) continue;
    const match = /^\[([A-Z0-9_ ]+)\]$/i.exec(line);
    if (match) {
      currentSection = match[1].toUpperCase().trim();
      if (!sections[currentSection]) sections[currentSection] = [];
      continue;
    }
    if (currentSection) sections[currentSection].push(line.split(/\s+/));
  }

  const rawCoords = new Map();
  for (const tokens of sections.COORDINATES || []) {
    if (tokens.length < 3) continue;
    const x = Number(tokens[1]);
    const y = Number(tokens[2]);
    if (Number.isFinite(x) && Number.isFinite(y)) rawCoords.set(tokens[0], { x, y });
  }

  const allCoordValues = [...rawCoords.values()];
  const looksLikeWgs84 = allCoordValues.length > 0 && allCoordValues.every(
    ({ x, y }) => Math.abs(x) <= 180 && Math.abs(y) <= 90 && (Math.abs(x) > 1 || Math.abs(y) > 1)
  );
  const minX = allCoordValues.length ? Math.min(...allCoordValues.map((c) => c.x)) : 0;
  const minY = allCoordValues.length ? Math.min(...allCoordValues.map((c) => c.y)) : 0;

  function toLatLng(code, index) {
    const coord = rawCoords.get(code);
    if (!coord) {
      return { lat: originLat + (index % 8) * 0.001, lng: originLng + Math.floor(index / 8) * 0.001 };
    }
    if (looksLikeWgs84) return { lat: coord.y, lng: coord.x };
    const metersLat = coord.y - minY;
    const metersLng = coord.x - minX;
    const lat = originLat + metersLat / 111_320;
    const lng = originLng + metersLng / (111_320 * Math.cos(originLat * Math.PI / 180));
    return { lat, lng };
  }

  const nodes = [];
  const nodeByCode = new Map();
  let idx = 0;

  function addNode(code, type, elevationM, extra = {}) {
    if (nodeByCode.has(code)) return nodeByCode.get(code);
    const { lat, lng } = toLatLng(code, idx);
    idx += 1;
    const node = {
      id: randomUUID(),
      code: String(code).slice(0, 80),
      type,
      name: `${type.replaceAll('_', ' ')} ${code}`,
      status: 'operational',
      valveState: type === 'valve' ? 'open' : null,
      elevationM: Number.isFinite(elevationM) ? elevationM : null,
      depthM: null,
      address: '',
      latitude: Math.round(lat * 1_000_000) / 1_000_000,
      longitude: Math.round(lng * 1_000_000) / 1_000_000,
      notes: 'Imported from EPANET .inp',
      ...extra
    };
    nodes.push(node);
    nodeByCode.set(code, node);
    return node;
  }

  for (const tokens of sections.RESERVOIRS || []) {
    addNode(tokens[0], 'source', Number(tokens[1]));
  }
  for (const tokens of sections.TANKS || []) {
    addNode(tokens[0], 'reservoir', Number(tokens[1]));
  }
  for (const tokens of sections.JUNCTIONS || []) {
    const demand = Number(tokens[2] || 0);
    addNode(tokens[0], demand > 0 ? 'service_tap' : 'junction', Number(tokens[1]));
  }

  const pipes = [];
  const warnings = [];

  for (const tokens of sections.PIPES || []) {
    if (tokens.length < 5) continue;
    const [code, startCode, endCode, lengthRaw, diamRaw, roughRaw, , statusRaw] = tokens;
    const startNode = nodeByCode.get(startCode);
    const endNode = nodeByCode.get(endCode);
    if (!startNode || !endNode) {
      warnings.push(`EPANET pipe ${code}: skipped because node ${startCode} or ${endCode} was missing.`);
      continue;
    }
    const diameterMm = Math.max(10, Math.min(5000, Math.round(Number(diamRaw) || 150)));
    const coords = [[startNode.longitude, startNode.latitude], [endNode.longitude, endNode.latitude]];
    pipes.push({
      id: randomUUID(),
      code: String(code).slice(0, 80),
      name: `EPANET ${code} DN${diameterMm}`,
      startNodeId: startNode.id,
      endNodeId: endNode.id,
      diameterMm,
      material: 'unknown',
      pipeClass: normalizePipeClass('', diameterMm),
      status: String(statusRaw || '').toLowerCase() === 'closed' ? 'isolated' : 'operational',
      condition: 'unknown',
      lengthM: Number(lengthRaw) > 0 ? Number(lengthRaw) : polylineLengthMeters(coords),
      roughness: Number(roughRaw) > 0 ? Number(roughRaw) : 110,
      depthM: null,
      installedYear: null,
      coordinates: coords,
      breakCount: 0,
      notes: 'Imported from EPANET .inp'
    });
  }

  // Convert EPANET [VALVES] and [PUMPS] links into inline midpoint valve/pump nodes + 2 connecting pipes
  for (const [sectionName, nodeType] of [['VALVES', 'valve'], ['PUMPS', 'pump_station']]) {
    for (const tokens of sections[sectionName] || []) {
      if (tokens.length < 3) continue;
      const [code, startCode, endCode] = tokens;
      const startNode = nodeByCode.get(startCode);
      const endNode = nodeByCode.get(endCode);
      if (!startNode || !endNode) continue;
      const midLat = (startNode.latitude + endNode.latitude) / 2;
      const midLng = (startNode.longitude + endNode.longitude) / 2;
      const midElev = Number.isFinite(startNode.elevationM) && Number.isFinite(endNode.elevationM)
        ? Math.round(((startNode.elevationM + endNode.elevationM) / 2) * 10) / 10
        : null;
      const midNode = {
        id: randomUUID(),
        code: String(code).slice(0, 80),
        type: nodeType,
        name: `${nodeType === 'valve' ? 'Valve' : 'Pump'} ${code}`,
        status: 'operational',
        valveState: nodeType === 'valve' ? 'open' : null,
        elevationM: midElev,
        depthM: null,
        address: '',
        latitude: Math.round(midLat * 1_000_000) / 1_000_000,
        longitude: Math.round(midLng * 1_000_000) / 1_000_000,
        notes: `Imported from EPANET [${sectionName}]`
      };
      nodes.push(midNode);
      nodeByCode.set(code, midNode);
      const diam = Math.max(50, Math.round(Number(tokens[3]) || 200));
      [
        { suffix: 'A', from: startNode, to: midNode },
        { suffix: 'B', from: midNode, to: endNode }
      ].forEach(({ suffix, from, to }) => {
        const coords = [[from.longitude, from.latitude], [to.longitude, to.latitude]];
        pipes.push({
          id: randomUUID(),
          code: `${code}-${suffix}`,
          name: `${code} connector ${suffix}`,
          startNodeId: from.id,
          endNodeId: to.id,
          diameterMm: diam,
          material: 'steel',
          pipeClass: normalizePipeClass('', diam),
          status: 'operational',
          condition: 'good',
          lengthM: Math.max(1, polylineLengthMeters(coords)),
          roughness: 120,
          depthM: null,
          installedYear: null,
          coordinates: coords,
          breakCount: 0,
          notes: `Connector for EPANET ${nodeType} ${code}`
        });
      });
    }
  }

  return { zones: [], nodes, pipes, warnings };
}

function exportGeoJson({ nodes = [], pipes = [], zones = [] }) {
  const features = [];
  for (const zone of zones) {
    if (Array.isArray(zone.polygon) && zone.polygon.length >= 3) {
      features.push({
        type: 'Feature',
        geometry: { type: 'Polygon', coordinates: [zone.polygon] },
        properties: {
          featureKind: 'pressure_zone',
          code: zone.code,
          name: zone.name,
          zone_type: zone.zoneType,
          nominal_pressure_bar: zone.nominalPressureBar,
          source_head_m: zone.sourceHeadM,
          color: zone.color
        }
      });
    }
  }
  for (const pipe of pipes) {
    if (Array.isArray(pipe.coordinates) && pipe.coordinates.length >= 2) {
      features.push({
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: pipe.coordinates },
        properties: {
          featureKind: 'pipe',
          code: pipe.code,
          name: pipe.name,
          diameter_mm: pipe.diameterMm,
          material: pipe.material,
          pipe_class: pipe.pipeClass,
          status: pipe.status,
          condition: pipe.condition,
          length_m: pipe.lengthM,
          installed_year: pipe.installedYear,
          break_count: pipe.breakCount
        }
      });
    }
  }
  for (const node of nodes) {
    const lat = node.location?.lat ?? node.latitude;
    const lng = node.location?.lng ?? node.longitude;
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    features.push({
      type: 'Feature',
      geometry: {
        type: 'Point',
        coordinates: Number.isFinite(node.elevationM) ? [lng, lat, node.elevationM] : [lng, lat]
      },
      properties: {
        featureKind: 'node',
        code: node.code,
        type: node.type,
        name: node.name,
        status: node.status,
        valve_state: node.valveState,
        elevation_m: node.elevationM,
        depth_m: node.depthM,
        address: node.address,
        verified_at: node.verifiedAt || ''
      }
    });
  }
  return { type: 'FeatureCollection', features };
}

function exportEpanetInp({ nodes = [], pipes = [], zones = [], title = 'AquaOps Water Network' }) {
  const zoneMap = new Map(zones.map((zone) => [zone.id, zone]));
  const nodeMap = new Map(nodes.map((node) => [node.id, node]));
  const safeId = (code) => String(code || 'ID').replace(/\s+/g, '_').slice(0, 31);

  const lines = [
    '[TITLE]',
    title,
    '',
    '[JUNCTIONS]',
    ';ID               Elev        Demand      Pattern'
  ];

  const reservoirs = [];
  for (const node of nodes) {
    const elev = Number.isFinite(node.elevationM) ? node.elevationM : 200;
    if (node.type === 'source' || node.type === 'reservoir') {
      const zone = zoneMap.get(node.pressureZoneId);
      const head = Number.isFinite(zone?.sourceHeadM) ? zone.sourceHeadM : Math.round((elev + 42) * 10) / 10;
      reservoirs.push(`${safeId(node.code).padEnd(18)}${String(head).padEnd(12)}; ${node.name}`);
    } else {
      const demand = node.type === 'service_tap' ? '1.2' : '0';
      lines.push(`${safeId(node.code).padEnd(18)}${String(elev).padEnd(12)}${demand.padEnd(12)}; ${node.type} ${node.name}`);
    }
  }

  lines.push('', '[RESERVOIRS]', ';ID               Head        Pattern', ...reservoirs);
  lines.push('', '[PIPES]', ';ID               Node1             Node2             Length      Diameter    Roughness   MinorLoss   Status');

  for (const pipe of pipes) {
    if (pipe.status === 'abandoned') continue;
    const start = nodeMap.get(pipe.startNodeId);
    const end = nodeMap.get(pipe.endNodeId);
    if (!start || !end) continue;
    const length = Math.max(1, Number(pipe.lengthM || 50));
    const diameter = Number(pipe.diameterMm || 150);
    const roughness = Number(pipe.roughness || MATERIAL_ROUGHNESS[pipe.material] || 110);
    const closed = pipe.status === 'isolated' || isValveClosed(start) || isValveClosed(end);
    lines.push(
      `${safeId(pipe.code).padEnd(18)}${safeId(start.code).padEnd(18)}${safeId(end.code).padEnd(18)}` +
      `${String(length).padEnd(12)}${String(diameter).padEnd(12)}${String(roughness).padEnd(12)}${'0'.padEnd(12)}${closed ? 'Closed' : 'Open'}`
    );
  }

  lines.push('', '[OPTIONS]', 'Units              LPS', 'Headloss           H-W');
  lines.push('', '[COORDINATES]', ';Node             X-Coord           Y-Coord');
  for (const node of nodes) {
    const lat = node.location?.lat ?? node.latitude;
    const lng = node.location?.lng ?? node.longitude;
    lines.push(`${safeId(node.code).padEnd(18)}${Number(lng).toFixed(6).padEnd(18)}${Number(lat).toFixed(6)}`);
  }
  lines.push('', '[END]');
  return lines.join('\n');
}

/**
 * Generates a realistic starter municipal water network around any city's center
 * coordinates: 2 pressure zones + 1 DMA, water treatment plant + elevated reservoir +
 * booster station, transmission loop with isolation valves, distribution branches,
 * fire hydrants, and customer service taps with elevation topography.
 */
function generateStarterCityNetwork({ centerLat, centerLng, cityName = 'City' }) {
  const pt = (dLat, dLng) => ({
    lat: Math.round((centerLat + dLat) * 1_000_000) / 1_000_000,
    lng: Math.round((centerLng + dLng) * 1_000_000) / 1_000_000
  });

  const zoneCentralId = 'zone-central';
  const zoneNorthId = 'zone-north';
  const zoneEastDmaId = 'zone-east-dma';

  const zones = [
    {
      id: zoneCentralId,
      code: 'PZ-01',
      name: `${cityName} Central Pressure Zone`,
      zoneType: 'pressure_zone',
      nominalPressureBar: 4.4,
      minPressureBar: 1.8,
      maxPressureBar: 6.0,
      sourceHeadM: 256,
      color: '#087e72',
      polygon: [
        [centerLng - 0.022, centerLat - 0.012],
        [centerLng + 0.011, centerLat - 0.012],
        [centerLng + 0.011, centerLat + 0.022],
        [centerLng - 0.022, centerLat + 0.022],
        [centerLng - 0.022, centerLat - 0.012]
      ],
      notes: 'Primary gravity-fed central district supplied by main WTP.'
    },
    {
      id: zoneNorthId,
      code: 'PZ-02',
      name: `${cityName} North High Zone`,
      zoneType: 'pressure_zone',
      nominalPressureBar: 3.8,
      minPressureBar: 1.6,
      maxPressureBar: 5.8,
      sourceHeadM: 268,
      color: '#2d6a9f',
      polygon: [
        [centerLng - 0.018, centerLat + 0.022],
        [centerLng + 0.028, centerLat + 0.022],
        [centerLng + 0.028, centerLat + 0.062],
        [centerLng - 0.018, centerLat + 0.062],
        [centerLng - 0.018, centerLat + 0.022]
      ],
      notes: 'Elevated northern residential zone boosted via North PS.'
    },
    {
      id: zoneEastDmaId,
      code: 'DMA-03',
      name: `${cityName} East Metered Area`,
      zoneType: 'dma',
      nominalPressureBar: 4.0,
      minPressureBar: 1.6,
      maxPressureBar: 5.5,
      sourceHeadM: 252,
      color: '#8f5b17',
      polygon: [
        [centerLng + 0.011, centerLat - 0.010],
        [centerLng + 0.032, centerLat - 0.010],
        [centerLng + 0.032, centerLat + 0.022],
        [centerLng + 0.011, centerLat + 0.022],
        [centerLng + 0.011, centerLat - 0.010]
      ],
      notes: 'District metered area for non-revenue water (NRW) monitoring.'
    }
  ];

  const nodeDefs = [
    // Primary Sources & Pumps
    { id: 'node-wtp-01', code: 'WTP-01', type: 'source', name: 'Main Water Treatment Plant', elevationM: 212, depthM: 2.4, zoneId: zoneCentralId, address: `River Intake Rd, ${cityName}`, ...pt(-0.008, -0.018) },
    { id: 'node-res-01', code: 'RES-01', type: 'reservoir', name: 'West Ridge Clean Water Reservoir', elevationM: 232, depthM: 3.0, zoneId: zoneCentralId, address: `West Hill, ${cityName}`, ...pt(0.018, -0.022) },
    { id: 'node-ps-north', code: 'PS-02', type: 'pump_station', name: 'North Booster Pump Station', elevationM: 222, depthM: 2.2, zoneId: zoneNorthId, address: `North Avenue, ${cityName}`, ...pt(0.022, 0.002) },

    // Central Transmission & Isolation Valves
    { id: 'node-v-main-w', code: 'VL-101', type: 'valve', valveState: 'open', name: 'WTP Discharge Gate Valve DN400', elevationM: 211, depthM: 2.1, zoneId: zoneCentralId, address: `West Trunk, ${cityName}`, ...pt(-0.002, -0.012) },
    { id: 'node-ch-center', code: 'CH-102', type: 'chamber', name: 'Central Distribution Chamber #1', elevationM: 210, depthM: 2.3, zoneId: zoneCentralId, address: `Central Plaza, ${cityName}`, ...pt(0.003, -0.006) },
    { id: 'node-v-cent-w', code: 'VL-103', type: 'valve', valveState: 'open', name: 'Central Main West Isolation Valve', elevationM: 210, depthM: 1.9, zoneId: zoneCentralId, address: `Central District West, ${cityName}`, ...pt(0.0045, -0.0042) },
    { id: 'node-tap-cent-1', code: 'TAP-104', type: 'service_tap', name: 'Central Block 42 Service Tap', elevationM: 209, depthM: 1.8, zoneId: zoneCentralId, address: `Central service district, ${cityName}`, ...pt(0.0052, -0.0029) },
    { id: 'node-hy-cent-1', code: 'HY-105', type: 'hydrant', name: 'Central District Hydrant #12', elevationM: 209, depthM: 1.6, zoneId: zoneCentralId, address: `Central Blvd, ${cityName}`, ...pt(0.0058, -0.0012) },
    { id: 'node-v-cent-e', code: 'VL-106', type: 'valve', valveState: 'open', name: 'Central Main East Isolation Valve', elevationM: 208, depthM: 1.9, zoneId: zoneCentralId, address: `Central / East Cross, ${cityName}`, ...pt(0.006, 0.0018) },
    { id: 'node-jnc-east-tee', code: 'JNC-110', type: 'junction', name: 'East Loop Tee Junction', elevationM: 207, depthM: 2.0, zoneId: zoneCentralId, address: `Central East Loop, ${cityName}`, ...pt(0.0062, 0.0042) },
    { id: 'node-jnc-mid', code: 'JNC-107', type: 'junction', name: 'Midtown Tee Junction', elevationM: 211, depthM: 2.0, zoneId: zoneCentralId, address: `Midtown Intersection, ${cityName}`, ...pt(0.012, -0.004) },
    { id: 'node-v-west', code: 'VL-108', type: 'valve', valveState: 'open', name: 'West Feeder Isolation Valve', elevationM: 218, depthM: 1.9, zoneId: zoneCentralId, address: `West Avenue, ${cityName}`, ...pt(0.016, -0.014) },
    { id: 'node-tap-west', code: 'TAP-109', type: 'service_tap', name: 'West Residential Block Tap', elevationM: 221, depthM: 1.7, zoneId: zoneCentralId, address: `West service zone, ${cityName}`, ...pt(0.024, -0.032) },

    // East DMA Branch (with Meter Pit & PRV)
    { id: 'node-mp-east', code: 'MP-201', type: 'meter_pit', name: 'East DMA Bulk Meter Chamber', elevationM: 206, depthM: 2.0, zoneId: zoneEastDmaId, address: `East Entrance, ${cityName}`, ...pt(0.0052, 0.009) },
    { id: 'node-v-east-1', code: 'VL-202', type: 'valve', valveState: 'open', name: 'East DMA Isolation Valve', elevationM: 205, depthM: 1.8, zoneId: zoneEastDmaId, address: `East Industrial, ${cityName}`, ...pt(0.0046, 0.012) },
    { id: 'node-tap-east-1', code: 'TAP-203', type: 'service_tap', name: 'East Commercial Complex Tap', elevationM: 204, depthM: 1.8, zoneId: zoneEastDmaId, address: `East service zone, ${cityName}`, ...pt(0.0039, 0.015) },
    { id: 'node-prv-east', code: 'PRV-204', type: 'pressure_regulator', name: 'East Lower Pressure Reducing Valve', elevationM: 196, depthM: 2.0, zoneId: zoneEastDmaId, address: `East Valley, ${cityName}`, ...pt(0.001, 0.020) },
    { id: 'node-hy-east', code: 'HY-205', type: 'hydrant', name: 'East Zone Fire Hydrant #44', elevationM: 195, depthM: 1.6, zoneId: zoneEastDmaId, address: `East Park, ${cityName}`, ...pt(-0.002, 0.024) },

    // North High Zone Branch
    { id: 'node-v-north-1', code: 'VL-301', type: 'valve', valveState: 'open', name: 'North Booster Discharge Valve', elevationM: 224, depthM: 2.0, zoneId: zoneNorthId, address: `North Booster Outlet, ${cityName}`, ...pt(0.027, 0.004) },
    { id: 'node-tap-north-1', code: 'TAP-302', type: 'service_tap', name: 'North District Block 284 Tap', elevationM: 229, depthM: 1.8, zoneId: zoneNorthId, address: `North service zone, ${cityName}`, ...pt(0.0327, 0.006) },
    { id: 'node-hy-north-1', code: 'HY-303', type: 'hydrant', name: 'North District Hydrant #87', elevationM: 230, depthM: 1.7, zoneId: zoneNorthId, address: `North Park St, ${cityName}`, ...pt(0.0365, 0.0075) },
    { id: 'node-v-north-2', code: 'VL-304', type: 'valve', valveState: 'inoperable', status: 'faulty', name: 'North Civic Valve (Stuck Stem)', elevationM: 231, depthM: 1.9, zoneId: zoneNorthId, address: `North Civic Ave, ${cityName}`, ...pt(0.0385, 0.0082) },
    { id: 'node-tap-north-2', code: 'TAP-305', type: 'service_tap', name: 'North Community Center Tap', elevationM: 234, depthM: 1.8, zoneId: zoneNorthId, address: `North civic block, ${cityName}`, ...pt(0.041, 0.009) },
    { id: 'node-v-ne', code: 'VL-221', type: 'valve', valveState: 'open', name: 'Northeast Isolation Valve', elevationM: 238, depthM: 2.0, zoneId: zoneNorthId, address: `Northeast service zone, ${cityName}`, ...pt(0.049, 0.015) },
    { id: 'node-tap-ne', code: 'TAP-306', type: 'service_tap', name: 'Northeast New Quarter Tap', elevationM: 244, depthM: 1.8, zoneId: zoneNorthId, address: `Northeast Quarter, ${cityName}`, ...pt(0.0553, 0.0194) }
  ];

  const now = new Date().toISOString();
  const nodes = nodeDefs.map((item) => ({
    id: item.id,
    code: item.code,
    type: item.type,
    name: item.name,
    status: item.status || 'operational',
    valveState: item.type === 'valve' ? (item.valveState || 'open') : null,
    elevationM: item.elevationM,
    depthM: item.depthM,
    pressureZoneId: item.zoneId,
    address: item.address,
    location: { lat: item.lat, lng: item.lng },
    latitude: item.lat,
    longitude: item.lng,
    installedAt: '2004-06-01',
    verifiedAt: item.type === 'valve' ? now : '',
    notes: item.valveState === 'inoperable' ? 'Stem corroded; requires excavation before closure.' : '',
    createdAt: now,
    updatedAt: now
  }));

  const nodeById = new Map(nodes.map((node) => [node.id, node]));

  const pipeDefs = [
    ['P-1001', 'Main WTP Trunk DN400', 'node-wtp-01', 'node-v-main-w', 400, 'steel', 'transmission', 'fair', 1986, 1, zoneCentralId],
    ['P-1002', 'West Trunk Feeder DN400', 'node-v-main-w', 'node-ch-center', 400, 'steel', 'transmission', 'fair', 1986, 0, zoneCentralId],
    ['P-1003', 'Central Main West Section', 'node-ch-center', 'node-v-cent-w', 300, 'cast_iron', 'transmission', 'poor', 1979, 2, zoneCentralId],
    ['P-1004', 'Central Distribution Main WM-0104', 'node-v-cent-w', 'node-tap-cent-1', 250, 'cast_iron', 'distribution', 'critical', 1976, 4, zoneCentralId, 'leaking'],
    ['P-1005', 'Central Hydrant Line', 'node-tap-cent-1', 'node-hy-cent-1', 200, 'cast_iron', 'distribution', 'poor', 1978, 2, zoneCentralId],
    ['P-1006', 'Central East Connector', 'node-hy-cent-1', 'node-v-cent-e', 200, 'ductile_iron', 'distribution', 'fair', 2001, 0, zoneCentralId],
    ['P-1006B', 'East Tee Stub', 'node-v-cent-e', 'node-jnc-east-tee', 200, 'ductile_iron', 'distribution', 'good', 2014, 0, zoneCentralId],
    ['P-1007', 'Central to Midtown Loop', 'node-ch-center', 'node-jnc-mid', 300, 'ductile_iron', 'transmission', 'good', 2008, 0, zoneCentralId],
    ['P-1008', 'Reservoir Gravity Feeder', 'node-res-01', 'node-v-west', 350, 'steel', 'transmission', 'good', 2011, 0, zoneCentralId],
    ['P-1009', 'West Loop Connector', 'node-v-west', 'node-jnc-mid', 300, 'ductile_iron', 'transmission', 'good', 2011, 0, zoneCentralId],
    ['P-1010', 'West Residential Lateral', 'node-v-west', 'node-tap-west', 150, 'hdpe', 'distribution', 'good', 2019, 0, zoneCentralId],
    ['P-1011', 'Midtown to North Booster Trunk', 'node-jnc-mid', 'node-ps-north', 300, 'steel', 'transmission', 'fair', 1994, 1, zoneCentralId],
    ['P-1012', 'Central Loop Tie-In', 'node-jnc-mid', 'node-jnc-east-tee', 250, 'ductile_iron', 'distribution', 'good', 2014, 0, zoneCentralId],

    // East DMA
    ['P-2001', 'East DMA Meter Feeder', 'node-jnc-east-tee', 'node-mp-east', 200, 'ductile_iron', 'distribution', 'good', 2015, 0, zoneEastDmaId],
    ['P-2002', 'East DMA Main Line', 'node-mp-east', 'node-v-east-1', 200, 'hdpe', 'distribution', 'good', 2015, 0, zoneEastDmaId],
    ['P-2003', 'East Commercial Branch', 'node-v-east-1', 'node-tap-east-1', 150, 'asbestos_cement', 'distribution', 'poor', 1982, 3, zoneEastDmaId],
    ['P-2004', 'East Valley Main', 'node-tap-east-1', 'node-prv-east', 150, 'asbestos_cement', 'distribution', 'fair', 1985, 1, zoneEastDmaId],
    ['P-2005', 'East Park Hydrant Lateral', 'node-prv-east', 'node-hy-east', 100, 'pvc', 'distribution', 'good', 2016, 0, zoneEastDmaId],

    // North Zone
    ['P-3001', 'North Booster Rising Main', 'node-ps-north', 'node-v-north-1', 300, 'steel', 'transmission', 'good', 2009, 0, zoneNorthId],
    ['P-3002', 'North Residential Main', 'node-v-north-1', 'node-tap-north-1', 200, 'cast_iron', 'distribution', 'fair', 1991, 1, zoneNorthId],
    ['P-3003', 'North Park Hydrant Line', 'node-tap-north-1', 'node-hy-north-1', 150, 'ductile_iron', 'distribution', 'good', 2018, 0, zoneNorthId],
    ['P-3004', 'North Civic Feeder', 'node-hy-north-1', 'node-v-north-2', 150, 'steel', 'distribution', 'poor', 1984, 2, zoneNorthId],
    ['P-3005', 'Community Center Service Main', 'node-v-north-2', 'node-tap-north-2', 110, 'hdpe', 'distribution', 'good', 2020, 0, zoneNorthId],
    ['P-3006', 'Northeast Extension Trunk', 'node-tap-north-2', 'node-v-ne', 200, 'hdpe', 'distribution', 'good', 2021, 0, zoneNorthId],
    ['P-3007', 'Northeast Quarter Main', 'node-v-ne', 'node-tap-ne', 160, 'hdpe', 'distribution', 'good', 2022, 0, zoneNorthId]
  ];

  const pipes = pipeDefs.map(([code, name, startId, endId, diameterMm, material, pipeClass, condition, installedYear, breakCount, zoneId, status = 'operational']) => {
    const start = nodeById.get(startId);
    const end = nodeById.get(endId);
    const coordinates = [[start.longitude, start.latitude], [end.longitude, end.latitude]];
    return {
      id: `pipe-${code.toLowerCase()}`,
      code,
      name,
      startNodeId: startId,
      endNodeId: endId,
      diameterMm,
      material,
      pipeClass,
      status,
      condition,
      lengthM: polylineLengthMeters(coordinates),
      roughness: MATERIAL_ROUGHNESS[material] ?? 110,
      depthM: pipeClass === 'transmission' ? 2.2 : 1.8,
      installedYear,
      pressureZoneId: zoneId,
      coordinates,
      breakCount,
      notes: status === 'leaking' ? 'Active leak reported; isolation trace recommended.' : '',
      createdAt: now,
      updatedAt: now
    };
  });

  return { zones, nodes, pipes };
}

module.exports = {
  MATERIAL_ROUGHNESS,
  NODE_STATUSES,
  NODE_TYPES,
  PIPE_CLASSES,
  PIPE_CONDITIONS,
  PIPE_MATERIALS,
  PIPE_STATUSES,
  SOURCE_NODE_TYPES,
  VALVE_STATES,
  ZONE_TYPES,
  buildAdjacency,
  computePipeRisk,
  distanceMeters,
  estimateStaticPressures,
  exportEpanetInp,
  exportGeoJson,
  findNearestNode,
  generateStarterCityNetwork,
  parseCsvImport,
  parseEpanetInp,
  parseGeoJsonImport,
  polylineLengthMeters,
  traceComplaints,
  traceIsolation,
  validateTopology
};
