export function mountWorkspaceTabs(list, { change } = {}) {
  const tabs = [...list.querySelectorAll('[role="tab"]')];
  const panels = new Map(tabs.map((tab) => [
    tab, list.ownerDocument.getElementById(tab.getAttribute('aria-controls'))
  ]));

  function activate(selected, notify = true) {
    for (const tab of tabs) {
      const active = tab === selected;
      tab.tabIndex = active ? 0 : -1;
      tab.setAttribute('aria-selected', String(active));
      panels.get(tab).hidden = !active;
    }
    if (notify) change?.(selected);
  }

  list.addEventListener('click', (event) => {
    const selected = event.target.closest('[role="tab"]');
    if (panels.has(selected)) activate(selected);
  });
  list.addEventListener('keydown', (event) => {
    const index = tabs.indexOf(event.target);
    if (index < 0) return;
    const direction = list.getAttribute('aria-orientation') === 'vertical' ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight'];
    const next = event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs.at(-1)
      : event.key === direction[0] ? tabs.at(index - 1)
        : event.key === direction[1] ? tabs[(index + 1) % tabs.length] : null;
    if (!next) return;
    event.preventDefault();
    activate(next);
    next.focus();
  });
  activate(tabs.find((tab) => tab.getAttribute('aria-selected') === 'true') || tabs[0], false);
  return { select: (id) => {
    const tab = tabs.find((item) => item.id === id);
    if (tab) activate(tab);
  } };
}
