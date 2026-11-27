import { getRelatedReports, logRelatedReport } from './data-store.js';

export const reportLogMarkup = `<details class="report-log"><summary data-i18n="desk.relatedReports">Related resident reports</summary>
  <p class="report-log-feedback" role="status"></p>
  <form><label>Reported address<input name="address" maxlength="240" required></label>
    <label>Caller’s report<textarea name="summary" rows="2" maxlength="2000" required></textarea></label>
    <button class="button button--secondary" type="submit">Log report on this work order</button>
  </form><ol></ol></details>`;

export function mountReportLog(panel) {
  const form = panel.querySelector('form'), feedback = panel.querySelector('[role=status]'), list = panel.querySelector('ol');
  const submit = form.querySelector('button');
  let order = null, generation = 0, key = '', busy = false;
  const drafts = new Map();
  async function refresh() {
    if (!panel.open || !order) return;
    const request = ++generation;
    try {
      const {total,items} = await getRelatedReports(order.id);
      if (request !== generation) return;
      list.replaceChildren(...items.map(row => {
        const li = document.createElement('li');
        const head = document.createElement('strong');
        head.textContent = row.address + ' · ' + new Date(row.createdAt).toLocaleString();
        const note = document.createElement('p');
        note.textContent = row.summary;
        li.append(head,note);
        return li;
      }));
      feedback.textContent = total ? 'Showing ' + items.length + ' of ' + total + ' related reports.' : 'No related reports recorded.';
    } catch (error) {
      if (request === generation) feedback.textContent = error.message;
    }
  }
  panel.addEventListener('toggle', refresh);
  form.oninput = () => { key = crypto.randomUUID(); };
  form.onsubmit = async event => {
    event.preventDefault();
    if (busy || !order) return;
    const id = order.id, submittedKey = key;
    busy = submit.disabled = true;
    try {
      await logRelatedReport(id, {address:form.elements.address.value.trim(), summary:form.elements.summary.value.trim()}, submittedKey);
      if (drafts.get(id)?.key === submittedKey) drafts.delete(id);
      if (order?.id === id && key === submittedKey) {
        form.elements.summary.value = '';
        key = crypto.randomUUID();
      }
      if (order?.id === id) await refresh();
    } catch (error) {
      if (order?.id === id) feedback.textContent = error.message;
    } finally {
      busy = submit.disabled = false;
    }
  };
  return next => {
    if (next?.id === order?.id) return;
    if (order && form.elements.summary.value) drafts.set(order.id, {key, address:form.elements.address.value, summary:form.elements.summary.value});
    else if (order) drafts.delete(order.id);
    order = next;
    generation++;
    panel.open = false;
    list.replaceChildren();
    feedback.textContent = '';
    const draft = next && drafts.get(next.id);
    key = draft?.key || crypto.randomUUID();
    form.elements.address.value = draft?.address || next?.address || '';
    form.elements.summary.value = draft?.summary || '';
  };
}
