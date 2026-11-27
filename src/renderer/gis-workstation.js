import L from 'leaflet';
import { appConfig } from './config.js';
import {
  getGisAddressesBbox,
  getGisDistricts,
  getGisStats,
  queryPolygonAddresses
} from './data-store.js';

export const gisWorkstationMarkup = `
  <div class="gis-shell" id="gis-shell">
    <aside class="panel gis-sidebar">
      <div class="gis-sidebar__section">
        <div class="gis-sidebar__head">
          <h3 data-i18n="gis.layers">GIS Layers</h3>
          <span class="mono" id="gis-catalog-badge">OSM Rudny</span>
        </div>
        <div class="gis-layer-tree">
          <label><input type="checkbox" data-gis-layer="buildings" checked /><i class="dot-key" style="background:#3B82F6"></i><span data-i18n="gis.layer.buildings">Rudny OSM buildings</span></label>
          <label><input type="checkbox" data-gis-layer="workOrders" checked /><i class="dot-key dot-key--amber"></i><span data-i18n="gis.layer.workOrders">Work orders</span></label>
          <label><input type="checkbox" data-gis-layer="incidents" checked /><i class="dot-key dot-key--red"></i><span data-i18n="gis.layer.incidents">Incidents</span></label>
          <label><input type="checkbox" data-gis-layer="outages" checked /><i class="dot-key" style="background:#DC2626"></i><span data-i18n="gis.layer.outages">Outages</span></label>
          <label><input type="checkbox" data-gis-layer="assets" checked /><i class="dot-key dot-key--asset"></i><span data-i18n="gis.layer.assets">Infrastructure assets</span></label>
          <label><input type="checkbox" data-gis-layer="crews" checked /><i class="dot-key dot-key--staff"></i><span data-i18n="gis.layer.crews">Field crews (opt-in GPS)</span></label>
        </div>
      </div>

      <div class="gis-sidebar__section">
        <h4>Spatial Tools · Инструменты</h4>
        <div class="gis-tools">
          <button type="button" class="button button--secondary button--sm" id="gis-tool-polygon" data-i18n="gis.tool.polygon">Draw shutoff polygon</button>
          <button type="button" class="button button--secondary button--sm" id="gis-tool-measure" data-i18n="gis.tool.measure">Measure distance</button>
          <button type="button" class="button button--ghost button--sm" id="gis-tool-clear" data-i18n="gis.tool.clear">Clear sketch</button>
        </div>
        <div class="gis-tool-output" id="gis-tool-output">Click "Draw shutoff polygon" and tap 3+ points on Rudny to select affected buildings.</div>
        <div class="gis-selection-actions" id="gis-selection-actions" hidden>
          <button type="button" class="button button--primary button--sm" id="gis-create-outage-from-poly" data-i18n="gis.tool.createOutage">Create outage from selection</button>
        </div>
      </div>

      <div class="gis-sidebar__section">
        <h4>Rudny Saved Views</h4>
        <div class="gis-saved-views" id="gis-saved-views">
          <button type="button" class="gis-view-chip" data-center="52.9720,63.1162" data-zoom="13">Весь Рудный</button>
          <button type="button" class="gis-view-chip" data-center="52.9686,63.1338" data-zoom="16">1-й мкр. / ул. Ленина</button>
          <button type="button" class="gis-view-chip" data-center="52.9718,63.1181" data-zoom="16">8-й мкр. / ул. Горняков</button>
          <button type="button" class="gis-view-chip" data-center="52.9597,63.1125" data-zoom="16">12-й мкр. / Парковая</button>
          <button type="button" class="gis-view-chip" data-center="52.9776,63.1244" data-zoom="15">19-й мкр. / КНС-4</button>
        </div>
      </div>

      <div class="gis-sidebar__section">
        <h4>Microdistricts Filter</h4>
        <select id="gis-district-select" style="width:100%">
          <option value="">All Rudny microdistricts</option>
        </select>
      </div>

      <footer class="gis-attribution" id="gis-attribution" data-i18n="gis.attribution">
        Address data: © OpenStreetMap contributors (ODbL 1.0)
      </footer>
    </aside>

    <div class="gis-canvas-wrap">
      <div class="gis-map-bar">
        <strong id="gis-status-line">Rudny Operational GIS · Ready</strong>
        <span class="mono" id="gis-cursor-coords">52.97200, 63.11620</span>
      </div>
      <div class="gis-map" id="gis-workstation-map"></div>
    </div>
  </div>
`;

function haversineMeters(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b[0] - a[0]) * rad;
  const dLng = (b[1] - a[1]) * rad;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLng / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(Math.min(1, s)));
}

function esc(str) {
  const s = document.createElement('span');
  s.textContent = String(str ?? '');
  return s.innerHTML;
}

export function mountGisWorkstation(section, { onToast, onCreateOutageFromSelection, onOpenWorkOrder }) {
  const mapEl = section.querySelector('#gis-workstation-map');
  const statusLine = section.querySelector('#gis-status-line');
  const cursorCoords = section.querySelector('#gis-cursor-coords');
  const catalogBadge = section.querySelector('#gis-catalog-badge');
  const toolOutput = section.querySelector('#gis-tool-output');
  const selActions = section.querySelector('#gis-selection-actions');
  const polyBtn = section.querySelector('#gis-tool-polygon');
  const measureBtn = section.querySelector('#gis-tool-measure');
  const clearBtn = section.querySelector('#gis-tool-clear');
  const createOutageBtn = section.querySelector('#gis-create-outage-from-poly');
  const districtSelect = section.querySelector('#gis-district-select');

  let map = null;
  let layers = {};
  let mode = 'browse'; // 'browse' | 'polygon' | 'measure'
  let sketchPoints = [];
  let sketchLayer = null;
  let selectedBuildings = [];
  let latestWorkspace = { workOrders: [], incidents: [], outages: [], assets: [], locations: [] };
  const visible = { buildings: true, workOrders: true, incidents: true, outages: true, assets: true, crews: true };

  function ensureMap() {
    if (map) {
      map.invalidateSize();
      return;
    }
    map = L.map(mapEl, { zoomControl: true }).setView(appConfig.city.center, appConfig.city.zoom);
    L.tileLayer(appConfig.map.tileUrl, {
      attribution: '&copy; OpenStreetMap contributors (ODbL 1.0)',
      maxZoom: 19
    }).addTo(map);

    layers = {
      buildings: L.layerGroup().addTo(map),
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
    renderOperationalLayers();
  }

  async function loadStatsAndDistricts() {
    try {
      const [stats, districts] = await Promise.all([getGisStats(), getGisDistricts()]);
      if (stats) {
        catalogBadge.textContent = `${stats.addressCount.toLocaleString()} addr · ${stats.districtCount} dist`;
      }
      if (Array.isArray(districts) && districts.length) {
        districtSelect.innerHTML = `<option value="">All Rudny microdistricts (${districts.length})</option>` +
          districts.map((d) => `<option value="${esc(d.district)}" data-lat="${d.center?.lat || ''}" data-lng="${d.center?.lng || ''}">${esc(d.district)} (${d.addressCount})</option>`).join('');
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
          <strong>${esc(row.address)}</strong><br/>
          <small>${esc(row.district || 'Рудный')} · ${esc(row.coordinateQuality || 'verified')}</small><br/>
          <small>${esc(row.source || 'OpenStreetMap (ODbL)')}</small>
        `).addTo(layers.buildings);
      }
      statusLine.textContent = `Rudny GIS · Showing ${rows.length} OSM buildings in viewport`;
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
      toolOutput.textContent = `Measured length: ${total >= 1000 ? `${(total / 1000).toFixed(2)} km` : `${Math.round(total)} m`} (${sketchPoints.length} vertices)`;
    } else if (mode === 'polygon' && sketchPoints.length >= 2) {
      const shape = sketchPoints.length >= 3
        ? L.polygon(sketchPoints, { color: '#B42318', fillColor: '#F87171', fillOpacity: 0.22, weight: 2 })
        : L.polyline(sketchPoints, { color: '#B42318', weight: 2 });
      shape.addTo(sketchLayer);
      toolOutput.innerHTML = sketchPoints.length >= 3
        ? `Polygon has ${sketchPoints.length} points. <button type="button" class="text-button" id="gis-run-poly-now">Select Rudny buildings inside →</button>`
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
      toolOutput.textContent = `Selected ${result.count} Rudny buildings across ${districts.length || 1} district(s): ${districts.slice(0, 3).join(', ')}.`;
      selActions.hidden = selectedBuildings.length === 0;
    } catch (err) {
      onToast?.(err.message, true);
    }
  }

  section.querySelectorAll('[data-gis-layer]').forEach((cb) => {
    cb.addEventListener('change', () => {
      visible[cb.dataset.gisLayer] = cb.checked;
      if (cb.dataset.gisLayer === 'buildings') {
        if (cb.checked) loadBuildingsInViewport();
        else layers.buildings?.clearLayers();
      } else {
        renderOperationalLayers();
      }
    });
  });

  polyBtn.addEventListener('click', () => {
    mode = mode === 'polygon' ? 'browse' : 'polygon';
    sketchPoints = [];
    selectedBuildings = [];
    sketchLayer?.clearLayers();
    selActions.hidden = true;
    polyBtn.classList.toggle('is-active', mode === 'polygon');
    measureBtn.classList.remove('is-active');
    toolOutput.textContent = mode === 'polygon' ? 'Click 3+ vertices on Rudny map, then click "Select Rudny buildings inside".' : 'Browse mode.';
  });

  measureBtn.addEventListener('click', () => {
    mode = mode === 'measure' ? 'browse' : 'measure';
    sketchPoints = [];
    sketchLayer?.clearLayers();
    selActions.hidden = true;
    measureBtn.classList.toggle('is-active', mode === 'measure');
    polyBtn.classList.remove('is-active');
    toolOutput.textContent = mode === 'measure' ? 'Click two or more points on the map to measure pipe/main distance.' : 'Browse mode.';
  });

  clearBtn.addEventListener('click', () => {
    mode = 'browse';
    sketchPoints = [];
    selectedBuildings = [];
    sketchLayer?.clearLayers();
    selActions.hidden = true;
    polyBtn.classList.remove('is-active');
    measureBtn.classList.remove('is-active');
    toolOutput.textContent = 'Sketch cleared.';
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

  section.querySelectorAll('.gis-view-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      ensureMap();
      const [lat, lng] = btn.dataset.center.split(',').map(Number);
      map.setView([lat, lng], Number(btn.dataset.zoom || 14));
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
      setTimeout(() => map?.invalidateSize(), 80);
    },
    update(workspace) {
      latestWorkspace = workspace || latestWorkspace;
      if (map) renderOperationalLayers();
    }
  };
}
