import { formatRelativeTime } from './domain.js';
import { getLang } from './i18n.js';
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
        <span class="eyebrow" id="shift-eyebrow">Active Duty Shift</span>
        <h2 id="shift-active-name">Loading active shift…</h2>
        <p id="shift-active-meta"></p>
      </div>
      <div class="inline-actions">
        <span class="badge" id="shift-tz-badge">Asia/Qostanay</span>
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

    <div class="shifts-snapshot-grid" id="shifts-snapshot-kpis"></div>

    <div class="shifts-columns">
      <article class="panel shifts-form-panel">
        <div class="panel__header">
          <div>
            <h3 data-i18n="shifts.submitHandover">Submit shift handover</h3>
            <p id="shift-form-sub">Auto-compiles active emergencies, outages, overdue SLA items, and unread chats into an immutable handover record.</p>
          </div>
        </div>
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
            <textarea name="priorities" rows="3" placeholder="Verify pressure restoration on ул. Ленина 107–111 by 20:00&#10;Confirm KNS-4 quarterly PM completion"></textarea>
          </label>
          <label class="field">
            <span data-i18n="shifts.pendingDecisions">Pending engineering / supervisory decisions</span>
            <textarea name="pendingDecisions" rows="2" placeholder="Excavation permit approvals, spare parts orders, supervisory sign-off…"></textarea>
          </label>
          <div class="shifts-form__actions">
            <button type="submit" class="button button--primary" id="shift-submit-btn" data-i18n="shifts.submitHandover">Submit shift handover</button>
          </div>
        </form>
      </article>

      <article class="panel shifts-live-items">
        <div class="panel__header">
          <div>
            <h3 data-i18n="shifts.snapshot">Auto-compiled operational snapshot</h3>
            <p id="shift-snap-sub">Live items automatically attached to this shift handover</p>
          </div>
        </div>
        <div id="shifts-snapshot-details" class="shifts-snapshot-details"></div>
      </article>
    </div>

    <article class="panel table-panel">
      <div class="table-heading">
        <strong data-i18n="shifts.history">Handover log</strong>
        <span id="shift-history-sub">Audit-preserved shift handovers with CSV/JSON export</span>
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
`;

function esc(str) {
  const s = document.createElement('span');
  s.textContent = String(str ?? '');
  return s.innerHTML;
}

export function mountShiftsView(section, { onToast, onShiftUpdated, getDispatchers, getCurrentUser }) {
  const eyebrowEl = section.querySelector('#shift-eyebrow');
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

  let pendingHandover = null;
  let activeShift = null;
  let suggestedShiftName = '';

  async function refresh() {
    const ru = getLang() === 'ru';
    eyebrowEl.textContent = ru ? 'Дежурная смена АДС' : 'Active Duty Shift';
    section.querySelector('#shift-form-sub').textContent = ru
      ? 'Автоматически фиксирует активные аварии, отключения, просроченные SLA, ППР и непрочитанные чаты в неизменяемый акт приёма-сдачи.'
      : 'Auto-compiles active emergencies, outages, overdue SLA items, PM tasks, and unread chats into an immutable handover record.';
    section.querySelector('#shift-incoming-label').textContent = ru
      ? 'Принимающий диспетчер (необязательно)'
      : 'Designated incoming dispatcher (optional)';
    section.querySelector('#shift-snap-sub').textContent = ru
      ? 'Актуальные незавершённые задачи, автоматически включаемые в акт'
      : 'Live unresolved operational work attached to this handover';
    section.querySelector('#shift-history-sub').textContent = ru
      ? 'Журнал смен с выгрузкой CSV/JSON'
      : 'Audit-preserved shift handovers with CSV/JSON export';
    handoverForm.elements.outgoingNotes.placeholder = ru
      ? 'Опишите переключения задвижек, статус раскопок, давление в сети и график подвоза воды…'
      : 'Summarize valve operations, active excavation status, pressure observations, and water tanker schedules…';
    handoverForm.elements.priorities.placeholder = ru
      ? 'Проверить восстановление давления по ул. Ленина 107–111 к 20:00\nПодтвердить выполнение квартального ППР КНС-4'
      : 'Verify pressure restoration on ул. Ленина 107–111 by 20:00\nConfirm KNS-4 quarterly PM completion';
    handoverForm.elements.pendingDecisions.placeholder = ru
      ? 'Согласование ордеров на земляные работы, заказ запчастей, решения руководства…'
      : 'Excavation permit approvals, spare parts orders, supervisory sign-off…';
    historyHead.innerHTML = (ru
      ? ['Дата сдачи', 'Сдал → Принял', 'Статус', 'Срез обстановки', 'Комментарий и приоритеты', 'Экспорт / Действия']
      : ['Submitted', 'Outgoing → Incoming', 'Status', 'Operational Snapshot', 'Notes & Priorities', 'Export / Actions']
    ).map((h) => `<th>${esc(h)}</th>`).join('');

    const currentUser = getCurrentUser?.();
    const staffList = (getDispatchers?.() || []).filter((d) => d.id !== currentUser?.id);
    incomingSelect.innerHTML = `<option value="">${esc(ru ? 'Любой уполномоченный диспетчер следующей смены' : 'Any authorized incoming dispatcher')}</option>` +
      staffList.map((d) => `<option value="${esc(d.id)}">${esc(d.displayName)} (${esc(d.role)})</option>`).join('');

    try {
      const [current, history] = await Promise.all([getCurrentShift(), getShiftHandovers()]);
      activeShift = current?.shift || null;
      suggestedShiftName = current?.suggestedShiftName || '';
      const tz = current?.timezone || activeShift?.timezone || 'Asia/Qostanay';
      tzBadge.textContent = tz;
      const snap = current?.snapshot || { counts: {} };
      const c = snap.counts || {};

      if (activeShift) {
        nameEl.textContent = activeShift.shiftName;
        metaEl.textContent = ru
          ? `Старший диспетчер: ${activeShift.leadDispatcherName || 'Дежурный'} · Открыта ${activeShift.startedAtLocal || formatRelativeTime(activeShift.startedAt, Date.now(), 'ru')}${activeShift.summaryNotes ? ` · ${activeShift.summaryNotes}` : ''}`
          : `Lead: ${activeShift.leadDispatcherName || 'Duty Dispatcher'} · Started ${activeShift.startedAtLocal || formatRelativeTime(activeShift.startedAt, Date.now(), 'en')}${activeShift.summaryNotes ? ` · ${activeShift.summaryNotes}` : ''}`;
        startBtn.className = 'button button--secondary button--sm';
        submitBtn.disabled = false;
      } else {
        nameEl.textContent = ru ? 'Активная смена не открыта' : 'No active shift open';
        metaEl.textContent = ru
          ? 'Чтение сводки не открывает смену автоматически. Нажмите «Открыть новую смену» или примите передачу предыдущей смены.'
          : 'Reading operational status does not silently open a shift. Click "Start new shift" or acknowledge the pending handover.';
        startBtn.className = 'button button--primary button--sm';
        submitBtn.disabled = true;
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

      const cards = ru
        ? [
            ['Активные инциденты', c.activeIncidents || 0, c.activeIncidents > 0 ? 'danger' : ''],
            ['Активные отключения', c.activeOutages || 0, c.activeOutages > 0 ? 'danger' : ''],
            ['Плановые отключения', c.scheduledOutages ?? c.plannedOutages ?? 0, 'info'],
            ['Просрочка восстановления', c.overdueRestorations || 0, c.overdueRestorations > 0 ? 'warn' : ''],
            ['Открытые наряды', c.openWorkOrders || 0, ''],
            ['Без бригады / В паузе', `${c.unassignedWorkOrders || 0} / ${c.onHoldWorkOrders || 0}`, (c.unassignedWorkOrders || c.onHoldWorkOrders) > 0 ? 'warn' : ''],
            ['Непрочитанные чаты', c.unreadCommunications || 0, c.unreadCommunications > 0 ? 'info' : ''],
            ['К выполнению ППР', c.duePmSchedules || 0, c.duePmSchedules > 0 ? 'warn' : '']
          ]
        : [
            ['Active Incidents', c.activeIncidents || 0, c.activeIncidents > 0 ? 'danger' : ''],
            ['Active Outages', c.activeOutages || 0, c.activeOutages > 0 ? 'danger' : ''],
            ['Scheduled Outages', c.scheduledOutages ?? c.plannedOutages ?? 0, 'info'],
            ['Overdue Restorations', c.overdueRestorations || 0, c.overdueRestorations > 0 ? 'warn' : ''],
            ['Open Work Orders', c.openWorkOrders || 0, ''],
            ['Unassigned / On Hold', `${c.unassignedWorkOrders || 0} / ${c.onHoldWorkOrders || 0}`, (c.unassignedWorkOrders || c.onHoldWorkOrders) > 0 ? 'warn' : ''],
            ['Unread Comms', c.unreadCommunications || 0, c.unreadCommunications > 0 ? 'info' : ''],
            ['Due PM Schedules', c.duePmSchedules || 0, c.duePmSchedules > 0 ? 'warn' : '']
          ];
      kpisEl.innerHTML = cards.map(([label, val, tone]) => `
        <div class="shift-kpi ${tone ? `shift-kpi--${tone}` : ''}">
          <span>${esc(label)}</span>
          <strong>${esc(val)}</strong>
        </div>
      `).join('');

      const activeOutages = snap.activeOutages || [];
      const urgentWos = snap.urgentWorkOrders || [];
      const onHoldWos = snap.onHoldWorkOrders || [];
      const pendingRev = snap.pendingReviewWorkOrders || [];
      const duePms = snap.duePmSchedules || [];
      detailsEl.innerHTML = `
        <div class="shift-snap-block">
          <h4>${esc(ru ? `Активные и плановые отключения (${activeOutages.length})` : `Active & Planned Outages (${activeOutages.length})`)}</h4>
          ${activeOutages.length
            ? `<ul>${activeOutages.map((o) => `<li><b>${esc(o.title)}</b> — ${esc(o.address)} <span class="badge">${esc(o.restoredAddresses || 0)}/${esc(o.totalAddresses || 0)}</span> <span class="badge">${esc(o.status)}</span></li>`).join('')}</ul>`
            : `<p class="muted-copy">${esc(ru ? 'Активных отключений нет.' : 'No active outages at snapshot time.')}</p>`}
        </div>
        <div class="shift-snap-block">
          <h4>${esc(ru ? `Срочные / просроченные наряды (${urgentWos.length})` : `Urgent / Overdue Work Orders (${urgentWos.length})`)}</h4>
          ${urgentWos.length
            ? `<ul>${urgentWos.map((w) => `<li><span class="mono">${esc(w.reference)}</span> ${esc(w.category)} · ${esc(w.address)} <span class="badge badge--${esc(w.priority)}">${esc(w.priority)}</span></li>`).join('')}</ul>`
            : `<p class="muted-copy">${esc(ru ? 'Срочных незавершённых нарядов нет.' : 'No urgent or overdue work orders pending.')}</p>`}
        </div>
        ${(onHoldWos.length || pendingRev.length) ? `
          <div class="shift-snap-block">
            <h4>${esc(ru ? `Приостановлены (${onHoldWos.length}) / На контроле мастера (${pendingRev.length})` : `On Hold (${onHoldWos.length}) / Pending Review (${pendingRev.length})`)}</h4>
            <ul>
              ${onHoldWos.slice(0, 5).map((w) => `<li><span class="mono">${esc(w.reference)}</span> · ${esc(w.hold_reason || 'hold')} — ${esc(w.address)}</li>`).join('')}
              ${pendingRev.slice(0, 5).map((w) => `<li><span class="mono">${esc(w.reference)}</span> · ${esc(ru ? 'Ожидает приёмки' : 'Awaiting review')} — ${esc(w.address)}</li>`).join('')}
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
                <td><span class="mono">${esc(new Date(h.submittedAt).toLocaleString(ru ? 'ru-RU' : 'en-US'))}</span></td>
                <td>${esc(h.outgoingUserName || 'Dispatcher')}${h.incomingUserName ? `<br/><small>→ ${esc(h.incomingUserName)}</small>` : h.expectedIncomingUserName ? `<br/><small>→ ${esc(h.expectedIncomingUserName)} (${ru ? 'ожидается' : 'expected'})</small>` : ''}</td>
                <td><span class="badge ${h.status === 'acknowledged' ? 'badge--good' : h.supersededAt ? '' : 'badge--warn'}">${esc(statusText)}</span></td>
                <td><small>${hc.activeIncidents || 0} ${ru ? 'инц.' : 'inc'} · ${hc.activeOutages || 0} ${ru ? 'откл.' : 'out'} · ${hc.openWorkOrders || 0} ${ru ? 'нар.' : 'WO'} · ${hc.duePmSchedules || 0} ${ru ? 'ППР' : 'PM'}</small></td>
                <td>
                  <div>${esc(h.outgoingNotes)}</div>
                  ${(h.priorities || []).length ? `<small style="color:var(--muted)">${esc(ru ? 'Приоритеты' : 'Priorities')}: ${esc(h.priorities.join(' · '))}</small>` : ''}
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

  handoverForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const ru = getLang() === 'ru';
    const fd = new FormData(handoverForm);
    const outgoingNotes = String(fd.get('outgoingNotes') || '').trim();
    const priorities = String(fd.get('priorities') || '').split('\n').map((s) => s.trim()).filter(Boolean);
    const pendingDecisions = String(fd.get('pendingDecisions') || '').trim();
    const expectedIncomingUserId = String(fd.get('expectedIncomingUserId') || '').trim();
    try {
      await submitShiftHandover({
        shiftId: activeShift?.id || '',
        expectedRevision: activeShift?.revision,
        expectedIncomingUserId: expectedIncomingUserId || undefined,
        outgoingNotes,
        priorities,
        pendingDecisions
      });
      handoverForm.reset();
      onToast?.(ru ? 'Передача смены оформлена с актуальным срезом обстановки.' : 'Shift handover submitted and locked with live snapshot.');
      await refresh();
    } catch (err) {
      onToast?.(err.message, true);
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
    const defaultName = suggestedShiftName || (ru ? 'Дневная смена АДС (08:00–20:00)' : 'Day Shift (08:00–20:00)');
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
