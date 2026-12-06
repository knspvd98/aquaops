import {
  NODE_TYPE_LABELS,
  PIPE_CLASS_LABELS,
  PIPE_MATERIAL_LABELS,
  VALVE_STATES,
  VALVE_STATE_LABELS
} from './topology-engine.js';

function el(tag, className = '', text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const LEGENDS = {
  class: [
    { color: '#0c4a6e', label: 'Transmission main (DN300+)' },
    { color: '#087e72', label: 'Distribution main' },
    { color: '#64748b', label: 'Service line' },
    { color: '#c53030', label: 'Active leak / fault', dashed: true }
  ],
  diameter: [
    { color: '#0f3d5e', label: 'DN350+ (Trunk)' },
    { color: '#0e6380', label: 'DN250 – DN349' },
    { color: '#1a8b8c', label: 'DN150 – DN249' },
    { color: '#61a5b8', label: '< DN150' }
  ],
  material: [
    { color: '#9f3a38', label: 'Cast iron' },
    { color: '#b95f18', label: 'Asbestos cement' },
    { color: '#3e5c76', label: 'Steel' },
    { color: '#087e72', label: 'Ductile iron' },
    { color: '#1e78c8', label: 'HDPE (PE)' },
    { color: '#2d8a4e', label: 'PVC' }
  ],
  risk: [
    { color: '#b32828', label: 'Critical risk (70–100)' },
    { color: '#d45a1e', label: 'High risk (50–69)' },
    { color: '#c28518', label: 'Moderate risk (30–49)' },
    { color: '#2e7d4b', label: 'Low risk (0–29)' }
  ],
  zone: [
    { color: '#087e72', label: 'Pressure zones & DMAs (shaded)' },
    { color: '#2e7d4b', label: 'Normal static pressure (1.5–6.0 bar)' },
    { color: '#d45a1e', label: 'Low / high pressure anomaly' }
  ]
};

function factRow(term, value) {
  const row = el('div');
  row.append(el('dt', '', term), el('dd', '', value));
  return row;
}

export function renderTopologyInspector(container, {
  topology,
  styleMode,
  selection,
  isolationTrace,
  simulatedStuckValveIds,
  complaintTrace,
  onSelectFeature,
  onTraceIsolation,
  onToggleStuckValve,
  onCreateOutageFromTrace,
  onClearTrace,
  onValveStateChange,
  onFocusLocation,
  onAnalyzeComplaints,
  onExport
}) {
  if (!container) return;
  const zones = topology?.zones || [];
  const nodes = topology?.nodes || [];
  const pipes = topology?.pipes || [];
  const summary = topology?.summary || {};
  const zoneMap = new Map(zones.map((zone) => [zone.id, zone]));
  const nodeMap = new Map(nodes.map((node) => [node.id, node]));

  const fragments = [];

  // 1. Active Isolation Trace View
  if (isolationTrace) {
    const header = el('div', 'topo-panel__header');
    const titleWrap = el('div');
    titleWrap.append(
      el('span', 'eyebrow', 'Valve isolation trace'),
      el('h3', '', `${isolationTrace.valvesToClose.length} valve${isolationTrace.valvesToClose.length === 1 ? '' : 's'} to close`)
    );
    const clearBtn = el('button', 'text-button', 'Clear');
    clearBtn.type = 'button';
    clearBtn.addEventListener('click', onClearTrace);
    header.append(titleWrap, clearBtn);
    fragments.push(header);

    if (isolationTrace.hasUncontrolledSource) {
      fragments.push(el('div', 'topo-alert topo-alert--danger', 'Warning: An active water source or pump station is inside this shutoff zone without a separating valve.'));
    }
    if (isolationTrace.bypassedValves?.length) {
      fragments.push(el('div', 'topo-alert topo-alert--warning', `Expanded shutoff: bypassed ${isolationTrace.bypassedValves.length} inoperable/stuck valve(s) (${isolationTrace.bypassedValves.map((v) => v.code).join(', ')}).`));
    }

    const stats = el('div', 'topo-kpis');
    const kpis = [
      ['Valves to close', String(isolationTrace.valvesToClose.length)],
      ['Impacted accounts', String(isolationTrace.accountBreakdown?.total || 0)],
      ['Dry mains', `${Math.round((isolationTrace.totalAffectedLengthMeters || 0) / 100) / 10} km`],
      ['Hydrants offline', String(isolationTrace.outOfServiceHydrants?.length || 0)]
    ];
    kpis.forEach(([label, val]) => {
      const card = el('div', 'topo-kpi');
      card.append(el('span', '', label), el('strong', '', val));
      stats.append(card);
    });
    fragments.push(stats);

    // Valves to close list with stuck-valve simulation toggle
    const valveSection = el('section', 'topo-section');
    valveSection.append(el('h4', '', 'Shutoff valves'));
    if (!isolationTrace.valvesToClose.length) {
      valveSection.append(el('p', 'topo-muted', 'No additional open valves found on the boundary.'));
    } else {
      const list = el('div', 'topo-list');
      isolationTrace.valvesToClose.forEach((valve) => {
        const row = el('div', 'topo-list-row');
        const info = el('div');
        info.append(
          el('strong', '', `${valve.code} · ${valve.name}`),
          el('small', '', valve.address || 'No street address')
        );
        const actions = el('div', 'topo-row-actions');
        const locateBtn = el('button', 'text-button', 'Locate');
        locateBtn.type = 'button';
        locateBtn.addEventListener('click', () => {
          if (valve.location) onFocusLocation(valve.location.lat, valve.location.lng, 16);
        });
        const stuckBtn = el('button', 'text-button text-button--danger', 'Stuck?');
        stuckBtn.type = 'button';
        stuckBtn.title = 'Simulate this valve being inoperable and recalculate next upstream valves';
        stuckBtn.addEventListener('click', () => onToggleStuckValve(valve.id));
        actions.append(locateBtn, stuckBtn);
        row.append(info, actions);
        list.append(row);
      });
      valveSection.append(list);
    }

    if (simulatedStuckValveIds?.length) {
      const simWrap = el('div', 'topo-sim-bar');
      simWrap.append(el('small', '', `Simulated stuck valves: ${simulatedStuckValveIds.length}`));
      const resetSim = el('button', 'text-button', 'Reset simulation');
      resetSim.type = 'button';
      resetSim.addEventListener('click', () => onToggleStuckValve(null));
      simWrap.append(resetSim);
      valveSection.append(simWrap);
    }
    fragments.push(valveSection);

    // Impacted accounts breakdown
    const accSection = el('section', 'topo-section');
    const br = isolationTrace.accountBreakdown || { total: 0, household: 0, business: 0, government: 0 };
    accSection.append(
      el('h4', '', `Impacted service accounts (${br.total})`),
      el('p', 'topo-muted', `Households: ${br.household} · Business: ${br.business} · Civic/Gov: ${br.government}`)
    );
    if (isolationTrace.affectedAccounts?.length) {
      const accList = el('div', 'topo-list');
      isolationTrace.affectedAccounts.slice(0, 8).forEach((account) => {
        const row = el('div', 'topo-list-row');
        const info = el('div');
        info.append(
          el('strong', '', `${account.accountNumber} · ${account.customerName}`),
          el('small', '', `${account.serviceAddress} (${account.customerType})`)
        );
        row.append(info);
        accList.append(row);
      });
      if (isolationTrace.affectedAccounts.length > 8) {
        accList.append(el('small', 'topo-muted', `+ ${isolationTrace.affectedAccounts.length - 8} more account(s)`));
      }
      accSection.append(accList);
    }
    fragments.push(accSection);

    const ctaWrap = el('div', 'topo-cta');
    const outageBtn = el('button', 'button button--primary', 'Create outage & notify affected');
    outageBtn.type = 'button';
    outageBtn.addEventListener('click', () => onCreateOutageFromTrace(isolationTrace));
    ctaWrap.append(outageBtn);
    fragments.push(ctaWrap);

    container.replaceChildren(...fragments);
    return;
  }

  // 2. Complaint Root-Cause Analysis View
  if (complaintTrace) {
    const header = el('div', 'topo-panel__header');
    const titleWrap = el('div');
    titleWrap.append(
      el('span', 'eyebrow', 'Upstream root-cause analysis'),
      el('h3', '', `${complaintTrace.linkedComplaints} of ${complaintTrace.analyzedComplaints} open complaints linked`)
    );
    const clearBtn = el('button', 'text-button', 'Clear');
    clearBtn.type = 'button';
    clearBtn.addEventListener('click', onClearTrace);
    header.append(titleWrap, clearBtn);
    fragments.push(header);

    const section = el('section', 'topo-section');
    section.append(el('h4', '', 'Most likely fault locations'));
    if (!complaintTrace.suspects?.length) {
      section.append(el('p', 'topo-muted', 'No open water-supply complaints could be correlated to the current network topology.'));
    } else {
      const list = el('div', 'topo-list');
      complaintTrace.suspects.forEach((suspect) => {
        const row = el('div', 'topo-list-row topo-list-row--stacked');
        const top = el('div', 'topo-row-head');
        top.append(
          el('strong', '', `${suspect.code} · ${suspect.name}`),
          el('span', `topo-badge topo-badge--${suspect.confidence >= 70 ? 'danger' : 'warning'}`, `${suspect.confidence}% match`)
        );
        const detail = el('small', '', `Explains ${suspect.coveredCount}/${suspect.totalComplaints} complaint(s): ${suspect.workOrderReferences.join(', ')}`);
        const actions = el('div', 'topo-row-actions');
        const traceBtn = el('button', 'text-button', 'Locate & trace isolation');
        traceBtn.type = 'button';
        traceBtn.addEventListener('click', () => {
          if (suspect.location) onFocusLocation(suspect.location.lat, suspect.location.lng, 15);
          if (suspect.kind === 'pipe') onTraceIsolation({ pipeId: suspect.id });
          else onTraceIsolation({ nodeId: suspect.id });
        });
        actions.append(traceBtn);
        row.append(top, detail, actions);
        list.append(row);
      });
      section.append(list);
    }
    fragments.push(section);
    container.replaceChildren(...fragments);
    return;
  }

  // 3. Selected Pipe Passport
  if (selection?.kind === 'pipe') {
    const pipe = pipes.find((item) => item.id === selection.id) || selection.item;
    if (pipe) {
      const header = el('div', 'topo-panel__header');
      const titleWrap = el('div');
      titleWrap.append(
        el('span', 'eyebrow', PIPE_CLASS_LABELS[pipe.pipeClass] || 'Water pipe'),
        el('h3', '', `${pipe.code} · ${pipe.name || `DN${pipe.diameterMm}`}`)
      );
      const closeBtn = el('button', 'text-button', 'Summary');
      closeBtn.type = 'button';
      closeBtn.addEventListener('click', () => onSelectFeature(null));
      header.append(titleWrap, closeBtn);
      fragments.push(header);

      const zone = zoneMap.get(pipe.pressureZoneId);
      const startNode = nodeMap.get(pipe.startNodeId);
      const endNode = nodeMap.get(pipe.endNodeId);
      const facts = el('dl', 'account-facts topo-facts');
      facts.append(
        factRow('Diameter', `DN${pipe.diameterMm} mm`),
        factRow('Material', PIPE_MATERIAL_LABELS[pipe.material] || pipe.material),
        factRow('Length', `${Math.round(pipe.lengthM || 0)} m`),
        factRow('Installed', pipe.installedYear ? `${pipe.installedYear} (${Math.max(0, new Date().getFullYear() - pipe.installedYear)} yrs)` : 'Unknown'),
        factRow('Status', `${pipe.status} · Condition: ${pipe.condition}`),
        factRow('Break risk', pipe.risk ? `${pipe.risk.score}/100 (${pipe.risk.level})${pipe.risk.factors?.length ? ` · ${pipe.risk.factors.join(', ')}` : ''}` : '—'),
        factRow('Recorded breaks', String(pipe.breakCount || 0)),
        factRow('Burial depth', Number.isFinite(pipe.depthM) ? `${pipe.depthM} m` : '—'),
        factRow('Zone', zone ? `${zone.code} · ${zone.name}` : 'Unassigned'),
        factRow('Endpoints', `${startNode?.code || '?'} ↔ ${endNode?.code || '?'}`)
      );
      fragments.push(facts);

      const cta = el('div', 'topo-cta');
      const traceBtn = el('button', 'button button--primary', 'Trace valve isolation');
      traceBtn.type = 'button';
      traceBtn.addEventListener('click', () => onTraceIsolation({ pipeId: pipe.id }));
      cta.append(traceBtn);
      fragments.push(cta);

      container.replaceChildren(...fragments);
      return;
    }
  }

  // 4. Selected Node Passport
  if (selection?.kind === 'node') {
    const node = nodes.find((item) => item.id === selection.id) || selection.item;
    if (node) {
      const header = el('div', 'topo-panel__header');
      const titleWrap = el('div');
      titleWrap.append(
        el('span', 'eyebrow', NODE_TYPE_LABELS[node.type] || node.type),
        el('h3', '', `${node.code} · ${node.name}`)
      );
      const closeBtn = el('button', 'text-button', 'Summary');
      closeBtn.type = 'button';
      closeBtn.addEventListener('click', () => onSelectFeature(null));
      header.append(titleWrap, closeBtn);
      fragments.push(header);

      const zone = zoneMap.get(node.pressureZoneId);
      const pressure = node.estimatedPressure;
      const pressureText = pressure && Number.isFinite(pressure.pressureBar)
        ? `${pressure.pressureBar.toFixed(2)} bar (${pressure.status})`
        : 'Needs elevation / source head';

      const facts = el('dl', 'account-facts topo-facts');
      facts.append(
        factRow('Status', node.valveState ? `${node.status} · Valve: ${VALVE_STATE_LABELS[node.valveState] || node.valveState}` : node.status),
        factRow('Address', node.address || '—'),
        factRow('Elevation', Number.isFinite(node.elevationM) ? `${node.elevationM} m ASL` : 'Not set'),
        factRow('Est. static pressure', pressureText),
        factRow('Depth', Number.isFinite(node.depthM) ? `${node.depthM} m` : '—'),
        factRow('Pressure zone', zone ? `${zone.code} · ${zone.name}` : 'Unassigned'),
        factRow('Linked customers', String(node.linkedAccounts || 0)),
        factRow('Field verified', node.verifiedAt ? new Date(node.verifiedAt).toLocaleDateString() : 'Not yet verified')
      );
      if (node.notes) facts.append(factRow('Notes', node.notes));
      fragments.push(facts);

      if (node.type === 'valve') {
        const valveBox = el('section', 'topo-section');
        valveBox.append(el('h4', '', 'Operational valve state'));
        const buttons = el('div', 'topo-state-grid');
        VALVE_STATES.forEach((stateValue) => {
          const btn = el('button', `button button--ghost topo-state-btn${node.valveState === stateValue ? ' is-selected' : ''}`, VALVE_STATE_LABELS[stateValue]);
          btn.type = 'button';
          btn.addEventListener('click', () => onValveStateChange(node.id, stateValue));
          buttons.append(btn);
        });
        valveBox.append(buttons);
        fragments.push(valveBox);
      }

      const cta = el('div', 'topo-cta');
      const traceBtn = el('button', 'button button--primary', 'Trace isolation from node');
      traceBtn.type = 'button';
      traceBtn.addEventListener('click', () => onTraceIsolation({ nodeId: node.id }));
      cta.append(traceBtn);
      fragments.push(cta);

      container.replaceChildren(...fragments);
      return;
    }
  }

  // 5. Default Operational Topology Overview
  const header = el('div', 'topo-panel__header');
  const titleWrap = el('div');
  titleWrap.append(
    el('span', 'eyebrow', 'Water network topology'),
    el('h3', '', `${pipes.length} pipes · ${nodes.length} nodes`)
  );
  header.append(titleWrap);
  fragments.push(header);

  if (!nodes.length && !pipes.length) {
    const empty = el('div', 'topo-empty');
    empty.append(
      el('strong', '', 'No pipe topology loaded yet'),
      el('p', '', 'Ask your GIS administrator to import GeoJSON, EPANET .inp, CSV, or draw the network in the Admin Console.')
    );
    fragments.push(empty);
    container.replaceChildren(...fragments);
    return;
  }

  const highRiskPipes = pipes
    .filter((pipe) => (pipe.risk?.score || 0) >= 50 || pipe.status === 'leaking')
    .sort((a, b) => (b.risk?.score || 0) - (a.risk?.score || 0));

  const stats = el('div', 'topo-kpis');
  [
    ['Total mains', `${summary.totalLengthKm ?? 0} km`],
    ['Isolation valves', String(summary.valves ?? 0)],
    ['Linked accounts', `${summary.linkedAccounts ?? 0}/${summary.totalAccounts ?? 0}`],
    ['High-risk mains', String(highRiskPipes.length)]
  ].forEach(([label, val]) => {
    const card = el('div', 'topo-kpi');
    card.append(el('span', '', label), el('strong', '', val));
    stats.append(card);
  });
  fragments.push(stats);

  // Operational Tools
  const tools = el('section', 'topo-section');
  tools.append(el('h4', '', 'Operational analysis'));
  const toolBtns = el('div', 'topo-tool-buttons');
  const complaintBtn = el('button', 'button button--secondary', 'Analyze open complaints');
  complaintBtn.type = 'button';
  complaintBtn.addEventListener('click', onAnalyzeComplaints);
  toolBtns.append(complaintBtn);

  const exportRow = el('div', 'inline-actions');
  const geoBtn = el('button', 'text-button', 'Export GeoJSON');
  geoBtn.type = 'button';
  geoBtn.addEventListener('click', () => onExport('geojson'));
  const inpBtn = el('button', 'text-button', 'Export EPANET .inp');
  inpBtn.type = 'button';
  inpBtn.addEventListener('click', () => onExport('epanet'));
  exportRow.append(geoBtn, inpBtn);
  tools.append(toolBtns, exportRow);
  fragments.push(tools);

  // Legend
  const legendSection = el('section', 'topo-section');
  legendSection.append(el('h4', '', 'Map legend'));
  const legendList = el('div', 'topo-legend');
  (LEGENDS[styleMode] || LEGENDS.class).forEach((entry) => {
    const row = el('span', 'topo-legend-item');
    const swatch = el('i', entry.dashed ? 'topo-swatch topo-swatch--dashed' : 'topo-swatch');
    swatch.style.setProperty('--swatch-color', entry.color);
    row.append(swatch, document.createTextNode(entry.label));
    legendList.append(row);
  });
  legendSection.append(legendList);
  fragments.push(legendSection);

  // High-risk / leaking mains quick jump
  if (highRiskPipes.length) {
    const riskSection = el('section', 'topo-section');
    riskSection.append(el('h4', '', 'Priority mains & leaks'));
    const list = el('div', 'topo-list');
    highRiskPipes.slice(0, 6).forEach((pipe) => {
      const row = el('button', 'topo-list-button');
      row.type = 'button';
      const left = el('span');
      left.append(
        el('strong', '', `${pipe.code} · DN${pipe.diameterMm} ${PIPE_MATERIAL_LABELS[pipe.material] || pipe.material}`),
        el('small', '', pipe.status === 'leaking' ? 'Active leak · click to inspect & trace' : (pipe.risk?.factors?.join(' · ') || pipe.name))
      );
      const badge = el('span', `topo-badge topo-badge--${pipe.risk?.level === 'critical' || pipe.status === 'leaking' ? 'danger' : 'warning'}`, `${pipe.risk?.score ?? 0}`);
      row.append(left, badge);
      row.addEventListener('click', () => {
        if (pipe.coordinates?.length) {
          const mid = pipe.coordinates[Math.floor(pipe.coordinates.length / 2)];
          onFocusLocation(mid[1], mid[0], 15);
        }
        onSelectFeature({ kind: 'pipe', item: pipe });
      });
      list.append(row);
    });
    riskSection.append(list);
    fragments.push(riskSection);
  }

  fragments.push(el('p', 'topo-hint', 'Tip: Click any pipe or valve on the map to inspect its engineering passport or calculate a valve shutoff trace.'));
  container.replaceChildren(...fragments);
}
