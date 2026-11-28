const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const Database = require('better-sqlite3');
require('dotenv').config({ path: path.resolve(__dirname, '../../.env'), quiet: true });
const { openDatabase } = require('../db');

function backupTarget(argument) {
  if (argument) return path.resolve(argument);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const directory = path.resolve(process.env.AQUAOPS_BACKUP_PATH || path.join(__dirname, '../backups'));
  return path.join(directory, `aquaops-${stamp}.db`);
}

async function run() {
  process.umask(0o077);
  const target = backupTarget(process.argv[2]);
  const pending = target + '.' + randomUUID();
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  if (fs.existsSync(target)) throw new Error('Backup target already exists; choose a new file path.');
  const db = openDatabase();
  try {
    const verification = db.prepare('PRAGMA quick_check').get();
    if (verification.quick_check !== 'ok') throw new Error('The source database did not pass SQLite quick_check.');
    await db.backup(pending);
    const restored = new Database(pending, { fileMustExist: true });
    try {
      restored.pragma('journal_mode = DELETE');
      const valid = restored.pragma('quick_check', { simple: true }) === 'ok' && !restored.pragma('foreign_key_check').length;
      if (!valid) throw new Error('The backup did not pass SQLite integrity validation.');
    } finally {
      restored.close();
    }
    fs.chmodSync(pending, 0o600);
    fs.linkSync(pending, target);
    console.log(`Backup verified: ${target}`);
  } finally {
    db.close();
    for (const temporary of [pending, pending + '-shm', pending + '-wal']) {
      fs.rmSync(temporary, { force: true });
    }
  }
}

run().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
