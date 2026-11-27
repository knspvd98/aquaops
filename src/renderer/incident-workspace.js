import L from 'leaflet';
import { localDateTime, localDateTimeToIso } from '../../server/lib/regional.mjs';
import { appConfig } from './config.js';
import { formatOrgDateTime } from './i18n.js';
import {
  INCIDENT_STATUS_LABELS,
  PRIORITIES,
  PRIORITY_LABELS,
  WORK_ORDER_CATEGORIES,
  formatRelativeTime
} from './domain.js';
import { getIncidentDetail, getIncidentsList, mutateIncident } from './data-store.js';

export const incidentWorkspaceMarkup = `
  <div class="incident-workspace" id="incident-workspace">
    <aside class="incident-list-pane" aria-label="Incident register list">
      <header class="incident-list-head">
        <h2>Incidents</h2>
        <button type="button" class="button button--primary button--sm" id="inc-new-toggle">New incident</button>
      </header>
      <div class="incident-list-filters">
        <input type="search" id="inc-search" placeholder="Search ref, title, address, district…" aria-label="Search incidents" />
        <div class="incident-list-filters__row">
          <select id="inc-filter-status" aria-label="Filter by status">
            <option value="active">Active</option>
            <option value="all">All statuses</option>
            <option value="reported">Reported</option>
            <option value="verified">Verified</option>
            <option value="assigned">Assigned</option>
            <option value="in_progress">In progress</option>
            <option value="awaiting_resources">Awaiting resources</option>
            <option value="resolved">Resolved</option>
            <option value="closed">Closed</option>
            <option value="reopened">Reopened</option>
            <option value="cancelled">Cancelled</option>
          </select>
          <select id="inc-filter-priority" aria-label="Filter by priority">
            <option value="all">All priorities</option>
            <option value="critical">Critical</option>
            <option value="high">High</option>
            <option value="normal">Normal</option>
            <option value="low">Low</option>
          </select>
        </div>
        <div class="incident-list-filters__row">
          <select id="inc-filter-assignee" aria-label="Filter by dispatcher">
            <option value="all">All dispatchers</option>
          </select>
          <input type="date" id="inc-filter-from" aria-label="From date" />
        </div>
      </div>

      <form id="inc-create-form" class="incident-card" style="margin:10px;border-color:var(--accent-border)" hidden>
        <h3>Open new incident</h3>
        <label class="field"><span>Incident title</span><input name="title" required maxlength="160" placeholder="e.g. Distribution main repair" /></label>
        <div class="incident-list-filters__row">
          <label class="field"><span>Category</span><select name="category"></select></label>
          <label class="field"><span>Priority</span><select name="priority"></select></label>
        </div>
        <label class="field"><span>Location / Address</span><input name="address" maxlength="240" placeholder="Primary affected address" /></label>
        <label class="field"><span>Description</span><textarea name="description" rows="2" maxlength="2000" placeholder="Operational summary"></textarea></label>
        <div class="inline-actions">
          <button type="submit" class="button button--primary button--sm">Open incident</button>
          <button type="button" class="button button--ghost button--sm" id="inc-create-cancel">Cancel</button>
        </div>
      </form>

      <div id="inc-suggest-banner" class="draft-banner" hidden></div>
      <div class="incident-list" id="inc-list"></div>
    </aside>

    <section class="incident-detail-pane" id="inc-detail-pane" aria-label="Incident workspace details">
      <div class="empty-state" id="inc-empty">
        <strong>Select or open an incident</strong>
        <p>Coordinate linked work orders, service interruptions, per-address restoration, and shift handovers here.</p>
      </div>

      <div id="inc-detail-body" hidden>
        <div class="conflict-banner" id="inc-conflict-banner" hidden>
          <strong>Concurrent update detected</strong>
          <span id="inc-conflict-text"></span>
          <div class="conflict-banner__actions">
            <button type="button" class="button button--secondary button--sm" id="inc-conflict-reload">Reload latest state</button>
          </div>
        </div>

        <article class="incident-header-card">
          <div class="incident-header-card__top">
            <div>
              <div class="inline-actions" style="margin-bottom:4px">
                <span id="inc-ref" class="mono" style="font-size:12px;color:var(--muted-strong)"></span>
                <span id="inc-status-pill" class="status-pill"></span>
                <span id="inc-priority-pill" class="priority-pill"></span>
                <span id="inc-rev" class="mono" style="font-size:11px;color:var(--muted)"></span>
              </div>
              <h2 id="inc-title"></h2>
            </div>
            <div class="inline-actions">
              <span role="status" aria-live="polite" id="inc-status-msg" style="font-size:11.5px;color:var(--muted)"></span>
              <button type="button" class="button button--ghost button--sm" id="inc-refresh">Refresh</button>
            </div>
          </div>
          <p id="inc-summary-line" style="margin:0;color:var(--muted-strong);font-size:12.5px"></p>
          <div class="incident-lifecycle-bar" id="inc-lifecycle-bar" aria-label="Lifecycle actions"></div>
        </article>

        <div class="incident-grid">
          <div class="incident-col">
            <article class="incident-card">
              <div class="desk-section__head">
                <h3>Operational details & resolution</h3>
              </div>
              <form id="inc-meta-form" class="form-grid" style="padding:0">
                <label class="field"><span>Category</span><select name="category"></select></label>
                <label class="field"><span>Priority</span><select name="priority"></select></label>
                <label class="field"><span>Responsible dispatcher</span><select name="responsibleDispatcherId"></select></label>
                <label class="field"><span>Est. resolution</span><input name="estimatedResolutionAt" type="datetime-local" /></label>
                <label class="field field--wide"><span>Location / Address</span><input name="address" maxlength="240" /></label>
                <label class="field field--wide"><span>Description</span><textarea name="description" rows="2" maxlength="4000"></textarea></label>
                <label class="field field--wide"><span>Root cause</span><input name="rootCause" maxlength="1000" placeholder="Document root cause once identified" /></label>
                <label class="field field--wide"><span>Resolution summary</span><textarea name="resolutionSummary" rows="2" maxlength="2000" placeholder="Required operational summary for closure audit"></textarea></label>
                <div class="field--wide inline-actions">
                  <button type="submit" class="button button--secondary button--sm">Save details</button>
                  <span id="inc-timestamps" style="font-size:11px;color:var(--muted)"></span>
                </div>
              </form>
            </article>

            <article class="incident-card">
              <div class="desk-section__head">
                <h3>Service interruptions & per-address restoration</h3>
                <button type="button" class="button button--secondary button--sm" id="inc-outage-toggle">Report interruption</button>
              </div>
              <form id="inc-outage-form" class="form-grid" style="padding:10px;background:var(--surface-subtle);border:1px solid var(--border);border-radius:var(--radius-sm)" hidden>
                <label class="field field--wide"><span>Interruption title</span><input name="title" required maxlength="120" placeholder="e.g. Main isolation" /></label>
                <label class="field"><span>Type</span><select name="outageType"><option value="emergency">Emergency</option><option value="planned">Planned</option></select></label>
                <label class="field"><span>Include GIS district</span><select name="district"></select></label>
                <label class="field field--wide"><span>Additional addresses (one per line)</span><textarea name="addresses" rows="2" placeholder="Street and building number"></textarea></label>
                <label class="field"><span>Est. restoration</span><input name="estimatedRestoreAt" type="datetime-local" /></label>
                <label class="field"><span>Reason / Guidance</span><input name="reason" maxlength="500" /></label>
                <div class="field--wide inline-actions">
                  <button type="submit" class="button button--primary button--sm">Record interruption</button>
                  <button type="button" class="button button--ghost button--sm" id="inc-outage-cancel">Cancel</button>
                </div>
              </form>
              <div id="inc-outages-list"></div>
            </article>

            <article class="incident-card">
              <div class="desk-section__head">
                <h3>Linked work orders</h3>
              </div>
              <div id="inc-work-list"></div>
              <form id="inc-link-order-form" class="inline-actions">
                <select name="orderId" style="flex:1;height:30px;padding:0 8px;border:1px solid var(--border-strong);border-radius:var(--radius-xs)"></select>
                <button type="submit" class="button button--secondary button--sm">Link work order</button>
              </form>
            </article>

            <article class="incident-card">
              <div class="desk-section__head">
                <h3>Shift handovers & resident reports</h3>
              </div>
              <div id="inc-reports-list"></div>
              <div id="inc-handovers-list"></div>
              <form id="inc-handover-form" class="field">
                <span>Notes for the next shift</span>
                <textarea name="note" rows="2" required maxlength="2000" placeholder="Document isolated valves, pending repairs, or customer commitments"></textarea>
                <div><button type="submit" class="button button--secondary button--sm">Record handover</button></div>
              </form>
            </article>
          </div>

          <div class="incident-col">
            <article class="incident-card">
              <h3>Contextual map</h3>
              <div class="incident-mini-map" id="inc-mini-map"></div>
            </article>

            <article class="incident-card">
              <h3>Affected infrastructure assets</h3>
              <div id="inc-assets-list"></div>
              <form id="inc-link-asset-form" class="inline-actions">
                <select name="assetId" style="flex:1;height:30px;padding:0 8px;border:1px solid var(--border-strong);border-radius:var(--radius-xs)"></select>
                <button type="submit" class="button button--secondary button--sm">Link asset</button>
              </form>
            </article>

            <article class="incident-card">
              <h3>Event timeline</h3>
              <div class="timeline-list" id="inc-timeline"></div>
            </article>
          </div>
        </div>
      </div>
    </section>
  </div>`;

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function toDateTimeLocal(value) {
  return localDateTime(value, appConfig.timezone);
}

export function mountIncidentWorkspace(section, { getWorkspace, onWorkspaceMutated, onToast }) {
  const q = (selector) => section.querySelector(selector);
  const listEl = q('#inc-list');
  const statusMsg = q('#inc-status-msg');
  const createForm = q('#inc-create-form');
  const metaForm = q('#inc-meta-form');
  const outageForm = q('#inc-outage-form');
  const linkOrderForm = q('#inc-link-order-form');
  const linkAssetForm = q('#inc-link-asset-form');
  const handoverForm = q('#inc-handover-form');

  let incidents = [];
  let districts = [];
  let current = null;
  let contextOrderId = '';
  let busy = false;
  let miniMap = null;
  let miniMarkers = null;

  // Populate static selects
  [createForm.elements.category, metaForm.elements.category].forEach((sel) => {
    sel.replaceChildren(...WORK_ORDER_CATEGORIES.map((c) => new Option(c, c)));
  });
  [createForm.elements.priority, metaForm.elements.priority].forEach((sel) => {
    sel.replaceChildren(...PRIORITIES.map((p) => new Option(PRIORITY_LABELS[p], p)));
    sel.value = 'normal';
  });

  function drawMiniMap(record) {
    if (!miniMap) {
      miniMap = L.map(q('#inc-mini-map'), { zoomControl: false, attributionControl: false }).setView(appConfig.city.center, appConfig.city.zoom);
      L.tileLayer(appConfig.map.tileUrl, { maxZoom: 19 }).addTo(miniMap);
      miniMarkers = L.layerGroup().addTo(miniMap);
    }
    requestAnimationFrame(() => miniMap.invalidateSize());
    miniMarkers.clearLayers();
    const coords = [];
    if (record.location) {
      L.circleMarker([record.location.lat, record.location.lng], {
        radius: 9, color: '#fff', weight: 2, fillColor: '#B42318', fillOpacity: 1
      }).bindTooltip(el('span', record.reference || 'Incident')).addTo(miniMarkers);
      coords.push([record.location.lat, record.location.lng]);
    }
    (record.work || []).filter((w) => w.location).forEach((w) => {
      L.circleMarker([w.location.lat, w.location.lng], {
        radius: 6, color: '#fff', weight: 2, fillColor: '#176B87', fillOpacity: 1
      }).bindTooltip(el('span', `${w.reference} · ${w.address}`)).addTo(miniMarkers);
      coords.push([w.location.lat, w.location.lng]);
    });
    if (coords.length === 1) miniMap.setView(coords[0], 15, { animate: false });
    else if (coords.length > 1) miniMap.fitBounds(coords, { padding: [24, 24], maxZoom: 15 });
    else miniMap.setView(appConfig.city.center, appConfig.city.zoom, { animate: false });
  }

  function renderDetail(record) {
    current = record;
    q('#inc-empty').hidden = Boolean(record);
    q('#inc-detail-body').hidden = !record;
    q('#inc-conflict-banner').hidden = true;
    if (!record) return;

    const ws = getWorkspace();
    const isTerminal = ['closed', 'cancelled'].includes(record.status);
    q('#inc-ref').textContent = record.reference || record.id.slice(0, 8);
    const pill = q('#inc-status-pill');
    pill.textContent = INCIDENT_STATUS_LABELS[record.status] || record.status;
    pill.className = `status-pill status-pill--${record.status}`;
    const prio = q('#inc-priority-pill');
    prio.textContent = PRIORITY_LABELS[record.priority] || record.priority;
    prio.className = `priority-pill priority-pill--${record.priority}`;
    q('#inc-rev').textContent = `rev ${record.revision}`;
    q('#inc-title').textContent = record.title;

    const summary = record.affectedAddressesSummary || { total: 0, restored: 0, unrestored: 0 };
    q('#inc-summary-line').textContent = [
      record.category,
      record.address || 'No primary address',
      `${(record.work || []).length} work order${(record.work || []).length === 1 ? '' : 's'}`,
      `${summary.unrestored} address${summary.unrestored === 1 ? '' : 'es'} awaiting restoration`
    ].join(' · ');

    // Valid backend lifecycle transitions
    const bar = q('#inc-lifecycle-bar');
    bar.replaceChildren(el('span', 'Transition:', 'mono'));
    (record.allowedTransitions || []).forEach((target) => {
      const btn = el(
        'button',
        INCIDENT_STATUS_LABELS[target] || target,
        `button button--sm ${target === 'closed' || target === 'resolved' ? 'button--primary' : target === 'cancelled' ? 'button--danger-soft' : 'button--secondary'}`
      );
      btn.type = 'button';
      btn.onclick = () => void runMutation(record.id, {
        action: 'transition',
        status: target,
        rootCause: metaForm.elements.rootCause.value,
        resolutionSummary: metaForm.elements.resolutionSummary.value
      });
      bar.append(btn);
    });

    // Metadata form
    const dispatchers = ws.dispatchers || [];
    metaForm.elements.responsibleDispatcherId.replaceChildren(
      new Option('Unassigned', ''),
      ...dispatchers.map((d) => new Option(d.displayName, d.id))
    );
    metaForm.elements.category.value = record.category || 'Leak';
    metaForm.elements.priority.value = record.priority || 'normal';
    metaForm.elements.responsibleDispatcherId.value = record.responsibleDispatcherId || '';
    metaForm.elements.estimatedResolutionAt.value = toDateTimeLocal(record.estimatedResolutionAt);
    metaForm.elements.address.value = record.address || '';
    metaForm.elements.description.value = record.description || '';
    metaForm.elements.rootCause.value = record.rootCause || '';
    metaForm.elements.resolutionSummary.value = record.resolutionSummary || '';
    [...metaForm.elements].forEach((ctrl) => { ctrl.disabled = isTerminal; });
    q('#inc-timestamps').textContent = [
      `Opened ${formatRelativeTime(record.createdAt)}`,
      record.actualResolutionAt ? `Resolved ${formatRelativeTime(record.actualResolutionAt)}` : '',
      record.closedAt ? `Closed ${formatRelativeTime(record.closedAt)}` : ''
    ].filter(Boolean).join(' · ');

    // Outages & Per-Address Restoration
    outageForm.elements.district.replaceChildren(
      new Option('Individual addresses only', ''),
      ...districts.map((d) => new Option(d, d))
    );
    q('#inc-outage-toggle').hidden = isTerminal;
    if (isTerminal) outageForm.hidden = true;

    const outagesWrap = q('#inc-outages-list');
    if (!(record.outages || []).length) {
      outagesWrap.replaceChildren(el('p', 'No service interruptions recorded on this incident.', 'report-log-feedback'));
    } else {
      outagesWrap.replaceChildren(...record.outages.map((o) => {
        const box = document.createElement('details');
        box.open = true;
        box.style.cssText = 'border:1px solid var(--border);border-radius:var(--radius-sm);padding:8px 10px;margin-bottom:8px;background:var(--surface-subtle)';
        const prog = o.restorationProgress || { restored: 0, total: o.addresses.length, percent: 0, partial: false };
        const sum = document.createElement('summary');
        sum.style.cssText = 'cursor:pointer;display:flex;align-items:center;justify-content:space-between;gap:8px;font-weight:600;font-size:12.5px';
        sum.append(
          el('span', `${o.title} (${o.outageType === 'planned' ? 'Planned' : 'Emergency'}) · ${prog.restored}/${prog.total} restored${prog.partial ? ' · Partial' : ''}`),
          el('span', o.status, `outage-state outage-state--${o.status}`)
        );
        box.append(sum);
        const barWrap = el('div', undefined, 'progress-bar');
        barWrap.style.margin = '6px 0';
        const track = el('div', undefined, 'progress-bar__track');
        const fill = el('div', undefined, 'progress-bar__fill');
        fill.style.width = `${prog.percent}%`;
        track.append(fill);
        barWrap.append(track, el('span', `${prog.percent}%`, 'progress-bar__label'));
        box.append(barWrap);
        o.addresses.forEach((a) => {
          const row = el('div', undefined, 'incident-address-row');
          row.append(el('span', [a.district, a.address].filter(Boolean).join(' · ')));
          if (a.restoredAt) {
            row.append(el('span', `Restored ${formatOrgDateTime(a.restoredAt, appConfig.timezone)}`, 'status-pill status-pill--resolved'));
          } else if (!isTerminal && o.status !== 'cancelled') {
            const btn = el('button', 'Restore address', 'button button--secondary button--sm');
            btn.type = 'button';
            btn.onclick = () => void runMutation(record.id, { action: 'restore', addressId: a.id });
            row.append(btn);
          }
          box.append(row);
        });
        return box;
      }));
    }

    // Linked Work Orders
    const workWrap = q('#inc-work-list');
    if (!(record.work || []).length) {
      workWrap.replaceChildren(el('p', 'No work orders linked yet.', 'report-log-feedback'));
    } else {
      workWrap.replaceChildren(...record.work.map((w) => {
        const row = el('div', undefined, 'incident-address-row');
        const left = el('div');
        left.append(
          el('strong', `${w.reference} · ${w.category || 'Work order'}`),
          el('div', `${w.address}${w.crewName ? ` · ${w.crewName}` : ''}`, 'report-log-feedback')
        );
        const right = el('div', undefined, 'inline-actions');
        right.append(el('span', w.status.replaceAll('_', ' '), `status-pill status-pill--${w.status}`));
        if (!isTerminal) {
          const unlink = el('button', 'Unlink', 'text-button text-button--danger');
          unlink.type = 'button';
          unlink.onclick = () => void runMutation(record.id, { action: 'unlink', orderId: w.id });
          right.append(unlink);
        }
        row.append(left, right);
        return row;
      }));
    }
    const availableOrders = (ws.workOrders || []).filter((w) => !(record.work || []).some((lw) => lw.id === w.id));
    linkOrderForm.elements.orderId.replaceChildren(
      new Option('Select a work order to link…', ''),
      ...availableOrders.map((w) => new Option(`${w.reference} · ${w.address} (${w.status})`, w.id))
    );
    if (contextOrderId && availableOrders.some((w) => w.id === contextOrderId)) {
      linkOrderForm.elements.orderId.value = contextOrderId;
    }
    linkOrderForm.hidden = isTerminal || !availableOrders.length;

    // Affected Assets
    const assetsWrap = q('#inc-assets-list');
    if (!(record.assets || []).length) {
      assetsWrap.replaceChildren(el('p', 'No infrastructure assets linked.', 'report-log-feedback'));
    } else {
      assetsWrap.replaceChildren(...record.assets.map((a) => {
        const row = el('div', undefined, 'incident-address-row');
        row.append(
          el('span', `${a.code} · ${a.name} (${a.condition})`),
          !isTerminal
            ? (() => {
                const btn = el('button', 'Remove', 'text-button text-button--danger');
                btn.type = 'button';
                btn.onclick = () => void runMutation(record.id, { action: 'unlink_asset', assetId: a.id });
                return btn;
              })()
            : el('span', a.status, 'pill')
        );
        return row;
      }));
    }
    const availableAssets = (ws.assets || []).filter((a) => !(record.assets || []).some((la) => la.id === a.id));
    linkAssetForm.elements.assetId.replaceChildren(
      new Option('Link network asset…', ''),
      ...availableAssets.map((a) => new Option(`${a.code} · ${a.name}`, a.id))
    );
    linkAssetForm.hidden = isTerminal || !availableAssets.length;

    // Resident Reports & Shift Handovers
    const reportsWrap = q('#inc-reports-list');
    reportsWrap.replaceChildren();
    if ((record.reports || []).length) {
      reportsWrap.append(el('strong', `Linked resident calls (${record.reports.length})`));
      record.reports.forEach((r) => {
        const row = el('div', undefined, 'incident-address-row');
        row.append(el('span', `${r.reference} · ${r.address}: ${r.summary}`));
        reportsWrap.append(row);
      });
    }

    const handoversWrap = q('#inc-handovers-list');
    handoversWrap.replaceChildren();
    if ((record.handovers || []).length) {
      handoversWrap.append(el('strong', `Shift handovers (${record.handovers.length})`));
      record.handovers.forEach((h) => {
        const row = el('div', undefined, 'incident-address-row');
        const info = el('div');
        info.append(
          el('strong', `${h.author} · ${formatOrgDateTime(h.time, appConfig.timezone)}`),
          el('div', h.body)
        );
        row.append(info);
        if (h.acceptedBy) {
          row.append(el('span', `Accepted by ${h.acceptedBy}`, 'status-pill status-pill--resolved'));
        } else if (h.canAccept && !isTerminal) {
          const btn = el('button', 'Accept handover', 'button button--secondary button--sm');
          btn.type = 'button';
          btn.onclick = () => void runMutation(record.id, { action: 'accept', handoverId: h.id });
          row.append(btn);
        } else {
          row.append(el('span', 'Pending incoming shift', 'status-pill status-pill--awaiting_resources'));
        }
        handoversWrap.append(row);
      });
    }
    handoverForm.hidden = isTerminal;

    // Event Timeline
    const timelineWrap = q('#inc-timeline');
    if (!(record.timeline || []).length) {
      timelineWrap.replaceChildren(el('p', 'No timeline events recorded.', 'report-log-feedback'));
    } else {
      timelineWrap.replaceChildren(...record.timeline.map((ev) => {
        const item = el('div', undefined, 'timeline-item');
        const detailText = ev.details?.to ? `${ev.details.from} → ${ev.details.to}` : ev.details?.address || ev.details?.reference || '';
        item.append(
          el('strong', `${ev.action.replaceAll('_', ' ')}${detailText ? ` (${detailText})` : ''}`),
          el('small', `${ev.actor?.displayName || 'System'} · ${formatOrgDateTime(ev.createdAt, appConfig.timezone)}`)
        );
        return item;
      }));
    }

    drawMiniMap(record);
  }

  function renderList() {
    const ws = getWorkspace();
    const assigneeSelect = q('#inc-filter-assignee');
    const prevAssignee = assigneeSelect.value;
    assigneeSelect.replaceChildren(
      new Option('All dispatchers', 'all'),
      new Option('Unassigned', 'unassigned'),
      ...(ws.dispatchers || []).map((d) => new Option(d.displayName, d.id))
    );
    assigneeSelect.value = prevAssignee || 'all';

    if (!incidents.length) {
      listEl.replaceChildren(el('div', 'No incidents match these filters.', 'desk-empty'));
      return;
    }
    listEl.replaceChildren(...incidents.map((item) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `incident-row${current?.id === item.id ? ' is-active' : ''}`;
      const top = el('div', undefined, 'incident-row__top');
      top.append(
        el('span', item.reference || item.id.slice(0, 8), 'incident-row__ref'),
        el('span', INCIDENT_STATUS_LABELS[item.status] || item.status, `status-pill status-pill--${item.status}`)
      );
      const meta = el('div', undefined, 'incident-row__meta');
      meta.append(
        el('span', PRIORITY_LABELS[item.priority] || item.priority, `desk-priority ${item.priority}`),
        el('span', `${item.workCount ?? (item.work?.length || 0)} WO`),
        el('span', `${item.unrestoredAddresses ?? 0} unrestored`),
        el('span', formatRelativeTime(item.updatedAt || item.createdAt))
      );
      btn.append(top, el('strong', item.title), meta);
      btn.onclick = () => void selectIncident(item.id);
      return btn;
    }));
  }

  async function selectIncident(id) {
    if (!id) { renderDetail(null); return; }
    statusMsg.textContent = 'Loading…';
    try {
      const record = await getIncidentDetail(id);
      renderDetail(record);
      renderList();
      statusMsg.textContent = '';
    } catch (error) {
      statusMsg.textContent = error.message;
    }
  }

  async function load(selectId = current?.id || '') {
    const params = {
      status: q('#inc-filter-status').value,
      priority: q('#inc-filter-priority').value,
      assignee: q('#inc-filter-assignee').value,
      q: q('#inc-search').value.trim(),
      order: contextOrderId
    };
    try {
      params.from = localDateTimeToIso(q('#inc-filter-from').value, appConfig.timezone);
      const data = await getIncidentsList(params);
      incidents = data.items || [];
      districts = data.districts || [];
      const suggest = q('#inc-suggest-banner');
      if (contextOrderId && !data.linked && (data.candidates || []).length) {
        const top = data.candidates[0];
        suggest.hidden = false;
        suggest.replaceChildren(
          el('span', `Suggested match for selected order: ${top.reference} — ${top.title} (${top.reasons.join(', ')})`),
          (() => {
            const btn = el('button', 'Inspect', 'text-button');
            btn.type = 'button';
            btn.onclick = () => void selectIncident(top.id);
            return btn;
          })()
        );
      } else {
        suggest.hidden = true;
      }
      renderList();
      const targetId = selectId && incidents.some((i) => i.id === selectId)
        ? selectId
        : data.linked && incidents.some((i) => i.id === data.linked)
          ? data.linked
          : incidents[0]?.id || '';
      if (targetId) await selectIncident(targetId);
      else renderDetail(null);
    } catch (error) {
      statusMsg.textContent = error.message;
    }
  }

  async function runMutation(id, body, formToReset = null) {
    if (busy) return;
    busy = true;
    statusMsg.textContent = 'Saving…';
    try {
      const payload = id ? { ...body, revision: current?.revision } : body;
      const saved = await mutateIncident(id, payload);
      formToReset?.reset();
      if (formToReset === createForm) createForm.hidden = true;
      if (formToReset === outageForm) outageForm.hidden = true;
      await onWorkspaceMutated?.();
      await load(saved.id);
      statusMsg.textContent = 'Saved.';
    } catch (error) {
      if (error.status === 409 && error.current) {
        q('#inc-conflict-text').textContent = `${error.message} Latest server status: ${INCIDENT_STATUS_LABELS[error.current.status] || error.current.status} (rev ${error.current.revision}).`;
        q('#inc-conflict-banner').hidden = false;
      }
      statusMsg.textContent = error.message;
      onToast?.(error.message, 'error');
    } finally {
      busy = false;
    }
  }

  // Event wiring
  q('#inc-new-toggle').onclick = () => {
    createForm.hidden = !createForm.hidden;
    if (!createForm.hidden) createForm.elements.title.focus();
  };
  q('#inc-create-cancel').onclick = () => { createForm.hidden = true; };
  q('#inc-outage-toggle').onclick = () => { outageForm.hidden = !outageForm.hidden; };
  q('#inc-outage-cancel').onclick = () => { outageForm.hidden = true; };
  let metaDirty = false;
  let searchTimer = null;
  metaForm.addEventListener('input', () => { metaDirty = true; });
  metaForm.addEventListener('change', () => { metaDirty = true; });

  q('#inc-refresh').onclick = () => { metaDirty = false; void load(current?.id || ''); };
  q('#inc-conflict-reload').onclick = () => { metaDirty = false; void load(current?.id || ''); };

  ['#inc-search', '#inc-filter-status', '#inc-filter-priority', '#inc-filter-assignee', '#inc-filter-from'].forEach((sel) => {
    q(sel).addEventListener(sel === '#inc-search' ? 'input' : 'change', () => {
      if (sel === '#inc-search') {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => void load(current?.id || ''), 200);
      } else {
        void load(current?.id || '');
      }
    });
  });

  createForm.onsubmit = (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(createForm));
    if (contextOrderId) data.orderId = contextOrderId;
    void runMutation('', data, createForm);
  };

  metaForm.onsubmit = (e) => {
    e.preventDefault();
    if (!current) return;
    const data = Object.fromEntries(new FormData(metaForm));
    try {
      data.estimatedResolutionAt = localDateTimeToIso(data.estimatedResolutionAt, appConfig.timezone, current.estimatedResolutionAt);
    } catch (error) {
      statusMsg.textContent = error.message;
      return;
    }
    metaDirty = false;
    void runMutation(current.id, {
      action: 'update',
      ...data
    });
  };

  outageForm.onsubmit = (e) => {
    e.preventDefault();
    if (!current) return;
    const data = Object.fromEntries(new FormData(outageForm));
    try {
      data.estimatedRestoreAt = localDateTimeToIso(data.estimatedRestoreAt, appConfig.timezone);
    } catch (error) {
      statusMsg.textContent = error.message;
      return;
    }
    const addresses = String(data.addresses || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    void runMutation(current.id, {
      action: 'outage',
      title: data.title,
      outageType: data.outageType,
      district: data.district,
      addresses,
      estimatedRestoreAt: data.estimatedRestoreAt,
      reason: data.reason
    }, outageForm);
  };

  linkOrderForm.onsubmit = (e) => {
    e.preventDefault();
    if (!current || !linkOrderForm.elements.orderId.value) return;
    void runMutation(current.id, { action: 'link', orderId: linkOrderForm.elements.orderId.value });
  };

  linkAssetForm.onsubmit = (e) => {
    e.preventDefault();
    if (!current || !linkAssetForm.elements.assetId.value) return;
    void runMutation(current.id, { action: 'link_asset', assetId: linkAssetForm.elements.assetId.value });
  };

  handoverForm.onsubmit = (e) => {
    e.preventDefault();
    if (!current) return;
    void runMutation(current.id, { action: 'handover', note: handoverForm.elements.note.value }, handoverForm);
  };

  return {
    open(orderId = '', incidentId = '') {
      contextOrderId = orderId || '';
      metaDirty = false;
      void load(incidentId);
    },
    refresh() {
      // Do not clobber in-progress form edits or active conflict banners during 5s background sync
      if (!section.classList.contains('is-active')) return;
      if (metaDirty || !q('#inc-conflict-banner').hidden || !createForm.hidden || !outageForm.hidden) return;
      void load(current?.id || '');
    }
  };
}
