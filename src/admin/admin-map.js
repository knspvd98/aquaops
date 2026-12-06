import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { appConfig } from '../renderer/config.js';
import { NODE_TYPE_LABELS, PIPE_MATERIAL_LABELS } from '../renderer/topology-engine.js';

let map;
let zoneLayer;
let pipeLayer;
let nodeLayer;
let draftLayer;
let mode = 'select';
let pendingPipeStartNode = null;
let callbacks = {};

const NODE_COLORS = {
  source: '#0c4a6e',
  reservoir: '#1d4ed8',
  pump_station: '#6d28d9',
  valve: '#087e72',
  hydrant: '#b91c1c',
  chamber: '#475569',
  meter_pit: '#0f766e',
  pressure_regulator: '#9a3412',
  service_tap: '#334155',
  junction: '#64748b'
};

const NODE_CODES = {
  source: 'W',
  reservoir: 'R',
  pump_station: 'P',
  valve: 'V',
  hydrant: 'H',
  chamber: 'C',
  meter_pit: 'M',
  pressure_regulator: 'PR',
  service_tap: 'T',
  junction: ''
};

function escapeText(value) {
  const node = document.createElement('span');
  node.textContent = String(value || '');
  return node.innerHTML;
}

export function initAdminTopologyMap(element, cbs = {}) {
  callbacks = cbs;
  if (map) return map;
  const center = appConfig.city.center?.[0] || appConfig.city.center?.[1] ? appConfig.city.center : [52.972, 63.1162];
  const zoom = appConfig.city.zoom > 2 ? appConfig.city.zoom : 13;
  map = L.map(element, { zoomControl: false, preferCanvas: true }).setView(center, zoom);
  L.control.zoom({ position: 'bottomright' }).addTo(map);
  L.tileLayer(appConfig.map.tileUrl, {
    maxZoom: 19,
    attribution: appConfig.map.tileAttribution || '&copy; OpenStreetMap contributors'
  }).addTo(map);

  zoneLayer = L.layerGroup().addTo(map);
  pipeLayer = L.layerGroup().addTo(map);
  draftLayer = L.layerGroup().addTo(map);
  nodeLayer = L.layerGroup().addTo(map);

  map.on('click', (event) => {
    if (mode === 'add_node') {
      callbacks.onMapClickNewNode?.({
        lat: Math.round(event.latlng.lat * 1_000_000) / 1_000_000,
        lng: Math.round(event.latlng.lng * 1_000_000) / 1_000_000
      });
    }
  });
  return map;
}

export function setAdminMapMode(nextMode) {
  mode = nextMode;
  pendingPipeStartNode = null;
  draftLayer?.clearLayers();
  if (map) {
    map.getContainer().style.cursor = mode === 'add_node' ? 'crosshair' : mode === 'connect_pipe' ? 'pointer' : '';
  }
}

export function resizeAdminMap() {
  setTimeout(() => map?.invalidateSize(), 80);
}

export function fitAdminMapToTopology(topology) {
  if (!map) return;
  const coords = (topology?.nodes || [])
    .filter((node) => node.location)
    .map((node) => [node.location.lat, node.location.lng]);
  if (coords.length >= 2) {
    map.fitBounds(coords, { padding: [28, 28], maxZoom: 15 });
  } else if (coords.length === 1) {
    map.setView(coords[0], 14);
  }
}

export function renderAdminTopologyMap(topology, selected = null) {
  if (!map) return;
  zoneLayer.clearLayers();
  pipeLayer.clearLayers();
  nodeLayer.clearLayers();
  draftLayer.clearLayers();

  const zones = topology?.zones || [];
  const nodes = topology?.nodes || [];
  const pipes = topology?.pipes || [];
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));

  zones.forEach((zone) => {
    if (!Array.isArray(zone.polygon) || zone.polygon.length < 3) return;
    L.polygon(zone.polygon.map(([lng, lat]) => [lat, lng]), {
      color: zone.color || '#087e72',
      weight: 1.5,
      dashArray: zone.zoneType === 'dma' ? '5 4' : null,
      fillColor: zone.color || '#087e72',
      fillOpacity: 0.08
    })
      .bindTooltip(`${escapeText(zone.code)} · ${escapeText(zone.name)}`)
      .addTo(zoneLayer);
  });

  pipes.forEach((pipe) => {
    const coords = Array.isArray(pipe.coordinates) && pipe.coordinates.length >= 2
      ? pipe.coordinates
      : (() => {
          const s = nodeMap.get(pipe.startNodeId)?.location;
          const e = nodeMap.get(pipe.endNodeId)?.location;
          return s && e ? [[s.lng, s.lat], [e.lng, e.lat]] : [];
        })();
    if (coords.length < 2) return;
    const isSelected = selected?.kind === 'pipe' && selected.id === pipe.id;
    const color = pipe.status === 'leaking'
      ? '#c53030'
      : pipe.pipeClass === 'transmission'
        ? '#0c4a6e'
        : pipe.pipeClass === 'service_line'
          ? '#64748b'
          : '#087e72';
    const line = L.polyline(coords.map(([lng, lat]) => [lat, lng]), {
      color: isSelected ? '#d97706' : color,
      weight: isSelected ? 6 : (pipe.pipeClass === 'transmission' ? 4.5 : 3),
      opacity: 0.9
    });
    line.bindTooltip(`<strong>${escapeText(pipe.code)}</strong> · DN${pipe.diameterMm} ${escapeText(PIPE_MATERIAL_LABELS[pipe.material] || pipe.material)}`);
    line.on('click', (event) => {
      L.DomEvent.stopPropagation(event);
      if (mode === 'select') callbacks.onSelectFeature?.({ kind: 'pipe', item: pipe });
    });
    line.addTo(pipeLayer);
  });

  nodes.forEach((node) => {
    if (!node.location) return;
    const isSelected = (selected?.kind === 'node' && selected.id === node.id) || pendingPipeStartNode?.id === node.id;
    const color = node.type === 'valve' && (node.valveState === 'closed' || node.valveState === 'inoperable')
      ? '#b91c1c'
      : (NODE_COLORS[node.type] || '#64748b');
    const icon = L.divIcon({
      className: `topo-node topo-node--${node.type}${isSelected ? ' topo-node--selected' : ''}`,
      html: `<span class="topo-node__dot" style="--node-color:${color}">${NODE_CODES[node.type] || ''}</span>`,
      iconSize: [18, 18],
      iconAnchor: [9, 9]
    });
    const marker = L.marker([node.location.lat, node.location.lng], { icon });
    marker.bindTooltip(`<strong>${escapeText(node.code)}</strong> · ${escapeText(node.name)} (${escapeText(NODE_TYPE_LABELS[node.type] || node.type)})`);
    marker.on('click', (event) => {
      L.DomEvent.stopPropagation(event);
      if (mode === 'connect_pipe') {
        if (!pendingPipeStartNode) {
          pendingPipeStartNode = node;
          renderAdminTopologyMap(topology, selected);
          callbacks.onPipeConnectStep?.(node, null);
        } else if (pendingPipeStartNode.id !== node.id) {
          const start = pendingPipeStartNode;
          pendingPipeStartNode = null;
          L.polyline(
            [[start.location.lat, start.location.lng], [node.location.lat, node.location.lng]],
            { color: '#d97706', weight: 3, dashArray: '5 5' }
          ).addTo(draftLayer);
          callbacks.onPipeConnectStep?.(start, node);
        }
        return;
      }
      callbacks.onSelectFeature?.({ kind: 'node', item: node });
    });
    marker.addTo(nodeLayer);
  });
}
