import { filterMenu, mountFilterMenus } from './filter-menu.js';
import './app.css';
import './dispatch-desk.css';
import brandIconUrl from './assets/aquaops-brand-icon.png';
import { formatQuantity, localDateTime, localDateTimeToIso, quantityEditor } from '../../server/lib/regional.mjs';
import { mountWorkspaceTabs } from './workspace-tabs.js';
import { iconSvg } from './icons.js';
import { mountWorkflowQueue, workflowQueueMarkup } from './workflow-queue.js';
import {
  formatCurrencyAmount,
  formatNumber,
  formatOrgDateTime,
  getLang,
  localizeDom,
  localizedCategory,
  localizedStatus,
  localeTag,
  onLangChange,
  setLang,
  setOrgDefaultLang,
  setUserPreferredLang,
  t
} from './i18n.js';
import { createDraftManager } from './draft-service.js';
import { desktopConnectionMarkup, initializeDesktopConnection, mountDesktopConnection } from './desktop-connection.js';
import { deskMarkup, mountDispatchDesk } from './dispatch-desk.js';
import { incidentWorkspaceMarkup, mountIncidentWorkspace } from './incident-workspace.js';
import { commCenterMarkup, mountCommCenter } from './comm-center.js';
import { shiftsViewMarkup, mountShiftsView } from './shifts-view.js';
import { gisWorkstationMarkup, mountGisWorkstation } from './gis-workstation.js';
import {
  adminPanels,
  mountAdminExtras,
  mountPmPanel,
  openAnalyticsDrilldown,
  pmPanelMarkup
} from './admin-extras.js';
import { attachAddressPicker } from './address-picker.js';
import {
  DEPLOYMENT_PRESETS,
  appConfig,
  deploymentFromPreset,
  deploymentHasChanged,
  saveDeploymentConfig
} from './config.js';
import {
  OUTAGE_STATUS_LABELS,
  PRIORITIES,
  PRIORITY_LABELS,
  STATUS_LABELS,
  WORK_ORDER_CATEGORIES,
  WORK_ORDER_STATUSES,
  createReference,
  formatRelativeTime
} from './domain.js';
import {
  addAssetEvent,
  assignWorkOrderToCrew,
  applyWorkflowTemplate,
  autoAssignWorkOrder,
  autoRouteWorkOrder,
  cancelOutage,
  createAdminUser,
  deleteWorkOrderAttachment,
  exportOperationsAnalytics,
  getAddressHistory,
  getAdminUsers,
  getAssetEvents,
  getAssignmentSuggestion,
  getCategories,
  getDispatcherSuggestion,
  getNotificationPreferences,
  getOperationsAnalytics,
  getOutageDetails,
  getServiceAccountDetails,
  getSupportMessages,
  getWorkOrderAttachments,
  getWorkOrderMessages,
  getWorkspaceSettings,
  getWorkflowTemplates,
  loadWorkspaceOnce,
  markWorkOrderMessagesRead,
  markSupportMessagesRead,
  openWorkOrderAttachment,
  recordMeterReading,
  resetAdminUserPassword,
  resetDemoData,
  restoreOutageAddress,
  saveOutage,
  saveAdminCrew,
  saveAsset,
  saveNotificationPreferences,
  saveWorkOrder,
  saveWorkspaceSettings,
  searchServiceAccounts,
  sendWorkOrderMessage,
  sendSupportMessage,
  setAdminUserStatus,
  subscribeWorkspace,
  updateSupportThread,
  updateUserPreferences,
  uploadWorkOrderAttachment
} from './data-store.js';
import { apiRequest, changePassword, createOrganization, observeSession, signIn, signOut } from './auth-service.js';
import {
  focusCrewOnDispatchMap,
  initializeCrewDispatchMap,
  renderCrewDispatchMap,
  resizeCrewDispatchMap
} from './map-service.js';

const state = {
  session: null,
  workOrders: [],
  incidents: [],
  assets: [],
  outages: [],
  crews: [],
  locations: [],
  conversations: [],
  supportThreads: [],
  accountDirectory: {
    items: [], total: 0, page: 1, pageSize: 25, hasMore: false,
    summary: { total: 0, active: 0, pastDue: 0, disconnected: 0, outstandingCents: 0 },
    selectedId: '', selected: null, loaded: false, loading: false, requestId: 0
  },
  dispatchers: [],
  adminUsers: [],
  adminLoaded: false,
  analytics: null,
  analyticsDays: 30,
  analyticsPriority: 'all',
  analyticsCategory: 'all',
  activeConversationId: '',
  activeConversationType: 'work_order',
  activeMessages: [],
  activeView: 'desk',
  mapInitialized: false,
  crewMapInitialized: false,
  selectedCrewId: '',
  selectedRegisterOrderId: '',
  selectedRegisterOutageId: '',
  dispatchPreviewWorkOrderId: '',
  pendingWorkOrderConflict: null,
  pendingOutageConflict: null,
  activeOutageDetail: null,
  unsubscribe: null
};

let deskController;
let incidentController;
let commController;
let shiftsController;
let gisController;
let pmController;
let adminExtrasController;
const draftManager = createDraftManager({
  getSession: () => state.session,
  onStatusChange: (msg) => {
    const label = document.querySelector('#intake-draft-status');
    if (label) label.textContent = msg;
  }
});

const viewMeta = {
  desk: 'view.desk.title',
  incidents: 'view.incidents.title',
  dashboard: 'view.dashboard.title',
  workOrders: 'view.workOrders.title',
  messages: 'view.messages.title',
  customers: 'view.customers.title',
  outages: 'view.outages.title',
  shifts: 'view.shifts.title',
  network: 'view.network.title',
  assets: 'view.assets.title',
  crews: 'view.crews.title',
  analytics: 'view.analytics.title',
  archive: 'view.archive.title',
  settings: 'view.settings.title',
  admin: 'view.admin.title'
};

function mountShell() {
  document.querySelector('#app').innerHTML = `
    <div class="app-shell" id="app-shell">
      <aside class="sidebar">
        <div class="brand">
          <div class="brand__identity">
            <img class="brand__mark" src="${brandIconUrl}" alt="" />
            <div class="brand__text"><strong>AquaOps</strong><small data-i18n="brand.subtitle">Utility operations</small></div>
          </div>
          <button type="button" class="rail-toggle" id="rail-toggle" aria-label="Collapse navigation rail" title="Toggle navigation rail">${iconSvg('collapse', 15)}</button>
        </div>
        <nav class="navigation" aria-label="Main navigation">
          <span class="nav-group" data-i18n="nav.group.dispatch">Dispatch & АДС</span>
          <button class="nav-item is-active" data-view="desk" title="Dispatch desk"><span class="nav-icon">${iconSvg('desk')}</span><span class="nav-label" data-i18n="nav.desk">Dispatch desk</span></button>
          <button class="nav-item" data-view="incidents" title="Incidents"><span class="nav-icon">${iconSvg('incidents')}</span><span class="nav-label" data-i18n="nav.incidents">Incidents</span><b id="nav-incident-count" aria-label="Active incidents" hidden></b></button>
          <button class="nav-item" data-view="dashboard" title="Overview"><span class="nav-icon">${iconSvg('dashboard')}</span><span class="nav-label" data-i18n="nav.dashboard">Overview</span></button>
          <button class="nav-item" data-view="workOrders" title="Work orders"><span class="nav-icon">${iconSvg('workOrders')}</span><span class="nav-label" data-i18n="nav.workOrders" data-org-term="workOrderLabel">Work orders</span><b id="nav-open-count" aria-label="Open work orders" hidden></b></button>
          <button class="nav-item" data-view="messages" title="Comm center"><span class="nav-icon">${iconSvg('messages')}</span><span class="nav-label" data-i18n="nav.messages">Comm center</span><b id="nav-message-count" aria-label="Unread messages" hidden></b></button>
          <button class="nav-item" data-view="customers" title="Subscribers"><span class="nav-icon">${iconSvg('customers')}</span><span class="nav-label" data-i18n="nav.customers">Subscribers</span></button>
          <button class="nav-item" data-view="outages" title="Outages"><span class="nav-icon">${iconSvg('outages')}</span><span class="nav-label" data-i18n="nav.outages">Outages</span></button>
          <button class="nav-item" data-view="shifts" title="Shifts & handover"><span class="nav-icon">${iconSvg('shifts')}</span><span class="nav-label" data-i18n="nav.shifts">Shifts & handover</span></button>
          <span class="nav-group" data-i18n="nav.group.infra">GIS & Infrastructure</span>
          <button class="nav-item" data-view="network" title="GIS workstation"><span class="nav-icon">${iconSvg('network')}</span><span class="nav-label" data-i18n="nav.network">GIS workstation</span></button>
          <button class="nav-item" data-view="assets" title="Assets & PM"><span class="nav-icon">${iconSvg('assets')}</span><span class="nav-label" data-i18n="nav.assets">Assets & PM</span></button>
          <button class="nav-item" data-view="crews" title="Workforce & crews"><span class="nav-icon">${iconSvg('crews')}</span><span class="nav-label" data-i18n="nav.crews" data-org-term="crewLabel">Workforce & crews</span></button>
          <span class="nav-group" data-i18n="nav.group.mgmt">Control & Admin</span>
          <button class="nav-item" data-view="analytics" title="Intelligence"><span class="nav-icon">${iconSvg('analytics')}</span><span class="nav-label" data-i18n="nav.analytics">Intelligence</span></button>
          <button class="nav-item" data-view="archive" title="Archive"><span class="nav-icon">${iconSvg('archive')}</span><span class="nav-label" data-i18n="nav.archive">Archive</span></button>
          <button class="nav-item" data-view="settings" title="Preferences"><span class="nav-icon">${iconSvg('settings')}</span><span class="nav-label" data-i18n="nav.settings">Preferences</span></button>
          <button class="nav-item nav-item--admin" id="admin-nav" data-view="admin" title="Administration" hidden><span class="nav-icon">${iconSvg('admin')}</span><span class="nav-label" data-i18n="nav.admin">Administration</span></button>
        </nav>
        <div class="sidebar__footer">
          <button class="admin-portal-link" id="open-admin-console" type="button" hidden><span aria-hidden="true">⚙</span><span>Admin &amp; GIS Console ↗</span></button>
          <button class="profile-button" id="profile-button">
            <span class="avatar" id="profile-avatar">АС</span>
            <span><strong id="profile-name">Айгуль Смагулова</strong><small id="profile-role">Dispatcher</small></span>
          </button>
        </div>
      </aside>

      <div class="workspace">
        <header class="topbar">
          <div class="topbar__context"><h1 id="view-title">Dispatch desk</h1><p class="topbar__org" id="workspace-context"></p></div>
          <div class="command-search" id="command-search">
            <div class="command-search__input-wrap">
              ${iconSvg('search', 14)}
              <input id="global-search-input" type="search" data-i18n-placeholder="topbar.searchPlaceholder" placeholder="Search workspace…" aria-label="Global workspace search" autocomplete="off" />
              <kbd>⌘K</kbd>
            </div>
            <div class="command-search__results" id="global-search-results" hidden></div>
          </div>
          <div class="topbar__actions">
            <button type="button" class="shift-pill" id="topbar-shift-pill" title="Open shifts & handover">${iconSvg('shifts', 13)}<span id="topbar-shift-label">Shift active</span></button>
            <details class="topbar-tools" id="topbar-tools">
              <summary class="button button--ghost" data-i18n="topbar.more">Workspace</summary>
              <div class="topbar-tools__actions">
                <button class="text-button" id="refresh-button">${iconSvg('refresh', 14)}<span data-i18n="topbar.refresh">Refresh</span></button>
                <div class="lang-toggle" role="group" aria-label="Language" data-i18n-aria-label="topbar.language">
                  <button type="button" data-lang-btn="en" class="is-active" aria-label="English">EN</button>
                  <button type="button" data-lang-btn="ru" aria-label="Русский">RU</button>
                </div>
                <button class="text-button auth-action" id="auth-action">Sign in</button>
              </div>
            </details>
            <button class="button button--primary" id="new-work-order">${iconSvg('plus', 14)}<span data-i18n="topbar.newWo">New work order</span></button>
          </div>
        </header>

        <main class="content">
          <section class="view is-active" data-section="desk">${deskMarkup}</section>
          <section class="view" data-section="incidents">${incidentWorkspaceMarkup}</section>
          <section class="view" data-section="dashboard">
            <header class="shift-overview-heading"><div><h2 data-i18n="staff.shiftBrief">Shift briefing</h2><p id="hero-summary"></p></div><time id="hero-time"></time></header>
            <div class="overview-columns">
              <section class="overview-records">
                <div class="panel__header"><h3 data-i18n="staff.reviewFirst">Open work by priority</h3><button class="text-button" data-go="workOrders" data-i18n="staff.openRegister">Open register</button></div>
                <div id="recent-work-orders" class="compact-list"></div>
                <div class="panel__header"><h3 data-i18n="staff.interruptions">Service interruptions</h3><button class="text-button" data-go="outages" data-i18n="staff.openOutages">Open outages</button></div>
                <div id="dashboard-outages" class="brief-list"></div>
              </section>
              <aside class="overview-support">
                <div class="metrics" id="metrics"></div>
                <div class="panel__header"><h3 data-i18n="staff.fieldTeams">Field teams</h3><button class="text-button" data-go="crews" id="crew-availability"></button></div>
                <div id="crew-summary" class="crew-summary"></div>
                <div class="panel__header"><h3 data-i18n="staff.communications">Communications</h3><button class="text-button" data-go="messages" data-i18n="staff.openInbox">Open inbox</button></div><div id="dashboard-communications" class="brief-list"></div>
                <div class="panel__header"><h3 data-i18n="staff.maintenance">Maintenance</h3><button class="text-button" data-go="assets" data-i18n="staff.openRegistry">Open assets</button></div><div id="dashboard-assets" class="brief-list"></div>
              </aside>
            </div>
          </section>

          <section class="view" data-section="workOrders">
            <div class="toolbar">
              <label class="search"><span>⌕</span><input id="work-order-search" type="search" placeholder="Search reference, address, or reporter" /></label>
              ${filterMenu('register-filter-menu', `<label class="filter"><span data-i18n="comm.statusFilter">Status</span><select id="work-order-status"><option value="all" data-i18n="incident.allStatuses">All statuses</option></select></label>
              <label class="filter"><span data-i18n="analytics.priority">Priority</span><select id="work-order-priority"><option value="all" data-i18n="incident.allPriorities">All priorities</option></select></label>`)}
              <button type="button" class="button button--secondary" data-workflow-queue data-i18n="workflow.queue">Workflow queue</button>
            </div>
            <div class="record-register">
              <article class="panel table-panel">
                <div class="table-heading"><strong id="work-order-result-count"></strong></div>
                <div class="table-scroll"><table><thead><tr><th>Issue and location</th><th>Reference</th><th>Priority</th><th>Status</th><th class="record-column-secondary">Crew</th><th class="record-column-secondary">Updated</th></tr></thead><tbody id="work-orders-table"></tbody></table></div>
                <div class="empty-state" id="work-orders-empty"><strong>No matching work orders</strong><p>Adjust the filters or create a new report.</p></div>
              </article>
              <aside class="record-inspector" id="work-order-inspector" aria-label="Selected work order"></aside>
            </div>
          </section>

          <section class="view" data-section="messages">
            <div class="comm-mode-switch" role="tablist">
              <button type="button" class="is-active" data-comm-pane="omnichannel" data-i18n="comm.tab.omnichannel">Omnichannel Inbox (Telegram / Phone / App)</button>
              <button type="button" data-comm-pane="legacy" data-i18n="comm.tab.legacy">Work Order & Support Threads</button>
            </div>
            <div id="comm-pane-omnichannel">${commCenterMarkup}</div>
            <div class="communications-layout" id="comm-pane-legacy" hidden>
              <aside class="panel conversation-panel">
                <div class="panel__header"><div><h3>Conversations</h3><p>Clients, dispatchers, and crews</p></div><span class="mini-status" id="conversation-unread-summary"></span></div>
                <div class="conversation-mode" role="tablist" aria-label="Conversation type"><button type="button" class="is-active" data-conversation-mode="work_order">Reports</button><button type="button" data-conversation-mode="support">General support</button></div>
                <label class="conversation-search"><span>⌕</span><input id="conversation-search" type="search" placeholder="Search report or customer" /></label>
                <div class="conversation-list" id="conversation-list"></div>
              </aside>
              <article class="panel chat-panel">
                <div class="chat-panel__header"><div><h3 id="chat-title">Select a conversation</h3><p id="chat-subtitle">Messages stay inside the operations workspace.</p></div><div class="inline-actions"><button class="text-button" id="toggle-support-thread" hidden>Close conversation</button><button class="text-button" id="open-chat-work-order" hidden>Open work order</button></div></div>
                <div class="chat-messages" id="chat-messages"><div class="chat-placeholder"><strong>No conversation selected</strong><p>Choose a customer report to review its message history.</p></div></div>
                <div class="chat-composer" id="chat-composer" hidden>
                  <textarea id="chat-input" rows="2" maxlength="2000" placeholder="Write an update for the customer or field crew"></textarea>
                  <div><label id="chat-visibility-control">Visibility <select id="chat-visibility"><option value="shared">Client and crew</option><option value="internal">Staff and crew only</option></select></label><button class="button button--primary" id="send-chat-message">Send message</button></div>
                </div>
              </article>
            </div>
          </section>

          <section class="view" data-section="customers">

            <div class="toolbar account-directory-toolbar">
              <label class="search"><span aria-hidden="true">⌕</span><input id="customer-search" type="search" autocomplete="off" placeholder="Account number, customer, address, phone, or meter" /></label>
              ${filterMenu('subscriber-filter-menu', `<label class="filter"><span data-i18n="comm.statusFilter">Status</span><select id="customer-status"><option value="all" data-i18n="incident.allStatuses">All statuses</option><option value="active" data-i18n="filters.active">Active</option><option value="past_due" data-i18n="filters.pastDue">Past due</option><option value="disconnected" data-i18n="filters.disconnected">Disconnected</option><option value="closed">Closed</option></select></label>
              <label class="filter"><span data-i18n="filters.attention">Attention</span><select id="customer-attention"><option value="all" data-i18n="filters.any">Any</option><option value="balance" data-i18n="filters.balance">Outstanding balance</option><option value="open_reports" data-i18n="filters.openReports">Open reports</option><option value="missing_meter" data-i18n="filters.missingMeter">Missing meter</option></select></label>`)}
            </div>
            <details class="directory-totals"><summary data-i18n="staff.directoryTotals">Directory totals and billing coverage</summary>
              <div class="account-directory-summary" id="account-directory-summary" aria-live="polite"></div>
            </details>
            <div class="account-directory-layout">
              <article class="panel account-results-panel" id="account-results-panel">
                <div class="table-heading"><strong id="customer-result-count">Loading accounts…</strong></div>
                <div class="service-account-results" id="service-account-results" role="list"></div>
                <div class="empty-state" id="customers-empty"><strong>No service accounts found</strong><p>Try the start of an account number, customer name, address, or meter serial.</p></div>
                <footer class="account-pagination"><span id="account-page-label">Page 1</span><div><button class="button button--secondary" id="account-previous" type="button">Previous</button><button class="button button--secondary" id="account-next" type="button">Next</button></div></footer>
              </article>
              <aside class="panel account-detail-panel" id="account-detail" aria-live="polite">
                <div class="account-detail-placeholder"><strong>Select a service account</strong><p>Account, contact, meter, balance, and recent report details appear here.</p></div>
              </aside>
            </div>
          </section>

          <section class="view" data-section="outages">
            <div class="toolbar">
              <label class="filter"><span data-i18n="register.interruptionStatus">Interruption status</span><select id="outage-register-filter">
                <option value="current" data-i18n="register.currentOutages">Active and scheduled</option>
                <option value="active" data-i18n="outage.status.active">Active</option>
                <option value="scheduled" data-i18n="outage.status.scheduled">Scheduled</option>
                <option value="history" data-i18n="register.outageHistory">Restored and cancelled</option>
                <option value="all" data-i18n="register.allOutages">All interruptions</option>
              </select></label>
              <button class="button button--primary" id="new-outage" data-i18n="register.newOutage">New outage</button>
            </div>
            <div class="record-register outage-register">
              <article class="panel table-panel">
                <div class="table-heading"><strong id="outage-result-count"></strong></div>
                <div class="table-scroll"><table class="outage-table"><thead><tr>
                  <th data-i18n="register.interruption">Interruption</th><th data-i18n="register.status">Status</th>
                  <th data-i18n="register.restorationEta">Restoration time</th><th data-i18n="register.addresses">Addresses</th>
                </tr></thead><tbody id="outages-table"></tbody></table></div>
                <div class="empty-state" id="outages-empty"><strong data-i18n="register.noOutages">No interruptions in this view</strong></div>
              </article>
              <aside class="record-inspector outage-inspector" id="outage-inspector" aria-label="Selected interruption"></aside>
            </div>
          </section>

          <section class="view" data-section="shifts">${shiftsViewMarkup}</section>

          <section class="view view--map" data-section="network">${gisWorkstationMarkup}</section>

          <section class="view assets-view" data-section="assets">
            <div class="workspace-tabs asset-workspace-tabs" id="asset-workspace-tabs" role="tablist" aria-label="Asset workspaces" data-i18n-aria-label="assets.workspaces">
              <button type="button" id="asset-tab-register" role="tab" aria-controls="asset-register" aria-selected="true" data-i18n="assets.catalog">Asset register</button>
              <button type="button" id="asset-tab-maintenance" role="tab" aria-controls="asset-maintenance" aria-selected="false" data-i18n="assets.maintenance">Maintenance planning</button>
            </div>
            <div id="asset-register" role="tabpanel" aria-labelledby="asset-tab-register">
            <div class="registry-summary" id="asset-summary" aria-live="polite"></div>
            <div class="toolbar toolbar--registry">
              <label class="search"><span>⌕</span><input id="asset-search" type="search" placeholder="Search asset code, name, or address" /></label>
              ${filterMenu('asset-filter-menu', `<label class="filter"><span data-i18n="filters.type">Type</span><select id="asset-type"><option value="all" data-i18n="filters.allTypes">All types</option></select></label>
              <label class="filter"><span data-i18n="filters.condition">Condition</span><select id="asset-condition"><option value="all" data-i18n="filters.allConditions">All conditions</option></select></label>`)}
              <button class="button button--primary" id="new-asset" type="button" data-i18n="assets.register">Register asset</button>
            </div>
            <article class="panel table-panel">
              <div class="table-heading"><strong id="asset-result-count">0 assets</strong><span>Open an asset to review service history</span></div>
              <div class="table-scroll"><table class="asset-table"><thead><tr><th>Asset</th><th>Type</th><th>Condition</th><th>Status</th><th>Location</th><th>Last inspection</th><th>Next service</th><th>History</th></tr></thead><tbody id="assets-table"></tbody></table></div>
              <div class="empty-state" id="assets-empty"><strong>No matching assets</strong><p>Register pipes, valves, hydrants, pumps, meters, and other network equipment.</p></div>
            </article>
            </div>
            <div id="asset-maintenance" role="tabpanel" aria-labelledby="asset-tab-maintenance" hidden>
              ${pmPanelMarkup}
            </div>
          </section>

          <section class="view" data-section="crews">
            <div class="crew-dispatch-summary" id="crew-dispatch-summary" aria-live="polite"></div>
            <div class="crew-operations">
              <aside class="panel crew-control-panel">
                <div class="panel__header"><div><h3>Field teams</h3><p>Select a crew before dispatching work</p></div><button class="text-button" id="new-crew" type="button" hidden>Add crew</button></div>
                <div class="crew-control-list" id="crew-control-list"></div>
                <section class="crew-active-work" id="crew-active-work"></section>
              </aside>
              <article class="panel dispatch-queue-panel">
              <div class="panel__header"><div><h3>Awaiting field assignment</h3><p>Preview a job on the map, then dispatch the selected crew</p></div><span class="mini-status" id="dispatch-queue-count"></span></div>
              <div class="dispatch-queue" id="dispatch-queue"></div>
              <div class="empty-state" id="dispatch-queue-empty"><strong>No work is waiting for a crew</strong><p>New and triaged reports without an assignment appear here.</p></div>
            </article>
            </div>
            <details class="panel crew-map-panel" id="crew-position-panel"><summary data-i18n="staff.positions">Crew positions and dispatch map</summary>
                <div class="panel__header"><div><h3>Live crew map</h3><p id="crew-map-caption">Latest opt-in field positions and active jobs</p></div><span class="mini-status" id="crew-location-count"></span></div>
                <div class="crew-dispatch-map" id="crew-dispatch-map"></div>
                <div class="crew-map-legend"><span><i class="crew-map-key crew-map-key--crew"></i>Field crew</span><span><i class="crew-map-key crew-map-key--job"></i>Awaiting dispatch</span><span><i class="crew-map-key crew-map-key--route"></i>Dispatch preview</span></div>
              </details>
          </section>

          <section class="view" data-section="analytics">
            <div class="analytics-toolbar">
              <div><h2 data-i18n="analytics.title">Operational reporting</h2><p id="analytics-range"></p></div>
              <div class="analytics-toolbar__controls">
                <label class="filter"><span data-i18n="analytics.period">Period</span><select id="analytics-period"><option value="1" data-i18n="analytics.today">Today</option><option value="7" data-i18n="analytics.last7">Last 7 days</option><option value="30" selected data-i18n="analytics.last30">Last 30 days</option><option value="90" data-i18n="analytics.last90">Last 90 days</option></select></label>
                ${filterMenu('analytics-filter-menu', `<label class="filter"><span data-i18n="analytics.priority">Priority</span><select id="analytics-priority"><option value="all" data-i18n="analytics.allPriorities">All priorities</option><option value="critical" data-i18n="analytics.critical">Critical</option><option value="high" data-i18n="priority.high">High</option><option value="normal" data-i18n="priority.normal">Normal</option><option value="low" data-i18n="priority.low">Low</option></select></label>
                <label class="filter"><span data-i18n="analytics.category">Category</span><select id="analytics-category"><option value="all" data-i18n="analytics.allCategories">All categories</option></select></label>`)}
                <button type="button" class="button button--secondary button--sm" id="export-analytics-csv">${iconSvg('download', 13)}<span data-i18n="analytics.csv">Export CSV</span></button>
                <button type="button" class="button button--ghost button--sm" id="export-analytics-json" data-i18n="analytics.json">Export JSON</button>
              </div>
            </div>
            <div id="analytics-status" class="analytics-status" role="status"></div>
            <div id="analytics-content" class="analytics-workspace" hidden>
              <div class="analytics-main">
                <div class="workspace-tabs" id="analytics-tabs" role="tablist" aria-label="Reporting topics" data-i18n-aria-label="analytics.tabs">
                  <button type="button" role="tab" id="analytics-tab-demand" aria-controls="analytics-demand" aria-selected="true" data-i18n="analytics.demand">Demand</button>
                  <button type="button" role="tab" id="analytics-tab-response" aria-controls="analytics-response" aria-selected="false" data-i18n="analytics.response">Response and SLA</button>
                  <button type="button" role="tab" id="analytics-tab-restoration" aria-controls="analytics-restoration" aria-selected="false" data-i18n="analytics.restoration">Service restoration</button>
                  <button type="button" role="tab" id="analytics-tab-capacity" aria-controls="analytics-capacity" aria-selected="false" data-i18n="analytics.capacity">Crews and maintenance</button>
                  <button type="button" role="tab" id="analytics-tab-geography" aria-controls="analytics-geography" aria-selected="false" data-i18n="analytics.geography">Service geography</button>
                </div>
                <div class="analytics-topic" id="analytics-demand" role="tabpanel" aria-labelledby="analytics-tab-demand">
              <article class="analytics-report analytics-trend">
                <div class="panel__header"><div><h3 data-i18n="analytics.volume">Work orders received and completed</h3><p data-i18n="analytics.dailyTimezone">Daily totals in the organization’s timezone</p></div><div class="chart-legend"><span><i class="chart-key chart-key--received"></i>Received</span><span><i class="chart-key chart-key--resolved"></i>Completed</span></div></div>
                <div class="volume-chart" id="volume-chart"></div>
                <details class="analytics-chart-data">
                  <summary data-i18n="analytics.showDaily">View daily counts and records</summary>
                  <div class="table-scroll"><table><thead><tr><th data-i18n="analytics.date">Date</th><th data-i18n="analytics.received">Received</th><th data-i18n="analytics.completed">Completed</th></tr></thead><tbody id="analytics-daily-table"></tbody></table></div>
                </details>
              </article>
              <article class="analytics-report analytics-demand"><div class="panel__header"><div><h3 data-i18n="analytics.categoryDemand">Demand by category</h3></div></div><div class="breakdown" id="category-breakdown"></div></article>
                </div>
                <div class="analytics-topic" id="analytics-response" role="tabpanel" aria-labelledby="analytics-tab-response" hidden>
              <div class="analytics-metrics" id="analytics-response-metrics"></div>
              <article class="analytics-report analytics-sla">
                <div class="panel__header"><div><h3 data-i18n="analytics.slaPerformance">Service-level performance</h3><p data-i18n="analytics.slaHelp">Priority defaults shown. Configured category targets apply when available.</p></div></div>
                <div class="table-scroll"><table><thead><tr><th data-i18n="analytics.priority">Priority</th><th data-i18n="analytics.target">Target</th><th data-i18n="analytics.received">Received</th><th data-i18n="analytics.completed">Completed</th><th data-i18n="analytics.withinTarget">Within target</th><th data-i18n="analytics.openBreaches">Open breaches</th></tr></thead><tbody id="sla-table"></tbody></table></div>
              </article>
                </div>
                <div class="analytics-topic" id="analytics-restoration" role="tabpanel" aria-labelledby="analytics-tab-restoration" hidden>
              <div class="analytics-metrics" id="analytics-restoration-metrics"></div>
              <article class="analytics-report">
                <div class="panel__header"><div><h3 data-i18n="analytics.incidentStatus">Incidents by status</h3></div></div>
                <div class="breakdown" id="analytics-incident-breakdown"></div>
              </article>
                </div>
                <div class="analytics-topic" id="analytics-capacity" role="tabpanel" aria-labelledby="analytics-tab-capacity" hidden>
              <article class="analytics-report analytics-workload"><div class="panel__header"><div><h3 data-i18n="analytics.crewWorkload">Field crew workload</h3></div></div><div class="table-scroll"><table><thead><tr><th data-i18n="analytics.crew">Crew</th><th data-i18n="analytics.shift">Shift</th><th data-i18n="analytics.status">Status</th><th data-i18n="analytics.active">Active</th><th>Resolved</th></tr></thead><tbody id="crew-workload-table"></tbody></table></div></article>
              <article class="analytics-report analytics-backlog">
                <div class="panel__header"><div><h3 data-i18n="analytics.assetMaintenance">Asset maintenance</h3></div></div>
                <div id="backlog-summary"></div>
              </article>
                </div>
                <div class="analytics-topic" id="analytics-geography" role="tabpanel" aria-labelledby="analytics-tab-geography" hidden>
              <article class="analytics-report"><div class="panel__header"><div><h3 data-i18n="analytics.geographic">Geographic distribution</h3><p data-i18n="analytics.geoHelp">Operational volume by service district</p></div></div><div class="table-scroll"><table><thead><tr><th data-i18n="analytics.district">District</th><th data-i18n="analytics.total">Total</th><th data-i18n="analytics.open">Open</th><th data-i18n="analytics.critical">Critical</th></tr></thead><tbody id="district-distribution-table"></tbody></table></div></article>
              <article class="analytics-report"><div class="panel__header"><div><h3 data-i18n="analytics.repeated">Repeated failure locations</h3><p data-i18n="analytics.repeatedHelp">Addresses with 2 or more reports in the period</p></div></div><div class="table-scroll"><table><thead><tr><th data-i18n="analytics.address">Address</th><th data-i18n="analytics.district">District</th><th data-i18n="analytics.reports">Reports</th><th data-i18n="analytics.categories">Categories</th></tr></thead><tbody id="repeated-failures-table"></tbody></table></div></article>
                </div>
              </div>
              <aside class="analytics-now" aria-labelledby="analytics-now-heading">
                <h3 id="analytics-now-heading" data-i18n="analytics.now">Current operations</h3>
                <div id="analytics-kpis"></div>
              </aside>
            </div>
          </section>

          <section class="view" data-section="archive">
            <div class="archive-toolbar"><div class="workspace-tabs" id="archive-tabs" role="tablist" data-i18n-aria-label="staff.archive" aria-label="Archive">
              <button type="button" role="tab" id="archive-orders-tab" aria-controls="archive-orders-panel" aria-selected="true" data-i18n="staff.completedOrders">Completed work orders</button>
              <button type="button" role="tab" id="archive-outages-tab" aria-controls="archive-outages-panel" aria-selected="false" data-i18n="staff.resolvedOutages">Resolved outages</button>
            </div><label class="search"><input type="search" id="archive-search" data-i18n-aria-label="staff.searchArchive" data-i18n-placeholder="staff.searchArchive" placeholder="Search archived records" /></label></div>
              <article role="tabpanel" id="archive-orders-panel" aria-labelledby="archive-orders-tab" class="panel table-panel"><div class="table-heading"><strong id="archive-work-order-count">Completed work orders</strong></div><div class="table-scroll"><table><thead><tr><th data-i18n="filters.location">Location</th><th data-i18n="analytics.category">Category</th><th data-i18n="comm.statusFilter">Status</th><th data-i18n="desk.fieldCrew">Field crew</th><th data-i18n="filters.completed">Completed</th></tr></thead><tbody id="archive-work-orders"></tbody></table></div></article>
              <article role="tabpanel" id="archive-outages-panel" aria-labelledby="archive-outages-tab" class="panel table-panel" hidden><div class="table-heading"><strong id="archive-outage-count">Resolved outages</strong></div><div class="table-scroll"><table><thead><tr><th>Incident</th><th>Affected area</th><th>Customers</th><th>Started</th><th>Resolved</th></tr></thead><tbody id="archive-outages"></tbody></table></div></article>
          </section>

          <section class="view" data-section="settings">
            <div class="workspace-tabs" id="preference-tabs" role="tablist" aria-label="Preferences" data-i18n-aria-label="staff.preferences">
              <button type="button" role="tab" id="prefs-account-tab" aria-selected="true" aria-controls="prefs-account" data-i18n="staff.account">Account and language</button>
              <button type="button" role="tab" id="prefs-alerts-tab" aria-selected="false" aria-controls="prefs-alerts" data-i18n="staff.notifications">Notifications</button>
            </div>
            <div role="tabpanel" id="prefs-account" aria-labelledby="prefs-account-tab" class="preference-page">
              <article class="panel preference-section">
                <div class="preference-section__header"><div><h3>Account</h3><p>Your signed-in identity and this workstation’s connection.</p></div><span class="setting-state" id="storage-state">Demo data active</span></div>
                <dl class="account-details"><div><dt>Name</dt><dd id="settings-account-name">Demo Dispatcher</dd></div><div><dt>Role</dt><dd id="settings-account-role">Dispatcher</dd></div><div><dt>Workspace</dt><dd id="settings-account-workspace">Local demo</dd></div></dl>
                <div class="inline-actions"><button class="button button--secondary" id="connect-button">Sign in to shared workspace</button><button class="button button--ghost" id="reset-demo-button">Reset demo data</button><button class="button button--secondary" type="button" data-workspace-connection data-i18n="connection.settings" hidden>Workspace connection</button></div>
              </article>
              <article class="panel preference-section">
                <div class="preference-section__header"><div><h3>Interface language · Язык интерфейса</h3><p>Override your workstation display language without changing the organization’s regional settings.</p></div></div>
                <div class="inline-actions">
                  <button class="button button--secondary" type="button" data-lang-btn="en">English (Default)</button>
                  <button class="button button--secondary" type="button" data-lang-btn="ru">Русский</button>
                </div>
              </article>
              <article class="panel preference-section">
                <div class="preference-section__header"><div><h3>Desktop security & GPS policy</h3><p>Dispatchers operate at fixed desks (no dispatcher GPS tracking). Field crews share shift-scoped opt-in GPS only. Isolated Electron renderer & OS-encrypted drafts active.</p></div></div>
              </article>
            </div>
            <div role="tabpanel" id="prefs-alerts" aria-labelledby="prefs-alerts-tab" class="preference-page" hidden>
              <article class="panel preference-section">
                <div class="preference-section__header"><div><h3>Notifications</h3><p>Choose which operational updates appear in your account.</p></div></div>
                <form id="notification-preferences-form" class="preference-options">
                  <label><span><strong>Outage alerts</strong><small>New and changed customer interruptions</small></span><input name="outageAlerts" type="checkbox" checked /></label>
                  <label><span><strong>Report updates</strong><small>Assignments, status changes, and completion</small></span><input name="reportUpdates" type="checkbox" checked /></label>
                  <label><span><strong>Message alerts</strong><small>Client, dispatcher, and support replies</small></span><input name="messageAlerts" type="checkbox" checked /></label>
                  <div class="preference-save"><span id="notification-preferences-state">Sign in to synchronize preferences.</span><button class="button button--secondary" type="submit">Save preferences</button></div>
                </form>
              </article>
            </div>
          </section>

          <section class="view" data-section="admin">
            <div class="admin-layout">
              <div class="admin-task-nav" id="admin-task-nav" role="tablist" aria-label="Administration sections" aria-orientation="vertical" data-i18n-aria-label="admin.nav.label">
                <button type="button" id="admin-tab-organization" role="tab" aria-controls="admin-panel-organization" aria-selected="true" data-i18n="admin.nav.organization">Organization and region</button>
                <button type="button" id="admin-tab-access" role="tab" aria-controls="admin-panel-access" aria-selected="false" data-i18n="admin.nav.access">Users and access</button>
                <button type="button" id="admin-tab-territories" role="tab" aria-controls="admin-panel-territories" aria-selected="false" data-i18n="admin.nav.territories">Service territories</button>
                <button type="button" id="admin-tab-workflow" role="tab" aria-controls="admin-panel-workflow" aria-selected="false" data-i18n="admin.nav.workflow">Workflows and templates</button>
                <button type="button" id="admin-tab-categories" role="tab" aria-controls="admin-panel-categories" aria-selected="false" data-i18n="admin.nav.categories">Categories and SLA</button>
                <button type="button" id="admin-tab-datasets" role="tab" aria-controls="admin-panel-datasets" aria-selected="false" data-i18n="admin.nav.datasets">GIS and addresses</button>
                <button type="button" id="admin-tab-providers" role="tab" aria-controls="admin-panel-providers" aria-selected="false" data-i18n="admin.nav.providers">Communication providers</button>
                <button type="button" id="admin-tab-audit" role="tab" aria-controls="admin-panel-audit" aria-selected="false" data-i18n="admin.nav.audit">Audit history</button>
                <button type="button" id="admin-tab-system" role="tab" aria-controls="admin-panel-system" aria-selected="false" data-i18n="admin.nav.system">Health and backup</button>
              </div>
              <div class="admin-task-content">
                <section class="admin-task" id="admin-panel-organization" role="tabpanel" aria-labelledby="admin-tab-organization">
                  <article class="admin-section service-area-admin">
                <div class="admin-section__header"><div><h3 data-i18n="admin.nav.organization">Organization and region</h3><p data-i18n="admin.regionHelp">These defaults apply across the organization.</p></div></div>
                <form id="deployment-form" class="deployment-form deployment-form--simple">
                  <label><span>Quick-start preset</span><select name="profile"><option value="custom">Custom service territory</option><option value="clearwater">Clearwater Basin · Pacific Coast (Fictional Demo)</option><option value="rudny">Rudny · Kostanay Region, Kazakhstan (Reference Demo)</option><option value="london">Thames District · London, UK</option><option value="berlin">Berlin-Mitte · Germany</option><option value="almaty">Almaty · Kazakhstan</option></select></label>
                  <label><span>Primary city / service area</span><input name="name" required maxlength="80" /></label>
                  <label><span>Country</span><input name="country" maxlength="80" placeholder="e.g. United States, Germany, Kazakhstan" /></label>
                  <label><span>Region / state / province</span><input name="region" maxlength="120" /></label>
                  <label><span>Organization timezone (IANA)</span><input name="timezone" required maxlength="60" placeholder="UTC, America/Los_Angeles, Europe/Berlin, Asia/Qostanay" /></label>
                  <label><span>Default language</span><select name="defaultLanguage"><option value="en">English (en)</option><option value="ru">Русский (ru)</option></select></label>
                  <label><span>Currency (ISO 4217)</span><input name="currency" required minlength="3" maxlength="3" pattern="[A-Za-z]{3}" placeholder="USD" /></label>
                  <label><span>Measurement units</span><select name="measurementSystem"><option value="metric">Metric (m, km, kPa, m³)</option><option value="imperial">Imperial (ft, mi, psi, US gal)</option></select></label>
                  <label><span>Address convention</span><select name="addressFormat"><option value="international">Auto / International</option><option value="number_first">Number first (e.g. 1420 Harbor Way)</option><option value="street_first">Street first (e.g. Hauptstraße 42 / ул. Ленина 107)</option></select></label>
                  <label><span>Shift hours (Start – End)</span><div class="inline-actions"><input name="shiftStart" value="08:00" maxlength="10" style="width:90px" /><input name="shiftEnd" value="20:00" maxlength="10" style="width:90px" /></div></label>
                  <details class="advanced-settings deployment-form__wide"><summary data-i18n="region.terms">Organization terminology</summary><div class="advanced-settings__grid">
                    <label><span data-i18n="region.workOrderLabel">Work orders</span><input name="workOrderLabel" maxlength="60" /></label>
                    <label><span data-i18n="region.crewLabel">Field crews</span><input name="crewLabel" maxlength="60" /></label>
                    <label><span data-i18n="region.districtLabel">District</span><input name="districtLabel" maxlength="60" /></label>
                    <label><span data-i18n="region.waterServiceLabel">Water supply</span><input name="waterServiceLabel" maxlength="60" /></label>
                    <label><span data-i18n="region.sewerServiceLabel">Wastewater</span><input name="sewerServiceLabel" maxlength="60" /></label>
                  </div></details>
                  <details class="advanced-settings deployment-form__wide"><summary>Map provider, coordinates & external GIS overlay</summary><div class="advanced-settings__grid">
                    <label><span>Latitude</span><input name="latitude" type="number" step="any" min="-90" max="90" required /></label>
                    <label><span>Longitude</span><input name="longitude" type="number" step="any" min="-180" max="180" required /></label>
                    <label><span>Map zoom</span><input name="zoom" type="number" min="2" max="20" required /></label>
                    <label class="deployment-form__wide"><span>Map tile provider URL (HTTPS)</span><input name="tileUrl" type="url" placeholder="https://tile.openstreetmap.org/{z}/{x}/{y}.png" /></label>
                    <label class="deployment-form__wide"><span>Tile attribution</span><input name="tileAttribution" maxlength="200" placeholder="© OpenStreetMap contributors" /></label>
                    <label class="deployment-form__wide"><span>ArcGIS FeatureServer layer (optional)</span><input name="networkUrl" type="url" placeholder="https://…/FeatureServer/0" /></label>
                    <label><span>Network source name</span><input name="networkSourceName" maxlength="120" /></label>
                    <label><span>Source documentation (optional)</span><input name="networkSourceUrl" type="url" placeholder="https://…" /></label>
                  </div></details>
                  <div class="deployment-form__actions"><span>Settings sync across all dispatchers and mobile clients for this organization.</span><button class="button button--primary" type="submit">Save organization settings</button></div>
                </form>
              </article>
                </section>
                <section class="admin-task" id="admin-panel-access" role="tabpanel" aria-labelledby="admin-tab-access" hidden>
                  <article class="admin-section admin-users" id="admin-users-card" hidden><div><div class="admin-users__header"><div><h3>Users and access</h3><p>Create staff accounts, assign crew roles, reset credentials, and suspend access.</p></div><button class="button button--primary" id="new-staff-user" type="button">New staff account</button></div><div class="table-scroll"><table><thead><tr><th>User</th><th>Role</th><th>Crew</th><th>Status</th><th>Sessions</th><th>Actions</th></tr></thead><tbody id="admin-users-table"></tbody></table></div></div></article>
                </section>
                ${adminPanels}
                <section class="admin-task" id="admin-panel-system" role="tabpanel" aria-labelledby="admin-tab-system" hidden>
              <div class="admin-system-grid">
                <article class="panel admin-system-card" aria-labelledby="system-health-title">
                  <h3 id="system-health-title" data-i18n="diagnostics.title">System health</h3>
                  <p id="system-health-status" role="status"></p>
                  <dl class="system-health-list" id="system-health-list"></dl>
                  <button type="button" class="text-button" id="system-health-reload" data-i18n="diagnostics.refresh">Refresh health</button>
                </article>
                <article class="admin-system-card">
                  <h3 data-i18n="admin.backupTitle">Database backup</h3>
                  <p data-i18n="admin.backupHelp">Download a consistent workspace database copy for restoration by your server operator.</p>
                  <button type="button" class="button button--secondary" id="admin-download-backup" data-i18n="admin.downloadBackup">Download SQLite backup</button>
                </article>
              </div>
                </section>
              </div>
            </div>
          </section>
        </main>
      </div>
    </div>

    <section class="auth-gate" id="auth-gate" hidden aria-labelledby="auth-gate-title">
      <div class="auth-gate__brand"><img class="brand__mark" src="${brandIconUrl}" alt="" /><strong>AquaOps</strong></div>
      <form class="auth-card" id="login-page-form">
        <div><h1 id="auth-gate-title" data-i18n="connection.signIn">Sign in to AquaOps</h1><p data-sign-in-description data-i18n="connection.signInHelp">Use the account issued by your utility.</p></div>
        <label class="field auth-sign-in-field"><span data-i18n="auth.email">Email</span><input name="email" type="email" autocomplete="username" required /></label>
        <label class="field auth-sign-in-field"><span data-i18n="auth.password">Password</span><input name="password" type="password" autocomplete="current-password" required minlength="12" /></label>
        <p class="form-error auth-sign-in-field" id="login-page-error" role="alert"></p>
        <button type="submit" class="button button--primary auth-sign-in-field" data-i18n="topbar.signIn">Sign in</button>
        <div class="auth-card__divider"><span data-i18n="connection.newUtility">New utility organization?</span></div>
        <button type="button" class="button button--ghost" id="open-organization-onboarding" data-i18n="connection.create">Create organization</button>
        <button type="button" class="button button--primary" id="desktop-demo-entry" data-i18n="connection.demoAction" hidden>Enter demo</button>
        <div class="auth-first-actions" id="workspace-first-actions" hidden>
          <button class="button button--secondary" type="button" id="workspace-first-demo" data-i18n="connection.demoFirst">Explore Clearwater demo</button>
          <button class="button button--ghost" type="button" data-workspace-connection data-i18n="connection.remoteAction">Use an existing server</button>
        </div>
        <p class="connection-status" id="workspace-auth-status" role="status"></p>
      </form>
      <div class="auth-gate__actions">
        <button class="button button--secondary" type="button" id="auth-connection-default" data-workspace-connection data-i18n="connection.settings" hidden>Workspace connection</button>
        <div class="auth-languages" role="group" aria-label="Language / Язык">
          <button class="button button--ghost" type="button" data-auth-language="en" lang="en">English</button>
          <button class="button button--ghost" type="button" data-auth-language="ru" lang="ru">Русский</button>
        </div>
      </div>
    </section>

    ${desktopConnectionMarkup}

    <dialog class="modal" id="organization-dialog">
      <form method="dialog" id="organization-form">
        <header><h2 data-i18n="setup.title">Create a utility workspace</h2><button type="button" class="icon-button" data-close="organization-dialog" data-i18n-aria-label="connection.close" aria-label="Close">×</button></header>
        <p class="login-copy" data-i18n="setup.intro">Enter the organization and first administrator details. You can configure regional settings and communication channels now or later.</p>
        <div class="form-grid">
          <label class="field"><span data-i18n="setup.name">Organization name</span><input name="organizationName" required minlength="2" maxlength="120"  /></label>
          <label class="field"><span data-i18n="setup.slug">Workspace ID</span><input name="organizationSlug" required minlength="3" maxlength="49" pattern="[a-z0-9][a-z0-9\\-]{2,48}"  /><small data-i18n="setup.slugHint">Lowercase letters, numbers, and hyphens</small></label>
          <label class="field"><span data-i18n="setup.owner">Administrator name</span><input name="displayName" required minlength="2" maxlength="120"  /></label>
          <label class="field"><span data-i18n="setup.email">Administrator email</span><input name="email" type="email" autocomplete="username" required maxlength="254" /></label>
          <label class="field field--wide"><span data-i18n="setup.password">Administrator password (min 12 chars)</span><input name="password" type="password" autocomplete="new-password" required minlength="12" /></label>
        </div>
        <details class="advanced-settings" style="margin-top:10px">
          <summary data-i18n="setup.regionDetails">Region, map and starting settings</summary>
          <div class="form-grid" style="margin-top:8px">
            <label class="field"><span data-i18n="setup.city">Primary city / service area</span><input name="city" maxlength="80"  /></label>
            <label class="field"><span data-i18n="setup.country">Country</span><input name="country" maxlength="80"  /></label>
            <label class="field"><span data-i18n="setup.region">Region / state</span><input name="region" maxlength="120"  /></label>
            <label class="field"><span data-i18n="setup.timezone">Timezone (IANA)</span><input name="timezone" maxlength="60" value="UTC" placeholder="America/Los_Angeles, Europe/Berlin, UTC" /></label>
            <label class="field"><span data-i18n="setup.language">Default language</span><select name="defaultLanguage"><option value="en" selected>English (en)</option><option value="ru">Русский (ru)</option></select></label>
            <label class="field"><span data-i18n="setup.currency">Currency (ISO 4217)</span><input name="currency" maxlength="3" value="USD" placeholder="USD, EUR, GBP, KZT" /></label>
            <label class="field"><span data-i18n="setup.measurements">Measurement units</span><select name="measurementSystem"><option value="metric" selected data-i18n="setup.metric">Metric (m, km, kPa, m³)</option><option value="imperial" data-i18n="setup.imperial">Imperial (ft, mi, psi, US gal)</option></select></label>
            <label class="field"><span data-i18n="setup.addressFormat">Address format</span><select name="addressFormat"><option value="international" selected data-i18n="setup.addressAuto">International</option><option value="number_first" data-i18n="setup.numberFirst">Number first (1420 Harbor Way)</option><option value="street_first" data-i18n="setup.streetFirst">Street first (Hauptstraße 42)</option></select></label>
            <label class="field"><span data-i18n="setup.latitude">Map center latitude</span><input name="latitude" type="number" step="any" min="-90" max="90" placeholder="44.6355" /></label>
            <label class="field"><span data-i18n="setup.longitude">Map center longitude</span><input name="longitude" type="number" step="any" min="-180" max="180" placeholder="-123.1220" /></label>
            <label class="field field--wide"><span data-i18n="setup.territories">Initial service territories / cities (comma-separated, optional)</span><input name="territoriesText" maxlength="400"  /></label>
            <label class="field field--wide"><span data-i18n="setup.crews">Initial field crews (comma-separated, optional)</span><input name="crewsText" maxlength="400"  /></label>
            <label class="field field--wide"><span data-i18n="setup.channels">Enabled communication channels</span>
              <div class="inline-actions" style="flex-wrap:wrap;gap:10px;padding-top:4px">
                <label style="display:flex;align-items:center;gap:4px"><input type="checkbox" name="ch_phone" checked /><span data-i18n="setup.phone">Telephone</span></label>
                <label style="display:flex;align-items:center;gap:4px"><input type="checkbox" name="ch_mobile_app" checked /><span data-i18n="setup.mobile">Mobile App</span></label>
                <label style="display:flex;align-items:center;gap:4px"><input type="checkbox" name="ch_email" /><span data-i18n="setup.mail">Email</span></label>
                <label style="display:flex;align-items:center;gap:4px"><input type="checkbox" name="ch_telegram" />Telegram</label>
                <label style="display:flex;align-items:center;gap:4px"><input type="checkbox" name="ch_webhook" />Webhook / CRM</label>
              </div>
            </label>
          </div>
        </details>
        <p class="form-error" id="organization-error" role="alert"></p>
        <footer><span></span><button type="submit" class="button button--primary" data-i18n="setup.submit">Create workspace</button></footer>
      </form>
    </dialog>

    <dialog class="modal" id="work-order-dialog" aria-labelledby="work-order-form-title">
      <form method="dialog" id="work-order-form">
        <input type="hidden" name="id" /><input type="hidden" name="reference" />
        <header><div><h2 id="work-order-form-title">New work order</h2></div><button type="button" class="icon-button" data-close="work-order-dialog" data-i18n-aria-label="workOrder.editor.close" aria-label="Close">×</button></header>
        <div id="intake-draft" class="draft-banner" hidden><span id="intake-draft-status" role="status" data-i18n="workOrder.editor.draftSaved">Draft saved securely.</span> <button type="button" class="text-button" id="discard-intake" data-i18n="workOrder.editor.discardDraft">Discard draft</button></div>
        <div id="work-order-conflict" class="conflict-banner" hidden>
          <strong data-i18n="workOrder.editor.conflictTitle">Concurrent edit detected</strong>
          <span id="work-order-conflict-detail" role="alert"></span>
          <div class="conflict-banner__actions">
            <button type="button" class="button button--primary button--sm" id="wo-conflict-apply" data-i18n="workOrder.editor.applyConflict">Apply my edits to latest revision</button>
            <button type="button" class="button button--ghost button--sm" id="wo-conflict-reload" data-i18n="workOrder.editor.loadLatest">Discard & load latest</button>
          </div>
        </div>
        <div id="intake-history-hint" class="draft-banner" style="background:var(--warning-soft);border-color:var(--warning-border);color:var(--warning)" hidden></div>
        <div class="form-grid">
          <label class="field field--wide"><span data-i18n="workOrder.editor.address">Address or affected area</span><input name="address" required maxlength="240" data-i18n-placeholder="workOrder.editor.addressPlaceholder" placeholder="Street address, intersection, or service area" /></label>
          <label class="field"><span data-i18n="workOrder.editor.service">Service domain</span><select name="serviceDomain"><option value="water_supply" data-i18n="workOrder.editor.water" data-org-term="waterServiceLabel">Water Supply (ХВС)</option><option value="sewer" data-i18n="workOrder.editor.sewer" data-org-term="sewerServiceLabel">Sewer (Водоотведение)</option><option value="general" data-i18n="workOrder.editor.general">General</option></select></label>
          <label class="field"><span data-i18n="workOrder.editor.type">Work type</span><select name="workType"><option value="emergency" data-i18n="workOrder.editor.emergency">Emergency (АВР)</option><option value="routine" data-i18n="workType.routine">Routine</option><option value="inspection" data-i18n="workType.inspection">Inspection</option><option value="corrective" data-i18n="workType.corrective">Corrective</option><option value="preventive" data-i18n="workOrder.editor.preventive">Preventive (ППР)</option><option value="planned_repair" data-i18n="workType.planned_repair">Planned repair</option><option value="replacement" data-i18n="workType.replacement">Replacement</option><option value="follow_up" data-i18n="workType.follow_up">Follow-up</option></select></label>
          <label class="field"><span data-i18n="workOrder.editor.category">Category</span><select name="category"></select></label>
          <div class="field field--wide" id="work-order-template-section">
            <label><span data-i18n="workOrder.editor.template">Template</span> <select name="templateId"></select></label>
            <button type="button" class="button button--secondary button--sm" id="apply-work-order-template" data-i18n="workflow.apply">Apply template</button>
            <small id="work-order-template-details"></small>
          </div>
          <label class="field"><span data-i18n="workOrder.editor.priority">Priority</span><select name="priority"></select></label>
          <label class="field"><span data-i18n="workOrder.editor.status">Status</span><select name="status"></select></label>
          <label class="field"><span data-i18n="workOrder.editor.assignedCrew">Assigned crew</span><select name="assignedCrewId"><option value="" data-i18n="workOrder.editor.unassigned">Unassigned</option></select></label>
          <label class="field"><span data-i18n="workOrder.editor.dispatcher">Responsible dispatcher</span><select name="assignedDispatcherId"><option value="" data-i18n="workOrder.editor.unassigned">Unassigned</option></select></label>
          <label class="field"><span data-i18n="workOrder.editor.asset">Related network asset</span><select name="assetId"><option value="" data-i18n="workOrder.editor.noAsset">No linked asset</option></select></label>
          <label class="field field--wide"><span data-i18n="workOrder.editor.description">Description</span><textarea name="description" required minlength="5" maxlength="2000" rows="3" data-i18n-placeholder="workOrder.editor.descriptionPlaceholder" placeholder="Describe the issue and any immediate risks"></textarea></label>
          <label class="field"><span data-i18n="workOrder.editor.reporter">Reporter name</span><input name="reporterName" maxlength="120" /></label>
          <label class="field"><span data-i18n="workOrder.editor.phone">Reporter phone</span><input name="reporterPhone" maxlength="40" /></label>
          <label class="field"><span data-i18n="workOrder.editor.holdReason">Hold / block reason</span><select name="holdReason"><option value="" data-i18n="workOrder.editor.notOnHold">Not on hold</option><option value="awaiting_parts" data-i18n="workOrder.editor.awaitingParts">Awaiting parts</option><option value="awaiting_equipment" data-i18n="workOrder.editor.awaitingEquipment">Awaiting equipment</option><option value="awaiting_excavation_permit" data-i18n="workOrder.editor.awaitingPermit">Awaiting excavation permit</option><option value="access_denied" data-i18n="workOrder.editor.accessDenied">Access denied</option><option value="awaiting_shutoff" data-i18n="workOrder.editor.awaitingShutoff">Awaiting valve shutoff</option><option value="weather" data-i18n="workOrder.editor.weather">Weather</option><option value="other" data-i18n="workOrder.editor.otherHold">Other</option></select></label>
          <label class="field"><span data-i18n="workOrder.editor.equipment">Equipment required</span><input name="equipmentRequired" maxlength="500" data-i18n-placeholder="workOrder.editor.equipmentPlaceholder" placeholder="Excavator, pump, clamp DN250" /></label>
          <label class="field"><span data-i18n="workOrder.editor.latitude">Latitude</span><input name="latitude" type="number" step="any" min="-90" max="90" /></label>
          <label class="field"><span data-i18n="workOrder.editor.longitude">Longitude</span><input name="longitude" type="number" step="any" min="-180" max="180" /></label>
          <label class="field field--wide"><span data-i18n="workOrder.editor.materials">Materials used</span><input name="materialsUsed" maxlength="1000" data-i18n-placeholder="workOrder.editor.materialsPlaceholder" placeholder="Pipes, clamps, valves, fittings used in repair" /></label>
          <label class="field field--wide"><span data-i18n="workOrder.editor.observations">Field observations & resolution notes</span><textarea name="resolutionNotes" rows="2" maxlength="2000" data-i18n-placeholder="workOrder.editor.observationsPlaceholder" placeholder="Findings, pressure check, and completion summary"></textarea></label>
        </div>
        <section class="case-attachments" id="work-order-attachments" hidden>
          <div class="case-communication__header"><div><h3 data-i18n="workOrder.editor.evidence">Evidence and documents</h3><p data-i18n="workOrder.editor.evidenceFormats">JPEG, PNG, WebP, or PDF · maximum 8 MB</p></div><label class="attachment-upload"><span data-i18n="workOrder.editor.addFile">Add file</span><input id="attachment-input" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" /></label></div>
          <div class="attachment-list" id="attachment-list"></div>
        </section>
        <section class="case-communication" id="work-order-communication" hidden>
          <div class="case-communication__header"><div><h3 data-i18n="workOrder.editor.conversation">Report conversation</h3><p data-i18n="workOrder.editor.conversationHelp">Shared messages are visible to the client and assigned crew.</p></div><span id="case-message-count"></span></div>
          <div class="case-messages" id="case-messages"></div>
          <div class="case-composer"><textarea id="case-message-input" aria-label="Message" data-i18n-aria-label="comm.message" rows="2" maxlength="2000" data-i18n-placeholder="workOrder.editor.messagePlaceholder" placeholder="Send an operational update"></textarea><select id="case-message-visibility" aria-label="Message visibility" data-i18n-aria-label="comm.visibility"><option value="shared" data-i18n="workOrder.editor.messageShared">Client and crew</option><option value="internal" data-i18n="workOrder.editor.messageInternal">Staff and crew only</option></select><button type="button" class="button button--secondary" id="send-case-message" data-i18n="workOrder.editor.send">Send</button></div>
        </section>
        <div class="assignment-recommendation" id="assignment-recommendation" hidden></div>
        <footer><p class="form-note" data-i18n="workOrder.editor.coordinatesHelp">Coordinates are optional. Use the service-area center for quick placement.</p><button type="button" class="button button--ghost" id="use-city-center" data-i18n="workOrder.editor.useMapCenter">Use map center</button><button type="button" class="button button--secondary" id="auto-route" data-i18n="workOrder.editor.autoRoute" hidden>Auto-route dispatcher</button><button type="button" class="button button--secondary" id="auto-assign" data-i18n="workOrder.editor.autoAssign" hidden>Auto-assign crew</button><button type="submit" class="button button--primary" data-i18n="workOrder.editor.save">Save work order</button></footer>
      </form>
    </dialog>

    <dialog class="modal" id="asset-dialog">
      <form method="dialog" id="asset-form">
        <input type="hidden" name="id" />
        <header><div><h2 id="asset-form-title">Register asset</h2></div><button type="button" class="icon-button" data-close="asset-dialog" aria-label="Close">×</button></header>
        <div class="form-grid">
          <label class="field"><span>Asset code</span><input name="code" required maxlength="80" placeholder="VALVE-042" /></label>
          <label class="field"><span>Type</span><select name="type"></select></label>
          <label class="field field--wide"><span>Name</span><input name="name" required maxlength="160" placeholder="Distribution valve at Oak and 3rd" /></label>
          <label class="field"><span>Condition</span><select name="condition"></select></label>
          <label class="field"><span>Operational status</span><select name="status"></select></label>
          <label class="field field--wide"><span>Address or network location</span><input name="address" maxlength="240" /></label>
          <label class="field"><span>Installed</span><input name="installedAt" type="date" /></label>
          <label class="field"><span>Last inspection</span><input name="lastInspectedAt" type="date" /></label>
          <label class="field"><span>Next service</span><input name="nextServiceAt" type="date" /></label>
          <label class="field"><span><span data-i18n="assets.ratedPressure">Rated pressure</span> (<span data-asset-unit="ratedPressureKpa"></span>)</span><input name="ratedPressureKpa" type="number" min="0" step="any" /></label>
          <label class="field"><span><span data-i18n="assets.storageCapacity">Storage capacity</span> (<span data-asset-unit="storageCapacityM3"></span>)</span><input name="storageCapacityM3" type="number" min="0" step="any" /></label>
          <label class="field"><span>Latitude</span><input name="latitude" type="number" step="any" min="-90" max="90" /></label>
          <label class="field"><span>Longitude</span><input name="longitude" type="number" step="any" min="-180" max="180" /></label>
          <label class="field field--wide"><span>Technical notes</span><textarea name="notes" rows="3" maxlength="2000"></textarea></label>
        </div>
        <section class="asset-history" id="asset-history" hidden>
          <div class="case-communication__header"><div><h3>Inspection and maintenance history</h3><p>Every field action remains attached to the infrastructure record.</p></div></div>
          <div class="asset-event-list" id="asset-event-list"></div>
          <div class="asset-event-composer">
            <select id="asset-event-type"><option value="inspection">Inspection</option><option value="maintenance">Maintenance</option><option value="repair">Repair</option><option value="replacement">Replacement</option><option value="incident">Incident</option><option value="note">Note</option></select>
            <input id="asset-event-summary" maxlength="240" placeholder="Short result or action" />
            <button class="button button--secondary" id="add-asset-event" type="button">Add history entry</button>
          </div>
        </section>
        <footer><span class="form-note">Use stable asset codes from your GIS or maintenance program.</span><button type="submit" class="button button--primary">Save asset</button></footer>
      </form>
    </dialog>

    <dialog class="modal modal--compact" id="crew-dialog">
      <form method="dialog" id="crew-form">
        <input type="hidden" name="id" />
        <header><div><h2 id="crew-form-title">Add field crew</h2></div><button type="button" class="icon-button" data-close="crew-dialog" aria-label="Close">×</button></header>
        <div class="form-grid">
          <label class="field field--wide"><span>Team name</span><input name="name" required minlength="2" maxlength="120" /></label>
          <label class="field"><span>Status</span><select name="status"><option value="available">Available</option><option value="assigned">Assigned</option><option value="en_route">En route</option><option value="on_site">On site</option><option value="offline">Offline</option></select></label>
          <label class="field"><span>Members</span><input name="members" type="number" min="0" max="100" value="2" /></label>
          <label class="field"><span>Crew lead</span><input name="lead" maxlength="120" /></label>
          <label class="field"><span>Vehicle</span><input name="vehicle" maxlength="80" /></label>
          <label class="field"><span>Shift name</span><input name="shiftName" maxlength="80" placeholder="Day shift" /></label>
          <label class="field"><span>Home district</span><input name="homeDistrict" maxlength="120" placeholder="Central" /></label>
          <label class="field field--wide"><span data-i18n="workflow.crewSkills">Crew skills (comma-separated)</span><input name="skills" maxlength="1000" /></label>
          <label class="field"><span>Shift start</span><input name="shiftStart" type="time" value="08:00" /></label>
          <label class="field"><span>Shift end</span><input name="shiftEnd" type="time" value="20:00" /></label>
        </div>
        <footer><span></span><button type="submit" class="button button--primary">Save crew</button></footer>
      </form>
    </dialog>

    <dialog class="modal" id="outage-dialog">
      <form method="dialog" id="outage-form">
        <input type="hidden" name="id" />
        <header><div><h2 id="outage-form-title">New outage</h2></div><button type="button" class="icon-button" data-close="outage-dialog" aria-label="Close">×</button></header>
        <div id="outage-conflict" class="conflict-banner" hidden>
          <strong>Concurrent edit detected</strong>
          <span id="outage-conflict-detail"></span>
          <div class="conflict-banner__actions">
            <button type="button" class="button button--primary button--sm" id="outage-conflict-reload">Reload latest outage</button>
            <button type="button" class="button button--secondary button--sm" id="outage-conflict-retry">Overwrite on latest revision</button>
          </div>
        </div>
        <div class="form-grid">
          <label class="field field--wide"><span>Title</span><input name="title" required maxlength="160" placeholder="Short operational summary" /></label>
          <label class="field field--wide"><span>Affected area</span><input name="address" required maxlength="240" /></label>
          <label class="field"><span>Type</span><select name="outageType"><option value="emergency">Emergency</option><option value="planned">Planned</option></select></label>
          <label class="field"><span>Affected service</span><select name="affectedService"><option value="cold_water">Cold water (ХВС)</option><option value="sewer">Sewer (Водоотведение)</option><option value="both">Cold water & Sewer</option></select></label>
          <label class="field"><span>Cause category</span><select name="causeCategory"><option value="main_break">Main break (Порыв)</option><option value="valve_repair">Valve repair</option><option value="planned_maintenance">Planned maintenance (ППР)</option><option value="pump_failure">Pump / KNS failure</option><option value="power_outage">Power outage</option><option value="sewer_blockage">Sewer blockage</option><option value="other">Other</option></select></label>
          <label class="field"><span>Status</span><select name="status"><option value="scheduled">Scheduled</option><option value="active">Active</option><option value="resolved">Restored</option></select></label>
          <label class="field"><span>Estimated customers</span><input name="impactedCustomers" type="number" min="0" max="10000000" value="0" /></label>
          <label class="field"><span>Affected districts (comma separated)</span><input name="affectedDistricts" maxlength="240" placeholder="1-й микрорайон, 12-й микрорайон" /></label>
          <label class="field field--wide"><span>Water tanker schedule (if required)</span><input name="waterTankerSchedule" maxlength="500" placeholder="e.g. Автоцистерна АЦ-40 во дворе ул. Ленина 107 с 14:00 до 19:00" /></label>
          <label class="field"><span>Start / scheduled start</span><input name="startAt" type="datetime-local" required /></label>
          <label class="field"><span>Estimated restoration</span><input name="estimatedRestoreAt" type="datetime-local" /></label>
          <label class="field"><span>Revised restoration (if delayed)</span><input name="revisedRestoreAt" type="datetime-local" /></label>
          <label class="field"><span>Affected addresses (one per line, new)</span><textarea name="addresses" rows="2" placeholder="Optional specific service addresses"></textarea></label>
          <label class="field field--wide"><span>Reason and customer guidance</span><textarea name="reason" maxlength="1000" rows="2"></textarea></label>
          <label class="field"><span>Latitude</span><input name="latitude" type="number" step="any" min="-90" max="90" /></label>
          <label class="field"><span>Longitude</span><input name="longitude" type="number" step="any" min="-180" max="180" /></label>
        </div>
        <section class="case-attachments" id="outage-addresses-panel" hidden>
          <div class="case-communication__header"><div><h3>Per-address restoration</h3><p id="outage-progress-summary"></p></div></div>
          <div id="outage-addresses-list"></div>
        </section>
        <section class="case-attachments" id="outage-notifications-panel" hidden>
          <div class="case-communication__header"><div><h3>Notification history</h3><p>Resident outage alerts dispatched for this event</p></div></div>
          <div id="outage-notifications-list"></div>
        </section>
        <section class="case-attachments" id="outage-cancel-panel" hidden>
          <div class="case-communication__header"><div><h3>Cancel outage notice</h3><p>Provide a brief operational reason for residents and audit history.</p></div></div>
          <div class="case-composer">
            <input id="outage-cancel-reason" type="text" maxlength="500" placeholder="Reason for cancellation (e.g. Work rescheduled)" aria-label="Cancellation reason" />
            <button type="button" class="button button--danger-soft button--sm" id="confirm-cancel-outage-btn">Confirm cancellation</button>
          </div>
        </section>
        <footer>
          <button type="button" class="button button--danger-soft" id="cancel-outage-btn" hidden>Cancel outage</button>
          <button type="submit" class="button button--primary" id="save-outage-btn">Save outage</button>
        </footer>
      </form>
    </dialog>

    <dialog class="modal modal--compact" id="login-dialog">
      <form method="dialog" id="login-form">
        <header><div><h2>Connect to AquaOps API</h2></div><button type="button" class="icon-button" data-close="login-dialog" aria-label="Close">×</button></header>
        <p class="login-copy">Use a dispatcher, supervisor, or administrator account created on your AquaOps server.</p>
        <div class="form-grid form-grid--single">
          <label class="field"><span>Email</span><input name="email" type="email" autocomplete="username" required /></label>
          <label class="field"><span>Password</span><input name="password" type="password" autocomplete="current-password" required minlength="12" /></label>
        </div>
        <p class="form-error" id="login-error" role="alert"></p>
        <footer><span></span><button type="submit" class="button button--primary">Sign in</button></footer>
      </form>
    </dialog>
    <dialog class="modal modal--compact" id="password-change-dialog">
      <form method="dialog" id="password-change-form">
        <header><div><h2>Change temporary password</h2></div></header>
        <p class="login-copy">Set a private password before opening the shared operations workspace.</p>
        <div class="form-grid form-grid--single">
          <label class="field"><span>Temporary password</span><input name="currentPassword" type="password" autocomplete="current-password" required minlength="12" /></label>
          <label class="field"><span>New password</span><input name="newPassword" type="password" autocomplete="new-password" required minlength="12" /></label>
          <label class="field"><span>Confirm new password</span><input name="confirmPassword" type="password" autocomplete="new-password" required minlength="12" /></label>
        </div>
        <p class="form-error" id="password-change-error" role="alert"></p>
        <footer><button type="button" class="button button--ghost" id="password-change-signout">Sign out</button><button type="submit" class="button button--primary">Change password</button></footer>
      </form>
    </dialog>
    <dialog class="modal modal--compact" id="staff-user-dialog">
      <form method="dialog" id="staff-user-form">
        <header><div><h2>New staff account</h2></div><button type="button" class="icon-button" data-close="staff-user-dialog" aria-label="Close">×</button></header>
        <div class="form-grid form-grid--single">
          <label class="field"><span>Name</span><input name="displayName" required minlength="2" maxlength="120" /></label>
          <label class="field"><span>Email</span><input name="email" type="email" required maxlength="254" /></label>
          <label class="field"><span>Phone</span><input name="phone" maxlength="40" /></label>
          <label class="field"><span>Role</span><select name="role"><option value="dispatcher">Dispatcher</option><option value="supervisor">Supervisor</option><option value="crew">Field crew member</option><option value="admin">Administrator</option></select></label>
          <label class="field" id="staff-crew-field" hidden><span>Field crew</span><select name="crewId"></select></label>
        </div>
        <p class="login-copy">A one-time password will be generated and shown once after creation.</p>
        <footer><span></span><button type="submit" class="button button--primary">Create account</button></footer>
      </form>
    </dialog>
    <dialog class="modal modal--compact" id="temporary-password-dialog">
      <form method="dialog">
        <header><div><span class="eyebrow">One-time credential</span><h2>Temporary password</h2></div><button type="button" class="icon-button" data-close="temporary-password-dialog" aria-label="Close">×</button></header>
        <p class="login-copy">Copy this password now. It will not be shown again and the user must change it after signing in.</p>
        <code class="temporary-password" id="temporary-password"></code>
        <footer><span></span><button type="button" class="button button--secondary" id="copy-temporary-password">Copy password</button></footer>
      </form>
    </dialog>
    ${workflowQueueMarkup}
    <div class="toast" id="toast" role="status" aria-live="polite"></div>
  `;
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function statusPill(status) {
  return element('span', `status-pill status-pill--${status}`, t('status.' + status, STATUS_LABELS[status] || status));
}

function priorityPill(priority) {
  return element('span', `priority-pill priority-pill--${priority}`, t('priority.' + priority, PRIORITY_LABELS[priority] || priority));
}

function outageState(status) {
  return element('span', `outage-state outage-state--${status}`, t('outage.status.' + status, OUTAGE_STATUS_LABELS[status] || status));
}

const ASSET_TYPES = ['water_main', 'sewer_line', 'valve', 'hydrant', 'manhole', 'pumping_station', 'reservoir', 'meter', 'pipe', 'pump', 'sensor', 'other'];
const ASSET_CONDITIONS = ['unknown', 'good', 'fair', 'poor', 'critical'];
const ASSET_STATUSES = ['operational', 'maintenance', 'out_of_service', 'retired'];
const ASSET_TYPE_LABELS = {
  water_main: 'Water main', sewer_line: 'Sewer line', valve: 'Valve',
  hydrant: 'Hydrant', manhole: 'Manhole', pumping_station: 'Pumping station',
  reservoir: 'Reservoir', meter: 'Meter', pipe: 'Pipe', pump: 'Pump', sensor: 'Sensor', other: 'Other'
};
const ASSET_STATUS_LABELS = {
  operational: 'Operational', maintenance: 'Maintenance', out_of_service: 'Out of service', retired: 'Retired'
};
const ASSET_MEASUREMENTS = { ratedPressureKpa: 'pressure', storageCapacityM3: 'volume' };

function formatAssetDate(value) {
  if (!value) return '—';
  const date = new Date(value.length === 10 ? `${value}T00:00:00Z` : value);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat(getLang(), {
    timeZone: value.length === 10 ? 'UTC' : appConfig.timezone, month: 'short', day: 'numeric', year: 'numeric'
  }).format(date);
}

function formatOperationalDate(value) {
  if (!value) return 'Not set';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Not set';
  return formatOrgDateTime(value, appConfig.timezone);
}

function formatBalance(cents) {
  return formatCurrencyAmount(cents, appConfig.currency, getLang());
}

function formatMeterVolume(cubicMeters) {
  return formatQuantity(cubicMeters, 'volume', appConfig.measurementSystem, getLang());
}

function crewName(id) {
  return state.crews.find((crew) => crew.id === id)?.name || 'Unassigned';
}

function dispatcherName(id) {
  return state.dispatchers.find((dispatcher) => dispatcher.id === id)?.displayName || 'Unassigned';
}

function toast(message, type = 'success') {
  const node = document.querySelector('#toast');
  node.textContent = message;
  node.className = `toast is-visible toast--${type}`;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { node.className = 'toast'; }, 3200);
}

function renderMetrics() {
  const open = state.workOrders.filter((item) => !['resolved', 'closed'].includes(item.status));
  const critical = open.filter((item) => item.priority === 'critical').length;
  const activeOutages = state.outages.filter((item) => item.status === 'active');
  const availableCrews = state.crews.filter((item) => item.status === 'available').length;
  const metrics = [
    ['Open work orders', open.length, `${state.workOrders.filter((item) => item.status === 'new').length} awaiting triage`, 'blue'],
    ['Critical priority', critical, critical ? 'Immediate attention required' : 'No critical reports', 'red'],
    ['Active outages', activeOutages.length, `${activeOutages.reduce((sum, item) => sum + item.impactedCustomers, 0).toLocaleString()} customers impacted`, 'amber'],
    ['Crews available', availableCrews, `${state.crews.length} total field teams`, 'green']
  ];
  const container = document.querySelector('#metrics');
  container.replaceChildren(...metrics.map(([label, value, detail, tone]) => {
    const card = element('article', `metric-card metric-card--${tone}`);
    card.append(element('small', '', label), element('strong', '', String(value)), element('p', '', detail));
    return card;
  }));
  const openOrdersBadge = document.querySelector('#nav-open-count');
  openOrdersBadge.textContent = String(open.length);
  openOrdersBadge.hidden = open.length === 0;
  const activeIncidents = (state.incidents || []).filter((i) => !['closed', 'cancelled'].includes(i.status)).length;
  const incBadge = document.querySelector('#nav-incident-count');
  if (incBadge) {
    incBadge.textContent = String(activeIncidents);
    incBadge.hidden = activeIncidents === 0;
    incBadge.classList.toggle('is-alert', activeIncidents > 0);
  }
  document.querySelector('#hero-summary').textContent = critical
    ? `${critical} critical report${critical === 1 ? '' : 's'} need attention. ${availableCrews} crew${availableCrews === 1 ? ' is' : 's are'} currently available.`
    : `No critical reports are waiting. ${availableCrews} crew${availableCrews === 1 ? ' is' : 's are'} currently available.`;
}

function renderRecentWorkOrders() {
  const container = document.querySelector('#recent-work-orders');
  const priority = { critical: 0, high: 1, normal: 2, low: 3 };
  const items = state.workOrders.filter((order) => !['resolved', 'closed'].includes(order.status))
    .sort((a, b) => (priority[a.priority] ?? 4) - (priority[b.priority] ?? 4) || new Date(b.updatedAt) - new Date(a.updatedAt))
    .slice(0, 8);
  container.replaceChildren(...items.map((item) => {
    const button = element('button', 'compact-row');
    button.type = 'button';
    const summary = element('span', 'compact-row__summary');
    summary.append(element('strong', '', item.address || localizedCategory(item.category)), element('small', '', item.reference));
    const issue = element('span', 'compact-row__issue');
    issue.append(element('strong', '', localizedCategory(item.category)), element('small', '', formatRelativeTime(item.updatedAt, Date.now(), getLang())));
    button.append(summary, issue, priorityPill(item.priority), statusPill(item.status));
    button.addEventListener('click', () => openWorkOrderDialog(item));
    return button;
  }));
  if (!items.length) container.append(element('p', 'brief-empty', t('staff.noOpen')));
}

function renderCrewSummary() {
  const container = document.querySelector('#crew-summary');
  container.replaceChildren(...state.crews.map((crew) => {
    const row = element('div', 'crew-summary__row');
    const avatar = element('span', 'crew-avatar', crew.name.split(' ').map((part) => part[0]).join('').slice(0, 2));
    const copy = element('span');
    copy.append(element('strong', '', crew.name), element('small', '', `${crew.vehicle} · ${crew.members} people`));
    row.append(avatar, copy, element('i', `crew-dot crew-dot--${crew.status}`));
    return row;
  }));
  const available = state.crews.filter((crew) => crew.status === 'available').length;
  document.querySelector('#crew-availability').textContent = `${available} available`;
}

function briefRow(title, detail, value, tone = '') {
  const row = element('div', `brief-row${tone ? ` brief-row--${tone}` : ''}`);
  const copy = element('span');
  copy.append(element('strong', '', title), element('small', '', detail));
  row.append(copy, element('b', '', value));
  return row;
}

function renderDashboardBriefings() {
  const outages = state.outages.filter((item) => item.status === 'active' || item.status === 'scheduled').slice(0, 3);
  document.querySelector('#dashboard-outages').replaceChildren(...(outages.length
    ? outages.map((item) => briefRow(
      item.title,
      item.address,
      `${Number(item.impactedCustomers || 0).toLocaleString()} customers`,
      item.status === 'active' ? 'danger' : 'warning'
    ))
    : [briefRow('No active interruptions', 'Published outage notices are clear', 'Clear', 'success')]));

  const reportUnread = state.conversations.reduce((sum, item) => sum + Number(item.unreadCount || 0), 0);
  const supportUnread = state.supportThreads.reduce((sum, item) => sum + Number(item.unreadCount || 0), 0);
  const openSupport = state.supportThreads.filter((item) => item.status === 'open').length;
  document.querySelector('#dashboard-communications').replaceChildren(
    briefRow('Report conversations', 'Updates attached to active work orders', `${reportUnread} unread`, reportUnread ? 'warning' : 'success'),
    briefRow('General support', `${openSupport} open customer conversation${openSupport === 1 ? '' : 's'}`, `${supportUnread} unread`, supportUnread ? 'warning' : 'success')
  );

  const dueAssets = state.assets.filter((item) => item.nextServiceAt && new Date(item.nextServiceAt) <= new Date());
  const atRisk = state.assets.filter((item) => ['poor', 'critical'].includes(item.condition));
  document.querySelector('#dashboard-assets').replaceChildren(
    briefRow('Condition exceptions', 'Poor or critical infrastructure records', String(atRisk.length), atRisk.length ? 'danger' : 'success'),
    briefRow('Maintenance due', 'Service date reached or overdue', String(dueAssets.length), dueAssets.length ? 'warning' : 'success')
  );
}

function filteredWorkOrders() {
  const search = document.querySelector('#work-order-search').value.trim().toLowerCase();
  const status = document.querySelector('#work-order-status').value;
  const priority = document.querySelector('#work-order-priority').value;
  return state.workOrders.filter((item) => {
    const haystack = `${item.reference} ${item.address} ${item.reporterName} ${item.category}`.toLowerCase();
    return (!search || haystack.includes(search)) &&
      (status === 'all' || item.status === status) &&
      (priority === 'all' || item.priority === priority);
  });
}

function registerLabel(key, ...values) {
  return t(`register.${key}`).replace(/\{(\d+)\}/g, (_, index) => values[index] ?? '');
}

function recordAction(text, click, className = 'text-button') {
  const button = element('button', className, text);
  button.type = 'button';
  button.onclick = click;
  return button;
}

function recordFacts(rows) {
  const facts = element('dl', 'record-facts');
  for (const [name, value] of rows) {
    if (value === '' || value === undefined || value === null) continue;
    const row = element('div');
    row.append(element('dt', '', name), element('dd', '', value));
    facts.append(row);
  }
  return facts;
}

function recordDisclosure(title, rows) {
  const facts = recordFacts(rows);
  if (!facts.children.length) return null;
  const panel = element('details', 'record-disclosure');
  panel.append(element('summary', '', title), facts);
  return panel;
}

function focusSelectedRecord(body) {
  body.querySelector('[aria-current="true"]')?.focus({ preventScroll: true });
}

function renderWorkOrderInspector(item) {
  const panel = document.querySelector('#work-order-inspector');
  const key = JSON.stringify([item, getLang(), crewName(item?.assignedCrewId), dispatcherName(item?.assignedDispatcherId)]);
  if (panel.dataset.renderKey === key) return;
  panel.dataset.renderKey = key;
  const disclosures = new Set([...panel.querySelectorAll('details[open]')].map((control) => control.querySelector('summary').textContent));
  panel.replaceChildren();
  if (!item) {
    panel.append(element('p', 'record-inspector__empty', registerLabel('chooseWork')));
    return;
  }
  const title = element('div', 'record-inspector__context');
  title.append(element('span', 'mono', item.reference), statusPill(item.status), priorityPill(item.priority));
  const crew = item.assignedCrewId ? crewName(item.assignedCrewId) : registerLabel('unassigned');
  const dispatcher = item.assignedDispatcherId ? dispatcherName(item.assignedDispatcherId) : registerLabel('unassigned');
  const buttons = element('div', 'record-inspector__actions');
  const actionable = !['closed', 'resolved'].includes(item.status);
  buttons.append(recordAction(registerLabel('openOrder'), () => openWorkOrderDialog(item),
    actionable && !item.assignedCrewId ? 'text-button' : 'button button--primary button--sm'));
  if (actionable) {
    buttons.prepend(recordAction(registerLabel(item.assignedCrewId ? 'inspectDispatch' : 'dispatchOrder'), () => {
      showView('desk');
      deskController?.selectOrder(item.id);
    }, item.assignedCrewId ? 'text-button' : 'button button--primary button--sm'));
  }
  if (item.incidentId) buttons.append(recordAction(registerLabel('inspectIncident'), () => {
    showView('incidents');
    incidentController?.open('', item.incidentId);
  }));
  if (item.outageId && state.outages.some((outage) => outage.id === item.outageId)) {
    buttons.append(recordAction(registerLabel('inspectOutage'), () => {
      document.querySelector('#outage-register-filter').value = 'all';
      state.selectedRegisterOutageId = item.outageId;
      showView('outages');
    }));
  }
  panel.append(title, element('h2', '', item.address || localizedCategory(item.category)),
    element('p', 'record-inspector__subtitle', [localizedCategory(item.category), item.district].filter(Boolean).join(' · ')), buttons);
  if (item.holdReason) panel.append(element('p', 'record-inspector__warning', t(`desk.hold.${item.holdReason}`, item.holdReason)));
  if (item.supervisorReviewStatus === 'pending') panel.append(element('p', 'record-inspector__warning', t('workflow.awaiting')));
  if (item.followUpRequired) panel.append(element('p', 'record-inspector__warning', t('desk.followUpFlagged')));
  if (item.description) panel.append(element('p', 'record-inspector__copy', item.description));
  panel.append(recordFacts([
    [registerLabel('crew'), crew], [registerLabel('owner'), dispatcher],
    [registerLabel('slaDue'), item.dueAt && formatOperationalDate(item.dueAt)],
    [registerLabel('plannedStart'), item.plannedStartAt && formatOperationalDate(item.plannedStartAt)],
    [registerLabel('checks'), item.checklistTotal > 0 ? `${item.checklistCompleted}/${item.checklistTotal}` : ''],
    [registerLabel('attachments'), item.attachmentCount > 0 ? formatNumber(item.attachmentCount) : '']
  ]));
  for (const disclosure of [
    recordDisclosure(registerLabel('requirements'), [
      [registerLabel('skills'), item.requiredSkills?.join(', ')], [registerLabel('equipment'), item.equipmentRequired],
      [registerLabel('materials'), item.requiredMaterials?.join(', ')]
    ]),
    recordDisclosure(registerLabel('fieldNotes'), [
      [registerLabel('findings'), item.fieldObservations], [registerLabel('materialsUsed'), item.materialsUsed],
      [registerLabel('resolution'), item.resolutionNotes], [registerLabel('reviewNotes'), item.supervisorReviewNotes],
      [registerLabel('followUp'), item.followUpNotes]
    ])
  ].filter(Boolean)) {
    disclosure.open = disclosures.has(disclosure.firstElementChild.textContent);
    panel.append(disclosure);
  }
}

function renderWorkOrders() {
  const items = filteredWorkOrders();
  const body = document.querySelector('#work-orders-table');
  const selected = items.find((item) => item.id === state.selectedRegisterOrderId) || items[0];
  state.selectedRegisterOrderId = selected?.id || '';
  const applySelection = (item) => {
    state.selectedRegisterOrderId = item.id;
    for (const row of body.rows) {
      const active = row.dataset.recordId === item.id;
      row.classList.toggle('is-selected', active);
      const button = row.querySelector('button');
      if (active) button.setAttribute('aria-current', 'true');
      else button.removeAttribute('aria-current');
    }
    renderWorkOrderInspector(item);
  };
  const previouslyFocused = body.contains(document.activeElement) ? document.activeElement.closest('tr')?.dataset.recordId : '';
  body.replaceChildren(...items.map((item) => {
    const row = element('tr', 'record-row is-clickable');
    row.dataset.recordId = item.id;
    const issue = element('td');
    const category = localizedCategory(item.category);
    issue.append(recordAction(item.address || category, () => applySelection(item), 'text-button record-location'));
    if (item.address) issue.append(element('small', '', category));
    const reference = element('td');
    reference.append(element('span', 'record-reference', item.reference));
    const unread = state.conversations.find((conversation) => conversation.workOrder.id === item.id)?.unreadCount || 0;
    const source = t(`desk.source.${item.source}`, item.source);
    if (source) reference.append(element('small', unread ? 'table-unread' : '', unread ? `${source} · ${registerLabel('unread', unread)}` : source));
    const priority = element('td');
    priority.append(priorityPill(item.priority));
    const status = element('td');
    status.append(statusPill(item.status));
    row.append(issue, reference, priority, status,
      element('td', 'record-column-secondary', item.assignedCrewId ? crewName(item.assignedCrewId) : registerLabel('unassigned')),
      element('td', 'table-time record-column-secondary', formatRelativeTime(item.updatedAt, Date.now(), getLang())));
    row.onclick = (event) => {
      if (!event.target.closest('button')) {
        applySelection(item);
        row.querySelector('button').focus({ preventScroll: true });
      }
    };
    return row;
  }));
  if (selected) applySelection(selected);
  else renderWorkOrderInspector();
  if (previouslyFocused) {
    const previous = [...body.rows].find((row) => row.dataset.recordId === previouslyFocused);
    if (previous) previous.querySelector('button').focus({ preventScroll: true });
    else focusSelectedRecord(body);
  }
  document.querySelector('#work-order-result-count').textContent = registerLabel('workCount', formatNumber(items.length));
  document.querySelector('#work-orders-empty').classList.toggle('is-visible', items.length === 0);
}

const SERVICE_ACCOUNT_STATUS_LABELS = {
  active: 'Active', past_due: 'Past due', disconnected: 'Disconnected', closed: 'Closed'
};

function serviceAccountStatus(status) {
  return element('span', `service-account-state service-account-state--${status}`, SERVICE_ACCOUNT_STATUS_LABELS[status] || status);
}

function renderServiceAccountDetail() {
  const ru = getLang() === 'ru';
  const panel = document.querySelector('#account-detail');
  const account = state.accountDirectory.selected;
  if (!account) {
    panel.replaceChildren(element('div', 'account-detail-placeholder'));
    panel.firstElementChild.append(
      element('strong', '', state.accountDirectory.loading ? (ru ? 'Загрузка лицевого счёта…' : 'Loading account…') : (ru ? 'Выберите абонента' : 'Select a service account')),
      element('p', '', ru ? 'Данные абонента, приборы учёта, история показаний, отключения и заявки отобразятся здесь.' : 'Account, contact, meter history, outages, and recent report details appear here.')
    );
    return;
  }
  const header = element('header', 'account-detail-header');
  const heading = element('div');
  heading.append(element('span', '', `${ru ? 'Лицевой счёт' : 'Account'} ${account.accountNumber}`), element('h3', '', account.customerName));
  header.append(heading, serviceAccountStatus(account.status));

  const billing = element('section', 'account-billing');
  billing.append(element('strong', '', ru ? 'Расчёты' : 'Billing'));
  if (account.billingSource === 'external_sync') {
    billing.append(element('span', '', (ru ? 'Баланс по данным внешней системы' : 'Balance from external system') + ' · ' + formatBalance(account.balanceCents)));
  } else if (account.billingSource === 'demo_synthetic') {
    billing.append(element('span', '', (ru ? 'Учебный баланс' : 'Sample balance') + ' · ' + formatBalance(account.balanceCents)));
  } else {
    billing.append(element('span', '', ru ? 'Внешний баланс недоступен' : 'External balance unavailable'));
  }

  const svcLabels = ru
    ? { cold_water: 'ХВС', hot_water: 'ГВС', sewer: 'Водоотведение', fire_line: 'Пожарный ввод' }
    : { cold_water: 'Cold water', hot_water: 'Hot water', sewer: 'Sewer', fire_line: 'Fire line' };
  const services = (account.serviceTypes || ['cold_water', 'sewer']).map((st) => svcLabels[st] || st).join(', ');
  const prefs = account.commPreferences || {};
  const channels = { telegram: 'Telegram', app: ru ? 'Приложение' : 'Resident app', sms: 'SMS' };
  const enabledChannels = Object.keys(channels).filter((ch) => prefs[ch]).map((ch) => channels[ch]).join(', ') || '—';

  const facts = element('dl', 'account-facts');
  [
    [ru ? 'Адрес' : 'Service address', account.serviceAddress],
    [ru ? 'Услуги' : 'Services', services],
    [ru ? 'Район' : 'District', account.district || (ru ? 'Не указан' : 'Not assigned')],
    [ru ? 'Тип абонента' : 'Customer type', account.customerType],
    [ru ? 'Телефон' : 'Phone', account.phone || '—'],
    ['Email', account.email || '—'],
    [ru ? 'Каналы оповещения' : 'Channels', enabledChannels],
    [ru ? 'Прибор учёта' : 'Meter serial', account.meterSerial || (ru ? 'Не зарегистрирован' : 'Not registered')],
    [ru ? 'Последнее показание' : 'Last reading', account.meterReading === null ? (ru ? 'Нет данных' : 'Not recorded') : `${formatMeterVolume(account.meterReading)} · ${formatAssetDate(account.lastReadAt)}`]
  ].forEach(([label, value]) => {
    const item = element('div');
    item.append(element('dt', '', label), element('dd', '', value));
    facts.append(item);
  });

  // Inline Meter Reading Recording + History
  const meterSection = element('section', 'account-meter-section');
  meterSection.append(element('strong', '', ru ? 'Прибор учёта и история показаний' : 'Meter readings & history'));
  const meterForm = document.createElement('form');
  meterForm.className = 'meter-reading-form';
  const meterInput = document.createElement('input');
  meterInput.type = 'number';
  meterInput.step = '0.01';
  meterInput.min = '0';
  meterInput.required = true;
  const meterUnit = quantityEditor('volume', appConfig.measurementSystem, getLang());
  const readingLabel = (ru ? 'Новое показание' : 'New reading') + ' (' + meterUnit.unit + ')';
  meterInput.placeholder = readingLabel;
  meterInput.setAttribute('aria-label', readingLabel);
  const meterBtn = element('button', 'button button--secondary button--sm', ru ? 'Записать показание' : 'Record reading');
  meterBtn.type = 'submit';
  meterForm.append(meterInput, meterBtn);
  meterForm.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const val = Number(meterInput.value);
    if (!Number.isFinite(val) || val < 0) return;
    meterBtn.disabled = true;
    try {
      const canonical = meterUnit.toMetric(val);
      await recordMeterReading(account.id, { reading: canonical, source: 'dispatcher_desk' });
      toast(ru ? `Показание ${formatMeterVolume(canonical)} записано.` : `Meter reading ${formatMeterVolume(canonical)} recorded.`);
      await selectServiceAccount(account.id);
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      meterBtn.disabled = false;
    }
  });
  meterSection.append(meterForm);
  const historyList = account.meterHistory || [];
  if (historyList.length) {
    const ul = document.createElement('ul');
    ul.style.cssText = 'margin:6px 0 0;padding-left:18px;font-size:12px;color:var(--muted-strong)';
    historyList.slice(0, 6).forEach((entry) => {
      const li = document.createElement('li');
      li.textContent = `${formatMeterVolume(entry.reading)} · ${formatAssetDate(entry.recordedAt)} (${entry.source || 'manual'})`;
      ul.append(li);
    });
    meterSection.append(ul);
  }

  // Affected Outages at Subscriber Building
  const outagesSec = element('section', 'account-meter-section');
  outagesSec.append(element('strong', '', ru ? 'Отключения по адресу' : 'Outages at service address'));
  const affOutages = account.affectedOutages || [];
  if (affOutages.length) {
    const ul = document.createElement('ul');
    ul.style.cssText = 'margin:6px 0 0;padding-left:18px;font-size:12px';
    affOutages.slice(0, 5).forEach((o) => {
      const li = document.createElement('li');
      const restoredNote = o.buildingRestoredAt
        ? (ru ? ' · Восстановлено по дому' : ' · Restored at building')
        : ' · ' + t('outage.status.' + o.status, OUTAGE_STATUS_LABELS[o.status]);
      const outage = state.outages.find((item) => item.id === o.id);
      if (outage) {
        const link = element('button', 'text-button', o.title);
        link.type = 'button';
        link.addEventListener('click', () => openOutageDialog(outage));
        li.append(link, restoredNote);
      } else li.textContent = o.title + restoredNote;
      ul.append(li);
    });
    outagesSec.append(ul);
  } else {
    outagesSec.append(element('p', 'account-no-reports', ru ? 'Активных или недавних отключений по этому адресу нет.' : 'No active or recent outages matched this building.'));
  }

  const reports = element('section', 'account-report-history');
  const reportsHeader = element('div', 'account-report-history__header');
  reportsHeader.append(
    element('strong', '', ru ? 'Обращения и заявки' : 'Recent reports'),
    element('span', '', ru ? `${account.openReports || 0} откр. · ${account.totalReports || 0} всего` : `${account.openReports || 0} open · ${account.totalReports || 0} total`)
  );
  reports.append(reportsHeader);
  const reportItems = (account.recentReports || []).map((report) => {
    const button = element('button', 'account-report-row');
    button.type = 'button';
    button.append(
      element('strong', 'mono', report.reference),
      element('span', '', report.category),
      element('small', '', `${STATUS_LABELS[report.status] || report.status} · ${formatRelativeTime(report.updatedAt, Date.now(), getLang())}`)
    );
    button.addEventListener('click', () => openWorkOrderDialog(report));
    return button;
  });
  if (reportItems.length) reports.append(...reportItems);
  else reports.append(element('p', 'account-no-reports', ru ? 'К этому лицевому счёту пока не привязано заявок.' : 'No reports are linked to this service account.'));
  const details = element('details', 'subscriber-details');
  details.open = panel.dataset.accountId === account.id && Boolean(panel.querySelector('.subscriber-details')?.open);
  details.append(element('summary', '', t('staff.accountDetails')), facts, billing);
  const meter = element('details', 'subscriber-meter');
  meter.open = panel.dataset.accountId === account.id && Boolean(panel.querySelector('.subscriber-meter')?.open);
  meter.append(element('summary', '', t('staff.meterRecord')), meterSection);
  panel.dataset.accountId = account.id;
  panel.replaceChildren(header, element('p', 'subscriber-address', [account.serviceAddress, account.district].filter(Boolean).join(' · ')), outagesSec, reports, meter, details);
}

function renderCustomers() {
  const ru = getLang() === 'ru';
  const directory = state.accountDirectory;
  const summary = document.querySelector('#account-directory-summary');
  const syncedBalance = directory.billingIntegration === 'external_sync' && Number.isFinite(directory.summary.syncedOutstandingCents)
    ? formatBalance(directory.summary.syncedOutstandingCents) : '—';
  const summaryItems = ru
    ? [
        ['Лицевых счетов', Number(directory.summary.total || 0).toLocaleString('ru-RU')],
        ['Активных', Number(directory.summary.active || 0).toLocaleString('ru-RU')],
        ['Просрочено', Number(directory.summary.pastDue || 0).toLocaleString('ru-RU')],
        ['Отключено', Number(directory.summary.disconnected || 0).toLocaleString('ru-RU')],
        ['Внешняя задолженность', syncedBalance]
      ]
    : [
        ['Service accounts', Number(directory.summary.total || 0).toLocaleString()],
        ['Active', Number(directory.summary.active || 0).toLocaleString()],
        ['Past due', Number(directory.summary.pastDue || 0).toLocaleString()],
        ['Disconnected', Number(directory.summary.disconnected || 0).toLocaleString()],
        ['External outstanding', syncedBalance]
      ];
  summary.replaceChildren(...summaryItems.map(([label, value], index) => {
    const item = element('div', `account-summary-item${index > 1 ? ' account-summary-item--attention' : ''}`);
    item.append(element('span', '', label), element('strong', '', value));
    return item;
  }));

  const results = document.querySelector('#service-account-results');
  results.replaceChildren(...directory.items.map((account) => {
    const wrapper = element('div', 'service-account-result');
    wrapper.setAttribute('role', 'listitem');
    const button = element('button', `service-account-row${account.id === directory.selectedId ? ' is-selected' : ''}`);
    button.type = 'button';
    const identity = element('span', 'service-account-row__identity');
    identity.append(element('strong', '', account.accountNumber), element('small', '', account.customerName));
    const location = element('span', 'service-account-row__location');
    location.append(element('strong', '', account.serviceAddress), element('small', '', account.district || account.customerType));
    const activity = element('span', 'service-account-row__activity');
    activity.append(
      serviceAccountStatus(account.status),
      element(
        'small',
        account.openReports ? 'has-attention' : '',
        account.openReports
          ? (ru ? `${account.openReports} откр. заяв.` : `${account.openReports} open report${account.openReports === 1 ? '' : 's'}`)
          : (ru ? 'Нет открытых заявок' : 'No open reports')
      )
    );
    const hasSyncedBalance = account.billingSource === 'external_sync';
    const balance = element('span', `service-account-row__balance${hasSyncedBalance && account.balanceCents > 0 ? ' has-balance' : ''}`);
    if (hasSyncedBalance) balance.append(element('strong', '', formatBalance(account.balanceCents)));
    balance.append(element('small', '', account.meterSerial || (ru ? 'Прибор учёта не внесён' : 'Meter not registered')));
    button.append(identity, location, activity, balance);
    button.addEventListener('click', () => selectServiceAccount(account.id));
    wrapper.append(button);
    return wrapper;
  }));
  const start = directory.total ? (directory.page - 1) * directory.pageSize + 1 : 0;
  const end = Math.min(directory.page * directory.pageSize, directory.total);
  document.querySelector('#customer-result-count').textContent = directory.loading
    ? (ru ? 'Поиск лицевых счетов…' : 'Searching service accounts…')
    : (ru
        ? `${start.toLocaleString('ru-RU')}–${end.toLocaleString('ru-RU')} из ${directory.total.toLocaleString('ru-RU')} счетов`
        : `${start.toLocaleString()}–${end.toLocaleString()} of ${directory.total.toLocaleString()} accounts`);
  document.querySelector('#customers-empty').classList.toggle('is-visible', !directory.loading && directory.items.length === 0);
  const totalPages = Math.max(1, Math.ceil(directory.total / directory.pageSize));
  document.querySelector('#account-page-label').textContent = ru
    ? `Стр. ${directory.page.toLocaleString('ru-RU')} из ${totalPages.toLocaleString('ru-RU')}`
    : `Page ${directory.page.toLocaleString()} of ${totalPages.toLocaleString()}`;
  document.querySelector('#account-previous').textContent = ru ? 'Назад' : 'Previous';
  document.querySelector('#account-next').textContent = ru ? 'Вперёд' : 'Next';
  document.querySelector('#account-previous').disabled = directory.loading || directory.page <= 1;
  document.querySelector('#account-next').disabled = directory.loading || !directory.hasMore;
  document.querySelector('#account-results-panel').setAttribute('aria-busy', String(directory.loading));
  renderServiceAccountDetail();
}

async function selectServiceAccount(id) {
  state.accountDirectory.selectedId = id;
  state.accountDirectory.selected = null;
  renderCustomers();
  try {
    const account = await getServiceAccountDetails(id);
    if (state.accountDirectory.selectedId !== id) return;
    state.accountDirectory.selected = account;
    renderCustomers();
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function loadCustomerDirectory(page = 1) {
  const directory = state.accountDirectory;
  const requestId = directory.requestId + 1;
  directory.requestId = requestId;
  directory.loading = true;
  directory.page = page;
  renderCustomers();
  try {
    const result = await searchServiceAccounts({
      query: document.querySelector('#customer-search').value.trim(),
      status: document.querySelector('#customer-status').value,
      attention: document.querySelector('#customer-attention').value,
      page,
      pageSize: directory.pageSize
    });
    if (directory.requestId !== requestId) return;
    Object.assign(directory, result, { loaded: true, loading: false });
    const nextSelected = result.items.some((item) => item.id === directory.selectedId)
      ? directory.selectedId
      : result.items[0]?.id || '';
    directory.selectedId = nextSelected;
    directory.selected = null;
    renderCustomers();
    if (nextSelected) selectServiceAccount(nextSelected);
  } catch (error) {
    if (directory.requestId !== requestId) return;
    directory.loading = false;
    renderCustomers();
    toast(error.message, 'error');
  }
}

function scheduleCustomerSearch() {
  clearTimeout(scheduleCustomerSearch.timer);
  scheduleCustomerSearch.timer = setTimeout(() => loadCustomerDirectory(1), 250);
}

function outageEta(item) {
  const estimate = item.revisedRestoreAt || item.estimatedRestoreAt;
  if (item.actualRestoreAt) return [registerLabel('completedAt'), formatOperationalDate(item.actualRestoreAt)];
  return [registerLabel(item.revisedRestoreAt ? 'revisedEta' : 'restorationEta'), estimate ? formatOperationalDate(estimate) : registerLabel('noEta')];
}

function openLinkedIncident(id) {
  showView('incidents');
  incidentController?.open('', id);
}

let outageInspection = null;
let outageDetailRequest = 0;
function inspectOutageAddresses(item) {
  const addresses = document.querySelector('#outage-inspector-addresses');
  if (!addresses) return;
  addresses.hidden = false;
  if (!outageInspection || outageInspection.id !== item.id) {
    addresses.replaceChildren();
    return;
  }
  const detail = outageInspection.detail;
  const status = element('p', 'record-inspector__empty');
  status.setAttribute('role', 'status');
  addresses.replaceChildren();
  if (!detail) {
    status.textContent = outageInspection.error || registerLabel('loading');
    addresses.append(status);
    if (outageInspection.error) addresses.append(recordAction(registerLabel('retry'), () => void loadOutageInspection(item)));
    return;
  }
  if (outageInspection.error) {
    status.className = 'record-inspector__warning';
    status.textContent = outageInspection.error;
    addresses.append(status);
  }
  if (!detail.addresses?.length) {
    addresses.append(element('p', 'record-inspector__empty', registerLabel('noAddresses')));
    return;
  }

  const pending = detail.addresses.filter((address) => !address.restoredAt);
  const completed = detail.addresses.filter((address) => address.restoredAt);
  function group(rows, title, collapsible) {
    if (!rows.length) return;
    const block = element(collapsible ? 'details' : 'section', 'record-outage-address-group');
    block.append(element(collapsible ? 'summary' : 'h3', '', `${title} · ${formatNumber(rows.length)}`));
    const list = element('ul', 'record-outage-addresses');
    for (const address of rows) {
      const row = element('li');
      const description = element('div');
      description.append(element('strong', '', address.address));
      if (address.district) description.append(element('small', '', address.district));
      row.append(description);
      if (address.restoredAt) {
        row.append(element('small', 'record-outage-address__time', formatOperationalDate(address.restoredAt)));
      } else if (detail.status === 'active' && !detail.incidentId) {
        const restore = recordAction(registerLabel('restoreHere'), async () => {
          if (outageInspection?.saving) return;
          const current = outageInspection;
          current.saving = true;
          restore.disabled = true;
          try {
            const updated = await restoreOutageAddress(detail.id, address.id, detail.revision);
            if (outageInspection === current) {
              outageInspection = { id: detail.id, revision: updated.revision, detail: updated, error: '' };
              inspectOutageAddresses(updated);
            }
            toast(registerLabel('outageRestored', address.address));
            setWorkspace(await loadWorkspaceOnce());
          } catch (error) {
            if (outageInspection !== current) return;
            if (error.status === 409 && error.current) {
              outageInspection = { id: detail.id, revision: error.current.revision, detail: error.current, error: registerLabel('outageConflict') };
              inspectOutageAddresses(error.current);
              return;
            }
            toast(error.message, 'error');
          } finally {
            current.saving = false;
            restore.disabled = false;
          }
        });
        restore.setAttribute('aria-label', `${registerLabel('restoreHere')} · ${address.address}`);
        row.append(restore);
      }
      list.append(row);
    }
    block.append(list);
    addresses.append(block);
  }
  group(pending, detail.status === 'active' ? registerLabel('remaining') : registerLabel('affected'), false);
  group(completed, registerLabel('restored'), Boolean(pending.length));
}

async function loadOutageInspection(item) {
  const request = ++outageDetailRequest;
  outageInspection = { id: item.id, revision: item.revision, detail: null, error: '' };
  inspectOutageAddresses(item);
  try {
    const detail = await getOutageDetails(item.id);
    if (request !== outageDetailRequest || state.selectedRegisterOutageId !== item.id) return;
    outageInspection.detail = detail;
    if (!detail) outageInspection.error = registerLabel('noAddresses');
  } catch (error) {
    if (request !== outageDetailRequest || state.selectedRegisterOutageId !== item.id) return;
    outageInspection.error = error.message;
  }
  inspectOutageAddresses(item);
}

function renderOutageInspector(item) {
  const panel = document.querySelector('#outage-inspector');
  const key = JSON.stringify([item, getLang()]);
  if (panel.dataset.renderKey !== key) {
    panel.dataset.renderKey = key;
    panel.replaceChildren();
    if (!item) {
      panel.append(element('p', 'record-inspector__empty', registerLabel('chooseOutage')));
      return;
    }
    const context = element('div', 'record-inspector__context');
    context.append(outageState(item.status), element('span', '', registerLabel(item.outageType === 'planned' ? 'planned' : 'emergency')),
      element('span', '', t(`register.${item.affectedService}`, item.affectedService || '')));
    const buttons = element('div', 'record-inspector__actions');
    const linked = item.incidentId;
    const terminal = ['resolved', 'cancelled'].includes(item.status);
    buttons.append(recordAction(registerLabel(terminal ? 'viewOutage' : 'manageOutage'), () => openOutageDialog(item),
      linked ? 'text-button' : 'button button--primary button--sm'));
    if (linked) {
      buttons.prepend(recordAction(registerLabel('inspectIncident'), () => openLinkedIncident(linked), 'button button--primary button--sm'));
    }
    if (item.location || item.polygon?.length) {
      buttons.append(recordAction(registerLabel('gis'), () => {
        showView('network');
        gisController?.focusOutage(item);
      }));
    }
    const linkedOrder = state.workOrders.find((order) => order.id === item.linkedWorkOrderId);
    if (linkedOrder) buttons.append(recordAction(linkedOrder.reference, () => openWorkOrderDialog(linkedOrder)));
    panel.append(context, element('h2', '', item.title), element('p', 'record-inspector__subtitle',
      [item.address, ...new Set(item.affectedDistricts || [])].filter(Boolean).join(' · ')), buttons);

    const progress = item.restorationProgress;
    if (progress?.total && item.status !== 'cancelled') {
      const status = element('section', 'record-outage-progress');
      const track = document.createElement('progress');
      track.max = progress.total;
      track.value = progress.restored;
      track.setAttribute('aria-label', registerLabel('restored'));
      status.append(element('strong', 'record-outage-progress__value', String(progress.remaining)),
        element('p', '', registerLabel(item.status === 'scheduled' ? 'affected' : 'remaining')), track,
        element('small', '', t('incident.restorationCount').replace('{0}', progress.restored).replace('{1}', progress.total)));
      panel.append(status);
    }
    panel.append(recordFacts([
      outageEta(item),
      [registerLabel('started'), formatOperationalDate(item.actualStartAt || item.scheduledStartAt || item.startAt)],
      [registerLabel('customers'), formatNumber(item.impactedCustomers)],
      [registerLabel('enquiries'), item.enquiryCount > 0 ? formatNumber(item.enquiryCount) : ''],
      [registerLabel('tanker'), item.waterTankerSchedule || '']
    ]));
    if (item.reason) panel.append(element('p', 'record-inspector__copy', item.reason));
    const addresses = element('div', 'record-outage-addresses-pane');
    addresses.id = 'outage-inspector-addresses';
    panel.append(addresses);
    if (outageInspection?.id === item.id) inspectOutageAddresses(item);
  }
  if (item && state.activeView === 'outages' &&
      (outageInspection?.id !== item.id || outageInspection.revision !== item.revision && !outageInspection.saving)) {
    void loadOutageInspection(item);
  }
}

function renderOutages() {
  const body = document.querySelector('#outages-table');
  const filter = document.querySelector('#outage-register-filter').value;
  const history = (item) => ['resolved', 'cancelled'].includes(item.status);
  const rank = { active: 0, scheduled: 1, resolved: 2, cancelled: 3 };
  const items = state.outages.filter((item) => filter === 'all' || filter === item.status ||
    filter === 'current' && !history(item) || filter === 'history' && history(item)).sort((first, second) => {
    return (rank[first.status] ?? 4) - (rank[second.status] ?? 4) || Date.parse(second.startAt) - Date.parse(first.startAt);
  });
  const selected = items.find((item) => item.id === state.selectedRegisterOutageId) || items[0];
  state.selectedRegisterOutageId = selected?.id || '';
  const applySelection = (item) => {
    state.selectedRegisterOutageId = item.id;
    for (const row of body.rows) {
      const active = row.dataset.recordId === item.id;
      row.classList.toggle('is-selected', active);
      const button = row.querySelector('button');
      if (active) button.setAttribute('aria-current', 'true');
      else button.removeAttribute('aria-current');
    }
    renderOutageInspector(item);
  };
  const previouslyFocused = body.contains(document.activeElement) ? document.activeElement.closest('tr')?.dataset.recordId : '';
  body.replaceChildren(...items.map((item) => {
    const row = element('tr', 'record-row is-clickable');
    row.dataset.recordId = item.id;
    const title = element('td');
    title.append(recordAction(item.title, () => applySelection(item), 'text-button record-row__title'), element('small', '', item.address));
    const status = element('td');
    status.append(outageState(item.status));
    const progress = item.restorationProgress;
    row.append(title, status, element('td', '', outageEta(item)[1]),
      element('td', 'mono', progress?.total ? `${progress.restored}/${progress.total}` : '—'));
    row.onclick = (event) => {
      if (!event.target.closest('button')) {
        applySelection(item);
        row.querySelector('button').focus({ preventScroll: true });
      }
    };
    return row;
  }));
  if (selected) applySelection(selected);
  else renderOutageInspector();
  if (previouslyFocused) {
    const previous = [...body.rows].find((row) => row.dataset.recordId === previouslyFocused);
    if (previous) previous.querySelector('button').focus({ preventScroll: true });
    else focusSelectedRecord(body);
  }
  document.querySelector('#outage-result-count').textContent = registerLabel('outageCount', formatNumber(items.length));
  document.querySelector('#outages-empty').classList.toggle('is-visible', items.length === 0);
}

function filteredAssets() {
  const search = document.querySelector('#asset-search').value.trim().toLowerCase();
  const type = document.querySelector('#asset-type').value;
  const condition = document.querySelector('#asset-condition').value;
  return state.assets.filter((item) => {
    const haystack = `${item.code} ${item.name} ${item.address} ${item.type}`.toLowerCase();
    return (!search || haystack.includes(search)) &&
      (type === 'all' || item.type === type) &&
      (condition === 'all' || item.condition === condition);
  });
}

function renderAssets() {
  const items = filteredAssets();
  const body = document.querySelector('#assets-table');
  body.replaceChildren(...items.map((item) => {
    const row = document.createElement('tr');
    const identity = element('td');
    identity.append(element('strong', 'table-reference', item.code), element('small', '', item.name));
    const condition = element('td');
    condition.append(element('span', `asset-condition asset-condition--${item.condition}`, t('asset.condition.' + item.condition, item.condition)));
    const status = element('td');
    status.append(element('span', `asset-status asset-status--${item.status}`, t('asset.status.' + item.status, ASSET_STATUS_LABELS[item.status] || item.status)));
    row.append(
      identity,
      element('td', '', t('asset.type.' + item.type, ASSET_TYPE_LABELS[item.type] || item.type)),
      condition,
      status,
      element('td', 'table-address', item.address || '—'),
      element('td', 'table-time', formatAssetDate(item.lastInspectedAt)),
      element('td', 'table-time', formatAssetDate(item.nextServiceAt)),
      element('td', 'table-number', String(item.eventCount || 0))
    );
    row.tabIndex = 0;
    row.addEventListener('click', () => openAssetDialog(item));
    row.addEventListener('keydown', (event) => { if (event.key === 'Enter') openAssetDialog(item); });
    return row;
  }));
  const ru = getLang() === 'ru';
  document.querySelector('#asset-result-count').textContent = ru
    ? `${items.length} объект(ов)`
    : `${items.length} asset${items.length === 1 ? '' : 's'}`;
  document.querySelector('#assets-empty').classList.toggle('is-visible', items.length === 0);

  const serviceDue = state.assets.filter((item) => item.nextServiceAt && new Date(item.nextServiceAt) <= new Date()).length;
  const critical = state.assets.filter((item) => ['poor', 'critical'].includes(item.condition)).length;
  const operational = state.assets.filter((item) => item.status === 'operational').length;
  const summary = document.querySelector('#asset-summary');
  const entries = ru
    ? [['В реестре', state.assets.length], ['В эксплуатации', operational], ['Требуют ТО', serviceDue], ['Износ / критич.', critical]]
    : [['Registered', state.assets.length], ['Operational', operational], ['Service due', serviceDue], ['Poor / critical', critical]];
  summary.replaceChildren(...entries.map(([label, value]) => {
    const card = element('div', 'registry-stat');
    card.append(element('span', '', label), element('strong', '', String(value)));
    return card;
  }));
}

function latestCrewLocation(crewId) {
  return state.locations
    .filter((item) => item.crewId === crewId && item.location)
    .sort((first, second) => new Date(second.recordedAt) - new Date(first.recordedAt))[0] || null;
}

function locationAgeMinutes(location) {
  if (!location?.recordedAt) return Infinity;
  return Math.max(0, Math.round((Date.now() - new Date(location.recordedAt).getTime()) / 60_000));
}

function distanceBetweenLocations(first, second) {
  if (!first || !second) return null;
  const radians = (value) => value * Math.PI / 180;
  const latDelta = radians(second.lat - first.lat);
  const lngDelta = radians(second.lng - first.lng);
  const value = Math.sin(latDelta / 2) ** 2 + Math.cos(radians(first.lat)) * Math.cos(radians(second.lat)) * Math.sin(lngDelta / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value));
}

function selectCrewForDispatch(crewId, { focus = false } = {}) {
  state.selectedCrewId = crewId;
  renderCrews();
  if (focus) document.querySelector('#crew-position-panel').open = true;
  if (focus && !focusCrewOnDispatchMap(crewId, state.locations)) {
    toast('This crew is not sharing a current position.', 'error');
  }
}

async function dispatchWorkOrder(workOrderId, crewId, button, revisionOverride = null) {
  button.disabled = true;
  try {
    const order = state.workOrders.find((w) => w.id === workOrderId);
    const rev = revisionOverride ?? order?.revision ?? 1;
    const result = await assignWorkOrderToCrew(workOrderId, crewId, rev);
    state.selectedCrewId = crewId;
    state.dispatchPreviewWorkOrderId = '';
    setWorkspace(await loadWorkspaceOnce());
    toast(`${crewName(crewId)} dispatched to ${result.reference}.`);
  } catch (error) {
    if (error.status === 409) {
      setWorkspace(await loadWorkspaceOnce());
    }
    toast(error.message, 'error');
  } finally {
    button.disabled = false;
  }
}

async function autoDispatchWorkOrder(workOrderId, button) {
  button.disabled = true;
  try {
    const order = state.workOrders.find((w) => w.id === workOrderId);
    const result = await autoAssignWorkOrder(workOrderId, order?.revision ?? 1);
    state.selectedCrewId = result.workOrder.assignedCrewId;
    state.dispatchPreviewWorkOrderId = '';
    setWorkspace(await loadWorkspaceOnce());
    toast(`${crewName(result.workOrder.assignedCrewId)} selected by workload and location.`);
  } catch (error) {
    if (error.status === 409) setWorkspace(await loadWorkspaceOnce());
    toast(error.message, 'error');
  } finally {
    button.disabled = false;
  }
}

function renderCrews() {
  const openOrders = state.workOrders.filter((item) => !['resolved', 'closed'].includes(item.status));
  const unassigned = openOrders.filter((item) => !item.assignedCrewId).sort((first, second) => {
    const rank = { critical: 0, high: 1, normal: 2, low: 3 };
    return rank[first.priority] - rank[second.priority] || new Date(first.createdAt) - new Date(second.createdAt);
  });
  if (!state.crews.some((crew) => crew.id === state.selectedCrewId)) {
    state.selectedCrewId = state.crews.find((crew) => crew.status === 'available')?.id || state.crews[0]?.id || '';
  }
  const selectedCrew = state.crews.find((crew) => crew.id === state.selectedCrewId);
  const crewsWithLocation = state.crews.filter((crew) => latestCrewLocation(crew.id));
  const freshLocations = crewsWithLocation.filter((crew) => locationAgeMinutes(latestCrewLocation(crew.id)) <= 30);
  const responding = state.crews.filter((crew) => ['assigned', 'en_route', 'on_site'].includes(crew.status));
  const summary = document.querySelector('#crew-dispatch-summary');
  const summaryItems = [
    ['Available crews', state.crews.filter((crew) => crew.status === 'available').length],
    ['Active on jobs', responding.length],
    ['Fresh GPS (<30m)', `${freshLocations.length} of ${state.crews.length}`],
    ['Unassigned queue', unassigned.length]
  ];
  summary.replaceChildren(...summaryItems.map(([label, value]) => {
    const item = element('div', 'summary-tile');
    item.append(element('small', '', label), element('strong', '', String(value)));
    return item;
  }));

  const crewList = document.querySelector('#crew-control-list');
  crewList.replaceChildren(...state.crews.map((crew) => {
    const location = latestCrewLocation(crew.id);
    const age = locationAgeMinutes(location);
    const freshness = !location ? 'none' : age <= 30 ? 'fresh' : age <= 240 ? 'aging' : 'stale';
    const activeJobs = openOrders.filter((item) => item.assignedCrewId === crew.id);
    const conflicts = [];
    if (crew.status === 'offline' && activeJobs.length > 0) conflicts.push('Offline with active assignment');
    if (activeJobs.filter((w) => w.priority === 'critical').length > 1) conflicts.push('Multiple critical jobs');
    if (activeJobs.length >= 4) conflicts.push('High workload (4+ jobs)');

    const card = element('div', `crew-card${crew.id === state.selectedCrewId ? ' is-selected' : ''}`);
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    card.setAttribute('aria-pressed', String(crew.id === state.selectedCrewId));
    card.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      selectCrewForDispatch(crew.id);
    });
    card.addEventListener('keydown', (e) => {
      if (e.target !== card) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        selectCrewForDispatch(crew.id);
      }
    });
    const top = element('div', 'crew-card__top');
    const titleBox = element('div');
    titleBox.append(
      element('strong', '', crew.name),
      element('small', '', `${crew.shiftName || 'Day shift'} (${crew.shiftStart || '08:00'}–${crew.shiftEnd || '20:00'})${crew.homeDistrict ? ` · ${crew.homeDistrict}` : ''}`)
    );
    const statusBox = element('div', 'inline-actions');
    statusBox.append(
      element('span', `crew-state crew-state--${crew.status}`, crew.status.replace('_', ' ')),
      element('span', 'mono', `${activeJobs.length} open`)
    );
    top.append(titleBox, statusBox);

    const meta = element('div', 'crew-card__meta');
    meta.append(
      element('span', '', `${crew.vehicle || 'No vehicle'} · ${crew.members || 0} staff · ${crew.lead || 'No lead'}`),
      element('span', `crew-freshness crew-freshness--${freshness}`, location ? `GPS ${age <= 1 ? 'live' : `${age}m ago`}${freshness === 'stale' ? ' (stale)' : ''}` : 'GPS off')
    );

    const actions = element('div', 'inline-actions');
    const locate = element('button', 'text-button', 'Locate on map');
    locate.type = 'button';
    locate.disabled = !location;
    locate.addEventListener('click', () => selectCrewForDispatch(crew.id, { focus: true }));
    actions.append(locate);
    if (state.session?.profile?.role === 'admin') {
      const edit = element('button', 'text-button', 'Edit shift & crew');
      edit.type = 'button';
      edit.addEventListener('click', () => openCrewDialog(crew));
      actions.append(edit);
    }

    card.append(top, meta);
    conflicts.forEach((c) => card.append(element('div', 'crew-conflict-tag', `Conflict: ${c}`)));
    card.append(actions);
    return card;
  }));

  const activeWork = document.querySelector('#crew-active-work');
  const selectedJobs = selectedCrew ? openOrders.filter((item) => item.assignedCrewId === selectedCrew.id) : [];
  const activeHeader = element('div', 'desk-section__head');
  activeHeader.append(element('h3', '', selectedCrew ? `${selectedCrew.name} schedule` : 'Crew assignments'), element('span', 'mono', String(selectedJobs.length)));
  activeWork.replaceChildren(activeHeader, ...selectedJobs.map((workOrder) => {
    const row = element('div', 'incident-address-row');
    const left = element('div');
    left.append(element('strong', '', `${workOrder.reference} · ${workOrder.category}`), element('div', 'report-log-feedback', workOrder.address));
    const openBtn = element('button', 'text-button', 'Open');
    openBtn.type = 'button';
    openBtn.onclick = () => openWorkOrderDialog(workOrder);
    row.addEventListener('mouseenter', () => {
      state.dispatchPreviewWorkOrderId = workOrder.id;
      renderCrewDispatchMap(state.crews, state.locations, state.workOrders, state.selectedCrewId, workOrder.id);
    });
    row.append(left, statusPill(workOrder.status), openBtn);
    return row;
  }));
  if (!selectedJobs.length) activeWork.append(element('p', 'report-log-feedback', 'No active assignments for this crew.'));

  const queue = document.querySelector('#dispatch-queue');
  queue.replaceChildren(...unassigned.map((workOrder) => {
    const row = element('article', 'dispatch-queue-row');
    const identity = element('button', 'crew-preview');
    identity.type = 'button';
    identity.title = t('staff.preview');
    identity.append(
      element('strong', '', workOrder.address || localizedCategory(workOrder.category)),
      element('div', '', localizedCategory(workOrder.category)),
      element('small', 'report-log-feedback', [t('priority.' + workOrder.priority), workOrder.reference, formatRelativeTime(workOrder.createdAt, Date.now(), getLang())].join(' · '))
    );
    identity.addEventListener('click', () => {
      state.dispatchPreviewWorkOrderId = workOrder.id;
      const positions = document.querySelector('#crew-position-panel');
      positions.open = true;
      renderCrews();
      positions.scrollIntoView({ block: 'nearest' });
    });
    const selectedLocation = selectedCrew ? latestCrewLocation(selectedCrew.id)?.location : null;
    const distance = distanceBetweenLocations(selectedLocation, workOrder.location);
    const context = element('div', 'inline-actions');
    context.append(
      priorityPill(workOrder.priority),
      element('span', 'report-log-feedback', distance === null ? 'No GPS distance' : formatQuantity(distance * 1000, 'distance', appConfig.measurementSystem, getLang()))
    );
    const actions = element('div', 'inline-actions');
    const automatic = element('button', 'button button--secondary button--sm', 'Auto-dispatch');
    automatic.type = 'button';
    automatic.addEventListener('click', () => autoDispatchWorkOrder(workOrder.id, automatic));
    const assign = element('button', 'button button--primary button--sm', selectedCrew ? `Assign ${selectedCrew.name}` : 'Select crew');
    assign.type = 'button';
    assign.disabled = !selectedCrew || selectedCrew.status === 'offline';
    assign.addEventListener('click', () => dispatchWorkOrder(workOrder.id, selectedCrew.id, assign, workOrder.revision));
    actions.append(automatic, assign);
    row.append(identity, context, actions);
    return row;
  }));
  document.querySelector('#dispatch-queue-empty').hidden = unassigned.length > 0;
  document.querySelector('#dispatch-queue-count').textContent = `${unassigned.length} unassigned`;
  document.querySelector('#crew-location-count').textContent = `${crewsWithLocation.length} GPS positions`;
  document.querySelector('#crew-map-caption').textContent = selectedCrew
    ? `${selectedCrew.name} (${selectedCrew.shiftStart || '08:00'}–${selectedCrew.shiftEnd || '20:00'}) · preview jobs below`
    : 'Latest opt-in field positions and active jobs';
  renderCrewDispatchMap(state.crews, state.locations, state.workOrders, state.selectedCrewId, state.dispatchPreviewWorkOrderId);
}

function renderMessageThread(container, messages) {
  if (!messages.length) {
    const empty = element('div', 'chat-placeholder');
    empty.append(
      element('strong', '', workOrderText('noMessages')),
      element('p', '', workOrderText('firstMessage'))
    );
    container.replaceChildren(empty);
    return;
  }
  const currentUserId = state.session?.user?.id || 'demo-dispatcher';
  container.replaceChildren(...messages.map((message) => {
    const own = message.author.id === currentUserId || (state.session?.mode === 'demo' && message.author.role === 'dispatcher');
    const wrapper = element('div', `chat-message${own ? ' chat-message--own' : ''}${message.visibility === 'internal' ? ' chat-message--internal' : ''}`);
    const header = element('div', 'chat-message__meta');
    const sentAgo = formatRelativeTime(message.createdAt, Date.now(), getLang());
    header.append(
      element('strong', '', message.author.displayName),
      element('span', '', message.visibility === 'internal' ? `${workOrderText('internal')} · ${sentAgo}` : sentAgo)
    );
    wrapper.append(header, element('p', '', message.body));
    return wrapper;
  }));
  container.scrollTop = container.scrollHeight;
}

function filteredConversations() {
  const search = document.querySelector('#conversation-search')?.value.trim().toLowerCase() || '';
  if (state.activeConversationType === 'support') {
    return state.supportThreads.filter((thread) => {
      const resident = thread.resident;
      return !search || `${resident.displayName} ${resident.email} ${resident.phone}`.toLowerCase().includes(search);
    });
  }
  return state.conversations.filter((conversation) => {
    const workOrder = conversation.workOrder;
    return !search || `${workOrder.reference} ${workOrder.address} ${workOrder.reporterName}`.toLowerCase().includes(search);
  });
}

function renderConversations() {
  const conversations = filteredConversations();
  const reportUnread = state.conversations.reduce((sum, item) => sum + Number(item.unreadCount || 0), 0);
  const supportUnread = state.supportThreads.reduce((sum, item) => sum + Number(item.unreadCount || 0), 0);
  const totalUnread = reportUnread + supportUnread;
  document.querySelector('#nav-message-count').textContent = String(totalUnread);
  document.querySelector('#nav-message-count').hidden = totalUnread === 0;
  document.querySelector('#conversation-unread-summary').textContent = totalUnread ? `${totalUnread} unread` : 'Up to date';
  const list = document.querySelector('#conversation-list');
  if (!conversations.length) {
    list.replaceChildren(element('div', 'conversation-empty', state.activeConversationType === 'support'
      ? 'No matching general support conversations.'
      : 'No matching report conversations.'));
    return;
  }
  if (state.activeConversationType === 'support') {
    list.replaceChildren(...conversations.map((thread) => {
      const button = element('button', `conversation-item${state.activeConversationId === thread.id ? ' is-active' : ''}`);
      button.type = 'button';
      const top = element('span', 'conversation-item__top');
      top.append(
        element('strong', '', thread.status === 'open' ? 'General support' : 'Closed'),
        element('time', '', thread.lastMessage ? formatRelativeTime(thread.lastMessage.createdAt) : 'No messages')
      );
      button.append(
        top,
        element('span', 'conversation-item__name', thread.resident.displayName || thread.resident.email),
        element('span', 'conversation-item__preview', thread.lastMessage?.body || 'Conversation created')
      );
      if (thread.unreadCount) button.append(element('b', '', String(thread.unreadCount)));
      button.addEventListener('click', () => selectConversation(thread.id, 'support'));
      return button;
    }));
    return;
  }
  list.replaceChildren(...conversations.map((conversation) => {
    const item = conversation.workOrder;
    const button = element('button', `conversation-item${state.activeConversationId === item.id ? ' is-active' : ''}`);
    button.type = 'button';
    const top = element('span', 'conversation-item__top');
    top.append(element('strong', '', item.reference), element('time', '', conversation.lastMessage ? formatRelativeTime(conversation.lastMessage.createdAt) : 'No messages'));
    const preview = conversation.lastMessage?.body || `${item.category} · ${item.address}`;
    button.append(top, element('span', 'conversation-item__name', item.reporterName || 'Internal report'), element('span', 'conversation-item__preview', preview));
    if (conversation.unreadCount) button.append(element('b', '', String(conversation.unreadCount)));
    button.addEventListener('click', () => selectConversation(item.id, 'work_order'));
    return button;
  }));
}

async function selectConversation(conversationId, type = state.activeConversationType, { markRead = true } = {}) {
  state.activeConversationId = conversationId;
  state.activeConversationType = type;
  renderConversations();
  document.querySelectorAll('[data-conversation-mode]').forEach((button) => {
    button.classList.toggle('is-active', button.dataset.conversationMode === type);
  });
  const workOrderButton = document.querySelector('#open-chat-work-order');
  const supportButton = document.querySelector('#toggle-support-thread');
  const visibilityControl = document.querySelector('#chat-visibility-control');
  if (type === 'support') {
    const thread = state.supportThreads.find((item) => item.id === conversationId);
    if (!thread) return;
    document.querySelector('#chat-title').textContent = thread.resident.displayName || thread.resident.email;
    document.querySelector('#chat-subtitle').textContent = `${thread.resident.email}${thread.resident.phone ? ` · ${thread.resident.phone}` : ''}`;
    document.querySelector('#chat-composer').hidden = false;
    workOrderButton.hidden = true;
    supportButton.hidden = false;
    supportButton.textContent = thread.status === 'closed' ? 'Reopen conversation' : 'Close conversation';
    visibilityControl.hidden = true;
    document.querySelector('#chat-messages').replaceChildren(element('div', 'chat-placeholder', 'Loading support conversation…'));
    try {
      if (markRead) await markSupportMessagesRead(conversationId);
      state.activeMessages = await getSupportMessages(conversationId);
      renderMessageThread(document.querySelector('#chat-messages'), state.activeMessages);
    } catch (error) {
      toast(error.message, 'error');
    }
    return;
  }
  supportButton.hidden = true;
  visibilityControl.hidden = false;
  const conversation = state.conversations.find((item) => item.workOrder.id === conversationId);
  const workOrder = conversation?.workOrder || state.workOrders.find((item) => item.id === conversationId);
  if (!workOrder) return;
  document.querySelector('#chat-title').textContent = `${workOrder.reference} · ${workOrder.reporterName || 'Internal report'}`;
  document.querySelector('#chat-subtitle').textContent = `${workOrder.category} · ${workOrder.address}`;
  document.querySelector('#chat-composer').hidden = false;
  workOrderButton.hidden = false;
  document.querySelector('#chat-messages').replaceChildren(element('div', 'chat-placeholder', 'Loading conversation…'));
  try {
    if (markRead) await markWorkOrderMessagesRead(conversationId);
    state.activeMessages = await getWorkOrderMessages(conversationId);
    renderMessageThread(document.querySelector('#chat-messages'), state.activeMessages);
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function sendActiveConversationMessage() {
  const input = document.querySelector('#chat-input');
  const body = input.value.trim();
  if (!state.activeConversationId || !body) return;
  const button = document.querySelector('#send-chat-message');
  button.disabled = true;
  try {
    if (state.activeConversationType === 'support') {
      await sendSupportMessage(state.activeConversationId, body);
    } else {
      await sendWorkOrderMessage(state.activeConversationId, body, document.querySelector('#chat-visibility').value);
    }
    input.value = '';
    setWorkspace(await loadWorkspaceOnce());
    await selectConversation(state.activeConversationId, state.activeConversationType, { markRead: false });
  } catch (error) {
    toast(error.message, 'error');
  } finally {
    button.disabled = false;
  }
}

function renderBreakdown(container, entries, emptyKey) {
  const maximum = Math.max(1, ...entries.map(([, count]) => count));
  if (!entries.length) {
    container.replaceChildren(element('p', 'analytics-empty', reportText(emptyKey)));
    return;
  }
  container.replaceChildren(...entries.map(([label, count]) => {
    const row = element('div', 'breakdown-row');
    const heading = element('div');
    heading.append(element('span', '', label), element('strong', '', formatNumber(count)));
    const track = element('div', 'breakdown-track');
    const bar = element('i');
    bar.style.width = `${Math.max(2, count / maximum * 100)}%`;
    track.append(bar);
    row.append(heading, track);
    return row;
  }));
}

function reportText(key, ...values) {
  return t(`analytics.${key}`).replace(/\{(\d+)\}/g, (_, index) => values[index] ?? '');
}

function formatDuration(minutes) {
  if (minutes === null || !Number.isFinite(Number(minutes))) return null;
  const value = Math.max(0, Math.round(Number(minutes)));
  if (value < 60) return `${formatNumber(value)} ${reportText('unitM')}`;
  if (value < 1440) return `${formatNumber(Math.floor(value / 60))} ${reportText('unitH')} ${formatNumber(value % 60)} ${reportText('unitM')}`;
  return `${formatNumber(Math.floor(value / 1440))} ${reportText('unitD')} ${formatNumber(Math.floor(value % 1440 / 60))} ${reportText('unitH')}`;
}

function inspectAnalyticsRecords(data, metric, title, day) {
  void openAnalyticsDrilldown(metric, title, {
    ...data.filters, from: data.range.from, to: data.range.to, day
  }, {
    openRecord: {
      work_order(id) {
        const item = state.workOrders.find((order) => order.id === id);
        if (item) openWorkOrderDialog(item);
      },
      incident(id) {
        showView('incidents');
        incidentController?.open('', id);
      },
      outage(id) {
        const item = state.outages.find((outage) => outage.id === id);
        if (item) openOutageDialog(item);
      },
      asset(id) {
        const item = state.assets.find((asset) => asset.id === id);
        if (item) openAssetDialog(item);
      }
    },
    onToast: (message, isError) => toast(message, isError ? 'error' : 'success')
  });
}

function analyticsButton(text, click, css = 'text-button') {
  const button = element('button', css, text);
  button.type = 'button';
  button.addEventListener('click', click);
  return button;
}

function renderVolumeChart(data) {
  const chart = document.querySelector('#volume-chart');
  const table = document.querySelector('#analytics-daily-table');
  const entries = data.daily;
  const dayLabel = new Intl.DateTimeFormat(localeTag(), { timeZone: 'UTC', month: 'short', day: 'numeric' });
  const formatDay = (day) => dayLabel.format(new Date(`${day}T12:00:00Z`));
  const hasVolume = entries.some((item) => item.received || item.resolved);
  table.closest('details').hidden = !hasVolume;
  if (!hasVolume) {
    chart.replaceChildren(element('p', 'analytics-empty', reportText('emptyVolume')));
    table.replaceChildren();
    return;
  }

  const top = 23;
  const right = 930;
  const bottom = 258;
  const left = 46;
  const height = bottom - top;
  const slotWidth = (right - left) / entries.length;
  const barWidth = Math.min(30, slotWidth * 0.34);
  const maximum = Math.max(...entries.flatMap((item) => [item.received, item.resolved]));
  const stepSize = Math.max(1, Math.ceil(maximum / 5));
  const stepCount = Math.ceil(maximum / stepSize);
  const scale = stepSize * stepCount;
  function svgNode(tag, attributes = {}, text) {
    const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    if (text !== undefined) node.textContent = text;
    return node;
  }
  const svg = svgNode('svg', {
    viewBox: '0 0 950 294', role: 'img', class: 'analytics-chart',
    'aria-label': reportText('volume')
  });
  for (let step = 0; step <= stepCount; step += 1) {
    const y = bottom - step / stepCount * height;
    svg.append(
      svgNode('line', { x1: left, y1: y, x2: right, y2: y, class: 'analytics-chart__grid' }),
      svgNode('text', { x: left - 10, y: y + 4, 'text-anchor': 'end', class: 'analytics-chart__axis' }, formatNumber(step * stepSize))
    );
  }
  const labelEvery = Math.ceil(entries.length / 6);
  entries.forEach((item, index) => {
    const x = left + (index + 0.5) * slotWidth;
    const group = svgNode('g');
    group.append(svgNode('title', {}, reportText('chartBar', formatDay(item.date), formatNumber(item.received), formatNumber(item.resolved))));
    for (const [series, position] of [['received', x - barWidth], ['resolved', x + 1]]) {
      if (!item[series]) continue;
      const columnHeight = item[series] / scale * height;
      group.append(svgNode('rect', {
        x: position, y: bottom - columnHeight, width: barWidth, height: columnHeight, class: `analytics-chart__bar--${series}`
      }));
    }
    svg.append(group);
    if (index % labelEvery === 0 || index === entries.length - 1 && index % labelEvery > labelEvery / 2) {
      const labelX = Math.min(right - 28, Math.max(left + 20, x));
      svg.append(svgNode('text', { x: labelX, y: 283, 'text-anchor': 'middle', class: 'analytics-chart__axis' }, formatDay(item.date)));
    }
  });
  chart.replaceChildren(svg);
  table.replaceChildren(...[...entries].reverse().map((item) => {
    const row = element('tr');
    const date = formatDay(item.date);
    row.append(element('td', '', date));
    for (const metric of ['received', 'resolved']) {
      const cell = element('td');
      const value = formatNumber(item[metric]);
      if (item[metric]) {
        const title = `${reportText(metric)} · ${date}`;
        const records = analyticsButton(value, () => inspectAnalyticsRecords(data, metric, title, item.date));
        records.setAttribute('aria-label', `${title} · ${value} · ${reportText('viewRecords')}`);
        cell.append(records);
      } else {
        cell.textContent = value;
      }
      row.append(cell);
    }
    return row;
  }));
}

function reportRow(...cells) {
  const row = element('tr');
  row.append(...cells.map((cell) => cell instanceof HTMLElement ? cell : element('td', '', cell)));
  return row;
}

function renderReportTable(selector, rows, columns, emptyKey) {
  const body = document.querySelector(selector);
  if (rows.length) {
    body.replaceChildren(...rows);
    return;
  }
  const empty = element('td', 'analytics-empty', reportText(emptyKey));
  empty.colSpan = columns;
  body.replaceChildren(reportRow(empty));
}

function renderReportStats(selector, rows, data) {
  const container = document.querySelector(selector);
  const list = element('dl', 'analytics-stats');
  for (const [key, value, metric, tone] of rows) {
    const entry = element('div', `analytics-stat${tone && value ? ` analytics-stat--${tone}` : ''}`);
    const title = reportText(key);
    const control = metric ? analyticsButton(title, () => inspectAnalyticsRecords(data, metric, title)) : title;
    const term = element('dt');
    term.append(control);
    entry.append(term, element('dd', '', formatNumber(value)));
    list.append(entry);
  }
  container.replaceChildren(list);
}

function renderReportMetrics(selector, rows, data) {
  const container = document.querySelector(selector);
  container.replaceChildren(...rows.map(([key, value, definition, unavailable, metric, sampleLabel]) => {
    const article = element('article', 'analytics-metric');
    const title = reportText(key);
    article.append(element('h3', '', title));
    if (value === null) {
      article.append(element('p', 'analytics-metric__empty', reportText(unavailable)));
    } else {
      article.append(
        element('strong', 'analytics-metric__value', value),
        element('p', 'analytics-metric__sample', reportText(sampleLabel, formatNumber(definition?.sampleSize))),
        analyticsButton(reportText('viewRecords'), () => inspectAnalyticsRecords(data, metric, title))
      );
    }
    return article;
  }));
}

function renderAnalytics() {
  const data = state.analytics;
  const content = document.querySelector('#analytics-content');
  content.hidden = !data;
  if (!data) return;
  const formatter = new Intl.DateTimeFormat(localeTag(), { dateStyle: 'medium', timeZone: data.range.timeZone || appConfig.timezone });
  document.querySelector('#analytics-range').textContent = formatter.formatRange(new Date(data.range.from), new Date(data.range.to));
  document.querySelector('#analytics-status').replaceChildren();

  const summary = data.summary;
  renderReportStats('#analytics-kpis', [
    ['activeIncidents', summary.activeIncidents, 'active_incidents'],
    ['activeOutages', summary.activeOutages, 'active_outages', 'warning'],
    ['openWork', summary.backlog, 'backlog'],
    ['overdue', summary.overdueWorkOrders, 'overdue', 'danger'],
    ['unassigned', summary.unassigned, 'unassigned']
  ], data);

  const definitions = data.metricDefinitions || {};
  renderReportMetrics('#analytics-response-metrics', [
    ['responseMedian', formatDuration(summary.medianResponseMinutes), definitions.medianResponseMinutes, 'responseNone', 'first_response', 'orderSample'],
    ['resolutionMedian', formatDuration(summary.medianResolutionMinutes), definitions.medianResolutionMinutes, 'resolutionNone', 'resolved', 'orderSample'],
    ['compliance', summary.slaCompliance == null ? null : new Intl.NumberFormat(localeTag(), { style: 'percent' }).format(summary.slaCompliance / 100),
      definitions.slaCompliance, 'slaNone', 'sla_cohort', 'orderSample']
  ], data);
  renderReportMetrics('#analytics-restoration-metrics', [
    ['outageMedian', formatDuration(summary.medianOutageRestorationMinutes), definitions.medianOutageRestorationMinutes, 'outageNone', 'restored_outages', 'outageSample']
  ], data);

  renderVolumeChart(data);
  const maintenance = data.maintenance || {};
  renderReportStats('#backlog-summary', [
    ['maintenanceAssets', maintenance.totalAssets],
    ['maintenanceRisk', (maintenance.criticalAssets || 0) + (maintenance.poorAssets || 0), 'critical_assets', 'warning'],
    ['maintenanceOverdue', maintenance.overdueServices],
    ['maintenanceDue', maintenance.duePmSchedules],
    ['maintenanceEvents', maintenance.eventsInPeriod]
  ], data);

  renderReportTable('#sla-table', data.priorities.map((item) => {
    const priority = element('td');
    priority.append(priorityPill(item.priority));
    const within = item.completed ? `${formatNumber(item.completedWithinTarget)} (${formatNumber(item.compliance)}%)` : '—';
    return reportRow(priority, formatDuration(item.targetMinutes) || '—', formatNumber(item.received), formatNumber(item.completed), within,
      element('td', item.openBreaches ? 'desk-row-overdue' : '', formatNumber(item.openBreaches)));
  }), 6, 'emptyVolume');
  renderBreakdown(document.querySelector('#category-breakdown'),
    data.categories.map((item) => [localizedCategory(item.category), item.count]), 'emptyCategory');
  renderBreakdown(document.querySelector('#analytics-incident-breakdown'),
    (data.incidentBreakdown?.byStatus || []).map((item) => [t(`incident.status.${item.status}`, item.status), item.count]), 'emptyIncidents');
  renderReportTable('#crew-workload-table', data.crewWorkload.map((crew) => reportRow(
    crew.name, crew.shiftName || '—', localizedStatus(crew.status), formatNumber(crew.active), formatNumber(crew.resolved)
  )), 5, 'emptyCrews');
  renderReportTable('#repeated-failures-table', (data.repeatedFailures || []).map((item) => reportRow(
    item.address, item.district || '—', formatNumber(item.count), (item.categories || []).map(localizedCategory).join(', ')
  )), 4, 'emptyRepeat');
  renderReportTable('#district-distribution-table', (data.geographicDistribution || []).map((item) => reportRow(
    item.district, formatNumber(item.workOrders), formatNumber(item.open),
    element('td', item.critical ? 'desk-row-overdue' : '', formatNumber(item.critical))
  )), 4, 'emptyDistrict');
}

let analyticsRequest = 0;
async function loadAnalytics() {
  const request = ++analyticsRequest;
  state.analytics = null;
  renderAnalytics();
  document.querySelector('#analytics-range').textContent = '';
  const status = document.querySelector('#analytics-status');
  status.textContent = reportText('loading');
  try {
    const data = await getOperationsAnalytics(state.analyticsDays, {
      priority: state.analyticsPriority,
      category: state.analyticsCategory
    });
    if (request !== analyticsRequest) return;
    state.analytics = data;
    renderAnalytics();
  } catch (error) {
    if (request !== analyticsRequest) return;
    status.replaceChildren(element('p', '', reportText('loadError')), element('p', 'muted-copy', error.message),
      analyticsButton(reportText('retry'), () => void loadAnalytics()));
  }
}

function renderArchive() {
  const query = document.querySelector('#archive-search').value.trim().toLocaleLowerCase();
  const matches = (...values) => values.join(' ').toLocaleLowerCase().includes(query);
  const workOrders = state.workOrders
    .filter((item) => ['resolved', 'closed'].includes(item.status) && matches(item.reference, item.category, item.address, crewName(item.assignedCrewId)))
    .sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
  const workOrderBody = document.querySelector('#archive-work-orders');
  workOrderBody.replaceChildren(...workOrders.map((item) => {
    const row = document.createElement('tr');
    const location = element('td', 'table-address');
    location.append(element('span', 'record-location', item.address || t('desk.rowNoAddress')), element('small', '', item.reference));
    const status = element('td');
    status.append(statusPill(item.status));
    row.append(location, element('td', '', localizedCategory(item.category)), status, element('td', '', crewName(item.assignedCrewId)), element('td', 'table-time', formatOperationalDate(item.updatedAt)));
    row.tabIndex = 0;
    row.addEventListener('click', () => openWorkOrderDialog(item));
    row.addEventListener('keydown', (event) => { if (event.key === 'Enter') openWorkOrderDialog(item); });
    return row;
  }));
  document.querySelector('#archive-work-order-count').textContent = registerLabel('workCount', formatNumber(workOrders.length));
  if (!workOrders.length) {
    const cell = workOrderBody.insertRow().insertCell();
    cell.colSpan = 5;
    cell.textContent = t(query ? 'staff.noMatch' : 'staff.archiveEmpty');
  }

  const outages = state.outages
    .filter((item) => item.status === 'resolved' && matches(item.title, item.address, item.district))
    .sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
  const outageBody = document.querySelector('#archive-outages');
  outageBody.replaceChildren(...outages.map((item) => {
    const row = document.createElement('tr');
    const incident = element('td'); incident.append(element('strong', '', item.title), outageState(item.status));
    row.append(incident, element('td', 'table-address', item.address), element('td', 'table-number', Number(item.impactedCustomers || 0).toLocaleString()), element('td', 'table-time', formatOperationalDate(item.startAt)), element('td', 'table-time', formatOperationalDate(item.updatedAt)));
    row.tabIndex = 0;
    row.addEventListener('click', () => openOutageDialog(item));
    row.addEventListener('keydown', (event) => { if (event.key === 'Enter') openOutageDialog(item); });
    return row;
  }));
  document.querySelector('#archive-outage-count').textContent = registerLabel('outageCount', formatNumber(outages.length));
  if (!outages.length) {
    const cell = outageBody.insertRow().insertCell();
    cell.colSpan = 5;
    cell.textContent = t(query ? 'staff.noMatch' : 'staff.archiveEmpty');
  }
}

function showTemporaryPassword(password) {
  document.querySelector('#temporary-password').textContent = password;
  document.querySelector('#temporary-password-dialog').showModal();
}

function renderAdminUsers() {
  const body = document.querySelector('#admin-users-table');
  const currentUserId = state.session?.user?.id;
  body.replaceChildren(...state.adminUsers.map((user) => {
    const row = document.createElement('tr');
    const identity = element('td');
    identity.append(element('strong', '', user.displayName), element('small', '', `${user.email}${user.phone ? ` · ${user.phone}` : ''}`));
    const status = element('td');
    status.append(element('span', `account-state account-state--${user.accountStatus}`, user.accountStatus));
    const actions = element('td');
    const actionGroup = element('div', 'inline-actions');
    const resetButton = element('button', 'text-button', 'Reset password');
    resetButton.type = 'button';
    resetButton.disabled = user.id === currentUserId;
    resetButton.addEventListener('click', async () => {
      if (!window.confirm(`Reset the password for ${user.displayName}? Their active sessions will end.`)) return;
      try {
        const result = await resetAdminUserPassword(user.id);
        showTemporaryPassword(result.temporaryPassword);
        await loadAdminUsers();
      } catch (error) {
        toast(error.message, 'error');
      }
    });
    const statusButton = element('button', `text-button${user.accountStatus === 'active' ? ' text-button--danger' : ''}`, user.accountStatus === 'active' ? 'Block' : 'Activate');
    statusButton.type = 'button';
    statusButton.disabled = user.id === currentUserId;
    statusButton.addEventListener('click', async () => {
      const nextStatus = user.accountStatus === 'active' ? 'blocked' : 'active';
      if (nextStatus === 'blocked' && !window.confirm(`Block ${user.displayName} and end their sessions?`)) return;
      try {
        await setAdminUserStatus(user.id, nextStatus);
        await loadAdminUsers();
        toast(nextStatus === 'blocked' ? 'User blocked.' : 'User activated.');
      } catch (error) {
        toast(error.message, 'error');
      }
    });
    actionGroup.append(resetButton, statusButton);
    actions.append(actionGroup);
    row.append(
      identity,
      element('td', '', user.role),
      element('td', '', user.crewName || '—'),
      status,
      element('td', 'table-number', String(user.activeSessions || 0)),
      actions
    );
    return row;
  }));
}

async function loadAdminUsers() {
  try {
    state.adminUsers = await getAdminUsers();
    state.adminLoaded = true;
    renderAdminUsers();
  } catch (error) {
    state.adminLoaded = false;
    toast(error.message, 'error');
  }
}

async function submitStaffUser(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = form.querySelector('[type="submit"]');
  submit.disabled = true;
  try {
    const result = await createAdminUser(Object.fromEntries(new FormData(form)));
    form.reset();
    document.querySelector('#staff-user-dialog').close();
    showTemporaryPassword(result.temporaryPassword);
    await loadAdminUsers();
  } catch (error) {
    toast(error.message, 'error');
  } finally {
    submit.disabled = false;
  }
}

function renderAll() {
  deskController?.update({
    workOrders: state.workOrders,
    crews: state.crews,
    outages: state.outages,
    locations: state.locations,
    assets: state.assets
  });
  incidentController?.refresh();
  renderMetrics();
  renderRecentWorkOrders();
  renderCrewSummary();
  renderDashboardBriefings();
  renderWorkOrders();
  renderCustomers();
  renderOutages();
  renderAssets();
  renderCrews();
  renderConversations();
  renderAnalytics();
  renderArchive();
  gisController?.update(state);
}

function setWorkspace(snapshot) {
  state.workOrders = snapshot.workOrders || [];
  state.incidents = snapshot.incidents || state.incidents || [];
  state.assets = snapshot.assets || [];
  state.outages = snapshot.outages || [];
  state.crews = snapshot.crews || [];
  state.locations = snapshot.locations || [];
  state.conversations = snapshot.conversations || [];
  state.supportThreads = snapshot.supportThreads || [];
  state.dispatchers = snapshot.dispatchers || [];
  renderAll();
}

async function refreshWorkspace() {
  try {
    setWorkspace(await loadWorkspaceOnce());
    if (state.activeView === 'customers') await loadCustomerDirectory(state.accountDirectory.page);
    toast('Workspace refreshed.');
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function refreshSystemHealth() {
  const status = document.querySelector('#system-health-status');
  const list = document.querySelector('#system-health-list');
  const button = document.querySelector('#system-health-reload');
  button.disabled = true;
  status.textContent = t('diagnostics.loading');
  try {
    const health = await apiRequest('/api/admin/diagnostics', { signal: AbortSignal.timeout(5000) });
    const checked = (worker) => {
      if (!worker.scheduled) return t('diagnostics.inactive');
      if (worker.failed) return t('diagnostics.failed');
      return worker.lastCheckAt ? formatOperationalDate(worker.lastCheckAt) : t('diagnostics.awaiting');
    };
    const counts = ([queued, failed]) => new Intl.NumberFormat(getLang()).format(queued) + ' / ' +
      new Intl.NumberFormat(getLang()).format(failed);
    list.replaceChildren(...[
      [t('diagnostics.release'), health.version],
      [t('diagnostics.storage'), health.storage + ' · ' + health.schemaVersion],
      [t('diagnostics.maintenance'), checked(health.maintenance)],
      [t('diagnostics.escalation'), checked(health.escalations)],
      [t('diagnostics.unacknowledged'), health.unacknowledgedEscalations],
      [t('diagnostics.delivery'), counts([health.delivery.queued, health.delivery.failed])]
    ].map(([label, value]) => {
      const row = element('div');
      row.append(element('dt', '', label), element('dd', '', String(value)));
      return row;
    }));
    status.textContent = '';
  } catch {
    status.textContent = t('diagnostics.unavailable');
    list.replaceChildren();
  } finally {
    button.disabled = false;
  }
}

function showView(view) {
  state.activeView = view;
  document.querySelectorAll('.nav-item').forEach((item) => {
    const active = item.dataset.view === view;
    item.classList.toggle('is-active', active);
    if (active) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  });
  document.querySelectorAll('.view').forEach((section) => section.classList.toggle('is-active', section.dataset.section === view));
  document.querySelector('#view-title').textContent = t(viewMeta[view]);
  if (view === 'settings') loadNotificationSettings();
  if (view === 'workOrders') renderWorkOrders();
  if (view === 'outages') renderOutages();
  if (view === 'desk') {
    deskController?.update({
      workOrders: state.workOrders,
      crews: state.crews,
      outages: state.outages,
      locations: state.locations,
      assets: state.assets
    });
  }
  if (view === 'incidents') {
    incidentController?.open();
  }
  if (view === 'shifts') {
    shiftsController?.refresh();
  }
  if (view === 'network') {
    gisController?.open();
    gisController?.update(state);
  }
  if (view === 'assets' && !document.querySelector('#asset-maintenance').hidden) pmController?.refresh();
  if (view === 'admin') {
    adminExtrasController?.refresh();
    void refreshSystemHealth();
  }
  if (view === 'crews') {
    if (!state.crewMapInitialized) {
      initializeCrewDispatchMap(document.querySelector('#crew-dispatch-map'));
      state.crewMapInitialized = true;
    }
    renderCrews();
    resizeCrewDispatchMap();
  }
  if (view === 'messages') {
    commController?.refresh();
    if (!state.activeConversationId) {
      const firstId = state.activeConversationType === 'support'
        ? state.supportThreads[0]?.id
        : state.conversations[0]?.workOrder.id;
      if (firstId) selectConversation(firstId, state.activeConversationType);
    }
  }
  if (view === 'analytics') loadAnalytics();
  if (view === 'customers' && !state.accountDirectory.loaded) loadCustomerDirectory(1);
}

async function toggleActiveSupportThread() {
  if (state.activeConversationType !== 'support' || !state.activeConversationId) return;
  const thread = state.supportThreads.find((item) => item.id === state.activeConversationId);
  if (!thread) return;
  const button = document.querySelector('#toggle-support-thread');
  button.disabled = true;
  try {
    await updateSupportThread(thread.id, {
      status: thread.status === 'closed' ? 'open' : 'closed',
      assignedToMe: true
    });
    setWorkspace(await loadWorkspaceOnce());
    await selectConversation(thread.id, 'support', { markRead: false });
    toast(thread.status === 'closed' ? 'Support conversation reopened.' : 'Support conversation closed.');
  } catch (error) {
    toast(error.message, 'error');
  } finally {
    button.disabled = false;
  }
}

function populateSelect(select, values, labels = {}, localePrefix = '') {
  select.append(...values.map((value) => {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = labels[value] || value;
    if (localePrefix) option.dataset.i18n = localePrefix + value;
    return option;
  }));
}

function workOrderText(key, values = {}) {
  return t(`workOrder.editor.${key}`).replace(/\{(\w+)\}/g, (_, name) => values[name] ?? '');
}

async function clearIntakeDraft() {
  await draftManager.clear('work-order');
  const notice = document.querySelector('#intake-draft');
  if (notice) notice.hidden = true;
}

function saveIntakeDraft() {
  const form = document.querySelector('#work-order-form');
  if (!state.session?.user?.id || form.elements.id.value) return;
  const fields = Object.fromEntries(new FormData(form));
  draftManager.save(fields, 'work-order');
  document.querySelector('#intake-draft').hidden = false;
  scheduleIntakeHistoryCheck();
}

let intakeHistoryTimer = null;
function scheduleIntakeHistoryCheck() {
  clearTimeout(intakeHistoryTimer);
  const form = document.querySelector('#work-order-form');
  const hint = document.querySelector('#intake-history-hint');
  if (!form || form.elements.id.value) { if (hint) hint.hidden = true; return; }
  const address = form.elements.address.value.trim();
  if (address.length < 3) { hint.hidden = true; return; }
  intakeHistoryTimer = setTimeout(async () => {
    try {
      const result = await getAddressHistory({
        address,
        category: form.elements.category.value,
        lat: form.elements.latitude.value,
        lng: form.elements.longitude.value,
        assetId: form.elements.assetId.value
      });
      const parts = [];
      if (result.items?.length) {
        const key = result.items.length === 1 ? 'previousOrder' : 'previousOrders';
        parts.push(workOrderText(key, { count: formatNumber(result.items.length) }));
      }
      if (result.candidates?.length) {
        const candidate = result.candidates[0];
        parts.push(workOrderText('relatedIncident', { reference: candidate.reference, reasons: candidate.reasons.join(', ') }));
      }
      if (parts.length) {
        hint.textContent = parts.join(' · ');
        hint.hidden = false;
      } else {
        hint.hidden = true;
      }
    } catch {
      hint.hidden = true;
    }
  }, 300);
}

async function openWorkOrderDialog(item = null) {
  const form = document.querySelector('#work-order-form');
  form.reset();
  state.pendingWorkOrderConflict = null;
  document.querySelector('#work-order-conflict').hidden = true;
  document.querySelector('#intake-history-hint').hidden = true;
  const value = item || {
    reference: createReference(), category: 'Leak', priority: 'normal', status: 'new',
    source: 'phone', location: null
  };
  form.elements.id.value = value.id || '';
  form.dataset.expectedRevision = String(item?.revision || '');
  form.elements.reference.value = value.reference;
  form.elements.address.value = value.address || '';
  if (form.elements.serviceDomain) form.elements.serviceDomain.value = value.serviceDomain || 'water_supply';
  if (form.elements.workType) form.elements.workType.value = value.workType || 'emergency';
  if (form.elements.holdReason) form.elements.holdReason.value = value.holdReason || '';
  if (form.elements.equipmentRequired) form.elements.equipmentRequired.value = value.equipmentRequired || '';
  const categoryControl = form.elements.category;
  const [categories, templates] = await Promise.all([
    getCategories().catch(() => []), getWorkflowTemplates().catch(() => [])
  ]);
  const labels = Object.fromEntries(categories.map((category) => [
    category.nameEn, getLang() === 'ru' ? category.nameRu : category.nameEn
  ]));
  const names = categories.length ? Object.keys(labels) : WORK_ORDER_CATEGORIES;
  const current = item?.category || (names.includes(value.category) ? value.category : names[0]);
  const templateControl = form.elements.templateId;
  const details = document.querySelector('#work-order-template-details');
  const apply = document.querySelector('#apply-work-order-template');
  const categoryForForm = () => categories.find((entry) => entry.nameEn === categoryControl.value);
  const refreshTemplateOptions = () => {
    const category = categoryForForm();
    const compatible = templates.filter((entry) => !entry.categoryId || entry.categoryId === category?.id);
    templateControl.replaceChildren(new Option(t('workflow.autoSelection', 'Use category defaults'), ''));
    for (const entry of compatible) templateControl.add(new Option(entry.name, entry.id));
    if (item?.workflowTemplateId && !compatible.some((entry) => entry.id === item.workflowTemplateId)) {
      templateControl.add(new Option(item.workflowTemplateName, item.workflowTemplateId));
    }
    templateControl.value = item?.workflowTemplateId || '';
    templateControl.disabled = Boolean(item?.workflowTemplateName) || Boolean(item && !['new', 'triaged', 'assigned'].includes(item.status));
    apply.hidden = !item || templateControl.disabled;
    apply.disabled = true;
  };
  const showTemplate = (updateNewOrder = false) => {
    const category = categoryForForm();
    const selected = templates.find((entry) => entry.id === templateControl.value);
    const automatic = !item && templates.find((entry) => entry.automatic && entry.categoryId === category?.id);
    const template = selected || automatic;
    details.textContent = item?.workflowTemplateName || [template?.name, ...(template?.requiredSkills || []), ...(template?.requiredMaterials || [])]
      .filter(Boolean).join(' · ');
    apply.disabled = !selected;
    if (updateNewOrder && !item) {
      if (template || category) form.elements.serviceDomain.value = template?.serviceDomain || category.serviceDomain;
      if (template || category) form.elements.priority.value = template?.defaultPriority || category.defaultPriority;
      if (template) form.elements.workType.value = template.workType;
    }
  };
  templateControl.onchange = () => showTemplate(true);
  categoryControl.onchange = () => {
    refreshTemplateOptions();
    showTemplate(true);
  };
  apply.onclick = async () => {
    apply.disabled = true;
    try {
      const updated = await applyWorkflowTemplate(item.id, templateControl.value, Number(form.dataset.expectedRevision));
      form.dataset.expectedRevision = String(updated.revision);
      form.elements.priority.value = updated.priority;
      form.elements.workType.value = updated.workType;
      form.elements.serviceDomain.value = updated.serviceDomain;
      form.elements.equipmentRequired.value = updated.equipmentRequired;
      details.textContent = updated.workflowTemplateName;
      templateControl.disabled = true;
      apply.hidden = true;
      setWorkspace(await loadWorkspaceOnce());
      toast(t('workflow.applied', 'Workflow template applied.'));
    } catch (error) {
      toast(error.message, 'error');
      apply.disabled = false;
    }
  };
  categoryControl.replaceChildren();
  populateSelect(categoryControl, [...new Set([...names, current].filter(Boolean))], labels);
  categoryControl.value = current || '';
  form.elements.priority.value = value.priority;
  refreshTemplateOptions();
  showTemplate(!item);
  form.elements.status.value = value.status;
  form.elements.assignedCrewId.value = value.assignedCrewId || '';
  form.elements.assignedDispatcherId.value = value.assignedDispatcherId || '';
  form.elements.assetId.value = value.assetId || '';
  form.elements.description.value = value.description || '';
  form.elements.reporterName.value = value.reporterName || '';
  form.elements.reporterPhone.value = value.reporterPhone || '';
  form.elements.latitude.value = value.location?.lat ?? '';
  form.elements.longitude.value = value.location?.lng ?? '';
  form.elements.materialsUsed.value = value.materialsUsed || '';
  form.elements.resolutionNotes.value = value.resolutionNotes || '';
  const draftNotice = document.querySelector('#intake-draft');
  draftNotice.hidden = true;
  document.querySelector('#work-order-form-title').textContent = item
    ? `${value.reference} · ${workOrderText('revision', { revision: item.revision || 1 })}`
    : t('topbar.newWo');
  document.querySelector('#work-order-communication').hidden = !item;
  document.querySelector('#work-order-attachments').hidden = !item;
  document.querySelector('#attachment-input').value = '';
  document.querySelector('#auto-assign').hidden = !item || ['resolved', 'closed'].includes(value.status);
  document.querySelector('#auto-route').hidden = !item || ['resolved', 'closed'].includes(value.status);
  document.querySelector('#assignment-recommendation').hidden = true;
  document.querySelector('#work-order-dialog').showModal();
  if (!item && state.session?.user?.id) {
    const restored = await draftManager.restore('work-order');
    if (restored && !form.elements.id.value && document.querySelector('#work-order-dialog').open) {
      for (const [name, field] of Object.entries(restored.fields)) {
        const control = form.elements.namedItem(name);
        if (control && typeof field === 'string' && name !== 'id') {
          if (name === 'category' && field && ![...control.options].some((entry) => entry.value === field)) {
            control.append(new Option(field, field));
          }
          control.value = field;
        }
      }
      showTemplate();
      document.querySelector('#intake-draft-status').textContent = restored.source === 'server'
        ? workOrderText('restoredSyncedDraft', {
          time: new Intl.DateTimeFormat(getLang(), {
            timeZone: appConfig.timezone, hour: '2-digit', minute: '2-digit'
          }).format(new Date(restored.updatedAt))
        })
        : restored.source === 'desktop-local'
          ? workOrderText(restored.encrypted ? 'restoredEncryptedDraft' : 'restoredDesktopDraft')
          : workOrderText('restoredLocalDraft');
      draftNotice.hidden = false;
      scheduleIntakeHistoryCheck();
    }
  }
  if (item) {
    loadCaseCommunication(item.id);
    loadCaseAttachments(item.id);
    loadCaseAssignmentSuggestion(item.id);
  }
}

function attachmentSize(bytes) {
  if (bytes < 1024) return workOrderText('bytes', { size: formatNumber(bytes) });
  if (bytes < 1024 * 1024) return workOrderText('kilobytes', { size: formatNumber(Math.round(bytes / 1024)) });
  const size = new Intl.NumberFormat(getLang(), { minimumFractionDigits: 1, maximumFractionDigits: 1 })
    .format(bytes / 1024 / 1024);
  return workOrderText('megabytes', { size });
}

async function loadCaseAttachments(workOrderId) {
  const container = document.querySelector('#attachment-list');
  container.replaceChildren(element('div', 'conversation-empty', workOrderText('loadingAttachments')));
  try {
    const attachments = await getWorkOrderAttachments(workOrderId);
    if (!attachments.length) {
      container.replaceChildren(element('div', 'conversation-empty', workOrderText('noAttachments')));
      return;
    }
    container.replaceChildren(...attachments.map((attachment) => {
      const row = element('div', 'attachment-item');
      const details = element('div');
      details.append(
        element('strong', '', attachment.name),
        element('span', '', `${attachmentSize(attachment.size)} · ${attachment.author.displayName} · ${formatRelativeTime(attachment.createdAt, Date.now(), getLang())}`)
      );
      const actions = element('div', 'inline-actions');
      const openButton = element('button', 'text-button', workOrderText('download'));
      openButton.type = 'button';
      openButton.addEventListener('click', () => openWorkOrderAttachment(attachment).catch((error) => toast(error.message, 'error')));
      const deleteButton = element('button', 'text-button text-button--danger', workOrderText('deleteFile'));
      deleteButton.type = 'button';
      deleteButton.addEventListener('click', async () => {
        if (!window.confirm(workOrderText('confirmDeleteFile', { name: attachment.name }))) return;
        try {
          await deleteWorkOrderAttachment(attachment.id);
          await loadCaseAttachments(workOrderId);
          toast(workOrderText('fileDeleted'));
        } catch (error) {
          toast(error.message, 'error');
        }
      });
      actions.append(openButton, deleteButton);
      row.append(details, actions);
      return row;
    }));
  } catch (error) {
    container.replaceChildren(element('div', 'conversation-empty', error.message));
  }
}

async function uploadCurrentAttachment(event) {
  const file = event.target.files?.[0];
  const workOrderId = document.querySelector('#work-order-form').elements.id.value;
  if (!file || !workOrderId) return;
  event.target.disabled = true;
  try {
    await uploadWorkOrderAttachment(workOrderId, file);
    event.target.value = '';
    await loadCaseAttachments(workOrderId);
    toast(workOrderText('fileAdded'));
  } catch (error) {
    toast(error.message, 'error');
  } finally {
    event.target.disabled = false;
  }
}

async function loadCaseCommunication(workOrderId) {
  const container = document.querySelector('#case-messages');
  container.replaceChildren(element('div', 'chat-placeholder', workOrderText('loadingConversation')));
  try {
    await markWorkOrderMessagesRead(workOrderId);
    const messages = await getWorkOrderMessages(workOrderId);
    renderMessageThread(container, messages);
    const key = messages.length === 1 ? 'messageCountOne' : 'messageCount';
    document.querySelector('#case-message-count').textContent = workOrderText(key, { count: formatNumber(messages.length) });
  } catch (error) {
    container.replaceChildren(element('div', 'conversation-empty', error.message));
  }
}

async function loadCaseAssignmentSuggestion(workOrderId) {
  const container = document.querySelector('#assignment-recommendation');
  try {
    const [crewResult, dispatcherResult] = await Promise.all([
      getAssignmentSuggestion(workOrderId),
      getDispatcherSuggestion(workOrderId)
    ]);
    const recommendations = [];
    if (dispatcherResult.recommended) {
      const item = dispatcherResult.recommended;
      recommendations.push(workOrderText('dispatcherSuggestion', {
        name: item.user.displayName, count: formatNumber(item.activeAssignments)
      }));
    }
    if (crewResult.recommended) {
      const item = crewResult.recommended;
      const distance = item.distanceKm === null
        ? workOrderText('locationUnavailable')
        : workOrderText('distanceAway', { distance: formatQuantity(item.distanceKm * 1000, 'distance', appConfig.measurementSystem, getLang()) });
      recommendations.push(workOrderText('crewSuggestion', {
        name: item.crew.name, count: formatNumber(item.activeAssignments), distance
      }));
    }
    container.textContent = recommendations.length
      ? `${workOrderText('routingSuggestion')} · ${recommendations.join(' · ')}`
      : workOrderText('noRoutingSuggestion');
    container.hidden = false;
  } catch {
    container.hidden = true;
  }
}

async function sendCaseMessage() {
  const form = document.querySelector('#work-order-form');
  const workOrderId = form.elements.id.value;
  const input = document.querySelector('#case-message-input');
  const body = input.value.trim();
  if (!workOrderId || !body) return;
  const button = document.querySelector('#send-case-message');
  button.disabled = true;
  try {
    await sendWorkOrderMessage(workOrderId, body, document.querySelector('#case-message-visibility').value);
    input.value = '';
    await loadCaseCommunication(workOrderId);
    setWorkspace(await loadWorkspaceOnce());
  } catch (error) {
    toast(error.message, 'error');
  } finally {
    button.disabled = false;
  }
}

async function autoAssignCurrentWorkOrder() {
  const form = document.querySelector('#work-order-form');
  const workOrderId = form.elements.id.value;
  if (!workOrderId) return;
  const button = document.querySelector('#auto-assign');
  button.disabled = true;
  try {
    const rev = Number(form.dataset.expectedRevision) || 1;
    const result = await autoAssignWorkOrder(workOrderId, rev);
    setWorkspace(await loadWorkspaceOnce());
    form.elements.assignedCrewId.value = result.workOrder.assignedCrewId;
    form.elements.status.value = result.workOrder.status;
    form.dataset.expectedRevision = String(result.workOrder.revision || rev + 1);
    const recommendation = result.recommendation;
    toast(workOrderText('crewAssigned', {
      name: recommendation.crew.name,
      count: formatNumber(recommendation.activeAssignments),
      distance: recommendation.distanceKm === null || recommendation.distanceKm === undefined
        ? workOrderText('unknown') : formatQuantity(recommendation.distanceKm * 1000, 'distance', appConfig.measurementSystem, getLang())
    }));
    await loadCaseAssignmentSuggestion(workOrderId);
  } catch (error) {
    toast(error.message, 'error');
  } finally {
    button.disabled = false;
  }
}

async function autoRouteCurrentWorkOrder() {
  const form = document.querySelector('#work-order-form');
  const workOrderId = form.elements.id.value;
  if (!workOrderId) return;
  const button = document.querySelector('#auto-route');
  button.disabled = true;
  try {
    const rev = Number(form.dataset.expectedRevision) || 1;
    const result = await autoRouteWorkOrder(workOrderId, rev);
    setWorkspace(await loadWorkspaceOnce());
    form.elements.assignedDispatcherId.value = result.workOrder.assignedDispatcherId;
    form.dataset.expectedRevision = String(result.workOrder.revision || rev + 1);
    toast(workOrderText('dispatcherAssigned', { name: result.recommendation.user.displayName }));
    await loadCaseAssignmentSuggestion(workOrderId);
  } catch (error) {
    toast(error.message, 'error');
  } finally {
    button.disabled = false;
  }
}

function dateTimeInput(value) {
  return localDateTime(value, appConfig.timezone);
}

function assetDateInput(value) {
  if (!value) return '';
  return String(value).slice(0, 10);
}

async function loadAssetHistory(assetId) {
  const container = document.querySelector('#asset-event-list');
  container.replaceChildren(element('div', 'conversation-empty', 'Loading maintenance history…'));
  try {
    const events = await getAssetEvents(assetId);
    if (!events.length) {
      container.replaceChildren(element('div', 'conversation-empty', 'No inspections or maintenance entries yet.'));
      return;
    }
    container.replaceChildren(...events.map((item) => {
      const row = element('article', 'asset-event');
      const heading = element('div');
      heading.append(element('strong', '', item.summary), element('span', '', item.eventType.replace('_', ' ')));
      row.append(
        heading,
        element('p', '', item.details || 'No additional notes.'),
        element('small', '', `${formatAssetDate(item.performedAt)} · ${item.author?.displayName || 'System'}`)
      );
      return row;
    }));
  } catch (error) {
    container.replaceChildren(element('div', 'conversation-empty', error.message));
  }
}

function openAssetDialog(item = null) {
  const form = document.querySelector('#asset-form');
  form.reset();
  const value = item || { type: 'valve', condition: 'unknown', status: 'operational', location: null };
  form.elements.id.value = value.id || '';
  form.elements.code.value = value.code || '';
  form.elements.type.value = value.type;
  form.elements.name.value = value.name || '';
  form.elements.condition.value = value.condition;
  form.elements.status.value = value.status;
  form.elements.address.value = value.address || '';
  form.elements.installedAt.value = assetDateInput(value.installedAt);
  form.elements.lastInspectedAt.value = assetDateInput(value.lastInspectedAt);
  form.elements.nextServiceAt.value = assetDateInput(value.nextServiceAt);
  form.elements.latitude.value = value.location?.lat ?? '';
  form.elements.longitude.value = value.location?.lng ?? '';
  form.elements.notes.value = value.notes || '';
  for (const [field, kind] of Object.entries(ASSET_MEASUREMENTS)) {
    const editor = quantityEditor(kind, appConfig.measurementSystem, getLang());
    const control = form.elements[field];
    control.value = editor.toDisplay(value.specs?.[field]);
    control.dataset.initial = control.value;
    form.querySelector(`[data-asset-unit="${field}"]`).textContent = editor.unit;
  }
  document.querySelector('#asset-form-title').textContent = item ? `${value.code} · ${value.name}` : 'Register asset';
  document.querySelector('#asset-history').hidden = !item;
  document.querySelector('#asset-event-summary').value = '';
  document.querySelector('#asset-dialog').showModal();
  if (item) loadAssetHistory(item.id);
}

function openCrewDialog(item = null) {
  const form = document.querySelector('#crew-form');
  form.reset();
  const value = item || { status: 'available', members: 2, shiftName: 'Day shift', shiftStart: appConfig.workingHours.shiftStart, shiftEnd: appConfig.workingHours.shiftEnd, homeDistrict: '' };
  form.elements.id.value = value.id || '';
  form.elements.name.value = value.name || '';
  form.elements.status.value = value.status;
  form.elements.lead.value = value.lead || '';
  form.elements.vehicle.value = value.vehicle || '';
  form.elements.members.value = value.members ?? 2;
  form.elements.shiftName.value = value.shiftName || 'Day shift';
  form.elements.shiftStart.value = value.shiftStart || '08:00';
  form.elements.shiftEnd.value = value.shiftEnd || '20:00';
  form.elements.homeDistrict.value = value.homeDistrict || '';
  form.elements.skills.value = (value.skills || []).join(', ');
  document.querySelector('#crew-form-title').textContent = item ? `Edit ${value.name}` : 'Add field crew';
  document.querySelector('#crew-dialog').showModal();
}

async function submitAsset(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const data = Object.fromEntries(new FormData(form));
  const submit = form.querySelector('[type="submit"]');
  submit.disabled = true;
  try {
    let specs;
    for (const [field, kind] of Object.entries(ASSET_MEASUREMENTS)) {
      const displayValue = data[field];
      delete data[field];
      if (displayValue === form.elements[field].dataset.initial) continue;
      specs ??= { ...state.assets.find((item) => item.id === data.id)?.specs };
      if (displayValue === '') delete specs[field];
      else specs[field] = quantityEditor(kind, appConfig.measurementSystem, getLang()).toMetric(displayValue);
    }
    await saveAsset({
      ...data,
      specs,
      location: data.latitude && data.longitude ? { lat: data.latitude, lng: data.longitude } : null
    }, data.id);
    document.querySelector('#asset-dialog').close();
    setWorkspace(await loadWorkspaceOnce());
    toast(data.id ? 'Asset record updated.' : 'Asset registered.');
  } catch (error) {
    toast(error.message, 'error');
  } finally {
    submit.disabled = false;
  }
}

async function submitAssetEvent() {
  const form = document.querySelector('#asset-form');
  const assetId = form.elements.id.value;
  const summary = document.querySelector('#asset-event-summary').value.trim();
  if (!assetId || !summary) return toast('Enter a short history summary.', 'error');
  const button = document.querySelector('#add-asset-event');
  button.disabled = true;
  try {
    await addAssetEvent(assetId, {
      eventType: document.querySelector('#asset-event-type').value,
      summary,
      details: '',
      performedAt: new Date().toISOString()
    });
    document.querySelector('#asset-event-summary').value = '';
    await loadAssetHistory(assetId);
    setWorkspace(await loadWorkspaceOnce());
    toast('Asset history updated.');
  } catch (error) {
    toast(error.message, 'error');
  } finally {
    button.disabled = false;
  }
}

async function submitCrew(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const data = Object.fromEntries(new FormData(form));
  const submit = form.querySelector('[type="submit"]');
  submit.disabled = true;
  try {
    await saveAdminCrew({ ...data, members: Number(data.members) }, data.id);
    document.querySelector('#crew-dialog').close();
    setWorkspace(await loadWorkspaceOnce());
    if (state.session) applySession(state.session);
    toast(data.id ? 'Field crew updated.' : 'Field crew created.');
  } catch (error) {
    toast(error.message, 'error');
  } finally {
    submit.disabled = false;
  }
}

async function openOutageDialog(item = null) {
  const form = document.querySelector('#outage-form');
  form.reset();
  state.pendingOutageConflict = null;
  state.activeOutageDetail = item;
  document.querySelector('#outage-conflict').hidden = true;
  const value = item || { outageType: 'emergency', status: 'active', impactedCustomers: 0, startAt: new Date().toISOString(), location: null };
  form.elements.id.value = value.id || '';
  form.dataset.expectedRevision = String(item?.revision || '');
  form.elements.title.value = value.title || '';
  form.elements.address.value = value.address || '';
  form.elements.outageType.value = value.outageType || 'emergency';
  const isCancelled = value.status === 'cancelled';
  form.elements.status.value = isCancelled ? 'active' : (value.status || 'active');
  form.elements.impactedCustomers.value = value.impactedCustomers || 0;
  form.elements.affectedDistricts.value = Array.isArray(value.affectedDistricts) ? value.affectedDistricts.join(', ') : '';
  form.elements.startAt.value = dateTimeInput(value.startAt);
  form.elements.estimatedRestoreAt.value = dateTimeInput(value.estimatedRestoreAt);
  form.elements.revisedRestoreAt.value = dateTimeInput(value.revisedRestoreAt);
  form.elements.reason.value = value.reason || '';
  form.elements.latitude.value = value.location?.lat ?? '';
  form.elements.longitude.value = value.location?.lng ?? '';
  document.querySelector('#outage-form-title').textContent = item ? `${value.title} · rev ${item.revision || 1}${isCancelled ? ' (Cancelled)' : ''}` : 'New outage';
  document.querySelector('#cancel-outage-btn').hidden = !item || ['resolved', 'cancelled'].includes(value.status) || Boolean(value.incidentId);
  document.querySelector('#outage-cancel-panel').hidden = true;
  document.querySelector('#outage-cancel-reason').value = '';
  document.querySelector('#save-outage-btn').disabled = isCancelled;
  document.querySelector('#outage-addresses-panel').hidden = true;
  document.querySelector('#outage-notifications-panel').hidden = true;
  document.querySelector('#outage-dialog').showModal();
  if (item?.id) {
    try {
      const detail = await getOutageDetails(item.id);
      if (detail) {
        state.activeOutageDetail = detail;
        // Keep form's expectedRevision anchored to what the user sees unless revision matches
        if (!form.dataset.expectedRevision) form.dataset.expectedRevision = String(detail.revision || 1);
        renderOutageDialogDetails(detail);
      }
    } catch { /* ignore */ }
  }
}

function renderOutageDialogDetails(detail) {
  const addrPanel = document.querySelector('#outage-addresses-panel');
  const addrList = document.querySelector('#outage-addresses-list');
  const notifPanel = document.querySelector('#outage-notifications-panel');
  const notifList = document.querySelector('#outage-notifications-list');
  if (detail.addresses?.length) {
    addrPanel.hidden = false;
    const prog = detail.restorationProgress || { restored: 0, total: detail.addresses.length };
    document.querySelector('#outage-progress-summary').textContent = `${prog.restored}/${prog.total} restored${prog.partial ? ' (partial restoration)' : ''}`;
    addrList.replaceChildren(...detail.addresses.map((a) => {
      const row = element('div', 'incident-address-row');
      row.append(element('span', '', [a.district, a.address].filter(Boolean).join(' · ')));
      if (a.restoredAt) {
        row.append(element('span', 'status-pill status-pill--resolved', `Restored ${formatOperationalDate(a.restoredAt)}`));
      } else if (detail.status !== 'cancelled' && !detail.incidentId) {
        const btn = element('button', 'button button--secondary button--sm', 'Restore');
        btn.type = 'button';
        btn.onclick = async () => {
          btn.disabled = true;
          try {
            const curRev = Number(document.querySelector('#outage-form').dataset.expectedRevision) || Number(detail.revision);
            const updated = await restoreOutageAddress(detail.id, a.id, curRev);
            state.activeOutageDetail = updated;
            document.querySelector('#outage-form').dataset.expectedRevision = String(updated.revision || 1);
            renderOutageDialogDetails(updated);
            setWorkspace(await loadWorkspaceOnce());
            toast(`Restored ${a.address}.`);
          } catch (error) {
            if (error.status === 409 && error.current) {
              state.activeOutageDetail = error.current;
              document.querySelector('#outage-form').dataset.expectedRevision = String(error.current.revision || 1);
              renderOutageDialogDetails(error.current);
            }
            toast(error.message, 'error');
            btn.disabled = false;
          }
        };
        row.append(btn);
      }
      return row;
    }));
  } else {
    addrPanel.hidden = true;
  }
  if (detail.notifications?.length) {
    notifPanel.hidden = false;
    notifList.replaceChildren(...detail.notifications.map((n) => {
      const row = element('div', 'incident-address-row');
      row.append(
        element('span', '', `${n.summary} (${n.recipientCount} recipients)`),
        element('small', 'report-log-feedback', formatOperationalDate(n.sentAt))
      );
      return row;
    }));
  } else {
    notifPanel.hidden = true;
  }
}

async function submitWorkOrder(event, overrideRevision = null) {
  event?.preventDefault();
  const form = document.querySelector('#work-order-form');
  const data = Object.fromEntries(new FormData(form));
  const existingItem = data.id ? state.workOrders.find((w) => w.id === data.id) : null;
  try {
    await saveWorkOrder({
      ...data,
      expectedRevision: overrideRevision ?? (Number(form.dataset.expectedRevision) || undefined),
      source: existingItem?.source || 'phone',
      dueAt: existingItem?.dueAt || '',
      district: existingItem?.district || '',
      location: data.latitude && data.longitude ? { lat: data.latitude, lng: data.longitude } : null
    }, data.id);
    if (!data.id) await clearIntakeDraft();
    state.pendingWorkOrderConflict = null;
    document.querySelector('#work-order-conflict').hidden = true;
    document.querySelector('#work-order-dialog').close();
    setWorkspace(await loadWorkspaceOnce());
    toast(workOrderText(data.id ? 'updated' : 'created'));
  } catch (error) {
    if (error.status === 409 && error.current) {
      state.pendingWorkOrderConflict = error.current;
      const { status, priority, revision, assignedCrewId } = error.current;
      document.querySelector('#work-order-conflict-detail').textContent = workOrderText('conflictDetails', {
        status: t(`status.${status}`, STATUS_LABELS[status] || status),
        priority: t(`priority.${priority}`, PRIORITY_LABELS[priority] || priority),
        crew: state.crews.find((crew) => crew.id === assignedCrewId)?.name || workOrderText('unassigned'),
        revision
      });
      document.querySelector('#work-order-conflict').hidden = false;
      toast(getLang() === 'ru' ? workOrderText('conflictTitle') : error.message, 'error');
    } else {
      toast(error.message, 'error');
    }
  }
}

async function submitOutage(event, overrideRevision = null) {
  event?.preventDefault();
  const form = document.querySelector('#outage-form');
  const data = Object.fromEntries(new FormData(form));
  const existing = state.pendingOutageConflict || state.outages.find((item) => item.id === data.id);
  const outageTime = (field) => localDateTimeToIso(data[field], appConfig.timezone, existing?.[field]);
  try {
    const addresses = String(data.addresses || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    const affectedDistricts = String(data.affectedDistricts || '').split(',').map((s) => s.trim()).filter(Boolean);
    const topoPayload = !data.id && state.pendingOutageTopology ? state.pendingOutageTopology : {};
    await saveOutage({
      ...data,
      ...topoPayload,
      addresses,
      affectedDistricts,
      expectedRevision: overrideRevision ?? (Number(form.dataset.expectedRevision) || undefined),
      startAt: outageTime('startAt'),
      estimatedRestoreAt: outageTime('estimatedRestoreAt'),
      revisedRestoreAt: outageTime('revisedRestoreAt'),
      location: data.latitude && data.longitude ? { lat: data.latitude, lng: data.longitude } : null
    }, data.id);
    state.pendingOutageTopology = null;
    state.pendingOutageConflict = null;
    document.querySelector('#outage-conflict').hidden = true;
    document.querySelector('#outage-dialog').close();
    setWorkspace(await loadWorkspaceOnce());
    toast(data.id ? 'Outage updated.' : 'Outage published.');
  } catch (error) {
    if (error.status === 409 && error.current) {
      state.pendingOutageConflict = error.current;
      document.querySelector('#outage-conflict-detail').textContent =
        `Another operator updated this outage to "${OUTAGE_STATUS_LABELS[error.current.status] || error.current.status}" (rev ${error.current.revision}). Your form edits are preserved.`;
      document.querySelector('#outage-conflict').hidden = false;
    }
    toast(error.message, 'error');
  }
}

async function submitLogin(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = form.querySelector('[type="submit"]');
  const errorNode = document.querySelector(form.id === 'login-page-form' ? '#login-page-error' : '#login-error');
  submit.disabled = true;
  errorNode.textContent = '';
  try {
    const user = await signIn(form.elements.email.value, form.elements.password.value);
    const dialog = document.querySelector('#login-dialog');
    if (dialog.open) dialog.close();
    if (user.mustChangePassword) {
      const changeForm = document.querySelector('#password-change-form');
      changeForm.reset();
      changeForm.elements.currentPassword.value = form.elements.password.value;
      document.querySelector('#password-change-dialog').showModal();
    } else {
      window.location.reload();
    }
  } catch (error) {
    errorNode.textContent = error.message;
  } finally {
    submit.disabled = false;
  }
}

async function submitOrganizationOnboarding(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = form.querySelector('[type="submit"]');
  const errorNode = document.querySelector('#organization-error');
  submit.disabled = true;
  errorNode.textContent = '';
  try {
    const fd = new FormData(form);
    const enabledChannels = ['phone', 'mobile_app', 'email', 'telegram', 'webhook']
      .filter((ch) => form.elements[`ch_${ch}`]?.checked);
    const territories = String(fd.get('territoriesText') || '')
      .split(',').map((s) => s.trim()).filter(Boolean)
      .map((name) => ({ name, territoryType: 'service_territory' }));
    const crews = String(fd.get('crewsText') || '')
      .split(',').map((s) => s.trim()).filter(Boolean)
      .map((name) => ({ name, specialization: 'universal', members: 3 }));
    const latRaw = String(fd.get('latitude') || '').trim();
    const lngRaw = String(fd.get('longitude') || '').trim();
    const payload = {
      organizationName: String(fd.get('organizationName') || '').trim(),
      organizationSlug: String(fd.get('organizationSlug') || '').trim(),
      displayName: String(fd.get('displayName') || '').trim(),
      email: String(fd.get('email') || '').trim(),
      password: String(fd.get('password') || ''),
      city: String(fd.get('city') || '').trim() || String(fd.get('organizationName') || '').trim(),
      country: String(fd.get('country') || '').trim(),
      region: String(fd.get('region') || '').trim(),
      timezone: String(fd.get('timezone') || 'UTC').trim() || 'UTC',
      defaultLanguage: String(fd.get('defaultLanguage') || 'en'),
      currency: String(fd.get('currency') || 'USD').trim().toUpperCase() || 'USD',
      measurementSystem: String(fd.get('measurementSystem') || 'metric'),
      addressFormat: String(fd.get('addressFormat') || 'international'),
      ...(latRaw && lngRaw ? { center: [Number(latRaw), Number(lngRaw)], zoom: 12 } : {}),
      territories,
      crews,
      enabledChannels
    };
    const created = await createOrganization(payload);
    if (created.settings) saveDeploymentConfig(created.settings);
    window.location.reload();
  } catch (error) {
    errorNode.textContent = error.message;
  } finally {
    submit.disabled = false;
  }
}

async function handleAuthAction() {
  if (state.session?.mode === 'api' && state.session?.user) {
    await clearIntakeDraft();
    await signOut();
    window.location.reload();
    return;
  }
  document.querySelector('#login-dialog').showModal();
}

async function loadNotificationSettings() {
  const form = document.querySelector('#notification-preferences-form');
  const stateNode = document.querySelector('#notification-preferences-state');
  const connected = state.session?.mode === 'api' && Boolean(state.session?.user);
  [...form.elements].forEach((control) => { control.disabled = !connected; });
  if (!connected) {
    stateNode.textContent = 'Sign in to synchronize preferences.';
    return;
  }
  stateNode.textContent = 'Loading preferences…';
  try {
    const preferences = await getNotificationPreferences();
    form.elements.outageAlerts.checked = preferences.outageAlerts;
    form.elements.reportUpdates.checked = preferences.reportUpdates;
    form.elements.messageAlerts.checked = preferences.messageAlerts;
    stateNode.textContent = preferences.updatedAt
      ? `Saved ${formatRelativeTime(preferences.updatedAt)}`
      : 'Using organization defaults.';
  } catch (error) {
    stateNode.textContent = error.message;
  }
}

async function submitNotificationPreferences(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = form.querySelector('[type="submit"]');
  const stateNode = document.querySelector('#notification-preferences-state');
  submit.disabled = true;
  try {
    const preferences = await saveNotificationPreferences({
      outageAlerts: form.elements.outageAlerts.checked,
      reportUpdates: form.elements.reportUpdates.checked,
      messageAlerts: form.elements.messageAlerts.checked
    });
    stateNode.textContent = `Saved ${formatRelativeTime(preferences.updatedAt)}`;
    toast('Notification preferences saved.');
  } catch (error) {
    stateNode.textContent = error.message;
    toast(error.message, 'error');
  } finally {
    submit.disabled = false;
  }
}

async function submitPasswordChange(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const errorNode = document.querySelector('#password-change-error');
  errorNode.textContent = '';
  if (form.elements.newPassword.value !== form.elements.confirmPassword.value) {
    errorNode.textContent = 'The new passwords do not match.';
    return;
  }
  const submit = form.querySelector('[type="submit"]');
  submit.disabled = true;
  try {
    await changePassword(form.elements.currentPassword.value, form.elements.newPassword.value);
    window.location.reload();
  } catch (error) {
    errorNode.textContent = error.message;
  } finally {
    submit.disabled = false;
  }
}

function fillDeploymentForm(deployment) {
  const form = document.querySelector('#deployment-form');
  form.elements.profile.value = DEPLOYMENT_PRESETS[deployment.profile] ? deployment.profile : 'custom';
  form.elements.name.value = deployment.name || '';
  if (form.elements.country) form.elements.country.value = deployment.country || '';
  form.elements.region.value = deployment.region || '';
  if (form.elements.timezone) form.elements.timezone.value = deployment.timezone || appConfig.timezone || 'UTC';
  if (form.elements.defaultLanguage) form.elements.defaultLanguage.value = deployment.defaultLanguage || appConfig.defaultLanguage || 'en';
  form.elements.currency.value = deployment.currency || appConfig.currency;
  if (form.elements.measurementSystem) form.elements.measurementSystem.value = deployment.measurementSystem || appConfig.measurementSystem || 'metric';
  if (form.elements.addressFormat) form.elements.addressFormat.value = deployment.addressFormat || appConfig.addressFormat || 'international';
  if (form.elements.shiftStart) form.elements.shiftStart.value = deployment.workingHours?.shiftStart || appConfig.workingHours?.shiftStart || '08:00';
  if (form.elements.shiftEnd) form.elements.shiftEnd.value = deployment.workingHours?.shiftEnd || appConfig.workingHours?.shiftEnd || '20:00';
  form.elements.latitude.value = deployment.center?.[0] ?? '';
  form.elements.longitude.value = deployment.center?.[1] ?? '';
  form.elements.zoom.value = deployment.zoom ?? 12;
  if (form.elements.tileUrl) form.elements.tileUrl.value = deployment.tileUrl || appConfig.map.tileUrl || '';
  if (form.elements.tileAttribution) form.elements.tileAttribution.value = deployment.tileAttribution || appConfig.map.tileAttribution || '';
  form.elements.networkUrl.value = deployment.networkUrl || '';
  form.elements.networkSourceName.value = deployment.networkSourceName || '';
  form.elements.networkSourceUrl.value = deployment.networkSourceUrl || '';
  for (const key of ['workOrderLabel', 'crewLabel', 'districtLabel', 'waterServiceLabel', 'sewerServiceLabel']) {
    form.elements[key].value = deployment.terminology?.[key] || '';
  }
}

async function submitDeployment(event) {
  event.preventDefault();
  const form = event.currentTarget;
  if (state.session?.profile?.role !== 'admin') {
    toast('Only an administrator can change the organization service area.', 'error');
    return;
  }
  const submit = form.querySelector('[type="submit"]');
  submit.disabled = true;
  try {
    const settings = {
      profile: form.elements.profile.value,
      name: form.elements.name.value,
      country: form.elements.country?.value || '',
      region: form.elements.region.value,
      timezone: form.elements.timezone?.value || 'UTC',
      defaultLanguage: form.elements.defaultLanguage?.value || 'en',
      currency: form.elements.currency.value,
      measurementSystem: form.elements.measurementSystem?.value || 'metric',
      addressFormat: form.elements.addressFormat?.value || 'international',
      terminology: Object.fromEntries(['workOrderLabel', 'crewLabel', 'districtLabel', 'waterServiceLabel', 'sewerServiceLabel']
        .map((key) => [key, form.elements[key].value])),
      workingHours: {
        shiftStart: form.elements.shiftStart?.value || '08:00',
        shiftEnd: form.elements.shiftEnd?.value || '20:00',
        shiftPattern: '12h_2shift'
      },
      center: [form.elements.latitude.value, form.elements.longitude.value],
      zoom: form.elements.zoom.value,
      tileUrl: form.elements.tileUrl?.value || '',
      tileAttribution: form.elements.tileAttribution?.value || '',
      networkUrl: form.elements.networkUrl.value,
      networkSourceName: form.elements.networkSourceName.value,
      networkSourceUrl: form.elements.networkSourceUrl.value,
      savedViews: appConfig.map.savedViews || []
    };
    const saved = await saveWorkspaceSettings(settings);
    saveDeploymentConfig(saved);
    toast('Organization settings saved. Reloading the workspace…');
    setTimeout(() => window.location.reload(), 350);
  } catch (error) {
    toast(error.message, 'error');
    submit.disabled = false;
  }
}

async function synchronizeWorkspaceSettings() {
  if (state.session?.mode !== 'api' || !state.session?.user) return false;
  const settings = await getWorkspaceSettings();
  if (!settings || !deploymentHasChanged(settings)) return false;
  saveDeploymentConfig(settings);
  window.location.reload();
  return true;
}

function setupControls() {
  document.querySelectorAll('[data-view]').forEach((button) => button.addEventListener('click', () => showView(button.dataset.view)));
  document.querySelectorAll('[data-go]').forEach((button) => button.addEventListener('click', () => showView(button.dataset.go)));
  document.querySelectorAll('[data-close]').forEach((button) => button.addEventListener('click', () => {
    document.querySelector(`#${button.dataset.close}`).close();
  }));
  document.querySelector('#new-work-order').addEventListener('click', () => openWorkOrderDialog());
  document.querySelector('#new-outage').addEventListener('click', () => openOutageDialog());
  document.querySelector('#outage-register-filter').addEventListener('change', renderOutages);
  document.querySelector('#new-asset').addEventListener('click', () => openAssetDialog());
  document.querySelector('#new-crew').addEventListener('click', () => openCrewDialog());
  const toolbarMenu = document.querySelector('#topbar-tools');
  document.querySelector('#refresh-button').addEventListener('click', () => {
    toolbarMenu.open = false;
    void refreshWorkspace();
  });
  document.addEventListener('click', (event) => {
    if (toolbarMenu.open && !toolbarMenu.contains(event.target)) toolbarMenu.open = false;
  });
  toolbarMenu.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !toolbarMenu.open) return;
    toolbarMenu.open = false;
    toolbarMenu.querySelector('summary').focus();
  });
  document.querySelector('#system-health-reload').addEventListener('click', refreshSystemHealth);
  document.querySelector('#work-order-search').addEventListener('input', renderWorkOrders);
  document.querySelector('#work-order-status').addEventListener('change', renderWorkOrders);
  document.querySelector('#work-order-priority').addEventListener('change', renderWorkOrders);
  document.querySelector('#customer-search').addEventListener('input', scheduleCustomerSearch);
  document.querySelector('#customer-status').addEventListener('change', () => loadCustomerDirectory(1));
  document.querySelector('#customer-attention').addEventListener('change', () => loadCustomerDirectory(1));
  document.querySelector('#account-previous').addEventListener('click', () => loadCustomerDirectory(Math.max(1, state.accountDirectory.page - 1)));
  document.querySelector('#account-next').addEventListener('click', () => loadCustomerDirectory(state.accountDirectory.page + 1));
  document.querySelector('#asset-search').addEventListener('input', renderAssets);
  document.querySelector('#asset-type').addEventListener('change', renderAssets);
  document.querySelector('#asset-condition').addEventListener('change', renderAssets);
  document.querySelector('#conversation-search').addEventListener('input', renderConversations);
  document.querySelectorAll('[data-conversation-mode]').forEach((button) => button.addEventListener('click', () => {
    state.activeConversationType = button.dataset.conversationMode;
    state.activeConversationId = '';
    document.querySelectorAll('[data-conversation-mode]').forEach((item) => item.classList.toggle('is-active', item === button));
    renderConversations();
    document.querySelector('#chat-title').textContent = 'Select a conversation';
    document.querySelector('#chat-subtitle').textContent = state.activeConversationType === 'support'
      ? 'General questions that are not tied to a report.'
      : 'Messages stay attached to the service report.';
    document.querySelector('#chat-composer').hidden = true;
    document.querySelector('#open-chat-work-order').hidden = true;
    document.querySelector('#toggle-support-thread').hidden = true;
    document.querySelector('#chat-messages').replaceChildren(
      element('div', 'chat-placeholder', 'Choose a conversation to review its message history.')
    );
    const firstId = state.activeConversationType === 'support'
      ? state.supportThreads[0]?.id
      : state.conversations[0]?.workOrder.id;
    if (firstId) selectConversation(firstId, state.activeConversationType);
  }));
  document.querySelector('#send-chat-message').addEventListener('click', sendActiveConversationMessage);
  document.querySelector('#toggle-support-thread').addEventListener('click', toggleActiveSupportThread);
  document.querySelector('#open-chat-work-order').addEventListener('click', () => {
    const item = state.workOrders.find((workOrder) => workOrder.id === state.activeConversationId);
    if (item) openWorkOrderDialog(item);
  });
  document.querySelector('#work-order-form').addEventListener('input', saveIntakeDraft);
  document.querySelector('#discard-intake').onclick = async () => {
    await clearIntakeDraft();
    document.querySelector('#work-order-dialog').close();
    openWorkOrderDialog();
  };
  document.querySelector('#wo-conflict-apply').onclick = () => {
    if (state.pendingWorkOrderConflict) {
      void submitWorkOrder(null, state.pendingWorkOrderConflict.revision);
    }
  };
  document.querySelector('#wo-conflict-reload').onclick = () => {
    if (state.pendingWorkOrderConflict) {
      const latest = state.pendingWorkOrderConflict;
      document.querySelector('#work-order-dialog').close();
      openWorkOrderDialog(latest);
    }
  };
  document.querySelector('#outage-conflict-reload').onclick = () => {
    if (state.pendingOutageConflict) {
      const latest = state.pendingOutageConflict;
      document.querySelector('#outage-dialog').close();
      openOutageDialog(latest);
    }
  };
  document.querySelector('#outage-conflict-retry').onclick = () => {
    if (state.pendingOutageConflict) {
      submitOutage(null, state.pendingOutageConflict.revision);
    }
  };
  document.querySelector('#cancel-outage-btn').onclick = () => {
    const panel = document.querySelector('#outage-cancel-panel');
    panel.hidden = !panel.hidden;
    if (!panel.hidden) document.querySelector('#outage-cancel-reason').focus();
  };
  document.querySelector('#confirm-cancel-outage-btn').onclick = async () => {
    const form = document.querySelector('#outage-form');
    const id = form.elements.id.value;
    if (!id) return;
    const reason = document.querySelector('#outage-cancel-reason').value.trim();
    if (reason.length < 3) {
      toast('Enter a cancellation reason (at least 3 characters).', 'error');
      return;
    }
    try {
      await cancelOutage(id, reason, Number(form.dataset.expectedRevision) || 1);
      document.querySelector('#outage-dialog').close();
      setWorkspace(await loadWorkspaceOnce());
      toast('Outage notice cancelled.');
    } catch (error) {
      if (error.status === 409 && error.current) {
        state.pendingOutageConflict = error.current;
        document.querySelector('#outage-conflict-detail').textContent =
          `Another operator updated this outage to "${OUTAGE_STATUS_LABELS[error.current.status] || error.current.status}" (rev ${error.current.revision}).`;
        document.querySelector('#outage-conflict').hidden = false;
      }
      toast(error.message, 'error');
    }
  };
  document.querySelector('#password-change-dialog').addEventListener('cancel', (event) => {
    event.preventDefault();
  });
  window.addEventListener('beforeunload', (event) => {
    draftManager.flushOnUnload('work-order');
    const dialog = document.querySelector('#work-order-dialog');
    if (dialog?.open && draftManager.isDirty()) {
      event.preventDefault();
      event.returnValue = '';
    }
  });
  document.querySelector('#rail-toggle').addEventListener('click', () => {
    const shell = document.querySelector('#app-shell');
    const collapsed = shell.classList.toggle('is-rail-collapsed');
    const btn = document.querySelector('#rail-toggle');
    btn.innerHTML = iconSvg(collapsed ? 'expand' : 'collapse', 15);
    btn.setAttribute('aria-expanded', String(!collapsed));
    btn.setAttribute('aria-label', collapsed ? 'Expand navigation rail' : 'Collapse navigation rail');
    setTimeout(() => {
      resizeCrewDispatchMap();
    }, 160);
  });

  // Global Command Search (Cmd/Ctrl+K)
  const globalInput = document.querySelector('#global-search-input');
  const globalResults = document.querySelector('#global-search-results');
  function runGlobalSearch() {
    const q = globalInput.value.trim().toLowerCase();
    if (q.length < 2) { globalResults.hidden = true; return; }
    const hits = [];
    state.workOrders.forEach((w) => {
      if ([w.reference, w.address, w.category, w.description].join(' ').toLowerCase().includes(q)) {
        hits.push({ kind: 'Order', title: `${w.reference} · ${w.category}`, sub: w.address, open: () => {
          if (['resolved', 'closed'].includes(w.status)) { openWorkOrderDialog(w); return; }
          showView('desk');
          deskController?.selectOrder(w.id);
        } });
      }
    });
    (state.incidents || []).forEach((i) => {
      if ([i.reference, i.title, i.address].filter(Boolean).join(' ').toLowerCase().includes(q)) {
        hits.push({ kind: 'Incident', title: `${i.reference || 'INC'} · ${i.title}`, sub: i.status, open: () => { showView('incidents'); incidentController?.open('', i.id); } });
      }
    });
    state.outages.forEach((o) => {
      if ([o.title, o.address].join(' ').toLowerCase().includes(q)) {
        hits.push({ kind: 'Outage', title: o.title, sub: o.address, open: () => { showView('outages'); openOutageDialog(o); } });
      }
    });
    state.assets.forEach((a) => {
      if ([a.code, a.name, a.address].join(' ').toLowerCase().includes(q)) {
        hits.push({ kind: 'Asset', title: `${a.code} · ${a.name}`, sub: a.condition, open: () => { showView('assets'); openAssetDialog(a); } });
      }
    });
    if (!hits.length) {
      globalResults.replaceChildren(element('div', 'conversation-empty', 'No matching operational records.'));
    } else {
      globalResults.replaceChildren(...hits.slice(0, 10).map((hit) => {
        const btn = element('button', 'command-result');
        btn.type = 'button';
        const copy = element('div');
        copy.append(element('strong', '', hit.title), element('small', '', hit.sub));
        btn.append(copy, element('span', 'command-result__tag', hit.kind));
        btn.onclick = () => { globalResults.hidden = true; globalInput.value = ''; hit.open(); };
        return btn;
      }));
    }
    globalResults.hidden = false;
  }
  globalInput.addEventListener('input', runGlobalSearch);
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#command-search')) globalResults.hidden = true;
  });
  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      if (document.querySelector('dialog[open]') || !document.querySelector('#auth-gate').hidden) return;
      e.preventDefault();
      globalInput.focus();
      globalInput.select();
    } else if (e.key === 'Escape' && !globalResults.hidden) {
      globalResults.hidden = true;
      globalInput.focus();
    } else if (e.key === 'ArrowDown' && e.target === globalInput && !globalResults.hidden && globalResults.querySelector('button')) {
      e.preventDefault();
      globalResults.querySelector('button').focus();
    }
  });
  document.querySelector('#work-order-form').addEventListener('submit', submitWorkOrder);
  document.querySelector('#asset-form').addEventListener('submit', submitAsset);
  document.querySelector('#add-asset-event').addEventListener('click', submitAssetEvent);
  document.querySelector('#crew-form').addEventListener('submit', submitCrew);
  document.querySelector('#attachment-input').addEventListener('change', uploadCurrentAttachment);
  document.querySelector('#send-case-message').addEventListener('click', sendCaseMessage);
  document.querySelector('#auto-assign').addEventListener('click', autoAssignCurrentWorkOrder);
  document.querySelector('#auto-route').addEventListener('click', autoRouteCurrentWorkOrder);
  document.querySelector('#outage-form').addEventListener('submit', submitOutage);
  document.querySelector('#login-form').addEventListener('submit', submitLogin);
  document.querySelector('#login-page-form').addEventListener('submit', submitLogin);
  document.querySelector('#organization-form').addEventListener('submit', submitOrganizationOnboarding);
  document.querySelector('#open-organization-onboarding').addEventListener('click', () => {
    document.querySelector('#organization-form').reset();
    document.querySelector('#organization-error').textContent = '';
    document.querySelector('#organization-dialog').showModal();
  });
  document.querySelector('#password-change-form').addEventListener('submit', submitPasswordChange);
  document.querySelector('#notification-preferences-form').addEventListener('submit', submitNotificationPreferences);
  document.querySelector('#password-change-signout').addEventListener('click', async () => {
    await clearIntakeDraft();
    await signOut();
    window.location.reload();
  });
  document.querySelector('#staff-user-form').addEventListener('submit', submitStaffUser);
  document.querySelector('#new-staff-user').addEventListener('click', () => document.querySelector('#staff-user-dialog').showModal());
  document.querySelector('#staff-user-form [name="role"]').addEventListener('change', (event) => {
    document.querySelector('#staff-crew-field').hidden = event.target.value !== 'crew';
  });
  document.querySelector('#copy-temporary-password').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(document.querySelector('#temporary-password').textContent);
      toast('Temporary password copied.');
    } catch {
      toast('Copy failed. Select the password manually.', 'error');
    }
  });
  document.querySelector('#deployment-form').addEventListener('submit', submitDeployment);
  document.querySelector('#deployment-form [name="profile"]').addEventListener('change', (event) => {
    const preset = deploymentFromPreset(event.target.value);
    if (preset) fillDeploymentForm(preset);
  });
  document.querySelector('#use-city-center').addEventListener('click', () => {
    const form = document.querySelector('#work-order-form');
    [form.elements.latitude.value, form.elements.longitude.value] = appConfig.city.center;
  });
  document.querySelector('#topbar-shift-pill')?.addEventListener('click', () => showView('shifts'));
  document.querySelectorAll('[data-lang-btn]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = setLang(btn.dataset.langBtn);
      document.querySelectorAll('[data-lang-btn]').forEach((b) => b.classList.toggle('is-active', b.dataset.langBtn === next));
      document.querySelector('#view-title').textContent = t(viewMeta[state.activeView]);
      if (state.session) applySession(state.session);
      renderCustomers();
      renderWorkOrders();
      renderOutages();
      renderAssets();
      commController?.refresh?.();
      shiftsController?.refresh?.();
      pmController?.refresh?.();
      adminExtrasController?.refresh?.();
      if (state.activeView === 'admin') void refreshSystemHealth();
      updateUserPreferences({ preferredLanguage: next }).catch(() => {});
      toast(next === 'ru' ? 'Язык интерфейса: Русский' : 'Interface language: English');
    });
  });
  document.querySelectorAll('[data-comm-pane]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.commPane;
      document.querySelectorAll('[data-comm-pane]').forEach((b) => b.classList.toggle('is-active', b === btn));
      document.querySelector('#comm-pane-omnichannel').hidden = mode !== 'omnichannel';
      document.querySelector('#comm-pane-legacy').hidden = mode !== 'legacy';
    });
  });
  document.querySelector('#connect-button').addEventListener('click', handleAuthAction);
  document.querySelector('#auth-action').addEventListener('click', () => {
    toolbarMenu.open = false;
    void handleAuthAction();
  });
  document.querySelector('#profile-button').addEventListener('click', () => showView('settings'));
  document.querySelector('#analytics-period').addEventListener('change', (event) => {
    state.analyticsDays = Number(event.target.value);
    loadAnalytics();
  });
  document.querySelector('#analytics-filter-menu').addEventListener('change', () => {
    state.analyticsPriority = document.querySelector('#analytics-priority').value;
    state.analyticsCategory = document.querySelector('#analytics-category').value;
    loadAnalytics();
  });
  document.querySelector('#export-analytics-csv').addEventListener('click', () => {
    exportOperationsAnalytics('csv', state.analyticsDays, {
      priority: state.analyticsPriority,
      category: state.analyticsCategory
    }).catch((err) => toast(err.message, 'error'));
  });
  document.querySelector('#export-analytics-json').addEventListener('click', () => {
    exportOperationsAnalytics('json', state.analyticsDays, {
      priority: state.analyticsPriority,
      category: state.analyticsCategory
    }).catch((err) => toast(err.message, 'error'));
  });
  document.querySelector('#reset-demo-button').addEventListener('click', () => {
    resetDemoData();
    toast('Demo data restored.');
  });
}

function configureStaticContent() {
  const fullCity = [appConfig.city.name, appConfig.city.region, appConfig.city.country].filter(Boolean).join(', ');
  document.querySelector('#workspace-context').title = fullCity;
  document.querySelector('#gis-source-name').textContent = appConfig.map.networkSourceName;
  document.querySelector('#gis-source-description').textContent = appConfig.map.networkUrl
    ? 'The configured external utility GIS layer is loaded by map bounds. Replace it at any time in Organization Settings.'
    : 'Configure map tile providers, import CSV/GeoJSON address & infrastructure datasets, or connect an ArcGIS FeatureServer layer in Organization Settings.';
  const gisLink = document.querySelector('#gis-source-link');
  gisLink.hidden = !appConfig.map.networkSourceUrl;
  if (appConfig.map.networkSourceUrl) gisLink.href = appConfig.map.networkSourceUrl;
  fillDeploymentForm({
    profile: appConfig.city.profile,
    name: appConfig.city.name,
    country: appConfig.city.country,
    region: appConfig.city.region,
    timezone: appConfig.timezone,
    defaultLanguage: appConfig.defaultLanguage,
    center: appConfig.city.center,
    zoom: appConfig.city.zoom,
    currency: appConfig.currency,
    measurementSystem: appConfig.measurementSystem,
    addressFormat: appConfig.addressFormat,
    terminology: appConfig.terminology,
    workingHours: appConfig.workingHours,
    tileUrl: appConfig.map.tileUrl,
    tileAttribution: appConfig.map.tileAttribution,
    networkUrl: appConfig.map.networkUrl,
    networkSourceName: appConfig.map.networkSourceName,
    networkSourceUrl: appConfig.map.networkSourceUrl
  });
  document.querySelector('#hero-time').textContent = new Intl.DateTimeFormat(getLang() === 'ru' ? 'ru-RU' : 'en-US', {
    timeZone: appConfig.timezone || 'UTC',
    weekday: 'long',
    month: 'long',
    day: 'numeric'
  }).format(new Date());

  populateSelect(document.querySelector('#work-order-status'), WORK_ORDER_STATUSES, STATUS_LABELS, 'status.');
  populateSelect(document.querySelector('#work-order-priority'), PRIORITIES, PRIORITY_LABELS, 'priority.');
  populateSelect(document.querySelector('#analytics-category'), WORK_ORDER_CATEGORIES, {}, 'category.');
  populateSelect(document.querySelector('#work-order-form [name="category"]'), WORK_ORDER_CATEGORIES);
  populateSelect(document.querySelector('#work-order-form [name="priority"]'), PRIORITIES, PRIORITY_LABELS, 'priority.');
  populateSelect(document.querySelector('#work-order-form [name="status"]'), WORK_ORDER_STATUSES, STATUS_LABELS, 'status.');
  populateSelect(document.querySelector('#asset-type'), ASSET_TYPES, ASSET_TYPE_LABELS, 'asset.type.');
  populateSelect(document.querySelector('#asset-condition'), ASSET_CONDITIONS, {}, 'asset.condition.');
  populateSelect(document.querySelector('#asset-form [name="type"]'), ASSET_TYPES, ASSET_TYPE_LABELS, 'asset.type.');
  populateSelect(document.querySelector('#asset-form [name="condition"]'), ASSET_CONDITIONS, {}, 'asset.condition.');
  populateSelect(document.querySelector('#asset-form [name="status"]'), ASSET_STATUSES, ASSET_STATUS_LABELS, 'asset.status.');
}

function applySession(session) {
  if (state.session?.user?.id !== session.user?.id || state.session?.organization?.id !== session.organization?.id) {
    state.selectedRegisterOrderId = '';
    state.selectedRegisterOutageId = '';
    outageInspection = null;
    outageDetailRequest += 1;
    state.analytics = null;
    analyticsRequest += 1;
  }
  state.session = session;
  const connected = session.mode === 'api' && Boolean(session.user);
  document.querySelectorAll('[data-address-picker]').forEach(panel => { panel.hidden = !connected; });
  const requiresSignIn = session.mode === 'api' && !session.user;
  document.querySelector('.app-shell').hidden = requiresSignIn;
  document.querySelector('#auth-gate').hidden = !requiresSignIn;
  const name = session.profile?.displayName || 'Operations Dispatcher';
  const initials = name.split(' ').map((part) => part[0]).join('').slice(0, 2).toUpperCase();
  document.querySelector('#profile-name').textContent = name;
  document.querySelector('#profile-avatar').textContent = initials;
  document.querySelector('#profile-role').textContent = session.profile?.role || 'dispatcher';
  const ru = getLang() === 'ru';
  document.querySelector('#storage-state').textContent = connected ? (ru ? 'SQLite API подключён' : 'SQLite API connected') : 'Synthetic demo workspace active';
  document.querySelector('#connect-button').textContent = connected ? t('topbar.signOut') : (ru ? 'Войти в рабочую систему' : 'Sign in to shared workspace');
  document.querySelector('#connect-button').disabled = false;
  document.querySelector('#auth-action').textContent = connected ? t('topbar.signOut') : t('topbar.signIn');
  document.querySelector('#profile-button').title = name;
  document.querySelector('#settings-account-name').textContent = name;
  document.querySelector('#settings-account-role').textContent = session.profile?.role || 'dispatcher';
  document.querySelector('#settings-account-workspace').textContent = session.organization?.name || (connected ? appConfig.apiUrl : 'Synthetic demo workspace');
  document.querySelector('#workspace-context').textContent = session.organization?.name || appConfig.organizationName || 'AquaOps Utility';
  const resetDemoBtn = document.querySelector('#reset-demo-button');
  if (resetDemoBtn) resetDemoBtn.hidden = connected;
  if (!state.notificationPrefsLoaded) {
    state.notificationPrefsLoaded = true;
    loadNotificationSettings();
  }

  const crewSelect = document.querySelector('#work-order-form [name="assignedCrewId"]');
  const selectedCrewId = crewSelect.value;
  crewSelect.querySelectorAll('option:not(:first-child)').forEach((option) => option.remove());
  state.crews.forEach((crew) => {
    const option = document.createElement('option');
    option.value = crew.id;
    option.textContent = crew.name;
    crewSelect.append(option);
  });
  if (state.crews.some((crew) => crew.id === selectedCrewId)) crewSelect.value = selectedCrewId;

  const assetSelect = document.querySelector('#work-order-form [name="assetId"]');
  const selectedAssetId = assetSelect.value;
  assetSelect.querySelectorAll('option:not(:first-child)').forEach((option) => option.remove());
  state.assets.forEach((asset) => {
    const option = document.createElement('option');
    option.value = asset.id;
    option.textContent = `${asset.code} · ${asset.name}`;
    assetSelect.append(option);
  });
  if (state.assets.some((asset) => asset.id === selectedAssetId)) assetSelect.value = selectedAssetId;

  const dispatcherSelect = document.querySelector('#work-order-form [name="assignedDispatcherId"]');
  const selectedDispatcherId = dispatcherSelect.value;
  dispatcherSelect.querySelectorAll('option:not(:first-child)').forEach((option) => option.remove());
  state.dispatchers.forEach((dispatcher) => {
    const option = document.createElement('option');
    option.value = dispatcher.id;
    option.textContent = workOrderText('dispatcherOption', {
      name: dispatcher.displayName, count: formatNumber(dispatcher.activeAssignments)
    });
    dispatcherSelect.append(option);
  });
  if (state.dispatchers.some((dispatcher) => dispatcher.id === selectedDispatcherId)) dispatcherSelect.value = selectedDispatcherId;

  const staffCrewSelect = document.querySelector('#staff-user-form [name="crewId"]');
  const selectedStaffCrewId = staffCrewSelect.value;
  staffCrewSelect.replaceChildren(...state.crews.map((crew) => {
    const option = document.createElement('option');
    option.value = crew.id;
    option.textContent = crew.name;
    return option;
  }));
  if (state.crews.some((crew) => crew.id === selectedStaffCrewId)) staffCrewSelect.value = selectedStaffCrewId;

  const isAdmin = connected && session.profile?.role === 'admin';
  document.querySelector('#admin-nav').hidden = !isAdmin;
  document.querySelector('#open-admin-console').hidden = !(isAdmin || session.mode === 'demo');
  document.querySelector('#admin-users-card').hidden = !isAdmin;
  document.querySelector('#new-crew').hidden = !isAdmin;
  document.querySelectorAll('[data-workflow-queue]').forEach((button) => { button.hidden = !connected; });
  document.querySelectorAll('.crew-admin-column').forEach((cell) => { cell.hidden = !isAdmin; });
  if (isAdmin && !state.adminLoaded) loadAdminUsers();
}

async function start() {
  await initializeDesktopConnection();
  mountShell();
  mountWorkflowQueue({
    openWorkOrder: async (id) => {
      const latest = (await loadWorkspaceOnce()).workOrders.find((order) => order.id === id);
      if (latest) await openWorkOrderDialog(latest);
    },
    refreshWorkspace: async () => setWorkspace(await loadWorkspaceOnce()),
    getRole: () => state.session?.user?.role
  });
  deskController = mountDispatchDesk(document.querySelector('[data-section="desk"]'), {
    edit: openWorkOrderDialog,
    assign: dispatchWorkOrder,
    thread: (id) => {
      state.activeConversationId = id;
      state.activeConversationType = 'work_order';
      showView('messages');
      document.querySelector('[data-comm-pane="legacy"]')?.click();
      selectConversation(id, 'work_order');
    },
    openIncidents: (orderId, incidentId) => {
      showView('incidents');
      incidentController?.open(orderId, incidentId);
    },
    onCreateAtAddress: ({ address, district, location }) => {
      openWorkOrderDialog();
      const form = document.querySelector('#work-order-form');
      form.elements.address.value = address || '';
      if (location) {
        form.elements.latitude.value = location.lat;
        form.elements.longitude.value = location.lng;
      }
      if (district) form.dataset.prefillDistrict = district;
    },
    onToast: (msg, type = 'success') => toast(msg, type === true ? 'error' : type),
    getUserRole: () => state.session?.profile?.role || 'supervisor',
    onRefresh: async () => setWorkspace(await loadWorkspaceOnce()),
    getCurrentUserId: () => state.session?.user?.id || ''
  });
  incidentController = mountIncidentWorkspace(document.querySelector('[data-section="incidents"]'), {
    getWorkspace: () => state,
    onWorkspaceMutated: async () => setWorkspace(await loadWorkspaceOnce()),
    onToast: toast,
    openOrder(id) {
      const order = state.workOrders.find((item) => item.id === id);
      if (order) openWorkOrderDialog(order);
    },
    openAsset(id) {
      const asset = state.assets.find((item) => item.id === id);
      if (asset) openAssetDialog(asset);
    }
  });
  commController = mountCommCenter(document.querySelector('#comm-pane-omnichannel'), {
    onToast: (msg, isErr) => toast(msg, isErr ? 'error' : 'success'),
    onOpenWorkOrder: (woId) => {
      const item = state.workOrders.find((w) => w.id === woId);
      if (item) openWorkOrderDialog(item);
    },
    onOpenIncident: (id) => {
      showView('incidents');
      incidentController?.open(null, id);
    },
    onOpenOutage: (id) => {
      const outage = state.outages.find((item) => item.id === id);
      if (outage) openOutageDialog(outage);
    },
    onRefreshWorkspace: async () => setWorkspace(await loadWorkspaceOnce())
  });
  shiftsController = mountShiftsView(document.querySelector('[data-section="shifts"]'), {
    onToast: (msg, isErr) => toast(msg, isErr ? 'error' : 'success'),
    getDispatchers: () => state.dispatchers || [],
    getCurrentUser: () => state.session?.user || null,
    openRecord: (kind, id) => {
      if (kind === 'incident') {
        showView('incidents');
        incidentController?.open(null, id);
      } else if (kind === 'outage') {
        const outage = state.outages.find((item) => item.id === id);
        if (outage) openOutageDialog(outage);
      } else {
        const order = state.workOrders.find((item) => item.id === id);
        if (order) openWorkOrderDialog(order);
      }
    },
    onShiftUpdated: (shift) => {
      const label = document.querySelector('#topbar-shift-label');
      if (label) {
        label.textContent = shift?.shiftName || t('topbar.shiftNone');
        label.parentElement.classList.toggle('is-active', Boolean(shift?.shiftName));
      }
    }
  });
  document.querySelector('#open-admin-console')?.addEventListener('click', () => {
    if (window.desktop?.openAdminConsole) window.desktop.openAdminConsole();
    else window.open('./admin.html', 'aquaops-admin-console');
  });
  gisController = mountGisWorkstation(document.querySelector('[data-section="network"]'), {
    onToast: (msg, isErr) => toast(msg, isErr ? 'error' : 'success'),
    onOpenWorkOrder: (woId) => {
      const item = state.workOrders.find((w) => w.id === woId);
      if (item) openWorkOrderDialog(item);
    },
    onCreateOutageFromSelection: ({ title, reason, impactedCustomers, addresses = [], districts = [], center, affectedPipeIds, closedValveIds, affectedAccountIds }) => {
      state.pendingOutageTopology = affectedAccountIds?.length || affectedPipeIds?.length
        ? { affectedPipeIds: affectedPipeIds || [], closedValveIds: closedValveIds || [], affectedAccountIds: affectedAccountIds || [] }
        : null;
      openOutageDialog();
      const form = document.querySelector('#outage-form');
      if (title && form.elements.title) form.elements.title.value = title;
      if (reason && form.elements.reason) form.elements.reason.value = reason;
      if (Number.isFinite(impactedCustomers) && form.elements.impactedCustomers) form.elements.impactedCustomers.value = impactedCustomers;
      form.elements.address.value = addresses[0]?.address || districts[0] || 'GIS isolated area';
      form.elements.affectedDistricts.value = districts.join(', ');
      form.elements.addresses.value = addresses.map((a) => a.address).join('\n');
      if (center) {
        form.elements.latitude.value = center.lat.toFixed(6);
        form.elements.longitude.value = center.lng.toFixed(6);
      }
      toast(affectedAccountIds?.length
        ? `Prefilled targeted outage for ${affectedAccountIds.length} impacted account(s).`
        : `Selected ${addresses.length} buildings from the GIS polygon.`);
    }
  });
  pmController = mountPmPanel(document.querySelector('[data-section="assets"]'), {
    getAssets: () => state.assets,
    getCrews: () => state.crews,
    onToast: (msg, isErr) => toast(msg, isErr ? 'error' : 'success'),
    onWorkspaceMutated: async () => setWorkspace(await loadWorkspaceOnce()),
    onOpenWorkOrder: (woId) => {
      const item = state.workOrders.find((w) => w.id === woId);
      if (item) openWorkOrderDialog(item);
    }
  });
  document.querySelector('#crew-position-panel').addEventListener('toggle', (event) => {
    if (event.currentTarget.open) resizeCrewDispatchMap();
  });
  mountWorkspaceTabs(document.querySelector('#admin-task-nav'));
  mountWorkspaceTabs(document.querySelector('#analytics-tabs'));
  mountWorkspaceTabs(document.querySelector('#archive-tabs'));
  mountWorkspaceTabs(document.querySelector('#preference-tabs'));
  document.querySelector('#archive-search').addEventListener('input', renderArchive);
  mountWorkspaceTabs(document.querySelector('#asset-workspace-tabs'), {
    change: (tab) => { if (tab.id === 'asset-tab-maintenance') pmController?.refresh(); }
  });
  adminExtrasController = mountAdminExtras(document.querySelector('[data-section="admin"]'), {
    onToast: (msg, isErr) => toast(msg, isErr ? 'error' : 'success')
  });
  // Initialize saved language state
  setOrgDefaultLang(appConfig.defaultLanguage);
  localizeDom(document);
  const refreshFilterMenus = mountFilterMenus(document);
  onLangChange(() => {
    document.querySelector('#view-title').textContent = t(viewMeta[state.activeView]);
    renderAnalytics();
    renderArchive();
    renderCustomers();
    renderRecentWorkOrders();
    incidentController?.localize();
    deskController?.localize();
    refreshFilterMenus();
  });
  for (const id of ['work-order-form', 'outage-form', 'asset-form']) {
    attachAddressPicker(document.getElementById(id));
  }
  configureStaticContent();
  setupControls();
  mountDesktopConnection();
  await observeSession((session) => {
    if (session.user && session.mode === 'api') setUserPreferredLang(session.user.preferredLanguage);
    const language = getLang();
    document.documentElement.lang = language;
    document.querySelectorAll('[data-lang-btn]').forEach((button) => {
      button.classList.toggle('is-active', button.dataset.langBtn === language);
    });
    localizeDom(document);
    applySession(session);
  });
  if (state.session?.mode === 'api' && !state.session?.user) return;
  if (state.session?.user?.mustChangePassword) {
    document.querySelector('#password-change-form').reset();
    document.querySelector('#password-change-dialog').showModal();
    return;
  }
  try {
    if (await synchronizeWorkspaceSettings()) return;
  } catch (error) {
    toast(`Service area sync failed: ${error.message}`, 'error');
  }
  shiftsController?.refresh();
  state.unsubscribe = subscribeWorkspace((snapshot) => {
    setWorkspace(snapshot);
    if (state.session) applySession(state.session);
  }, async (error) => {
    if (error?.status === 401) {
      state.unsubscribe?.();
      await signOut();
      applySession({ mode: 'api', user: null, profile: null });
      toast('Your session expired. Sign in again to continue.', 'error');
      return;
    }
    toast(`Sync failed: ${error.message}`, 'error');
  });
}

start();
