const { app, BrowserWindow, ipcMain, safeStorage, session, shell, utilityProcess } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createMainDraftStore } = require('./draft-store');
const { createLocalWorkspace } = require('./local-workspace');

const isDevelopment = Boolean(process.env.VITE_DEV_SERVER_URL);
const distIndexPath = path.join(__dirname, '../../dist/index.html');
const distAdminPath = path.join(__dirname, '../../dist/admin.html');
const distIndexUrl = pathToFileURL(distIndexPath).href;
const distAdminUrl = pathToFileURL(distAdminPath).href;
const trustedDistUrls = new Set([distIndexUrl, distAdminUrl]);
const startInAdminMode = process.argv.includes('--admin') || process.env.AQUAOPS_START_MODE === 'admin';

let dispatcherWindow = null;
let adminWindow = null;

function isTrustedAppUrl(url) {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    if (isDevelopment) {
      const devUrl = new URL(process.env.VITE_DEV_SERVER_URL);
      return parsed.origin === devUrl.origin;
    }
    return parsed.protocol === 'file:' && trustedDistUrls.has(parsed.href.split('#')[0].split('?')[0]);
  } catch {
    return false;
  }
}

function isSafeExternalHttpsUrl(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

/**
 * Creates the dispatcher window with the renderer isolated from Node.js.
 * The renderer does not need filesystem or process access, so those powerful
 * capabilities deliberately remain unavailable if UI content is compromised.
 */
function createWindow(mode = 'dispatcher') {
  const isAdmin = mode === 'admin';
  const existing = isAdmin ? adminWindow : dispatcherWindow;
  if (existing && !existing.isDestroyed()) {
    if (existing.isMinimized()) existing.restore();
    existing.focus();
    return existing;
  }

  const window = new BrowserWindow({
    width: isAdmin ? 1480 : 1440,
    height: isAdmin ? 940 : 920,
    minWidth: 1080,
    minHeight: 700,
    backgroundColor: isAdmin ? '#0f172a' : '#f3f5f6',
    title: isAdmin ? 'AquaOps Admin & GIS Console' : 'AquaOps',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true
    }
  });

  if (isAdmin) adminWindow = window;
  else dispatcherWindow = window;

  window.on('closed', () => {
    if (isAdmin && adminWindow === window) adminWindow = null;
    if (!isAdmin && dispatcherWindow === window) dispatcherWindow = null;
  });

  window.once('ready-to-show', () => window.show());

  // Keep arbitrary pages outside the privileged Electron window.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalHttpsUrl(url)) shell.openExternal(url).catch(() => {});
    return { action: 'deny' };
  });

  window.webContents.on('will-navigate', (event, url) => {
    if (!isTrustedAppUrl(url)) event.preventDefault();
  });

  window.webContents.on('will-redirect', (event, url) => {
    if (!isTrustedAppUrl(url)) event.preventDefault();
  });

  if (isDevelopment) {
    const base = process.env.VITE_DEV_SERVER_URL.replace(/\/$/, '');
    window.loadURL(isAdmin ? `${base}/admin.html` : base);
  } else {
    window.loadFile(isAdmin ? distAdminPath : distIndexPath);
  }
  return window;
}

const hasInstanceLock = !app.isPackaged || app.requestSingleInstanceLock();
if (!hasInstanceLock) app.quit();

app.on('second-instance', () => {
  const window = BrowserWindow.getAllWindows()[0];
  if (!window) return;
  if (window.isMinimized()) window.restore();
  window.focus();
});

app.whenReady().then(() => {
  if (!hasInstanceLock) return;
  const trustedRenderer = (webContents) => isTrustedAppUrl(webContents?.getURL() || '');
  const draftStore = createMainDraftStore({
    baseDir: path.join(app.getPath('userData'), 'drafts'),
    safeStorage
  });
  const requireTrustedSender = (event) => {
    if (!event.senderFrame || event.senderFrame.parent || !isTrustedAppUrl(event.senderFrame.url)) {
      throw new Error('Untrusted renderer origin.');
    }
  };
  ipcMain.handle('aquaops:drafts:get', (event, scope, key) => {
    requireTrustedSender(event);
    return draftStore.get(scope, key);
  });
  ipcMain.handle('aquaops:drafts:set', (event, scope, key, value) => {
    requireTrustedSender(event);
    return draftStore.set(scope, key, value);
  });
  ipcMain.handle('aquaops:drafts:delete', (event, scope, key) => {
    requireTrustedSender(event);
    return draftStore.delete(scope, key);
  });
  ipcMain.handle('aquaops:drafts:clearScope', (event, scope) => {
    requireTrustedSender(event);
    return draftStore.clearScope(scope);
  });
  ipcMain.handle('aquaops:open-admin', (event) => {
    requireTrustedSender(event);
    createWindow('admin');
    return true;
  });
  ipcMain.handle('aquaops:open-dispatcher', (event) => {
    requireTrustedSender(event);
    createWindow('dispatcher');
    return true;
  });

  if (app.isPackaged) {
    const workspace = createLocalWorkspace({
      directory: app.getPath('userData'),
      workerPath: path.join(process.resourcesPath, 'server', 'desktop-worker.js'),
      fork: (...args) => utilityProcess.fork(...args),
      forcedUrl: process.env.AQUAOPS_DESKTOP_API_URL
    });
    for (const method of ['current', 'list', 'test', 'select']) {
      ipcMain.handle('aquaops:workspace:' + method, async (event, input) => {
        requireTrustedSender(event);
        try {
          return { value: await workspace[method](input) };
        } catch (error) {
          const code = /^[A-Z0-9_]+$/.test(error.message) ? error.message : 'WORKSPACE_START_FAILED';
          return { error: code };
        }
      });
    }
    let shutdown;
    let stopped = false;
    app.on('before-quit', (event) => {
      if (stopped) return;
      event.preventDefault();
      shutdown ||= workspace.stop().catch(() => {}).finally(() => {
        stopped = true;
        app.quit();
      });
    });
  } else {
    ipcMain.handle('aquaops:workspace:current', () => ({ value: null }));
  }
  session.defaultSession.setPermissionCheckHandler((webContents, permission) =>
    permission === 'geolocation' && trustedRenderer(webContents));
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) =>
    callback(permission === 'geolocation' && trustedRenderer(webContents)));
  createWindow(startInAdminMode ? 'admin' : 'dispatcher');
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow(startInAdminMode ? 'admin' : 'dispatcher');
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
