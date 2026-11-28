import { appConfig } from './config.js';
import { localDateTime } from '../../server/lib/regional.mjs';
import { formatOrgDateTime, getLang, localizedCategory, t } from './i18n.js';
import {
  createFollowUpWorkOrder,
  createPmSchedule,
  createTerritory,
  saveWorkflowTemplate,
  deleteCategory,
  deleteGisDataset,
  deleteTerritory,
  deleteWorkflowTemplate,
  downloadAdminBackup,
  executeGisImport,
  flushTelegramOutbox,
  generateDuePmWorkOrders,
  getAdminAuditLogs,
  getAnalyticsDrilldown,
  getCategories,
  getCommProviders,
  getGisDatasets,
  getGisStats,
  getPmCalendar,
  getPmSchedules,
  getTelegramConfig,
  getTerritories,
  getWorkflowPolicy,
  getWorkflowTemplates,
  importRudnyCatalog,
  pollTelegramNow,
  previewGisImport,
  registerManualGisAddress,
  saveCategory,
  saveTelegramConfig,
  saveWorkflowPolicy,
  updateCommProvider,
  updatePmSchedule
} from './data-store.js';

function esc(str) {
  const s = document.createElement('span');
  s.textContent = String(str ?? '');
  return s.innerHTML.replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

export const pmPanelMarkup = `
  <article class="panel pm-panel" id="pm-panel">
    <div class="panel__header">
      <div>
        <h3 id="pm-panel-title">Preventive maintenance schedules</h3>
        <p id="pm-panel-summary">Scheduled recurring inspections and equipment servicing that generate real CMMS work orders.</p>
      </div>
      <div class="inline-actions">
        <button type="button" class="button button--secondary button--sm" id="pm-toggle-add" data-i18n="assets.addPmSchedule">Add PM schedule</button>
        <button type="button" class="button button--primary button--sm" id="pm-generate-due" data-i18n="assets.generateDuePm">Generate due PM work orders</button>
      </div>
    </div>
    <div class="pm-tabs" id="pm-tabs" role="tablist">
      <button type="button" class="is-active" data-pm-tab="schedules">Schedules</button>
      <button type="button" data-pm-tab="calendar">Upcoming calendar (60d)</button>
      <button type="button" data-pm-tab="overdue">Overdue & missed</button>
      <button type="button" data-pm-tab="history">Maintenance history</button>
    </div>
    <form id="pm-add-form" class="pm-add-form" hidden>
      <select name="assetId" required aria-label="Asset"></select>
      <input name="title" required minlength="3" maxlength="180" placeholder="Maintenance task title" />
      <select name="workType" aria-label="Work type">
        <option value="preventive">Preventive (PM)</option>
        <option value="inspection">Inspection</option>
        <option value="planned_repair">Planned repair</option>
      </select>
      <input name="intervalDays" type="number" min="1" max="3650" value="90" style="width:86px" title="Interval days" />
      <select name="cadenceMode" aria-label="Cadence mode">
        <option value="fixed_schedule">Fixed schedule</option>
        <option value="from_completion">From completion</option>
      </select>
      <select name="assignedCrewId" aria-label="Assigned crew"></select>
      <input name="nextDueAt" type="date" required />
      <label class="pm-auto-check"><input type="checkbox" name="autoGenerate" checked /><span>Generate automatically</span></label>
      <button type="submit" class="button button--primary button--sm">Save</button>
    </form>
    <div class="pm-list" id="pm-list"></div>
    <dialog class="modal pm-change-dialog" id="pm-change-dialog" aria-labelledby="pm-change-title">
      <form id="pm-change-form" method="dialog">
        <header><h2 id="pm-change-title"></h2><button type="button" class="icon-button" data-close="pm-change-dialog" data-i18n-aria-label="connection.close" aria-label="Close">×</button></header>
        <p id="pm-change-schedule" class="muted-copy"></p>
        <label class="field" id="pm-change-date"><span id="pm-change-date-label">New due date</span><input type="date" name="nextDueAt" /></label>
        <label class="field"><span id="pm-change-reason-label">Reason</span><textarea name="reason" rows="3" required maxlength="400"></textarea></label>
        <p class="form-error" id="pm-change-error" role="alert"></p>
        <footer><button class="button button--ghost" type="button" data-close="pm-change-dialog" data-i18n="connection.close">Close</button><button class="button button--primary" type="submit" id="pm-change-submit"></button></footer>
      </form>
    </dialog>
  </article>
`;

export function mountPmPanel(root, { getAssets, getCrews, onToast, onWorkspaceMutated, onOpenWorkOrder }) {
  const titleEl = root.querySelector('#pm-panel-title');
  const listEl = root.querySelector('#pm-list');
  const summaryEl = root.querySelector('#pm-panel-summary');
  const genBtn = root.querySelector('#pm-generate-due');
  const toggleAddBtn = root.querySelector('#pm-toggle-add');
  const addForm = root.querySelector('#pm-add-form');
  const tabsWrap = root.querySelector('#pm-tabs');
  const changeDialog = root.querySelector('#pm-change-dialog');
  const changeForm = root.querySelector('#pm-change-form');
  const changeDate = root.querySelector('#pm-change-date');
  const changeSubmit = root.querySelector('#pm-change-submit');
  const changeError = root.querySelector('#pm-change-error');
  let changeSchedule;
  let changeAction;

  function openScheduleChange(id, action) {
    const schedule = schedulesCache.find((item) => item.id === id);
    if (!schedule) return;
    changeAction = action;
    changeSchedule = schedule;
    const ru = getLang() === 'ru';
    const cancel = action === 'cancel';
    changeForm.reset();
    changeError.textContent = '';
    root.querySelector('#pm-change-title').textContent = cancel
      ? (ru ? 'Отменить график' : 'Cancel maintenance schedule')
      : (ru ? 'Перенести дату обслуживания' : 'Reschedule maintenance');
    root.querySelector('#pm-change-schedule').textContent = schedule.assetCode + ' · ' + schedule.title;
    root.querySelector('#pm-change-date-label').textContent = ru ? 'Новая дата' : 'New due date';
    root.querySelector('#pm-change-reason-label').textContent = ru ? 'Причина' : 'Reason';
    changeDate.hidden = cancel;
    changeForm.elements.nextDueAt.disabled = cancel;
    changeForm.elements.nextDueAt.required = !cancel;
    changeForm.elements.nextDueAt.value = schedule.nextDueAt.slice(0, 10);
    changeSubmit.textContent = cancel ? (ru ? 'Отменить график' : 'Cancel schedule') : (ru ? 'Сохранить дату' : 'Save due date');
    changeDialog.showModal();
  }

  function dateLabel(date) {
    if (!date) return '';
    return new Intl.DateTimeFormat(getLang(), { timeZone: 'UTC', dateStyle: 'medium' }).format(new Date(date + 'T12:00:00Z'));
  }


  let activeTab = 'schedules';
  let schedulesCache = [];
  let calendarCache = null;

  function updateTabLabels() {
    const ru = getLang() === 'ru';
    titleEl.textContent = ru ? 'Планово-предупредительный ремонт (ППР)' : 'Preventive maintenance (PM)';
    const labels = ru
      ? { schedules: 'Графики', calendar: 'Календарь (60 дн.)', overdue: 'Просрочка и пропуски', history: 'История ППР' }
      : { schedules: 'Schedules', calendar: 'Upcoming calendar (60d)', overdue: 'Overdue & missed', history: 'Maintenance history' };
    tabsWrap.querySelectorAll('[data-pm-tab]').forEach((btn) => {
      btn.textContent = labels[btn.dataset.pmTab] || btn.dataset.pmTab;
      btn.classList.toggle('is-active', btn.dataset.pmTab === activeTab);
    });
  }

  function renderCurrentTab() {
    const ru = getLang() === 'ru';
    const today = calendarCache?.today || localDateTime(new Date(), appConfig.timezone).slice(0, 10);

    if (activeTab === 'calendar') {
      const upcoming = calendarCache?.upcoming || [];
      if (!upcoming.length) {
        listEl.innerHTML = `<p class="muted-copy" style="padding:12px 14px">${esc(ru ? 'Нет запланированных работ ППР в ближайшие 60 дней.' : 'No upcoming PM occurrences in the next 60 days.')}</p>`;
        return;
      }
      const days = Map.groupBy(upcoming, (item) => item.plannedDate);
      listEl.innerHTML = [...days].map(([date, items]) => `
        <section class="pm-agenda-day">
          <h4><time datetime="${esc(date)}">${esc(dateLabel(date))}</time></h4>
          <ul>${items.map((item) => `
            <li class="pm-agenda-item ${item.isOverdue ? 'is-overdue' : ''}">
              <div><strong>${esc(item.title)}</strong>
              <small>${esc(item.assetCode)} · ${esc(item.assetName)}${item.assignedCrewName ? ` · ${esc(item.assignedCrewName)}` : ''}</small></div>
              <div class="inline-actions">
                ${item.isOverdue ? `<span class="pm-state pm-state--overdue">${ru ? 'Просрочено' : 'Overdue'}</span>` : ''}
                ${item.isDueToday ? `<span class="pm-state">${ru ? 'Сегодня' : 'Due today'}</span>` : ''}
                ${item.openWorkOrderId ? `<button type="button" class="text-button" data-open-wo="${esc(item.openWorkOrderId)}">${esc(item.openWorkOrderReference)}</button>` :
                  `<button type="button" class="text-button" data-pm-view-schedule="${esc(item.scheduleId)}">${ru ? 'Открыть график' : 'Open schedule'}</button>`}
              </div>
            </li>
          `).join('')}</ul>
        </section>
      `).join('');
      bindRowButtons();
      return;
    }

    if (activeTab === 'overdue') {
      const overdue = schedulesCache.filter((s) => s.status === 'active' && String(s.nextDueAt).slice(0, 10) < today);
      const missed = (calendarCache?.history || []).filter((h) => h.status === 'missed');
      if (!overdue.length && !missed.length) {
        listEl.innerHTML = `<p class="muted-copy" style="padding:12px 14px">${esc(ru ? 'Просроченных и пропущенных циклов ППР нет.' : 'No overdue schedules or missed maintenance cycles.')}</p>`;
        return;
      }
      listEl.innerHTML = [
        ...overdue.map((s) => `
          <div class="pm-row is-due">
            <div>
              <strong><span class="mono">${esc(s.assetCode)}</span> · ${esc(s.title)}</strong>
              <small>${ru ? 'План' : 'Planned'}: <time datetime="${esc(String(s.nextDueAt).slice(0, 10))}">${esc(dateLabel(String(s.nextDueAt).slice(0, 10)))}</time> · ${ru ? 'Пропусков' : 'Missed'}: ${s.missedCount || 0}${s.openWorkOrderReference ? ` · ${ru ? 'Уже открыт' : 'Open'}: ${esc(s.openWorkOrderReference)}` : ''}</small>
            </div>
            <div class="inline-actions">
              <button type="button" class="button button--primary button--sm" data-gen-one="${esc(s.id)}">${esc(ru ? 'Сформировать' : 'Generate')}</button>
              <button type="button" class="button button--ghost button--sm" data-resched-id="${esc(s.id)}">${esc(ru ? 'Перенести' : 'Reschedule')}</button>
            </div>
          </div>
        `),
        ...missed.map((m) => `
          <div class="pm-row">
            <div>
              <strong><span class="mono">${esc(m.plannedDate)}</span> · ${esc(m.assetCode)} · ${esc(m.scheduleTitle)}</strong>
              <small>${esc(m.notes || (ru ? 'Пропущенный плановый цикл' : 'Missed scheduled cycle'))}</small>
            </div>
            <span class="pm-state pm-state--overdue">${esc(ru ? 'Пропущен' : 'Missed')}</span>
          </div>
        `)
      ].join('');
      bindRowButtons();
      return;
    }

    if (activeTab === 'history') {
      const history = calendarCache?.history || [];
      if (!history.length) {
        listEl.innerHTML = `<p class="muted-copy" style="padding:12px 14px">${esc(ru ? 'История выполненных ППР пока пуста. Сформируйте и закройте наряд ППР.' : 'No PM occurrence history yet. Generate and complete a PM work order to record history.')}</p>`;
        return;
      }
      listEl.innerHTML = history.slice(0, 30).map((h) => `
        <div class="pm-row">
          <div>
            <strong><span class="mono">${esc(h.assetCode)}</span> · ${esc(h.scheduleTitle)}</strong>
            <small>
              ${ru ? 'План' : 'Planned'}: <span class="mono">${esc(h.plannedDate)}</span>
              ${h.actualCompletedAt ? ` · ${ru ? 'Факт' : 'Completed'}: <span class="mono">${esc(h.actualCompletedAt.slice(0, 10))}</span>` : ''}
              ${h.workOrderReference ? ` · <span class="mono">${esc(h.workOrderReference)}</span> (${esc(h.workOrderStatus)})` : ''}
              ${h.completedAssetCondition ? ` · ${ru ? 'Состояние' : 'Condition'}: <b>${esc(h.completedAssetCondition)}</b>` : ''}
            </small>
          </div>
          <div class="inline-actions">
            <span class="pm-state ${h.status === 'missed' ? 'pm-state--overdue' : ''}">${esc((ru
              ? { completed: 'Выполнено', missed: 'Пропущено', cancelled: 'Отменено', generated: 'Наряд создан' }
              : { completed: 'Completed', missed: 'Missed', cancelled: 'Cancelled', generated: 'Work order created' }
            )[h.status] || (ru ? 'Запланировано' : 'Planned'))}</span>
            ${h.workOrderId ? `<button type="button" class="button button--ghost button--sm" data-open-wo="${esc(h.workOrderId)}">${esc(ru ? 'Открыть' : 'Open WO')}</button>` : ''}
            ${h.workOrderId ? `<button type="button" class="button button--secondary button--sm" data-followup-wo="${esc(h.workOrderId)}">${esc(ru ? 'Корр. наряд' : 'Corrective WO')}</button>` : ''}
          </div>
        </div>
      `).join('');
      bindRowButtons();
      return;
    }

    // Default: Schedules tab
    if (!schedulesCache.length) {
      listEl.innerHTML = `<p class="muted-copy" style="padding:12px 14px">${esc(ru ? 'Графики ППР пока не настроены.' : 'No preventive maintenance schedules configured yet.')}</p>`;
      return;
    }
    listEl.innerHTML = schedulesCache.map((s) => {
      const st = s.status || (s.active ? 'active' : 'paused');
      const isDue = st === 'active' && String(s.nextDueAt).slice(0, 10) <= today;
      const stateLabel = st === 'cancelled' ? (ru ? 'Отменён' : 'Cancelled')
        : st === 'paused' ? (ru ? 'На паузе' : 'Paused')
          : s.isOverdue ? (ru ? 'Просрочен' : 'Overdue')
            : isDue ? (ru ? 'К выполнению' : 'Due today') : '';
      return `
        <div class="pm-row" data-pm-schedule-row="${esc(s.id)}" tabindex="-1">
          <div>
            <strong><span class="mono">${esc(s.assetCode)}</span> · ${esc(s.title)}</strong>
            <small>
              ${ru ? `Каждые ${s.intervalDays} дн.` : `Every ${s.intervalDays}d`}
              · ${ru ? 'След. дата' : 'Next due'}: <time datetime="${esc(String(s.nextDueAt).slice(0, 10))}">${esc(dateLabel(String(s.nextDueAt).slice(0, 10)))}</time>
              ${s.lastCompletedAt ? ` · ${ru ? 'Выполнено' : 'Last done'}: <span class="mono">${esc(String(s.lastCompletedAt).slice(0, 10))}</span>` : ''}
              · ${s.cadenceMode === 'from_completion' ? (ru ? 'от факта' : 'from completion') : (ru ? 'фикс. график' : 'fixed cadence')}
              ${s.assignedCrewName ? ` · ${esc(s.assignedCrewName)}` : ''}
              ${s.openWorkOrderReference ? ` · ${ru ? 'Активный' : 'Open'}: <span class="mono">${esc(s.openWorkOrderReference)}</span>` : ''}
            </small>
          </div>
          <div class="inline-actions">
            ${stateLabel ? `<span class="pm-state ${s.isOverdue ? 'pm-state--overdue' : ''}">${esc(stateLabel)}</span>` : ''}
            ${s.openWorkOrderId ? `<button type="button" class="button button--ghost button--sm" data-open-wo="${esc(s.openWorkOrderId)}">${esc(s.openWorkOrderReference)}</button>` : ''}
            ${st === 'active' ? `<button type="button" class="button button--ghost button--sm" data-gen-one="${esc(s.id)}">${esc(ru ? 'Сформировать' : 'Run now')}</button>` : ''}
            ${st !== 'cancelled' ? `<button type="button" class="button button--ghost button--sm" data-resched-id="${esc(s.id)}">${esc(ru ? 'Перенести' : 'Reschedule')}</button>` : ''}
            ${st === 'active' ? `<button type="button" class="button button--ghost button--sm" data-pause-id="${esc(s.id)}">${esc(ru ? 'Пауза' : 'Pause')}</button>` : ''}
            ${st === 'paused' ? `<button type="button" class="button button--secondary button--sm" data-resume-id="${esc(s.id)}">${esc(ru ? 'Возобновить' : 'Resume')}</button>` : ''}
            ${st !== 'cancelled' ? `<button type="button" class="button button--ghost button--sm" data-cancel-id="${esc(s.id)}">${esc(ru ? 'Отменить' : 'Cancel')}</button>` : ''}
          </div>
        </div>
      `;
    }).join('');
    bindRowButtons();
  }

  function bindRowButtons() {
    const ru = getLang() === 'ru';
    listEl.querySelectorAll('[data-gen-one]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          const res = await generateDuePmWorkOrders({ scheduleId: btn.dataset.genOne });
          if (res.generatedCount > 0) {
            onToast?.(ru ? `Сформирован наряд ППР ${res.generated?.[0]?.reference || ''}.` : `Generated preventive work order ${res.generated?.[0]?.reference || ''}.`);
          } else if (res.skippedDuplicates?.length) {
            onToast?.(ru ? `Дубль предотвращён: уже открыт наряд ${res.skippedDuplicates[0].existingReference || ''}.` : `Duplicate prevented: open work order ${res.skippedDuplicates[0].existingReference || ''} already exists.`);
          }
          await onWorkspaceMutated?.();
          await refresh();
        } catch (e) { onToast?.(e.message, true); }
      });
    });

    listEl.querySelectorAll('[data-open-wo]').forEach((btn) => {
      btn.addEventListener('click', () => onOpenWorkOrder?.(btn.dataset.openWo));
    });

    listEl.querySelectorAll('[data-followup-wo]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          const created = await createFollowUpWorkOrder(btn.dataset.followupWo, {
            description: ru ? 'Корректирующий ремонт по результатам ППР / обследования' : 'Corrective maintenance work order following PM inspection'
          });
          onToast?.(ru ? `Создан корректирующий наряд ${created.reference}.` : `Created corrective work order ${created.reference}.`);
          await onWorkspaceMutated?.();
          onOpenWorkOrder?.(created.id);
        } catch (e) { onToast?.(e.message, true); }
      });
    });

    listEl.querySelectorAll('[data-pause-id]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await updatePmSchedule(btn.dataset.pauseId, { status: 'paused' });
          onToast?.(ru ? 'График ППР поставлен на паузу.' : 'PM schedule paused.');
          await refresh();
        } catch (e) { onToast?.(e.message, true); }
      });
    });

    listEl.querySelectorAll('[data-resume-id]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await updatePmSchedule(btn.dataset.resumeId, { status: 'active' });
          onToast?.(ru ? 'График ППР возобновлён.' : 'PM schedule resumed.');
          await refresh();
        } catch (e) { onToast?.(e.message, true); }
      });
    });

    listEl.querySelectorAll('[data-resched-id]').forEach((button) => {
      button.onclick = () => openScheduleChange(button.dataset.reschedId, 'reschedule');
    });
    listEl.querySelectorAll('[data-cancel-id]').forEach((button) => {
      button.onclick = () => openScheduleChange(button.dataset.cancelId, 'cancel');
    });
    listEl.querySelectorAll('[data-pm-view-schedule]').forEach((button) => {
      button.onclick = () => {
        const id = button.dataset.pmViewSchedule;
        activeTab = 'schedules';
        updateTabLabels();
        renderCurrentTab();
        const row = [...listEl.querySelectorAll('[data-pm-schedule-row]')].find((item) => item.dataset.pmScheduleRow === id);
        row?.focus();
      };
    });
  }

  changeForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const reason = changeForm.elements.reason.value.trim();
    const ru = getLang() === 'ru';
    if (!reason) {
      changeError.textContent = ru ? 'Укажите причину.' : 'Enter a reason.';
      return;
    }
    const cancelled = changeAction === 'cancel';
    changeSubmit.disabled = true;
    changeError.textContent = '';
    try {
      await updatePmSchedule(changeSchedule.id, cancelled
        ? { status: 'cancelled', cancellationReason: reason }
        : { nextDueAt: changeForm.elements.nextDueAt.value, rescheduleReason: reason });
      changeDialog.close();
      await onWorkspaceMutated?.();
      await refresh();
    } catch (error) {
      changeError.textContent = error.message;
    } finally {
      changeSubmit.disabled = false;
    }
  });

  async function refresh() {
    const ru = getLang() === 'ru';
    updateTabLabels();
    const assets = getAssets?.() || [];
    const crews = getCrews?.() || [];
    addForm.elements.assetId.innerHTML = assets.map((a) => `<option value="${esc(a.id)}">${esc(a.code)} · ${esc(a.name)}</option>`).join('');
    addForm.elements.assignedCrewId.innerHTML = `<option value="">${esc(ru ? 'Без закреплённой бригады' : 'Unassigned crew')}</option>` +
      crews.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');
    if (!addForm.elements.nextDueAt.value) {
      addForm.elements.nextDueAt.value = localDateTime(new Date(), appConfig.timezone).slice(0, 10);
    }
    try {
      const [schedules, calendar] = await Promise.all([getPmSchedules(), getPmCalendar(60).catch(() => null)]);
      schedulesCache = schedules || [];
      calendarCache = calendar;
      const today = calendar?.today || localDateTime(new Date(), appConfig.timezone).slice(0, 10);
      const dueCount = schedulesCache.filter((s) => (s.status || (s.active ? 'active' : 'paused')) === 'active' && String(s.nextDueAt).slice(0, 10) <= today).length;
      const overdueCount = calendar?.summary?.overdueCount || 0;
      summaryEl.textContent = ru
        ? `${schedulesCache.length} граф. · ${dueCount} к выполнению (${overdueCount} просрочено)`
        : `${schedulesCache.length} schedule(s) · ${dueCount} due now (${overdueCount} overdue)`;
      genBtn.textContent = dueCount > 0
        ? (ru ? `Сформировать ППР (${dueCount})` : `Generate due PM (${dueCount})`)
        : (ru ? 'Сформировать наряды ППР' : 'Generate due PM work orders');
      renderCurrentTab();
    } catch { /* ignore */ }
  }

  tabsWrap.querySelectorAll('[data-pm-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeTab = btn.dataset.pmTab;
      updateTabLabels();
      renderCurrentTab();
    });
  });

  toggleAddBtn.addEventListener('click', () => {
    addForm.hidden = !addForm.hidden;
  });

  addForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const ru = getLang() === 'ru';
    const fd = new FormData(addForm);
    try {
      await createPmSchedule(String(fd.get('assetId')), {
        title: String(fd.get('title')).trim(),
        workType: String(fd.get('workType') || 'preventive'),
        intervalDays: Number(fd.get('intervalDays')) || 90,
        cadenceMode: String(fd.get('cadenceMode') || 'fixed_schedule'),
        assignedCrewId: String(fd.get('assignedCrewId') || '') || null,
        autoGenerate: fd.get('autoGenerate') === 'on',
        nextDueAt: String(fd.get('nextDueAt')),
        checklist: ru
          ? ['Осмотр технического состояния узла', 'Проверка герметичности и давления', 'Фиксация параметров и состояния актива']
          : ['Inspect equipment condition', 'Verify pressure / seals', 'Record measurements and asset condition']
      });
      addForm.reset();
      addForm.hidden = true;
      onToast?.(ru ? 'График ППР создан.' : 'Preventive maintenance schedule created.');
      await refresh();
    } catch (e) { onToast?.(e.message, true); }
  });

  genBtn.addEventListener('click', async () => {
    const ru = getLang() === 'ru';
    genBtn.disabled = true;
    try {
      const res = await generateDuePmWorkOrders({});
      const dupMsg = res.skippedDuplicates?.length ? (ru ? ` (пропущено дублей: ${res.skippedDuplicates.length})` : ` (${res.skippedDuplicates.length} duplicate(s) prevented)`) : '';
      onToast?.(res.generatedCount > 0
        ? (ru ? `Сформировано нарядов ППР: ${res.generatedCount}${dupMsg}.` : `Generated ${res.generatedCount} preventive work order(s)${dupMsg}.`)
        : (ru ? `Новых нарядов ППР не требуется${dupMsg}.` : `No new PM work orders needed${dupMsg}.`));
      await onWorkspaceMutated?.();
      await refresh();
    } catch (e) {
      onToast?.(e.message, true);
    } finally {
      genBtn.disabled = false;
    }
  });

  return { refresh };
}

export const adminPanels = `
  <section class="admin-task" id="admin-panel-datasets" role="tabpanel" aria-labelledby="admin-tab-datasets" hidden>
    <article class="admin-section">
      <div class="admin-section__header">
        <div>
          <h3 id="admin-gis-heading">GIS and address data</h3>
          <p id="admin-gis-stats-text">Checking organization GIS catalog…</p>
        </div>
        <div class="inline-actions">
          <button type="button" class="button button--ghost button--sm" id="admin-import-rudny" data-i18n="admin.importRudny">Load Rudny Reference Dataset (3,121 OSM)</button>
        </div>
      </div>

      <details class="admin-import">
        <summary data-i18n="admin.importDataset">Import a dataset</summary>
      <form id="admin-gis-import-form" class="deployment-form">
        <label><span>Dataset name</span><input name="datasetName" required maxlength="120" placeholder="Municipal Address Register / Utility Mains" /></label>
        <label><span>Dataset type</span>
          <select name="datasetType">
            <option value="addresses">Addresses / Buildings</option>
            <option value="boundaries">Administrative / District Boundaries (GeoJSON)</option>
            <option value="infrastructure">Infrastructure Geometries (Point/Line/Polygon GeoJSON)</option>
            <option value="osm">OSM-derived JSON</option>
          </select>
        </label>
        <label><span>Format</span>
          <select name="format">
            <option value="csv">CSV with coordinates</option>
            <option value="geojson">GeoJSON (FeatureCollection)</option>
            <option value="osm_json">OSM JSON</option>
          </select>
        </label>
        <label><span>Source & License</span><input name="license" maxlength="120" placeholder="e.g. ODbL 1.0, CC-BY-4.0, Municipal Open Data" /></label>
        <label class="deployment-form__wide"><span>Upload CSV / GeoJSON file (or paste below)</span><input type="file" id="admin-gis-file" accept=".csv,.geojson,.json,text/csv,application/json" /></label>
        <label class="deployment-form__wide"><span>CSV / GeoJSON content</span><textarea name="rawPayload" rows="4" placeholder="address,district,lat,lng&#10;1420 Harbor Way,Northbay Harbor,44.6352,-123.1461"></textarea></label>
        <div class="inline-actions deployment-form__wide">
          <button type="button" class="button button--secondary button--sm" id="admin-gis-preview-btn">Preview & validate</button>
          <button type="submit" class="button button--primary button--sm" id="admin-gis-commit-btn">Import dataset</button>
        </div>
      </form>
      <div id="admin-gis-preview-box" class="muted-copy" style="margin:8px 0;font-size:12px" hidden></div>

      </details>
      <details class="admin-import">
        <summary style="cursor:pointer;font-weight:600;font-size:12.5px">Register one address</summary>
        <form id="admin-manual-addr-form" class="pm-add-form" style="margin-top:8px">
          <input name="address" required placeholder="Address (e.g. 1420 Harbor Way)" />
          <input name="district" placeholder="District / Zone" />
          <input name="city" placeholder="City" />
          <input name="postalCode" placeholder="Postal code" style="width:105px" />
          <input name="lat" type="number" step="any" required placeholder="Lat" style="width:95px" />
          <input name="lng" type="number" step="any" required placeholder="Lng" style="width:95px" />
          <button type="submit" class="button button--secondary button--sm">Register address</button>
        </form>
      </details>

      <h4 class="admin-subheading" data-i18n="admin.importedDatasets">Imported datasets</h4>
      <div class="table-scroll">
        <table>
          <thead><tr><th>Dataset</th><th>Type / Format</th><th>License / Provenance</th><th>Imported / Errors</th><th>Actions</th></tr></thead>
          <tbody id="admin-gis-datasets-body"></tbody>
        </table>
      </div>
    </article>
    <article class="admin-section">
      <div class="admin-section__header"><div><h3 id="gis-source-name"></h3><p id="gis-source-description"></p></div></div>
      <a id="gis-source-link" target="_blank" rel="noreferrer" data-i18n="admin.mapSource">Open source documentation ↗</a>
    </article>
  </section>
  <section class="admin-task" id="admin-panel-territories" role="tabpanel" aria-labelledby="admin-tab-territories" hidden>
    <article class="admin-section">
      <div class="admin-section__header">
        <div>
          <h3 id="admin-terr-heading">Branches, Cities & Service Territories</h3>
          <p id="admin-terr-sub">Organize multi-city deployments into branches, dispatch centers, departments, and territories.</p>
        </div>
      </div>
      <form id="admin-territory-form" class="pm-add-form" style="margin:8px 0">
        <input name="name" required placeholder="Territory / City name" />
        <select name="territoryType">
          <option value="city">City</option>
          <option value="service_territory">Service Territory</option>
          <option value="dispatch_center">Dispatch Center</option>
          <option value="branch">Branch</option>
          <option value="department">Department</option>
        </select>
        <input name="code" placeholder="Code" style="width:72px" />
        <input name="timezone" placeholder="Timezone (opt.)" style="width:130px" />
        <button type="submit" class="button button--primary button--sm">Add</button>
      </form>
      <div class="table-scroll" style="max-height:220px">
        <table>
          <thead><tr><th>Name</th><th>Type</th><th>Timezone</th><th>Assigned</th><th>Actions</th></tr></thead>
          <tbody id="admin-territories-body"></tbody>
        </table>
      </div>
    </article>
  </section>
  <section class="admin-task" id="admin-panel-workflow" role="tabpanel" aria-labelledby="admin-tab-workflow" hidden>
    <article class="admin-section">
      <div class="admin-section__header">
        <div>
          <h3 id="admin-wf-heading">Workflow Templates & Escalation Policy</h3>
          <p id="admin-wf-sub">Controlled templates with checklists, supervisor approval triggers, and escalation thresholds.</p>
        </div>
      </div>
      <form id="admin-policy-form" class="deployment-form" style="margin-bottom:10px">
        <label><span>Assignment rule</span>
          <select name="assignmentRule">
            <option value="territory_and_specialization">Territory & specialization</option>
            <option value="workload">Balanced workload</option>
            <option value="manual">Manual dispatch only</option>
          </select>
        </label>
        <label><span data-i18n="workflow.slaClock">Deadline clock</span>
          <select name="slaClock"><option value="elapsed" data-i18n="workflow.elapsed">Elapsed time</option>
            <option value="working" data-i18n="workflow.working">Working calendar</option></select>
        </label>
        <label><span data-i18n="workflow.escalateTo">Escalate to</span>
          <select name="escalateToRole"><option value="supervisor" data-i18n="workflow.supervisor">Supervisor</option>
            <option value="admin" data-i18n="nav.admin">Administration</option><option value="dispatcher" data-i18n="nav.desk">Dispatch desk</option></select>
        </label>
        <label><span data-i18n="workflow.escalationsEnabled">Automatic escalation</span><input type="checkbox" name="escalationEnabled" /></label>
        <label><span data-i18n="workflow.onBreach">Escalate when SLA expires</span><input type="checkbox" name="slaBreach" /></label>
        <div class="deployment-form__wide table-scroll">
          <table><thead><tr><th data-i18n="workflow.priority">Priority</th><th data-i18n="workflow.slaMinutes">Fallback SLA (min)</th>
            <th data-i18n="workflow.threshold">Escalate after (min, 0 disables)</th><th data-i18n="workflow.approval">Supervisor approval</th></tr></thead>
            <tbody>${[
              ['critical', 'Critical', 60], ['high', 'High', 240], ['normal', 'Normal', 1440], ['low', 'Low', 2880]
            ].map(([key, label, sla]) => `<tr><th data-i18n="priority.${key}">${label}</th>
              <td><input name="sla_${key}" type="number" min="1" max="86400" value="${sla}" required aria-label="${label} SLA minutes" /></td>
              <td><input name="${key}Minutes" type="number" min="0" max="86400" value="0" required aria-label="${label} escalation minutes" /></td>
              <td><input name="approval" type="checkbox" value="${key}" aria-label="${label} requires approval" /></td>
            </tr>`).join('')}</tbody></table>
        </div>
        <fieldset class="deployment-form__wide">
          <legend data-i18n="workflow.approvalByType">Additional approval by work type</legend>
          ${[
            ['emergency', 'Emergency'], ['routine', 'Routine'], ['inspection', 'Inspection'], ['corrective', 'Corrective'],
            ['preventive', 'Preventive'], ['planned_repair', 'Planned repair'], ['replacement', 'Replacement'], ['follow_up', 'Follow-up']
          ].map(([type, label]) => `<label><input name="approval" type="checkbox" value="${type}" /> <span data-i18n="workType.${type}">${label}</span></label>`).join('')}
        </fieldset>
        <fieldset class="deployment-form__wide">
          <legend data-i18n="workflow.calendar">Working calendar</legend>
          ${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((day, key) => `<label><input type="checkbox" name="calendarDay" value="${key}" />
            <span data-i18n="workflow.day${key}">${day}</span></label>`).join('')}
        </fieldset>
        <label><span data-i18n="workflow.calendarStart">Work starts</span><input name="calendarStart" type="time" required /></label>
        <label><span data-i18n="workflow.calendarEnd">Work ends</span><input name="calendarEnd" type="time" required /></label>
        <label class="deployment-form__wide"><span data-i18n="workflow.closures">Closure dates (YYYY-MM-DD, one per line)</span>
          <textarea name="closedDates" rows="2"></textarea></label>
        <div class="inline-actions"><button type="submit" class="button button--secondary button--sm" data-i18n="workflow.savePolicy">Save policy</button></div>
      </form>
      <form id="admin-template-form" class="deployment-form">
        <input type="hidden" name="id">
        <label><span data-i18n="workflow.templateName">Template name</span><input name="name" required maxlength="120" /></label>
        <label><span data-i18n="workflow.category">Service category</span><select name="categoryId"></select></label>
        <label><span data-i18n="workflow.service">Service</span><select name="serviceDomain">
          <option value="water_supply" data-i18n="domain.water_supply">Water Supply</option><option value="sewer" data-i18n="domain.sewer">Wastewater</option>
          <option value="general" data-i18n="domain.general">General</option>
        </select></label>
        <label><span data-i18n="workflow.workType">Work type</span><select name="workType">
          ${['emergency', 'routine', 'inspection', 'corrective', 'preventive', 'planned_repair', 'replacement', 'follow_up'].map((type) =>
            `<option value="${type}" data-i18n="workType.${type}">${type.replaceAll('_', ' ')}</option>`).join('')}
        </select></label>
        <label><span data-i18n="workflow.priority">Priority</span><select name="defaultPriority">
          <option value="critical" data-i18n="priority.critical">Critical</option><option value="high" data-i18n="priority.high">High</option>
          <option value="normal" data-i18n="priority.normal" selected>Normal</option><option value="low" data-i18n="priority.low">Low</option>
        </select></label>
        <label><span data-i18n="workflow.escalationOverride">Escalation override in minutes (0 uses policy)</span><input name="escalationMinutes" type="number" min="0" max="43200" value="0" required /></label>
        <label><span data-i18n="workflow.automatic">Apply automatically for this category</span><input type="checkbox" name="automatic" /></label>
        <label><span data-i18n="workflow.approval">Supervisor approval</span><input type="checkbox" name="approvalRequired" /></label>
        <label><span data-i18n="workflow.templateEnabled">Template enabled</span><input type="checkbox" name="active" checked /></label>
        <label><span data-i18n="workflow.checklistLines">Checklist steps (one per line)</span><textarea rows="2" name="checklist"></textarea></label>
        <label><span data-i18n="workflow.skillLines">Required skills (one per line)</span><textarea rows="2" name="requiredSkills"></textarea></label>
        <label><span data-i18n="workflow.materialLines">Planned materials (one per line)</span><textarea rows="2" name="requiredMaterials"></textarea></label>
        <label><span data-i18n="workflow.equipmentLines">Required equipment (one per line)</span><textarea rows="2" name="requiredEquipment"></textarea></label>
        <div class="inline-actions">
          <button type="submit" class="button button--primary button--sm" data-i18n="workflow.saveTemplate">Save template</button>
          <button type="button" class="button button--ghost button--sm" id="admin-template-clear" data-i18n="workflow.newTemplate">New template</button>
        </div>
      </form>
      <div id="admin-templates-list" style="display:flex;flex-direction:column;gap:6px;margin-top:6px"></div>
    </article>
  </section>
  <section class="admin-task" id="admin-panel-categories" role="tabpanel" aria-labelledby="admin-tab-categories" hidden>
    <article class="admin-section">
      <div class="admin-section__header">
        <div>
          <h3 id="admin-cat-heading">Service Categories & SLA Targets</h3>
          <p id="admin-cat-sub">These SLA rules directly drive overdue alerts, Shifts snapshots, and Analytics SLA compliance.</p>
        </div>
      </div>
      <form id="admin-category-form" class="pm-add-form" style="margin:8px 0">
        <select name="serviceDomain">
          <option value="water_supply">Water Supply</option>
          <option value="sewer">Wastewater / Sewer</option>
          <option value="general">General</option>
        </select>
        <input name="nameEn" required placeholder="English name (e.g. Service Line Leak)" />
        <input name="nameRu" required placeholder="Russian / Local name" />
        <select name="defaultPriority">
          <option value="critical">Critical</option>
          <option value="high">High</option>
          <option value="normal" selected>Normal</option>
          <option value="low">Low</option>
        </select>
        <input name="slaMinutes" type="number" min="15" max="43200" value="240" style="width:90px" title="SLA minutes" />
        <input type="hidden" name="id">
        <label><span data-i18n="workflow.checklistLines">Checklist steps (one per line)</span><textarea name="defaultChecklist" rows="2"></textarea></label>
        <button type="submit" class="button button--primary button--sm" id="admin-cat-add-btn" data-i18n="workflow.saveCategory">Save category</button>
        <button type="button" class="button button--ghost button--sm" id="admin-cat-clear" data-i18n="workflow.newCategory">New category</button>
      </form>
      <div class="table-scroll">
        <table>
          <thead><tr id="admin-cat-head"><th>Domain</th><th>English</th><th>Russian</th><th>Default Priority</th><th>SLA Target</th><th>Actions</th></tr></thead>
          <tbody id="admin-categories-body"></tbody>
        </table>
      </div>
    </article>
  </section>
  <section class="admin-task" id="admin-panel-providers" role="tabpanel" aria-labelledby="admin-tab-providers" hidden>
    <article class="admin-section">
      <div class="admin-section__header">
        <div>
          <h3 id="admin-comm-providers-heading">Communication Channel Providers</h3>
          <p id="admin-comm-providers-sub">Enable only the channels your utility uses. Disabled channels never break other workflows.</p>
        </div>
      </div>
      <div id="admin-comm-providers-list" style="display:flex;flex-direction:column;gap:8px;margin-top:8px"></div>
    </article>
    <article class="admin-section">
      <div class="admin-section__header">
        <div>
          <h3 id="admin-tg-heading">Telegram Bot Adapter (Optional)</h3>
          <p id="admin-tg-status-text">Configure optional resident Telegram intake (disabled, demo, autonomous polling, or webhook).</p>
        </div>
        <span class="technical-setting" id="admin-tg-enc-badge"></span>
      </div>
      <form id="admin-telegram-form" class="deployment-form">
        <label><span id="admin-tg-mode-lbl">Delivery Mode</span>
          <select name="mode">
            <option value="disabled">Disabled</option>
            <option value="demo">Demo simulator</option>
            <option value="polling">Live Bot API (Autonomous Polling)</option>
            <option value="webhook">Live Bot API (HTTPS Webhook)</option>
          </select>
        </label>
        <label><span>Bot Token (@BotFather)</span><input name="botToken" type="password" placeholder="123456:ABC-DEF…" autocomplete="off" /></label>
        <label><span>Webhook URL (HTTPS)</span><input name="webhookUrl" type="url" placeholder="https://ops.example.org/api/integrations/telegram/webhook/your-slug" /></label>
        <label><span>Webhook Secret (min 12 chars)</span><input name="webhookSecret" type="password" placeholder="Secret token header" autocomplete="off" /></label>
        <label><span>Poll Interval (ms)</span><input name="pollIntervalMs" type="number" min="2000" max="60000" value="5000" /></label>
        <div class="inline-actions">
          <button type="submit" class="button button--primary button--sm" data-i18n="admin.saveTelegram">Save Telegram config</button>
          <button type="button" class="button button--secondary button--sm" id="admin-tg-poll">Poll now</button>
          <button type="button" class="button button--ghost button--sm" id="admin-tg-flush">Flush outbox</button>
        </div>
      </form>
    </article>
  </section>
  <section class="admin-task" id="admin-panel-audit" role="tabpanel" aria-labelledby="admin-tab-audit" hidden>
    <article class="admin-section">
      <div class="admin-section__header">
        <div>
          <h3 id="admin-audit-heading">Organization Audit Log Explorer</h3>
          <p id="admin-audit-sub">Immutable operational trail across work orders, incidents, outages, shifts, PM, and admin actions.</p>
        </div>
        <div class="inline-actions">
          <input id="admin-audit-search" type="search" placeholder="Filter action, details…" style="min-width:170px" />
          <select id="admin-audit-entity">
            <option value="">All entities</option>
            <option value="work_order">work_order</option>
            <option value="incident">incident</option>
            <option value="outage">outage</option>
            <option value="asset">asset</option>
            <option value="shift">shift</option>
            <option value="shift_handover">shift_handover</option>
            <option value="territory">territory</option>
            <option value="comm_provider">comm_provider</option>
            <option value="workflow_template">workflow_template</option>
            <option value="integration">integration</option>
          </select>
          <button type="button" class="button button--ghost button--sm" id="admin-audit-refresh">Refresh log</button>
        </div>
      </div>
      <div class="table-scroll" >
        <table>
          <thead><tr id="admin-audit-head"><th>Time</th><th>Actor</th><th>Entity</th><th>Action</th><th>Details</th></tr></thead>
          <tbody id="admin-audit-body"></tbody>
        </table>
      </div>
    </article>
  </section>
`;

export function mountAdminExtras(root, { onToast }) {
  const gisStatsEl = root.querySelector('#admin-gis-stats-text');
  const importBtn = root.querySelector('#admin-import-rudny');
  const backupBtn = root.querySelector('#admin-download-backup');
  const gisImportForm = root.querySelector('#admin-gis-import-form');
  const gisFileInput = root.querySelector('#admin-gis-file');
  const gisPreviewBtn = root.querySelector('#admin-gis-preview-btn');
  const gisPreviewBox = root.querySelector('#admin-gis-preview-box');
  const gisDatasetsBody = root.querySelector('#admin-gis-datasets-body');
  const manualAddrForm = root.querySelector('#admin-manual-addr-form');
  const terrForm = root.querySelector('#admin-territory-form');
  const terrBody = root.querySelector('#admin-territories-body');
  const providersList = root.querySelector('#admin-comm-providers-list');
  const policyForm = root.querySelector('#admin-policy-form');
  const tplForm = root.querySelector('#admin-template-form');
  const tplList = root.querySelector('#admin-templates-list');
  const tgForm = root.querySelector('#admin-telegram-form');
  const tgStatusEl = root.querySelector('#admin-tg-status-text');
  const tgEncBadge = root.querySelector('#admin-tg-enc-badge');
  const tgPollBtn = root.querySelector('#admin-tg-poll');
  const tgFlushBtn = root.querySelector('#admin-tg-flush');
  const catForm = root.querySelector('#admin-category-form');
  const catBody = root.querySelector('#admin-categories-body');
  const auditBody = root.querySelector('#admin-audit-body');
  const auditSearch = root.querySelector('#admin-audit-search');
  const auditEntity = root.querySelector('#admin-audit-entity');
  const auditRefreshBtn = root.querySelector('#admin-audit-refresh');

  gisFileInput?.addEventListener('change', async () => {
    const file = gisFileInput.files?.[0];
    if (!file) return;
    const text = await file.text();
    gisImportForm.elements.rawPayload.value = text;
    if (!gisImportForm.elements.datasetName.value.trim()) {
      gisImportForm.elements.datasetName.value = file.name.replace(/\.[^.]+$/, '').slice(0, 100);
    }
    if (/\.geojson$|\.json$/i.test(file.name)) {
      gisImportForm.elements.format.value = 'geojson';
    } else if (/\.csv$/i.test(file.name)) {
      gisImportForm.elements.format.value = 'csv';
    }
  });

  function buildGisPayload() {
    const fd = new FormData(gisImportForm);
    const format = String(fd.get('format') || 'csv');
    const raw = String(fd.get('rawPayload') || '').trim();
    const payload = {
      datasetName: String(fd.get('datasetName') || 'GIS Import').trim(),
      datasetType: String(fd.get('datasetType') || 'addresses'),
      format,
      license: String(fd.get('license') || '').trim()
    };
    if (format === 'csv') payload.csvText = raw;
    else payload.data = raw;
    return payload;
  }

  gisPreviewBtn?.addEventListener('click', async () => {
    try {
      const res = await previewGisImport(buildGisPayload());
      gisPreviewBox.hidden = false;
      const s = res.summary || {};
      gisPreviewBox.innerHTML = `
        <strong>Preview:</strong> ${s.totalRecords || 0} rows ·
        <span style="color:var(--good)">${(s.validAddresses || 0) + (s.validFeatures || 0)} valid</span> ·
        ${s.duplicateExisting || 0} existing duplicates ·
        <span style="color:${s.errorCount ? 'var(--danger)' : 'var(--muted)'}">${s.errorCount || 0} errors</span>
        ${res.warnings?.length ? `<br/><small>${esc(res.warnings.join(' · '))}</small>` : ''}
        ${res.errors?.length ? `<br/><small style="color:var(--danger)">First error (row ${res.errors[0].row}): ${esc(res.errors[0].error)}</small>` : ''}
      `;
    } catch (e) {
      onToast?.(e.message, true);
    }
  });

  gisImportForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      const res = await executeGisImport(buildGisPayload());
      gisPreviewBox.hidden = true;
      gisImportForm.reset();
      onToast?.(`Imported ${res.imported} new + ${res.updated} updated records (${res.errorCount} errors).`);
      await refresh();
    } catch (e) { onToast?.(e.message, true); }
  });

  manualAddrForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const fd = new FormData(manualAddrForm);
    try {
      const created = await registerManualGisAddress({
        address: String(fd.get('address')).trim(),
        district: String(fd.get('district') || '').trim(),
        city: String(fd.get('city') || '').trim(),
        postalCode: String(fd.get('postalCode') || '').trim(),
        lat: Number(fd.get('lat')),
        lng: Number(fd.get('lng'))
      });
      manualAddrForm.reset();
      onToast?.(`Registered address: ${created.address}`);
      await refresh();
    } catch (e) { onToast?.(e.message, true); }
  });

  terrForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const fd = new FormData(terrForm);
    try {
      await createTerritory({
        name: String(fd.get('name')).trim(),
        territoryType: String(fd.get('territoryType')),
        code: String(fd.get('code') || '').trim(),
        timezone: String(fd.get('timezone') || '').trim()
      });
      terrForm.reset();
      onToast?.('Service territory added.');
      await refresh();
    } catch (e) { onToast?.(e.message, true); }
  });

  const priorities = ['critical', 'high', 'normal', 'low'];
  const lines = (value) => String(value || '').split(/\r?\n|;/u).map((item) => item.trim()).filter(Boolean);
  function resetEditor(form) {
    form.reset();
    form.elements.id.value = '';
  }
  root.querySelector('#admin-template-clear').onclick = () => resetEditor(tplForm);
  root.querySelector('#admin-cat-clear').onclick = () => resetEditor(catForm);

  policyForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const fd = new FormData(policyForm);
    try {
      await saveWorkflowPolicy({
        assignmentRule: fd.get('assignmentRule'),
        slaClock: fd.get('slaClock'),
        requireSupervisorApprovalFor: fd.getAll('approval'),
        prioritySlaMinutes: Object.fromEntries(priorities.map((key) => [key, Number(fd.get('sla_' + key))])),
        escalationRules: {
          ...Object.fromEntries(priorities.map((key) => [key + 'Minutes', Number(fd.get(key + 'Minutes'))])),
          enabled: fd.has('escalationEnabled'),
          slaBreach: fd.has('slaBreach'),
          escalateToRole: fd.get('escalateToRole')
        },
        workingCalendar: {
          days: fd.getAll('calendarDay').map(Number),
          start: fd.get('calendarStart'), end: fd.get('calendarEnd'), closedDates: lines(fd.get('closedDates'))
        }
      });
      onToast?.(t('workflow.policySaved', 'Workflow & escalation policy saved.'));
    } catch (e) { onToast?.(e.message, true); }
  });

  tplForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const fd = new FormData(tplForm);
    try {
      await saveWorkflowTemplate({
        name: fd.get('name'), categoryId: fd.get('categoryId'), serviceDomain: fd.get('serviceDomain'),
        workType: fd.get('workType'), defaultPriority: fd.get('defaultPriority'), defaultChecklist: lines(fd.get('checklist')),
        escalationMinutes: Number(fd.get('escalationMinutes')), automatic: fd.has('automatic'),
        active: fd.has('active'), approvalRequired: fd.has('approvalRequired'),
        requiredSkills: lines(fd.get('requiredSkills')), requiredMaterials: lines(fd.get('requiredMaterials')),
        requiredEquipment: lines(fd.get('requiredEquipment'))
      }, fd.get('id'));
      resetEditor(tplForm);
      onToast?.(t('workflow.templateSaved', 'Work-order template saved.'));
      await refresh();
    } catch (e) { onToast?.(e.message, true); }
  });

  async function refresh() {
    const ru = getLang() === 'ru';
    root.querySelector('#admin-gis-heading').textContent = ru ? 'ГИС и адресные данные' : 'GIS and address data';
    root.querySelector('#admin-terr-heading').textContent = ru ? 'Филиалы, города и территории обслуживания' : 'Branches, Cities & Service Territories';
    root.querySelector('#admin-comm-providers-heading').textContent = ru ? 'Подключаемые каналы связи' : 'Communication Channel Providers';
    root.querySelector('#admin-tg-heading').textContent = ru ? 'Адаптер Telegram-бота (опционально)' : 'Telegram Bot Adapter (Optional)';
    root.querySelector('#admin-wf-heading').textContent = ru ? 'Шаблоны нарядов и политика эскалации' : 'Workflow Templates & Escalation Policy';
    root.querySelector('#admin-cat-heading').textContent = ru ? 'Категории обращений и нормативы SLA' : 'Service Categories & SLA Targets';
    root.querySelector('#admin-cat-sub').textContent = ru
      ? 'Нормативы SLA напрямую управляют просрочками, сводкой смены и отчётностью аналитики.'
      : 'These SLA rules directly drive overdue alerts, Shifts snapshots, and Analytics SLA compliance.';
    root.querySelector('#admin-audit-heading').textContent = ru ? 'Журнал аудита организации' : 'Organization Audit Log Explorer';
    root.querySelector('#admin-audit-sub').textContent = ru
      ? 'Неизменяемый след операций по нарядам, инцидентам, отключениям, сменам, ППР и настройкам.'
      : 'Immutable operational trail across work orders, incidents, outages, shifts, PM, and admin actions.';

    try {
      const [stats, datasets, territories, providers, policy, templates, tg, cats, audit] = await Promise.all([
        getGisStats().catch(() => null),
        getGisDatasets().catch(() => []),
        getTerritories(true).catch(() => []),
        getCommProviders().catch(() => []),
        getWorkflowPolicy().catch(() => null),
        getWorkflowTemplates(true).catch(() => []),
        getTelegramConfig().catch(() => null),
        getCategories().catch(() => []),
        getAdminAuditLogs({
          limit: 50,
          q: auditSearch.value.trim(),
          entityType: auditEntity.value
        }).catch(() => ({ items: [] }))
      ]);

      if (stats) {
        const groupsSummary = (stats.districtGroups || []).map((g) => `${g.group}: ${g.districts}`).join(' · ');
        gisStatsEl.textContent = ru
          ? `${stats.addressCount.toLocaleString('ru-RU')} адресов · ${stats.districtCount} районов · ${stats.featureCount || 0} объектов ГИС · ${stats.datasetCount || 0} наборов данных`
          : `${stats.addressCount.toLocaleString()} indexed addresses · ${stats.districtCount} districts (${groupsSummary || 'catalog'}) · ${stats.featureCount || 0} spatial features · ${stats.datasetCount || 0} datasets`;
      }

      if (gisDatasetsBody) {
        gisDatasetsBody.innerHTML = (datasets || []).length
          ? datasets.map((d) => `
              <tr>
                <td><strong>${esc(d.name)}</strong></td>
                <td>${esc(t('dataset.type.' + d.datasetType, d.datasetType.replaceAll('_', ' ')))}<small>${esc(d.format?.toUpperCase())}</small></td>
                <td><small>${esc(d.license || d.attribution || 'Internal')}</small></td>
                <td class="mono">${d.importedCount} / ${d.errorCount} err</td>
                <td><button type="button" class="button button--ghost button--sm" data-ds-del="${esc(d.id)}">${ru ? 'Удалить' : 'Delete'}</button></td>
              </tr>
            `).join('')
          : `<tr><td colspan="5" class="muted-copy" style="text-align:center;padding:12px">${esc(ru ? 'Загруженных ГИС-наборов пока нет. Загрузите CSV/GeoJSON или добавьте адрес вручную.' : 'No custom GIS datasets uploaded yet. Import CSV/GeoJSON or register addresses manually.')}</td></tr>`;
        gisDatasetsBody.querySelectorAll('[data-ds-del]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            try {
              await deleteGisDataset(btn.dataset.dsDel);
              onToast?.('GIS dataset removed.');
              await refresh();
            } catch (e) { onToast?.(e.message, true); }
          });
        });
      }

      if (terrBody) {
        terrBody.innerHTML = (territories || []).length
          ? territories.map((tr) => `
              <tr>
                <td><strong>${esc(tr.name)}</strong>${tr.code ? ` <span class="mono">(${esc(tr.code)})</span>` : ''}</td>
                <td>${esc(t('territory.type.' + tr.territoryType, tr.territoryType.replaceAll('_', ' ')))}</td>
                <td class="mono">${esc(tr.timezone || 'Org default')}</td>
                <td><small>${tr.crewCount} crews · ${tr.addressCount} addr</small></td>
                <td><button type="button" class="button button--ghost button--sm" data-terr-del="${esc(tr.id)}">${ru ? 'Удалить' : 'Delete'}</button></td>
              </tr>
            `).join('')
          : `<tr><td colspan="5" class="muted-copy" style="text-align:center;padding:12px">${esc(ru ? 'Дополнительные филиалы/территории не настроены.' : 'No subdivisions added yet — add cities, branches, or dispatch centers above.')}</td></tr>`;
        terrBody.querySelectorAll('[data-terr-del]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            try {
              await deleteTerritory(btn.dataset.terrDel);
              onToast?.('Territory removed.');
              await refresh();
            } catch (e) { onToast?.(e.message, true); }
          });
        });
      }

      if (providersList) {
        providersList.innerHTML = (providers || []).map((p) => `
          <div class="pm-row" style="padding:8px 10px">
            <div>
              <strong>${esc(p.displayName)}</strong>
              <span class="provider-health" data-health="${esc(p.healthStatus)}">${esc(t('provider.' + p.healthStatus, p.healthStatus.replaceAll('_', ' ')))}</span>
              ${p.webhookPath ? `<div><small class="mono">${esc(p.webhookPath)}</small></div>` : ''}
              ${p.relayPath ? `<div><small class="mono">${esc(p.relayPath)}</small></div>` : ''}
              ${p.lastActivityAt ? `<div><small>${esc(formatOrgDateTime(p.lastActivityAt, appConfig.timezone))}</small></div>` : ''}
              ${p.lastError ? `<div><small>${esc(p.lastError)}</small></div>` : ''}
              ${['email', 'external_crm', 'webhook', 'phone'].includes(p.channel) ? `
                <details class="advanced-settings">
                  <summary>${esc(t('provider.configure', 'Configure connection'))}</summary>
                  <form class="deployment-form" data-provider-form="${esc(p.channel)}">
                    <label>${esc(t('provider.mode', 'Mode'))}<select name="mode">${p.allowedModes.map((mode) => `<option value="${esc(mode)}" ${mode === p.mode ? 'selected' : ''}>${esc(t('provider.mode.' + mode, mode.replaceAll('_', ' ')))}</option>`).join('')}</select></label>
                    <label>${esc(t('provider.secret', 'Shared secret'))}<input type="password" name="secret" autocomplete="new-password" minlength="12" placeholder="${esc(p.hasSecret ? (ru ? 'Настроен' : 'Configured') : '')}" /></label>
                    ${p.channel === 'email' ? `<label>${esc(t('provider.address', 'Intake email address'))}<input type="email" name="inboundAddress" value="${esc(p.config.inboundAddress || '')}" /></label>` : ''}
                    ${p.channel === 'phone' ? `<label>${esc(t('provider.hotline', 'Hotline number'))}<input type="tel" name="hotlineNumber" value="${esc(p.config.hotlineNumber || '')}" /></label>` : ''}
                    ${['webhook', 'external_crm'].includes(p.channel) ? `<label>${esc(t('provider.system', 'Connected system'))}<input name="systemName" value="${esc(p.config.systemName || '')}" maxlength="80" /></label>` : ''}
                    <button type="submit" class="button button--secondary button--sm">${esc(t('provider.save', 'Save connection'))}</button>
                  </form>
                </details>` : ''}
            </div>
            <button type="button" class="button ${p.enabled ? 'button--ghost' : 'button--secondary'} button--sm" data-prov-toggle="${esc(p.channel)}" data-prov-next="${!p.enabled}">
              ${p.enabled ? (ru ? 'Отключить' : 'Disable') : (ru ? 'Включить' : 'Enable')}
            </button>
          </div>
        `).join('');
        providersList.querySelectorAll('[data-provider-form]').forEach((form) => {
          form.onsubmit = async (event) => {
            event.preventDefault();
            const provider = providers.find((item) => item.channel === form.dataset.providerForm);
            const { mode, secret, ...values } = Object.fromEntries(new FormData(form));
            try {
              await updateCommProvider(provider.channel, { mode, enabled: mode !== 'disabled', secret, config: { ...provider.config, ...values } });
              onToast?.(t('provider.saved', 'Provider connection saved.'));
              await refresh();
            } catch (error) { onToast?.(error.message, true); }
          };
        });
        providersList.querySelectorAll('[data-prov-toggle]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            try {
              await updateCommProvider(btn.dataset.provToggle, { enabled: btn.dataset.provNext === 'true' });
              onToast?.(`Channel ${btn.dataset.provToggle} ${btn.dataset.provNext === 'true' ? 'enabled' : 'disabled'}.`);
              await refresh();
            } catch (e) { onToast?.(e.message, true); }
          });
        });
      }

      if (policy && policyForm) {
        policyForm.elements.assignmentRule.value = policy.assignmentRule || 'territory_and_specialization';
        policyForm.elements.slaClock.value = policy.slaClock;
        policyForm.elements.escalateToRole.value = policy.escalationRules.escalateToRole;
        policyForm.elements.escalationEnabled.checked = policy.escalationRules.enabled;
        policyForm.elements.slaBreach.checked = policy.escalationRules.slaBreach;
        for (const key of priorities) {
          policyForm.elements['sla_' + key].value = policy.prioritySlaMinutes[key];
          policyForm.elements[key + 'Minutes'].value = policy.escalationRules[key + 'Minutes'];
        }
        for (const control of policyForm.querySelectorAll('[name=approval]')) {
          control.checked = policy.requireSupervisorApprovalFor.includes(control.value);
        }
        for (const control of policyForm.querySelectorAll('[name=calendarDay]')) {
          control.checked = policy.workingCalendar.days.includes(Number(control.value));
        }
        policyForm.elements.calendarStart.value = policy.workingCalendar.start;
        policyForm.elements.calendarEnd.value = policy.workingCalendar.end;
        policyForm.elements.closedDates.value = policy.workingCalendar.closedDates.join('\n');
      }

      if (tplList) {
        const categorySelect = tplForm.elements.categoryId;
        const selected = categorySelect.value;
        categorySelect.replaceChildren(new Option(t('workflow.anyCategory', 'Any category (manual)'), ''));
        for (const category of cats || []) {
          categorySelect.add(new Option(ru ? category.nameRu : category.nameEn, category.id));
        }
        categorySelect.value = selected;
        tplList.innerHTML = (templates || []).length
          ? templates.map((tp) => `
              <div class="pm-row" style="padding:6px 10px">
                <div>
                  <strong>${esc(tp.name)}</strong> <small>${esc(t('domain.' + tp.serviceDomain, tp.serviceDomain))} · ${esc(t('priority.' + tp.defaultPriority, tp.defaultPriority))}</small>
                  <small>${esc(tp.automatic ? t('workflow.automaticShort', 'Automatic') : t('workflow.manualShort', 'Manual'))} · ${tp.defaultChecklist.length}</small>
                </div>
                <button type="button" class="button button--secondary button--sm" data-tpl-edit="${esc(tp.id)}">${ru ? 'Изменить' : 'Edit'}</button>
                <button type="button" class="button button--ghost button--sm" data-tpl-del="${esc(tp.id)}">${ru ? 'Удалить' : 'Delete'}</button>
              </div>
            `).join('')
          : `<p class="muted-copy" style="font-size:12px">${esc(ru ? 'Шаблонов нарядов пока нет.' : 'No custom work-order templates yet.')}</p>`;
        tplList.querySelectorAll('[data-tpl-edit]').forEach((button) => {
          button.onclick = () => {
            const template = templates.find((entry) => entry.id === button.dataset.tplEdit);
            for (const key of ['id', 'name', 'categoryId', 'serviceDomain', 'workType', 'defaultPriority', 'escalationMinutes']) {
              tplForm.elements[key].value = template[key];
            }
            for (const key of ['automatic', 'approvalRequired', 'active']) tplForm.elements[key].checked = template[key];
            for (const key of ['requiredSkills', 'requiredEquipment', 'requiredMaterials']) tplForm.elements[key].value = template[key].join('\n');
            tplForm.elements.checklist.value = template.defaultChecklist.join('\n');
            tplForm.elements.name.focus();
          };
        });
        tplList.querySelectorAll('[data-tpl-del]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            try {
              await deleteWorkflowTemplate(btn.dataset.tplDel);
              onToast?.('Template removed.');
              await refresh();
            } catch (e) { onToast?.(e.message, true); }
          });
        });
      }

      if (tg) {
        tgForm.elements.mode.value = tg.mode || 'disabled';
        tgForm.elements.webhookUrl.value = tg.webhookUrl || '';
        tgForm.elements.pollIntervalMs.value = tg.pollIntervalMs || 5000;
        const keyLocation = tg.tokenStorageSecurity === 'env_key' ? (ru ? 'секрет сервера' : 'deployment key') : (ru ? 'ключ рабочего пространства' : 'workspace key');
        tgEncBadge.textContent = tg.tokenEncrypted ? `AES-256-GCM · ${keyLocation}` : (ru ? 'Токен не настроен' : 'No bot token');
        tgStatusEl.textContent = `${ru ? 'Статус' : 'Status'}: ${tg.channelHealth || tg.mode}${tg.botUsername ? ` · @${tg.botUsername}` : ''} · ${ru ? 'Очередь' : 'Outbox'}: ${tg.pendingOutbound || 0} / ${tg.failedOutbound || 0} ${ru ? 'ош.' : 'err'}${tg.lastError ? ` · ${tg.lastError}` : ''}`;
      }
      catBody.innerHTML = (cats || []).map((c) => `
        <tr>
          <td>${esc(t('domain.' + c.serviceDomain, c.serviceDomain))}</td>
          <td><strong>${esc(c.nameEn)}</strong></td>
          <td>${esc(c.nameRu)}</td>
          <td>${esc(t('priority.' + c.defaultPriority, c.defaultPriority))}</td>
          <td class="mono">${c.slaMinutes} ${ru ? 'мин' : 'min'} (${(c.slaMinutes / 60).toFixed(1)}h)</td>
          <td>
            <div class="inline-actions">
              <button type="button" class="button button--secondary button--sm" data-cat-edit="${esc(c.id)}">${ru ? 'Изменить' : 'Edit'}</button>
              <button type="button" class="button button--ghost button--sm" data-cat-bump="${esc(c.id)}" data-cat-sla="${c.slaMinutes}">${ru ? '+60м' : '+60m'}</button>
              <button type="button" class="button button--ghost button--sm" data-cat-del="${esc(c.id)}">${ru ? 'Удалить' : 'Delete'}</button>
            </div>
          </td>
        </tr>
      `).join('');

      catBody.querySelectorAll('[data-cat-edit]').forEach((button) => {
        button.onclick = () => {
          const category = cats.find((entry) => entry.id === button.dataset.catEdit);
          for (const key of ['id', 'nameEn', 'nameRu', 'serviceDomain', 'defaultPriority', 'slaMinutes']) {
            catForm.elements[key].value = category[key];
          }
          catForm.elements.defaultChecklist.value = category.defaultChecklist.join('\n');
          catForm.elements.nameEn.focus();
        };
      });
      catBody.querySelectorAll('[data-cat-bump]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          try {
            await saveCategory({ slaMinutes: Number(btn.dataset.catSla) + 60 }, btn.dataset.catBump);
            onToast?.(ru ? 'Норматив SLA обновлён.' : 'SLA target updated.');
            await refresh();
          } catch (e) { onToast?.(e.message, true); }
        });
      });
      catBody.querySelectorAll('[data-cat-del]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          try {
            await deleteCategory(btn.dataset.catDel);
            onToast?.(ru ? 'Категория удалена.' : 'Category removed.');
            await refresh();
          } catch (e) { onToast?.(e.message, true); }
        });
      });

      const items = audit?.items || [];
      auditBody.innerHTML = items.length
        ? items.map((e) => `
            <tr>
              <td class="mono">${esc(new Date(e.createdAt).toLocaleString(ru ? 'ru-RU' : 'en-US'))}</td>
              <td>${esc(e.actor?.displayName || 'System')} <small>(${esc(e.actor?.role || '')})</small></td>
              <td><span class="badge">${esc(e.entityType)}</span></td>
              <td><strong>${esc(e.action)}</strong></td>
              <td><small class="mono">${esc(JSON.stringify(e.details || {}).slice(0, 110))}</small></td>
            </tr>
          `).join('')
        : `<tr><td colspan="5" class="muted-copy" style="text-align:center;padding:16px">${esc(ru ? 'Событий аудита по фильтру не найдено.' : 'No audit events matched the current filter.')}</td></tr>`;
    } catch { /* ignore */ }
  }

  importBtn.addEventListener('click', async () => {
    importBtn.disabled = true;
    try {
      const res = await importRudnyCatalog();
      onToast?.(`Imported ${res.imported.toLocaleString()} Rudny OSM addresses across ${res.districts} districts.`);
      await refresh();
    } catch (e) { onToast?.(e.message, true); }
    finally { importBtn.disabled = false; }
  });

  backupBtn.addEventListener('click', async () => {
    try {
      await downloadAdminBackup();
      onToast?.('SQLite database backup downloaded.');
    } catch (e) { onToast?.(e.message, true); }
  });

  tgForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const fd = new FormData(tgForm);
    const payload = {
      mode: String(fd.get('mode')),
      webhookUrl: String(fd.get('webhookUrl') || '').trim(),
      pollIntervalMs: Number(fd.get('pollIntervalMs')) || 5000
    };
    if (String(fd.get('botToken') || '').trim()) payload.botToken = String(fd.get('botToken')).trim();
    if (String(fd.get('webhookSecret') || '').trim()) payload.webhookSecret = String(fd.get('webhookSecret')).trim();
    try {
      const res = await saveTelegramConfig(payload);
      onToast?.(`Telegram service saved (mode: ${res.mode}, health: ${res.channelHealth}).`);
      await refresh();
    } catch (e) { onToast?.(e.message, true); }
  });

  tgPollBtn.addEventListener('click', async () => {
    try {
      const res = await pollTelegramNow();
      onToast?.(res.message || `Telegram polled (${res.inbound?.ingested ?? res.ingested ?? 0} inbound, ${res.outbound?.dispatched ?? 0} sent).`);
      await refresh();
    } catch (e) { onToast?.(e.message, true); }
  });

  tgFlushBtn.addEventListener('click', async () => {
    try {
      const res = await flushTelegramOutbox();
      onToast?.(`Outbox flush: ${res.outbound?.dispatched || 0} sent, ${res.outbound?.retrying || 0} retrying, ${res.outbound?.failed || 0} failed.`);
      await refresh();
    } catch (e) { onToast?.(e.message, true); }
  });

  catForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const fd = new FormData(catForm);
    try {
      await saveCategory({
        serviceDomain: String(fd.get('serviceDomain')),
        nameEn: String(fd.get('nameEn')).trim(),
        nameRu: String(fd.get('nameRu')).trim(),
        defaultPriority: String(fd.get('defaultPriority')),
        slaMinutes: Number(fd.get('slaMinutes')) || 240,
        defaultChecklist: lines(fd.get('defaultChecklist'))
      }, fd.get('id'));
      resetEditor(catForm);
      onToast?.(t('workflow.categorySaved', 'Category & SLA rule saved.'));
      await refresh();
    } catch (e) { onToast?.(e.message, true); }
  });

  auditSearch.addEventListener('input', refresh);
  auditEntity.addEventListener('change', refresh);
  auditRefreshBtn.addEventListener('click', refresh);

  return { refresh };
}

export function renderSvgDailyTrend(container, daily = []) {
  if (!daily.length) {
    container.innerHTML = '<p class="muted-copy" style="padding:18px">No volume data in selected window.</p>';
    return;
  }
  const slice = daily.slice(-14);
  const maxVal = Math.max(1, ...slice.flatMap((d) => [d.received || 0, d.resolved || 0]));
  const width = 560;
  const height = 175;
  const padL = 28;
  const padB = 26;
  const padT = 14;
  const plotW = width - padL - 12;
  const plotH = height - padB - padT;
  const step = plotW / Math.max(1, slice.length);
  const barW = Math.max(6, Math.min(14, step * 0.34));

  const bars = slice.map((d, i) => {
    const x = padL + i * step + step * 0.14;
    const hRec = ((d.received || 0) / maxVal) * plotH;
    const hRes = ((d.resolved || 0) / maxVal) * plotH;
    const yRec = padT + plotH - hRec;
    const yRes = padT + plotH - hRes;
    const label = d.date.slice(5);
    return `
      <g>
        <rect x="${x.toFixed(1)}" y="${yRec.toFixed(1)}" width="${barW.toFixed(1)}" height="${hRec.toFixed(1)}" rx="2" fill="#176B87"><title>${d.date}: ${d.received} received</title></rect>
        <rect x="${(x + barW + 2).toFixed(1)}" y="${yRes.toFixed(1)}" width="${barW.toFixed(1)}" height="${hRes.toFixed(1)}" rx="2" fill="#287D65"><title>${d.date}: ${d.resolved} resolved</title></rect>
        ${i % Math.ceil(slice.length / 7) === 0 ? `<text x="${(x + barW).toFixed(1)}" y="${height - 8}" text-anchor="middle" font-size="9.5" fill="#647580">${label}</text>` : ''}
      </g>
    `;
  }).join('');

  container.innerHTML = `
    <svg viewBox="0 0 ${width} ${height}" class="analytics-svg-chart" role="img" aria-label="Daily received and resolved work orders">
      <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="#DCE3E8" />
      <line x1="${padL}" y1="${padT + plotH}" x2="${width - 10}" y2="${padT + plotH}" stroke="#DCE3E8" />
      <text x="${padL - 5}" y="${padT + 8}" text-anchor="end" font-size="9.5" fill="#647580">${maxVal}</text>
      <text x="${padL - 5}" y="${padT + plotH}" text-anchor="end" font-size="9.5" fill="#647580">0</text>
      ${bars}
    </svg>
  `;
}

let drilldownRequest = 0;
export async function openAnalyticsDrilldown(metric, title, filters, { openRecord, onToast }) {
  const request = ++drilldownRequest;
  const ru = getLang() === 'ru';
  try {
    const data = await getAnalyticsDrilldown(metric, filters);
    if (request !== drilldownRequest) return;
    let dialog = document.querySelector('#analytics-drilldown-dialog');
    if (!dialog) {
      dialog = document.createElement('dialog');
      dialog.id = 'analytics-drilldown-dialog';
      dialog.className = 'modal analytics-record-dialog';
      dialog.setAttribute('aria-labelledby', 'drilldown-title');
      dialog.innerHTML = `
        <header>
          <h2 id="drilldown-title"></h2>
          <button type="button" class="icon-button" id="drilldown-close" aria-label="Close">×</button>
        </header>
        <div class="table-scroll">
          <table><thead><tr id="drilldown-head"></tr></thead><tbody id="drilldown-body"></tbody></table>
        </div>
      `;
      document.body.appendChild(dialog);
      dialog.querySelector('#drilldown-close').addEventListener('click', () => dialog.close());
    }
    dialog.querySelector('#drilldown-close').ariaLabel = ru ? 'Закрыть' : 'Close';
    dialog.querySelector('#drilldown-title').textContent = `${title} · ${new Intl.NumberFormat(ru ? 'ru-RU' : 'en-US').format(data.total)}`;
    dialog.querySelector('#drilldown-head').innerHTML = (ru
      ? ['Номер / Код', 'Описание', 'Адрес', 'Статус']
      : ['Reference / Code', 'Details', 'Location', 'Status']
    ).map((heading) => `<th>${esc(heading)}</th>`).join('');
    const tbody = dialog.querySelector('#drilldown-body');
    const open = openRecord?.[data.entityType];
    tbody.innerHTML = data.items?.length
      ? data.items.map((item) => {
          const reference = esc(item.reference || item.code || item.id.slice(0, 8));
          return `<tr>
            <td class="mono">${open ? `<button type="button" class="text-button" data-drill-id="${esc(item.id)}">${reference}</button>` : reference}</td>
            <td>${esc(item.title || item.name || localizedCategory(item.category) || '')}</td>
            <td>${esc([item.address, item.district].filter(Boolean).join(' · '))}</td>
            <td>${esc(t(`${data.entityType === 'incident' ? 'incident.status' : data.entityType === 'outage' ? 'outage.status' : 'status'}.${item.status}`, item.status || item.condition || ''))}</td>
          </tr>`;
        }).join('')
      : `<tr><td colspan="4" class="analytics-empty">${esc(ru ? 'Нет записей по этому показателю.' : 'No contributing records for this metric.')}</td></tr>`;
    for (const button of tbody.querySelectorAll('[data-drill-id]')) {
      button.addEventListener('click', () => {
        dialog.close();
        open(button.dataset.drillId);
      });
    }
    if (!dialog.open) dialog.showModal();
  } catch (error) {
    if (request === drilldownRequest) onToast?.(error.message, true);
  }
}
