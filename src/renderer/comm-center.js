import { formatRelativeTime } from './domain.js';
import { t, getLang } from './i18n.js';
import {
  createRequestFromCommThread,
  fetchCommAttachmentBlob,
  flushTelegramOutbox,
  getCommMessages,
  getCommThreads,
  getGisAddressContext,
  linkOutageToCommThread,
  pollTelegramNow,
  retryCommProviderDelivery,
  sendCommMessage,
  updateCommThread
} from './data-store.js';

export const commCenterMarkup = `
  <div class="comm-shell" id="comm-shell">
    <aside class="panel comm-sidebar">
      <div class="comm-sidebar__top">
        <div style="min-width:0">
          <h3 data-i18n="nav.messages">Comm center</h3>
          <div class="comm-tg-pill" id="comm-tg-status">Telegram: …</div>
          <div class="comm-tg-health" id="comm-tg-health"></div>
        </div>
        <div class="inline-actions" style="flex-shrink:0">
          <button type="button" class="button button--secondary button--sm" id="comm-tg-sync" data-i18n="comm.syncTelegram">Sync Telegram</button>
          <button type="button" class="button button--ghost button--sm" id="comm-tg-flush" hidden data-i18n="comm.flushOutbox">Retry outbox</button>
        </div>
      </div>
      <div class="comm-channel-tabs" role="tablist" aria-label="Channel filter">
        <button type="button" class="is-active" data-comm-channel="all" data-i18n="comm.channel.all">All</button>
        <button type="button" data-comm-channel="telegram">Telegram</button>
        <button type="button" data-comm-channel="mobile" data-i18n="comm.channel.mobile">Mobile</button>
        <button type="button" data-comm-channel="phone" data-i18n="comm.channel.phone">Phone</button>
      </div>
      <div class="comm-search-wrap">
        <input id="comm-search" type="search" data-i18n-placeholder="comm.searchPlaceholder" placeholder="Search resident, address, message…" aria-label="Search conversations" />
      </div>
      <div class="comm-thread-list" id="comm-thread-list"></div>
    </aside>

    <section class="panel comm-main">
      <header class="comm-main__head">
        <div style="min-width:0">
          <div class="comm-main__badges" id="comm-head-badges"></div>
          <h3 id="comm-head-title" data-i18n="comm.noThread">Select a conversation</h3>
          <p id="comm-head-sub"></p>
        </div>
        <div class="inline-actions" id="comm-head-actions" hidden>
          <button type="button" class="button button--ghost button--sm" id="comm-toggle-resolve"></button>
          <button type="button" class="button button--ghost button--sm" id="comm-toggle-block"></button>
        </div>
      </header>
      <div class="comm-messages" id="comm-messages">
        <div class="chat-placeholder"><strong data-i18n="comm.noThread">Select a conversation thread to inspect resident context and respond.</strong></div>
      </div>
      <form class="comm-composer" id="comm-composer" hidden>
        <div class="comm-composer__mode">
          <label><input type="radio" name="visibility" value="external" checked /><span data-i18n="comm.externalReply">External reply (resident)</span></label>
          <label><input type="radio" name="visibility" value="internal" /><span data-i18n="comm.internalNote">Internal note (staff only)</span></label>
        </div>
        <div class="comm-composer__row">
          <textarea name="body" rows="2" maxlength="2000" data-i18n-placeholder="comm.composerPlaceholder" placeholder="Write reply or internal dispatcher note…" required></textarea>
          <button type="submit" class="button button--primary" data-i18n="comm.send">Send</button>
        </div>
      </form>
    </section>

    <aside class="panel comm-context" id="comm-context">
      <div class="comm-context__head">
        <h4 data-i18n="comm.contextTitle">360° Operational Context</h4>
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

function deliveryLabel(msg) {
  const phase = msg.deliveryPhase || msg.deliveryStatus || '';
  const ru = getLang() === 'ru';
  const map = ru
    ? {
        received: 'получено',
        queued: 'в очереди отправки',
        sending: 'отправляется…',
        retry_scheduled: `повтор (попытка ${msg.attemptCount || 1})`,
        sent_at_least_once: 'отправлено в Telegram (at-least-once)',
        sent: 'отправлено',
        delivered: 'доставлено',
        delivered_in_app: 'доставлено в приложение жителя',
        demo_simulated: 'демо-доставка',
        local_only: 'сохранено локально (бот не подключён)',
        logged_manual: 'зафиксировано в журнале',
        internal_only: 'только персонал',
        failed: 'ошибка доставки'
      }
    : {
        received: 'received',
        queued: 'queued for delivery',
        sending: 'sending…',
        retry_scheduled: `retry scheduled (attempt ${msg.attemptCount || 1})`,
        sent_at_least_once: 'sent via Telegram (at-least-once)',
        sent: 'sent',
        delivered: 'delivered',
        delivered_in_app: 'delivered to resident app',
        demo_simulated: 'demo simulated',
        local_only: 'queued locally (bot not connected)',
        logged_manual: 'logged by dispatcher',
        internal_only: 'staff internal',
        failed: 'delivery failed'
      };
  return map[phase] || phase;
}

export function mountCommCenter(section, { onToast, onOpenWorkOrder, onRefreshWorkspace }) {
  const listEl = section.querySelector('#comm-thread-list');
  const msgsEl = section.querySelector('#comm-messages');
  const tgStatusEl = section.querySelector('#comm-tg-status');
  const tgHealthEl = section.querySelector('#comm-tg-health');
  const tgSyncBtn = section.querySelector('#comm-tg-sync');
  const tgFlushBtn = section.querySelector('#comm-tg-flush');
  const searchEl = section.querySelector('#comm-search');
  const composer = section.querySelector('#comm-composer');
  const headBadges = section.querySelector('#comm-head-badges');
  const headTitle = section.querySelector('#comm-head-title');
  const headSub = section.querySelector('#comm-head-sub');
  const headActions = section.querySelector('#comm-head-actions');
  const resolveBtn = section.querySelector('#comm-toggle-resolve');
  const blockBtn = section.querySelector('#comm-toggle-block');
  const ctxBody = section.querySelector('#comm-ctx-body');
  const ctxDistrict = section.querySelector('#comm-ctx-district');

  let channel = 'all';
  let threads = [];
  let telegramInfo = null;
  let selectedId = '';
  let activeMessages = [];
  const blobUrls = [];

  function clearBlobUrls() {
    while (blobUrls.length) URL.revokeObjectURL(blobUrls.pop());
  }

  async function loadThreads() {
    try {
      const payload = await getCommThreads({ channel, q: searchEl.value.trim() });
      threads = payload.threads || [];
      telegramInfo = payload.telegram || null;
      renderTelegramBadge();
      if (!selectedId && threads.length) selectedId = threads[0].id;
      if (selectedId && !threads.some((thr) => thr.id === selectedId)) {
        selectedId = threads[0]?.id || '';
      }
      renderThreadList();
      if (selectedId) await selectThread(selectedId, false);
    } catch (err) {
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
          demo: `Telegram: Демо (@${telegramInfo.botUsername || 'rudny_ads_bot'})`,
          disconnected: 'Telegram: отключён (нет токена)',
          disabled: 'Telegram: выключен'
        }
      : {
          connected: `Telegram: @${telegramInfo.botUsername || 'bot'} (${mode === 'polling' ? 'polling live' : 'webhook live'})`,
          degraded: `Telegram: degraded (${telegramInfo.lastError || 'check network'})`,
          demo: `Telegram: Demo (@${telegramInfo.botUsername || 'rudny_ads_bot'})`,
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

    tgSyncBtn.hidden = mode === 'webhook';
    tgFlushBtn.hidden = !(telegramInfo.pendingOutbound > 0 || telegramInfo.retryingOutbound > 0);
  }

  function renderThreadList() {
    const ru = getLang() === 'ru';
    if (!threads.length) {
      listEl.innerHTML = `<div class="empty-state" style="display:block;padding:24px 12px"><strong>${esc(ru ? 'Диалоги не найдены' : 'No threads found')}</strong><p>${esc(ru ? 'Входящие обращения из Telegram, мобильного приложения и по телефону появятся здесь.' : 'Incoming Telegram, mobile app, and phone conversations appear here.')}</p></div>`;
      return;
    }
    listEl.innerHTML = threads.map((thr) => `
      <button type="button" class="comm-thread-item ${thr.id === selectedId ? 'is-selected' : ''} ${thr.unreadCount > 0 ? 'has-unread' : ''}" data-thread-id="${esc(thr.id)}">
        <div class="comm-thread-item__top">
          <span class="badge badge--channel-${esc(thr.channel)}">${esc(thr.channel.toUpperCase())}</span>
          <time>${esc(formatRelativeTime(thr.lastMessageAt, Date.now(), getLang()))}</time>
        </div>
        <div class="comm-thread-item__name">
          <strong>${esc(thr.participantName)}</strong>
          ${thr.unreadCount > 0 ? `<span class="comm-unread-pill">${thr.unreadCount}</span>` : ''}
        </div>
        <div class="comm-thread-item__addr">${esc(thr.participantAddress || (ru ? 'Адрес не указан' : 'No address linked'))}</div>
        <div class="comm-thread-item__preview">${esc(thr.lastMessagePreview || '')}</div>
        <div class="comm-thread-item__links">
          ${thr.linkedOutage ? `<span class="mini-tag mini-tag--danger">${esc(ru ? 'Привязан к отключению' : 'Outage linked')}</span>` : ''}
          ${thr.linkedWorkOrder ? `<span class="mini-tag mini-tag--info">${esc(thr.linkedWorkOrder.reference)}</span>` : ''}
          ${thr.supportThreadId ? `<span class="mini-tag">${esc(ru ? 'Чат приложения' : 'Resident App')}</span>` : ''}
          ${thr.blocked ? `<span class="mini-tag">${esc(ru ? 'Заблокирован' : 'Blocked')}</span>` : ''}
        </div>
      </button>
    `).join('');

    listEl.querySelectorAll('[data-thread-id]').forEach((btn) => {
      btn.addEventListener('click', () => selectThread(btn.dataset.threadId, true));
    });
  }

  async function selectThread(id, reloadList = false) {
    const ru = getLang() === 'ru';
    selectedId = id;
    if (reloadList) renderThreadList();
    const thr = threads.find((item) => item.id === id);
    if (!thr) return;
    headBadges.innerHTML = `
      <span class="badge badge--channel-${esc(thr.channel)}">${esc((thr.externalProvider || thr.channel).toUpperCase())}</span>
      <span class="badge">${esc(thr.status)}</span>
      ${thr.supportThreadId ? `<span class="badge">${esc(ru ? 'Мобильное приложение' : 'Mobile App Sync')}</span>` : ''}
      ${thr.blocked ? `<span class="badge badge--danger">${esc(ru ? 'Заблокирован' : 'Blocked')}</span>` : ''}
    `;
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
      activeMessages = await getCommMessages(id);
      renderMessages();
      await loadThreadContext(thr);
    } catch (err) {
      onToast?.(err.message, true);
    }
  }

  function renderMessages() {
    const ru = getLang() === 'ru';
    const provider = threads.find((thread) => thread.id === selectedId)?.externalProvider;
    clearBlobUrls();
    if (!activeMessages.length) {
      msgsEl.innerHTML = `<div class="chat-placeholder"><strong>${esc(ru ? 'Сообщений пока нет' : 'No messages yet')}</strong></div>`;
      return;
    }
    msgsEl.innerHTML = activeMessages.map((m) => `
      <div class="comm-bubble comm-bubble--${esc(m.senderType)} ${m.visibility === 'internal' ? 'comm-bubble--internal' : ''}">
        <div class="comm-bubble__meta">
          <strong>${esc(m.senderName)}</strong>
          ${m.visibility === 'internal' ? `<span class="mini-tag mini-tag--warn">${esc(ru ? 'ВНУТРЕННЯЯ ЗАМЕТКА' : 'INTERNAL NOTE')}</span>` : ''}
          <time>${esc(formatRelativeTime(m.createdAt, Date.now(), getLang()))}</time>
        </div>
        <div class="comm-bubble__body">${esc(m.body)}</div>
        ${(m.attachments || []).length ? `
          <div class="comm-attachments">
            ${m.attachments.map((a) => a.id && a.downloadStatus === 'ready'
              ? `<button type="button" class="text-button comm-att-btn" data-att-id="${esc(a.id)}" data-att-mime="${esc(a.mimeType || '')}" data-att-name="${esc(a.fileName || 'file')}">📎 ${esc(a.fileName || 'Attachment')} (${Math.max(1, Math.round((a.byteSize || 0) / 1024))} KB)</button>`
              : `<span class="mini-tag">📎 ${esc(a.fileName || a.type || 'Attachment')} (${esc(a.downloadStatus || 'pending')})</span>`).join('')}
          </div>
        ` : ''}
        <div class="comm-bubble__delivery">${esc(deliveryLabel(m))}${m.deliveryError ? ` · ${esc(m.deliveryError)}` : ''}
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
          ${ctx.activeOutages.map((o) => `<div><b>${esc(o.title)}</b><br/><small>ETA: ${esc(o.estimatedRestoreAt ? new Date(o.estimatedRestoreAt).toLocaleString(ru ? 'ru-RU' : 'en-US') : (ru ? 'Уточняется' : 'TBD'))}</small>${o.waterTankerSchedule ? `<br/><small>${esc(ru ? 'Подвоз воды' : 'Water tanker')}: ${esc(o.waterTankerSchedule)}</small>` : ''}</div>`).join('')}
        </div>
      ` : `<div class="comm-ctx-section"><strong>${esc(ru ? 'Проверка отключений' : 'Outage Check')}</strong><p class="muted-copy">${esc(ru ? 'Прямых активных отключений по этому дому не найдено.' : 'No active outage directly matched this building.')}</p></div>`}
      ${thr.linkedWorkOrder ? `
        <div class="comm-ctx-section">
          <strong>${esc(ru ? 'Связанный наряд' : 'Linked Work Order')}</strong>
          <button type="button" class="text-button" id="comm-open-linked-wo">${esc(thr.linkedWorkOrder.reference)} (${esc(thr.linkedWorkOrder.status)}) →</button>
        </div>
      ` : ''}
      ${ctx?.activeWorkOrders?.length ? `
        <div class="comm-ctx-section">
          <strong>${esc(ru ? `Активные наряды по дому (${ctx.activeWorkOrders.length})` : `Active Work at Building (${ctx.activeWorkOrders.length})`)}</strong>
          <ul>${ctx.activeWorkOrders.slice(0, 4).map((w) => `<li><span class="mono">${esc(w.reference)}</span> · ${esc(w.category)} (${esc(w.status)})</li>`).join('')}</ul>
        </div>
      ` : ''}
      ${ctx?.nearbyAssets?.length ? `
        <div class="comm-ctx-section">
          <strong>${esc(ru ? 'Ближайшие объекты сети' : 'Nearby Network Assets')}</strong>
          <ul>${ctx.nearbyAssets.slice(0, 4).map((a) => `<li><span class="mono">${esc(a.code)}</span> ${esc(a.name)}${a.distanceMeters ? ` (${a.distanceMeters}m)` : ''}</li>`).join('')}</ul>
        </div>
      ` : ''}
    `;

    ctxBody.querySelector('#comm-open-linked-wo')?.addEventListener('click', () => {
      if (thr.linkedWorkOrder?.id) onOpenWorkOrder?.(thr.linkedWorkOrder.id);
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
      const eta = bestOutage.estimatedRestoreAt ? new Date(bestOutage.estimatedRestoreAt).toLocaleString('ru-RU') : 'по завершении работ';
      const replyBody = `Ваш адрес (${thr.participantAddress || bestOutage.address}) относится к отключению «${bestOutage.title}». Ориентировочное восстановление: ${eta}.${bestOutage.waterTankerSchedule ? ` Подвоз воды: ${bestOutage.waterTankerSchedule}.` : ''}`;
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

  section.querySelectorAll('[data-comm-channel]').forEach((btn) => {
    btn.addEventListener('click', () => {
      channel = btn.dataset.commChannel;
      section.querySelectorAll('[data-comm-channel]').forEach((b) => b.classList.toggle('is-active', b === btn));
      loadThreads();
    });
  });

  searchEl.addEventListener('input', () => loadThreads());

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
    if (!selectedId) return;
    const fd = new FormData(composer);
    const body = String(fd.get('body') || '').trim();
    const visibility = fd.get('visibility') === 'internal' ? 'internal' : 'external';
    if (!body) return;
    try {
      await sendCommMessage(selectedId, { body, visibility });
      composer.querySelector('[name=body]').value = '';
      await selectThread(selectedId, true);
      await loadThreads();
    } catch (err) {
      onToast?.(err.message, true);
    }
  });

  return { refresh: loadThreads };
}
