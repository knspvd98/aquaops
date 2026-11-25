const STORAGE_KEY = 'aquaops.deployment.v1';

const numberFromEnv = (value, fallback) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

const booleanFromEnv = (value, fallback) => {
  if (value === undefined || value === '') return fallback;
  return String(value).toLowerCase() === 'true';
};

function safeHttpUrl(value, { optional = false } = {}) {
  const candidate = String(value || '').trim();
  if (!candidate && optional) return '';
  try {
    const parsed = new URL(candidate);
    const localHttp = parsed.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(parsed.hostname);
    if ((!localHttp && parsed.protocol !== 'https:') || parsed.username || parsed.password) throw new Error();
    return candidate.replace(/\/$/, '');
  } catch {
    throw new Error('GIS links must use HTTPS (local development may use localhost HTTP).');
  }
}

const networkDefaults = {
  networkUrl: '',
  networkSourceName: 'No utility network configured',
  networkSourceUrl: ''
};

/**
 * Presets are starting points, not a supported-city allow-list. Any deployment
 * can save its own city center and ArcGIS layer from Workspace settings.
 */
export const DEPLOYMENT_PRESETS = Object.freeze({
  'seattle-demo': Object.freeze({
    name: 'Seattle', region: 'Washington, USA', center: [47.6062, -122.3321], zoom: 13,
    currency: 'USD',
    networkUrl: 'https://services.arcgis.com/ZOyb2t4B0UYuYNYH/arcgis/rest/services/SPU_Water_Mains_and_Services/FeatureServer/1',
    networkSourceName: 'Seattle Public Utilities',
    networkSourceUrl: 'https://catalog.data.gov/dataset/water-mains'
  }),
  rudny: Object.freeze({ name: 'Rudny', region: 'Kazakhstan', center: [52.975, 63.125], zoom: 13, currency: 'KZT', ...networkDefaults }),
  astana: Object.freeze({ name: 'Astana', region: 'Kazakhstan', center: [51.1694, 71.4491], zoom: 12, currency: 'KZT', ...networkDefaults }),
  almaty: Object.freeze({ name: 'Almaty', region: 'Kazakhstan', center: [43.2389, 76.8897], zoom: 12, currency: 'KZT', ...networkDefaults }),
  shymkent: Object.freeze({ name: 'Shymkent', region: 'Kazakhstan', center: [42.3417, 69.5901], zoom: 12, currency: 'KZT', ...networkDefaults })
});

const environmentNetworkUrl = import.meta.env.VITE_WATER_NETWORK_URL === undefined
  ? networkDefaults.networkUrl
  : String(import.meta.env.VITE_WATER_NETWORK_URL || '').trim();
const environmentNetworkSourceUrl = import.meta.env.VITE_WATER_NETWORK_SOURCE_URL === undefined
  ? networkDefaults.networkSourceUrl
  : String(import.meta.env.VITE_WATER_NETWORK_SOURCE_URL || '').trim();

const environmentDeployment = {
  profile: 'environment',
  name: import.meta.env.VITE_CITY_NAME || DEPLOYMENT_PRESETS.rudny.name,
  region: import.meta.env.VITE_CITY_REGION || DEPLOYMENT_PRESETS.rudny.region,
  center: [
    numberFromEnv(import.meta.env.VITE_MAP_CENTER_LAT, DEPLOYMENT_PRESETS.rudny.center[0]),
    numberFromEnv(import.meta.env.VITE_MAP_CENTER_LNG, DEPLOYMENT_PRESETS.rudny.center[1])
  ],
  zoom: numberFromEnv(import.meta.env.VITE_MAP_ZOOM, 13),
  currency: String(import.meta.env.VITE_CURRENCY || DEPLOYMENT_PRESETS.rudny.currency).toUpperCase(),
  networkUrl: environmentNetworkUrl,
  networkSourceName: import.meta.env.VITE_WATER_NETWORK_SOURCE_NAME || (environmentNetworkUrl ? 'Utility network' : 'No utility network configured'),
  networkSourceUrl: environmentNetworkSourceUrl
};

function storedDeployment() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    return saved && typeof saved === 'object' ? saved : null;
  } catch {
    return null;
  }
}

function normalizeDeployment(value) {
  const name = String(value.name || '').trim().slice(0, 80);
  const region = String(value.region || '').trim().slice(0, 120);
  const latitude = Number(value.center?.[0] ?? value.latitude);
  const longitude = Number(value.center?.[1] ?? value.longitude);
  const zoom = Number(value.zoom);
  const inferredCurrency = /kazakhstan/i.test(region) ? 'KZT' : (import.meta.env.VITE_CURRENCY || DEPLOYMENT_PRESETS.rudny.currency);
  const currency = String(value.currency || inferredCurrency).trim().toUpperCase();
  if (!name) throw new Error('City or service area name is required.');
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) throw new Error('Latitude must be between -90 and 90.');
  if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) throw new Error('Longitude must be between -180 and 180.');
  if (!Number.isFinite(zoom) || zoom < 2 || zoom > 20) throw new Error('Map zoom must be between 2 and 20.');
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error('Currency must use a three-letter ISO code.');
  const networkUrl = safeHttpUrl(value.networkUrl, { optional: true });
  const networkSourceUrl = safeHttpUrl(value.networkSourceUrl, { optional: true });
  return {
    profile: String(value.profile || 'custom').slice(0, 40),
    name,
    region,
    center: [latitude, longitude],
    zoom,
    currency,
    networkUrl,
    networkSourceName: String(value.networkSourceName || (networkUrl ? 'Utility network' : 'No utility network configured')).trim().slice(0, 120),
    networkSourceUrl
  };
}

function resolveActiveDeployment() {
  const saved = storedDeployment();
  if (saved) {
    try {
      return normalizeDeployment(saved);
    } catch {
      localStorage.removeItem(STORAGE_KEY);
    }
  }
  return normalizeDeployment(environmentDeployment);
}

const activeDeployment = resolveActiveDeployment();

export function saveDeploymentConfig(value) {
  const normalized = normalizeDeployment(value);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(normalized));
  return normalized;
}

export function deploymentFromPreset(profile) {
  const preset = DEPLOYMENT_PRESETS[profile];
  return preset ? normalizeDeployment({ profile, ...preset }) : null;
}

export const appConfig = Object.freeze({
  productName: import.meta.env.VITE_PRODUCT_NAME || 'AquaOps',
  organizationName: import.meta.env.VITE_ORGANIZATION_NAME || 'Demo Water Utility',
  city: Object.freeze({
    profile: activeDeployment.profile,
    name: activeDeployment.name,
    region: activeDeployment.region,
    center: Object.freeze(activeDeployment.center),
    zoom: activeDeployment.zoom
  }),
  currency: activeDeployment.currency,
  map: Object.freeze({
    tileUrl: import.meta.env.VITE_MAP_TILE_URL || 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
    networkUrl: activeDeployment.networkUrl,
    networkSourceName: activeDeployment.networkSourceName,
    networkSourceUrl: activeDeployment.networkSourceUrl,
    maxFeatures: numberFromEnv(import.meta.env.VITE_WATER_NETWORK_MAX_FEATURES, 1800)
  }),
  apiUrl: (import.meta.env.VITE_API_URL || 'http://127.0.0.1:8787').replace(/\/$/, ''),
  demoMode: booleanFromEnv(import.meta.env.VITE_ENABLE_DEMO, true)
});
