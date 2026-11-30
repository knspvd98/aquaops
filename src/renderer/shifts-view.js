import { formatRelativeTime, PRIORITY_LABELS } from './domain.js';
import { getLang, localizedCategory, t } from './i18n.js';
import { mountWorkspaceTabs } from './workspace-tabs.js';
import {
  acknowledgeShiftHandover,
  exportShiftHandover,
  getCurrentShift,
  getShiftHandovers,
  startNewShift,
  submitShiftHandover
} from './data-store.js';

export const shiftsViewMarkup = `
  <div class="shifts-shell" id="shifts-shell">
    <div class="shifts-banner panel" id="shifts-current-banner">
      <div>
        <h2 id="shift-active-name">Loading active shift…</h2>
        <p id="shift-active-meta"></p>
      </div>
      <div class="inline-actions">
        <span class="muted-copy" id="shift-tz-badge"></span>
        <button type="button" class="button button--primary button--sm" id="shift-write-btn" data-i18n="shifts.record" hidden>Record handover</button>
        <button type="button" class="button button--primary button--sm" id="shift-start-btn" data-i18n="shifts.startNew">Start new shift</button>
      </div>
    </div>

    <div class="conflict-banner" id="shift-pending-handover" hidden>
      <div>
        <strong id="shift-pending-title">Incoming shift handover awaits your acknowledgement</strong>
        <p id="shift-pending-summary" style="margin:4px 0 0"></p>
      </div>
      <button type="button" class="button button--primary button--sm" id="shift-ack-btn" data-i18n="shifts.acknowledge">Acknowledge handover</button>
    </div>

    <div class="workspace-tabs" id="shift-tabs" role="tablist" aria-label="Shift workspace" data-i18n-aria-label="shifts.tabs">
      <button type="button" role="tab" id="shift-tab-live" aria-controls="shift-live" aria-selected="true" data-i18n="shifts.snapshot">Operational briefing</button>
      <button type="button" role="tab" id="shift-tab-log" aria-controls="shift-log" aria-selected="false" data-i18n="shifts.history">Handover log</button>
    </div>
    <div class="shift-briefing" id="shift-live" role="tabpanel" aria-labelledby="shift-tab-live">
      <article class="panel shifts-live-items">
        <div class="panel__header">
          <div>
            <h3 data-i18n="shifts.priorityRecords">Priority records</h3>
            <p id="shift-snap-sub">Open records included in the handover</p>
          </div>
        </div>
        <div id="shifts-snapshot-details" class="shifts-snapshot-details"></div>
      </article>

      <aside class="panel shift-briefing__counts"><h3 data-i18n="shifts.openCounts">Current workload</h3><dl class="shifts-briefing-counts" id="shifts-snapshot-kpis"></dl></aside>
    </div>
    <div id="shift-log" role="tabpanel" aria-labelledby="shift-tab-log" hidden>
    <article class="panel table-panel">
      <div class="table-heading">
        <strong data-i18n="shifts.history">Handover log</strong>
        <span id="shift-history-sub">Completed and pending handovers</span>
      </div>
      <div class="table-scroll">
        <table>
          <thead>
            <tr id="shifts-history-head">
              <th>Submitted</th>
              <th>Outgoing → Incoming</th>
              <th>Status</th>
              <th>Operational Snapshot</th>
              <th>Notes & Priorities</th>
              <th>Export</th>
            </tr>
          </thead>
          <tbody id="shifts-history-body"></tbody>
        </table>
      </div>
    </article>
    </div>
      <dialog class="modal shift-editor" id="shift-editor" aria-labelledby="shift-editor-title">
        <header>
          <div><h2 id="shift-editor-title" data-i18n="shifts.record">Record handover</h2><p id="shift-form-sub"></p></div>
          <button type="button" class="icon-button" id="shift-editor-close" aria-label="Close" data-i18n-aria-label="connection.close">×</button>
        </header>
        <form id="shift-handover-form" class="shifts-form">
          <label class="field">
            <span id="shift-incoming-label">Designated incoming dispatcher (optional)</span>
            <select name="expectedIncomingUserId" id="shift-incoming-select"></select>
          </label>
          <label class="field">
            <span data-i18n="shifts.outgoingNotes">Outgoing shift notes & operational summary</span>
            <textarea name="outgoingNotes" rows="3" required minlength="5" placeholder="Summarize valve operations, active excavation status, pressure observations, and water tanker schedules…"></textarea>
          </label>
          <label class="field">
            <span data-i18n="shifts.priorities">Priority actions for incoming shift (one per line)</span>
            <textarea name="priorities" rows="3" placeholder="Verify pressure restoration on affected streets&#10;Confirm scheduled pump station PM completion"></textarea>
          </label>
          <label class="field">
            <span data-i18n="shifts.pendingDecisions">Pending engineering / supervisory decisions</span>
            <textarea name="pendingDecisions" rows="2" placeholder="Excavation permit approvals, spare parts orders, supervisory sign-off…"></textarea>
          </label>
          <p class="form-error" id="shift-editor-error" role="alert"></p>
          <div class="shifts-form__actions">
            <button type="submit" class="button button--primary" id="shift-submit-btn" data-i18n="shifts.submitHandover">Submit shift handover</button>
          </div>
        </form>
      </dialog>
  </div>
`;

function esc(str) {
  const s = document.createElement('span');
  s.textContent = String(str ?? '');
  return s.innerHTML;
}

export function mountShiftsView(section, { onToast, onShiftUpdated, getDispatchers, getCurrentUser, openRecord }) {
  const nameEl = section.querySelector('#shift-active-name');
  const metaEl = section.querySelector('#shift-active-meta');
  const tzBadge = section.querySelector('#shift-tz-badge');
  const kpisEl = section.querySelector('#shifts-snapshot-kpis');
  const detailsEl = section.querySelector('#shifts-snapshot-details');
  const pendingBanner = section.querySelector('#shift-pending-handover');
  const pendingTitle = section.querySelector('#shift-pending-title');
  const pendingSummary = section.querySelector('#shift-pending-summary');
  const ackBtn = section.querySelector('#shift-ack-btn');
  const historyHead = section.querySelector('#shifts-history-head');
  const historyBody = section.querySelector('#shifts-history-body');
  const handoverForm = section.querySelector('#shift-handover-form');
  const incomingSelect = section.querySelector('#shift-incoming-select');
  const submitBtn = section.querySelector('#shift-submit-btn');
  const startBtn = section.querySelector('#shift-start-btn');
  const writeBtn = section.querySelector('#shift-write-btn');
  const editor = section.querySelector('#shift-editor');
  const editorError = section.querySelector('#shift-editor-error');
  mountWorkspaceTabs(section.querySelector('#shift-tabs'));
  let handoverShift = null;
  let submitting = false;
  writeBtn.onclick = () => {
    if (!activeShift) return;
    handoverShift = activeShift;
    editorError.textContent = '';
    editor.showModal();
    handoverForm.elements.outgoingNotes.focus();
  };
  section.querySelector('#shift-editor-close').onclick = () => { if (!submitting) editor.close(); };
  editor.addEventListener('cancel', (event) => { if (submitting) event.preventDefault(); });

  let pendingHandover = null;
  let activeShift = null;
  let suggestedShiftName = '';

  async function refresh() {
    const ru = getLang() === 'ru';
    section.querySelector('#shift-form-sub').textContent = ru
      ? 'Текущая сводка сохраняется вместе с передачей смены.'
      : 'The current briefing is saved with your handover.';
    section.querySelector('#shift-incoming-label').textContent = ru
      ? 'Принимающий диспетчер (необязательно)'
      : 'Designated incoming dispatcher (optional)';
    section.querySelector('#shift-snap-sub').textContent = ru
      ? 'Актуальные незавершённые задачи, автоматически включаемые в акт'
      : 'Live unresolved operational work attached to this handover';
    section.querySelector('#shift-history-sub').textContent = ru
      ? 'Журнал смен с выгрузкой CSV/JSON'
      : 'Completed and pending handovers';
    handoverForm.elements.outgoingNotes.placeholder = ru
      ? 'Опишите переключения задвижек, статус раскопок, давление в сети и график подвоза воды…'
      : 'Summarize valve operations, active excavation status, pressure observations, and water tanker schedules…';
    handoverForm.elements.priorities.placeholder = ru
      ? 'Проверить восстановление давления на отключённых участках\nПодтвердить выполнение плановых работ ППР'
      : 'Verify pressure restoration on affected streets\nConfirm scheduled pump station PM completion';
    handoverForm.elements.pendingDecisions.placeholder = ru
      ? 'Согласование ордеров на земляные работы, заказ запчастей, решения руководства…'
      : 'Excavation permit approvals, spare parts orders, supervisory sign-off…';
    historyHead.innerHTML = (ru
      ? ['Дата сдачи', 'Сдал → Принял', 'Статус', 'Срез обстановки', 'Комментарий и приоритеты', 'Экспорт / Действия']
      : ['Submitted', 'Outgoing → Incoming', 'Status', 'Operational Snapshot', 'Notes & Priorities', 'Export / Actions']
    ).map((h) => `<th>${esc(h)}</th>`).join('');

    const currentUser = getCurrentUser?.();
    const staffList = (getDispatchers?.() || []).filter((d) => d.id !== currentUser?.id);
    const incoming = incomingSelect.value;
    incomingSelect.innerHTML = `<option value="">${esc(ru ? 'Любой уполномоченный диспетчер следующей смены' : 'Any authorized incoming dispatcher')}</option>` +
      staffList.map((d) => `<option value="${esc(d.id)}">${esc(d.displayName)} (${esc(d.role)})</option>`).join('');

    if (staffList.some((staff) => staff.id === incoming)) incomingSelect.value = incoming;

    try {
      const [current, history] = await Promise.all([getCurrentShift(), getShiftHandovers()]);
      activeShift = current?.shift || null;
      suggestedShiftName = current?.suggestedShiftName || '';
      const tz = current?.timezone || activeShift?.timezone || 'UTC';
      tzBadge.textContent = tz;
      const snap = current?.snapshot || { counts: {} };
      const c = snap.counts || {};

      if (activeShift) {
        nameEl.textContent = activeShift.shiftName;
        metaEl.textContent = ru
          ? `Старший диспетчер: ${activeShift.leadDispatcherName || 'Дежурный'} · Открыта ${activeShift.startedAtLocal || formatRelativeTime(activeShift.startedAt, Date.now(), 'ru')}${activeShift.summaryNotes ? ` · ${activeShift.summaryNotes}` : ''}`
          : `Lead: ${activeShift.leadDispatcherName || 'Duty Dispatcher'} · Started ${activeShift.startedAtLocal || formatRelativeTime(activeShift.startedAt, Date.now(), 'en')}${activeShift.summaryNotes ? ` · ${activeShift.summaryNotes}` : ''}`;
        startBtn.className = 'button button--secondary button--sm';
        writeBtn.hidden = false;
      } else {
        nameEl.textContent = ru ? 'Активная смена не открыта' : 'No active shift open';
        metaEl.textContent = ru
          ? 'Откройте смену или примите передачу от предыдущего диспетчера.'
          : 'Start a shift or accept the previous operator’s handover.';
        startBtn.className = 'button button--primary button--sm';
        writeBtn.hidden = true;
      }

      pendingHandover = current?.pendingHandover || null;
      if (pendingHandover) {
        pendingTitle.textContent = ru
          ? 'Входящая передача смены ожидает подтверждения'
          : 'Incoming shift handover awaits acknowledgement';
        pendingSummary.textContent = `${pendingHandover.outgoingUserName}${pendingHandover.expectedIncomingUserName ? ` → ${pendingHandover.expectedIncomingUserName}` : ''}: ${pendingHandover.outgoingNotes}`;
        ackBtn.disabled = pendingHandover.canAcknowledge === false;
        ackBtn.title = pendingHandover.canAcknowledge === false
          ? (ru ? 'Сдавший диспетчер не может сам принять смену — требуется принимающий диспетчер или руководитель.' : 'Outgoing dispatcher cannot self-acknowledge; incoming operator or supervisor required.')
          : '';
        pendingBanner.hidden = false;
      } else {
        pendingBanner.hidden = true;
      }

      const metrics = [
        [ru ? 'Аварии' : 'Active incidents', c.activeIncidents, 'is-urgent'],
        [ru ? 'Активные отключения' : 'Active outages', c.activeOutages, ''],
        [ru ? 'Просрочено восстановление' : 'Overdue restorations', c.overdueRestorations, 'is-overdue'],
        [ru ? 'Просроченные наряды' : 'Overdue work orders', c.overdueWorkOrders, 'is-overdue'],
        [ru ? 'Плановые отключения' : 'Scheduled outages', c.scheduledOutages ?? c.plannedOutages, ''],
        [ru ? 'Открытые наряды' : 'Open work orders', c.openWorkOrders, ''],
        [ru ? 'Без бригады / на паузе' : 'Unassigned / on hold', `${c.unassignedWorkOrders || 0} / ${c.onHoldWorkOrders || 0}`, ''],
        [ru ? 'Ожидают приёмки' : 'Awaiting review', c.pendingSupervisorReviews, ''],
        [ru ? 'Непрочитанные сообщения' : 'Unread messages', c.unreadCommunications, ''],
        [ru ? 'К выполнению ППР' : 'Maintenance due', c.duePmSchedules, '']
      ];
      kpisEl.innerHTML = metrics.map(([label, value, tone]) => `
        <div class="${value > 0 ? tone : ''}"><dt>${esc(label)}</dt><dd>${esc(value ?? 0)}</dd></div>
      `).join('');

      const activeIncidents = snap.activeIncidents || [];
      const activeOutages = snap.activeOutages || [];
      const urgentWos = snap.urgentWorkOrders || [];
      const onHoldWos = snap.onHoldWorkOrders || [];
      const pendingRev = snap.pendingReviewWorkOrders || [];
      const duePms = snap.duePmSchedules || [];
      const recordLink = (kind, id, label) => `<button type="button" class="text-button" data-shift-record="${kind}" data-shift-record-id="${esc(id)}">${esc(label)}</button>`;
      detailsEl.innerHTML = `
        ${activeIncidents.length ? `<section class="shift-snap-block">
          <h4>${ru ? 'Активные аварии' : 'Active incidents'}</h4>
          <ul>${activeIncidents.slice(0, 10).map((i) => `<li>${recordLink('incident', i.id, i.title || i.reference)}<small>${[i.address, i.reference].filter(Boolean).map(esc).join(' · ')}</small></li>`).join('')}</ul>
        </section>` : ''}
        <div class="shift-snap-block">
          <h4>${esc(ru ? `Активные и плановые отключения (${activeOutages.length})` : `Active & Planned Outages (${activeOutages.length})`)}</h4>
          ${activeOutages.length
            ? `<ul>${activeOutages.map((o) => `<li>${recordLink('outage', o.id, o.title)} · ${esc(o.address)} ${o.totalAddresses > 0 ? `· ${esc(o.restoredAddresses || 0)}/${esc(o.totalAddresses)} ${ru ? 'восстановлено' : 'restored'}` : ''}</li>`).join('')}</ul>`
            : `<p class="muted-copy">${esc(ru ? 'Активных отключений нет.' : 'No active outages at snapshot time.')}</p>`}
        </div>
        <div class="shift-snap-block">
          <h4>${esc(ru ? `Срочные / просроченные наряды (${urgentWos.length})` : `Urgent / Overdue Work Orders (${urgentWos.length})`)}</h4>
          ${urgentWos.length
            ? `<ul>${urgentWos.map((w) => `<li>${recordLink('work', w.id, w.address || w.reference)}<small>${[localizedCategory(w.category), t('priority.' + w.priority, PRIORITY_LABELS[w.priority]), w.reference].filter(Boolean).map(esc).join(' · ')}</small></li>`).join('')}</ul>`
            : `<p class="muted-copy">${esc(ru ? 'Срочных незавершённых нарядов нет.' : 'No urgent or overdue work orders pending.')}</p>`}
        </div>
        ${(onHoldWos.length || pendingRev.length) ? `
          <div class="shift-snap-block">
            <h4>${esc(ru ? `Приостановлены (${onHoldWos.length}) / На контроле мастера (${pendingRev.length})` : `On Hold (${onHoldWos.length}) / Pending Review (${pendingRev.length})`)}</h4>
            <ul>
              ${onHoldWos.slice(0, 5).map((w) => `<li>${recordLink('work', w.id, w.reference)} · ${esc(w.hold_reason || 'hold')} — ${esc(w.address)}</li>`).join('')}
              ${pendingRev.slice(0, 5).map((w) => `<li>${recordLink('work', w.id, w.reference)} · ${esc(ru ? 'Ожидает приёмки' : 'Awaiting review')} — ${esc(w.address)}</li>`).join('')}
            </ul>
          </div>
        ` : ''}
        ${duePms.length ? `
          <div class="shift-snap-block">
            <h4>${esc(ru ? `К выполнению ППР (${duePms.length})` : `Due Preventive Maintenance (${duePms.length})`)}</h4>
            <ul>${duePms.slice(0, 5).map((p) => `<li><span class="mono">${esc(p.asset_code)}</span> ${esc(p.title)} (<span class="mono">${esc(String(p.next_due_at).slice(0, 10))}</span>)</li>`).join('')}</ul>
          </div>
        ` : ''}
      `;

      historyBody.innerHTML = (history || []).length
        ? history.map((h) => {
            const hc = h.snapshot?.counts || {};
            const statusText = h.supersededAt
              ? (ru ? 'Заменена' : 'Superseded')
              : h.status === 'acknowledged'
                ? (ru ? 'Принята' : 'Acknowledged')
                : (ru ? 'Ожидает приёмки' : 'Submitted');
            return `
              <tr>
                <td><span class="mono">${esc(new Intl.DateTimeFormat(getLang(), { timeZone: tz, dateStyle: 'medium', timeStyle: 'short' }).format(new Date(h.submittedAt)))}</span></td>
                <td>${esc(h.outgoingUserName || 'Dispatcher')}${h.incomingUserName ? `<br/><small>→ ${esc(h.incomingUserName)}</small>` : h.expectedIncomingUserName ? `<br/><small>→ ${esc(h.expectedIncomingUserName)} (${ru ? 'ожидается' : 'expected'})</small>` : ''}</td>
                <td>${esc(statusText)}</td>
                <td><small>${hc.activeIncidents || 0} ${ru ? 'инц.' : 'inc'} · ${hc.activeOutages || 0} ${ru ? 'откл.' : 'out'} · ${hc.openWorkOrders || 0} ${ru ? 'нар.' : 'WO'} · ${hc.duePmSchedules || 0} ${ru ? 'ППР' : 'PM'}</small></td>
                <td>
                  <div>${esc(h.outgoingNotes)}</div>
                  ${(h.priorities || []).length ? `<small class="muted-copy">${ru ? 'Приоритеты' : 'Priorities'} · ${esc(h.priorities.join(' · '))}</small>` : ''}
                  ${h.pendingDecisions ? `<div class="muted-copy">${ru ? 'Ожидают решения' : 'Pending decisions'} · ${esc(h.pendingDecisions)}</div>` : ''}
                </td>
                <td>
                  <div class="inline-actions">
                    <button type="button" class="button button--ghost button--sm" data-export-csv="${esc(h.id)}">CSV</button>
                    <button type="button" class="button button--ghost button--sm" data-export-json="${esc(h.id)}">JSON</button>
                    ${h.status === 'submitted' && !h.supersededAt ? `<button type="button" class="button button--primary button--sm" data-ack-id="${esc(h.id)}">${esc(ru ? 'Принять' : 'Accept')}</button>` : ''}
                  </div>
                </td>
              </tr>
            `;
          }).join('')
        : `<tr><td colspan="6" class="muted-copy" style="text-align:center;padding:24px">${esc(ru ? 'Передачи смен ещё не зафиксированы.' : 'No shift handovers recorded yet.')}</td></tr>`;

      historyBody.querySelectorAll('[data-export-csv]').forEach((btn) => {
        btn.addEventListener('click', () => exportShiftHandover(btn.dataset.exportCsv, 'csv', getLang()).catch((e) => onToast?.(e.message, true)));
      });
      historyBody.querySelectorAll('[data-export-json]').forEach((btn) => {
        btn.addEventListener('click', () => exportShiftHandover(btn.dataset.exportJson, 'json', getLang()).catch((e) => onToast?.(e.message, true)));
      });
      historyBody.querySelectorAll('[data-ack-id]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          try {
            await acknowledgeShiftHandover(btn.dataset.ackId, {});
            onToast?.(ru ? 'Передача смены принята.' : 'Shift handover acknowledged.');
            await refresh();
          } catch (e) { onToast?.(e.message, true); }
        });
      });

      onShiftUpdated?.(activeShift);
    } catch (err) {
      onToast?.(err.message || 'Could not load shift data.', true);
    }
  }

  detailsEl.addEventListener('click', (event) => {
    const button = event.target.closest('[data-shift-record]');
    if (button) openRecord?.(button.dataset.shiftRecord, button.dataset.shiftRecordId);
  });

  handoverForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const ru = getLang() === 'ru';
    const fd = new FormData(handoverForm);
    const outgoingNotes = String(fd.get('outgoingNotes') || '').trim();
    const priorities = String(fd.get('priorities') || '').split('\n').map((s) => s.trim()).filter(Boolean);
    const pendingDecisions = String(fd.get('pendingDecisions') || '').trim();
    const expectedIncomingUserId = String(fd.get('expectedIncomingUserId') || '').trim();
    if (submitting || !handoverShift) return;
    submitting = true;
    submitBtn.disabled = true;
    editorError.textContent = '';
    try {
      await submitShiftHandover({
        shiftId: handoverShift.id,
        expectedRevision: handoverShift.revision,
        expectedIncomingUserId: expectedIncomingUserId || undefined,
        outgoingNotes,
        priorities,
        pendingDecisions
      });
      handoverForm.reset();
      editor.close();
      onToast?.(ru ? 'Передача смены оформлена с актуальным срезом обстановки.' : 'Shift handover submitted and locked with live snapshot.');
      await refresh();
    } catch (err) {
      editorError.textContent = err.message;
    } finally {
      submitting = false;
      submitBtn.disabled = false;
    }
  });

  ackBtn.addEventListener('click', async () => {
    if (!pendingHandover?.id) return;
    const ru = getLang() === 'ru';
    try {
      await acknowledgeShiftHandover(pendingHandover.id, {});
      onToast?.(ru ? 'Передача смены подтверждена, новая смена открыта.' : 'Incoming shift handover acknowledged.');
      await refresh();
    } catch (err) {
      onToast?.(err.message, true);
    }
  });

  startBtn.addEventListener('click', async () => {
    const ru = getLang() === 'ru';
    const defaultName = suggestedShiftName || (ru ? 'Оперативная смена' : 'Operations shift');
    if (activeShift && !window.confirm(t('shifts.confirmReplace'))) return;
    try {
      await startNewShift({ shiftName: defaultName, forceCloseCurrent: Boolean(activeShift) });
      onToast?.(ru ? `Смена открыта: ${defaultName}` : `Started shift: ${defaultName}`);
      await refresh();
    } catch (err) {
      onToast?.(err.message, true);
    }
  });

  return { refresh };
}
