import { t } from './i18n.js';

export function filterMenu(id, fields) {
  return `<button type="button" class="filter-trigger" popovertarget="${id}">
    <span data-i18n="filters.title">Filters</span><span class="filter-total" hidden></span>
  </button>
  <div id="${id}" popover="auto" class="filter-menu" role="group" data-i18n-aria-label="filters.title" aria-label="Filters">
    <header><strong data-i18n="filters.title">Filters</strong>
      <button type="button" class="text-button" data-filter-reset data-i18n="filters.reset">Reset</button>
    </header>
    <div class="filter-fields">${fields}</div>
  </div>`;
}

function defaultValue(field) {
  return field.tagName === 'SELECT' ? field.options[0]?.value : field.defaultValue;
}

export function clearFilters(menu) {
  for (const field of menu.querySelectorAll('input,select')) field.value = defaultValue(field);
}

export function mountFilterMenus(root) {
  const menus = [...root.querySelectorAll('.filter-menu')];
  function update(menu) {
    const trigger = root.querySelector(`[popovertarget="${menu.id}"]`);
    const active = [...menu.querySelectorAll('input,select')].filter(field => field.value !== defaultValue(field));
    const description = active.map(field => field.selectedOptions?.[0]?.textContent || field.value).join(' · ');
    const count = trigger.querySelector('.filter-total');
    count.hidden = !active.length;
    count.textContent = active.length || '';
    trigger.title = description || t('filters.title');
    const summary = root.querySelector(`[data-filter-summary="${menu.id}"]`);
    if (summary) {
      summary.textContent = description;
      summary.hidden = !description;
      summary.title = description;
    }
    menu.querySelector('[data-filter-reset]').disabled = !active.length;
  }
  function position(menu) {
    const trigger = root.querySelector(`[popovertarget="${menu.id}"]`).getBoundingClientRect();
    const width = parseFloat(getComputedStyle(menu).width);
    const below = window.innerHeight - trigger.bottom - 12;
    const above = trigger.top - 12;
    const openAbove = below < 260 && above > below;
    const pane = menu.closest('.desk-inbox, .incident-list-pane, .comm-sidebar');
    const left = pane ? Math.max(trigger.right - width, pane.getBoundingClientRect().left + 8) : trigger.right - width;
    menu.style.left = `${Math.max(8, Math.min(left, window.innerWidth - width - 8))}px`;
    menu.style.top = openAbove ? 'auto' : `${trigger.bottom + 5}px`;
    menu.style.bottom = openAbove ? `${window.innerHeight - trigger.top + 5}px` : 'auto';
    menu.style.maxHeight = `${Math.min(390, Math.max(0, openAbove ? above : below))}px`;
  }
  const reposition = () => {
    const menu = root.querySelector('.filter-menu:popover-open');
    if (menu) position(menu);
  };
  window.addEventListener('resize', reposition);
  root.addEventListener('scroll', event => {
    if (!event.target.closest?.('.filter-menu')) reposition();
  }, true);
  for (const menu of menus) {
    menu.addEventListener('change', () => update(menu));
    menu.querySelector('[data-filter-reset]').onclick = () => {
      clearFilters(menu);
      // Existing views reload once, after all values have been restored.
      menu.querySelector('input,select').dispatchEvent(new Event('change', { bubbles: true }));
      menu.querySelector('input,select').focus();
    };
    menu.addEventListener('beforetoggle', event => {
      if (event.newState === 'open') {
        update(menu);
        position(menu);
      }
    });
  }
  const refresh = () => menus.forEach(update);
  refresh();
  return refresh;
}
