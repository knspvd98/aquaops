const Database = require('better-sqlite3');
const fs = require('node:fs');
const path = require('node:path');
const { SCHEMA_VERSION } = require('./lib/schema-version');
const { canonicalAddressKey, classifyDistrictGroup } = require('./gis/address-match');

function databasePath() {
  return process.env.AQUAOPS_DB_PATH || path.join(__dirname, 'data', 'aquaops.db');
}

const DEFAULT_ORGANIZATION = Object.freeze({
  id: 'org-default',
  name: 'Demo Water Utility',
  slug: 'demo-water'
});

function hasColumn(db, table, column) {
  return db.prepare(`PRAGMA table_info(${table})`).all().some((item) => item.name === column);
}

function addOrganizationColumn(db, table) {
  if (!hasColumn(db, table, 'organization_id')) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN organization_id TEXT NOT NULL DEFAULT '${DEFAULT_ORGANIZATION.id}'`);
  }
}

function applyVersionedMigrations(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS organizations (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE COLLATE NOCASE,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
      plan TEXT NOT NULL DEFAULT 'trial' CHECK (plan IN ('trial', 'standard', 'enterprise')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS organization_settings (
      organization_id TEXT PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
      config_json TEXT NOT NULL,
      updated_by TEXT NOT NULL REFERENCES users(id),
      updated_at TEXT NOT NULL
    );
  `);
  const now = new Date().toISOString();
  db.prepare(`
    INSERT OR IGNORE INTO organizations (id, name, slug, status, plan, created_at, updated_at)
    VALUES (?, ?, ?, 'active', 'trial', ?, ?)
  `).run(DEFAULT_ORGANIZATION.id, DEFAULT_ORGANIZATION.name, DEFAULT_ORGANIZATION.slug, now, now);

  let version = db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get().version || 0;
  if (version < 1) {
    const migrateTenancy = db.transaction(() => {
      ['users', 'crews', 'work_orders', 'support_threads', 'audit_events', 'outages']
        .forEach((table) => addOrganizationColumn(db, table));
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_users_organization ON users(organization_id, role, account_status);
        CREATE INDEX IF NOT EXISTS idx_crews_organization ON crews(organization_id, status);
        CREATE INDEX IF NOT EXISTS idx_work_orders_organization ON work_orders(organization_id, status, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_support_threads_organization ON support_threads(organization_id, status, updated_at DESC);
        CREATE INDEX IF NOT EXISTS idx_audit_organization ON audit_events(organization_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_outages_organization ON outages(organization_id, status, start_at DESC);
      `);
      const legacy = db.prepare('SELECT * FROM workspace_settings WHERE id = 1').get();
      if (legacy) {
        db.prepare(`
          INSERT OR IGNORE INTO organization_settings (organization_id, config_json, updated_by, updated_at)
          VALUES (?, ?, ?, ?)
        `).run(DEFAULT_ORGANIZATION.id, legacy.config_json, legacy.updated_by, legacy.updated_at);
      }
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (1, ?, ?)')
        .run('organization tenancy', now);
    });
    migrateTenancy();
    version = 1;
  }
  if (version < 2) {
    const migrateAssets = db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS network_assets (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
          asset_code TEXT NOT NULL,
          type TEXT NOT NULL,
          name TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'operational',
          condition TEXT NOT NULL DEFAULT 'unknown',
          address TEXT NOT NULL DEFAULT '',
          latitude REAL,
          longitude REAL,
          installed_at TEXT NOT NULL DEFAULT '',
          last_inspected_at TEXT NOT NULL DEFAULT '',
          next_service_at TEXT NOT NULL DEFAULT '',
          notes TEXT NOT NULL DEFAULT '',
          created_by TEXT NOT NULL REFERENCES users(id),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE (organization_id, asset_code)
        );

        CREATE TABLE IF NOT EXISTS asset_events (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
          asset_id TEXT NOT NULL REFERENCES network_assets(id) ON DELETE CASCADE,
          event_type TEXT NOT NULL,
          summary TEXT NOT NULL,
          details TEXT NOT NULL DEFAULT '',
          performed_at TEXT NOT NULL,
          author_id TEXT NOT NULL REFERENCES users(id),
          created_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_assets_organization ON network_assets(organization_id, type, status);
        CREATE INDEX IF NOT EXISTS idx_assets_service ON network_assets(organization_id, next_service_at);
        CREATE INDEX IF NOT EXISTS idx_asset_events_asset ON asset_events(organization_id, asset_id, performed_at DESC);
      `);
      if (!hasColumn(db, 'work_orders', 'asset_id')) {
        db.exec('ALTER TABLE work_orders ADD COLUMN asset_id TEXT');
      }
      db.exec('CREATE INDEX IF NOT EXISTS idx_work_orders_asset ON work_orders(organization_id, asset_id, status)');
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (2, ?, ?)')
        .run('network asset registry', now);
    });
    migrateAssets();
    version = 2;
  }
  if (version < 3) {
    const migrateDispatchOwnership = db.transaction(() => {
      if (!hasColumn(db, 'work_orders', 'assigned_dispatcher_id')) {
        db.exec('ALTER TABLE work_orders ADD COLUMN assigned_dispatcher_id TEXT');
      }
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_work_orders_dispatcher
          ON work_orders(organization_id, assigned_dispatcher_id, status);
      `);
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (3, ?, ?)')
        .run('dispatcher ownership and routing', now);
    });
    migrateDispatchOwnership();
    version = 3;
  }
  if (version < 4) {
    const migratePushNotifications = db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS push_subscriptions (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          provider TEXT NOT NULL DEFAULT 'expo',
          push_token TEXT NOT NULL UNIQUE,
          platform TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user
          ON push_subscriptions(organization_id, user_id);
      `);
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (4, ?, ?)')
        .run('mobile push subscriptions', now);
    });
    migratePushNotifications();
    version = 4;
  }
  if (version < 5) {
    const migrateIdempotentIntake = db.transaction(() => {
      if (!hasColumn(db, 'work_orders', 'client_request_id')) {
        db.exec('ALTER TABLE work_orders ADD COLUMN client_request_id TEXT');
      }
      db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_work_orders_client_request
          ON work_orders(organization_id, created_by, client_request_id)
          WHERE client_request_id IS NOT NULL;
      `);
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (5, ?, ?)')
        .run('idempotent mobile intake', now);
    });
    migrateIdempotentIntake();
    version = 5;
  }
  if (version < 6) {
    const migrateServiceAccounts = db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS service_accounts (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
          account_number TEXT NOT NULL COLLATE NOCASE,
          customer_name TEXT NOT NULL COLLATE NOCASE,
          customer_type TEXT NOT NULL DEFAULT 'household'
            CHECK (customer_type IN ('household', 'business', 'government')),
          status TEXT NOT NULL DEFAULT 'active'
            CHECK (status IN ('active', 'past_due', 'disconnected', 'closed')),
          service_address TEXT NOT NULL COLLATE NOCASE,
          district TEXT NOT NULL DEFAULT '' COLLATE NOCASE,
          phone TEXT NOT NULL DEFAULT '',
          email TEXT NOT NULL DEFAULT '' COLLATE NOCASE,
          contact_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
          balance_cents INTEGER NOT NULL DEFAULT 0,
          meter_serial TEXT NOT NULL DEFAULT '' COLLATE NOCASE,
          meter_reading REAL,
          last_read_at TEXT NOT NULL DEFAULT '',
          latitude REAL,
          longitude REAL,
          created_by TEXT NOT NULL REFERENCES users(id),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE (organization_id, account_number)
        );

        CREATE INDEX IF NOT EXISTS idx_service_accounts_number
          ON service_accounts(organization_id, account_number);
        CREATE INDEX IF NOT EXISTS idx_service_accounts_customer
          ON service_accounts(organization_id, customer_name);
        CREATE INDEX IF NOT EXISTS idx_service_accounts_address
          ON service_accounts(organization_id, service_address);
        CREATE INDEX IF NOT EXISTS idx_service_accounts_status
          ON service_accounts(organization_id, status, updated_at DESC);
        CREATE INDEX IF NOT EXISTS idx_service_accounts_contact
          ON service_accounts(organization_id, contact_user_id);
      `);
      if (!hasColumn(db, 'work_orders', 'service_account_id')) {
        db.exec('ALTER TABLE work_orders ADD COLUMN service_account_id TEXT');
      }
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_work_orders_service_account
          ON work_orders(organization_id, service_account_id, created_at DESC);
      `);
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (6, ?, ?)')
        .run('customer service accounts', now);
    });
    migrateServiceAccounts();
    version = 6;
  }
  if (version < 7) {
    const migrateServiceAccountSearch = db.transaction(() => {
      db.exec(`
        CREATE VIRTUAL TABLE IF NOT EXISTS service_account_search USING fts5(
          account_id UNINDEXED,
          organization_id UNINDEXED,
          account_number,
          customer_name,
          service_address,
          phone,
          email,
          meter_serial,
          tokenize = 'unicode61'
        );

        CREATE TRIGGER IF NOT EXISTS service_accounts_search_insert
        AFTER INSERT ON service_accounts BEGIN
          INSERT INTO service_account_search (
            account_id, organization_id, account_number, customer_name,
            service_address, phone, email, meter_serial
          ) VALUES (
            new.id, new.organization_id, new.account_number, new.customer_name,
            new.service_address, new.phone, new.email, new.meter_serial
          );
        END;

        CREATE TRIGGER IF NOT EXISTS service_accounts_search_update
        AFTER UPDATE ON service_accounts BEGIN
          DELETE FROM service_account_search WHERE account_id = old.id;
          INSERT INTO service_account_search (
            account_id, organization_id, account_number, customer_name,
            service_address, phone, email, meter_serial
          ) VALUES (
            new.id, new.organization_id, new.account_number, new.customer_name,
            new.service_address, new.phone, new.email, new.meter_serial
          );
        END;

        CREATE TRIGGER IF NOT EXISTS service_accounts_search_delete
        AFTER DELETE ON service_accounts BEGIN
          DELETE FROM service_account_search WHERE account_id = old.id;
        END;

        INSERT INTO service_account_search (
          account_id, organization_id, account_number, customer_name,
          service_address, phone, email, meter_serial
        )
        SELECT id, organization_id, account_number, customer_name,
          service_address, phone, email, meter_serial
        FROM service_accounts;
      `);
      db.prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (7, ?, ?)')
        .run('indexed service account search', now);
    });
    migrateServiceAccountSearch();
  }
  if (version < 8) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE gis_addresses (
          organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
          address TEXT NOT NULL, district TEXT NOT NULL,
          address_key TEXT NOT NULL, district_key TEXT NOT NULL,
          lat REAL NOT NULL CHECK(lat BETWEEN -90 AND 90),
          lng REAL NOT NULL CHECK(lng BETWEEN -180 AND 180),
          PRIMARY KEY (organization_id, address_key, district_key, lat, lng)
        );
        CREATE INDEX gis_latitude ON gis_addresses(organization_id, lat);
      `);
      db.prepare('INSERT INTO schema_migrations VALUES (8, ?, ?)').run('district address catalog', now);
    })();
  }
  if (version < 9) {
    db.transaction(() => {
      db.exec(`
        CREATE TABLE resident_reports (
          id TEXT PRIMARY KEY, work_order_id TEXT NOT NULL REFERENCES work_orders(id),
          actor_id TEXT NOT NULL REFERENCES users(id), submission_key TEXT NOT NULL,
          address TEXT NOT NULL, summary TEXT NOT NULL, created_at TEXT NOT NULL,
          UNIQUE(actor_id, submission_key)
        );
        CREATE INDEX resident_reports_by_order ON resident_reports(work_order_id, created_at DESC);
      `);
      db.prepare('INSERT INTO schema_migrations VALUES (9, ?, ?)').run('related resident reports', now);
    })();
  }
  if (version < 10) {
    db.transaction(() => {
      db.exec(fs.readFileSync(path.join(__dirname, 'incidents/schema.sql'), 'utf8'));
      db.prepare('INSERT INTO schema_migrations VALUES (10, ?, ?)').run('incidents and restoration register', now);
    })();
  }
  if (version < 11) {
    db.transaction(() => {
      db.exec(`
        ALTER TABLE work_orders ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
        CREATE TRIGGER work_order_revision AFTER UPDATE ON work_orders
        WHEN NEW.revision = OLD.revision
        BEGIN UPDATE work_orders SET revision = OLD.revision + 1 WHERE id = NEW.id; END;
      `);
      db.prepare('INSERT INTO schema_migrations VALUES (11, ?, ?)').run('work order revisions', now);
    })();
    version = 11;
  }
  if (version < 12) {
    db.transaction(() => {
      const incidentColumns = [
        ['reference', "TEXT NOT NULL DEFAULT ''"],
        ['description', "TEXT NOT NULL DEFAULT ''"],
        ['category', "TEXT NOT NULL DEFAULT 'Leak'"],
        ['priority', "TEXT NOT NULL DEFAULT 'normal'"],
        ['status', "TEXT NOT NULL DEFAULT 'reported'"],
        ['responsible_dispatcher_id', 'TEXT REFERENCES users(id) ON DELETE SET NULL'],
        ['address', "TEXT NOT NULL DEFAULT ''"],
        ['district', "TEXT NOT NULL DEFAULT ''"],
        ['latitude', 'REAL'],
        ['longitude', 'REAL'],
        ['estimated_resolution_at', "TEXT NOT NULL DEFAULT ''"],
        ['actual_resolution_at', 'TEXT'],
        ['root_cause', "TEXT NOT NULL DEFAULT ''"],
        ['resolution_summary', "TEXT NOT NULL DEFAULT ''"],
        ['updated_at', "TEXT NOT NULL DEFAULT ''"]
      ];
      for (const [column, definition] of incidentColumns) {
        if (!hasColumn(db, 'incidents', column)) {
          db.exec(`ALTER TABLE incidents ADD COLUMN ${column} ${definition}`);
        }
      }
      db.exec(`
        UPDATE incidents
        SET reference = 'INC-' || substr(replace(created_at, '-', ''), 1, 8) || '-' || upper(substr(replace(id, '-', ''), 1, 6))
        WHERE reference = '';
        UPDATE incidents SET status = 'closed', actual_resolution_at = COALESCE(actual_resolution_at, closed_at)
        WHERE closed_at IS NOT NULL AND status = 'reported';
        UPDATE incidents SET updated_at = created_at WHERE updated_at = '';

        CREATE UNIQUE INDEX IF NOT EXISTS idx_incidents_org_ref ON incidents(organization_id, reference);
        CREATE INDEX IF NOT EXISTS idx_incidents_org_status ON incidents(organization_id, status, priority, created_at DESC);

        CREATE TABLE IF NOT EXISTS incident_assets (
          incident_id TEXT NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
          asset_id TEXT NOT NULL REFERENCES network_assets(id) ON DELETE CASCADE,
          linked_by TEXT NOT NULL REFERENCES users(id),
          linked_at TEXT NOT NULL,
          PRIMARY KEY (incident_id, asset_id)
        );
        CREATE INDEX IF NOT EXISTS idx_incident_assets_asset ON incident_assets(asset_id);
      `);
      db.prepare('INSERT INTO schema_migrations VALUES (12, ?, ?)').run('full incident lifecycle and assets', now);
    })();
    version = 12;
  }
  if (version < 13) {
    db.pragma('foreign_keys = OFF');
    try {
      db.transaction(() => {
        db.exec(`
          CREATE TABLE outages_v13 (
            id TEXT PRIMARY KEY,
            organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
            incident_id TEXT REFERENCES incidents(id),
            linked_work_order_id TEXT REFERENCES work_orders(id) ON DELETE SET NULL,
            title TEXT NOT NULL,
            address TEXT NOT NULL,
            reason TEXT NOT NULL DEFAULT '',
            outage_type TEXT NOT NULL DEFAULT 'emergency' CHECK (outage_type IN ('emergency', 'planned')),
            status TEXT NOT NULL CHECK (status IN ('scheduled', 'active', 'resolved', 'cancelled')),
            impacted_customers INTEGER NOT NULL DEFAULT 0 CHECK (impacted_customers >= 0),
            start_at TEXT NOT NULL,
            scheduled_start_at TEXT NOT NULL DEFAULT '',
            actual_start_at TEXT NOT NULL DEFAULT '',
            estimated_restore_at TEXT NOT NULL DEFAULT '',
            revised_restore_at TEXT NOT NULL DEFAULT '',
            actual_restore_at TEXT NOT NULL DEFAULT '',
            affected_districts TEXT NOT NULL DEFAULT '[]',
            cancelled_at TEXT,
            cancellation_reason TEXT NOT NULL DEFAULT '',
            latitude REAL,
            longitude REAL,
            revision INTEGER NOT NULL DEFAULT 1,
            created_by TEXT NOT NULL REFERENCES users(id),
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );

          INSERT INTO outages_v13 (
            id, organization_id, incident_id, title, address, reason, outage_type, status,
            impacted_customers, start_at, scheduled_start_at, actual_start_at,
            estimated_restore_at, revised_restore_at, actual_restore_at, affected_districts,
            latitude, longitude, revision, created_by, created_at, updated_at
          )
          SELECT
            id, organization_id, incident_id, title, address, reason,
            CASE WHEN status = 'scheduled' THEN 'planned' ELSE 'emergency' END,
            status,
            impacted_customers, start_at,
            CASE WHEN status = 'scheduled' THEN start_at ELSE '' END,
            CASE WHEN status IN ('active', 'resolved') THEN start_at ELSE '' END,
            estimated_restore_at, '',
            CASE WHEN status = 'resolved' THEN updated_at ELSE '' END,
            '[]',
            latitude, longitude, 1, created_by, created_at, updated_at
          FROM outages;

          DROP TABLE outages;
          ALTER TABLE outages_v13 RENAME TO outages;

          CREATE INDEX IF NOT EXISTS idx_outages_status ON outages(status, start_at DESC);
          CREATE INDEX IF NOT EXISTS idx_outages_organization ON outages(organization_id, status, start_at DESC);
          CREATE INDEX IF NOT EXISTS incident_outages ON outages(incident_id);
          CREATE INDEX IF NOT EXISTS idx_outages_work_order ON outages(linked_work_order_id);

          CREATE TRIGGER IF NOT EXISTS outage_revision AFTER UPDATE ON outages
          WHEN NEW.revision = OLD.revision
          BEGIN UPDATE outages SET revision = OLD.revision + 1 WHERE id = NEW.id; END;

          CREATE TABLE IF NOT EXISTS outage_notifications (
            id TEXT PRIMARY KEY,
            outage_id TEXT NOT NULL REFERENCES outages(id) ON DELETE CASCADE,
            organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
            channel TEXT NOT NULL DEFAULT 'in_app',
            kind TEXT NOT NULL DEFAULT 'status_update',
            recipient_count INTEGER NOT NULL DEFAULT 0,
            summary TEXT NOT NULL,
            sent_by TEXT NOT NULL REFERENCES users(id),
            sent_at TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS idx_outage_notifications ON outage_notifications(outage_id, sent_at DESC);
        `);
        db.prepare('INSERT INTO schema_migrations VALUES (13, ?, ?)').run('outage lifecycle and notification history', now);
      })();
    } finally {
      db.pragma('foreign_keys = ON');
    }
    const fkViolations = db.pragma('foreign_key_check');
    if (fkViolations.length) {
      throw new Error(`Foreign key check failed after migration 13: ${JSON.stringify(fkViolations)}`);
    }
    version = 13;
  }
  if (version < 14) {
    db.transaction(() => {
      const workOrderColumns = [
        ['resolved_at', 'TEXT'],
        ['closed_at', 'TEXT'],
        ['resolution_notes', "TEXT NOT NULL DEFAULT ''"],
        ['materials_used', "TEXT NOT NULL DEFAULT ''"],
        ['due_at', "TEXT NOT NULL DEFAULT ''"],
        ['district', "TEXT NOT NULL DEFAULT ''"]
      ];
      for (const [column, definition] of workOrderColumns) {
        if (!hasColumn(db, 'work_orders', column)) {
          db.exec(`ALTER TABLE work_orders ADD COLUMN ${column} ${definition}`);
        }
      }
      const crewColumns = [
        ['shift_name', "TEXT NOT NULL DEFAULT 'Day shift'"],
        ['shift_start', "TEXT NOT NULL DEFAULT '08:00'"],
        ['shift_end', "TEXT NOT NULL DEFAULT '20:00'"],
        ['home_district', "TEXT NOT NULL DEFAULT ''"]
      ];
      for (const [column, definition] of crewColumns) {
        if (!hasColumn(db, 'crews', column)) {
          db.exec(`ALTER TABLE crews ADD COLUMN ${column} ${definition}`);
        }
      }
      db.exec(`
        UPDATE work_orders SET resolved_at = updated_at WHERE status IN ('resolved', 'closed') AND resolved_at IS NULL;
        UPDATE work_orders SET closed_at = updated_at WHERE status = 'closed' AND closed_at IS NULL;

        CREATE TABLE IF NOT EXISTS work_order_checklist (
          id TEXT PRIMARY KEY,
          work_order_id TEXT NOT NULL REFERENCES work_orders(id) ON DELETE CASCADE,
          organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
          label TEXT NOT NULL,
          completed INTEGER NOT NULL DEFAULT 0,
          completed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
          completed_at TEXT,
          sort_order INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_wo_checklist ON work_order_checklist(work_order_id, sort_order);

        CREATE TABLE IF NOT EXISTS intake_drafts (
          organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          draft_key TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          PRIMARY KEY (organization_id, user_id, draft_key)
        );
        CREATE INDEX IF NOT EXISTS idx_intake_drafts_expiry ON intake_drafts(expires_at);
      `);
      db.prepare('INSERT INTO schema_migrations VALUES (14, ?, ?)').run('checklists, persistent drafts, and crew shifts', now);
    })();
    version = 14;
  }
  if (version < 15) {
    db.transaction(() => {
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_incident_handovers_pending ON incident_handovers(incident_id, accepted_at);
        CREATE INDEX IF NOT EXISTS idx_sessions_user_expires ON sessions(user_id, expires_at);
        CREATE INDEX IF NOT EXISTS idx_gis_org_district ON gis_addresses(organization_id, district);
        CREATE INDEX IF NOT EXISTS idx_gis_org_district_key ON gis_addresses(organization_id, district_key);
        CREATE INDEX IF NOT EXISTS idx_outage_addresses_restored ON outage_addresses(outage_id, restored_at);
        CREATE INDEX IF NOT EXISTS idx_work_orders_org_created ON work_orders(organization_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_work_orders_org_updated ON work_orders(organization_id, updated_at DESC);
        CREATE INDEX IF NOT EXISTS idx_work_orders_org_crew_status ON work_orders(organization_id, assigned_crew_id, status);
        CREATE INDEX IF NOT EXISTS idx_work_orders_org_incident ON work_orders(organization_id, incident_id);
        CREATE INDEX IF NOT EXISTS idx_outages_org_incident ON outages(organization_id, incident_id);
        CREATE INDEX IF NOT EXISTS idx_users_org_crew ON users(organization_id, crew_id);
        CREATE INDEX IF NOT EXISTS idx_audit_org_entity_time ON audit_events(organization_id, entity_type, entity_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_asset_events_org_performed ON asset_events(organization_id, performed_at);
      `);
      db.prepare('INSERT INTO schema_migrations VALUES (15, ?, ?)').run('operational hot-path indexes', now);
    })();
    version = 15;
  }
  if (version < 16) {
    db.transaction(() => {
      if (!hasColumn(db, 'work_order_messages', 'client_request_id')) {
        db.exec('ALTER TABLE work_order_messages ADD COLUMN client_request_id TEXT');
      }
      if (!hasColumn(db, 'work_order_attachments', 'client_request_id')) {
        db.exec('ALTER TABLE work_order_attachments ADD COLUMN client_request_id TEXT');
      }
      db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_client_request
          ON work_order_messages(work_order_id, author_id, client_request_id)
          WHERE client_request_id IS NOT NULL;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_attachments_client_request
          ON work_order_attachments(work_order_id, author_id, client_request_id)
          WHERE client_request_id IS NOT NULL;
      `);
      db.prepare('INSERT INTO schema_migrations VALUES (16, ?, ?)').run('message and attachment idempotency keys', now);
    })();
    version = 16;
  }
  if (version < 17) {
    db.transaction(() => {
      const tableExists = (table) => Boolean(
        db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)
      );
      const addCols = (table, cols) => {
        if (!tableExists(table)) return;
        for (const [col, def] of cols) {
          if (!hasColumn(db, table, col)) {
            db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
          }
        }
      };

      addCols('gis_addresses', [
        ['external_id', "TEXT NOT NULL DEFAULT ''"],
        ['street', "TEXT NOT NULL DEFAULT ''"],
        ['house_number', "TEXT NOT NULL DEFAULT ''"],
        ['coordinate_quality', "TEXT NOT NULL DEFAULT 'verified'"],
        ['source_attribution', "TEXT NOT NULL DEFAULT ''"],
        ['aliases_json', "TEXT NOT NULL DEFAULT '[]'"]
      ]);

      addCols('work_orders', [
        ['service_domain', "TEXT NOT NULL DEFAULT 'water_supply'"],
        ['subcategory', "TEXT NOT NULL DEFAULT ''"],
        ['work_type', "TEXT NOT NULL DEFAULT 'emergency'"],
        ['responsible_master_id', 'TEXT REFERENCES users(id) ON DELETE SET NULL'],
        ['planned_start_at', "TEXT NOT NULL DEFAULT ''"],
        ['planned_end_at', "TEXT NOT NULL DEFAULT ''"],
        ['actual_start_at', "TEXT NOT NULL DEFAULT ''"],
        ['hold_reason', "TEXT NOT NULL DEFAULT ''"],
        ['hold_notes', "TEXT NOT NULL DEFAULT ''"],
        ['equipment_required', "TEXT NOT NULL DEFAULT ''"],
        ['field_observations', "TEXT NOT NULL DEFAULT ''"],
        ['follow_up_required', 'INTEGER NOT NULL DEFAULT 0'],
        ['follow_up_notes', "TEXT NOT NULL DEFAULT ''"],
        ['supervisor_review_status', "TEXT NOT NULL DEFAULT 'not_required'"],
        ['supervisor_reviewed_by', 'TEXT REFERENCES users(id) ON DELETE SET NULL'],
        ['supervisor_reviewed_at', 'TEXT'],
        ['supervisor_review_notes', "TEXT NOT NULL DEFAULT ''"],
        ['outage_id', 'TEXT REFERENCES outages(id) ON DELETE SET NULL'],
        ['source_channel_id', "TEXT NOT NULL DEFAULT ''"]
      ]);

      addCols('crews', [
        ['specialization', "TEXT NOT NULL DEFAULT 'water_supply'"],
        ['master_name', "TEXT NOT NULL DEFAULT ''"],
        ['equipment_json', "TEXT NOT NULL DEFAULT '[]'"],
        ['service_districts_json', "TEXT NOT NULL DEFAULT '[]'"]
      ]);

      addCols('outages', [
        ['affected_service', "TEXT NOT NULL DEFAULT 'cold_water'"],
        ['cause_category', "TEXT NOT NULL DEFAULT 'main_break'"],
        ['responsible_master_id', 'TEXT REFERENCES users(id) ON DELETE SET NULL'],
        ['water_tanker_required', 'INTEGER NOT NULL DEFAULT 0'],
        ['water_tanker_schedule', "TEXT NOT NULL DEFAULT ''"],
        ['public_notice', "TEXT NOT NULL DEFAULT ''"],
        ['polygon_json', "TEXT NOT NULL DEFAULT ''"]
      ]);

      addCols('network_assets', [
        ['district', "TEXT NOT NULL DEFAULT ''"],
        ['manufacturer', "TEXT NOT NULL DEFAULT ''"],
        ['model', "TEXT NOT NULL DEFAULT ''"],
        ['specs_json', "TEXT NOT NULL DEFAULT '{}'"],
        ['geometry_json', "TEXT NOT NULL DEFAULT ''"],
        ['replacement_year', 'INTEGER'],
        ['criticality', "TEXT NOT NULL DEFAULT 'medium'"]
      ]);

      addCols('service_accounts', [
        ['billing_source', "TEXT NOT NULL DEFAULT 'unavailable'"],
        ['service_types_json', "TEXT NOT NULL DEFAULT '[\"cold_water\",\"sewer\"]'"],
        ['comm_preferences_json', "TEXT NOT NULL DEFAULT '{\"sms\":false,\"telegram\":true,\"app\":true}'"],
        ['meter_history_json', "TEXT NOT NULL DEFAULT '[]'"],
        ['notes', "TEXT NOT NULL DEFAULT ''"]
      ]);

      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_gis_org_lat_lng ON gis_addresses(organization_id, lat, lng);
        CREATE INDEX IF NOT EXISTS idx_gis_org_street ON gis_addresses(organization_id, street);

        CREATE TABLE IF NOT EXISTS outage_enquiries (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
          outage_id TEXT NOT NULL REFERENCES outages(id) ON DELETE CASCADE,
          source TEXT NOT NULL DEFAULT 'phone',
          caller_name TEXT NOT NULL DEFAULT '',
          caller_phone TEXT NOT NULL DEFAULT '',
          address TEXT NOT NULL DEFAULT '',
          note TEXT NOT NULL DEFAULT '',
          thread_id TEXT NOT NULL DEFAULT '',
          created_by TEXT NOT NULL REFERENCES users(id),
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_outage_enquiries_outage ON outage_enquiries(outage_id, created_at DESC);

        CREATE TABLE IF NOT EXISTS asset_pm_schedules (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
          asset_id TEXT NOT NULL REFERENCES network_assets(id) ON DELETE CASCADE,
          title TEXT NOT NULL,
          work_type TEXT NOT NULL DEFAULT 'preventive',
          interval_days INTEGER NOT NULL DEFAULT 90 CHECK (interval_days >= 1 AND interval_days <= 3650),
          checklist_json TEXT NOT NULL DEFAULT '[]',
          assigned_crew_id TEXT REFERENCES crews(id) ON DELETE SET NULL,
          next_due_at TEXT NOT NULL,
          last_generated_at TEXT,
          active INTEGER NOT NULL DEFAULT 1,
          created_by TEXT NOT NULL REFERENCES users(id),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_pm_schedules_org_due ON asset_pm_schedules(organization_id, active, next_due_at);

        CREATE TABLE IF NOT EXISTS telegram_configs (
          organization_id TEXT PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
          mode TEXT NOT NULL DEFAULT 'disabled' CHECK (mode IN ('disabled', 'demo', 'polling', 'webhook')),
          bot_token TEXT NOT NULL DEFAULT '',
          bot_username TEXT NOT NULL DEFAULT '',
          bot_id TEXT NOT NULL DEFAULT '',
          webhook_secret TEXT NOT NULL DEFAULT '',
          last_update_id INTEGER NOT NULL DEFAULT 0,
          last_poll_at TEXT,
          last_error TEXT NOT NULL DEFAULT '',
          updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS comm_threads (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
          channel TEXT NOT NULL CHECK (channel IN ('telegram', 'mobile', 'phone', 'internal', 'work_order', 'incident')),
          external_chat_id TEXT NOT NULL DEFAULT '',
          participant_name TEXT NOT NULL,
          participant_phone TEXT NOT NULL DEFAULT '',
          participant_address TEXT NOT NULL DEFAULT '',
          linked_work_order_id TEXT REFERENCES work_orders(id) ON DELETE SET NULL,
          linked_incident_id TEXT REFERENCES incidents(id) ON DELETE SET NULL,
          linked_outage_id TEXT REFERENCES outages(id) ON DELETE SET NULL,
          assigned_staff_id TEXT REFERENCES users(id) ON DELETE SET NULL,
          status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'pending', 'resolved', 'closed')),
          blocked INTEGER NOT NULL DEFAULT 0,
          unread_count INTEGER NOT NULL DEFAULT 0,
          last_message_at TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_comm_threads_org ON comm_threads(organization_id, status, last_message_at DESC);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_comm_threads_ext
          ON comm_threads(organization_id, channel, external_chat_id)
          WHERE external_chat_id <> '';

        CREATE TABLE IF NOT EXISTS comm_messages (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
          thread_id TEXT NOT NULL REFERENCES comm_threads(id) ON DELETE CASCADE,
          sender_type TEXT NOT NULL CHECK (sender_type IN ('resident', 'staff', 'system')),
          sender_id TEXT NOT NULL DEFAULT '',
          sender_name TEXT NOT NULL,
          body TEXT NOT NULL,
          visibility TEXT NOT NULL DEFAULT 'external' CHECK (visibility IN ('external', 'internal')),
          delivery_status TEXT NOT NULL DEFAULT 'received' CHECK (delivery_status IN ('received', 'queued', 'sent', 'delivered', 'failed')),
          delivery_error TEXT NOT NULL DEFAULT '',
          external_message_id TEXT NOT NULL DEFAULT '',
          external_update_id INTEGER,
          attachments_json TEXT NOT NULL DEFAULT '[]',
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_comm_messages_thread ON comm_messages(thread_id, created_at ASC);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_comm_messages_tg_update
          ON comm_messages(organization_id, external_update_id)
          WHERE external_update_id IS NOT NULL;

        CREATE TABLE IF NOT EXISTS shifts (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
          shift_name TEXT NOT NULL,
          started_at TEXT NOT NULL,
          ended_at TEXT,
          status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'handed_over', 'closed')),
          lead_dispatcher_id TEXT REFERENCES users(id) ON DELETE SET NULL,
          staff_ids_json TEXT NOT NULL DEFAULT '[]',
          summary_notes TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_shifts_org_status ON shifts(organization_id, status, started_at DESC);

        CREATE TABLE IF NOT EXISTS shift_handovers (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
          from_shift_id TEXT REFERENCES shifts(id) ON DELETE SET NULL,
          to_shift_id TEXT REFERENCES shifts(id) ON DELETE SET NULL,
          outgoing_user_id TEXT NOT NULL REFERENCES users(id),
          incoming_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
          snapshot_json TEXT NOT NULL,
          outgoing_notes TEXT NOT NULL DEFAULT '',
          priorities_json TEXT NOT NULL DEFAULT '[]',
          pending_decisions TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'acknowledged')),
          submitted_at TEXT NOT NULL,
          acknowledged_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_shift_handovers_org ON shift_handovers(organization_id, submitted_at DESC);

        CREATE TABLE IF NOT EXISTS organization_categories (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
          service_domain TEXT NOT NULL CHECK (service_domain IN ('water_supply', 'sewer', 'general')),
          name_en TEXT NOT NULL,
          name_ru TEXT NOT NULL,
          subcategories_json TEXT NOT NULL DEFAULT '[]',
          default_priority TEXT NOT NULL DEFAULT 'normal' CHECK (default_priority IN ('low', 'normal', 'high', 'critical')),
          sla_minutes INTEGER NOT NULL DEFAULT 1440 CHECK (sla_minutes >= 15 AND sla_minutes <= 43200),
          active INTEGER NOT NULL DEFAULT 1,
          sort_order INTEGER NOT NULL DEFAULT 0,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_org_categories ON organization_categories(organization_id, service_domain, sort_order);
      `);

      // Strip any non-crew user_locations (dispatchers work at fixed desks)
      db.exec(`DELETE FROM user_locations WHERE user_id IN (SELECT id FROM users WHERE role <> 'crew')`);

      db.prepare('INSERT INTO schema_migrations VALUES (17, ?, ?)').run('cmms work orders, rudny gis metadata, pm schedules, telegram omnichannel, shifts, categories', now);
    })();
    version = 17;
  }

  if (version < 18) {
    const now = new Date().toISOString();
    db.transaction(() => {
      const tableExists = (table) => Boolean(
        db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)
      );
      const addCols = (table, cols) => {
        if (!tableExists(table)) return;
        for (const [col, def] of cols) {
          if (!hasColumn(db, table, col)) {
            db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
          }
        }
      };

      // 1. Canonical address identifiers & Rudny district classification/provenance
      addCols('gis_addresses', [
        ['canonical_key', "TEXT NOT NULL DEFAULT ''"],
        ['district_group', "TEXT NOT NULL DEFAULT 'Районы'"],
        ['district_source', "TEXT NOT NULL DEFAULT 'osm_boundary'"]
      ]);
      addCols('work_orders', [
        ['canonical_address_key', "TEXT NOT NULL DEFAULT ''"],
        ['gis_address_id', "TEXT NOT NULL DEFAULT ''"],
        ['pm_schedule_id', 'TEXT REFERENCES asset_pm_schedules(id) ON DELETE SET NULL'],
        ['pm_occurrence_date', "TEXT NOT NULL DEFAULT ''"],
        ['parent_work_order_id', 'TEXT REFERENCES work_orders(id) ON DELETE SET NULL'],
        ['completed_asset_condition', "TEXT NOT NULL DEFAULT ''"]
      ]);
      addCols('incidents', [
        ['canonical_address_key', "TEXT NOT NULL DEFAULT ''"],
        ['gis_address_id', "TEXT NOT NULL DEFAULT ''"]
      ]);
      addCols('outages', [
        ['canonical_address_key', "TEXT NOT NULL DEFAULT ''"],
        ['gis_address_id', "TEXT NOT NULL DEFAULT ''"]
      ]);
      addCols('outage_addresses', [
        ['canonical_address_key', "TEXT NOT NULL DEFAULT ''"],
        ['gis_address_id', "TEXT NOT NULL DEFAULT ''"]
      ]);
      addCols('network_assets', [
        ['canonical_address_key', "TEXT NOT NULL DEFAULT ''"],
        ['gis_address_id', "TEXT NOT NULL DEFAULT ''"]
      ]);
      addCols('service_accounts', [
        ['canonical_address_key', "TEXT NOT NULL DEFAULT ''"],
        ['gis_address_id', "TEXT NOT NULL DEFAULT ''"]
      ]);

      // 2. Operational Telegram service, outbox retry state & unified mobile/omnichannel bridge
      addCols('telegram_configs', [
        ['bot_token_enc', "TEXT NOT NULL DEFAULT ''"],
        ['webhook_url', "TEXT NOT NULL DEFAULT ''"],
        ['poll_interval_ms', 'INTEGER NOT NULL DEFAULT 5000'],
        ['last_poll_ok_at', 'TEXT'],
        ['last_webhook_at', 'TEXT'],
        ['consecutive_errors', 'INTEGER NOT NULL DEFAULT 0'],
        ['backoff_until', 'TEXT']
      ]);
      addCols('comm_threads', [
        ['canonical_address_key', "TEXT NOT NULL DEFAULT ''"],
        ['gis_address_id', "TEXT NOT NULL DEFAULT ''"],
        ['support_thread_id', 'TEXT REFERENCES support_threads(id) ON DELETE SET NULL'],
        ['resident_user_id', 'TEXT REFERENCES users(id) ON DELETE SET NULL']
      ]);
      addCols('comm_messages', [
        ['delivery_phase', "TEXT NOT NULL DEFAULT ''"],
        ['attempt_count', 'INTEGER NOT NULL DEFAULT 0'],
        ['next_retry_at', 'TEXT'],
        ['claimed_by', "TEXT NOT NULL DEFAULT ''"],
        ['claimed_at', 'TEXT'],
        ['sent_at', 'TEXT'],
        ['support_message_id', "TEXT NOT NULL DEFAULT ''"],
        ['work_order_message_id', "TEXT NOT NULL DEFAULT ''"]
      ]);

      // 3. Shift concurrency, timezone, and explicit outgoing/incoming handover integrity
      addCols('shifts', [
        ['revision', 'INTEGER NOT NULL DEFAULT 1'],
        ['timezone', "TEXT NOT NULL DEFAULT 'Asia/Qostanay'"],
        ['scheduled_start_at', "TEXT NOT NULL DEFAULT ''"],
        ['scheduled_end_at', "TEXT NOT NULL DEFAULT ''"]
      ]);
      addCols('shift_handovers', [
        ['expected_incoming_user_id', 'TEXT REFERENCES users(id) ON DELETE SET NULL'],
        ['revision', 'INTEGER NOT NULL DEFAULT 1'],
        ['superseded_at', 'TEXT'],
        ['superseded_reason', "TEXT NOT NULL DEFAULT ''"]
      ]);

      // 4. Full Preventive Maintenance lifecycle & occurrence tracking
      addCols('asset_pm_schedules', [
        ['status', "TEXT NOT NULL DEFAULT 'active'"],
        ['cadence_mode', "TEXT NOT NULL DEFAULT 'fixed_schedule'"],
        ['auto_generate', 'INTEGER NOT NULL DEFAULT 1'],
        ['missed_count', 'INTEGER NOT NULL DEFAULT 0'],
        ['last_completed_at', 'TEXT'],
        ['reschedule_reason', "TEXT NOT NULL DEFAULT ''"],
        ['cancellation_reason', "TEXT NOT NULL DEFAULT ''"]
      ]);

      db.exec(`
        CREATE TABLE IF NOT EXISTS comm_attachments (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
          thread_id TEXT NOT NULL REFERENCES comm_threads(id) ON DELETE CASCADE,
          message_id TEXT NOT NULL REFERENCES comm_messages(id) ON DELETE CASCADE,
          external_file_id TEXT NOT NULL DEFAULT '',
          file_name TEXT NOT NULL,
          mime_type TEXT NOT NULL,
          byte_size INTEGER NOT NULL DEFAULT 0,
          storage_name TEXT NOT NULL DEFAULT '',
          download_status TEXT NOT NULL DEFAULT 'pending' CHECK (download_status IN ('pending', 'ready', 'failed')),
          download_error TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_comm_attachments_msg ON comm_attachments(message_id);

        CREATE TABLE IF NOT EXISTS asset_pm_occurrences (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
          schedule_id TEXT NOT NULL REFERENCES asset_pm_schedules(id) ON DELETE CASCADE,
          asset_id TEXT NOT NULL REFERENCES network_assets(id) ON DELETE CASCADE,
          planned_date TEXT NOT NULL,
          generated_work_order_id TEXT REFERENCES work_orders(id) ON DELETE SET NULL,
          actual_completed_at TEXT,
          status TEXT NOT NULL CHECK (status IN ('generated', 'completed', 'missed', 'skipped', 'cancelled')),
          notes TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS idx_pm_occ_unique
          ON asset_pm_occurrences(organization_id, schedule_id, planned_date);
        CREATE INDEX IF NOT EXISTS idx_pm_occ_org_status
          ON asset_pm_occurrences(organization_id, status, planned_date DESC);

        CREATE INDEX IF NOT EXISTS idx_gis_org_canonical ON gis_addresses(organization_id, canonical_key);
        CREATE INDEX IF NOT EXISTS idx_gis_org_ext ON gis_addresses(organization_id, external_id);
        CREATE INDEX IF NOT EXISTS idx_wo_org_canon_addr ON work_orders(organization_id, canonical_address_key, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_wo_org_lat_lng ON work_orders(organization_id, latitude, longitude);
        CREATE INDEX IF NOT EXISTS idx_inc_org_canon_addr ON incidents(organization_id, canonical_address_key, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_inc_org_district ON incidents(organization_id, district, status);
        CREATE INDEX IF NOT EXISTS idx_out_addr_canon ON outage_addresses(canonical_address_key, restored_at);
        CREATE INDEX IF NOT EXISTS idx_outages_org_canon ON outages(organization_id, canonical_address_key, status);
        CREATE INDEX IF NOT EXISTS idx_comm_threads_org_canon ON comm_threads(organization_id, canonical_address_key, last_message_at DESC);
        CREATE INDEX IF NOT EXISTS idx_comm_threads_support ON comm_threads(organization_id, support_thread_id);
        CREATE INDEX IF NOT EXISTS idx_comm_messages_outbox ON comm_messages(organization_id, delivery_status, next_retry_at, created_at);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_shifts_one_active_per_org
          ON shifts(organization_id) WHERE status = 'active';
        CREATE UNIQUE INDEX IF NOT EXISTS idx_handovers_one_submitted_per_shift
          ON shift_handovers(from_shift_id) WHERE status = 'submitted' AND from_shift_id IS NOT NULL;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_wo_pm_unique_occurrence
          ON work_orders(organization_id, pm_schedule_id, pm_occurrence_date)
          WHERE pm_schedule_id IS NOT NULL AND pm_occurrence_date <> '';
      `);

      if (tableExists('network_assets')) {
        db.exec(`
          CREATE INDEX IF NOT EXISTS idx_assets_org_canon ON network_assets(organization_id, canonical_address_key);
          CREATE INDEX IF NOT EXISTS idx_assets_org_lat_lng ON network_assets(organization_id, latitude, longitude);
        `);
      }
      if (tableExists('service_accounts')) {
        db.exec('CREATE INDEX IF NOT EXISTS idx_sa_org_canon ON service_accounts(organization_id, canonical_address_key);');
      }

      // Deterministic backfill of canonical_address_key & district_group on existing rows
      const backfillAddr = (table, idCol, addrCol, extraSelect = '', updateFn = null) => {
        if (!tableExists(table) || !hasColumn(db, table, addrCol)) return;
        const targetCol = table === 'gis_addresses' ? 'canonical_key' : 'canonical_address_key';
        if (!hasColumn(db, table, targetCol)) return;
        const rows = db.prepare(`SELECT ${idCol} AS rid, ${addrCol} AS addr ${extraSelect} FROM ${table} WHERE ${targetCol} = ''`).all();
        if (!rows.length) return;
        if (updateFn) {
          updateFn(rows);
        } else {
          const stmt = db.prepare(`UPDATE ${table} SET ${targetCol} = ? WHERE ${idCol} = ?`);
          for (const r of rows) {
            const key = canonicalAddressKey(r.addr);
            if (key) stmt.run(key, r.rid);
          }
        }
      };

      // Preserve optimistic-concurrency revisions during one-time schema backfill
      const hadWoRevTrigger = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = 'work_order_revision'").get());
      const hadOutRevTrigger = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND name = 'outage_revision'").get());
      if (hadWoRevTrigger) db.exec('DROP TRIGGER IF EXISTS work_order_revision');
      if (hadOutRevTrigger) db.exec('DROP TRIGGER IF EXISTS outage_revision');

      backfillAddr('gis_addresses', 'rowid', 'address', ', street, house_number, district', (rows) => {
        const stmt = db.prepare('UPDATE gis_addresses SET canonical_key = ?, district_group = ? WHERE rowid = ?');
        for (const r of rows) {
          stmt.run(canonicalAddressKey(r.addr, r.street, r.house_number), classifyDistrictGroup(r.district), r.rid);
        }
      });
      backfillAddr('work_orders', 'id', 'address');
      backfillAddr('incidents', 'id', 'address');
      backfillAddr('outages', 'id', 'address');
      backfillAddr('outage_addresses', 'id', 'address');
      backfillAddr('network_assets', 'id', 'address');
      backfillAddr('service_accounts', 'id', 'service_address');
      backfillAddr('comm_threads', 'id', 'participant_address');

      if (hadWoRevTrigger) {
        db.exec(`
          CREATE TRIGGER work_order_revision AFTER UPDATE ON work_orders
          WHEN NEW.revision = OLD.revision
          BEGIN UPDATE work_orders SET revision = OLD.revision + 1 WHERE id = NEW.id; END;
        `);
      }
      if (hadOutRevTrigger) {
        db.exec(`
          CREATE TRIGGER outage_revision AFTER UPDATE ON outages
          WHEN NEW.revision = OLD.revision
          BEGIN UPDATE outages SET revision = OLD.revision + 1 WHERE id = NEW.id; END;
        `);
      }

      // Sync asset_pm_schedules.status with active column
      if (tableExists('asset_pm_schedules')) {
        db.exec("UPDATE asset_pm_schedules SET status = CASE WHEN active = 1 THEN 'active' ELSE 'paused' END WHERE status = 'active' AND active = 0");
      }

      db.prepare('INSERT INTO schema_migrations VALUES (18, ?, ?)').run(
        'canonical address matching & indexes, telegram outbox/encryption/attachments, shift concurrency/timezone, pm lifecycle occurrences',
        now
      );
    })();
    version = 18;
  }

  if (version < 19) {
    db.transaction(() => {
      const tableExists = (name) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
      const addCols = (table, cols) => {
        if (!tableExists(table)) return;
        for (const [col, def] of cols) {
          if (!hasColumn(db, table, col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
        }
      };

      // 1. Multi-city / multi-territory organization subdivisions (branches, departments, dispatch centers, cities, territories)
      db.exec(`
        CREATE TABLE IF NOT EXISTS organization_territories (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
          parent_id TEXT REFERENCES organization_territories(id) ON DELETE SET NULL,
          name TEXT NOT NULL,
          code TEXT NOT NULL DEFAULT '',
          territory_type TEXT NOT NULL DEFAULT 'service_territory'
            CHECK (territory_type IN ('branch', 'department', 'dispatch_center', 'city', 'service_territory')),
          country TEXT NOT NULL DEFAULT '',
          region TEXT NOT NULL DEFAULT '',
          timezone TEXT NOT NULL DEFAULT '',
          center_lat REAL,
          center_lng REAL,
          zoom INTEGER NOT NULL DEFAULT 13,
          bounds_json TEXT NOT NULL DEFAULT '',
          active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE (organization_id, name, territory_type)
        );
        CREATE INDEX IF NOT EXISTS idx_territories_org ON organization_territories(organization_id, active, territory_type);

        -- 2. Universal GIS datasets (provenance, licensing, import reports) & infrastructure/boundary geometries
        CREATE TABLE IF NOT EXISTS gis_datasets (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
          territory_id TEXT REFERENCES organization_territories(id) ON DELETE SET NULL,
          name TEXT NOT NULL,
          dataset_type TEXT NOT NULL DEFAULT 'addresses'
            CHECK (dataset_type IN ('addresses', 'boundaries', 'infrastructure', 'osm')),
          format TEXT NOT NULL DEFAULT 'geojson'
            CHECK (format IN ('geojson', 'csv', 'osm_json', 'manual')),
          source_name TEXT NOT NULL DEFAULT '',
          license TEXT NOT NULL DEFAULT '',
          attribution TEXT NOT NULL DEFAULT '',
          record_count INTEGER NOT NULL DEFAULT 0,
          imported_count INTEGER NOT NULL DEFAULT 0,
          skipped_count INTEGER NOT NULL DEFAULT 0,
          error_count INTEGER NOT NULL DEFAULT 0,
          warnings_json TEXT NOT NULL DEFAULT '[]',
          errors_json TEXT NOT NULL DEFAULT '[]',
          status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
          created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_gis_datasets_org ON gis_datasets(organization_id, created_at DESC);

        CREATE TABLE IF NOT EXISTS gis_features (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
          dataset_id TEXT REFERENCES gis_datasets(id) ON DELETE CASCADE,
          territory_id TEXT REFERENCES organization_territories(id) ON DELETE SET NULL,
          layer_type TEXT NOT NULL DEFAULT 'custom'
            CHECK (layer_type IN ('boundary', 'water_main', 'sewer_line', 'valve', 'hydrant', 'pump_station', 'reservoir', 'facility', 'custom')),
          external_id TEXT NOT NULL DEFAULT '',
          name TEXT NOT NULL DEFAULT '',
          geometry_type TEXT NOT NULL CHECK (geometry_type IN ('Point', 'LineString', 'Polygon', 'MultiPolygon', 'MultiLineString')),
          geometry_json TEXT NOT NULL,
          properties_json TEXT NOT NULL DEFAULT '{}',
          min_lat REAL NOT NULL,
          max_lat REAL NOT NULL,
          min_lng REAL NOT NULL,
          max_lng REAL NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_gis_features_org_bbox
          ON gis_features(organization_id, layer_type, min_lat, max_lat, min_lng, max_lng);
        CREATE INDEX IF NOT EXISTS idx_gis_features_dataset ON gis_features(dataset_id);

        -- 3. Configurable work-order templates (preserving domain invariants)
        CREATE TABLE IF NOT EXISTS work_order_templates (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          category_id TEXT REFERENCES organization_categories(id) ON DELETE SET NULL,
          service_domain TEXT NOT NULL DEFAULT 'water_supply' CHECK (service_domain IN ('water_supply', 'sewer', 'general')),
          work_type TEXT NOT NULL DEFAULT 'emergency',
          default_priority TEXT NOT NULL DEFAULT 'normal' CHECK (default_priority IN ('low', 'normal', 'high', 'critical')),
          default_checklist_json TEXT NOT NULL DEFAULT '[]',
          required_equipment_json TEXT NOT NULL DEFAULT '[]',
          approval_required INTEGER NOT NULL DEFAULT 0,
          escalation_minutes INTEGER NOT NULL DEFAULT 0,
          active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_wo_templates_org ON work_order_templates(organization_id, active);

        -- 4. International pluggable communication channel providers
        CREATE TABLE IF NOT EXISTS communication_providers (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
          channel TEXT NOT NULL CHECK (channel IN ('phone', 'telegram', 'mobile_app', 'email', 'external_crm', 'webhook')),
          display_name TEXT NOT NULL,
          enabled INTEGER NOT NULL DEFAULT 0,
          mode TEXT NOT NULL DEFAULT 'disabled',
          config_json TEXT NOT NULL DEFAULT '{}',
          secret_enc TEXT NOT NULL DEFAULT '',
          health_status TEXT NOT NULL DEFAULT 'idle',
          last_error TEXT NOT NULL DEFAULT '',
          last_activity_at TEXT,
          updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
          updated_at TEXT NOT NULL,
          UNIQUE (organization_id, channel)
        );
        CREATE INDEX IF NOT EXISTS idx_comm_providers_org ON communication_providers(organization_id, enabled);
      `);

      // Add international address & territory fields cleanly (backward-compatible)
      addCols('gis_addresses', [
        ['dataset_id', 'TEXT REFERENCES gis_datasets(id) ON DELETE SET NULL'],
        ['territory_id', 'TEXT REFERENCES organization_territories(id) ON DELETE SET NULL'],
        ['city', "TEXT NOT NULL DEFAULT ''"],
        ['postal_code', "TEXT NOT NULL DEFAULT ''"],
        ['country_code', "TEXT NOT NULL DEFAULT ''"],
        ['admin_division', "TEXT NOT NULL DEFAULT ''"]
      ]);
      addCols('crews', [
        ['territory_id', 'TEXT REFERENCES organization_territories(id) ON DELETE SET NULL'],
        ['department', "TEXT NOT NULL DEFAULT ''"]
      ]);
      addCols('users', [
        ['territory_id', 'TEXT REFERENCES organization_territories(id) ON DELETE SET NULL'],
        ['department', "TEXT NOT NULL DEFAULT ''"],
        ['preferred_language', "TEXT NOT NULL DEFAULT ''"]
      ]);
      addCols('network_assets', [
        ['territory_id', 'TEXT REFERENCES organization_territories(id) ON DELETE SET NULL'],
        ['owner_department', "TEXT NOT NULL DEFAULT ''"]
      ]);
      addCols('work_orders', [
        ['territory_id', 'TEXT REFERENCES organization_territories(id) ON DELETE SET NULL']
      ]);
      addCols('incidents', [
        ['territory_id', 'TEXT REFERENCES organization_territories(id) ON DELETE SET NULL']
      ]);
      addCols('outages', [
        ['territory_id', 'TEXT REFERENCES organization_territories(id) ON DELETE SET NULL']
      ]);

      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_gis_addr_dataset ON gis_addresses(dataset_id);
        CREATE INDEX IF NOT EXISTS idx_gis_addr_territory ON gis_addresses(organization_id, territory_id);
        CREATE INDEX IF NOT EXISTS idx_wo_territory ON work_orders(organization_id, territory_id, status);
      `);

      db.prepare('INSERT INTO schema_migrations VALUES (19, ?, ?)').run(
        'universal multi-territory orgs, universal GIS datasets & features, configurable workflow templates, and pluggable comm providers',
        now
      );
    })();
    version = 19;
  }
  if (version < 20) {
    const migrateWorkflow = db.transaction(() => {
      db.exec(`
        ALTER TABLE organization_categories ADD COLUMN default_checklist_json TEXT NOT NULL DEFAULT '[]';
        ALTER TABLE work_order_templates ADD COLUMN automatic INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE work_order_templates ADD COLUMN required_skills_json TEXT NOT NULL DEFAULT '[]';
        ALTER TABLE work_order_templates ADD COLUMN required_materials_json TEXT NOT NULL DEFAULT '[]';
        CREATE UNIQUE INDEX work_order_template_automatic_category
          ON work_order_templates(organization_id, category_id)
          WHERE automatic = 1 AND active = 1 AND category_id IS NOT NULL;
        ALTER TABLE crews ADD COLUMN skills_json TEXT NOT NULL DEFAULT '[]';
        ALTER TABLE work_orders ADD COLUMN workflow_template_id TEXT REFERENCES work_order_templates(id) ON DELETE SET NULL;
        ALTER TABLE work_orders ADD COLUMN workflow_template_name TEXT NOT NULL DEFAULT '';
        ALTER TABLE work_orders ADD COLUMN required_skills_json TEXT NOT NULL DEFAULT '[]';
        ALTER TABLE work_orders ADD COLUMN required_materials_json TEXT NOT NULL DEFAULT '[]';
        ALTER TABLE work_orders ADD COLUMN workflow_approval_required INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE work_orders ADD COLUMN template_approval_required INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE work_orders ADD COLUMN workflow_sla_managed INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE work_orders ADD COLUMN escalation_minutes_override INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE work_orders ADD COLUMN escalation_due_at TEXT NOT NULL DEFAULT '';
        ALTER TABLE work_orders ADD COLUMN crew_accepted_at TEXT;
        ALTER TABLE work_orders ADD COLUMN crew_accepted_by TEXT REFERENCES users(id) ON DELETE SET NULL;

        CREATE TABLE work_order_escalations (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
          work_order_id TEXT NOT NULL REFERENCES work_orders(id) ON DELETE CASCADE,
          stage TEXT NOT NULL CHECK (stage IN ('threshold', 'sla_breach')),
          target_role TEXT NOT NULL CHECK (target_role IN ('dispatcher', 'supervisor', 'admin')),
          deadline_at TEXT NOT NULL,
          raised_at TEXT NOT NULL,
          acknowledged_at TEXT,
          acknowledged_by TEXT REFERENCES users(id) ON DELETE SET NULL,
          acknowledgement TEXT NOT NULL DEFAULT '',
          UNIQUE (work_order_id, stage)
        );
        CREATE INDEX work_order_workflow_escalations ON work_order_escalations(organization_id, acknowledged_at, raised_at);
        CREATE INDEX work_order_workflow_threshold ON work_orders(escalation_due_at)
          WHERE escalation_due_at <> '' AND status NOT IN ('resolved', 'closed');
        CREATE INDEX work_order_workflow_sla ON work_orders(due_at)
          WHERE due_at <> '' AND status NOT IN ('resolved', 'closed');
        CREATE INDEX work_order_workflow_review ON work_orders(organization_id, resolved_at)
          WHERE status = 'resolved' AND supervisor_review_status = 'pending';
      `);
      db.prepare('INSERT INTO schema_migrations VALUES (20, ?, ?)')
        .run('work order workflow execution, crew acceptance and escalation history', now);
    });
    migrateWorkflow.immediate();
    version = 20;
  }
  if (version < 21) {
    const migrateTopology = db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS pressure_zones (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
          code TEXT NOT NULL COLLATE NOCASE,
          name TEXT NOT NULL,
          zone_type TEXT NOT NULL DEFAULT 'pressure_zone'
            CHECK (zone_type IN ('pressure_zone', 'dma')),
          nominal_pressure_bar REAL,
          min_pressure_bar REAL,
          max_pressure_bar REAL,
          source_head_m REAL,
          color TEXT NOT NULL DEFAULT '#087e72',
          polygon_json TEXT NOT NULL DEFAULT '[]',
          notes TEXT NOT NULL DEFAULT '',
          created_by TEXT NOT NULL REFERENCES users(id),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE (organization_id, code)
        );

        CREATE TABLE IF NOT EXISTS network_nodes (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
          code TEXT NOT NULL COLLATE NOCASE,
          type TEXT NOT NULL CHECK (type IN (
            'source', 'reservoir', 'pump_station', 'valve', 'hydrant',
            'junction', 'chamber', 'service_tap', 'meter_pit', 'pressure_regulator'
          )),
          name TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'operational'
            CHECK (status IN ('operational', 'closed', 'faulty', 'maintenance', 'retired')),
          valve_state TEXT CHECK (valve_state IS NULL OR valve_state IN ('open', 'closed', 'throttled', 'inoperable')),
          elevation_m REAL,
          depth_m REAL,
          pressure_zone_id TEXT REFERENCES pressure_zones(id) ON DELETE SET NULL,
          address TEXT NOT NULL DEFAULT '',
          latitude REAL NOT NULL CHECK (latitude BETWEEN -90 AND 90),
          longitude REAL NOT NULL CHECK (longitude BETWEEN -180 AND 180),
          installed_at TEXT NOT NULL DEFAULT '',
          verified_at TEXT NOT NULL DEFAULT '',
          verified_by TEXT REFERENCES users(id) ON DELETE SET NULL,
          notes TEXT NOT NULL DEFAULT '',
          asset_id TEXT REFERENCES network_assets(id) ON DELETE SET NULL,
          created_by TEXT NOT NULL REFERENCES users(id),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE (organization_id, code)
        );

        CREATE TABLE IF NOT EXISTS network_pipes (
          id TEXT PRIMARY KEY,
          organization_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
          code TEXT NOT NULL COLLATE NOCASE,
          name TEXT NOT NULL DEFAULT '',
          start_node_id TEXT NOT NULL REFERENCES network_nodes(id) ON DELETE CASCADE,
          end_node_id TEXT NOT NULL REFERENCES network_nodes(id) ON DELETE CASCADE,
          diameter_mm INTEGER NOT NULL DEFAULT 150 CHECK (diameter_mm > 0 AND diameter_mm <= 5000),
          material TEXT NOT NULL DEFAULT 'unknown' CHECK (material IN (
            'cast_iron', 'ductile_iron', 'steel', 'hdpe', 'pvc',
            'asbestos_cement', 'concrete', 'copper', 'unknown'
          )),
          pipe_class TEXT NOT NULL DEFAULT 'distribution'
            CHECK (pipe_class IN ('transmission', 'distribution', 'service_line')),
          status TEXT NOT NULL DEFAULT 'operational'
            CHECK (status IN ('operational', 'isolated', 'leaking', 'maintenance', 'abandoned')),
          condition TEXT NOT NULL DEFAULT 'unknown'
            CHECK (condition IN ('unknown', 'good', 'fair', 'poor', 'critical')),
          length_m REAL NOT NULL DEFAULT 0 CHECK (length_m >= 0),
          roughness REAL,
          depth_m REAL,
          installed_year INTEGER,
          pressure_zone_id TEXT REFERENCES pressure_zones(id) ON DELETE SET NULL,
          coordinates_json TEXT NOT NULL DEFAULT '[]',
          break_count INTEGER NOT NULL DEFAULT 0 CHECK (break_count >= 0),
          notes TEXT NOT NULL DEFAULT '',
          asset_id TEXT REFERENCES network_assets(id) ON DELETE SET NULL,
          created_by TEXT NOT NULL REFERENCES users(id),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE (organization_id, code)
        );

        CREATE INDEX IF NOT EXISTS idx_pressure_zones_org ON pressure_zones(organization_id, zone_type);
        CREATE INDEX IF NOT EXISTS idx_network_nodes_org ON network_nodes(organization_id, type, status);
        CREATE INDEX IF NOT EXISTS idx_network_nodes_zone ON network_nodes(organization_id, pressure_zone_id);
        CREATE INDEX IF NOT EXISTS idx_network_pipes_org ON network_pipes(organization_id, status, pipe_class);
        CREATE INDEX IF NOT EXISTS idx_network_pipes_nodes ON network_pipes(organization_id, start_node_id, end_node_id);
        CREATE INDEX IF NOT EXISTS idx_network_pipes_zone ON network_pipes(organization_id, pressure_zone_id);
      `);
      const hasTable = (name) => Boolean(
        db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name)
      );
      if (hasTable('service_accounts') && !hasColumn(db, 'service_accounts', 'service_node_id')) {
        db.exec('ALTER TABLE service_accounts ADD COLUMN service_node_id TEXT REFERENCES network_nodes(id) ON DELETE SET NULL');
      }
      if (hasTable('work_orders') && !hasColumn(db, 'work_orders', 'pipe_id')) {
        db.exec('ALTER TABLE work_orders ADD COLUMN pipe_id TEXT');
      }
      if (hasTable('work_orders') && !hasColumn(db, 'work_orders', 'node_id')) {
        db.exec('ALTER TABLE work_orders ADD COLUMN node_id TEXT');
      }
      if (hasTable('outages') && !hasColumn(db, 'outages', 'affected_pipe_ids_json')) {
        db.exec("ALTER TABLE outages ADD COLUMN affected_pipe_ids_json TEXT NOT NULL DEFAULT '[]'");
      }
      if (hasTable('outages') && !hasColumn(db, 'outages', 'closed_valve_ids_json')) {
        db.exec("ALTER TABLE outages ADD COLUMN closed_valve_ids_json TEXT NOT NULL DEFAULT '[]'");
      }
      if (hasTable('outages') && !hasColumn(db, 'outages', 'affected_account_ids_json')) {
        db.exec("ALTER TABLE outages ADD COLUMN affected_account_ids_json TEXT NOT NULL DEFAULT '[]'");
      }
      if (hasTable('service_accounts')) {
        db.exec('CREATE INDEX IF NOT EXISTS idx_service_accounts_node ON service_accounts(organization_id, service_node_id)');
      }
      if (hasTable('work_orders')) {
        db.exec(`
          CREATE INDEX IF NOT EXISTS idx_work_orders_pipe ON work_orders(organization_id, pipe_id);
          CREATE INDEX IF NOT EXISTS idx_work_orders_node ON work_orders(organization_id, node_id);
        `);
      }
      db.prepare('INSERT INTO schema_migrations VALUES (21, ?, ?)')
        .run('water network topology, pressure zones, and targeted outage tracing', now);
    });
    migrateTopology.immediate();
  }
}

function migrate(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      display_name TEXT NOT NULL,
      phone TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL CHECK (role IN ('resident', 'crew', 'dispatcher', 'supervisor', 'admin')),
      crew_id TEXT,
      account_status TEXT NOT NULL DEFAULT 'active' CHECK (account_status IN ('active', 'blocked')),
      must_change_password INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS crews (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      lead TEXT NOT NULL DEFAULT '',
      vehicle TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL CHECK (status IN ('available', 'assigned', 'en_route', 'on_site', 'offline')),
      members INTEGER NOT NULL DEFAULT 0 CHECK (members >= 0),
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS work_orders (
      id TEXT PRIMARY KEY,
      reference TEXT NOT NULL UNIQUE,
      category TEXT NOT NULL,
      description TEXT NOT NULL,
      address TEXT NOT NULL,
      reporter_name TEXT NOT NULL DEFAULT '',
      reporter_phone TEXT NOT NULL DEFAULT '',
      priority TEXT NOT NULL CHECK (priority IN ('low', 'normal', 'high', 'critical')),
      status TEXT NOT NULL CHECK (status IN ('new', 'triaged', 'assigned', 'en_route', 'on_site', 'resolved', 'closed')),
      assigned_crew_id TEXT REFERENCES crews(id) ON DELETE SET NULL,
      source TEXT NOT NULL,
      latitude REAL,
      longitude REAL,
      created_by TEXT NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS work_order_notes (
      id TEXT PRIMARY KEY,
      work_order_id TEXT NOT NULL REFERENCES work_orders(id) ON DELETE CASCADE,
      author_id TEXT NOT NULL REFERENCES users(id),
      body TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS work_order_messages (
      id TEXT PRIMARY KEY,
      work_order_id TEXT NOT NULL REFERENCES work_orders(id) ON DELETE CASCADE,
      author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      body TEXT NOT NULL,
      visibility TEXT NOT NULL DEFAULT 'shared' CHECK (visibility IN ('shared', 'internal')),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS support_threads (
      id TEXT PRIMARY KEY,
      resident_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      assigned_staff_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS support_messages (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL REFERENCES support_threads(id) ON DELETE CASCADE,
      author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS support_message_reads (
      message_id TEXT NOT NULL REFERENCES support_messages(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      read_at TEXT NOT NULL,
      PRIMARY KEY (message_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS message_reads (
      message_id TEXT NOT NULL REFERENCES work_order_messages(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      read_at TEXT NOT NULL,
      PRIMARY KEY (message_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS work_order_attachments (
      id TEXT PRIMARY KEY,
      work_order_id TEXT NOT NULL REFERENCES work_orders(id) ON DELETE CASCADE,
      author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      original_name TEXT NOT NULL,
      stored_name TEXT NOT NULL UNIQUE,
      mime_type TEXT NOT NULL,
      byte_size INTEGER NOT NULL CHECK (byte_size > 0),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_locations (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      latitude REAL NOT NULL CHECK (latitude BETWEEN -90 AND 90),
      longitude REAL NOT NULL CHECK (longitude BETWEEN -180 AND 180),
      accuracy REAL,
      recorded_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_events (
      id TEXT PRIMARY KEY,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      actor_id TEXT NOT NULL REFERENCES users(id),
      action TEXT NOT NULL,
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notification_preferences (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      outage_alerts INTEGER NOT NULL DEFAULT 1,
      report_updates INTEGER NOT NULL DEFAULT 1,
      message_alerts INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      entity_type TEXT NOT NULL DEFAULT '',
      entity_id TEXT NOT NULL DEFAULT '',
      read_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS workspace_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      config_json TEXT NOT NULL,
      updated_by TEXT NOT NULL REFERENCES users(id),
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS outages (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      address TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL CHECK (status IN ('scheduled', 'active', 'resolved')),
      impacted_customers INTEGER NOT NULL DEFAULT 0 CHECK (impacted_customers >= 0),
      start_at TEXT NOT NULL,
      estimated_restore_at TEXT NOT NULL DEFAULT '',
      latitude REAL,
      longitude REAL,
      created_by TEXT NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at);
    CREATE INDEX IF NOT EXISTS idx_work_orders_status ON work_orders(status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_work_orders_creator ON work_orders(created_by, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_work_orders_crew ON work_orders(assigned_crew_id, status);
    CREATE INDEX IF NOT EXISTS idx_outages_status ON outages(status, start_at DESC);
    CREATE INDEX IF NOT EXISTS idx_messages_work_order ON work_order_messages(work_order_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_messages_author ON work_order_messages(author_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_attachments_work_order ON work_order_attachments(work_order_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_support_threads_updated ON support_threads(status, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_support_messages_thread ON support_messages(thread_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_locations_recorded ON user_locations(recorded_at DESC);
    CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_events(entity_type, entity_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, read_at, created_at DESC);
  `);
  const userColumns = new Set(db.prepare('PRAGMA table_info(users)').all().map((column) => column.name));
  if (!userColumns.has('account_status')) {
    db.exec("ALTER TABLE users ADD COLUMN account_status TEXT NOT NULL DEFAULT 'active'");
  }
  applyVersionedMigrations(db);
}

function openDatabase(customPath) {
  const configuredPath = customPath || databasePath();
  const filename = configuredPath === ':memory:' ? configuredPath : path.resolve(configuredPath);
  if (filename !== ':memory:') fs.mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
  const db = new Database(filename);
  try {
    const hasSchema = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get();
    const version = hasSchema ? db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get().version : 0;
    if (version > SCHEMA_VERSION) {
      throw Object.assign(new Error('This database was opened by a newer version of AquaOps.'), { code: 'DATABASE_VERSION_NEWER' });
    }
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    db.pragma('busy_timeout = 5000');
    migrate(db);
    const seedDefaultCrews = db.transaction(() => {
      const crewCount = db.prepare('SELECT COUNT(*) AS count FROM crews WHERE organization_id = ?').get(DEFAULT_ORGANIZATION.id).count;
      if (crewCount) return;
      const now = new Date().toISOString();
      const insert = db.prepare(`
        INSERT OR IGNORE INTO crews (id, name, lead, vehicle, status, members, updated_at, organization_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      insert.run('crew-north', 'North response', 'Unassigned', 'Unit 12', 'available', 3, now, DEFAULT_ORGANIZATION.id);
      insert.run('crew-central', 'Central repair', 'Unassigned', 'Unit 07', 'available', 4, now, DEFAULT_ORGANIZATION.id);
      insert.run('crew-south', 'South response', 'Unassigned', 'Unit 18', 'offline', 2, now, DEFAULT_ORGANIZATION.id);
    });
    seedDefaultCrews.immediate();
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(new Date().toISOString());
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

module.exports = { DEFAULT_ORGANIZATION, openDatabase };
