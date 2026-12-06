const express = require('express');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const serialize = require('../serializers');
const validate = require('../validation');
const topology = require('../gis/topology');
const { canonicalAddressKey } = require('../gis/address-match');

const BACKUP_NAME_PATTERN = /^aquaops-[a-zA-Z0-9._-]+\.db$/;

function registerTopologyRoutes(app, ctx, options = {}) {
  const { db, authenticate, requireStaff, requireAdmin, requireOperationalRole, writeAudit } = ctx;
  const resolvedBackupDir = path.resolve(
    options.backupDirectory || process.env.AQUAOPS_BACKUP_PATH || path.join(__dirname, '../backups')
  );

  function singleOrgOwnedBy(organizationId) {
    const otherUsers = db.prepare('SELECT 1 FROM users WHERE organization_id != ? LIMIT 1').get(organizationId);
    if (otherUsers) return false;
    const otherWork = db.prepare('SELECT 1 FROM work_orders WHERE organization_id != ? LIMIT 1').get(organizationId);
    if (otherWork) return false;
    const otherAccounts = db.prepare('SELECT 1 FROM service_accounts WHERE organization_id != ? LIMIT 1').get(organizationId);
    return !otherAccounts;
  }

  function loadOrganizationTopology(organizationId) {
    const zones = db.prepare(`
      SELECT * FROM pressure_zones WHERE organization_id = ? ORDER BY code COLLATE NOCASE
    `).all(organizationId).map(serialize.pressureZone);

    const nodes = db.prepare(`
      SELECT network_nodes.*,
        (SELECT COUNT(*) FROM service_accounts
          WHERE service_accounts.organization_id = network_nodes.organization_id
            AND service_accounts.service_node_id = network_nodes.id) AS linked_accounts
      FROM network_nodes
      WHERE organization_id = ?
      ORDER BY code COLLATE NOCASE
      LIMIT 25000
    `).all(organizationId).map(serialize.networkNode);

    const pipes = db.prepare(`
      SELECT * FROM network_pipes
      WHERE organization_id = ?
      ORDER BY code COLLATE NOCASE
      LIMIT 40000
    `).all(organizationId).map(serialize.networkPipe);

    const accounts = db.prepare(`
      SELECT id, account_number, customer_name, customer_type, status,
        service_address, district, contact_user_id, service_node_id, latitude, longitude
      FROM service_accounts
      WHERE organization_id = ?
      LIMIT 50000
    `).all(organizationId).map((row) => ({
      id: row.id,
      accountNumber: row.account_number,
      customerName: row.customer_name,
      customerType: row.customer_type,
      status: row.status,
      serviceAddress: row.service_address,
      district: row.district || '',
      contactUserId: row.contact_user_id || '',
      serviceNodeId: row.service_node_id || '',
      location: Number.isFinite(row.latitude) && Number.isFinite(row.longitude)
        ? { lat: row.latitude, lng: row.longitude }
        : null
    }));

    const openWorkOrders = db.prepare(`
      SELECT id, reference, category, address, status, priority, pipe_id, node_id,
        service_account_id, latitude, longitude
      FROM work_orders
      WHERE organization_id = ? AND status NOT IN ('resolved', 'closed')
      LIMIT 5000
    `).all(organizationId).map((row) => ({
      id: row.id,
      reference: row.reference,
      category: row.category,
      address: row.address,
      status: row.status,
      priority: row.priority,
      pipeId: row.pipe_id || '',
      nodeId: row.node_id || '',
      serviceAccountId: row.service_account_id || '',
      location: Number.isFinite(row.latitude) && Number.isFinite(row.longitude)
        ? { lat: row.latitude, lng: row.longitude }
        : null
    }));

    return { zones, nodes, pipes, accounts, openWorkOrders };
  }

  function buildTopologyPayload(organizationId) {
    const { zones, nodes, pipes, accounts, openWorkOrders } = loadOrganizationTopology(organizationId);
    const pressures = topology.estimateStaticPressures({ nodes, pipes, zones });
    const pipesWithRisk = pipes.map((pipe) => ({
      ...pipe,
      risk: topology.computePipeRisk(pipe, openWorkOrders)
    }));
    const nodesWithPressure = nodes.map((node) => ({
      ...node,
      estimatedPressure: pressures[node.id] || { pressureBar: null, headM: null, status: 'unknown' }
    }));
    const validation = topology.validateTopology({ nodes, pipes, accounts });
    return {
      zones,
      nodes: nodesWithPressure,
      pipes: pipesWithRisk,
      summary: validation.summary,
      validation
    };
  }

  // ---- Operational Topology Endpoints (Staff & Field Crews; residents blocked with 403) ----

  app.get('/api/network/topology', authenticate, requireOperationalRole, (req, res) => {
    res.json(buildTopologyPayload(req.user.organization_id));
  });

  app.post('/api/network/trace/isolation', authenticate, requireStaff, (req, res, next) => {
    try {
      const { nodes, pipes, accounts } = loadOrganizationTopology(req.user.organization_id);
      const targetPipeId = validate.optionalText(req.body.pipeId, 80);
      const targetNodeId = validate.optionalText(req.body.nodeId, 80);
      const inoperableValveIds = Array.isArray(req.body.inoperableValveIds)
        ? req.body.inoperableValveIds.map((item) => validate.optionalText(item, 80)).filter(Boolean)
        : [];
      const trace = topology.traceIsolation({
        nodes, pipes, accounts, targetPipeId, targetNodeId, inoperableValveIds
      });
      res.json(trace);
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/network/trace/complaints', authenticate, requireStaff, (req, res) => {
    const { nodes, pipes, accounts, openWorkOrders } = loadOrganizationTopology(req.user.organization_id);
    res.json(topology.traceComplaints({ nodes, pipes, accounts, workOrders: openWorkOrders }));
  });

  app.patch('/api/network/nodes/:id/valve-state', authenticate, requireOperationalRole, (req, res) => {
    const existing = db.prepare(`
      SELECT * FROM network_nodes WHERE id = ? AND organization_id = ?
    `).get(req.params.id, req.user.organization_id);
    if (!existing) return res.status(404).json({ error: 'Network node not found.' });
    if (existing.type !== 'valve') {
      return res.status(400).json({ error: 'Valve state can only be updated on valve nodes.' });
    }
    const valveState = String(req.body.valveState || '').trim().toLowerCase();
    if (!topology.VALVE_STATES.includes(valveState)) {
      return res.status(400).json({ error: 'Valve state must be open, closed, throttled, or inoperable.' });
    }
    const status = valveState === 'closed'
      ? 'closed'
      : valveState === 'inoperable'
        ? 'faulty'
        : 'operational';
    const now = new Date().toISOString();
    db.prepare(`
      UPDATE network_nodes SET valve_state = ?, status = ?, updated_at = ?
      WHERE id = ? AND organization_id = ?
    `).run(valveState, status, now, existing.id, req.user.organization_id);
    writeAudit('network_node', existing.id, req.user.id, 'valve_state_changed', {
      code: existing.code, previousState: existing.valve_state, valveState
    });
    res.json(serialize.networkNode(db.prepare('SELECT * FROM network_nodes WHERE id = ?').get(existing.id)));
  });

  app.post('/api/network/nodes/:id/verify', authenticate, requireOperationalRole, (req, res, next) => {
    try {
      const existing = db.prepare(`
        SELECT * FROM network_nodes WHERE id = ? AND organization_id = ?
      `).get(req.params.id, req.user.organization_id);
      if (!existing) return res.status(404).json({ error: 'Network node not found.' });
      const now = new Date().toISOString();
      let latitude = existing.latitude;
      let longitude = existing.longitude;
      if (req.body.location) {
        const lat = Number(req.body.location.lat);
        const lng = Number(req.body.location.lng);
        if (!Number.isFinite(lat) || lat < -90 || lat > 90 || !Number.isFinite(lng) || lng < -180 || lng > 180) {
          return res.status(400).json({ error: 'Location coordinates are invalid.' });
        }
        latitude = lat;
        longitude = lng;
      }
      const valveState = existing.type === 'valve' && topology.VALVE_STATES.includes(req.body.valveState)
        ? req.body.valveState
        : existing.valve_state;
      const elevationM = req.body.elevationM !== undefined && req.body.elevationM !== '' && req.body.elevationM !== null
        ? Number(req.body.elevationM)
        : existing.elevation_m;
      const depthM = req.body.depthM !== undefined && req.body.depthM !== '' && req.body.depthM !== null
        ? Number(req.body.depthM)
        : existing.depth_m;
      const notes = req.body.notes !== undefined
        ? validate.optionalText(req.body.notes, 2000)
        : existing.notes;
      db.prepare(`
        UPDATE network_nodes
        SET latitude = ?, longitude = ?, valve_state = ?, elevation_m = ?, depth_m = ?,
          notes = ?, verified_at = ?, verified_by = ?, updated_at = ?
        WHERE id = ? AND organization_id = ?
      `).run(
        latitude, longitude, valveState,
        Number.isFinite(elevationM) ? elevationM : null,
        Number.isFinite(depthM) ? depthM : null,
        notes, now, req.user.id, now, existing.id, req.user.organization_id
      );
      writeAudit('network_node', existing.id, req.user.id, 'field_verified', { code: existing.code });
      res.json(serialize.networkNode(db.prepare('SELECT * FROM network_nodes WHERE id = ?').get(existing.id)));
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/network/export/geojson', authenticate, requireStaff, (req, res) => {
    const { zones, nodes, pipes } = loadOrganizationTopology(req.user.organization_id);
    res.set('Content-Disposition', 'attachment; filename="aquaops-network.geojson"');
    res.json(topology.exportGeoJson({ zones, nodes, pipes }));
  });

  app.get('/api/network/export/epanet', authenticate, requireStaff, (req, res) => {
    const { zones, nodes, pipes } = loadOrganizationTopology(req.user.organization_id);
    const inp = topology.exportEpanetInp({
      zones, nodes, pipes, title: `${req.user.organization_name || 'AquaOps'} Water Distribution Model`
    });
    res.set('Content-Type', 'text/plain; charset=utf-8');
    res.set('Content-Disposition', 'attachment; filename="aquaops-network.inp"');
    res.send(inp);
  });

  // ---- Admin GIS Topology Studio Endpoints (requireAdmin) ----

  app.get('/api/admin/network/validate', authenticate, requireAdmin, (req, res) => {
    const { nodes, pipes, accounts } = loadOrganizationTopology(req.user.organization_id);
    res.json(topology.validateTopology({ nodes, pipes, accounts }));
  });

  app.post('/api/admin/network/zones', authenticate, requireAdmin, (req, res, next) => {
    try {
      const item = validate.pressureZone(req.body);
      const id = randomUUID();
      const now = new Date().toISOString();
      db.prepare(`
        INSERT INTO pressure_zones (
          id, organization_id, code, name, zone_type, nominal_pressure_bar,
          min_pressure_bar, max_pressure_bar, source_head_m, color, polygon_json,
          notes, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id, req.user.organization_id, item.code, item.name, item.zoneType,
        item.nominalPressureBar, item.minPressureBar, item.maxPressureBar,
        item.sourceHeadM, item.color, JSON.stringify(item.polygon), item.notes,
        req.user.id, now, now
      );
      writeAudit('pressure_zone', id, req.user.id, 'created', { code: item.code, zoneType: item.zoneType });
      res.status(201).json(serialize.pressureZone(db.prepare('SELECT * FROM pressure_zones WHERE id = ?').get(id)));
    } catch (error) {
      if (String(error.code).includes('SQLITE_CONSTRAINT_UNIQUE')) {
        return res.status(409).json({ error: 'A pressure zone or DMA with that code already exists.' });
      }
      next(error);
    }
  });

  app.patch('/api/admin/network/zones/:id', authenticate, requireAdmin, (req, res, next) => {
    try {
      const existing = db.prepare(`
        SELECT * FROM pressure_zones WHERE id = ? AND organization_id = ?
      `).get(req.params.id, req.user.organization_id);
      if (!existing) return res.status(404).json({ error: 'Pressure zone not found.' });
      const item = validate.pressureZone({ ...serialize.pressureZone(existing), ...req.body });
      const now = new Date().toISOString();
      db.prepare(`
        UPDATE pressure_zones SET code = ?, name = ?, zone_type = ?, nominal_pressure_bar = ?,
          min_pressure_bar = ?, max_pressure_bar = ?, source_head_m = ?, color = ?,
          polygon_json = ?, notes = ?, updated_at = ?
        WHERE id = ? AND organization_id = ?
      `).run(
        item.code, item.name, item.zoneType, item.nominalPressureBar, item.minPressureBar,
        item.maxPressureBar, item.sourceHeadM, item.color, JSON.stringify(item.polygon),
        item.notes, now, existing.id, req.user.organization_id
      );
      writeAudit('pressure_zone', existing.id, req.user.id, 'updated', { code: item.code });
      res.json(serialize.pressureZone(db.prepare('SELECT * FROM pressure_zones WHERE id = ?').get(existing.id)));
    } catch (error) {
      if (String(error.code).includes('SQLITE_CONSTRAINT_UNIQUE')) {
        return res.status(409).json({ error: 'A pressure zone or DMA with that code already exists.' });
      }
      next(error);
    }
  });

  app.delete('/api/admin/network/zones/:id', authenticate, requireAdmin, (req, res) => {
    const existing = db.prepare(`
      SELECT id, code FROM pressure_zones WHERE id = ? AND organization_id = ?
    `).get(req.params.id, req.user.organization_id);
    if (!existing) return res.status(404).json({ error: 'Pressure zone not found.' });
    db.prepare('DELETE FROM pressure_zones WHERE id = ? AND organization_id = ?')
      .run(existing.id, req.user.organization_id);
    writeAudit('pressure_zone', existing.id, req.user.id, 'deleted', { code: existing.code });
    res.sendStatus(204);
  });

  app.post('/api/admin/network/nodes', authenticate, requireAdmin, (req, res, next) => {
    try {
      const item = validate.networkNode(req.body);
      if (item.pressureZoneId && !db.prepare(`
        SELECT id FROM pressure_zones WHERE id = ? AND organization_id = ?
      `).get(item.pressureZoneId, req.user.organization_id)) {
        return res.status(400).json({ error: 'Pressure zone does not belong to this organization.' });
      }
      const id = randomUUID();
      const now = new Date().toISOString();
      db.prepare(`
        INSERT INTO network_nodes (
          id, organization_id, code, type, name, status, valve_state, elevation_m, depth_m,
          pressure_zone_id, address, latitude, longitude, installed_at, notes, asset_id,
          created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id, req.user.organization_id, item.code, item.type, item.name, item.status,
        item.valveState, item.elevationM, item.depthM, item.pressureZoneId, item.address,
        item.latitude, item.longitude, item.installedAt, item.notes, item.assetId,
        req.user.id, now, now
      );
      writeAudit('network_node', id, req.user.id, 'created', { code: item.code, type: item.type });
      res.status(201).json(serialize.networkNode(db.prepare('SELECT * FROM network_nodes WHERE id = ?').get(id)));
    } catch (error) {
      if (String(error.code).includes('SQLITE_CONSTRAINT_UNIQUE')) {
        return res.status(409).json({ error: 'A network node with that code already exists.' });
      }
      next(error);
    }
  });

  app.patch('/api/admin/network/nodes/:id', authenticate, requireAdmin, (req, res, next) => {
    try {
      const existing = db.prepare(`
        SELECT * FROM network_nodes WHERE id = ? AND organization_id = ?
      `).get(req.params.id, req.user.organization_id);
      if (!existing) return res.status(404).json({ error: 'Network node not found.' });
      const item = validate.networkNode({ ...serialize.networkNode(existing), ...req.body });
      if (item.pressureZoneId && !db.prepare(`
        SELECT id FROM pressure_zones WHERE id = ? AND organization_id = ?
      `).get(item.pressureZoneId, req.user.organization_id)) {
        return res.status(400).json({ error: 'Pressure zone does not belong to this organization.' });
      }
      const now = new Date().toISOString();
      db.prepare(`
        UPDATE network_nodes SET code = ?, type = ?, name = ?, status = ?, valve_state = ?,
          elevation_m = ?, depth_m = ?, pressure_zone_id = ?, address = ?, latitude = ?,
          longitude = ?, installed_at = ?, notes = ?, asset_id = ?, updated_at = ?
        WHERE id = ? AND organization_id = ?
      `).run(
        item.code, item.type, item.name, item.status, item.valveState, item.elevationM,
        item.depthM, item.pressureZoneId, item.address, item.latitude, item.longitude,
        item.installedAt, item.notes, item.assetId, now, existing.id, req.user.organization_id
      );
      writeAudit('network_node', existing.id, req.user.id, 'updated', { code: item.code, type: item.type });
      res.json(serialize.networkNode(db.prepare('SELECT * FROM network_nodes WHERE id = ?').get(existing.id)));
    } catch (error) {
      if (String(error.code).includes('SQLITE_CONSTRAINT_UNIQUE')) {
        return res.status(409).json({ error: 'A network node with that code already exists.' });
      }
      next(error);
    }
  });

  app.delete('/api/admin/network/nodes/:id', authenticate, requireAdmin, (req, res) => {
    const existing = db.prepare(`
      SELECT id, code FROM network_nodes WHERE id = ? AND organization_id = ?
    `).get(req.params.id, req.user.organization_id);
    if (!existing) return res.status(404).json({ error: 'Network node not found.' });
    db.prepare('DELETE FROM network_nodes WHERE id = ? AND organization_id = ?')
      .run(existing.id, req.user.organization_id);
    writeAudit('network_node', existing.id, req.user.id, 'deleted', { code: existing.code });
    res.sendStatus(204);
  });

  app.post('/api/admin/network/pipes', authenticate, requireAdmin, (req, res, next) => {
    try {
      const item = validate.networkPipe(req.body);
      const startNode = db.prepare(`
        SELECT id, latitude, longitude FROM network_nodes WHERE id = ? AND organization_id = ?
      `).get(item.startNodeId, req.user.organization_id);
      const endNode = db.prepare(`
        SELECT id, latitude, longitude FROM network_nodes WHERE id = ? AND organization_id = ?
      `).get(item.endNodeId, req.user.organization_id);
      if (!startNode || !endNode) {
        return res.status(400).json({ error: 'Start and end nodes must exist in this organization.' });
      }
      const coordinates = item.coordinates.length >= 2
        ? item.coordinates
        : [[startNode.longitude, startNode.latitude], [endNode.longitude, endNode.latitude]];
      const lengthM = item.lengthM > 0 ? item.lengthM : topology.polylineLengthMeters(coordinates);
      const id = randomUUID();
      const now = new Date().toISOString();
      db.prepare(`
        INSERT INTO network_pipes (
          id, organization_id, code, name, start_node_id, end_node_id, diameter_mm,
          material, pipe_class, status, condition, length_m, roughness, depth_m,
          installed_year, pressure_zone_id, coordinates_json, break_count, notes, asset_id,
          created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id, req.user.organization_id, item.code, item.name, item.startNodeId, item.endNodeId,
        item.diameterMm, item.material, item.pipeClass, item.status, item.condition,
        lengthM, item.roughness, item.depthM, item.installedYear, item.pressureZoneId,
        JSON.stringify(coordinates), item.breakCount, item.notes, item.assetId,
        req.user.id, now, now
      );
      writeAudit('network_pipe', id, req.user.id, 'created', { code: item.code, diameterMm: item.diameterMm });
      res.status(201).json(serialize.networkPipe(db.prepare('SELECT * FROM network_pipes WHERE id = ?').get(id)));
    } catch (error) {
      if (String(error.code).includes('SQLITE_CONSTRAINT_UNIQUE')) {
        return res.status(409).json({ error: 'A pipe with that code already exists.' });
      }
      next(error);
    }
  });

  app.patch('/api/admin/network/pipes/:id', authenticate, requireAdmin, (req, res, next) => {
    try {
      const existing = db.prepare(`
        SELECT * FROM network_pipes WHERE id = ? AND organization_id = ?
      `).get(req.params.id, req.user.organization_id);
      if (!existing) return res.status(404).json({ error: 'Pipe not found.' });
      const item = validate.networkPipe({ ...serialize.networkPipe(existing), ...req.body });
      const startNode = db.prepare(`
        SELECT id, latitude, longitude FROM network_nodes WHERE id = ? AND organization_id = ?
      `).get(item.startNodeId, req.user.organization_id);
      const endNode = db.prepare(`
        SELECT id, latitude, longitude FROM network_nodes WHERE id = ? AND organization_id = ?
      `).get(item.endNodeId, req.user.organization_id);
      if (!startNode || !endNode) {
        return res.status(400).json({ error: 'Start and end nodes must exist in this organization.' });
      }
      const coordinates = item.coordinates.length >= 2
        ? item.coordinates
        : [[startNode.longitude, startNode.latitude], [endNode.longitude, endNode.latitude]];
      const lengthM = item.lengthM > 0 ? item.lengthM : topology.polylineLengthMeters(coordinates);
      const now = new Date().toISOString();
      db.prepare(`
        UPDATE network_pipes SET code = ?, name = ?, start_node_id = ?, end_node_id = ?,
          diameter_mm = ?, material = ?, pipe_class = ?, status = ?, condition = ?,
          length_m = ?, roughness = ?, depth_m = ?, installed_year = ?, pressure_zone_id = ?,
          coordinates_json = ?, break_count = ?, notes = ?, asset_id = ?, updated_at = ?
        WHERE id = ? AND organization_id = ?
      `).run(
        item.code, item.name, item.startNodeId, item.endNodeId, item.diameterMm,
        item.material, item.pipeClass, item.status, item.condition, lengthM,
        item.roughness, item.depthM, item.installedYear, item.pressureZoneId,
        JSON.stringify(coordinates), item.breakCount, item.notes, item.assetId, now,
        existing.id, req.user.organization_id
      );
      writeAudit('network_pipe', existing.id, req.user.id, 'updated', { code: item.code, status: item.status });
      res.json(serialize.networkPipe(db.prepare('SELECT * FROM network_pipes WHERE id = ?').get(existing.id)));
    } catch (error) {
      if (String(error.code).includes('SQLITE_CONSTRAINT_UNIQUE')) {
        return res.status(409).json({ error: 'A pipe with that code already exists.' });
      }
      next(error);
    }
  });

  app.delete('/api/admin/network/pipes/:id', authenticate, requireAdmin, (req, res) => {
    const existing = db.prepare(`
      SELECT id, code FROM network_pipes WHERE id = ? AND organization_id = ?
    `).get(req.params.id, req.user.organization_id);
    if (!existing) return res.status(404).json({ error: 'Pipe not found.' });
    db.prepare('DELETE FROM network_pipes WHERE id = ? AND organization_id = ?')
      .run(existing.id, req.user.organization_id);
    writeAudit('network_pipe', existing.id, req.user.id, 'deleted', { code: existing.code });
    res.sendStatus(204);
  });

  function persistTopologyImport(organizationId, userId, { zones = [], nodes = [], pipes = [], accounts = [], replaceExisting = false }) {
    const now = new Date().toISOString();
    const usedZoneCodes = new Set();
    const usedNodeCodes = new Set();
    const usedPipeCodes = new Set();

    const uniqueCode = (base, set) => {
      const normalized = String(base || 'ITEM').trim().slice(0, 70);
      let candidate = normalized;
      let suffix = 2;
      while (set.has(candidate.toLowerCase())) {
        candidate = `${normalized}-${suffix}`;
        suffix += 1;
      }
      set.add(candidate.toLowerCase());
      return candidate;
    };

    return db.transaction(() => {
      if (replaceExisting) {
        db.prepare('DELETE FROM network_pipes WHERE organization_id = ?').run(organizationId);
        db.prepare('DELETE FROM network_nodes WHERE organization_id = ?').run(organizationId);
        db.prepare('DELETE FROM pressure_zones WHERE organization_id = ?').run(organizationId);
      } else {
        db.prepare('SELECT code FROM pressure_zones WHERE organization_id = ?').all(organizationId)
          .forEach((row) => usedZoneCodes.add(row.code.toLowerCase()));
        db.prepare('SELECT code FROM network_nodes WHERE organization_id = ?').all(organizationId)
          .forEach((row) => usedNodeCodes.add(row.code.toLowerCase()));
        db.prepare('SELECT code FROM network_pipes WHERE organization_id = ?').all(organizationId)
          .forEach((row) => usedPipeCodes.add(row.code.toLowerCase()));
      }

      const zoneIdMap = new Map();
      const insertZone = db.prepare(`
        INSERT INTO pressure_zones (
          id, organization_id, code, name, zone_type, nominal_pressure_bar,
          min_pressure_bar, max_pressure_bar, source_head_m, color, polygon_json,
          notes, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const zone of zones) {
        const id = randomUUID();
        zoneIdMap.set(zone.id, id);
        insertZone.run(
          id, organizationId, uniqueCode(zone.code, usedZoneCodes), zone.name, zone.zoneType || 'pressure_zone',
          zone.nominalPressureBar ?? null, zone.minPressureBar ?? null, zone.maxPressureBar ?? null,
          zone.sourceHeadM ?? null, zone.color || '#087e72', JSON.stringify(zone.polygon || []),
          zone.notes || '', userId, now, now
        );
      }

      const nodeIdMap = new Map();
      const insertNode = db.prepare(`
        INSERT INTO network_nodes (
          id, organization_id, code, type, name, status, valve_state, elevation_m, depth_m,
          pressure_zone_id, address, latitude, longitude, installed_at, notes,
          created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const node of nodes) {
        const id = randomUUID();
        nodeIdMap.set(node.id, id);
        const mappedZoneId = node.pressureZoneId ? (zoneIdMap.get(node.pressureZoneId) || node.pressureZoneId) : null;
        insertNode.run(
          id, organizationId, uniqueCode(node.code, usedNodeCodes), node.type || 'junction',
          node.name || node.code, node.status || 'operational',
          node.type === 'valve' ? (node.valveState || 'open') : null,
          Number.isFinite(node.elevationM) ? node.elevationM : null,
          Number.isFinite(node.depthM) ? node.depthM : null,
          mappedZoneId, node.address || '',
          node.location?.lat ?? node.latitude, node.location?.lng ?? node.longitude,
          node.installedAt || '', node.notes || '', userId, now, now
        );
      }

      const insertPipe = db.prepare(`
        INSERT INTO network_pipes (
          id, organization_id, code, name, start_node_id, end_node_id, diameter_mm,
          material, pipe_class, status, condition, length_m, roughness, depth_m,
          installed_year, pressure_zone_id, coordinates_json, break_count, notes,
          created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      let pipesInserted = 0;
      for (const pipe of pipes) {
        const startId = nodeIdMap.get(pipe.startNodeId) || pipe.startNodeId;
        const endId = nodeIdMap.get(pipe.endNodeId) || pipe.endNodeId;
        if (!startId || !endId || startId === endId) continue;
        const mappedZoneId = pipe.pressureZoneId ? (zoneIdMap.get(pipe.pressureZoneId) || pipe.pressureZoneId) : null;
        insertPipe.run(
          randomUUID(), organizationId, uniqueCode(pipe.code, usedPipeCodes), pipe.name || '',
          startId, endId, Number(pipe.diameterMm || 150), pipe.material || 'unknown',
          pipe.pipeClass || 'distribution', pipe.status || 'operational', pipe.condition || 'unknown',
          Number(pipe.lengthM || 0), Number(pipe.roughness || 110),
          Number.isFinite(pipe.depthM) ? pipe.depthM : null,
          Number.isInteger(pipe.installedYear) ? pipe.installedYear : null,
          mappedZoneId, JSON.stringify(pipe.coordinates || []),
          Math.max(0, Number(pipe.breakCount || 0)), pipe.notes || '', userId, now, now
        );
        pipesInserted += 1;
      }

      let accountsUpserted = 0;
      if (accounts.length) {
        const upsertAccount = db.prepare(`
          INSERT INTO service_accounts (
            id, organization_id, account_number, customer_name, customer_type, status,
            service_address, canonical_address_key, district, phone, email, balance_cents, meter_serial,
            meter_reading, service_node_id, latitude, longitude, created_by, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(organization_id, account_number) DO UPDATE SET
            customer_name = excluded.customer_name,
            customer_type = excluded.customer_type,
            status = excluded.status,
            service_address = excluded.service_address,
            canonical_address_key = excluded.canonical_address_key,
            district = excluded.district,
            phone = excluded.phone,
            email = excluded.email,
            balance_cents = excluded.balance_cents,
            meter_serial = excluded.meter_serial,
            meter_reading = excluded.meter_reading,
            service_node_id = COALESCE(excluded.service_node_id, service_accounts.service_node_id),
            latitude = COALESCE(excluded.latitude, service_accounts.latitude),
            longitude = COALESCE(excluded.longitude, service_accounts.longitude),
            updated_at = excluded.updated_at
        `);
        for (const account of accounts) {
          upsertAccount.run(
            randomUUID(), organizationId, account.accountNumber, account.customerName,
            account.customerType, account.status, account.serviceAddress,
            canonicalAddressKey(account.serviceAddress), account.district,
            account.phone, account.email, account.balanceCents, account.meterSerial,
            account.meterReading, account.serviceNodeId,
            account.location?.lat ?? null, account.location?.lng ?? null,
            userId, now, now
          );
          accountsUpserted += 1;
        }
      }

      return {
        importedZones: zones.length,
        importedNodes: nodes.length,
        importedPipes: pipesInserted,
        importedAccounts: accountsUpserted
      };
    }).immediate();
  }

  app.post('/api/admin/network/import', express.json({ limit: '10mb' }), authenticate, requireAdmin, (req, res, next) => {
    try {
      const format = String(req.body.format || '').trim().toLowerCase();
      const replaceExisting = Boolean(req.body.replaceExisting);
      const snapToleranceMeters = Math.max(1, Math.min(200, Number(req.body.snapToleranceMeters) || 15));
      const { nodes: existingNodes } = loadOrganizationTopology(req.user.organization_id);
      const baseNodes = replaceExisting ? [] : existingNodes;

      let parsed;
      if (format === 'geojson') {
        const geojson = typeof req.body.data === 'string' ? JSON.parse(req.body.data) : req.body.data;
        parsed = topology.parseGeoJsonImport(geojson, { existingNodes: baseNodes, snapToleranceMeters });
      } else if (format === 'epanet') {
        const settingsRow = db.prepare('SELECT config_json FROM organization_settings WHERE organization_id = ?')
          .get(req.user.organization_id);
        const settings = settingsRow ? JSON.parse(settingsRow.config_json) : null;
        const originLat = Number(req.body.originLat ?? settings?.center?.[0] ?? 52.9667);
        const originLng = Number(req.body.originLng ?? settings?.center?.[1] ?? 63.1167);
        parsed = topology.parseEpanetInp(String(req.body.data || ''), { originLat, originLng });
      } else if (format === 'csv_nodes') {
        parsed = topology.parseCsvImport(String(req.body.data || ''), 'nodes');
      } else if (format === 'csv_pipes') {
        parsed = topology.parseCsvImport(String(req.body.data || ''), 'pipes', { existingNodes: baseNodes });
      } else if (format === 'csv_accounts') {
        parsed = topology.parseCsvImport(String(req.body.data || ''), 'service_accounts', { existingNodes });
      } else {
        return res.status(400).json({ error: 'Format must be geojson, epanet, csv_nodes, csv_pipes, or csv_accounts.' });
      }

      const result = persistTopologyImport(req.user.organization_id, req.user.id, {
        ...parsed,
        replaceExisting: replaceExisting && format !== 'csv_accounts'
      });
      writeAudit('network_topology', req.user.organization_id, req.user.id, 'imported', {
        format, ...result, replaceExisting
      });
      const refreshed = loadOrganizationTopology(req.user.organization_id);
      res.status(201).json({
        ...result,
        warnings: parsed.warnings || [],
        validation: topology.validateTopology(refreshed)
      });
    } catch (error) {
      if (error instanceof SyntaxError) return res.status(400).json({ error: 'Import file contains invalid JSON.' });
      next(error);
    }
  });

  app.post('/api/admin/network/generate-starter', authenticate, requireAdmin, (req, res, next) => {
    try {
      const settingsRow = db.prepare('SELECT config_json FROM organization_settings WHERE organization_id = ?')
        .get(req.user.organization_id);
      const settings = settingsRow ? JSON.parse(settingsRow.config_json) : null;
      const centerLat = Number(req.body.centerLat ?? settings?.center?.[0] ?? 52.9667);
      const centerLng = Number(req.body.centerLng ?? settings?.center?.[1] ?? 63.1167);
      const cityName = validate.optionalText(req.body.cityName || settings?.name || req.user.organization_name, 80) || 'City';
      const replaceExisting = req.body.replaceExisting !== false;
      const generated = topology.generateStarterCityNetwork({ centerLat, centerLng, cityName });
      const result = persistTopologyImport(req.user.organization_id, req.user.id, {
        ...generated,
        replaceExisting
      });
      writeAudit('network_topology', req.user.organization_id, req.user.id, 'starter_generated', {
        cityName, ...result
      });
      res.status(201).json({ ...result, topology: buildTopologyPayload(req.user.organization_id) });
    } catch (error) {
      next(error);
    }
  });

  app.post('/api/admin/network/auto-link-accounts', authenticate, requireAdmin, (req, res) => {
    const maxDistanceMeters = Math.max(10, Math.min(2000, Number(req.body.maxDistanceMeters) || 350));
    const preferServiceTaps = req.body.preferServiceTaps !== false;
    const { nodes, accounts } = loadOrganizationTopology(req.user.organization_id);
    const serviceTaps = nodes.filter((node) => node.type === 'service_tap');
    const candidates = preferServiceTaps && serviceTaps.length ? serviceTaps : nodes;
    const now = new Date().toISOString();
    const update = db.prepare(`
      UPDATE service_accounts SET service_node_id = ?, updated_at = ?
      WHERE id = ? AND organization_id = ?
    `);
    let linked = 0;
    const unmatched = [];
    db.transaction(() => {
      for (const account of accounts) {
        if (account.serviceNodeId && !req.body.relinkAll) continue;
        if (!account.location) {
          unmatched.push(account.accountNumber);
          continue;
        }
        const match = topology.findNearestNode(candidates, account.location.lat, account.location.lng, { maxDistanceMeters }) ||
          (preferServiceTaps ? topology.findNearestNode(nodes, account.location.lat, account.location.lng, { maxDistanceMeters }) : null);
        if (match) {
          update.run(match.node.id, now, account.id, req.user.organization_id);
          linked += 1;
        } else {
          unmatched.push(account.accountNumber);
        }
      }
    }).immediate();
    writeAudit('network_topology', req.user.organization_id, req.user.id, 'auto_linked_accounts', {
      linked, maxDistanceMeters
    });
    res.json({ linked, unmatchedCount: unmatched.length, unmatchedSample: unmatched.slice(0, 10) });
  });

  // ---- Admin Infrastructure, Database Maintenance & Governance Endpoints (requireAdmin) ----

  app.get('/api/admin/system/overview', authenticate, requireAdmin, (req, res) => {
    const orgId = req.user.organization_id;
    const now = new Date().toISOString();
    const migration = db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get();
    const journalMode = db.prepare('PRAGMA journal_mode').get().journal_mode;
    const dbFile = db.name;
    let dbBytes = 0;
    let walBytes = 0;
    try {
      if (dbFile && dbFile !== ':memory:' && fs.existsSync(dbFile)) dbBytes = fs.statSync(dbFile).size;
      if (dbFile && dbFile !== ':memory:' && fs.existsSync(`${dbFile}-wal`)) walBytes = fs.statSync(`${dbFile}-wal`).size;
    } catch {
      // ignore stat errors
    }
    const count = (sql, ...params) => Number(db.prepare(sql).get(...params)?.count || 0);
    res.json({
      status: 'ok',
      storage: db.memory ? 'memory' : 'sqlite',
      journalMode,
      schemaVersion: Number(migration.version || 0),
      nodeVersion: process.version,
      uptimeSeconds: Math.round(process.uptime()),
      databaseSizeBytes: dbBytes,
      walSizeBytes: walBytes,
      organization: {
        id: req.user.organization_id,
        name: req.user.organization_name,
        slug: req.user.organization_slug,
        status: req.user.organization_status,
        plan: req.user.organization_plan
      },
      counts: {
        users: count('SELECT COUNT(*) AS count FROM users WHERE organization_id = ?', orgId),
        activeSessions: count(
          'SELECT COUNT(*) AS count FROM sessions JOIN users ON users.id = sessions.user_id WHERE users.organization_id = ? AND sessions.expires_at > ?',
          orgId, now
        ),
        crews: count('SELECT COUNT(*) AS count FROM crews WHERE organization_id = ?', orgId),
        serviceAccounts: count('SELECT COUNT(*) AS count FROM service_accounts WHERE organization_id = ?', orgId),
        linkedServiceAccounts: count(
          'SELECT COUNT(*) AS count FROM service_accounts WHERE organization_id = ? AND service_node_id IS NOT NULL',
          orgId
        ),
        pressureZones: count('SELECT COUNT(*) AS count FROM pressure_zones WHERE organization_id = ?', orgId),
        networkNodes: count('SELECT COUNT(*) AS count FROM network_nodes WHERE organization_id = ?', orgId),
        networkPipes: count('SELECT COUNT(*) AS count FROM network_pipes WHERE organization_id = ?', orgId),
        assets: count('SELECT COUNT(*) AS count FROM network_assets WHERE organization_id = ?', orgId),
        workOrders: count('SELECT COUNT(*) AS count FROM work_orders WHERE organization_id = ?', orgId),
        openWorkOrders: count(
          "SELECT COUNT(*) AS count FROM work_orders WHERE organization_id = ? AND status NOT IN ('resolved', 'closed')",
          orgId
        ),
        outages: count('SELECT COUNT(*) AS count FROM outages WHERE organization_id = ?', orgId),
        auditEvents: count('SELECT COUNT(*) AS count FROM audit_events WHERE organization_id = ?', orgId)
      }
    });
  });

  app.post('/api/admin/system/integrity-check', authenticate, requireAdmin, (req, res) => {
    const check = db.prepare('PRAGMA quick_check').get();
    const ok = check?.quick_check === 'ok';
    writeAudit('system', 'database', req.user.id, 'integrity_check', { ok });
    res.json({ ok, result: check?.quick_check || 'unknown', checkedAt: new Date().toISOString() });
  });

  app.post('/api/admin/system/purge-sessions', authenticate, requireAdmin, (req, res) => {
    const result = db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(new Date().toISOString());
    writeAudit('system', 'sessions', req.user.id, 'purged_expired', { removed: result.changes });
    res.json({ removed: result.changes });
  });

  app.get('/api/admin/system/backups', authenticate, requireAdmin, (req, res) => {
    if (!singleOrgOwnedBy(req.user.organization_id)) return res.json([]);
    if (!fs.existsSync(resolvedBackupDir)) return res.json([]);
    const files = fs.readdirSync(resolvedBackupDir)
      .filter((name) => BACKUP_NAME_PATTERN.test(name))
      .map((name) => {
        const stats = fs.statSync(path.join(resolvedBackupDir, name));
        return { filename: name, sizeBytes: stats.size, createdAt: stats.mtime.toISOString() };
      })
      .sort((first, second) => new Date(second.createdAt) - new Date(first.createdAt));
    res.json(files);
  });

  app.post('/api/admin/system/backups', authenticate, requireAdmin, async (req, res, next) => {
    try {
      if (!singleOrgOwnedBy(req.user.organization_id)) {
        return res.status(403).json({
          code: 'HOST_BACKUP_REQUIRED',
          error: 'Multi-tenant deployments must run backups from the host CLI.'
        });
      }
      const check = db.prepare('PRAGMA quick_check').get();
      if (check?.quick_check !== 'ok') {
        return res.status(500).json({ error: 'Database quick_check failed; backup aborted.' });
      }
      fs.mkdirSync(resolvedBackupDir, { recursive: true, mode: 0o700 });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const filename = `aquaops-${stamp}.db`;
      const target = path.join(resolvedBackupDir, filename);
      await db.backup(target);
      fs.chmodSync(target, 0o600);
      const stats = fs.statSync(target);
      writeAudit('system', 'backup', req.user.id, 'created', { filename, sizeBytes: stats.size });
      res.status(201).json({ filename, sizeBytes: stats.size, createdAt: stats.mtime.toISOString() });
    } catch (error) {
      next(error);
    }
  });

  app.get('/api/admin/system/backups/:filename', authenticate, requireAdmin, (req, res) => {
    if (!singleOrgOwnedBy(req.user.organization_id)) {
      return res.status(403).json({ code: 'HOST_BACKUP_REQUIRED', error: 'Host backup CLI required.' });
    }
    const filename = path.basename(String(req.params.filename || ''));
    if (!BACKUP_NAME_PATTERN.test(filename)) {
      return res.status(400).json({ error: 'Invalid backup filename.' });
    }
    const target = path.join(resolvedBackupDir, filename);
    if (!fs.existsSync(target)) return res.status(404).json({ error: 'Backup not found.' });
    res.set('Content-Type', 'application/x-sqlite3');
    res.set('Content-Disposition', `attachment; filename="${filename}"`);
    res.sendFile(target);
  });

  app.post('/api/admin/users/:id/revoke-sessions', authenticate, requireAdmin, (req, res) => {
    const existing = db.prepare('SELECT id, email FROM users WHERE id = ? AND organization_id = ?')
      .get(req.params.id, req.user.organization_id);
    if (!existing) return res.status(404).json({ error: 'User not found.' });
    const result = db.prepare('DELETE FROM sessions WHERE user_id = ?').run(existing.id);
    writeAudit('user', existing.id, req.user.id, 'sessions_revoked', { count: result.changes });
    res.json({ revoked: result.changes });
  });

  app.patch('/api/admin/organization', authenticate, requireAdmin, (req, res, next) => {
    try {
      const name = validate.text(req.body.name, 'Organization name', 2, 120);
      const now = new Date().toISOString();
      db.prepare('UPDATE organizations SET name = ?, updated_at = ? WHERE id = ?')
        .run(name, now, req.user.organization_id);
      writeAudit('organization', req.user.organization_id, req.user.id, 'renamed', { name });
      res.json(db.prepare('SELECT id, name, slug, status, plan FROM organizations WHERE id = ?').get(req.user.organization_id));
    } catch (error) {
      next(error);
    }
  });
}

module.exports = { registerTopologyRoutes };
