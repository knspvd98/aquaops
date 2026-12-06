import topology from '../../server/gis/topology.js';

export const {
  MATERIAL_ROUGHNESS,
  NODE_STATUSES,
  NODE_TYPES,
  PIPE_CLASSES,
  PIPE_CONDITIONS,
  PIPE_MATERIALS,
  PIPE_STATUSES,
  SOURCE_NODE_TYPES,
  VALVE_STATES,
  ZONE_TYPES,
  buildAdjacency,
  computePipeRisk,
  distanceMeters,
  estimateStaticPressures,
  exportEpanetInp,
  exportGeoJson,
  findNearestNode,
  generateStarterCityNetwork,
  parseCsvImport,
  parseEpanetInp,
  parseGeoJsonImport,
  polylineLengthMeters,
  traceComplaints,
  traceIsolation,
  validateTopology
} = topology;

export const NODE_TYPE_LABELS = Object.freeze({
  source: 'Water source / WTP',
  reservoir: 'Reservoir / tank',
  pump_station: 'Pump station',
  valve: 'Isolation valve',
  hydrant: 'Fire hydrant',
  junction: 'Junction',
  chamber: 'Valve chamber',
  service_tap: 'Service tap',
  meter_pit: 'Bulk meter pit',
  pressure_regulator: 'Pressure regulator (PRV)'
});

export const PIPE_MATERIAL_LABELS = Object.freeze({
  cast_iron: 'Cast iron',
  ductile_iron: 'Ductile iron',
  steel: 'Steel',
  hdpe: 'HDPE (PE)',
  pvc: 'PVC',
  asbestos_cement: 'Asbestos cement',
  concrete: 'Concrete',
  copper: 'Copper',
  unknown: 'Unknown'
});

export const PIPE_CLASS_LABELS = Object.freeze({
  transmission: 'Transmission main',
  distribution: 'Distribution main',
  service_line: 'Service line'
});

export const VALVE_STATE_LABELS = Object.freeze({
  open: 'Open',
  closed: 'Closed',
  throttled: 'Throttled',
  inoperable: 'Inoperable (stuck)'
});
