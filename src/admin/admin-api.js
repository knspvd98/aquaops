import { appConfig } from '../renderer/config.js';
import { demoCrews, demoServiceAccounts } from '../renderer/demo-data.js';
import {
  computePipeRisk,
  estimateStaticPressures,
  exportEpanetInp,
  exportGeoJson,
  findNearestNode,
  generateStarterCityNetwork,
  parseCsvImport,
  parseEpanetInp,
  parseGeoJsonImport,
  polylineLengthMeters,
  validateTopology
} from '../renderer/topology-engine.js';

const ADMIN_TOKEN_KEY = 'aquaops.admin.session';
const SHARED_TOKEN_KEY = 'aquaops.session';
const DEMO_KEY = `aquaops.admin.demo.v1:${appConfig.city.name.toLowerCase()}`;

let adminToken = sessionStorage.getItem(ADMIN_TOKEN_KEY) || sessionStorage.getItem(SHARED_TOKEN_KEY) || '';
let localAccessKey = '';
const clone = (value) => JSON.parse(JSON.stringify(value));

function defaultDemoCenter() {
  const [lat, lng] = appConfig.city.center || [];
  if (Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0)) {
    return [lat, lng];
  }
  return [52.972, 63.1162];
}

function loadDemoSandbox() {
  try {
    const parsed = JSON.parse(localStorage.getItem(DEMO_KEY));
    if (parsed && parsed.topology) return parsed;
  } catch {
    // ignore corrupted storage
  }
  const [centerLat, centerLng] = defaultDemoCenter();
  const starter = generateStarterCityNetwork({
    centerLat,
    centerLng,
    cityName: appConfig.city.name || 'Service Territory'
  });
  return {
    organization: { id: 'demo', name: appConfig.organizationName, slug: 'demo-water', status: 'active', plan: 'trial' },
    topology: starter,
    crews: clone(demoCrews),
    accounts: clone(demoServiceAccounts),
    users: [
      { id: 'demo-admin', displayName: 'System Administrator', email: 'admin@aquaops.local', phone: '', role: 'admin', crewName: '', accountStatus: 'active', activeSessions: 1 },
      { id: 'demo-dispatcher', displayName: 'Demo Dispatcher', email: 'dispatcher@aquaops.local', phone: '', role: 'dispatcher', crewName: '', accountStatus: 'active', activeSessions: 1 },
      { id: 'demo-crew', displayName: 'Field Crew Lead', email: 'crew@aquaops.local', phone: '', role: 'crew', crewName: demoCrews[0]?.name || 'Crew 1', accountStatus: 'active', activeSessions: 1 }
    ],
    backups: [],
    auditLogs: [
      {
        id: 'audit-demo-1',
        entityType: 'network_topology',
        entityId: 'demo',
        action: 'starter_generated',
        actor: { displayName: 'System Administrator', role: 'admin' },
        details: { cityName: appConfig.city.name },
        createdAt: new Date().toISOString()
      }
    ]
  };
}

let demoSandbox = loadDemoSandbox();

function saveDemoSandbox() {
  try {
    localStorage.setItem(DEMO_KEY, JSON.stringify(demoSandbox));
  } catch {
    // ignore quota restrictions
  }
}

function addDemoAudit(entityType, entityId, action, details = {}) {
  demoSandbox.auditLogs.unshift({
    id: crypto.randomUUID(),
    entityType,
    entityId,
    action,
    actor: { displayName: 'Admin Sandbox', role: 'admin' },
    details,
    createdAt: new Date().toISOString()
  });
  demoSandbox.auditLogs = demoSandbox.auditLogs.slice(0, 200);
}

function buildDemoTopology() {
  const zones = demoSandbox.topology.zones || [];
  const rawNodes = demoSandbox.topology.nodes || [];
  const rawPipes = demoSandbox.topology.pipes || [];
  const accounts = demoSandbox.accounts || [];
  const counts = new Map();
  accounts.forEach((a) => {
    if (a.serviceNodeId) counts.set(a.serviceNodeId, (counts.get(a.serviceNodeId) || 0) + 1);
  });
  const pressures = estimateStaticPressures({ nodes: rawNodes, pipes: rawPipes, zones });
  const nodes = rawNodes.map((n) => ({
    ...n,
    linkedAccounts: counts.get(n.id) || 0,
    estimatedPressure: pressures[n.id] || { pressureBar: null, headM: null, status: 'unknown' }
  }));
  const pipes = rawPipes.map((p) => ({ ...p, risk: computePipeRisk(p, []) }));
  const validation = validateTopology({ nodes, pipes, accounts });
  return { zones, nodes, pipes, summary: validation.summary, validation };
}

export function getAdminToken() {
  return adminToken;
}

function requestHeaders(extra = {}) {
  return {
    ...(adminToken ? { Authorization: `Bearer ${adminToken}` } : {}),
    ...(localAccessKey ? { 'X-AquaOps-Local-Key': localAccessKey } : {}),
    ...extra
  };
}

async function resolveDesktopConnection() {
  if (typeof window === 'undefined' || !window.desktop?.workspace?.current) return;
  try {
    const res = await window.desktop.workspace.current();
    const conn = res?.value;
    if (conn?.url) {
      appConfig.apiUrl = String(conn.url).replace(/\/$/, '');
      localAccessKey = conn.key || '';
    }
  } catch {
    // non-packaged or browser mode
  }
}

async function apiRequest(path, options = {}) {
  const response = await fetch(`${appConfig.apiUrl}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...requestHeaders(options.headers)
    }
  });
  if (response.status === 204) return null;
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `Request failed (${response.status}).`);
  return payload;
}

async function apiBlob(path) {
  const response = await fetch(`${appConfig.apiUrl}${path}`, {
    headers: requestHeaders()
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error || `Download failed (${response.status}).`);
  }
  return response.blob();
}

export async function checkAdminSession() {
  await resolveDesktopConnection();
  if (!adminToken) {
    if (appConfig.demoMode) {
      return {
        mode: 'demo',
        user: { id: 'demo-admin', displayName: 'Admin Sandbox', email: 'admin@aquaops.local', role: 'admin' },
        organization: demoSandbox.organization
      };
    }
    return { mode: 'api', user: null, organization: null };
  }
  try {
    const { user, organization } = await apiRequest('/api/auth/me');
    if (user.role !== 'admin') {
      adminToken = '';
      sessionStorage.removeItem(ADMIN_TOKEN_KEY);
      if (appConfig.demoMode) {
        return {
          mode: 'demo',
          user: { id: 'demo-admin', displayName: 'Admin Sandbox', email: 'admin@aquaops.local', role: 'admin' },
          organization: demoSandbox.organization,
          notice: 'Signed-in dispatcher session cannot access Admin Console; sign in with an administrator account.'
        };
      }
      return { mode: 'api', user: null, organization: null };
    }
    sessionStorage.setItem(ADMIN_TOKEN_KEY, adminToken);
    return { mode: 'api', user, organization };
  } catch {
    adminToken = '';
    sessionStorage.removeItem(ADMIN_TOKEN_KEY);
    return appConfig.demoMode
      ? { mode: 'demo', user: { id: 'demo-admin', displayName: 'Admin Sandbox', email: 'admin@aquaops.local', role: 'admin' }, organization: demoSandbox.organization }
      : { mode: 'api', user: null, organization: null };
  }
}

export async function signInAdmin(email, password) {
  const payload = await apiRequest('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password })
  });
  if (payload.user.role !== 'admin') {
    await fetch(`${appConfig.apiUrl}/api/auth/logout`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${payload.token}`,
        ...(localAccessKey ? { 'X-AquaOps-Local-Key': localAccessKey } : {})
      }
    }).catch(() => {});
    throw new Error('Administrator role is required for the Admin & GIS Console.');
  }
  adminToken = payload.token;
  sessionStorage.setItem(ADMIN_TOKEN_KEY, adminToken);
  return payload;
}

export async function createAdminOrganization(details) {
  const payload = await apiRequest('/api/onboarding/organizations', {
    method: 'POST',
    body: JSON.stringify(details)
  });
  adminToken = payload.token;
  sessionStorage.setItem(ADMIN_TOKEN_KEY, adminToken);
  return payload;
}

export async function signOutAdmin() {
  if (adminToken) {
    await apiRequest('/api/auth/logout', { method: 'POST' }).catch(() => {});
  }
  adminToken = '';
  sessionStorage.removeItem(ADMIN_TOKEN_KEY);
}

export async function changeAdminPassword(currentPassword, newPassword) {
  await apiRequest('/api/auth/change-password', {
    method: 'POST',
    body: JSON.stringify({ currentPassword, newPassword })
  });
}

// ---- System & Infrastructure ----

export async function getSystemOverview() {
  if (!adminToken) {
    const topo = buildDemoTopology();
    return {
      status: 'sandbox',
      storage: 'local-demo',
      journalMode: 'WAL (API)',
      schemaVersion: 21,
      nodeVersion: 'Browser Demo',
      uptimeSeconds: 0,
      databaseSizeBytes: 0,
      walSizeBytes: 0,
      organization: demoSandbox.organization,
      counts: {
        users: demoSandbox.users.length,
        activeSessions: 1,
        crews: demoSandbox.crews.length,
        serviceAccounts: demoSandbox.accounts.length,
        linkedServiceAccounts: demoSandbox.accounts.filter((a) => a.serviceNodeId).length,
        pressureZones: topo.zones.length,
        networkNodes: topo.nodes.length,
        networkPipes: topo.pipes.length,
        assets: 4,
        workOrders: 4,
        openWorkOrders: 3,
        outages: 2,
        auditEvents: demoSandbox.auditLogs.length
      }
    };
  }
  return apiRequest('/api/admin/system/overview');
}

export async function runIntegrityCheck() {
  if (!adminToken) return { ok: true, result: 'ok (demo sandbox)', checkedAt: new Date().toISOString() };
  return apiRequest('/api/admin/system/integrity-check', { method: 'POST' });
}

export async function purgeExpiredSessions() {
  if (!adminToken) return { removed: 0 };
  return apiRequest('/api/admin/system/purge-sessions', { method: 'POST' });
}

export async function listBackups() {
  if (!adminToken) return clone(demoSandbox.backups);
  return apiRequest('/api/admin/system/backups');
}

export async function createBackup() {
  if (!adminToken) {
    throw new Error('Sign in with a live administrator account to create a SQLite database backup.');
  }
  return apiRequest('/api/admin/system/backups', { method: 'POST' });
}

export async function downloadBackup(filename) {
  if (!adminToken) throw new Error('Sign in to download backups.');
  return apiBlob(`/api/admin/system/backups/${encodeURIComponent(filename)}`);
}

// ---- Organization & Deployment Settings ----

export async function getAdminWorkspaceSettings() {
  if (!adminToken) return null;
  return apiRequest('/api/workspace-settings');
}

export async function saveAdminWorkspaceSettings(settings) {
  if (!adminToken) return settings;
  return apiRequest('/api/admin/workspace-settings', {
    method: 'PUT',
    body: JSON.stringify(settings)
  });
}

export async function renameOrganization(name) {
  if (!adminToken) {
    demoSandbox.organization.name = name;
    addDemoAudit('organization', 'demo', 'renamed', { name });
    saveDemoSandbox();
    return clone(demoSandbox.organization);
  }
  return apiRequest('/api/admin/organization', {
    method: 'PATCH',
    body: JSON.stringify({ name })
  });
}

// ---- GIS Topology Studio ----

export async function getTopology() {
  if (!adminToken) return clone(buildDemoTopology());
  return apiRequest('/api/network/topology');
}

export async function saveZone(input, id = '') {
  if (!adminToken) {
    const now = new Date().toISOString();
    if (id) {
      const idx = demoSandbox.topology.zones.findIndex((z) => z.id === id);
      if (idx >= 0) demoSandbox.topology.zones[idx] = { ...demoSandbox.topology.zones[idx], ...input, updatedAt: now };
    } else {
      demoSandbox.topology.zones.push({ ...input, id: crypto.randomUUID(), createdAt: now, updatedAt: now });
    }
    addDemoAudit('pressure_zone', id || 'new', id ? 'updated' : 'created', { code: input.code });
    saveDemoSandbox();
    return input;
  }
  return apiRequest(id ? `/api/admin/network/zones/${encodeURIComponent(id)}` : '/api/admin/network/zones', {
    method: id ? 'PATCH' : 'POST',
    body: JSON.stringify(input)
  });
}

export async function deleteZone(id) {
  if (!adminToken) {
    demoSandbox.topology.zones = demoSandbox.topology.zones.filter((z) => z.id !== id);
    addDemoAudit('pressure_zone', id, 'deleted');
    saveDemoSandbox();
    return;
  }
  await apiRequest(`/api/admin/network/zones/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function saveNode(input, id = '') {
  if (!adminToken) {
    const now = new Date().toISOString();
    const record = {
      ...input,
      location: input.location || { lat: Number(input.latitude), lng: Number(input.longitude) },
      latitude: Number(input.location?.lat ?? input.latitude),
      longitude: Number(input.location?.lng ?? input.longitude),
      updatedAt: now
    };
    if (id) {
      const idx = demoSandbox.topology.nodes.findIndex((n) => n.id === id);
      if (idx >= 0) demoSandbox.topology.nodes[idx] = { ...demoSandbox.topology.nodes[idx], ...record };
    } else {
      demoSandbox.topology.nodes.push({ ...record, id: crypto.randomUUID(), createdAt: now });
    }
    addDemoAudit('network_node', id || 'new', id ? 'updated' : 'created', { code: input.code, type: input.type });
    saveDemoSandbox();
    return record;
  }
  return apiRequest(id ? `/api/admin/network/nodes/${encodeURIComponent(id)}` : '/api/admin/network/nodes', {
    method: id ? 'PATCH' : 'POST',
    body: JSON.stringify(input)
  });
}

export async function deleteNode(id) {
  if (!adminToken) {
    demoSandbox.topology.nodes = demoSandbox.topology.nodes.filter((n) => n.id !== id);
    demoSandbox.topology.pipes = demoSandbox.topology.pipes.filter((p) => p.startNodeId !== id && p.endNodeId !== id);
    addDemoAudit('network_node', id, 'deleted');
    saveDemoSandbox();
    return;
  }
  await apiRequest(`/api/admin/network/nodes/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function savePipe(input, id = '') {
  if (!adminToken) {
    const now = new Date().toISOString();
    const start = demoSandbox.topology.nodes.find((n) => n.id === input.startNodeId);
    const end = demoSandbox.topology.nodes.find((n) => n.id === input.endNodeId);
    const coordinates = input.coordinates?.length >= 2
      ? input.coordinates
      : (start && end ? [[start.location.lng, start.location.lat], [end.location.lng, end.location.lat]] : []);
    const record = {
      ...input,
      coordinates,
      lengthM: Number(input.lengthM) > 0 ? Number(input.lengthM) : polylineLengthMeters(coordinates),
      updatedAt: now
    };
    if (id) {
      const idx = demoSandbox.topology.pipes.findIndex((p) => p.id === id);
      if (idx >= 0) demoSandbox.topology.pipes[idx] = { ...demoSandbox.topology.pipes[idx], ...record };
    } else {
      demoSandbox.topology.pipes.push({ ...record, id: crypto.randomUUID(), createdAt: now });
    }
    addDemoAudit('network_pipe', id || 'new', id ? 'updated' : 'created', { code: input.code });
    saveDemoSandbox();
    return record;
  }
  return apiRequest(id ? `/api/admin/network/pipes/${encodeURIComponent(id)}` : '/api/admin/network/pipes', {
    method: id ? 'PATCH' : 'POST',
    body: JSON.stringify(input)
  });
}

export async function deletePipe(id) {
  if (!adminToken) {
    demoSandbox.topology.pipes = demoSandbox.topology.pipes.filter((p) => p.id !== id);
    addDemoAudit('network_pipe', id, 'deleted');
    saveDemoSandbox();
    return;
  }
  await apiRequest(`/api/admin/network/pipes/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function importTopology({ format, data, snapToleranceMeters = 15, replaceExisting = false, originLat, originLng }) {
  if (!adminToken) {
    const baseNodes = replaceExisting ? [] : demoSandbox.topology.nodes;
    let parsed;
    if (format === 'geojson') {
      const geojson = typeof data === 'string' ? JSON.parse(data) : data;
      parsed = parseGeoJsonImport(geojson, { existingNodes: baseNodes, snapToleranceMeters });
    } else if (format === 'epanet') {
      const [fallbackLat, fallbackLng] = defaultDemoCenter();
      parsed = parseEpanetInp(String(data || ''), {
        originLat: Number(originLat ?? fallbackLat),
        originLng: Number(originLng ?? fallbackLng)
      });
    } else if (format === 'csv_nodes') {
      parsed = parseCsvImport(String(data || ''), 'nodes');
    } else if (format === 'csv_pipes') {
      parsed = parseCsvImport(String(data || ''), 'pipes', { existingNodes: baseNodes });
    } else if (format === 'csv_accounts') {
      parsed = parseCsvImport(String(data || ''), 'service_accounts', { existingNodes: demoSandbox.topology.nodes });
    } else {
      throw new Error('Unsupported import format.');
    }
    if (replaceExisting && format !== 'csv_accounts') {
      demoSandbox.topology = { zones: [], nodes: [], pipes: [] };
    }
    const normalizedNodes = (parsed.nodes || []).map((n) => ({
      ...n,
      location: { lat: n.latitude, lng: n.longitude }
    }));
    demoSandbox.topology.zones.push(...(parsed.zones || []));
    demoSandbox.topology.nodes.push(...normalizedNodes);
    demoSandbox.topology.pipes.push(...(parsed.pipes || []));
    if (parsed.accounts?.length) {
      parsed.accounts.forEach((acc) => {
        const existingIdx = demoSandbox.accounts.findIndex((a) => a.accountNumber === acc.accountNumber);
        if (existingIdx >= 0) demoSandbox.accounts[existingIdx] = { ...demoSandbox.accounts[existingIdx], ...acc };
        else demoSandbox.accounts.push({ ...acc, id: crypto.randomUUID(), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
      });
    }
    addDemoAudit('network_topology', 'demo', 'imported', { format, nodes: normalizedNodes.length, pipes: (parsed.pipes || []).length });
    saveDemoSandbox();
    const topo = buildDemoTopology();
    return {
      importedZones: (parsed.zones || []).length,
      importedNodes: normalizedNodes.length,
      importedPipes: (parsed.pipes || []).length,
      importedAccounts: (parsed.accounts || []).length,
      warnings: parsed.warnings || [],
      validation: topo.validation
    };
  }
  return apiRequest('/api/admin/network/import', {
    method: 'POST',
    body: JSON.stringify({ format, data, snapToleranceMeters, replaceExisting, originLat, originLng })
  });
}

export async function generateStarterTopology({ centerLat, centerLng, cityName, replaceExisting = true }) {
  if (!adminToken) {
    demoSandbox.topology = generateStarterCityNetwork({ centerLat, centerLng, cityName });
    addDemoAudit('network_topology', 'demo', 'starter_generated', { cityName });
    saveDemoSandbox();
    return { topology: buildDemoTopology() };
  }
  return apiRequest('/api/admin/network/generate-starter', {
    method: 'POST',
    body: JSON.stringify({ centerLat, centerLng, cityName, replaceExisting })
  });
}

export async function autoLinkAccounts({ maxDistanceMeters = 350, relinkAll = false } = {}) {
  if (!adminToken) {
    const taps = demoSandbox.topology.nodes.filter((n) => n.type === 'service_tap');
    const pool = taps.length ? taps : demoSandbox.topology.nodes;
    let linked = 0;
    demoSandbox.accounts.forEach((acc) => {
      if (acc.serviceNodeId && !relinkAll) return;
      if (!acc.location) return;
      const match = findNearestNode(pool, acc.location.lat, acc.location.lng, { maxDistanceMeters });
      if (match) {
        acc.serviceNodeId = match.node.id;
        linked += 1;
      }
    });
    saveDemoSandbox();
    return { linked, unmatchedCount: demoSandbox.accounts.filter((a) => !a.serviceNodeId).length };
  }
  return apiRequest('/api/admin/network/auto-link-accounts', {
    method: 'POST',
    body: JSON.stringify({ maxDistanceMeters, relinkAll })
  });
}

export async function exportTopologyFile(format = 'geojson') {
  if (!adminToken) {
    const topo = buildDemoTopology();
    if (format === 'epanet') {
      const text = exportEpanetInp({ ...topo, title: `${appConfig.city.name} Water Network` });
      return { blob: new Blob([text], { type: 'text/plain;charset=utf-8' }), filename: 'aquaops-network.inp' };
    }
    return { blob: new Blob([JSON.stringify(exportGeoJson(topo), null, 2)], { type: 'application/geo+json' }), filename: 'aquaops-network.geojson' };
  }
  const endpoint = format === 'epanet' ? '/api/network/export/epanet' : '/api/network/export/geojson';
  const blob = await apiBlob(endpoint);
  return { blob, filename: format === 'epanet' ? 'aquaops-network.inp' : 'aquaops-network.geojson' };
}

// ---- Users, Crews, Service Accounts, Audit ----

export async function listUsers() {
  if (!adminToken) return clone(demoSandbox.users);
  return apiRequest('/api/admin/users');
}

export async function createUser(input) {
  if (!adminToken) throw new Error('Sign in with a live administrator account to provision users.');
  return apiRequest('/api/admin/users', { method: 'POST', body: JSON.stringify(input) });
}

export async function setUserStatus(userId, accountStatus) {
  if (!adminToken) throw new Error('Sign in with a live administrator account to update user access.');
  return apiRequest(`/api/admin/users/${encodeURIComponent(userId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ accountStatus })
  });
}

export async function resetUserPassword(userId) {
  if (!adminToken) throw new Error('Sign in with a live administrator account to reset passwords.');
  return apiRequest(`/api/admin/users/${encodeURIComponent(userId)}/reset-password`, { method: 'POST' });
}

export async function revokeUserSessions(userId) {
  if (!adminToken) throw new Error('Sign in with a live administrator account to revoke sessions.');
  return apiRequest(`/api/admin/users/${encodeURIComponent(userId)}/revoke-sessions`, { method: 'POST' });
}

export async function listCrews() {
  if (!adminToken) return clone(demoSandbox.crews);
  return apiRequest('/api/crews');
}

export async function saveCrew(input, id = '') {
  if (!adminToken) {
    const now = new Date().toISOString();
    if (id) {
      const idx = demoSandbox.crews.findIndex((c) => c.id === id);
      if (idx >= 0) demoSandbox.crews[idx] = { ...demoSandbox.crews[idx], ...input, updatedAt: now };
    } else {
      demoSandbox.crews.push({ ...input, id: crypto.randomUUID(), updatedAt: now });
    }
    saveDemoSandbox();
    return input;
  }
  return apiRequest(id ? `/api/admin/crews/${encodeURIComponent(id)}` : '/api/admin/crews', {
    method: id ? 'PATCH' : 'POST',
    body: JSON.stringify(input)
  });
}

export async function listServiceAccounts({ query = '', page = 1, pageSize = 25 } = {}) {
  if (!adminToken) {
    const q = query.trim().toLowerCase();
    const filtered = demoSandbox.accounts.filter((a) =>
      !q || `${a.accountNumber} ${a.customerName} ${a.serviceAddress} ${a.meterSerial || ''}`.toLowerCase().includes(q)
    );
    return { items: clone(filtered.slice((page - 1) * pageSize, page * pageSize)), total: filtered.length, page, pageSize };
  }
  const params = new URLSearchParams({ q: query, page: String(page), pageSize: String(pageSize) });
  return apiRequest(`/api/service-accounts?${params}`);
}

export async function saveServiceAccount(input, id = '') {
  if (!adminToken) {
    const now = new Date().toISOString();
    if (id) {
      const idx = demoSandbox.accounts.findIndex((a) => a.id === id);
      if (idx >= 0) demoSandbox.accounts[idx] = { ...demoSandbox.accounts[idx], ...input, updatedAt: now };
    } else {
      demoSandbox.accounts.unshift({ ...input, id: crypto.randomUUID(), createdAt: now, updatedAt: now });
    }
    saveDemoSandbox();
    return input;
  }
  return apiRequest(id ? `/api/admin/service-accounts/${encodeURIComponent(id)}` : '/api/admin/service-accounts', {
    method: id ? 'PATCH' : 'POST',
    body: JSON.stringify(input)
  });
}

export async function listAuditLogs(entityType = 'all') {
  if (!adminToken) {
    return clone(demoSandbox.auditLogs.filter((item) => entityType === 'all' || item.entityType === entityType));
  }
  const params = new URLSearchParams({ limit: '150' });
  if (entityType && entityType !== 'all') params.set('entityType', entityType);
  return apiRequest(`/api/admin/audit-logs?${params}`);
}
