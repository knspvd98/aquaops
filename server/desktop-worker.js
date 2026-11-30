const { createApp } = require('./app');
const { openDatabase } = require('./db');
const { seedClearwaterDemo } = require('./scripts/seed-clearwater-demo');

const parent = process.parentPort;
let api;
let listener;
let stopping = false;

async function stop(exitCode = 0) {
  if (stopping) return;
  stopping = true;
  try {
    if (listener?.listening) await new Promise((resolve) => listener.close(resolve));
    await api?.locals.closeDatabase();
  } catch {
    exitCode = 1;
  }
  process.exit(exitCode);
}

function start({ databasePath, demo, key }) {
  if (api || stopping) return;
  try {
    process.umask(0o077);
    if (demo) {
      process.env.AQUAOPS_PUSH_ENABLED = 'false';
      const db = openDatabase(databasePath);
      const seeded = db.prepare('SELECT 1 FROM organizations WHERE id = ?').get('org-clearwater-demo');
      db.close();
      if (!seeded) seedClearwaterDemo(databasePath);
    }
    api = createApp({
      databasePath,
      desktopKey: key,
      organizationSignup: demo ? 'disabled' : 'first'
    });
    listener = api.listen(0, '127.0.0.1', () => {
      parent.postMessage({ type: 'ready', port: listener.address().port });
    });
    listener.once('error', () => void stop(1));
  } catch (error) {
    if (process.env.AQUAOPS_DESKTOP_DEBUG === 'true') console.error(error);
    const code = typeof error.code === 'string' && /^[A-Z0-9_]+$/.test(error.code)
      ? error.code : 'WORKSPACE_START_FAILED';
    parent.postMessage({ type: 'error', code });
    void stop(1);
  }
}

if (!parent) throw new Error('The desktop worker requires an AquaOps desktop process.');
parent.on('message', ({ data }) => {
  if (data?.type === 'start') start(data);
  if (data?.type === 'stop') void stop();
});
