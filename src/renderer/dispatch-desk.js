import L from 'leaflet';
import { mountIncidentRegister } from './incident-register.ts';
import { appConfig } from './config.js';
import { mountReportLog, reportLogMarkup } from './report-log.js';
import { PRIORITIES, STATUS_LABELS, formatRelativeTime } from './domain.js';

export const deskMarkup = `
  <div class="desk-layout">
    <section class="desk-inbox">
      <header class="desk-queue-head"><h2>Open work</h2><button id="incident-register" type="button" class="text-button" hidden>Incidents</button><output id="desk-count"></output></header>
      <input id="desk-search" type="search" aria-label="Search open work" placeholder="Search address, report or reference">
      <div class="desk-filters" aria-label="Queue filter">
        <button type="button" data-scope="all" aria-pressed="true">All</button>
        <button type="button" data-scope="waiting" aria-pressed="false">Unassigned</button>
        <button type="button" data-scope="urgent" aria-pressed="false">High priority</button>
      </div>
      <div class="desk-list" id="desk-list"></div>
    </section>
    <section class="desk-detail" aria-label="Selected work order">
      <button class="desk-map-expand text-button" type="button" id="desk-expand">Expand map</button><div class="desk-map" id="desk-map" aria-label="Map of open work orders"></div>
      <div class="desk-file" id="desk-file">
        <div class="desk-file-meta"><span id="desk-ref"></span><span id="desk-status"></span></div>
        <h2 id="desk-title"></h2><p class="desk-address" id="desk-address"></p>
        <p id="desk-description"></p>
        <div class="desk-assignment"><div><label for="desk-crew">Field crew</label>
        <select id="desk-crew"></select></div><button class="button button--primary" id="desk-assign" type="button">Assign crew</button></div>
        <div class="desk-links"><button class="text-button" id="desk-edit">Open full record</button>
        <button class="text-button" id="desk-thread">Open conversation</button></div>
        ${reportLogMarkup}
      </div>
    </section>
  </div>`;

function label(tag, text, className) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

export function mountDispatchDesk(section, { assign, edit, thread }) {
  const find = id => section.querySelector('#desk-' + id);
  const list = find('list'), crew = find('crew'), search = find('search');
  const selectReportLog = mountReportLog(section.querySelector('.report-log'));
  let orders = [], crews = [], selected = '', scope = 'all', pending = false;
  let map, pins, mapSignature = '', lastFocus = '', detailKey = '', listKey = '';

  const updateRegister = mountIncidentRegister(section, () => orders, () => selected);
  const expand = find('expand');
  expand.onclick = () => {
    const active = section.classList.toggle('desk-map-expanded');
    expand.textContent = active ? 'Back to queue' : 'Expand map';
    map?.invalidateSize();
  };
  document.addEventListener('keydown', event => {
    if (!section.classList.contains('is-active') || document.querySelector('dialog[open]') ||
        event.ctrlKey || event.altKey || event.metaKey || event.target.closest('input,textarea,select,[contenteditable]')) return;
    if (event.key === '/') { event.preventDefault(); search.focus(); }
    if (event.key === 'Escape' && section.classList.contains('desk-map-expanded')) expand.click();
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const rows = [...list.querySelectorAll('[data-order]')];
      const current = rows.findIndex(row => row.dataset.order === selected);
      const next = rows[current + (event.key === 'ArrowDown' ? 1 : -1)];
      if (next) { event.preventDefault(); choose(next.dataset.order); list.querySelector('[data-order="'+selected+'"]')?.focus(); }
    }
  });
  function choose(id) {
    selected = id;
    draw();
  }
  function draw() {
    if (!section.classList.contains('is-active')) return;
    const open = orders.filter(item => !['resolved', 'closed'].includes(item.status));
    const query = search.value.trim().toLowerCase();
    const queue = open.filter(item =>
      (scope !== 'waiting' || !item.assignedCrewId) &&
      (scope !== 'urgent' || ['high', 'critical'].includes(item.priority)) &&
      [item.address, item.category, item.reference, item.description].join(' ').toLowerCase().includes(query)
    ).sort((a, b) => PRIORITIES.indexOf(b.priority) - PRIORITIES.indexOf(a.priority) ||
      a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    const item = queue.find(row => row.id === selected) || queue[0];
    selected = item?.id || '';
    updateRegister();
    selectReportLog(item);
    find('count').textContent = String(queue.length);
    const rowsKey = JSON.stringify([selected, queue.map(r => [r.id,r.address,r.category,r.reference,r.priority,r.status,r.assignedCrewId,r.updatedAt]),crews.map(c => [c.id,c.name])]);
    if (rowsKey !== listKey) {
      const focusedId = document.activeElement?.dataset.order;
      listKey = rowsKey;
      const rows = queue.map(row => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'desk-row';
        button.dataset.order = row.id;
        button.setAttribute('aria-pressed', String(row.id === selected));
        const meta = label('span', '', 'desk-row-meta');
        meta.append(label('span', row.reference), label('span', row.priority, 'desk-priority ' + row.priority));
        button.append(meta, label('strong', row.category), label('span', row.address, 'desk-row-address'),
          label('small', [STATUS_LABELS[row.status], crews.find(c => c.id === row.assignedCrewId)?.name || 'Unassigned'].join(' · ')));
        button.onclick = () => choose(row.id);
        return button;
      });
      list.replaceChildren(...rows);
      if (focusedId) rows.find(row => row.dataset.order === focusedId)?.focus({preventScroll:true});
      if (!queue.length) list.append(label('p', open.length ? 'No matching work orders.' : 'No open work orders.', 'desk-empty'));
    }
    find('file').hidden = !item;
    if (!map) {
      map = L.map(find('map'), {scrollWheelZoom:false}).setView(appConfig.city.center, appConfig.city.zoom);
      L.tileLayer(appConfig.map.tileUrl, {maxZoom:19, attribution:'© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>'}).addTo(map);
      pins = L.layerGroup().addTo(map);
    }
    requestAnimationFrame(() => map.invalidateSize());
    const spatialKey = JSON.stringify([selected, queue.map(r => [r.id,r.location,r.reference])]);
    if (spatialKey !== mapSignature) {
      mapSignature = spatialKey;
      pins.clearLayers();
      for (const row of queue.filter(r => r.location)) {
        const active = row.id === selected;
        const marker = L.circleMarker([row.location.lat, row.location.lng], {
          radius:active ? 9 : 6, color:'#fff', weight:2, fillColor:active ? '#a63219' : '#174d70', fillOpacity:1
        }).addTo(pins);
        marker.bindTooltip(label('span', row.reference));
        marker.on('click', () => choose(row.id));
      }
      const focus = JSON.stringify([selected,item?.location]);
      if (focus !== lastFocus) {
        lastFocus = focus;
        if (item?.location) map.setView([item.location.lat,item.location.lng], 15, {animate:false});
        else map.setView(appConfig.city.center, appConfig.city.zoom, {animate:false});
      }
    }
    if (!item) { detailKey = ''; return; }
    find('ref').textContent = item.reference;
    find('status').textContent = STATUS_LABELS[item.status] + ' · ' + formatRelativeTime(item.updatedAt);
    find('title').textContent = item.category;
    find('address').textContent = item.address + (item.location ? '' : ' · Coordinates pending');
    find('description').textContent = item.description;
    const key = JSON.stringify([item.id,item.assignedCrewId,crews.map(c => [c.id,c.name,c.status])]);
    if (key !== detailKey) {
      detailKey = key;
      crew.replaceChildren(new Option('Select a crew', ''));
      for (const c of crews.filter(c => c.status !== 'offline' || c.id === item.assignedCrewId)) {
        const option = new Option(c.name + ' · ' + c.status.replaceAll('_',' '), c.id);
        option.disabled = c.status === 'offline';
        crew.add(option);
      }
      crew.value = item.assignedCrewId || '';
    }
    find('assign').disabled = pending || !crew.value || crew.value === item.assignedCrewId;
  }

  search.addEventListener('input', draw);
  section.querySelectorAll('[data-scope]').forEach(button => button.onclick = () => {
    scope = button.dataset.scope;
    section.querySelectorAll('[data-scope]').forEach(b => b.setAttribute('aria-pressed', String(b === button)));
    draw();
  });
  crew.onchange = draw;
  find('edit').onclick = () => { const item = orders.find(r => r.id === selected); if (item) edit(item); };
  find('thread').onclick = () => thread(selected);
  find('assign').onclick = async event => {
    pending = true;
    try { await assign(selected, crew.value, event.currentTarget); }
    finally { pending = false; draw(); }
  };
  return (newOrders, newCrews) => { orders = newOrders; crews = newCrews; draw(); };
}
