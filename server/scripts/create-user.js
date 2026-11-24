const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '../../.env'), quiet: true });
const { randomBytes, randomUUID } = require('node:crypto');
const { DEFAULT_ORGANIZATION, openDatabase } = require('../db');
const { hashPassword } = require('../security');

const [emailArg, roleArg = 'dispatcher', ...rawNameParts] = process.argv.slice(2);
const roles = new Set(['crew', 'dispatcher', 'supervisor', 'admin']);
const crewArgument = rawNameParts.find((part) => part.startsWith('--crew='));
const crewId = crewArgument ? crewArgument.slice('--crew='.length) : null;
const organizationArgument = rawNameParts.find((part) => part.startsWith('--org='));
const organizationSlug = organizationArgument ? organizationArgument.slice('--org='.length) : DEFAULT_ORGANIZATION.slug;
const nameParts = rawNameParts.filter((part) => !part.startsWith('--crew=') && !part.startsWith('--org='));

if (!emailArg || !roles.has(roleArg)) {
  console.error('Usage: npm run user:create -- email@example.com dispatcher "Display Name"');
  console.error('Crew:  npm run user:create -- crew@example.com crew "Crew Lead" --crew=crew-central');
  console.error('Tenant: add --org=workspace-id to create the account inside another organization.');
  process.exit(1);
}

const email = emailArg.trim().toLowerCase();
const displayName = nameParts.join(' ').trim() || email.split('@')[0];
const temporaryPassword = `Aq!${randomBytes(12).toString('base64url')}`;
const now = new Date().toISOString();
const db = openDatabase();

try {
  const organization = db.prepare(`
    SELECT id FROM organizations WHERE slug = ? AND status = 'active'
  `).get(organizationSlug);
  if (!organization) throw new Error('Organization not found. Check --org=<workspace-id>.');
  if (roleArg === 'crew' && (!crewId || !db.prepare(`
    SELECT id FROM crews WHERE id = ? AND organization_id = ?
  `).get(crewId, organization.id))) {
    throw new Error('Crew accounts require a valid --crew=<crew-id> argument.');
  }
  db.prepare(`
    INSERT INTO users (
      id, email, password_hash, display_name, role, crew_id, must_change_password,
      created_at, updated_at, organization_id
    ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
  `).run(
    randomUUID(), email, hashPassword(temporaryPassword), displayName,
    roleArg, crewId, now, now, organization.id
  );
  console.log(`Created ${roleArg} account for ${email}`);
  console.log(`Temporary password: ${temporaryPassword}`);
  console.log('Share it through a secure channel and change it after first sign-in.');
} catch (error) {
  console.error(error.code === 'SQLITE_CONSTRAINT_UNIQUE' ? 'That email already exists.' : error.message);
  process.exitCode = 1;
} finally {
  db.close();
}
