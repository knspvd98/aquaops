const STORAGE_KEY = 'aquaops.deployment.v3';
export const SESSION_DEPLOYMENT_KEY = 'aquaops.deployment.session';
const LEGACY_STORAGE_KEYS = ['aquaops.deployment.v1', 'aquaops.deployment.v2'];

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
    throw new Error('GIS and map provider links must use HTTPS (local development may use localhost HTTP).');
  }
}

const DEFAULT_TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const DEFAULT_TILE_ATTRIBUTION = '© OpenStreetMap contributors';

const networkDefaults = {
  tileUrl: DEFAULT_TILE_URL,
  tileAttribution: DEFAULT_TILE_ATTRIBUTION,
  networkUrl: '',
  networkSourceName: 'Organization GIS Catalog',
  networkSourceUrl: 'https://www.openstreetmap.org/copyright'
};

/**
 * Optional quick-start regional presets for onboarding & evaluation.
 * AquaOps is city-agnostic: any utility can enter custom coordinates, timezone,
 * currency, map provider, and GIS datasets without editing code.
 */
export const DEPLOYMENT_PRESETS = Object.freeze({
  custom: Object.freeze({
    name: 'Service Territory',
    country: '',
    region: '',
    center: [40.0, 0.0],
    zoom: 4,
    timezone: 'UTC',
    defaultLanguage: 'en',
    currency: 'USD',
    measurementSystem: 'metric',
    addressFormat: 'international',
    ...networkDefaults
  }),
  clearwater: Object.freeze({
    name: 'Northbay & Pinecrest',
    country: 'United States',
    region: 'Pacific Coast (Fictional Demo)',
    center: [44.6355, -123.1220],
    zoom: 13,
    timezone: 'America/Los_Angeles',
    defaultLanguage: 'en',
    currency: 'USD',
    measurementSystem: 'imperial',
    addressFormat: 'number_first',
    ...networkDefaults,
    networkSourceName: 'Clearwater Basin Synthetic GeoJSON Catalog'
  }),
  rudny: Object.freeze({
    name: 'Rudny',
    country: 'Kazakhstan',
    region: 'Kostanay Region, Kazakhstan',
    center: [52.9720, 63.1162],
    zoom: 13,
    timezone: 'Asia/Qostanay',
    defaultLanguage: 'ru',
    currency: 'KZT',
    measurementSystem: 'metric',
    addressFormat: 'street_first',
    ...networkDefaults,
    networkSourceName: 'OpenStreetMap Rudny Address Catalog (ODbL 1.0)'
  }),
  london: Object.freeze({
    name: 'Thames District',
    country: 'United Kingdom',
    region: 'Greater London, UK',
    center: [51.5074, -0.1278],
    zoom: 12,
    timezone: 'Europe/London',
    defaultLanguage: 'en',
    currency: 'GBP',
    measurementSystem: 'metric',
    addressFormat: 'number_first',
    ...networkDefaults
  }),
  berlin: Object.freeze({
    name: 'Berlin-Mitte',
    country: 'Germany',
    region: 'Berlin, Germany',
    center: [52.5200, 13.4050],
    zoom: 12,
    timezone: 'Europe/Berlin',
    defaultLanguage: 'en',
    currency: 'EUR',
    measurementSystem: 'metric',
    addressFormat: 'street_first',
    ...networkDefaults
  }),
  almaty: Object.freeze({
    name: 'Almaty',
    country: 'Kazakhstan',
    region: 'Kazakhstan',
    center: [43.2389, 76.8897],
    zoom: 12,
    timezone: 'Asia/Almaty',
    defaultLanguage: 'ru',
    currency: 'KZT',
    measurementSystem: 'metric',
    addressFormat: 'street_first',
    ...networkDefaults
  })
});

const environmentNetworkUrl = import.meta.env.VITE_WATER_NETWORK_URL === undefined
  ? networkDefaults.networkUrl
  : String(import.meta.env.VITE_WATER_NETWORK_URL || '').trim();
const environmentNetworkSourceUrl = import.meta.env.VITE_WATER_NETWORK_SOURCE_URL === undefined
  ? networkDefaults.networkSourceUrl
  : String(import.meta.env.VITE_WATER_NETWORK_SOURCE_URL || '').trim();

const environmentDeployment = {
  profile: import.meta.env.VITE_DEPLOYMENT_PROFILE || 'custom',
  brandName: import.meta.env.VITE_ORGANIZATION_NAME || 'AquaOps Utility',
  name: import.meta.env.VITE_CITY_NAME || 'Service Territory',
  country: import.meta.env.VITE_COUNTRY || '',
  region: import.meta.env.VITE_CITY_REGION || '',
  center: [
    numberFromEnv(import.meta.env.VITE_MAP_CENTER_LAT, 0),
    numberFromEnv(import.meta.env.VITE_MAP_CENTER_LNG, 0)
  ],
  zoom: numberFromEnv(import.meta.env.VITE_MAP_ZOOM, 2),
  timezone: import.meta.env.VITE_TIMEZONE || 'UTC',
  defaultLanguage: import.meta.env.VITE_DEFAULT_LANGUAGE || 'en',
  currency: String(import.meta.env.VITE_CURRENCY || 'USD').toUpperCase(),
  measurementSystem: import.meta.env.VITE_MEASUREMENT_SYSTEM || 'metric',
  addressFormat: import.meta.env.VITE_ADDRESS_FORMAT || 'international',
  servicesEnabled: ['water_supply', 'sewer'],
  workingHours: { shiftStart: '08:00', shiftEnd: '20:00', shiftPattern: '12h_2shift' },
  tileUrl: import.meta.env.VITE_MAP_TILE_URL || DEFAULT_TILE_URL,
  tileAttribution: import.meta.env.VITE_MAP_TILE_ATTRIBUTION || DEFAULT_TILE_ATTRIBUTION,
  networkUrl: environmentNetworkUrl,
  networkSourceName: import.meta.env.VITE_WATER_NETWORK_SOURCE_NAME || networkDefaults.networkSourceName,
  networkSourceUrl: environmentNetworkSourceUrl,
  savedViews: [],
  isDemo: false
};

function storedDeployment() {
  try {
    LEGACY_STORAGE_KEYS.forEach((k) => {
      if (localStorage.getItem(k)) localStorage.removeItem(k);
    });
    const saved = JSON.parse(sessionStorage.getItem('aquaops.session')
      ? sessionStorage.getItem(SESSION_DEPLOYMENT_KEY)
      : localStorage.getItem(STORAGE_KEY));
    if (saved && typeof saved === 'object') return saved;
    return null;
  } catch {
    return null;
  }
}

function normalizeDeployment(value) {
  const name = String(value.name || '').trim().slice(0, 80);
  const country = String(value.country || '').trim().slice(0, 80);
  const region = String(value.region || '').trim().slice(0, 120);
  const latitude = Number(value.center?.[0] ?? value.latitude);
  const longitude = Number(value.center?.[1] ?? value.longitude);
  const zoom = Number(value.zoom ?? 12);
  const currency = String(value.currency || 'USD').trim().toUpperCase();
  if (!name) throw new Error('City or service area name is required.');
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) throw new Error('Latitude must be between -90 and 90.');
  if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) throw new Error('Longitude must be between -180 and 180.');
  if (!Number.isFinite(zoom) || zoom < 2 || zoom > 20) throw new Error('Map zoom must be between 2 and 20.');
  if (!/^[A-Z]{3}$/.test(currency)) throw new Error('Currency must use a three-letter ISO code.');
  const tileUrl = safeHttpUrl(value.tileUrl || DEFAULT_TILE_URL, { optional: true }) || DEFAULT_TILE_URL;
  const networkUrl = safeHttpUrl(value.networkUrl, { optional: true });
  const networkSourceUrl = safeHttpUrl(value.networkSourceUrl, { optional: true });
  return {
    profile: String(value.profile || 'custom').slice(0, 40),
    brandName: String(value.brandName || '').trim().slice(0, 120),
    name,
    country,
    region,
    center: [latitude, longitude],
    zoom,
    timezone: String(value.timezone || 'UTC').trim().slice(0, 60) || 'UTC',
    defaultLanguage: ['en', 'ru'].includes(value.defaultLanguage) ? value.defaultLanguage : 'en',
    currency,
    measurementSystem: ['metric', 'imperial'].includes(value.measurementSystem) ? value.measurementSystem : 'metric',
    addressFormat: ['international', 'number_first', 'street_first'].includes(value.addressFormat) ? value.addressFormat : 'international',
    servicesEnabled: Array.isArray(value.servicesEnabled) && value.servicesEnabled.length ? value.servicesEnabled : ['water_supply', 'sewer'],
    workingHours: value.workingHours && typeof value.workingHours === 'object'
      ? value.workingHours
      : { shiftStart: '08:00', shiftEnd: '20:00', shiftPattern: '12h_2shift' },
    terminology: value.terminology && typeof value.terminology === 'object' ? value.terminology : {},
    tileUrl,
    tileAttribution: String(value.tileAttribution || DEFAULT_TILE_ATTRIBUTION).trim().slice(0, 200),
    networkUrl,
    networkSourceName: String(value.networkSourceName || networkDefaults.networkSourceName).trim().slice(0, 120),
    networkSourceUrl,
    savedViews: Array.isArray(value.savedViews) ? value.savedViews : [],
    workflowPolicy: value.workflowPolicy && typeof value.workflowPolicy === 'object' ? value.workflowPolicy : null,
    isDemo: Boolean(value.isDemo)
  };
}

function resolveActiveDeployment() {
  const saved = storedDeployment();
  if (saved) {
    try {
      return normalizeDeployment(saved);
    } catch {
      sessionStorage.removeItem(SESSION_DEPLOYMENT_KEY);
    }
  }
  return normalizeDeployment(environmentDeployment);
}

let activeDeployment = resolveActiveDeployment();

export function deploymentHasChanged(settings) {
  return JSON.stringify(normalizeDeployment(settings)) !== JSON.stringify(activeDeployment);
}

export const appConfig = {
  productName: import.meta.env.VITE_PRODUCT_NAME || 'AquaOps',
  apiUrl: (import.meta.env.VITE_API_URL || 'http://127.0.0.1:8787').replace(/\/$/, ''),
  demoMode: booleanFromEnv(import.meta.env.VITE_ENABLE_DEMO, true),
  enableDemo: booleanFromEnv(import.meta.env.VITE_ENABLE_DEMO, true),
  organizationName: activeDeployment.brandName || import.meta.env.VITE_ORGANIZATION_NAME || 'AquaOps Utility',
  currency: activeDeployment.currency,
  timezone: activeDeployment.timezone,
  defaultLanguage: activeDeployment.defaultLanguage,
  measurementSystem: activeDeployment.measurementSystem,
  addressFormat: activeDeployment.addressFormat,
  servicesEnabled: activeDeployment.servicesEnabled,
  workingHours: activeDeployment.workingHours,
  terminology: activeDeployment.terminology || {},
  isDemo: activeDeployment.isDemo,
  city: {
    profile: activeDeployment.profile,
    name: activeDeployment.name,
    country: activeDeployment.country,
    region: activeDeployment.region,
    center: activeDeployment.center,
    zoom: activeDeployment.zoom
  },
  map: {
    tileUrl: activeDeployment.tileUrl,
    tileAttribution: activeDeployment.tileAttribution,
    networkUrl: activeDeployment.networkUrl,
    networkSourceName: activeDeployment.networkSourceName,
    networkSourceUrl: activeDeployment.networkSourceUrl,
    maxFeatures: numberFromEnv(import.meta.env.VITE_WATER_NETWORK_MAX_FEATURES, 1800),
    savedViews: activeDeployment.savedViews
  }
};

export function applyDeploymentRuntime(config) {
  const normalized = normalizeDeployment(config);
  activeDeployment = normalized;
  appConfig.organizationName = normalized.brandName || environmentDeployment.brandName;
  appConfig.currency = normalized.currency;
  appConfig.timezone = normalized.timezone;
  appConfig.defaultLanguage = normalized.defaultLanguage;
  appConfig.measurementSystem = normalized.measurementSystem;
  appConfig.addressFormat = normalized.addressFormat;
  appConfig.servicesEnabled = normalized.servicesEnabled;
  appConfig.workingHours = normalized.workingHours;
  appConfig.terminology = normalized.terminology || {};
  appConfig.isDemo = normalized.isDemo;
  appConfig.city = {
    profile: normalized.profile,
    name: normalized.name,
    country: normalized.country,
    region: normalized.region,
    center: normalized.center,
    zoom: normalized.zoom
  };
  appConfig.map = {
    ...appConfig.map,
    tileUrl: normalized.tileUrl,
    tileAttribution: normalized.tileAttribution,
    networkUrl: normalized.networkUrl,
    networkSourceName: normalized.networkSourceName,
    networkSourceUrl: normalized.networkSourceUrl,
    savedViews: normalized.savedViews
  };
  return normalized;
}

export function deploymentFromPreset(presetKey) {
  const preset = DEPLOYMENT_PRESETS[presetKey];
  if (!preset) return null;
  return { profile: presetKey, ...preset };
}

export function saveDeploymentConfig(nextConfig) {
  const normalized = applyDeploymentRuntime(nextConfig);
  const serialized = JSON.stringify(normalized);
  if (sessionStorage.getItem('aquaops.session')) {
    sessionStorage.setItem(SESSION_DEPLOYMENT_KEY, serialized);
  } else {
    localStorage.setItem(STORAGE_KEY, serialized);
  }
  return normalized;
}
