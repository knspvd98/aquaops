const { randomUUID } = require('node:crypto');

function fail(status, message) {
  throw Object.assign(new Error(message), { incidentStatus: status });
}

function input(value, max, name) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) fail(400, 'Invalid ' + name + '.');
  return value.trim();
}

function registerIncidents(app, db, authenticate, requireStaff, audit) {
  const base = '/api/incidents';
  const scoped = db.prepare('SELECT * FROM incidents WHERE id=? AND organization_id=?');
  const roles = [authenticate, requireStaff];
  const work = db.prepare('SELECT id, reference, address, status, assigned_crew_id AS crewId FROM work_orders WHERE incident_id=? ORDER BY created_at');
  const outages = db.prepare('SELECT id,title,status,start_at AS startedAt FROM outages WHERE incident_id=? ORDER BY start_at');
  const points = db.prepare('SELECT id,address,district,restored_at AS restoredAt FROM outage_addresses WHERE outage_id=? ORDER BY district,address');
  const reports = db.prepare(`SELECT r.id,r.address,r.summary,r.created_at AS time,w.reference FROM resident_reports r
    JOIN work_orders w ON w.id=r.work_order_id WHERE w.incident_id=? ORDER BY r.created_at DESC`);
  const handovers = db.prepare(`SELECT h.id,h.author_id AS authorId,h.body,h.created_at AS time,u.display_name AS author,h.accepted_at AS acceptedAt,
    a.display_name AS acceptedBy FROM incident_handovers h JOIN users u ON h.author_id=u.id
    LEFT JOIN users a ON a.id=h.accepted_by WHERE h.incident_id=? ORDER BY h.id DESC`);
  function detail(row, viewer) {
    return {id:row.id,title:row.title,revision:row.revision,closedAt:row.closed_at,createdAt:row.created_at,
      work:work.all(row.id), reports:reports.all(row.id), handovers:handovers.all(row.id).map(note=>({...note,canAccept:!note.acceptedAt && note.authorId!==viewer.id})),
      outages:outages.all(row.id).map(item => ({...item, addresses:points.all(item.id)}))};
  }
  app.get(base, ...roles, (req,res) => {
    const items = db.prepare(`SELECT id,title,revision,closed_at AS closedAt FROM incidents
      WHERE organization_id=? ORDER BY closed_at IS NOT NULL, created_at DESC`).all(req.user.organization_id);
    const districts = db.prepare('SELECT DISTINCT district FROM gis_addresses WHERE organization_id=? ORDER BY district').all(req.user.organization_id);
    const orderId = typeof req.query.order === 'string' ? req.query.order : '';
    const selected = db.prepare('SELECT address,incident_id FROM work_orders WHERE organization_id=? AND id=?').get(req.user.organization_id,orderId);
    const candidates = selected ? db.prepare(`SELECT DISTINCT i.id,i.title FROM incidents i JOIN work_orders w ON w.incident_id=i.id
      WHERE i.organization_id=? AND i.closed_at IS NULL AND trim(w.address)=trim(?) ORDER BY i.title`).all(req.user.organization_id,selected.address) : [];
    res.json({items, districts:districts.map(row=>row.district), candidates, linked:selected?.incident_id||null});
  });
  app.get(base+'/:id', ...roles, (req,res) => {
    const row=scoped.get(req.params.id,req.user.organization_id);
    if (!row) return res.status(404).json({error:'Incident not found.'});
    res.json(detail(row,req.user));
  });
  function link(user, id, orderId) {
    const order = db.prepare('SELECT incident_id FROM work_orders WHERE organization_id=? AND id=?').get(user.organization_id,input(orderId,100,'work order'));
    if (!order) fail(404,'Work order not found.');
    if (order.incident_id && order.incident_id!==id) fail(409,'This order already belongs to another incident.');
    db.prepare('UPDATE work_orders SET incident_id=? WHERE id=?').run(id,orderId);
  }
  function outage(user,id,body,now) {
    const title = input(body.title,120,'interruption title');
    if (!Array.isArray(body.addresses) || body.addresses.length>500) fail(400,'Provide up to 500 addresses or a district.');
    const addresses = body.addresses.map(text=>({address:input(text,240,'address'),district:''}));
    if (body.district) {
      const district = input(body.district,180,'district');
      const catalog=db.prepare('SELECT DISTINCT address,district FROM gis_addresses WHERE organization_id=? AND district=?').all(user.organization_id,district);
      if (!catalog.length) fail(400,'Unknown district.');
      addresses.push(...catalog);
    }
    if (!addresses.length) fail(400,'Select a district or enter an address.');
    const oid=randomUUID();
    db.prepare(`INSERT INTO outages(id,organization_id,incident_id,title,address,status,start_at,created_by,created_at,updated_at)
      VALUES (?,?,?,?,?,'active',?,?,?,?)`).run(oid,user.organization_id,id,title,body.district||addresses[0].address,now,user.id,now,now);
    const insert=db.prepare('INSERT INTO outage_addresses(outage_id,address,address_key,district) VALUES (?,?,?,?) ON CONFLICT DO NOTHING');
    const known=new Set(addresses.filter(row=>row.district).map(row=>row.address.normalize('NFC').toLowerCase()));
    for (const row of addresses) {
      const key=row.address.normalize('NFC').toLowerCase();
      if (row.district || !known.has(key)) insert.run(oid,row.address,key,row.district);
    }
    return oid;
  }
  function command(req) {
    const user=req.user, body=req.body||{}, now=new Date().toISOString();
    if (!req.params.id) {
      const id=randomUUID();
      db.prepare('INSERT INTO incidents(id,organization_id,title,created_at,created_by) VALUES(?,?,?,?,?)')
        .run(id,user.organization_id,input(body.title,160,'incident title'),now,user.id);
      if (body.orderId) link(user,id,body.orderId);
      audit('incident',id,user.id,'opened',{});
      return detail(scoped.get(id,user.organization_id),user);
    }
    const id=req.params.id, row=scoped.get(id,user.organization_id);
    if (!row) fail(404,'Incident not found.');
    if (row.revision!==body.revision) fail(409,'Another dispatcher updated this record. Refresh before submitting.');
    if (row.closed_at) fail(409,'This incident has been closed.');
    let event={};
    switch (body.action) {
      case 'link': link(user,id,body.orderId); event={orderId:body.orderId}; break;
      case 'outage': event={outageId:outage(user,id,body,now)}; break;
      case 'restore': {
        const address=db.prepare(`SELECT a.id,a.outage_id FROM outage_addresses a JOIN outages o ON a.outage_id=o.id
          WHERE a.id=? AND o.incident_id=? AND a.restored_at IS NULL`).get(Number(body.addressId),id);
        if (!address) fail(409,'Address is not awaiting restoration on this incident.');
        db.prepare('UPDATE outage_addresses SET restored_at=?,restored_by=? WHERE id=?').run(now,user.id,address.id);
        db.prepare(`UPDATE outages SET updated_at=?,status=CASE WHEN EXISTS
          (SELECT 1 FROM outage_addresses WHERE outage_id=? AND restored_at IS NULL) THEN 'active' ELSE 'resolved' END WHERE id=?`)
          .run(now,address.outage_id,address.outage_id);
        event={addressId:address.id}; break;
      }
      case 'handover':
        db.prepare('INSERT INTO incident_handovers(incident_id,author_id,body,created_at) VALUES(?,?,?,?)')
          .run(id,user.id,input(body.note,2000,'handover note'),now); break;
      case 'accept':
        if (!db.prepare(`UPDATE incident_handovers SET accepted_at=?,accepted_by=?
          WHERE id=? AND incident_id=? AND accepted_at IS NULL AND author_id<>?`).run(now,user.id,body.handoverId,id,user.id).changes)
          fail(409,'The incoming dispatcher must accept an outstanding handover.');
        break;
      case 'close':
        if (work.all(id).some(w=>!['closed','resolved'].includes(w.status)) || outages.all(id).some(o=>o.status!=='resolved')) {
          fail(409,'Resolve linked work and restore all addresses before closing.');
        }
        db.prepare('UPDATE incidents SET closed_at=? WHERE id=?').run(now,id); break;
      default: fail(400,'Unknown incident action.');
    }
    audit('incident',id,user.id,body.action,event);
    db.prepare('UPDATE incidents SET revision=revision+1 WHERE id=?').run(id);
    return detail(scoped.get(id,user.organization_id),user);
  }
  const commit=db.transaction(command);
  for (const path of [base,base+'/:id']) app.post(path,...roles,(req,res,next)=>{
    try { res.status(req.params.id?200:201).json(commit.immediate(req)); }
    catch(error) { if (error.incidentStatus) res.status(error.incidentStatus).json({error:error.message}); else next(error); }
  });
}
module.exports={registerIncidents};
