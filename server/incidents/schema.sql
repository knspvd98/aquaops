CREATE TABLE incidents (
  id TEXT PRIMARY KEY, organization_id TEXT NOT NULL REFERENCES organizations(id),
  title TEXT NOT NULL, created_at TEXT NOT NULL, closed_at TEXT,
  created_by TEXT NOT NULL REFERENCES users(id), revision INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX incident_queue ON incidents(organization_id, closed_at, created_at);
ALTER TABLE work_orders ADD COLUMN incident_id TEXT REFERENCES incidents(id);
CREATE INDEX incident_work ON work_orders(incident_id);
ALTER TABLE outages ADD COLUMN incident_id TEXT REFERENCES incidents(id);
CREATE INDEX incident_outages ON outages(incident_id);
CREATE TABLE outage_addresses (
  id INTEGER PRIMARY KEY, outage_id TEXT NOT NULL REFERENCES outages(id),
  address TEXT NOT NULL, address_key TEXT NOT NULL, district TEXT NOT NULL DEFAULT '',
  restored_at TEXT, restored_by TEXT REFERENCES users(id),
  UNIQUE(outage_id, district, address_key)
);
CREATE TABLE incident_handovers (
  id INTEGER PRIMARY KEY, incident_id TEXT NOT NULL REFERENCES incidents(id),
  author_id TEXT NOT NULL REFERENCES users(id), body TEXT NOT NULL, created_at TEXT NOT NULL,
  accepted_by TEXT REFERENCES users(id), accepted_at TEXT
);
