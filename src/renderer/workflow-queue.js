import { acknowledgeEscalation, getWorkflowQueue, reviewWorkOrder } from './data-store.js';
import { appConfig } from './config.js';
import { formatOrgDateTime, localizedCategory, localizedPriority, t } from './i18n.js';
import { mountWorkspaceTabs } from './workspace-tabs.js';

export const workflowQueueMarkup = `
  <dialog id="workflow-queue-dialog" class="modal workflow-queue-dialog" aria-labelledby="workflow-queue-title">
    <header><h2 id="workflow-queue-title" data-i18n="workflow.queue">Workflow queue</h2>
      <button type="button" class="icon-button" data-close="workflow-queue-dialog" data-i18n-aria-label="workflow.close" aria-label="Close">×</button>
    </header>
    <div class="modal-body workflow-queue-content">
      <div class="workspace-tabs" id="workflow-queue-tabs" role="tablist" data-i18n-aria-label="workflow.topics" aria-label="Workflow decisions">
        <button type="button" id="workflow-tab-review" role="tab" aria-controls="workflow-panel-review" aria-selected="true" data-i18n="workflow.awaiting">Awaiting supervisor review</button>
        <button type="button" id="workflow-tab-escalations" role="tab" aria-controls="workflow-panel-escalations" aria-selected="false" data-i18n="workflow.escalations">Escalations</button>
      </div>
      <section role="tabpanel" id="workflow-panel-review" aria-labelledby="workflow-tab-review">
        <div id="workflow-review-list"></div>
      </section>
      <section role="tabpanel" id="workflow-panel-escalations" aria-labelledby="workflow-tab-escalations" hidden>
        <label class="workflow-history"><input id="workflow-show-history" type="checkbox" /> <span data-i18n="workflow.history">Include acknowledged</span></label>
        <div id="workflow-escalation-list"></div>
      </section>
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
  const tabs = mountWorkspaceTabs(dialog.querySelector('#workflow-queue-tabs'));
  const notes = new Map();
  let request = 0;

  function decisionPanel(id, title, placeholder) {
    const details = element('details', '', 'workflow-decision');
    const field = element('textarea', '');
    field.rows = 2;
    field.maxLength = 500;
    field.placeholder = placeholder;
    field.setAttribute('aria-label', placeholder);
    field.value = notes.get(id) || '';
    field.oninput = () => notes.set(id, field.value);
    details.append(element('summary', title), field);
    return { details, field };
  }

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
    const identity = action(item.address || localizedCategory(item.category), () => {
      dialog.close();
      return openWorkOrder(item.workOrderId || item.id);
    }, 'text-button');
    if (item.address) node.append(identity, element('span', localizedCategory(item.category)));
    else node.append(identity);
    node.append(element('small', [detail, item.reference].filter(Boolean).join(' · ')));
    return node;
  }

  async function refresh() {
    const refreshId = ++request;
    try {
      const { review: orders, escalations: events, canReview } = await getWorkflowQueue(history.checked);
      if (refreshId !== request || !dialog.open) return;
      review.replaceChildren(...(orders.length ? orders.map((order) => {
        const node = row(order, [localizedPriority(order.priority), formatOrgDateTime(order.resolvedAt, appConfig.timezone)].join(' · '));
        if (!canReview) return node;
        const { details, field } = decisionPanel(order.id, t('workflow.reviewDecision'), t('workflow.reviewNotes', 'Review notes'));
        const reviewAction = (decision) => async () => {
          await reviewWorkOrder(order.id, { expectedRevision: order.revision, decision, notes: field.value });
          notes.delete(order.id);
          await refreshWorkspace();
          await refresh();
        };
        const decisions = element('div', '', 'inline-actions');
        decisions.append(
          action(t('workflow.approve', 'Approve and close'), reviewAction('approved'), 'button button--primary button--sm'),
          action(t('workflow.rework', 'Return for rework'), reviewAction('rework_requested'))
        );
        details.append(decisions);
        node.append(details);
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
          const { details, field } = decisionPanel(event.id, t('workflow.addAcknowledgement'), t('workflow.note', 'Acknowledgement note'));
          details.append(action(t('workflow.acknowledge', 'Acknowledge'), async () => {
            await acknowledgeEscalation(event.id, field.value);
            notes.delete(event.id);
            await refresh();
          }, 'button button--primary button--sm'));
          node.append(details);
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
      review.replaceChildren();
      escalations.replaceChildren();
      history.checked = false;
      notes.clear();
      tabs.select('workflow-tab-review');
      dialog.showModal();
      void refresh();
    };
  });
}
