import { formatRelativeTime } from './domain.js';
import { t, getLang } from './i18n.js';
import {
  createRequestFromCommThread,
  getCommMessages,
  getCommThreads,
  getGisAddressContext,
  linkOutageToCommThread,
  pollTelegramNow,
  sendCommMessage,
  updateCommThread
} from './data-store.js';

export const commCenterMarkup = `
  <div class="comm-shell" id="comm-shell">
    <aside class="panel comm-sidebar">
      <div class="comm-sidebar__top">
        <div>
          <h3 data-i18n="nav.messages">Comm center</h3>
          <div class="comm-tg-pill" id="comm-tg-status">Telegram: checking…</div>
        </div>
        <button type="button" class="button button--secondary button--sm" id="comm-tg-sync" data-i18n="comm.syncTelegram">Sync Telegram</button>
      </div>
      <div class="comm-channel-tabs" role="tablist" aria-label="Channel filter">
        <button type="button" class="is-active" data-comm-channel="all" data-i18n="comm.channel.all">All</button>
        <button type="button" data-comm-channel="telegram">Telegram</button>
        <button type="button" data-comm-channel="mobile" data-i18n="comm.channel.mobile">Mobile</button>
        <button type="button" data-comm-channel="phone" data-i18n="comm.channel.phone">Phone</button>
      </div>
      <div class="comm-search-wrap">
        <input id="comm-search" type="search" placeholder="Search resident, address, message…" aria-label="Search conversations" />
      </div>
      <div class="comm-thread-list" id="comm-thread-list"></div>
    </aside>

    <section class="panel comm-main">
      <header class="comm-main__head">
        <div>
          <div class="comm-main__badges" id="comm-head-badges"></div>
          <h3 id="comm-head-title" data-i18n="comm.noThread">Select a conversation</h3>
          <p id="comm-head-sub"></p>
        </div>
        <div class="inline-actions" id="comm-head-actions" hidden>
          <button type="button" class="button button--ghost button--sm" id="comm-toggle-resolve">Resolve</button>
          <button type="button" class="button button--ghost button--sm" id="comm-toggle-block">Block</button>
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
          <textarea name="body" rows="2" maxlength="2000" placeholder="Write reply or internal dispatcher note…" required></textarea>
          <button type="submit" class="button button--primary" data-i18n="comm.send">Send</button>
        </div>
      </form>
    </section>

    <aside class="panel comm-context" id="comm-context">
      <div class="comm-context__head">
        <h4>360° Operational Context</h4>
        <span class="mono" id="comm-ctx-district"></span>
      </div>
      <div id="comm-ctx-body" class="comm-context__body">
        <p class="muted-copy">Select a thread to check Rudny active outages, recent complaints, and dispatch actions.</p>
      </div>
    </aside>
  </div>
`;

function esc(str) {
  const s = document.createElement('span');
  s.textContent = String(str ?? '');
  return s.innerHTML;
}

export function mountCommCenter(section, { onToast, onOpenWorkOrder, onRefreshWorkspace, getOutages }) {
  const listEl = section.querySelector('#comm-thread-list');
  const msgsEl = section.querySelector('#comm-messages');
  const tgStatusEl = section.querySelector('#comm-tg-status');
  const tgSyncBtn = section.querySelector('#comm-tg-sync');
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

  async function loadThreads() {
    try {
      const payload = await getCommThreads({ channel, q: searchEl.value.trim() });
      threads = payload.threads || [];
      telegramInfo = payload.telegram || null;
      renderTelegramBadge();
      if (!selectedId && threads.length) selectedId = threads[0].id;
      renderThreadList();
      if (selectedId) await selectThread(selectedId, false);
    } catch (err) {
      onToast?.(err.message || 'Could not load communication threads.', true);
    }
  }

  function renderTelegramBadge() {
    if (!telegramInfo) return;
    const mode = telegramInfo.mode || 'disabled';
    const status = telegramInfo.status || mode;
    const labels = {
      connected: `Telegram: @${telegramInfo.botUsername || 'bot'} (Connected)`,
      configured: `Telegram: ${mode}`,
      demo: `Telegram: Demo (@${telegramInfo.botUsername || 'rudny_ads_bot'})`,
      disconnected: `Telegram: Disconnected (${telegramInfo.lastError || 'check token'})`,
      disabled: 'Telegram: Disabled'
    };
    tgStatusEl.textContent = labels[status] || `Telegram: ${mode}`;
    tgStatusEl.dataset.state = status;
  }

  function renderThreadList() {
    if (!threads.length) {
      listEl.innerHTML = `<div class="empty-state" style="display:block;padding:24px 12px"><strong>No threads found</strong><p>Incoming Telegram, mobile, and phone conversations appear here.</p></div>`;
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
        <div class="comm-thread-item__addr">${esc(thr.participantAddress || 'No address linked')}</div>
        <div class="comm-thread-item__preview">${esc(thr.lastMessagePreview || '')}</div>
        <div class="comm-thread-item__links">
          ${thr.linkedOutage ? `<span class="mini-tag mini-tag--danger">Outage linked</span>` : ''}
          ${thr.linkedWorkOrder ? `<span class="mini-tag mini-tag--info">${esc(thr.linkedWorkOrder.reference)}</span>` : ''}
          ${thr.blocked ? `<span class="mini-tag">Blocked</span>` : ''}
        </div>
      </button>
    `).join('');

    listEl.querySelectorAll('[data-thread-id]').forEach((btn) => {
      btn.addEventListener('click', () => selectThread(btn.dataset.threadId, true));
    });
  }

  async function selectThread(id, reloadList = false) {
    selectedId = id;
    if (reloadList) renderThreadList();
    const thr = threads.find((item) => item.id === id);
    if (!thr) return;
    headBadges.innerHTML = `
      <span class="badge badge--channel-${esc(thr.channel)}">${esc(thr.channel.toUpperCase())}</span>
      <span class="badge">${esc(thr.status)}</span>
      ${thr.blocked ? '<span class="badge badge--danger">Blocked</span>' : ''}
    `;
    headTitle.textContent = thr.participantName;
    headSub.textContent = [thr.participantAddress, thr.participantPhone].filter(Boolean).join(' · ') || 'No phone/address recorded';
    headActions.hidden = false;
    resolveBtn.textContent = thr.status === 'resolved' ? 'Reopen' : 'Resolve';
    blockBtn.textContent = thr.blocked ? 'Unblock' : 'Block';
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
    if (!activeMessages.length) {
      msgsEl.innerHTML = '<div class="chat-placeholder"><strong>No messages yet</strong></div>';
      return;
    }
    msgsEl.innerHTML = activeMessages.map((m) => `
      <div class="comm-bubble comm-bubble--${esc(m.senderType)} ${m.visibility === 'internal' ? 'comm-bubble--internal' : ''}">
        <div class="comm-bubble__meta">
          <strong>${esc(m.senderName)}</strong>
          ${m.visibility === 'internal' ? '<span class="mini-tag mini-tag--warn">INTERNAL NOTE</span>' : ''}
          <time>${esc(formatRelativeTime(m.createdAt, Date.now(), getLang()))}</time>
        </div>
        <div class="comm-bubble__body">${esc(m.body)}</div>
        <div class="comm-bubble__delivery">${esc(m.deliveryStatus || '')}${m.deliveryError ? ` · ${esc(m.deliveryError)}` : ''}</div>
      </div>
    `).join('');
    msgsEl.scrollTop = msgsEl.scrollHeight;
  }

  async function loadThreadContext(thr) {
    ctxDistrict.textContent = '';
    let ctx = null;
    if (thr.participantAddress) {
      ctx = await getGisAddressContext({ address: thr.participantAddress }).catch(() => null);
    }
    if (ctx?.district) ctxDistrict.textContent = ctx.district;
    const allOutages = getOutages?.() || [];
    const activeOutages = ctx?.activeOutages?.length ? ctx.activeOutages : allOutages.filter((o) => ['active', 'scheduled'].includes(o.status));
    const bestOutage = activeOutages[0] || null;

    ctxBody.innerHTML = `
      <div class="comm-ctx-card">
        <label class="field">
          <span>Verified Address</span>
          <input id="comm-ctx-addr" value="${esc(thr.participantAddress || '')}" placeholder="улица Ленина, 109" />
        </label>
        <div class="comm-ctx-actions">
          <button type="button" class="button button--primary button--sm" id="comm-act-create-wo">${esc(t('comm.createRequest', 'Create Request'))}</button>
          ${bestOutage ? `<button type="button" class="button button--secondary button--sm" id="comm-act-link-outage">${esc(t('comm.linkOutage', 'Link to Outage & Send ETA'))}</button>` : ''}
        </div>
      </div>
      ${ctx?.activeOutages?.length ? `
        <div class="comm-ctx-alert">
          <strong>Active Outage at Address</strong>
          ${ctx.activeOutages.map((o) => `<div><b>${esc(o.title)}</b><br/><small>ETA: ${esc(o.estimatedRestoreAt ? new Date(o.estimatedRestoreAt).toLocaleString() : 'TBD')}</small>${o.waterTankerSchedule ? `<br/><small>Water tanker: ${esc(o.waterTankerSchedule)}</small>` : ''}</div>`).join('')}
        </div>
      ` : '<div class="comm-ctx-section"><strong>Outage Check</strong><p class="muted-copy">No active outage directly matched this address.</p></div>'}
      ${thr.linkedWorkOrder ? `
        <div class="comm-ctx-section">
          <strong>Linked Work Order</strong>
          <button type="button" class="text-button" id="comm-open-linked-wo">${esc(thr.linkedWorkOrder.reference)} (${esc(thr.linkedWorkOrder.status)}) →</button>
        </div>
      ` : ''}
      ${ctx?.activeWorkOrders?.length ? `
        <div class="comm-ctx-section">
          <strong>Active Work at Address (${ctx.activeWorkOrders.length})</strong>
          <ul>${ctx.activeWorkOrders.slice(0, 4).map((w) => `<li><span class="mono">${esc(w.reference)}</span> · ${esc(w.category)} (${esc(w.status)})</li>`).join('')}</ul>
        </div>
      ` : ''}
      ${ctx?.nearbyAssets?.length ? `
        <div class="comm-ctx-section">
          <strong>Nearby Network Assets</strong>
          <ul>${ctx.nearbyAssets.slice(0, 4).map((a) => `<li><span class="mono">${esc(a.code)}</span> ${esc(a.name)}</li>`).join('')}</ul>
        </div>
      ` : ''}
    `;

    ctxBody.querySelector('#comm-open-linked-wo')?.addEventListener('click', () => {
      if (thr.linkedWorkOrder?.id) onOpenWorkOrder?.(thr.linkedWorkOrder.id);
    });

    ctxBody.querySelector('#comm-act-create-wo')?.addEventListener('click', async () => {
      const address = ctxBody.querySelector('#comm-ctx-addr')?.value.trim() || thr.participantAddress;
      if (address.length < 3) return onToast?.('Enter a Rudny address before creating a request.', true);
      try {
        const res = await createRequestFromCommThread(thr.id, {
          address,
          category: 'Leak',
          serviceDomain: /канализ|люк|засор|sewer/i.test(thr.lastMessagePreview || '') ? 'sewer' : 'water_supply',
          priority: 'high'
        });
        onToast?.(`Created work order ${res.reference} from ${thr.channel} conversation.`);
        await onRefreshWorkspace?.();
        await loadThreads();
      } catch (err) {
        onToast?.(err.message, true);
      }
    });

    ctxBody.querySelector('#comm-act-link-outage')?.addEventListener('click', async () => {
      if (!bestOutage) return;
      const eta = bestOutage.estimatedRestoreAt ? new Date(bestOutage.estimatedRestoreAt).toLocaleString() : 'по завершении работ';
      const replyBody = `Ваш адрес (${thr.participantAddress || bestOutage.address}) относится к отключению «${bestOutage.title}». Ориентировочное восстановление: ${eta}.${bestOutage.waterTankerSchedule ? ` Подвоз воды: ${bestOutage.waterTankerSchedule}.` : ''}`;
      try {
        await linkOutageToCommThread(thr.id, { outageId: bestOutage.id, replyBody });
        onToast?.('Enquiry linked to outage and ETA update queued for resident.');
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
      onToast?.(res.message || `Telegram synced (${res.ingested || 0} new messages).`);
      await loadThreads();
    } catch (err) {
      onToast?.(err.message || 'Telegram sync unavailable.', true);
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
