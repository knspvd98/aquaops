import { appConfig } from './config.js';

const minutesAgo = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
const hoursFromNow = (hours) => new Date(Date.now() + hours * 3_600_000).toISOString();
const [centerLat, centerLng] = appConfig.city.center;
const serviceArea = (area) => `${area}, ${appConfig.city.name}`;
const nearby = (latOffset, lngOffset) => ({ lat: centerLat + latOffset, lng: centerLng + lngOffset });

export const demoCrews = [
  { id: 'crew-north', name: 'North response', lead: 'Maya Chen', vehicle: 'Unit 12', status: 'available', members: 3 },
  { id: 'crew-central', name: 'Central repair', lead: 'Owen Brooks', vehicle: 'Unit 07', status: 'on_site', members: 4 },
  { id: 'crew-south', name: 'South response', lead: 'Avery Davis', vehicle: 'Unit 18', status: 'en_route', members: 2 }
];

export const demoAssets = [
  {
    id: 'asset-main-104', code: 'WM-0104', type: 'pipe', name: 'Central distribution main',
    status: 'maintenance', condition: 'poor', address: serviceArea('Central service district'),
    location: nearby(0.0051, -0.0031), installedAt: '1989-05-14',
    lastInspectedAt: minutesAgo(42_000), nextServiceAt: hoursFromNow(24 * 3),
    notes: 'Recurring joint movement near the east isolation valve.', eventCount: 6,
    createdAt: minutesAgo(300_000), updatedAt: minutesAgo(8)
  },
  {
    id: 'asset-valve-221', code: 'VL-0221', type: 'valve', name: 'Northeast isolation valve',
    status: 'operational', condition: 'fair', address: serviceArea('Northeast service zone'),
    location: nearby(0.0553, 0.0194), installedAt: '2007-09-22',
    lastInspectedAt: minutesAgo(18_000), nextServiceAt: hoursFromNow(24 * 21),
    notes: 'Replacement scheduled during the next planned isolation.', eventCount: 3,
    createdAt: minutesAgo(250_000), updatedAt: minutesAgo(500)
  },
  {
    id: 'asset-hydrant-087', code: 'HY-0087', type: 'hydrant', name: 'North district hydrant 87',
    status: 'operational', condition: 'good', address: serviceArea('North service zone'),
    location: nearby(0.0325, 0.0062), installedAt: '2018-04-06',
    lastInspectedAt: minutesAgo(4_300), nextServiceAt: hoursFromNow(24 * 120),
    notes: '', eventCount: 2, createdAt: minutesAgo(120_000), updatedAt: minutesAgo(4_300)
  },
  {
    id: 'asset-meter-1440', code: 'MT-1440', type: 'meter', name: 'North district bulk meter',
    status: 'operational', condition: 'fair', address: serviceArea('North service zone'),
    location: nearby(0.0327, 0.006), installedAt: '2013-08-19',
    lastInspectedAt: minutesAgo(9_500), nextServiceAt: hoursFromNow(24 * 14),
    notes: 'Lid and frame inspection required.', eventCount: 4,
    createdAt: minutesAgo(170_000), updatedAt: minutesAgo(22)
  }
];

export const demoWorkOrders = [
  {
    id: 'demo-wo-1',
    reference: 'WO-DEMO-1042',
    category: 'Leak',
    description: 'Water surfacing near the curb and flowing toward the storm drain.',
    address: serviceArea('Central service district'),
    reporterName: 'Jordan Lee',
    reporterPhone: '+1 206 555 0114',
    priority: 'critical',
    status: 'on_site',
    assignedCrewId: 'crew-central',
    assignedDispatcherId: 'demo-dispatcher',
    assetId: 'asset-main-104',
    serviceAccountId: 'demo-account-100042',
    source: 'mobile',
    location: nearby(0.0052, -0.0029),
    createdAt: minutesAgo(74),
    updatedAt: minutesAgo(8)
  },
  {
    id: 'demo-wo-2',
    reference: 'WO-DEMO-1043',
    category: 'Low pressure',
    description: 'Low pressure reported across two floors of the building.',
    address: serviceArea('East service zone'),
    reporterName: 'Taylor Morgan',
    reporterPhone: '+1 206 555 0168',
    priority: 'high',
    status: 'assigned',
    assignedCrewId: 'crew-south',
    assignedDispatcherId: 'demo-supervisor',
    serviceAccountId: 'demo-account-100117',
    source: 'phone',
    location: nearby(0.0039, 0.015),
    createdAt: minutesAgo(46),
    updatedAt: minutesAgo(18)
  },
  {
    id: 'demo-wo-3',
    reference: 'WO-DEMO-1044',
    category: 'Meter issue',
    description: 'Meter box lid is damaged and creates a trip hazard.',
    address: serviceArea('North service zone'),
    reporterName: 'Casey Reed',
    reporterPhone: '+1 206 555 0182',
    priority: 'normal',
    status: 'new',
    assignedCrewId: '',
    assignedDispatcherId: '',
    assetId: 'asset-meter-1440',
    serviceAccountId: 'demo-account-100284',
    source: 'mobile',
    location: nearby(0.0327, 0.006),
    createdAt: minutesAgo(22),
    updatedAt: minutesAgo(22)
  },
  {
    id: 'demo-wo-4',
    reference: 'WO-DEMO-1038',
    category: 'Water quality',
    description: 'Cloudy water after planned maintenance; flushing instructions provided.',
    address: serviceArea('West service zone'),
    reporterName: 'Robin Smith',
    reporterPhone: '+1 206 555 0199',
    priority: 'normal',
    status: 'resolved',
    assignedCrewId: 'crew-north',
    assignedDispatcherId: 'demo-dispatcher',
    serviceAccountId: 'demo-account-100391',
    source: 'web',
    location: nearby(0.0332, -0.0671),
    createdAt: minutesAgo(390),
    updatedAt: minutesAgo(62)
  }
];

export const demoServiceAccounts = [
  {
    id: 'demo-account-100042', accountNumber: '100042-8', customerName: 'Jordan Lee',
    customerType: 'household', status: 'past_due', serviceAddress: serviceArea('Central service district'),
    district: 'Central district', phone: '+1 206 555 0114', email: 'jordan.lee@example.net',
    balanceCents: 12840, meterSerial: 'WM-883104', meterReading: 418.7,
    lastReadAt: minutesAgo(24 * 60 * 21), location: nearby(0.0052, -0.0029),
    createdAt: minutesAgo(900_000), updatedAt: minutesAgo(8)
  },
  {
    id: 'demo-account-100117', accountNumber: '100117-3', customerName: 'Taylor Morgan',
    customerType: 'business', status: 'active', serviceAddress: serviceArea('East service zone'),
    district: 'East district', phone: '+1 206 555 0168', email: 'facilities@example.net',
    balanceCents: 0, meterSerial: 'WM-910247', meterReading: 5821.2,
    lastReadAt: minutesAgo(24 * 60 * 8), location: nearby(0.0039, 0.015),
    createdAt: minutesAgo(720_000), updatedAt: minutesAgo(18)
  },
  {
    id: 'demo-account-100284', accountNumber: '100284-1', customerName: 'Casey Reed',
    customerType: 'household', status: 'active', serviceAddress: serviceArea('North service zone'),
    district: 'North district', phone: '+1 206 555 0182', email: 'casey.reed@example.net',
    balanceCents: 0, meterSerial: 'WM-774012', meterReading: 226.4,
    lastReadAt: minutesAgo(24 * 60 * 34), location: nearby(0.0327, 0.006),
    createdAt: minutesAgo(640_000), updatedAt: minutesAgo(22)
  },
  {
    id: 'demo-account-100391', accountNumber: '100391-6', customerName: 'Robin Smith',
    customerType: 'household', status: 'active', serviceAddress: serviceArea('West service zone'),
    district: 'West district', phone: '+1 206 555 0199', email: 'robin.smith@example.net',
    balanceCents: 0, meterSerial: 'WM-668401', meterReading: 319.9,
    lastReadAt: minutesAgo(24 * 60 * 13), location: nearby(0.0332, -0.0671),
    createdAt: minutesAgo(580_000), updatedAt: minutesAgo(62)
  },
  {
    id: 'demo-account-100552', accountNumber: '100552-0', customerName: 'North Community Center',
    customerType: 'government', status: 'disconnected', serviceAddress: serviceArea('North civic block'),
    district: 'North district', phone: '+1 206 555 0120', email: 'property@example.net',
    balanceCents: 475900, meterSerial: '', meterReading: null, lastReadAt: '',
    location: nearby(0.041, 0.009), createdAt: minutesAgo(1_100_000), updatedAt: minutesAgo(140)
  }
];

export const demoOutages = [
  {
    id: 'demo-outage-1',
    title: 'Emergency main repair',
    address: serviceArea('Central service district'),
    reason: 'Isolation required for an urgent main repair.',
    status: 'active',
    impactedCustomers: 84,
    startAt: minutesAgo(66),
    estimatedRestoreAt: hoursFromNow(2),
    location: nearby(0.0054, -0.0043),
    createdAt: minutesAgo(70),
    updatedAt: minutesAgo(12)
  },
  {
    id: 'demo-outage-2',
    title: 'Valve replacement',
    address: serviceArea('Northeast service zone'),
    reason: 'Planned valve renewal.',
    status: 'scheduled',
    impactedCustomers: 31,
    startAt: hoursFromNow(18),
    estimatedRestoreAt: hoursFromNow(23),
    location: nearby(0.0553, 0.0194),
    createdAt: minutesAgo(500),
    updatedAt: minutesAgo(500)
  }
];

export const demoLocations = [
  {
    userId: 'demo-crew-north', displayName: 'Maya Chen', role: 'crew',
    crewId: 'crew-north', crewName: 'North response', crewStatus: 'available', activeAssignments: 0,
    location: nearby(0.018, -0.012), accuracy: 18, recordedAt: minutesAgo(4)
  },
  {
    userId: 'demo-crew-central', displayName: 'Owen Brooks', role: 'crew',
    crewId: 'crew-central', crewName: 'Central repair', crewStatus: 'on_site', activeAssignments: 1,
    location: nearby(0.005, -0.004), accuracy: 12, recordedAt: minutesAgo(2)
  },
  {
    userId: 'demo-crew-south', displayName: 'Avery Davis', role: 'crew',
    crewId: 'crew-south', crewName: 'South response', crewStatus: 'en_route', activeAssignments: 1,
    location: nearby(-0.02, 0.015), accuracy: 25, recordedAt: minutesAgo(7)
  }
];

export const demoMessages = [
  {
    id: 'demo-message-1', workOrderId: 'demo-wo-1',
    author: { id: 'demo-resident-1', displayName: 'Jordan Lee', role: 'resident' },
    body: 'The water has reached the storm drain. Is the crew already nearby?',
    visibility: 'shared', createdAt: minutesAgo(26), read: false
  },
  {
    id: 'demo-message-2', workOrderId: 'demo-wo-1',
    author: { id: 'demo-dispatcher', displayName: 'Demo Dispatcher', role: 'dispatcher' },
    body: 'Yes. Central repair is on site now. Please keep clear of the curb until they isolate the main.',
    visibility: 'shared', createdAt: minutesAgo(19), read: true
  },
  {
    id: 'demo-message-3', workOrderId: 'demo-wo-2',
    author: { id: 'demo-crew-south', displayName: 'Avery Davis', role: 'crew' },
    body: 'Heading to the address. Estimated arrival in 12 minutes.',
    visibility: 'shared', createdAt: minutesAgo(11), read: false
  }
];
