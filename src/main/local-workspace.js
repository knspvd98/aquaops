const fs = require('node:fs/promises');
const path = require('node:path');
const { randomBytes } = require('node:crypto');

const LOCAL = { id: 'local', kind: 'local' };
const DEMO = { id: 'demo', kind: 'demo' };
const START_TIMEOUT = 15_000;
const STOP_TIMEOUT = 6_000;

function remoteProfile(input, normalize = false) {
  const url = new URL(String(input?.url || '').trim());
  const localHttp = url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if ((!localHttp && url.protocol !== 'https:') || url.username || url.password || url.search || url.hash) {
    throw new Error('INVALID_ADDRESS');
  }
  const address = url.href.replace(/\/$/, '');
  const id = normalize ? 'remote-' + randomBytes(12).toString('hex') : input.id;
  if (!/^remote-[a-f0-9]{24}$/.test(id)) throw new Error('INVALID_ADDRESS');
  return { id, kind: 'remote', name: String(input.name || url.host).trim().slice(0, 80) || url.host, url: address };
}

function createLocalWorkspace({ directory, workerPath, fork, forcedUrl }) {
  const logPath = path.join(directory, 'workspace.log');
  const configPath = path.join(directory, 'connections.json');
  const forced = forcedUrl ? { id: 'external', kind: 'external', url: forcedUrl } : null;
  let worker = null;
  let workerConnection = null;
  let sequence = Promise.resolve();
  let closing = false;

  async function log(event, kind, code = '') {
    try {
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      const size = await fs.stat(logPath).then((info) => info.size, () => 0);
      if (size > 64 * 1024) await fs.rename(logPath, logPath + '.previous');
      await fs.appendFile(logPath, JSON.stringify({ time: new Date().toISOString(), event, kind, code }) + '\n', { mode: 0o600 });
    } catch { /* The parent also reports startup status in the UI. */ }
  }

  async function readConfig() {
    let saved;
    try {
      saved = JSON.parse(await fs.readFile(configPath, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error('PROFILE_UNREADABLE');
    }
    const profiles = Array.isArray(saved?.profiles) ? saved.profiles.map((profile) => remoteProfile(profile)) : [];
    const active = [LOCAL, DEMO, ...profiles].find(({ id }) => id === saved?.active) || LOCAL;
    return { active, profiles };
  }

  async function saveConfig(active, profiles) {
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const temporary = configPath + '.tmp';
    await fs.writeFile(temporary, JSON.stringify({ active, profiles }), { mode: 0o600 });
    await fs.rename(temporary, configPath);
  }

  function runExclusive(callback) {
    const result = sequence.then(callback, callback);
    sequence = result.catch(() => {});
    return result;
  }

  async function stopWorker() {
    if (!worker) return;
    const current = worker;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        current.kill();
        reject(new Error('WORKSPACE_STOP_FAILED'));
      }, STOP_TIMEOUT);
      current.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      current.postMessage({ type: 'stop' });
    });
  }

  async function connect(profile) {
    if (['external', 'remote'].includes(profile.kind)) {
      await stopWorker();
      return profile;
    }
    if (workerConnection?.id === profile.id) return workerConnection;
    await stopWorker();
    const demo = profile.kind === 'demo';
    const databasePath = path.join(directory, 'workspaces', profile.kind, 'aquaops.sqlite');
    const key = randomBytes(32).toString('hex');
    const debug = process.env.AQUAOPS_DESKTOP_DEBUG === 'true';
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('AQUAOPS_')));
    if (debug) env.AQUAOPS_DESKTOP_DEBUG = 'true';
    const instance = fork(workerPath, [], { env, serviceName: 'AquaOps Local Workspace', stdio: debug ? 'pipe' : 'ignore' });
    if (debug) instance.stderr?.on('data', (chunk) => process.stderr.write(chunk));
    worker = instance;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        void log('start_timeout', profile.kind);
        instance.kill();
        reject(new Error('WORKSPACE_START_TIMEOUT'));
      }, START_TIMEOUT);
      instance.once('exit', (code) => {
        void log('worker_exit', profile.kind, String(code));
        clearTimeout(timer);
        if (worker === instance) {
          worker = null;
          workerConnection = null;
        }
        reject(new Error('WORKSPACE_STOPPED'));
      });
      instance.on('message', (message) => {
        if (message?.type === 'error') {
          void log('start_error', profile.kind, message.code);
          clearTimeout(timer);
          reject(new Error(message.code));
        }
        if (message?.type === 'ready' && Number.isInteger(message.port)) {
          clearTimeout(timer);
          void log('worker_ready', profile.kind);
          workerConnection = { ...profile, url: 'http://127.0.0.1:' + message.port, key };
          resolve(workerConnection);
        }
      });
      instance.postMessage({ type: 'start', databasePath, demo, key });
    });
  }

  async function testProfile(input) {
    if (forced) throw new Error('PROFILE_MANAGED');
    const profile = remoteProfile(input, true);
    let response;
    try {
      response = await fetch(profile.url + '/health', {
        signal: AbortSignal.timeout(5000), redirect: 'error', headers: { Origin: 'null' }
      });
    } catch {
      throw new Error('SERVER_UNREACHABLE');
    }
    const health = await response.json().catch(() => null);
    if (!response.ok || health?.status !== 'ok' || health?.storage !== 'sqlite' ||
        (health?.apiVersion ?? 1) !== 1 || !Number.isInteger(health?.schemaVersion) || health.schemaVersion < 20) {
      throw new Error('INCOMPATIBLE_SERVER');
    }
    if (response.headers.get('access-control-allow-origin') !== 'null') throw new Error('DESKTOP_ORIGIN_DISABLED');
    return { profile, version: String(health.version || '').slice(0, 24), schemaVersion: health.schemaVersion };
  }

  return {
    current: () => runExclusive(async () => {
      if (closing) throw new Error('WORKSPACE_STOPPED');
      if (forced) return forced;
      return connect((await readConfig()).active);
    }),
    list: async () => forced ? [] : (await readConfig()).profiles,
    test: testProfile,
    select: (input) => runExclusive(async () => {
      if (closing || forced) throw new Error('PROFILE_MANAGED');
      const config = await readConfig();
      let profile;
      if (input?.id) {
        profile = [LOCAL, DEMO, ...config.profiles].find(({ id }) => id === input.id);
        if (!profile) throw new Error('INVALID_ADDRESS');
        if (profile.kind === 'remote') await testProfile(profile);
      } else {
        const tested = await testProfile(input);
        profile = config.profiles.find(({ url }) => url === tested.profile.url) || tested.profile;
        if (!config.profiles.some(({ id }) => id === profile.id)) config.profiles.push(profile);
      }
      // Launch first so a failed selection does not replace the saved default.
      const connection = await connect(profile);
      await saveConfig(profile.id, config.profiles);
      return { id: connection.id };
    }),
    stop: () => {
      closing = true;
      return runExclusive(stopWorker);
    }
  };
}

module.exports = { createLocalWorkspace };
