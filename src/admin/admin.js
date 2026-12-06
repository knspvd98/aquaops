import './admin.css';
import {
  DEPLOYMENT_PRESETS,
  appConfig,
  deploymentFromPreset,
  saveDeploymentConfig
} from '../renderer/config.js';
import {
  NODE_TYPES,
  NODE_TYPE_LABELS,
  PIPE_CLASSES,
  PIPE_CLASS_LABELS,
  PIPE_CONDITIONS,
  PIPE_MATERIALS,
  PIPE_MATERIAL_LABELS,
  PIPE_STATUSES,
  VALVE_STATES,
  VALVE_STATE_LABELS
} from '../renderer/topology-engine.js';
import {
  autoLinkAccounts,
  changeAdminPassword,
  checkAdminSession,
  createAdminOrganization,
  createBackup,
  createUser,
  deleteNode,
  deletePipe,
  deleteZone,
  downloadBackup,
  exportTopologyFile,
  generateStarterTopology,
  getAdminToken,
  getAdminWorkspaceSettings,
  getSystemOverview,
  getTopology,
  importTopology,
  listAuditLogs,
  listBackups,
  listCrews,
  listServiceAccounts,
  listUsers,
  purgeExpiredSessions,
  renameOrganization,
  resetUserPassword,
  revokeUserSessions,
  runIntegrityCheck,
  saveAdminWorkspaceSettings,
  saveCrew,
  saveNode,
  savePipe,
  saveServiceAccount,
  saveZone,
  setUserStatus,
  signInAdmin,
  signOutAdmin
} from './admin-api.js';
import {
  fitAdminMapToTopology,
  initAdminTopologyMap,
  renderAdminTopologyMap,
  resizeAdminMap,
  setAdminMapMode
} from './admin-map.js';

const state = {
  session: null,
  activeView: 'system',
  overview: null,
  backups: [],
  topology: { zones: [], nodes: [], pipes: [], summary: {}, validation: { valid: true, issues: [] } },
  users: [],
  crews: [],
  accounts: { items: [], total: 0, page: 1 },
  auditLogs: [],
  gisMapReady: false,
  gisMode: 'select',
  gisTab: 'editor',
  selectedFeature: null
};

const VIEW_META = {
  system: ['Infrastructure & Database', 'SQLite health, storage metrics, backups, and maintenance'],
  deployment: ['City Onboarding & Settings', 'Territory presets, basemap tiles, regional standards, and .env generator'],
  topology: ['GIS Topology Studio', 'Visual editor, GeoJSON / EPANET / CSV import, validation, and export'],
  users: ['Users & Access Control', 'Provision dispatchers, supervisors, crews, and administrators'],
  resources: ['Crews & Service Accounts', 'Manage field teams and link customer accounts to service taps'],
  audit: ['Governance & Audit Log', 'Organization-wide security, GIS, and operational change trail']
};

const IMPORT_HINTS = {
  geojson: 'FeatureCollection with Point (nodes: type, code, name, elevation_m, valve_state), LineString (pipes: code, diameter_mm, material, installed_year), and Polygon (pressure zones). English & Russian GIS attribute names are auto-detected.',
  epanet: 'Standard EPANET 2.2 .inp text containing [JUNCTIONS], [RESERVOIRS], [TANKS], [PIPES], [VALVES], [PUMPS], and [COORDINATES]. Supports WGS84 or local meter coordinates.',
  csv_nodes: 'Columns: code, type, name, latitude, longitude, elevation_m, depth_m, valve_state, address (comma or semicolon delimited).',
  csv_pipes: 'Columns: code, name, start_node_code, end_node_code, diameter_mm, material, pipe_class, installed_year, condition, break_count.',
  csv_accounts: 'Columns: account_number, customer_name, service_address, customer_type, status, phone, email, meter_serial, meter_reading, balance, latitude, longitude, service_node_code.'
};

function el(tag, className = '', text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function toast(message, type = 'success') {
  const node = document.querySelector('#admin-toast');
  if (!node) return;
  node.textContent = message;
  node.className = `toast is-visible${type === 'error' ? ' toast--error' : ''}`;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => node.classList.remove('is-visible'), 3600);
}

function formatBytes(bytes) {
  const value = Number(bytes || 0);
  if (!value) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const idx = Math.min(units.length - 1, Math.floor(Math.log(value) / Math.log(1024)));
  return `${(value / 1024 ** idx).toFixed(idx ? 1 : 0)} ${units[idx]}`;
}

function formatUptime(seconds) {
  const total = Math.max(0, Number(seconds || 0));
  const hours = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  if (hours) return `${hours}h ${mins}m`;
  return `${mins}m ${total % 60}s`;
}

function populateSelect(select, values, labels = {}, includeBlank = '') {
  select.replaceChildren();
  if (includeBlank) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = includeBlank;
    select.append(opt);
  }
  values.forEach((value) => {
    const opt = document.createElement('option');
    opt.value = value;
    opt.textContent = labels[value] || value;
    select.append(opt);
  });
}

function openDispatcherWorkspace() {
  if (window.desktop?.openDispatcherWorkspace) {
    window.desktop.openDispatcherWorkspace();
    return;
  }
  window.open('./index.html', 'aquaops-dispatcher');
}

function mountShell() {
  document.body.classList.add('admin-portal');
  const presetOptions = Object.entries(DEPLOYMENT_PRESETS)
    .map(([key, preset]) => `<option value="${key}">${preset.name}${preset.region ? ` · ${preset.region}` : ''}</option>`)
    .join('');

  document.querySelector('#admin-app').innerHTML = `
    <div class="app-shell" id="admin-shell">
      <aside class="sidebar">
        <div class="brand">
          <span class="brand__mark" aria-hidden="true"><i></i><i></i></span>
          <div><strong>AquaOps</strong><small>Admin &amp; GIS Console</small></div>
        </div>
        <nav class="navigation" aria-label="Administration navigation">
          <span class="nav-group">Platform &amp; Data</span>
          <button class="nav-item is-active" data-view="system"><span class="nav-icon" aria-hidden="true">▣</span>Infrastructure &amp; DB</button>
          <button class="nav-item" data-view="deployment"><span class="nav-icon" aria-hidden="true">◎</span>City &amp; Deployment</button>
          <span class="nav-group">Engineering GIS</span>
          <button class="nav-item" data-view="topology"><span class="nav-icon" aria-hidden="true">⌖</span>Topology Studio</button>
          <span class="nav-group">Organization</span>
          <button class="nav-item" data-view="users"><span class="nav-icon" aria-hidden="true">◈</span>Users &amp; Access</button>
          <button class="nav-item" data-view="resources"><span class="nav-icon" aria-hidden="true">≡</span>Crews &amp; Accounts</button>
          <button class="nav-item" data-view="audit"><span class="nav-icon" aria-hidden="true">◷</span>Audit Log</button>
        </nav>
        <div class="sidebar__footer">
          <button class="dispatcher-switch-btn" id="open-dispatcher-btn" type="button">← Dispatcher Workspace</button>
          <div class="sync-card"><i></i><div><strong id="admin-conn-label">Admin Sandbox</strong><small id="admin-conn-detail">Local preview</small></div></div>
        </div>
      </aside>

      <div class="workspace">
        <header class="topbar">
          <div class="topbar__context">
            <span class="admin-badge-pill">Administrator Console</span>
            <div><h1 id="admin-view-title">Infrastructure &amp; Database</h1><p id="admin-view-subtitle">SQLite health, storage metrics, backups, and maintenance</p></div>
          </div>
          <div class="topbar__actions">
            <span class="city-chip"><span id="admin-city-label"></span></span>
            <button class="button button--ghost" id="admin-refresh-btn" type="button">Refresh</button>
            <button class="button button--secondary" id="admin-auth-btn" type="button">Sign in as Admin</button>
          </div>
        </header>

        <main class="content">
          <div class="admin-sandbox-banner" id="admin-sandbox-banner" hidden>
            <span><strong>Sandbox mode:</strong> You can test GIS Topology Studio, GeoJSON/EPANET/CSV imports, and city presets locally. Sign in with an administrator account to manage the live SQLite database and staff.</span>
            <button class="button button--secondary" id="banner-signin-btn" type="button">Sign in</button>
          </div>

          <!-- 1. Infrastructure & Database -->
          <section class="view is-active" data-section="system">
            <div class="admin-kpi-grid" id="system-kpis"></div>
            <div class="admin-two-col">
              <div>
                <article class="panel admin-panel">
                  <div class="admin-panel__header">
                    <div><h3>Organization data footprint</h3><p>Live tenant-scoped record counts across AquaOps tables.</p></div>
                    <span class="code-chip" id="org-slug-chip">slug</span>
                  </div>
                  <div class="count-pills" id="system-counts"></div>
                </article>
                <article class="panel admin-panel">
                  <div class="admin-panel__header">
                    <div><h3>Online SQLite backups</h3><p>Consistent live backups created with SQLite online backup API.</p></div>
                    <button class="button button--primary" id="create-backup-btn" type="button">Create backup now</button>
                  </div>
                  <div class="table-scroll">
                    <table><thead><tr><th>Backup file</th><th>Size</th><th>Created</th><th>Action</th></tr></thead><tbody id="backups-table"></tbody></table>
                  </div>
                </article>
              </div>
              <div>
                <article class="panel admin-panel">
                  <div class="admin-panel__header">
                    <div><h3>Database maintenance</h3><p>Integrity verification and session hygiene.</p></div>
                  </div>
                  <div class="inline-actions" style="margin-bottom:10px">
                    <button class="button button--secondary" id="integrity-check-btn" type="button">Run PRAGMA quick_check</button>
                    <button class="button button--ghost" id="purge-sessions-btn" type="button">Purge expired sessions</button>
                  </div>
                  <p class="topo-muted" id="maintenance-result">No maintenance command run in this session.</p>
                </article>
                <article class="panel admin-panel">
                  <div class="admin-panel__header">
                    <div><h3>Topology readiness</h3><p>Automated diagnostics across pipes, valves, elevations, and customer links.</p></div>
                  </div>
                  <div class="validation-list" id="system-validation-list"></div>
                </article>
              </div>
            </div>
          </section>

          <!-- 2. City Onboarding & Deployment -->
          <section class="view" data-section="deployment">
            <div class="admin-two-col">
              <article class="panel admin-panel">
                <div class="admin-panel__header">
                  <div><h3>Territory, map &amp; regional settings</h3><p>Configure any city worldwide once; all dispatcher workstations synchronize automatically.</p></div>
                </div>
                <form id="admin-deployment-form" class="compact-form">
                  <label><span>City starter preset</span><select name="profile">${presetOptions}</select></label>
                  <label><span>Organization name</span><input name="organizationName" maxlength="120" /></label>
                  <label><span>City / service area</span><input name="name" required maxlength="80" /></label>
                  <label><span>Region / country</span><input name="region" maxlength="120" /></label>
                  <label><span>Timezone (IANA)</span><input name="timezone" maxlength="60" placeholder="UTC" /></label>
                  <label><span>Currency (ISO)</span><input name="currency" required minlength="3" maxlength="3" placeholder="USD" /></label>
                  <label><span>Center latitude</span><input name="latitude" type="number" step="any" min="-90" max="90" required /></label>
                  <label><span>Center longitude</span><input name="longitude" type="number" step="any" min="-180" max="180" required /></label>
                  <label><span>Default zoom</span><input name="zoom" type="number" min="2" max="20" required /></label>
                  <label><span>Default language</span><select name="defaultLanguage"><option value="en">English (en)</option><option value="ru">Русский (ru)</option></select></label>
                  <label><span>Measurement system</span><select name="measurementSystem"><option value="metric">Metric (mm / bar / m)</option><option value="imperial">Imperial (in / psi / ft)</option></select></label>
                  <label><span>Address format</span><select name="addressFormat"><option value="international">International</option><option value="street_first">Street first (ul. Lenina, 105)</option><option value="number_first">Number first (105 Main St)</option></select></label>
                  <label class="field--wide"><span>Custom map tile URL (optional, defaults to OpenStreetMap)</span><input name="tileUrl" type="url" placeholder="https://tile.openstreetmap.org/{z}/{x}/{y}.png" /></label>
                  <label class="field--wide"><span>Optional external GIS FeatureServer reference overlay</span><input name="networkUrl" type="url" placeholder="https://…/FeatureServer/0" /></label>
                  <label><span>External source label</span><input name="networkSourceName" maxlength="120" /></label>
                  <label><span>External source docs URL</span><input name="networkSourceUrl" type="url" placeholder="https://…" /></label>
                  <div class="field--wide inline-actions" style="justify-content:space-between;margin-top:6px">
                    <span class="topo-muted">Settings persist to the server database and workstation runtime.</span>
                    <button class="button button--primary" type="submit">Save city configuration</button>
                  </div>
                </form>
              </article>

              <article class="panel admin-panel">
                <div class="admin-panel__header">
                  <div><h3>City deployment kit (.env)</h3><p>Copy this generated configuration to stand up AquaOps for this city on any Linux/Docker host.</p></div>
                  <button class="button button--secondary" id="copy-env-btn" type="button">Copy .env</button>
                </div>
                <pre class="env-preview" id="env-preview"></pre>
                <div style="margin-top:12px">
                  <h4 style="margin:0 0 6px;font-size:12px">Quick onboarding checklist for a new city</h4>
                  <ol style="margin:0;padding-left:18px;color:var(--muted-strong);font-size:11px;line-height:1.7">
                    <li>Select a city preset or enter custom coordinates, timezone, and currency, then save.</li>
                    <li>Open <strong>Topology Studio</strong> to import GeoJSON (QGIS/AutoCAD), EPANET <code>.inp</code>, CSV, or draw mains &amp; valves.</li>
                    <li>Import customer service accounts (CSV) and click <strong>Auto-link accounts</strong>.</li>
                    <li>Create Dispatcher, Supervisor, and Field Crew logins under <strong>Users &amp; Access</strong>.</li>
                    <li>Schedule daily online backups from <strong>Infrastructure &amp; DB</strong> or via cron <code>npm run database:backup</code>.</li>
                  </ol>
                </div>
              </article>
            </div>
          </section>

          <!-- 3. GIS Topology Studio -->
          <section class="view" data-section="topology">
            <div class="gis-studio-layout">
              <div class="gis-map-card">
                <div class="gis-mode-bar">
                  <div class="gis-mode-group" role="group" aria-label="Editor tools">
                    <button class="gis-mode-btn is-active" data-gis-mode="select" type="button">Select / Edit</button>
                    <button class="gis-mode-btn" data-gis-mode="add_node" type="button">+ Place Node</button>
                    <button class="gis-mode-btn" data-gis-mode="connect_pipe" type="button">+ Connect Pipe (2 nodes)</button>
                  </div>
                  <div class="gis-mode-group">
                    <button class="gis-mode-btn" id="gis-fit-btn" type="button">Fit bounds</button>
                    <button class="gis-mode-btn" id="gis-starter-btn" type="button">Generate starter network</button>
                    <button class="gis-mode-btn" id="gis-autolink-btn" type="button">Auto-link accounts</button>
                  </div>
                </div>
                <div class="gis-map-canvas" id="admin-gis-map"></div>
                <div class="gis-map-footer">
                  <span id="gis-map-hint">Select mode: click any node or pipe to inspect and edit its attributes.</span>
                  <div class="inline-actions">
                    <button class="text-button" id="gis-export-geojson" type="button">Export GeoJSON</button>
                    <button class="text-button" id="gis-export-epanet" type="button">Export EPANET .inp</button>
                  </div>
                </div>
              </div>

              <div class="gis-side-stack">
                <article class="panel" style="overflow:hidden">
                  <div class="gis-tabs" role="tablist">
                    <button class="gis-tab is-active" data-gis-tab="editor" type="button">Node / Pipe</button>
                    <button class="gis-tab" data-gis-tab="import" type="button">Import</button>
                    <button class="gis-tab" data-gis-tab="zones" type="button">Zones &amp; QA</button>
                  </div>

                  <!-- Tab 1: Visual Editor -->
                  <div class="gis-tab-body" data-gis-pane="editor">
                    <div id="gis-editor-node-wrap">
                      <div class="admin-panel__header" style="margin-bottom:8px">
                        <div><h3 id="node-form-heading">Add / Edit Node</h3><p>Click the map in “+ Place Node” mode to fill coordinates.</p></div>
                        <button class="text-button text-button--danger" id="delete-node-btn" type="button" hidden>Delete</button>
                      </div>
                      <form id="gis-node-form" class="compact-form">
                        <input type="hidden" name="id" />
                        <label><span>Code</span><input name="code" required placeholder="VL-401" /></label>
                        <label><span>Type</span><select name="type"></select></label>
                        <label class="field--wide"><span>Name</span><input name="name" required placeholder="Main St Isolation Valve" /></label>
                        <label><span>Latitude</span><input name="latitude" type="number" step="any" required /></label>
                        <label><span>Longitude</span><input name="longitude" type="number" step="any" required /></label>
                        <label><span>Elevation (m)</span><input name="elevationM" type="number" step="0.1" placeholder="210.5" /></label>
                        <label><span>Depth (m)</span><input name="depthM" type="number" step="0.1" placeholder="1.8" /></label>
                        <label><span>Valve state</span><select name="valveState"></select></label>
                        <label><span>Pressure zone</span><select name="pressureZoneId"></select></label>
                        <label class="field--wide"><span>Address</span><input name="address" placeholder="Intersection or street" /></label>
                        <div class="field--wide inline-actions" style="justify-content:flex-end;margin-top:4px">
                          <button class="button button--ghost" id="reset-node-form" type="button">New node</button>
                          <button class="button button--primary" type="submit">Save node</button>
                        </div>
                      </form>
                    </div>

                    <hr style="border:0;border-top:1px solid var(--border);margin:14px 0" />

                    <div id="gis-editor-pipe-wrap">
                      <div class="admin-panel__header" style="margin-bottom:8px">
                        <div><h3 id="pipe-form-heading">Add / Edit Pipe</h3><p>Use “+ Connect Pipe” and click 2 nodes on the map, or pick below.</p></div>
                        <button class="text-button text-button--danger" id="delete-pipe-btn" type="button" hidden>Delete</button>
                      </div>
                      <form id="gis-pipe-form" class="compact-form">
                        <input type="hidden" name="id" />
                        <label><span>Pipe code</span><input name="code" required placeholder="P-4010" /></label>
                        <label><span>Diameter (mm)</span><input name="diameterMm" type="number" min="10" max="5000" value="200" required /></label>
                        <label class="field--wide"><span>Name / street</span><input name="name" placeholder="Distribution Main" /></label>
                        <label><span>Start node</span><select name="startNodeId" required></select></label>
                        <label><span>End node</span><select name="endNodeId" required></select></label>
                        <label><span>Material</span><select name="material"></select></label>
                        <label><span>Pipe class</span><select name="pipeClass"></select></label>
                        <label><span>Installed year</span><input name="installedYear" type="number" min="1880" max="2100" placeholder="1992" /></label>
                        <label><span>Condition</span><select name="condition"></select></label>
                        <label><span>Status</span><select name="status"></select></label>
                        <label><span>Recorded breaks</span><input name="breakCount" type="number" min="0" value="0" /></label>
                        <label class="field--wide"><span>Pressure zone</span><select name="pressureZoneId"></select></label>
                        <div class="field--wide inline-actions" style="justify-content:flex-end;margin-top:4px">
                          <button class="button button--ghost" id="reset-pipe-form" type="button">New pipe</button>
                          <button class="button button--primary" type="submit">Save pipe</button>
                        </div>
                      </form>
                    </div>
                  </div>

                  <!-- Tab 2: Multi-Format Importer -->
                  <div class="gis-tab-body" data-gis-pane="import" hidden>
                    <form id="gis-import-form" class="compact-form">
                      <label class="field--wide"><span>Import format</span>
                        <select name="format" id="gis-import-format">
                          <option value="geojson">GeoJSON (QGIS / ArcGIS / CAD / PostGIS)</option>
                          <option value="epanet">EPANET 2.2 Hydraulic Model (.inp)</option>
                          <option value="csv_nodes">CSV · Network Nodes (valves, hydrants, taps)</option>
                          <option value="csv_pipes">CSV · Pipes (by start/end node codes)</option>
                          <option value="csv_accounts">CSV · Customer Service Accounts</option>
                        </select>
                      </label>
                      <p class="field--wide topo-muted" id="gis-import-hint"></p>
                      <label class="field--wide"><span>Upload file</span><input id="gis-import-file" type="file" accept=".geojson,.json,.inp,.csv,.txt" /></label>
                      <label class="field--wide"><span>Or paste file contents</span><textarea name="data" id="gis-import-text" rows="7" placeholder="Paste GeoJSON, EPANET .inp, or CSV text here..."></textarea></label>
                      <label><span>Snap tolerance (m)</span><input name="snapToleranceMeters" type="number" min="1" max="200" value="15" /></label>
                      <label style="display:flex;align-items:center;gap:6px;align-self:end;padding-bottom:6px"><input name="replaceExisting" type="checkbox" style="width:15px;height:15px" /><span>Replace existing topology</span></label>
                      <div class="field--wide inline-actions" style="justify-content:flex-end;margin-top:4px">
                        <button class="button button--primary" type="submit">Run import</button>
                      </div>
                    </form>
                    <div id="gis-import-result" class="validation-list"></div>
                  </div>

                  <!-- Tab 3: Pressure Zones & Validation -->
                  <div class="gis-tab-body" data-gis-pane="zones" hidden>
                    <h3 style="margin:0 0 6px;font-size:13px">Pressure Zones &amp; DMAs</h3>
                    <form id="gis-zone-form" class="compact-form">
                      <label><span>Code</span><input name="code" required placeholder="DMA-04" /></label>
                      <label><span>Type</span><select name="zoneType"><option value="pressure_zone">Pressure zone</option><option value="dma">DMA (metered)</option></select></label>
                      <label class="field--wide"><span>Zone name</span><input name="name" required placeholder="South District DMA" /></label>
                      <label><span>Nominal bar</span><input name="nominalPressureBar" type="number" step="0.1" value="4.0" /></label>
                      <label><span>Source head (m)</span><input name="sourceHeadM" type="number" step="0.5" placeholder="255" /></label>
                      <label><span>Color</span><input name="color" type="color" value="#087e72" style="height:31px;padding:2px" /></label>
                      <div style="display:flex;align-items:end;justify-content:flex-end"><button class="button button--secondary" type="submit">Add zone</button></div>
                    </form>
                    <div class="zone-list" id="gis-zone-list"></div>

                    <hr style="border:0;border-top:1px solid var(--border);margin:14px 0" />
                    <h3 style="margin:0 0 6px;font-size:13px">Topology quality checks</h3>
                    <div class="validation-list" id="gis-validation-list"></div>
                  </div>
                </article>
              </div>
            </div>
          </section>

          <!-- 4. Users & Access Control -->
          <section class="view" data-section="users">
            <article class="panel admin-panel">
              <div class="admin-panel__header">
                <div><h3>Staff accounts &amp; role access</h3><p>Provision dispatchers, supervisors, field crews, and administrators. Temporary passwords expire after first sign-in.</p></div>
                <button class="button button--primary" id="new-user-btn" type="button">New staff account</button>
              </div>
              <div class="table-scroll">
                <table><thead><tr><th>User</th><th>Role</th><th>Crew</th><th>Status</th><th>Sessions</th><th>Actions</th></tr></thead><tbody id="admin-users-tbody"></tbody></table>
              </div>
            </article>
          </section>

          <!-- 5. Field Crews & Service Accounts -->
          <section class="view" data-section="resources">
            <div class="admin-two-col">
              <article class="panel admin-panel">
                <div class="admin-panel__header">
                  <div><h3>Field crews</h3><p>Manage response teams dispatched by operations staff.</p></div>
                  <button class="button button--primary" id="new-crew-btn" type="button">Add crew</button>
                </div>
                <div class="table-scroll">
                  <table><thead><tr><th>Crew</th><th>Lead / Vehicle</th><th>Status</th><th>Members</th><th>Action</th></tr></thead><tbody id="admin-crews-tbody"></tbody></table>
                </div>
              </article>

              <article class="panel admin-panel">
                <div class="admin-panel__header">
                  <div><h3>Customer service accounts</h3><p>Link billing accounts to water service taps for exact outage impact &amp; targeted alerts.</p></div>
                  <div class="inline-actions">
                    <button class="button button--ghost" id="accounts-autolink-btn" type="button">Auto-link taps</button>
                    <button class="button button--primary" id="new-account-btn" type="button">Add account</button>
                  </div>
                </div>
                <div class="toolbar" style="margin-bottom:10px;grid-template-columns:1fr">
                  <label class="search"><span>⌕</span><input id="admin-account-search" type="search" placeholder="Search account #, name, address, meter..." /></label>
                </div>
                <div class="table-scroll">
                  <table><thead><tr><th>Account</th><th>Customer &amp; Address</th><th>Status</th><th>Linked tap</th><th>Action</th></tr></thead><tbody id="admin-accounts-tbody"></tbody></table>
                </div>
              </article>
            </div>
          </section>

          <!-- 6. Audit Log -->
          <section class="view" data-section="audit">
            <article class="panel admin-panel">
              <div class="admin-panel__header">
                <div><h3>System &amp; operational audit trail</h3><p>Immutable event log for compliance, GIS edits, backups, and access changes.</p></div>
                <label class="filter"><span>Entity</span><select id="audit-entity-filter">
                  <option value="all">All entities</option>
                  <option value="network_topology">Topology imports</option>
                  <option value="network_node">Network nodes</option>
                  <option value="network_pipe">Network pipes</option>
                  <option value="pressure_zone">Pressure zones</option>
                  <option value="system">System &amp; backups</option>
                  <option value="user">Users</option>
                  <option value="crew">Field crews</option>
                  <option value="service_account">Service accounts</option>
                  <option value="work_order">Work orders</option>
                  <option value="outage">Outages</option>
                  <option value="workspace">Workspace settings</option>
                </select></label>
              </div>
              <div class="table-scroll">
                <table><thead><tr><th>Time</th><th>Actor</th><th>Entity</th><th>Action</th><th>Details</th></tr></thead><tbody id="audit-logs-tbody"></tbody></table>
              </div>
            </article>
          </section>
        </main>
      </div>
    </div>

    <!-- Admin Login Gate (shown when demoMode=false and signed out) -->
    <section class="auth-gate" id="admin-auth-gate" hidden>
      <div class="auth-gate__brand"><span class="brand__mark" aria-hidden="true"><i></i><i></i></span><strong>AquaOps · Admin &amp; GIS Console</strong></div>
      <form class="auth-card" id="admin-gate-login-form">
        <div><span class="auth-card__label">Administrator access only</span><h1>Sign in to Admin Console</h1><p>Infrastructure, database backups, GIS topology, and user provisioning require an administrator account.</p></div>
        <label class="field"><span>Admin Email</span><input name="email" type="email" autocomplete="username" required /></label>
        <label class="field"><span>Password</span><input name="password" type="password" autocomplete="current-password" required minlength="12" /></label>
        <p class="form-error" id="admin-gate-error" role="alert"></p>
        <button type="submit" class="button button--primary">Sign in as Administrator</button>
        <div class="auth-card__divider"><span>Deploying for a new city?</span></div>
        <button type="button" class="button button--ghost" id="gate-onboard-org">Create new city organization</button>
      </form>
      <small>Dispatchers should use the separate Dispatcher Operations Workspace.</small>
    </section>

    <!-- Modals -->
    <dialog class="modal modal--compact" id="admin-login-dialog">
      <form method="dialog" id="admin-modal-login-form">
        <header><div><span class="eyebrow">Administrator authentication</span><h2>Connect to AquaOps API</h2></div><button type="button" class="icon-button" data-close="admin-login-dialog">×</button></header>
        <p class="login-copy">Sign in with an account holding the <strong>admin</strong> role, or onboard a new utility organization.</p>
        <div class="form-grid form-grid--single">
          <label class="field"><span>Email</span><input name="email" type="email" autocomplete="username" required /></label>
          <label class="field"><span>Password</span><input name="password" type="password" autocomplete="current-password" required minlength="12" /></label>
        </div>
        <p class="form-error" id="admin-modal-login-error" role="alert"></p>
        <footer><button type="button" class="button button--ghost" id="modal-onboard-org">New organization</button><button type="submit" class="button button--primary">Sign in</button></footer>
      </form>
    </dialog>

    <dialog class="modal modal--compact" id="admin-org-dialog">
      <form method="dialog" id="admin-org-form">
        <header><div><span class="eyebrow">New city onboarding</span><h2>Create utility organization</h2></div><button type="button" class="icon-button" data-close="admin-org-dialog">×</button></header>
        <div class="form-grid form-grid--single">
          <label class="field"><span>Utility / Organization name</span><input name="organizationName" required minlength="2" maxlength="120" placeholder="Clearwater Water Utility" /></label>
          <label class="field"><span>Workspace ID (slug)</span><input name="organizationSlug" required pattern="[a-z0-9][a-z0-9-]{2,48}" placeholder="clearwater-water" /></label>
          <label class="field"><span>Administrator name</span><input name="displayName" required minlength="2" maxlength="120" /></label>
          <label class="field"><span>Administrator email</span><input name="email" type="email" required /></label>
          <label class="field"><span>Password (min 12 chars)</span><input name="password" type="password" required minlength="12" /></label>
        </div>
        <p class="form-error" id="admin-org-error" role="alert"></p>
        <footer><button type="submit" class="button button--primary">Create organization</button></footer>
      </form>
    </dialog>

    <dialog class="modal modal--compact" id="admin-pw-dialog">
      <form method="dialog" id="admin-pw-form">
        <header><div><span class="eyebrow">Security requirement</span><h2>Change temporary password</h2></div></header>
        <div class="form-grid form-grid--single">
          <label class="field"><span>Temporary password</span><input name="currentPassword" type="password" required minlength="12" /></label>
          <label class="field"><span>New password</span><input name="newPassword" type="password" required minlength="12" /></label>
          <label class="field"><span>Confirm password</span><input name="confirmPassword" type="password" required minlength="12" /></label>
        </div>
        <p class="form-error" id="admin-pw-error" role="alert"></p>
        <footer><button type="submit" class="button button--primary">Update password</button></footer>
      </form>
    </dialog>

    <dialog class="modal modal--compact" id="admin-user-dialog">
      <form method="dialog" id="admin-user-form">
        <header><div><span class="eyebrow">Access control</span><h2>New staff account</h2></div><button type="button" class="icon-button" data-close="admin-user-dialog">×</button></header>
        <div class="form-grid form-grid--single">
          <label class="field"><span>Full name</span><input name="displayName" required minlength="2" maxlength="120" /></label>
          <label class="field"><span>Email</span><input name="email" type="email" required /></label>
          <label class="field"><span>Phone</span><input name="phone" maxlength="40" /></label>
          <label class="field"><span>Role</span><select name="role"><option value="dispatcher">Dispatcher</option><option value="supervisor">Supervisor</option><option value="crew">Field crew member</option><option value="admin">Administrator</option></select></label>
          <label class="field" id="admin-user-crew-field" hidden><span>Field crew</span><select name="crewId"></select></label>
        </div>
        <footer><button type="submit" class="button button--primary">Create &amp; generate password</button></footer>
      </form>
    </dialog>

    <dialog class="modal modal--compact" id="admin-temp-pw-dialog">
      <form method="dialog">
        <header><div><span class="eyebrow">One-time credential</span><h2>Temporary password</h2></div><button type="button" class="icon-button" data-close="admin-temp-pw-dialog">×</button></header>
        <p class="login-copy">Copy this one-time password now. The user must replace it on first login.</p>
        <code class="temporary-password" id="admin-temp-pw-value"></code>
        <footer><button type="button" class="button button--secondary" id="copy-temp-pw-btn">Copy password</button></footer>
      </form>
    </dialog>

    <dialog class="modal modal--compact" id="admin-crew-dialog">
      <form method="dialog" id="admin-crew-form">
        <input type="hidden" name="id" />
        <header><div><span class="eyebrow">Field resources</span><h2 id="admin-crew-title">Add crew</h2></div><button type="button" class="icon-button" data-close="admin-crew-dialog">×</button></header>
        <div class="form-grid form-grid--single">
          <label class="field"><span>Team name</span><input name="name" required minlength="2" maxlength="120" /></label>
          <label class="field"><span>Status</span><select name="status"><option value="available">Available</option><option value="assigned">Assigned</option><option value="en_route">En route</option><option value="on_site">On site</option><option value="offline">Offline</option></select></label>
          <label class="field"><span>Crew lead</span><input name="lead" maxlength="120" /></label>
          <label class="field"><span>Vehicle</span><input name="vehicle" maxlength="80" /></label>
          <label class="field"><span>Members</span><input name="members" type="number" min="0" max="100" value="3" /></label>
        </div>
        <footer><button type="submit" class="button button--primary">Save crew</button></footer>
      </form>
    </dialog>

    <dialog class="modal" id="admin-account-dialog">
      <form method="dialog" id="admin-account-form">
        <input type="hidden" name="id" />
        <header><div><span class="eyebrow">Customer service account</span><h2 id="admin-account-title">Add service account</h2></div><button type="button" class="icon-button" data-close="admin-account-dialog">×</button></header>
        <div class="form-grid">
          <label class="field"><span>Account number</span><input name="accountNumber" required maxlength="80" /></label>
          <label class="field"><span>Customer name</span><input name="customerName" required maxlength="160" /></label>
          <label class="field field--wide"><span>Service address</span><input name="serviceAddress" required maxlength="240" /></label>
          <label class="field"><span>Customer type</span><select name="customerType"><option value="household">Household</option><option value="business">Business</option><option value="government">Government / Civic</option></select></label>
          <label class="field"><span>Account status</span><select name="status"><option value="active">Active</option><option value="past_due">Past due</option><option value="disconnected">Disconnected</option><option value="closed">Closed</option></select></label>
          <label class="field field--wide"><span>Linked network tap node</span><select name="serviceNodeId"></select></label>
          <label class="field"><span>Phone</span><input name="phone" maxlength="40" /></label>
          <label class="field"><span>Email</span><input name="email" type="email" maxlength="160" /></label>
          <label class="field"><span>Meter serial</span><input name="meterSerial" maxlength="100" /></label>
          <label class="field"><span>Meter reading</span><input name="meterReading" type="number" step="any" min="0" /></label>
          <label class="field"><span>Latitude</span><input name="latitude" type="number" step="any" min="-90" max="90" /></label>
          <label class="field"><span>Longitude</span><input name="longitude" type="number" step="any" min="-180" max="180" /></label>
        </div>
        <footer><button type="submit" class="button button--primary">Save account</button></footer>
      </form>
    </dialog>

    <div class="toast" id="admin-toast" role="status" aria-live="polite"></div>
  `;
}

function renderValidationIssues(container, validation) {
  if (!container) return;
  const issues = validation?.issues || [];
  if (!issues.length) {
    container.replaceChildren(el('div', 'validation-item validation-item--info', 'All topology checks passed with zero warnings.'));
    return;
  }
  container.replaceChildren(...issues.map((issue) => {
    const item = el('div', `validation-item validation-item--${issue.severity || 'info'}`);
    item.append(el('strong', '', `${String(issue.severity || 'info').toUpperCase()}: `), document.createTextNode(issue.message));
    return item;
  }));
}

function renderSystemView() {
  const ov = state.overview;
  if (!ov) return;
  const kpiContainer = document.querySelector('#system-kpis');
  const kpis = [
    ['Database Engine', `${ov.storage.toUpperCase()} (${ov.journalMode})`, `Schema migration v${ov.schemaVersion}`],
    ['Storage Size', formatBytes(ov.databaseSizeBytes), `WAL journal: ${formatBytes(ov.walSizeBytes)}`],
    ['API Uptime', formatUptime(ov.uptimeSeconds), `Runtime: ${ov.nodeVersion}`],
    ['Active Sessions', String(ov.counts.activeSessions), `Plan: ${ov.organization?.plan || 'trial'} · ${ov.organization?.status || 'active'}`]
  ];
  kpiContainer.replaceChildren(...kpis.map(([label, value, sub]) => {
    const card = el('div', 'admin-kpi-card');
    card.append(el('span', '', label), el('strong', '', value), el('small', '', sub));
    return card;
  }));

  document.querySelector('#org-slug-chip').textContent = `slug: ${ov.organization?.slug || 'demo'}`;
  const counts = ov.counts || {};
  const countItems = [
    ['Staff & Residents', counts.users],
    ['Field Crews', counts.crews],
    ['Service Accounts', `${counts.linkedServiceAccounts || 0}/${counts.serviceAccounts || 0} linked`],
    ['Pressure Zones / DMAs', counts.pressureZones],
    ['Network Nodes', counts.networkNodes],
    ['Water Pipes', counts.networkPipes],
    ['Open Work Orders', `${counts.openWorkOrders}/${counts.workOrders}`],
    ['Outage Records', counts.outages],
    ['Audit Events', counts.auditEvents]
  ];
  document.querySelector('#system-counts').replaceChildren(...countItems.map(([label, value]) => {
    const pill = el('div', 'count-pill');
    pill.append(el('span', '', label), el('strong', '', String(value ?? 0)));
    return pill;
  }));

  const backupTbody = document.querySelector('#backups-table');
  if (!state.backups.length) {
    const tr = document.createElement('tr');
    const td = el('td', '', getAdminToken() ? 'No backups created yet.' : 'Sign in as Admin to create and manage server backups.');
    td.colSpan = 4;
    tr.append(td);
    backupTbody.replaceChildren(tr);
  } else {
    backupTbody.replaceChildren(...state.backups.map((b) => {
      const tr = document.createElement('tr');
      const dlBtn = el('button', 'text-button', 'Download .db');
      dlBtn.type = 'button';
      dlBtn.addEventListener('click', async () => {
        try {
          const blob = await downloadBackup(b.filename);
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = b.filename;
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 10_000);
        } catch (error) {
          toast(error.message, 'error');
        }
      });
      const actTd = document.createElement('td');
      actTd.append(dlBtn);
      tr.append(
        el('td', '', b.filename),
        el('td', '', formatBytes(b.sizeBytes)),
        el('td', '', new Date(b.createdAt).toLocaleString()),
        actTd
      );
      return tr;
    }));
  }

  renderValidationIssues(document.querySelector('#system-validation-list'), state.topology.validation);
}

function updateEnvPreview() {
  const form = document.querySelector('#admin-deployment-form');
  if (!form) return;
  const lines = [
    '# AquaOps City Deployment Configuration',
    'VITE_PRODUCT_NAME=AquaOps',
    `VITE_ORGANIZATION_NAME="${form.elements.organizationName.value || appConfig.organizationName}"`,
    `VITE_CITY_NAME="${form.elements.name.value || appConfig.city.name}"`,
    `VITE_CITY_REGION="${form.elements.region.value || ''}"`,
    `VITE_MAP_CENTER_LAT=${form.elements.latitude.value || appConfig.city.center[0]}`,
    `VITE_MAP_CENTER_LNG=${form.elements.longitude.value || appConfig.city.center[1]}`,
    `VITE_MAP_ZOOM=${form.elements.zoom.value || appConfig.city.zoom}`,
    `VITE_TIMEZONE=${form.elements.timezone.value || 'UTC'}`,
    `VITE_DEFAULT_LANGUAGE=${form.elements.defaultLanguage.value || 'en'}`,
    `VITE_CURRENCY=${(form.elements.currency.value || 'USD').toUpperCase()}`,
    `VITE_MEASUREMENT_SYSTEM=${form.elements.measurementSystem.value || 'metric'}`,
    `VITE_ADDRESS_FORMAT=${form.elements.addressFormat.value || 'international'}`,
    `VITE_MAP_TILE_URL=${form.elements.tileUrl.value || 'https://tile.openstreetmap.org/{z}/{x}/{y}.png'}`,
    `VITE_WATER_NETWORK_URL=${form.elements.networkUrl.value || ''}`,
    `VITE_WATER_NETWORK_SOURCE_NAME="${form.elements.networkSourceName.value || ''}"`,
    'VITE_ENABLE_DEMO=false',
    `AQUAOPS_DEFAULT_ORG_SLUG=${state.session?.organization?.slug || 'city-water'}`
  ];
  document.querySelector('#env-preview').textContent = lines.join('\n');
}

function fillDeploymentForm(deployment) {
  const form = document.querySelector('#admin-deployment-form');
  form.elements.profile.value = DEPLOYMENT_PRESETS[deployment.profile] ? deployment.profile : 'custom';
  form.elements.organizationName.value = state.session?.organization?.name || deployment.brandName || appConfig.organizationName;
  form.elements.name.value = deployment.name || '';
  form.elements.region.value = deployment.region || '';
  form.elements.timezone.value = deployment.timezone || appConfig.timezone || 'UTC';
  form.elements.currency.value = deployment.currency || appConfig.currency;
  form.elements.latitude.value = deployment.center?.[0] ?? '';
  form.elements.longitude.value = deployment.center?.[1] ?? '';
  form.elements.zoom.value = deployment.zoom ?? 12;
  form.elements.defaultLanguage.value = deployment.defaultLanguage || appConfig.defaultLanguage || 'en';
  form.elements.measurementSystem.value = deployment.measurementSystem || appConfig.measurementSystem || 'metric';
  form.elements.addressFormat.value = deployment.addressFormat || appConfig.addressFormat || 'international';
  form.elements.tileUrl.value = deployment.tileUrl || '';
  form.elements.networkUrl.value = deployment.networkUrl || '';
  form.elements.networkSourceName.value = deployment.networkSourceName || '';
  form.elements.networkSourceUrl.value = deployment.networkSourceUrl || '';
  updateEnvPreview();
}

function syncTopologyEditorSelects() {
  const zones = state.topology.zones || [];
  const nodes = state.topology.nodes || [];
  const zoneIds = zones.map((z) => z.id);
  const zoneLabels = Object.fromEntries(zones.map((z) => [z.id, `${z.code} · ${z.name}`]));
  const nodeIds = nodes.map((n) => n.id);
  const nodeLabels = Object.fromEntries(nodes.map((n) => [n.id, `${n.code} · ${n.name}`]));

  populateSelect(document.querySelector('#gis-node-form [name="pressureZoneId"]'), zoneIds, zoneLabels, 'Unassigned');
  populateSelect(document.querySelector('#gis-pipe-form [name="pressureZoneId"]'), zoneIds, zoneLabels, 'Unassigned');
  populateSelect(document.querySelector('#gis-pipe-form [name="startNodeId"]'), nodeIds, nodeLabels, 'Select start node');
  populateSelect(document.querySelector('#gis-pipe-form [name="endNodeId"]'), nodeIds, nodeLabels, 'Select end node');
  populateSelect(document.querySelector('#admin-account-form [name="serviceNodeId"]'), nodeIds, nodeLabels, 'Not linked to network tap');
}

function renderTopologyStudio() {
  syncTopologyEditorSelects();
  if (state.gisMapReady) {
    renderAdminTopologyMap(state.topology, state.selectedFeature);
  }
  const zoneList = document.querySelector('#gis-zone-list');
  const zones = state.topology.zones || [];
  if (!zones.length) {
    zoneList.replaceChildren(el('p', 'topo-muted', 'No pressure zones or DMAs defined yet.'));
  } else {
    zoneList.replaceChildren(...zones.map((zone) => {
      const row = el('div', 'zone-row');
      const left = el('div');
      const heading = el('strong');
      const swatch = el('i', 'zone-swatch');
      swatch.style.background = zone.color || '#087e72';
      heading.append(swatch, document.createTextNode(`${zone.code} · ${zone.name}`));
      left.append(heading, el('small', 'topo-muted', `${zone.zoneType === 'dma' ? 'DMA' : 'Pressure zone'} · ${zone.nominalPressureBar ?? '—'} bar · Head: ${zone.sourceHeadM ?? '—'} m`));
      const del = el('button', 'text-button text-button--danger', 'Delete');
      del.type = 'button';
      del.addEventListener('click', async () => {
        if (!window.confirm(`Delete zone ${zone.code}?`)) return;
        try {
          await deleteZone(zone.id);
          await refreshAllData();
          toast('Zone removed.');
        } catch (error) {
          toast(error.message, 'error');
        }
      });
      row.append(left, del);
      return row;
    }));
  }
  renderValidationIssues(document.querySelector('#gis-validation-list'), state.topology.validation);
}

function fillNodeForm(node = null, coords = null) {
  const form = document.querySelector('#gis-node-form');
  form.reset();
  form.elements.id.value = node?.id || '';
  form.elements.code.value = node?.code || `ND-${String((state.topology.nodes?.length || 0) + 1).padStart(3, '0')}`;
  form.elements.type.value = node?.type || 'valve';
  form.elements.name.value = node?.name || '';
  form.elements.latitude.value = node?.location?.lat ?? coords?.lat ?? '';
  form.elements.longitude.value = node?.location?.lng ?? coords?.lng ?? '';
  form.elements.elevationM.value = node?.elevationM ?? '';
  form.elements.depthM.value = node?.depthM ?? '';
  form.elements.valveState.value = node?.valveState || 'open';
  form.elements.pressureZoneId.value = node?.pressureZoneId || '';
  form.elements.address.value = node?.address || '';
  document.querySelector('#node-form-heading').textContent = node ? `Edit ${node.code}` : 'Add Node';
  document.querySelector('#delete-node-btn').hidden = !node?.id;
}

function fillPipeForm(pipe = null, startNode = null, endNode = null) {
  const form = document.querySelector('#gis-pipe-form');
  form.reset();
  form.elements.id.value = pipe?.id || '';
  form.elements.code.value = pipe?.code || `P-${String((state.topology.pipes?.length || 0) + 1001)}`;
  form.elements.name.value = pipe?.name || (startNode && endNode ? `${startNode.code} to ${endNode.code}` : '');
  form.elements.startNodeId.value = pipe?.startNodeId || startNode?.id || '';
  form.elements.endNodeId.value = pipe?.endNodeId || endNode?.id || '';
  form.elements.diameterMm.value = pipe?.diameterMm ?? 200;
  form.elements.material.value = pipe?.material || 'hdpe';
  form.elements.pipeClass.value = pipe?.pipeClass || 'distribution';
  form.elements.installedYear.value = pipe?.installedYear ?? '';
  form.elements.condition.value = pipe?.condition || 'good';
  form.elements.status.value = pipe?.status || 'operational';
  form.elements.breakCount.value = pipe?.breakCount ?? 0;
  form.elements.pressureZoneId.value = pipe?.pressureZoneId || startNode?.pressureZoneId || '';
  document.querySelector('#pipe-form-heading').textContent = pipe ? `Edit ${pipe.code}` : 'Add Pipe';
  document.querySelector('#delete-pipe-btn').hidden = !pipe?.id;
}

function renderUsersView() {
  const tbody = document.querySelector('#admin-users-tbody');
  const currentId = state.session?.user?.id;
  tbody.replaceChildren(...state.users.map((user) => {
    const tr = document.createElement('tr');
    const idTd = el('td');
    idTd.append(el('strong', '', user.displayName), el('small', '', `${user.email}${user.phone ? ` · ${user.phone}` : ''}`));
    const statusTd = el('td');
    statusTd.append(el('span', `account-state account-state--${user.accountStatus}`, user.accountStatus));
    const actTd = el('td');
    const acts = el('div', 'inline-actions');

    const resetBtn = el('button', 'text-button', 'Reset pw');
    resetBtn.type = 'button';
    resetBtn.disabled = user.id === currentId || !getAdminToken();
    resetBtn.addEventListener('click', async () => {
      if (!window.confirm(`Reset password for ${user.displayName}?`)) return;
      try {
        const res = await resetUserPassword(user.id);
        document.querySelector('#admin-temp-pw-value').textContent = res.temporaryPassword;
        document.querySelector('#admin-temp-pw-dialog').showModal();
        await refreshAllData();
      } catch (error) {
        toast(error.message, 'error');
      }
    });

    const revokeBtn = el('button', 'text-button', 'Revoke sessions');
    revokeBtn.type = 'button';
    revokeBtn.disabled = user.id === currentId || !getAdminToken() || !user.activeSessions;
    revokeBtn.addEventListener('click', async () => {
      try {
        await revokeUserSessions(user.id);
        await refreshAllData();
        toast('User sessions revoked.');
      } catch (error) {
        toast(error.message, 'error');
      }
    });

    const toggleBtn = el('button', `text-button${user.accountStatus === 'active' ? ' text-button--danger' : ''}`, user.accountStatus === 'active' ? 'Block' : 'Activate');
    toggleBtn.type = 'button';
    toggleBtn.disabled = user.id === currentId || !getAdminToken();
    toggleBtn.addEventListener('click', async () => {
      const next = user.accountStatus === 'active' ? 'blocked' : 'active';
      try {
        await setUserStatus(user.id, next);
        await refreshAllData();
        toast(next === 'blocked' ? 'Account blocked.' : 'Account activated.');
      } catch (error) {
        toast(error.message, 'error');
      }
    });

    acts.append(resetBtn, revokeBtn, toggleBtn);
    actTd.append(acts);
    tr.append(
      idTd,
      el('td', '', user.role),
      el('td', '', user.crewName || '—'),
      statusTd,
      el('td', 'table-number', String(user.activeSessions || 0)),
      actTd
    );
    return tr;
  }));

  const crewSelect = document.querySelector('#admin-user-form [name="crewId"]');
  populateSelect(crewSelect, state.crews.map((c) => c.id), Object.fromEntries(state.crews.map((c) => [c.id, c.name])));
}

function renderResourcesView() {
  const crewBody = document.querySelector('#admin-crews-tbody');
  crewBody.replaceChildren(...state.crews.map((crew) => {
    const tr = document.createElement('tr');
    const editBtn = el('button', 'text-button', 'Edit');
    editBtn.type = 'button';
    editBtn.addEventListener('click', () => openCrewModal(crew));
    const actTd = el('td');
    actTd.append(editBtn);
    const metaTd = el('td');
    metaTd.append(el('strong', '', crew.lead || 'Unassigned'), el('small', '', crew.vehicle || 'No vehicle'));
    tr.append(
      el('td', '', crew.name),
      metaTd,
      el('td', '', crew.status),
      el('td', 'table-number', String(crew.members ?? 0)),
      actTd
    );
    return tr;
  }));

  const nodeMap = new Map((state.topology.nodes || []).map((n) => [n.id, n]));
  const accBody = document.querySelector('#admin-accounts-tbody');
  const items = state.accounts.items || [];
  if (!items.length) {
    const tr = document.createElement('tr');
    const td = el('td', '', 'No service accounts match.');
    td.colSpan = 5;
    tr.append(td);
    accBody.replaceChildren(tr);
    return;
  }
  accBody.replaceChildren(...items.map((account) => {
    const tr = document.createElement('tr');
    const infoTd = el('td');
    infoTd.append(el('strong', '', account.customerName), el('small', '', account.serviceAddress));
    const linked = nodeMap.get(account.serviceNodeId);
    const tapTd = el('td');
    tapTd.append(el('span', linked ? 'code-chip' : 'topo-muted', linked ? `${linked.code}` : 'Unlinked'));
    const editBtn = el('button', 'text-button', 'Edit');
    editBtn.type = 'button';
    editBtn.addEventListener('click', () => openAccountModal(account));
    const actTd = el('td');
    actTd.append(editBtn);
    tr.append(
      el('td', '', account.accountNumber),
      infoTd,
      el('td', '', account.status),
      tapTd,
      actTd
    );
    return tr;
  }));
}

function renderAuditView() {
  const tbody = document.querySelector('#audit-logs-tbody');
  if (!state.auditLogs.length) {
    const tr = document.createElement('tr');
    const td = el('td', '', 'No audit events recorded for this filter.');
    td.colSpan = 5;
    tr.append(td);
    tbody.replaceChildren(tr);
    return;
  }
  tbody.replaceChildren(...state.auditLogs.map((entry) => {
    const tr = document.createElement('tr');
    const detailsText = Object.entries(entry.details || {})
      .map(([key, value]) => `${key}: ${value}`)
      .join(' · ') || '—';
    tr.append(
      el('td', 'table-time', new Date(entry.createdAt).toLocaleString()),
      el('td', '', `${entry.actor?.displayName || 'System'}${entry.actor?.role ? ` (${entry.actor.role})` : ''}`),
      el('td', '', entry.entityType),
      el('td', '', entry.action),
      el('td', '', detailsText)
    );
    return tr;
  }));
}

function openCrewModal(crew = null) {
  const form = document.querySelector('#admin-crew-form');
  form.reset();
  form.elements.id.value = crew?.id || '';
  form.elements.name.value = crew?.name || '';
  form.elements.status.value = crew?.status || 'available';
  form.elements.lead.value = crew?.lead || '';
  form.elements.vehicle.value = crew?.vehicle || '';
  form.elements.members.value = crew?.members ?? 3;
  document.querySelector('#admin-crew-title').textContent = crew ? `Edit ${crew.name}` : 'Add field crew';
  document.querySelector('#admin-crew-dialog').showModal();
}

function openAccountModal(account = null) {
  const form = document.querySelector('#admin-account-form');
  form.reset();
  syncTopologyEditorSelects();
  form.elements.id.value = account?.id || '';
  form.elements.accountNumber.value = account?.accountNumber || '';
  form.elements.customerName.value = account?.customerName || '';
  form.elements.serviceAddress.value = account?.serviceAddress || '';
  form.elements.customerType.value = account?.customerType || 'household';
  form.elements.status.value = account?.status || 'active';
  form.elements.serviceNodeId.value = account?.serviceNodeId || '';
  form.elements.phone.value = account?.phone || '';
  form.elements.email.value = account?.email || '';
  form.elements.meterSerial.value = account?.meterSerial || '';
  form.elements.meterReading.value = account?.meterReading ?? '';
  form.elements.latitude.value = account?.location?.lat ?? '';
  form.elements.longitude.value = account?.location?.lng ?? '';
  document.querySelector('#admin-account-title').textContent = account ? `Edit ${account.accountNumber}` : 'Add service account';
  document.querySelector('#admin-account-dialog').showModal();
}

async function refreshAllData() {
  const query = document.querySelector('#admin-account-search')?.value || '';
  const entityFilter = document.querySelector('#audit-entity-filter')?.value || 'all';
  const [overview, backups, topology, users, crews, accounts, auditLogs] = await Promise.all([
    getSystemOverview(),
    listBackups(),
    getTopology(),
    listUsers(),
    listCrews(),
    listServiceAccounts({ query }),
    listAuditLogs(entityFilter)
  ]);
  state.overview = overview;
  state.backups = backups || [];
  state.topology = topology || { zones: [], nodes: [], pipes: [], summary: {}, validation: { valid: true, issues: [] } };
  state.users = users || [];
  state.crews = crews || [];
  state.accounts = accounts || { items: [], total: 0, page: 1 };
  state.auditLogs = auditLogs || [];

  renderSystemView();
  renderTopologyStudio();
  renderUsersView();
  renderResourcesView();
  renderAuditView();
}

function showView(view) {
  state.activeView = view;
  document.querySelectorAll('.nav-item').forEach((btn) => btn.classList.toggle('is-active', btn.dataset.view === view));
  document.querySelectorAll('.view').forEach((sec) => sec.classList.toggle('is-active', sec.dataset.section === view));
  document.querySelector('#admin-view-title').textContent = VIEW_META[view][0];
  document.querySelector('#admin-view-subtitle').textContent = VIEW_META[view][1];

  if (view === 'topology') {
    if (!state.gisMapReady) {
      initAdminTopologyMap(document.querySelector('#admin-gis-map'), {
        onMapClickNewNode: (coords) => {
          state.selectedFeature = null;
          switchGisTab('editor');
          fillNodeForm(null, coords);
          document.querySelector('#gis-map-hint').textContent = `Placed coordinates (${coords.lat}, ${coords.lng}). Fill node attributes and click Save node.`;
        },
        onSelectFeature: (selection) => {
          state.selectedFeature = { kind: selection.kind, id: selection.item.id, item: selection.item };
          switchGisTab('editor');
          if (selection.kind === 'node') fillNodeForm(selection.item);
          else fillPipeForm(selection.item);
          renderAdminTopologyMap(state.topology, state.selectedFeature);
        },
        onPipeConnectStep: (startNode, endNode) => {
          if (!endNode) {
            document.querySelector('#gis-map-hint').textContent = `Pipe start: ${startNode.code}. Now click the destination node.`;
            return;
          }
          switchGisTab('editor');
          fillPipeForm(null, startNode, endNode);
          document.querySelector('#gis-map-hint').textContent = `Connecting ${startNode.code} ↔ ${endNode.code}. Set diameter/material and click Save pipe.`;
        }
      });
      state.gisMapReady = true;
    }
    renderAdminTopologyMap(state.topology, state.selectedFeature);
    resizeAdminMap();
  }
}

function switchGisTab(tab) {
  state.gisTab = tab;
  document.querySelectorAll('[data-gis-tab]').forEach((btn) => btn.classList.toggle('is-active', btn.dataset.gisTab === tab));
  document.querySelectorAll('[data-gis-pane]').forEach((pane) => { pane.hidden = pane.dataset.gisPane !== tab; });
}

function applySessionUI(session) {
  state.session = session;
  const connected = session.mode === 'api' && Boolean(session.user);
  const blocked = session.mode === 'api' && !session.user;
  document.querySelector('#admin-shell').hidden = blocked;
  document.querySelector('#admin-auth-gate').hidden = !blocked;
  document.querySelector('#admin-sandbox-banner').hidden = connected;
  document.querySelector('#admin-conn-label').textContent = connected ? 'Live SQLite API' : 'Admin Sandbox';
  document.querySelector('#admin-conn-detail').textContent = session.organization?.name || 'Local preview';
  document.querySelector('#admin-auth-btn').textContent = connected ? 'Sign out' : 'Sign in as Admin';
  document.querySelector('#admin-city-label').textContent = appConfig.city.region
    ? `${appConfig.city.name}, ${appConfig.city.region}`
    : appConfig.city.name;
  if (session.notice) toast(session.notice, 'error');
}

function setupControls() {
  populateSelect(document.querySelector('#gis-node-form [name="type"]'), NODE_TYPES, NODE_TYPE_LABELS);
  populateSelect(document.querySelector('#gis-node-form [name="valveState"]'), VALVE_STATES, VALVE_STATE_LABELS);
  populateSelect(document.querySelector('#gis-pipe-form [name="material"]'), PIPE_MATERIALS, PIPE_MATERIAL_LABELS);
  populateSelect(document.querySelector('#gis-pipe-form [name="pipeClass"]'), PIPE_CLASSES, PIPE_CLASS_LABELS);
  populateSelect(document.querySelector('#gis-pipe-form [name="condition"]'), PIPE_CONDITIONS);
  populateSelect(document.querySelector('#gis-pipe-form [name="status"]'), PIPE_STATUSES);

  document.querySelectorAll('[data-view]').forEach((btn) => btn.addEventListener('click', () => showView(btn.dataset.view)));
  document.querySelectorAll('[data-close]').forEach((btn) => btn.addEventListener('click', () => {
    document.querySelector(`#${btn.dataset.close}`).close();
  }));
  document.querySelectorAll('[data-gis-tab]').forEach((btn) => btn.addEventListener('click', () => switchGisTab(btn.dataset.gisTab)));
  document.querySelectorAll('[data-gis-mode]').forEach((btn) => btn.addEventListener('click', () => {
    state.gisMode = btn.dataset.gisMode;
    setAdminMapMode(state.gisMode);
    document.querySelectorAll('[data-gis-mode]').forEach((item) => item.classList.toggle('is-active', item === btn));
    const hints = {
      select: 'Select mode: click any node or pipe to inspect and edit its attributes.',
      add_node: 'Place Node mode: click anywhere on the map to place a valve, hydrant, source, or service tap.',
      connect_pipe: 'Connect Pipe mode: click the start node, then click the end node to draw a pipe.'
    };
    document.querySelector('#gis-map-hint').textContent = hints[state.gisMode];
  }));

  document.querySelector('#open-dispatcher-btn').addEventListener('click', openDispatcherWorkspace);
  document.querySelector('#admin-refresh-btn').addEventListener('click', async () => {
    await refreshAllData();
    toast('Admin data refreshed.');
  });

  const openLoginModal = () => {
    document.querySelector('#admin-modal-login-error').textContent = '';
    document.querySelector('#admin-login-dialog').showModal();
  };
  document.querySelector('#admin-auth-btn').addEventListener('click', async () => {
    if (getAdminToken()) {
      await signOutAdmin();
      window.location.reload();
    } else {
      openLoginModal();
    }
  });
  document.querySelector('#banner-signin-btn').addEventListener('click', openLoginModal);

  const handleLoginSubmit = async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const errorNode = form.id === 'admin-gate-login-form'
      ? document.querySelector('#admin-gate-error')
      : document.querySelector('#admin-modal-login-error');
    errorNode.textContent = '';
    try {
      const result = await signInAdmin(form.elements.email.value, form.elements.password.value);
      const modal = document.querySelector('#admin-login-dialog');
      if (modal.open) modal.close();
      if (result.user.mustChangePassword) {
        const pwForm = document.querySelector('#admin-pw-form');
        pwForm.reset();
        pwForm.elements.currentPassword.value = form.elements.password.value;
        document.querySelector('#admin-pw-dialog').showModal();
        return;
      }
      window.location.reload();
    } catch (error) {
      errorNode.textContent = error.message;
    }
  };
  document.querySelector('#admin-gate-login-form').addEventListener('submit', handleLoginSubmit);
  document.querySelector('#admin-modal-login-form').addEventListener('submit', handleLoginSubmit);

  const openOrgModal = () => {
    document.querySelector('#admin-org-form').reset();
    document.querySelector('#admin-org-error').textContent = '';
    const loginModal = document.querySelector('#admin-login-dialog');
    if (loginModal.open) loginModal.close();
    document.querySelector('#admin-org-dialog').showModal();
  };
  document.querySelector('#gate-onboard-org').addEventListener('click', openOrgModal);
  document.querySelector('#modal-onboard-org').addEventListener('click', openOrgModal);
  document.querySelector('#admin-org-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    document.querySelector('#admin-org-error').textContent = '';
    try {
      await createAdminOrganization(Object.fromEntries(new FormData(form)));
      document.querySelector('#admin-org-dialog').close();
      window.location.reload();
    } catch (error) {
      document.querySelector('#admin-org-error').textContent = error.message;
    }
  });

  document.querySelector('#admin-pw-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const errorNode = document.querySelector('#admin-pw-error');
    if (form.elements.newPassword.value !== form.elements.confirmPassword.value) {
      errorNode.textContent = 'Passwords do not match.';
      return;
    }
    try {
      await changeAdminPassword(form.elements.currentPassword.value, form.elements.newPassword.value);
      window.location.reload();
    } catch (error) {
      errorNode.textContent = error.message;
    }
  });

  // Infrastructure actions
  document.querySelector('#create-backup-btn').addEventListener('click', async () => {
    try {
      const created = await createBackup();
      await refreshAllData();
      toast(`Backup created: ${created.filename}`);
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  document.querySelector('#integrity-check-btn').addEventListener('click', async () => {
    try {
      const res = await runIntegrityCheck();
      document.querySelector('#maintenance-result').textContent = `PRAGMA quick_check: ${res.result} (${new Date(res.checkedAt).toLocaleTimeString()})`;
      toast(res.ok ? 'Database integrity OK.' : 'Integrity issue detected.', res.ok ? 'success' : 'error');
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  document.querySelector('#purge-sessions-btn').addEventListener('click', async () => {
    try {
      const res = await purgeExpiredSessions();
      document.querySelector('#maintenance-result').textContent = `Purged ${res.removed} expired session(s).`;
      await refreshAllData();
      toast(`Purged ${res.removed} expired session(s).`);
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  // Deployment form
  const deployForm = document.querySelector('#admin-deployment-form');
  deployForm.addEventListener('input', updateEnvPreview);
  deployForm.elements.profile.addEventListener('change', (event) => {
    const preset = deploymentFromPreset(event.target.value);
    if (preset) fillDeploymentForm(preset);
  });
  deployForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      const orgName = deployForm.elements.organizationName.value.trim();
      if (orgName && orgName !== state.session?.organization?.name) {
        await renameOrganization(orgName);
      }
      const settings = {
        profile: deployForm.elements.profile.value,
        brandName: orgName,
        name: deployForm.elements.name.value,
        region: deployForm.elements.region.value,
        timezone: deployForm.elements.timezone.value,
        defaultLanguage: deployForm.elements.defaultLanguage.value,
        currency: deployForm.elements.currency.value,
        measurementSystem: deployForm.elements.measurementSystem.value,
        addressFormat: deployForm.elements.addressFormat.value,
        center: [Number(deployForm.elements.latitude.value), Number(deployForm.elements.longitude.value)],
        zoom: Number(deployForm.elements.zoom.value),
        tileUrl: deployForm.elements.tileUrl.value,
        networkUrl: deployForm.elements.networkUrl.value,
        networkSourceName: deployForm.elements.networkSourceName.value,
        networkSourceUrl: deployForm.elements.networkSourceUrl.value
      };
      const saved = await saveAdminWorkspaceSettings(settings);
      saveDeploymentConfig(saved);
      toast('City configuration saved. Reloading…');
      setTimeout(() => window.location.reload(), 450);
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  document.querySelector('#copy-env-btn').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(document.querySelector('#env-preview').textContent);
      toast('.env template copied to clipboard.');
    } catch {
      toast('Copy failed — select text manually.', 'error');
    }
  });

  // GIS Studio controls
  document.querySelector('#gis-fit-btn').addEventListener('click', () => fitAdminMapToTopology(state.topology));
  document.querySelector('#gis-starter-btn').addEventListener('click', async () => {
    if (state.topology.pipes?.length && !window.confirm('Replace existing topology with a generated city starter network centered on the configured city?')) return;
    try {
      const [lat, lng] = appConfig.city.center?.[0] || appConfig.city.center?.[1] ? appConfig.city.center : [52.972, 63.1162];
      await generateStarterTopology({
        centerLat: lat,
        centerLng: lng,
        cityName: appConfig.city.name,
        replaceExisting: true
      });
      await refreshAllData();
      fitAdminMapToTopology(state.topology);
      toast(`Starter water network generated for ${appConfig.city.name}.`);
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  const handleAutoLink = async () => {
    try {
      const res = await autoLinkAccounts({ maxDistanceMeters: 350 });
      await refreshAllData();
      toast(`Linked ${res.linked} service account(s) to nearest network taps (${res.unmatchedCount} unlinked).`);
    } catch (error) {
      toast(error.message, 'error');
    }
  };
  document.querySelector('#gis-autolink-btn').addEventListener('click', handleAutoLink);
  document.querySelector('#accounts-autolink-btn').addEventListener('click', handleAutoLink);

  const handleExport = async (format) => {
    try {
      const { blob, filename } = await exportTopologyFile(format);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      toast(`Downloaded ${filename}.`);
    } catch (error) {
      toast(error.message, 'error');
    }
  };
  document.querySelector('#gis-export-geojson').addEventListener('click', () => handleExport('geojson'));
  document.querySelector('#gis-export-epanet').addEventListener('click', () => handleExport('epanet'));

  document.querySelector('#reset-node-form').addEventListener('click', () => fillNodeForm(null));
  document.querySelector('#reset-pipe-form').addEventListener('click', () => fillPipeForm(null));

  document.querySelector('#gis-node-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = Object.fromEntries(new FormData(form));
    try {
      await saveNode({
        code: data.code,
        type: data.type,
        name: data.name,
        location: { lat: Number(data.latitude), lng: Number(data.longitude) },
        elevationM: data.elevationM === '' ? null : Number(data.elevationM),
        depthM: data.depthM === '' ? null : Number(data.depthM),
        valveState: data.type === 'valve' ? data.valveState : null,
        pressureZoneId: data.pressureZoneId || null,
        address: data.address
      }, data.id);
      await refreshAllData();
      fillNodeForm(null);
      toast(data.id ? 'Node updated.' : 'Node created.');
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  document.querySelector('#delete-node-btn').addEventListener('click', async () => {
    const id = document.querySelector('#gis-node-form [name="id"]').value;
    if (!id || !window.confirm('Delete this node and any directly attached pipes?')) return;
    try {
      await deleteNode(id);
      state.selectedFeature = null;
      fillNodeForm(null);
      await refreshAllData();
      toast('Node deleted.');
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  document.querySelector('#gis-pipe-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = Object.fromEntries(new FormData(form));
    try {
      await savePipe({
        code: data.code,
        name: data.name,
        startNodeId: data.startNodeId,
        endNodeId: data.endNodeId,
        diameterMm: Number(data.diameterMm),
        material: data.material,
        pipeClass: data.pipeClass,
        installedYear: data.installedYear === '' ? null : Number(data.installedYear),
        condition: data.condition,
        status: data.status,
        breakCount: Number(data.breakCount || 0),
        pressureZoneId: data.pressureZoneId || null
      }, data.id);
      await refreshAllData();
      fillPipeForm(null);
      toast(data.id ? 'Pipe updated.' : 'Pipe created.');
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  document.querySelector('#delete-pipe-btn').addEventListener('click', async () => {
    const id = document.querySelector('#gis-pipe-form [name="id"]').value;
    if (!id || !window.confirm('Delete this pipe segment?')) return;
    try {
      await deletePipe(id);
      state.selectedFeature = null;
      fillPipeForm(null);
      await refreshAllData();
      toast('Pipe deleted.');
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  document.querySelector('#gis-zone-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = Object.fromEntries(new FormData(form));
    try {
      await saveZone({
        code: data.code,
        name: data.name,
        zoneType: data.zoneType,
        nominalPressureBar: data.nominalPressureBar === '' ? null : Number(data.nominalPressureBar),
        sourceHeadM: data.sourceHeadM === '' ? null : Number(data.sourceHeadM),
        color: data.color
      });
      form.reset();
      await refreshAllData();
      toast('Pressure zone added.');
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  // Import panel
  const formatSelect = document.querySelector('#gis-import-format');
  const syncHint = () => {
    document.querySelector('#gis-import-hint').textContent = IMPORT_HINTS[formatSelect.value] || '';
  };
  formatSelect.addEventListener('change', syncHint);
  syncHint();

  document.querySelector('#gis-import-file').addEventListener('change', async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    document.querySelector('#gis-import-text').value = text;
    if (/\.inp$/i.test(file.name)) formatSelect.value = 'epanet';
    else if (/\.geojson$|\.json$/i.test(file.name)) formatSelect.value = 'geojson';
    syncHint();
  });

  document.querySelector('#gis-import-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const format = form.elements.format.value;
    const data = form.elements.data.value.trim();
    if (!data) {
      toast('Choose a file or paste data to import.', 'error');
      return;
    }
    try {
      const [lat, lng] = appConfig.city.center?.[0] || appConfig.city.center?.[1] ? appConfig.city.center : [52.972, 63.1162];
      const result = await importTopology({
        format,
        data,
        snapToleranceMeters: Number(form.elements.snapToleranceMeters.value) || 15,
        replaceExisting: form.elements.replaceExisting.checked,
        originLat: lat,
        originLng: lng
      });
      await refreshAllData();
      fitAdminMapToTopology(state.topology);
      const summaryLines = [
        `Imported: ${result.importedZones} zone(s), ${result.importedNodes} node(s), ${result.importedPipes} pipe(s), ${result.importedAccounts} account(s).`,
        ...(result.warnings || [])
      ];
      document.querySelector('#gis-import-result').replaceChildren(...summaryLines.map((line, i) =>
        el('div', `validation-item validation-item--${i === 0 ? 'info' : 'warning'}`, line)
      ));
      toast('Import completed.');
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  // Users, Crews, Service Accounts, Audit
  document.querySelector('#new-user-btn').addEventListener('click', () => {
    document.querySelector('#admin-user-form').reset();
    document.querySelector('#admin-user-crew-field').hidden = true;
    document.querySelector('#admin-user-dialog').showModal();
  });
  document.querySelector('#admin-user-form [name="role"]').addEventListener('change', (event) => {
    document.querySelector('#admin-user-crew-field').hidden = event.target.value !== 'crew';
  });
  document.querySelector('#admin-user-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    try {
      const res = await createUser(Object.fromEntries(new FormData(event.currentTarget)));
      document.querySelector('#admin-user-dialog').close();
      document.querySelector('#admin-temp-pw-value').textContent = res.temporaryPassword;
      document.querySelector('#admin-temp-pw-dialog').showModal();
      await refreshAllData();
    } catch (error) {
      toast(error.message, 'error');
    }
  });
  document.querySelector('#copy-temp-pw-btn').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(document.querySelector('#admin-temp-pw-value').textContent);
      toast('Password copied.');
    } catch {
      toast('Copy failed.', 'error');
    }
  });

  document.querySelector('#new-crew-btn').addEventListener('click', () => openCrewModal());
  document.querySelector('#admin-crew-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    try {
      await saveCrew({ ...data, members: Number(data.members) }, data.id);
      document.querySelector('#admin-crew-dialog').close();
      await refreshAllData();
      toast('Field crew saved.');
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  document.querySelector('#new-account-btn').addEventListener('click', () => openAccountModal());
  document.querySelector('#admin-account-search').addEventListener('input', () => refreshAllData());
  document.querySelector('#admin-account-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = Object.fromEntries(new FormData(event.currentTarget));
    try {
      await saveServiceAccount({
        accountNumber: data.accountNumber,
        customerName: data.customerName,
        serviceAddress: data.serviceAddress,
        customerType: data.customerType,
        status: data.status,
        serviceNodeId: data.serviceNodeId || null,
        phone: data.phone,
        email: data.email,
        meterSerial: data.meterSerial,
        meterReading: data.meterReading === '' ? null : Number(data.meterReading),
        location: data.latitude && data.longitude ? { lat: Number(data.latitude), lng: Number(data.longitude) } : null
      }, data.id);
      document.querySelector('#admin-account-dialog').close();
      await refreshAllData();
      toast('Service account saved.');
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  document.querySelector('#audit-entity-filter').addEventListener('change', () => refreshAllData());
}

async function start() {
  mountShell();
  setupControls();
  const session = await checkAdminSession();
  applySessionUI(session);
  if (session.mode === 'api' && !session.user) return;
  if (session.user?.mustChangePassword) {
    document.querySelector('#admin-pw-dialog').showModal();
    return;
  }
  const serverSettings = await getAdminWorkspaceSettings().catch(() => null);
  fillDeploymentForm(serverSettings || {
    profile: appConfig.city.profile,
    brandName: appConfig.organizationName,
    name: appConfig.city.name,
    region: appConfig.city.region,
    timezone: appConfig.timezone,
    defaultLanguage: appConfig.defaultLanguage,
    currency: appConfig.currency,
    measurementSystem: appConfig.measurementSystem,
    addressFormat: appConfig.addressFormat,
    center: appConfig.city.center,
    zoom: appConfig.city.zoom,
    tileUrl: appConfig.map.tileUrl,
    networkUrl: appConfig.map.networkUrl,
    networkSourceName: appConfig.map.networkSourceName,
    networkSourceUrl: appConfig.map.networkSourceUrl
  });
  await refreshAllData();
  fillNodeForm(null);
  fillPipeForm(null);
}

start();
