import { getLang } from './i18n.js';
import {
  createFollowUpWorkOrder,
  createPmSchedule,
  deleteCategory,
  downloadAdminBackup,
  flushTelegramOutbox,
  generateDuePmWorkOrders,
  getAdminAuditLogs,
  getAnalyticsDrilldown,
  getCategories,
  getGisStats,
  getPmCalendar,
  getPmSchedules,
  getTelegramConfig,
  importRudnyCatalog,
  pollTelegramNow,
  saveCategory,
  saveTelegramConfig,
  updatePmSchedule
} from './data-store.js';

function esc(str) {
  const s = document.createElement('span');
  s.textContent = String(str ?? '');
  return s.innerHTML;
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
      <input name="title" required minlength="3" maxlength="180" placeholder="PM task title (e.g. Quarterly KNS-4 pump inspection)" />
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
      <label class="pm-auto-check"><input type="checkbox" name="autoGenerate" checked /><span>Auto</span></label>
      <button type="submit" class="button button--primary button--sm">Save</button>
    </form>
    <div class="pm-list" id="pm-list"></div>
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
    const today = new Date().toISOString().slice(0, 10);

    if (activeTab === 'calendar') {
      const upcoming = calendarCache?.upcoming || [];
      if (!upcoming.length) {
        listEl.innerHTML = `<p class="muted-copy" style="padding:12px 14px">${esc(ru ? 'Нет запланированных работ ППР в ближайшие 60 дней.' : 'No upcoming PM occurrences in the next 60 days.')}</p>`;
        return;
      }
      listEl.innerHTML = upcoming.slice(0, 30).map((item) => `
        <div class="pm-row ${item.isOverdue || item.isDueToday ? 'is-due' : ''}">
          <div>
            <strong><span class="mono">${esc(item.plannedDate)}</span> · <span class="mono">${esc(item.assetCode)}</span> · ${esc(item.title)}</strong>
            <small>${esc(item.assetName)}${item.assignedCrewName ? ` · ${esc(item.assignedCrewName)}` : ''}${item.openWorkOrderReference ? ` · ${ru ? 'Открыт наряд' : 'Open WO'}: ${esc(item.openWorkOrderReference)}` : ''}</small>
          </div>
          <span class="badge ${item.isOverdue ? 'badge--danger' : item.isDueToday ? 'badge--warn' : 'badge--good'}">${esc(item.isOverdue ? (ru ? 'ПРОСРОЧЕНО' : 'OVERDUE') : item.isDueToday ? (ru ? 'СЕГОДНЯ' : 'DUE TODAY') : (ru ? 'ПО ГРАФИКУ' : 'PLANNED'))}</span>
        </div>
      `).join('');
      return;
    }

    if (activeTab === 'overdue') {
      const overdue = schedulesCache.filter((s) => s.status === 'active' && String(s.nextDueAt).slice(0, 10) <= today);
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
              <small>${ru ? 'План' : 'Planned'}: <span class="mono">${esc(String(s.nextDueAt).slice(0, 10))}</span> · ${ru ? 'Пропусков' : 'Missed'}: ${s.missedCount || 0}${s.openWorkOrderReference ? ` · ${ru ? 'Уже открыт' : 'Open'}: ${esc(s.openWorkOrderReference)}` : ''}</small>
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
            <span class="badge badge--danger">${esc(ru ? 'ПРОПУЩЕН' : 'MISSED')}</span>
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
            <span class="badge ${h.status === 'completed' ? 'badge--good' : h.status === 'missed' ? 'badge--danger' : 'badge--warn'}">${esc(h.status.toUpperCase())}</span>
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
      const badgeCls = st === 'cancelled' ? '' : st === 'paused' ? 'badge--warn' : isDue ? 'badge--danger' : 'badge--good';
      const badgeText = st === 'cancelled'
        ? (ru ? 'ОТМЕНЁН' : 'CANCELLED')
        : st === 'paused'
          ? (ru ? 'НА ПАУЗЕ' : 'PAUSED')
          : s.isOverdue
            ? (ru ? 'ПРОСРОЧЕН' : 'OVERDUE')
            : isDue
              ? (ru ? 'К ВЫПОЛНЕНИЮ' : 'DUE NOW')
              : (ru ? 'ПО ГРАФИКУ' : 'SCHEDULED');
      return `
        <div class="pm-row ${isDue ? 'is-due' : ''}">
          <div>
            <strong><span class="mono">${esc(s.assetCode)}</span> · ${esc(s.title)}</strong>
            <small>
              ${ru ? `Каждые ${s.intervalDays} дн.` : `Every ${s.intervalDays}d`}
              · ${ru ? 'След. дата' : 'Next due'}: <span class="mono">${esc(String(s.nextDueAt).slice(0, 10))}</span>
              ${s.lastCompletedAt ? ` · ${ru ? 'Выполнено' : 'Last done'}: <span class="mono">${esc(String(s.lastCompletedAt).slice(0, 10))}</span>` : ''}
              · ${s.cadenceMode === 'from_completion' ? (ru ? 'от факта' : 'from completion') : (ru ? 'фикс. график' : 'fixed cadence')}
              ${s.assignedCrewName ? ` · ${esc(s.assignedCrewName)}` : ''}
              ${s.openWorkOrderReference ? ` · ${ru ? 'Активный' : 'Open'}: <span class="mono">${esc(s.openWorkOrderReference)}</span>` : ''}
            </small>
          </div>
          <div class="inline-actions">
            <span class="badge ${badgeCls}">${esc(badgeText)}</span>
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

    listEl.querySelectorAll('[data-resched-id]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const nextDate = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
        try {
          await updatePmSchedule(btn.dataset.reschedId, {
            nextDueAt: nextDate,
            rescheduleReason: ru ? 'Перенос даты ППР оператором (+14 дн.)' : 'Rescheduled by operator (+14 days)'
          });
          onToast?.(ru ? `Дата ППР перенесена на ${nextDate}.` : `PM schedule rescheduled to ${nextDate}.`);
          await refresh();
        } catch (e) { onToast?.(e.message, true); }
      });
    });

    listEl.querySelectorAll('[data-cancel-id]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          await updatePmSchedule(btn.dataset.cancelId, {
            status: 'cancelled',
            cancellationReason: ru ? 'Отменено администратором / диспетчером' : 'Cancelled by staff operator'
          });
          onToast?.(ru ? 'График ППР отменён.' : 'PM schedule cancelled.');
          await refresh();
        } catch (e) { onToast?.(e.message, true); }
      });
    });
  }

  async function refresh() {
    const ru = getLang() === 'ru';
    updateTabLabels();
    const assets = getAssets?.() || [];
    const crews = getCrews?.() || [];
    addForm.elements.assetId.innerHTML = assets.map((a) => `<option value="${esc(a.id)}">${esc(a.code)} · ${esc(a.name)}</option>`).join('');
    addForm.elements.assignedCrewId.innerHTML = `<option value="">${esc(ru ? 'Без закреплённой бригады' : 'Unassigned crew')}</option>` +
      crews.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');
    if (!addForm.elements.nextDueAt.value) {
      addForm.elements.nextDueAt.value = new Date().toISOString().slice(0, 10);
    }
    try {
      const [schedules, calendar] = await Promise.all([getPmSchedules(), getPmCalendar(60).catch(() => null)]);
      schedulesCache = schedules || [];
      calendarCache = calendar;
      const today = new Date().toISOString().slice(0, 10);
      const dueCount = schedulesCache.filter((s) => (s.status || (s.active ? 'active' : 'paused')) === 'active' && String(s.nextDueAt).slice(0, 10) <= today).length;
      const overdueCount = calendar?.summary?.overdueCount || 0;
      summaryEl.textContent = ru
        ? `${schedulesCache.length} граф. · ${dueCount} к выполнению (${overdueCount} просрочено) · авто-генерация и защита от дублей`
        : `${schedulesCache.length} schedule(s) · ${dueCount} due now (${overdueCount} overdue) · duplicate-safe CMMS generation`;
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

export const adminExtrasMarkup = `
  <div class="admin-extras-grid" id="admin-extras-grid">
    <article class="panel admin-section">
      <div class="admin-section__header">
        <div>
          <h3 id="admin-gis-heading">Rudny OpenStreetMap Address Catalog</h3>
          <p id="admin-gis-stats-text">Checking organization GIS catalog…</p>
        </div>
        <span class="setting-state setting-state--good">ODbL 1.0</span>
      </div>
      <div class="inline-actions" style="margin-top:10px">
        <button type="button" class="button button--primary button--sm" id="admin-import-rudny" data-i18n="admin.importRudny">Import 3,121 Rudny OSM addresses</button>
        <button type="button" class="button button--secondary button--sm" id="admin-download-backup" data-i18n="admin.downloadBackup">Download SQLite backup</button>
      </div>
    </article>

    <article class="panel admin-section">
      <div class="admin-section__header">
        <div>
          <h3 id="admin-tg-heading">Telegram Bot Operational Service</h3>
          <p id="admin-tg-status-text">Configure resident Telegram intake (disabled, demo, autonomous polling, or webhook).</p>
        </div>
        <span class="setting-state" id="admin-tg-enc-badge">AES-256-GCM</span>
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
        <label><span>Webhook URL (HTTPS)</span><input name="webhookUrl" type="url" placeholder="https://ops.example.kz/api/integrations/telegram/webhook/demo-water" /></label>
        <label><span>Webhook Secret (min 12 chars)</span><input name="webhookSecret" type="password" placeholder="Secret token header" autocomplete="off" /></label>
        <label><span>Poll Interval (ms)</span><input name="pollIntervalMs" type="number" min="2000" max="60000" value="5000" /></label>
        <div class="inline-actions">
          <button type="submit" class="button button--primary button--sm" data-i18n="admin.saveTelegram">Save Telegram config</button>
          <button type="button" class="button button--secondary button--sm" id="admin-tg-poll">Poll now</button>
          <button type="button" class="button button--ghost button--sm" id="admin-tg-flush">Flush outbox</button>
        </div>
      </form>
    </article>

    <article class="panel admin-section admin-section--wide">
      <div class="admin-section__header">
        <div>
          <h3 id="admin-cat-heading">Service Categories & SLA Targets (ХВС / Водоотведение)</h3>
          <p id="admin-cat-sub">These SLA rules directly drive overdue alerts, Shifts snapshots, and Analytics SLA compliance.</p>
        </div>
      </div>
      <form id="admin-category-form" class="pm-add-form" style="margin:8px 0">
        <select name="serviceDomain">
          <option value="water_supply">Water Supply (ХВС)</option>
          <option value="sewer">Sewer (Водоотведение)</option>
          <option value="general">General</option>
        </select>
        <input name="nameEn" required placeholder="English name (e.g. Riser Leak)" />
        <input name="nameRu" required placeholder="Название (напр. Течь стояка)" />
        <select name="defaultPriority">
          <option value="critical">Critical</option>
          <option value="high">High</option>
          <option value="normal" selected>Normal</option>
          <option value="low">Low</option>
        </select>
        <input name="slaMinutes" type="number" min="15" max="43200" value="240" style="width:90px" title="SLA minutes" />
        <button type="submit" class="button button--primary button--sm" id="admin-cat-add-btn">Add</button>
      </form>
      <div class="table-scroll">
        <table>
          <thead><tr id="admin-cat-head"><th>Domain</th><th>English</th><th>Русский</th><th>Default Priority</th><th>SLA Target</th><th>Actions</th></tr></thead>
          <tbody id="admin-categories-body"></tbody>
        </table>
      </div>
    </article>

    <article class="panel admin-section admin-section--wide">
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
            <option value="comm_thread">comm_thread</option>
            <option value="integration">integration</option>
          </select>
          <button type="button" class="button button--ghost button--sm" id="admin-audit-refresh">Refresh log</button>
        </div>
      </div>
      <div class="table-scroll" style="max-height:280px">
        <table>
          <thead><tr id="admin-audit-head"><th>Time</th><th>Actor</th><th>Entity</th><th>Action</th><th>Details</th></tr></thead>
          <tbody id="admin-audit-body"></tbody>
        </table>
      </div>
    </article>
  </div>
`;

export function mountAdminExtras(root, { onToast }) {
  const gisStatsEl = root.querySelector('#admin-gis-stats-text');
  const importBtn = root.querySelector('#admin-import-rudny');
  const backupBtn = root.querySelector('#admin-download-backup');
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

  async function refresh() {
    const ru = getLang() === 'ru';
    root.querySelector('#admin-gis-heading').textContent = ru ? 'Адресный каталог OpenStreetMap Рудного' : 'Rudny OpenStreetMap Address Catalog';
    root.querySelector('#admin-tg-heading').textContent = ru ? 'Сервис Telegram-бота (Омниканальность)' : 'Telegram Bot Operational Service';
    root.querySelector('#admin-cat-heading').textContent = ru ? 'Категории обращений и нормативы SLA (ХВС / Водоотведение)' : 'Service Categories & SLA Targets (ХВС / Водоотведение)';
    root.querySelector('#admin-cat-sub').textContent = ru
      ? 'Нормативы SLA напрямую управляют просрочками, сводкой смены и отчётностью аналитики.'
      : 'These SLA rules directly drive overdue alerts, Shifts snapshots, and Analytics SLA compliance.';
    root.querySelector('#admin-audit-heading').textContent = ru ? 'Журнал аудита организации' : 'Organization Audit Log Explorer';
    root.querySelector('#admin-audit-sub').textContent = ru
      ? 'Неизменяемый след операций по нарядам, инцидентам, отключениям, сменам, ППР и настройкам.'
      : 'Immutable operational trail across work orders, incidents, outages, shifts, PM, and admin actions.';

    try {
      const [stats, tg, cats, audit] = await Promise.all([
        getGisStats().catch(() => null),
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
          ? `${stats.addressCount.toLocaleString('ru-RU')} зданий · ${stats.districtCount} районов (${groupsSummary || 'OSM'}) · ${stats.streetCount} улиц`
          : `${stats.addressCount.toLocaleString()} indexed addresses · ${stats.districtCount} districts (${groupsSummary || 'OSM'}) · ${stats.streetCount} streets`;
      }
      if (tg) {
        tgForm.elements.mode.value = tg.mode || 'disabled';
        tgForm.elements.webhookUrl.value = tg.webhookUrl || '';
        tgForm.elements.pollIntervalMs.value = tg.pollIntervalMs || 5000;
        tgEncBadge.textContent = tg.tokenEncrypted ? `AES-256-GCM (${tg.tokenStorageSecurity})` : 'No token';
        tgEncBadge.className = `setting-state ${tg.tokenEncrypted ? 'setting-state--good' : ''}`;
        tgStatusEl.textContent = `${ru ? 'Статус' : 'Status'}: ${tg.channelHealth || tg.mode}${tg.botUsername ? ` · @${tg.botUsername}` : ''} · ${ru ? 'Очередь' : 'Outbox'}: ${tg.pendingOutbound || 0} / ${tg.failedOutbound || 0} ${ru ? 'ош.' : 'err'}${tg.lastError ? ` · ${tg.lastError}` : ''}`;
      }
      catBody.innerHTML = (cats || []).map((c) => `
        <tr>
          <td><span class="badge">${esc(c.serviceDomain)}</span></td>
          <td><strong>${esc(c.nameEn)}</strong></td>
          <td>${esc(c.nameRu)}</td>
          <td><span class="badge">${esc(c.defaultPriority)}</span></td>
          <td class="mono">${c.slaMinutes} ${ru ? 'мин' : 'min'} (${(c.slaMinutes / 60).toFixed(1)}h)</td>
          <td>
            <div class="inline-actions">
              <button type="button" class="button button--ghost button--sm" data-cat-bump="${esc(c.id)}" data-cat-sla="${c.slaMinutes}">${ru ? '+60м' : '+60m'}</button>
              <button type="button" class="button button--ghost button--sm" data-cat-del="${esc(c.id)}">${ru ? 'Удалить' : 'Delete'}</button>
            </div>
          </td>
        </tr>
      `).join('');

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
        slaMinutes: Number(fd.get('slaMinutes')) || 240
      });
      catForm.reset();
      onToast?.('Category & SLA rule added.');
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

export async function openAnalyticsDrilldown(metric, title, filters, { onOpenWorkOrder, onToast }) {
  const ru = getLang() === 'ru';
  try {
    const data = await getAnalyticsDrilldown(metric, filters);
    let dialog = document.querySelector('#analytics-drilldown-dialog');
    if (!dialog) {
      dialog = document.createElement('dialog');
      dialog.id = 'analytics-drilldown-dialog';
      dialog.className = 'modal';
      dialog.innerHTML = `
        <form method="dialog">
          <header>
            <div><span class="eyebrow" id="drilldown-eyebrow">Metric Drill-down</span><h2 id="drilldown-title"></h2></div>
            <button type="button" class="icon-button" id="drilldown-close" aria-label="Close">×</button>
          </header>
          <p id="drilldown-meta" class="muted-copy" style="margin:0 0 10px"></p>
          <div class="table-scroll" style="max-height:360px">
            <table><thead><tr id="drilldown-head"><th>Reference / Code</th><th>Details</th><th>Location</th><th>Status</th></tr></thead><tbody id="drilldown-body"></tbody></table>
          </div>
        </form>
      `;
      document.body.appendChild(dialog);
      dialog.querySelector('#drilldown-close').addEventListener('click', () => dialog.close());
    }
    dialog.querySelector('#drilldown-eyebrow').textContent = ru ? 'Детализация показателя' : 'Metric Drill-down';
    dialog.querySelector('#drilldown-title').textContent = `${title} (${data.total})`;
    dialog.querySelector('#drilldown-meta').textContent = ru
      ? `Отображены точные записи (${data.total}) из базы данных, формирующие показатель.`
      : `Showing exact contributing ${data.entityType.replace('_', ' ')} records from the live database.`;
    dialog.querySelector('#drilldown-head').innerHTML = (ru
      ? ['Номер / Код', 'Описание', 'Адрес', 'Статус']
      : ['Reference / Code', 'Details', 'Location', 'Status']
    ).map((h) => `<th>${esc(h)}</th>`).join('');
    const tbody = dialog.querySelector('#drilldown-body');
    tbody.innerHTML = (data.items || []).length
      ? data.items.map((item) => `
          <tr data-drill-id="${esc(item.id)}" style="cursor:pointer">
            <td class="mono"><strong>${esc(item.reference || item.code || item.id.slice(0, 8))}</strong></td>
            <td>${esc(item.category || item.title || item.name || '')}</td>
            <td>${esc(item.address || '')}${item.district ? ` · ${esc(item.district)}` : ''}</td>
            <td><span class="badge">${esc(item.status || item.condition || '')}</span></td>
          </tr>
        `).join('')
      : `<tr><td colspan="4" class="muted-copy" style="text-align:center;padding:20px">${esc(ru ? 'Записей по этому показателю нет.' : 'No contributing records for this metric.')}</td></tr>`;
    if (data.entityType === 'work_order') {
      tbody.querySelectorAll('[data-drill-id]').forEach((row) => {
        row.addEventListener('click', () => {
          dialog.close();
          onOpenWorkOrder?.(row.dataset.drillId);
        });
      });
    }
    dialog.showModal();
  } catch (e) {
    onToast?.(e.message, true);
  }
}
