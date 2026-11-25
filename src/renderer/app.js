import './app.css';
import './dispatch-desk.css';
import { deskMarkup, mountDispatchDesk } from './dispatch-desk.js';
import { attachAddressPicker } from './address-picker.js';
import {
  DEPLOYMENT_PRESETS,
  appConfig,
  deploymentFromPreset,
  saveDeploymentConfig
} from './config.js';
import {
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
  autoAssignWorkOrder,
  autoRouteWorkOrder,
  createAdminUser,
  deleteWorkOrderAttachment,
  getAdminUsers,
  getAssetEvents,
  getAssignmentSuggestion,
  getDispatcherSuggestion,
  getNotificationPreferences,
  getOperationsAnalytics,
  getServiceAccountDetails,
  getSupportMessages,
  getWorkOrderAttachments,
  getWorkOrderMessages,
  getWorkspaceSettings,
  loadWorkspaceOnce,
  markWorkOrderMessagesRead,
  markSupportMessagesRead,
  openWorkOrderAttachment,
  removeOperationalLocation,
  resetAdminUserPassword,
  resetDemoData,
  saveOutage,
  saveAdminCrew,
  saveAsset,
  saveOperationalLocation,
  saveNotificationPreferences,
  saveWorkOrder,
  saveWorkspaceSettings,
  searchServiceAccounts,
  sendWorkOrderMessage,
  sendSupportMessage,
  setAdminUserStatus,
  subscribeWorkspace,
  updateSupportThread,
  uploadWorkOrderAttachment
} from './data-store.js';
import { changePassword, createOrganization, observeSession, signIn, signOut } from './auth-service.js';
import {
  focusCrewOnDispatchMap,
  initializeCrewDispatchMap,
  initializeOperationsMap,
  renderCrewDispatchMap,
  renderMapData,
  resizeCrewDispatchMap,
  resizeOperationsMap,
  setMapLayerVisibility
} from './map-service.js';

const state = {
  session: null,
  workOrders: [],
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
  activeConversationId: '',
  activeConversationType: 'work_order',
  activeMessages: [],
  activeView: 'desk',
  mapInitialized: false,
  crewMapInitialized: false,
  selectedCrewId: '',
  dispatchPreviewWorkOrderId: '',
  unsubscribe: null
};

let updateDesk;

const viewMeta = {
  desk: ['Dispatch desk', ''],
  dashboard: ['Operations overview', 'Monitor service health and today’s response'],
  workOrders: ['Work orders', 'Triage, assign, and track customer reports'],
  messages: ['Communications', 'Coordinate clients, dispatchers, and field crews'],
  customers: ['Customer accounts', 'Search service locations, account holders, meters, and report history'],
  outages: ['Outages', 'Coordinate planned and emergency interruptions'],
  network: ['Network map', `Live operations over ${appConfig.city.name} utility data`],
  assets: ['Asset registry', 'Inspect, maintain, and link water network infrastructure'],
  crews: ['Field crews', 'Locate teams, review workload, and dispatch open work'],
  analytics: ['Operational performance', 'Demand, service levels, and field capacity'],
  archive: ['Operations archive', 'Search completed work and resolved interruptions'],
  settings: ['Preferences', 'Your account, alerts, and workstation'],
  admin: ['Administration', 'Service area, integrations, and access control']
};

function mountShell() {
  document.querySelector('#app').innerHTML = `
    <div class="app-shell">
      <aside class="sidebar">
        <div class="brand">
          <span class="brand__mark" aria-hidden="true"><i></i><i></i></span>
          <div><strong>AquaOps</strong><small>Water operations</small></div>
        </div>
        <nav class="navigation" aria-label="Main navigation">
          <span class="nav-group">Dispatch</span>
          <button class="nav-item is-active" data-view="desk"><span class="nav-icon" aria-hidden="true">▤</span>Dispatch desk</button>
          <button class="nav-item" data-view="dashboard"><span class="nav-icon" aria-hidden="true">⌂</span>Overview</button>
          <button class="nav-item" data-view="workOrders"><span class="nav-icon" aria-hidden="true">≡</span>Work orders<b id="nav-open-count" aria-label="Open work orders">0</b></button>
          <button class="nav-item" data-view="messages"><span class="nav-icon" aria-hidden="true">□</span>Messages<b id="nav-message-count" aria-label="Unread messages">0</b></button>
          <button class="nav-item" data-view="customers"><span class="nav-icon" aria-hidden="true">○</span>Customers</button>
          <button class="nav-item" data-view="outages"><span class="nav-icon" aria-hidden="true">!</span>Outages</button>
          <span class="nav-group">Infrastructure</span>
          <button class="nav-item" data-view="network"><span class="nav-icon" aria-hidden="true">⌖</span>Network map</button>
          <button class="nav-item" data-view="assets"><span class="nav-icon" aria-hidden="true">◇</span>Asset registry</button>
          <button class="nav-item" data-view="crews"><span class="nav-icon" aria-hidden="true">↗</span>Field crews</button>
          <span class="nav-group">Management</span>
          <button class="nav-item" data-view="analytics"><span class="nav-icon" aria-hidden="true">⌁</span>Performance</button>
          <button class="nav-item" data-view="archive"><span class="nav-icon" aria-hidden="true">◷</span>Archive</button>
          <button class="nav-item" data-view="settings"><span class="nav-icon" aria-hidden="true">·</span>My preferences</button>
          <button class="nav-item nav-item--admin" id="admin-nav" data-view="admin" hidden><span class="nav-icon" aria-hidden="true">⚙</span>Administration</button>
        </nav>
        <div class="sidebar__footer">
          <div class="sync-card"><i></i><div><strong id="connection-label">Demo workspace</strong><small id="connection-detail">Stored on this device</small></div></div>
          <button class="profile-button" id="profile-button">
            <span class="avatar" id="profile-avatar">DD</span>
            <span><strong id="profile-name">Demo Dispatcher</strong><small id="profile-role">Dispatcher</small></span>
          </button>
        </div>
      </aside>

      <div class="workspace">
        <header class="topbar">
          <div class="topbar__context"><span id="workspace-context">Demo Water Utility</span><div><h1 id="view-title">Dispatch desk</h1><p id="view-subtitle"></p></div></div>
          <div class="topbar__actions">
            <span class="city-chip"><span id="city-label"></span></span>
            <button class="button button--ghost" id="refresh-button">Refresh data</button>
            <button class="button button--secondary auth-action" id="auth-action">Sign in</button>
            <button class="button button--primary" id="new-work-order">New work order</button>
          </div>
        </header>

        <main class="content">
          <section class="view is-active" data-section="desk">${deskMarkup}</section>
          <section class="view" data-section="dashboard">
            <div class="operations-banner">
              <div><strong>Operations summary</strong><span id="hero-summary">Your operation is loading.</span></div>
              <time id="hero-time"></time>
            </div>
            <div class="metrics" id="metrics"></div>
            <div class="dashboard-grid">
              <article class="panel panel--large">
                <div class="panel__header"><div><h3>Work order queue</h3><p>Most recently updated reports</p></div><button class="text-button" data-go="workOrders">View all</button></div>
                <div id="recent-work-orders" class="compact-list"></div>
              </article>
              <article class="panel">
                <div class="panel__header"><div><h3>Field response</h3><p>Current crew availability</p></div><span class="mini-status" id="crew-availability"></span></div>
                <div id="crew-summary" class="crew-summary"></div>
              </article>
            </div>
            <div class="dashboard-secondary-grid">
              <article class="panel dashboard-brief"><div class="panel__header"><div><h3>Service interruptions</h3><p>Current customer impact</p></div><button class="text-button" data-go="outages">Open outages</button></div><div id="dashboard-outages" class="brief-list"></div></article>
              <article class="panel dashboard-brief"><div class="panel__header"><div><h3>Customer communications</h3><p>Items waiting for a staff response</p></div><button class="text-button" data-go="messages">Open inbox</button></div><div id="dashboard-communications" class="brief-list"></div></article>
              <article class="panel dashboard-brief"><div class="panel__header"><div><h3>Network maintenance</h3><p>Asset condition and upcoming service</p></div><button class="text-button" data-go="assets">Open registry</button></div><div id="dashboard-assets" class="brief-list"></div></article>
            </div>
          </section>

          <section class="view" data-section="workOrders">
            <div class="toolbar">
              <label class="search"><span>⌕</span><input id="work-order-search" type="search" placeholder="Search reference, address, or reporter" /></label>
              <label class="filter"><span>Status</span><select id="work-order-status"><option value="all">All statuses</option></select></label>
              <label class="filter"><span>Priority</span><select id="work-order-priority"><option value="all">All priorities</option></select></label>
            </div>
            <article class="panel table-panel">
              <div class="table-heading"><strong id="work-order-result-count">0 work orders</strong><span>Click a row to review or update</span></div>
              <div class="table-scroll"><table><thead><tr><th>Reference</th><th>Issue</th><th>Location</th><th>Priority</th><th>Status</th><th>Crew</th><th>Owner</th><th>Updated</th></tr></thead><tbody id="work-orders-table"></tbody></table></div>
              <div class="empty-state" id="work-orders-empty"><span>⌕</span><strong>No matching work orders</strong><p>Adjust the filters or create a new report.</p></div>
            </article>
          </section>

          <section class="view" data-section="messages">
            <div class="communications-layout">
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
            <div class="account-directory-summary" id="account-directory-summary" aria-live="polite"></div>
            <div class="toolbar account-directory-toolbar">
              <label class="search"><span aria-hidden="true">⌕</span><input id="customer-search" type="search" autocomplete="off" placeholder="Account number, customer, address, phone, or meter" /></label>
              <label class="filter"><span>Status</span><select id="customer-status"><option value="all">All statuses</option><option value="active">Active</option><option value="past_due">Past due</option><option value="disconnected">Disconnected</option><option value="closed">Closed</option></select></label>
              <label class="filter"><span>Attention</span><select id="customer-attention"><option value="all">Any</option><option value="balance">Outstanding balance</option><option value="open_reports">Open reports</option><option value="missing_meter">Missing meter</option></select></label>
            </div>
            <div class="account-directory-layout">
              <article class="panel account-results-panel" id="account-results-panel">
                <div class="table-heading"><strong id="customer-result-count">Loading accounts…</strong><span>Server-side search · 25 results per page</span></div>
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
            <div class="section-actions"><p>Keep interruption windows and restoration estimates current.</p><button class="button button--secondary" id="new-outage">New outage</button></div>
            <article class="panel table-panel">
              <div class="table-heading"><strong id="outage-result-count">0 outages</strong><span>Click a row to review or update</span></div>
              <div class="table-scroll"><table class="outage-table"><thead><tr><th>Status</th><th>Incident</th><th>Affected area</th><th>Customers</th><th>Start time</th><th>Est. restoration</th><th>Last update</th></tr></thead><tbody id="outages-table"></tbody></table></div>
              <div class="empty-state" id="outages-empty"><strong>No outages published</strong><p>Create an outage when customers need an interruption notice.</p></div>
            </article>
          </section>

          <section class="view view--map" data-section="network">
            <div class="map-toolbar">
              <div><strong id="map-status">Map will load when opened</strong><span>Optional GIS network overlay</span></div>
              <div class="layer-toggles">
                <label><input type="checkbox" data-layer="network" checked /><i class="line-key"></i>Utility network</label>
                <label><input type="checkbox" data-layer="workOrders" checked /><i class="dot-key dot-key--amber"></i>Work orders</label>
                <label><input type="checkbox" data-layer="outages" checked /><i class="dot-key dot-key--red"></i>Outages</label>
                <label><input type="checkbox" data-layer="staffLocations" checked /><i class="dot-key dot-key--staff"></i>Field staff</label>
                <button class="map-location-button" id="share-location" type="button">Share my position</button>
              </div>
            </div>
            <div class="operations-map" id="operations-map"></div>
            <a id="network-source" class="map-source" target="_blank" rel="noreferrer">Utility network source ↗</a>
          </section>

          <section class="view" data-section="assets">
            <div class="registry-summary" id="asset-summary" aria-live="polite"></div>
            <div class="toolbar toolbar--registry">
              <label class="search"><span>⌕</span><input id="asset-search" type="search" placeholder="Search asset code, name, or address" /></label>
              <label class="filter"><span>Type</span><select id="asset-type"><option value="all">All types</option></select></label>
              <label class="filter"><span>Condition</span><select id="asset-condition"><option value="all">All conditions</option></select></label>
              <button class="button button--primary" id="new-asset" type="button">Register asset</button>
            </div>
            <article class="panel table-panel">
              <div class="table-heading"><strong id="asset-result-count">0 assets</strong><span>Open an asset to review service history</span></div>
              <div class="table-scroll"><table class="asset-table"><thead><tr><th>Asset</th><th>Type</th><th>Condition</th><th>Status</th><th>Location</th><th>Last inspection</th><th>Next service</th><th>History</th></tr></thead><tbody id="assets-table"></tbody></table></div>
              <div class="empty-state" id="assets-empty"><strong>No matching assets</strong><p>Register pipes, valves, hydrants, pumps, meters, and other network equipment.</p></div>
            </article>
          </section>

          <section class="view" data-section="crews">
            <div class="crew-dispatch-summary" id="crew-dispatch-summary" aria-live="polite"></div>
            <div class="crew-dispatch-layout">
              <article class="panel crew-map-panel">
                <div class="panel__header"><div><h3>Live crew map</h3><p id="crew-map-caption">Latest opt-in field positions and active jobs</p></div><span class="mini-status" id="crew-location-count"></span></div>
                <div class="crew-dispatch-map" id="crew-dispatch-map"></div>
                <div class="crew-map-legend"><span><i class="crew-map-key crew-map-key--crew"></i>Field crew</span><span><i class="crew-map-key crew-map-key--job"></i>Awaiting dispatch</span><span><i class="crew-map-key crew-map-key--route"></i>Dispatch preview</span></div>
              </article>
              <aside class="panel crew-control-panel">
                <div class="panel__header"><div><h3>Field teams</h3><p>Select a crew before dispatching work</p></div><button class="text-button" id="new-crew" type="button" hidden>Add crew</button></div>
                <div class="crew-control-list" id="crew-control-list"></div>
                <section class="crew-active-work" id="crew-active-work"></section>
              </aside>
            </div>
            <article class="panel dispatch-queue-panel">
              <div class="panel__header"><div><h3>Awaiting field assignment</h3><p>Preview a job on the map, then dispatch the selected crew</p></div><span class="mini-status" id="dispatch-queue-count"></span></div>
              <div class="dispatch-queue" id="dispatch-queue"></div>
              <div class="empty-state" id="dispatch-queue-empty"><strong>No work is waiting for a crew</strong><p>New and triaged reports without an assignment appear here.</p></div>
            </article>
          </section>

          <section class="view" data-section="analytics">
            <div class="analytics-toolbar">
              <div><strong>Service performance</strong><span id="analytics-range">Loading reporting period…</span></div>
              <label><span>Period</span><select id="analytics-period"><option value="1">Today</option><option value="7">Last 7 days</option><option value="30" selected>Last 30 days</option><option value="90">Last 90 days</option></select></label>
            </div>
            <div class="analytics-kpis" id="analytics-kpis" aria-live="polite"></div>
            <div class="analytics-layout">
              <article class="panel analytics-trend">
                <div class="panel__header"><div><h3>Reports received and resolved</h3><p>Daily volume across the selected period</p></div><div class="chart-legend"><span><i class="chart-key chart-key--received"></i>Received</span><span><i class="chart-key chart-key--resolved"></i>Resolved</span></div></div>
                <div class="volume-chart" id="volume-chart"></div>
              </article>
              <article class="panel analytics-backlog">
                <div class="panel__header"><div><h3>Current backlog</h3><p>Open work requiring dispatch attention</p></div></div>
                <div id="backlog-summary"></div>
              </article>
              <article class="panel analytics-sla">
                <div class="panel__header"><div><h3>Service-level performance</h3><p>Resolution targets by priority</p></div></div>
                <div class="table-scroll"><table><thead><tr><th>Priority</th><th>Target</th><th>Received</th><th>Completed</th><th>Within target</th><th>Open breaches</th></tr></thead><tbody id="sla-table"></tbody></table></div>
              </article>
              <article class="panel analytics-demand"><div class="panel__header"><div><h3>Demand by issue</h3><p>Report categories in this period</p></div></div><div class="breakdown" id="category-breakdown"></div></article>
              <article class="panel analytics-workload"><div class="panel__header"><div><h3>Field capacity</h3><p>Active queue and completed work by crew</p></div></div><div class="table-scroll"><table><thead><tr><th>Crew</th><th>Status</th><th>Active</th><th>Resolved</th></tr></thead><tbody id="crew-workload-table"></tbody></table></div></article>
            </div>
          </section>

          <section class="view" data-section="archive">
            <div class="archive-grid">
              <article class="panel table-panel"><div class="table-heading"><strong id="archive-work-order-count">Completed work orders</strong><span>Full operational record</span></div><div class="table-scroll"><table><thead><tr><th>Reference</th><th>Issue</th><th>Location</th><th>Crew</th><th>Completed</th></tr></thead><tbody id="archive-work-orders"></tbody></table></div></article>
              <article class="panel table-panel"><div class="table-heading"><strong id="archive-outage-count">Resolved outages</strong><span>Customer interruption history</span></div><div class="table-scroll"><table><thead><tr><th>Incident</th><th>Affected area</th><th>Customers</th><th>Started</th><th>Resolved</th></tr></thead><tbody id="archive-outages"></tbody></table></div></article>
            </div>
          </section>

          <section class="view" data-section="settings">
            <div class="preferences-layout">
              <article class="panel preference-section">
                <div class="preference-section__header"><div><h3>Account</h3><p>Your signed-in identity and this workstation’s connection.</p></div><span class="setting-state" id="storage-state">Demo data active</span></div>
                <dl class="account-details"><div><dt>Name</dt><dd id="settings-account-name">Demo Dispatcher</dd></div><div><dt>Role</dt><dd id="settings-account-role">Dispatcher</dd></div><div><dt>Workspace</dt><dd id="settings-account-workspace">Local demo</dd></div></dl>
                <div class="inline-actions"><button class="button button--secondary" id="connect-button">Sign in to shared workspace</button><button class="button button--ghost" id="reset-demo-button">Reset demo data</button></div>
              </article>
              <article class="panel preference-section">
                <div class="preference-section__header"><div><h3>Notifications</h3><p>Choose which operational updates appear in your account.</p></div></div>
                <form id="notification-preferences-form" class="preference-options">
                  <label><span><strong>Outage alerts</strong><small>New and changed customer interruptions</small></span><input name="outageAlerts" type="checkbox" checked /></label>
                  <label><span><strong>Report updates</strong><small>Assignments, status changes, and completion</small></span><input name="reportUpdates" type="checkbox" checked /></label>
                  <label><span><strong>Message alerts</strong><small>Client, dispatcher, and support replies</small></span><input name="messageAlerts" type="checkbox" checked /></label>
                  <div class="preference-save"><span id="notification-preferences-state">Sign in to synchronize preferences.</span><button class="button button--secondary" type="submit">Save preferences</button></div>
                </form>
              </article>
              <article class="panel preference-section">
                <div class="preference-section__header"><div><h3>Location privacy</h3><p>Your location is shared only after you choose to publish it and can be removed immediately.</p></div></div>
                <button class="button button--secondary" id="settings-share-location" type="button">Manage position sharing</button>
              </article>
              <article class="panel preference-section">
                <div class="preference-section__header"><div><h3>Desktop security</h3><p>Isolated application rendering, blocked external navigation, and expiring API sessions are enabled.</p></div><span class="setting-state setting-state--good">Baseline enabled</span></div>
              </article>
            </div>
          </section>

          <section class="view" data-section="admin">
            <div class="admin-layout">
              <article class="panel admin-section service-area-admin">
                <div class="admin-section__header"><div><h3>Service area</h3><p>Choose the territory once for the organization. Dispatchers do not need to manage map coordinates.</p></div><span class="admin-only-label">Administrator only</span></div>
                <form id="deployment-form" class="deployment-form deployment-form--simple">
                  <label><span>Area preset</span><select name="profile"><option value="custom">Custom service area</option><option value="rudny">Rudny · Kazakhstan</option><option value="seattle-demo">Seattle · public GIS demo</option><option value="astana">Astana · Kazakhstan</option><option value="almaty">Almaty · Kazakhstan</option><option value="shymkent">Shymkent · Kazakhstan</option></select></label>
                  <label><span>City or service area</span><input name="name" required maxlength="80" /></label>
                  <label><span>Region / country</span><input name="region" maxlength="120" /></label>
                  <label><span>Billing currency</span><input name="currency" required minlength="3" maxlength="3" pattern="[A-Za-z]{3}" placeholder="KZT" /></label>
                  <details class="advanced-settings deployment-form__wide"><summary>Map center and GIS integration</summary><div class="advanced-settings__grid">
                    <label><span>Latitude</span><input name="latitude" type="number" step="any" min="-90" max="90" required /></label>
                    <label><span>Longitude</span><input name="longitude" type="number" step="any" min="-180" max="180" required /></label>
                    <label><span>Map zoom</span><input name="zoom" type="number" min="2" max="20" required /></label>
                    <label class="deployment-form__wide"><span>ArcGIS FeatureServer layer (optional)</span><input name="networkUrl" type="url" placeholder="https://…/FeatureServer/0" /></label>
                    <label><span>Network source name</span><input name="networkSourceName" maxlength="120" /></label>
                    <label><span>Source documentation (optional)</span><input name="networkSourceUrl" type="url" placeholder="https://…" /></label>
                  </div></details>
                  <div class="deployment-form__actions"><span>Changes apply to this deployment after reload.</span><button class="button button--primary" type="submit">Save service area</button></div>
                </form>
              </article>
              <article class="panel admin-section admin-users" id="admin-users-card" hidden><div><div class="admin-users__header"><div><h3>Users and access</h3><p>Create staff accounts, assign crew roles, reset credentials, and suspend access.</p></div><button class="button button--primary" id="new-staff-user" type="button">New staff account</button></div><div class="table-scroll"><table><thead><tr><th>User</th><th>Role</th><th>Crew</th><th>Status</th><th>Sessions</th><th>Actions</th></tr></thead><tbody id="admin-users-table"></tbody></table></div></div></article>
              <div class="admin-system-grid">
                <article class="panel admin-system-card"><h3>Data service</h3><p>SQLite-backed API for desktop and mobile clients.</p><span class="setting-state">API configured</span></article>
                <article class="panel admin-system-card"><h3 id="gis-source-name"></h3><p id="gis-source-description"></p><a id="gis-source-link" target="_blank" rel="noreferrer">Open source documentation ↗</a></article>
                <article class="panel admin-system-card"><h3>Security controls</h3><p>Role checks, account suspension, short-lived sessions, rate limits, and audit events.</p><span class="setting-state setting-state--good">Controls active</span></article>
              </div>
            </div>
          </section>
        </main>
      </div>
    </div>

    <section class="auth-gate" id="auth-gate" hidden aria-labelledby="auth-gate-title">
      <div class="auth-gate__brand"><span class="brand__mark" aria-hidden="true"><i></i><i></i></span><strong>AquaOps</strong></div>
      <form class="auth-card" id="login-page-form">
        <div><span class="auth-card__label">Operations workspace</span><h1 id="auth-gate-title">Sign in to continue</h1><p>Use the staff account issued by your organization’s administrator.</p></div>
        <label class="field"><span>Email</span><input name="email" type="email" autocomplete="username" required /></label>
        <label class="field"><span>Password</span><input name="password" type="password" autocomplete="current-password" required minlength="12" /></label>
        <p class="form-error" id="login-page-error" role="alert"></p>
        <button type="submit" class="button button--primary">Sign in</button>
        <div class="auth-card__divider"><span>New utility organization?</span></div>
        <button type="button" class="button button--ghost" id="open-organization-onboarding">Create organization workspace</button>
      </form>
      <small>Access is limited to authorized dispatch, supervisory, and administrative staff.</small>
    </section>

    <dialog class="modal modal--compact" id="organization-dialog">
      <form method="dialog" id="organization-form">
        <header><div><span class="eyebrow">Organization onboarding</span><h2>Create a utility workspace</h2></div><button type="button" class="icon-button" data-close="organization-dialog" aria-label="Close">×</button></header>
        <p class="login-copy">Create the administrator account for your utility. You can add field crews after signing in.</p>
        <div class="form-grid form-grid--single">
          <label class="field"><span>Organization name</span><input name="organizationName" required minlength="2" maxlength="120" placeholder="City Water Services" /></label>
          <label class="field"><span>Workspace ID</span><input name="organizationSlug" required minlength="3" maxlength="49" pattern="[a-z0-9][a-z0-9-]{2,48}" placeholder="city-water" /><small>Lowercase letters, numbers, and hyphens</small></label>
          <label class="field"><span>Administrator name</span><input name="displayName" required minlength="2" maxlength="120" /></label>
          <label class="field"><span>Administrator email</span><input name="email" type="email" autocomplete="username" required maxlength="254" /></label>
          <label class="field"><span>Password</span><input name="password" type="password" autocomplete="new-password" required minlength="12" /></label>
        </div>
        <p class="form-error" id="organization-error" role="alert"></p>
        <footer><span></span><button type="submit" class="button button--primary">Create workspace</button></footer>
      </form>
    </dialog>

    <dialog class="modal" id="work-order-dialog">
      <form method="dialog" id="work-order-form">
        <input type="hidden" name="id" /><input type="hidden" name="reference" />
        <header><div><span class="eyebrow">Operations queue</span><h2 id="work-order-form-title">New work order</h2></div><button type="button" class="icon-button" data-close="work-order-dialog" aria-label="Close">×</button></header>
        <div id="intake-draft" hidden><span role="status">Draft saved in this tab.</span> <button type="button" class="text-button" id="discard-intake">Discard draft</button></div>
        <div class="form-grid">
          <label class="field field--wide"><span>Address or affected area</span><input name="address" required maxlength="240" placeholder="Street address, intersection, or service area" /></label>
          <label class="field"><span>Category</span><select name="category"></select></label>
          <label class="field"><span>Priority</span><select name="priority"></select></label>
          <label class="field"><span>Status</span><select name="status"></select></label>
          <label class="field"><span>Assigned crew</span><select name="assignedCrewId"><option value="">Unassigned</option></select></label>
          <label class="field"><span>Responsible dispatcher</span><select name="assignedDispatcherId"><option value="">Unassigned</option></select></label>
          <label class="field field--wide"><span>Related network asset</span><select name="assetId"><option value="">No linked asset</option></select></label>
          <label class="field field--wide"><span>Description</span><textarea name="description" required minlength="5" maxlength="2000" rows="4" placeholder="Describe the issue and any immediate risks"></textarea></label>
          <label class="field"><span>Reporter name</span><input name="reporterName" maxlength="120" /></label>
          <label class="field"><span>Reporter phone</span><input name="reporterPhone" maxlength="40" /></label>
          <label class="field"><span>Latitude</span><input name="latitude" type="number" step="any" min="-90" max="90" /></label>
          <label class="field"><span>Longitude</span><input name="longitude" type="number" step="any" min="-180" max="180" /></label>
        </div>
        <section class="case-attachments" id="work-order-attachments" hidden>
          <div class="case-communication__header"><div><h3>Evidence and documents</h3><p>JPEG, PNG, WebP, or PDF · maximum 8 MB</p></div><label class="attachment-upload">Add file<input id="attachment-input" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" /></label></div>
          <div class="attachment-list" id="attachment-list"></div>
        </section>
        <section class="case-communication" id="work-order-communication" hidden>
          <div class="case-communication__header"><div><h3>Report conversation</h3><p>Shared messages are visible to the client and assigned crew.</p></div><span id="case-message-count"></span></div>
          <div class="case-messages" id="case-messages"></div>
          <div class="case-composer"><textarea id="case-message-input" rows="2" maxlength="2000" placeholder="Send an operational update"></textarea><select id="case-message-visibility"><option value="shared">Client and crew</option><option value="internal">Staff and crew only</option></select><button type="button" class="button button--secondary" id="send-case-message">Send</button></div>
        </section>
        <div class="assignment-recommendation" id="assignment-recommendation" hidden></div>
        <footer><p class="form-note">Coordinates are optional. Use the service-area center for quick placement.</p><button type="button" class="button button--ghost" id="use-city-center">Use map center</button><button type="button" class="button button--secondary" id="auto-route" hidden>Auto-route dispatcher</button><button type="button" class="button button--secondary" id="auto-assign" hidden>Auto-assign crew</button><button type="submit" class="button button--primary">Save work order</button></footer>
      </form>
    </dialog>

    <dialog class="modal" id="asset-dialog">
      <form method="dialog" id="asset-form">
        <input type="hidden" name="id" />
        <header><div><span class="eyebrow">Infrastructure record</span><h2 id="asset-form-title">Register asset</h2></div><button type="button" class="icon-button" data-close="asset-dialog" aria-label="Close">×</button></header>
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
        <header><div><span class="eyebrow">Field resources</span><h2 id="crew-form-title">Add field crew</h2></div><button type="button" class="icon-button" data-close="crew-dialog" aria-label="Close">×</button></header>
        <div class="form-grid form-grid--single">
          <label class="field"><span>Team name</span><input name="name" required minlength="2" maxlength="120" /></label>
          <label class="field"><span>Status</span><select name="status"><option value="available">Available</option><option value="assigned">Assigned</option><option value="en_route">En route</option><option value="on_site">On site</option><option value="offline">Offline</option></select></label>
          <label class="field"><span>Crew lead</span><input name="lead" maxlength="120" /></label>
          <label class="field"><span>Vehicle</span><input name="vehicle" maxlength="80" /></label>
          <label class="field"><span>Members</span><input name="members" type="number" min="0" max="100" value="2" /></label>
        </div>
        <footer><span></span><button type="submit" class="button button--primary">Save crew</button></footer>
      </form>
    </dialog>

    <dialog class="modal" id="outage-dialog">
      <form method="dialog" id="outage-form">
        <input type="hidden" name="id" />
        <header><div><span class="eyebrow">Service interruption</span><h2 id="outage-form-title">New outage</h2></div><button type="button" class="icon-button" data-close="outage-dialog" aria-label="Close">×</button></header>
        <div class="form-grid">
          <label class="field field--wide"><span>Title</span><input name="title" required maxlength="160" placeholder="Short operational summary" /></label>
          <label class="field field--wide"><span>Affected area</span><input name="address" required maxlength="240" /></label>
          <label class="field"><span>Status</span><select name="status"><option value="scheduled">Scheduled</option><option value="active">Active</option><option value="resolved">Resolved</option></select></label>
          <label class="field"><span>Estimated customers</span><input name="impactedCustomers" type="number" min="0" max="10000000" value="0" /></label>
          <label class="field"><span>Starts</span><input name="startAt" type="datetime-local" required /></label>
          <label class="field"><span>Estimated restoration</span><input name="estimatedRestoreAt" type="datetime-local" /></label>
          <label class="field field--wide"><span>Reason and customer guidance</span><textarea name="reason" maxlength="1000" rows="3"></textarea></label>
          <label class="field"><span>Latitude</span><input name="latitude" type="number" step="any" min="-90" max="90" /></label>
          <label class="field"><span>Longitude</span><input name="longitude" type="number" step="any" min="-180" max="180" /></label>
        </div>
        <footer><span></span><button type="submit" class="button button--primary">Save outage</button></footer>
      </form>
    </dialog>

    <dialog class="modal modal--compact" id="login-dialog">
      <form method="dialog" id="login-form">
        <header><div><span class="eyebrow">Shared workspace</span><h2>Connect to AquaOps API</h2></div><button type="button" class="icon-button" data-close="login-dialog" aria-label="Close">×</button></header>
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
        <header><div><span class="eyebrow">Account security</span><h2>Change temporary password</h2></div></header>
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
        <header><div><span class="eyebrow">Administrator</span><h2>New staff account</h2></div><button type="button" class="icon-button" data-close="staff-user-dialog" aria-label="Close">×</button></header>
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
  return element('span', `status-pill status-pill--${status}`, STATUS_LABELS[status] || status);
}

function priorityPill(priority) {
  return element('span', `priority-pill priority-pill--${priority}`, PRIORITY_LABELS[priority] || priority);
}

function outageState(status) {
  const labels = { active: 'Active', scheduled: 'Scheduled', resolved: 'Resolved' };
  return element('span', `outage-state outage-state--${status}`, labels[status] || status);
}

const ASSET_TYPES = ['pipe', 'valve', 'hydrant', 'pump', 'reservoir', 'meter', 'sensor', 'other'];
const ASSET_CONDITIONS = ['unknown', 'good', 'fair', 'poor', 'critical'];
const ASSET_STATUSES = ['operational', 'maintenance', 'out_of_service', 'retired'];
const ASSET_TYPE_LABELS = {
  pipe: 'Pipe', valve: 'Valve', hydrant: 'Hydrant', pump: 'Pump', reservoir: 'Reservoir',
  meter: 'Meter', sensor: 'Sensor', other: 'Other'
};
const ASSET_STATUS_LABELS = {
  operational: 'Operational', maintenance: 'Maintenance', out_of_service: 'Out of service', retired: 'Retired'
};

function formatAssetDate(value) {
  if (!value) return '—';
  const date = new Date(value.length === 10 ? `${value}T12:00:00` : value);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', year: 'numeric' }).format(date);
}

function formatOperationalDate(value) {
  if (!value) return 'Not set';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Not set';
  return new Intl.DateTimeFormat('en', {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
  }).format(date);
}

function formatBalance(cents) {
  return new Intl.NumberFormat(undefined, {
    style: 'currency', currency: appConfig.currency, maximumFractionDigits: 2
  }).format(Number(cents || 0) / 100);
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
  document.querySelector('#nav-open-count').textContent = String(open.length);
  document.querySelector('#hero-summary').textContent = critical
    ? `${critical} critical report${critical === 1 ? '' : 's'} need attention. ${availableCrews} crew${availableCrews === 1 ? ' is' : 's are'} currently available.`
    : `No critical reports are waiting. ${availableCrews} crew${availableCrews === 1 ? ' is' : 's are'} currently available.`;
}

function renderRecentWorkOrders() {
  const container = document.querySelector('#recent-work-orders');
  const items = [...state.workOrders]
    .sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt))
    .slice(0, 8);
  container.replaceChildren(...items.map((item) => {
    const button = element('button', 'compact-row');
    button.type = 'button';
    const marker = element('span', `compact-row__marker compact-row__marker--${item.priority}`);
    const summary = element('span', 'compact-row__summary');
    summary.append(element('strong', '', item.reference), element('small', '', item.address));
    const issue = element('span', 'compact-row__issue');
    issue.append(element('strong', '', item.category), element('small', '', formatRelativeTime(item.updatedAt)));
    button.append(marker, summary, issue, statusPill(item.status));
    button.addEventListener('click', () => openWorkOrderDialog(item));
    return button;
  }));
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
  const outages = state.outages.filter((item) => item.status !== 'resolved').slice(0, 3);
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

function renderWorkOrders() {
  const items = filteredWorkOrders();
  const body = document.querySelector('#work-orders-table');
  body.replaceChildren(...items.map((item) => {
    const row = document.createElement('tr');
    const reference = element('td');
    const unread = state.conversations.find((conversation) => conversation.workOrder.id === item.id)?.unreadCount || 0;
    reference.append(
      element('strong', 'table-reference', item.reference),
      element('small', unread ? 'table-unread' : '', unread ? `${item.source} · ${unread} unread` : item.source)
    );
    const issue = element('td');
    issue.append(element('strong', '', item.category), element('small', '', item.reporterName || 'Internal report'));
    const address = element('td', 'table-address', item.address);
    const priority = element('td'); priority.append(priorityPill(item.priority));
    const status = element('td'); status.append(statusPill(item.status));
    const crew = element('td', '', crewName(item.assignedCrewId));
    const owner = element('td', '', dispatcherName(item.assignedDispatcherId));
    const updated = element('td', 'table-time', formatRelativeTime(item.updatedAt));
    row.append(reference, issue, address, priority, status, crew, owner, updated);
    row.tabIndex = 0;
    row.addEventListener('click', () => openWorkOrderDialog(item));
    row.addEventListener('keydown', (event) => { if (event.key === 'Enter') openWorkOrderDialog(item); });
    return row;
  }));
  document.querySelector('#work-order-result-count').textContent = `${items.length} work order${items.length === 1 ? '' : 's'}`;
  document.querySelector('#work-orders-empty').classList.toggle('is-visible', items.length === 0);
}

const SERVICE_ACCOUNT_STATUS_LABELS = {
  active: 'Active', past_due: 'Past due', disconnected: 'Disconnected', closed: 'Closed'
};

function serviceAccountStatus(status) {
  return element('span', `service-account-state service-account-state--${status}`, SERVICE_ACCOUNT_STATUS_LABELS[status] || status);
}

function renderServiceAccountDetail() {
  const panel = document.querySelector('#account-detail');
  const account = state.accountDirectory.selected;
  if (!account) {
    panel.replaceChildren(element('div', 'account-detail-placeholder'));
    panel.firstElementChild.append(
      element('strong', '', state.accountDirectory.loading ? 'Loading account…' : 'Select a service account'),
      element('p', '', 'Account, contact, meter, balance, and recent report details appear here.')
    );
    return;
  }
  const header = element('header', 'account-detail-header');
  const heading = element('div');
  heading.append(element('span', '', `Account ${account.accountNumber}`), element('h3', '', account.customerName));
  header.append(heading, serviceAccountStatus(account.status));

  const facts = element('dl', 'account-facts');
  [
    ['Service address', account.serviceAddress],
    ['District', account.district || 'Not assigned'],
    ['Customer type', account.customerType],
    ['Phone', account.phone || 'Not provided'],
    ['Email', account.email || 'Not provided'],
    ['Balance', formatBalance(account.balanceCents)],
    ['Meter serial', account.meterSerial || 'Not registered'],
    ['Last reading', account.meterReading === null ? 'Not recorded' : `${Number(account.meterReading).toLocaleString()} · ${formatAssetDate(account.lastReadAt)}`]
  ].forEach(([label, value]) => {
    const item = element('div');
    item.append(element('dt', '', label), element('dd', '', value));
    facts.append(item);
  });

  const reports = element('section', 'account-report-history');
  const reportsHeader = element('div', 'account-report-history__header');
  reportsHeader.append(element('strong', '', 'Recent reports'), element('span', '', `${account.openReports || 0} open · ${account.totalReports || 0} total`));
  reports.append(reportsHeader);
  const reportItems = (account.recentReports || []).map((report) => {
    const button = element('button', 'account-report-row');
    button.type = 'button';
    button.append(
      element('strong', '', report.reference),
      element('span', '', report.category),
      element('small', '', `${STATUS_LABELS[report.status] || report.status} · ${formatRelativeTime(report.updatedAt)}`)
    );
    button.addEventListener('click', () => openWorkOrderDialog(report));
    return button;
  });
  if (reportItems.length) reports.append(...reportItems);
  else reports.append(element('p', 'account-no-reports', 'No reports are linked to this service account.'));
  panel.replaceChildren(header, facts, reports);
}

function renderCustomers() {
  const directory = state.accountDirectory;
  const summary = document.querySelector('#account-directory-summary');
  const summaryItems = [
    ['Service accounts', Number(directory.summary.total || 0).toLocaleString()],
    ['Active', Number(directory.summary.active || 0).toLocaleString()],
    ['Past due', Number(directory.summary.pastDue || 0).toLocaleString()],
    ['Disconnected', Number(directory.summary.disconnected || 0).toLocaleString()],
    ['Outstanding', formatBalance(directory.summary.outstandingCents)]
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
      element('small', account.openReports ? 'has-attention' : '', account.openReports ? `${account.openReports} open report${account.openReports === 1 ? '' : 's'}` : 'No open reports')
    );
    const balance = element('span', `service-account-row__balance${account.balanceCents > 0 ? ' has-balance' : ''}`);
    balance.append(element('strong', '', formatBalance(account.balanceCents)), element('small', '', account.meterSerial || 'Meter not registered'));
    button.append(identity, location, activity, balance);
    button.addEventListener('click', () => selectServiceAccount(account.id));
    wrapper.append(button);
    return wrapper;
  }));
  const start = directory.total ? (directory.page - 1) * directory.pageSize + 1 : 0;
  const end = Math.min(directory.page * directory.pageSize, directory.total);
  document.querySelector('#customer-result-count').textContent = directory.loading
    ? 'Searching service accounts…'
    : `${start.toLocaleString()}–${end.toLocaleString()} of ${directory.total.toLocaleString()} accounts`;
  document.querySelector('#customers-empty').classList.toggle('is-visible', !directory.loading && directory.items.length === 0);
  document.querySelector('#account-page-label').textContent = `Page ${directory.page.toLocaleString()} of ${Math.max(1, Math.ceil(directory.total / directory.pageSize)).toLocaleString()}`;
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

function renderOutages() {
  const body = document.querySelector('#outages-table');
  const items = [...state.outages].sort((a, b) => {
    const rank = { active: 0, scheduled: 1, resolved: 2 };
    return rank[a.status] - rank[b.status] || new Date(b.startAt) - new Date(a.startAt);
  });
  body.replaceChildren(...items.map((item) => {
    const row = document.createElement('tr');
    const status = element('td'); status.append(outageState(item.status));
    const incident = element('td');
    incident.append(element('strong', '', item.title), element('small', '', item.reason || 'No customer guidance'));
    const address = element('td', 'table-address', item.address);
    const customers = element('td', 'table-number', Number(item.impactedCustomers || 0).toLocaleString());
    const start = element('td', 'table-time', formatOperationalDate(item.startAt));
    const restoration = element('td', 'table-time', formatOperationalDate(item.estimatedRestoreAt));
    const updated = element('td', 'table-time', item.updatedAt ? formatRelativeTime(item.updatedAt) : '—');
    row.append(status, incident, address, customers, start, restoration, updated);
    row.tabIndex = 0;
    row.addEventListener('click', () => openOutageDialog(item));
    row.addEventListener('keydown', (event) => { if (event.key === 'Enter') openOutageDialog(item); });
    return row;
  }));
  document.querySelector('#outage-result-count').textContent = `${items.length} outage${items.length === 1 ? '' : 's'}`;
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
    condition.append(element('span', `asset-condition asset-condition--${item.condition}`, item.condition));
    const status = element('td');
    status.append(element('span', `asset-status asset-status--${item.status}`, ASSET_STATUS_LABELS[item.status] || item.status));
    row.append(
      identity,
      element('td', '', ASSET_TYPE_LABELS[item.type] || item.type),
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
  document.querySelector('#asset-result-count').textContent = `${items.length} asset${items.length === 1 ? '' : 's'}`;
  document.querySelector('#assets-empty').classList.toggle('is-visible', items.length === 0);

  const serviceDue = state.assets.filter((item) => item.nextServiceAt && new Date(item.nextServiceAt) <= new Date()).length;
  const critical = state.assets.filter((item) => ['poor', 'critical'].includes(item.condition)).length;
  const operational = state.assets.filter((item) => item.status === 'operational').length;
  const summary = document.querySelector('#asset-summary');
  const entries = [
    ['Registered', state.assets.length], ['Operational', operational], ['Service due', serviceDue], ['Poor / critical', critical]
  ];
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
  if (focus && !focusCrewOnDispatchMap(crewId, state.locations)) {
    toast('This crew is not sharing a current position.', 'error');
  }
}

async function dispatchWorkOrder(workOrderId, crewId, button) {
  button.disabled = true;
  try {
    const result = await assignWorkOrderToCrew(workOrderId, crewId);
    state.selectedCrewId = crewId;
    state.dispatchPreviewWorkOrderId = '';
    setWorkspace(await loadWorkspaceOnce());
    toast(`${crewName(crewId)} dispatched to ${result.reference}.`);
  } catch (error) {
    toast(error.message, 'error');
  } finally {
    button.disabled = false;
  }
}

async function autoDispatchWorkOrder(workOrderId, button) {
  button.disabled = true;
  try {
    const result = await autoAssignWorkOrder(workOrderId);
    state.selectedCrewId = result.workOrder.assignedCrewId;
    state.dispatchPreviewWorkOrderId = '';
    setWorkspace(await loadWorkspaceOnce());
    toast(`${crewName(result.workOrder.assignedCrewId)} selected by workload and location.`);
  } catch (error) {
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
  const freshLocations = crewsWithLocation.filter((crew) => locationAgeMinutes(latestCrewLocation(crew.id)) <= 15);
  const responding = state.crews.filter((crew) => ['assigned', 'en_route', 'on_site'].includes(crew.status));
  const summary = document.querySelector('#crew-dispatch-summary');
  const summaryItems = [
    ['Available now', state.crews.filter((crew) => crew.status === 'available').length],
    ['Responding', responding.length],
    ['Fresh locations', `${freshLocations.length} of ${state.crews.length}`],
    ['Awaiting dispatch', unassigned.length]
  ];
  summary.replaceChildren(...summaryItems.map(([label, value]) => {
    const item = element('div', 'crew-dispatch-stat');
    item.append(element('span', '', label), element('strong', '', String(value)));
    return item;
  }));

  const crewList = document.querySelector('#crew-control-list');
  crewList.replaceChildren(...state.crews.map((crew) => {
    const location = latestCrewLocation(crew.id);
    const age = locationAgeMinutes(location);
    const activeJobs = openOrders.filter((item) => item.assignedCrewId === crew.id);
    const card = element('article', `crew-control-card${crew.id === state.selectedCrewId ? ' is-selected' : ''}`);
    const select = element('button', 'crew-control-card__select');
    select.type = 'button';
    const identity = element('span');
    identity.append(element('strong', '', crew.name), element('small', '', `${crew.vehicle || 'No vehicle'} · ${crew.members || 0} people`));
    const status = element('span', 'crew-control-card__status');
    status.append(element('span', `crew-state crew-state--${crew.status}`, crew.status.replace('_', ' ')), element('b', '', `${activeJobs.length} active`));
    select.append(identity, status);
    select.addEventListener('click', () => selectCrewForDispatch(crew.id));
    const meta = element('div', 'crew-control-card__meta');
    meta.append(
      element('span', '', crew.lead || 'Crew lead not assigned'),
      element('span', `crew-location-state${age > 15 ? ' is-stale' : ''}`, location ? `${age <= 1 ? 'Live now' : `${age} min ago`}` : 'Location off')
    );
    const actions = element('div', 'crew-control-card__actions');
    const locate = element('button', 'text-button', 'Locate');
    locate.type = 'button';
    locate.disabled = !location;
    locate.addEventListener('click', () => selectCrewForDispatch(crew.id, { focus: true }));
    actions.append(locate);
    if (state.session?.profile?.role === 'admin') {
      const edit = element('button', 'text-button', 'Edit');
      edit.type = 'button';
      edit.addEventListener('click', () => openCrewDialog(crew));
      actions.append(edit);
    }
    card.append(select, meta, actions);
    return card;
  }));

  const activeWork = document.querySelector('#crew-active-work');
  const selectedJobs = selectedCrew ? openOrders.filter((item) => item.assignedCrewId === selectedCrew.id) : [];
  const activeHeader = element('div', 'crew-active-work__header');
  activeHeader.append(element('strong', '', selectedCrew ? `${selectedCrew.name} assignments` : 'Crew assignments'), element('span', '', String(selectedJobs.length)));
  activeWork.replaceChildren(activeHeader, ...selectedJobs.map((workOrder) => {
    const button = element('button', 'crew-active-job');
    button.type = 'button';
    button.append(element('strong', '', workOrder.reference), element('span', '', workOrder.category), element('small', '', workOrder.address));
    button.addEventListener('mouseenter', () => {
      state.dispatchPreviewWorkOrderId = workOrder.id;
      renderCrewDispatchMap(state.crews, state.locations, state.workOrders, state.selectedCrewId, workOrder.id);
    });
    button.addEventListener('click', () => openWorkOrderDialog(workOrder));
    return button;
  }));
  if (!selectedJobs.length) activeWork.append(element('p', 'crew-active-work__empty', 'No active assignments for this crew.'));

  const queue = document.querySelector('#dispatch-queue');
  queue.replaceChildren(...unassigned.map((workOrder) => {
    const row = element('article', 'dispatch-queue-row');
    const identity = element('button', 'dispatch-queue-row__identity');
    identity.type = 'button';
    identity.append(element('strong', '', workOrder.reference), element('span', '', `${workOrder.category} · ${workOrder.address}`), element('small', '', `${PRIORITY_LABELS[workOrder.priority]} priority · ${formatRelativeTime(workOrder.createdAt)}`));
    identity.addEventListener('click', () => {
      state.dispatchPreviewWorkOrderId = workOrder.id;
      renderCrews();
    });
    const selectedLocation = selectedCrew ? latestCrewLocation(selectedCrew.id)?.location : null;
    const distance = distanceBetweenLocations(selectedLocation, workOrder.location);
    const context = element('div', 'dispatch-queue-row__context');
    context.append(
      priorityPill(workOrder.priority),
      element('span', '', distance === null ? 'Distance unavailable' : `${distance.toFixed(1)} km from selected crew`)
    );
    const actions = element('div', 'dispatch-queue-row__actions');
    const automatic = element('button', 'button button--secondary', 'Auto-dispatch');
    automatic.type = 'button';
    automatic.addEventListener('click', () => autoDispatchWorkOrder(workOrder.id, automatic));
    const assign = element('button', 'button button--primary', selectedCrew ? `Dispatch ${selectedCrew.name}` : 'Select a crew');
    assign.type = 'button';
    assign.disabled = !selectedCrew || selectedCrew.status === 'offline';
    assign.addEventListener('click', () => dispatchWorkOrder(workOrder.id, selectedCrew.id, assign));
    actions.append(automatic, assign);
    row.append(identity, context, actions);
    return row;
  }));
  document.querySelector('#dispatch-queue-empty').classList.toggle('is-visible', unassigned.length === 0);
  document.querySelector('#dispatch-queue-count').textContent = `${unassigned.length} unassigned`;
  document.querySelector('#crew-location-count').textContent = `${crewsWithLocation.length} positions retained`;
  document.querySelector('#crew-map-caption').textContent = selectedCrew
    ? `${selectedCrew.name} selected · jobs without coordinates remain in the queue`
    : 'Latest opt-in field positions and active jobs';
  renderCrewDispatchMap(state.crews, state.locations, state.workOrders, state.selectedCrewId, state.dispatchPreviewWorkOrderId);
}

function renderMessageThread(container, messages) {
  if (!messages.length) {
    const empty = element('div', 'chat-placeholder');
    empty.append(element('strong', '', 'No messages yet'), element('p', '', 'Send the first update to start this report conversation.'));
    container.replaceChildren(empty);
    return;
  }
  const currentUserId = state.session?.user?.id || 'demo-dispatcher';
  container.replaceChildren(...messages.map((message) => {
    const own = message.author.id === currentUserId || (state.session?.mode === 'demo' && message.author.role === 'dispatcher');
    const wrapper = element('div', `chat-message${own ? ' chat-message--own' : ''}${message.visibility === 'internal' ? ' chat-message--internal' : ''}`);
    const header = element('div', 'chat-message__meta');
    header.append(
      element('strong', '', message.author.displayName),
      element('span', '', `${message.visibility === 'internal' ? 'Internal · ' : ''}${formatRelativeTime(message.createdAt)}`)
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

function renderBreakdown(container, entries) {
  const maximum = Math.max(1, ...entries.map(([, count]) => count));
  if (!entries.length) {
    container.replaceChildren(element('div', 'analytics-empty', 'No reports in this period.'));
    return;
  }
  container.replaceChildren(...entries.map(([label, count]) => {
    const row = element('div', 'breakdown-row');
    const heading = element('div');
    heading.append(element('span', '', label), element('strong', '', String(count)));
    const track = element('div', 'breakdown-track');
    const bar = element('i');
    bar.style.width = `${Math.max(2, count / maximum * 100)}%`;
    track.append(bar);
    row.append(heading, track);
    return row;
  }));
}

function formatDuration(minutes) {
  if (minutes === null || !Number.isFinite(Number(minutes))) return 'Not enough data';
  const value = Math.max(0, Math.round(Number(minutes)));
  if (value < 60) return `${value} min`;
  if (value < 1440) return `${Math.floor(value / 60)}h ${value % 60}m`;
  return `${Math.floor(value / 1440)}d ${Math.round(value % 1440 / 60)}h`;
}

function renderVolumeChart(entries) {
  const chart = document.querySelector('#volume-chart');
  if (!entries.length) {
    chart.replaceChildren(element('div', 'analytics-empty', 'No report volume in this period.'));
    return;
  }
  const svgNamespace = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNamespace, 'svg');
  svg.setAttribute('viewBox', '0 0 840 230');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'Reports received and resolved over the selected period');
  svg.classList.add('trend-chart');
  const width = 780;
  const height = 170;
  const left = 42;
  const top = 14;
  const maximum = Math.max(1, ...entries.flatMap((item) => [item.received, item.resolved]));
  const roundedMaximum = Math.max(4, Math.ceil(maximum / 4) * 4);
  const createSvg = (tag, attributes = {}) => {
    const node = document.createElementNS(svgNamespace, tag);
    Object.entries(attributes).forEach(([name, value]) => node.setAttribute(name, value));
    return node;
  };
  for (let step = 0; step <= 4; step += 1) {
    const y = top + height - step / 4 * height;
    svg.append(createSvg('line', { x1: left, y1: y, x2: left + width, y2: y, class: 'trend-chart__grid' }));
    const label = createSvg('text', { x: left - 10, y: y + 4, 'text-anchor': 'end', class: 'trend-chart__axis' });
    label.textContent = String(Math.round(roundedMaximum * step / 4));
    svg.append(label);
  }
  const pointsFor = (key) => entries.map((item, index) => {
    const x = left + (entries.length === 1 ? width / 2 : index / (entries.length - 1) * width);
    const y = top + height - Number(item[key] || 0) / roundedMaximum * height;
    return { x, y, value: item[key], date: item.date };
  });
  const receivedPoints = pointsFor('received');
  const resolvedPoints = pointsFor('resolved');
  const receivedArea = createSvg('polygon', {
    points: `${left},${top + height} ${receivedPoints.map((point) => `${point.x},${point.y}`).join(' ')} ${left + width},${top + height}`,
    class: 'trend-chart__area'
  });
  svg.append(receivedArea);
  [['received', receivedPoints], ['resolved', resolvedPoints]].forEach(([series, points]) => {
    const polyline = createSvg('polyline', {
      points: points.map((point) => `${point.x},${point.y}`).join(' '),
      class: `trend-chart__line trend-chart__line--${series}`
    });
    svg.append(polyline);
    if (entries.length <= 7) points.forEach((point) => {
      const dot = createSvg('circle', { cx: point.x, cy: point.y, r: 3.5, class: `trend-chart__dot trend-chart__dot--${series}` });
      const title = createSvg('title');
      title.textContent = `${series === 'received' ? 'Received' : 'Resolved'}: ${point.value}`;
      dot.append(title);
      svg.append(dot);
    });
  });
  const labelEvery = entries.length <= 7 ? 1 : entries.length <= 30 ? 5 : 15;
  entries.forEach((item, index) => {
    if (index % labelEvery !== 0 && index !== entries.length - 1) return;
    const x = left + (entries.length === 1 ? width / 2 : index / (entries.length - 1) * width);
    const label = createSvg('text', { x, y: 214, 'text-anchor': index === 0 ? 'start' : index === entries.length - 1 ? 'end' : 'middle', class: 'trend-chart__axis' });
    label.textContent = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric' }).format(new Date(`${item.date}T12:00:00Z`));
    svg.append(label);
  });
  chart.replaceChildren(svg);
}

function renderAnalytics() {
  const data = state.analytics;
  const kpis = document.querySelector('#analytics-kpis');
  if (!data) {
    kpis.replaceChildren(...['Reports received', 'Median first response', 'SLA compliance', 'Resolved', 'Current backlog'].map((label) => {
      const card = element('article', 'analytics-kpi analytics-kpi--loading');
      card.append(element('span', '', label), element('strong', '', '—'));
      return card;
    }));
    return;
  }
  const rangeStart = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(data.range.from));
  const rangeEnd = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(data.range.to));
  document.querySelector('#analytics-range').textContent = `${rangeStart} – ${rangeEnd}`;
  const figures = [
    ['Reports received', data.summary.received, `${data.summary.unassigned} currently unassigned`],
    ['Median first response', formatDuration(data.summary.medianResponseMinutes), 'First operational update'],
    ['SLA compliance', data.summary.slaCompliance === null ? 'Not enough data' : `${data.summary.slaCompliance}%`, 'Completed cohort'],
    ['Resolved', data.summary.resolved, 'Completed in period'],
    ['Current backlog', data.summary.backlog, 'All open work orders']
  ];
  kpis.replaceChildren(...figures.map(([label, value, detail]) => {
    const card = element('article', 'analytics-kpi');
    card.append(element('span', '', label), element('strong', '', String(value)), element('small', '', detail));
    return card;
  }));
  renderVolumeChart(data.daily);

  const breached = data.priorities.reduce((sum, item) => sum + item.openBreaches, 0);
  const backlogSummary = document.querySelector('#backlog-summary');
  backlogSummary.replaceChildren();
  const backlogFigures = element('div', 'backlog-figures');
  [['Open', data.summary.backlog], ['Unassigned', data.summary.unassigned], ['Past target', breached]].forEach(([label, value]) => {
    const item = element('div');
    item.append(element('strong', value && label === 'Past target' ? 'backlog-risk' : '', String(value)), element('span', '', label));
    backlogFigures.append(item);
  });
  const note = element('p', 'backlog-note', breached
    ? `${breached} work order${breached === 1 ? ' is' : 's are'} beyond the configured priority target.`
    : 'No open work orders are currently beyond their priority target.');
  backlogSummary.append(backlogFigures, note);

  const slaBody = document.querySelector('#sla-table');
  slaBody.replaceChildren(...data.priorities.map((item) => {
    const row = document.createElement('tr');
    const priority = element('td'); priority.append(priorityPill(item.priority));
    const compliance = item.compliance === null ? '—' : `${item.compliance}%`;
    const within = item.completed ? `${item.completedWithinTarget} (${compliance})` : '—';
    const breaches = element('td', item.openBreaches ? 'table-risk' : '', String(item.openBreaches));
    row.append(priority, element('td', '', formatDuration(item.targetMinutes)), element('td', '', String(item.received)), element('td', '', String(item.completed)), element('td', '', within), breaches);
    return row;
  }));
  renderBreakdown(document.querySelector('#category-breakdown'), data.categories.map((item) => [item.category, item.count]));
  const crewBody = document.querySelector('#crew-workload-table');
  crewBody.replaceChildren(...data.crewWorkload.map((crew) => {
    const row = document.createElement('tr');
    row.append(element('td', '', crew.name), element('td', '', STATUS_LABELS[crew.status] || crew.status.replaceAll('_', ' ')), element('td', crew.active >= 4 ? 'table-risk' : '', String(crew.active)), element('td', '', String(crew.resolved)));
    return row;
  }));
}

async function loadAnalytics() {
  state.analytics = null;
  renderAnalytics();
  try {
    state.analytics = await getOperationsAnalytics(state.analyticsDays);
    renderAnalytics();
  } catch (error) {
    document.querySelector('#analytics-kpis').replaceChildren(element('div', 'analytics-error', error.message));
  }
}

function renderArchive() {
  const workOrders = state.workOrders
    .filter((item) => ['resolved', 'closed'].includes(item.status))
    .sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
  const workOrderBody = document.querySelector('#archive-work-orders');
  workOrderBody.replaceChildren(...workOrders.map((item) => {
    const row = document.createElement('tr');
    const reference = element('td'); reference.append(element('strong', 'table-reference', item.reference), statusPill(item.status));
    row.append(reference, element('td', '', item.category), element('td', 'table-address', item.address), element('td', '', crewName(item.assignedCrewId)), element('td', 'table-time', formatOperationalDate(item.updatedAt)));
    row.tabIndex = 0;
    row.addEventListener('click', () => openWorkOrderDialog(item));
    row.addEventListener('keydown', (event) => { if (event.key === 'Enter') openWorkOrderDialog(item); });
    return row;
  }));
  document.querySelector('#archive-work-order-count').textContent = `${workOrders.length} completed work order${workOrders.length === 1 ? '' : 's'}`;

  const outages = state.outages
    .filter((item) => item.status === 'resolved')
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
  document.querySelector('#archive-outage-count').textContent = `${outages.length} resolved outage${outages.length === 1 ? '' : 's'}`;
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
  updateDesk(state.workOrders, state.crews);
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
  renderMapData(state.workOrders, state.outages, state.locations);
}

function setWorkspace(snapshot) {
  state.workOrders = snapshot.workOrders || [];
  state.assets = snapshot.assets || [];
  state.outages = snapshot.outages || [];
  state.crews = snapshot.crews || [];
  state.locations = snapshot.locations || [];
  state.conversations = snapshot.conversations || [];
  state.supportThreads = snapshot.supportThreads || [];
  state.dispatchers = snapshot.dispatchers || [];
  renderAll();
  updateLocationSharingControl();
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

function showView(view) {
  state.activeView = view;
  document.querySelectorAll('.nav-item').forEach((item) => item.classList.toggle('is-active', item.dataset.view === view));
  document.querySelectorAll('.view').forEach((section) => section.classList.toggle('is-active', section.dataset.section === view));
  document.querySelector('#view-title').textContent = viewMeta[view][0];
  document.querySelector('#view-subtitle').textContent = viewMeta[view][1];
  if (view === 'desk') updateDesk(state.workOrders, state.crews);
  if (view === 'network') {
    if (!state.mapInitialized) {
      initializeOperationsMap(document.querySelector('#operations-map'), updateMapStatus);
      state.mapInitialized = true;
      renderMapData(state.workOrders, state.outages, state.locations);
    }
    resizeOperationsMap();
  }
  if (view === 'crews') {
    if (!state.crewMapInitialized) {
      initializeCrewDispatchMap(document.querySelector('#crew-dispatch-map'));
      state.crewMapInitialized = true;
    }
    renderCrews();
    resizeCrewDispatchMap();
  }
  if (view === 'messages' && !state.activeConversationId) {
    const firstId = state.activeConversationType === 'support'
      ? state.supportThreads[0]?.id
      : state.conversations[0]?.workOrder.id;
    if (firstId) selectConversation(firstId, state.activeConversationType);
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

function updateMapStatus(status, message) {
  const node = document.querySelector('#map-status');
  node.textContent = message;
  node.dataset.status = status;
}

function populateSelect(select, values, labels = {}) {
  select.append(...values.map((value) => {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = labels[value] || value;
    return option;
  }));
}

function intakeDraftKey() {
  return state.session?.user?.id ? 'aquaops.intake.' + state.session.user.id : '';
}

function clearIntakeDraft() {
  try { sessionStorage.removeItem(intakeDraftKey()); } catch { /* Storage may be unavailable. */ }
}

function saveIntakeDraft() {
  const form = document.querySelector('#work-order-form');
  const key = intakeDraftKey();
  if (!key || form.elements.id.value) return;
  const fields = Object.fromEntries(new FormData(form));
  try {
    sessionStorage.setItem(key, JSON.stringify(fields));
    document.querySelector('#intake-draft').hidden = false;
  } catch { /* The form remains usable in memory. */ }
}

function openWorkOrderDialog(item = null) {
  const form = document.querySelector('#work-order-form');
  form.reset();
  const value = item || {
    reference: createReference(), category: 'Leak', priority: 'normal', status: 'new',
    source: 'phone', location: null
  };
  form.elements.id.value = value.id || '';
  form.dataset.expectedRevision = String(item?.revision || '');
  form.elements.reference.value = value.reference;
  form.elements.address.value = value.address || '';
  form.elements.category.value = value.category;
  form.elements.priority.value = value.priority;
  form.elements.status.value = value.status;
  form.elements.assignedCrewId.value = value.assignedCrewId || '';
  form.elements.assignedDispatcherId.value = value.assignedDispatcherId || '';
  form.elements.assetId.value = value.assetId || '';
  form.elements.description.value = value.description || '';
  form.elements.reporterName.value = value.reporterName || '';
  form.elements.reporterPhone.value = value.reporterPhone || '';
  form.elements.latitude.value = value.location?.lat ?? '';
  form.elements.longitude.value = value.location?.lng ?? '';
  const draftNotice = document.querySelector('#intake-draft');
  draftNotice.hidden = true;
  if (!item && intakeDraftKey()) {
    try {
      const draft = JSON.parse(sessionStorage.getItem(intakeDraftKey()) || 'null');
      if (draft && !draft.id) {
        for (const [name, field] of Object.entries(draft)) {
          const element = form.elements.namedItem(name);
          if (element && typeof field === 'string') element.value = field;
        }
        draftNotice.hidden = false;
      }
    } catch { /* Start a fresh form when the draft is unavailable. */ }
  }
  document.querySelector('#work-order-form-title').textContent = item ? value.reference : 'New work order';
  document.querySelector('#work-order-communication').hidden = !item;
  document.querySelector('#work-order-attachments').hidden = !item;
  document.querySelector('#attachment-input').value = '';
  document.querySelector('#auto-assign').hidden = !item || ['resolved', 'closed'].includes(value.status);
  document.querySelector('#auto-route').hidden = !item || ['resolved', 'closed'].includes(value.status);
  document.querySelector('#assignment-recommendation').hidden = true;
  document.querySelector('#work-order-dialog').showModal();
  if (item) {
    loadCaseCommunication(item.id);
    loadCaseAttachments(item.id);
    loadCaseAssignmentSuggestion(item.id);
  }
}

function attachmentSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

async function loadCaseAttachments(workOrderId) {
  const container = document.querySelector('#attachment-list');
  container.replaceChildren(element('div', 'conversation-empty', 'Loading attachments…'));
  try {
    const attachments = await getWorkOrderAttachments(workOrderId);
    if (!attachments.length) {
      container.replaceChildren(element('div', 'conversation-empty', 'No evidence files attached.'));
      return;
    }
    container.replaceChildren(...attachments.map((attachment) => {
      const row = element('div', 'attachment-item');
      const details = element('div');
      details.append(
        element('strong', '', attachment.name),
        element('span', '', `${attachmentSize(attachment.size)} · ${attachment.author.displayName} · ${formatRelativeTime(attachment.createdAt)}`)
      );
      const actions = element('div', 'inline-actions');
      const openButton = element('button', 'text-button', 'Download');
      openButton.type = 'button';
      openButton.addEventListener('click', () => openWorkOrderAttachment(attachment).catch((error) => toast(error.message, 'error')));
      const deleteButton = element('button', 'text-button text-button--danger', 'Delete');
      deleteButton.type = 'button';
      deleteButton.addEventListener('click', async () => {
        if (!window.confirm(`Delete ${attachment.name}? This cannot be undone.`)) return;
        try {
          await deleteWorkOrderAttachment(attachment.id);
          await loadCaseAttachments(workOrderId);
          toast('Attachment deleted.');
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
    toast('Attachment added.');
  } catch (error) {
    toast(error.message, 'error');
  } finally {
    event.target.disabled = false;
  }
}

async function loadCaseCommunication(workOrderId) {
  const container = document.querySelector('#case-messages');
  container.replaceChildren(element('div', 'chat-placeholder', 'Loading conversation…'));
  try {
    await markWorkOrderMessagesRead(workOrderId);
    const messages = await getWorkOrderMessages(workOrderId);
    renderMessageThread(container, messages);
    document.querySelector('#case-message-count').textContent = `${messages.length} message${messages.length === 1 ? '' : 's'}`;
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
      recommendations.push(`Dispatcher: ${item.user.displayName} (${item.activeAssignments} active)`);
    }
    if (crewResult.recommended) {
      const item = crewResult.recommended;
      const distance = item.distanceKm === null ? 'location unavailable' : `${item.distanceKm} km away`;
      recommendations.push(`Crew: ${item.crew.name} (${item.activeAssignments} active, ${distance})`);
    }
    container.textContent = recommendations.length
      ? `Recommended routing · ${recommendations.join(' · ')}`
      : 'No eligible dispatcher or field crew is currently available for automatic routing.';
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
    const result = await autoAssignWorkOrder(workOrderId);
    setWorkspace(await loadWorkspaceOnce());
    form.elements.assignedCrewId.value = result.workOrder.assignedCrewId;
    form.elements.status.value = result.workOrder.status;
    const recommendation = result.recommendation;
    toast(`${recommendation.crew.name} assigned (${recommendation.activeAssignments} active, ${recommendation.distanceKm ?? 'unknown'} km).`);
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
    const result = await autoRouteWorkOrder(workOrderId);
    setWorkspace(await loadWorkspaceOnce());
    form.elements.assignedDispatcherId.value = result.workOrder.assignedDispatcherId;
    toast(`${result.recommendation.user.displayName} is now responsible for this report.`);
    await loadCaseAssignmentSuggestion(workOrderId);
  } catch (error) {
    toast(error.message, 'error');
  } finally {
    button.disabled = false;
  }
}

async function shareCurrentOperationalLocation() {
  const currentUserId = state.session?.user?.id;
  if (currentUserId && state.locations.some((item) => item.userId === currentUserId)) {
    const button = document.querySelector('#share-location');
    button.disabled = true;
    try {
      await removeOperationalLocation();
      setWorkspace(await loadWorkspaceOnce());
      toast('Operational position sharing stopped.');
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      button.disabled = false;
    }
    return;
  }
  if (!navigator.geolocation) return toast('Location services are not available on this device.', 'error');
  const button = document.querySelector('#share-location');
  button.disabled = true;
  navigator.geolocation.getCurrentPosition(async (position) => {
    try {
      await saveOperationalLocation({ lat: position.coords.latitude, lng: position.coords.longitude }, position.coords.accuracy);
      setWorkspace(await loadWorkspaceOnce());
      toast('Your operational position is now visible to authorized staff for 24 hours.');
    } catch (error) {
      toast(error.message, 'error');
    } finally {
      button.disabled = false;
    }
  }, (error) => {
    button.disabled = false;
    toast(`Location was not shared: ${error.message}`, 'error');
  }, { enableHighAccuracy: false, timeout: 12_000, maximumAge: 60_000 });
}

function dateTimeInput(value) {
  if (!value) return '';
  const date = new Date(value);
  const offset = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 16);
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
  document.querySelector('#asset-form-title').textContent = item ? `${value.code} · ${value.name}` : 'Register asset';
  document.querySelector('#asset-history').hidden = !item;
  document.querySelector('#asset-event-summary').value = '';
  document.querySelector('#asset-dialog').showModal();
  if (item) loadAssetHistory(item.id);
}

function openCrewDialog(item = null) {
  const form = document.querySelector('#crew-form');
  form.reset();
  const value = item || { status: 'available', members: 2 };
  form.elements.id.value = value.id || '';
  form.elements.name.value = value.name || '';
  form.elements.status.value = value.status;
  form.elements.lead.value = value.lead || '';
  form.elements.vehicle.value = value.vehicle || '';
  form.elements.members.value = value.members ?? 2;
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
    await saveAsset({
      ...data,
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

function openOutageDialog(item = null) {
  const form = document.querySelector('#outage-form');
  form.reset();
  const value = item || { status: 'active', impactedCustomers: 0, startAt: new Date().toISOString(), location: null };
  form.elements.id.value = value.id || '';
  form.elements.title.value = value.title || '';
  form.elements.address.value = value.address || '';
  form.elements.status.value = value.status;
  form.elements.impactedCustomers.value = value.impactedCustomers || 0;
  form.elements.startAt.value = dateTimeInput(value.startAt);
  form.elements.estimatedRestoreAt.value = dateTimeInput(value.estimatedRestoreAt);
  form.elements.reason.value = value.reason || '';
  form.elements.latitude.value = value.location?.lat ?? '';
  form.elements.longitude.value = value.location?.lng ?? '';
  document.querySelector('#outage-form-title').textContent = item ? value.title : 'New outage';
  document.querySelector('#outage-dialog').showModal();
}

async function submitWorkOrder(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const data = Object.fromEntries(new FormData(form));
  try {
    await saveWorkOrder({
      ...data,
      expectedRevision: Number(form.dataset.expectedRevision) || undefined,
      source: 'phone',
      location: data.latitude && data.longitude ? { lat: data.latitude, lng: data.longitude } : null
    }, data.id);
    if (!data.id) clearIntakeDraft();
    document.querySelector('#work-order-dialog').close();
    setWorkspace(await loadWorkspaceOnce());
    toast(data.id ? 'Work order updated.' : 'Work order created.');
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function submitOutage(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const data = Object.fromEntries(new FormData(form));
  try {
    await saveOutage({
      ...data,
      startAt: new Date(data.startAt).toISOString(),
      estimatedRestoreAt: data.estimatedRestoreAt ? new Date(data.estimatedRestoreAt).toISOString() : '',
      location: data.latitude && data.longitude ? { lat: data.latitude, lng: data.longitude } : null
    }, data.id);
    document.querySelector('#outage-dialog').close();
    setWorkspace(await loadWorkspaceOnce());
    toast(data.id ? 'Outage updated.' : 'Outage published.');
  } catch (error) {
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
    await createOrganization(Object.fromEntries(new FormData(form)));
    window.location.reload();
  } catch (error) {
    errorNode.textContent = error.message;
  } finally {
    submit.disabled = false;
  }
}

async function handleAuthAction() {
  if (state.session?.mode === 'api' && state.session?.user) {
    clearIntakeDraft();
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
  form.elements.region.value = deployment.region || '';
  form.elements.currency.value = deployment.currency || appConfig.currency;
  form.elements.latitude.value = deployment.center?.[0] ?? '';
  form.elements.longitude.value = deployment.center?.[1] ?? '';
  form.elements.zoom.value = deployment.zoom ?? 12;
  form.elements.networkUrl.value = deployment.networkUrl || '';
  form.elements.networkSourceName.value = deployment.networkSourceName || '';
  form.elements.networkSourceUrl.value = deployment.networkSourceUrl || '';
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
      region: form.elements.region.value,
      currency: form.elements.currency.value,
      center: [form.elements.latitude.value, form.elements.longitude.value],
      zoom: form.elements.zoom.value,
      networkUrl: form.elements.networkUrl.value,
      networkSourceName: form.elements.networkSourceName.value,
      networkSourceUrl: form.elements.networkSourceUrl.value
    };
    const saved = await saveWorkspaceSettings(settings);
    saveDeploymentConfig(saved);
    toast('Organization service area saved. Reloading the workspace…');
    setTimeout(() => window.location.reload(), 350);
  } catch (error) {
    toast(error.message, 'error');
    submit.disabled = false;
  }
}

async function synchronizeWorkspaceSettings() {
  if (state.session?.mode !== 'api' || !state.session?.user) return false;
  const settings = await getWorkspaceSettings();
  if (!settings) return false;
  const current = {
    profile: appConfig.city.profile,
    name: appConfig.city.name,
    region: appConfig.city.region,
    center: [...appConfig.city.center],
    zoom: appConfig.city.zoom,
    currency: appConfig.currency,
    networkUrl: appConfig.map.networkUrl,
    networkSourceName: appConfig.map.networkSourceName,
    networkSourceUrl: appConfig.map.networkSourceUrl
  };
  const incoming = {
    profile: settings.profile,
    name: settings.name,
    region: settings.region,
    center: settings.center,
    zoom: settings.zoom,
    currency: settings.currency || appConfig.currency,
    networkUrl: settings.networkUrl,
    networkSourceName: settings.networkSourceName,
    networkSourceUrl: settings.networkSourceUrl
  };
  if (JSON.stringify(current) === JSON.stringify(incoming)) return false;
  saveDeploymentConfig(incoming);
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
  document.querySelector('#new-asset').addEventListener('click', () => openAssetDialog());
  document.querySelector('#new-crew').addEventListener('click', () => openCrewDialog());
  document.querySelector('#refresh-button').addEventListener('click', refreshWorkspace);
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
  document.querySelector('#discard-intake').onclick = () => {
    clearIntakeDraft();
    document.querySelector('#work-order-dialog').close();
    openWorkOrderDialog();
  };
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
    clearIntakeDraft();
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
  document.querySelectorAll('[data-layer]').forEach((input) => input.addEventListener('change', () => {
    setMapLayerVisibility(input.dataset.layer, input.checked, updateMapStatus);
  }));
  document.querySelector('#share-location').addEventListener('click', shareCurrentOperationalLocation);
  document.querySelector('#settings-share-location').addEventListener('click', shareCurrentOperationalLocation);
  document.querySelector('#connect-button').addEventListener('click', handleAuthAction);
  document.querySelector('#auth-action').addEventListener('click', handleAuthAction);
  document.querySelector('#profile-button').addEventListener('click', () => showView('settings'));
  document.querySelector('#analytics-period').addEventListener('change', (event) => {
    state.analyticsDays = Number(event.target.value);
    loadAnalytics();
  });
  document.querySelector('#reset-demo-button').addEventListener('click', () => {
    resetDemoData();
    toast('Demo data restored.');
  });
}

function configureStaticContent() {
  const cityLabel = appConfig.city.region ? `${appConfig.city.name}, ${appConfig.city.region}` : appConfig.city.name;
  document.querySelector('#city-label').textContent = cityLabel;
  const sourceLink = document.querySelector('#network-source');
  sourceLink.hidden = !appConfig.map.networkSourceUrl;
  if (appConfig.map.networkSourceUrl) sourceLink.href = appConfig.map.networkSourceUrl;
  sourceLink.textContent = `${appConfig.map.networkSourceName} source ↗`;
  document.querySelector('#gis-source-name').textContent = appConfig.map.networkSourceName;
  document.querySelector('#gis-source-description').textContent = appConfig.map.networkUrl
    ? 'The configured ArcGIS layer is loaded by map bounds. Replace it with another FeatureServer layer at any time.'
    : 'No public pipe layer is required. The basemap, work orders, and outages still work; connect an approved ArcGIS layer when one is available.';
  const gisLink = document.querySelector('#gis-source-link');
  gisLink.hidden = !appConfig.map.networkSourceUrl;
  if (appConfig.map.networkSourceUrl) gisLink.href = appConfig.map.networkSourceUrl;
  const networkToggle = document.querySelector('[data-layer="network"]');
  networkToggle.disabled = !appConfig.map.networkUrl;
  networkToggle.checked = Boolean(appConfig.map.networkUrl);
  fillDeploymentForm({
    profile: appConfig.city.profile,
    name: appConfig.city.name,
    region: appConfig.city.region,
    center: appConfig.city.center,
    zoom: appConfig.city.zoom,
    currency: appConfig.currency,
    networkUrl: appConfig.map.networkUrl,
    networkSourceName: appConfig.map.networkSourceName,
    networkSourceUrl: appConfig.map.networkSourceUrl
  });
  document.querySelector('#hero-time').textContent = new Intl.DateTimeFormat('en', { weekday: 'long', month: 'long', day: 'numeric' }).format(new Date());

  populateSelect(document.querySelector('#work-order-status'), WORK_ORDER_STATUSES, STATUS_LABELS);
  populateSelect(document.querySelector('#work-order-priority'), PRIORITIES, PRIORITY_LABELS);
  populateSelect(document.querySelector('#work-order-form [name="category"]'), WORK_ORDER_CATEGORIES);
  populateSelect(document.querySelector('#work-order-form [name="priority"]'), PRIORITIES, PRIORITY_LABELS);
  populateSelect(document.querySelector('#work-order-form [name="status"]'), WORK_ORDER_STATUSES, STATUS_LABELS);
  populateSelect(document.querySelector('#asset-type'), ASSET_TYPES, ASSET_TYPE_LABELS);
  populateSelect(document.querySelector('#asset-condition'), ASSET_CONDITIONS);
  populateSelect(document.querySelector('#asset-form [name="type"]'), ASSET_TYPES, ASSET_TYPE_LABELS);
  populateSelect(document.querySelector('#asset-form [name="condition"]'), ASSET_CONDITIONS);
  populateSelect(document.querySelector('#asset-form [name="status"]'), ASSET_STATUSES, ASSET_STATUS_LABELS);
}

function updateLocationSharingControl() {
  const connected = state.session?.mode === 'api' && Boolean(state.session?.user);
  const sharing = connected && state.locations.some((item) => item.userId === state.session.user.id);
  ['#share-location', '#settings-share-location'].forEach((selector) => {
    const button = document.querySelector(selector);
    if (!button) return;
    button.disabled = !connected;
    button.textContent = sharing ? 'Stop sharing position' : 'Share my position';
    button.title = connected
      ? (sharing ? 'Remove this position immediately' : 'Share this operational position with authorized staff')
      : 'Sign in to the shared workspace to publish a position';
  });
}

function applySession(session) {
  state.session = session;
  const connected = session.mode === 'api' && Boolean(session.user);
  document.querySelectorAll('[data-address-picker]').forEach(panel => { panel.hidden = !connected; });
  const requiresSignIn = session.mode === 'api' && !session.user;
  document.querySelector('.app-shell').hidden = requiresSignIn;
  document.querySelector('#auth-gate').hidden = !requiresSignIn;
  const name = session.profile?.displayName || 'Dispatcher';
  const initials = name.split(' ').map((part) => part[0]).join('').slice(0, 2).toUpperCase();
  document.querySelector('#profile-name').textContent = name;
  document.querySelector('#profile-avatar').textContent = initials;
  document.querySelector('#profile-role').textContent = session.profile?.role || 'dispatcher';
  document.querySelector('#connection-label').textContent = connected ? 'API connected' : 'Demo workspace';
  document.querySelector('#connection-detail').textContent = session.organization?.name || (connected ? appConfig.apiUrl : 'Stored on this device');
  document.querySelector('#storage-state').textContent = connected ? 'SQLite API connected' : 'Demo data active';
  document.querySelector('#connect-button').textContent = connected ? 'Sign out' : 'Sign in to shared workspace';
  document.querySelector('#connect-button').disabled = false;
  document.querySelector('#auth-action').textContent = connected ? 'Sign out' : 'Sign in';
  document.querySelector('#profile-button').title = 'Open preferences';
  document.querySelector('#settings-account-name').textContent = name;
  document.querySelector('#settings-account-role').textContent = session.profile?.role || 'dispatcher';
  document.querySelector('#settings-account-workspace').textContent = session.organization?.name || (connected ? appConfig.apiUrl : 'Local demo');
  document.querySelector('#workspace-context').textContent = session.organization?.name || 'Demo Water Utility';
  updateLocationSharingControl();
  loadNotificationSettings();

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
    option.textContent = `${dispatcher.displayName} · ${dispatcher.activeAssignments} active`;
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
  document.querySelector('#admin-users-card').hidden = !isAdmin;
  document.querySelector('#new-crew').hidden = !isAdmin;
  document.querySelectorAll('.crew-admin-column').forEach((cell) => { cell.hidden = !isAdmin; });
  if (isAdmin && !state.adminLoaded) loadAdminUsers();
}

async function start() {
  mountShell();
  updateDesk = mountDispatchDesk(document.querySelector('[data-section="desk"]'), {
    edit: openWorkOrderDialog, assign: dispatchWorkOrder,
    thread: id => {
      state.activeConversationId = id;
      state.activeConversationType = 'work_order';
      showView('messages');
      selectConversation(id, 'work_order');
    }
  });
  for (const id of ['work-order-form', 'outage-form', 'asset-form']) {
    attachAddressPicker(document.getElementById(id));
  }
  configureStaticContent();
  setupControls();
  await observeSession((session) => applySession(session));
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
  state.unsubscribe = subscribeWorkspace((snapshot) => {
    setWorkspace(snapshot);
    // Crews may arrive after the first API response, so refresh the assignment choices.
    if (state.session) applySession(state.session);
  }, (error) => toast(`Sync failed: ${error.message}`, 'error'));
}

start();
