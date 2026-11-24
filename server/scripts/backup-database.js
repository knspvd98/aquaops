const fs = require('node:fs');
const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '../../.env'), quiet: true });
const { openDatabase } = require('../db');

function backupTarget(argument) {
  if (argument) return path.resolve(argument);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const directory = path.resolve(process.env.AQUAOPS_BACKUP_PATH || path.join(__dirname, '../backups'));
  return path.join(directory, `aquaops-${stamp}.db`);
}

async function run() {
  const target = backupTarget(process.argv[2]);
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  if (fs.existsSync(target)) throw new Error('Backup target already exists; choose a new file path.');
  const db = openDatabase();
  try {
    const verification = db.prepare('PRAGMA quick_check').get();
    if (verification.quick_check !== 'ok') throw new Error('The source database did not pass SQLite quick_check.');
    await db.backup(target);
    fs.chmodSync(target, 0o600);
    console.log(`Backup created: ${target}`);
  } finally {
    db.close();
  }
}

run().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
