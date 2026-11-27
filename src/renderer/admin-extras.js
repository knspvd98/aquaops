import {
  createPmSchedule,
  downloadAdminBackup,
  generateDuePmWorkOrders,
  getAdminAuditLogs,
  getAnalyticsDrilldown,
  getCategories,
  getGisStats,
  getPmSchedules,
  getTelegramConfig,
  importRudnyCatalog,
  pollTelegramNow,
  saveCategory,
  saveTelegramConfig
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
        <h3>Preventive maintenance schedules · Графики ППР</h3>
        <p id="pm-panel-summary">Scheduled recurring inspections and equipment servicing that generate real CMMS work orders.</p>
      </div>
      <div class="inline-actions">
        <button type="button" class="button button--secondary button--sm" id="pm-toggle-add" data-i18n="assets.addPmSchedule">Add PM schedule</button>
        <button type="button" class="button button--primary button--sm" id="pm-generate-due" data-i18n="assets.generateDuePm">Generate due PM work orders</button>
      </div>
    </div>
    <form id="pm-add-form" class="pm-add-form" hidden>
      <select name="assetId" required aria-label="Asset"></select>
      <input name="title" required minlength="3" maxlength="180" placeholder="PM task title (e.g. Quarterly KNS-4 pump inspection)" />
      <input name="intervalDays" type="number" min="1" max="3650" value="90" style="width:92px" title="Interval days" />
      <input name="nextDueAt" type="date" required />
      <button type="submit" class="button button--primary button--sm">Save schedule</button>
    </form>
    <div class="pm-list" id="pm-list"></div>
  </article>
`;

export function mountPmPanel(root, { getAssets, onToast, onWorkspaceMutated }) {
  const listEl = root.querySelector('#pm-list');
  const summaryEl = root.querySelector('#pm-panel-summary');
  const genBtn = root.querySelector('#pm-generate-due');
  const toggleAddBtn = root.querySelector('#pm-toggle-add');
  const addForm = root.querySelector('#pm-add-form');

  async function refresh() {
    const assets = getAssets?.() || [];
    const assetSel = addForm.elements.assetId;
    assetSel.innerHTML = assets.map((a) => `<option value="${esc(a.id)}">${esc(a.code)} · ${esc(a.name)}</option>`).join('');
    if (!addForm.elements.nextDueAt.value) {
      addForm.elements.nextDueAt.value = new Date().toISOString().slice(0, 10);
    }
    try {
      const schedules = await getPmSchedules();
      const today = new Date().toISOString().slice(0, 10);
      const dueCount = schedules.filter((s) => s.active && String(s.nextDueAt).slice(0, 10) <= today).length;
      summaryEl.textContent = `${schedules.length} schedule(s) configured · ${dueCount} currently due for work-order generation`;
      genBtn.textContent = dueCount > 0 ? `Generate due PM (${dueCount})` : 'Generate due PM work orders';

      if (!schedules.length) {
        listEl.innerHTML = '<p class="muted-copy" style="padding:12px 14px">No preventive maintenance schedules configured yet.</p>';
        return;
      }
      listEl.innerHTML = schedules.map((s) => {
        const isDue = s.active && String(s.nextDueAt).slice(0, 10) <= today;
        return `
          <div class="pm-row ${isDue ? 'is-due' : ''}">
            <div>
              <strong><span class="mono">${esc(s.assetCode)}</span> · ${esc(s.title)}</strong>
              <small>Every ${s.intervalDays}d · Next due: <span class="mono">${esc(String(s.nextDueAt).slice(0, 10))}</span> · ${(s.checklist || []).length} checklist steps</small>
            </div>
            <div class="inline-actions">
              <span class="badge ${isDue ? 'badge--warn' : 'badge--good'}">${isDue ? 'DUE NOW' : 'SCHEDULED'}</span>
              <button type="button" class="button button--ghost button--sm" data-gen-one="${esc(s.id)}">Run now</button>
            </div>
          </div>
        `;
      }).join('');

      listEl.querySelectorAll('[data-gen-one]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          try {
            const res = await generateDuePmWorkOrders({ scheduleId: btn.dataset.genOne });
            onToast?.(`Generated ${res.generatedCount} preventive work order (${res.generated?.[0]?.reference || ''}).`);
            await onWorkspaceMutated?.();
            await refresh();
          } catch (e) { onToast?.(e.message, true); }
        });
      });
    } catch { /* ignore */ }
  }

  toggleAddBtn.addEventListener('click', () => {
    addForm.hidden = !addForm.hidden;
  });

  addForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const fd = new FormData(addForm);
    try {
      await createPmSchedule(String(fd.get('assetId')), {
        title: String(fd.get('title')).trim(),
        intervalDays: Number(fd.get('intervalDays')) || 90,
        nextDueAt: String(fd.get('nextDueAt')),
        checklist: ['Inspect equipment condition', 'Verify pressure / seals', 'Record measurements']
      });
      addForm.reset();
      addForm.hidden = true;
      onToast?.('Preventive maintenance schedule created.');
      await refresh();
    } catch (e) { onToast?.(e.message, true); }
  });

  genBtn.addEventListener('click', async () => {
    genBtn.disabled = true;
    try {
      const res = await generateDuePmWorkOrders({});
      onToast?.(res.generatedCount > 0
        ? `Generated ${res.generatedCount} preventive work order(s).`
        : 'No PM schedules are currently due.');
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
          <h3>Rudny OpenStreetMap Address Catalog</h3>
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
          <h3>Telegram Bot Adapter</h3>
          <p id="admin-tg-status-text">Configure resident Telegram intake (disabled, demo, polling, or webhook).</p>
        </div>
      </div>
      <form id="admin-telegram-form" class="deployment-form">
        <label><span>Mode</span>
          <select name="mode">
            <option value="disabled">Disabled</option>
            <option value="demo">Demo simulator</option>
            <option value="polling">Live Bot API (Long Polling)</option>
            <option value="webhook">Live Bot API (Webhook)</option>
          </select>
        </label>
        <label><span>Bot Token (from @BotFather)</span><input name="botToken" type="password" placeholder="123456:ABC-DEF…" autocomplete="off" /></label>
        <label><span>Webhook Secret (for webhook mode)</span><input name="webhookSecret" type="password" placeholder="Optional secret token" autocomplete="off" /></label>
        <div class="inline-actions">
          <button type="submit" class="button button--primary button--sm" data-i18n="admin.saveTelegram">Save Telegram config</button>
          <button type="button" class="button button--secondary button--sm" id="admin-tg-poll">Test / Poll now</button>
        </div>
      </form>
    </article>

    <article class="panel admin-section admin-section--wide">
      <div class="admin-section__header">
        <div>
          <h3>Service Categories & SLA Targets (ХВС / Водоотведение)</h3>
          <p>These SLA rules directly drive overdue alerts and Analytics SLA compliance.</p>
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
        <button type="submit" class="button button--primary button--sm">Add</button>
      </form>
      <div class="table-scroll">
        <table>
          <thead><tr><th>Domain</th><th>English</th><th>Русский</th><th>Default Priority</th><th>SLA Target</th></tr></thead>
          <tbody id="admin-categories-body"></tbody>
        </table>
      </div>
    </article>

    <article class="panel admin-section admin-section--wide">
      <div class="admin-section__header">
        <div>
          <h3>Organization Audit Log Explorer</h3>
          <p>Immutable operational trail across work orders, incidents, outages, shifts, and admin actions.</p>
        </div>
        <button type="button" class="button button--ghost button--sm" id="admin-audit-refresh">Refresh log</button>
      </div>
      <div class="table-scroll" style="max-height:260px">
        <table>
          <thead><tr><th>Time</th><th>Actor</th><th>Entity</th><th>Action</th><th>Details</th></tr></thead>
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
  const tgPollBtn = root.querySelector('#admin-tg-poll');
  const catForm = root.querySelector('#admin-category-form');
  const catBody = root.querySelector('#admin-categories-body');
  const auditBody = root.querySelector('#admin-audit-body');
  const auditRefreshBtn = root.querySelector('#admin-audit-refresh');

  async function refresh() {
    try {
      const [stats, tg, cats, audit] = await Promise.all([
        getGisStats().catch(() => null),
        getTelegramConfig().catch(() => null),
        getCategories().catch(() => []),
        getAdminAuditLogs({ limit: 40 }).catch(() => ({ items: [] }))
      ]);
      if (stats) {
        gisStatsEl.textContent = `${stats.addressCount.toLocaleString()} indexed addresses · ${stats.districtCount} districts · ${stats.streetCount} streets (${(stats.sources || ['OpenStreetMap']).join(', ')})`;
      }
      if (tg) {
        tgForm.elements.mode.value = tg.mode || 'disabled';
        tgStatusEl.textContent = `Status: ${tg.status || tg.mode}${tg.botUsername ? ` · @${tg.botUsername}` : ''}${tg.lastError ? ` · Error: ${tg.lastError}` : ''}`;
      }
      catBody.innerHTML = (cats || []).map((c) => `
        <tr>
          <td><span class="badge">${esc(c.serviceDomain)}</span></td>
          <td><strong>${esc(c.nameEn)}</strong></td>
          <td>${esc(c.nameRu)}</td>
          <td><span class="badge">${esc(c.defaultPriority)}</span></td>
          <td class="mono">${c.slaMinutes} min (${(c.slaMinutes / 60).toFixed(1)}h)</td>
        </tr>
      `).join('');
      const items = audit?.items || [];
      auditBody.innerHTML = items.length
        ? items.map((e) => `
            <tr>
              <td class="mono">${esc(new Date(e.createdAt).toLocaleString())}</td>
              <td>${esc(e.actor?.displayName || 'System')} <small>(${esc(e.actor?.role || '')})</small></td>
              <td><span class="badge">${esc(e.entityType)}</span></td>
              <td><strong>${esc(e.action)}</strong></td>
              <td><small class="mono">${esc(JSON.stringify(e.details || {}).slice(0, 110))}</small></td>
            </tr>
          `).join('')
        : '<tr><td colspan="5" class="muted-copy" style="text-align:center;padding:16px">Sign in as administrator to inspect live audit events.</td></tr>';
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
    const payload = { mode: String(fd.get('mode')) };
    if (String(fd.get('botToken') || '').trim()) payload.botToken = String(fd.get('botToken')).trim();
    if (String(fd.get('webhookSecret') || '').trim()) payload.webhookSecret = String(fd.get('webhookSecret')).trim();
    try {
      const res = await saveTelegramConfig(payload);
      onToast?.(`Telegram adapter saved (mode: ${res.mode}).`);
      await refresh();
    } catch (e) { onToast?.(e.message, true); }
  });

  tgPollBtn.addEventListener('click', async () => {
    try {
      const res = await pollTelegramNow();
      onToast?.(res.message || `Telegram polled (${res.ingested || 0} new messages).`);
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
            <div><span class="eyebrow">Metric Drill-down</span><h2 id="drilldown-title"></h2></div>
            <button type="button" class="icon-button" id="drilldown-close" aria-label="Close">×</button>
          </header>
          <p id="drilldown-meta" class="muted-copy" style="margin:0 0 10px"></p>
          <div class="table-scroll" style="max-height:360px">
            <table><thead><tr><th>Reference / Code</th><th>Details</th><th>Location</th><th>Status</th></tr></thead><tbody id="drilldown-body"></tbody></table>
          </div>
        </form>
      `;
      document.body.appendChild(dialog);
      dialog.querySelector('#drilldown-close').addEventListener('click', () => dialog.close());
    }
    dialog.querySelector('#drilldown-title').textContent = `${title} (${data.total})`;
    dialog.querySelector('#drilldown-meta').textContent = `Showing exact contributing ${data.entityType.replace('_', ' ')} records from the live database.`;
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
      : '<tr><td colspan="4" class="muted-copy" style="text-align:center;padding:20px">No contributing records for this metric.</td></tr>';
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
