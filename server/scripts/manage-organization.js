const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '../../.env'), quiet: true });
const { openDatabase } = require('../db');

const [command = 'list', slugArg, ...optionArgs] = process.argv.slice(2);
const options = Object.fromEntries(optionArgs
  .filter((item) => item.startsWith('--') && item.includes('='))
  .map((item) => {
    const separator = item.indexOf('=');
    return [item.slice(2, separator), item.slice(separator + 1).trim()];
  }));

function usage() {
  console.error('Usage:');
  console.error('  npm run organization:manage -- list');
  console.error('  npm run organization:manage -- show <slug>');
  console.error('  npm run organization:manage -- update <slug> [--name=Name] [--plan=trial|standard|enterprise] [--status=active|suspended]');
}

function organizationSummary(db, slug) {
  return db.prepare(`
    SELECT organizations.id, organizations.name, organizations.slug,
      organizations.status, organizations.plan, organizations.created_at,
      COUNT(DISTINCT users.id) AS users,
      COUNT(DISTINCT work_orders.id) AS work_orders
    FROM organizations
    LEFT JOIN users ON users.organization_id = organizations.id
    LEFT JOIN work_orders ON work_orders.organization_id = organizations.id
    WHERE organizations.slug = ?
    GROUP BY organizations.id
  `).get(slug);
}

const db = openDatabase();

try {
  if (command === 'list') {
    const rows = db.prepare(`
      SELECT organizations.name, organizations.slug, organizations.status,
        organizations.plan, COUNT(DISTINCT users.id) AS users
      FROM organizations
      LEFT JOIN users ON users.organization_id = organizations.id
      GROUP BY organizations.id
      ORDER BY organizations.name COLLATE NOCASE
    `).all();
    console.table(rows);
  } else if (command === 'show') {
    if (!slugArg) throw new Error('Organization slug is required.');
    const row = organizationSummary(db, slugArg);
    if (!row) throw new Error('Organization not found.');
    console.table([row]);
  } else if (command === 'update') {
    if (!slugArg) throw new Error('Organization slug is required.');
    const existing = db.prepare('SELECT * FROM organizations WHERE slug = ?').get(slugArg);
    if (!existing) throw new Error('Organization not found.');
    if (!Object.keys(options).every((key) => ['name', 'plan', 'status'].includes(key))) {
      throw new Error('Unknown option. Only --name, --plan, and --status are supported.');
    }
    const name = options.name || existing.name;
    const plan = options.plan || existing.plan;
    const status = options.status || existing.status;
    if (!name || name.length > 120) throw new Error('Name must be between 1 and 120 characters.');
    if (!['trial', 'standard', 'enterprise'].includes(plan)) throw new Error('Invalid plan.');
    if (!['active', 'suspended'].includes(status)) throw new Error('Invalid status.');
    const now = new Date().toISOString();
    db.transaction(() => {
      db.prepare(`
        UPDATE organizations SET name = ?, plan = ?, status = ?, updated_at = ? WHERE id = ?
      `).run(name, plan, status, now, existing.id);
      if (status === 'suspended') {
        db.prepare(`
          DELETE FROM sessions WHERE user_id IN (
            SELECT id FROM users WHERE organization_id = ?
          )
        `).run(existing.id);
      }
    })();
    console.table([organizationSummary(db, slugArg)]);
  } else {
    usage();
    process.exitCode = 1;
  }
} catch (error) {
  console.error(error.message);
  usage();
  process.exitCode = 1;
} finally {
  db.close();
}
