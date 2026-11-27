import { acknowledgeEscalation, getWorkflowQueue, reviewWorkOrder } from './data-store.js';
import { appConfig } from './config.js';
import { formatOrgDateTime, t } from './i18n.js';

export const workflowQueueMarkup = `
  <dialog id="workflow-queue-dialog" class="modal">
    <header><h2 data-i18n="workflow.queue">Workflow queue</h2>
      <button type="button" class="icon-button" data-close="workflow-queue-dialog" data-i18n-title="workflow.close" title="Close">×</button>
    </header>
    <div class="modal-body workflow-queue-content">
      <h3 data-i18n="workflow.awaiting">Awaiting supervisor review</h3>
      <div id="workflow-review-list"></div>
      <div class="panel__header">
        <h3 data-i18n="workflow.escalations">Escalations</h3>
        <label><input id="workflow-show-history" type="checkbox" /> <span data-i18n="workflow.history">Include acknowledged</span></label>
      </div>
      <div id="workflow-escalation-list"></div>
      <p id="workflow-queue-feedback" role="status"></p>
    </div>
  </dialog>
`;

function element(tag, text, className = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
}

export function mountWorkflowQueue({ openWorkOrder, refreshWorkspace, getRole }) {
  const dialog = document.querySelector('#workflow-queue-dialog');
  const review = dialog.querySelector('#workflow-review-list');
  const escalations = dialog.querySelector('#workflow-escalation-list');
  const history = dialog.querySelector('#workflow-show-history');
  const feedback = dialog.querySelector('#workflow-queue-feedback');

  function action(text, handler, className = 'button button--secondary button--sm') {
    const button = element('button', text, className);
    button.type = 'button';
    button.onclick = async () => {
      button.disabled = true;
      feedback.textContent = '';
      try {
        await handler();
      } catch (error) {
        feedback.textContent = error.message;
      } finally {
        button.disabled = false;
      }
    };
    return button;
  }

  function row(item, detail) {
    const node = element('div', '', 'workflow-queue-row');
    const identity = action(`${item.reference} · ${item.category}`, () => {
      dialog.close();
      return openWorkOrder(item.workOrderId || item.id);
    }, 'text-button');
    node.append(identity, element('small', detail));
    return node;
  }

  async function refresh() {
    try {
      const { review: orders, escalations: events, canReview } = await getWorkflowQueue(history.checked);
      review.replaceChildren(...(orders.length ? orders.map((order) => {
        const node = row(order, formatOrgDateTime(order.resolvedAt, appConfig.timezone));
        if (!canReview) return node;
        const details = document.createElement('input');
        details.placeholder = t('workflow.reviewNotes', 'Review notes');
        details.setAttribute('aria-label', details.placeholder);
        const reviewAction = (decision) => async () => {
          await reviewWorkOrder(order.id, { expectedRevision: order.revision, decision, notes: details.value });
          await refreshWorkspace();
          await refresh();
        };
        node.append(details,
          action(t('workflow.approve', 'Approve and close'), reviewAction('approved')),
          action(t('workflow.rework', 'Return for rework'), reviewAction('rework_requested')));
        return node;
      }) : [element('p', t('workflow.noReview', 'No work orders awaiting review.'))]));
      escalations.replaceChildren(...(events.length ? events.map((event) => {
        const state = event.acknowledgedAt
          ? `${event.acknowledgedByName || ''} · ${formatOrgDateTime(event.acknowledgedAt, appConfig.timezone)}`
          : t('workflow.unacknowledged', 'Unacknowledged');
        const reason = event.stage === 'sla_breach' ? t('workflow.breach', 'SLA breached') : t('workflow.thresholdReached', 'Escalation threshold reached');
        const node = row(event, `${reason} · ${formatOrgDateTime(event.deadlineAt, appConfig.timezone)} · ${state}`);
        if (event.acknowledgement) node.append(element('small', event.acknowledgement));
        if (!event.acknowledgedAt && (canReview || event.targetRole === getRole())) {
          const note = document.createElement('input');
          note.placeholder = t('workflow.note', 'Acknowledgement note');
          note.setAttribute('aria-label', note.placeholder);
          node.append(note, action(t('workflow.acknowledge', 'Acknowledge'), async () => {
            await acknowledgeEscalation(event.id, note.value);
            await refresh();
          }));
        }
        return node;
      }) : [element('p', t('workflow.noEscalations', 'No escalations.'))]));
    } catch (error) {
      feedback.textContent = error.message;
    }
  }

  history.onchange = refresh;
  document.querySelectorAll('[data-workflow-queue]').forEach((button) => {
    button.onclick = () => {
      feedback.textContent = '';
      dialog.showModal();
      void refresh();
    };
  });
}
