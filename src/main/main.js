const { app, BrowserWindow, session, shell } = require('electron');
const path = require('node:path');

const isDevelopment = Boolean(process.env.VITE_DEV_SERVER_URL);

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
    if (url.startsWith('https://')) shell.openExternal(url);
    return { action: 'deny' };
  });

  window.webContents.on('will-navigate', (event, url) => {
    const allowedOrigin = isDevelopment
      ? new URL(process.env.VITE_DEV_SERVER_URL).origin
      : 'file://';
    if (!url.startsWith(allowedOrigin)) event.preventDefault();
  });

  if (isDevelopment) {
    window.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    window.loadFile(path.join(__dirname, '../../dist/index.html'));
  }
}

app.whenReady().then(() => {
  const trustedRenderer = (webContents) => {
    const url = webContents?.getURL() || '';
    return isDevelopment ? url.startsWith(process.env.VITE_DEV_SERVER_URL) : url.startsWith('file://');
  };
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
