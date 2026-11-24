import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { appConfig } from './config.js';

let map;
let networkLayer;
let workOrderLayer;
let outageLayer;
let operationalLocationLayer;
let currentAbortController;
let moveTimer;
let crewDispatchMap;
let crewDispatchLocationLayer;
let crewDispatchJobLayer;
let crewDispatchRouteLayer;
let crewDispatchHasFit = false;
let lastFocusedCrewId = '';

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
    onStatus?.('idle', 'No utility network configured — operational markers remain available');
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
    attribution: '&copy; OpenStreetMap contributors'
  }).addTo(map);

  networkLayer = L.geoJSON(null, {
    style: { color: '#176b87', weight: 2.25, opacity: 0.72 }
  });
  if (appConfig.map.networkUrl) networkLayer.addTo(map);
  workOrderLayer = L.layerGroup().addTo(map);
  outageLayer = L.layerGroup().addTo(map);
  operationalLocationLayer = L.layerGroup().addTo(map);

  map.on('moveend', () => {
    clearTimeout(moveTimer);
    moveTimer = setTimeout(() => refreshNetwork(onStatus), 280);
  });
  refreshNetwork(onStatus);
  return map;
}

export function resizeOperationsMap() {
  setTimeout(() => map?.invalidateSize(), 80);
}

export function renderMapData(workOrders, outages, operationalLocations = []) {
  if (!map) return;
  workOrderLayer.clearLayers();
  outageLayer.clearLayers();
  operationalLocationLayer.clearLayers();

  workOrders.filter((item) => item.location).forEach((item) => {
    L.marker([item.location.lat, item.location.lng], { icon: markerIcon('work-order') })
      .bindPopup(`<strong>${escapeText(item.reference)}</strong><br>${escapeText(item.address)}<br>${escapeText(item.status)}`)
      .addTo(workOrderLayer);
  });

  outages.filter((item) => item.location && item.status !== 'resolved').forEach((item) => {
    L.marker([item.location.lat, item.location.lng], { icon: markerIcon('outage') })
      .bindPopup(`<strong>${escapeText(item.title)}</strong><br>${escapeText(item.address)}`)
      .addTo(outageLayer);
  });

  operationalLocations.filter((item) => item.location).forEach((item) => {
    const role = item.crewName || item.role === 'crew' ? 'Field responder' : 'Dispatcher';
    const details = item.crewName
      ? `${escapeText(item.crewName)} · ${escapeText(item.crewStatus || 'status unknown')} · ${Number(item.activeAssignments || 0)} active`
      : escapeText(item.role);
    L.marker([item.location.lat, item.location.lng], { icon: markerIcon('staff') })
      .bindPopup(`<strong>${escapeText(item.displayName)}</strong><br>${role}<br>${details}<br>Updated ${escapeText(new Date(item.recordedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))}`)
      .addTo(operationalLocationLayer);
  });
}

export function setMapLayerVisibility(layerName, visible, onStatus) {
  const layer = { network: networkLayer, workOrders: workOrderLayer, outages: outageLayer, staffLocations: operationalLocationLayer }[layerName];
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
    attribution: '&copy; OpenStreetMap contributors'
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
    const initials = crew.name.split(/\s+/).map((part) => part[0]).join('');
    const marker = L.marker([location.location.lat, location.location.lng], {
      icon: markerIcon(selected ? 'crew-selected' : 'crew', initials),
      title: `${crew.name} field crew`,
      alt: `${crew.name} field crew location`
    }).bindPopup(
      `<strong>${escapeText(crew.name)}</strong><br>${escapeText(crew.lead || 'Crew lead not assigned')} · ${escapeText(crew.vehicle || 'No vehicle')}<br>${active} active assignment${active === 1 ? '' : 's'}<br>Updated ${escapeText(new Date(location.recordedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))}`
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
    ], { color: '#087e72', weight: 2, opacity: 0.8, dashArray: '6 6' }).addTo(crewDispatchRouteLayer);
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
