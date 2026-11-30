import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { appConfig } from './config.js';

function tileAttribution() {
  const label = document.createElement('span');
  label.textContent = appConfig.map.tileAttribution;
  return label.innerHTML;
}

let map;
let networkLayer;
let workOrderLayer;
let outageLayer;
let operationalLocationLayer;
let assetLayer;
let currentAbortController;
let moveTimer;
let crewDispatchMap;
let crewDispatchLocationLayer;
let crewDispatchJobLayer;
let crewDispatchRouteLayer;
let crewDispatchHasFit = false;
let lastFocusedCrewId = '';
let cachedMapData = { workOrders: [], outages: [], operationalLocations: [], assets: [] };

function markerIcon(kind, label = '') {
  const safeLabel = String(label).replace(/[^\p{L}\p{N}]/gu, '').slice(0, 2).toUpperCase();
  return L.divIcon({
    className: `map-marker map-marker--${kind}`,
    html: `<span aria-hidden="true">${safeLabel}</span>`,
    iconSize: [24, 24],
    iconAnchor: [12, 12]
  });
}

function escapeText(value) {
  const node = document.createElement('span');
  node.textContent = String(value || '');
  return node.innerHTML;
}

function arcGisQueryUrl(bounds) {
  const envelope = [bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()].join(',');
  const params = new URLSearchParams({
    where: '1=1',
    outFields: 'OBJECTID',
    geometry: envelope,
    geometryType: 'esriGeometryEnvelope',
    inSR: '4326',
    outSR: '4326',
    spatialRel: 'esriSpatialRelIntersects',
    returnGeometry: 'true',
    resultRecordCount: String(appConfig.map.maxFeatures),
    f: 'geojson'
  });
  return `${appConfig.map.networkUrl}/query?${params}`;
}

async function refreshNetwork(onStatus) {
  if (!appConfig.map.networkUrl) {
    networkLayer?.clearLayers();
    onStatus?.('idle', 'No public utility pipe layer configured — operational layers remain active');
    return;
  }
  if (!map || !map.hasLayer(networkLayer)) return;
  currentAbortController?.abort();
  currentAbortController = new AbortController();
  onStatus?.('loading', 'Loading utility network…');
  try {
    const response = await fetch(arcGisQueryUrl(map.getBounds()), {
      signal: currentAbortController.signal,
      headers: { Accept: 'application/geo+json, application/json' }
    });
    if (!response.ok) throw new Error(`GIS service returned ${response.status}.`);
    const geojson = await response.json();
    networkLayer.clearLayers();
    networkLayer.addData(geojson);
    const limited = Boolean(geojson.properties?.exceededTransferLimit);
    onStatus?.('ready', `${geojson.features.length.toLocaleString()} mains in view${limited ? ' (zoom in for detail)' : ''}`);
  } catch (error) {
    if (error.name !== 'AbortError') onStatus?.('error', 'Network layer is temporarily unavailable.');
  }
}

export function initializeOperationsMap(element, onStatus) {
  if (map) return map;
  map = L.map(element, { zoomControl: false }).setView(appConfig.city.center, appConfig.city.zoom);
  L.control.zoom({ position: 'bottomright' }).addTo(map);
  L.tileLayer(appConfig.map.tileUrl, {
    maxZoom: 19,
    attribution: tileAttribution()
  }).addTo(map);

  networkLayer = L.geoJSON(null, {
    style: { color: '#176B87', weight: 2.25, opacity: 0.72 }
  });
  if (appConfig.map.networkUrl) networkLayer.addTo(map);
  assetLayer = L.layerGroup().addTo(map);
  workOrderLayer = L.layerGroup().addTo(map);
  outageLayer = L.layerGroup().addTo(map);
  operationalLocationLayer = L.layerGroup().addTo(map);

  map.on('moveend', () => {
    clearTimeout(moveTimer);
    moveTimer = setTimeout(() => refreshNetwork(onStatus), 280);
  });
  map.on('zoomend', () => {
    renderMapData(
      cachedMapData.workOrders,
      cachedMapData.outages,
      cachedMapData.operationalLocations,
      cachedMapData.assets
    );
  });
  refreshNetwork(onStatus);
  return map;
}

export function resizeOperationsMap() {
  setTimeout(() => map?.invalidateSize(), 80);
}

export function renderMapData(workOrders, outages, operationalLocations = [], assets = []) {
  cachedMapData = { workOrders, outages, operationalLocations, assets };
  if (!map) return;
  workOrderLayer.clearLayers();
  outageLayer.clearLayers();
  operationalLocationLayer.clearLayers();
  assetLayer.clearLayers();

  const zoom = map.getZoom();
  const mappableOrders = workOrders.filter((item) => item.location);
  if (zoom < 14 && mappableOrders.length > 5) {
    const cellDeg = zoom < 11 ? 0.04 : 0.012;
    const clusters = new Map();
    mappableOrders.forEach((item) => {
      const key = `${Math.floor(item.location.lat / cellDeg)}:${Math.floor(item.location.lng / cellDeg)}`;
      const bucket = clusters.get(key) || [];
      bucket.push(item);
      clusters.set(key, bucket);
    });
    for (const group of clusters.values()) {
      if (group.length === 1) {
        const item = group[0];
        L.marker([item.location.lat, item.location.lng], { icon: markerIcon('work-order') })
          .bindPopup(`<strong>${escapeText(item.reference)}</strong><br>${escapeText(item.address)}<br>${escapeText(item.status)}`)
          .addTo(workOrderLayer);
      } else {
        const avgLat = group.reduce((s, r) => s + r.location.lat, 0) / group.length;
        const avgLng = group.reduce((s, r) => s + r.location.lng, 0) / group.length;
        const icon = L.divIcon({ className: 'map-cluster', html: `<span>${group.length}</span>`, iconSize: [30, 30], iconAnchor: [15, 15] });
        L.marker([avgLat, avgLng], { icon })
          .on('click', () => map.setView([avgLat, avgLng], Math.min(16, zoom + 2)))
          .addTo(workOrderLayer);
      }
    }
  } else {
    mappableOrders.forEach((item) => {
      L.marker([item.location.lat, item.location.lng], { icon: markerIcon('work-order') })
        .bindPopup(`<strong>${escapeText(item.reference)}</strong><br>${escapeText(item.address)}<br>${escapeText(item.status)}`)
        .addTo(workOrderLayer);
    });
  }

  outages.filter((item) => item.location && !['resolved', 'cancelled'].includes(item.status)).forEach((item) => {
    const progress = item.restorationProgress;
    const progText = progress?.total ? `<br>${progress.restored}/${progress.total} restored` : '';
    L.marker([item.location.lat, item.location.lng], { icon: markerIcon('outage', '!') })
      .bindPopup(`<strong>${escapeText(item.title)}</strong><br>${escapeText(item.address)}${progText}`)
      .addTo(outageLayer);
  });

  operationalLocations.filter((item) => item.location).forEach((item) => {
    const ageMin = Math.round((Date.now() - new Date(item.recordedAt).getTime()) / 60_000);
    const stale = ageMin > 240;
    const role = item.crewName || item.role === 'crew' ? 'Field responder' : 'Dispatcher';
    const details = item.crewName
      ? `${escapeText(item.crewName)} · ${escapeText(item.crewStatus || 'status unknown')} · ${Number(item.activeAssignments || 0)} active`
      : escapeText(item.role);
    const accuracy = item.accuracy ? ` (±${Math.round(item.accuracy)} m)` : '';
    L.marker([item.location.lat, item.location.lng], { icon: markerIcon(stale ? 'crew-stale' : 'staff') })
      .bindPopup(
        `<strong>${escapeText(item.displayName)}</strong><br>${role}<br>${details}<br>` +
        `${stale ? 'Stale position · ' : ''}Updated ${ageMin}m ago${accuracy}`
      )
      .addTo(operationalLocationLayer);
  });

  assets.filter((item) => item.location).forEach((item) => {
    L.marker([item.location.lat, item.location.lng], { icon: markerIcon('asset', item.type.slice(0, 1)) })
      .bindPopup(`<strong>${escapeText(item.code)}</strong><br>${escapeText(item.name)}<br>${escapeText(item.condition)} · ${escapeText(item.status)}`)
      .addTo(assetLayer);
  });
}

export function setMapLayerVisibility(layerName, visible, onStatus) {
  const layer = {
    network: networkLayer,
    workOrders: workOrderLayer,
    outages: outageLayer,
    staffLocations: operationalLocationLayer,
    assets: assetLayer
  }[layerName];
  if (!map || !layer) return;
  if (visible) layer.addTo(map);
  else map.removeLayer(layer);
  if (layerName === 'network' && visible) refreshNetwork(onStatus);
}

export function initializeCrewDispatchMap(element) {
  if (crewDispatchMap) return crewDispatchMap;
  crewDispatchMap = L.map(element, { zoomControl: false }).setView(appConfig.city.center, Math.max(11, appConfig.city.zoom - 1));
  L.control.zoom({ position: 'bottomright' }).addTo(crewDispatchMap);
  L.tileLayer(appConfig.map.tileUrl, {
    maxZoom: 19,
    attribution: tileAttribution()
  }).addTo(crewDispatchMap);
  crewDispatchJobLayer = L.layerGroup().addTo(crewDispatchMap);
  crewDispatchRouteLayer = L.layerGroup().addTo(crewDispatchMap);
  crewDispatchLocationLayer = L.layerGroup().addTo(crewDispatchMap);
  return crewDispatchMap;
}

export function resizeCrewDispatchMap() {
  setTimeout(() => crewDispatchMap?.invalidateSize(), 80);
}

export function renderCrewDispatchMap(crews, locations, workOrders, selectedCrewId = '', previewWorkOrderId = '') {
  if (!crewDispatchMap) return;
  crewDispatchLocationLayer.clearLayers();
  crewDispatchJobLayer.clearLayers();
  crewDispatchRouteLayer.clearLayers();
  const latestByCrew = new Map();
  locations.filter((item) => item.crewId && item.location).forEach((item) => {
    const current = latestByCrew.get(item.crewId);
    if (!current || new Date(item.recordedAt) > new Date(current.recordedAt)) latestByCrew.set(item.crewId, item);
  });
  const visibleCoordinates = [];
  crews.forEach((crew) => {
    const location = latestByCrew.get(crew.id);
    if (!location) return;
    const active = workOrders.filter((item) => item.assignedCrewId === crew.id && !['resolved', 'closed'].includes(item.status)).length;
    const selected = crew.id === selectedCrewId;
    const ageMin = Math.round((Date.now() - new Date(location.recordedAt).getTime()) / 60_000);
    const stale = ageMin > 240;
    const initials = crew.name.split(/\s+/).map((part) => part[0]).join('');
    const marker = L.marker([location.location.lat, location.location.lng], {
      icon: markerIcon(selected ? 'crew-selected' : stale ? 'crew-stale' : 'crew', initials),
      title: `${crew.name} field crew`,
      alt: `${crew.name} field crew location`
    }).bindPopup(
      `<strong>${escapeText(crew.name)}</strong><br>${escapeText(crew.lead || 'Crew lead not assigned')} · ${escapeText(crew.vehicle || 'No vehicle')}<br>` +
      `${active} active assignment${active === 1 ? '' : 's'}<br>${stale ? 'STALE · ' : ''}Updated ${ageMin}m ago`
    );
    marker.addTo(crewDispatchLocationLayer);
    visibleCoordinates.push([location.location.lat, location.location.lng]);
  });
  workOrders.filter((item) => item.location && !['resolved', 'closed'].includes(item.status) &&
    (!item.assignedCrewId || item.assignedCrewId === selectedCrewId)).forEach((item) => {
    const isPreview = item.id === previewWorkOrderId;
    L.marker([item.location.lat, item.location.lng], {
      icon: markerIcon(isPreview ? 'job-selected' : 'work-order'),
      title: `${item.reference} ${item.category}`,
      alt: `${item.reference} work order location`
    })
      .bindPopup(`<strong>${escapeText(item.reference)}</strong><br>${escapeText(item.category)} · ${escapeText(item.address)}<br>${item.assignedCrewId ? 'Assigned' : 'Awaiting dispatch'}`)
      .addTo(crewDispatchJobLayer);
    visibleCoordinates.push([item.location.lat, item.location.lng]);
  });
  const selectedLocation = latestByCrew.get(selectedCrewId)?.location;
  const previewLocation = workOrders.find((item) => item.id === previewWorkOrderId)?.location;
  if (selectedLocation && previewLocation) {
    L.polyline([
      [selectedLocation.lat, selectedLocation.lng],
      [previewLocation.lat, previewLocation.lng]
    ], { color: '#176B87', weight: 2, opacity: 0.85, dashArray: '6 6' }).addTo(crewDispatchRouteLayer);
  }
  if (!crewDispatchHasFit && visibleCoordinates.length) {
    crewDispatchMap.fitBounds(visibleCoordinates, { padding: [24, 24], maxZoom: 14 });
    crewDispatchHasFit = true;
    lastFocusedCrewId = selectedCrewId;
  } else if (selectedLocation && selectedCrewId !== lastFocusedCrewId) {
    crewDispatchMap.setView([selectedLocation.lat, selectedLocation.lng], 14);
    lastFocusedCrewId = selectedCrewId;
  }
}

export function focusCrewOnDispatchMap(crewId, locations) {
  const location = locations
    .filter((item) => item.crewId === crewId && item.location)
    .sort((first, second) => new Date(second.recordedAt) - new Date(first.recordedAt))[0];
  if (!crewDispatchMap || !location) return false;
  crewDispatchMap.setView([location.location.lat, location.location.lng], 15);
  lastFocusedCrewId = crewId;
  return true;
}
