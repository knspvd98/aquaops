import { filterMenu } from './filter-menu.js';
import { formatRelativeTime, STATUS_LABELS } from './domain.js';
import { formatQuantity } from '../../server/lib/regional.mjs';
import { appConfig } from './config.js';
import { iconSvg } from './icons.js';
import { t, getLang } from './i18n.js';
import {
  createRequestFromCommThread,
  fetchCommAttachmentBlob,
  flushTelegramOutbox,
  getCommMessages,
  getCommThreads,
  getGisAddressContext,
  linkOutageToCommThread,
  markCommThreadRead,
  pollTelegramNow,
  retryCommProviderDelivery,
  sendCommMessage,
  updateCommThread
} from './data-store.js';

export const commCenterMarkup = `
  <div class="comm-shell" id="comm-shell">
    <aside class="panel comm-sidebar">
      <div class="comm-search-wrap">
        <input id="comm-search" type="search" data-i18n-placeholder="comm.searchPlaceholder" placeholder="Search resident, address, message…" data-i18n-aria-label="comm.searchLabel" aria-label="Search conversations" />
        ${filterMenu('comm-filter-menu', `
          <label><span data-i18n="comm.channelFilter">Channel</span><select id="comm-channel" data-i18n-aria-label="comm.channelFilter" aria-label="Channel">
            <option value="all" data-i18n="comm.allChannels">All channels</option>
            <option value="telegram">Telegram</option>
            <option value="mobile" data-i18n="comm.channel.mobile">Mobile</option>
            <option value="phone" data-i18n="comm.channel.phone">Phone</option>
            <option value="email" data-i18n="comm.channel.email">Email</option>
            <option value="external_crm" data-i18n="comm.channel.crm">External CRM</option>
            <option value="webhook" data-i18n="comm.channel.webhook">Webhook</option>
          </select></label>
          <label><span data-i18n="comm.statusFilter">Status</span><select id="comm-status-filter" data-i18n-aria-label="comm.statusFilter" aria-label="Status">
            <option value="all" data-i18n="comm.allStatuses">All statuses</option>
            <option value="open" data-i18n="comm.open">Open</option>
            <option value="pending" data-i18n="comm.pending">Pending</option>
            <option value="resolved" data-i18n="comm.resolved">Resolved</option>
            <option value="closed" data-i18n="comm.closed">Closed</option>
          </select></label>
        `)}
      </div>
      <div class="comm-thread-list" id="comm-thread-list"></div>
      <details class="comm-provider-controls" id="comm-connection"><summary data-i18n="staff.providerControls">Telegram connection</summary>
        <div style="min-width:0">
          <div class="comm-tg-pill" id="comm-tg-status">Telegram: …</div>
          <div class="comm-tg-health" id="comm-tg-health"></div>
        </div>
        <div class="inline-actions" style="flex-shrink:0">
          <button type="button" class="button button--secondary button--sm" id="comm-tg-sync" data-i18n="comm.syncTelegram">Sync Telegram</button>
          <button type="button" class="button button--ghost button--sm" id="comm-tg-flush" hidden data-i18n="comm.flushOutbox">Retry outbox</button>
        </div>
      </details>

    </aside>

    <section class="panel comm-main">
      <header class="comm-main__head">
        <div style="min-width:0">
          <h3 id="comm-head-title" data-i18n="comm.noThread">Select a conversation</h3>
          <p id="comm-head-sub"></p>
          <div class="comm-channel-label" id="comm-head-channel"></div>
        </div>
        <div class="inline-actions" id="comm-head-actions" hidden>
          <button type="button" class="button button--secondary button--sm comm-context-toggle" id="comm-context-toggle" aria-controls="comm-context" aria-expanded="false" data-i18n="comm.contextTitle">Address and links</button>
          <button type="button" class="button button--ghost button--sm" id="comm-toggle-resolve"></button>
          <button type="button" class="button button--ghost button--sm" id="comm-toggle-block"></button>
        </div>
      </header>
      <div class="comm-messages" id="comm-messages" aria-live="polite">
        <div class="chat-placeholder"><strong data-i18n="comm.noThread">Select a conversation thread to inspect resident context and respond.</strong></div>
      </div>
      <form class="comm-composer" id="comm-composer" hidden>
        <div class="comm-composer__mode" role="group" data-i18n-aria-label="comm.visibility" aria-label="Message visibility">
          <label><input type="radio" name="visibility" value="external" checked /><span data-i18n="comm.externalReply">External reply (resident)</span></label>
          <label><input type="radio" name="visibility" value="internal" /><span data-i18n="comm.internalNote">Internal note (staff only)</span></label>
        </div>
        <div class="comm-composer__row">
          <textarea name="body" rows="2" maxlength="2000" data-i18n-placeholder="comm.composerPlaceholder" placeholder="Write reply or internal dispatcher note…" aria-label="Message" data-i18n-aria-label="comm.message" required></textarea>
          <button type="submit" class="button button--primary" data-i18n="comm.send">Send</button>
        </div>
      </form>
    </section>

    <aside class="panel comm-context" id="comm-context">
      <div class="comm-context__head">
        <h4 data-i18n="comm.contextTitle">Address and links</h4>
        <span class="mono" id="comm-ctx-district"></span>
      </div>
      <div id="comm-ctx-body" class="comm-context__body">
        <p class="muted-copy" data-i18n="comm.contextEmpty">Select a thread to check active outages, recent complaints, and dispatch actions.</p>
      </div>
    </aside>
  </div>
`;

function esc(str) {
  const s = document.createElement('span');
  s.textContent = String(str ?? '');
  return s.innerHTML.replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function channelIdentity(thread, ru) {
  switch (thread.externalProvider || thread.channel) {
    case 'telegram': return ['telegram', 'Telegram'];
    case 'mobile': return ['mobile', ru ? 'Приложение жителя' : 'Resident app'];
    case 'phone': return ['phone', ru ? 'Телефон' : 'Phone'];
    case 'email': return ['mail', ru ? 'Эл. почта' : 'Email'];
    case 'external_crm': return ['link', ru ? 'Внешняя CRM' : 'External CRM'];
    case 'webhook': return ['link', ru ? 'Внешняя система' : 'External system'];
    case 'work_order': return ['workOrders', ru ? 'Наряд' : 'Work order'];
    case 'incident': return ['incidents', ru ? 'Инцидент' : 'Incident'];
    default: return ['messages', ru ? 'Служебный чат' : 'Staff conversation'];
  }
}

function formatTime(iso) {
  if (!iso) return getLang() === 'ru' ? 'уточняется' : 'to be confirmed';
  return new Intl.DateTimeFormat(getLang(), {
    timeZone: appConfig.timezone, dateStyle: 'medium', timeStyle: 'short'
  }).format(new Date(iso));
}

function deliveryLabel(msg, thread) {
  if (msg.visibility === 'internal') return '';
  const phase = msg.deliveryPhase || msg.deliveryStatus || '';
  const ru = getLang() === 'ru';
  const map = ru
    ? {
        received: '',
        queued: 'в очереди отправки',
        sending: 'отправляется…',
        retry_scheduled: `повтор (попытка ${msg.attemptCount || 1})`,
        sent_at_least_once: thread?.channel === 'telegram' ? 'принято Telegram' : 'принято внешней системой',
        sent: 'отправлено',
        delivered: 'доставлено',
        delivered_in_app: 'доставлено в приложение жителя',
        demo_simulated: 'демо-доставка',
        local_only: 'сохранено локально (бот не подключён)',
        logged_manual: 'зафиксировано в журнале',
        internal_only: '',
        failed: 'ошибка доставки'
      }
    : {
        received: '',
        queued: 'queued for delivery',
        sending: 'sending…',
        retry_scheduled: `retry scheduled (attempt ${msg.attemptCount || 1})`,
        sent_at_least_once: thread?.channel === 'telegram' ? 'accepted by Telegram' : 'accepted by provider',
        sent: 'sent',
        delivered: 'delivered',
        delivered_in_app: 'delivered to resident app',
        demo_simulated: 'demo simulated',
        local_only: 'queued locally (bot not connected)',
        logged_manual: 'logged by dispatcher',
        internal_only: '',
        failed: 'delivery failed'
      };
  return map[phase] ?? '';
}

export function mountCommCenter(section, { onToast, onOpenWorkOrder, onOpenIncident, onOpenOutage, onRefreshWorkspace }) {
  const listEl = section.querySelector('#comm-thread-list');
  const msgsEl = section.querySelector('#comm-messages');
  const tgStatusEl = section.querySelector('#comm-tg-status');
  const tgHealthEl = section.querySelector('#comm-tg-health');
  const tgSyncBtn = section.querySelector('#comm-tg-sync');
  const tgFlushBtn = section.querySelector('#comm-tg-flush');
  const searchEl = section.querySelector('#comm-search');
  const composer = section.querySelector('#comm-composer');
  const headChannel = section.querySelector('#comm-head-channel');
  const statusFilter = section.querySelector('#comm-status-filter');
  const channelFilter = section.querySelector('#comm-channel');
  const contextToggle = section.querySelector('#comm-context-toggle');
  const shell = section.querySelector('#comm-shell');
  const headTitle = section.querySelector('#comm-head-title');
  const headSub = section.querySelector('#comm-head-sub');
  const headActions = section.querySelector('#comm-head-actions');
  const resolveBtn = section.querySelector('#comm-toggle-resolve');
  const blockBtn = section.querySelector('#comm-toggle-block');
  const ctxBody = section.querySelector('#comm-ctx-body');
  const ctxDistrict = section.querySelector('#comm-ctx-district');

  let listRun = 0;
  let selectionRun = 0;
  let searchTimer;
  const messageDrafts = new Map();
  const bodyInput = composer.elements.body;
  const sendButton = composer.querySelector('[type=submit]');
  let draftVisibility = 'external';

  function paintComposer() {
    const internal = draftVisibility === 'internal';
    composer.classList.toggle('is-internal', internal);
    sendButton.dataset.i18n = internal ? 'comm.saveNote' : 'comm.sendReply';
    sendButton.textContent = t(sendButton.dataset.i18n);
    bodyInput.dataset.i18nPlaceholder = internal ? 'comm.notePlaceholder' : 'comm.replyPlaceholder';
    bodyInput.placeholder = t(bodyInput.dataset.i18nPlaceholder);
  }

  let threads = [];
  let telegramInfo = null;
  let selectedId = '';
  let activeMessages = [];
  const blobUrls = [];

  function saveComposerDraft() {
    if (!selectedId) return;
    const draft = messageDrafts.get(selectedId) || {};
    draft[draftVisibility] = bodyInput.value;
    draft.visibility = draftVisibility;
    messageDrafts.set(selectedId, draft);
  }

  function loadComposerDraft(threadId, visibility) {
    const draft = messageDrafts.get(threadId);
    draftVisibility = visibility || draft?.visibility || 'external';
    composer.elements.visibility.value = draftVisibility;
    bodyInput.value = draft?.[draftVisibility] || '';
    paintComposer();
  }

  function clearBlobUrls() {
    while (blobUrls.length) URL.revokeObjectURL(blobUrls.pop());
  }

  async function loadThreads() {
    const run = ++listRun;
    try {
      const payload = await getCommThreads({
        channel: channelFilter.value, status: statusFilter.value, q: searchEl.value.trim()
      });
      if (run !== listRun) return;
      threads = payload.threads || [];
      telegramInfo = payload.telegram || null;
      renderTelegramBadge();
      const nextId = threads.some((thr) => thr.id === selectedId) ? selectedId : threads[0]?.id || '';
      await selectThread(nextId);
    } catch (err) {
      if (run !== listRun) return;
      onToast?.(err.message || t('comm.loadError', 'Could not load communication threads.'), true);
    }
  }

  function renderTelegramBadge() {
    if (!telegramInfo) return;
    const ru = getLang() === 'ru';
    const mode = telegramInfo.mode || 'disabled';
    const health = telegramInfo.channelHealth || telegramInfo.status || mode;
    const labels = ru
      ? {
          connected: `Telegram: @${telegramInfo.botUsername || 'bot'} (${mode === 'polling' ? 'опрос активен' : 'webhook активен'})`,
          degraded: `Telegram: сбой (${telegramInfo.lastError || 'проверьте сеть'})`,
          demo: `Telegram: Демо (@${telegramInfo.botUsername || 'bot'})`,
          disconnected: 'Telegram: отключён (нет токена)',
          disabled: 'Telegram: выключен'
        }
      : {
          connected: `Telegram: @${telegramInfo.botUsername || 'bot'} (${mode === 'polling' ? 'polling live' : 'webhook live'})`,
          degraded: `Telegram: degraded (${telegramInfo.lastError || 'check network'})`,
          demo: `Telegram: Demo (@${telegramInfo.botUsername || 'bot'})`,
          disconnected: 'Telegram: disconnected (no token)',
          disabled: 'Telegram: disabled'
        };
    tgStatusEl.textContent = labels[health] || `Telegram: ${mode}`;
    tgStatusEl.dataset.state = health;

    const parts = [];
    if (telegramInfo.tokenEncrypted) parts.push(ru ? 'Токен зашифрован' : 'Token encrypted');
    if (telegramInfo.pendingOutbound > 0) parts.push(ru ? `В очереди: ${telegramInfo.pendingOutbound}` : `Queued: ${telegramInfo.pendingOutbound}`);
    if (telegramInfo.retryingOutbound > 0) parts.push(ru ? `Повтор: ${telegramInfo.retryingOutbound}` : `Retrying: ${telegramInfo.retryingOutbound}`);
    if (telegramInfo.failedOutbound > 0) parts.push(ru ? `Ошибки: ${telegramInfo.failedOutbound}` : `Failed: ${telegramInfo.failedOutbound}`);
    tgHealthEl.textContent = parts.join(' · ');
    if (health === 'degraded' || telegramInfo.retryingOutbound > 0 || telegramInfo.failedOutbound > 0) section.querySelector('#comm-connection').open = true;

    tgSyncBtn.hidden = mode === 'webhook';
    tgFlushBtn.hidden = !(telegramInfo.pendingOutbound > 0 || telegramInfo.retryingOutbound > 0);
  }

  function renderThreadList() {
    const ru = getLang() === 'ru';
    if (!threads.length) {
      listEl.innerHTML = `<div class="empty-state" style="display:block;padding:24px 12px"><strong>${esc(ru ? 'Диалоги не найдены' : 'No threads found')}</strong><p>${esc(ru ? 'Входящие обращения из Telegram, мобильного приложения и по телефону появятся здесь.' : 'Incoming Telegram, mobile app, and phone conversations appear here.')}</p></div>`;
      return;
    }
    listEl.innerHTML = threads.map((thr) => {
      const [icon, channel] = channelIdentity(thr, ru);
      const unread = thr.unreadCount > 0;
      return `
        <button type="button" class="comm-thread-item ${thr.id === selectedId ? 'is-selected' : ''} ${unread ? 'has-unread' : ''}"
          data-thread-id="${esc(thr.id)}" aria-pressed="${thr.id === selectedId}">
          <span class="comm-thread-item__name">
            <strong>${esc(thr.participantName)}</strong>
            <time datetime="${esc(thr.lastMessageAt)}">${esc(formatRelativeTime(thr.lastMessageAt, Date.now(), getLang()))}</time>
          </span>
          <span class="comm-thread-item__preview">${esc(thr.lastMessagePreview || '')}</span>
          <span class="comm-thread-item__metadata">
            <span class="comm-channel-label">${iconSvg(icon, 14)}${esc(channel)}${thr.participantAddress ? ` <span>· ${esc(thr.participantAddress)}</span>` : ''}</span>
            ${unread ? `<span class="comm-unread" title="${esc(t('comm.unread'))}">${thr.unreadCount}</span>` : ''}
          </span>
        </button>
      `;
    }).join('');
    listEl.querySelectorAll('[data-thread-id]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.threadId;
        await selectThread(id);
        const thread = threads.find((item) => item.id === id);
        if (!thread?.unreadCount || selectedId !== id) return;
        try {
          await markCommThreadRead(id);
          thread.unreadCount = 0;
          renderThreadList();
          if (selectedId === id && document.activeElement === document.body) {
            listEl.querySelector('.comm-thread-item.is-selected')?.focus({ preventScroll: true });
          }
        } catch (error) {
          onToast?.(error.message, true);
        }
      });
    });
  }

  async function selectThread(id) {
    const run = ++selectionRun;
    const ru = getLang() === 'ru';
    if (selectedId !== id) {
      saveComposerDraft();
      loadComposerDraft(id);
      msgsEl.replaceChildren();
      ctxBody.replaceChildren();
    }
    selectedId = id;
    renderThreadList();
    const thr = threads.find((item) => item.id === id);
    if (!thr) {
      headTitle.textContent = t('comm.noThread');
      headSub.textContent = '';
      headChannel.replaceChildren();
      headActions.hidden = true;
      composer.hidden = true;
      ctxDistrict.textContent = '';
      return;
    }
    const [icon, channel] = channelIdentity(thr, ru);
    headChannel.innerHTML = iconSvg(icon, 14) + esc(channel) + ' · ' +
      esc(t('comm.' + thr.status)) + (thr.blocked ? ' · ' + esc(t('comm.blocked')) : '');
    headTitle.textContent = thr.participantName;
    headSub.textContent = [thr.participantAddress, thr.participantPhone].filter(Boolean).join(' · ') || (ru ? 'Телефон и адрес не указаны' : 'No phone/address recorded');
    headActions.hidden = false;
    resolveBtn.textContent = thr.status === 'resolved'
      ? (ru ? 'Открыть вновь' : 'Reopen')
      : (ru ? 'Завершить' : 'Resolve');
    blockBtn.textContent = thr.blocked
      ? (ru ? 'Разблокировать' : 'Unblock')
      : (ru ? 'Заблокировать' : 'Block');
    composer.hidden = false;

    try {
      const messages = await getCommMessages(id);
      if (run !== selectionRun) return;
      activeMessages = messages;
      renderMessages();
      await loadThreadContext(thr);
    } catch (err) {
      onToast?.(err.message, true);
    }
  }

  function renderMessages() {
    const ru = getLang() === 'ru';
    const thread = threads.find((item) => item.id === selectedId);
    const provider = thread?.externalProvider;
    clearBlobUrls();
    if (!activeMessages.length) {
      msgsEl.innerHTML = `<div class="chat-placeholder"><strong>${esc(ru ? 'Сообщений пока нет' : 'No messages yet')}</strong></div>`;
      return;
    }
    msgsEl.innerHTML = activeMessages.map((m) => `
      <div class="comm-bubble comm-bubble--${esc(m.senderType)} ${m.visibility === 'internal' ? 'comm-bubble--internal' : ''}">
        <div class="comm-bubble__meta">
          <strong>${esc(m.senderName)}</strong>
          ${m.visibility === 'internal' ? `<span class="comm-confidential">${iconSvg('admin', 13)}${esc(t('comm.noteShort'))}</span>` : ''}
          <time datetime="${esc(m.createdAt)}" title="${esc(formatTime(m.createdAt))}">${esc(formatRelativeTime(m.createdAt, Date.now(), getLang()))}</time>
        </div>
        <div class="comm-bubble__body">${esc(m.body)}</div>
        ${(m.attachments || []).length ? `
          <div class="comm-attachments">
            ${m.attachments.map((a) => a.id && a.downloadStatus === 'ready'
              ? `<button type="button" class="text-button comm-att-btn" data-att-id="${esc(a.id)}" data-att-mime="${esc(a.mimeType || '')}" data-att-name="${esc(a.fileName || 'file')}">📎 ${esc(a.fileName || 'Attachment')} (${Math.max(1, Math.round((a.byteSize || 0) / 1024))} KB)</button>`
              : `<span>${esc(a.fileName || t('comm.attachment'))} · ${esc(t('comm.attachmentWaiting'))}</span>`).join('')}
          </div>
        ` : ''}
        <div class="comm-bubble__delivery">${esc(deliveryLabel(m, thread))}${m.deliveryError ? ` · ${esc(m.deliveryError)}` : ''}
          ${provider && m.deliveryStatus === 'failed' ? ` <button type="button" class="text-button" data-delivery-retry="${esc(m.id)}">${esc(t('provider.retry', 'Retry delivery'))}</button>` : ''}
        </div>
      </div>
    `).join('');

    msgsEl.querySelectorAll('[data-delivery-retry]').forEach((button) => {
      button.onclick = async () => {
        button.disabled = true;
        try {
          await retryCommProviderDelivery(provider, button.dataset.deliveryRetry);
          await selectThread(selectedId);
        } catch (error) {
          button.disabled = false;
          onToast?.(error.message, true);
        }
      };
    });

    msgsEl.querySelectorAll('.comm-att-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          const blob = await fetchCommAttachmentBlob(btn.dataset.attId);
          const url = URL.createObjectURL(blob);
          blobUrls.push(url);
          if ((btn.dataset.attMime || '').startsWith('image/')) {
            const img = document.createElement('img');
            img.src = url;
            img.alt = btn.dataset.attName || 'Attachment';
            img.style.cssText = 'max-width:100%;max-height:240px;border-radius:8px;margin-top:6px;display:block;border:1px solid var(--border)';
            btn.replaceWith(img);
          } else {
            const a = document.createElement('a');
            a.href = url;
            a.download = btn.dataset.attName || 'attachment';
            a.click();
          }
        } catch (err) {
          onToast?.(err.message, true);
        }
      });
    });

    msgsEl.scrollTop = msgsEl.scrollHeight;
  }

  async function loadThreadContext(thr) {
    const ru = getLang() === 'ru';
    ctxDistrict.textContent = '';
    let ctx = null;
    if (thr.participantAddress) {
      ctx = await getGisAddressContext({ address: thr.participantAddress }).catch(() => null);
    }
    if (selectedId !== thr.id) return;
    if (ctx?.district) ctxDistrict.textContent = ctx.district;
    const activeOutages = ctx?.activeOutages || [];
    const bestOutage = activeOutages[0] || null;

    ctxBody.innerHTML = `
      <div class="comm-ctx-card">
        <label class="field">
          <span>${esc(ru ? 'Проверенный адрес' : 'Verified Address')}</span>
          <input id="comm-ctx-addr" value="${esc(thr.participantAddress || '')}" placeholder="${esc(ru ? 'Улица, дом' : 'Street & building number')}" />
        </label>
        <div class="comm-ctx-actions">
          <button type="button" class="button button--primary button--sm" id="comm-act-create-wo">${esc(t('comm.createRequest', 'Create Request'))}</button>
          ${bestOutage ? `<button type="button" class="button button--secondary button--sm" id="comm-act-link-outage">${esc(t('comm.linkOutage', 'Link to Outage & Send ETA'))}</button>` : ''}
        </div>
      </div>
      ${ctx?.restoredOutages?.length && !ctx?.currentlyWithoutWater ? `
        <div class="comm-ctx-section" style="border-left:3px solid var(--success);padding-left:10px">
          <strong>${esc(ru ? 'Водоснабжение дома восстановлено' : 'Building Service Restored')}</strong>
          <p class="muted-copy">${esc(ru ? 'Этот дом уже подключён обратно, хотя по соседним домам работы продолжаются.' : 'This specific building has already been restored even though the parent outage remains active.')}</p>
        </div>
      ` : ''}
      ${ctx?.activeOutages?.length ? `
        <div class="comm-ctx-alert">
          <strong>${esc(ru ? 'Активное отключение по адресу' : 'Active Outage at Address')}</strong>
          ${ctx.activeOutages.map((o) => `<div><b>${esc(o.title)}</b><br/><small>ETA: ${esc(o.estimatedRestoreAt ? formatTime(o.estimatedRestoreAt) : (ru ? 'Уточняется' : 'TBD'))}</small>${o.waterTankerSchedule ? `<br/><small>${esc(ru ? 'Подвоз воды' : 'Water tanker')}: ${esc(o.waterTankerSchedule)}</small>` : ''}</div>`).join('')}
        </div>
      ` : `<div class="comm-ctx-section"><strong>${esc(ru ? 'Проверка отключений' : 'Outage Check')}</strong><p class="muted-copy">${esc(ru ? 'Прямых активных отключений по этому дому не найдено.' : 'No active outage directly matched this building.')}</p></div>`}
      ${thr.linkedWorkOrder ? `
        <div class="comm-ctx-section">
          <strong>${esc(ru ? 'Связанный наряд' : 'Linked Work Order')}</strong>
          <button type="button" class="text-button" id="comm-open-linked-wo">${esc(thr.linkedWorkOrder.reference)} · ${esc(t('status.' + thr.linkedWorkOrder.status, STATUS_LABELS[thr.linkedWorkOrder.status]))}</button>
        </div>
      ` : ''}
      ${thr.linkedIncident ? `<div class="comm-ctx-section"><strong>${esc(t('comm.linkedIncident'))}</strong>
        <button type="button" class="text-button" id="comm-open-linked-incident">${esc(thr.linkedIncident.reference)}</button></div>` : ''}
      ${thr.linkedOutage ? `<div class="comm-ctx-section"><strong>${esc(t('comm.linkedOutage'))}</strong>
        <button type="button" class="text-button" id="comm-open-linked-outage">${esc(thr.linkedOutage.title)}</button></div>` : ''}
      ${ctx?.activeWorkOrders?.length ? `
        <div class="comm-ctx-section">
          <strong>${esc(ru ? `Активные наряды по дому (${ctx.activeWorkOrders.length})` : `Active Work at Building (${ctx.activeWorkOrders.length})`)}</strong>
          <ul>${ctx.activeWorkOrders.slice(0, 4).map((w) => `<li><button type="button" class="text-button" data-comm-case="${esc(w.id)}">${esc(w.reference)}</button> · ${esc(w.category)}</li>`).join('')}</ul>
        </div>
      ` : ''}
      ${ctx?.nearbyAssets?.length ? `
        <div class="comm-ctx-section">
          <strong>${esc(ru ? 'Ближайшие объекты сети' : 'Nearby Network Assets')}</strong>
          <ul>${ctx.nearbyAssets.slice(0, 4).map((a) => `<li><span class="mono">${esc(a.code)}</span> ${esc(a.name)}${a.distanceMeters ? ` (${esc(formatQuantity(a.distanceMeters, 'distance', appConfig.measurementSystem, getLang()))})` : ''}</li>`).join('')}</ul>
        </div>
      ` : ''}
    `;

    ctxBody.querySelector('#comm-open-linked-wo')?.addEventListener('click', () => {
      if (thr.linkedWorkOrder?.id) onOpenWorkOrder?.(thr.linkedWorkOrder.id);
    });

    ctxBody.querySelector('#comm-open-linked-incident')?.addEventListener('click', () => onOpenIncident?.(thr.linkedIncident.id));
    ctxBody.querySelector('#comm-open-linked-outage')?.addEventListener('click', () => onOpenOutage?.(thr.linkedOutage.id));
    ctxBody.querySelectorAll('[data-comm-case]').forEach((button) => {
      button.addEventListener('click', () => onOpenWorkOrder?.(button.dataset.commCase));
    });

    ctxBody.querySelector('#comm-act-create-wo')?.addEventListener('click', async () => {
      const address = ctxBody.querySelector('#comm-ctx-addr')?.value.trim() || thr.participantAddress;
      if (address.length < 3) return onToast?.(ru ? 'Укажите адрес перед созданием заявки.' : 'Enter an address before creating a request.', true);
      try {
        const res = await createRequestFromCommThread(thr.id, {
          address,
          category: 'Leak',
          serviceDomain: /канализ|люк|засор|sewer/i.test(thr.lastMessagePreview || '') ? 'sewer' : 'water_supply',
          priority: 'high'
        });
        onToast?.(ru ? `Создан наряд ${res.reference} из канала ${thr.channel}.` : `Created work order ${res.reference} from ${thr.channel} conversation.`);
        await onRefreshWorkspace?.();
        await loadThreads();
      } catch (err) {
        onToast?.(err.message, true);
      }
    });

    ctxBody.querySelector('#comm-act-link-outage')?.addEventListener('click', async () => {
      if (!bestOutage) return;
      const eta = formatTime(bestOutage.estimatedRestoreAt);
      const address = thr.participantAddress || bestOutage.address;
      const replyBody = ru
        ? `Ваш адрес (${address}) относится к отключению «${bestOutage.title}». Ориентировочное восстановление: ${eta}.${bestOutage.waterTankerSchedule ? ` Подвоз воды: ${bestOutage.waterTankerSchedule}.` : ''}`
        : `Your address (${address}) is affected by the ${bestOutage.title} outage. Estimated restoration: ${eta}.${bestOutage.waterTankerSchedule ? ` Water tanker: ${bestOutage.waterTankerSchedule}.` : ''}`;
      try {
        await linkOutageToCommThread(thr.id, { outageId: bestOutage.id, replyBody });
        onToast?.(ru ? 'Обращение привязано к отключению, ответ с ETA поставлен на отправку.' : 'Enquiry linked to outage and ETA reply dispatched.');
        await onRefreshWorkspace?.();
        await loadThreads();
      } catch (err) {
        onToast?.(err.message, true);
      }
    });
  }

  channelFilter.addEventListener('change', loadThreads);
  statusFilter.addEventListener('change', loadThreads);
  searchEl.addEventListener('input', () => {
    clearTimeout(searchTimer);
    listRun += 1;
    searchTimer = setTimeout(loadThreads, 160);
  });
  composer.addEventListener('change', (event) => {
    if (event.target.name !== 'visibility' || event.target.value === draftVisibility) return;
    saveComposerDraft();
    loadComposerDraft(selectedId, event.target.value);
  });
  contextToggle.addEventListener('click', () => {
    const open = shell.classList.toggle('is-context-open');
    contextToggle.setAttribute('aria-expanded', String(open));
  });
  paintComposer();

  tgSyncBtn.addEventListener('click', async () => {
    try {
      const res = await pollTelegramNow();
      onToast?.(res.message || `Telegram synced (${res.inbound?.ingested ?? res.ingested ?? 0} inbound, ${res.outbound?.dispatched ?? 0} sent).`);
      await loadThreads();
    } catch (err) {
      onToast?.(err.message || 'Telegram sync unavailable.', true);
    }
  });

  tgFlushBtn.addEventListener('click', async () => {
    try {
      const res = await flushTelegramOutbox();
      onToast?.(`Outbox flush: ${res.outbound?.dispatched || 0} sent, ${res.outbound?.retrying || 0} retrying, ${res.outbound?.failed || 0} failed.`);
      await loadThreads();
    } catch (err) {
      onToast?.(err.message, true);
    }
  });

  resolveBtn.addEventListener('click', async () => {
    const thr = threads.find((i) => i.id === selectedId);
    if (!thr) return;
    await updateCommThread(thr.id, { status: thr.status === 'resolved' ? 'open' : 'resolved' });
    await loadThreads();
  });

  blockBtn.addEventListener('click', async () => {
    const thr = threads.find((i) => i.id === selectedId);
    if (!thr) return;
    await updateCommThread(thr.id, { blocked: !thr.blocked });
    await loadThreads();
  });

  composer.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!selectedId || sendButton.disabled) return;
    const originalBody = bodyInput.value;
    const body = originalBody.trim();
    if (!body) return;
    const sentFrom = selectedId;
    const visibility = draftVisibility;
    sendButton.disabled = true;
    try {
      await sendCommMessage(sentFrom, { body, visibility });
      const draft = messageDrafts.get(sentFrom);
      if (draft?.[visibility] === originalBody) draft[visibility] = '';
      if (selectedId === sentFrom && draftVisibility === visibility && bodyInput.value === originalBody) {
        bodyInput.value = '';
      }
      await loadThreads();
    } catch (err) {
      onToast?.(err.message, true);
    } finally {
      sendButton.disabled = false;
    }
  });

  return { refresh: loadThreads };
}
