const { app, BrowserWindow, session, shell } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const isDevelopment = Boolean(process.env.VITE_DEV_SERVER_URL);
const distIndexPath = path.join(__dirname, '../../dist/index.html');
const distIndexUrl = pathToFileURL(distIndexPath).href;

function isTrustedAppUrl(url) {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    if (isDevelopment) {
      const devUrl = new URL(process.env.VITE_DEV_SERVER_URL);
      return parsed.origin === devUrl.origin;
    }
    return parsed.protocol === 'file:' && parsed.href.split('#')[0].split('?')[0] === distIndexUrl;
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
function createWindow() {
  const window = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1080,
    minHeight: 700,
    backgroundColor: '#f3f5f6',
    title: 'AquaOps',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true
    }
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
    window.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    window.loadFile(distIndexPath);
  }
}

app.whenReady().then(() => {
  const trustedRenderer = (webContents) => isTrustedAppUrl(webContents?.getURL() || '');
  session.defaultSession.setPermissionCheckHandler((webContents, permission) =>
    permission === 'geolocation' && trustedRenderer(webContents));
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback) =>
    callback(permission === 'geolocation' && trustedRenderer(webContents)));
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
