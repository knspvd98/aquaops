import { filterMenu } from './filter-menu.js';
import L from 'leaflet';
import { localDateTime, localDateTimeToIso } from '../../server/lib/regional.mjs';
import { appConfig } from './config.js';
import { formatNumber, formatOrgDateTime, getLang, localizedCategory, localizedPriority, localizedStatus, t } from './i18n.js';
import {
  INCIDENT_STATUS_LABELS,
  PRIORITIES,
  WORK_ORDER_CATEGORIES,
  formatRelativeTime
} from './domain.js';
import { mountWorkspaceTabs } from './workspace-tabs.js';
import { getIncidentDetail, getIncidentsList, mutateIncident } from './data-store.js';

export const incidentWorkspaceMarkup = `
  <div class="incident-workspace" id="incident-workspace">
    <aside class="incident-list-pane" aria-label="Incident register list" data-i18n-aria-label="incident.registerLabel">
      <header class="incident-list-head">
        <h2 data-i18n="incident.register">Incident register</h2>
        <button type="button" class="button button--primary button--sm" id="inc-new-toggle" data-i18n="incident.new">New incident</button>
      </header>
      <div class="incident-list-filters">
        <input type="search" id="inc-search" placeholder="Search ref, title, address, district…" data-i18n-placeholder="filters.shortSearch" aria-label="Search incidents" data-i18n-aria-label="incident.searchName" />
        ${filterMenu('inc-filter-menu', `
          <label><span data-i18n="incident.filterStatus">Filter by status</span><select id="inc-filter-status" aria-label="Filter by status" data-i18n-aria-label="incident.filterStatus">
            <option value="active" data-i18n="incident.active">Active</option>
            <option value="all" data-i18n="incident.allStatuses">All statuses</option>
            <option value="reported" data-i18n="incident.status.reported">Reported</option>
            <option value="verified" data-i18n="incident.status.verified">Verified</option>
            <option value="assigned" data-i18n="incident.status.assigned">Assigned</option>
            <option value="in_progress" data-i18n="incident.status.in_progress">In progress</option>
            <option value="awaiting_resources" data-i18n="incident.status.awaiting_resources">Awaiting resources</option>
            <option value="resolved" data-i18n="incident.status.resolved">Resolved</option>
            <option value="closed" data-i18n="incident.status.closed">Closed</option>
            <option value="reopened" data-i18n="incident.status.reopened">Reopened</option>
            <option value="cancelled" data-i18n="incident.status.cancelled">Cancelled</option>
          </select></label>
          <label><span data-i18n="incident.filterPriority">Filter by priority</span><select id="inc-filter-priority" aria-label="Filter by priority" data-i18n-aria-label="incident.filterPriority">
            <option value="all" data-i18n="incident.allPriorities">All priorities</option>
            <option value="critical" data-i18n="priority.critical">Critical</option>
            <option value="high" data-i18n="priority.high">High</option>
            <option value="normal" data-i18n="priority.normal">Normal</option>
            <option value="low" data-i18n="priority.low">Low</option>
          </select></label>
          <label><span data-i18n="incident.filterDispatcher">Filter by dispatcher</span><select id="inc-filter-assignee" aria-label="Filter by dispatcher" data-i18n-aria-label="incident.filterDispatcher">
            <option value="all" data-i18n="incident.allDispatchers">All dispatchers</option>
          </select></label>
          <label><span data-i18n="incident.filterDate">From date</span><input type="date" id="inc-filter-from" aria-label="From date" data-i18n-aria-label="incident.filterDate" /></label>
        `)}
      </div>

      <div id="inc-suggest-banner" class="draft-banner" hidden></div>
      <p id="inc-list-status" class="incident-list-status" role="status"></p>
      <div class="incident-list" id="inc-list"></div>
    </aside>

    <section class="incident-detail-pane" id="inc-detail-pane" aria-label="Incident workspace details" data-i18n-aria-label="incident.detailLabel">
      <p role="status" id="inc-status-msg" class="incident-status-message"></p>
      <div class="empty-state" id="inc-empty">
        <strong data-i18n="incident.select">Select or open an incident</strong>

      </div>

      <div id="inc-detail-body" hidden>
        <div class="conflict-banner" id="inc-conflict-banner" hidden>
          <strong data-i18n="incident.conflict">Concurrent update detected</strong>
          <span id="inc-conflict-text"></span>
          <div class="conflict-banner__actions">
            <button type="button" class="button button--secondary button--sm" id="inc-conflict-reload" data-i18n="incident.reload">Reload latest state</button>
          </div>
        </div>

        <header class="incident-heading">
          <div class="incident-heading__record">
            <div class="incident-identifier">
              <span id="inc-ref" class="mono"></span>
              <span id="inc-status-pill"></span>
              <span id="inc-priority-pill"></span>
            </div>
            <h2 id="inc-title"></h2>
            <p id="inc-summary-line"></p>
          </div>
          <div class="incident-heading__actions">
            <div class="incident-lifecycle-bar" id="inc-lifecycle-bar" aria-label="Lifecycle actions" data-i18n-aria-label="incident.statusActions"></div>
            <button type="button" class="text-button" id="inc-edit" data-i18n="incident.edit">Edit details</button>
            <button type="button" class="text-button" id="inc-refresh" data-i18n="topbar.refresh">Refresh</button>
          </div>
        </header>
        <dl class="incident-facts">
          <div><dt data-i18n="incident.dispatcher">Responsible dispatcher</dt><dd id="inc-dispatcher"></dd></div>
          <div><dt data-i18n="incident.eta">Estimated resolution</dt><dd id="inc-estimate"></dd></div>
          <div><dt data-i18n="incident.revision">Revision</dt><dd id="inc-rev" class="mono"></dd></div>
        </dl>
        <div class="workspace-tabs incident-tabs" role="tablist" aria-label="Incident details" data-i18n-aria-label="incident.detailTabs">
          <button type="button" id="inc-tab-situation" role="tab" aria-controls="inc-situation" aria-selected="true" data-i18n="incident.situation">Situation</button>
          <button type="button" id="inc-tab-records" role="tab" aria-controls="inc-records" aria-selected="false" data-i18n="incident.records">Linked records</button>
          <button type="button" id="inc-tab-activity" role="tab" aria-controls="inc-activity" aria-selected="false" data-i18n="incident.activity">Activity and handover</button>
        </div>
        <div id="inc-situation" role="tabpanel" aria-labelledby="inc-tab-situation">
          <div class="incident-situation">
            <figure class="incident-map-figure">
              <div class="incident-mini-map" id="inc-mini-map" aria-label="Incident and work order locations" data-i18n-aria-label="incident.mapLabel"></div>
              <figcaption><span class="incident-map-key incident-map-key--incident" data-i18n="incident.mapIncident">Incident</span><span class="incident-map-key" data-i18n="incident.mapWork">Work site</span></figcaption>
            </figure>
            <section class="incident-restoration" aria-labelledby="inc-restoration-heading">
              <h3 id="inc-restoration-heading" data-i18n="incident.impact">Restoration progress</h3>
              <div id="inc-impact"></div>
              <div id="inc-next-warning" class="incident-decision" hidden></div>
            </section>
          </div>
          <section class="incident-section">
              <div class="incident-section__head">
                <h3 data-i18n="incident.restoration">Service restoration</h3>
                <button type="button" class="text-button" id="inc-outage-toggle" aria-expanded="false" aria-controls="inc-outage-form" data-i18n="incident.reportInterruption">Report interruption</button>
              </div>
              <form id="inc-outage-form" class="form-grid incident-interruption-form" hidden>
                <label class="field field--wide"><span data-i18n="incident.interruptionTitle">Interruption title</span><input name="title" required maxlength="120" placeholder="e.g. Main isolation" data-i18n-placeholder="incident.interruptionHint" /></label>
                <label class="field"><span data-i18n="incident.type">Type</span><select name="outageType"><option value="emergency" data-i18n="incident.workTypeEmergency">Emergency</option><option value="planned" data-i18n="incident.workTypePlanned">Planned</option></select></label>
                <label class="field"><span data-i18n="incident.gisDistrict">Include GIS district</span><select name="district"></select></label>
                <label class="field field--wide"><span data-i18n="incident.additionalAddresses">Additional addresses (one per line)</span><textarea name="addresses" rows="2" placeholder="Street and building number" data-i18n-placeholder="incident.addressesHint"></textarea></label>
                <label class="field"><span data-i18n="incident.estRestoration">Est. restoration</span><input name="estimatedRestoreAt" type="datetime-local" /></label>
                <label class="field"><span data-i18n="incident.reason">Reason / Guidance</span><input name="reason" maxlength="500" /></label>
                <div class="field--wide inline-actions">
                  <button type="submit" class="button button--primary button--sm" data-i18n="incident.recordInterruption">Record interruption</button>
                  <button type="button" class="button button--ghost button--sm" id="inc-outage-cancel" data-i18n="incident.cancel">Cancel</button>
                </div>
              </form>
              <div id="inc-outages-list"></div>
          </section>
          <section class="incident-section" id="inc-notes-section" hidden>
            <h3 data-i18n="incident.fieldNotes">Operational notes</h3>
            <div id="inc-notes"></div>
          </section>
        </div>
        <div id="inc-records" role="tabpanel" aria-labelledby="inc-tab-records" hidden>
            <article class="incident-section">
              <div class="incident-section__head">
                <h3 data-i18n="incident.workOrders">Linked work orders</h3>
              </div>
              <div id="inc-work-list"></div>
              <form id="inc-link-order-form" class="incident-link-form">
                <select name="orderId" aria-label="Work order" data-i18n-aria-label="incident.orderSelect"></select>
                <button type="submit" class="button button--secondary button--sm" data-i18n="incident.linkOrder">Link work order</button>
              </form>
            </article>
            <article class="incident-section">
              <h3 data-i18n="incident.linkedAssets">Affected infrastructure assets</h3>
              <div id="inc-assets-list"></div>
              <form id="inc-link-asset-form" class="incident-link-form">
                <select name="assetId" aria-label="Asset" data-i18n-aria-label="incident.assetSelect"></select>
                <button type="submit" class="button button--secondary button--sm" data-i18n="incident.linkAsset">Link asset</button>
              </form>
            </article>
          <section class="incident-section">
            <h3 data-i18n="incident.reports">Linked resident reports</h3>
            <div id="inc-reports-list"></div>
          </section>
        </div>
        <div id="inc-activity" role="tabpanel" aria-labelledby="inc-tab-activity" hidden>
            <article class="incident-section">
              <div class="incident-section__head">
                <h3 data-i18n="incident.handovers">Shift handovers</h3>
              </div>
              <div id="inc-handovers-list"></div>
              <form id="inc-handover-form" class="field">
                <span data-i18n="incident.handoverNotes">Notes for the next shift</span>
                <textarea name="note" rows="2" required maxlength="2000" placeholder="Document isolated valves, pending repairs, or customer commitments" data-i18n-placeholder="incident.handoverHint"></textarea>
                <div><button type="submit" class="button button--secondary button--sm" data-i18n="incident.recordHandover">Record handover</button></div>
              </form>
            </article>
          <section class="incident-section">
            <h3 data-i18n="incident.timeline">Event timeline</h3>
            <div class="timeline-list" id="inc-timeline"></div>
          </section>
        </div>
      </div>
    </section>
    <dialog class="modal incident-modal" id="inc-create-dialog" aria-labelledby="inc-create-title">
      <form id="inc-create-form" class="incident-editor">
        <h2 id="inc-create-title" data-i18n="incident.openTitle">Open new incident</h2>
        <label class="field"><span data-i18n="incident.title">Incident title</span><input name="title" required maxlength="160" placeholder="e.g. Distribution main repair" data-i18n-placeholder="incident.titleHint" /></label>
        <div class="form-grid incident-two-fields">
          <label class="field"><span data-i18n="incident.category">Category</span><select name="category"></select></label>
          <label class="field"><span data-i18n="incident.priority">Priority</span><select name="priority"></select></label>
        </div>
        <label class="field"><span data-i18n="incident.address">Location / Address</span><input name="address" maxlength="240" placeholder="Primary affected address" data-i18n-placeholder="incident.addressHint" /></label>
        <label class="field"><span data-i18n="incident.description">Description</span><textarea name="description" rows="2" maxlength="2000" placeholder="Operational summary" data-i18n-placeholder="incident.summaryHint"></textarea></label>
        <p class="form-error" id="inc-create-error" role="alert"></p>
        <div class="modal-actions">
          <button type="submit" class="button button--primary button--sm" data-i18n="incident.open">Open incident</button>
          <button type="button" class="button button--ghost button--sm" id="inc-create-cancel" data-i18n="incident.cancel">Cancel</button>
        </div>
      </form>

    </dialog>
    <dialog class="modal incident-modal" id="inc-meta-dialog" aria-labelledby="inc-meta-title">
              <form id="inc-meta-form" class="form-grid incident-editor">
                <h2 class="field--wide" id="inc-meta-title" data-i18n="incident.edit">Edit details</h2>
                <label class="field"><span data-i18n="incident.category">Category</span><select name="category"></select></label>
                <label class="field"><span data-i18n="incident.priority">Priority</span><select name="priority"></select></label>
                <label class="field"><span data-i18n="incident.dispatcher">Responsible dispatcher</span><select name="responsibleDispatcherId"></select></label>
                <label class="field"><span data-i18n="incident.estResolution">Est. resolution</span><input name="estimatedResolutionAt" type="datetime-local" /></label>
                <label class="field field--wide"><span data-i18n="incident.address">Location / Address</span><input name="address" maxlength="240" /></label>
                <label class="field field--wide"><span data-i18n="incident.description">Description</span><textarea name="description" rows="2" maxlength="4000"></textarea></label>
                <label class="field field--wide"><span data-i18n="incident.rootCause">Root cause</span><input name="rootCause" maxlength="1000" placeholder="Document root cause once identified" data-i18n-placeholder="incident.rootHint" /></label>
                <label class="field field--wide"><span data-i18n="incident.resolutionSummary">Resolution summary</span><textarea name="resolutionSummary" rows="2" maxlength="2000" placeholder="Required operational summary for closure audit" data-i18n-placeholder="incident.resolutionHint"></textarea></label>
                <p class="field--wide form-error" id="inc-meta-error" role="alert"></p>
                <div class="field--wide modal-actions">
                  <button type="button" class="button button--ghost" id="inc-meta-cancel" data-i18n="incident.cancel">Cancel</button>
                  <button type="submit" class="button button--primary" data-i18n="incident.saveDetails">Save details</button>
                  <span id="inc-timestamps"></span>
                </div>
              </form>
    </dialog>
  </div>`;

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

const label = (key, ...values) => t(`incident.${key}`).replace(/\{(\d+)\}/g, (_, index) => values[index] ?? '');
const incidentStatus = (status) => t(`incident.status.${status}`, INCIDENT_STATUS_LABELS[status] || status);

const nextStage = {
  reported: 'verified', verified: 'in_progress', assigned: 'in_progress',
  awaiting_resources: 'in_progress', reopened: 'in_progress', in_progress: 'resolved', resolved: 'closed'
};

function identifier(node, selected) {
  node.classList.toggle('is-active', selected);
  if (selected) node.setAttribute('aria-current', 'true');
  else node.removeAttribute('aria-current');
}

export function mountIncidentWorkspace(section, { getWorkspace, onWorkspaceMutated, onToast, openOrder, openAsset }) {
  const q = (selector) => section.querySelector(selector);
  const listEl = q('#inc-list');
  const statusMsg = q('#inc-status-msg');
  const createForm = q('#inc-create-form');
  const metaForm = q('#inc-meta-form');
  const createDialog = q('#inc-create-dialog');
  const metaDialog = q('#inc-meta-dialog');
  const createError = q('#inc-create-error');
  const metaError = q('#inc-meta-error');
  const nextMessage = q('#inc-next-warning');
  const listStatus = q('#inc-list-status');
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

  let listRequest = 0;
  let detailRequest = 0;
  let searchTimer = null;
  const tabs = mountWorkspaceTabs(q('.incident-tabs'), {
    change(tab) {
      if (tab.id === 'inc-tab-situation' && current && section.classList.contains('is-active')) drawMiniMap(current);
    }
  });

  function fillCategories(form, category = '') {
    const names = new Set(WORK_ORDER_CATEGORIES);
    if (category) names.add(category);
    form.elements.category.replaceChildren(...[...names].filter(Boolean).map((name) => new Option(localizedCategory(name), name)));
    form.elements.priority.replaceChildren(...PRIORITIES.map((priority) => new Option(localizedPriority(priority), priority)));
  }

  function showOutageForm(open) {
    outageForm.hidden = !open;
    q('#inc-outage-toggle').setAttribute('aria-expanded', String(open));
    if (open) outageForm.elements.title.focus();
  }

  function textAction(text, handler, className = 'text-button') {
    const button = el('button', text, className);
    button.type = 'button';
    button.onclick = handler;
    return button;
  }

  function drawMiniMap(record) {
    if (!miniMap) {
      miniMap = L.map(q('#inc-mini-map'), { zoomControl: true, scrollWheelZoom: false }).setView(appConfig.city.center, appConfig.city.zoom);
      L.tileLayer(appConfig.map.tileUrl, { maxZoom: 19, attribution: el('span', appConfig.map.tileAttribution).innerHTML }).addTo(miniMap);
      miniMap.attributionControl.setPrefix(false);
      miniMarkers = L.layerGroup().addTo(miniMap);
    }
    miniMap.invalidateSize({ pan: false });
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

  function fillMetadata(record) {
    fillCategories(metaForm, record.category);
    metaForm.elements.responsibleDispatcherId.replaceChildren(
      new Option(label('unassigned'), ''),
      ...(getWorkspace().dispatchers || []).map((d) => new Option(d.displayName, d.id))
    );
    for (const name of ['category', 'priority', 'responsibleDispatcherId', 'address', 'description', 'rootCause', 'resolutionSummary']) {
      metaForm.elements[name].value = record[name] || '';
    }
    metaForm.elements.estimatedResolutionAt.value = localDateTime(record.estimatedResolutionAt, appConfig.timezone);
    q('#inc-timestamps').textContent = label('opened', formatOrgDateTime(record.createdAt, appConfig.timezone));
  }

  function renderDetail(record) {
    const sameIncident = current?.id === record?.id;
    current = record;
    q('#inc-empty').hidden = Boolean(record);
    q('#inc-detail-body').hidden = !record;
    q('#inc-conflict-banner').hidden = true;
    if (!record) return;
    if (!sameIncident) {
      q('#inc-detail-pane').scrollTop = 0;
      outageForm.reset();
      handoverForm.reset();
      showOutageForm(false);
      tabs.select(contextOrderId ? 'inc-tab-records' : 'inc-tab-situation');
    }

    const ws = getWorkspace();
    const isTerminal = ['closed', 'cancelled'].includes(record.status);
    q('#inc-ref').textContent = record.reference || record.id.slice(0, 8);
    const pill = q('#inc-status-pill');
    pill.textContent = incidentStatus(record.status);
    pill.className = `status-pill status-pill--${record.status}`;
    const prio = q('#inc-priority-pill');
    prio.textContent = localizedPriority(record.priority);
    prio.className = `priority-pill priority-pill--${record.priority}`;
    q('#inc-rev').textContent = formatNumber(record.revision);
    q('#inc-title').textContent = record.title;
    q('#inc-summary-line').textContent = [localizedCategory(record.category), record.address || label('noAddress')].filter(Boolean).join(' · ');
    q('#inc-dispatcher').textContent = record.responsibleDispatcherName || label('unassigned');
    q('#inc-estimate').textContent = record.estimatedResolutionAt
      ? formatOrgDateTime(record.estimatedResolutionAt, appConfig.timezone) : label('noEstimate');
    q('#inc-edit').hidden = isTerminal;

    const bar = q('#inc-lifecycle-bar');
    const allowed = record.allowedTransitions || [];
    const primary = allowed.includes(nextStage[record.status]) ? nextStage[record.status] : allowed.find((status) => status !== 'cancelled');
    const transitionButton = (target, css) => textAction(incidentStatus(target), () => {
      if (target === 'cancelled' && !window.confirm(label('confirmCancel', record.reference))) return;
      void runMutation(record.id, { action: 'transition', status: target });
    }, css);
    bar.replaceChildren();
    if (primary) bar.append(transitionButton(primary, 'button button--sm button--primary'));
    const otherStages = allowed.filter((status) => status !== primary);
    if (otherStages.length) {
      const disclosure = el('details', undefined, 'incident-stage-menu');
      const options = el('div', undefined, 'incident-stage-menu__options');
      options.append(...otherStages.map((stage) => transitionButton(stage, 'text-button')));
      disclosure.append(el('summary', label('otherStages')), options);
      bar.append(disclosure);
    }

    const affected = (record.outages || []).filter((outage) => outage.status !== 'cancelled').flatMap((outage) => outage.addresses);
    const restored = affected.filter((address) => address.restoredAt).length;
    const summary = { total: affected.length, restored, unrestored: affected.length - restored };
    const impact = q('#inc-impact');
    impact.replaceChildren();
    const progress = el('progress');
    progress.max = Math.max(summary.total, 1);
    progress.value = summary.restored;
    progress.setAttribute('aria-label', label('impact'));
    impact.append(
      el('strong', formatNumber(summary.unrestored), 'incident-restoration__number'),
      el('p', summary.total ? label('waitingAddresses') : label('noAddresses'), 'incident-restoration__caption')
    );
    if (summary.total) {
      impact.append(progress, el('p', label('restoredTotal', formatNumber(summary.restored), formatNumber(summary.total)), 'incident-restoration__legend'));
    }
    const openWork = (record.work || []).filter(({status}) => !['completed', 'resolved', 'closed', 'cancelled'].includes(status)).length;
    nextMessage.hidden = !openWork;
    nextMessage.textContent = label('openWork', formatNumber(openWork));

    const notes = [
      ['description', record.description], ['rootCause', record.rootCause], ['resolutionSummary', record.resolutionSummary]
    ].filter(([, value]) => value);
    q('#inc-notes-section').hidden = !notes.length;
    q('#inc-notes').replaceChildren(...notes.map(([name, value]) => {
      const note = el('div', undefined, 'incident-note');
      note.append(el('h4', label(name)), el('p', value));
      return note;
    }));

    const districtSelect = outageForm.elements.district;
    const savedDistrict = districtSelect.value;
    districtSelect.replaceChildren(new Option(label('individualAddresses'), ''), ...districts.map((d) => new Option(d, d)));
    districtSelect.value = districts.includes(savedDistrict) ? savedDistrict : '';
    q('#inc-outage-toggle').hidden = isTerminal;
    if (isTerminal) showOutageForm(false);

    const outagesWrap = q('#inc-outages-list');
    const openOutages = new Set([...outagesWrap.querySelectorAll('details[open]')].map((node) => node.dataset.outage));
    if (!record.outages?.length) {
      outagesWrap.replaceChildren(el('p', label('noOutages'), 'incident-empty-note'));
    } else {
      outagesWrap.replaceChildren(...record.outages.map((outage, index) => {
        const box = el('details', undefined, 'incident-outage');
        box.dataset.outage = outage.id;
        box.open = openOutages.has(outage.id) || (!sameIncident && index === 0) || (record.outages.length === 1 && !outagesWrap.querySelector('details'));
        const progress = outage.restorationProgress || { restored: 0, total: outage.addresses.length, percent: 0, partial: false };
        const row = el('summary');
        const headline = el('span');
        headline.append(
          el('strong', outage.title),
          el('span', label('restorationCount', progress.restored, progress.total), 'incident-outage__count')
        );
        row.append(headline, el('span', t(`outage.status.${outage.status}`, outage.status), `outage-state outage-state--${outage.status}`));
        box.append(row);
        const eta = outage.revisedRestoreAt || outage.estimatedRestoreAt;
        box.append(el('p', [
          t(`workType.${outage.outageType}`, outage.outageType),
          eta && label('restorationEta', formatOrgDateTime(eta, appConfig.timezone))
        ].filter(Boolean).join(' · '), 'incident-outage__meta'));
        for (const address of outage.addresses) {
          const addressRow = el('div', undefined, 'incident-address-row');
          addressRow.append(el('span', [address.address, address.district].filter(Boolean).join(' · ')));
          if (address.restoredAt) {
            addressRow.append(el('span', label('restoredAt', formatOrgDateTime(address.restoredAt, appConfig.timezone)), 'status-pill status-pill--resolved'));
          } else if (!isTerminal && outage.status !== 'cancelled') {
            addressRow.append(textAction(label('restoreAddress'), () => {
              void runMutation(record.id, { action: 'restore', addressId: address.id });
            }, 'button button--secondary button--sm'));
          }
          box.append(addressRow);
        }
        return box;
      }));
    }

    // Linked Work Orders
    const workWrap = q('#inc-work-list');
    if (!(record.work || []).length) {
      workWrap.replaceChildren(el('p', label('noWork'), 'report-log-feedback'));
    } else {
      workWrap.replaceChildren(...record.work.map((w) => {
        const row = el('div', undefined, 'incident-address-row');
        const left = el('div');
        left.append(
          openOrder ? textAction(`${w.reference} · ${localizedCategory(w.category)}`, () => openOrder(w.id))
            : el('strong', `${w.reference} · ${localizedCategory(w.category)}`),
          el('div', `${w.address}${w.crewName ? ` · ${w.crewName}` : ''}`, 'report-log-feedback')
        );
        const right = el('div', undefined, 'inline-actions');
        right.append(el('span', localizedStatus(w.status), `status-pill status-pill--${w.status}`));
        if (!isTerminal) {
          const unlink = el('button', label('unlink'), 'text-button text-button--danger');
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
      new Option(label('chooseWork'), ''),
      ...availableOrders.map((w) => new Option(`${w.reference} · ${w.address} (${w.status})`, w.id))
    );
    if (contextOrderId && availableOrders.some((w) => w.id === contextOrderId)) {
      linkOrderForm.elements.orderId.value = contextOrderId;
    }
    linkOrderForm.hidden = isTerminal || !availableOrders.length;

    // Affected Assets
    const assetsWrap = q('#inc-assets-list');
    if (!(record.assets || []).length) {
      assetsWrap.replaceChildren(el('p', label('noAssets'), 'report-log-feedback'));
    } else {
      assetsWrap.replaceChildren(...record.assets.map((a) => {
        const row = el('div', undefined, 'incident-address-row');
        row.append(
          openAsset ? textAction(`${a.code} · ${a.name}`, () => openAsset(a.id)) : el('span', `${a.code} · ${a.name}`),
          !isTerminal
            ? (() => {
                const btn = el('button', label('remove'), 'text-button text-button--danger');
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
      new Option(label('chooseAsset'), ''),
      ...availableAssets.map((a) => new Option(`${a.code} · ${a.name}`, a.id))
    );
    linkAssetForm.hidden = isTerminal || !availableAssets.length;

    // Resident Reports & Shift Handovers
    const reportsWrap = q('#inc-reports-list');
    reportsWrap.replaceChildren();
    if (!record.reports?.length) reportsWrap.append(el('p', label('noReports'), 'incident-empty-note'));
    else {
      record.reports.forEach((r) => {
        const row = el('div', undefined, 'incident-address-row');
        row.append(el('span', `${r.reference} · ${r.address}: ${r.summary}`));
        reportsWrap.append(row);
      });
    }

    const handoversWrap = q('#inc-handovers-list');
    handoversWrap.replaceChildren();
    if ((record.handovers || []).length) {
      record.handovers.forEach((h) => {
        const row = el('div', undefined, 'incident-address-row');
        const info = el('div');
        info.append(
          el('strong', `${h.author} · ${formatOrgDateTime(h.time, appConfig.timezone)}`),
          el('div', h.body)
        );
        row.append(info);
        if (h.acceptedBy) {
          row.append(el('span', label('acceptedBy', h.acceptedBy), 'status-pill status-pill--resolved'));
        } else if (h.canAccept && !isTerminal) {
          const btn = el('button', label('acceptHandover'), 'button button--secondary button--sm');
          btn.type = 'button';
          btn.onclick = () => void runMutation(record.id, { action: 'accept', handoverId: h.id });
          row.append(btn);
        } else {
          row.append(el('span', label('pendingHandover'), 'status-pill status-pill--awaiting_resources'));
        }
        handoversWrap.append(row);
      });
    }
    handoverForm.hidden = isTerminal;

    // Event Timeline
    const timelineWrap = q('#inc-timeline');
    if (!(record.timeline || []).length) {
      timelineWrap.replaceChildren(el('p', label('noTimeline'), 'report-log-feedback'));
    } else {
      timelineWrap.replaceChildren(...record.timeline.map((ev) => {
        const item = el('div', undefined, 'timeline-item');
        const detailText = ev.details?.to ? `${ev.details.from} → ${ev.details.to}` : ev.details?.address || ev.details?.reference || '';
        item.append(
          el('strong', `${ev.action.replaceAll('_', ' ')}${detailText ? ` (${detailText})` : ''}`),
          el('small', `${ev.actor?.displayName || label('system')} · ${formatOrgDateTime(ev.createdAt, appConfig.timezone)}`)
        );
        return item;
      }));
    }

    if (!q('#inc-situation').hidden) drawMiniMap(record);
  }

  function renderList() {
    const ws = getWorkspace();
    const assigneeSelect = q('#inc-filter-assignee');
    const prevAssignee = assigneeSelect.value;
    assigneeSelect.replaceChildren(
      new Option(label('allDispatchers'), 'all'),
      new Option(label('unassigned'), 'unassigned'),
      ...(ws.dispatchers || []).map((d) => new Option(d.displayName, d.id))
    );
    assigneeSelect.value = prevAssignee || 'all';

    if (!incidents.length) {
      listEl.replaceChildren(el('div', label('noMatching'), 'desk-empty'));
      return;
    }
    listEl.replaceChildren(...incidents.map((item) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'incident-row';
      btn.dataset.incidentId = item.id;
      identifier(btn, current?.id === item.id);
      const top = el('div', undefined, 'incident-row__top');
      top.append(
        el('strong', item.title),
        el('span', incidentStatus(item.status), `status-pill status-pill--${item.status}`)
      );
      const meta = el('div', undefined, 'incident-row__meta');
      meta.append(
        el('span', localizedPriority(item.priority), `desk-priority ${item.priority}`),
        el('span', label('workInList', formatNumber(item.workCount ?? (item.work?.length || 0)))),
        el('span', label('unrestoredInList', formatNumber(item.unrestoredAddresses ?? 0))),
        el('span', formatRelativeTime(item.updatedAt || item.createdAt, Date.now(), getLang()))
      );
      btn.append(top, meta, el('span', item.reference || item.id.slice(0, 8), 'incident-row__ref'));
      btn.onclick = () => void selectIncident(item.id);
      return btn;
    }));
  }

  async function selectIncident(id, { background = false } = {}) {
    const request = ++detailRequest;
    if (!id) {
      renderDetail(null);
      statusMsg.textContent = '';
      return;
    }
    if (!background) statusMsg.textContent = label('loading');
    try {
      const record = await getIncidentDetail(id);
      if (request !== detailRequest) return;
      if (background && (createDialog.open || metaDialog.open || !outageForm.hidden || handoverForm.elements.note.value.trim())) return;
      if (background && current?.id === record.id && JSON.stringify(current) === JSON.stringify(record)) return;
      renderDetail(record);
      for (const row of listEl.children) identifier(row, row.dataset.incidentId === record.id);
      statusMsg.textContent = '';
    } catch (error) {
      if (request === detailRequest) statusMsg.textContent = error.message;
    }
  }

  async function load(selectId = current?.id || '', { background = false, retainSelection = false } = {}) {
    const request = ++listRequest;
    const detailAtStart = detailRequest;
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
      if (request !== listRequest) return;
      const oldList = incidents;
      incidents = data.items || [];
      districts = data.districts || [];
      listStatus.textContent = label('resultCount', formatNumber(incidents.length));
      const suggest = q('#inc-suggest-banner');
      const candidate = contextOrderId && !data.linked && data.candidates?.[0];
      suggest.hidden = !candidate;
      if (candidate) {
        suggest.replaceChildren(
          el('span', label('suggestedMatch', candidate.reference, candidate.title, candidate.reasons.join(', '))),
          textAction(label('inspect'), () => void selectIncident(candidate.id))
        );
      }
      if (!background || JSON.stringify(incidents) !== JSON.stringify(oldList)) renderList();
      if (detailAtStart !== detailRequest || background && (createDialog.open || metaDialog.open || !outageForm.hidden)) return;
      const targetId = selectId && (retainSelection || incidents.some((item) => item.id === selectId))
        ? selectId : incidents.find((item) => item.id === data.linked)?.id || incidents[0]?.id || '';
      await selectIncident(targetId, { background });
    } catch (error) {
      if (request === listRequest) statusMsg.textContent = error.message;
    }
  }

  async function runMutation(id, body, sourceForm = null) {
    if (busy) return;
    busy = true;
    const formError = sourceForm === createForm ? createError : sourceForm === metaForm ? metaError : null;
    if (formError) formError.textContent = '';
    statusMsg.textContent = label('saving');
    try {
      const payload = id ? { ...body, revision: current?.revision } : body;
      const saved = await mutateIncident(id, payload);
      if (sourceForm === createForm) {
        createForm.reset();
        createDialog.close();
      }
      if (sourceForm === metaForm) metaDialog.close();
      if (sourceForm === outageForm) {
        outageForm.reset();
        showOutageForm(false);
      }
      if (sourceForm === handoverForm) handoverForm.reset();
      await onWorkspaceMutated?.();
      await load(saved.id, { retainSelection: true });
      statusMsg.textContent = label('saved');
    } catch (error) {
      let message = error.message;
      if (error.status === 409 && error.current) {
        message = label('conflictDetail', error.message, incidentStatus(error.current.status), error.current.revision);
        q('#inc-conflict-text').textContent = message;
        q('#inc-conflict-banner').hidden = false;
      }
      (formError || statusMsg).textContent = message;
      if (!formError) onToast?.(message, 'error');
    } finally {
      busy = false;
    }
  }

  q('#inc-new-toggle').onclick = () => {
    createError.textContent = '';
    const category = createForm.elements.category.value;
    const priority = createForm.elements.priority.value;
    fillCategories(createForm, category);
    createForm.elements.category.value = category || WORK_ORDER_CATEGORIES[0];
    createForm.elements.priority.value = priority || 'normal';
    createDialog.showModal();
    createForm.elements.title.focus();
  };
  q('#inc-create-cancel').onclick = () => { if (!busy) createDialog.close(); };
  q('#inc-edit').onclick = () => {
    if (!current) return;
    fillMetadata(current);
    metaError.textContent = '';
    metaDialog.showModal();
  };
  q('#inc-meta-cancel').onclick = () => { if (!busy) metaDialog.close(); };
  for (const dialog of [createDialog, metaDialog]) {
    dialog.addEventListener('cancel', (event) => { if (busy) event.preventDefault(); });
  }
  q('#inc-outage-toggle').onclick = () => showOutageForm(outageForm.hidden);
  q('#inc-outage-cancel').onclick = () => showOutageForm(false);
  q('#inc-refresh').onclick = q('#inc-conflict-reload').onclick = () => {
    void load(current?.id || '', { retainSelection: true });
  };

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
      metaError.textContent = error.message;
      return;
    }
    void runMutation(current.id, {
      action: 'update',
      ...data
    }, metaForm);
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
      if (contextOrderId && current) tabs.select('inc-tab-records');
      void load(incidentId, { retainSelection: Boolean(incidentId) });
    },
    localize() {
      renderList();
      if (current && !metaDialog.open && !createDialog.open && q('#inc-conflict-banner').hidden) renderDetail(current);
    },
    refresh() {
      // Do not clobber in-progress form edits or active conflict banners during 5s background sync
      if (!section.classList.contains('is-active')) return;
      if (busy || createDialog.open || metaDialog.open || !q('#inc-conflict-banner').hidden || !outageForm.hidden || handoverForm.elements.note.value.trim()) return;
      if (current && !q('#inc-situation').hidden) requestAnimationFrame(() => miniMap?.invalidateSize({ pan: false }));
      void load(current?.id || '', { background: true, retainSelection: true });
    }
  };
}
