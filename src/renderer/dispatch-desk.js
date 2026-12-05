import L from 'leaflet';
import { clearFilters, filterMenu } from './filter-menu.js';
import { formatQuantity } from '../../server/lib/regional.mjs';
import { appConfig } from './config.js';
import { mountReportLog, reportLogMarkup } from './report-log.js';
import { mountHairlineEmpty } from './hairline-empty.js';
import {
  PRIORITIES,
  WORK_ORDER_STATUSES,
  SERVICE_DOMAINS,
  formatRelativeTime
} from './domain.js';
import { formatOrgDateTime, getLang, localeTag, localizedCategory, localizedPriority, localizedDomain, localizedStatus, localizedWorkType, t } from './i18n.js';
import {
  addWorkOrderChecklistItem,
  createFollowUpWorkOrder,
  getAddressHistory,
  getGisAddressContext,
  getIncidentDetail,
  getWorkOrderAudit,
  getWorkOrderChecklist,
  logOutageEnquiry,
  mutateIncident,
  reviewWorkOrder,
  toggleWorkOrderChecklistItem
} from './data-store.js';

const SLA_MINUTES = { critical: 60, high: 240, normal: 1440, low: 2880 };

// Only fixed dictionary keys and domain constants enter this markup.
function filterSelect(name, label, options) {
  return `<label><span data-i18n="${label}"></span><select id="desk-filter-${name}">
    <option value="" data-i18n="filters.any">Any</option>
    ${options.map(([value, key]) => `<option value="${value}" data-i18n="${key}"${value === 'water_supply' ? ' data-org-term="waterServiceLabel"' : value === 'sewer' ? ' data-org-term="sewerServiceLabel"' : ''}></option>`).join('')}
  </select></label>`;
}

const queueFilters = filterMenu('desk-filter-menu', [
  filterSelect('assignment', 'filters.assignment', [['waiting', 'desk.waiting'], ['assigned', 'filters.hasCrew']]),
  filterSelect('priority', 'analytics.priority', [['urgent', 'filters.urgent'], ...PRIORITIES.map(value => [value, `priority.${value}`])]),
  filterSelect('status', 'filters.status', WORK_ORDER_STATUSES.filter(value => value !== 'closed').map(value => [value, `status.${value}`])),
  filterSelect('service', 'filters.service', SERVICE_DOMAINS.map(value => [value, `domain.${value}`])),
  filterSelect('sla', 'filters.sla', [['overdue', 'desk.overdue'], ['on_time', 'filters.withinDeadline']]),
  filterSelect('personal', 'filters.personal', [['mine', 'desk.mine']])
].join(''));

export const deskMarkup = `
  <div class="desk-layout" id="desk-layout">
    <section class="desk-inbox" aria-label="Work order queue">
      <header class="desk-queue-head">
        <div class="desk-queue-head__left">
          <h2 data-i18n="desk.openWork">Open work</h2>
          <output id="desk-count">0</output>
        </div>
        <button id="incident-register" type="button" class="text-button" data-i18n="desk.incidents">Incidents</button>
      </header>
      <div class="desk-search-wrap">
        <input id="desk-search" type="search" data-i18n-aria-label="filters.searchWork" aria-label="Search address, reference or caller" data-i18n-placeholder="filters.search" placeholder="Search work" />
        ${queueFilters}
      </div>
      <div class="desk-filter-summary" data-filter-summary="desk-filter-menu" hidden></div>
      <div class="desk-list" id="desk-list"></div>
    </section>

    <div class="desk-resizer" data-resize="queue" role="separator" tabindex="0" aria-orientation="vertical" aria-label="Resize queue panel"></div>

    <section class="desk-map-pane" aria-label="Operational service map">
      <div class="desk-addr360-bar">
        <form id="desk-addr360-form" class="desk-addr360-form">
          <input id="desk-addr360-input" type="search" data-i18n-placeholder="desk.addressLookupPlaceholder" placeholder="Street and building number" aria-label="Find a service address" />
          <button type="submit" class="button button--secondary button--sm" data-i18n="desk.addressLookupBtn">Inspect address</button>
        </form>
        <div class="desk-map-tools">
          <details class="desk-layer-menu">
            <summary data-i18n="desk.layers">Layers</summary>
            <div class="desk-map-layers" aria-label="Map layers">
          <label><input type="checkbox" data-desk-layer="workOrders" checked /><span data-i18n="desk.mapOrders">Orders</span></label>
          <label><input type="checkbox" data-desk-layer="outages" checked /><span data-i18n="nav.outages">Outages</span></label>
          <label><input type="checkbox" data-desk-layer="crews" checked /><span data-i18n="desk.mapCrews">Crews</span></label>
          <label><input type="checkbox" data-desk-layer="assets" /><span data-i18n="desk.mapAssets">Assets</span></label>
              <label for="desk-district-filter" data-i18n="region.districtLabel">District</label>
              <select id="desk-district-filter" class="desk-map-district">
                <option value="">All districts</option>
              </select>
            </div>
          </details>
          <button class="desk-map-expand" type="button" id="desk-expand" aria-pressed="false" data-i18n="desk.expandMap">Expand map</button>
        </div>
      </div>
      <div class="desk-map" id="desk-map" aria-label="Map of open work orders"></div>
    </section>

    <div class="desk-resizer" data-resize="inspector" role="separator" tabindex="0" aria-orientation="vertical" aria-label="Resize inspector panel"></div>

    <section class="desk-detail" aria-label="Dispatch inspector">
      <section id="desk-addr360-card" class="desk-addr360-card" aria-label="Address inspection" tabindex="-1" hidden></section>
      <div class="desk-empty" id="desk-empty-inspector" hidden>Select a work order from the queue or map to inspect details.</div>
      <div class="desk-file" id="desk-file">
        <div>
          <h2 id="desk-title"></h2>
          <p class="desk-address" id="desk-address"></p>
          <div class="desk-file-meta">
            <span id="desk-status"></span>
            <span id="desk-ref"></span>
          </div>
          <details class="desk-location-data">
            <summary data-i18n="desk.locationDetails">Location details</summary>
            <div class="desk-coords" id="desk-coords"></div>
          </details>
        </div>

        <p id="desk-description"></p>

        <div class="desk-assignment" id="desk-assignment">
          <div>
            <label for="desk-crew" data-i18n="desk.fieldCrew">Field crew</label>
            <select id="desk-crew"></select>
          </div>
          <button class="button button--primary" id="desk-assign" type="button" data-i18n="desk.assignCrew">Assign crew</button>
        </div>

        <div class="desk-toolbar">
          <button class="button button--secondary button--sm" id="desk-edit" type="button" data-i18n="desk.openFull">Open full record</button>
          <button class="button button--ghost button--sm" id="desk-thread" type="button" data-i18n="desk.conversation">Conversation</button>
          <button class="button button--ghost button--sm" id="desk-open-incident" type="button" data-i18n="desk.incident">Incident</button>
          <button class="button button--ghost button--sm" id="desk-followup" type="button" data-i18n="desk.followUp">Create follow-up</button>
        </div>
        <div class="desk-review-bar" id="desk-review-bar" hidden>
          <button class="button button--primary button--sm" id="desk-approve-btn" type="button" data-i18n="desk.approve">Approve & close</button>
          <button class="button button--secondary button--sm" id="desk-rework-btn" type="button" data-i18n="desk.rework">Request rework</button>
        </div>

        <div class="desk-work-context" id="desk-work-context"></div>
        <div id="desk-duplicate-suggestions" hidden></div>

        <div class="desk-section" id="desk-checklist-section">
          <div class="desk-section__head">
            <h3 data-i18n="desk.fieldChecklist">Field checklist</h3>
            <span id="desk-checklist-progress" class="mono" style="font-size:11px;color:var(--muted)">0/0</span>
          </div>
          <div class="checklist-items" id="desk-checklist-items"></div>
          <form class="checklist-add" id="desk-checklist-form">
            <input name="label" maxlength="200" data-i18n-placeholder="desk.addTaskPlaceholder" placeholder="Add field task…" aria-label="Add checklist item" />
            <button type="submit" class="button button--ghost button--sm" data-i18n="desk.addBtn">Add</button>
          </form>
        </div>

        ${reportLogMarkup}

        <details class="report-log" id="desk-audit-details">
          <summary data-i18n="desk.activityTimeline">Activity timeline</summary>
          <div class="timeline-list" id="desk-audit-list" style="margin-top:8px"></div>
        </details>
      </div>
    </section>
  </div>`;

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function queueDeadline(order) {
  if (['resolved', 'closed'].includes(order.status)) return NaN;
  return order.dueAt
    ? Date.parse(order.dueAt)
    : Date.parse(order.createdAt) + (SLA_MINUTES[order.priority] || 1440) * 60_000;
}

function escapeHtml(text) {
  const node = document.createElement('span');
  node.textContent = String(text || '');
  return node.innerHTML.replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

export function mountDispatchDesk(section, { assign, edit, thread, openIncidents, onRefresh, getCurrentUserId, onCreateAtAddress, onToast, getUserRole }) {
  const find = (id) => section.querySelector('#desk-' + id);
  const layout = find('layout');
  const list = find('list');
  const crew = find('crew');
  const search = find('search');
  const districtFilter = find('district-filter');
  const selectReportLog = mountReportLog(section.querySelector('.report-log'));
  const addr360Form = find('addr360-form');
  const addr360Input = find('addr360-input');
  const addr360Card = find('addr360-card');

  let orders = [];
  let latestQueue = [];
  let crews = [];
  let outages = [];
  let locations = [];
  let assets = [];
  let selected = '';
  const menu = find('filter-menu');
  const filters = Object.fromEntries([...menu.querySelectorAll('select')].map(field => [field.id.slice('desk-filter-'.length), field]));
  let pending = false;
  let map;
  let orderLayer;
  let outageLayer;
  let crewLayer;
  let assetLayer;
  let mapSignature = '';
  let lastFocus = '';
  let detailKey = '';
  let listKey = '';
  let inspectorOrderId = '';
  let addressRequest = 0;
  let addressMarker = null;
  let disposeQueueEmpty = () => {};
  const layerState = { workOrders: true, outages: true, crews: true, assets: false };

  const inspectorEmptyEl = find('empty-inspector');
  if (inspectorEmptyEl) {
    mountHairlineEmpty(inspectorEmptyEl, inspectorEmptyEl.textContent.trim());
  }

  // Resizable panels (Queue & Inspector)
  section.querySelectorAll('.desk-resizer').forEach((handle) => {
    const queueHandle = handle.dataset.resize === 'queue';
    const property = queueHandle ? '--desk-queue-width' : '--desk-inspector-width';
    const paneWidth = () => handle[queueHandle ? 'previousElementSibling' : 'nextElementSibling'].getBoundingClientRect().width;
    const resize = (width) => {
      const limits = queueHandle ? [205, 440] : [245, 480];
      layout.style.setProperty(property, `${Math.max(limits[0], Math.min(limits[1], width))}px`);
      handle.setAttribute('aria-valuenow', String(Math.round(paneWidth())));
    };
    handle.addEventListener('focus', () => handle.setAttribute('aria-valuenow', String(Math.round(paneWidth()))));
    handle.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      resize(paneWidth() + (event.key === 'ArrowRight' ? 12 : -12) * (queueHandle ? 1 : -1));
    });
    handle.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      handle.classList.add('is-dragging');
      handle.setPointerCapture(event.pointerId);
      const start = event.clientX;
      const initialWidth = paneWidth();
      const onMove = (next) => resize(initialWidth + (next.clientX - start) * (queueHandle ? 1 : -1));
      const onUp = () => {
        handle.classList.remove('is-dragging');
        handle.removeEventListener('pointermove', onMove);
      };
      handle.addEventListener('pointermove', onMove);
      handle.addEventListener('lostpointercapture', onUp, { once: true });
    });
  });

  const expand = find('expand');
  expand.onclick = () => {
    const active = section.classList.toggle('desk-map-expanded');
    expand.dataset.i18n = active ? 'desk.restorePanes' : 'desk.expandMap';
    expand.textContent = t(expand.dataset.i18n);
    expand.setAttribute('aria-pressed', String(active));
    setTimeout(() => map?.invalidateSize(), 60);
  };

  section.querySelector('#incident-register').onclick = () => openIncidents?.(selected);
  find('open-incident').onclick = () => {
    const item = orders.find((r) => r.id === selected);
    openIncidents?.(selected, item?.incidentId || '');
  };

  section.querySelectorAll('[data-desk-layer]').forEach((cb) => {
    cb.addEventListener('change', () => {
      layerState[cb.dataset.deskLayer] = cb.checked;
      mapSignature = '';
      draw();
    });
  });

  districtFilter.addEventListener('change', () => {
    mapSignature = '';
    draw();
  });

  document.addEventListener('keydown', (event) => {
    if (!section.classList.contains('is-active') || document.querySelector('dialog[open]') ||
        event.ctrlKey || event.altKey || event.metaKey || event.target.closest('input,textarea,select,[contenteditable]')) return;
    if (event.key === '/') { event.preventDefault(); search.focus(); }
    if (event.key === 'Escape' && section.classList.contains('desk-map-expanded')) expand.click();
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && list.contains(event.target)) {
      const rows = [...list.querySelectorAll('[data-order]')];
      const current = rows.findIndex((row) => row.dataset.order === selected);
      const next = rows[current + (event.key === 'ArrowDown' ? 1 : -1)];
      if (next) {
        event.preventDefault();
        choose(next.dataset.order);
        list.querySelector(`[data-order="${selected}"]`)?.focus();
      }
    }
  });

  function closeAddress(restoreFocus = false) {
    addressRequest += 1;
    addr360Card.hidden = true;
    addressMarker?.remove();
    addressMarker = null;
    lastFocus = '';
    mapSignature = '';
    draw();
    if (restoreFocus) addr360Input.focus();
  }

  function choose(id) {
    selected = id;
    if (!addr360Card.hidden) closeAddress();
    else draw();
  }

  async function loadInspectorExtras(order) {
    const checklistWrap = find('checklist-items');
    const progressEl = find('checklist-progress');
    const dupWrap = find('duplicate-suggestions');
    const auditWrap = find('audit-list');
    if (!order) return;

    // 1. Load Checklist
    try {
      const items = await getWorkOrderChecklist(order.id);
      if (selected !== order.id) return;
      const done = items.filter((c) => c.completed).length;
      progressEl.textContent = `${done}/${items.length}`;
      if (!items.length) {
        checklistWrap.replaceChildren(el('p', 'No field tasks yet.', 'report-log-feedback'));
      } else {
        checklistWrap.replaceChildren(...items.map((item) => {
          const row = el('label', undefined, `checklist-row${item.completed ? ' is-done' : ''}`);
          const cb = document.createElement('input');
          cb.type = 'checkbox';
          cb.checked = item.completed;
          cb.onchange = async () => {
            const nextChecked = Boolean(cb.checked);
            cb.disabled = true;
            try {
              const latestOrder = orders.find((r) => r.id === order.id) || order;
              const updated = await toggleWorkOrderChecklistItem(order.id, item.id, nextChecked, latestOrder.revision ?? 1);
              if (updated?.workOrderRevision) latestOrder.revision = updated.workOrderRevision;
              await onRefresh?.();
              await loadInspectorExtras(orders.find((r) => r.id === order.id) || latestOrder);
            } catch (error) {
              cb.checked = !nextChecked;
              progressEl.textContent = error.message || 'Update failed';
              if (error.status === 409) {
                await onRefresh?.();
                await loadInspectorExtras(orders.find((r) => r.id === order.id) || order);
              }
            } finally { cb.disabled = false; }
          };
          row.append(cb, el('span', item.label));
          return row;
        }));
      }
    } catch {
      checklistWrap.replaceChildren(el('p', 'Checklist unavailable.', 'report-log-feedback'));
    }

    // 2. Smart Duplicate / Related Incident Suggestions (only if not already linked to an incident)
    dupWrap.hidden = true;
    dupWrap.replaceChildren();
    if (!order.incidentId) {
      try {
        const history = await getAddressHistory({
          address: order.address,
          district: order.district,
          category: order.category,
          lat: order.location?.lat ?? '',
          lng: order.location?.lng ?? '',
          assetId: order.assetId || ''
        });
        if (selected !== order.id) return;
        const candidates = history.candidates || [];
        if (candidates.length) {
          dupWrap.hidden = false;
          const top = candidates[0];
          const card = el('div', undefined, 'duplicate-card');
          const head = el('div', undefined, 'duplicate-card__head');
          head.append(
            el('strong', `Possible related incident: ${top.reference}`),
            el('span', `${top.score}% match`, 'mono')
          );
          const title = el('div', top.title);
          const reasons = el('div', undefined, 'duplicate-reasons');
          top.reasons.forEach((reason) => reasons.append(el('span', reason, 'duplicate-reason')));
          const linkBtn = el('button', 'Link work order to incident', 'button button--secondary button--sm');
          linkBtn.type = 'button';
          linkBtn.onclick = async () => {
            linkBtn.disabled = true;
            try {
              const incDetail = await getIncidentDetail(top.id);
              await mutateIncident(top.id, { action: 'link', orderId: order.id, revision: incDetail.revision });
              await onRefresh?.();
              openIncidents?.(order.id, top.id);
            } catch (error) {
              linkBtn.disabled = false;
              linkBtn.textContent = error.message;
            }
          };
          card.append(head, title, reasons, linkBtn);
          dupWrap.append(card);
        }
      } catch {
        // Ignore offline/demo errors
      }
    }

    // 3. Activity timeline
    try {
      const events = await getWorkOrderAudit(order.id);
      if (selected !== order.id) return;
      if (!events.length) {
        auditWrap.replaceChildren(el('p', 'No activity events recorded.', 'report-log-feedback'));
      } else {
        auditWrap.replaceChildren(...events.slice(0, 10).map((ev) => {
          const item = el('div', undefined, 'timeline-item');
          item.append(
            el('strong', `${ev.action.replaceAll('_', ' ')} · ${ev.actor?.displayName || 'System'}`),
            el('small', formatOrgDateTime(ev.createdAt, appConfig.timezone))
          );
          return item;
        }));
      }
    } catch {
      auditWrap.replaceChildren();
    }
  }

  find('checklist-form').onsubmit = async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const label = form.elements.label.value.trim();
    const order = orders.find((r) => r.id === selected);
    if (!label || !order) return;
    form.elements.label.disabled = true;
    try {
      const created = await addWorkOrderChecklistItem(order.id, label, order.revision ?? 1);
      if (created?.workOrderRevision) order.revision = created.workOrderRevision;
      form.reset();
      await onRefresh?.();
      await loadInspectorExtras(orders.find((r) => r.id === order.id) || order);
    } catch (error) {
      find('checklist-progress').textContent = error.message || 'Could not add task';
      if (error.status === 409) {
        await onRefresh?.();
        await loadInspectorExtras(orders.find((r) => r.id === order.id) || order);
      }
    } finally {
      form.elements.label.disabled = false;
    }
  };

  function renderMapLayers(queue) {
    if (!map) return;
    orderLayer.clearLayers();
    outageLayer.clearLayers();
    crewLayer.clearLayers();
    assetLayer.clearLayers();

    const zoom = map.getZoom();

    // 1. Work Orders (with simple grid clustering when zoomed out < 14 and > 4 items)
    if (layerState.workOrders) {
      const mappable = queue.filter((r) => r.location);
      if (zoom < 14 && mappable.length > 4) {
        const cellDeg = zoom < 11 ? 0.04 : 0.012;
        const clusters = new Map();
        for (const row of mappable) {
          const key = `${Math.floor(row.location.lat / cellDeg)}:${Math.floor(row.location.lng / cellDeg)}`;
          const bucket = clusters.get(key) || [];
          bucket.push(row);
          clusters.set(key, bucket);
        }
        for (const group of clusters.values()) {
          if (group.length === 1) {
            const row = group[0];
            const active = row.id === selected;
            L.circleMarker([row.location.lat, row.location.lng], {
              radius: active ? 9 : 6,
              color: '#FFFFFF',
              weight: 2,
              fillColor: active ? '#B42318' : row.priority === 'critical' ? '#B42318' : '#176B87',
              fillOpacity: 1
            }).bindTooltip(el('span', `${row.reference} · ${row.category}`))
              .on('click', () => choose(row.id))
              .addTo(orderLayer);
          } else {
            const avgLat = group.reduce((s, r) => s + r.location.lat, 0) / group.length;
            const avgLng = group.reduce((s, r) => s + r.location.lng, 0) / group.length;
            const icon = L.divIcon({
              className: 'map-cluster',
              html: `<span>${group.length}</span>`,
              iconSize: [30, 30],
              iconAnchor: [15, 15]
            });
            L.marker([avgLat, avgLng], { icon })
              .bindTooltip(el('span', `${group.length} work orders — click to zoom`))
              .on('click', () => map.setView([avgLat, avgLng], Math.min(16, zoom + 2)))
              .addTo(orderLayer);
          }
        }
      } else {
        for (const row of mappable) {
          const active = row.id === selected;
          L.circleMarker([row.location.lat, row.location.lng], {
            radius: active ? 10 : 7,
            color: '#FFFFFF',
            weight: 2,
            fillColor: active ? '#B42318' : row.priority === 'critical' ? '#B42318' : row.priority === 'high' ? '#A66321' : '#176B87',
            fillOpacity: 1
          }).bindTooltip(el('span', `${row.reference} · ${row.category} · ${row.address}`))
            .on('click', () => choose(row.id))
            .addTo(orderLayer);
        }
      }
    }

    // 2. Active Outages
    if (layerState.outages) {
      outages.filter((o) => o.location && !['resolved', 'cancelled'].includes(o.status)).forEach((o) => {
        L.circleMarker([o.location.lat, o.location.lng], {
          radius: 12,
          color: '#B42318',
          weight: 2,
          fillColor: '#B42318',
          fillOpacity: 0.22
        }).bindPopup(`<strong>${escapeHtml(o.title)}</strong><br>${escapeHtml(o.address)}<br>${o.outageType === 'planned' ? 'Planned' : 'Emergency'} · ${o.impactedCustomers} customers`)
          .addTo(outageLayer);
      });
    }

    // 3. Field Crews (with staleness & accuracy transparency)
    if (layerState.crews) {
      locations.filter((loc) => loc.location && loc.crewId).forEach((loc) => {
        const ageMin = Math.round((Date.now() - new Date(loc.recordedAt).getTime()) / 60_000);
        const stale = ageMin > 240;
        const label = (loc.crewName || loc.displayName || 'CR').split(/\s+/).map((p) => p[0]).join('').slice(0, 2).toUpperCase();
        const icon = L.divIcon({
          className: `map-marker ${stale ? 'map-marker--crew-stale' : 'map-marker--crew'}`,
          html: `<span>${escapeHtml(label)}</span>`,
          iconSize: [24, 24],
          iconAnchor: [12, 12]
        });
        L.marker([loc.location.lat, loc.location.lng], { icon })
          .bindPopup(
            `<strong>${escapeHtml(loc.crewName || loc.displayName)}</strong><br>` +
            `${escapeHtml(loc.crewStatus || 'active')} · ${Number(loc.activeAssignments || 0)} open<br>` +
            `GPS ${stale ? 'STALE' : 'Updated'} ${ageMin}m ago${loc.accuracy ? ` (±${Math.round(loc.accuracy)}m)` : ''}`
          )
          .addTo(crewLayer);
      });
    }

    // 4. Network Assets
    if (layerState.assets) {
      assets.filter((a) => a.location).forEach((a) => {
        const icon = L.divIcon({
          className: 'map-marker map-marker--asset',
          html: `<span>${escapeHtml(a.type.slice(0, 1).toUpperCase())}</span>`,
          iconSize: [20, 20],
          iconAnchor: [10, 10]
        });
        L.marker([a.location.lat, a.location.lng], { icon })
          .bindPopup(`<strong>${escapeHtml(a.code)}</strong><br>${escapeHtml(a.name)}<br>Condition: ${escapeHtml(a.condition)}`)
          .addTo(assetLayer);
      });
    }
  }

  function draw() {
    if (!section.classList.contains('is-active')) return;
    const canReview = ['admin', 'supervisor'].includes(getUserRole?.());
    const open = orders.filter((item) => !['resolved', 'closed'].includes(item.status)
      || canReview && item.status === 'resolved' && item.supervisorReviewStatus === 'pending');

    // Populate district filter choices dynamically (compare actual values, not just count)
    const districts = [...new Set(open.map((o) => o.district).filter(Boolean))].sort();
    const currentDistrict = districtFilter.value;
    const existingDistrictValues = [...districtFilter.options].slice(1).map((o) => o.value).join('\0');
    if (existingDistrictValues !== districts.join('\0')) {
      const districtOptions = [new Option(t('desk.allDistricts'), ''), ...districts.map((d) => new Option(d, d))];
      districtFilter.replaceChildren(...districtOptions);
      districtFilter.value = districts.includes(currentDistrict) ? currentDistrict : '';
    }

    const query = search.value.trim().toLowerCase();
    const uid = getCurrentUserId?.() || '';
    const now = Date.now();
    const queue = open.filter((item) =>
      (!filters.assignment.value || Boolean(item.assignedCrewId) === (filters.assignment.value === 'assigned')) &&
      (!filters.priority.value || (filters.priority.value === 'urgent'
        ? ['high', 'critical'].includes(item.priority) : item.priority === filters.priority.value)) &&
      (!filters.status.value || item.status === filters.status.value) &&
      (!filters.service.value || (item.serviceDomain || 'water_supply') === filters.service.value) &&
      (!filters.sla.value || (filters.sla.value === 'overdue' ? queueDeadline(item) < now : queueDeadline(item) >= now)) &&
      (!filters.personal.value || (uid && item.assignedDispatcherId === uid)) &&
      (!districtFilter.value || item.district === districtFilter.value) &&
      [item.address, item.district, item.category, localizedCategory(item.category), item.reference, item.description, item.reporterName]
        .filter(Boolean).join(' ').toLowerCase().includes(query)
    ).sort((a, b) =>
      PRIORITIES.indexOf(b.priority) - PRIORITIES.indexOf(a.priority) ||
      a.createdAt.localeCompare(b.createdAt) ||
      a.id.localeCompare(b.id)
    );

    const item = queue.find((row) => row.id === selected) || queue[0];
    selected = item?.id || '';
    selectReportLog(item);
    find('count').textContent = String(queue.length);

    const rowDetails = queue.map((order) => ({
      order,
      due: queueDeadline(order),
      updated: formatRelativeTime(order.updatedAt, now, getLang())
    }));
    const rowsKey = JSON.stringify([
      selected, getLang(), appConfig.timezone,
      rowDetails.map(({ order, due, updated }) => [
        order.id, order.address, order.district, order.category, order.description, order.reference,
        order.priority, order.status, order.assignedCrewId, due, due < now, updated
      ]),
      crews.map((c) => [c.id, c.name])
    ]);
    if (rowsKey !== listKey) {
      const focusedId = document.activeElement?.dataset.order;
      listKey = rowsKey;
      const crewNames = new Map(crews.map(c => [c.id, c.name]));
      const shortDate = new Intl.DateTimeFormat(localeTag(), { timeZone: appConfig.timezone, month: 'short', day: 'numeric' });
      const shortTime = new Intl.DateTimeFormat(localeTag(), { timeZone: appConfig.timezone, hour: 'numeric', minute: '2-digit' });
      const today = shortDate.format(now);
      const rows = rowDetails.map(({ order: row, due, updated }) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'desk-row';
        button.dataset.order = row.id;
        button.dataset.priority = row.priority;
        button.setAttribute('aria-pressed', String(row.id === selected));

        const identity = el('span', '', 'desk-row-identity');
        const address = el('span', row.address || t('desk.rowNoAddress'), 'desk-row-address');
        address.title = row.address || '';
        identity.append(address, el('span', localizedCategory(row.category), 'desk-row-category'));

        const timing = el('span', '', 'desk-row-timing');
        timing.append(el('span', localizedPriority(row.priority), `desk-priority ${row.priority}`));
        if (Number.isFinite(due)) {
          const overdue = due < now;
          const dueDay = shortDate.format(due);
          const shortDeadline = dueDay === today ? shortTime.format(due) : dueDay;
          const deadline = el('time', overdue ? t('desk.rowOverdue') : `${t('filters.due')} ${shortDeadline}`,
            overdue ? 'desk-row-overdue' : 'desk-row-due');
          deadline.dateTime = new Date(due).toISOString();
          deadline.title = formatOrgDateTime(deadline.dateTime, appConfig.timezone);
          timing.append(deadline);
        }
        button.append(identity, timing);
        if (row.description) button.append(el('span', row.description, 'desk-row-issue'));

        const operation = el('span', '', 'desk-row-operation');
        const crewName = row.assignedCrewId ? crewNames.get(row.assignedCrewId) || t('filters.hasCrew') : t('desk.waiting');
        const assignment = el('span', crewName, 'desk-row-crew');
        assignment.title = crewName;
        operation.append(el('span', localizedStatus(row.status), 'desk-row-status'), assignment);
        const reference = el('span', row.reference, 'desk-row-meta');
        reference.title = [row.district, updated].filter(Boolean).join(' · ');
        button.append(operation, reference);
        button.onclick = () => choose(row.id);
        return button;
      });
      list.replaceChildren(...rows);
      disposeQueueEmpty();
      disposeQueueEmpty = () => {};
      if (focusedId) rows.find((row) => row.dataset.order === focusedId)?.focus({ preventScroll: true });
      if (!queue.length) {
        const emptyWrap = el('div', '', 'desk-empty');
        list.append(emptyWrap);
        disposeQueueEmpty = mountHairlineEmpty(emptyWrap, open.length ? t('desk.noMatching') : t('desk.noOpen'));
      }
    }

    find('file').hidden = !item || !addr360Card.hidden;
    find('empty-inspector').hidden = Boolean(item) || !addr360Card.hidden;

    latestQueue = queue;
    if (!map) {
      map = L.map(find('map'), { scrollWheelZoom: true, zoomControl: false }).setView(appConfig.city.center, appConfig.city.zoom);
      L.control.zoom({ position: 'bottomright' }).addTo(map);
      L.tileLayer(appConfig.map.tileUrl, { maxZoom: 19, attribution: escapeHtml(appConfig.map.tileAttribution) }).addTo(map);
      map.attributionControl.setPrefix(false);
      const mapSize = new ResizeObserver(([entry]) => {
        if (entry.contentRect.width && entry.contentRect.height) map.invalidateSize({ animate: false });
      });
      mapSize.observe(find('map'));
      outageLayer = L.layerGroup().addTo(map);
      assetLayer = L.layerGroup().addTo(map);
      orderLayer = L.layerGroup().addTo(map);
      crewLayer = L.layerGroup().addTo(map);
      map.on('zoomend', () => renderMapLayers(latestQueue));
    }
    requestAnimationFrame(() => {
      if (find('map').clientWidth) map.invalidateSize({ animate: false });
    });

    const spatialKey = JSON.stringify([
      selected,
      layerState,
      districtFilter.value,
      queue.map((r) => [r.id, r.location, r.priority, r.reference]),
      outages.map((o) => [o.id, o.status, o.location]),
      assets.map((a) => [a.id, a.condition, a.location]),
      locations.map((l) => [l.userId, l.recordedAt])
    ]);
    if (spatialKey !== mapSignature) {
      mapSignature = spatialKey;
      renderMapLayers(queue);
      const focus = JSON.stringify([selected, item?.location]);
      if (focus !== lastFocus && addr360Card.hidden) {
        lastFocus = focus;
        if (item?.location) map.setView([item.location.lat, item.location.lng], 15, { animate: false });
        else map.setView(appConfig.city.center, appConfig.city.zoom, { animate: false });
      }
    }

    if (!item) {
      detailKey = '';
      inspectorOrderId = '';
      return;
    }

    find('ref').textContent = item.reference;
    find('ref').title = `${t('desk.revision', 'Revision')} ${item.revision || 1}`;
    find('status').textContent = `${localizedStatus(item.status)} · ${formatRelativeTime(item.updatedAt, Date.now(), getLang())}`;
    find('title').textContent = localizedCategory(item.category);
    find('address').textContent = [item.address, item.district].filter(Boolean).join(' · ');
    find('coords').textContent = item.location
      ? `${item.location.lat.toFixed(5)}, ${item.location.lng.toFixed(5)}`
      : t('desk.coordinatesPending', 'Coordinates pending');
    find('description').textContent = item.description;
    find('open-incident').textContent = item.incidentId ? t('desk.linkedIncident', 'Open linked incident') : t('desk.coordinateIncident', 'Coordinate incident');

    const source = item.source || 'phone';
    const workContext = [localizedDomain(item.serviceDomain || 'water_supply'), localizedWorkType(item.workType || 'emergency'),
      t('desk.source.' + source, source.replaceAll('_', ' '))];
    const context = find('work-context');
    context.replaceChildren(el('p', workContext.join(' · ')));
    if (item.holdReason) context.append(el('p', t('desk.hold.' + item.holdReason, item.holdReason.replaceAll('_', ' ')), 'desk-work-context__attention'));
    if (item.followUpRequired) context.append(el('p', t('desk.followUpFlagged', 'Follow-up required')));
    if (item.supervisorReviewStatus && item.supervisorReviewStatus !== 'not_required') {
      context.append(el('p', t('desk.review.' + item.supervisorReviewStatus, item.supervisorReviewStatus.replaceAll('_', ' '))));
    }
    const reviewBar = find('review-bar');
    if (reviewBar) {
      const role = getUserRole?.() || 'dispatcher';
      reviewBar.hidden = !(['supervisor', 'admin'].includes(role) && item.status === 'resolved' && item.supervisorReviewStatus === 'pending');
    }

    find('assignment').hidden = item.status === 'resolved';
    find('assign').classList.toggle('button--primary', !item.assignedCrewId);
    find('assign').classList.toggle('button--secondary', Boolean(item.assignedCrewId));
    find('assign').textContent = t(item.assignedCrewId ? 'desk.reassignCrew' : 'desk.assignCrew');
    const key = JSON.stringify([item.id, item.assignedCrewId, item.revision, getLang(), crews.map((c) => [c.id, c.name, c.status])]);
    if (key !== detailKey) {
      detailKey = key;
      crew.replaceChildren(new Option(t('desk.selectCrew'), ''));
      for (const c of crews.filter((c) => c.status !== 'offline' || c.id === item.assignedCrewId)) {
        const option = new Option(`${c.name} · ${localizedStatus(c.status)}`, c.id);
        option.disabled = c.status === 'offline';
        crew.add(option);
      }
      crew.value = item.assignedCrewId || '';
    }
    find('assign').disabled = pending || !crew.value || crew.value === item.assignedCrewId;

    if (inspectorOrderId !== item.id) {
      inspectorOrderId = item.id;
      loadInspectorExtras(item);
    }
  }

  search.addEventListener('input', draw);
  menu.addEventListener('change', draw);
  crew.onchange = draw;
  find('edit').onclick = () => {
    const item = orders.find((r) => r.id === selected);
    if (item) edit(item);
  };
  find('thread').onclick = () => thread(selected);
  find('followup').onclick = async () => {
    const item = orders.find((r) => r.id === selected);
    if (!item) return;
    try {
      const created = await createFollowUpWorkOrder(item.id, {});
      onToast?.(`Follow-up work order ${created.reference} created.`);
      await onRefresh?.();
    } catch (e) { onToast?.(e.message, 'error'); }
  };
  find('approve-btn').onclick = async () => {
    const item = orders.find((r) => r.id === selected);
    if (!item) return;
    try {
      await reviewWorkOrder(item.id, { expectedRevision: item.revision, decision: 'approved', notes: 'Approved by supervisor' });
      onToast?.(`${item.reference} approved and closed.`);
      await onRefresh?.();
    } catch (e) { onToast?.(e.message, 'error'); }
  };
  find('rework-btn').onclick = async () => {
    const item = orders.find((r) => r.id === selected);
    if (!item) return;
    try {
      await reviewWorkOrder(item.id, { expectedRevision: item.revision, decision: 'rework_requested', notes: 'Rework requested' });
      onToast?.(`${item.reference} returned for rework.`);
      await onRefresh?.();
    } catch (e) { onToast?.(e.message, 'error'); }
  };

  function showAddressResult() {
    addr360Card.hidden = false;
    find('file').hidden = true;
    find('empty-inspector').hidden = true;
    if (section.classList.contains('desk-map-expanded')) expand.click();
    addr360Card.querySelector('#addr360-close')?.addEventListener('click', () => closeAddress(true));
    addr360Card.focus();
  }

  async function inspectAddress360({ address, gisAddressId = '', district = '' }) {
    const request = ++addressRequest;
    const ru = getLang() === 'ru';
    try {
      const ctx = await getGisAddressContext({ address, gisAddressId, district });
      if (request !== addressRequest || !section.classList.contains('is-active')) return;
      const activeOut = ctx.activeOutages?.[0] || null;
      const restoredOut = ctx.restoredOutages?.[0] || null;
      addressMarker?.remove();
      addressMarker = null;
      if (ctx.location && map) {
        const coordinates = [ctx.location.lat, ctx.location.lng];
        addressMarker = L.circleMarker(coordinates, { radius: 10, color: '#fff', weight: 2, fillColor: '#176b87', fillOpacity: 1 })
          .bindTooltip(el('span', ctx.catalogAddress?.address || address)).addTo(map);
        map.setView(coordinates, 16);
      }

      if (ctx.ambiguous && (ctx.ambiguousMatches || []).length > 1) {
        addr360Card.innerHTML = `
          <div class="addr360-head">
            <div>
              <strong>${escapeHtml(ru ? 'Уточните район (неоднозначный адрес)' : 'Choose a service address')}</strong>
              <small>${escapeHtml(address)}</small>
            </div>
            <button type="button" class="icon-button" id="addr360-close" aria-label="${ru ? 'Закрыть' : 'Close'}">×</button>
          </div>
          <div class="addr360-ambiguous">
            ${ctx.ambiguousMatches.map((m) => `
              <button type="button" class="button button--secondary button--sm" data-pick-gis="${escapeHtml(m.canonicalId || m.externalId)}" data-pick-dist="${escapeHtml(m.district)}" data-pick-addr="${escapeHtml(m.address)}">
                ${escapeHtml(m.address)} · <b>${escapeHtml(m.district)}</b> (${escapeHtml(m.districtGroup || '')})
              </button>
            `).join('')}
          </div>
        `;
        showAddressResult();
        addr360Card.querySelectorAll('[data-pick-gis]').forEach((btn) => {
          btn.addEventListener('click', () => inspectAddress360({
            address: btn.dataset.pickAddr,
            gisAddressId: btn.dataset.pickGis,
            district: btn.dataset.pickDist
          }));
        });
        return;
      }

      const histWoCount = ctx.historical?.totalWorkOrders ?? ctx.historical?.workOrders?.length ?? 0;
      const districtOutCount = ctx.districtWideEvents?.outages?.length || 0;
      const nearbyWoCount = ctx.nearbyOperational?.workOrders?.length || 0;
      const restoreAt = activeOut?.revisedRestoreAt || activeOut?.estimatedRestoreAt;

      addr360Card.innerHTML = `
        <div class="addr360-head">
          <div>
            <strong>${escapeHtml(ctx.catalogAddress?.address || address)}</strong>
            <small>${escapeHtml(ctx.district || appConfig.city.name || (ru ? 'Территория обслуживания' : 'Service area'))}</small>
          </div>
          <button type="button" class="icon-button" id="addr360-close" aria-label="${ru ? 'Закрыть' : 'Close'}">×</button>
        </div>
        ${activeOut ? `
          <div class="addr360-outage-alert">
            <strong>${escapeHtml(activeOut.title)}</strong>
            <div>${escapeHtml(ru ? 'Восстановление' : 'Restoration')} · ${escapeHtml(restoreAt ? formatOrgDateTime(restoreAt, appConfig.timezone) : (ru ? 'Уточняется' : 'Time pending'))}${activeOut.waterTankerSchedule ? ` · ${escapeHtml(activeOut.waterTankerSchedule)}` : ''}</div>
            <button type="button" class="button button--primary button--sm" id="addr360-log-enq">${escapeHtml(ru ? 'Записать обращение по отключению' : 'Log outage enquiry')}</button>
          </div>
        ` : restoredOut ? `
          <div class="addr360-restored">
            ✓ <strong>${escapeHtml(ru ? 'Водоснабжение по этому дому уже восстановлено' : 'Water service already restored at this building')}</strong>
            <small>${escapeHtml(restoredOut.title)}${restoredOut.buildingRestoredAt ? ` · ${escapeHtml(formatOrgDateTime(restoredOut.buildingRestoredAt, appConfig.timezone))}` : ''}</small>
          </div>
        ` : `<div class="addr360-ok">✓ ${escapeHtml(ru ? 'По этому зданию активных отключений нет.' : 'No active outage affecting this building.')}</div>`}
        <details class="addr360-more">
          <summary>${ru ? 'История и связанные записи' : 'Address history and related records'}</summary>
          <div class="addr360-meta">
          <span>${escapeHtml(ru ? 'Открытые наряды' : 'Open orders')}: <b>${ctx.activeWorkOrders?.length || 0}</b></span>
          <span>${escapeHtml(ru ? 'История дома' : 'Past orders')}: <b>${histWoCount}</b></span>
          <span>${escapeHtml(ru ? 'Инциденты' : 'Incidents')}: <b>${ctx.incidents?.length || 0}</b></span>
          <span>${escapeHtml(ru ? 'Объекты рядом' : 'Assets')}: <b>${ctx.nearbyAssets?.length || 0}</b></span>
          <span>${escapeHtml(ru ? 'Абоненты' : 'Accounts')}: <b>${ctx.serviceAccounts?.length || 0}</b></span>
          ${nearbyWoCount ? `<span>${escapeHtml(ru ? 'Рядом' : 'Nearby')} ≤${escapeHtml(formatQuantity(150, 'distance', appConfig.measurementSystem, getLang()))}: <b>${nearbyWoCount}</b></span>` : ''}
          ${districtOutCount ? `<span>${escapeHtml(ru ? 'По району' : 'District-wide')}: <b>${districtOutCount}</b></span>` : ''}
        </div>
        </details>
        <div class="inline-actions addr360-actions">
          <button type="button" class="button ${activeOut ? 'button--secondary' : 'button--primary'} button--sm" id="addr360-create-wo">${escapeHtml(ru ? 'Создать заявку по адресу' : 'Create work order here')}</button>
        </div>
      `;
      showAddressResult();
      addr360Card.querySelector('#addr360-log-enq')?.addEventListener('click', async () => {
        if (!activeOut) return;
        try {
          await logOutageEnquiry(activeOut.id, {
            source: 'phone',
            callerName: ru ? 'Обращение жителя (тел.)' : 'Resident enquiry',
            address: ctx.catalogAddress?.address || address,
            note: ru ? 'Подтверждено активное отключение и сообщён ETA из карточки адреса 360°.' : 'Confirmed active outage & shared restoration ETA from 360° lookup.'
          });
          onToast?.(ru ? 'Обращение зафиксировано в карточке отключения.' : 'Resident enquiry recorded on active outage.');
          await onRefresh?.();
        } catch (e) { onToast?.(e.message, 'error'); }
      });
      addr360Card.querySelector('#addr360-create-wo')?.addEventListener('click', () => {
        closeAddress();
        onCreateAtAddress?.({
          address: ctx.catalogAddress?.address || address,
          district: ctx.district || '',
          location: ctx.location || null
        });
      });
    } catch (e) {
      onToast?.(e.message, 'error');
    }
  }

  addr360Form?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const q = addr360Input.value.trim();
    if (q.length < 2) { closeAddress(); return; }
    await inspectAddress360({ address: q });
  });
  find('assign').onclick = async (event) => {
    const item = orders.find((r) => r.id === selected);
    if (!item) return;
    pending = true;
    try {
      await assign(selected, crew.value, event.currentTarget, item.revision);
    } finally {
      pending = false;
      draw();
    }
  };

  return {
    update(snapshot) {
      orders = snapshot.workOrders || [];
      crews = snapshot.crews || [];
      outages = snapshot.outages || [];
      locations = snapshot.locations || [];
      assets = snapshot.assets || [];
      draw();
    },
    selectOrder(id) {
      search.value = '';
      districtFilter.value = '';
      clearFilters(menu);
      menu.dispatchEvent(new Event('change', { bubbles: true }));
      choose(id);
    },
    localize() {
      draw();
    }
  };
}
