import { apiFetch } from './auth-service.js';
import { formatStructuredAddress } from '../../server/lib/regional.mjs';
import { appConfig } from './config.js';
import { t } from './i18n.js';

export function attachAddressPicker(form) {
  const { address, latitude, longitude } = form.elements;
  const panel = document.createElement('div');
  panel.className = 'field field--wide';
  address.closest('label').after(panel);
  const nearest = document.createElement('button');
  nearest.type = 'button';
  nearest.className = 'button button--ghost';
  nearest.textContent = 'Find address near coordinates';
  nearest.dataset.i18n = 'gis.addressNearCoordinates';
  const results = document.createElement('div');
  results.setAttribute('aria-live', 'polite');
  panel.append(nearest, results);
  let revision = 0;
  let timer;
  let selected = null;

  function clear() {
    revision++;
    clearTimeout(timer);
    results.replaceChildren();
  }
  async function lookup(url, sequence) {
    try {
      const data = await apiFetch(url);
      if (sequence !== revision || !form.closest('dialog').open || panel.hidden) return;
      const rows = Array.isArray(data) ? data : data ? [data] : [];
      results.replaceChildren();
      if (!rows.length) results.textContent = t('gis.noCatalogMatch', 'No matching catalog address. You can enter the address manually.');
      for (const row of rows) {
        const choice = document.createElement('button');
        choice.type = 'button';
        choice.className = 'button button--secondary';
        choice.textContent = [formatStructuredAddress(row, appConfig.addressFormat), row.district, row.lat + ', ' + row.lng].join(' · ');
        choice.onclick = () => {
          address.value = row.address;
          latitude.value = row.lat;
          longitude.value = row.lng;
          selected = row;
          clear();
        };
        results.append(choice);
      }
    } catch (error) {
      if (sequence === revision) results.textContent = error.message;
    }
  }
  address.addEventListener('input', () => {
    clear();
    if (panel.hidden) return;
    if (selected && latitude.valueAsNumber === selected.lat && longitude.valueAsNumber === selected.lng) {
      latitude.value = '';
      longitude.value = '';
    }
    selected = null;
    const query = address.value.trim();
    const sequence = revision;
    if (query.length >= 2) timer = setTimeout(() => lookup('/api/gis/addresses?q=' + encodeURIComponent(query), sequence), 180);
  });
  nearest.onclick = () => {
    clear();
    if (![latitude, longitude].every(field => field.value && field.validity.valid)) {
      results.textContent = 'Enter valid latitude and longitude first.';
      return;
    }
    lookup('/api/gis/nearest?' + new URLSearchParams({lat: latitude.value, lng: longitude.value}), revision);
  };
  form.addEventListener('reset', () => { clear(); selected = null; });
  form.closest('dialog').addEventListener('close', clear);
  panel.hidden = true;
  panel.dataset.addressPicker = '';
}
