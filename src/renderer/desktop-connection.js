import { apiRequest, clearWorkspaceSession, configureWorkspaceConnection, getSessionToken, signIn } from './auth-service.js';
import { getLang, onLangChange, registerLocale, setLang, t } from './i18n.js';

registerLocale('en', {
  'connection.settings': 'Workspace connection', 'connection.deploy': 'Connected workspace', 'connection.local': 'Local workspace',
  'connection.demo': 'Clearwater demo', 'connection.remote': 'Connect to a server',
  'connection.localHelp': 'Store the organization’s data on this computer.',
  'connection.demoHelp': 'Explore a fictional utility with sample data.',
  'connection.remoteHelp': 'Sign in with the account issued by your utility.',
  'connection.saved': 'Saved servers', 'connection.localShort': 'Local workspace', 'connection.remoteShort': 'Remote server',
  'connection.name': 'Connection name (optional)', 'connection.address': 'Server address',
  'connection.open': 'Open workspace', 'connection.test': 'Test connection', 'connection.connect': 'Connect',
  'connection.remoteAction': 'Use an existing server', 'connection.demoFirst': 'Explore Clearwater demo', 'connection.demoAction': 'Enter demo', 'connection.waiting': 'Connecting…', 'connection.ready': 'AquaOps API is available.',
  'connection.serverFail': 'AquaOps could not reach the server. Check the address and try again.',
  'connection.incompatible': 'The server did not report a compatible AquaOps API.',
  'connection.origin': 'The server does not allow connections from AquaOps Desktop. Ask the host operator to enable desktop access.',
  'connection.invalid': 'Enter an HTTPS server address. HTTP is supported for loopback addresses.',
  'connection.newerDatabase': 'This workspace uses a newer AquaOps version. Open it with that version or restore a compatible backup.',
  'connection.startFail': 'The workspace could not start. Check disk access and available space, then reopen it.',
  'connection.create': 'Create organization', 'connection.setup': 'Set up a utility on this computer',
  'connection.firstRun': 'Create the organization and its first administrator account to get started.',
  'auth.email': 'Email', 'auth.password': 'Password', 'connection.signIn': 'Sign in to AquaOps', 'connection.signInHelp': 'Use the account issued by your utility.',
  'connection.newUtility': 'New utility organization?', 'connection.close': 'Close', 'connection.cancel': 'Cancel'
});
registerLocale('ru', {
  'connection.settings': 'Подключение к рабочей системе', 'connection.deploy': 'Текущее подключение', 'connection.local': 'На этом компьютере',
  'connection.demo': 'Демо Clearwater', 'connection.remote': 'Подключение к серверу',
  'connection.localHelp': 'Данные организации хранятся на этом компьютере.',
  'connection.demoHelp': 'Рабочее пространство вымышленного водоканала с учебными данными.',
  'connection.remoteHelp': 'Войдите с учётной записью, выданной вашей организацией.',
  'connection.saved': 'Сохранённые серверы', 'connection.localShort': 'Локальная система', 'connection.remoteShort': 'Удалённый сервер',
  'connection.name': 'Название подключения (необязательно)', 'connection.address': 'Адрес сервера',
  'connection.open': 'Открыть', 'connection.test': 'Проверить', 'connection.connect': 'Подключиться',
  'connection.remoteAction': 'Подключиться к существующему серверу', 'connection.demoFirst': 'Открыть демо Clearwater', 'connection.demoAction': 'Открыть демо', 'connection.waiting': 'Подключение…', 'connection.ready': 'Сервер AquaOps доступен.',
  'connection.serverFail': 'Не удалось связаться с сервером AquaOps. Проверьте адрес и повторите попытку.',
  'connection.incompatible': 'Сервер не подтвердил совместимость с AquaOps.',
  'connection.origin': 'Сервер не разрешает подключение AquaOps Desktop. Обратитесь к администратору сервера.',
  'connection.invalid': 'Укажите адрес HTTPS. Для локальных адресов обратной петли допустим HTTP.',
  'connection.newerDatabase': 'Эту базу использует более новая версия AquaOps. Откройте её в этой версии или восстановите совместимую копию.',
  'connection.startFail': 'Не удалось запустить рабочую систему. Проверьте доступ к диску и свободное место, затем повторите попытку.',
  'connection.create': 'Создать организацию', 'connection.setup': 'Настройте рабочую систему на этом компьютере',
  'connection.firstRun': 'Для начала создайте организацию и учётную запись первого администратора.',
  'auth.email': 'Электронная почта', 'auth.password': 'Пароль', 'connection.signIn': 'Войти в AquaOps', 'connection.signInHelp': 'Используйте учётную запись вашей организации.',
  'connection.newUtility': 'Новая организация?', 'connection.close': 'Закрыть', 'connection.cancel': 'Отмена'
});

registerLocale('ru', Object.fromEntries(Object.entries({
  title: 'Создайте рабочую систему водоканала', intro: 'Укажите данные организации и первого администратора. Регион и каналы связи можно настроить сейчас или позднее.',
  name: 'Название организации', slug: 'Идентификатор организации', slugHint: 'Строчные латинские буквы, цифры и дефисы',
  owner: 'Имя администратора', email: 'Электронная почта администратора', password: 'Пароль (не менее 12 символов)',
  regionDetails: 'Регион, карта и начальные настройки', city: 'Город или зона обслуживания', country: 'Страна', region: 'Регион',
  timezone: 'Часовой пояс (IANA)', language: 'Язык по умолчанию', currency: 'Валюта (ISO 4217)',
  measurements: 'Единицы измерения', metric: 'Метрические (м, км, кПа, м³)', imperial: 'Англо-американские (футы, мили, psi, галл. США)',
  addressFormat: 'Формат адреса', addressAuto: 'Международный', numberFirst: 'Сначала номер дома', streetFirst: 'Сначала улица',
  latitude: 'Широта центра карты', longitude: 'Долгота центра карты', territories: 'Зоны обслуживания через запятую',
  crews: 'Бригады через запятую', channels: 'Каналы связи', phone: 'Телефон', mobile: 'Приложение жителя', mail: 'Эл. почта',
  submit: 'Создать рабочую систему'
}).map(([key, value]) => ['setup.' + key, value])));

export const desktopConnectionMarkup = `
  <dialog class="modal connection-dialog" id="workspace-connection-dialog" aria-labelledby="workspace-connection-title">
    <header class="modal-header">
      <h2 id="workspace-connection-title" data-i18n="connection.settings">Workspace connection</h2>
      <form method="dialog"><button type="submit" class="button button--ghost" data-i18n="connection.close">Close</button></form>
    </header>
    <div class="connection-options">
      <div class="connection-option"><div><h3 data-i18n="connection.local">On this computer</h3><p data-i18n="connection.localHelp">Store the organization’s data on this computer.</p></div><button type="button" class="button button--secondary" data-target="local" data-i18n="connection.open">Open workspace</button></div>
      <div class="connection-option"><div><h3 data-i18n="connection.demo">Clearwater demo</h3><p data-i18n="connection.demoHelp">Explore a fictional utility with sample data.</p></div><button type="button" class="button button--secondary" data-target="demo" data-i18n="connection.demoAction">Enter demo</button></div>
      <form id="workspace-remote-form">
        <h3 data-i18n="connection.remote">Connect to a server</h3>
        <p data-i18n="connection.remoteHelp">Sign in with the account issued by your utility.</p>
        <label class="field" id="workspace-saved-label" hidden><span data-i18n="connection.saved">Saved servers</span><select id="workspace-saved"></select></label>
        <label class="field"><span data-i18n="connection.address">Server address</span><input name="url" type="url" autocomplete="off" spellcheck="false" required maxlength="300" placeholder="https://operations.example.org" /></label>
        <label class="field"><span data-i18n="connection.name">Connection name (optional)</span><input name="name" maxlength="80" /></label>
        <div class="inline-actions"><button type="submit" class="button button--secondary" name="action" value="test" data-i18n="connection.test">Test connection</button><button type="submit" class="button button--primary" name="action" value="connect" data-i18n="connection.connect">Connect</button></div>
      </form>
      <p class="connection-status" role="status" id="workspace-connection-status"></p>
    </div>
  </dialog>`;

const WORKSPACE_DEMO_ENTRY = 'aquaops.workspace.demo-entry';
const bridge = window.desktop?.workspace;
let active;
let failure = '';

function errorKey(code) {
  return ({
    INVALID_ADDRESS: 'connection.invalid',
    DATABASE_VERSION_NEWER: 'connection.newerDatabase',
    SERVER_UNREACHABLE: 'connection.serverFail',
    INCOMPATIBLE_SERVER: 'connection.incompatible',
    DESKTOP_ORIGIN_DISABLED: 'connection.origin'
  })[code] || 'connection.startFail';
}

export async function initializeDesktopConnection() {
  if (!bridge) return;
  const result = await bridge.current().catch(() => ({ error: 'WORKSPACE_START_FAILED' }));
  failure = result.error || '';
  active = result.value;
  if (failure) clearWorkspaceSession();
  configureWorkspaceConnection(active);
  if (active?.kind === 'demo' && !getSessionToken() && sessionStorage.getItem(WORKSPACE_DEMO_ENTRY)) {
    sessionStorage.removeItem(WORKSPACE_DEMO_ENTRY);
    try {
      await signIn('admin@clearwater.demo', 'ClearwaterOps2026!#');
    } catch {
      failure = 'WORKSPACE_START_FAILED';
    }
  }
}

export function mountDesktopConnection() {
  const dialog = document.querySelector('#workspace-connection-dialog');
  const form = document.querySelector('#workspace-remote-form');
  const saved = form.querySelector('#workspace-saved');
  const status = document.querySelector('#workspace-connection-status');
  const login = document.querySelector('#login-page-form');
  const create = document.querySelector('#open-organization-onboarding');
  const divider = create.previousElementSibling;
  const enabled = Boolean(bridge && (failure || (active && active.kind !== 'external')));
  const authStatus = document.querySelector('#workspace-auth-status');
  const firstActions = document.querySelector('#workspace-first-actions');
  let signup;
  let unavailable;

  function paintAuth() {
    const firstLocal = active?.kind === 'local' && signup === true;
    login.classList.toggle('auth-card--setup', firstLocal);
    firstActions.hidden = !firstLocal;
    document.querySelector('#auth-connection-default').hidden = !enabled || firstLocal;
    login.querySelector('h1').textContent = t(firstLocal ? 'connection.setup' : 'connection.signIn');
    login.querySelector('[data-sign-in-description]').textContent = t(firstLocal ? 'connection.firstRun' : 'connection.signInHelp');
    create.hidden = signup === false || Boolean(failure);
    divider.hidden = create.hidden || firstLocal;
    login.querySelectorAll('.auth-sign-in-field').forEach((field) => { field.hidden = firstLocal || Boolean(failure); });
    create.classList.toggle('button--primary', firstLocal);
    create.classList.toggle('button--ghost', !firstLocal);
    authStatus.textContent = failure ? t(errorKey(failure)) : unavailable ? t('connection.serverFail') : active?.kind === 'remote'
      ? active.name : active?.kind === 'demo' ? t('connection.demo') : '';
    document.querySelectorAll('[data-auth-language]').forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset.authLanguage === getLang()));
    });
  }
  document.querySelectorAll('[data-auth-language]').forEach((button) => {
    button.addEventListener('click', () => setLang(button.dataset.authLanguage));
  });
  onLangChange(paintAuth);
  document.querySelectorAll('[data-workspace-connection]').forEach((button) => {
    button.hidden = !enabled;
    if (!enabled) return;
    button.addEventListener('click', async () => {
      status.textContent = '';
      dialog.showModal();
      const result = await bridge.list().catch(() => ({ error: 'PROFILE_UNREADABLE' }));
      if (result.error) {
        status.textContent = t(errorKey(result.error));
        return;
      }
      saved.replaceChildren(new Option('—', ''), ...result.value.map(({ name, url }) => new Option(name, url)));
      document.querySelector('#workspace-saved-label').hidden = !result.value.length;
    });
  });

  async function run(action, profile) {
    const buttons = [...dialog.querySelectorAll('button')];
    buttons.forEach((button) => { button.disabled = true; });
    status.textContent = t('connection.waiting');
    try {
      const response = await bridge[action](profile);
      if (response.error) {
        status.textContent = t(errorKey(response.error));
        return;
      }
      if (action === 'test') {
        status.textContent = [t('connection.ready'), response.value.version].filter(Boolean).join(' ');
        return;
      }
      clearWorkspaceSession();
      if (response.value.id === 'demo') sessionStorage.setItem(WORKSPACE_DEMO_ENTRY, '1');
      window.location.reload();
    } catch {
      status.textContent = t('connection.startFail');
    } finally {
      buttons.forEach((button) => { button.disabled = false; });
    }
  }

  dialog.querySelectorAll('[data-target]').forEach((button) => {
    button.addEventListener('click', () => run('select', { id: button.dataset.target }));
  });
  saved.addEventListener('change', () => {
    if (!saved.value) return;
    form.elements.url.value = saved.value;
    form.elements.name.value = saved.selectedOptions[0].text;
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const { url, name } = Object.fromEntries(new FormData(form));
    void run(event.submitter?.value === 'test' ? 'test' : 'select', { url, name });
  });
  document.querySelector('#workspace-first-demo').addEventListener('click', async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    authStatus.textContent = t('connection.waiting');
    try {
      const response = await bridge.select({ id: 'demo' });
      if (response.error) {
        authStatus.textContent = t(errorKey(response.error));
        return;
      }
      clearWorkspaceSession();
      sessionStorage.setItem(WORKSPACE_DEMO_ENTRY, '1');
      window.location.reload();
    } catch {
      authStatus.textContent = t('connection.startFail');
    } finally {
      button.disabled = false;
    }
  });
  const demoButton = document.querySelector('#desktop-demo-entry');
  demoButton.hidden = active?.kind !== 'demo';
  demoButton.addEventListener('click', () => {
    sessionStorage.setItem(WORKSPACE_DEMO_ENTRY, '1');
    window.location.reload();
  });
  paintAuth();
  if (!failure && !getSessionToken()) {
    apiRequest('/api/onboarding/status', { signal: AbortSignal.timeout(5000) }).then((result) => {
      signup = result.allowed;
      paintAuth();
    }).catch((error) => {
      unavailable = error.status !== 404;
      paintAuth();
    });
  }
}
