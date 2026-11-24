const centerLat = Number(process.env.EXPO_PUBLIC_MAP_CENTER_LAT || 51.1694);
const centerLng = Number(process.env.EXPO_PUBLIC_MAP_CENTER_LNG || 71.4491);

export const demoResidentOrders = [
  {
    id: 'resident-demo-1', reference: 'WO-DEMO-1043', category: 'Low pressure',
    description: 'Low pressure across two floors.', address: 'East service zone',
    status: 'assigned', priority: 'normal', assignedCrewId: 'crew-south',
    location: { lat: centerLat + 0.004, lng: centerLng + 0.015 }, createdAt: new Date(Date.now() - 46 * 60_000).toISOString()
  }
];

export const demoCrewOrders = [
  {
    id: 'crew-demo-1', reference: 'WO-DEMO-1042', category: 'Leak',
    description: 'Water surfacing near the curb and flowing toward the storm drain.',
    address: 'Central service district', status: 'assigned', priority: 'critical',
    assignedCrewId: 'crew-central', location: { lat: centerLat + 0.005, lng: centerLng - 0.004 },
    reporterName: 'Jordan Lee', reporterPhone: '+1 206 555 0114', createdAt: new Date(Date.now() - 74 * 60_000).toISOString()
  },
  {
    id: 'crew-demo-2', reference: 'WO-DEMO-1038', category: 'Water quality',
    description: 'Verify flushing point and collect a field sample.',
    address: 'West service zone', status: 'en_route', priority: 'normal',
    assignedCrewId: 'crew-central', location: { lat: centerLat + 0.033, lng: centerLng - 0.067 },
    reporterName: 'Robin Smith', reporterPhone: '+1 206 555 0199', createdAt: new Date(Date.now() - 130 * 60_000).toISOString()
  }
];
