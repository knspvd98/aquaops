import L from 'leaflet';
import { formatQuantity, formatStructuredAddress } from '../../server/lib/regional.mjs';
import { appConfig } from './config.js';
import { getLang } from './i18n.js';
import {
  downloadTopologyExport,
  getGisAddressesBbox,
  getGisDistricts,
  getGisFeatures,
  getGisStats,
  getNetworkTopology,
  getTerritories,
  queryPolygonAddresses,
  traceNetworkComplaints,
  traceNetworkIsolation,
  updateNetworkValveState
} from './data-store.js';
import { NODE_TYPE_LABELS, PIPE_MATERIAL_LABELS, VALVE_STATE_LABELS } from './topology-engine.js';
import { renderTopologyInspector } from './topology-panel.js';

export const gisWorkstationMarkup = `
  <div class="gis-shell gis-shell--topology" id="gis-shell">
    <aside class="panel gis-sidebar">
      <div class="gis-sidebar__section">
        <div class="gis-sidebar__head">
          <h3 data-i18n="gis.layers">GIS Layers</h3>
          <span class="mono" id="gis-catalog-badge">GIS</span>
        </div>
        <div class="gis-layer-tree">
          <label><input type="checkbox" data-gis-layer="topology" checked /><i class="line-key"></i><span>Water mains &amp; nodes (topology)</span></label>
          <label><input type="checkbox" data-gis-layer="pressureZones" checked /><i class="dot-key" style="background:#087E72"></i><span>Pressure zones &amp; DMAs</span></label>
          <label><input type="checkbox" data-gis-layer="buildings" checked /><i class="dot-key" style="background:#3B82F6"></i><span data-i18n="gis.layer.buildings">Address points / buildings</span></label>
          <label><input type="checkbox" data-gis-layer="boundaries" checked /><i class="dot-key" style="background:#6366F1"></i><span data-i18n="gis.layer.boundaries">Territory boundaries</span></label>
          <label><input type="checkbox" data-gis-layer="features" checked /><i class="dot-key" style="background:#0EA5E9"></i><span data-i18n="gis.layer.features">Imported network geometries</span></label>
          <label><input type="checkbox" data-gis-layer="workOrders" checked /><i class="dot-key dot-key--amber"></i><span data-i18n="gis.layer.workOrders">Work orders</span></label>
          <label><input type="checkbox" data-gis-layer="incidents" checked /><i class="dot-key dot-key--red"></i><span data-i18n="gis.layer.incidents">Incidents</span></label>
          <label><input type="checkbox" data-gis-layer="outages" checked /><i class="dot-key" style="background:#DC2626"></i><span data-i18n="gis.layer.outages">Outages</span></label>
          <label><input type="checkbox" data-gis-layer="assets" checked /><i class="dot-key dot-key--asset"></i><span data-i18n="gis.layer.assets">Infrastructure assets</span></label>
          <label><input type="checkbox" data-gis-layer="crews" checked /><i class="dot-key dot-key--staff"></i><span data-i18n="gis.layer.crews">Field crews (opt-in GPS)</span></label>
        </div>
      </div>

      <div class="gis-sidebar__section">
        <label for="gis-topology-style">Network style</label>
        <select id="gis-topology-style" style="width:100%">
          <option value="class">Pipe class (trunk / distribution)</option>
          <option value="diameter">Diameter (DN mm)</option>
          <option value="material">Pipe material</option>
          <option value="risk">Break risk score (0–100)</option>
          <option value="zone">Pressure zones &amp; static bar</option>
        </select>
      </div>

      <details class="gis-sidebar__section">
        <summary data-i18n="staff.mapViews">Territories and saved views</summary>
        <div class="gis-saved-views" id="gis-saved-views"></div>
      </details>

      <div class="gis-sidebar__section">
        <label for="gis-district-select" data-i18n="staff.district">Service district</label>
        <select id="gis-district-select" style="width:100%">
          <option value="">All service districts</option>
        </select>
      </div>

      <footer class="gis-attribution" id="gis-attribution">
        © OpenStreetMap contributors
      </footer>
    </aside>

    <div class="gis-canvas-wrap">
      <div class="gis-map-bar">
        <strong id="gis-status-line">Operational GIS · Ready</strong>
        <span class="mono" id="gis-cursor-coords">0.00000, 0.00000</span>
      </div>
      <div class="gis-toolstrip">
        <div class="gis-tools" role="group" aria-label="Map tools" data-i18n-aria-label="staff.spatialTools">
          <button type="button" class="button button--secondary button--sm" id="gis-tool-complaints">Analyze complaints</button>
          <button type="button" class="button button--secondary button--sm" id="gis-tool-polygon" data-i18n="gis.tool.polygon">Draw shutoff polygon</button>
          <button type="button" class="button button--secondary button--sm" id="gis-tool-measure" data-i18n="gis.tool.measure">Measure distance</button>
          <button type="button" class="button button--ghost button--sm" id="gis-tool-clear" data-i18n="gis.tool.clear">Clear sketch</button>
        </div>
        <div class="gis-tool-output" id="gis-tool-output">Click any pipe or valve for isolation tracing, or draw a shutoff polygon.</div>
        <div class="gis-selection-actions" id="gis-selection-actions" hidden>
          <button type="button" class="button button--primary button--sm" id="gis-create-outage-from-poly" data-i18n="gis.tool.createOutage">Create outage from selection</button>
        </div>
      </div>

      <div class="gis-map" id="gis-workstation-map"></div>
    </div>

    <aside class="panel topology-inspector" id="gis-topology-inspector" aria-live="polite"></aside>
  </div>
`;

const MATERIAL_COLORS = {
  cast_iron: '#9f3a38',
  asbestos_cement: '#b95f18',
  steel: '#3e5c76',
  concrete: '#6e7681',
  ductile_iron: '#087e72',
  hdpe: '#1e78c8',
  pvc: '#2d8a4e',
  copper: '#b46f2c',
  unknown: '#7d8a85'
};

const RISK_COLORS = {
  low: '#2e7d4b',
  moderate: '#c28518',
  high: '#d45a1e',
  critical: '#b32828'
};

const NODE_SYMBOL = {
  source: { label: 'W', color: '#0c4a6e', radius: 9 },
  reservoir: { label: 'R', color: '#1d4ed8', radius: 8 },
  pump_station: { label: 'P', color: '#6d28d9', radius: 8 },
  valve: { label: 'V', color: '#087e72', radius: 7 },
  hydrant: { label: 'H', color: '#b91c1c', radius: 6 },
  chamber: { label: 'C', color: '#475569', radius: 6 },
  meter_pit: { label: 'M', color: '#0f766e', radius: 6 },
  pressure_regulator: { label: 'PR', color: '#9a3412', radius: 7 },
  service_tap: { label: 'T', color: '#334155', radius: 5 },
  junction: { label: '', color: '#64748b', radius: 4 }
};

function haversineMeters(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b[0] - a[0]) * rad;
  const dLng = (b[1] - a[1]) * rad;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLng / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(Math.min(1, s)));
}

function formatDistance(meters) {
  return formatQuantity(meters, 'distance', appConfig.measurementSystem, getLang());
}

function esc(str) {
  const s = document.createElement('span');
  s.textContent = String(str ?? '');
  return s.innerHTML;
}

function pipeStyle(pipe, styleMode, zonesMap, isSelected) {
  let color = '#087e72';
  let weight = pipe.pipeClass === 'transmission' ? 5 : pipe.pipeClass === 'service_line' ? 2 : 3.2;
  let dashArray = null;

  if (styleMode === 'diameter') {
    if (pipe.diameterMm >= 350) { color = '#0f3d5e'; weight = 6; }
    else if (pipe.diameterMm >= 250) { color = '#0e6380'; weight = 4.6; }
    else if (pipe.diameterMm >= 150) { color = '#1a8b8c'; weight = 3.4; }
    else { color = '#61a5b8'; weight = 2.2; }
  } else if (styleMode === 'material') {
    color = MATERIAL_COLORS[pipe.material] || MATERIAL_COLORS.unknown;
  } else if (styleMode === 'risk') {
    const level = pipe.risk?.level || 'low';
    color = RISK_COLORS[level] || RISK_COLORS.low;
    if (level === 'critical') weight = Math.max(weight, 4.8);
  } else if (styleMode === 'zone') {
    color = zonesMap.get(pipe.pressureZoneId)?.color || '#5e6d68';
  } else {
    if (pipe.pipeClass === 'transmission') color = '#0c4a6e';
    else if (pipe.pipeClass === 'service_line') color = '#64748b';
    else color = '#087e72';
  }

  if (pipe.status === 'leaking') { color = '#c53030'; dashArray = '6 4'; }
  else if (pipe.status === 'isolated') { color = '#8a5a19'; dashArray = '4 5'; }
  else if (pipe.status === 'abandoned') { color = '#9ca3af'; dashArray = '2 6'; }
  if (isSelected) weight += 2.5;
  return { color, weight, opacity: pipe.status === 'abandoned' ? 0.5 : 0.9, dashArray, lineCap: 'round', lineJoin: 'round' };
}

function topologyNodeIcon(node, { highlighted = '', showPressure = false } = {}) {
  const base = NODE_SYMBOL[node.type] || NODE_SYMBOL.junction;
  let color = base.color;
  let stateClass = `topo-node--${node.type}`;
  if (node.type === 'valve') {
    if (node.valveState === 'closed' || node.status === 'closed') { color = '#b91c1c'; stateClass += ' topo-node--closed'; }
    else if (node.valveState === 'inoperable' || node.status === 'faulty') { color = '#9a3412'; stateClass += ' topo-node--faulty'; }
    else if (node.valveState === 'throttled') { color = '#b45309'; }
  }
  if (highlighted === 'close') { color = '#d97706'; stateClass += ' topo-node--trace-close'; }
  else if (highlighted === 'bypass') { color = '#7c2d12'; stateClass += ' topo-node--trace-bypass'; }
  else if (highlighted === 'suspect') { color = '#dc2626'; stateClass += ' topo-node--trace-suspect'; }
  else if (highlighted === 'selected') { stateClass += ' topo-node--selected'; }

  let badge = '';
  if (showPressure && node.estimatedPressure && Number.isFinite(node.estimatedPressure.pressureBar)) {
    const pStatus = node.estimatedPressure.status || 'normal';
    badge = `<em class="topo-pressure-badge topo-pressure-badge--${pStatus}">${node.estimatedPressure.pressureBar.toFixed(1)} bar</em>`;
  }
  const size = highlighted === 'close' || highlighted === 'suspect' ? 24 : (base.radius * 2 + 4);
  return L.divIcon({
    className: `topo-node ${stateClass}`,
    html: `<span class="topo-node__dot" style="--node-color:${color}">${base.label}</span>${badge}`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2]
  });
}

export function mountGisWorkstation(section, { onToast, onCreateOutageFromSelection, onOpenWorkOrder }) {
  const mapEl = section.querySelector('#gis-workstation-map');
  const statusLine = section.querySelector('#gis-status-line');
  const cursorCoords = section.querySelector('#gis-cursor-coords');
  const catalogBadge = section.querySelector('#gis-catalog-badge');
  const toolOutput = section.querySelector('#gis-tool-output');
  const selActions = section.querySelector('#gis-selection-actions');
  const complaintsBtn = section.querySelector('#gis-tool-complaints');
  const polyBtn = section.querySelector('#gis-tool-polygon');
  const measureBtn = section.querySelector('#gis-tool-measure');
  const clearBtn = section.querySelector('#gis-tool-clear');
  const createOutageBtn = section.querySelector('#gis-create-outage-from-poly');
  const districtSelect = section.querySelector('#gis-district-select');
  const styleSelect = section.querySelector('#gis-topology-style');
  const inspectorEl = section.querySelector('#gis-topology-inspector');
  const savedViewsEl = section.querySelector('#gis-saved-views');
  const attributionEl = section.querySelector('#gis-attribution');

  let map = null;
  let tileLayer = null;
  let currentTileUrl = '';
  let layers = {};
  let mode = 'browse';
  let sketchPoints = [];
  let sketchLayer = null;
  let selectedBuildings = [];
  let latestWorkspace = { workOrders: [], incidents: [], outages: [], assets: [], locations: [] };
  let topologyData = { zones: [], nodes: [], pipes: [], summary: {}, validation: { valid: true, issues: [] } };
  let topologyStyleMode = 'class';
  let selectedFeature = null;
  let isolationTrace = null;
  let simulatedStuckValveIds = [];
  let complaintTrace = null;

  const visible = {
    topology: true, pressureZones: true, buildings: true, boundaries: true,
    features: true, workOrders: true, incidents: true, outages: true, assets: true, crews: true
  };

  function renderSavedViewChips(territories = []) {
    const chips = [];
    const seen = new Set();
    const pushChip = (label, center, zoom) => {
      if (!label || !Array.isArray(center) || center.length !== 2) return;
      const key = `${label}:${center[0].toFixed(3)},${center[1].toFixed(3)}`;
      if (seen.has(key)) return;
      seen.add(key);
      chips.push({ label, center, zoom: zoom || 13 });
    };

    pushChip(appConfig.city.name || 'Service Area', appConfig.city.center, appConfig.city.zoom);
    for (const v of appConfig.map.savedViews || []) pushChip(v.label, v.center, v.zoom);
    for (const t of territories || []) {
      if (Array.isArray(t.center)) pushChip(t.name, t.center, t.zoom || 14);
    }

    savedViewsEl.innerHTML = chips.map((c) => `
      <button type="button" class="gis-view-chip" data-center="${c.center[0]},${c.center[1]}" data-zoom="${c.zoom}">${esc(c.label)}</button>
    `).join('');
    savedViewsEl.querySelectorAll('.gis-view-chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        ensureMap();
        const [lat, lng] = btn.dataset.center.split(',').map(Number);
        map.setView([lat, lng], Number(btn.dataset.zoom || 13));
      });
    });
  }

  function renderTopology() {
    if (!map || !layers.topologyPipes) return;
    layers.pressureZones.clearLayers();
    layers.topologyPipes.clearLayers();
    layers.topologyNodes.clearLayers();
    layers.traceOverlay.clearLayers();

    const zones = topologyData.zones || [];
    const nodes = topologyData.nodes || [];
    const pipes = topologyData.pipes || [];
    const zonesMap = new Map(zones.map((z) => [z.id, z]));
    const nodesMap = new Map(nodes.map((n) => [n.id, n]));

    if (visible.pressureZones) {
      zones.forEach((zone) => {
        if (!Array.isArray(zone.polygon) || zone.polygon.length < 3) return;
        const color = zone.color || '#087e72';
        L.polygon(zone.polygon.map(([lng, lat]) => [lat, lng]), {
          color, weight: 1.5, dashArray: zone.zoneType === 'dma' ? '6 4' : null,
          fillColor: color, fillOpacity: topologyStyleMode === 'zone' ? 0.16 : 0.06
        })
          .bindTooltip(`<strong>${esc(zone.code)}</strong> · ${esc(zone.name)}${Number.isFinite(zone.nominalPressureBar) ? ` (${zone.nominalPressureBar} bar)` : ''}`, { sticky: true })
          .addTo(layers.pressureZones);
      });
    }

    if (visible.topology) {
      pipes.forEach((pipe) => {
        const rawCoords = Array.isArray(pipe.coordinates) && pipe.coordinates.length >= 2
          ? pipe.coordinates
          : (() => {
              const s = nodesMap.get(pipe.startNodeId)?.location;
              const e = nodesMap.get(pipe.endNodeId)?.location;
              return s && e ? [[s.lng, s.lat], [e.lng, e.lat]] : [];
            })();
        if (rawCoords.length < 2) return;
        const isSelected = selectedFeature?.kind === 'pipe' && selectedFeature.id === pipe.id;
        const line = L.polyline(rawCoords.map(([lng, lat]) => [lat, lng]), pipeStyle(pipe, topologyStyleMode, zonesMap, isSelected));
        line.bindTooltip(
          `<strong>${esc(pipe.code)}</strong> · DN${pipe.diameterMm} ${esc(PIPE_MATERIAL_LABELS[pipe.material] || pipe.material)}` +
          `${pipe.risk ? `<br>Risk: ${pipe.risk.score}/100 (${pipe.risk.level})` : ''}`,
          { sticky: true }
        );
        line.on('click', (event) => {
          if (mode !== 'browse') return;
          L.DomEvent.stopPropagation(event);
          selectedFeature = { kind: 'pipe', id: pipe.id, item: pipe };
          isolationTrace = null;
          complaintTrace = null;
          simulatedStuckValveIds = [];
          renderTopologyAndInspector();
        });
        line.addTo(layers.topologyPipes);
      });

      const closeValveSet = new Set((isolationTrace?.valvesToClose || []).map((v) => v.id));
      const bypassValveSet = new Set((isolationTrace?.bypassedValves || []).map((v) => v.id));
      const suspectNodeSet = new Set((complaintTrace?.suspects || []).filter((s) => s.kind === 'node').slice(0, 2).map((s) => s.id));
      const suspectPipeSet = new Set((complaintTrace?.suspects || []).filter((s) => s.kind === 'pipe').slice(0, 2).map((s) => s.id));

      if (isolationTrace) {
        const isolatedSet = new Set(isolationTrace.isolatedPipeIds || []);
        const drySet = new Set(isolationTrace.downstreamDryPipeIds || []);
        pipes.forEach((pipe) => {
          if (!isolatedSet.has(pipe.id) && !drySet.has(pipe.id)) return;
          const latLngs = (pipe.coordinates || []).map(([lng, lat]) => [lat, lng]);
          if (latLngs.length < 2) return;
          const isTarget = pipe.id === isolationTrace.targetPipeId;
          const isIsolated = isolatedSet.has(pipe.id);
          L.polyline(latLngs, {
            color: isTarget ? '#dc2626' : isIsolated ? '#ea580c' : '#b91c1c',
            weight: isTarget ? 7.5 : 5.5,
            opacity: 0.95,
            dashArray: isTarget ? null : (isIsolated ? '8 5' : '3 6')
          }).addTo(layers.traceOverlay);
        });
      } else if (complaintTrace?.suspects?.length) {
        pipes.forEach((pipe) => {
          if (!suspectPipeSet.has(pipe.id)) return;
          const latLngs = (pipe.coordinates || []).map(([lng, lat]) => [lat, lng]);
          if (latLngs.length < 2) return;
          L.polyline(latLngs, { color: '#dc2626', weight: 7, opacity: 0.92, dashArray: '10 5' }).addTo(layers.traceOverlay);
        });
      }

      const showPressure = topologyStyleMode === 'zone';
      nodes.forEach((node) => {
        if (!node.location) return;
        let highlighted = '';
        if (closeValveSet.has(node.id)) highlighted = 'close';
        else if (bypassValveSet.has(node.id)) highlighted = 'bypass';
        else if (suspectNodeSet.has(node.id)) highlighted = 'suspect';
        else if (selectedFeature?.kind === 'node' && selectedFeature.id === node.id) highlighted = 'selected';

        const marker = L.marker([node.location.lat, node.location.lng], {
          icon: topologyNodeIcon(node, { highlighted, showPressure }),
          zIndexOffset: highlighted ? 600 : (node.type === 'valve' || node.type === 'source' ? 200 : 50)
        });
        const extra = [
          node.valveState ? `State: ${VALVE_STATE_LABELS[node.valveState] || node.valveState}` : '',
          Number.isFinite(node.elevationM) ? `Elev: ${node.elevationM} m` : '',
          node.estimatedPressure && Number.isFinite(node.estimatedPressure.pressureBar) ? `${node.estimatedPressure.pressureBar} bar` : ''
        ].filter(Boolean).join(' · ');
        marker.bindTooltip(`<strong>${esc(node.code)}</strong> · ${esc(node.name)}<br>${esc(NODE_TYPE_LABELS[node.type] || node.type)}${extra ? `<br>${esc(extra)}` : ''}`, { direction: 'top', offset: [0, -8] });
        marker.on('click', (event) => {
          if (mode !== 'browse') return;
          L.DomEvent.stopPropagation(event);
          selectedFeature = { kind: 'node', id: node.id, item: node };
          isolationTrace = null;
          complaintTrace = null;
          simulatedStuckValveIds = [];
          renderTopologyAndInspector();
        });
        marker.addTo(layers.topologyNodes);
      });
    }
  }

  async function runIsolationTrace({ pipeId = '', nodeId = '' }) {
    try {
      complaintTrace = null;
      isolationTrace = await traceNetworkIsolation({ pipeId, nodeId, inoperableValveIds: simulatedStuckValveIds });
      renderTopologyAndInspector();
      onToast?.(`Isolation traced: ${isolationTrace.valvesToClose.length} valve(s), ${isolationTrace.accountBreakdown?.total || 0} account(s).`);
    } catch (err) {
      onToast?.(err.message, true);
    }
  }

  async function runComplaintTrace() {
    try {
      isolationTrace = null;
      simulatedStuckValveIds = [];
      complaintTrace = await traceNetworkComplaints();
      renderTopologyAndInspector();
      if (complaintTrace.suspects?.length) {
        const top = complaintTrace.suspects[0];
        if (top.location && map) map.setView([top.location.lat, top.location.lng], Math.max(map.getZoom(), 15));
        onToast?.(`Top suspect: ${top.code} (${top.confidence}% match).`);
      } else {
        onToast?.('No open supply complaints matched the current topology.');
      }
    } catch (err) {
      onToast?.(err.message, true);
    }
  }

  function renderTopologyAndInspector() {
    renderTopology();
    renderTopologyInspector(inspectorEl, {
      topology: topologyData,
      styleMode: topologyStyleMode,
      selection: selectedFeature,
      isolationTrace,
      simulatedStuckValveIds,
      complaintTrace,
      onSelectFeature: (selection) => {
        selectedFeature = selection ? { kind: selection.kind, id: selection.item.id, item: selection.item } : null;
        if (selection) {
          isolationTrace = null;
          complaintTrace = null;
          simulatedStuckValveIds = [];
        }
        renderTopologyAndInspector();
      },
      onTraceIsolation: runIsolationTrace,
      onToggleStuckValve: async (valveId) => {
        if (!isolationTrace) return;
        if (valveId === null) simulatedStuckValveIds = [];
        else if (simulatedStuckValveIds.includes(valveId)) simulatedStuckValveIds = simulatedStuckValveIds.filter((id) => id !== valveId);
        else simulatedStuckValveIds = [...simulatedStuckValveIds, valveId];
        await runIsolationTrace({ pipeId: isolationTrace.targetPipeId, nodeId: isolationTrace.targetNodeId });
      },
      onCreateOutageFromTrace: (trace) => {
        const addresses = (trace.affectedAccounts || []).map((a) => ({ address: a.serviceAddress, district: a.district || '' }));
        const districts = [...new Set(addresses.map((a) => a.district).filter(Boolean))];
        const targetPipe = (topologyData.pipes || []).find((p) => p.id === trace.targetPipeId);
        const center = targetPipe?.coordinates?.length
          ? {
              lat: targetPipe.coordinates[Math.floor(targetPipe.coordinates.length / 2)][1],
              lng: targetPipe.coordinates[Math.floor(targetPipe.coordinates.length / 2)][0]
            }
          : trace.valvesToClose?.[0]?.location || null;
        const valveCodes = (trace.valvesToClose || []).map((v) => v.code).join(', ');
        onCreateOutageFromSelection?.({
          title: targetPipe ? `Emergency isolation · ${targetPipe.code} (DN${targetPipe.diameterMm})` : 'Emergency valve isolation',
          reason: valveCodes ? `Shutoff valves: ${valveCodes}. Dry mains: ${Math.round((trace.totalAffectedLengthMeters || 0) / 100) / 10} km.` : '',
          impactedCustomers: trace.accountBreakdown?.total || addresses.length,
          addresses,
          districts,
          center,
          affectedPipeIds: trace.affectedPipeIds || [],
          closedValveIds: (trace.valvesToClose || []).map((v) => v.id),
          affectedAccountIds: (trace.affectedAccounts || []).map((a) => a.id)
        });
      },
      onClearTrace: () => {
        isolationTrace = null;
        complaintTrace = null;
        simulatedStuckValveIds = [];
        renderTopologyAndInspector();
      },
      onValveStateChange: async (nodeId, valveState) => {
        try {
          await updateNetworkValveState(nodeId, valveState);
          await loadTopology();
          onToast?.(`Valve state updated to ${valveState}.`);
        } catch (err) {
          onToast?.(err.message, true);
        }
      },
      onFocusLocation: (lat, lng, zoom = 15) => {
        if (map && Number.isFinite(lat) && Number.isFinite(lng)) {
          map.setView([lat, lng], Math.max(map.getZoom(), zoom));
        }
      },
      onAnalyzeComplaints: runComplaintTrace,
      onExport: async (format) => {
        try {
          const { blob, filename } = await downloadTopologyExport(format);
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = filename;
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 10_000);
          onToast?.(`Exported ${filename}.`);
        } catch (err) {
          onToast?.(err.message, true);
        }
      }
    });
  }

  async function loadTopology() {
    try {
      topologyData = await getNetworkTopology();
      renderTopologyAndInspector();
    } catch {
      renderTopologyAndInspector();
    }
  }

  function ensureMap() {
    const tileUrl = appConfig.map.tileUrl || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
    const tileAttr = appConfig.map.tileAttribution || '© OpenStreetMap contributors';
    attributionEl.textContent = tileAttr;
    cursorCoords.textContent = `${Number(appConfig.city.center[0] || 0).toFixed(5)}, ${Number(appConfig.city.center[1] || 0).toFixed(5)}`;

    if (map) {
      if (currentTileUrl !== tileUrl) {
        if (tileLayer) map.removeLayer(tileLayer);
        tileLayer = L.tileLayer(tileUrl, { attribution: tileAttr, maxZoom: 19 }).addTo(map);
        currentTileUrl = tileUrl;
      }
      map.invalidateSize();
      return;
    }

    map = L.map(mapEl, { zoomControl: true, preferCanvas: true }).setView(appConfig.city.center, appConfig.city.zoom);
    tileLayer = L.tileLayer(tileUrl, { attribution: tileAttr, maxZoom: 19 }).addTo(map);
    currentTileUrl = tileUrl;

    layers = {
      pressureZones: L.layerGroup().addTo(map),
      boundaries: L.layerGroup().addTo(map),
      features: L.layerGroup().addTo(map),
      topologyPipes: L.layerGroup().addTo(map),
      traceOverlay: L.layerGroup().addTo(map),
      buildings: L.layerGroup().addTo(map),
      topologyNodes: L.layerGroup().addTo(map),
      workOrders: L.layerGroup().addTo(map),
      incidents: L.layerGroup().addTo(map),
      outages: L.layerGroup().addTo(map),
      assets: L.layerGroup().addTo(map),
      crews: L.layerGroup().addTo(map),
      sketch: L.layerGroup().addTo(map)
    };
    sketchLayer = layers.sketch;

    map.on('mousemove', (e) => {
      cursorCoords.textContent = `${e.latlng.lat.toFixed(5)}, ${e.latlng.lng.toFixed(5)}`;
    });

    map.on('moveend', () => {
      if (visible.buildings) loadBuildingsInViewport();
      if (visible.boundaries || visible.features) loadImportedFeaturesInViewport();
    });

    map.on('click', (e) => {
      if (mode === 'polygon' || mode === 'measure') {
        sketchPoints.push([e.latlng.lat, e.latlng.lng]);
        renderSketch();
      }
    });

    map.on('dblclick', (e) => {
      if (mode === 'polygon' && sketchPoints.length >= 3) {
        L.DomEvent.stop(e);
        finishPolygonQuery();
      }
    });

    loadStatsAndDistricts();
    loadBuildingsInViewport();
    loadImportedFeaturesInViewport();
    loadTopology();
    renderOperationalLayers();
  }

  async function loadStatsAndDistricts() {
    const ru = getLang() === 'ru';
    try {
      const [stats, districts, territories] = await Promise.all([
        getGisStats(),
        getGisDistricts(),
        getTerritories().catch(() => [])
      ]);
      renderSavedViewChips(territories);
      if (stats) {
        catalogBadge.textContent = `${stats.addressCount.toLocaleString()} addr · ${stats.districtCount} dist${stats.featureCount ? ` · ${stats.featureCount} geom` : ''}`;
      }
      if (Array.isArray(districts) && districts.length) {
        districtSelect.innerHTML = `<option value="">${esc(ru ? `Все районы (${districts.length})` : `All service districts (${districts.length})`)}</option>` +
          districts.map((d) => `<option value="${esc(d.district)}" data-lat="${d.center?.lat || ''}" data-lng="${d.center?.lng || ''}">${esc(d.district)} (${d.addressCount})</option>`).join('');
      } else {
        districtSelect.innerHTML = `<option value="">${esc(ru ? 'Все районы обслуживания' : 'All service districts')}</option>`;
      }
    } catch {
      renderSavedViewChips([]);
    }
  }

  async function loadImportedFeaturesInViewport() {
    if (!map) return;
    layers.boundaries.clearLayers();
    layers.features.clearLayers();
    if (!visible.boundaries && !visible.features) return;
    const b = map.getBounds();
    const bbox = `${b.getSouth().toFixed(5)},${b.getWest().toFixed(5)},${b.getNorth().toFixed(5)},${b.getEast().toFixed(5)}`;
    try {
      const feats = await getGisFeatures({ bbox, limit: 250 });
      for (const feat of feats || []) {
        if (!feat.geometry) continue;
        const isBoundary = feat.layerType === 'boundary';
        if (isBoundary && !visible.boundaries) continue;
        if (!isBoundary && !visible.features) continue;
        const style = isBoundary
          ? { color: '#4F46E5', weight: 2, dashArray: '6 4', fillColor: '#6366F1', fillOpacity: 0.08 }
          : feat.layerType === 'sewer_line'
            ? { color: '#92400E', weight: 3, opacity: 0.85 }
            : { color: '#0284C7', weight: 3, opacity: 0.9 };
        L.geoJSON(feat.geometry, {
          style: () => style,
          pointToLayer: (_f, latlng) => L.circleMarker(latlng, {
            radius: 6, color: '#0369A1', fillColor: '#38BDF8', fillOpacity: 0.9, weight: 2
          })
        }).bindPopup(`<strong>${esc(feat.name)}</strong><br/><small>${esc(feat.layerType)} · ${esc(feat.geometryType)}</small>`)
          .addTo(isBoundary ? layers.boundaries : layers.features);
      }
    } catch { /* ignore */ }
  }

  async function loadBuildingsInViewport() {
    if (!map || !visible.buildings) return;
    const b = map.getBounds();
    const bbox = `${b.getSouth().toFixed(5)},${b.getWest().toFixed(5)},${b.getNorth().toFixed(5)},${b.getEast().toFixed(5)}`;
    try {
      const rows = await getGisAddressesBbox(bbox, districtSelect.value);
      layers.buildings.clearLayers();
      for (const row of rows) {
        L.circleMarker([row.lat, row.lng], {
          radius: map.getZoom() >= 15 ? 4.5 : 3,
          color: '#1D4ED8',
          fillColor: '#60A5FA',
          fillOpacity: 0.7,
          weight: 1
        }).bindPopup(`
          <strong>${esc(formatStructuredAddress(row, appConfig.addressFormat))}</strong><br/>
          <small>${esc(row.district || appConfig.city.name || 'Service area')} · ${esc(row.coordinateQuality || 'verified')}</small><br/>
          <small>${esc(row.source || 'Organization GIS catalog')}</small>
        `).addTo(layers.buildings);
      }
      const ru = getLang() === 'ru';
      const pipeInfo = topologyData.pipes?.length ? ` · ${topologyData.pipes.length} pipes` : '';
      statusLine.textContent = ru
        ? `${appConfig.city.name || 'ГИС'} · Адресов: ${rows.length}${pipeInfo}`
        : `${appConfig.city.name || 'Operational GIS'} · ${rows.length} addresses in view${pipeInfo}`;
    } catch { /* ignore */ }
  }

  function renderOperationalLayers() {
    if (!map) return;
    layers.workOrders.clearLayers();
    layers.incidents.clearLayers();
    layers.outages.clearLayers();
    layers.assets.clearLayers();
    layers.crews.clearLayers();

    if (visible.workOrders) {
      for (const wo of latestWorkspace.workOrders || []) {
        if (!wo.location || ['closed'].includes(wo.status)) continue;
        const color = wo.priority === 'critical' ? '#B42318' : wo.priority === 'high' ? '#D97706' : '#0284C7';
        const m = L.circleMarker([wo.location.lat, wo.location.lng], {
          radius: 7, color: '#FFFFFF', weight: 2, fillColor: color, fillOpacity: 0.95
        }).bindPopup(`<strong>${esc(wo.reference)}</strong> · ${esc(wo.category)}<br/>${esc(wo.address)}<br/><small>${esc(wo.status)} · ${esc(wo.workType || 'emergency')}</small>`);
        m.on('dblclick', () => onOpenWorkOrder?.(wo.id));
        m.addTo(layers.workOrders);
      }
    }

    if (visible.incidents) {
      for (const inc of latestWorkspace.incidents || []) {
        if (!inc.location || ['closed', 'cancelled'].includes(inc.status)) continue;
        L.circle([inc.location.lat, inc.location.lng], {
          radius: 160, color: '#B42318', fillColor: '#EF4444', fillOpacity: 0.16, weight: 2, dashArray: '5 4'
        }).bindPopup(`<strong>Incident ${esc(inc.reference)}</strong><br/>${esc(inc.title)}`).addTo(layers.incidents);
      }
    }

    if (visible.outages) {
      for (const out of latestWorkspace.outages || []) {
        if (['resolved', 'cancelled'].includes(out.status)) continue;
        if (Array.isArray(out.polygon) && out.polygon.length >= 3) {
          L.polygon(out.polygon, { color: '#DC2626', fillColor: '#F87171', fillOpacity: 0.24, weight: 2 })
            .bindPopup(`<strong>${esc(out.title)}</strong><br/>${esc(out.address)} · ${out.impactedCustomers} customers`)
            .addTo(layers.outages);
        } else if (out.location) {
          L.circle([out.location.lat, out.location.lng], {
            radius: 120, color: '#DC2626', fillColor: '#DC2626', fillOpacity: 0.22, weight: 2
          }).bindPopup(`<strong>${esc(out.title)}</strong><br/>${esc(out.address)} · ${out.impactedCustomers} customers`).addTo(layers.outages);
        }
      }
    }

    if (visible.assets) {
      for (const a of latestWorkspace.assets || []) {
        if (!a.location) continue;
        L.circleMarker([a.location.lat, a.location.lng], {
          radius: 6, color: '#0F766E', fillColor: '#14B8A6', fillOpacity: 0.9, weight: 1.5
        }).bindPopup(`<strong>${esc(a.code)}</strong> (${esc(a.type)})<br/>${esc(a.name)}<br/><small>Condition: ${esc(a.condition)} · ${esc(a.address)}</small>`).addTo(layers.assets);
      }
    }

    if (visible.crews) {
      for (const loc of latestWorkspace.locations || []) {
        if (!loc.location) continue;
        L.circleMarker([loc.location.lat, loc.location.lng], {
          radius: 7, color: '#1E3A8A', fillColor: '#3B82F6', fillOpacity: 0.95, weight: 2
        }).bindPopup(`<strong>${esc(loc.crewName || loc.displayName)}</strong><br/><small>Opt-in field GPS · ${esc(loc.crewStatus || '')}</small>`).addTo(layers.crews);
      }
    }
  }

  function renderSketch() {
    if (!sketchLayer) return;
    sketchLayer.clearLayers();
    sketchPoints.forEach((pt) => {
      L.circleMarker(pt, { radius: 5, color: '#0E7490', fillColor: '#22D3EE', fillOpacity: 1, weight: 2 }).addTo(sketchLayer);
    });
    if (mode === 'measure' && sketchPoints.length >= 2) {
      L.polyline(sketchPoints, { color: '#0E7490', weight: 2.5, dashArray: '6 5' }).addTo(sketchLayer);
      let total = 0;
      for (let i = 1; i < sketchPoints.length; i += 1) total += haversineMeters(sketchPoints[i - 1], sketchPoints[i]);
      toolOutput.textContent = `Measured length: ${formatDistance(total)} (${sketchPoints.length} vertices)`;
    } else if (mode === 'polygon' && sketchPoints.length >= 2) {
      const shape = sketchPoints.length >= 3
        ? L.polygon(sketchPoints, { color: '#B42318', fillColor: '#F87171', fillOpacity: 0.22, weight: 2 })
        : L.polyline(sketchPoints, { color: '#B42318', weight: 2 });
      shape.addTo(sketchLayer);
      toolOutput.innerHTML = sketchPoints.length >= 3
        ? `Polygon has ${sketchPoints.length} points. <button type="button" class="text-button" id="gis-run-poly-now">Select addresses inside →</button>`
        : `Click ${3 - sketchPoints.length} more point(s) to close polygon.`;
      toolOutput.querySelector('#gis-run-poly-now')?.addEventListener('click', finishPolygonQuery);
    }
  }

  async function finishPolygonQuery() {
    if (sketchPoints.length < 3) return;
    try {
      const result = await queryPolygonAddresses(sketchPoints);
      selectedBuildings = result.addresses || [];
      mode = 'browse';
      polyBtn.classList.remove('is-active');
      selectedBuildings.forEach((b) => {
        L.circleMarker([b.lat, b.lng], { radius: 6, color: '#991B1B', fillColor: '#FDE047', fillOpacity: 0.95, weight: 2 })
          .bindTooltip(b.address).addTo(sketchLayer);
      });
      const districts = [...new Set(selectedBuildings.map((b) => b.district).filter(Boolean))];
      toolOutput.textContent = `Selected ${result.count} addresses across ${districts.length || 1} district(s): ${districts.slice(0, 3).join(', ')}.`;
      selActions.hidden = selectedBuildings.length === 0;
    } catch (err) {
      onToast?.(err.message, true);
    }
  }

  section.querySelectorAll('[data-gis-layer]').forEach((cb) => {
    cb.addEventListener('change', () => {
      visible[cb.dataset.gisLayer] = cb.checked;
      if (cb.dataset.gisLayer === 'topology' || cb.dataset.gisLayer === 'pressureZones') {
        renderTopology();
      } else if (cb.dataset.gisLayer === 'buildings') {
        if (cb.checked) loadBuildingsInViewport();
        else layers.buildings?.clearLayers();
      } else if (cb.dataset.gisLayer === 'boundaries' || cb.dataset.gisLayer === 'features') {
        loadImportedFeaturesInViewport();
      } else {
        renderOperationalLayers();
      }
    });
  });

  styleSelect.addEventListener('change', () => {
    topologyStyleMode = styleSelect.value;
    renderTopologyAndInspector();
  });

  complaintsBtn.addEventListener('click', runComplaintTrace);

  polyBtn.addEventListener('click', () => {
    mode = mode === 'polygon' ? 'browse' : 'polygon';
    sketchPoints = [];
    selectedBuildings = [];
    sketchLayer?.clearLayers();
    selActions.hidden = true;
    polyBtn.classList.toggle('is-active', mode === 'polygon');
    measureBtn.classList.remove('is-active');
    toolOutput.textContent = mode === 'polygon' ? 'Click 3+ vertices on the map, then click "Select addresses inside".' : 'Browse mode.';
  });

  measureBtn.addEventListener('click', () => {
    mode = mode === 'measure' ? 'browse' : 'measure';
    sketchPoints = [];
    sketchLayer?.clearLayers();
    selActions.hidden = true;
    measureBtn.classList.toggle('is-active', mode === 'measure');
    polyBtn.classList.remove('is-active');
    toolOutput.textContent = mode === 'measure' ? 'Click two or more points on the map to measure distance.' : 'Browse mode.';
  });

  clearBtn.addEventListener('click', () => {
    mode = 'browse';
    sketchPoints = [];
    selectedBuildings = [];
    isolationTrace = null;
    complaintTrace = null;
    simulatedStuckValveIds = [];
    sketchLayer?.clearLayers();
    selActions.hidden = true;
    polyBtn.classList.remove('is-active');
    measureBtn.classList.remove('is-active');
    toolOutput.textContent = 'Sketch & traces cleared.';
    renderTopologyAndInspector();
  });

  createOutageBtn.addEventListener('click', () => {
    if (!selectedBuildings.length) return;
    onCreateOutageFromSelection?.({
      addresses: selectedBuildings.map((b) => ({ address: b.address, district: b.district })),
      districts: [...new Set(selectedBuildings.map((b) => b.district).filter(Boolean))],
      polygon: sketchPoints,
      center: { lat: selectedBuildings[0].lat, lng: selectedBuildings[0].lng }
    });
  });

  districtSelect.addEventListener('change', () => {
    const opt = districtSelect.selectedOptions[0];
    if (opt?.dataset.lat && opt?.dataset.lng && map) {
      map.setView([Number(opt.dataset.lat), Number(opt.dataset.lng)], 15);
    }
    loadBuildingsInViewport();
  });

  return {
    open() {
      ensureMap();
      loadStatsAndDistricts();
      loadImportedFeaturesInViewport();
      loadTopology();
      setTimeout(() => map?.invalidateSize(), 80);
    },
    focusOutage(item) {
      ensureMap();
      if (!visible.outages) section.querySelector('[data-gis-layer="outages"]').click();
      requestAnimationFrame(() => {
        map.invalidateSize({ pan: false });
        if (Array.isArray(item.polygon) && item.polygon.length >= 3) {
          map.fitBounds(L.latLngBounds(item.polygon), { maxZoom: 17, padding: [28, 28] });
        } else if (item.location) {
          map.setView([item.location.lat, item.location.lng], 16);
        }
      });
    },
    recenter() {
      if (map) {
        map.setView(appConfig.city.center, appConfig.city.zoom);
        loadStatsAndDistricts();
        loadBuildingsInViewport();
        loadImportedFeaturesInViewport();
        loadTopology();
      }
    },
    update(workspace) {
      latestWorkspace = workspace || latestWorkspace;
      if (map) renderOperationalLayers();
    }
  };
}
