const fs = require('node:fs/promises');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');

const root = path.resolve(__dirname, '..');
const source = path.join(root, 'server');
const target = path.join(root, '.desktop-runtime', 'server');

async function prepare() {
  const stamp = path.join(target, 'node_modules', '.aquaops-runtime');
  const sqliteDirectory = path.join(target, 'node_modules', 'better-sqlite3');
  const lock = await fs.readFile(path.join(source, 'package-lock.json'));
  const runtime = createHash('sha256').update(lock).digest('hex');
  const reusable = await fs.readFile(stamp, 'utf8').catch(() => '') === runtime &&
    await fs.stat(sqliteDirectory).then(() => true, () => false);
  await fs.mkdir(target, { recursive: true });
  for (const entry of await fs.readdir(source, { withFileTypes: true })) {
    if (entry.name.endsWith('.js') || ['package.json', 'package-lock.json'].includes(entry.name)) {
      await fs.copyFile(path.join(source, entry.name), path.join(target, entry.name));
    }
  }
  for (const name of ['lib', 'domains', 'gis', 'incidents', 'scripts']) {
    const destination = path.join(target, name);
    await fs.rm(destination, { recursive: true, force: true });
    await fs.cp(path.join(source, name), destination, {
      recursive: true,
      filter: (file) => !['__pycache__', '.DS_Store'].includes(path.basename(file))
    });
  }
  if (!reusable) {
    const npm = process.env.npm_execpath;
    if (!npm) throw new Error('Run this preparation through npm.');
    execFileSync(process.execPath, [npm, 'ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: target, stdio: 'inherit' });
    await fs.writeFile(stamp, runtime);
  }
}

prepare().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
