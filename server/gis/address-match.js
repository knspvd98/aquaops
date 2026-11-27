const STREET_ABBREVIATIONS = new Map([
  ['ул', 'улица'],
  ['мкр', 'микрорайон'],
  ['мкрн', 'микрорайон'],
  ['просп', 'проспект'],
  ['пр', 'проспект'],
  ['пр-т', 'проспект'],
  ['пер', 'переулок'],
  ['бул', 'бульвар'],
  ['б-р', 'бульвар'],
  ['ш', 'шоссе'],
  ['кв-л', 'квартал'],
  ['р-н', 'район'],
  ['st', 'street'],
  ['ave', 'avenue'],
  ['rd', 'road'],
  ['blvd', 'boulevard'],
  ['ln', 'lane'],
  ['dr', 'drive']
]);

const GENERIC_STREET_TYPES = new Set([
  'улица', 'проспект', 'переулок', 'бульвар', 'шоссе', 'проезд', 'площадь', 'набережная', 'тупик',
  'street', 'avenue', 'road', 'boulevard', 'lane', 'drive', 'way', 'court', 'place'
]);

const APARTMENT_MARKERS = new Set(['кв', 'квартира', 'apt', 'apartment', 'unit', 'подъезд', 'под', 'офис', 'оф', 'office']);
const HOUSE_MARKERS = new Set(['д', 'дом', 'стр', 'здание', 'building', 'bldg']);

function searchKey(text) {
  return String(text || '')
    .normalize('NFC')
    .trim()
    .replace(/\s+/gu, ' ')
    .toLowerCase()
    .replaceAll('ё', 'е');
}

function classifyDistrictGroup(district) {
  const folded = searchKey(district);
  if (!folded) return 'Районы';
  if (folded.includes('микрорайон') || /\bмкр\b/u.test(folded)) return 'Микрорайоны';
  if (folded.includes('квартал')) return 'Кварталы';
  return 'Районы';
}

function tokenizeAddress(raw) {
  const cleaned = searchKey(raw);
  if (!cleaned) return [];
  // Keep slash house numbers intact (e.g. "107/2", "12а/1")
  const rawTokens = cleaned.match(/[\p{L}\p{N}]+(?:\/[\p{L}\p{N}]+)?/gu) || [];
  const tokens = [];
  for (let i = 0; i < rawTokens.length; i += 1) {
    const token = rawTokens[i];
    if (APARTMENT_MARKERS.has(token)) {
      // Stop at apartment/entrance suffix so building-level matching is exact
      break;
    }
    if (HOUSE_MARKERS.has(token)) {
      continue;
    }
    const expanded = STREET_ABBREVIATIONS.get(token) || token;
    tokens.push(expanded);
  }
  return tokens;
}

function normalizeAddressKey(text) {
  return tokenizeAddress(text).join(' ');
}

function isHouseToken(token) {
  return /^\d+[a-zа-яё]?(?:\/[\da-zа-яё]+)?$/iu.test(token);
}

/**
 * Parse an address into canonical building-level components:
 *  - "улица Ленина, 107"   -> { streetCore: "ленина", houseNumber: "107", canonicalKey: "ленина 107" }
 *  - "Ленина 107, кв. 12"  -> { streetCore: "ленина", houseNumber: "107", canonicalKey: "ленина 107" }
 *  - "улица Ленина, 10"    -> { streetCore: "ленина", houseNumber: "10",  canonicalKey: "ленина 10" }
 *  - "улица 50 лет Октября, 31" -> { streetCore: "50 лет октября", houseNumber: "31", canonicalKey: "50 лет октября 31" }
 */
function parseCanonicalAddress(text, explicitStreet = '', explicitHouse = '') {
  const fullKey = normalizeAddressKey(text);
  const tokens = fullKey ? fullKey.split(' ') : [];

  if (explicitStreet && explicitHouse) {
    const sTokens = tokenizeAddress(explicitStreet).filter((t) => !GENERIC_STREET_TYPES.has(t));
    const hToken = searchKey(explicitHouse).replace(/\s+/gu, '');
    const streetCore = sTokens.join(' ') || tokenizeAddress(explicitStreet).join(' ');
    const canonicalKey = [streetCore, hToken].filter(Boolean).join(' ');
    return {
      fullKey: fullKey || normalizeAddressKey(`${explicitStreet} ${explicitHouse}`),
      canonicalKey,
      streetCore,
      houseNumber: hToken,
      hasHouseNumber: Boolean(hToken)
    };
  }

  let houseIndex = -1;
  for (let i = tokens.length - 1; i >= 0; i -= 1) {
    if (isHouseToken(tokens[i])) {
      // Avoid mistaking "50" in "50 лет октября" (when no trailing house number exists) if followed by "лет"/"мкр"/"микрорайон"
      const next = tokens[i + 1] || '';
      if (next === 'лет' || next === 'микрорайон' || next === 'квартал' || next === 'й') continue;
      houseIndex = i;
      break;
    }
  }

  const houseNumber = houseIndex >= 0 ? tokens[houseIndex] : '';
  const streetTokens = tokens
    .filter((_t, idx) => idx !== houseIndex)
    .filter((t) => !GENERIC_STREET_TYPES.has(t));

  const streetCore = streetTokens.join(' ') || tokens.filter((_t, idx) => idx !== houseIndex).join(' ');
  const canonicalKey = houseNumber
    ? [streetCore, houseNumber].filter(Boolean).join(' ')
    : streetCore;

  return {
    fullKey,
    canonicalKey,
    streetCore,
    houseNumber,
    hasHouseNumber: Boolean(houseNumber)
  };
}

function canonicalAddressKey(text, explicitStreet = '', explicitHouse = '') {
  return parseCanonicalAddress(text, explicitStreet, explicitHouse).canonicalKey;
}

/**
 * Exact building comparison:
 *  - Never matches house 10 with house 107.
 *  - Never uses substring `.includes()` on building numbers.
 *  - Respects district conflict if both sides have districts and they differ.
 */
function isExactBuildingMatch(aAddress, bAddress, aDistrict = '', bDistrict = '') {
  const pa = typeof aAddress === 'object' ? aAddress : parseCanonicalAddress(aAddress);
  const pb = typeof bAddress === 'object' ? bAddress : parseCanonicalAddress(bAddress);
  if (!pa.canonicalKey || !pb.canonicalKey) return false;
  if (pa.canonicalKey !== pb.canonicalKey) return false;
  if (pa.hasHouseNumber !== pb.hasHouseNumber) return false;
  const da = searchKey(aDistrict);
  const db = searchKey(bDistrict);
  if (da && db && da !== db) return false;
  return true;
}

module.exports = {
  GENERIC_STREET_TYPES,
  STREET_ABBREVIATIONS,
  canonicalAddressKey,
  classifyDistrictGroup,
  isExactBuildingMatch,
  normalizeAddressKey,
  parseCanonicalAddress,
  searchKey,
  tokenizeAddress
};
