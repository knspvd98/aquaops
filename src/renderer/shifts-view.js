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
        <span class="eyebrow">Active Duty Shift · Дежурная смена АДС</span>
        <h2 id="shift-active-name">Loading active shift…</h2>
        <p id="shift-active-meta"></p>
      </div>
      <div class="inline-actions">
        <button type="button" class="button button--secondary button--sm" id="shift-start-btn" data-i18n="shifts.startNew">Start new shift</button>
      </div>
    </div>

    <div class="conflict-banner" id="shift-pending-handover" hidden>
      <div>
        <strong>Incoming shift handover awaits your acknowledgement</strong>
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
            <p>Auto-compiles active emergencies, outages, overdue SLA items, and unread chats into an immutable handover record.</p>
          </div>
        </div>
        <form id="shift-handover-form" class="shifts-form">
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
            <button type="submit" class="button button--primary" data-i18n="shifts.submitHandover">Submit shift handover</button>
          </div>
        </form>
      </article>

      <article class="panel shifts-live-items">
        <div class="panel__header">
          <div>
            <h3 data-i18n="shifts.snapshot">Auto-compiled operational snapshot</h3>
            <p>Live items automatically attached to this shift handover</p>
          </div>
        </div>
        <div id="shifts-snapshot-details" class="shifts-snapshot-details"></div>
      </article>
    </div>

    <article class="panel table-panel">
      <div class="table-heading">
        <strong data-i18n="shifts.history">Handover log</strong>
        <span>Audit-preserved shift handovers with CSV/JSON export</span>
      </div>
      <div class="table-scroll">
        <table>
          <thead>
            <tr>
              <th>Submitted</th>
              <th>Outgoing</th>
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

export function mountShiftsView(section, { onToast, onShiftUpdated }) {
  const nameEl = section.querySelector('#shift-active-name');
  const metaEl = section.querySelector('#shift-active-meta');
  const kpisEl = section.querySelector('#shifts-snapshot-kpis');
  const detailsEl = section.querySelector('#shifts-snapshot-details');
  const pendingBanner = section.querySelector('#shift-pending-handover');
  const pendingSummary = section.querySelector('#shift-pending-summary');
  const ackBtn = section.querySelector('#shift-ack-btn');
  const historyBody = section.querySelector('#shifts-history-body');
  const handoverForm = section.querySelector('#shift-handover-form');
  const startBtn = section.querySelector('#shift-start-btn');

  let pendingHandoverId = '';

  async function refresh() {
    try {
      const [current, history] = await Promise.all([getCurrentShift(), getShiftHandovers()]);
      const shift = current?.shift;
      const snap = current?.snapshot || { counts: {} };
      const c = snap.counts || {};

      nameEl.textContent = shift?.shiftName || 'No active shift';
      metaEl.textContent = shift
        ? `Lead: ${shift.leadDispatcherName || 'Duty Dispatcher'} · Started ${formatRelativeTime(shift.startedAt, Date.now(), getLang())}${shift.summaryNotes ? ` · ${shift.summaryNotes}` : ''}`
        : 'Start a shift to begin logging operational handovers.';

      if (current?.pendingHandover) {
        pendingHandoverId = current.pendingHandover.id;
        pendingSummary.textContent = `${current.pendingHandover.outgoingUserName}: ${current.pendingHandover.outgoingNotes}`;
        pendingBanner.hidden = false;
      } else {
        pendingHandoverId = '';
        pendingBanner.hidden = true;
      }

      const cards = [
        ['Active Incidents', c.activeIncidents || 0, c.activeIncidents > 0 ? 'danger' : ''],
        ['Active Outages', c.activeOutages || 0, c.activeOutages > 0 ? 'danger' : ''],
        ['Scheduled Outages', c.scheduledOutages || 0, 'info'],
        ['Overdue Restorations', c.overdueRestorations || 0, c.overdueRestorations > 0 ? 'warn' : ''],
        ['Open Work Orders', c.openWorkOrders || 0, ''],
        ['Unassigned Orders', c.unassignedWorkOrders || 0, c.unassignedWorkOrders > 0 ? 'warn' : ''],
        ['Unread Comms', c.unreadCommunications || 0, c.unreadCommunications > 0 ? 'info' : ''],
        ['Due PM Schedules', c.duePmSchedules || 0, c.duePmSchedules > 0 ? 'warn' : '']
      ];
      kpisEl.innerHTML = cards.map(([label, val, tone]) => `
        <div class="shift-kpi ${tone ? `shift-kpi--${tone}` : ''}">
          <span>${esc(label)}</span>
          <strong>${val}</strong>
        </div>
      `).join('');

      const activeOutages = snap.activeOutages || [];
      const urgentWos = snap.urgentWorkOrders || [];
      detailsEl.innerHTML = `
        <div class="shift-snap-block">
          <h4>Active & Planned Outages (${activeOutages.length})</h4>
          ${activeOutages.length
            ? `<ul>${activeOutages.map((o) => `<li><b>${esc(o.title)}</b> — ${esc(o.address)} <span class="badge">${esc(o.status)}</span></li>`).join('')}</ul>`
            : '<p class="muted-copy">No active outages at snapshot time.</p>'}
        </div>
        <div class="shift-snap-block">
          <h4>Urgent / Unassigned Work Orders (${urgentWos.length})</h4>
          ${urgentWos.length
            ? `<ul>${urgentWos.map((w) => `<li><span class="mono">${esc(w.reference)}</span> ${esc(w.category)} · ${esc(w.address)} <span class="badge badge--${esc(w.priority)}">${esc(w.priority)}</span></li>`).join('')}</ul>`
            : '<p class="muted-copy">No urgent or unassigned orders pending.</p>'}
        </div>
      `;

      historyBody.innerHTML = (history || []).length
        ? history.map((h) => {
            const hc = h.snapshot?.counts || {};
            return `
              <tr>
                <td><span class="mono">${esc(new Date(h.submittedAt).toLocaleString())}</span></td>
                <td>${esc(h.outgoingUserName || 'Dispatcher')}${h.incomingUserName ? `<br/><small>→ ${esc(h.incomingUserName)}</small>` : ''}</td>
                <td><span class="badge ${h.status === 'acknowledged' ? 'badge--good' : 'badge--warn'}">${esc(h.status)}</span></td>
                <td><small>${hc.activeIncidents || 0} inc · ${hc.activeOutages || 0} out · ${hc.openWorkOrders || 0} WO</small></td>
                <td>
                  <div>${esc(h.outgoingNotes)}</div>
                  ${(h.priorities || []).length ? `<small style="color:var(--muted)">Priorities: ${esc(h.priorities.join(' · '))}</small>` : ''}
                </td>
                <td>
                  <div class="inline-actions">
                    <button type="button" class="button button--ghost button--sm" data-export-csv="${esc(h.id)}">CSV</button>
                    <button type="button" class="button button--ghost button--sm" data-export-json="${esc(h.id)}">JSON</button>
                    ${h.status === 'submitted' ? `<button type="button" class="button button--primary button--sm" data-ack-id="${esc(h.id)}">Accept</button>` : ''}
                  </div>
                </td>
              </tr>
            `;
          }).join('')
        : '<tr><td colspan="6" class="muted-copy" style="text-align:center;padding:24px">No shift handovers recorded yet.</td></tr>';

      historyBody.querySelectorAll('[data-export-csv]').forEach((btn) => {
        btn.addEventListener('click', () => exportShiftHandover(btn.dataset.exportCsv, 'csv').catch((e) => onToast?.(e.message, true)));
      });
      historyBody.querySelectorAll('[data-export-json]').forEach((btn) => {
        btn.addEventListener('click', () => exportShiftHandover(btn.dataset.exportJson, 'json').catch((e) => onToast?.(e.message, true)));
      });
      historyBody.querySelectorAll('[data-ack-id]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          try {
            await acknowledgeShiftHandover(btn.dataset.ackId);
            onToast?.('Shift handover acknowledged.');
            await refresh();
          } catch (e) { onToast?.(e.message, true); }
        });
      });

      onShiftUpdated?.(shift);
    } catch (err) {
      onToast?.(err.message || 'Could not load shift data.', true);
    }
  }

  handoverForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const fd = new FormData(handoverForm);
    const outgoingNotes = String(fd.get('outgoingNotes') || '').trim();
    const priorities = String(fd.get('priorities') || '').split('\n').map((s) => s.trim()).filter(Boolean);
    const pendingDecisions = String(fd.get('pendingDecisions') || '').trim();
    try {
      await submitShiftHandover({ outgoingNotes, priorities, pendingDecisions });
      handoverForm.reset();
      onToast?.('Shift handover submitted and locked with live snapshot.');
      await refresh();
    } catch (err) {
      onToast?.(err.message, true);
    }
  });

  ackBtn.addEventListener('click', async () => {
    if (!pendingHandoverId) return;
    try {
      await acknowledgeShiftHandover(pendingHandoverId);
      onToast?.('Incoming shift handover acknowledged.');
      await refresh();
    } catch (err) {
      onToast?.(err.message, true);
    }
  });

  startBtn.addEventListener('click', async () => {
    const hour = new Date().getHours();
    const defaultName = hour >= 8 && hour < 20 ? 'Дневная смена АДС (08:00–20:00)' : 'Ночная смена АДС (20:00–08:00)';
    try {
      await startNewShift({ shiftName: defaultName });
      onToast?.(`Started shift: ${defaultName}`);
      await refresh();
    } catch (err) {
      onToast?.(err.message, true);
    }
  });

  return { refresh };
}
